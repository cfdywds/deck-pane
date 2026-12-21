// Win32 Shell 启动、桌面图标崩溃保护、网页元数据抓取与保险箱剪贴板隔离模块
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use serde::Deserialize;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// Windows 静默创建进程标志（隐藏控制台黑框）
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Explorer 桌面视图切换桌面图标显示状态的 WM_COMMAND 参数
#[cfg(windows)]
const CMD_TOGGLE_DESKTOP_ICONS: usize = 0x7402;

/// CF_UNICODETEXT 标准剪贴板格式常量
#[cfg(windows)]
const CF_UNICODETEXT_FMT: u32 = 13;

/// 网页元数据抓取最大响应体大小（256 KB）
const MAX_METADATA_BODY_BYTES: usize = 256 * 1024;

/// 网页链接元数据结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UrlMetadata {
    pub url: String,
    pub title: Option<String>,
    pub icon_url: Option<String>,
}

/// 将字符串转换为以 NUL 结尾的 UTF-16 宽字符序列
#[cfg(windows)]
pub(crate) fn to_wide_null(text: &str) -> Vec<u16> {
    let mut wide: Vec<u16> = text.encode_utf16().collect();
    wide.push(0);
    wide
}

/// 写入或清除“桌面图标已被本程序隐藏”的崩溃恢复标记文件
pub fn mark_icons_hidden_flag(flag_file: &Path, hidden: bool) -> std::io::Result<()> {
    if hidden {
        if let Some(parent) = flag_file.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(flag_file, "hidden")?;
    } else if flag_file.exists() {
        fs::remove_file(flag_file)?;
    }
    Ok(())
}

/// 在 Windows 桌面宿主窗口（Progman / WorkerW）中定位 SHELLDLL_DefView 与 SysListView32
#[cfg(windows)]
fn find_desktop_icon_windows() -> Option<(
    windows::Win32::Foundation::HWND,
    windows::Win32::Foundation::HWND,
)> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, FindWindowExW, FindWindowW};

    let progman_name = to_wide_null("Progman");
    let def_view_name = to_wide_null("SHELLDLL_DefView");
    let listview_name = to_wide_null("SysListView32");

    unsafe {
        if let Ok(progman) = FindWindowW(PCWSTR(progman_name.as_ptr()), PCWSTR::null()) {
            if !progman.0.is_null() {
                if let Ok(def_view) = FindWindowExW(
                    progman,
                    HWND::default(),
                    PCWSTR(def_view_name.as_ptr()),
                    PCWSTR::null(),
                ) {
                    if !def_view.0.is_null() {
                        if let Ok(listview) = FindWindowExW(
                            def_view,
                            HWND::default(),
                            PCWSTR(listview_name.as_ptr()),
                            PCWSTR::null(),
                        ) {
                            if !listview.0.is_null() {
                                return Some((def_view, listview));
                            }
                        }
                    }
                }
            }
        }

        // Win10/11 动态壁纸或切换桌面后，SHELLDLL_DefView 可能位于顶层 WorkerW 下
        struct SearchCtx {
            def_view_name: Vec<u16>,
            listview_name: Vec<u16>,
            found: Option<(HWND, HWND)>,
        }

        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let ctx = &mut *(lparam.0 as *mut SearchCtx);
            if let Ok(def_view) = FindWindowExW(
                hwnd,
                HWND::default(),
                PCWSTR(ctx.def_view_name.as_ptr()),
                PCWSTR::null(),
            ) {
                if !def_view.0.is_null() {
                    if let Ok(listview) = FindWindowExW(
                        def_view,
                        HWND::default(),
                        PCWSTR(ctx.listview_name.as_ptr()),
                        PCWSTR::null(),
                    ) {
                        if !listview.0.is_null() {
                            ctx.found = Some((def_view, listview));
                            return BOOL(0);
                        }
                    }
                }
            }
            BOOL(1)
        }

        let mut ctx = SearchCtx {
            def_view_name,
            listview_name,
            found: None,
        };
        let _ = EnumWindows(Some(enum_proc), LPARAM(&raw mut ctx as isize));
        ctx.found
    }
}

/// 执行系统桌面图标显示或隐藏操作
#[cfg(windows)]
fn apply_desktop_icons_hidden(hidden: bool) -> Result<(), String> {
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        IsWindowVisible, SendMessageTimeoutW, ShowWindow, SEND_MESSAGE_TIMEOUT_FLAGS,
        SMTO_ABORTIFHUNG, SMTO_BLOCK, SW_HIDE, SW_SHOW, WM_COMMAND,
    };

    let (def_view, listview) = find_desktop_icon_windows()
        .ok_or_else(|| "未找到系统桌面图标容器窗口 (SHELLDLL_DefView)".to_string())?;

    unsafe {
        let visible = IsWindowVisible(listview).as_bool();
        if (hidden && visible) || (!hidden && !visible) {
            // 跨进程 SendMessage 会在 explorer 忙或挂起时无限阻塞调用线程，
            // 必须用带超时的版本：目标无响应就立刻放弃，交给调用方决定重试
            let mut result: usize = 0;
            let flags = SEND_MESSAGE_TIMEOUT_FLAGS(SMTO_ABORTIFHUNG.0 | SMTO_BLOCK.0);
            let sent = SendMessageTimeoutW(
                def_view,
                WM_COMMAND,
                WPARAM(CMD_TOGGLE_DESKTOP_ICONS),
                LPARAM(0),
                flags,
                1500,
                Some(&mut result),
            );
            if sent.0 == 0 {
                return Err("系统桌面（explorer）无响应，已跳过桌面图标切换".to_string());
            }
            let still_visible = IsWindowVisible(listview).as_bool();
            if hidden && still_visible {
                let _ = ShowWindow(listview, SW_HIDE);
            } else if !hidden && !still_visible {
                let _ = ShowWindow(listview, SW_SHOW);
            }
        }
    }
    Ok(())
}

/// 非 Windows 平台桌面图标控制占位实现
#[cfg(not(windows))]
fn apply_desktop_icons_hidden(_hidden: bool) -> Result<(), String> {
    Ok(())
}

/// 切换系统桌面图标隐藏/显示状态，并维护崩溃恢复脏标记
pub fn set_desktop_icons_hidden(flag_file: &Path, hidden: bool) -> Result<(), String> {
    if hidden {
        // 先落盘脏标记再隐藏图标，确保异常退出后下次启动能自动还原
        mark_icons_hidden_flag(flag_file, true)
            .map_err(|e| format!("写入图标保护标记失败: {e}"))?;
        if let Err(err) = apply_desktop_icons_hidden(true) {
            let _ = mark_icons_hidden_flag(flag_file, false);
            return Err(err);
        }
        Ok(())
    } else {
        apply_desktop_icons_hidden(false)?;
        mark_icons_hidden_flag(flag_file, false)
            .map_err(|e| format!("清理图标保护标记失败: {e}"))?;
        Ok(())
    }
}

/// 使用可注入恢复回调检查并还原脏标记状态（便于单元测试与启动自愈复用）
pub fn restore_desktop_icons_if_dirty_with<F>(
    flag_file: &Path,
    restore_fn: F,
) -> Result<bool, String>
where
    F: FnOnce() -> Result<(), String>,
{
    if !flag_file.exists() {
        return Ok(false);
    }
    restore_fn()?;
    mark_icons_hidden_flag(flag_file, false).map_err(|e| format!("清理图标保护标记失败: {e}"))?;
    Ok(true)
}

/// 若存在上次未清理的隐藏脏标记，则自动还原系统桌面图标并清除标记
pub fn restore_desktop_icons_if_dirty(flag_file: &Path) -> Result<bool, String> {
    restore_desktop_icons_if_dirty_with(flag_file, || apply_desktop_icons_hidden(false))
}

/// 安全拆分命令行参数字符串（支持双引号、单引号与转义引号，兼容 Windows 尾随反斜杠目录引号）
pub fn split_command_args(input: &str) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut in_double = false;
    let mut in_single = false;
    let mut has_token = false;
    let chars: Vec<char> = input.chars().collect();
    let mut i: usize = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch == '\\' {
            if let Some(&next_ch) = chars.get(i + 1) {
                if next_ch == '"' && !in_single {
                    let after_quote = chars.get(i + 2).copied();
                    let is_closing_windows_path =
                        in_double && after_quote.map(char::is_whitespace).unwrap_or(true);
                    if !is_closing_windows_path {
                        current.push('"');
                        i += 2;
                        has_token = true;
                        continue;
                    }
                }
                if next_ch == '\'' && in_single {
                    let after_quote = chars.get(i + 2).copied();
                    let is_closing = after_quote.map(char::is_whitespace).unwrap_or(true);
                    if !is_closing {
                        current.push('\'');
                        i += 2;
                        has_token = true;
                        continue;
                    }
                }
            }
            current.push(ch);
            has_token = true;
            i += 1;
            continue;
        }

        if ch == '"' && !in_single {
            in_double = !in_double;
            has_token = true;
            i += 1;
            continue;
        }

        if ch == '\'' && !in_double {
            in_single = !in_single;
            has_token = true;
            i += 1;
            continue;
        }

        if ch.is_whitespace() && !in_double && !in_single {
            if has_token {
                args.push(std::mem::take(&mut current));
                has_token = false;
            }
            i += 1;
            continue;
        }

        current.push(ch);
        has_token = true;
        i += 1;
    }

    if in_double || in_single {
        return Err("命令行参数存在未闭合的引号".to_string());
    }

    if has_token {
        args.push(current);
    }

    Ok(args)
}

/// 校验带大括号的 Windows CLSID 文本（格式：`{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}`，仅允许十六进制与连字符）
fn is_valid_clsid_braced(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.len() != 38 || bytes[0] != b'{' || bytes[37] != b'}' {
        return false;
    }
    for (idx, &b) in bytes[1..37].iter().enumerate() {
        let is_dash_pos = matches!(idx, 8 | 13 | 18 | 23);
        if is_dash_pos {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

/// 从 `shell:::{CLSID}` 或 `::{CLSID}` 中提取受信任的规范化大写 `{CLSID}`；
/// 仅放行 `WINDOWS_DESKTOP_SYSTEM_ICONS` 白名单内的标准桌面系统应用，其余返回 None
pub fn extract_shell_clsid(path: &str) -> Option<String> {
    let trimmed = path.trim();
    let lower = trimmed.to_ascii_lowercase();
    let clsid_slice = if lower.starts_with("shell:::") {
        trimmed.get("shell:::".len()..).unwrap_or("")
    } else if trimmed.starts_with("::") {
        trimmed.get(2..).unwrap_or("")
    } else {
        return None;
    };
    if !is_valid_clsid_braced(clsid_slice) {
        return None;
    }
    let normalized = clsid_slice.to_ascii_uppercase();
    if !WINDOWS_DESKTOP_SYSTEM_ICONS
        .iter()
        .any(|(allowed, _, _)| *allowed == normalized)
    {
        return None;
    }
    Some(normalized)
}

/// 判断目标路径是否为合法且受信任的 Windows Shell 虚拟命名空间路径（如回收站 `shell:::{645FF040-...}`）
pub fn is_shell_namespace_path(path: &str) -> bool {
    extract_shell_clsid(path).is_some()
}

/// 构造标准 `shell:::{CLSID}` 路径字符串（供 Explorer / ShellExecuteW 直接打开）
pub fn canonical_shell_namespace_path(clsid: &str) -> String {
    format!("shell:::{clsid}")
}

/// 将指定闭包投递到常驻预热的 Win32 Shell STA 线程执行（保持 COM 代理热连接并禁用 OLE1 DDE 广播卡顿）
#[cfg(windows)]
mod shell_launcher_sta {
    use super::to_wide_null;
    use super::CREATE_NO_WINDOW;
    use std::collections::VecDeque;
    use std::fs;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::sync::{Arc, Mutex, OnceLock};
    use std::time::{Duration, Instant};
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        ILCreateFromPathW, ILFree, SEE_MASK_FLAG_NO_UI, SHELLEXECUTEINFOW, SHGetDesktopFolder,
        SHOpenFolderAndSelectItems, ShellExecuteExW, ShellExecuteW,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, DispatchMessageW, GetMessageW, PeekMessageW, PostThreadMessageW,
        TranslateMessage, ASFW_ANY, MSG, PM_NOREMOVE, SW_SHOWNORMAL, WM_APP,
    };

    /// 唤醒常驻 Shell STA 工作线程消费队列的自定义线程消息
    const WM_APP_SHELL_LAUNCH: u32 = WM_APP + 57;
    /// 未安装 Windows Terminal 时的负缓存有效期（避免每次点击遍历整个 PATH，同时允许新装后自动恢复）
    const WT_NEGATIVE_CACHE_TTL: Duration = Duration::from_secs(60);

    pub(super) enum ShellStaJob {
        OpenDirectory(String),
        RevealFile(PathBuf),
        OpenNamespaceClsid {
            clsid: String,
            working_dir: Option<String>,
        },
        Warmup,
    }

    struct QueuedJob {
        job: ShellStaJob,
        reply: Box<dyn FnOnce(Result<(), String>) + Send>,
    }

    struct ShellStaWorker {
        thread_id: u32,
        queue: Arc<Mutex<VecDeque<QueuedJob>>>,
    }

    struct ComStaInitGuard {
        should_uninit: bool,
    }

    impl ComStaInitGuard {
        fn init() -> Self {
            let hr = unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
            };
            Self {
                should_uninit: hr.is_ok(),
            }
        }
    }

    impl Drop for ComStaInitGuard {
        fn drop(&mut self) {
            if self.should_uninit {
                unsafe {
                    CoUninitialize();
                }
            }
        }
    }

    struct ShellPidlGuard(*mut ITEMIDLIST);

    impl Drop for ShellPidlGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    ILFree(Some(self.0 as *const ITEMIDLIST));
                }
            }
        }
    }

    struct WtExecutableCache {
        path: Option<PathBuf>,
        checked_at: Option<Instant>,
    }

    static SHELL_STA_WORKER: OnceLock<Result<ShellStaWorker, String>> = OnceLock::new();
    static WT_EXE_CACHE: OnceLock<Mutex<WtExecutableCache>> = OnceLock::new();
    static CMD_EXE_CACHE: OnceLock<PathBuf> = OnceLock::new();

    /// 显式放行前台焦点锁，确保被跨进程唤醒的 Explorer / Windows Terminal 瞬间置顶聚焦
    pub(super) fn allow_foreground_activation() {
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
    }

    fn execute_job_on_current_thread(job: ShellStaJob) -> Result<(), String> {
        match job {
            ShellStaJob::Warmup => Ok(()),
            ShellStaJob::OpenDirectory(dir_path) => open_directory_in_shell(&dir_path),
            ShellStaJob::RevealFile(file_path) => reveal_file_in_shell(&file_path),
            ShellStaJob::OpenNamespaceClsid { clsid, working_dir } => {
                super::open_shell_namespace_clsid_direct(&clsid, working_dir.as_deref())
            }
        }
    }

    fn open_directory_in_shell(dir_path: &str) -> Result<(), String> {
        allow_foreground_activation();
        let verb_open = to_wide_null("open");
        let wide_dir = to_wide_null(dir_path);
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_FLAG_NO_UI,
            hwnd: HWND::default(),
            lpVerb: PCWSTR(verb_open.as_ptr()),
            lpFile: PCWSTR(wide_dir.as_ptr()),
            lpParameters: PCWSTR::null(),
            lpDirectory: PCWSTR::null(),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        if unsafe { ShellExecuteExW(&mut info) }.is_ok() {
            return Ok(());
        }

        // 极端注册表定制环境下降级尝试 explore 动词，最后兜底 explorer.exe 子进程
        let verb_explore = to_wide_null("explore");
        let res = unsafe {
            ShellExecuteW(
                HWND::default(),
                PCWSTR(verb_explore.as_ptr()),
                PCWSTR(wide_dir.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (res.0 as isize) > 32 {
            return Ok(());
        }

        Command::new("explorer.exe")
            .arg(dir_path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("打开目录失败: {e}"))
    }

    fn reveal_file_in_shell(file_path: &Path) -> Result<(), String> {
        allow_foreground_activation();
        let path_str = file_path.to_string_lossy();
        let wide_path = to_wide_null(&path_str);
        unsafe {
            let pidl = ILCreateFromPathW(PCWSTR(wide_path.as_ptr()));
            if !pidl.is_null() {
                let _guard = ShellPidlGuard(pidl);
                if SHOpenFolderAndSelectItems(pidl as *const ITEMIDLIST, None, 0).is_ok() {
                    return Ok(());
                }
            }
        }

        // 特殊路径 PIDL 解析失败时使用 raw_arg 安全降级，避免空格/逗号/引号转义破坏参数
        let raw_select = format!("/select,\"{}\"", path_str.replace('"', ""));
        Command::new("explorer.exe")
            .raw_arg(&raw_select)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("打开资源管理器失败: {e}"))
    }

    fn drain_worker_queue(queue: &Mutex<VecDeque<QueuedJob>>) {
        loop {
            let next = match queue.lock() {
                Ok(mut guard) => guard.pop_front(),
                Err(poisoned) => poisoned.into_inner().pop_front(),
            };
            let Some(item) = next else {
                break;
            };
            // 隔离单次任务 panic，防止常驻 Shell STA 线程意外退出导致后续投递失效
            let result = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                execute_job_on_current_thread(item.job)
            })) {
                Ok(res) => res,
                Err(_) => Err("打开目标时发生内部异常".to_string()),
            };
            (item.reply)(result);
        }
    }

    /// 兜底在独立短生命周期 STA 线程排空任务队列，避免阻塞或污染调用方（尤其是 Tokio 异步工作线程）的 COM 状态
    fn spawn_fallback_drain(queue: Arc<Mutex<VecDeque<QueuedJob>>>) {
        let thread_queue = Arc::clone(&queue);
        if std::thread::Builder::new()
            .name("deck-pane-shell-fallback".to_string())
            .spawn(move || {
                let _com = ComStaInitGuard::init();
                drain_worker_queue(&thread_queue);
            })
            .is_err()
        {
            let mut guard = match queue.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            while let Some(item) = guard.pop_front() {
                (item.reply)(Err("启动 Shell 兜底线程失败".to_string()));
            }
        }
    }

    fn spawn_fallback_single<F>(job: ShellStaJob, reply: F)
    where
        F: FnOnce(Result<(), String>) + Send + 'static,
    {
        let queue = Arc::new(Mutex::new(VecDeque::from([QueuedJob {
            job,
            reply: Box::new(reply),
        }])));
        spawn_fallback_drain(queue);
    }

    fn ensure_worker() -> Result<&'static ShellStaWorker, String> {
        let init_res = SHELL_STA_WORKER.get_or_init(|| {
            let queue = Arc::new(Mutex::new(VecDeque::<QueuedJob>::new()));
            let worker_queue = Arc::clone(&queue);
            let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<u32>(1);

            std::thread::Builder::new()
                .name("deck-pane-shell-sta".to_string())
                .spawn(move || {
                    let _com = ComStaInitGuard::init();
                    // 立即初始化线程 Win32 消息队列，保证握手返回后 PostThreadMessageW 100% 可达
                    let mut init_msg = MSG::default();
                    unsafe {
                        let _ = PeekMessageW(&mut init_msg, HWND::default(), 0, 0, PM_NOREMOVE);
                    }
                    let tid = unsafe { GetCurrentThreadId() };
                    let _ = ready_tx.send(tid);

                    // 预热 shell32 桌面根命名空间缓存，消除首次点击冷启动抖动
                    unsafe {
                        let _ = SHGetDesktopFolder();
                    }
                    drain_worker_queue(&worker_queue);

                    let mut msg = MSG::default();
                    while unsafe { GetMessageW(&mut msg, HWND::default(), 0, 0) }.0 > 0 {
                        if msg.message == WM_APP_SHELL_LAUNCH {
                            drain_worker_queue(&worker_queue);
                        } else {
                            unsafe {
                                let _ = TranslateMessage(&msg);
                                DispatchMessageW(&msg);
                            }
                        }
                    }
                })
                .map_err(|e| format!("启动常驻 Shell STA 线程失败: {e}"))?;

            let thread_id = ready_rx
                .recv()
                .map_err(|e| format!("等待 Shell STA 线程就绪失败: {e}"))?;
            Ok(ShellStaWorker { thread_id, queue })
        });

        init_res.as_ref().map_err(Clone::clone)
    }

    pub(super) fn dispatch_with_callback<F>(job: ShellStaJob, reply: F)
    where
        F: FnOnce(Result<(), String>) + Send + 'static,
    {
        match ensure_worker() {
            Ok(worker) => {
                {
                    let mut guard = match worker.queue.lock() {
                        Ok(g) => g,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    guard.push_back(QueuedJob {
                        job,
                        reply: Box::new(reply),
                    });
                }
                let posted = unsafe {
                    PostThreadMessageW(
                        worker.thread_id,
                        WM_APP_SHELL_LAUNCH,
                        WPARAM(0),
                        LPARAM(0),
                    )
                };
                if posted.is_err() {
                    // 工作线程异常退出时交由独立 STA 线程兜底排空队列，既杜绝调用方悬挂也不污染 Tokio 线程
                    spawn_fallback_drain(Arc::clone(&worker.queue));
                }
            }
            Err(_) => {
                spawn_fallback_single(job, reply);
            }
        }
    }

    pub(super) fn execute_sync(job: ShellStaJob) -> Result<(), String> {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        dispatch_with_callback(job, move |res| {
            let _ = tx.send(res);
        });
        rx.recv()
            .map_err(|e| format!("等待 Shell 打开结果异常: {e}"))?
    }

    pub(super) async fn execute_async(job: ShellStaJob) -> Result<(), String> {
        // 仅在首次冷启动尚未初始化常驻线程时走 spawn_blocking 握手，热路径零额外线程切换
        if SHELL_STA_WORKER.get().is_none() {
            let _ = tokio::task::spawn_blocking(ensure_worker).await;
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        dispatch_with_callback(job, move |res| {
            let _ = tx.send(res);
        });
        rx.await
            .map_err(|e| format!("等待 Shell 打开结果异常: {e}"))?
    }

    fn probe_wt_executable() -> Option<PathBuf> {
        // 优先命中固定 App Execution Alias 路径，避免遍历数十个 PATH 目录产生慢盘 I/O
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            let alias = PathBuf::from(local_app_data)
                .join("Microsoft")
                .join("WindowsApps")
                .join("wt.exe");
            if fs::symlink_metadata(&alias).is_ok_and(|m| !m.is_dir()) {
                return Some(alias);
            }
        }
        if let Some(path_var) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_var) {
                if dir.as_os_str().is_empty() {
                    continue;
                }
                let candidate = dir.join("wt.exe");
                if fs::symlink_metadata(&candidate).is_ok_and(|m| !m.is_dir()) {
                    return Some(candidate);
                }
            }
        }
        None
    }

    fn resolve_cached_wt_executable() -> Option<PathBuf> {
        let cache = WT_EXE_CACHE.get_or_init(|| {
            Mutex::new(WtExecutableCache {
                path: None,
                checked_at: None,
            })
        });
        let mut guard = match cache.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(existing) = &guard.path {
            return Some(existing.clone());
        }
        if let Some(checked_at) = guard.checked_at {
            if checked_at.elapsed() < WT_NEGATIVE_CACHE_TTL {
                return None;
            }
        }
        let probed = probe_wt_executable();
        guard.path = probed.clone();
        guard.checked_at = Some(Instant::now());
        probed
    }

    fn invalidate_cached_wt_executable() {
        if let Some(cache) = WT_EXE_CACHE.get() {
            let mut guard = match cache.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.path = None;
            guard.checked_at = Some(Instant::now());
        }
    }

    fn resolve_cached_cmd_executable() -> &'static Path {
        CMD_EXE_CACHE
            .get_or_init(|| {
                if let Some(comspec) = std::env::var_os("COMSPEC") {
                    let candidate = PathBuf::from(&comspec);
                    if !candidate.as_os_str().is_empty() && fs::metadata(&candidate).is_ok() {
                        return candidate;
                    }
                }
                if let Some(sys_root) = std::env::var_os("SystemRoot") {
                    let candidate = PathBuf::from(sys_root).join("System32").join("cmd.exe");
                    if fs::metadata(&candidate).is_ok() {
                        return candidate;
                    }
                }
                PathBuf::from("cmd.exe")
            })
            .as_path()
    }

    /// 使用缓存的终端绝对路径极速拉起终端（省去重复 PATH 扫描，异常自动失效回退 cmd.exe）
    pub(super) fn spawn_terminal_in_dir(dir: &Path) -> Result<(), String> {
        allow_foreground_activation();
        if let Some(wt_exe) = resolve_cached_wt_executable() {
            match Command::new(&wt_exe)
                .arg("-d")
                .arg(dir)
                .current_dir(dir)
                .spawn()
            {
                Ok(_) => return Ok(()),
                Err(_) => {
                    invalidate_cached_wt_executable();
                }
            }
        }

        Command::new(resolve_cached_cmd_executable())
            .arg("/K")
            .current_dir(dir)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("打开终端失败: {e}"))
    }

    pub(super) fn prewarm() {
        let _ = resolve_cached_wt_executable();
        let _ = resolve_cached_cmd_executable();
        dispatch_with_callback(ShellStaJob::Warmup, |_| {});
    }
}

