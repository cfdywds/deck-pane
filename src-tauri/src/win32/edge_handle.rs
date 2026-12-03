// Win32 4px 原生边缘触发条、多显示器邻接检测与全屏静默检测模块

/// 原生边缘触发条厚度（像素）
pub const EDGE_HANDLE_THICKNESS_PX: i32 = 4;

/// 边缘悬停防抖延迟（毫秒）
pub const EDGE_HANDLE_DEBOUNCE_MS: u64 = 120;

/// 抽屉停靠边缘枚举
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DockEdge {
    Top,
    Bottom,
    Left,
    Right,
}

/// 显示器或触发区域矩形（物理像素坐标）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScreenRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// 检测目标显示器的指定停靠边是否与另一块显示器相邻（避免跨屏误触滑出）
pub fn has_adjacent_monitor(monitors: &[ScreenRect], target_idx: usize, edge: DockEdge) -> bool {
    let Some(&target) = monitors.get(target_idx) else {
        return false;
    };

    monitors.iter().enumerate().any(|(idx, &other)| {
        if idx == target_idx {
            return false;
        }

        let y_overlap = target.top < other.bottom && target.bottom > other.top;
        let x_overlap = target.left < other.right && target.right > other.left;

        match edge {
            DockEdge::Left => y_overlap && (other.right - target.left).abs() <= 4,
            DockEdge::Right => y_overlap && (other.left - target.right).abs() <= 4,
            DockEdge::Top => x_overlap && (other.bottom - target.top).abs() <= 4,
            DockEdge::Bottom => x_overlap && (other.top - target.bottom).abs() <= 4,
        }
    })
}

/// 计算指定显示器停靠边中段 30%~70% 区域的 4px 边缘触发条矩形（避开屏幕四角与任务栏冲突）
pub fn compute_edge_handle_rect(monitor: ScreenRect, edge: DockEdge) -> ScreenRect {
    let width = (monitor.right - monitor.left).max(0);
    let height = (monitor.bottom - monitor.top).max(0);
    let x_start = monitor.left + (width * 30) / 100;
    let x_end = monitor.left + (width * 70) / 100;
    let y_start = monitor.top + (height * 30) / 100;
    let y_end = monitor.top + (height * 70) / 100;

    match edge {
        DockEdge::Top => ScreenRect {
            left: x_start,
            top: monitor.top,
            right: x_end,
            bottom: (monitor.top + EDGE_HANDLE_THICKNESS_PX).min(monitor.bottom),
        },
        DockEdge::Bottom => ScreenRect {
            left: x_start,
            top: (monitor.bottom - EDGE_HANDLE_THICKNESS_PX).max(monitor.top),
            right: x_end,
            bottom: monitor.bottom,
        },
        DockEdge::Left => ScreenRect {
            left: monitor.left,
            top: y_start,
            right: (monitor.left + EDGE_HANDLE_THICKNESS_PX).min(monitor.right),
            bottom: y_end,
        },
        DockEdge::Right => ScreenRect {
            left: (monitor.right - EDGE_HANDLE_THICKNESS_PX).max(monitor.left),
            top: y_start,
            right: monitor.right,
            bottom: y_end,
        },
    }
}

/// 边缘抽屉垂直停靠默认宽度（像素，支持紧凑双列拟真桌面排布）
const DRAWER_VERTICAL_WIDTH_PX: i32 = 560;

/// 边缘抽屉水平停靠默认高度（像素）
const DRAWER_HORIZONTAL_HEIGHT_PX: i32 = 320;

/// 边缘抽屉距离工作区边缘的外边距（像素）
const DRAWER_EDGE_MARGIN_PX: i32 = 12;

/// 批量检测主显示器四个停靠方向上是否存在相邻显示器
pub fn compute_adjacent_edges(monitors: &[ScreenRect], primary_idx: usize) -> Vec<DockEdge> {
    [
        DockEdge::Top,
        DockEdge::Bottom,
        DockEdge::Left,
        DockEdge::Right,
    ]
    .into_iter()
    .filter(|&edge| has_adjacent_monitor(monitors, primary_idx, edge))
    .collect()
}

