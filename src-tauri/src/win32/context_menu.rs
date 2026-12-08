// Windows 原生 Shell 文件/目录右键菜单模块（双层极速架构：<5ms 原生精简菜单 + 按需展开完整 IContextMenu 经典扩展菜单）
use serde::Deserialize;
use serde::Serialize;
use std::path::Path;
use std::path::PathBuf;

/// 原生右键菜单调用结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeContextMenuResult {
    /// 用户是否点击并执行了菜单中的某项命令（false 表示取消关闭）
    pub invoked: bool,
}

/// 主题化极速右键菜单支持的原生系统动作
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ContextMenuAction {
    Open,
    RunAsAdmin,
    OpenTerminal,
    RevealInExplorer,
    Cut,
    Copy,
    CopyPath,
    Delete,
    Properties,
}

/// 校验并规范化用于弹出原生右键菜单的本地文件或目录路径
pub fn normalize_context_menu_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("目标路径不能为空".to_string());
    }

    let lower = trimmed.to_ascii_lowercase();
    for scheme in ["http://", "https://", "mailto:", "file://", "ms-"] {
        if lower.starts_with(scheme) {
            return Err("仅支持本地文件或目录弹出系统右键菜单".to_string());
        }
    }

    // 去除部分旧版 Shell 扩展不识别的 \\?\ 盘符前缀，并统一反斜杠分隔符（SHParseDisplayName 要求）
    let stripped = trimmed
        .strip_prefix(r"\\?\")
        .filter(|rest| {
            let bytes = rest.as_bytes();
            bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
        })
        .unwrap_or(trimmed);

    #[cfg(windows)]
    let normalized = stripped.replace('/', "\\");
    #[cfg(not(windows))]
    let normalized = stripped.to_string();

    let path = PathBuf::from(&normalized);
    // 使用 symlink_metadata 仅查询节点本身元数据，避免对符号链接/云盘占位符穿透解析造成卡顿
    if std::fs::symlink_metadata(&path).is_err() {
        return Err(format!("目标文件或目录不存在: {normalized}"));
    }
    Ok(path)
}

/// 构造 QueryContextMenu 的查询标志（按住 Shift 时附加扩展动词）
pub fn build_query_context_menu_flags(extended: bool) -> u32 {
    // CMF_NORMAL = 0x0000_0000, CMF_EXPLORE = 0x0000_0004, CMF_EXTENDEDVERBS = 0x0000_0100
    const CMF_NORMAL_VAL: u32 = 0x0000_0000;
    const CMF_EXPLORE_VAL: u32 = 0x0000_0004;
    const CMF_EXTENDEDVERBS_VAL: u32 = 0x0000_0100;

    let mut flags = CMF_NORMAL_VAL | CMF_EXPLORE_VAL;
    if extended {
        flags |= CMF_EXTENDEDVERBS_VAL;
    }
    flags
}

/// 判断目标文件是否支持「以管理员身份运行」菜单项
pub fn supports_run_as_admin(path: &Path, is_dir: bool) -> bool {
    if is_dir {
        return false;
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());
    matches!(
        ext.as_deref(),
        Some("exe" | "bat" | "cmd" | "ps1" | "msi" | "lnk")
    )
}

/// 在应用启动阶段后台预热常驻 STA 线程与 Shell COM 基础设施，消除首次右键冷启动延迟
#[cfg(windows)]
pub fn warmup_context_menu_worker() {
    win_impl::warmup();
}

/// 非 Windows 平台预热占位实现
#[cfg(not(windows))]
pub fn warmup_context_menu_worker() {}

/// 在当前光标位置弹出指定本地文件或目录的 Windows 原生 Shell 右键菜单（默认 <5ms 精简原生菜单，Shift+右键或点「显示更多选项」展开完整经典菜单）
#[cfg(windows)]
pub async fn show_native_context_menu_async(
    raw_path: &str,
    extended: bool,
) -> Result<NativeContextMenuResult, String> {
    let path = normalize_context_menu_path(raw_path)?;
    win_impl::dispatch_menu_request_async(path, extended).await
}

/// 非 Windows 平台异步占位实现
#[cfg(not(windows))]
pub async fn show_native_context_menu_async(
    raw_path: &str,
    _extended: bool,
) -> Result<NativeContextMenuResult, String> {
    let _ = normalize_context_menu_path(raw_path)?;
    Ok(NativeContextMenuResult { invoked: false })
}

/// 在常驻 STA 线程中直接执行指定的 Windows 原生系统级文件/目录动作
#[cfg(windows)]
pub async fn execute_context_menu_action_async(
    raw_path: &str,
    action: ContextMenuAction,
) -> Result<NativeContextMenuResult, String> {
    let path = normalize_context_menu_path(raw_path)?;
    win_impl::dispatch_action_request_async(path, action).await
}

/// 非 Windows 平台动作执行占位实现
#[cfg(not(windows))]
pub async fn execute_context_menu_action_async(
    raw_path: &str,
    _action: ContextMenuAction,
) -> Result<NativeContextMenuResult, String> {
    let _ = normalize_context_menu_path(raw_path)?;
    Ok(NativeContextMenuResult { invoked: false })
}

