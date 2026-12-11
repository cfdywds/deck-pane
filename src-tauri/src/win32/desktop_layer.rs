// Win32 桌面层窗口置底、穿透与命中区域跟踪模块
use serde::Deserialize;
use serde::Serialize;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicI32;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::sync::RwLock;

/// 桌面窗口子类化标识 ID
#[cfg(windows)]
const DESKTOP_SUBCLASS_ID: usize = 0x5444_4453;

/// 自定义消息：异步将桌面画布恢复至壁纸图标层之上、普通应用之下
#[cfg(windows)]
const WM_APP_ENSURE_DESKTOP: u32 = windows::Win32::UI::WindowsAndMessaging::WM_APP + 21;

/// 判别 WM_SYSCOMMAND 是否属于最小化请求（在禁止隐藏时应拦截）
pub fn should_block_desktop_syscommand(allow_hide: bool, wparam: usize) -> bool {
    !allow_hide && (wparam & 0xFFF0) == 0xF020
}

/// 判别窗口坐标是否处于 Windows 最小化时的离屏隐藏坐标（如 -32000）
pub fn is_iconic_offscreen_pos(x: i32, y: i32) -> bool {
    x <= -30000 || y <= -30000
}

/// 前端上报的可交互命中矩形（卡片、悬浮球等区域）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HitRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// 线程安全的可点击区域追踪器，用于控制 WS_EX_TRANSPARENT 切换并通知穿透同步线程
#[derive(Default, Clone)]
pub struct HitRegionTracker {
    rects: Arc<RwLock<Vec<HitRect>>>,
    sync_tx: Arc<RwLock<Option<std::sync::mpsc::SyncSender<()>>>>,
}

impl HitRegionTracker {
    /// 更新当前可交互矩形列表，并立即唤醒穿透同步线程按当前光标位置刷新
    pub fn set_rects(&self, next: Vec<HitRect>) {
        if let Ok(mut guard) = self.rects.write() {
            *guard = next;
        }
        self.notify_sync();
    }

    /// 绑定穿透状态同步通知发送端
    pub fn attach_sync_sender(&self, tx: std::sync::mpsc::SyncSender<()>) {
        if let Ok(mut guard) = self.sync_tx.write() {
            *guard = Some(tx);
        }
    }

    /// 解绑穿透状态同步通知发送端
    pub fn detach_sync_sender(&self) {
        if let Ok(mut guard) = self.sync_tx.write() {
            *guard = None;
        }
    }

    /// 非阻塞请求后台穿透工作线程立即重算 WS_EX_TRANSPARENT 状态
    pub fn notify_sync(&self) {
        if let Ok(guard) = self.sync_tx.read() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.try_send(());
            }
        }
    }

    /// 判断屏幕或窗口坐标点是否落入任一可交互区域内
    pub fn contains_point(&self, px: i32, py: i32) -> bool {
        self.rects
            .read()
            .map(|list| {
                list.iter().any(|r| {
                    r.width > 0
                        && r.height > 0
                        && px >= r.x
                        && px <= r.x.saturating_add(r.width)
                        && py >= r.y
                        && py <= r.y.saturating_add(r.height)
                })
            })
            .unwrap_or(false)
    }
}

/// 桌面层子类状态（控制是否允许主动隐藏，并保证清理阶段只释放一次引用）
#[derive(Default)]
struct DesktopSubclassState {
    allow_hide: AtomicBool,
    #[cfg(windows)]
    detached: AtomicBool,
    #[cfg(windows)]
    display_tx: std::sync::Mutex<Option<std::sync::mpsc::SyncSender<()>>>,
}

/// 桌面置底层窗口防护句柄（用于允许主动隐藏或手动解除子类化）
pub struct DesktopLayerHandle {
    #[cfg(windows)]
    hwnd_raw: isize,
    state: Arc<DesktopSubclassState>,
}

impl DesktopLayerHandle {
    /// 注册显示变化通知通道；窗口过程仅做非阻塞投递。
    #[cfg(windows)]
    pub fn set_display_change_sender(&self, tx: std::sync::mpsc::SyncSender<()>) {
        if let Ok(mut sender) = self.state.display_tx.lock() {
            *sender = Some(tx);
        }
    }
    /// 控制是否允许外部隐藏桌面窗口（例如应用主动隐藏桌面层时设为 true）
    pub fn set_allow_hide(&self, allow: bool) {
        self.state.allow_hide.store(allow, Ordering::Release);
    }

    /// 解除桌面窗口的 Win+D 防护子类（须在创建窗口的 UI 线程调用，并清除 Shell 所有者关系）
    pub fn detach(&self) {
        #[cfg(windows)]
        {
            use windows::Win32::Foundation::HWND;
            use windows::Win32::UI::Shell::RemoveWindowSubclass;
            use windows::Win32::UI::WindowsAndMessaging::{SetWindowLongPtrW, GWLP_HWNDPARENT};

            if self.hwnd_raw == 0 {
                return;
            }
            if !self.state.detached.swap(true, Ordering::AcqRel) {
                let hwnd = HWND(self.hwnd_raw as _);
                unsafe {
                    SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, 0);
                }
                let removed = unsafe {
                    RemoveWindowSubclass(hwnd, Some(desktop_subclass_proc), DESKTOP_SUBCLASS_ID)
                };
                if removed.as_bool() {
                    let raw = Arc::as_ptr(&self.state);
                    unsafe {
                        Arc::decrement_strong_count(raw);
                    }
                }
            }
        }
    }
}