/// 根据工作区矩形与停靠边缘计算抽屉窗口的物理像素矩形（含小屏宽度/高度夹紧与 12px 边距）
pub fn compute_drawer_bounds(work_area: ScreenRect, edge: DockEdge) -> ScreenRect {
    let area_w = (work_area.right - work_area.left).max(1);
    let area_h = (work_area.bottom - work_area.top).max(1);
    let margin_x = DRAWER_EDGE_MARGIN_PX.min(area_w / 2);
    let margin_y = DRAWER_EDGE_MARGIN_PX.min(area_h / 2);

    match edge {
        DockEdge::Left => {
            let width = DRAWER_VERTICAL_WIDTH_PX.min((area_w - margin_x * 2).max(1));
            let height = ((area_h * 82) / 100).max(1);
            let top = work_area.top + (area_h - height) / 2;
            let left = work_area.left + margin_x;
            ScreenRect {
                left,
                top,
                right: left + width,
                bottom: top + height,
            }
        }
        DockEdge::Right => {
            let width = DRAWER_VERTICAL_WIDTH_PX.min((area_w - margin_x * 2).max(1));
            let height = ((area_h * 82) / 100).max(1);
            let top = work_area.top + (area_h - height) / 2;
            let right = work_area.right - margin_x;
            ScreenRect {
                left: right - width,
                top,
                right,
                bottom: top + height,
            }
        }
        DockEdge::Top => {
            let width = ((area_w * 75) / 100).max(1);
            let height = DRAWER_HORIZONTAL_HEIGHT_PX.min((area_h - margin_y * 2).max(1));
            let left = work_area.left + (area_w - width) / 2;
            let top = work_area.top + margin_y;
            ScreenRect {
                left,
                top,
                right: left + width,
                bottom: top + height,
            }
        }
        DockEdge::Bottom => {
            let width = ((area_w * 75) / 100).max(1);
            let height = DRAWER_HORIZONTAL_HEIGHT_PX.min((area_h - margin_y * 2).max(1));
            let left = work_area.left + (area_w - width) / 2;
            let bottom = work_area.bottom - margin_y;
            ScreenRect {
                left,
                top: bottom - height,
                right: left + width,
                bottom,
            }
        }
    }
}

/// 检查当前是否处于全屏独占或全屏忙碌状态（全屏静默免打扰）
#[cfg(windows)]
pub fn is_fullscreen_busy() -> bool {
    use windows::Win32::UI::Shell::{
        SHQueryUserNotificationState, QUNS_BUSY, QUNS_RUNNING_D3D_FULL_SCREEN,
    };

    unsafe {
        SHQueryUserNotificationState()
            .map(|state| state == QUNS_BUSY || state == QUNS_RUNNING_D3D_FULL_SCREEN)
            .unwrap_or(false)
    }
}

/// 非 Windows 平台全屏检测占位实现
#[cfg(not(windows))]
pub fn is_fullscreen_busy() -> bool {
    false
}

/// 判断当前是否允许触发边缘抽屉（桌面壁纸态激活或开启全屏免打扰且处于全屏忙碌状态时抑制触发）
pub fn should_trigger_edge_handle(
    desktop_active: bool,
    fullscreen_quiet: bool,
    fullscreen_busy: bool,
) -> bool {
    !desktop_active && !(fullscreen_quiet && fullscreen_busy)
}

/// 将边缘悬停防抖时间夹紧到安全范围（20ms ~ 2000ms）
pub fn normalize_hover_debounce_ms(ms: u64) -> u32 {
    ms.clamp(20, 2000) as u32
}

/// Win32 边缘触发条窗口状态与生命周期封装（4px 原生感应条 + 动态防抖 + 全屏静默 + 桌面态休眠）
pub struct EdgeHandleWindow {
    #[cfg(windows)]
    hwnd_raw: std::sync::Arc<std::sync::atomic::AtomicIsize>,
    #[cfg(windows)]
    thread_handle: Option<std::thread::JoinHandle<()>>,
    #[allow(dead_code)]
    desktop_active: std::sync::Arc<std::sync::atomic::AtomicBool>,
    hover_debounce_ms: std::sync::Arc<std::sync::atomic::AtomicU64>,
    fullscreen_quiet: std::sync::Arc<std::sync::atomic::AtomicBool>,
    #[cfg(not(windows))]
    rect: ScreenRect,
}

