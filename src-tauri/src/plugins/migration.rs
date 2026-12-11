// 旧插件目录迁移：把数据目录里的插件搬到程序目录的 plugins。
//
// 为什么需要：1.0.0 及以前市场安装落在 `%APPDATA%\deck-pane\plugins`，
// 改成"三种安装方式统一进程序目录"后，老用户不迁移就会看到插件"消失"。
//
// 约定：
// - 幂等：目标已有同名目录就跳过（不覆盖用户后来装的版本）
// - 跨盘可用：rename 失败时退回复制 + 删除
// - 只处理目录，忽略散落文件

use std::fs;
use std::path::{Path, PathBuf};

/// 一次迁移的结果
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MigrationOutcome {
    pub moved: Vec<String>,
    pub skipped: Vec<String>,
}

/// 把 `source` 下的插件目录搬到 `target`（两者都由调用方保证已解析好）
pub fn migrate_plugin_dirs(source: &Path, target: &Path) -> Result<MigrationOutcome, String> {
    let mut outcome = MigrationOutcome::default();

    if !source.exists() {
        return Ok(outcome);
    }
    fs::create_dir_all(target).map_err(|err| format!("创建目标插件目录失败: {err}"))?;

    let entries = fs::read_dir(source).map_err(|err| format!("读取旧插件目录失败: {err}"))?;
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let dest = target.join(&name);
        if dest.exists() {
            outcome.skipped.push(name);
            continue;
        }
        match fs::rename(entry.path(), &dest) {
            Ok(_) => outcome.moved.push(name),
            Err(_) => {
                // 跨盘符 rename 会失败：复制成功后再删源目录
                match copy_dir_all(&entry.path(), &dest)
                    .and_then(|_| fs::remove_dir_all(entry.path()))
                {
                    Ok(_) => outcome.moved.push(name),
                    Err(err) => {
                        // 复制到一半失败要把目标清掉，避免留下半残目录
                        if dest.exists() {
                            let _ = fs::remove_dir_all(&dest);
                        }
                        outcome.skipped.push(format!("{name}（{err}）"));
                    }
                }
            }
        }
    }

    outcome.moved.sort();
    outcome.skipped.sort();
    Ok(outcome)
}

/// 递归复制目录
fn copy_dir_all(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let dest: PathBuf = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir_all(&entry.path(), &dest)?;
        } else {
            fs::copy(entry.path(), &dest)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("deckpane_migrate_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn seed_plugin(root: &Path, id: &str) {
        let dir = root.join(id);
        fs::create_dir_all(dir.join("dist")).unwrap();
        fs::write(dir.join("manifest.json"), format!("{{\"id\":\"{id}\"}}")).unwrap();
        fs::write(dir.join("dist").join("index.html"), "<html></html>").unwrap();
    }

    #[test]
    fn moves_plugins_and_keeps_files() {
        let root = temp_dir("move");
        let source = root.join("legacy");
        let target = root.join("program");
        seed_plugin(&source, "builtin.commands");
        seed_plugin(&source, "custom.pixel-buddy");

        let outcome = migrate_plugin_dirs(&source, &target).unwrap();

        assert_eq!(
            outcome.moved,
            vec![
                "builtin.commands".to_string(),
                "custom.pixel-buddy".to_string()
            ]
        );
        assert!(outcome.skipped.is_empty());
        // 内容完整搬过去，源目录不再残留
        assert!(target
            .join("builtin.commands")
            .join("dist")
            .join("index.html")
            .exists());
        assert!(!source.join("builtin.commands").exists());
    }

    #[test]
    fn skips_when_target_already_has_same_plugin() {
        let root = temp_dir("skip");
        let source = root.join("legacy");
        let target = root.join("program");
        seed_plugin(&source, "builtin.commands");
        seed_plugin(&target, "builtin.commands");

        let outcome = migrate_plugin_dirs(&source, &target).unwrap();

        assert!(outcome.moved.is_empty());
        assert_eq!(outcome.skipped, vec!["builtin.commands".to_string()]);
        // 目标那份不能被覆盖，源那份保留（由用户决定删不删）
        assert!(source.join("builtin.commands").exists());
    }

    #[test]
    fn missing_source_is_noop() {
        let root = temp_dir("noop");
        let outcome = migrate_plugin_dirs(&root.join("nope"), &root.join("program")).unwrap();
        assert!(outcome.moved.is_empty() && outcome.skipped.is_empty());
        // 源目录不存在时什么都不做：连目标目录都不创建，避免留下空壳
        assert!(!root.join("program").exists());
    }

    #[test]
    fn ignores_stray_files_in_source() {
        let root = temp_dir("stray");
        let source = root.join("legacy");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("README.txt"), "not a plugin").unwrap();
        seed_plugin(&source, "builtin.clipboard");

        let outcome = migrate_plugin_dirs(&source, &root.join("program")).unwrap();

        assert_eq!(outcome.moved, vec!["builtin.clipboard".to_string()]);
        assert!(source.join("README.txt").exists());
    }

    #[test]
    fn is_idempotent_when_run_twice() {
        let root = temp_dir("twice");
        let source = root.join("legacy");
        let target = root.join("program");
        seed_plugin(&source, "custom.atelier-themes");

        let first = migrate_plugin_dirs(&source, &target).unwrap();
        let second = migrate_plugin_dirs(&source, &target).unwrap();

        assert_eq!(first.moved.len(), 1);
        assert!(second.moved.is_empty() && second.skipped.is_empty());
    }
}