/// 后台静默预热常驻 Shell STA 发射器与终端可执行文件缓存，消除首次点击冷启动耗时
pub fn prewarm_shell_launcher() {
    #[cfg(windows)]
    {
        shell_launcher_sta::prewarm();
    }
}

/// 规范化本地文件/目录路径（统一反斜杠、对常规长度路径剥离 `\\?\` 前缀并修正盘符根与尾部冗余分隔符，避免 Win32 Shell API 与 wt.exe 解析退化）
pub(crate) fn normalize_local_target_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let unified = if trimmed.contains('/') {
        trimmed.replace('/', "\\")
    } else {
        trimmed.to_string()
    };
    // 常规长度（<= MAX_PATH）路径剥离 `\\?\` 与 `\\?\UNC\`，兼容 ShellExecuteExW / ILCreateFromPathW / wt.exe
    let clean = if let Some(rest) = unified.strip_prefix(r"\\?\UNC\") {
        let unc = format!(r"\\{rest}");
        if unc.encode_utf16().count() < 260 {
            unc
        } else {
            unified
        }
    } else if let Some(rest) = unified.strip_prefix(r"\\?\") {
        if rest.encode_utf16().count() < 260 {
            rest.to_string()
        } else {
            unified
        }
    } else {
        unified
    };
    let bytes = clean.as_bytes();
    if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return format!("{clean}\\");
    }
    let stripped = clean.trim_end_matches('\\');
    if stripped.is_empty() {
        return if clean.starts_with("\\\\") {
            "\\\\".to_string()
        } else {
            "\\".to_string()
        };
    }
    let s_bytes = stripped.as_bytes();
    if (s_bytes.len() == 2 && s_bytes[0].is_ascii_alphabetic() && s_bytes[1] == b':')
        || (s_bytes.len() == 6
            && stripped.starts_with(r"\\?\")
            && s_bytes[4].is_ascii_alphabetic()
            && s_bytes[5] == b':')
    {
        return format!("{stripped}\\");
    }
    stripped.to_string()
}

/// 统一打开已通过校验的 Windows Shell 虚拟系统应用（直连执行实现，供 STA 工作线程复用）
#[cfg(windows)]
fn open_shell_namespace_clsid_direct(clsid: &str, working_dir: Option<&str>) -> Result<(), String> {
    shell_launcher_sta::allow_foreground_activation();
    let shell_uri = canonical_shell_namespace_path(clsid);
    if shell_open_target(&shell_uri, working_dir).is_ok() {
        return Ok(());
    }
    Command::new("explorer.exe")
        .arg(&shell_uri)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("打开系统应用失败: {e}"))
}

/// 统一打开已通过校验的 Windows Shell 虚拟系统应用（优先常驻 STA ShellExecuteW，失败时回退 explorer.exe）
#[cfg(windows)]
fn open_shell_namespace_clsid(clsid: &str, working_dir: Option<&str>) -> Result<(), String> {
    shell_launcher_sta::execute_sync(shell_launcher_sta::ShellStaJob::OpenNamespaceClsid {
        clsid: clsid.to_string(),
        working_dir: working_dir.map(str::to_string),
    })
}

/// 判断目标路径是否应交由 Windows ShellExecuteW("open") 启动（如 .lnk、.url、文档文件及 Shell 虚拟系统应用）
pub fn should_use_shell_open(path: &str, args: Option<&str>, silent: bool) -> bool {
    let has_args = args.map(|value| !value.trim().is_empty()).unwrap_or(false);
    if silent || has_args {
        return false;
    }

    let trimmed = path.trim();
    if trimmed.is_empty() {
        return false;
    }

    if is_shell_namespace_path(trimmed) {
        return true;
    }

    let ext = Path::new(trimmed)
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if ext.is_empty() {
        return false;
    }

    !matches!(ext.as_str(), "exe" | "bat" | "cmd" | "com" | "ps1")
}

/// 通过 Windows ShellExecuteW("open") 打开快捷方式、网址捷径或文档文件
#[cfg(windows)]
fn shell_open_target(path: &str, working_dir: Option<&str>) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let operation = to_wide_null("open");
    let file = to_wide_null(path);
    let dir_wide = working_dir
        .map(str::trim)
        .filter(|dir| !dir.is_empty())
        .map(to_wide_null);
    let dir_ptr = dir_wide
        .as_ref()
        .map_or(PCWSTR::null(), |dir| PCWSTR(dir.as_ptr()));

    let result = unsafe {
        ShellExecuteW(
            HWND::default(),
            PCWSTR(operation.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR::null(),
            dir_ptr,
            SW_SHOWNORMAL,
        )
    };
    let code = result.0 as isize;
    if code <= 32 {
        return Err(format!("Shell 启动失败 (code={code})"));
    }
    Ok(())
}

/// 使用系统默认浏览器打开外部 http/https 链接（严格限制协议，杜绝任意命令执行）
pub fn open_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    let lowered = trimmed.to_ascii_lowercase();
    if !(lowered.starts_with("http://") || lowered.starts_with("https://")) {
        return Err("仅允许打开 http/https 链接".to_string());
    }
    if trimmed
        .chars()
        .any(|ch| ch.is_control() || ch == '"' || ch == '\'' || ch == '\r' || ch == '\n')
    {
        return Err("链接包含非法字符，已拒绝打开".to_string());
    }

    #[cfg(windows)]
    {
        shell_open_target(trimmed, None)
    }

    #[cfg(not(windows))]
    {
        Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map(|_| ())
            .map_err(|err| format!("打开系统浏览器失败: {err}"))
    }
}

/// 启动自研工具或脚本（支持工作目录、带引号参数、PowerShell 脚本及快捷方式/文档 Shell 打开）
pub fn launch_program(
    path: &str,
    args: Option<&str>,
    working_dir: Option<&str>,
    silent: bool,
) -> Result<(), String> {
    let trimmed_path = path.trim();
    if trimmed_path.is_empty() {
        return Err("启动路径不能为空".to_string());
    }

    #[cfg(windows)]
    if let Some(clsid) = extract_shell_clsid(trimmed_path) {
        return open_shell_namespace_clsid(&clsid, working_dir);
    }

    #[cfg(windows)]
    if should_use_shell_open(trimmed_path, args, silent) {
        return shell_open_target(trimmed_path, working_dir);
    }

    let ext = Path::new(trimmed_path)
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();

    #[cfg(windows)]
    let mut cmd = if ext == "ps1" {
        let mut ps_cmd = Command::new("powershell.exe");
        ps_cmd.args(["-ExecutionPolicy", "Bypass", "-File", trimmed_path]);
        ps_cmd
    } else {
        Command::new(trimmed_path)
    };

    #[cfg(not(windows))]
    let mut cmd = {
        let _ = ext;
        Command::new(trimmed_path)
    };

    if let Some(arg_str) = args {
        let trimmed_args = arg_str.trim();
        if !trimmed_args.is_empty() {
            let parts = split_command_args(trimmed_args)?;
            cmd.args(parts);
        }
    }

    if let Some(dir) = working_dir {
        let trimmed_dir = dir.trim();
        if !trimmed_dir.is_empty() {
            cmd.current_dir(trimmed_dir);
        }
    }

    #[cfg(windows)]
    if silent {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = silent;

    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("启动失败: {e}"))
}

/// 打开指定文件/目录的所在资源管理器位置，或在该目录启动终端（同步入口）
pub fn open_folder_or_terminal(path: &str, open_terminal: bool) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("目标路径不能为空".to_string());
    }

    if let Some(clsid) = extract_shell_clsid(trimmed) {
        if open_terminal {
            return Err("系统虚拟应用不支持在终端中打开".to_string());
        }
        #[cfg(windows)]
        {
            return open_shell_namespace_clsid(&clsid, None);
        }
        #[cfg(not(windows))]
        {
            let _ = clsid;
            return Err("当前操作仅支持 Windows 平台".to_string());
        }
    }

    let normalized = normalize_local_target_path(trimmed);
    let target = Path::new(&normalized);
    // 单次 metadata 系统调用同时完成存在性与文件/目录判定，消除重复磁盘 I/O
    let meta = fs::metadata(target).map_err(|_| format!("目标路径不存在: {trimmed}"))?;

    #[cfg(windows)]
    {
        if open_terminal {
            let dir = if meta.is_file() {
                target.parent().unwrap_or(target)
            } else {
                target
            };
            return shell_launcher_sta::spawn_terminal_in_dir(dir);
        }

        if meta.is_file() {
            shell_launcher_sta::execute_sync(shell_launcher_sta::ShellStaJob::RevealFile(
                target.to_path_buf(),
            ))
        } else {
            shell_launcher_sta::execute_sync(shell_launcher_sta::ShellStaJob::OpenDirectory(
                normalized,
            ))
        }
    }

    #[cfg(not(windows))]
    {
        let _ = (meta, open_terminal);
        Err("当前操作仅支持 Windows 平台".to_string())
    }
}

/// 打开指定文件/目录的所在资源管理器位置，或在该目录启动终端（异步极速入口：隔离慢盘 I/O + 常驻 STA 热连接）
pub async fn open_folder_or_terminal_async(
    path: String,
    open_terminal: bool,
) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("目标路径不能为空".to_string());
    }

    if let Some(clsid) = extract_shell_clsid(trimmed) {
        if open_terminal {
            return Err("系统虚拟应用不支持在终端中打开".to_string());
        }
        #[cfg(windows)]
        {
            return shell_launcher_sta::execute_async(
                shell_launcher_sta::ShellStaJob::OpenNamespaceClsid {
                    clsid,
                    working_dir: None,
                },
            )
            .await;
        }
        #[cfg(not(windows))]
        {
            let _ = clsid;
            return Err("当前操作仅支持 Windows 平台".to_string());
        }
    }

    #[cfg(windows)]
    {
        enum ResolvedAction {
            OpenDirectory(String),
            RevealFile(PathBuf),
            Done,
        }

        let raw_input = trimmed.to_string();
        let action = tokio::task::spawn_blocking(move || -> Result<ResolvedAction, String> {
            let normalized = normalize_local_target_path(&raw_input);
            let target = Path::new(&normalized);
            let meta =
                fs::metadata(target).map_err(|_| format!("目标路径不存在: {raw_input}"))?;
            if open_terminal {
                let dir = if meta.is_file() {
                    target.parent().unwrap_or(target)
                } else {
                    target
                };
                shell_launcher_sta::spawn_terminal_in_dir(dir)?;
                return Ok(ResolvedAction::Done);
            }
            if meta.is_file() {
                Ok(ResolvedAction::RevealFile(target.to_path_buf()))
            } else {
                Ok(ResolvedAction::OpenDirectory(normalized))
            }
        })
        .await
        .map_err(|e| format!("打开路径线程异常: {e}"))??;

        match action {
            ResolvedAction::Done => Ok(()),
            ResolvedAction::OpenDirectory(dir) => {
                shell_launcher_sta::execute_async(shell_launcher_sta::ShellStaJob::OpenDirectory(
                    dir,
                ))
                .await
            }
            ResolvedAction::RevealFile(file) => {
                shell_launcher_sta::execute_async(shell_launcher_sta::ShellStaJob::RevealFile(
                    file,
                ))
                .await
            }
        }
    }

    #[cfg(not(windows))]
    {
        let _ = open_terminal;
        Err("当前操作仅支持 Windows 平台".to_string())
    }
}

/// 校验 URL 必须为合法的 http:// 或 https:// 协议地址
pub fn validate_http_url(url: &str) -> Result<reqwest::Url, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("URL 不能为空".to_string());
    }

    let parsed = reqwest::Url::parse(trimmed).map_err(|e| format!("URL 格式非法: {e}"))?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("仅支持 http:// 或 https:// 协议 URL".to_string());
    }

    match parsed.host_str() {
        Some(host) if !host.is_empty() => Ok(parsed),
        _ => Err("URL 缺少有效主机名".to_string()),
    }
}

/// 解码常见 HTML 字符实体并折叠多余空白
fn decode_basic_html_entities(text: &str) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .trim()
        .to_string()
}

/// 从 HTML 文本中提取 `<title>` 标题内容（严格匹配 `<title>` 或 `<title ...>`，忽略 `<titlebar>` 等前缀标签）
pub fn extract_html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let lower_bytes = lower.as_bytes();
    let mut search_from: usize = 0;

    while let Some(rel) = lower[search_from..].find("<title") {
        let tag_idx = search_from + rel;
        let next_idx = tag_idx + "<title".len();
        let next_byte = lower_bytes.get(next_idx).copied();
        let is_title_tag = matches!(
            next_byte,
            Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\r') | Some(b'\n')
        );

        if !is_title_tag {
            search_from = next_idx;
            continue;
        }

        let after_tag = &lower[next_idx..];
        let gt_rel = after_tag.find('>')?;
        let content_start = next_idx + gt_rel + 1;
        let close_rel = lower[content_start..].find("</title>")?;
        let content_end = content_start + close_rel;

        if !html.is_char_boundary(content_start) || !html.is_char_boundary(content_end) {
            return None;
        }

        let cleaned = decode_basic_html_entities(&html[content_start..content_end]);
        return if cleaned.is_empty() {
            None
        } else {
            Some(cleaned)
        };
    }

    None
}

/// 抓取网页标题与 Favicon 元数据（内置安全协议校验、HTTP 状态校验与 5 秒超时限制）
pub async fn fetch_url_metadata(url: &str) -> Result<UrlMetadata, String> {
    let parsed = validate_http_url(url)?;
    let normalized_url = parsed.to_string();
    let host = parsed.host_str().unwrap_or_default();
    let icon_url = match parsed.port() {
        Some(port) => Some(format!("{}://{host}:{port}/favicon.ico", parsed.scheme())),
        None => Some(format!("{}://{host}/favicon.ico", parsed.scheme())),
    };

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .user_agent("Deck Pane/0.1")
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;

    let mut response = client
        .get(parsed)
        .send()
        .await
        .map_err(|e| format!("请求网页失败: {e}"))?;

    if !response.status().is_success() {
        return Err(format!("网页请求返回错误状态码: {}", response.status()));
    }

    let mut body_bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("读取网页内容失败: {e}"))?
    {
        let remaining = MAX_METADATA_BODY_BYTES.saturating_sub(body_bytes.len());
        if remaining == 0 {
            break;
        }
        let take = chunk.len().min(remaining);
        body_bytes.extend_from_slice(&chunk[..take]);
        if body_bytes.len() >= MAX_METADATA_BODY_BYTES {
            break;
        }
    }

    let html = String::from_utf8_lossy(&body_bytes);
    let title = extract_html_title(&html);

    Ok(UrlMetadata {
        url: normalized_url,
        title,
        icon_url,
    })
}

/// 分配可移动全局内存并写入字节内容（供 SetClipboardData 接管所有权）
#[cfg(windows)]
pub(crate) unsafe fn alloc_hglobal_bytes(
    bytes: &[u8],
) -> Result<windows::Win32::Foundation::HANDLE, String> {
    use windows::Win32::Foundation::{GlobalFree, HANDLE};
    use windows::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
    };

    let hmem = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, bytes.len())
        .map_err(|e| format!("GlobalAlloc 分配剪贴板内存失败: {e}"))?;

    let ptr = GlobalLock(hmem);
    if ptr.is_null() {
        let _ = GlobalFree(hmem);
        return Err("GlobalLock 锁定剪贴板内存失败".to_string());
    }

    std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr.cast::<u8>(), bytes.len());
    let _ = GlobalUnlock(hmem);
    Ok(HANDLE(hmem.0))
}

