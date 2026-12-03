// Win32 前台窗口变化监听与桌面窗口类识别模块
use std::sync::Arc;

/// 前台窗口切换回调类型别名
#[cfg(windows)]
type ForegroundCallback = Arc<dyn Fn(bool) + Send + Sync>;

/// 前台窗口监听线程生命周期句柄（支持主动停止与 Drop 自动清理）
pub struct ForegroundWatcherHandle {
    #[cfg(windows)]
    thread_id: u32,
    #[cfg(windows)]
    thread_handle: Option<std::thread::JoinHandle<()>>,
}

impl ForegroundWatcherHandle {
    /// 主动停止前台窗口监听并等待消息循环线程退出
    pub fn stop(&mut self) {
        #[cfg(windows)]
        {
            use windows::Win32::Foundation::{LPARAM, WPARAM};
            use windows::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};

            if let Some(handle) = self.thread_handle.take() {
                if self.thread_id != 0 {
                    unsafe {
                        let _ = PostThreadMessageW(self.thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
                    }
                }
                let _ = handle.join();
            }
        }
    }
}

impl Drop for ForegroundWatcherHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// 判断窗口类名是否属于 Windows 原生桌面宿主（Progman / WorkerW）
pub fn is_desktop_class(class_name: &str) -> bool {
    matches!(class_name, "Progman" | "WorkerW")
}

/// 判别窗口类名是否属于桌面容器或桌面图标视图节点
pub fn is_desktop_surface_class(class_name: &str) -> bool {
    matches!(
        class_name,
        "Progman" | "WorkerW" | "SHELLDLL_DefView" | "SysListView32"
    )
}

/// 综合窗口句柄（兼容桌面层自身透明画布句柄）与类名判断当前是否处于桌面态
pub fn classify_desktop_foreground(
    hwnd_raw: isize,
    own_desktop_hwnd: isize,
    class_name: &str,
) -> bool {
    hwnd_raw == 0
        || (own_desktop_hwnd != 0 && hwnd_raw == own_desktop_hwnd)
        || is_desktop_class(class_name)
}

/// 查询当前前台窗口是否属于桌面窗口（含指定桌面画布句柄）
#[cfg(windows)]
pub fn query_foreground_is_desktop_with(own_desktop_hwnd: isize) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    unsafe {
        let hwnd = GetForegroundWindow();
        is_hwnd_desktop(hwnd, own_desktop_hwnd)
    }
}

/// 查询当前前台窗口是否属于桌面窗口
#[cfg(windows)]
pub fn query_foreground_is_desktop() -> bool {
    query_foreground_is_desktop_with(0)
}

/// 非 Windows 平台占位实现
#[cfg(not(windows))]
pub fn query_foreground_is_desktop() -> bool {
    false
}

/// 非 Windows 平台带自身句柄的前台桌面判别占位实现
#[cfg(not(windows))]
pub fn query_foreground_is_desktop_with(_own_desktop_hwnd: isize) -> bool {
    false
}

/// 读取 Win32 窗口类名（失败时返回空字符串）
#[cfg(windows)]
fn read_hwnd_class_name(hwnd: windows::Win32::Foundation::HWND) -> String {
    use windows::Win32::UI::WindowsAndMessaging::GetClassNameW;

    if hwnd.0.is_null() {
        return String::new();
    }
    let mut buf = [0u16; 64];
    let len = unsafe { GetClassNameW(hwnd, &mut buf) };
    if len <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..len as usize])
}

/// 判断给定 Win32 窗口句柄是否对应桌面窗口、桌面图标视图或自身桌面透明画布
#[cfg(windows)]
pub fn is_hwnd_desktop(hwnd: windows::Win32::Foundation::HWND, own_desktop_hwnd: isize) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GA_ROOT};

    let raw = hwnd.0 as isize;
    if raw == 0 || (own_desktop_hwnd != 0 && raw == own_desktop_hwnd) {
        return true;
    }

    let name = read_hwnd_class_name(hwnd);
    if classify_desktop_foreground(raw, own_desktop_hwnd, &name) {
        return true;
    }

    // 当焦点落在桌面文件夹视图（SHELLDLL_DefView / SysListView32）时，核验其根窗口是否归属 Progman/WorkerW
    if matches!(name.as_str(), "SHELLDLL_DefView" | "SysListView32") {
        let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
        let root_name = read_hwnd_class_name(root);
        return is_desktop_class(&root_name);
    }
    false
}

/// 判断当前前台窗口是否属于 Win32 右键弹出菜单（#32768），避免截断上下文菜单交互
#[cfg(windows)]
pub fn is_popup_menu_foreground() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    let fg = unsafe { GetForegroundWindow() };
    read_hwnd_class_name(fg) == "#32768"
}

/// 判断给定窗口句柄（如 WindowFromPoint 返回目标）是否属于自身桌面画布或 Windows 桌面壳层表面
#[cfg(windows)]
pub fn is_hwnd_desktop_surface(
    hwnd: windows::Win32::Foundation::HWND,
    own_desktop_hwnd: isize,
) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GA_ROOT};

    let raw = hwnd.0 as isize;
    if raw == 0 {
        return false;
    }
    if own_desktop_hwnd != 0 && raw == own_desktop_hwnd {
        return true;
    }
    let name = read_hwnd_class_name(hwnd);
    if is_desktop_surface_class(&name) {
        return true;
    }
    let root = unsafe { GetAncestor(hwnd, GA_ROOT) };
    if root.0 != hwnd.0 && !root.0.is_null() {
        let root_raw = root.0 as isize;
        if own_desktop_hwnd != 0 && root_raw == own_desktop_hwnd {
            return true;
        }
        let root_name = read_hwnd_class_name(root);
        return is_desktop_surface_class(&root_name);
    }
    false
}

