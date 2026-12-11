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

/// 递归复制目录（跨盘迁移与安装落地共用）
pub(crate) fn copy_dir_all(from: &Path, to: &Path) -> std::io::Result<()> {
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

/// 清理结果：moved=已挪走的旧内置副本，kept=版本不同因此保留的
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PruneOutcome {
    pub moved: Vec<String>,
    pub kept: Vec<String>,
}

/// 把用户目录里"旧版内置插件的残留副本"挪到备份目录。
///
/// 场景：1.0.0 及以前内置插件放在 `<安装目录>\plugins`，改成 `bundled\` 之后
/// 这些老目录仍留在 `plugins\` 里，会被当成"用户装的"扫出来 —— 设置页出现两份同名插件，
/// 而且内置那几个还能被卸载（删了只能重装应用恢复）。
///
/// 判定规则（保守）：
/// - 只在 `plugins/<id>` 与 `bundled/<id>` **同 id 且同版本**时挪走；
/// - 版本不同（用户可能装了更新的市场版本）一概保留，记入 kept 让人自己决定；
/// - 挪到备份目录而不是直接删，误判也能手工恢复。
pub fn prune_stale_bundled_copies(
    user_dir: &Path,
    bundled_dir: &Path,
    backup_dir: &Path,
) -> Result<PruneOutcome, String> {
    let mut outcome = PruneOutcome::default();

    if !user_dir.exists() || !bundled_dir.exists() {
        return Ok(outcome);
    }

    let entries = fs::read_dir(user_dir).map_err(|err| format!("读取插件目录失败: {err}"))?;
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let bundled_peer = bundled_dir.join(&name);
        if !bundled_peer.exists() {
            continue; // 只有用户目录有：正常情况，别动
        }

        let user_version = read_manifest_version(&entry.path());
        let bundled_version = read_manifest_version(&bundled_peer);
        if user_version.is_none() || user_version != bundled_version {
            // 版本不同或读不到清单：保守保留
            outcome.kept.push(name);
            continue;
        }

        let dest = backup_dir.join(&name);
        if dest.exists() {
            outcome.kept.push(name);
            continue;
        }
        if fs::create_dir_all(backup_dir).is_err() {
            outcome.kept.push(name);
            continue;
        }
        match fs::rename(entry.path(), &dest) {
            Ok(_) => outcome.moved.push(name),
            Err(_) => match copy_dir_all(&entry.path(), &dest)
                .and_then(|_| fs::remove_dir_all(entry.path()))
            {
                Ok(_) => outcome.moved.push(name),
                Err(_) => outcome.kept.push(name),
            },
        }
    }

    outcome.moved.sort();
    outcome.kept.sort();
    Ok(outcome)
}

/// 读 manifest 里的 version（读不到就返回 None，调用方按"不确定"保守处理）
fn read_manifest_version(plugin_dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(plugin_dir.join("manifest.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    value
        .get("version")
        .and_then(|v| v.as_str())
        .map(|v| v.to_string())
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

    fn seed_manifest(root: &Path, id: &str, version: &str) {
        let dir = root.join(id);
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("manifest.json"),
            format!("{{\"id\":\"{id}\",\"version\":\"{version}\"}}"),
        )
        .unwrap();
    }

    #[test]
    fn prune_moves_same_version_copy_and_keeps_newer() {
        let root = temp_dir("prune");
        let user = root.join("plugins");
        let bundled = root.join("bundled");
        let backup = root.join("backup");

        // 旧内置残留：同 id 同版本 → 该挪走
        seed_manifest(&user, "builtin.todo", "1.0.0");
        seed_manifest(&bundled, "builtin.todo", "1.0.0");
        // 用户从市场装了更新版本：版本更高 → 保留
        seed_manifest(&user, "builtin.themes", "1.2.0");
        seed_manifest(&bundled, "builtin.themes", "1.0.0");
        // 纯用户插件：内置没有 → 不碰
        seed_manifest(&user, "custom.pixel-buddy", "1.0.0");

        let outcome = prune_stale_bundled_copies(&user, &bundled, &backup).unwrap();

        assert_eq!(outcome.moved, vec!["builtin.todo".to_string()]);
        assert_eq!(outcome.kept, vec!["builtin.themes".to_string()]);
        // 挪到备份而不是删掉
        assert!(backup.join("builtin.todo").join("manifest.json").exists());
        assert!(!user.join("builtin.todo").exists());
        // 保留的与纯用户插件原样不动
        assert!(user.join("builtin.themes").exists());
        assert!(user.join("custom.pixel-buddy").exists());
    }

    #[test]
    fn prune_is_noop_when_bundled_or_user_dir_missing() {
        let root = temp_dir("prune_noop");
        let user = root.join("plugins");
        fs::create_dir_all(&user).unwrap();
        seed_manifest(&user, "builtin.todo", "1.0.0");

        let outcome =
            prune_stale_bundled_copies(&user, &root.join("nope"), &root.join("bak")).unwrap();

        assert!(outcome.moved.is_empty() && outcome.kept.is_empty());
        assert!(user.join("builtin.todo").exists());
    }

    #[test]
    fn prune_keeps_plugin_with_unreadable_manifest() {
        let root = temp_dir("prune_bad_manifest");
        let user = root.join("plugins");
        let bundled = root.join("bundled");
        fs::create_dir_all(user.join("builtin.mail")).unwrap();
        fs::write(
            user.join("builtin.mail").join("manifest.json"),
            "{ not json",
        )
        .unwrap();
        seed_manifest(&bundled, "builtin.mail", "1.0.0");

        let outcome = prune_stale_bundled_copies(&user, &bundled, &root.join("bak")).unwrap();

        assert!(outcome.moved.is_empty());
        assert_eq!(outcome.kept, vec!["builtin.mail".to_string()]);
    }
}