/// 进程级 Win32 剪贴板互斥锁：Windows 下同进程多线程并发调用 OpenClipboard(NULL) 会同时成功，
/// 若缺乏进程内互斥会导致 GetClipboardData 返回的临时 HGLOBAL 被另一线程的 CloseClipboard 提前释放，触发 STATUS_HEAP_CORRUPTION (0xc0000374)
#[cfg(windows)]
static CLIPBOARD_PROCESS_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 获取进程级 Win32 剪贴板互斥锁，串行化全进程所有 OpenClipboard~CloseClipboard 临界区
#[cfg(windows)]
pub(crate) fn lock_process_clipboard() -> std::sync::MutexGuard<'static, ()> {
    CLIPBOARD_PROCESS_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 持有进程级剪贴板互斥锁并自动调用 CloseClipboard 的 RAII 会话守卫
#[cfg(windows)]
pub(crate) struct ClipboardSession {
    _lock: std::sync::MutexGuard<'static, ()>,
}

#[cfg(windows)]
impl ClipboardSession {
    /// 先获取进程级锁再带重试打开系统剪贴板，离开作用域时先 CloseClipboard 再释放进程锁
    pub(crate) unsafe fn open_with_retry() -> Result<Self, String> {
        let lock = lock_process_clipboard();
        open_clipboard_with_retry()?;
        Ok(Self { _lock: lock })
    }
}

#[cfg(windows)]
impl Drop for ClipboardSession {
    fn drop(&mut self) {
        use windows::Win32::System::DataExchange::CloseClipboard;
        unsafe {
            let _ = CloseClipboard();
        }
    }
}

/// 打开系统剪贴板（短暂重试以应对其他进程瞬时占用；调用前须已持有 CLIPBOARD_PROCESS_LOCK）
#[cfg(windows)]
unsafe fn open_clipboard_with_retry() -> Result<(), String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::DataExchange::OpenClipboard;

    for attempt in 0..5 {
        if OpenClipboard(HWND::default()).is_ok() {
            return Ok(());
        }
        if attempt < 4 {
            std::thread::sleep(Duration::from_millis(12));
        }
    }
    Err("无法打开系统剪贴板".to_string())
}

/// 向 Windows 剪贴板写入敏感明文并附加防监听、禁入历史记录标记，返回当前剪贴板序列号
#[cfg(windows)]
fn write_isolated_secret_to_clipboard(secret: &str) -> Result<u32, String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{GlobalFree, HGLOBAL};
    use windows::Win32::System::DataExchange::{
        EmptyClipboard, GetClipboardSequenceNumber, RegisterClipboardFormatW, SetClipboardData,
    };

    let wide = to_wide_null(secret);
    let text_bytes =
        unsafe { std::slice::from_raw_parts(wide.as_ptr().cast::<u8>(), wide.len() * 2) };

    let exclude_fmt_name = to_wide_null("ExcludeClipboardContentFromMonitorProcessing");
    let history_fmt_name = to_wide_null("CanIncludeInClipboardHistory");

    unsafe {
        let exclude_fmt = RegisterClipboardFormatW(PCWSTR(exclude_fmt_name.as_ptr()));
        let history_fmt = RegisterClipboardFormatW(PCWSTR(history_fmt_name.as_ptr()));
        if exclude_fmt == 0 || history_fmt == 0 {
            return Err("注册 Windows 剪贴板隔离格式失败".to_string());
        }

        let seq = {
            let _session = ClipboardSession::open_with_retry()?;
            EmptyClipboard().map_err(|e| format!("清空剪贴板失败: {e}"))?;

            let text_handle = alloc_hglobal_bytes(text_bytes)?;
            if let Err(err) = SetClipboardData(CF_UNICODETEXT_FMT, text_handle) {
                let _ = GlobalFree(HGLOBAL(text_handle.0));
                return Err(format!("写入 CF_UNICODETEXT 失败: {err}"));
            }

            let exclude_dword: u32 = 1;
            let exclude_handle = alloc_hglobal_bytes(&exclude_dword.to_ne_bytes())?;
            if let Err(err) = SetClipboardData(exclude_fmt, exclude_handle) {
                let _ = GlobalFree(HGLOBAL(exclude_handle.0));
                return Err(format!(
                    "写入 ExcludeClipboardContentFromMonitorProcessing 失败: {err}"
                ));
            }

            let history_disabled: u32 = 0;
            let history_handle = alloc_hglobal_bytes(&history_disabled.to_ne_bytes())?;
            if let Err(err) = SetClipboardData(history_fmt, history_handle) {
                let _ = GlobalFree(HGLOBAL(history_handle.0));
                return Err(format!("写入 CanIncludeInClipboardHistory 失败: {err}"));
            }

            GetClipboardSequenceNumber()
        };
        Ok(seq)
    }
}

/// 若系统剪贴板序列号仍等于预期值，则安全清空剪贴板
#[cfg(windows)]
fn clear_clipboard_if_sequence_matches(expected_seq: u32) {
    use windows::Win32::System::DataExchange::{EmptyClipboard, GetClipboardSequenceNumber};

    if expected_seq == 0 {
        return;
    }

    unsafe {
        if GetClipboardSequenceNumber() != expected_seq {
            return;
        }
        let Ok(_session) = ClipboardSession::open_with_retry() else {
            return;
        };
        if GetClipboardSequenceNumber() == expected_seq {
            let _ = EmptyClipboard();
        }
    }
}

/// 将敏感凭据写入隔离剪贴板，并在指定秒数后仅当剪贴板序列号未变化时自动清空
pub fn copy_secret_with_auto_clear(secret: String, clear_after_secs: u64) -> Result<(), String> {
    #[cfg(windows)]
    {
        let seq = write_isolated_secret_to_clipboard(&secret)?;
        drop(secret);

        if clear_after_secs > 0 {
            std::thread::Builder::new()
                .name("deck-pane-vault-clipboard-clear".to_string())
                .spawn(move || {
                    std::thread::sleep(Duration::from_secs(clear_after_secs));
                    clear_clipboard_if_sequence_matches(seq);
                })
                .map_err(|e| format!("启动剪贴板定时清理线程失败: {e}"))?;
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = secret;
        let _ = clear_after_secs;
        Err("剪贴板隔离写入仅支持 Windows 平台".to_string())
    }
}

/// 自启动注册表值名（与产品名一致）
const AUTOSTART_VALUE_NAME: &str = "Deck Pane";
/// 改名前的自启动注册表值名
const LEGACY_AUTOSTART_VALUE_NAME: &str = "Tool-Dock";

/// 删除 Run 键下指定值（不存在视为成功）
#[cfg(windows)]
fn delete_run_value(name: &str) -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE,
    };

    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let value_name = to_wide_null(name);
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        )
        .is_err()
        {
            return false;
        }
        let status = RegDeleteValueW(hkey, PCWSTR(value_name.as_ptr()));
        let _ = RegCloseKey(hkey);
        status.is_ok() || status == ERROR_FILE_NOT_FOUND
    }
}

/// 改名前的自启动注册表值是否仍存在（启动时据此迁移）
#[cfg(windows)]
pub fn is_legacy_autostart_enabled() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
    };

    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let value_name = to_wide_null(LEGACY_AUTOSTART_VALUE_NAME);
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return false;
        }
        let status = RegQueryValueExW(hkey, PCWSTR(value_name.as_ptr()), None, None, None, None);
        let _ = RegCloseKey(hkey);
        status.is_ok()
    }
}

#[cfg(not(windows))]
pub fn is_legacy_autostart_enabled() -> bool {
    false
}
/// 设置当前用户的 Windows 开机自启注册表项
#[cfg(windows)]
pub fn set_autostart_enabled(enabled: bool) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_SET_VALUE, REG_SZ,
    };

    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let value_name = to_wide_null(AUTOSTART_VALUE_NAME);

    unsafe {
        let mut hkey = HKEY::default();
        let status = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        );
        if status.is_err() {
            return Err(format!("打开自启动注册表项失败: {status:?}"));
        }

        let result = if enabled {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let exe_quoted = format!("\"{}\"", exe.display());
            let data = to_wide_null(&exe_quoted);
            let byte_len = (data.len() * 2) as u32;
            let bytes = std::slice::from_raw_parts(data.as_ptr().cast::<u8>(), byte_len as usize);
            let set_status =
                RegSetValueExW(hkey, PCWSTR(value_name.as_ptr()), 0, REG_SZ, Some(bytes));
            if set_status.is_err() {
                Err(format!("写入自启动注册表项失败: {set_status:?}"))
            } else {
                // 改名后清掉旧产品名对应的自启项，避免注册表残留
                let _ = delete_run_value(LEGACY_AUTOSTART_VALUE_NAME);
                Ok(())
            }
        } else {
            let del_status = RegDeleteValueW(hkey, PCWSTR(value_name.as_ptr()));
            if del_status.is_ok() || del_status == ERROR_FILE_NOT_FOUND {
                Ok(())
            } else {
                Err(format!("移除自启动注册表项失败: {del_status:?}"))
            }
        };

        let _ = RegCloseKey(hkey);
        result
    }
}

/// 非 Windows 平台开机自启占位实现
#[cfg(not(windows))]
pub fn set_autostart_enabled(_enabled: bool) -> Result<(), String> {
    Ok(())
}

/// 查询当前用户是否已配置 Deck Pane 开机自启
#[cfg(windows)]
pub fn is_autostart_enabled() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
    };

    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let value_name = to_wide_null(AUTOSTART_VALUE_NAME);

    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return false;
        }
        let exists =
            RegQueryValueExW(hkey, PCWSTR(value_name.as_ptr()), None, None, None, None).is_ok();
        let _ = RegCloseKey(hkey);
        exists
    }
}

/// 非 Windows 平台开机自启查询占位实现
#[cfg(not(windows))]
pub fn is_autostart_enabled() -> bool {
    false
}

/// 桌面快捷方式与项目元数据（供桌面整理与分类插件使用）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopShortcut {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub scope: String,
    /// 旧版内联图标载荷：仅在无法落盘的兜底场景使用，正常扫描一律为 None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_data_url: Option<String>,
    /// 本地图标缓存文件名（`<sha256 前 32 位 hex>.png`），前端经 `tdicon` 协议按需加载
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_cache_key: Option<String>,
    /// 最后修改时间（Unix 毫秒时间戳；系统虚拟应用为 None）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_at_ms: Option<i64>,
    /// 文件大小（字节；目录与系统虚拟应用为 None，与 Windows 原生桌面一致）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
}

/// 计算标准 IEEE PNG CRC-32 校验码
fn png_crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// 追加一个标准 PNG 数据块（长度 + 4 字节类型 + 载荷 + CRC32）
fn push_png_chunk(out: &mut Vec<u8>, chunk_type: [u8; 4], payload: &[u8]) {
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(&chunk_type);
    out.extend_from_slice(payload);
    let mut crc_buf = Vec::with_capacity(4 + payload.len());
    crc_buf.extend_from_slice(&chunk_type);
    crc_buf.extend_from_slice(payload);
    out.extend_from_slice(&png_crc32(&crc_buf).to_be_bytes());
}

/// 将 RGBA 像素缓冲区编码为标准无压缩 PNG 字节流（零第三方图像编码依赖）
pub fn encode_rgba_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let expected_len = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if width == 0 || height == 0 || rgba.len() != expected_len {
        return Vec::new();
    }

    let stride = (width as usize) * 4;
    let mut scanlines = Vec::with_capacity((height as usize) * (stride + 1));
    for row in 0..(height as usize) {
        scanlines.push(0u8);
        let start = row * stride;
        scanlines.extend_from_slice(&rgba[start..start + stride]);
    }

    let mut zlib = Vec::with_capacity(scanlines.len() + 64);
    zlib.push(0x78);
    zlib.push(0x01);

    let mut offset = 0usize;
    while offset < scanlines.len() {
        let remaining = scanlines.len() - offset;
        let block_len = remaining.min(65_535);
        let is_final = if offset + block_len >= scanlines.len() {
            1u8
        } else {
            0u8
        };
        zlib.push(is_final);
        let len_u16 = block_len as u16;
        zlib.extend_from_slice(&len_u16.to_le_bytes());
        zlib.extend_from_slice(&(!len_u16).to_le_bytes());
        zlib.extend_from_slice(&scanlines[offset..offset + block_len]);
        offset += block_len;
    }

    let mut s1: u32 = 1;
    let mut s2: u32 = 0;
    for &byte in &scanlines {
        s1 = (s1 + u32::from(byte)) % 65_521;
        s2 = (s2 + s1) % 65_521;
    }
    let adler32 = (s2 << 16) | s1;
    zlib.extend_from_slice(&adler32.to_be_bytes());

    let mut png = Vec::with_capacity(64 + zlib.len());
    png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.push(8);
    ihdr.push(6);
    ihdr.push(0);
    ihdr.push(0);
    ihdr.push(0);
    push_png_chunk(&mut png, *b"IHDR", &ihdr);
    push_png_chunk(&mut png, *b"IDAT", &zlib);
    push_png_chunk(&mut png, *b"IEND", &[]);
    png
}

/// 进程内桌面图标 DataURL 缓存上限（防止极端目录扫描无限膨胀）
#[cfg(windows)]
const MAX_ICON_CACHE_ENTRIES: usize = 512;

/// 图标缓存目录内最多保留的 PNG 文件数（超出后按修改时间淘汰最旧文件）
pub const MAX_ICON_CACHE_FILES: usize = 512;

/// 图标缓存文件名中的 SHA-256 十六进制位数（32 位 = 128 bit，桌面量级下碰撞可忽略）
const ICON_CACHE_HASH_HEX_LEN: usize = 32;

/// 按路径键值缓存已提取图标 DataURL，减少重复 GDI/PNG 编解码与内存分配
#[cfg(windows)]
fn icon_data_url_cache(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, Option<String>>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, Option<String>>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// 计算图标源指纹：规范化路径 + 文件字节数 + 修改时间
///
/// 缓存文件名由该指纹派生，因此目标文件内容一变（重装、改图标、换快捷方式）就会换名，
/// 天然避免读到过期图标；读取失败时退化为「路径 + 0 + 0」，仍能给出稳定文件名。
fn icon_source_fingerprint(path: &Path) -> String {
    let normalized = path.to_string_lossy().to_ascii_lowercase();
    let (size, mtime) = match fs::metadata(path) {
        Ok(meta) => {
            let size = meta.len();
            let mtime = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|delta| delta.as_nanos())
                .unwrap_or(0);
            (size, mtime)
        }
        Err(_) => (0, 0),
    };
    format!("{normalized}|{size}|{mtime}")
}

/// 由源指纹推导本地图标缓存文件名 `<sha256 前 32 位 hex>.png`
///
/// 命名完全由指纹决定，因此同一文件重复扫描只会命中同一个文件名，不会反复写盘。
pub fn icon_cache_file_name(path: &Path) -> String {
    use sha2::{Digest, Sha256};

    let mut hasher = Sha256::new();
    hasher.update(icon_source_fingerprint(path).as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(ICON_CACHE_HASH_HEX_LEN);
    for byte in digest.iter() {
        if hex.len() >= ICON_CACHE_HASH_HEX_LEN {
            break;
        }
        hex.push_str(&format!("{byte:02x}"));
    }
    hex.truncate(ICON_CACHE_HASH_HEX_LEN);
    format!("{hex}.png")
}

/// 校验 `tdicon` 请求路径：仅放行 `<16~64 位小写 hex>.png`，其余（含 `..`、斜杠、非 png）一律拒绝
///
/// 允许一个前导 `/`（`tdicon://localhost/<name>` 的真实形态），其余任何路径成分都视为穿越尝试。
pub fn sanitize_icon_request_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let name = trimmed.strip_prefix('/').unwrap_or(trimmed);
    if name.is_empty() || name.contains('/') || name.contains('\\') || name.contains("..") {
        return None;
    }
    let stem = name.strip_suffix(".png")?;
    if !(16..=64).contains(&stem.len()) {
        return None;
    }
    if !stem
        .bytes()
        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return None;
    }
    Some(name.to_string())
}

/// 按修改时间淘汰超出上限的缓存 PNG
///
/// 只 `stat` 目录项、不读文件内容，因此即使缓存目录很大也只是轻量遍历；
/// 目录不存在或不可读时静默返回，不影响本次图标提取。
pub fn prune_icon_cache(cache_dir: &Path, max_files: usize) {
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return;
    };
    let mut candidates: Vec<(std::time::SystemTime, std::path::PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let is_png = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("png"))
            .unwrap_or(false);
        if !is_png {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .unwrap_or(std::time::UNIX_EPOCH);
        candidates.push((modified, path));
    }
    if candidates.len() <= max_files {
        return;
    }
    candidates.sort_by_key(|entry| entry.0);
    let remove_count = candidates.len() - max_files;
    for (_, path) in candidates.into_iter().take(remove_count) {
        let _ = fs::remove_file(path);
    }
}

/// 原子写入图标缓存：先写 `.tmp` 再 rename，避免 `tdicon` 协议读到半截 PNG
#[cfg(windows)]
fn write_icon_cache_file(cache_dir: &Path, file_name: &str, bytes: &[u8]) -> bool {
    if fs::create_dir_all(cache_dir).is_err() {
        return false;
    }
    let target = cache_dir.join(file_name);
    let temp = cache_dir.join(format!("{file_name}.tmp"));
    if fs::write(&temp, bytes).is_err() {
        let _ = fs::remove_file(&temp);
        return false;
    }
    if fs::rename(&temp, &target).is_err() {
        let _ = fs::remove_file(&temp);
        return false;
    }
    prune_icon_cache(cache_dir, MAX_ICON_CACHE_FILES);
    true
}

/// 进程内轻量索引：`缓存目录|源指纹` → 缓存文件名
///
/// 只保留 40 字节级的文件名，不再持有 `data:image/png;base64,...` 大字符串，
/// 图标本体由 `tdicon` 协议按需从磁盘读取。
#[cfg(windows)]
fn icon_file_cache() -> &'static std::sync::Mutex<std::collections::HashMap<String, Option<String>>>
{
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, Option<String>>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// 将 Win32 HICON 转为 PNG 字节流并负责销毁该图标句柄
#[cfg(windows)]
fn hicon_to_png_bytes(hicon: windows::Win32::UI::WindowsAndMessaging::HICON) -> Option<Vec<u8>> {
    use std::ffi::c_void;
    use windows::Win32::Graphics::Gdi::{
        DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
    };
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, ICONINFO};

    if hicon.is_invalid() {
        return None;
    }

    unsafe {
        let mut icon_info = ICONINFO::default();
        if GetIconInfo(hicon, &mut icon_info).is_err() {
            let _ = DestroyIcon(hicon);
            return None;
        }

        let target_bmp: HBITMAP = if !icon_info.hbmColor.is_invalid() {
            icon_info.hbmColor
        } else {
            icon_info.hbmMask
        };
        if target_bmp.is_invalid() {
            if !icon_info.hbmColor.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(icon_info.hbmColor.0));
            }
            if !icon_info.hbmMask.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(icon_info.hbmMask.0));
            }
            let _ = DestroyIcon(hicon);
            return None;
        }

        let mut bmp = BITMAP::default();
        let got_obj = GetObjectW(
            HGDIOBJ(target_bmp.0),
            std::mem::size_of::<BITMAP>() as i32,
            Some((&raw mut bmp).cast::<c_void>()),
        );
        let w = bmp.bmWidth.clamp(1, 64);
        let raw_h = if icon_info.hbmColor.is_invalid() {
            (bmp.bmHeight / 2).max(1)
        } else {
            bmp.bmHeight
        };
        let h = raw_h.clamp(1, 64);

        let mut extracted: Option<Vec<u8>> = None;
        if got_obj > 0 && w > 0 && h > 0 {
            let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };

            let hdc = GetDC(None);
            let lines = GetDIBits(
                hdc,
                target_bmp,
                0,
                h as u32,
                Some(pixels.as_mut_ptr().cast::<c_void>()),
                &mut bmi,
                DIB_RGB_COLORS,
            );
            if lines > 0 {
                let (pixel_chunks, _) = pixels.as_chunks_mut::<4>();
                let has_alpha = pixel_chunks.iter().any(|px| px[3] != 0);
                if !has_alpha && !icon_info.hbmMask.is_invalid() {
                    let mut mask_pixels = vec![0u8; pixel_chunks.len() * 4];
                    let mask_lines = GetDIBits(
                        hdc,
                        icon_info.hbmMask,
                        0,
                        h as u32,
                        Some(mask_pixels.as_mut_ptr().cast::<c_void>()),
                        &mut bmi,
                        DIB_RGB_COLORS,
                    );
                    if mask_lines > 0 {
                        let (mask_chunks, _) = mask_pixels.as_chunks::<4>();
                        for (px, mk) in pixel_chunks.iter_mut().zip(mask_chunks.iter()) {
                            px[3] = if mk[0] == 0 { 255 } else { 0 };
                        }
                    } else {
                        for px in pixel_chunks.iter_mut() {
                            px[3] = 255;
                        }
                    }
                }
                for px in pixel_chunks.iter_mut() {
                    px.swap(0, 2);
                }
                let png = encode_rgba_png(w as u32, h as u32, &pixels);
                if !png.is_empty() {
                    extracted = Some(png);
                }
            }
            if !hdc.is_invalid() {
                let _ = ReleaseDC(None, hdc);
            }
        }

        if !icon_info.hbmColor.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(icon_info.hbmColor.0));
        }
        if !icon_info.hbmMask.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(icon_info.hbmMask.0));
        }
        let _ = DestroyIcon(hicon);
        extracted
    }
}

