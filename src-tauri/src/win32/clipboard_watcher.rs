// Windows 原生零轮询剪贴板实时监听模块（AddClipboardFormatListener + HWND_MESSAGE + 防抖合并）
//
// 设计目标：
// 1. 零轮询、零空闲 CPU：后台消息窗口线程阻塞于 GetMessageW，仅在系统剪贴板变化时被内核唤醒；
// 2. 防抖与序列号去重：120ms 防抖合并应用单次复制触发的多次 WM_CLIPBOARDUPDATE，并通过 GetClipboardSequenceNumber 去重；
// 3. 非阻塞回调：消息窗口只负责触发回调投递，不阻塞系统剪贴板通知链，退出时有序移除监听并销毁窗口。

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;

/// 剪贴板消息窗口类自增序号，避免线程 ID 复用导致 RegisterClassW 冲突
#[cfg(windows)]
static WATCHER_CLASS_SEQ: AtomicU64 = AtomicU64::new(1);

/// 本进程主动回写系统剪贴板后记录的序列号（用于跳过自身回写触发的重复同步）
static LAST_SELF_WRITE_SEQ: AtomicU32 = AtomicU32::new(0);

/// 记录本进程主动回写系统剪贴板产生的序列号（`seq == 0` 忽略）
pub fn record_self_clipboard_write(seq: u32) {
    if seq != 0 {
        LAST_SELF_WRITE_SEQ.store(seq, Ordering::SeqCst);
    }
}

/// 判断给定剪贴板序列号是否来自本进程最近一次主动回写
#[inline]
pub fn is_self_clipboard_write(seq: u32) -> bool {
    seq != 0 && LAST_SELF_WRITE_SEQ.load(Ordering::SeqCst) == seq
}

/// 判断当前系统剪贴板是否仍停留在“本进程主动回写”的那一次内容，避免重复入库
pub fn is_current_clipboard_from_self_write() -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::System::DataExchange::GetClipboardSequenceNumber;
        // SAFETY: GetClipboardSequenceNumber 为无指针参数的只读线程安全 Win32 查询。
        let current_seq = unsafe { GetClipboardSequenceNumber() };
        is_self_clipboard_write(current_seq)
    }

    #[cfg(not(windows))]
    {
        false
    }
}

/// 剪贴板更新防抖静默期（毫秒）：覆盖截图工具/浏览器多次写入格式之间的短暂间隔
#[cfg(windows)]
const CLIPBOARD_DEBOUNCE_MS: u32 = 120;

/// 防抖定时器 ID
#[cfg(windows)]
const DEBOUNCE_TIMER_ID: usize = 1;

/// 剪贴板实时监听器生命周期句柄
pub struct ClipboardWatcherHandle {
    stop_flag: Arc<AtomicBool>,
    thread_id: Arc<AtomicU32>,
    worker: Option<JoinHandle<()>>,
}