#[cfg(windows)]
std::thread_local! {
    static FOREGROUND_CALLBACK: std::cell::RefCell<Option<(isize, ForegroundCallback)>> =
        const { std::cell::RefCell::new(None) };
}

/// WinEventHook 系统回调：前台窗口切换时触发桌面状态同步
#[cfg(windows)]
unsafe extern "system" fn win_event_proc(
    _h_win_event_hook: windows::Win32::UI::Accessibility::HWINEVENTHOOK,
    event: u32,
    hwnd: windows::Win32::Foundation::HWND,
    _id_object: i32,
    _id_child: i32,
    _id_event_thread: u32,
    _dwms_event_time: u32,
) {
    use windows::Win32::UI::WindowsAndMessaging::EVENT_SYSTEM_FOREGROUND;

    if event != EVENT_SYSTEM_FOREGROUND {
        return;
    }

    // 先克隆 Arc 并立即释放 RefCell 借用，防止重入回调导致借用冲突
    let item = FOREGROUND_CALLBACK.with(|slot| {
        slot.borrow()
            .as_ref()
            .map(|(own_hwnd, cb)| (*own_hwnd, Arc::clone(cb)))
    });
    if let Some((own_hwnd, callback)) = item {
        let is_desktop = is_hwnd_desktop(hwnd, own_hwnd);
        callback(is_desktop);
    }
}

/// 在独立 Win32 消息循环线程启动前台窗口切换监听（零轮询开销）
#[cfg(windows)]
pub fn start_foreground_watcher<F: Fn(bool) + Send + Sync + 'static>(
    own_desktop_hwnd: isize,
    on_desktop_change: F,
) -> Result<ForegroundWatcherHandle, String> {
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent};
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, GetMessageW, TranslateMessage, EVENT_SYSTEM_FOREGROUND, MSG,
        WINEVENT_OUTOFCONTEXT,
    };

    let (tx, rx) = std::sync::mpsc::sync_channel::<Result<u32, String>>(1);
    let callback: ForegroundCallback = Arc::new(on_desktop_change);

    let handle = std::thread::Builder::new()
        .name("tool-dock-foreground-hook".to_string())
        .spawn(move || {
            let thread_id = unsafe { GetCurrentThreadId() };
            let hook = unsafe {
                SetWinEventHook(
                    EVENT_SYSTEM_FOREGROUND,
                    EVENT_SYSTEM_FOREGROUND,
                    None,
                    Some(win_event_proc),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT,
                )
            };

            if hook.is_invalid() {
                let _ = tx.send(Err("SetWinEventHook 注册前台监听失败".to_string()));
                return;
            }

            let initial_cb = Arc::clone(&callback);
            FOREGROUND_CALLBACK.with(|slot| {
                *slot.borrow_mut() = Some((own_desktop_hwnd, callback));
            });

            if tx.send(Ok(thread_id)).is_err() {
                FOREGROUND_CALLBACK.with(|slot| {
                    *slot.borrow_mut() = None;
                });
                unsafe {
                    let _ = UnhookWinEvent(hook);
                }
                return;
            }

            initial_cb(query_foreground_is_desktop_with(own_desktop_hwnd));

            let mut msg = MSG::default();
            unsafe {
                // GetMessageW 返回 > 0 表示有效消息，0 为 WM_QUIT，-1 为错误
                while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                let _ = UnhookWinEvent(hook);
            }

            FOREGROUND_CALLBACK.with(|slot| {
                *slot.borrow_mut() = None;
            });
        })
        .map_err(|e| format!("启动前台监听线程失败: {e}"))?;

    match rx.recv() {
        Ok(Ok(thread_id)) => Ok(ForegroundWatcherHandle {
            thread_id,
            thread_handle: Some(handle),
        }),
        Ok(Err(err)) => {
            let _ = handle.join();
            Err(err)
        }
        Err(_) => {
            let _ = handle.join();
            Err("前台监听线程初始化通道意外关闭".to_string())
        }
    }
}

/// 非 Windows 平台监听占位实现
#[cfg(not(windows))]
pub fn start_foreground_watcher<F: Fn(bool) + Send + Sync + 'static>(
    _own_desktop_hwnd: isize,
    on_desktop_change: F,
) -> Result<ForegroundWatcherHandle, String> {
    let _ = on_desktop_change;
    Ok(ForegroundWatcherHandle {})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_windows_desktop_classes() {
        assert!(is_desktop_class("Progman"));
        assert!(is_desktop_class("WorkerW"));
        assert!(!is_desktop_class("Chrome_WidgetWin_1"));
        assert!(!is_desktop_class("progman"));
        assert!(!is_desktop_class(""));

        assert!(classify_desktop_foreground(100, 100, "WRY_WINDOW"));
        assert!(!classify_desktop_foreground(200, 100, "WRY_WINDOW"));
        assert!(classify_desktop_foreground(0, 100, ""));
        assert!(is_desktop_surface_class("SHELLDLL_DefView"));
        assert!(is_desktop_surface_class("SysListView32"));
    }
}