/// 从 Windows 文件/快捷方式/文件夹提取与桌面一致的真实原生图标（PNG 字节）
#[cfg(windows)]
fn extract_path_icon_png(path: &Path) -> Option<Vec<u8>> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES;
    use windows::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};

    let wide = to_wide_null(&path.to_string_lossy());
    let mut shfi = SHFILEINFOW::default();
    let ok = unsafe {
        SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut shfi),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if ok == 0 || shfi.hIcon.is_invalid() {
        return None;
    }

    hicon_to_png_bytes(shfi.hIcon)
}

/// 提取图标并落盘为 `<cache_dir>/<hash>.png`，返回缓存文件名
///
/// 命中顺序：进程内索引 → 磁盘已有文件 → GDI 提取并原子写盘。
/// 因此同一份桌面反复扫描时只有首轮有 GDI 与 PNG 编码开销，此后零编码、零大字符串。
#[cfg(windows)]
pub fn extract_path_icon_cache_file(path: &Path, cache_dir: &Path) -> Option<String> {
    let index_key = format!(
        "{}|{}",
        cache_dir.to_string_lossy(),
        icon_source_fingerprint(path)
    );
    if let Ok(guard) = icon_file_cache().lock() {
        if let Some(cached) = guard.get(&index_key) {
            return cached.clone();
        }
    }

    let file_name = icon_cache_file_name(path);
    let result = if cache_dir.join(&file_name).is_file() {
        Some(file_name.clone())
    } else {
        extract_path_icon_png(path)
            .and_then(|png| write_icon_cache_file(cache_dir, &file_name, &png).then_some(file_name))
    };

    if let Ok(mut guard) = icon_file_cache().lock() {
        if guard.len() >= MAX_ICON_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(index_key, result.clone());
    }
    result
}

/// 非 Windows 平台图标文件缓存占位实现
#[cfg(not(windows))]
pub fn extract_path_icon_cache_file(_path: &Path, _cache_dir: &Path) -> Option<String> {
    None
}

/// 从 Windows 文件/快捷方式/文件夹提取与桌面一致的真实原生图标（PNG Data URL，带轻量缓存）
///
/// 保留该入口用于右键菜单等仍需要内联 data URL 的场景与单测；桌面扫描走文件缓存。
#[cfg(windows)]
pub fn extract_path_icon_data_url(path: &Path) -> Option<String> {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;

    let cache_key = path.to_string_lossy().to_ascii_lowercase();
    if let Ok(guard) = icon_data_url_cache().lock() {
        if let Some(cached) = guard.get(&cache_key) {
            return cached.clone();
        }
    }

    let result = extract_path_icon_png(path)
        .map(|png| format!("data:image/png;base64,{}", STANDARD.encode(&png)));

    if let Ok(mut guard) = icon_data_url_cache().lock() {
        if guard.len() >= MAX_ICON_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(cache_key, result.clone());
    }
    result
}

/// 非 Windows 平台图标提取占位实现
#[cfg(not(windows))]
pub fn extract_path_icon_data_url(_path: &Path) -> Option<String> {
    None
}

/// 扫描给定用户桌面与公共桌面目录的只读快捷方式及文件元数据
///
/// 图标以内联 Data URL 返回，仅用于单测与无法落盘的兜底场景；
/// 生产路径请用 [`scan_desktop_shortcuts_with_icon_cache`] 走本地 PNG 缓存。
pub fn scan_desktop_shortcuts_in_dirs(
    user_desktop: Option<&Path>,
    public_desktop: Option<&Path>,
) -> Vec<DesktopShortcut> {
    scan_desktop_shortcuts_with_icon_source(user_desktop, public_desktop, None)
}

/// 扫描桌面并把图标落到本地缓存目录，只返回 `<hash>.png` 文件名
///
/// 返回值不含任何 base64 载荷，IPC 与前端状态里只保留几十字节的文件名。
pub fn scan_desktop_shortcuts_with_icon_cache(
    user_desktop: Option<&Path>,
    public_desktop: Option<&Path>,
    icon_cache_dir: &Path,
) -> Vec<DesktopShortcut> {
    scan_desktop_shortcuts_with_icon_source(user_desktop, public_desktop, Some(icon_cache_dir))
}

/// 判断桌面顶层条目是否属于系统隐藏元文件（统一用于目录扫描与实时变更过滤）
pub fn is_ignored_desktop_entry_name(file_name: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    lower == "desktop.ini" || lower == "thumbs.db" || lower == ".ds_store"
}

/// 通过 Win32 `SHGetKnownFolderPath` 解析系统已知文件夹的真实物理路径
#[cfg(windows)]
fn resolve_known_folder_path(folder_id: &windows::core::GUID) -> Option<PathBuf> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{SHGetKnownFolderPath, KF_FLAG_DEFAULT};

    unsafe {
        let raw = SHGetKnownFolderPath(folder_id, KF_FLAG_DEFAULT, None).ok()?;
        let path_str = raw.to_string().ok();
        CoTaskMemFree(Some(raw.0 as *const std::ffi::c_void));
        path_str
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
    }
}

/// 解析当前用户桌面与公共桌面的真实物理路径
///
/// 优先调用 Win32 Known Folder API，以正确支持 OneDrive 桌面重定向或自定义桌面路径；
/// 若 API 不可用则回退到 `%USERPROFILE%\Desktop` 与 `%PUBLIC%\Desktop`。
pub fn resolve_desktop_dirs() -> (Option<PathBuf>, Option<PathBuf>) {
    #[cfg(windows)]
    let (known_user, known_public) = {
        use windows::Win32::UI::Shell::{FOLDERID_Desktop, FOLDERID_PublicDesktop};
        (
            resolve_known_folder_path(&FOLDERID_Desktop),
            resolve_known_folder_path(&FOLDERID_PublicDesktop),
        )
    };
    #[cfg(not(windows))]
    let (known_user, known_public): (Option<PathBuf>, Option<PathBuf>) = (None, None);

    let user_desktop = known_user
        .or_else(|| std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join("Desktop")));
    let public_desktop = known_public
        .or_else(|| std::env::var_os("PUBLIC").map(|p| PathBuf::from(p).join("Desktop")));
    (user_desktop, public_desktop)
}

/// 解析 Windows 系统默认「下载」目录（支持用户已将 Downloads 迁移至其他盘符）
pub fn resolve_downloads_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    let known = {
        use windows::Win32::UI::Shell::FOLDERID_Downloads;
        resolve_known_folder_path(&FOLDERID_Downloads)
    };
    #[cfg(not(windows))]
    let known: Option<PathBuf> = None;

    known.or_else(|| std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join("Downloads")))
}

/// 调起 Windows 原生文件夹选择对话框（独立 COM STA 线程，避免阻塞异步运行时）
///
/// - 用户取消时返回 `Ok(None)`；
/// - `initial_dir` 无效或为空时自动定位到系统默认「下载」目录。
#[cfg(windows)]
pub fn pick_directory(
    title: Option<&str>,
    initial_dir: Option<&str>,
    owner_hwnd: Option<isize>,
) -> Result<Option<String>, String> {
    use windows::core::{HRESULT, PCWSTR};
    use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
        FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
    };

    let title_owned = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let initial_path = initial_dir
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.exists() && p.is_dir())
        .or_else(|| resolve_downloads_dir().filter(|p| p.exists() && p.is_dir()));

    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("deck-pane-pick-dir".to_string())
        .spawn(move || {
            let res: Result<Option<String>, String> = unsafe {
                let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
                let should_uninit = hr.is_ok();
                struct ComGuard(bool);
                impl Drop for ComGuard {
                    fn drop(&mut self) {
                        if self.0 {
                            unsafe { CoUninitialize() };
                        }
                    }
                }
                let _com_guard = ComGuard(should_uninit);

                let dialog: IFileOpenDialog =
                    match CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER) {
                        Ok(d) => d,
                        Err(err) => {
                            let _ = tx.send(Err(format!("初始化系统文件夹选择框失败: {err}")));
                            return;
                        }
                    };

                if let Ok(mut opts) = dialog.GetOptions() {
                    opts |= FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST;
                    let _ = dialog.SetOptions(opts);
                }

                if let Some(ref t) = title_owned {
                    let wide_title = to_wide_null(t);
                    let _ = dialog.SetTitle(PCWSTR(wide_title.as_ptr()));
                }

                if let Some(ref init_dir) = initial_path {
                    let init_str = init_dir.to_string_lossy();
                    let wide_init = to_wide_null(&init_str);
                    if let Ok(folder_item) = SHCreateItemFromParsingName::<_, _, IShellItem>(
                        PCWSTR(wide_init.as_ptr()),
                        None,
                    ) {
                        let _ = dialog.SetFolder(&folder_item);
                    }
                }

                let owner = owner_hwnd
                    .filter(|&h| h != 0)
                    .map(|h| HWND(h as *mut std::ffi::c_void))
                    .unwrap_or_default();
                match dialog.Show(owner) {
                    Ok(()) => match dialog.GetResult() {
                        Ok(item) => match item.GetDisplayName(SIGDN_FILESYSPATH) {
                            Ok(raw_path) => {
                                let out = raw_path.to_string().ok().map(|s| s.trim().to_string());
                                CoTaskMemFree(Some(raw_path.0 as *const std::ffi::c_void));
                                Ok(out.filter(|s| !s.is_empty()))
                            }
                            Err(err) => Err(format!("读取所选文件夹路径失败: {err}")),
                        },
                        Err(err) => Err(format!("获取所选文件夹失败: {err}")),
                    },
                    Err(err) => {
                        if err.code() == HRESULT::from_win32(ERROR_CANCELLED.0) {
                            Ok(None)
                        } else {
                            Err(format!("打开系统文件夹选择框失败: {err}"))
                        }
                    }
                }
            };
            let _ = tx.send(res);
        })
        .map_err(|e| format!("启动文件夹选择线程失败: {e}"))?;

    rx.recv()
        .map_err(|_| "系统文件夹选择对话框意外中断".to_string())?
}

#[cfg(not(windows))]
pub fn pick_directory(
    _title: Option<&str>,
    _initial_dir: Option<&str>,
    _owner_hwnd: Option<isize>,
) -> Result<Option<String>, String> {
    Err("当前平台暂不支持原生文件夹选择对话框".to_string())
}

/// 回收站标准 CLSID（用于空/满图标状态识别与系统应用默认显示）
pub const RECYCLE_BIN_CLSID: &str = "{645FF040-5081-101B-9F08-00AA002F954E}";

/// Windows 桌面常见系统应用定义（CLSID、中文兜底名、注册表未配置时是否默认显示）
/// 同时作为 `extract_shell_clsid` 的受信任白名单，避免任意 CLSID 透传到 ShellExecuteW
const WINDOWS_DESKTOP_SYSTEM_ICONS: &[(&str, &str, bool)] = &[
    ("{20D04FE0-3AEA-1069-A2D8-08002B30309D}", "此电脑", false),
    (
        "{59031A47-3F72-44A7-89C5-5595FE6B30EE}",
        "用户的文件",
        false,
    ),
    (RECYCLE_BIN_CLSID, "回收站", true),
    ("{5399E694-6CE5-4D6C-8FCE-1D8870FDCBA0}", "控制面板", false),
    ("{F02C1A0D-BE21-4350-88B0-7367FC96EF3C}", "网络", false),
];

/// 按任意指纹字符串推导 `<sha256 前 32 位 hex>.png` 缓存文件名
#[cfg(windows)]
fn icon_cache_file_name_for_fingerprint(fingerprint: &str) -> String {
    use sha2::{Digest, Sha256};

    let mut hasher = Sha256::new();
    hasher.update(fingerprint.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(ICON_CACHE_HASH_HEX_LEN);
    for byte in digest.iter() {
        if hex.len() >= ICON_CACHE_HASH_HEX_LEN {
            break;
        }
        hex.push_str(&format!("{byte:02x}"));
    }
    hex.truncate(ICON_CACHE_HASH_HEX_LEN);
    format!("{hex}.png")
}

/// 读取注册表指定键下某个 DWORD 键值（用于检查 Windows「桌面图标设置」）
#[cfg(windows)]
fn reg_query_dword_in_subkey(
    root: windows::Win32::System::Registry::HKEY,
    subkey_path: &str,
    value_name: &str,
) -> Option<u32> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, KEY_READ, REG_DWORD, REG_VALUE_TYPE,
    };

    let subkey = to_wide_null(subkey_path);
    let value = to_wide_null(value_name);
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(root, PCWSTR(subkey.as_ptr()), 0, KEY_READ, &mut hkey).is_err() {
            return None;
        }
        let mut reg_type = REG_VALUE_TYPE(0);
        let mut data: u32 = 0;
        let mut byte_len: u32 = std::mem::size_of::<u32>() as u32;
        let ok = RegQueryValueExW(
            hkey,
            PCWSTR(value.as_ptr()),
            None,
            Some(&mut reg_type),
            Some((&raw mut data).cast::<u8>()),
            Some(&mut byte_len),
        )
        .is_ok();
        let _ = RegCloseKey(hkey);
        if ok && reg_type == REG_DWORD && byte_len == 4 {
            Some(data)
        } else {
            None
        }
    }
}

/// 按 Windows Explorer 规则判断某桌面系统图标当前是否应在桌面上展示
#[cfg(windows)]
fn is_desktop_system_icon_visible(clsid: &str, default_visible: bool) -> bool {
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    const SUBKEY: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\HideDesktopIcons\NewStartPanel";
    if let Some(hidden_flag) = reg_query_dword_in_subkey(HKEY_CURRENT_USER, SUBKEY, clsid) {
        return hidden_flag == 0;
    }
    if let Some(hidden_flag) = reg_query_dword_in_subkey(HKEY_LOCAL_MACHINE, SUBKEY, clsid) {
        return hidden_flag == 0;
    }
    default_visible
}

/// 查询回收站当前是否非空（用于为回收站空/满图标生成不同缓存键，保证实时同步外观）
#[cfg(windows)]
fn is_recycle_bin_non_empty() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{SHQueryRecycleBinW, SHQUERYRBINFO};

    let mut info = SHQUERYRBINFO {
        cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32,
        ..Default::default()
    };
    unsafe {
        if SHQueryRecycleBinW(PCWSTR::null(), &mut info).is_ok() {
            return info.i64NumItems > 0;
        }
    }
    false
}

/// 通过 Win32 Shell PIDL 解析系统应用（如回收站、此电脑等）的本地化名称与原生图标
#[cfg(windows)]
fn resolve_shell_namespace_entry(
    clsid: &str,
    fallback_name: &str,
    icon_cache_dir: Option<&Path>,
) -> DesktopShortcut {
    use std::ffi::c_void;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES;
    use windows::Win32::System::Com::{
        CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        SHGetFileInfoW, SHParseDisplayName, SHFILEINFOW, SHGFI_DISPLAYNAME, SHGFI_ICON,
        SHGFI_LARGEICON, SHGFI_PIDL,
    };

    // 先计算缓存指纹并判断磁盘缓存是否命中；命中时仅解析本地化名称，跳过 GDI 图标提取与 PNG 编码
    let state_tag = if clsid.eq_ignore_ascii_case(RECYCLE_BIN_CLSID) {
        if is_recycle_bin_non_empty() {
            "full"
        } else {
            "empty"
        }
    } else {
        "static"
    };
    let fingerprint = format!("shell-system|{}|{state_tag}", clsid.to_ascii_lowercase());
    let cache_file_name =
        icon_cache_dir.map(|_| icon_cache_file_name_for_fingerprint(&fingerprint));
    let cache_hit = match (icon_cache_dir, cache_file_name.as_deref()) {
        (Some(cache_dir), Some(file_name)) => cache_dir.join(file_name).is_file(),
        _ => false,
    };

    let parse_name = format!("::{clsid}");
    let wide_parse = to_wide_null(&parse_name);

    let (display_name, png_bytes) = unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let should_uninit = hr.is_ok();
        struct ComGuard(bool);
        impl Drop for ComGuard {
            fn drop(&mut self) {
                if self.0 {
                    unsafe { CoUninitialize() };
                }
            }
        }
        let _com_guard = ComGuard(should_uninit);

        let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
        let mut resolved_name = fallback_name.to_string();
        let mut resolved_png: Option<Vec<u8>> = None;

        if SHParseDisplayName(PCWSTR(wide_parse.as_ptr()), None, &mut pidl, 0, None).is_ok()
            && !pidl.is_null()
        {
            let mut shfi = SHFILEINFOW::default();
            let flags = if cache_hit {
                SHGFI_PIDL | SHGFI_DISPLAYNAME
            } else {
                SHGFI_PIDL | SHGFI_DISPLAYNAME | SHGFI_ICON | SHGFI_LARGEICON
            };
            let ok = SHGetFileInfoW(
                PCWSTR(pidl as *const u16),
                FILE_FLAGS_AND_ATTRIBUTES(0),
                Some(&mut shfi),
                std::mem::size_of::<SHFILEINFOW>() as u32,
                flags,
            );
            CoTaskMemFree(Some(pidl as *const c_void));

            if ok != 0 {
                let nul_pos = shfi
                    .szDisplayName
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(shfi.szDisplayName.len());
                let name = String::from_utf16_lossy(&shfi.szDisplayName[..nul_pos])
                    .trim()
                    .to_string();
                if !name.is_empty() {
                    resolved_name = name;
                }
                if !cache_hit && !shfi.hIcon.is_invalid() {
                    resolved_png = hicon_to_png_bytes(shfi.hIcon);
                }
            }
        }

        (resolved_name, resolved_png)
    };

    let (icon_data_url, icon_cache_key) = match (icon_cache_dir, cache_file_name) {
        (Some(cache_dir), Some(file_name)) => {
            let cached = if cache_hit {
                Some(file_name)
            } else {
                png_bytes.and_then(|png| {
                    write_icon_cache_file(cache_dir, &file_name, &png).then_some(file_name)
                })
            };
            (None, cached)
        }
        _ => {
            let data_url = png_bytes
                .map(|png| format!("data:image/png;base64,{}", BASE64_STANDARD.encode(&png)));
            (data_url, None)
        }
    };

    DesktopShortcut {
        name: display_name,
        path: canonical_shell_namespace_path(clsid),
        kind: "app".to_string(),
        scope: "system".to_string(),
        icon_data_url,
        icon_cache_key,
        modified_at_ms: None,
        size_bytes: None,
    }
}

/// 扫描当前 Windows 桌面开启的系统应用（回收站、此电脑、用户的文件、控制面板、网络等）
#[cfg(windows)]
pub fn scan_desktop_system_shortcuts(icon_cache_dir: Option<&Path>) -> Vec<DesktopShortcut> {
    let mut items = Vec::new();
    for &(clsid, fallback_name, default_visible) in WINDOWS_DESKTOP_SYSTEM_ICONS {
        if is_desktop_system_icon_visible(clsid, default_visible) {
            items.push(resolve_shell_namespace_entry(
                clsid,
                fallback_name,
                icon_cache_dir,
            ));
        }
    }
    items
}