/// 切换桌面窗口的鼠标穿透属性（WS_EX_TRANSPARENT）
#[cfg(windows)]
pub fn apply_click_through(hwnd_raw: isize, click_through: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_EX_LAYERED, WS_EX_TOOLWINDOW,
        WS_EX_TRANSPARENT,
    };

    if hwnd_raw == 0 {
        return;
    }

    unsafe {
        let hwnd = HWND(hwnd_raw as _);
        let mut style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        style |= WS_EX_LAYERED.0 | WS_EX_TOOLWINDOW.0;
        if click_through {
            style |= WS_EX_TRANSPARENT.0;
        } else {
            style &= !WS_EX_TRANSPARENT.0;
        }
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style as isize);
        let _ = SetWindowPos(
            hwnd,
            HWND::default(),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
    }
}

/// 非 Windows 平台鼠标穿透占位实现
#[cfg(not(windows))]
pub fn apply_click_through(_hwnd_raw: isize, _click_through: bool) {}

/// 判断两个 HWND 是否相等
#[cfg(windows)]
fn hwnd_eq(a: windows::Win32::Foundation::HWND, b: windows::Win32::Foundation::HWND) -> bool {
    a.0 == b.0
}

/// 查找承载桌面图标与壁纸的 Shell 宿主窗口（优先查找含 SHELLDLL_DefView 的 Progman 或 WorkerW）
#[cfg(windows)]
fn find_desktop_shell_hwnd() -> Option<windows::Win32::Foundation::HWND> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, FindWindowExW, FindWindowW};

    unsafe extern "system" fn enum_workerw_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let def_view_cls: Vec<u16> = "SHELLDLL_DefView\0".encode_utf16().collect();
        let def_view = FindWindowExW(hwnd, None, PCWSTR(def_view_cls.as_ptr()), None);
        if let Ok(found) = def_view {
            if !found.0.is_null() {
                let slot = &mut *(lparam.0 as *mut isize);
                *slot = hwnd.0 as isize;
                return BOOL(0);
            }
        }
        BOOL(1)
    }

    let progman_cls: Vec<u16> = "Progman\0".encode_utf16().collect();
    let def_view_cls: Vec<u16> = "SHELLDLL_DefView\0".encode_utf16().collect();

    unsafe {
        let progman = FindWindowW(PCWSTR(progman_cls.as_ptr()), None).ok();
        if let Some(pg) = progman {
            if !pg.0.is_null() {
                if let Ok(def) = FindWindowExW(pg, None, PCWSTR(def_view_cls.as_ptr()), None) {
                    if !def.0.is_null() {
                        return Some(pg);
                    }
                }
            }
        }

        let mut worker_raw: isize = 0;
        let _ = EnumWindows(
            Some(enum_workerw_proc),
            LPARAM(&mut worker_raw as *mut _ as isize),
        );
        if worker_raw != 0 {
            return Some(HWND(worker_raw as _));
        }

        progman.filter(|h| !h.0.is_null())
    }
}

/// 判断桌面画布窗口是否已稳居桌面 Shell 之上且处于非最小化可见状态
#[cfg(windows)]
fn is_desktop_properly_layered(hwnd: windows::Win32::Foundation::HWND) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindow, IsIconic, IsWindowVisible, GW_HWNDPREV, GW_OWNER,
    };

    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return false;
        }
        if let Some(shell_hwnd) = find_desktop_shell_hwnd() {
            let owner_ok = GetWindow(hwnd, GW_OWNER)
                .map(|o| hwnd_eq(o, shell_hwnd))
                .unwrap_or(false);
            let prev = GetWindow(shell_hwnd, GW_HWNDPREV);
            let z_ok = prev.map(|p| hwnd_eq(p, hwnd)).unwrap_or(false);
            return owner_ok && z_ok;
        }
        true
    }
}

/// 将桌面 Shell（Progman/WorkerW）设为桌面画布窗口的 Win32 Owner（内核级同帧绑定，消除 Win+D 后点击闪烁）
#[cfg(windows)]
fn ensure_shell_owner_bound(
    hwnd: windows::Win32::Foundation::HWND,
    shell_hwnd: windows::Win32::Foundation::HWND,
) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindow, SetWindowLongPtrW, GWLP_HWNDPARENT, GW_OWNER,
    };

    unsafe {
        let already_owned = GetWindow(hwnd, GW_OWNER)
            .map(|o| hwnd_eq(o, shell_hwnd))
            .unwrap_or(false);
        if !already_owned {
            SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, shell_hwnd.0 as isize);
        }
    }
}