#[cfg(windows)]
mod native_edge {
    use super::{
        is_fullscreen_busy, normalize_hover_debounce_ms, should_trigger_edge_handle, ScreenRect,
    };
    use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
    use std::sync::{Arc, OnceLock};
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{
        GetLastError, COLORREF, ERROR_CLASS_ALREADY_EXISTS, HINSTANCE, HWND, LPARAM, LRESULT,
        WPARAM,
    };
    use windows::Win32::Graphics::Gdi::{GetStockObject, HBRUSH, WHITE_BRUSH};
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW,
        GetWindowLongPtrW, KillTimer, LoadCursorW, PostMessageW, PostQuitMessage, RegisterClassW,
        SetLayeredWindowAttributes, SetTimer, SetWindowLongPtrW, SetWindowPos, ShowWindow,
        TranslateMessage, GWLP_USERDATA, HWND_TOPMOST, IDC_ARROW, LWA_ALPHA, MSG, SWP_NOACTIVATE,
        SW_SHOWNOACTIVATE, WM_APP, WM_CREATE, WM_DESTROY, WM_MOUSEMOVE, WM_NCDESTROY, WM_TIMER,
        WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
    };

    const DEBOUNCE_TIMER_ID: usize = 1;
    const WM_MOUSELEAVE: u32 = 0x02A3;
    const WM_APP_CLOSE_EDGE: u32 = WM_APP + 1;

    static EDGE_CLASS_INIT: OnceLock<Result<(), String>> = OnceLock::new();

    type TriggerCallback = Arc<dyn Fn() + Send + Sync + 'static>;

    struct EdgeWindowState {
        tracking_hover: bool,
        desktop_active: Arc<AtomicBool>,
        hover_debounce_ms: Arc<AtomicU64>,
        fullscreen_quiet: Arc<AtomicBool>,
        on_trigger: TriggerCallback,
    }

    fn edge_class_name() -> Vec<u16> {
        "DeckPaneEdgeHandle\0".encode_utf16().collect()
    }

    fn ensure_edge_class_registered() -> Result<(), String> {
        EDGE_CLASS_INIT
            .get_or_init(|| unsafe {
                let class_name = edge_class_name();
                let stock_brush = HBRUSH(GetStockObject(WHITE_BRUSH).0);
                let wc = WNDCLASSW {
                    lpfnWndProc: Some(edge_wnd_proc),
                    hInstance: HINSTANCE::default(),
                    hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
                    lpszClassName: PCWSTR(class_name.as_ptr()),
                    hbrBackground: stock_brush,
                    ..Default::default()
                };
                let atom = RegisterClassW(&wc);
                if atom == 0 {
                    let err = GetLastError();
                    if err != ERROR_CLASS_ALREADY_EXISTS {
                        return Err(format!("RegisterClassW 注册边缘触发窗口类失败: {err:?}"));
                    }
                }
                Ok(())
            })
            .clone()
    }

    unsafe extern "system" fn edge_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_CREATE => LRESULT(0),
            WM_MOUSEMOVE => {
                let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut EdgeWindowState;
                if !ptr.is_null() {
                    let state = &mut *ptr;
                    if state.desktop_active.load(Ordering::Acquire) {
                        state.tracking_hover = false;
                        return LRESULT(0);
                    }
                    if !state.tracking_hover {
                        state.tracking_hover = true;
                        let mut tme = TRACKMOUSEEVENT {
                            cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                            dwFlags: TME_LEAVE,
                            hwndTrack: hwnd,
                            dwHoverTime: 0,
                        };
                        let _ = TrackMouseEvent(&mut tme);
                        let debounce_ms = normalize_hover_debounce_ms(
                            state.hover_debounce_ms.load(Ordering::Acquire),
                        );
                        SetTimer(hwnd, DEBOUNCE_TIMER_ID, debounce_ms, None);
                    }
                }
                LRESULT(0)
            }
            WM_MOUSELEAVE => {
                let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut EdgeWindowState;
                if !ptr.is_null() {
                    let state = &mut *ptr;
                    state.tracking_hover = false;
                }
                let _ = KillTimer(hwnd, DEBOUNCE_TIMER_ID);
                LRESULT(0)
            }
            WM_TIMER => {
                if wparam.0 == DEBOUNCE_TIMER_ID {
                    let _ = KillTimer(hwnd, DEBOUNCE_TIMER_ID);
                    // 先克隆共享原子状态与回调并立即释放指针借用，再判断是否满足触发条件
                    let trigger_ctx = {
                        let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const EdgeWindowState;
                        if ptr.is_null() {
                            None
                        } else {
                            let state = &*ptr;
                            if state.tracking_hover {
                                Some((
                                    Arc::clone(&state.desktop_active),
                                    Arc::clone(&state.fullscreen_quiet),
                                    Arc::clone(&state.on_trigger),
                                ))
                            } else {
                                None
                            }
                        }
                    };
                    if let Some((desktop_active, fullscreen_quiet, callback)) = trigger_ctx {
                        if should_trigger_edge_handle(
                            desktop_active.load(Ordering::Acquire),
                            fullscreen_quiet.load(Ordering::Acquire),
                            is_fullscreen_busy(),
                        ) {
                            callback();
                        }
                    }
                }
                LRESULT(0)
            }
            WM_APP_CLOSE_EDGE => {
                let _ = DestroyWindow(hwnd);
                LRESULT(0)
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                LRESULT(0)
            }
            WM_NCDESTROY => {
                let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut EdgeWindowState;
                if !ptr.is_null() {
                    SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
                    drop(Box::from_raw(ptr));
                }
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    pub fn spawn_edge_window<F: Fn() + Send + Sync + 'static>(
        rect: ScreenRect,
        desktop_active: Arc<AtomicBool>,
        hover_debounce_ms: Arc<AtomicU64>,
        fullscreen_quiet: Arc<AtomicBool>,
        on_trigger: F,
    ) -> Result<(Arc<AtomicIsize>, std::thread::JoinHandle<()>), String> {
        ensure_edge_class_registered()?;

        let hwnd_raw = Arc::new(AtomicIsize::new(0));
        let hwnd_slot = Arc::clone(&hwnd_raw);
        let (tx, rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);

        let handle = std::thread::Builder::new()
            .name("deck-pane-edge-handle".to_string())
            .spawn(move || unsafe {
                let class_name = edge_class_name();
                let width = (rect.right - rect.left).max(1);
                let height = (rect.bottom - rect.top).max(1);
                let hwnd = match CreateWindowExW(
                    WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
                    PCWSTR(class_name.as_ptr()),
                    PCWSTR::null(),
                    WS_POPUP,
                    rect.left,
                    rect.top,
                    width,
                    height,
                    HWND::default(),
                    None,
                    HINSTANCE::default(),
                    None,
                ) {
                    Ok(h) => h,
                    Err(e) => {
                        let _ = tx.send(Err(format!("创建边缘触发窗口失败: {e}")));
                        return;
                    }
                };

                let state = Box::new(EdgeWindowState {
                    tracking_hover: false,
                    desktop_active,
                    hover_debounce_ms,
                    fullscreen_quiet,
                    on_trigger: Arc::new(on_trigger),
                });
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, Box::into_raw(state) as isize);
                let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 1, LWA_ALPHA);
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);

                hwnd_slot.store(hwnd.0 as isize, Ordering::SeqCst);
                let _ = tx.send(Ok(()));

                let mut msg = MSG::default();
                // GetMessageW 返回 > 0 表示有效消息，0 为 WM_QUIT，-1 为错误
                while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                hwnd_slot.store(0, Ordering::SeqCst);
            })
            .map_err(|e| format!("启动边缘触发线程失败: {e}"))?;

        match rx.recv() {
            Ok(Ok(())) => Ok((hwnd_raw, handle)),
            Ok(Err(err)) => {
                let _ = handle.join();
                Err(err)
            }
            Err(_) => {
                let _ = handle.join();
                Err("边缘触发窗口初始化通道意外关闭".to_string())
            }
        }
    }

    pub fn update_window_rect(hwnd_raw: isize, rect: ScreenRect) {
        if hwnd_raw == 0 {
            return;
        }
        let hwnd = HWND(hwnd_raw as _);
        let width = (rect.right - rect.left).max(1);
        let height = (rect.bottom - rect.top).max(1);
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                rect.left,
                rect.top,
                width,
                height,
                SWP_NOACTIVATE,
            );
        }
    }

    pub fn close_window(hwnd_raw: isize) {
        if hwnd_raw == 0 {
            return;
        }
        let hwnd = HWND(hwnd_raw as _);
        unsafe {
            let _ = PostMessageW(hwnd, WM_APP_CLOSE_EDGE, WPARAM(0), LPARAM(0));
        }
    }
}