#[cfg(not(windows))]
pub fn scan_desktop_system_shortcuts(_icon_cache_dir: Option<&Path>) -> Vec<DesktopShortcut> {
    Vec::new()
}

/// 扫描桌面快捷方式（可选是否附加 Windows 桌面系统虚拟应用）
pub fn scan_desktop_shortcuts_with_options(
    user_desktop: Option<&Path>,
    public_desktop: Option<&Path>,
    icon_cache_dir: Option<&Path>,
    include_system_icons: bool,
) -> Vec<DesktopShortcut> {
    let mut results = Vec::new();
    let mut seen_paths = HashSet::new();

    if include_system_icons {
        for sys_item in scan_desktop_system_shortcuts(icon_cache_dir) {
            let dedup_key = sys_item.path.to_ascii_lowercase();
            if seen_paths.insert(dedup_key) {
                results.push(sys_item);
            }
        }
    }

    let sources = [(user_desktop, "user"), (public_desktop, "public")];
    for (dir_opt, scope) in sources {
        let Some(dir) = dir_opt else {
            continue;
        };
        if !dir.exists() || !dir.is_dir() {
            continue;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };

        for entry in entries.flatten() {
            let path = entry.path();
            let file_name = entry.file_name().to_string_lossy().into_owned();
            if is_ignored_desktop_entry_name(&file_name) {
                continue;
            }

            let full_path = path.to_string_lossy().into_owned();
            let dedup_key = full_path.to_ascii_lowercase();
            if !seen_paths.insert(dedup_key) {
                continue;
            }

            let is_dir = path.is_dir();
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(str::to_ascii_lowercase)
                .unwrap_or_default();

            let kind = if is_dir {
                "folder"
            } else if matches!(ext.as_str(), "lnk" | "exe" | "bat" | "cmd" | "ps1") {
                "app"
            } else if ext == "url" {
                "url"
            } else {
                "file"
            };

            let display_name = if !is_dir && matches!(ext.as_str(), "lnk" | "url") {
                path.file_stem()
                    .map(|s| s.to_string_lossy().into_owned())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(file_name)
            } else {
                file_name
            };

            let entry_meta = entry.metadata().ok();
            let modified_at_ms = entry_meta
                .as_ref()
                .and_then(|meta| meta.modified().ok())
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .and_then(|delta| i64::try_from(delta.as_millis()).ok());
            let size_bytes = if is_dir {
                None
            } else {
                entry_meta.as_ref().map(|meta| meta.len())
            };

            let (icon_data_url, icon_cache_key) = match icon_cache_dir {
                Some(dir) => (None, extract_path_icon_cache_file(&path, dir)),
                None => (extract_path_icon_data_url(&path), None),
            };

            results.push(DesktopShortcut {
                name: display_name,
                path: full_path,
                kind: kind.to_string(),
                scope: scope.to_string(),
                icon_data_url,
                icon_cache_key,
                modified_at_ms,
                size_bytes,
            });
        }
    }

    sort_desktop_shortcuts(&mut results);
    results
}

/// 统一桌面快捷方式排序：先按分类，再将系统应用置顶于应用分类前部，其余按名称升序
pub fn sort_desktop_shortcuts(items: &mut [DesktopShortcut]) {
    items.sort_by(|a, b| {
        a.kind
            .cmp(&b.kind)
            .then_with(|| (a.scope != "system").cmp(&(b.scope != "system")))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

/// 扫描实现：`icon_cache_dir` 为 `None` 时内联 Data URL，为 `Some` 时只写文件缓存（不含系统虚拟图标，保持目录扫描纯函数语义）
fn scan_desktop_shortcuts_with_icon_source(
    user_desktop: Option<&Path>,
    public_desktop: Option<&Path>,
    icon_cache_dir: Option<&Path>,
) -> Vec<DesktopShortcut> {
    scan_desktop_shortcuts_with_options(user_desktop, public_desktop, icon_cache_dir, false)
}

/// 扫描当前 Windows 用户桌面、公共桌面及已启用的系统桌面应用（如回收站）
pub fn list_desktop_shortcuts() -> Vec<DesktopShortcut> {
    let (user_desktop, public_desktop) = resolve_desktop_dirs();
    scan_desktop_shortcuts_with_options(
        user_desktop.as_deref(),
        public_desktop.as_deref(),
        None,
        true,
    )
}

/// 扫描当前 Windows 桌面（含回收站等系统应用）并把图标写入本地缓存目录（生产入口）
pub fn list_desktop_shortcuts_with_icon_cache(icon_cache_dir: &Path) -> Vec<DesktopShortcut> {
    let (user_desktop, public_desktop) = resolve_desktop_dirs();
    scan_desktop_shortcuts_with_options(
        user_desktop.as_deref(),
        public_desktop.as_deref(),
        Some(icon_cache_dir),
        true,
    )
}

/// 标准空 ZIP 归档（22 字节 EOCD 头），确保 Windows 资源管理器可直接双击打开
const EMPTY_ZIP_ARCHIVE_BYTES: [u8; 22] = [
    0x50, 0x4B, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
];

/// 桌面「新建」模板项（对齐 Windows 原生右键「新建」菜单能力）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNewTemplate {
    pub id: String,
    pub label: String,
    pub extension: String,
    pub default_name: String,
    pub is_dir: bool,
    pub icon_kind: String,
}

/// 桌面新建文件夹/文件的落盘结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedDesktopItem {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
}

/// 模板内容来源（仅后端内部使用，不向前端暴露本机系统模板路径）
#[derive(Debug, Clone)]
enum ShellNewPayload {
    Directory,
    Empty,
    Bytes(Vec<u8>),
    #[cfg(windows)]
    TemplateFile(PathBuf),
}

#[derive(Debug, Clone)]
struct ResolvedNewTemplate {
    meta: DesktopNewTemplate,
    payload: ShellNewPayload,
}

fn builtin_desktop_new_templates() -> Vec<ResolvedNewTemplate> {
    vec![
        ResolvedNewTemplate {
            meta: DesktopNewTemplate {
                id: "folder".to_string(),
                label: "文件夹".to_string(),
                extension: String::new(),
                default_name: "新建文件夹".to_string(),
                is_dir: true,
                icon_kind: "folder".to_string(),
            },
            payload: ShellNewPayload::Directory,
        },
        ResolvedNewTemplate {
            meta: DesktopNewTemplate {
                id: "txt".to_string(),
                label: "文本文档".to_string(),
                extension: ".txt".to_string(),
                default_name: "新建文本文档.txt".to_string(),
                is_dir: false,
                icon_kind: "text".to_string(),
            },
            payload: ShellNewPayload::Empty,
        },
        ResolvedNewTemplate {
            meta: DesktopNewTemplate {
                id: "md".to_string(),
                label: "Markdown 文档".to_string(),
                extension: ".md".to_string(),
                default_name: "新建文档.md".to_string(),
                is_dir: false,
                icon_kind: "text".to_string(),
            },
            payload: ShellNewPayload::Empty,
        },
        ResolvedNewTemplate {
            meta: DesktopNewTemplate {
                id: "zip".to_string(),
                label: "压缩 (zipped) 文件夹".to_string(),
                extension: ".zip".to_string(),
                default_name: "新建压缩文件夹.zip".to_string(),
                is_dir: false,
                icon_kind: "zip".to_string(),
            },
            payload: ShellNewPayload::Bytes(EMPTY_ZIP_ARCHIVE_BYTES.to_vec()),
        },
    ]
}

#[cfg(windows)]
fn reg_query_string(
    hkey: windows::Win32::System::Registry::HKEY,
    value_name: Option<&str>,
) -> Option<String> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegQueryValueExW, REG_EXPAND_SZ, REG_SZ, REG_VALUE_TYPE,
    };

    let wide_name = value_name.map(to_wide_null);
    let name_ptr = wide_name
        .as_ref()
        .map(|w| PCWSTR(w.as_ptr()))
        .unwrap_or(PCWSTR::null());

    let mut reg_type = REG_VALUE_TYPE(0);
    let mut byte_len: u32 = 0;
    unsafe {
        if RegQueryValueExW(
            hkey,
            name_ptr,
            None,
            Some(&mut reg_type),
            None,
            Some(&mut byte_len),
        )
        .is_err()
        {
            return None;
        }
        if reg_type != REG_SZ && reg_type != REG_EXPAND_SZ {
            return None;
        }
        if byte_len == 0 {
            return Some(String::new());
        }
        let mut buf = vec![0u8; byte_len as usize];
        if RegQueryValueExW(
            hkey,
            name_ptr,
            None,
            Some(&mut reg_type),
            Some(buf.as_mut_ptr()),
            Some(&mut byte_len),
        )
        .is_err()
        {
            return None;
        }
        let u16s: Vec<u16> = buf[..(byte_len as usize)]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes(*c))
            .collect();
        let raw_text = String::from_utf16_lossy(&u16s)
            .trim_end_matches('\0')
            .trim()
            .to_string();
        if reg_type == REG_EXPAND_SZ && raw_text.contains('%') {
            return Some(expand_env_string(&raw_text));
        }
        Some(raw_text)
    }
}

#[cfg(windows)]
fn expand_env_string(input: &str) -> String {
    use windows::core::PCWSTR;
    use windows::Win32::System::Environment::ExpandEnvironmentStringsW;

    let wide = to_wide_null(input);
    unsafe {
        let needed = ExpandEnvironmentStringsW(PCWSTR(wide.as_ptr()), None);
        if needed == 0 || needed > 32_768 {
            return input.to_string();
        }
        let mut out = vec![0u16; needed as usize];
        let written = ExpandEnvironmentStringsW(PCWSTR(wide.as_ptr()), Some(&mut out));
        if written == 0 || written > needed {
            return input.to_string();
        }
        String::from_utf16_lossy(&out[..(written as usize)])
            .trim_end_matches('\0')
            .trim()
            .to_string()
    }
}

#[cfg(windows)]
fn reg_query_binary(
    hkey: windows::Win32::System::Registry::HKEY,
    value_name: &str,
) -> Option<Vec<u8>> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{RegQueryValueExW, REG_BINARY, REG_VALUE_TYPE};

    let wide_name = to_wide_null(value_name);
    let mut reg_type = REG_VALUE_TYPE(0);
    let mut byte_len: u32 = 0;
    unsafe {
        if RegQueryValueExW(
            hkey,
            PCWSTR(wide_name.as_ptr()),
            None,
            Some(&mut reg_type),
            None,
            Some(&mut byte_len),
        )
        .is_err()
        {
            return None;
        }
        if reg_type != REG_BINARY || byte_len == 0 || byte_len > 2 * 1024 * 1024 {
            return None;
        }
        let mut buf = vec![0u8; byte_len as usize];
        if RegQueryValueExW(
            hkey,
            PCWSTR(wide_name.as_ptr()),
            None,
            Some(&mut reg_type),
            Some(buf.as_mut_ptr()),
            Some(&mut byte_len),
        )
        .is_err()
        {
            return None;
        }
        buf.truncate(byte_len as usize);
        Some(buf)
    }
}

#[cfg(windows)]
fn reg_value_exists(hkey: windows::Win32::System::Registry::HKEY, value_name: &str) -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{RegQueryValueExW, REG_VALUE_TYPE};

    let wide_name = to_wide_null(value_name);
    let mut reg_type = REG_VALUE_TYPE(0);
    let mut byte_len: u32 = 0;
    unsafe {
        RegQueryValueExW(
            hkey,
            PCWSTR(wide_name.as_ptr()),
            None,
            Some(&mut reg_type),
            None,
            Some(&mut byte_len),
        )
        .is_ok()
    }
}

/// 按 Windows Explorer 规则定位 `ShellNew\FileName` 指向的真实模板文件
#[cfg(windows)]
fn resolve_shell_new_template_file(raw_file_name: &str) -> Option<PathBuf> {
    let trimmed = raw_file_name.trim().trim_matches('"');
    if trimmed.is_empty() {
        return None;
    }
    let direct = PathBuf::from(trimmed);
    if direct.is_absolute() && direct.is_file() {
        return Some(direct);
    }

    let mut search_roots: Vec<PathBuf> = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        search_roots.push(
            PathBuf::from(appdata)
                .join("Microsoft")
                .join("Windows")
                .join("Templates"),
        );
    }
    if let Some(program_data) = std::env::var_os("PROGRAMDATA") {
        search_roots.push(
            PathBuf::from(program_data)
                .join("Microsoft")
                .join("Windows")
                .join("Templates"),
        );
    }
    if let Some(sys_root) = std::env::var_os("SystemRoot") {
        let sr = PathBuf::from(sys_root);
        search_roots.push(sr.join("ShellNew"));
        search_roots.push(sr.join("Templates"));
    }

    for root in search_roots {
        let candidate = root.join(trimmed);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// 读取 `HKEY_CLASSES_ROOT\.<ext>\ShellNew`（兼容 `<ext>\<ProgId>\ShellNew`）的真实载荷
#[cfg(windows)]
fn probe_hkcr_shell_new(ext_with_dot: &str) -> Option<ShellNewPayload> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, HKEY, HKEY_CLASSES_ROOT, KEY_READ,
    };

    let open_subkey = |subkey: &str| -> Option<HKEY> {
        let wide = to_wide_null(subkey);
        let mut hkey = HKEY::default();
        unsafe {
            RegOpenKeyExW(
                HKEY_CLASSES_ROOT,
                PCWSTR(wide.as_ptr()),
                0,
                KEY_READ,
                &mut hkey,
            )
            .ok()
            .ok()
            .map(|()| hkey)
        }
    };

    // 候选路径：HKCR\.docx\ShellNew 以及 HKCR\.docx\<ProgId>\ShellNew
    let mut candidate_keys = vec![format!(r"{ext_with_dot}\ShellNew")];
    if let Some(ext_key) = open_subkey(ext_with_dot) {
        if let Some(prog_id) = reg_query_string(ext_key, None).filter(|s| !s.is_empty()) {
            candidate_keys.push(format!(r"{ext_with_dot}\{prog_id}\ShellNew"));
        }
        unsafe {
            let _ = RegCloseKey(ext_key);
        }
    }

    for key_path in candidate_keys {
        let Some(sn_key) = open_subkey(&key_path) else {
            continue;
        };
        let mut payload = reg_query_string(sn_key, Some("FileName"))
            .and_then(|file_name| resolve_shell_new_template_file(&file_name))
            .map(ShellNewPayload::TemplateFile);
        if payload.is_none() {
            payload = reg_query_binary(sn_key, "Data").map(ShellNewPayload::Bytes);
        }
        if payload.is_none() && reg_value_exists(sn_key, "NullFile") {
            payload = Some(ShellNewPayload::Empty);
        }
        unsafe {
            let _ = RegCloseKey(sn_key);
        }
        if payload.is_some() {
            return payload;
        }
    }
    None
}

/// 探测本机已注册的常见 `ShellNew` 办公/文档模板（仅查高频白名单并做进程级缓存，耗时 <1ms）
fn resolved_desktop_new_templates() -> &'static [ResolvedNewTemplate] {
    use std::sync::OnceLock;
    static CACHE: OnceLock<Vec<ResolvedNewTemplate>> = OnceLock::new();
    CACHE.get_or_init(|| {
        let mut list = builtin_desktop_new_templates();

        #[cfg(windows)]
        {
            // 按常见桌面右键「新建」体验精选探测，不遍历整个 HKCR，保证低开销与高相关性
            let candidates: &[(&str, &str, &str, &str, &str)] = &[
                ("docx", ".docx", "Word 文档", "新建 Word 文档.docx", "doc"),
                (
                    "xlsx",
                    ".xlsx",
                    "Excel 工作表",
                    "新建 Excel 工作表.xlsx",
                    "sheet",
                ),
                (
                    "pptx",
                    ".pptx",
                    "PowerPoint 演示文稿",
                    "新建 PowerPoint 演示文稿.pptx",
                    "slide",
                ),
                (
                    "wps",
                    ".wps",
                    "WPS 文字文档",
                    "新建 WPS 文字文档.wps",
                    "doc",
                ),
                ("et", ".et", "WPS 表格", "新建 WPS 表格.et", "sheet"),
                (
                    "dps",
                    ".dps",
                    "WPS 演示文稿",
                    "新建 WPS 演示文稿.dps",
                    "slide",
                ),
                ("rtf", ".rtf", "RTF 文档", "新建 RTF 文档.rtf", "doc"),
                ("bmp", ".bmp", "位图图像", "新建位图图像.bmp", "image"),
            ];
            for &(id, ext, label, default_name, icon_kind) in candidates {
                if let Some(payload) = probe_hkcr_shell_new(ext) {
                    list.push(ResolvedNewTemplate {
                        meta: DesktopNewTemplate {
                            id: id.to_string(),
                            label: label.to_string(),
                            extension: ext.to_string(),
                            default_name: default_name.to_string(),
                            is_dir: false,
                            icon_kind: icon_kind.to_string(),
                        },
                        payload,
                    });
                }
            }
        }

        list
    })
}

/// 返回桌面右键 / 「新建」菜单可用的模板清单（内置文件夹/文本/Markdown/ZIP + 本机 ShellNew 探测项）
pub fn list_desktop_new_templates() -> Vec<DesktopNewTemplate> {
    resolved_desktop_new_templates()
        .iter()
        .map(|item| item.meta.clone())
        .collect()
}

/// 按 Windows 原生防重名规则生成候选名称：`base`、`base (2)`、`base (3)`...
fn unique_new_item_name(base_name: &str, is_dir: bool, idx: usize) -> String {
    if idx <= 1 {
        return base_name.to_string();
    }
    if !is_dir {
        if let Some(dot) = base_name.rfind('.') {
            if dot > 0 && dot < base_name.len() - 1 {
                return format!("{} ({idx}){}", &base_name[..dot], &base_name[dot..]);
            }
        }
    }
    format!("{base_name} ({idx})")
}

/// 将指定载荷原子写入目标路径（`create_new(true)` 防并发覆盖，写失败自动清理半成品）
fn write_shell_new_file_atomic(
    target: &Path,
    payload: &ShellNewPayload,
) -> Result<(), std::io::Error> {
    use std::io::Write;

    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)?;

    let write_res = match payload {
        ShellNewPayload::Empty | ShellNewPayload::Directory => Ok(()),
        ShellNewPayload::Bytes(bytes) => file.write_all(bytes),
        #[cfg(windows)]
        ShellNewPayload::TemplateFile(src_path) => fs::File::open(src_path)
            .and_then(|mut src| std::io::copy(&mut src, &mut file).map(|_| ())),
    };
    drop(file);
    if let Err(err) = write_res {
        let _ = fs::remove_file(target);
        return Err(err);
    }
    Ok(())
}