/// 确保桌面画布可见未最小化，且紧贴桌面壁纸/图标窗口（Progman/WorkerW）之上、普通应用之下（免疫 Win+D 与点击闪烁）
#[cfg(windows)]
fn ensure_desktop_above_shell(hwnd: windows::Win32::Foundation::HWND) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindow, GetWindowLongPtrW, IsIconic, IsWindowVisible, SetWindowPos, ShowWindow,
        GWL_EXSTYLE, GW_HWNDPREV, HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SW_SHOWNOACTIVATE, WS_EX_TOPMOST,
    };

    unsafe {
        if IsIconic(hwnd).as_bool() || !IsWindowVisible(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
        if let Some(shell_hwnd) = find_desktop_shell_hwnd() {
            // 先在内核层将 desktop 绑定为 shell_hwnd 的 Owned 窗口，阻止点击桌面瞬间把 Progman 抬到前面
            ensure_shell_owner_bound(hwnd, shell_hwnd);

            let prev = GetWindow(shell_hwnd, GW_HWNDPREV).ok();
            if let Some(p) = prev {
                if hwnd_eq(p, hwnd) {
                    return;
                }
            }

            // 沿 GW_HWNDPREV 向上跳过 Topmost / 不可见窗口与自身，找到紧邻桌面上方的普通窗口；
            // 找不到时一律使用 HWND_BOTTOM（绝不传 HWND_TOP，防止把透明画布抬到 Sublime Text 等普通应用上方）
            let mut cursor = prev;
            let mut insert_after = HWND_BOTTOM;
            let mut steps = 0usize;
            while let Some(candidate) = cursor {
                if candidate.0.is_null() || steps >= 128 {
                    break;
                }
                steps += 1;
                if !hwnd_eq(candidate, hwnd) && IsWindowVisible(candidate).as_bool() {
                    let ex = GetWindowLongPtrW(candidate, GWL_EXSTYLE) as u32;
                    if (ex & WS_EX_TOPMOST.0) == 0 {
                        insert_after = candidate;
                        break;
                    }
                }
                cursor = GetWindow(candidate, GW_HWNDPREV).ok();
            }

            let _ = SetWindowPos(
                hwnd,
                insert_after,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

/// 请求将桌面画布恢复至壁纸图标层之上的公开入口（可安全从前台钩子等后台线程调用）
#[cfg(windows)]
pub fn request_ensure_desktop_layer(hwnd_raw: isize) {
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::PostMessageW;

    if hwnd_raw == 0 {
        return;
    }
    unsafe {
        let _ = PostMessageW(
            HWND(hwnd_raw as _),
            WM_APP_ENSURE_DESKTOP,
            WPARAM(0),
            LPARAM(0),
        );
    }
}

/// 非 Windows 平台桌面置层恢复占位实现
#[cfg(not(windows))]
pub fn request_ensure_desktop_layer(_hwnd_raw: isize) {}

/// 读取子类状态中的 allow_hide 标志
#[cfg(windows)]
unsafe fn read_allow_hide(dw_ref_data: usize) -> bool {
    if dw_ref_data == 0 {
        return false;
    }
    let state = &*(dw_ref_data as *const DesktopSubclassState);
    state.allow_hide.load(Ordering::Acquire)
}

/// 桌面层窗口子类化消息处理：拦截 Win+D 导致的隐藏/最小化并维持紧贴壁纸图标之上的 Z 序
#[cfg(windows)]
unsafe extern "system" fn desktop_subclass_proc(
    hwnd: windows::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
    _uid_subclass: usize,
    dw_ref_data: usize,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        PostMessageW, SetWindowLongPtrW, SWP_HIDEWINDOW, SWP_NOMOVE, SWP_NOSIZE, WINDOWPOS,
        WM_NCDESTROY, WM_SHOWWINDOW, WM_SYSCOMMAND, WM_WINDOWPOSCHANGED, WM_WINDOWPOSCHANGING,
    };

    if dw_ref_data != 0 && is_display_change_message(msg, wparam.0) {
        let state = &*(dw_ref_data as *const DesktopSubclassState);
        if let Ok(sender) = state.display_tx.try_lock() {
            if let Some(sender) = sender.as_ref() {
                let _ = sender.try_send(());
            }
        }
    }

    if msg == WM_SYSCOMMAND {
        let allow_hide = read_allow_hide(dw_ref_data);
        if should_block_desktop_syscommand(allow_hide, wparam.0) {
            return LRESULT(0);
        }
    } else if msg == WM_SHOWWINDOW && wparam.0 == 0 {
        if !read_allow_hide(dw_ref_data) {
            let _ = PostMessageW(hwnd, WM_APP_ENSURE_DESKTOP, WPARAM(0), LPARAM(0));
        }
    } else if msg == WM_WINDOWPOSCHANGING && lparam.0 != 0 {
        if !read_allow_hide(dw_ref_data) {
            let pos = lparam.0 as *mut WINDOWPOS;
            (*pos).flags &= !SWP_HIDEWINDOW;
            if ((*pos).flags & SWP_NOMOVE).0 == 0 && is_iconic_offscreen_pos((*pos).x, (*pos).y) {
                (*pos).flags |= SWP_NOMOVE | SWP_NOSIZE;
            }
        }
    } else if msg == WM_WINDOWPOSCHANGED {
        if !read_allow_hide(dw_ref_data) && !is_desktop_properly_layered(hwnd) {
            let _ = PostMessageW(hwnd, WM_APP_ENSURE_DESKTOP, WPARAM(0), LPARAM(0));
        }
    } else if msg == WM_APP_ENSURE_DESKTOP {
        if !read_allow_hide(dw_ref_data) {
            ensure_desktop_above_shell(hwnd);
        }
        return LRESULT(0);
    } else if msg == WM_NCDESTROY && dw_ref_data != 0 {
        SetWindowLongPtrW(
            hwnd,
            windows::Win32::UI::WindowsAndMessaging::GWLP_HWNDPARENT,
            0,
        );
        let state_ptr = dw_ref_data as *const DesktopSubclassState;
        let state = &*state_ptr;
        if !state.detached.swap(true, Ordering::AcqRel) {
            let _ = RemoveWindowSubclass(hwnd, Some(desktop_subclass_proc), DESKTOP_SUBCLASS_ID);
            drop(Arc::from_raw(state_ptr));
        }
    }

    DefSubclassProc(hwnd, msg, wparam, lparam)
}

/// 配置窗口为桌面置底层（HWND_BOTTOM + WS_EX_TOOLWINDOW + Win+D 防护子类）
#[cfg(windows)]
pub fn configure_desktop_window(hwnd_raw: isize) -> Result<DesktopLayerHandle, String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::SetWindowSubclass;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    };

    if hwnd_raw == 0 {
        return Err("无效的桌面窗口句柄 0".to_string());
    }

    let state = Arc::new(DesktopSubclassState::default());
    let raw_state_ptr = Arc::into_raw(Arc::clone(&state));

    unsafe {
        let hwnd = HWND(hwnd_raw as _);
        let mut style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        style |= WS_EX_TOOLWINDOW.0;
        style &= !WS_EX_APPWINDOW.0;
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style as isize);

        let _ = SetWindowPos(
            hwnd,
            HWND::default(),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
        ensure_desktop_above_shell(hwnd);

        let ok = SetWindowSubclass(
            hwnd,
            Some(desktop_subclass_proc),
            DESKTOP_SUBCLASS_ID,
            raw_state_ptr as usize,
        );

        if !ok.as_bool() {
            drop(Arc::from_raw(raw_state_ptr));
            return Err("SetWindowSubclass 注册桌面防护子类失败".to_string());
        }
    }

    Ok(DesktopLayerHandle { hwnd_raw, state })
}

/// 非 Windows 平台桌面置底层配置占位实现
#[cfg(not(windows))]
pub fn configure_desktop_window(hwnd_raw: isize) -> Result<DesktopLayerHandle, String> {
    if hwnd_raw == 0 {
        return Err("无效的桌面窗口句柄 0".to_string());
    }
    Ok(DesktopLayerHandle {
        state: Arc::new(DesktopSubclassState::default()),
    })
}

/// 带安全防锁死恢复的穿透状态决策：当非桌面态激活时若曾处于非穿透，必须立即恢复空白穿透
pub fn resolve_click_through_with_safety(
    tracker: &HitRegionTracker,
    desktop_active: bool,
    last_click_through: bool,
    px: i32,
    py: i32,
) -> Option<bool> {
    if !desktop_active {
        return if last_click_through { None } else { Some(true) };
    }
    compute_next_click_through(tracker, true, last_click_through, px, py)
}
pub fn compute_next_click_through(
    tracker: &HitRegionTracker,
    desktop_active: bool,
    last_click_through: bool,
    px: i32,
    py: i32,
) -> Option<bool> {
    if !desktop_active {
        return None;
    }
    let next_click_through = !tracker.contains_point(px, py);
    if next_click_through != last_click_through {
        Some(next_click_through)
    } else {
        None
    }
}

/// 仅供 `compute_next_click_through` 保持独立注释签名
fn _keep_section_clean() {}

/// 根据命中区域、桌面态激活标记与裸露桌面判别，统一计算是否应启用鼠标穿透
pub fn resolve_click_through_with_exposure(
    tracker: &HitRegionTracker,
    desktop_active: bool,
    exposed_on_desktop: bool,
    px: i32,
    py: i32,
) -> bool {
    let in_hit_rect = tracker.contains_point(px, py);
    !(in_hit_rect && (desktop_active || exposed_on_desktop))
}

/// 读取当前 Win32 窗口真实的 WS_EX_TRANSPARENT 穿透标志
#[cfg(windows)]
fn is_window_click_through(hwnd_raw: isize) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, GWL_EXSTYLE, WS_EX_TRANSPARENT,
    };

    if hwnd_raw == 0 {
        return true;
    }
    unsafe {
        let style = GetWindowLongPtrW(HWND(hwnd_raw as _), GWL_EXSTYLE) as u32;
        (style & WS_EX_TRANSPARENT.0) != 0
    }
}