impl EdgeHandleWindow {
    /// 创建并显示指定显示器停靠边的原生 4px 边缘触发窗口
    #[cfg(windows)]
    pub fn spawn<F: Fn() + Send + Sync + 'static>(
        monitor: ScreenRect,
        edge: DockEdge,
        desktop_active: std::sync::Arc<std::sync::atomic::AtomicBool>,
        hover_debounce_ms: u64,
        fullscreen_quiet: bool,
        on_trigger: F,
    ) -> Result<Self, String> {
        let rect = compute_edge_handle_rect(monitor, edge);
        let debounce_atomic =
            std::sync::Arc::new(std::sync::atomic::AtomicU64::new(hover_debounce_ms));
        let quiet_atomic =
            std::sync::Arc::new(std::sync::atomic::AtomicBool::new(fullscreen_quiet));
        let (hwnd_raw, thread_handle) = native_edge::spawn_edge_window(
            rect,
            std::sync::Arc::clone(&desktop_active),
            std::sync::Arc::clone(&debounce_atomic),
            std::sync::Arc::clone(&quiet_atomic),
            on_trigger,
        )?;
        Ok(Self {
            hwnd_raw,
            thread_handle: Some(thread_handle),
            desktop_active,
            hover_debounce_ms: debounce_atomic,
            fullscreen_quiet: quiet_atomic,
        })
    }

    /// 非 Windows 平台占位构造
    #[cfg(not(windows))]
    pub fn spawn<F: Fn() + Send + Sync + 'static>(
        monitor: ScreenRect,
        edge: DockEdge,
        desktop_active: std::sync::Arc<std::sync::atomic::AtomicBool>,
        hover_debounce_ms: u64,
        fullscreen_quiet: bool,
        on_trigger: F,
    ) -> Result<Self, String> {
        let _ = on_trigger;
        Ok(Self {
            desktop_active,
            hover_debounce_ms: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(
                hover_debounce_ms,
            )),
            fullscreen_quiet: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(
                fullscreen_quiet,
            )),
            rect: compute_edge_handle_rect(monitor, edge),
        })
    }

    /// 运行时热更新悬停防抖时间与全屏免打扰开关
    pub fn update_runtime_options(&self, hover_debounce_ms: u64, fullscreen_quiet: bool) {
        self.hover_debounce_ms
            .store(hover_debounce_ms, std::sync::atomic::Ordering::Release);
        self.fullscreen_quiet
            .store(fullscreen_quiet, std::sync::atomic::Ordering::Release);
    }

    /// 更新边缘触发条所在的显示器及停靠边位置
    pub fn update_position(&mut self, monitor: ScreenRect, edge: DockEdge) {
        let rect = compute_edge_handle_rect(monitor, edge);
        #[cfg(windows)]
        {
            let raw = self.hwnd_raw.load(std::sync::atomic::Ordering::SeqCst);
            native_edge::update_window_rect(raw, rect);
        }
        #[cfg(not(windows))]
        {
            self.rect = rect;
        }
    }
}

