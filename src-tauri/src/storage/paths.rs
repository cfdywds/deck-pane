// 本地数据路径解析与目录初始化
use crate::storage::atomic_json::atomic_write_with_snapshots;
use serde::Deserialize;
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::path::PathBuf;

/// 启动引导配置（持久化用户自定义数据目录指针）
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapConfig {
    pub custom_data_dir: Option<String>,
}

/// 当前应用数据目录名
pub const APP_DIR_NAME: &str = "deck-pane";
/// 改名前的应用数据目录名（一次性迁移用）
pub const LEGACY_APP_DIR_NAME: &str = "tool-dock";
/// 当前数据库文件名
pub const DB_FILE_NAME: &str = "deck-pane.db";
/// 改名前的数据库文件名
pub const LEGACY_DB_FILE_NAME: &str = "tool-dock.db";

/// 计算默认数据根目录：优先便携 ./data，其次 %APPDATA%/deck-pane
fn default_base_dir(exe_dir: &Path) -> PathBuf {
    let portable_dir = exe_dir.join("data");
    if portable_dir.exists() {
        return portable_dir;
    }
    let Ok(appdata) = std::env::var("APPDATA") else {
        return portable_dir;
    };
    let base = PathBuf::from(appdata);
    let current = base.join(APP_DIR_NAME);
    let legacy = base.join(LEGACY_APP_DIR_NAME);
    // 项目改名后整体迁移旧数据目录，避免用户数据"消失"
    if !current.exists() && legacy.exists() && std::fs::rename(&legacy, &current).is_err() {
        let _ = std::fs::create_dir_all(&current);
    }
    current
}

/// 解析引导指针文件路径（./data/bootstrap.json 或 %APPDATA%/deck-pane/bootstrap.json）
pub fn bootstrap_file_path(exe_dir: &Path) -> PathBuf {
    default_base_dir(exe_dir).join("bootstrap.json")
}

