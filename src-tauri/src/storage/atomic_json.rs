// 原子 JSON 写盘与滚动快照管理
use std::fs;
use std::io::Write;
use std::path::Path;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

/// 原子写盘：先写入临时文件并落盘，再替换目标文件，同时维护滚动快照
pub fn atomic_write_with_snapshots(
    target: &Path,
    snap_dir: &Path,
    content: &str,
    max_snapshots: usize,
) -> std::io::Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::create_dir_all(snap_dir)?;

    if target.exists() && max_snapshots > 0 {
        let mut nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let stem = target
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("data");

        // 防止高并发或同一时钟刻度内快照文件名冲突
        while snap_dir.join(format!("{stem}.{nanos}.bak.json")).exists() {
            nanos += 1;
        }

        let snap_path = snap_dir.join(format!("{stem}.{nanos}.bak.json"));
        fs::copy(target, &snap_path)?;
        prune_snapshots(snap_dir, stem, max_snapshots)?;
    }

    let tmp_path = target.with_extension("json.tmp");
    {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
    }
    fs::rename(&tmp_path, target)?;
    Ok(())
}

/// 清理超出数量上限的旧快照文件
fn prune_snapshots(snap_dir: &Path, stem: &str, max_snapshots: usize) -> std::io::Result<()> {
    let prefix = format!("{stem}.");
    let mut entries: Vec<_> = fs::read_dir(snap_dir)?
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.file_name()
                .to_str()
                .map(|n| n.starts_with(&prefix) && n.ends_with(".bak.json"))
                .unwrap_or(false)
        })
        .collect();

    entries.sort_by_key(|e| e.file_name());
    while entries.len() > max_snapshots {
        if let Some(oldest) = entries.first() {
            fs::remove_file(oldest.path()).ok();
        }
        entries.remove(0);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::SystemTime;
    use std::time::UNIX_EPOCH;

    // 创建唯一的临时测试目录
    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("deckpane_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn keeps_at_most_five_rolling_snapshots_and_recovers_valid_json() {
        let root = temp_dir("atomic");
        let target = root.join("config").join("cards.json");
        let snap_dir = root.join("config").join("snapshots");

        for i in 1..=7 {
            let payload = format!(r#"{{"version":{i}}}"#);
            atomic_write_with_snapshots(&target, &snap_dir, &payload, 5).unwrap();
        }

        let current = fs::read_to_string(&target).unwrap();
        assert_eq!(current, r#"{"version":7}"#);

        let snaps: Vec<_> = fs::read_dir(&snap_dir).unwrap().collect();
        assert_eq!(snaps.len(), 5);
        fs::remove_dir_all(&root).ok();
    }
}