/// 检查屏幕坐标点是否直接裸露于桌面之上（通过 EnumWindows 精确排除所有可见普通应用窗口覆盖，彻底避免 WindowFromPoint 命中自身造成非穿透死锁）
#[cfg(windows)]
fn is_point_on_exposed_desktop(hwnd_raw: isize, px: i32, py: i32) -> bool {
    use crate::win32::foreground_hook::is_hwnd_desktop_surface;
    use crate::win32::foreground_hook::is_popup_menu_foreground;
    use std::ffi::c_void;
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetLayeredWindowAttributes, GetWindowLongPtrW, GetWindowRect, IsIconic,
        IsWindowVisible, GWL_EXSTYLE, LAYERED_WINDOW_ATTRIBUTES_FLAGS, LWA_ALPHA, WS_EX_LAYERED,
        WS_EX_TRANSPARENT,
    };

    if is_popup_menu_foreground() {
        return false;
    }

    struct OcclusionQuery {
        own_desktop_hwnd: isize,
        px: i32,
        py: i32,
        covered: bool,
    }

    unsafe extern "system" fn check_occlusion_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let query = &mut *(lparam.0 as *mut OcclusionQuery);
        // EnumWindows 按 Z-order 从上到下枚举；到达自身桌面层时，后续窗口均位于桌面背后，提前结束扫描
        if hwnd.0 as isize == query.own_desktop_hwnd {
            return BOOL(0);
        }
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return BOOL(1);
        }
        // 跳过桌面壳层（Progman/WorkerW/SHELLDLL_DefView/SysListView32）
        if is_hwnd_desktop_surface(hwnd, query.own_desktop_hwnd) {
            return BOOL(1);
        }
        // 跳过已被 Windows DWM 隐身（如其他虚拟桌面或挂起 UWP 窗口）的窗口
        let mut cloaked: u32 = 0;
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut c_void,
            std::mem::size_of::<u32>() as u32,
        )
        .is_ok()
            && cloaked != 0
        {
            return BOOL(1);
        }
        // 跳过纯鼠标穿透辅助覆盖层与全透明占位窗口
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        if (ex_style & WS_EX_TRANSPARENT.0) != 0 {
            return BOOL(1);
        }
        if (ex_style & WS_EX_LAYERED.0) != 0 {
            let mut alpha: u8 = 255;
            let mut flags = LAYERED_WINDOW_ATTRIBUTES_FLAGS(0);
            if GetLayeredWindowAttributes(hwnd, None, Some(&mut alpha), Some(&mut flags)).is_ok()
                && (flags.0 & LWA_ALPHA.0) != 0
                && alpha == 0
            {
                return BOOL(1);
            }
        }

        // 优先使用 DWM 真实可见边界（剔除 Win10/11 不可见阴影边），失败回退 GetWindowRect
        let mut rect = RECT::default();
        let got_rect = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut RECT as *mut c_void,
            std::mem::size_of::<RECT>() as u32,
        )
        .is_ok()
            || GetWindowRect(hwnd, &mut rect).is_ok();
        if !got_rect || rect.right <= rect.left || rect.bottom <= rect.top {
            return BOOL(1);
        }

        if query.px >= rect.left
            && query.px < rect.right
            && query.py >= rect.top
            && query.py < rect.bottom
        {
            query.covered = true;
            return BOOL(0);
        }

        BOOL(1)
    }

    let mut query = OcclusionQuery {
        own_desktop_hwnd: hwnd_raw,
        px,
        py,
        covered: false,
    };
    unsafe {
        let _ = EnumWindows(
            Some(check_occlusion_proc),
            LPARAM(&mut query as *mut OcclusionQuery as isize),
        );
    }
    !query.covered
}

