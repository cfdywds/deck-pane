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
    /// 内置插件目录（随应用安装，只读；覆盖安装会被重写）
    pub plugins_dir: PathBuf,
    /// 用户插件目录（数据根下，可写；市场安装、更新的插件落在这里）
    pub user_plugins_dir: PathBuf,
    pub cache_dir: PathBuf,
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
            plugins_dir: exe_dir.join("plugins"),
            user_plugins_dir: root.join("plugins"),
            cache_dir: root.join("cache"),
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
            &self.user_plugins_dir,
            &self.cache_dir,
        ];

        for dir in dirs {
            fs::create_dir_all(dir)?;
        }

        Ok(())
    }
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
        assert_eq!(resolved.plugins_dir, exe_dir.join("plugins"));
        assert_eq!(resolved.user_plugins_dir, custom_root.join("plugins"));
        assert_eq!(resolved.cache_dir, custom_root.join("cache"));

        resolved.ensure_dirs().unwrap();
        assert!(resolved.snapshots_dir.exists());
        assert!(resolved.notes_dir.exists());
        assert!(resolved.vault_file.parent().unwrap().exists());
        assert!(resolved.user_plugins_dir.exists());
        assert!(resolved.cache_dir.exists());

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
}
