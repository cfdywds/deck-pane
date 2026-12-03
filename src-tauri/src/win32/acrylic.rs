// Win32 DWM 亚克力材质与桌面壁纸路径读取模块

/// Windows 10 SetWindowCompositionAttribute 回退实现
#[cfg(windows)]
mod win10_acrylic {
    use core::ffi::c_void;
    use windows::Win32::Foundation::{BOOL, HWND};

    const WCA_ACCENT_POLICY: u32 = 19;
    const ACCENT_ENABLE_ACRYLICBLURBEHIND: u32 = 4;
    const ACCENT_FLAG_ALLOW_GRADIENT: u32 = 2;

    #[repr(C)]
    struct AccentPolicy {
        accent_state: u32,
        accent_flags: u32,
        gradient_color: u32,
        animation_id: u32,
    }

    #[repr(C)]
    struct WindowCompositionAttribData {
        attrib: u32,
        pv_data: *mut c_void,
        cb_data: usize,
    }

    type SetWindowCompositionAttributeFn =
        unsafe extern "system" fn(HWND, *mut WindowCompositionAttribData) -> BOOL;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void;
        fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *const c_void;
    }

    pub unsafe fn apply_win10_composition_acrylic(hwnd: HWND, dark: bool) -> Result<(), String> {
        let user32_name: Vec<u16> = "user32.dll\0".encode_utf16().collect();
        let user32 = GetModuleHandleW(user32_name.as_ptr());
        if user32.is_null() {
            return Err("无法获取 user32.dll 模块句柄".to_string());
        }

        let proc_ptr = GetProcAddress(user32, c"SetWindowCompositionAttribute".as_ptr().cast());
        if proc_ptr.is_null() {
            return Err("当前系统不支持 SetWindowCompositionAttribute".to_string());
        }

        let set_wca: SetWindowCompositionAttributeFn = core::mem::transmute(proc_ptr);
        // AABBGGRR 颜色格式，深/浅色均保留适度透明通道以启用亚克力模糊
        let tint_color = if dark { 0x991E_1E1E } else { 0x99F3_F3F3 };
        let mut policy = AccentPolicy {
            accent_state: ACCENT_ENABLE_ACRYLICBLURBEHIND,
            accent_flags: ACCENT_FLAG_ALLOW_GRADIENT,
            gradient_color: tint_color,
            animation_id: 0,
        };
        let mut data = WindowCompositionAttribData {
            attrib: WCA_ACCENT_POLICY,
            pv_data: (&raw mut policy).cast(),
            cb_data: core::mem::size_of::<AccentPolicy>(),
        };

        if set_wca(hwnd, &mut data).as_bool() {
            Ok(())
        } else {
            Err("SetWindowCompositionAttribute 应用 Win10 亚克力材质失败".to_string())
        }
    }
}

/// 为指定窗口应用 DWM 亚克力材质与深浅色主题属性（Win11 22H2+ 优先，Win10 自动回退）
#[cfg(windows)]
pub fn apply_dwm_acrylic(hwnd_raw: isize, dark: bool) -> Result<(), String> {
    use windows::Win32::Foundation::{BOOL, HWND};
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMSBT_TRANSIENTWINDOW, DWMWA_SYSTEMBACKDROP_TYPE,
        DWMWA_USE_IMMERSIVE_DARK_MODE, DWM_SYSTEMBACKDROP_TYPE,
    };

    if hwnd_raw == 0 {
        return Err("无效的窗口句柄 0".to_string());
    }

    unsafe {
        let hwnd = HWND(hwnd_raw as _);

        let dark_value = BOOL::from(dark);
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE,
            (&raw const dark_value).cast(),
            std::mem::size_of::<BOOL>() as u32,
        );

        let backdrop: DWM_SYSTEMBACKDROP_TYPE = DWMSBT_TRANSIENTWINDOW;
        let dwm_result = DwmSetWindowAttribute(
            hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            (&raw const backdrop).cast(),
            std::mem::size_of::<DWM_SYSTEMBACKDROP_TYPE>() as u32,
        );

        if dwm_result.is_ok() {
            Ok(())
        } else {
            win10_acrylic::apply_win10_composition_acrylic(hwnd, dark)
        }
    }
}

/// 非 Windows 平台亚克力材质占位实现
#[cfg(not(windows))]
pub fn apply_dwm_acrylic(hwnd_raw: isize, _dark: bool) -> Result<(), String> {
    if hwnd_raw == 0 {
        return Err("无效的窗口句柄 0".to_string());
    }
    Ok(())
}

/// 读取当前系统桌面壁纸路径（用于壁纸自适应取色）
#[cfg(windows)]
pub fn read_wallpaper_path() -> Option<String> {
    use windows::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPI_GETDESKWALLPAPER, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    };

    let mut buf = [0u16; 520];
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETDESKWALLPAPER,
            buf.len() as u32,
            Some(buf.as_mut_ptr().cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    };

    if ok.is_err() {
        return None;
    }

    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    let path = String::from_utf16_lossy(&buf[..end]).trim().to_string();
    if path.is_empty() {
        None
    } else {
        Some(path)
    }
}

/// 非 Windows 平台壁纸路径读取占位实现
#[cfg(not(windows))]
pub fn read_wallpaper_path() -> Option<String> {
    None
}