/// 无锁共享的光标最新坐标与空白桌面滚轮槽（仅由低级鼠标钩子写入，后台同步线程消费）
#[cfg(windows)]
#[derive(Default)]
struct HookCursorSlot {
    has_pos: AtomicBool,
    x: AtomicI32,
    y: AtomicI32,
    /// 待消费的滚轮累计步进：正值表示下一页（向下/向右滚），负值表示上一页（向上/向左滚）
    wheel_delta: AtomicI32,
}

/// 将 Windows WM_MOUSEWHEEL / WM_MOUSEHWHEEL 的 mouseData 归一化为翻页方向增量（>0 下一页，<0 上一页）
#[cfg(any(windows, test))]
fn normalize_mouse_wheel_delta(msg_id: u32, mouse_data: u32) -> i32 {
    const WM_MOUSEWHEEL_ID: u32 = 0x020A;
    const WM_MOUSEHWHEEL_ID: u32 = 0x020E;
    let raw = ((mouse_data >> 16) as u16) as i16 as i32;
    match msg_id {
        // 常规滚轮：向下滚 raw < 0 → 下一页（正值）；向上滚 raw > 0 → 上一页（负值）
        WM_MOUSEWHEEL_ID => -raw,
        // 横向滚轮：向右滚 raw > 0 → 下一页（正值）；向左滚 raw < 0 → 上一页（负值）
        WM_MOUSEHWHEEL_ID => raw,
        _ => 0,
    }
}

/// 检测当前是否按下 Ctrl 键（用于放行 Windows 原生 Ctrl+滚轮 缩放桌面图标）
#[cfg(windows)]
fn is_ctrl_key_pressed() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    use windows::Win32::UI::Input::KeyboardAndMouse::VK_CONTROL;
    (unsafe { GetAsyncKeyState(VK_CONTROL.0 as i32) } as u16 & 0x8000) != 0
}

/// 桌面层低级鼠标钩子监听句柄（支持主动停止并在 Drop 时自动卸载）
pub struct HitTestHookHandle {
    #[cfg(windows)]
    thread_id: u32,
    #[cfg(windows)]
    thread_handle: Option<std::thread::JoinHandle<()>>,
    #[cfg(windows)]
    tracker: HitRegionTracker,
    #[cfg(windows)]
    sync_tx: Option<std::sync::mpsc::SyncSender<()>>,
    #[cfg(windows)]
    worker_handle: Option<std::thread::JoinHandle<()>>,
}

impl HitTestHookHandle {
    /// 主动通知穿透工作线程以当前光标立即重算一次 WS_EX_TRANSPARENT
    pub fn trigger_sync(&self) {
        #[cfg(windows)]
        if let Some(tx) = &self.sync_tx {
            let _ = tx.try_send(());
        }
    }