impl ClipboardWatcherHandle {
    /// 优雅停止剪贴板监听线程并等待退出
    pub fn stop(&mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        #[cfg(windows)]
        {
            use windows::Win32::Foundation::{LPARAM, WPARAM};
            use windows::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};

            let tid = self.thread_id.load(Ordering::SeqCst);
            if tid != 0 {
                // SAFETY: `tid` 为本结构体启动的监听线程 ID，向其投递 WM_QUIT 仅用于唤醒退出消息循环，无指针解引用。
                unsafe {
                    let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM(0), LPARAM(0));
                }
            }
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

impl Drop for ClipboardWatcherHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// 纯逻辑辅助：判断新序列号是否代表一次尚未处理的外部剪贴板变化
#[inline]
pub fn should_dispatch_clipboard_seq(last_seq: u32, current_seq: u32) -> bool {
    current_seq != 0 && current_seq != last_seq && !is_self_clipboard_write(current_seq)
}

/// 启动 Windows 原生剪贴板实时监听器；当检测到系统剪贴板更新并通过防抖与序列号去重后，调用 `on_change`
pub fn start_clipboard_watcher<F>(on_change: F) -> Result<ClipboardWatcherHandle, String>
where
    F: Fn() + Send + Sync + 'static,
{
    #[cfg(windows)]
    {
        use std::sync::mpsc;

        let stop_flag = Arc::new(AtomicBool::new(false));
        let thread_id = Arc::new(AtomicU32::new(0));
        let callback: Arc<dyn Fn() + Send + Sync> = Arc::new(on_change);

        let worker_stop = Arc::clone(&stop_flag);
        let worker_tid = Arc::clone(&thread_id);
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<(), String>>(1);

        let worker = std::thread::Builder::new()
            .name("deck-pane-clipboard-watcher".to_string())
            .spawn(move || {
                run_win32_clipboard_loop(worker_stop, worker_tid, callback, ready_tx);
            })
            .map_err(|e| format!("启动剪贴板监听线程失败: {e}"))?;

        match ready_rx.recv() {
            Ok(Ok(())) => Ok(ClipboardWatcherHandle {
                stop_flag,
                thread_id,
                worker: Some(worker),
            }),
            Ok(Err(err)) => {
                let _ = worker.join();
                Err(err)
            }
            Err(_) => {
                let _ = worker.join();
                Err("剪贴板监听线程异常退出".to_string())
            }
        }
    }

    #[cfg(not(windows))]
    {
        let _ = on_change;
        Ok(ClipboardWatcherHandle {
            stop_flag: Arc::new(AtomicBool::new(false)),
            thread_id: Arc::new(AtomicU32::new(0)),
            worker: None,
        })
    }
}

#[cfg(windows)]
struct WatcherWindowState {
    stop_flag: Arc<AtomicBool>,
    callback: Arc<dyn Fn() + Send + Sync>,
    last_seq: u32,
}

#[cfg(windows)]
// SAFETY: 仅由 Windows 消息分发机制在监听消息窗口线程内调用；GWLP_USERDATA 指向同线程栈上托管的 `Box<WatcherWindowState>`，
// 窗口销毁前已清零指针并在销毁后才释放 Box，不存在悬垂指针或跨线程数据竞争。
unsafe extern "system" fn clipboard_wnd_proc(
    hwnd: windows::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::Foundation::LRESULT;
    use windows::Win32::System::DataExchange::GetClipboardSequenceNumber;
    use windows::Win32::UI::WindowsAndMessaging::{
        DefWindowProcW, GetWindowLongPtrW, KillTimer, SetTimer, GWLP_USERDATA, WM_CLIPBOARDUPDATE,
        WM_TIMER,
    };

    match msg {
        WM_CLIPBOARDUPDATE => {
            let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut WatcherWindowState;
            if !ptr.is_null() {
                let state = &mut *ptr;
                if !state.stop_flag.load(Ordering::SeqCst) {
                    let _ = SetTimer(hwnd, DEBOUNCE_TIMER_ID, CLIPBOARD_DEBOUNCE_MS, None);
                }
            }
            LRESULT(0)
        }
        WM_TIMER if wparam.0 == DEBOUNCE_TIMER_ID => {
            let _ = KillTimer(hwnd, DEBOUNCE_TIMER_ID);
            let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut WatcherWindowState;
            if !ptr.is_null() {
                let state = &mut *ptr;
                if !state.stop_flag.load(Ordering::SeqCst) {
                    let current_seq = GetClipboardSequenceNumber();
                    if current_seq != 0 && current_seq != state.last_seq {
                        state.last_seq = current_seq;
                        if !is_self_clipboard_write(current_seq) {
                            (state.callback)();
                        }
                    }
                }
            }
            LRESULT(0)
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

#[cfg(windows)]
fn run_win32_clipboard_loop(
    stop_flag: Arc<AtomicBool>,
    thread_id: Arc<AtomicU32>,
    callback: Arc<dyn Fn() + Send + Sync>,
    ready_tx: std::sync::mpsc::SyncSender<Result<(), String>>,
) {
    use crate::win32::shell_ops::to_wide_null;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::DataExchange::{
        AddClipboardFormatListener, GetClipboardSequenceNumber, RemoveClipboardFormatListener,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, DispatchMessageW, GetMessageW, KillTimer, RegisterClassW,
        SetWindowLongPtrW, TranslateMessage, UnregisterClassW, GWLP_USERDATA, HWND_MESSAGE, MSG,
        WINDOW_EX_STYLE, WINDOW_STYLE, WNDCLASSW,
    };

    // SAFETY: 全部 Win32 窗口类注册、HWND_MESSAGE 窗口创建、剪贴板监听注册与消息循环均在本专职线程内顺序执行；
    // 退出前按 KillTimer -> RemoveClipboardFormatListener -> 清零 GWLP_USERDATA -> DestroyWindow -> UnregisterClassW -> drop(state) 严格逆序释放。
    unsafe {
        let tid = GetCurrentThreadId();
        thread_id.store(tid, Ordering::SeqCst);

        let hinstance = match GetModuleHandleW(PCWSTR::null()) {
            Ok(h) => h,
            Err(err) => {
                let _ = ready_tx.send(Err(format!("获取进程模块句柄失败: {err}")));
                return;
            }
        };

        // 使用线程 ID + 进程内自增序号拼出唯一类名，避免线程 ID 复用或单测并发冲突
        let class_seq = WATCHER_CLASS_SEQ.fetch_add(1, Ordering::Relaxed);
        let class_name = to_wide_null(&format!("DeckPaneClipboardWatcher_{tid}_{class_seq}"));
        let wc = WNDCLASSW {
            lpfnWndProc: Some(clipboard_wnd_proc),
            hInstance: hinstance.into(),
            lpszClassName: PCWSTR(class_name.as_ptr()),
            ..Default::default()
        };
        if RegisterClassW(&wc) == 0 {
            let _ = ready_tx.send(Err("注册剪贴板消息窗口类失败".to_string()));
            return;
        }

        let hwnd = match CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            PCWSTR(class_name.as_ptr()),
            PCWSTR::null(),
            WINDOW_STYLE::default(),
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            None,
            hinstance,
            None,
        ) {
            Ok(h) if !h.0.is_null() => h,
            Ok(_) => {
                let _ = UnregisterClassW(PCWSTR(class_name.as_ptr()), hinstance);
                let _ = ready_tx.send(Err("创建剪贴板消息窗口返回空句柄".to_string()));
                return;
            }
            Err(err) => {
                let _ = UnregisterClassW(PCWSTR(class_name.as_ptr()), hinstance);
                let _ = ready_tx.send(Err(format!("创建剪贴板消息窗口失败: {err}")));
                return;
            }
        };

        let mut state = Box::new(WatcherWindowState {
            stop_flag: Arc::clone(&stop_flag),
            callback,
            // 记录启动时刻的初始序列号，避免启动瞬间无变化误触发
            last_seq: GetClipboardSequenceNumber(),
        });
        let state_ptr = (&mut *state) as *mut WatcherWindowState;
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, state_ptr as isize);

        if let Err(err) = AddClipboardFormatListener(hwnd) {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            let _ = DestroyWindow(hwnd);
            let _ = UnregisterClassW(PCWSTR(class_name.as_ptr()), hinstance);
            let _ = ready_tx.send(Err(format!("注册系统剪贴板监听失败: {err}")));
            return;
        }

        let _ = ready_tx.send(Ok(()));

        let mut msg = MSG::default();
        while !stop_flag.load(Ordering::SeqCst) {
            let ret = GetMessageW(&mut msg, HWND::default(), 0, 0).0;
            if ret <= 0 {
                break;
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        let _ = KillTimer(hwnd, DEBOUNCE_TIMER_ID);
        let _ = RemoveClipboardFormatListener(hwnd);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
        let _ = DestroyWindow(hwnd);
        let _ = UnregisterClassW(PCWSTR(class_name.as_ptr()), hinstance);
        drop(state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deduplicates_clipboard_sequence_numbers() {
        LAST_SELF_WRITE_SEQ.store(0, Ordering::SeqCst);
        assert!(!should_dispatch_clipboard_seq(10, 0));
        assert!(!should_dispatch_clipboard_seq(10, 10));
        assert!(should_dispatch_clipboard_seq(10, 11));

        // 标记本进程回写序列号后，应跳过该序列号但放行后续外部变化
        record_self_clipboard_write(12);
        assert!(is_self_clipboard_write(12));
        assert!(!should_dispatch_clipboard_seq(11, 12));
        assert!(should_dispatch_clipboard_seq(12, 13));
        LAST_SELF_WRITE_SEQ.store(0, Ordering::SeqCst);
    }

    #[test]
    fn starts_and_stops_native_clipboard_watcher_cleanly() {
        let mut handle = start_clipboard_watcher(|| {}).expect("应能正常启动剪贴板监听线程");
        handle.stop();
    }
}