#[cfg(windows)]
mod win_impl {
    use super::build_query_context_menu_flags;
    use super::supports_run_as_admin;
    use super::ContextMenuAction;
    use super::NativeContextMenuResult;
    use crate::win32::shell_ops;
    use std::collections::VecDeque;
    use std::ffi::c_void;
    use std::os::windows::process::CommandExt;
    use std::path::Path;
    use std::path::PathBuf;
    use std::process::Command;
    use std::ptr::null_mut;
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::Ordering;
    use std::sync::mpsc;
    use std::sync::Arc;
    use std::sync::Mutex;
    use std::sync::OnceLock;
    use tokio::sync::oneshot;
    use windows::core::Interface;
    use windows::core::PCSTR;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::GlobalFree;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Foundation::LPARAM;
    use windows::Win32::Foundation::LRESULT;
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Foundation::WPARAM;
    use windows::Win32::System::Com::CoInitializeEx;
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::System::Com::CoUninitialize;
    use windows::Win32::System::Com::COINIT_APARTMENTTHREADED;
    use windows::Win32::System::DataExchange::CloseClipboard;
    use windows::Win32::System::DataExchange::EmptyClipboard;
    use windows::Win32::System::DataExchange::OpenClipboard;
    use windows::Win32::System::DataExchange::RegisterClipboardFormatW;
    use windows::Win32::System::DataExchange::SetClipboardData;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Memory::GlobalAlloc;
    use windows::Win32::System::Memory::GlobalLock;
    use windows::Win32::System::Memory::GlobalUnlock;
    use windows::Win32::System::Memory::GMEM_MOVEABLE;
    use windows::Win32::System::Memory::GMEM_ZEROINIT;
    use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyState;
    use windows::Win32::UI::Input::KeyboardAndMouse::VK_SHIFT;
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::IContextMenu;
    use windows::Win32::UI::Shell::IContextMenu2;
    use windows::Win32::UI::Shell::IContextMenu3;
    use windows::Win32::UI::Shell::IShellFolder;
    use windows::Win32::UI::Shell::SHBindToParent;
    use windows::Win32::UI::Shell::SHFileOperationW;
    use windows::Win32::UI::Shell::SHGetDesktopFolder;
    use windows::Win32::UI::Shell::SHParseDisplayName;
    use windows::Win32::UI::Shell::ShellExecuteExW;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::Shell::CMIC_MASK_PTINVOKE;
    use windows::Win32::UI::Shell::CMINVOKECOMMANDINFO;
    use windows::Win32::UI::Shell::CMINVOKECOMMANDINFOEX;
    use windows::Win32::UI::Shell::DROPFILES;
    use windows::Win32::UI::Shell::FOF_ALLOWUNDO;
    use windows::Win32::UI::Shell::FO_DELETE;
    use windows::Win32::UI::Shell::SEE_MASK_INVOKEIDLIST;
    use windows::Win32::UI::Shell::SEE_MASK_UNICODE;
    use windows::Win32::UI::Shell::SHELLEXECUTEINFOW;
    use windows::Win32::UI::Shell::SHFILEOPSTRUCTW;
    use windows::Win32::UI::WindowsAndMessaging::AppendMenuW;
    use windows::Win32::UI::WindowsAndMessaging::CreatePopupMenu;
    use windows::Win32::UI::WindowsAndMessaging::CreateWindowExW;
    use windows::Win32::UI::WindowsAndMessaging::DefWindowProcW;
    use windows::Win32::UI::WindowsAndMessaging::DestroyMenu;
    use windows::Win32::UI::WindowsAndMessaging::DispatchMessageW;
    use windows::Win32::UI::WindowsAndMessaging::EndMenu;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    use windows::Win32::UI::WindowsAndMessaging::GetMessageW;
    use windows::Win32::UI::WindowsAndMessaging::GetWindowLongPtrW;
    use windows::Win32::UI::WindowsAndMessaging::PostMessageW;
    use windows::Win32::UI::WindowsAndMessaging::RegisterClassW;
    use windows::Win32::UI::WindowsAndMessaging::SetForegroundWindow;
    use windows::Win32::UI::WindowsAndMessaging::SetMenuDefaultItem;
    use windows::Win32::UI::WindowsAndMessaging::SetWindowLongPtrW;
    use windows::Win32::UI::WindowsAndMessaging::TrackPopupMenuEx;
    use windows::Win32::UI::WindowsAndMessaging::TranslateMessage;
    use windows::Win32::UI::WindowsAndMessaging::GWLP_USERDATA;
    use windows::Win32::UI::WindowsAndMessaging::HMENU;
    use windows::Win32::UI::WindowsAndMessaging::MF_SEPARATOR;
    use windows::Win32::UI::WindowsAndMessaging::MF_STRING;
    use windows::Win32::UI::WindowsAndMessaging::MSG;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::Win32::UI::WindowsAndMessaging::TPM_LEFTALIGN;
    use windows::Win32::UI::WindowsAndMessaging::TPM_RETURNCMD;
    use windows::Win32::UI::WindowsAndMessaging::TPM_RIGHTBUTTON;
    use windows::Win32::UI::WindowsAndMessaging::WM_APP;
    use windows::Win32::UI::WindowsAndMessaging::WM_DRAWITEM;
    use windows::Win32::UI::WindowsAndMessaging::WM_INITMENUPOPUP;
    use windows::Win32::UI::WindowsAndMessaging::WM_MEASUREITEM;
    use windows::Win32::UI::WindowsAndMessaging::WM_MENUCHAR;
    use windows::Win32::UI::WindowsAndMessaging::WM_NULL;
    use windows::Win32::UI::WindowsAndMessaging::WNDCLASSW;
    use windows::Win32::UI::WindowsAndMessaging::WS_EX_TOOLWINDOW;
    use windows::Win32::UI::WindowsAndMessaging::WS_POPUP;