    /// 主动停止低级鼠标钩子线程并等待异步穿透切换线程退出
    pub fn stop(&mut self) {
        #[cfg(windows)]
        {
            use windows::Win32::Foundation::LPARAM;
            use windows::Win32::Foundation::WPARAM;
            use windows::Win32::UI::WindowsAndMessaging::PostThreadMessageW;
            use windows::Win32::UI::WindowsAndMessaging::WM_QUIT;

            self.tracker.detach_sync_sender();
            if let Some(handle) = self.thread_handle.take() {
                if self.thread_id != 0 {
                    unsafe {
                        let _ = PostThreadMessageW(self.thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
                    }
                }
                let _ = handle.join();
            }
            drop(self.sync_tx.take());
            if let Some(worker) = self.worker_handle.take() {
                let _ = worker.join();
            }
        }
    }
}

impl Drop for HitTestHookHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(windows)]
struct HitHookContext {
    cursor: Arc<HookCursorSlot>,
    tx: std::sync::mpsc::SyncSender<()>,
}

#[cfg(windows)]
std::thread_local! {
    static HIT_TEST_CONTEXT: std::cell::RefCell<Option<HitHookContext>> =
        const { std::cell::RefCell::new(None) };
}

/// 低级鼠标钩子回调：零锁记录坐标并非阻塞唤醒穿透同步线程，杜绝 Windows LowLevelHooksTimeout 摘钩
#[cfg(windows)]
unsafe extern "system" fn low_level_mouse_proc(
    n_code: i32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::WindowsAndMessaging::CallNextHookEx;
    use windows::Win32::UI::WindowsAndMessaging::MSLLHOOKSTRUCT;
    use windows::Win32::UI::WindowsAndMessaging::WM_LBUTTONDOWN;
    use windows::Win32::UI::WindowsAndMessaging::WM_MBUTTONDOWN;
    use windows::Win32::UI::WindowsAndMessaging::WM_MOUSEHWHEEL;
    use windows::Win32::UI::WindowsAndMessaging::WM_MOUSEMOVE;
    use windows::Win32::UI::WindowsAndMessaging::WM_MOUSEWHEEL;
    use windows::Win32::UI::WindowsAndMessaging::WM_RBUTTONDOWN;

    if n_code >= 0 && lparam.0 != 0 {
        let msg_id = wparam.0 as u32;
        if matches!(
            msg_id,
            WM_MOUSEMOVE
                | WM_LBUTTONDOWN
                | WM_RBUTTONDOWN
                | WM_MBUTTONDOWN
                | WM_MOUSEWHEEL
                | WM_MOUSEHWHEEL
        ) {
            let ms = &*(lparam.0 as *const MSLLHOOKSTRUCT);
            let wheel_step = if matches!(msg_id, WM_MOUSEWHEEL | WM_MOUSEHWHEEL) {
                normalize_mouse_wheel_delta(msg_id, ms.mouseData)
            } else {
                0
            };
            HIT_TEST_CONTEXT.with(|slot| {
                if let Some(ctx) = slot.borrow().as_ref() {
                    ctx.cursor.x.store(ms.pt.x, Ordering::Relaxed);
                    ctx.cursor.y.store(ms.pt.y, Ordering::Relaxed);
                    ctx.cursor.has_pos.store(true, Ordering::Release);
                    if wheel_step != 0 {
                        ctx.cursor.wheel_delta.fetch_add(wheel_step, Ordering::AcqRel);
                    }
                    let _ = ctx.tx.try_send(());
                }
            });
        }
    }

    CallNextHookEx(None, n_code, wparam, lparam)
}

/// 读取权威系统光标坐标（优先 GetCursorPos，保证静止光标也能在切回桌面/更新矩形时立刻同步）
#[cfg(windows)]
fn read_live_cursor_pos(fallback: &HookCursorSlot) -> Option<(i32, i32)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let mut pt = POINT::default();
    if unsafe { GetCursorPos(&mut pt) }.is_ok() {
        return Some((pt.x, pt.y));
    }
    if fallback.has_pos.load(Ordering::Acquire) {
        return Some((
            fallback.x.load(Ordering::Relaxed),
            fallback.y.load(Ordering::Relaxed),
        ));
    }
    None
}