/// 在指定桌面目录内按模板或自定义文件名原子新建文件夹/文件（供生产与单元测试共用）
pub fn create_desktop_item_in_dir(
    desktop_dir: &Path,
    template_id: &str,
    custom_name: Option<&str>,
) -> Result<CreatedDesktopItem, String> {
    if !desktop_dir.exists() || !desktop_dir.is_dir() {
        return Err("未能定位用户桌面目录，请检查桌面路径设置".to_string());
    }

    let tid = template_id.trim().to_ascii_lowercase();
    let trimmed_custom = custom_name.map(str::trim).filter(|s| !s.is_empty());

    // 自定义任意文件名模式（如 config.json / script.py）
    if tid == "custom" {
        let raw = trimmed_custom.ok_or_else(|| "请输入要新建的文件名称".to_string())?;
        let valid_name = crate::win32::context_menu::validate_windows_file_name(raw)?;
        let candidate = desktop_dir.join(&valid_name);
        let payload = if valid_name.to_ascii_lowercase().ends_with(".zip") {
            ShellNewPayload::Bytes(EMPTY_ZIP_ARCHIVE_BYTES.to_vec())
        } else {
            ShellNewPayload::Empty
        };
        match write_shell_new_file_atomic(&candidate, &payload) {
            Ok(()) => {
                return Ok(CreatedDesktopItem {
                    path: candidate.to_string_lossy().into_owned(),
                    name: valid_name,
                    is_dir: false,
                });
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                return Err(format!("桌面上已存在同名文件「{valid_name}」"));
            }
            Err(err) => return Err(format!("新建文件失败: {err}")),
        }
    }

    let template = resolved_desktop_new_templates()
        .iter()
        .find(|item| item.meta.id.eq_ignore_ascii_case(&tid))
        .ok_or_else(|| format!("不支持的新建模板类型: {template_id}"))?;

    // 显式命名模式：单次原子创建，同名时给出清晰提示不静默改名
    if let Some(raw_name) = trimmed_custom {
        let mut valid_name = crate::win32::context_menu::validate_windows_file_name(raw_name)?;
        if !template.meta.is_dir && !template.meta.extension.is_empty() {
            let has_ext = Path::new(&valid_name)
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| !e.is_empty());
            if !has_ext {
                valid_name.push_str(&template.meta.extension);
            }
        }
        let candidate = desktop_dir.join(&valid_name);
        if template.meta.is_dir {
            return match fs::create_dir(&candidate) {
                Ok(()) => Ok(CreatedDesktopItem {
                    path: candidate.to_string_lossy().into_owned(),
                    name: valid_name,
                    is_dir: true,
                }),
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    Err(format!("桌面上已存在同名文件夹「{valid_name}」"))
                }
                Err(err) => Err(format!("新建文件夹失败: {err}")),
            };
        }
        return match write_shell_new_file_atomic(&candidate, &template.payload) {
            Ok(()) => Ok(CreatedDesktopItem {
                path: candidate.to_string_lossy().into_owned(),
                name: valid_name,
                is_dir: false,
            }),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                Err(format!("桌面上已存在同名文件「{valid_name}」"))
            }
            Err(err) => Err(format!("新建文件失败: {err}")),
        };
    }

    // 默认一键新建模式（对齐 Windows 原生右键新建）：自动按 (2)、(3)... 原子分配不冲突名称
    for idx in 1..=999usize {
        let candidate_name =
            unique_new_item_name(&template.meta.default_name, template.meta.is_dir, idx);
        let candidate_path = desktop_dir.join(&candidate_name);
        let res = if template.meta.is_dir {
            fs::create_dir(&candidate_path)
        } else {
            write_shell_new_file_atomic(&candidate_path, &template.payload)
        };
        match res {
            Ok(()) => {
                return Ok(CreatedDesktopItem {
                    path: candidate_path.to_string_lossy().into_owned(),
                    name: candidate_name,
                    is_dir: template.meta.is_dir,
                });
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(format!(
                    "新建{}失败: {err}",
                    if template.meta.is_dir {
                        "文件夹"
                    } else {
                        "文件"
                    }
                ));
            }
        }
    }

    Err("桌面上同名默认项过多，请手动指定名称".to_string())
}

/// 在当前用户真实桌面目录新建文件夹或文件（生产入口）
pub fn create_desktop_item(
    template_id: &str,
    custom_name: Option<&str>,
) -> Result<CreatedDesktopItem, String> {
    let (user_desktop, _) = resolve_desktop_dirs();
    let desktop_dir = user_desktop.ok_or_else(|| "未能定位当前用户桌面目录".to_string())?;
    create_desktop_item_in_dir(&desktop_dir, template_id, custom_name)
}

/// 在系统资源管理器中打开当前用户真实桌面目录
pub fn open_user_desktop_folder() -> Result<(), String> {
    let (user_desktop, _) = resolve_desktop_dirs();
    let desktop_dir = user_desktop.ok_or_else(|| "未能定位当前用户桌面目录".to_string())?;
    open_folder_or_terminal(&desktop_dir.to_string_lossy(), false)
}

/// 外部拖入文件/文件夹复制到桌面的批量结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyItemsToDesktopResult {
    pub copied: Vec<CreatedDesktopItem>,
    pub skipped: Vec<String>,
    pub failed: Vec<String>,
}

/// 归一化本地路径用于包含与同目录判定（剥离 \\?\ 前缀、统一反斜杠并忽略大小写）
fn normalize_path_for_compare(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('/', "\\");
    let stripped = raw
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| raw.strip_prefix(r"\\?\").map(str::to_string))
        .unwrap_or(raw);
    let trimmed = if stripped.len() > 3 {
        stripped.trim_end_matches('\\').to_string()
    } else {
        stripped
    };
    trimmed.to_ascii_lowercase()
}

/// 拆分文件名主干与扩展名（文件夹或隐藏点文件不拆分扩展名）
fn split_copy_name_stem_ext(file_name: &str, is_dir: bool) -> (&str, &str) {
    if is_dir {
        return (file_name, "");
    }
    if let Some(dot_idx) = file_name.rfind('.') {
        if dot_idx > 0 && dot_idx + 1 < file_name.len() {
            return (&file_name[..dot_idx], &file_name[dot_idx..]);
        }
    }
    (file_name, "")
}

/// 判断 `ancestor_norm` 是否与 `target_norm` 相同或是其祖先目录（兼容盘符根 `c:\` 末尾已带反斜杠的情形）
fn is_same_or_ancestor_path(ancestor_norm: &str, target_norm: &str) -> bool {
    if ancestor_norm == target_norm {
        return true;
    }
    if ancestor_norm.ends_with('\\') {
        target_norm.starts_with(ancestor_norm)
    } else {
        target_norm
            .strip_prefix(ancestor_norm)
            .is_some_and(|rest| rest.starts_with('\\'))
    }
}

/// 判断元数据是否属于符号链接或 Windows NTFS 重解析点（含目录联接 Junction，防止递归复制死循环）
fn is_symlink_or_reparse_point(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return true;
        }
    }
    false
}

/// 递归复制目录子项（跳过符号链接与 Windows NTFS 重解析点/Junction 避免死循环）
fn copy_dir_entries_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    let entries = fs::read_dir(src).map_err(|e| format!("读取源目录失败: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("读取目录项失败: {e}"))?;
        let entry_path = entry.path();
        let meta =
            fs::symlink_metadata(&entry_path).map_err(|e| format!("读取文件元数据失败: {e}"))?;
        if is_symlink_or_reparse_point(&meta) {
            continue;
        }
        let target_path = dst.join(entry.file_name());
        if meta.is_dir() {
            fs::create_dir(&target_path).map_err(|e| format!("创建目标子目录失败: {e}"))?;
            copy_dir_entries_recursive(&entry_path, &target_path)?;
        } else if meta.is_file() {
            fs::copy(&entry_path, &target_path).map_err(|e| format!("复制文件失败: {e}"))?;
        }
    }
    Ok(())
}

/// 将单个本地文件或目录非覆盖复制到指定目标目录（重名自动追加 (2)、(3)...，失败自动清理半成品）
fn copy_single_item_into_dir(
    source: &Path,
    target_dir: &Path,
    is_dir: bool,
) -> Result<CreatedDesktopItem, String> {
    let file_name = source
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "无法解析源项目名称".to_string())?;
    let (stem, ext) = split_copy_name_stem_ext(file_name, is_dir);

    for idx in 1..=999 {
        let candidate_name = if idx == 1 {
            file_name.to_string()
        } else {
            format!("{stem} ({idx}){ext}")
        };
        let candidate_path = target_dir.join(&candidate_name);

        if is_dir {
            match fs::create_dir(&candidate_path) {
                Ok(()) => {
                    if let Err(err) = copy_dir_entries_recursive(source, &candidate_path) {
                        let _ = fs::remove_dir_all(&candidate_path);
                        return Err(err);
                    }
                    return Ok(CreatedDesktopItem {
                        path: candidate_path.to_string_lossy().into_owned(),
                        name: candidate_name,
                        is_dir: true,
                    });
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(err) => return Err(format!("创建目标目录失败: {err}")),
            }
        } else {
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&candidate_path)
            {
                Ok(mut writer) => {
                    let src_modified = fs::metadata(source).and_then(|m| m.modified()).ok();
                    let copy_res = fs::File::open(source)
                        .map_err(|e| format!("打开源文件失败: {e}"))
                        .and_then(|mut reader| {
                            std::io::copy(&mut reader, &mut writer)
                                .map_err(|e| format!("复制文件失败: {e}"))
                        });
                    if copy_res.is_ok() {
                        if let Some(mtime) = src_modified {
                            // 保持与 fs::copy 及 Windows 原生拖放一致：保留源文件最后修改时间
                            let _ = writer.set_modified(mtime);
                        }
                    }
                    drop(writer);
                    if let Err(err) = copy_res {
                        let _ = fs::remove_file(&candidate_path);
                        return Err(err);
                    }
                    return Ok(CreatedDesktopItem {
                        path: candidate_path.to_string_lossy().into_owned(),
                        name: candidate_name,
                        is_dir: false,
                    });
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(err) => return Err(format!("写入目标文件失败: {err}")),
            }
        }
    }

    Err(format!("桌面同名项过多，无法复制「{file_name}」"))
}

/// 将外部拖入的文件/文件夹批量安全复制到指定桌面目录（支持额外指定公共桌面等跳过目录，防递归拷贝，自动防重名）
pub fn copy_items_to_dir_with_skip_dirs(
    desktop_dir: &Path,
    extra_skip_dirs: &[&Path],
    source_paths: &[String],
) -> Result<CopyItemsToDesktopResult, String> {
    if !desktop_dir.exists() || !desktop_dir.is_dir() {
        return Err("目标桌面目录不存在或不可访问".to_string());
    }
    let desktop_canon = fs::canonicalize(desktop_dir).unwrap_or_else(|_| desktop_dir.to_path_buf());
    let desktop_norm = normalize_path_for_compare(&desktop_canon);

    let mut skip_parent_norms = HashSet::new();
    skip_parent_norms.insert(desktop_norm.clone());
    for dir in extra_skip_dirs {
        let canon = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
        skip_parent_norms.insert(normalize_path_for_compare(&canon));
    }

    let mut result = CopyItemsToDesktopResult {
        copied: Vec::new(),
        skipped: Vec::new(),
        failed: Vec::new(),
    };
    let mut seen = HashSet::new();

    for raw in source_paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let source = Path::new(trimmed);
        let dedup_key = normalize_path_for_compare(source);
        if !seen.insert(dedup_key) {
            continue;
        }

        let meta = match fs::symlink_metadata(source) {
            Ok(m) => m,
            Err(_) => {
                result.failed.push(format!("找不到源文件：{trimmed}"));
                continue;
            }
        };

        let src_canon = fs::canonicalize(source).unwrap_or_else(|_| source.to_path_buf());
        let src_norm = normalize_path_for_compare(&src_canon);

        // 防止将桌面目录自身或其祖先目录（含盘符根目录如 C:\ 或指向它的符号链接）复制进桌面造成递归死循环
        if is_same_or_ancestor_path(&src_norm, &desktop_norm) {
            result
                .failed
                .push(format!("不能将包含桌面的目录复制到桌面：{trimmed}"));
            continue;
        }

        // 已位于用户桌面或公共桌面顶层的项目直接跳过（避免卡片内拖出误落回或跨桌面卡片拖放触发重复副本）
        if let Some(parent) = src_canon.parent() {
            if skip_parent_norms.contains(&normalize_path_for_compare(parent)) {
                result.skipped.push(trimmed.to_string());
                continue;
            }
        }

        let is_dir = meta.is_dir() || source.is_dir();
        match copy_single_item_into_dir(source, desktop_dir, is_dir) {
            Ok(created) => result.copied.push(created),
            Err(err) => result.failed.push(err),
        }
    }

    Ok(result)
}

/// 将外部拖入的文件/文件夹批量安全复制到指定桌面目录（同目录项自动跳过，防递归拷贝，自动防重名）
pub fn copy_items_to_dir(
    desktop_dir: &Path,
    source_paths: &[String],
) -> Result<CopyItemsToDesktopResult, String> {
    copy_items_to_dir_with_skip_dirs(desktop_dir, &[], source_paths)
}

/// 将外部拖入的文件/文件夹批量复制到当前用户真实桌面（生产入口，自动跳过用户桌面与公共桌面顶层已有项）
pub fn copy_items_to_desktop(source_paths: &[String]) -> Result<CopyItemsToDesktopResult, String> {
    let (user_desktop, public_desktop) = resolve_desktop_dirs();
    let desktop_dir = user_desktop.ok_or_else(|| "未能定位当前用户桌面目录".to_string())?;
    let extra_skips: Vec<&Path> = public_desktop.iter().map(PathBuf::as_path).collect();
    copy_items_to_dir_with_skip_dirs(&desktop_dir, &extra_skips, source_paths)
}

/// 桌面卡片向外部应用原生拖出复制的执行结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopFileDragResult {
    pub dropped: bool,
    pub cancelled: bool,
}

/// 发起 Windows 原生 OLE 文件/目录拖动复制（必须在拥有窗口的 UI 主 STA 线程上调用）
///
/// 通过 `IShellFolder::GetUIObjectOf` 构造系统原生 `IDataObject`（自动携带 `CF_HDROP` 与 Shell 扩展格式），
/// 仅开放 `DROPEFFECT_COPY`，保证拖向资源管理器、微信、浏览器或编辑器时始终执行安全复制而不移动原文件。
#[cfg(windows)]
pub fn start_native_file_drag_copy_on_main_thread(
    raw_path: &str,
) -> Result<DesktopFileDragResult, String> {
    use std::ffi::{c_void, OsStr};
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::null_mut;
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows::core::{IUnknown, IUnknown_Vtbl, Interface, GUID, HRESULT, PCWSTR};
    use windows::Win32::Foundation::{
        BOOL, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, E_NOINTERFACE,
        E_POINTER, HWND, S_OK,
    };
    use windows::Win32::System::Com::{CoTaskMemFree, IDataObject};
    use windows::Win32::System::Ole::{
        DoDragDrop, IDropSource, IDropSource_Vtbl, OleInitialize, OleUninitialize, DROPEFFECT,
        DROPEFFECT_COPY,
    };
    use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{IShellFolder, SHBindToParent, SHParseDisplayName};

    static DRAG_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

    struct DragBusyGuard;
    impl Drop for DragBusyGuard {
        fn drop(&mut self) {
            DRAG_IN_PROGRESS.store(false, Ordering::Release);
        }
    }

    struct OleInitGuard(bool);
    impl Drop for OleInitGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { OleUninitialize() };
            }
        }
    }

    struct PidlGuard(*mut ITEMIDLIST);
    impl Drop for PidlGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CoTaskMemFree(Some(self.0 as *const c_void)) };
            }
        }
    }

    // 静态无状态 COM IDropSource 实现：避免 #[implement] 宏受多版本 windows-core 路径冲突影响，且零堆分配
    #[repr(C)]
    struct StaticCopyDropSource {
        vtbl: *const IDropSource_Vtbl,
    }
    unsafe impl Sync for StaticCopyDropSource {}

    unsafe extern "system" fn ds_query_interface(
        this: *mut c_void,
        riid: *const GUID,
        ppv: *mut *mut c_void,
    ) -> HRESULT {
        if ppv.is_null() {
            return E_POINTER;
        }
        if !riid.is_null() && (*riid == IUnknown::IID || *riid == IDropSource::IID) {
            *ppv = this;
            return S_OK;
        }
        *ppv = null_mut();
        E_NOINTERFACE
    }

    unsafe extern "system" fn ds_add_ref(_this: *mut c_void) -> u32 {
        1
    }

    unsafe extern "system" fn ds_release(_this: *mut c_void) -> u32 {
        1
    }

    unsafe extern "system" fn ds_query_continue_drag(
        _this: *mut c_void,
        fescapepressed: BOOL,
        grfkeystate: MODIFIERKEYS_FLAGS,
    ) -> HRESULT {
        if fescapepressed.as_bool() {
            return DRAGDROP_S_CANCEL;
        }
        if (grfkeystate.0 & MK_LBUTTON.0) == 0 {
            return DRAGDROP_S_DROP;
        }
        S_OK
    }

    unsafe extern "system" fn ds_give_feedback(
        _this: *mut c_void,
        _dweffect: DROPEFFECT,
    ) -> HRESULT {
        DRAGDROP_S_USEDEFAULTCURSORS
    }

    static COPY_DROP_SOURCE_VTBL: IDropSource_Vtbl = IDropSource_Vtbl {
        base__: IUnknown_Vtbl {
            QueryInterface: ds_query_interface,
            AddRef: ds_add_ref,
            Release: ds_release,
        },
        QueryContinueDrag: ds_query_continue_drag,
        GiveFeedback: ds_give_feedback,
    };

    static COPY_DROP_SOURCE: StaticCopyDropSource = StaticCopyDropSource {
        vtbl: &COPY_DROP_SOURCE_VTBL,
    };

    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("拖出路径为空".to_string());
    }
    if trimmed.to_ascii_lowercase().starts_with("shell:::") || trimmed.starts_with("::{") {
        return Err("系统虚拟应用不支持作为文件拖动复制".to_string());
    }
    let normalized = trimmed.replace('/', "\\");
    let clean = normalized
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{rest}"))
        .or_else(|| normalized.strip_prefix(r"\\?\").map(str::to_string))
        .unwrap_or(normalized);
    if !Path::new(&clean).exists() {
        return Err("目标文件或目录不存在，无法拖动复制".to_string());
    }

    if DRAG_IN_PROGRESS
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Ok(DesktopFileDragResult {
            dropped: false,
            cancelled: true,
        });
    }
    let _busy_guard = DragBusyGuard;

    let ole_inited = unsafe { OleInitialize(None).is_ok() };
    let _ole_guard = OleInitGuard(ole_inited);

    let wide_path: Vec<u16> = OsStr::new(&clean)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        let mut full_pidl: *mut ITEMIDLIST = null_mut();
        SHParseDisplayName(PCWSTR(wide_path.as_ptr()), None, &mut full_pidl, 0, None)
            .map_err(|e| format!("解析拖放文件路径失败: {e}"))?;
        let _pidl_guard = PidlGuard(full_pidl);

        let mut child_pidl: *mut ITEMIDLIST = null_mut();
        let parent_folder: IShellFolder = SHBindToParent(full_pidl, Some(&mut child_pidl))
            .map_err(|e| format!("绑定拖放父级目录失败: {e}"))?;
        if child_pidl.is_null() {
            return Err("获取拖放子项标识失败".to_string());
        }

        let pidls = [child_pidl as *const ITEMIDLIST];
        let data_object: IDataObject = parent_folder
            .GetUIObjectOf(HWND::default(), &pidls, None)
            .map_err(|e| format!("构造系统拖放数据对象失败: {e}"))?;

        // 异步 IPC 投递到主线程期间若用户已松开左键，直接取消拖放，避免在当前鼠标位置意外触发 drop
        if (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) == 0 {
            return Ok(DesktopFileDragResult {
                dropped: false,
                cancelled: true,
            });
        }

        let drop_source = IDropSource::from_raw(
            &COPY_DROP_SOURCE as *const StaticCopyDropSource as *mut c_void,
        );
        let mut effect = DROPEFFECT(0);
        let hr = DoDragDrop(&data_object, &drop_source, DROPEFFECT_COPY, &mut effect);
        if hr == DRAGDROP_S_DROP {
            return Ok(DesktopFileDragResult {
                dropped: (effect.0 & DROPEFFECT_COPY.0) != 0,
                cancelled: false,
            });
        }
        if hr == DRAGDROP_S_CANCEL {
            return Ok(DesktopFileDragResult {
                dropped: false,
                cancelled: true,
            });
        }
        Err(format!("系统拖放执行失败: {hr:?}"))
    }
}

#[cfg(not(windows))]
pub fn start_native_file_drag_copy_on_main_thread(
    _raw_path: &str,
) -> Result<DesktopFileDragResult, String> {
    Err("当前平台暂不支持原生文件拖动复制".to_string())
}

/// 快捷命令执行结果（静默模式保留末尾 20 行输出）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickCommandResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub launched_in_terminal: bool,
}

/// 截取文本末尾最多 `max_lines` 行，避免长日志撑爆插件卡片内存
pub fn truncate_last_lines(text: &str, max_lines: usize) -> String {
    if max_lines == 0 {
        return String::new();
    }
    let normalized = text.replace("\r\n", "\n");
    let trimmed_end = normalized.trim_end_matches('\n');
    if trimmed_end.is_empty() {
        return String::new();
    }
    let lines: Vec<&str> = trimmed_end.split('\n').collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join("\n")
}

/// 快捷命令使用的 Shell（由前端选择，默认 PowerShell）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuickCommandShell {
    PowerShell,
    Pwsh,
    Cmd,
}

impl QuickCommandShell {
    /// 解析前端传入的 shell 标识，未知值统一回落到 Windows PowerShell
    pub fn parse(raw: Option<&str>) -> Self {
        match raw
            .map(|value| value.trim().to_ascii_lowercase())
            .as_deref()
        {
            Some("cmd") => Self::Cmd,
            Some("pwsh") => Self::Pwsh,
            _ => Self::PowerShell,
        }
    }

