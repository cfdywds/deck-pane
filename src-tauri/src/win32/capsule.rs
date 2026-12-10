// 胶囊窗口防夺焦：显示时不激活、不进 Alt+Tab、不占任务栏
#[cfg(windows)]
pub fn mark_clickable_overlay(hwnd: isize) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    };
    unsafe {
        let handle = HWND(hwnd as *mut core::ffi::c_void);
        let style = GetWindowLongPtrW(handle, GWL_EXSTYLE);
        // 去掉 APPWINDOW（否则会被强行塞进任务栏/Alt+Tab），补上 NOACTIVATE 与 TOOLWINDOW
        // 不加 WS_EX_NOACTIVATE：那会让胶囊收不到鼠标点击（列表点不动、滚轮也无效），
        // 只是用 SW_SHOWNOACTIVATE 保证首次出现不抢焦点
        let next = (style & !(WS_EX_APPWINDOW.0 as isize)) | WS_EX_TOOLWINDOW.0 as isize;
        SetWindowLongPtrW(handle, GWL_EXSTYLE, next) != 0
    }
}

/// 不激活地显示窗口（SW_SHOWNOACTIVATE），避免弹出胶囊把焦点从当前应用抢走
#[cfg(windows)]
pub fn show_without_activate(hwnd: isize) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
    unsafe { ShowWindow(HWND(hwnd as *mut core::ffi::c_void), SW_SHOWNOACTIVATE).as_bool() }
}

#[cfg(not(windows))]
pub fn mark_clickable_overlay(_hwnd: isize) -> bool {
    false
}

#[cfg(not(windows))]
pub fn show_without_activate(_hwnd: isize) -> bool {
    false
}
