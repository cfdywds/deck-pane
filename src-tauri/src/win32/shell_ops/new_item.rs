use super::*;

/// 标准空 ZIP 归档（22 字节 EOCD 头），确保 Windows 资源管理器可直接双击打开
pub(super) const EMPTY_ZIP_ARCHIVE_BYTES: [u8; 22] = [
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
pub(super) enum ShellNewPayload {
    Directory,
    Empty,
    Bytes(Vec<u8>),
    #[cfg(windows)]
    TemplateFile(PathBuf),
}

#[derive(Debug, Clone)]
pub(super) struct ResolvedNewTemplate {
    meta: DesktopNewTemplate,
    payload: ShellNewPayload,
}

pub(super) fn builtin_desktop_new_templates() -> Vec<ResolvedNewTemplate> {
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
pub(super) fn reg_query_string(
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
pub(super) fn expand_env_string(input: &str) -> String {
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
pub(super) fn reg_query_binary(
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
pub(super) fn reg_value_exists(
    hkey: windows::Win32::System::Registry::HKEY,
    value_name: &str,
) -> bool {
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
pub(super) fn resolve_shell_new_template_file(raw_file_name: &str) -> Option<PathBuf> {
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
pub(super) fn probe_hkcr_shell_new(ext_with_dot: &str) -> Option<ShellNewPayload> {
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
pub(super) fn resolved_desktop_new_templates() -> &'static [ResolvedNewTemplate] {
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
pub(super) fn unique_new_item_name(base_name: &str, is_dir: bool, idx: usize) -> String {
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
pub(super) fn write_shell_new_file_atomic(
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