    fn program(self) -> &'static str {
        match self {
            Self::PowerShell => "powershell.exe",
            Self::Pwsh => "pwsh.exe",
            Self::Cmd => "cmd.exe",
        }
    }

    /// 交互终端下 -NoExit 的参数序列
    ///
    /// PowerShell 一律走 `-EncodedCommand`：wt 把 `;` 当作命令分隔符，
    /// 直接把含分号的脚本塞进命令行会被拆成多条命令（表现为 0x80070002）。
    fn interactive_args(self, command: &str) -> Vec<String> {
        match self {
            Self::Cmd => vec!["/K".to_string(), command.to_string()],
            Self::Pwsh => vec![
                "-NoProfile".to_string(),
                "-NoExit".to_string(),
                "-EncodedCommand".to_string(),
                encode_powershell_command(command),
            ],
            Self::PowerShell => vec![
                "-NoProfile".to_string(),
                "-NoExit".to_string(),
                "-ExecutionPolicy".to_string(),
                "Bypass".to_string(),
                "-EncodedCommand".to_string(),
                encode_powershell_command(command),
            ],
        }
    }
}

/// 把脚本文本编码成 PowerShell `-EncodedCommand` 需要的 UTF-16LE Base64
fn encode_powershell_command(script: &str) -> String {
    let utf16_bytes: Vec<u8> = script
        .encode_utf16()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    BASE64_STANDARD.encode(utf16_bytes)
}

/// 静默执行时按 shell 组装命令行（Windows 下无黑框）
#[cfg(windows)]
fn build_silent_command(
    shell: QuickCommandShell,
    command: &str,
    working_dir: Option<&str>,
) -> Command {
    let mut cmd = Command::new(shell.program());
    match shell {
        QuickCommandShell::Cmd => {
            cmd.args(["/C", command]);
        }
        QuickCommandShell::Pwsh => {
            let encoded = encode_powershell_command(command);
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-EncodedCommand",
                encoded.as_str(),
            ]);
        }
        QuickCommandShell::PowerShell => {
            let encoded = encode_powershell_command(command);
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-EncodedCommand",
                encoded.as_str(),
            ]);
        }
    }
    cmd.stdin(std::process::Stdio::null());
    cmd.creation_flags(CREATE_NO_WINDOW);
    if let Some(dir) = working_dir {
        cmd.current_dir(dir);
    }
    cmd
}

/// 执行快捷 CLI 命令：silent=true 时无黑框静默执行并截取末尾 20 行；silent=false 时打开终端交互运行
pub fn run_quick_command(
    command: &str,
    working_dir: Option<&str>,
    silent: bool,
    shell: Option<&str>,
) -> Result<QuickCommandResult, String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("命令不能为空".to_string());
    }

    let shell = QuickCommandShell::parse(shell);
    let dir_opt = working_dir.map(str::trim).filter(|s| !s.is_empty());

    if silent {
        #[cfg(windows)]
        let output = match build_silent_command(shell, trimmed, dir_opt).output() {
            Ok(output) => output,
            // pwsh 未安装时静默回退到 Windows PowerShell
            Err(err)
                if shell == QuickCommandShell::Pwsh
                    && err.kind() == std::io::ErrorKind::NotFound =>
            {
                build_silent_command(QuickCommandShell::PowerShell, trimmed, dir_opt)
                    .output()
                    .map_err(|fallback| format!("命令执行失败: {fallback}"))?
            }
            Err(err) => return Err(format!("命令执行失败: {err}")),
        };
        #[cfg(not(windows))]
        let output = {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", trimmed]);
            if let Some(dir) = dir_opt {
                cmd.current_dir(dir);
            }
            cmd.output().map_err(|e| format!("命令执行失败: {e}"))?
        };

        let stdout = truncate_last_lines(&String::from_utf8_lossy(&output.stdout), 20);
        let stderr = truncate_last_lines(&String::from_utf8_lossy(&output.stderr), 20);
        return Ok(QuickCommandResult {
            exit_code: output.status.code().unwrap_or(-1),
            stdout,
            stderr,
            launched_in_terminal: false,
        });
    }

    #[cfg(windows)]
    {
        // cmd 的 /K 参数可能带分号，而 wt 把分号当命令分隔符，故 cmd 直接拉起
        if shell == QuickCommandShell::Cmd {
            let mut direct = Command::new("cmd.exe");
            direct.args(["/K", trimmed]);
            if let Some(dir) = dir_opt {
                direct.current_dir(dir);
            }
            direct
                .spawn()
                .map_err(|e| format!("在终端中启动命令失败: {e}"))?;
            return Ok(QuickCommandResult {
                exit_code: 0,
                stdout: String::new(),
                stderr: String::new(),
                launched_in_terminal: true,
            });
        }

        let mut wt_cmd = Command::new("wt.exe");
        if let Some(dir) = dir_opt {
            wt_cmd.arg("-d").arg(dir);
        }
        wt_cmd
            .arg(shell.program())
            .args(shell.interactive_args(trimmed));
        match wt_cmd.spawn() {
            Ok(_) => Ok(QuickCommandResult {
                exit_code: 0,
                stdout: String::new(),
                stderr: String::new(),
                launched_in_terminal: true,
            }),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                // 无 Windows Terminal 时直接启动所选 shell，pwsh 缺失则回落 powershell
                let fallback_shell = if shell == QuickCommandShell::Pwsh {
                    QuickCommandShell::PowerShell
                } else {
                    shell
                };
                let mut fallback = Command::new(fallback_shell.program());
                fallback.args(fallback_shell.interactive_args(trimmed));
                if let Some(dir) = dir_opt {
                    fallback.current_dir(dir);
                }
                fallback
                    .spawn()
                    .map_err(|e| format!("在终端中启动命令失败: {e}"))?;
                Ok(QuickCommandResult {
                    exit_code: 0,
                    stdout: String::new(),
                    stderr: String::new(),
                    launched_in_terminal: true,
                })
            }
            Err(err) => Err(format!("在终端中启动命令失败: {err}")),
        }
    }

    #[cfg(not(windows))]
    {
        Err("交互终端模式仅支持 Windows 平台".to_string())
    }
}

/// 在已打开剪贴板的前提下，检测 CanIncludeInClipboardHistory 是否显式设为 0
#[cfg(windows)]
pub(crate) unsafe fn is_clipboard_history_disabled_while_open(history_fmt: u32) -> bool {
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::DataExchange::{GetClipboardData, IsClipboardFormatAvailable};
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

    if history_fmt == 0 || IsClipboardFormatAvailable(history_fmt).is_err() {
        return false;
    }

    let Ok(hist_handle) = GetClipboardData(history_fmt) else {
        return false;
    };
    if hist_handle.0.is_null() {
        return false;
    }
    let hist_hmem = HGLOBAL(hist_handle.0);
    let hist_ptr = GlobalLock(hist_hmem);
    if hist_ptr.is_null() {
        return false;
    }
    let hist_size = GlobalSize(hist_hmem);
    let mut blocked = false;
    if hist_size >= 4 {
        let bytes = std::slice::from_raw_parts(hist_ptr.cast::<u8>(), 4);
        if u32::from_ne_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) == 0 {
            blocked = true;
        }
    }
    let _ = GlobalUnlock(hist_hmem);
    blocked
}

/// 检测系统剪贴板当前是否包含防监听/禁入历史标记（同时校验 ExcludeClipboardContentFromMonitorProcessing 与 CanIncludeInClipboardHistory == 0）
pub fn is_clipboard_excluded_from_monitor() -> bool {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::System::DataExchange::{
            IsClipboardFormatAvailable, RegisterClipboardFormatW,
        };

        let exclude_fmt_name = to_wide_null("ExcludeClipboardContentFromMonitorProcessing");
        let history_fmt_name = to_wide_null("CanIncludeInClipboardHistory");
        unsafe {
            let exclude_fmt = RegisterClipboardFormatW(PCWSTR(exclude_fmt_name.as_ptr()));
            if exclude_fmt != 0 && IsClipboardFormatAvailable(exclude_fmt).is_ok() {
                return true;
            }

            let history_fmt = RegisterClipboardFormatW(PCWSTR(history_fmt_name.as_ptr()));
            if history_fmt != 0 && IsClipboardFormatAvailable(history_fmt).is_ok() {
                if let Ok(_session) = ClipboardSession::open_with_retry() {
                    return is_clipboard_history_disabled_while_open(history_fmt);
                }
            }
        }
        false
    }

    #[cfg(not(windows))]
    {
        false
    }
}

/// 将普通文本写入系统剪贴板（供剪贴板历史卡片点击回写使用）
pub fn write_clipboard_text(text: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{GlobalFree, HGLOBAL};
        use windows::Win32::System::DataExchange::{
            EmptyClipboard, GetClipboardSequenceNumber, SetClipboardData,
        };

        let wide = to_wide_null(text);
        let text_bytes =
            unsafe { std::slice::from_raw_parts(wide.as_ptr().cast::<u8>(), wide.len() * 2) };

        unsafe {
            let _session = ClipboardSession::open_with_retry()?;
            EmptyClipboard().map_err(|e| format!("清空剪贴板失败: {e}"))?;
            let text_handle = alloc_hglobal_bytes(text_bytes)?;
            if let Err(err) = SetClipboardData(CF_UNICODETEXT_FMT, text_handle) {
                let _ = GlobalFree(HGLOBAL(text_handle.0));
                return Err(format!("写入 CF_UNICODETEXT 失败: {err}"));
            }
            // 在关闭剪贴板派发 WM_CLIPBOARDUPDATE 之前登记本次回写序列号，避免监听器重复入库
            crate::win32::clipboard_watcher::record_self_clipboard_write(
                GetClipboardSequenceNumber(),
            );
            Ok(())
        }
    }

    #[cfg(not(windows))]
    {
        let _ = text;
        Err("系统剪贴板写入仅支持 Windows 平台".to_string())
    }
}

/// 安全读取系统剪贴板文本：在单次进程互斥会话内检查隐私排除标记并读取 CF_UNICODETEXT
pub fn read_clipboard_text_if_safe() -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::HGLOBAL;
        use windows::Win32::System::DataExchange::{
            GetClipboardData, IsClipboardFormatAvailable, RegisterClipboardFormatW,
        };
        use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

        let exclude_fmt_name = to_wide_null("ExcludeClipboardContentFromMonitorProcessing");
        let history_fmt_name = to_wide_null("CanIncludeInClipboardHistory");
        unsafe {
            if IsClipboardFormatAvailable(CF_UNICODETEXT_FMT).is_err() {
                return Ok(None);
            }
            let exclude_fmt = RegisterClipboardFormatW(PCWSTR(exclude_fmt_name.as_ptr()));
            if exclude_fmt != 0 && IsClipboardFormatAvailable(exclude_fmt).is_ok() {
                return Ok(None);
            }
            let history_fmt = RegisterClipboardFormatW(PCWSTR(history_fmt_name.as_ptr()));

            let _session = ClipboardSession::open_with_retry()?;

            // 会话内二次复核，消除打开剪贴板前后的 TOCTOU 窗口
            if exclude_fmt != 0 && IsClipboardFormatAvailable(exclude_fmt).is_ok() {
                return Ok(None);
            }
            if is_clipboard_history_disabled_while_open(history_fmt) {
                return Ok(None);
            }

            let Ok(handle) = GetClipboardData(CF_UNICODETEXT_FMT) else {
                return Ok(None);
            };
            if handle.0.is_null() {
                return Ok(None);
            }
            let hmem = HGLOBAL(handle.0);
            let ptr = GlobalLock(hmem);
            if ptr.is_null() {
                return Ok(None);
            }
            let byte_size = GlobalSize(hmem);
            if byte_size < 2 {
                let _ = GlobalUnlock(hmem);
                return Ok(None);
            }

            let max_u16 = byte_size / 2;
            let wide_slice = std::slice::from_raw_parts(ptr.cast::<u16>(), max_u16);
            let nul_pos = wide_slice
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(wide_slice.len());
            let text = String::from_utf16_lossy(&wide_slice[..nul_pos]);
            let _ = GlobalUnlock(hmem);
            Ok(Some(text))
        }
    }

    #[cfg(not(windows))]
    {
        Ok(None)
    }
}

/// 原生系统 CPU 与物理内存采样快照
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct NativeSystemSample {
    pub cpu_percent: f32,
    pub used_memory_mb: u64,
    pub total_memory_mb: u64,
    pub memory_percent: f32,
}

/// 根据两次 (idle, kernel, user) 计数快照计算全局 CPU 占用百分比（保留 1 位小数；Windows 下 kernel 包含 idle）
pub fn compute_cpu_usage_percent(prev: (u64, u64, u64), curr: (u64, u64, u64)) -> f32 {
    let idle_delta = curr.0.saturating_sub(prev.0);
    let kernel_delta = curr.1.saturating_sub(prev.1);
    let user_delta = curr.2.saturating_sub(prev.2);
    let total_delta = kernel_delta.saturating_add(user_delta);
    if total_delta == 0 {
        return 0.0;
    }
    let busy_delta = total_delta.saturating_sub(idle_delta);
    let raw = ((busy_delta as f64 / total_delta as f64) * 100.0).clamp(0.0, 100.0) as f32;
    (raw * 10.0).round() / 10.0
}

#[cfg(windows)]
fn read_windows_cpu_times() -> Option<(u64, u64, u64)> {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::GetSystemTimes;

    fn ft_to_u64(ft: FILETIME) -> u64 {
        (u64::from(ft.dwHighDateTime) << 32) | u64::from(ft.dwLowDateTime)
    }

    let mut idle = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    unsafe {
        GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).ok()?;
    }
    Some((ft_to_u64(idle), ft_to_u64(kernel), ft_to_u64(user)))
}

/// 轻量级原生系统资源采样器（Windows 下直接调用 GetSystemTimes + GlobalMemoryStatusEx，免引入 sysinfo/rayon/windows 0.57）
#[derive(Debug, Default)]
pub struct SystemMonitor {
    #[cfg(windows)]
    prev_cpu_times: Option<(u64, u64, u64)>,
}

impl SystemMonitor {
    /// 创建采样器并记录初始 CPU 时间基线
    pub fn new() -> Self {
        Self {
            #[cfg(windows)]
            prev_cpu_times: read_windows_cpu_times(),
        }
    }