/// 启动低级鼠标钩子监听，并由单一工作线程串行维护 WS_EX_TRANSPARENT 与裸露空白桌面滚轮翻页
#[cfg(windows)]
pub fn start_hit_test_hook<F>(
    hwnd_raw: isize,
    tracker: HitRegionTracker,
    desktop_active: Arc<AtomicBool>,
    on_blank_wheel: F,
) -> Result<HitTestHookHandle, String>
where
    F: Fn(i32, i32, i32) + Send + 'static,
{
    use crate::win32::foreground_hook::query_foreground_is_desktop_with;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::WindowsAndMessaging::DispatchMessageW;
    use windows::Win32::UI::WindowsAndMessaging::GetMessageW;
    use windows::Win32::UI::WindowsAndMessaging::SetWindowsHookExW;
    use windows::Win32::UI::WindowsAndMessaging::TranslateMessage;
    use windows::Win32::UI::WindowsAndMessaging::UnhookWindowsHookEx;
    use windows::Win32::UI::WindowsAndMessaging::MSG;
    use windows::Win32::UI::WindowsAndMessaging::WH_MOUSE_LL;

    if hwnd_raw == 0 {
        return Err("无效的桌面窗口句柄 0".to_string());
    }

    let (sync_tx, sync_rx) = std::sync::mpsc::sync_channel::<()>(4);
    tracker.attach_sync_sender(sync_tx.clone());
    let cursor_slot = Arc::new(HookCursorSlot::default());

    let worker_tracker = tracker.clone();
    let worker_desktop_active = Arc::clone(&desktop_active);
    let worker_cursor = Arc::clone(&cursor_slot);
    let worker_handle = std::thread::Builder::new()
        .name("deck-pane-hit-test-apply".to_string())
        .spawn(move || {
            let mut last_wheel_emit = std::time::Instant::now()
                .checked_sub(std::time::Duration::from_secs(1))
                .unwrap_or_else(std::time::Instant::now);
            while sync_rx.recv().is_ok() {
                while sync_rx.try_recv().is_ok() {}
                let pending_wheel = worker_cursor.wheel_delta.swap(0, Ordering::AcqRel);
                let Some((px, py)) = read_live_cursor_pos(&worker_cursor) else {
                    continue;
                };
                let mut active = worker_desktop_active.load(Ordering::Acquire);
                if !active && query_foreground_is_desktop_with(hwnd_raw) {
                    worker_desktop_active.store(true, Ordering::Release);
                    active = true;
                }
                let in_hit_rect = worker_tracker.contains_point(px, py);
                let can_emit_wheel = pending_wheel != 0
                    && !in_hit_rect
                    && last_wheel_emit.elapsed() >= std::time::Duration::from_millis(120)
                    && !is_ctrl_key_pressed();
                // 无论桌面层是否刚获得焦点，均需核验光标点是否真正裸露在桌面表面（防止拦截上层普通窗口的点击/最小化操作）
                let exposed_on_desktop = if in_hit_rect || can_emit_wheel {
                    is_point_on_exposed_desktop(hwnd_raw, px, py)
                } else {
                    false
                };
                let desired = resolve_click_through_with_exposure(
                    &worker_tracker,
                    active && exposed_on_desktop,
                    exposed_on_desktop,
                    px,
                    py,
                );
                if is_window_click_through(hwnd_raw) != desired {
                    apply_click_through(hwnd_raw, desired);
                }
                // 光标落在卡片外的裸露空白桌面（含 14px 卡片缝隙）且未按 Ctrl 时，将滚轮转交给前端右栏翻页（120ms 轻量节流防快滚 IPC 风暴）
                if can_emit_wheel && exposed_on_desktop {
                    last_wheel_emit = std::time::Instant::now();
                    on_blank_wheel(pending_wheel, px, py);
                }
            }
        })
        .map_err(|e| {
            tracker.detach_sync_sender();
            format!("启动命中穿透切换线程失败: {e}")
        })?;

    let hook_tx = sync_tx.clone();
    let hook_cursor = Arc::clone(&cursor_slot);
    let (init_tx, init_rx) = std::sync::mpsc::sync_channel::<Result<u32, String>>(1);

    let thread_handle = std::thread::Builder::new()
        .name("deck-pane-hit-test-hook".to_string())
        .spawn(move || {
            let thread_id = unsafe { GetCurrentThreadId() };
            HIT_TEST_CONTEXT.with(|slot| {
                *slot.borrow_mut() = Some(HitHookContext {
                    cursor: hook_cursor,
                    tx: hook_tx,
                });
            });

            let hook =
                unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(low_level_mouse_proc), None, 0) };
            let hook = match hook {
                Ok(h) if !h.is_invalid() => h,
                Ok(_) => {
                    HIT_TEST_CONTEXT.with(|slot| {
                        *slot.borrow_mut() = None;
                    });
                    let _ = init_tx.send(Err("SetWindowsHookExW 返回无效鼠标钩子句柄".to_string()));
                    return;
                }
                Err(err) => {
                    HIT_TEST_CONTEXT.with(|slot| {
                        *slot.borrow_mut() = None;
                    });
                    let _ = init_tx.send(Err(format!("SetWindowsHookExW 注册鼠标钩子失败: {err}")));
                    return;
                }
            };

            if init_tx.send(Ok(thread_id)).is_err() {
                unsafe {
                    let _ = UnhookWindowsHookEx(hook);
                }
                HIT_TEST_CONTEXT.with(|slot| {
                    *slot.borrow_mut() = None;
                });
                return;
            }

            let mut msg = MSG::default();
            unsafe {
                // GetMessageW 返回 > 0 表示有效消息，0 为 WM_QUIT，-1 为错误
                while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                let _ = UnhookWindowsHookEx(hook);
            }

            HIT_TEST_CONTEXT.with(|slot| {
                *slot.borrow_mut() = None;
            });
        })
        .map_err(|e| {
            tracker.detach_sync_sender();
            format!("启动低级鼠标钩子线程失败: {e}")
        })?;

    match init_rx.recv() {
        Ok(Ok(thread_id)) => Ok(HitTestHookHandle {
            thread_id,
            thread_handle: Some(thread_handle),
            tracker,
            sync_tx: Some(sync_tx),
            worker_handle: Some(worker_handle),
        }),
        Ok(Err(err)) => {
            tracker.detach_sync_sender();
            let _ = thread_handle.join();
            drop(sync_tx);
            let _ = worker_handle.join();
            Err(err)
        }
        Err(_) => {
            tracker.detach_sync_sender();
            let _ = thread_handle.join();
            drop(sync_tx);
            let _ = worker_handle.join();
            Err("低级鼠标钩子初始化通道意外关闭".to_string())
        }
    }
}