    /// 触发原生右键菜单显示的自定义窗口消息
    const WM_APP_SHOW_MENU: u32 = WM_APP + 42;
    /// Shell 菜单命令 ID 起始值（0 保留为未选中）
    const ID_CMD_FIRST: u32 = 1;
    /// Shell 菜单命令 ID 上限
    const ID_CMD_LAST: u32 = 0x7FFF;

    /// 极速原生菜单内置动作 ID
    const FAST_CMD_OPEN: usize = 1001;
    const FAST_CMD_RUNAS: usize = 1002;
    const FAST_CMD_TERMINAL: usize = 1003;
    const FAST_CMD_REVEAL: usize = 1004;
    const FAST_CMD_CUT: usize = 1005;
    const FAST_CMD_COPY: usize = 1006;
    const FAST_CMD_COPY_PATH: usize = 1007;
    const FAST_CMD_DELETE: usize = 1008;
    const FAST_CMD_PROPERTIES: usize = 1009;
    const FAST_CMD_MORE_OPTIONS: usize = 1010;

    /// 剪贴板标准格式常量
    const CF_UNICODETEXT_FMT: u32 = 13;
    const CF_HDROP_FMT: u32 = 15;
    const DROPEFFECT_COPY: u32 = 1;
    const DROPEFFECT_MOVE: u32 = 2;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    enum WorkerRequest {
        ShowMenu {
            path: PathBuf,
            extended: bool,
            reply: oneshot::Sender<Result<NativeContextMenuResult, String>>,
        },
        ExecuteAction {
            path: PathBuf,
            action: ContextMenuAction,
            reply: oneshot::Sender<Result<NativeContextMenuResult, String>>,
        },
    }

    struct MenuWorker {
        hwnd_raw: isize,
        queue: Arc<Mutex<VecDeque<WorkerRequest>>>,
        menu_active: Arc<AtomicBool>,
    }

    /// 宿主窗口 GWLP_USERDATA 挂载的上下文（供 WndProc 转发子菜单与自绘消息）
    struct HostWindowData {
        queue: Arc<Mutex<VecDeque<WorkerRequest>>>,
        menu_active: Arc<AtomicBool>,
        active_cm2: Option<IContextMenu2>,
        active_cm3: Option<IContextMenu3>,
    }

    /// PIDL 内存自动释放守卫
    struct PidlGuard(*mut ITEMIDLIST);

