use super::*;

/// 外部拖入文件/文件夹复制到桌面的批量结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyItemsToDesktopResult {
    pub copied: Vec<CreatedDesktopItem>,
    pub skipped: Vec<String>,
    pub failed: Vec<String>,
}

/// 归一化本地路径用于包含与同目录判定（剥离 \\?\ 前缀、统一反斜杠并忽略大小写）
pub(super) fn normalize_path_for_compare(path: &Path) -> String {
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
pub(super) fn split_copy_name_stem_ext(file_name: &str, is_dir: bool) -> (&str, &str) {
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
pub(super) fn is_same_or_ancestor_path(ancestor_norm: &str, target_norm: &str) -> bool {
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
pub(super) fn is_symlink_or_reparse_point(meta: &fs::Metadata) -> bool {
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
pub(super) fn copy_dir_entries_recursive(src: &Path, dst: &Path) -> Result<(), String> {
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
pub(super) fn copy_single_item_into_dir(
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
                // SAFETY: 仅当本 Guard 对应的 `OleInitialize` 返回成功时执行一次配对释放。
                unsafe { OleUninitialize() };
            }
        }
    }

    struct PidlGuard(*mut ITEMIDLIST);
    impl Drop for PidlGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` 由 `SHParseDisplayName` 通过 COM 任务分配器分配且由本 Guard 独占，仅释放一次。
                unsafe { CoTaskMemFree(Some(self.0 as *const c_void)) };
            }
        }
    }

    // 静态无状态 COM IDropSource 实现：避免 #[implement] 宏受多版本 windows-core 路径冲突影响，且零堆分配
    #[repr(C)]
    struct StaticCopyDropSource {
        vtbl: *const IDropSource_Vtbl,
    }
    // SAFETY: `StaticCopyDropSource` 仅持有指向 `'static` 只读虚表的指针，无任何内部可变状态。
    unsafe impl Sync for StaticCopyDropSource {}

    // SAFETY: 按 COM `IUnknown::QueryInterface` 约定实现；调用前已判空 `ppv` 与 `riid`，返回静态无状态单例自身。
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

    // SAFETY: 静态单例生命周期为 `'static`，引用计数恒为 1 不会释放。
    unsafe extern "system" fn ds_add_ref(_this: *mut c_void) -> u32 {
        1
    }

    // SAFETY: 静态单例生命周期为 `'static`，引用计数恒为 1 不会释放。
    unsafe extern "system" fn ds_release(_this: *mut c_void) -> u32 {
        1
    }

    // SAFETY: 按 COM `IDropSource::QueryContinueDrag` 约定实现，仅读取值类型参数。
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

    // SAFETY: 按 COM `IDropSource::GiveFeedback` 约定实现，返回系统默认光标指示。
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

    // SAFETY: 仅在主线程 OLE 拖放入口调用；`OleInitGuard` 保证成功时配对执行 `OleUninitialize`。
    let ole_inited = unsafe { OleInitialize(None).is_ok() };
    let _ole_guard = OleInitGuard(ole_inited);

    let wide_path: Vec<u16> = OsStr::new(&clean)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    // SAFETY: `wide_path` 以 NUL 结尾且在调用期间存活；`full_pidl` 由 `PidlGuard` 独占释放，`child_pidl` 生命周期依附于 `full_pidl`。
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

        let drop_source =
            IDropSource::from_raw(&COPY_DROP_SOURCE as *const StaticCopyDropSource as *mut c_void);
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
