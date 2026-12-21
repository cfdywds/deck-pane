use super::*;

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
pub(super) fn find_desktop_icon_windows() -> Option<(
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
pub(super) fn apply_desktop_icons_hidden(hidden: bool) -> Result<(), String> {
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
pub(super) fn apply_desktop_icons_hidden(_hidden: bool) -> Result<(), String> {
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
pub(super) fn resolve_known_folder_path(folder_id: &windows::core::GUID) -> Option<PathBuf> {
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

/// 回收站标准 CLSID（用于空/满图标状态识别与系统应用默认显示）
pub const RECYCLE_BIN_CLSID: &str = "{645FF040-5081-101B-9F08-00AA002F954E}";

/// Windows 桌面常见系统应用定义（CLSID、中文兜底名、注册表未配置时是否默认显示）
/// 同时作为 `extract_shell_clsid` 的受信任白名单，避免任意 CLSID 透传到 ShellExecuteW
pub(super) const WINDOWS_DESKTOP_SYSTEM_ICONS: &[(&str, &str, bool)] = &[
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
pub(super) fn icon_cache_file_name_for_fingerprint(fingerprint: &str) -> String {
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
pub(super) fn reg_query_dword_in_subkey(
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
pub(super) fn is_desktop_system_icon_visible(clsid: &str, default_visible: bool) -> bool {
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
pub(super) fn is_recycle_bin_non_empty() -> bool {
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
pub(super) fn resolve_shell_namespace_entry(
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
pub(super) fn scan_desktop_shortcuts_with_icon_source(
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