    /// 采样当前全局 CPU 与物理内存占用
    pub fn sample(&mut self) -> NativeSystemSample {
        #[cfg(windows)]
        {
            use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

            let cpu_percent = match (self.prev_cpu_times, read_windows_cpu_times()) {
                (Some(prev), Some(curr)) => {
                    self.prev_cpu_times = Some(curr);
                    compute_cpu_usage_percent(prev, curr)
                }
                (None, Some(curr)) => {
                    self.prev_cpu_times = Some(curr);
                    0.0
                }
                _ => 0.0,
            };

            let mut mem = MEMORYSTATUSEX {
                dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
                ..Default::default()
            };
            let (total_memory_mb, used_memory_mb) = unsafe {
                if GlobalMemoryStatusEx(&mut mem).is_ok() {
                    let total_mb = mem.ullTotalPhys / (1024 * 1024);
                    let used_mb = mem.ullTotalPhys.saturating_sub(mem.ullAvailPhys) / (1024 * 1024);
                    (total_mb, used_mb)
                } else {
                    (0, 0)
                }
            };
            let memory_percent = if total_memory_mb > 0 {
                ((used_memory_mb as f32 / total_memory_mb as f32) * 1000.0).round() / 10.0
            } else {
                0.0
            };

            NativeSystemSample {
                cpu_percent,
                used_memory_mb,
                total_memory_mb,
                memory_percent,
            }
        }

        #[cfg(not(windows))]
        {
            NativeSystemSample::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::Ordering;

    #[test]
    fn parses_quick_command_shell_values() {
        assert_eq!(
            QuickCommandShell::parse(None),
            QuickCommandShell::PowerShell
        );
        assert_eq!(
            QuickCommandShell::parse(Some("")),
            QuickCommandShell::PowerShell
        );
        assert_eq!(
            QuickCommandShell::parse(Some("powershell")),
            QuickCommandShell::PowerShell
        );
        assert_eq!(
            QuickCommandShell::parse(Some("PWSH")),
            QuickCommandShell::Pwsh
        );
        assert_eq!(
            QuickCommandShell::parse(Some(" cmd ")),
            QuickCommandShell::Cmd
        );
        assert_eq!(
            QuickCommandShell::parse(Some("bash")),
            QuickCommandShell::PowerShell
        );
    }

    #[test]
    fn powershell_encoded_command_keeps_semicolons_inside_script() {
        let command = r#"cd "D:\file_save\workspace\github\tool-dock"; .\scripts\build_local.ps1 -CleanRelease"#;
        let encoded = encode_powershell_command(command);
        assert!(!encoded.contains(';'));

        let bytes = BASE64_STANDARD.decode(encoded.as_bytes()).unwrap();
        let units: Vec<u16> = bytes
            .chunks(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        assert_eq!(String::from_utf16(&units).unwrap(), command);

        let args = QuickCommandShell::PowerShell.interactive_args(command);
        assert!(args.iter().all(|arg| !arg.contains(';')));
        assert!(args.contains(&"-EncodedCommand".to_string()));
        assert_eq!(args.last().unwrap(), &encoded);
    }

    #[test]
    fn tracks_and_clears_desktop_icon_hidden_dirty_flag() {
        let dir = std::env::temp_dir().join("tooldock_icon_flag_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let flag_file = dir.join("desktop_icons_hidden.flag");

        mark_icons_hidden_flag(&flag_file, true).unwrap();
        assert!(flag_file.exists());
        mark_icons_hidden_flag(&flag_file, false).unwrap();
        assert!(!flag_file.exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn restores_desktop_icons_only_when_dirty_flag_exists() {
        let dir = std::env::temp_dir().join("tooldock_icon_restore_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let flag_file = dir.join("desktop_icons_hidden.flag");

        let called = AtomicBool::new(false);
        let restored = restore_desktop_icons_if_dirty_with(&flag_file, || {
            called.store(true, Ordering::SeqCst);
            Ok(())
        })
        .unwrap();
        assert!(!restored);
        assert!(!called.load(Ordering::SeqCst));
        assert!(!restore_desktop_icons_if_dirty(&flag_file).unwrap());

        mark_icons_hidden_flag(&flag_file, true).unwrap();
        let restored_dirty = restore_desktop_icons_if_dirty_with(&flag_file, || {
            called.store(true, Ordering::SeqCst);
            Ok(())
        })
        .unwrap();
        assert!(restored_dirty);
        assert!(called.load(Ordering::SeqCst));
        assert!(!flag_file.exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn extracts_html_title_and_decodes_entities() {
        let html =
            "<html><head><titlebar>Ignore</titlebar><TITLE lang=\"en\">  Tool &amp; Dock\n  Docs &#39;v1&#39; </Title></head></html>";
        assert_eq!(
            extract_html_title(html),
            Some("Tool & Dock Docs 'v1'".to_string())
        );
        assert_eq!(extract_html_title("<titlebar>Not a title</titlebar>"), None);
        assert_eq!(
            extract_html_title("<html><body>No title</body></html>"),
            None
        );
        assert_eq!(extract_html_title("<title>   </title>"), None);
    }

    #[test]
    fn validates_http_and_https_urls_only() {
        assert!(validate_http_url("https://example.com/path?a=1").is_ok());
        assert!(validate_http_url("http://localhost:1420").is_ok());
        assert!(validate_http_url("HTTP://127.0.0.1:8080").is_ok());
        assert!(validate_http_url("javascript:alert(1)").is_err());
        assert!(validate_http_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_http_url("ftp://example.com").is_err());
        assert!(validate_http_url("").is_err());
        assert!(validate_http_url("https://").is_err());
    }

    #[test]
    fn parses_command_args_with_quotes() {
        let parsed =
            split_command_args(r#"--config "C:\My Tools\cfg.json" 'hello world' --silent"#)
                .unwrap();
        assert_eq!(
            parsed,
            vec![
                "--config",
                r"C:\My Tools\cfg.json",
                "hello world",
                "--silent"
            ]
        );
        let trailing_slash =
            split_command_args(r#"--dir "C:\My Folder\" --out "D:\Out\""#).unwrap();
        assert_eq!(
            trailing_slash,
            vec!["--dir", r"C:\My Folder\", "--out", r"D:\Out\"]
        );
        let escaped_inner = split_command_args(r#"--msg "hello \"world\"""#).unwrap();
        assert_eq!(escaped_inner, vec!["--msg", r#"hello "world""#]);
        assert!(split_command_args(r#"--broken "unclosed"#).is_err());
    }

    #[test]
    fn scans_desktop_shortcuts_and_skips_desktop_ini() {
        let dir = std::env::temp_dir().join("tooldock_shortcuts_test");
        std::fs::remove_dir_all(&dir).ok();
        let user_dir = dir.join("user");
        let public_dir = dir.join("public");
        std::fs::create_dir_all(user_dir.join("Projects")).unwrap();
        std::fs::create_dir_all(&public_dir).unwrap();

        std::fs::write(user_dir.join("desktop.ini"), "[.ShellClassInfo]").unwrap();
        std::fs::write(user_dir.join("GitHub.url"), "[InternetShortcut]").unwrap();
        std::fs::write(user_dir.join("notes.txt"), "hello").unwrap();
        std::fs::write(public_dir.join("VS Code.lnk"), "lnk").unwrap();

        let items = scan_desktop_shortcuts_in_dirs(Some(&user_dir), Some(&public_dir));
        assert_eq!(items.len(), 4);
        assert!(!items
            .iter()
            .any(|i| i.name.eq_ignore_ascii_case("desktop.ini")));

        let vscode = items.iter().find(|i| i.name == "VS Code").unwrap();
        assert_eq!(vscode.kind, "app");
        assert_eq!(vscode.scope, "public");

        let github = items.iter().find(|i| i.name == "GitHub").unwrap();
        assert_eq!(github.kind, "url");

        let folder = items.iter().find(|i| i.name == "Projects").unwrap();
        assert_eq!(folder.kind, "folder");
        assert!(folder.modified_at_ms.is_some());
        assert_eq!(folder.size_bytes, None);

        let txt = items.iter().find(|i| i.name == "notes.txt").unwrap();
        assert_eq!(txt.kind, "file");
        assert!(txt.modified_at_ms.is_some());
        assert_eq!(txt.size_bytes, Some(5));

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn creates_desktop_folders_files_and_valid_zip_with_auto_numbering() {
        let dir = std::env::temp_dir().join(format!(
            "deck_pane_create_desktop_test_{}",
            std::process::id()
        ));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();

        let templates = list_desktop_new_templates();
        assert!(templates.iter().any(|t| t.id == "folder" && t.is_dir));
        assert!(templates
            .iter()
            .any(|t| t.id == "txt" && t.extension == ".txt"));
        assert!(templates
            .iter()
            .any(|t| t.id == "zip" && t.extension == ".zip"));

        // 1. 默认一键新建文件夹，连续两次自动防重名：新建文件夹 -> 新建文件夹 (2)
        let f1 = create_desktop_item_in_dir(&dir, "folder", None).unwrap();
        let f2 = create_desktop_item_in_dir(&dir, "folder", None).unwrap();
        assert_eq!(f1.name, "新建文件夹");
        assert_eq!(f2.name, "新建文件夹 (2)");
        assert!(Path::new(&f1.path).is_dir());
        assert!(Path::new(&f2.path).is_dir());

        // 2. 默认一键新建文本文档 + 压缩包（验证 ZIP 文件包含合法 22 字节 EOCD 头）
        let t1 = create_desktop_item_in_dir(&dir, "txt", None).unwrap();
        let t2 = create_desktop_item_in_dir(&dir, "txt", None).unwrap();
        assert_eq!(t1.name, "新建文本文档.txt");
        assert_eq!(t2.name, "新建文本文档 (2).txt");

        let z1 = create_desktop_item_in_dir(&dir, "zip", None).unwrap();
        assert_eq!(z1.name, "新建压缩文件夹.zip");
        assert_eq!(std::fs::read(&z1.path).unwrap(), EMPTY_ZIP_ARCHIVE_BYTES);

        // 3. 显式命名：自动补全模板扩展名；同名冲突时明确报错不覆盖
        let named_md = create_desktop_item_in_dir(&dir, "md", Some("会议纪要")).unwrap();
        assert_eq!(named_md.name, "会议纪要.md");
        assert!(create_desktop_item_in_dir(&dir, "md", Some("会议纪要")).is_err());

        // 4. 自定义任意扩展名文件 & 非法文件名校验拦截
        let custom = create_desktop_item_in_dir(&dir, "custom", Some("config.json")).unwrap();
        assert_eq!(custom.name, "config.json");
        assert!(create_desktop_item_in_dir(&dir, "custom", Some("../escape.txt")).is_err());
        assert!(create_desktop_item_in_dir(&dir, "custom", Some("CON.txt")).is_err());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn copies_dropped_files_and_folders_to_desktop_safely_with_dedup_and_guards() {
        let base = std::env::temp_dir().join(format!(
            "deck_pane_copy_to_desktop_test_{}",
            std::process::id()
        ));
        std::fs::remove_dir_all(&base).ok();
        let desktop = base.join("desktop");
        let external = base.join("external");
        std::fs::create_dir_all(&desktop).unwrap();
        std::fs::create_dir_all(external.join("资料夹").join("子目录")).unwrap();

        let ext_file = external.join("方案.txt");
        std::fs::write(&ext_file, "hello copy").unwrap();
        std::fs::write(external.join("资料夹").join("子目录").join("a.md"), "# doc").unwrap();
        let existing_on_desktop = desktop.join("方案.txt");
        std::fs::write(&existing_on_desktop, "already on desktop").unwrap();

        let res = copy_items_to_dir(
            &desktop,
            &[
                ext_file.to_string_lossy().into_owned(),
                external.join("资料夹").to_string_lossy().into_owned(),
                existing_on_desktop.to_string_lossy().into_owned(),
                base.to_string_lossy().into_owned(),
            ],
        )
        .unwrap();

        // 1. 外部同名文件自动防重名复制，原桌面文件保持完整不被覆盖
        assert_eq!(res.copied.len(), 2);
        let copied_file = res.copied.iter().find(|c| !c.is_dir).unwrap();
        assert_eq!(copied_file.name, "方案 (2).txt");
        assert_eq!(std::fs::read_to_string(&copied_file.path).unwrap(), "hello copy");
        assert_eq!(
            std::fs::read_to_string(&existing_on_desktop).unwrap(),
            "already on desktop"
        );

        // 2. 外部目录递归复制成功
        let copied_dir = res.copied.iter().find(|c| c.is_dir).unwrap();
        assert_eq!(copied_dir.name, "资料夹");
        assert_eq!(
            std::fs::read_to_string(
                Path::new(&copied_dir.path).join("子目录").join("a.md")
            )
            .unwrap(),
            "# doc"
        );

        // 3. 已在桌面目录顶层的项目被跳过（防止自拖回卡片重复复制）
        assert_eq!(res.skipped.len(), 1);
        // 4. 包含桌面目录的父级路径被拒绝（防止递归死循环）
        assert_eq!(res.failed.len(), 1);

        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn truncates_quick_command_output_to_last_20_lines() {
        let lines: Vec<String> = (1..=30).map(|i| format!("line-{i}")).collect();
        let joined = lines.join("\n");
        let truncated = truncate_last_lines(&joined, 20);
        let out_lines: Vec<&str> = truncated.lines().collect();
        assert_eq!(out_lines.len(), 20);
        assert_eq!(out_lines[0], "line-11");
        assert_eq!(out_lines[19], "line-30");
    }

    #[test]
    fn routes_lnk_url_and_docs_to_shell_open_and_executables_to_command() {
        assert!(should_use_shell_open(
            r"C:\Users\Demo\Desktop\VS Code.lnk",
            None,
            false
        ));
        assert!(should_use_shell_open(
            r"C:\Users\Demo\Desktop\GitHub.URL",
            None,
            false
        ));
        assert!(should_use_shell_open(
            r"C:\Docs\manual.pdf",
            Some("   "),
            false
        ));
        assert!(should_use_shell_open(r"C:\Docs\notes.txt", None, false));

        assert!(should_use_shell_open(
            r"shell:::{645FF040-5081-101B-9F08-00AA002F954E}",
            None,
            false
        ));
        assert!(should_use_shell_open(
            r"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}",
            None,
            false
        ));
        assert_eq!(
            extract_shell_clsid(r"shell:::{645ff040-5081-101b-9f08-00aa002f954e}").as_deref(),
            Some(RECYCLE_BIN_CLSID)
        );
        assert!(extract_shell_clsid(r"shell:::not-a-guid").is_none());
        assert!(
            extract_shell_clsid(r"shell:::{645FF040-5081-101B-9F08-00AA002F954E} & calc").is_none()
        );
        // 格式合法但不在桌面系统应用白名单内的 CLSID 应被拒绝（如上帝模式）
        assert!(extract_shell_clsid(r"shell:::{ED7BA470-8E54-465E-825C-99712043E01C}").is_none());

        assert!(!should_use_shell_open(r"C:\Tools\tool.exe", None, false));
        assert!(!should_use_shell_open(
            r"C:\Tools\tool.exe",
            Some("--help"),
            false
        ));
        assert!(!should_use_shell_open(r"C:\Tools\tool.exe", None, true));
        assert!(!should_use_shell_open(r"C:\Scripts\run.bat", None, false));
        assert!(!should_use_shell_open(r"C:\Scripts\run.cmd", None, false));
        assert!(!should_use_shell_open(r"C:\Scripts\run.com", None, false));
        assert!(!should_use_shell_open(r"C:\Scripts\run.ps1", None, false));
        assert!(!should_use_shell_open(r"C:\Docs\notes.txt", None, true));
        assert!(!should_use_shell_open(
            r"C:\Docs\notes.txt",
            Some("--arg"),
            false
        ));
    }

    #[test]
    fn encodes_valid_rgba_png_signature_and_dimensions() {
        let rgba = vec![
            10, 20, 30, 255, // (0,0)
            40, 50, 60, 128, // (1,0)
            70, 80, 90, 255, // (0,1)
            100, 110, 120, 0, // (1,1)
        ];
        let png = encode_rgba_png(2, 2, &rgba);
        assert!(png.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]));
        assert!(png.windows(4).any(|w| w == b"IHDR"));
        assert!(png.windows(4).any(|w| w == b"IDAT"));
        assert!(png.windows(4).any(|w| w == b"IEND"));
        assert_eq!(&png[16..20], &2u32.to_be_bytes());
        assert_eq!(&png[20..24], &2u32.to_be_bytes());
        assert!(encode_rgba_png(0, 2, &rgba).is_empty());
    }

    /// 建一个只属于本次测试的临时目录
    fn unique_temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "deck-pane-icon-{}-{}-{}",
            tag,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).expect("创建临时目录");
        dir
    }

    #[test]
    fn icon_cache_file_name_is_stable_hex_png() {
        let dir = unique_temp_dir("hash");
        let target = dir.join("demo.lnk");
        std::fs::write(&target, b"payload").expect("写入测试文件");

        let first = icon_cache_file_name(&target);
        let second = icon_cache_file_name(&target);
        assert_eq!(first, second, "同一份文件必须得到稳定缓存名");

        let stem = first.strip_suffix(".png").expect("缓存名必须以 .png 结尾");
        assert_eq!(stem.len(), 32, "缓存名应取 SHA-256 前 32 位 hex");
        assert!(
            stem.bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)),
            "缓存名只能是十六进制小写字符: {stem}"
        );

        // 内容一变（大小与 mtime 都变）就应换名，避免读到过期图标
        std::fs::write(&target, b"payload-changed-longer").expect("改写测试文件");
        let changed = icon_cache_file_name(&target);
        assert_ne!(first, changed, "文件内容变化后缓存名必须变化");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_unsafe_icon_request_names() {
        let valid = format!("{}.png", "a1b2c3d4e5f60718");
        assert_eq!(
            sanitize_icon_request_path(&valid).as_deref(),
            Some(valid.as_str()),
            "合法 hex 文件名应放行"
        );
        assert_eq!(
            sanitize_icon_request_path(&format!("/{valid}")).as_deref(),
            Some(valid.as_str()),
            "允许一个前导斜杠（tdicon://localhost/<name>）"
        );

        for bad in [
            "../secrets.png",
            "..\\secrets.png",
            "/a1b2c3d4e5f60718.png/../../x.png",
            "a1b2c3d4e5f60718.png.exe",
            "a1b2c3d4e5f6071.png",  // 只有 15 位
            "A1B2C3D4E5F60718.png", // 大写 hex
            "zzzzzzzzzzzzzzzz.png", // 非 hex
            "",
        ] {
            assert!(
                sanitize_icon_request_path(bad).is_none(),
                "应拒绝非法图标请求: {bad:?}"
            );
        }
    }

    #[test]
    fn prunes_oldest_icon_cache_files_beyond_limit() {
        let dir = unique_temp_dir("prune");
        let mut written = Vec::new();
        for index in 0..5u8 {
            let path = dir.join(format!("{index:032x}.png"));
            std::fs::write(&path, [index]).expect("写入缓存文件");
            written.push(path);
            // 保证 mtime 严格递增，让淘汰顺序可预测
            std::thread::sleep(std::time::Duration::from_millis(12));
        }

        prune_icon_cache(&dir, 3);

        let remaining: Vec<_> = std::fs::read_dir(&dir)
            .expect("读取缓存目录")
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(remaining.len(), 3, "超上限后应只保留 3 个文件");
        for oldest in written.iter().take(2) {
            let name = oldest.file_name().unwrap().to_string_lossy().into_owned();
            assert!(!remaining.contains(&name), "最旧的 {name} 应被淘汰");
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn reuses_existing_icon_cache_file_without_reencoding() {
        let dir = unique_temp_dir("reuse");
        let source = dir.join("demo.lnk");
        std::fs::write(&source, b"payload").expect("写入测试文件");
        let cache_dir = dir.join("icon-cache");

        // 预先按同一指纹放一份「已缓存」文件：命中后不应再走 GDI 提取
        std::fs::create_dir_all(&cache_dir).expect("创建缓存目录");
        let expected = icon_cache_file_name(&source);
        let cached_path = cache_dir.join(&expected);
        std::fs::write(&cached_path, b"cached-png").expect("写入缓存占位");

        let resolved = extract_path_icon_cache_file(&source, &cache_dir);
        assert_eq!(resolved.as_deref(), Some(expected.as_str()));
        assert_eq!(
            std::fs::read(&cached_path).expect("缓存文件应保持原样"),
            b"cached-png",
            "命中已有缓存时不得重写文件"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn concurrent_clipboard_reads_stay_serialized_without_heap_corruption() {
        use std::sync::{Arc, Barrier};

        let worker_count = 8;
        let barrier = Arc::new(Barrier::new(worker_count));
        let mut handles = Vec::with_capacity(worker_count);

        for _ in 0..worker_count {
            let b = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                b.wait();
                for _ in 0..40 {
                    let _ = is_clipboard_excluded_from_monitor();
                    let _ = read_clipboard_text_if_safe();
                }
            }));
        }

        for h in handles {
            h.join().expect("并发读取剪贴板线程不应 panic 或崩溃");
        }
    }

    #[test]
    fn computes_cpu_usage_percent_from_kernel_user_idle_deltas() {
        // kernel_delta = 600 (含 idle 400), user_delta = 400 => total = 1000, busy = 600 => 60.0%
        let pct = compute_cpu_usage_percent((1000, 2000, 3000), (1400, 2600, 3400));
        assert!((pct - 60.0).abs() < f32::EPSILON);

        // 无时间推进时安全返回 0.0
        assert_eq!(
            compute_cpu_usage_percent((100, 200, 300), (100, 200, 300)),
            0.0
        );

        #[cfg(windows)]
        {
            let mut monitor = SystemMonitor::new();
            let sample = monitor.sample();
            assert!(sample.total_memory_mb > 0);
            assert!(sample.used_memory_mb <= sample.total_memory_mb);
            assert!((0.0..=100.0).contains(&sample.cpu_percent));
            assert!((0.0..=100.0).contains(&sample.memory_percent));
        }
    }

    #[test]
    fn normalizes_local_target_paths_for_fast_shell_dispatch() {
        assert_eq!(normalize_local_target_path("   "), "");
        assert_eq!(normalize_local_target_path("D:"), r"D:\");
        assert_eq!(normalize_local_target_path("D:/"), r"D:\");
        assert_eq!(normalize_local_target_path(r"D:\\"), r"D:\");
        assert_eq!(
            normalize_local_target_path("  D:/Projects/deck-pane/  "),
            r"D:\Projects\deck-pane"
        );
        assert_eq!(
            normalize_local_target_path(r"\\nas\share\folder\"),
            r"\\nas\share\folder"
        );
        // 常规长度 \\?\ 与 \\?\UNC\ 前缀自动剥离以兼容 Shell API / wt.exe
        assert_eq!(normalize_local_target_path(r"\\?\D:\"), r"D:\");
        assert_eq!(
            normalize_local_target_path(r"\\?\D:\Projects\deck-pane\"),
            r"D:\Projects\deck-pane"
        );
        assert_eq!(
            normalize_local_target_path(r"\\?\UNC\nas\share\folder\"),
            r"\\nas\share\folder"
        );
        // 超长路径保留 \\?\ 前缀
        let long_seg = "a".repeat(260);
        let long_raw = format!(r"\\?\D:\{long_seg}\");
        let long_expected = format!(r"\\?\D:\{long_seg}");
        assert_eq!(normalize_local_target_path(&long_raw), long_expected);
    }

    #[test]
    fn guards_drive_root_ancestor_public_desktop_skip_and_preserves_mtime() {
        // 1. 盘符根路径（末尾已带 \）必须正确命中祖先目录防递归守卫，同时避免前缀误伤
        assert!(is_same_or_ancestor_path(r"c:\", r"c:\users\admin\desktop"));
        assert!(is_same_or_ancestor_path(r"c:\users", r"c:\users\admin\desktop"));
        assert!(!is_same_or_ancestor_path(r"c:\user", r"c:\users\admin\desktop"));

        // 2. 公共桌面顶层项应自动跳过，且顶层文件复制应保留原修改时间
        let base = std::env::temp_dir().join(format!(
            "deck_pane_copy_guard_test_{}",
            std::process::id()
        ));
        std::fs::remove_dir_all(&base).ok();
        let user_desktop = base.join("user_desktop");
        let public_desktop = base.join("public_desktop");
        let external = base.join("external");
        std::fs::create_dir_all(&user_desktop).unwrap();
        std::fs::create_dir_all(&public_desktop).unwrap();
        std::fs::create_dir_all(&external).unwrap();

        let pub_lnk = public_desktop.join("App.lnk");
        std::fs::write(&pub_lnk, "public shortcut").unwrap();

        let ext_doc = external.join("report.txt");
        std::fs::write(&ext_doc, "mtime check").unwrap();
        let old_time = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        std::fs::OpenOptions::new()
            .write(true)
            .open(&ext_doc)
            .unwrap()
            .set_modified(old_time)
            .unwrap();

        let res = copy_items_to_dir_with_skip_dirs(
            &user_desktop,
            &[public_desktop.as_path()],
            &[
                pub_lnk.to_string_lossy().into_owned(),
                ext_doc.to_string_lossy().into_owned(),
            ],
        )
        .unwrap();

        assert_eq!(res.skipped.len(), 1);
        assert_eq!(res.copied.len(), 1);
        let copied_mtime = std::fs::metadata(&res.copied[0].path)
            .unwrap()
            .modified()
            .unwrap();
        let diff = copied_mtime
            .duration_since(old_time)
            .or_else(|_| old_time.duration_since(copied_mtime))
            .unwrap();
        assert!(diff.as_secs() <= 2);

        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn rejects_empty_or_missing_paths_before_shell_launch() {
        assert_eq!(
            open_folder_or_terminal("   ", false),
            Err("目标路径不能为空".to_string())
        );
        assert_eq!(
            open_folder_or_terminal("shell:::{645FF040-5081-101B-9F08-00AA002F954E}", true),
            Err("系统虚拟应用不支持在终端中打开".to_string())
        );
        let missing = r"Z:\__deck_pane_nonexistent_mirror_dir_9f8e7d__";
        let err = open_folder_or_terminal(missing, false).expect_err("不存在的路径应立即返回错误");
        assert!(err.contains("目标路径不存在"));
    }
}