/// 非 Windows 平台低级鼠标钩子占位实现
#[cfg(not(windows))]
pub fn start_hit_test_hook<F>(
    hwnd_raw: isize,
    _tracker: HitRegionTracker,
    _desktop_active: Arc<AtomicBool>,
    _on_blank_wheel: F,
) -> Result<HitTestHookHandle, String>
where
    F: Fn(i32, i32, i32) + Send + 'static,
{
    if hwnd_raw == 0 {
        return Err("无效的桌面窗口句柄 0".to_string());
    }
    Ok(HitTestHookHandle {})
}

#[cfg(any(windows, test))]
fn is_display_change_message(message: u32, setting: usize) -> bool {
    message == 0x007e || message == 0x02e0 || (message == 0x001a && setting == 0x002f)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_change_filters_unrelated_settings() {
        assert!(is_display_change_message(0x007e, 0));
        assert!(is_display_change_message(0x02e0, 0));
        assert!(is_display_change_message(0x001a, 0x002f));
        assert!(!is_display_change_message(0x001a, 0));
        assert!(!is_display_change_message(0x0100, 0));
    }

    #[test]
    fn normalizes_mouse_wheel_direction_for_pagination() {
        // 向下滚（-120）应归一化为正值（下一页），向上滚（+120）为负值（上一页）
        let down_data = ((-120i16 as u16) as u32) << 16;
        let up_data = ((120i16 as u16) as u32) << 16;
        assert_eq!(normalize_mouse_wheel_delta(0x020A, down_data), 120);
        assert_eq!(normalize_mouse_wheel_delta(0x020A, up_data), -120);
        // 横向滚轮向右（+120）为正值（下一页），向左（-120）为负值（上一页）
        assert_eq!(normalize_mouse_wheel_delta(0x020E, up_data), 120);
        assert_eq!(normalize_mouse_wheel_delta(0x020E, down_data), -120);
    }

    #[test]
    fn toggles_hit_testing_only_inside_card_or_orb_rects() {
        let tracker = HitRegionTracker::default();
        tracker.set_rects(vec![HitRect {
            x: 1400,
            y: 100,
            width: 300,
            height: 220,
        }]);

        assert!(tracker.contains_point(1500, 150));
        assert!(tracker.contains_point(1400, 100));
        assert!(tracker.contains_point(1700, 320));
        assert!(!tracker.contains_point(400, 400));

        tracker.set_rects(Vec::new());
        assert!(!tracker.contains_point(1500, 150));
    }

    #[test]
    fn handles_saturating_bounds_without_overflow() {
        let tracker = HitRegionTracker::default();
        tracker.set_rects(vec![HitRect {
            x: i32::MAX - 10,
            y: i32::MAX - 10,
            width: 100,
            height: 100,
        }]);

        assert!(tracker.contains_point(i32::MAX, i32::MAX));
    }

    #[test]
    fn compute_next_click_through_only_emits_on_state_flip_when_desktop_active() {
        let tracker = HitRegionTracker::default();
        tracker.set_rects(vec![HitRect {
            x: 100,
            y: 100,
            width: 200,
            height: 200,
        }]);

        // 桌面未激活时绝不切换穿透状态
        assert_eq!(
            compute_next_click_through(&tracker, false, true, 150, 150),
            None
        );
        assert_eq!(
            compute_next_click_through(&tracker, false, false, 10, 10),
            None
        );

        // 桌面激活且当前为穿透状态：进入矩形内时翻转为非穿透，矩形外保持不变
        assert_eq!(
            compute_next_click_through(&tracker, true, true, 10, 10),
            None
        );
        assert_eq!(
            compute_next_click_through(&tracker, true, true, 150, 150),
            Some(false)
        );

        // 桌面激活且当前为非穿透状态：仍在矩形内保持不变，移出矩形时翻回穿透
        assert_eq!(
            compute_next_click_through(&tracker, true, false, 150, 150),
            None
        );
        assert_eq!(
            compute_next_click_through(&tracker, true, false, 10, 10),
            Some(true)
        );
    }

    #[test]
    fn blocks_win_d_minimize_syscommand_and_offscreen_coordinates() {
        assert!(should_block_desktop_syscommand(false, 0xF020));
        assert!(should_block_desktop_syscommand(false, 0xF021));
        assert!(!should_block_desktop_syscommand(true, 0xF020));
        assert!(!should_block_desktop_syscommand(false, 0xF010));
        assert!(is_iconic_offscreen_pos(-32000, -32000));
        assert!(!is_iconic_offscreen_pos(0, 0));

        // 验证非桌面态兜底：若此前意外处于非穿透状态，必须立即恢复穿透防止锁死空白桌面
        let tracker = HitRegionTracker::default();
        assert_eq!(
            resolve_click_through_with_safety(&tracker, false, false, 150, 150),
            Some(true)
        );
        assert_eq!(
            resolve_click_through_with_safety(&tracker, false, true, 150, 150),
            None
        );

        // 验证裸露桌面暴露自愈判定：仅当处于命中矩形内且桌面激活或裸露于桌面壳层时才解除穿透
        tracker.set_rects(vec![HitRect {
            x: 100,
            y: 100,
            width: 200,
            height: 200,
        }]);
        assert!(resolve_click_through_with_exposure(
            &tracker, true, false, 10, 10
        ));
        assert!(!resolve_click_through_with_exposure(
            &tracker, true, false, 150, 150
        ));
        assert!(resolve_click_through_with_exposure(
            &tracker, false, false, 150, 150
        ));
        assert!(!resolve_click_through_with_exposure(
            &tracker, false, true, 150, 150
        ));
    }
}