/// 从 bootstrap.json 读取用户自定义的本地数据根目录
pub fn read_bootstrap_custom_dir(bootstrap_file: &Path) -> Option<PathBuf> {
    if !bootstrap_file.exists() {
        return None;
    }
    let raw = fs::read_to_string(bootstrap_file).ok()?;
    let config: BootstrapConfig = serde_json::from_str(&raw).ok()?;
    config
        .custom_data_dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

/// 将用户自定义数据根目录写入或清除出 bootstrap.json
pub fn write_bootstrap_custom_dir(
    bootstrap_file: &Path,
    custom_dir: Option<&str>,
) -> Result<(), String> {
    let normalized = custom_dir.map(str::trim).filter(|s| !s.is_empty());
    match normalized {
        Some(dir) => {
            let parent = bootstrap_file.parent().unwrap_or_else(|| Path::new("."));
            let config = BootstrapConfig {
                custom_data_dir: Some(dir.to_string()),
            };
            let encoded = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
            atomic_write_with_snapshots(bootstrap_file, parent, &encoded, 0)
                .map_err(|e| format!("写入引导路径配置失败: {e}"))
        }
        None => {
            if bootstrap_file.exists() {
                fs::remove_file(bootstrap_file)
                    .map_err(|e| format!("清理引导路径配置失败: {e}"))?;
            }
            Ok(())
        }
    }
}

/// 应用本地存储路径集合
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DataPaths {
    pub root: PathBuf,
    pub config_dir: PathBuf,
    pub snapshots_dir: PathBuf,
    pub notes_dir: PathBuf,
    pub vault_file: PathBuf,
    pub db_file: PathBuf,
    /// 随应用分发的内置插件目录（安装包每次覆盖，宿主管线不往里写东西）
    pub bundled_plugins_dir: PathBuf,
    /// 三种安装方式的统一落点：程序安装目录下的 plugins。
    /// 市场安装、手动解压、npm 拷包都落在这里；不可写时由 [`Self::plugin_install_dir`] 回落。
    pub plugins_dir: PathBuf,
    /// 旧位置（1.0.0 及以前市场装到数据根下）：只读扫描 + 一次性迁移来源
    pub legacy_plugins_dir: PathBuf,
    pub cache_dir: PathBuf,
    /// 桌面快捷方式图标的本地 PNG 缓存目录（由 `tdicon` 自定义协议只读对外提供）
    pub icon_cache_dir: PathBuf,
    /// 剪贴板历史图片的本地 PNG 存储目录（由 `tdclip` 自定义协议只读对外提供）
    pub clipboard_images_dir: PathBuf,
    /// 开发态只读挂载的本地插件调试目录（最高优先级覆盖内置/市场副本，不参与卸载写入）
    pub dev_plugins_dirs: Vec<PathBuf>,
}

impl DataPaths {
    /// 解析本地数据根目录：优先自定义路径，其次便携 ./data，最后 %APPDATA%/deck-pane
    pub fn resolve(custom_root: Option<&Path>, exe_dir: &Path) -> Self {
        let root = if let Some(custom) = custom_root {
            custom.to_path_buf()
        } else {
            default_base_dir(exe_dir)
        };

        // 数据库文件名随项目改名迁移
        let db_file = root.join(DB_FILE_NAME);
        if !db_file.exists() {
            let legacy_db = root.join(LEGACY_DB_FILE_NAME);
            if legacy_db.exists() {
                let _ = std::fs::rename(&legacy_db, &db_file);
            }
        }
        let config_dir = root.join("config");
        Self {
            snapshots_dir: config_dir.join("snapshots"),
            notes_dir: root.join("notes"),
            vault_file: root.join("vault").join("secrets.enc"),
            db_file,
            bundled_plugins_dir: exe_dir.join("bundled"),
            plugins_dir: exe_dir.join("plugins"),
            legacy_plugins_dir: root.join("plugins"),
            cache_dir: root.join("cache"),
            icon_cache_dir: root.join("icon-cache"),
            clipboard_images_dir: root.join("clipboard-images"),
            dev_plugins_dirs: Vec::new(),
            config_dir,
            root,
        }
    }

    /// 确保本地存储所需目录全部存在
    pub fn ensure_dirs(&self) -> std::io::Result<()> {
        let vault_parent = self.vault_file.parent().unwrap_or(&self.root);
        let dirs = [
            &self.root,
            &self.config_dir,
            &self.snapshots_dir,
            &self.notes_dir,
            vault_parent,
            &self.legacy_plugins_dir,
            &self.cache_dir,
            &self.icon_cache_dir,
            &self.clipboard_images_dir,
        ];

        for dir in dirs {
            fs::create_dir_all(dir)?;
        }

        // 程序目录下的插件目录：装在只读位置（如 Program Files）时创建会失败，
        // 这时不能整机启动失败，回落到旧数据目录由 plugin_install_dir 负责。
        let _ = fs::create_dir_all(&self.plugins_dir);

        Ok(())
    }

    /// 目录是否可写（不存在则尝试创建）。用于判断插件能否装进程序目录。
    pub fn dir_is_writable(dir: &Path) -> bool {
        if fs::create_dir_all(dir).is_err() {
            return false;
        }
        let probe = dir.join(format!(".td-write-probe-{}", std::process::id()));
        match fs::write(&probe, b"1") {
            Ok(_) => {
                let _ = fs::remove_file(&probe);
                true
            }
            Err(_) => false,
        }
    }

    /// 插件安装目标目录：优先程序目录 plugins（三种方式统一位置），
    /// 不可写时回落到数据目录下的旧位置，保证功能不因权限失效。
    pub fn plugin_install_dir(&self) -> PathBuf {
        if Self::dir_is_writable(&self.plugins_dir) {
            self.plugins_dir.clone()
        } else {
            self.legacy_plugins_dir.clone()
        }
    }

    /// 开发态：把源码里的 bundled-plugins 目录当作"随应用分发"目录。
    ///
    /// 只在 `tauri dev` 用得上：target/debug 下没有安装包铺好的 `bundled/`。
    /// 注意只覆盖内置目录，不覆盖用户目录 —— 否则市场安装会写进源码树，
    /// 内置插件也会被当成"可卸载"。
    pub fn apply_dev_bundled_dir(&mut self, dir: &Path) {
        if dir.exists() {
            self.bundled_plugins_dir = dir.to_path_buf();
        }
    }

    /// 开发态：挂载外部本地插件调试目录（如 `D:\navy_code\deck-pane-plugins\plugins`）。
    ///
    /// 仅作只读扫描，挂在最高优先级以覆盖同 ID 的内置/市场版本，且不作为市场安装落点。
    pub fn apply_dev_plugins_dirs(&mut self, dirs: &[PathBuf]) {
        self.dev_plugins_dirs.clear();
        for dir in dirs {
            if dir.is_dir() && !self.dev_plugins_dirs.contains(dir) {
                self.dev_plugins_dirs.push(dir.clone());
            }
        }
    }

    /// 扫描顺序与来源标记：内置(`builtin`) → 旧数据目录(`user`) → 程序目录(`user`) → 本地调试目录(`dev`)
    /// 后者覆盖前者同 `manifest.id` 插件，确保本地调试目录最高优先且受只读保护。
    pub fn plugin_scan_dirs_with_sources(&self) -> Vec<(PathBuf, &'static str)> {
        let mut dirs = vec![
            (self.bundled_plugins_dir.clone(), "builtin"),
            (self.legacy_plugins_dir.clone(), "user"),
        ];
        if self.plugins_dir != self.legacy_plugins_dir {
            dirs.push((self.plugins_dir.clone(), "user"));
        }
        for dev_dir in &self.dev_plugins_dirs {
            dirs.push((dev_dir.clone(), "dev"));
        }
        dirs
    }

    /// 扫描顺序：内置 → 旧数据目录 → 程序目录 → 本地调试目录（后者覆盖前者）
    pub fn plugin_scan_dirs(&self) -> Vec<PathBuf> {
        self.plugin_scan_dirs_with_sources()
            .into_iter()
            .map(|(dir, _)| dir)
            .collect()
    }
}

/// 解析 `DECK_PANE_DEV_PLUGINS_DIR` 环境变量（支持 `;` 或 `,` 分隔多目录；`none`/`off`/`0` 显式关闭）
pub fn parse_dev_plugins_env(raw: &str) -> Vec<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("none")
        || trimmed.eq_ignore_ascii_case("off")
        || trimmed == "0"
    {
        return Vec::new();
    }
    trimmed
        .split([';', ','])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::SystemTime;
    use std::time::UNIX_EPOCH;

    // 创建唯一的临时测试目录
    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("tooldock_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn resolves_custom_root_over_portable_dir() {
        let root = temp_dir("paths_custom");
        let exe_dir = root.join("app");
        let portable_dir = exe_dir.join("data");
        let custom_root = root.join("custom_data");
        fs::create_dir_all(&portable_dir).unwrap();

        let resolved = DataPaths::resolve(Some(&custom_root), &exe_dir);
        assert_eq!(resolved.root, custom_root);
        assert_eq!(resolved.config_dir, custom_root.join("config"));
        assert_eq!(
            resolved.snapshots_dir,
            custom_root.join("config").join("snapshots")
        );
        assert_eq!(resolved.notes_dir, custom_root.join("notes"));
        assert_eq!(
            resolved.vault_file,
            custom_root.join("vault").join("secrets.enc")
        );
        assert_eq!(resolved.db_file, custom_root.join(DB_FILE_NAME));
        assert_eq!(resolved.bundled_plugins_dir, exe_dir.join("bundled"));
        assert_eq!(resolved.plugins_dir, exe_dir.join("plugins"));
        assert_eq!(resolved.legacy_plugins_dir, custom_root.join("plugins"));
        assert_eq!(resolved.cache_dir, custom_root.join("cache"));
        assert_eq!(
            resolved.clipboard_images_dir,
            custom_root.join("clipboard-images")
        );

        resolved.ensure_dirs().unwrap();
        assert!(resolved.snapshots_dir.exists());
        assert!(resolved.notes_dir.exists());
        assert!(resolved.vault_file.parent().unwrap().exists());
        assert!(resolved.legacy_plugins_dir.exists());
        assert!(resolved.cache_dir.exists());
        assert!(resolved.clipboard_images_dir.exists());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn resolves_portable_data_dir_when_present() {
        let root = temp_dir("paths_portable");
        let exe_dir = root.join("app");
        let portable_dir = exe_dir.join("data");
        fs::create_dir_all(&portable_dir).unwrap();

        let resolved = DataPaths::resolve(None, &exe_dir);
        assert_eq!(resolved.root, portable_dir);
        assert_eq!(resolved.config_dir, portable_dir.join("config"));
        assert_eq!(resolved.bundled_plugins_dir, exe_dir.join("bundled"));
        assert_eq!(resolved.plugins_dir, exe_dir.join("plugins"));

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn bootstrap_pointer_overrides_resolved_data_dir_across_restarts() {
        let root = temp_dir("paths_bootstrap");
        let exe_dir = root.join("app");
        let portable_dir = exe_dir.join("data");
        let custom_dir = root.join("custom_data");
        fs::create_dir_all(&portable_dir).unwrap();

        let bootstrap_file = bootstrap_file_path(&exe_dir);
        assert_eq!(bootstrap_file, portable_dir.join("bootstrap.json"));
        assert_eq!(read_bootstrap_custom_dir(&bootstrap_file), None);

        write_bootstrap_custom_dir(&bootstrap_file, Some(custom_dir.to_string_lossy().as_ref()))
            .unwrap();
        assert!(bootstrap_file.exists());
        assert_eq!(
            read_bootstrap_custom_dir(&bootstrap_file),
            Some(custom_dir.clone())
        );

        let loaded_custom = read_bootstrap_custom_dir(&bootstrap_file);
        let resolved = DataPaths::resolve(loaded_custom.as_deref(), &exe_dir);
        assert_eq!(resolved.root, custom_dir);

        write_bootstrap_custom_dir(&bootstrap_file, None).unwrap();
        assert!(!bootstrap_file.exists());
        assert_eq!(read_bootstrap_custom_dir(&bootstrap_file), None);

        let fallback = DataPaths::resolve(
            read_bootstrap_custom_dir(&bootstrap_file).as_deref(),
            &exe_dir,
        );
        assert_eq!(fallback.root, portable_dir);

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn install_dir_prefers_program_dir_and_scan_order_puts_it_last() {
        let root = temp_dir("install_order");
        let exe_dir = root.join("app");
        fs::create_dir_all(&exe_dir).unwrap();
        let resolved = DataPaths::resolve(Some(&root.join("data")), &exe_dir);

        // 可写时装到程序目录
        assert_eq!(resolved.plugin_install_dir(), exe_dir.join("plugins"));

        let scan = resolved.plugin_scan_dirs();
        assert_eq!(scan.first(), Some(&exe_dir.join("bundled")));
        assert_eq!(scan.last(), Some(&exe_dir.join("plugins")));
    }

    #[test]
    fn install_dir_falls_back_when_program_dir_unwritable() {
        let root = temp_dir("install_fallback");
        // 用一个"父级是文件"的路径，制造必然不可写的目录
        let blocker = root.join("blocker");
        fs::write(&blocker, b"x").unwrap();
        let exe_dir = blocker.join("app");
        let resolved = DataPaths::resolve(Some(&root.join("data")), &exe_dir);

        // 程序目录建不出来 → 回落到数据目录的插件位置，功能不能因权限失效
        assert_eq!(
            resolved.plugin_install_dir(),
            root.join("data").join("plugins")
        );
    }

    #[test]
    fn dev_bundled_dir_only_replaces_bundled() {
        let root = temp_dir("dev_bundled");
        let exe_dir = root.join("app");
        fs::create_dir_all(&exe_dir).unwrap();
        let mut resolved = DataPaths::resolve(Some(&root.join("data")), &exe_dir);

        let dev_bundled = root.join("bundled-plugins");
        fs::create_dir_all(&dev_bundled).unwrap();
        resolved.apply_dev_bundled_dir(&dev_bundled);

        // 内置目录指向源码；用户目录仍是程序目录下的 plugins（源码树不能被当用户目录）
        assert_eq!(resolved.bundled_plugins_dir, dev_bundled);
        assert_eq!(resolved.plugins_dir, exe_dir.join("plugins"));
    }

    #[test]
    fn dev_bundled_dir_ignored_when_missing() {
        let root = temp_dir("dev_bundled_missing");
        let exe_dir = root.join("app");
        fs::create_dir_all(&exe_dir).unwrap();
        let mut resolved = DataPaths::resolve(Some(&root.join("data")), &exe_dir);
        let before = resolved.bundled_plugins_dir.clone();

        resolved.apply_dev_bundled_dir(&root.join("does-not-exist"));

        assert_eq!(resolved.bundled_plugins_dir, before);
    }

    #[test]
    fn dev_plugins_dir_appended_as_highest_priority_dev_source() {
        let root = temp_dir("dev_plugins_dir");
        let exe_dir = root.join("app");
        let dev_dir = root.join("deck-pane-plugins").join("plugins");
        fs::create_dir_all(&exe_dir).unwrap();
        fs::create_dir_all(&dev_dir).unwrap();

        let mut resolved = DataPaths::resolve(Some(&root.join("data")), &exe_dir);
        resolved.apply_dev_plugins_dirs(&[dev_dir.clone(), root.join("missing")]);

        let scanned = resolved.plugin_scan_dirs_with_sources();
        assert_eq!(scanned.last(), Some(&(dev_dir, "dev")));
        assert_eq!(scanned.first().map(|(_, s)| *s), Some("builtin"));

        assert_eq!(parse_dev_plugins_env("none"), Vec::<PathBuf>::new());
        assert_eq!(
            parse_dev_plugins_env("D:\\a;D:\\b, D:\\c "),
            vec![
                PathBuf::from("D:\\a"),
                PathBuf::from("D:\\b"),
                PathBuf::from("D:\\c"),
            ]
        );

        fs::remove_dir_all(&root).ok();
    }
}