#[cfg(windows)]
impl Drop for EdgeHandleWindow {
    fn drop(&mut self) {
        let raw = self.hwnd_raw.load(std::sync::atomic::Ordering::SeqCst);
        native_edge::close_window(raw);
        if let Some(handle) = self.thread_handle.take() {
            let _ = handle.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_adjacent_monitor_along_shared_edge() {
        let primary = ScreenRect {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1080,
        };
        let secondary_right = ScreenRect {
            left: 1920,
            top: 0,
            right: 3840,
            bottom: 1080,
        };
        let monitors = vec![primary, secondary_right];

        assert!(has_adjacent_monitor(&monitors, 0, DockEdge::Right));
        assert!(!has_adjacent_monitor(&monitors, 0, DockEdge::Left));
        assert!(!has_adjacent_monitor(&monitors, 1, DockEdge::Right));
    }

    #[test]
    fn computes_edge_handle_rect_for_all_four_edges() {
        let monitor = ScreenRect {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1080,
        };

        assert_eq!(
            compute_edge_handle_rect(monitor, DockEdge::Top),
            ScreenRect {
                left: 576,
                top: 0,
                right: 1344,
                bottom: 4,
            }
        );
        assert_eq!(
            compute_edge_handle_rect(monitor, DockEdge::Bottom),
            ScreenRect {
                left: 576,
                top: 1076,
                right: 1344,
                bottom: 1080,
            }
        );
        assert_eq!(
            compute_edge_handle_rect(monitor, DockEdge::Left),
            ScreenRect {
                left: 0,
                top: 324,
                right: 4,
                bottom: 756,
            }
        );
        assert_eq!(
            compute_edge_handle_rect(monitor, DockEdge::Right),
            ScreenRect {
                left: 1916,
                top: 324,
                right: 1920,
                bottom: 756,
            }
        );

        let negative_left_monitor = ScreenRect {
            left: -1920,
            top: 0,
            right: 0,
            bottom: 1080,
        };
        assert_eq!(
            compute_edge_handle_rect(negative_left_monitor, DockEdge::Top),
            ScreenRect {
                left: -1344,
                top: 0,
                right: -576,
                bottom: 4,
            }
        );
    }

    #[test]
    fn serializes_and_deserializes_dock_edge_lowercase() {
        let json = serde_json::to_string(&DockEdge::Right).expect("序列化应成功");
        assert_eq!(json, "\"right\"");
        let parsed: DockEdge = serde_json::from_str("\"bottom\"").expect("反序列化应成功");
        assert_eq!(parsed, DockEdge::Bottom);
    }

    #[test]
    fn computes_drawer_bounds_for_all_four_edges_and_clamps_small_screens() {
        let work_area = ScreenRect {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1040,
        };
        let expected_v_height = (1040 * 82) / 100;
        let expected_v_top = (1040 - expected_v_height) / 2;

        assert_eq!(
            compute_drawer_bounds(work_area, DockEdge::Left),
            ScreenRect {
                left: 12,
                top: expected_v_top,
                right: 572,
                bottom: expected_v_top + expected_v_height,
            }
        );
        assert_eq!(
            compute_drawer_bounds(work_area, DockEdge::Right),
            ScreenRect {
                left: 1920 - 12 - 560,
                top: expected_v_top,
                right: 1908,
                bottom: expected_v_top + expected_v_height,
            }
        );

        let expected_h_width = (1920 * 75) / 100;
        let expected_h_left = (1920 - expected_h_width) / 2;
        assert_eq!(
            compute_drawer_bounds(work_area, DockEdge::Top),
            ScreenRect {
                left: expected_h_left,
                top: 12,
                right: expected_h_left + expected_h_width,
                bottom: 332,
            }
        );
        assert_eq!(
            compute_drawer_bounds(work_area, DockEdge::Bottom),
            ScreenRect {
                left: expected_h_left,
                top: 1040 - 12 - 320,
                right: expected_h_left + expected_h_width,
                bottom: 1028,
            }
        );

        // 验证非零工作区偏移与小屏宽度夹紧
        let small_area = ScreenRect {
            left: 48,
            top: 40,
            right: 408,
            bottom: 340,
        };
        let left_clamped = compute_drawer_bounds(small_area, DockEdge::Left);
        assert_eq!(left_clamped.left, 60);
        assert!(left_clamped.right <= small_area.right - 12);
        assert!(left_clamped.right - left_clamped.left < 560);

        let adj = compute_adjacent_edges(
            &[
                ScreenRect {
                    left: 0,
                    top: 0,
                    right: 1920,
                    bottom: 1080,
                },
                ScreenRect {
                    left: 1920,
                    top: 0,
                    right: 3840,
                    bottom: 1080,
                },
            ],
            0,
        );
        assert_eq!(adj, vec![DockEdge::Right]);
    }

    #[test]
    fn evaluates_edge_trigger_guard_for_desktop_and_fullscreen_states() {
        // 桌面壁纸态激活时一律抑制边缘触发
        assert!(!should_trigger_edge_handle(true, false, false));
        assert!(!should_trigger_edge_handle(true, true, true));
        // 开启全屏免打扰且当前处于全屏忙碌状态时抑制触发
        assert!(!should_trigger_edge_handle(false, true, true));
        // 关闭全屏免打扰时即使全屏也允许触发
        assert!(should_trigger_edge_handle(false, false, true));
        // 普通应用窗口且非桌面态允许触发
        assert!(should_trigger_edge_handle(false, true, false));
        assert!(should_trigger_edge_handle(false, false, false));
    }

    #[test]
    fn clamps_hover_debounce_ms_within_valid_bounds() {
        assert_eq!(normalize_hover_debounce_ms(0), 20);
        assert_eq!(normalize_hover_debounce_ms(19), 20);
        assert_eq!(normalize_hover_debounce_ms(120), 120);
        assert_eq!(normalize_hover_debounce_ms(2000), 2000);
        assert_eq!(normalize_hover_debounce_ms(5000), 2000);
    }
}