    impl Drop for PidlGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CoTaskMemFree(Some(self.0 as *const c_void));
                }
            }
        }
    }

    /// HMENU 句柄自动销毁守卫
    struct HmenuGuard(HMENU);

    impl Drop for HmenuGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = DestroyMenu(self.0);
                }
            }
        }
    }

    /// 菜单活跃标记守卫，确保异常返回时也归零
    struct ActiveMenuGuard<'a>(&'a AtomicBool);

    impl Drop for ActiveMenuGuard<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }

    /// 将字符串转为 NUL 结尾 UTF-16 切片
    fn to_wide_null(text: &str) -> Vec<u16> {
        let mut wide: Vec<u16> = text.encode_utf16().collect();
        wide.push(0);
        wide
    }

    /// 将字符串转为双 NUL 结尾 UTF-16 切片（SHFileOperationW / CF_HDROP 要求）
    fn to_wide_double_null(text: &str) -> Vec<u16> {
        let mut wide: Vec<u16> = text.encode_utf16().collect();
        wide.push(0);
        wide.push(0);
        wide
    }

    /// 对外暴露的无返回预热入口，避免泄露私有 MenuWorker 类型
    pub fn warmup() {
        let _ = ensure_worker_ready();
    }

    /// 懒启动常驻 STA 菜单宿主线程（支持启动阶段提前预热，消除首次右键冷启动）
    fn ensure_worker_ready() -> Result<&'static MenuWorker, String> {
        static WORKER: OnceLock<Result<MenuWorker, String>> = OnceLock::new();
        let entry = WORKER.get_or_init(|| {
            let queue: Arc<Mutex<VecDeque<WorkerRequest>>> = Arc::new(Mutex::new(VecDeque::new()));
            let menu_active = Arc::new(AtomicBool::new(false));
            let worker_queue = Arc::clone(&queue);
            let worker_active = Arc::clone(&menu_active);
            let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<isize, String>>(1);

            std::thread::Builder::new()
                .name("deck-pane-shell-context-menu".to_string())
                .spawn(move || {
                    run_sta_menu_loop(worker_queue, worker_active, ready_tx);
                })
                .map_err(|e| format!("启动原生右键菜单线程失败: {e}"))?;

            let hwnd_raw = ready_rx
                .recv()
                .map_err(|_| "原生右键菜单线程初始化中断".to_string())??;
            Ok(MenuWorker {
                hwnd_raw,
                queue,
                menu_active,
            })
        });
        entry.as_ref().map_err(Clone::clone)
    }

    /// 将任务投递到常驻 STA 线程，仅在弹出新菜单时关闭已有原生菜单
    async fn send_worker_request<F>(
        close_active_menu: bool,
        build: F,
    ) -> Result<NativeContextMenuResult, String>
    where
        F: FnOnce(oneshot::Sender<Result<NativeContextMenuResult, String>>) -> WorkerRequest,
    {
        let worker = ensure_worker_ready()?;
        let (reply_tx, reply_rx) = oneshot::channel();
        {
            let mut guard = worker
                .queue
                .lock()
                .map_err(|_| "原生右键菜单队列锁已损坏".to_string())?;
            guard.push_back(build(reply_tx));
        }

        let hwnd = HWND(worker.hwnd_raw as _);
        unsafe {
            if close_active_menu && worker.menu_active.load(Ordering::Acquire) {
                let _ = EndMenu();
            }
            PostMessageW(hwnd, WM_APP_SHOW_MENU, WPARAM(0), LPARAM(0))
                .map_err(|e| format!("派发原生右键菜单消息失败: {e}"))?;
        }

        reply_rx
            .await
            .map_err(|_| "原生右键菜单执行意外中断".to_string())?
    }

    /// 向常驻 STA 线程投递右键菜单请求并异步等待菜单结束
    pub async fn dispatch_menu_request_async(
        path: PathBuf,
        extended: bool,
    ) -> Result<NativeContextMenuResult, String> {
        send_worker_request(true, |reply| WorkerRequest::ShowMenu {
            path,
            extended,
            reply,
        })
        .await
    }

    /// 向常驻 STA 线程投递系统动作执行请求并异步等待结果
    pub async fn dispatch_action_request_async(
        path: PathBuf,
        action: ContextMenuAction,
    ) -> Result<NativeContextMenuResult, String> {
        send_worker_request(false, |reply| WorkerRequest::ExecuteAction {
            path,
            action,
            reply,
        })
        .await
    }

    /// 常驻 STA 线程入口：初始化 COM、预热 Shell 桌面文件夹接口、创建隐藏宿主窗口并泵送 Win32 消息
    fn run_sta_menu_loop(
        queue: Arc<Mutex<VecDeque<WorkerRequest>>>,
        menu_active: Arc<AtomicBool>,
        ready_tx: mpsc::SyncSender<Result<isize, String>>,
    ) {
        let com_hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if com_hr.is_err() {
            let _ = ready_tx.send(Err(format!("初始化 COM STA 失败: {com_hr:?}")));
            return;
        }

        let _ = unsafe { SHGetDesktopFolder() };

        let class_name = to_wide_null("DeckPaneShellContextMenuHost");
        let hwnd = unsafe {
            let hinstance = match GetModuleHandleW(PCWSTR::null()) {
                Ok(h) => h,
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("获取模块句柄失败: {e}")));
                    CoUninitialize();
                    return;
                }
            };
            let wc = WNDCLASSW {
                lpfnWndProc: Some(host_wnd_proc),
                hInstance: hinstance.into(),
                lpszClassName: PCWSTR(class_name.as_ptr()),
                ..Default::default()
            };
            let _ = RegisterClassW(&wc);

            match CreateWindowExW(
                WS_EX_TOOLWINDOW,
                PCWSTR(class_name.as_ptr()),
                PCWSTR::null(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                HWND::default(),
                None,
                hinstance,
                None,
            ) {
                Ok(h) if !h.0.is_null() => h,
                Ok(_) => {
                    let _ = ready_tx.send(Err("创建原生菜单宿主窗口返回空句柄".to_string()));
                    CoUninitialize();
                    return;
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("创建原生菜单宿主窗口失败: {e}")));
                    CoUninitialize();
                    return;
                }
            }
        };

        let host_data = Box::new(HostWindowData {
            queue,
            menu_active,
            active_cm2: None,
            active_cm3: None,
        });
        let host_data_ptr = Box::into_raw(host_data);
        unsafe {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, host_data_ptr as isize);
        }

        let _ = ready_tx.send(Ok(hwnd.0 as isize));

        let mut msg = MSG::default();
        unsafe {
            while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            drop(Box::from_raw(host_data_ptr));
            CoUninitialize();
        }
    }

    /// 隐藏宿主窗口过程：转发 Shell 菜单子菜单与自绘消息，并消费菜单展示请求
    unsafe extern "system" fn host_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let data_ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut HostWindowData;
        if !data_ptr.is_null() {
            let data = &mut *data_ptr;

            if msg == WM_APP_SHOW_MENU {
                loop {
                    let next_req = data.queue.lock().ok().and_then(|mut q| q.pop_front());
                    let Some(req) = next_req else {
                        break;
                    };
                    match req {
                        WorkerRequest::ShowMenu {
                            path,
                            extended,
                            reply,
                        } => {
                            let res = handle_menu_request(hwnd, data, &path, extended);
                            let _ = reply.send(res);
                        }
                        WorkerRequest::ExecuteAction {
                            path,
                            action,
                            reply,
                        } => {
                            let cmd = map_action_to_fast_cmd(action);
                            let res = execute_fast_menu_command(hwnd, &path, cmd)
                                .map(|()| NativeContextMenuResult { invoked: true });
                            let _ = reply.send(res);
                        }
                    }
                }
                return LRESULT(0);
            }

            if matches!(
                msg,
                WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR
            ) {
                if let Some(cm3) = data.active_cm3.as_ref() {
                    let mut out = LRESULT(0);
                    if cm3
                        .HandleMenuMsg2(msg, wparam, lparam, Some(&mut out))
                        .is_ok()
                    {
                        return out;
                    }
                } else if let Some(cm2) = data.active_cm2.as_ref() {
                    if cm2.HandleMenuMsg(msg, wparam, lparam).is_ok() {
                        return LRESULT(0);
                    }
                }
            }
        }

        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    /// 双层菜单路由：默认 <5ms 弹出原生精简菜单；Shift+右键或点「显示更多选项」展开完整经典 Shell 扩展菜单
    fn handle_menu_request(
        hwnd: HWND,
        host_data: &mut HostWindowData,
        path: &Path,
        extended: bool,
    ) -> Result<NativeContextMenuResult, String> {
        let shift_down = unsafe { (GetKeyState(VK_SHIFT.0 as i32) as u16 & 0x8000) != 0 };
        let mut pt = POINT::default();
        unsafe {
            let _ = GetCursorPos(&mut pt);
        }

        if extended || shift_down {
            return show_classic_shell_menu_at(hwnd, host_data, path, true, pt);
        }

        show_fast_native_menu_at(hwnd, host_data, path, pt)
    }

    /// 向弹出菜单追加文本项
    unsafe fn append_text_item(hmenu: HMENU, id: usize, label: &str) {
        let wide = to_wide_null(label);
        let _ = AppendMenuW(hmenu, MF_STRING, id, PCWSTR(wide.as_ptr()));
    }

    /// 向弹出菜单追加分隔线
    unsafe fn append_separator(hmenu: HMENU) {
        let _ = AppendMenuW(hmenu, MF_SEPARATOR, 0, PCWSTR::null());
    }

    /// 极速（<5ms）Win32 原生精简菜单，覆盖 Windows 11 原生核心动作并支持按需展开经典完整菜单
    fn show_fast_native_menu_at(
        hwnd: HWND,
        host_data: &mut HostWindowData,
        path: &Path,
        pt: POINT,
    ) -> Result<NativeContextMenuResult, String> {
        let is_dir = std::fs::symlink_metadata(path)
            .map(|m| m.is_dir())
            .unwrap_or(false);
        let can_runas = supports_run_as_admin(path, is_dir);

        let selected = unsafe {
            let hmenu = CreatePopupMenu().map_err(|e| format!("创建弹出菜单失败: {e}"))?;
            let _hmenu_guard = HmenuGuard(hmenu);

            append_text_item(hmenu, FAST_CMD_OPEN, "打开(&O)");
            let _ = SetMenuDefaultItem(hmenu, FAST_CMD_OPEN as u32, 0);

            if can_runas {
                append_text_item(hmenu, FAST_CMD_RUNAS, "以管理员身份运行(&A)");
            }
            if is_dir {
                append_text_item(hmenu, FAST_CMD_TERMINAL, "在终端中打开(&T)");
            } else {
                append_text_item(hmenu, FAST_CMD_REVEAL, "打开文件所在位置(&I)");
            }

            append_separator(hmenu);
            append_text_item(hmenu, FAST_CMD_CUT, "剪切(&X)");
            append_text_item(hmenu, FAST_CMD_COPY, "复制(&C)");
            append_text_item(hmenu, FAST_CMD_COPY_PATH, "复制文件地址(&P)");

            append_separator(hmenu);
            append_text_item(hmenu, FAST_CMD_DELETE, "删除(&D)");
            append_text_item(hmenu, FAST_CMD_PROPERTIES, "属性(&R)");

            append_separator(hmenu);
            append_text_item(hmenu, FAST_CMD_MORE_OPTIONS, "显示更多选项(&M)...");

            host_data.menu_active.store(true, Ordering::Release);
            let _active_guard = ActiveMenuGuard(&host_data.menu_active);

            let _ = SetForegroundWindow(hwnd);
            let tpm_flags = (TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_LEFTALIGN).0;
            let cmd = TrackPopupMenuEx(hmenu, tpm_flags, pt.x, pt.y, hwnd, None);
            let _ = PostMessageW(hwnd, WM_NULL, WPARAM(0), LPARAM(0));
            cmd.0 as usize
        };

        if selected == 0 {
            return Ok(NativeContextMenuResult { invoked: false });
        }

        if selected == FAST_CMD_MORE_OPTIONS {
            return show_classic_shell_menu_at(hwnd, host_data, path, false, pt);
        }

        execute_fast_menu_command(hwnd, path, selected)?;
        Ok(NativeContextMenuResult { invoked: true })
    }

    /// 将前端动作枚举映射到 Win32 原生极速菜单命令 ID
    fn map_action_to_fast_cmd(action: ContextMenuAction) -> usize {
        match action {
            ContextMenuAction::Open => FAST_CMD_OPEN,
            ContextMenuAction::RunAsAdmin => FAST_CMD_RUNAS,
            ContextMenuAction::OpenTerminal => FAST_CMD_TERMINAL,
            ContextMenuAction::RevealInExplorer => FAST_CMD_REVEAL,
            ContextMenuAction::Cut => FAST_CMD_CUT,
            ContextMenuAction::Copy => FAST_CMD_COPY,
            ContextMenuAction::CopyPath => FAST_CMD_COPY_PATH,
            ContextMenuAction::Delete => FAST_CMD_DELETE,
            ContextMenuAction::Properties => FAST_CMD_PROPERTIES,
        }
    }

    /// 执行极速原生菜单选中的系统级动作
    fn execute_fast_menu_command(hwnd: HWND, path: &Path, cmd: usize) -> Result<(), String> {
        let path_str = path.to_string_lossy().to_string();
        match cmd {
            FAST_CMD_OPEN => {
                let wide_path = to_wide_null(&path_str);
                let verb = to_wide_null("open");
                let res = unsafe {
                    ShellExecuteW(
                        HWND::default(),
                        PCWSTR(verb.as_ptr()),
                        PCWSTR(wide_path.as_ptr()),
                        PCWSTR::null(),
                        PCWSTR::null(),
                        SW_SHOWNORMAL,
                    )
                };
                if (res.0 as isize) <= 32 {
                    return Err(format!("打开目标失败: {path_str}"));
                }
                Ok(())
            }
            FAST_CMD_RUNAS => {
                let wide_path = to_wide_null(&path_str);
                let verb = to_wide_null("runas");
                let res = unsafe {
                    ShellExecuteW(
                        HWND::default(),
                        PCWSTR(verb.as_ptr()),
                        PCWSTR(wide_path.as_ptr()),
                        PCWSTR::null(),
                        PCWSTR::null(),
                        SW_SHOWNORMAL,
                    )
                };
                if (res.0 as isize) <= 32 {
                    return Err(format!("以管理员身份运行失败: {path_str}"));
                }
                Ok(())
            }
            FAST_CMD_TERMINAL => shell_ops::open_folder_or_terminal(&path_str, true),
            FAST_CMD_REVEAL => {
                Command::new("explorer.exe")
                    .arg(format!("/select,\"{path_str}\""))
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                    .map_err(|e| format!("打开文件所在位置失败: {e}"))?;
                Ok(())
            }
            FAST_CMD_CUT => copy_path_to_shell_clipboard(hwnd, &path_str, true),
            FAST_CMD_COPY => copy_path_to_shell_clipboard(hwnd, &path_str, false),
            FAST_CMD_COPY_PATH => copy_unicode_text_to_clipboard(hwnd, &format!("\"{path_str}\"")),
            FAST_CMD_DELETE => move_path_to_recycle_bin(hwnd, &path_str),
            FAST_CMD_PROPERTIES => open_shell_properties_dialog(hwnd, &path_str),
            _ => Ok(()),
        }
    }

    /// 剪贴板会话自动关闭守卫（配合进程级剪贴板互斥锁使用）
    struct ClipboardCloseGuard;

    impl Drop for ClipboardCloseGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseClipboard();
            }
        }
    }

    /// 将文件路径按标准 Windows CF_HDROP + Preferred DropEffect 写入系统剪贴板（支持在资源管理器直接粘贴/剪切）
    fn copy_path_to_shell_clipboard(
        hwnd: HWND,
        path_str: &str,
        is_cut: bool,
    ) -> Result<(), String> {
        let wide_double = to_wide_double_null(path_str);
        let header_size = std::mem::size_of::<DROPFILES>();
        let total_bytes = header_size + wide_double.len() * std::mem::size_of::<u16>();

        let _clip_lock = shell_ops::lock_process_clipboard();
        unsafe {
            OpenClipboard(hwnd).map_err(|e| format!("打开系统剪贴板失败: {e}"))?;
            let _close_guard = ClipboardCloseGuard;
            let _ = EmptyClipboard();

            let hglobal = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total_bytes)
                .map_err(|e| format!("分配剪贴板内存失败: {e}"))?;
            let ptr = GlobalLock(hglobal) as *mut u8;
            if ptr.is_null() {
                let _ = GlobalFree(hglobal);
                return Err("锁定剪贴板内存失败".to_string());
            }

            let drop_files = ptr as *mut DROPFILES;
            (*drop_files).pFiles = header_size as u32;
            (*drop_files).fWide = true.into();
            std::ptr::copy_nonoverlapping(
                wide_double.as_ptr() as *const u8,
                ptr.add(header_size),
                wide_double.len() * std::mem::size_of::<u16>(),
            );
            let _ = GlobalUnlock(hglobal);

            if SetClipboardData(CF_HDROP_FMT, HANDLE(hglobal.0)).is_err() {
                let _ = GlobalFree(hglobal);
                return Err("写入剪贴板文件列表失败".to_string());
            }

            // 写入 Preferred DropEffect 标记区分复制与剪切
            let fmt_name = to_wide_null("Preferred DropEffect");
            let drop_effect_fmt = RegisterClipboardFormatW(PCWSTR(fmt_name.as_ptr()));
            if drop_effect_fmt != 0 {
                if let Ok(heffect) =
                    GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, std::mem::size_of::<u32>())
                {
                    let eptr = GlobalLock(heffect) as *mut u32;
                    if !eptr.is_null() {
                        *eptr = if is_cut {
                            DROPEFFECT_MOVE
                        } else {
                            DROPEFFECT_COPY
                        };
                        let _ = GlobalUnlock(heffect);
                        if SetClipboardData(drop_effect_fmt, HANDLE(heffect.0)).is_err() {
                            let _ = GlobalFree(heffect);
                        }
                    } else {
                        let _ = GlobalFree(heffect);
                    }
                }
            }
        }
        Ok(())
    }

    /// 将纯文本写入系统剪贴板（CF_UNICODETEXT）
    fn copy_unicode_text_to_clipboard(hwnd: HWND, text: &str) -> Result<(), String> {
        let wide = to_wide_null(text);
        let bytes = wide.len() * std::mem::size_of::<u16>();
        let _clip_lock = shell_ops::lock_process_clipboard();
        unsafe {
            OpenClipboard(hwnd).map_err(|e| format!("打开系统剪贴板失败: {e}"))?;
            let _close_guard = ClipboardCloseGuard;
            let _ = EmptyClipboard();
            let hglobal = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, bytes)
                .map_err(|e| format!("分配剪贴板文本内存失败: {e}"))?;
            let ptr = GlobalLock(hglobal) as *mut u16;
            if ptr.is_null() {
                let _ = GlobalFree(hglobal);
                return Err("锁定剪贴板文本内存失败".to_string());
            }
            std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
            let _ = GlobalUnlock(hglobal);
            if SetClipboardData(CF_UNICODETEXT_FMT, HANDLE(hglobal.0)).is_err() {
                let _ = GlobalFree(hglobal);
                return Err("写入剪贴板文本失败".to_string());
            }
        }
        Ok(())
    }

    /// 通过 SHFileOperationW 将目标安全移入系统回收站（支持撤销）
    fn move_path_to_recycle_bin(hwnd: HWND, path_str: &str) -> Result<(), String> {
        let wide_from = to_wide_double_null(path_str);
        let mut op = SHFILEOPSTRUCTW {
            hwnd,
            wFunc: FO_DELETE,
            pFrom: PCWSTR(wide_from.as_ptr()),
            pTo: PCWSTR::null(),
            fFlags: FOF_ALLOWUNDO.0 as u16,
            ..Default::default()
        };
        let code = unsafe { SHFileOperationW(&mut op) };
        if code != 0 && !op.fAnyOperationsAborted.as_bool() {
            return Err(format!("删除到回收站失败 (code={code})"));
        }
        Ok(())
    }

    /// 弹出 100% 原生 Windows 文件/目录「属性」对话框（无需 QueryContextMenu，毫秒级弹出）
    fn open_shell_properties_dialog(hwnd: HWND, path_str: &str) -> Result<(), String> {
        let verb = to_wide_null("properties");
        let wide_path = to_wide_null(path_str);
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_INVOKEIDLIST,
            hwnd,
            lpVerb: PCWSTR(verb.as_ptr()),
            lpFile: PCWSTR(wide_path.as_ptr()),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        unsafe {
            ShellExecuteExW(&mut info).map_err(|e| format!("打开系统属性对话框失败: {e}"))?;
        }
        Ok(())
    }

    /// 展开完整 Windows 经典 Shell 右键菜单（含全部第三方 COM Shell 扩展）
    fn show_classic_shell_menu_at(
        hwnd: HWND,
        host_data: &mut HostWindowData,
        path: &Path,
        extended: bool,
        pt: POINT,
    ) -> Result<NativeContextMenuResult, String> {
        let path_str = path.to_string_lossy();
        let wide_path = to_wide_null(&path_str);

        unsafe {
            let mut full_pidl: *mut ITEMIDLIST = null_mut();
            SHParseDisplayName(PCWSTR(wide_path.as_ptr()), None, &mut full_pidl, 0, None)
                .map_err(|e| format!("解析 Shell 路径失败: {e}"))?;
            let _pidl_guard = PidlGuard(full_pidl);

            let mut child_pidl: *mut ITEMIDLIST = null_mut();
            let parent_folder: IShellFolder = SHBindToParent(full_pidl, Some(&mut child_pidl))
                .map_err(|e| format!("绑定父级 Shell 目录失败: {e}"))?;
            if child_pidl.is_null() {
                return Err("获取目标子项 PIDL 失败".to_string());
            }

            let pidls = [child_pidl as *const ITEMIDLIST];
            let cm: IContextMenu = parent_folder
                .GetUIObjectOf(hwnd, &pidls, None)
                .map_err(|e| format!("获取系统右键菜单接口失败: {e}"))?;

            host_data.active_cm3 = cm.cast::<IContextMenu3>().ok();
            host_data.active_cm2 = cm.cast::<IContextMenu2>().ok();

            let hmenu = CreatePopupMenu().map_err(|e| format!("创建弹出菜单失败: {e}"))?;
            let _hmenu_guard = HmenuGuard(hmenu);

            let flags = build_query_context_menu_flags(extended);
            let query_res = cm.QueryContextMenu(hmenu, 0, ID_CMD_FIRST, ID_CMD_LAST, flags);
            if let Err(err) = query_res {
                host_data.active_cm3 = None;
                host_data.active_cm2 = None;
                return Err(format!("填充系统右键菜单失败: {err}"));
            }

            host_data.menu_active.store(true, Ordering::Release);
            let _active_guard = ActiveMenuGuard(&host_data.menu_active);

            let _ = SetForegroundWindow(hwnd);
            let tpm_flags = (TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_LEFTALIGN).0;
            let selected = TrackPopupMenuEx(hmenu, tpm_flags, pt.x, pt.y, hwnd, None);
            let _ = PostMessageW(hwnd, WM_NULL, WPARAM(0), LPARAM(0));

            let invoked = if selected.0 > 0 && (selected.0 as u32) >= ID_CMD_FIRST {
                let verb_offset = (selected.0 as u32) - ID_CMD_FIRST;
                let info = CMINVOKECOMMANDINFOEX {
                    cbSize: std::mem::size_of::<CMINVOKECOMMANDINFOEX>() as u32,
                    fMask: SEE_MASK_UNICODE | CMIC_MASK_PTINVOKE,
                    hwnd,
                    lpVerb: PCSTR(verb_offset as usize as *const u8),
                    lpVerbW: PCWSTR(verb_offset as usize as *const u16),
                    nShow: SW_SHOWNORMAL.0,
                    ptInvoke: pt,
                    ..Default::default()
                };
                cm.InvokeCommand(
                    &info as *const CMINVOKECOMMANDINFOEX as *const CMINVOKECOMMANDINFO,
                )
                .map_err(|e| format!("执行系统右键菜单命令失败: {e}"))?;
                true
            } else {
                false
            };

            host_data.active_cm3 = None;
            host_data.active_cm2 = None;
            Ok(NativeContextMenuResult { invoked })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn rejects_empty_and_url_paths() {
        assert!(normalize_context_menu_path("").is_err());
        assert!(normalize_context_menu_path("   ").is_err());
        assert!(normalize_context_menu_path("https://example.com").is_err());
        assert!(normalize_context_menu_path("http://localhost:8080").is_err());
        assert!(normalize_context_menu_path("mailto:test@example.com").is_err());
    }

    #[test]
    fn rejects_nonexistent_local_path() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let missing = std::env::temp_dir().join(format!("deck-pane-missing-{nonce}"));
        assert!(normalize_context_menu_path(&missing.to_string_lossy()).is_err());
    }

    #[test]
    fn normalizes_existing_temp_dir_and_strips_extended_prefix() {
        let dir = std::env::temp_dir();
        let raw = dir.to_string_lossy().to_string();
        let normalized = normalize_context_menu_path(&raw).expect("临时目录应校验通过");
        assert!(normalized.exists());

        #[cfg(windows)]
        {
            let prefixed = format!(r"\\?\{}", normalized.to_string_lossy());
            let stripped =
                normalize_context_menu_path(&prefixed).expect("应能剥离盘符前的 \\\\?\\ 前缀");
            assert!(!stripped.to_string_lossy().starts_with(r"\\?\"));
        }
    }

    #[test]
    fn builds_query_flags_with_optional_extended_verbs() {
        let base = build_query_context_menu_flags(false);
        let ext = build_query_context_menu_flags(true);
        assert_eq!(base, 0x0004);
        assert_eq!(ext, 0x0104);
    }

    #[test]
    fn detects_run_as_admin_candidates() {
        assert!(supports_run_as_admin(Path::new("C:\\app\\tool.exe"), false));
        assert!(supports_run_as_admin(Path::new("C:\\app\\run.BAT"), false));
        assert!(supports_run_as_admin(Path::new("C:\\app\\app.lnk"), false));
        assert!(!supports_run_as_admin(Path::new("C:\\app\\doc.txt"), false));
        assert!(!supports_run_as_admin(Path::new("C:\\app\\tool.exe"), true));
    }

    #[test]
    fn serializes_context_menu_action_as_camel_case() {
        let serialized =
            serde_json::to_string(&ContextMenuAction::RevealInExplorer).expect("动作应可序列化");
        assert_eq!(serialized, "\"revealInExplorer\"");

        let parsed: ContextMenuAction =
            serde_json::from_str("\"runAsAdmin\"").expect("应能反序列化 camelCase 动作");
        assert_eq!(parsed, ContextMenuAction::RunAsAdmin);
    }

    #[test]
    fn rejects_invalid_paths_before_executing_action() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("应能创建测试 runtime");
        let url_res = rt.block_on(execute_context_menu_action_async(
            "https://example.com",
            ContextMenuAction::Open,
        ));
        assert!(url_res.is_err());

        let empty_res = rt.block_on(execute_context_menu_action_async(
            "   ",
            ContextMenuAction::CopyPath,
        ));
        assert!(empty_res.is_err());
    }
}
