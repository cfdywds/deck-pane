// 本地存储与路径解析子模块导出
pub mod atomic_json;
pub mod clipboard_db;
pub mod mail_db;
pub mod maintenance;
pub mod notes;
pub mod paths;
pub mod privacy;
pub mod vault;

use std::path::{Path, PathBuf};

/// 对共用主库执行 `PRAGMA wal_checkpoint(TRUNCATE)`，把 `-wal` 截断回 0 字节
///
/// 返回 `(busy, log_frames, checkpointed_frames)`：`busy == 1` 表示此刻恰好有短事务
/// 占用 WAL，属正常竞争而非错误，调用方跳过即可等下一轮再试。
pub fn checkpoint_wal_truncate(conn: &rusqlite::Connection) -> Result<(i32, i32, i32), String> {
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE);", [], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, i64>(2)?,
        ))
    })
    .map(|(busy, log_frames, checkpointed)| (busy as i32, log_frames as i32, checkpointed as i32))
    .map_err(|err| err.to_string())
}

/// 判断 `<db_path>-wal` 是否达到整理阈值（只 stat 文件头，不做任何多余 I/O）
///
/// 文件不存在或读取失败一律返回 `false`，让调用方安静地空跑。
pub fn wal_exceeds_threshold(db_path: &Path, min_bytes: u64) -> bool {
    match std::fs::metadata(wal_path_of(db_path)) {
        Ok(meta) => meta.len() >= min_bytes,
        Err(_) => false,
    }
}

/// 拼接 SQLite 预写日志文件路径（`deck-pane.db` → `deck-pane.db-wal`）
pub fn wal_path_of(db_path: &Path) -> PathBuf {
    let mut raw = db_path.as_os_str().to_os_string();
    raw.push("-wal");
    PathBuf::from(raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    /// 建一个只属于本次测试的临时库目录
    fn unique_db_path(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "deck-pane-wal-{}-{}-{}",
            tag,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).expect("创建临时目录");
        dir.join("deck-pane.db")
    }

    #[test]
    fn truncates_wal_back_to_zero_bytes() {
        let db_path = unique_db_path("truncate");
        let conn = Connection::open(&db_path).expect("打开临时库");
        conn.pragma_update(None, "journal_mode", "WAL")
            .expect("切换到 WAL");
        conn.execute_batch("CREATE TABLE t (v TEXT);")
            .expect("建表");
        for index in 0..64 {
            conn.execute("INSERT INTO t (v) VALUES (?1)", [format!("row-{index}")])
                .expect("插入数据");
        }
        let wal_path = wal_path_of(&db_path);
        let before = std::fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
        assert!(before > 0, "写入后应产生 WAL 数据: {before}");

        let (busy, _log_frames, _checkpointed) =
            checkpoint_wal_truncate(&conn).expect("checkpoint 应成功");
        assert_eq!(busy, 0, "无并发写入时 busy 应为 0");

        let after = std::fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
        assert_eq!(after, 0, "TRUNCATE 后 WAL 应被截断为 0 字节");

        drop(conn);
        let _ = std::fs::remove_dir_all(db_path.parent().unwrap_or(&db_path));
    }

    #[test]
    fn detects_wal_size_against_threshold() {
        let db_path = unique_db_path("threshold");
        assert!(
            !wal_exceeds_threshold(&db_path, 1),
            "WAL 尚不存在时应判定未超阈值"
        );

        let conn = Connection::open(&db_path).expect("打开临时库");
        conn.pragma_update(None, "journal_mode", "WAL")
            .expect("切换到 WAL");
        conn.execute_batch("CREATE TABLE t (v TEXT);")
            .expect("建表");
        conn.execute("INSERT INTO t (v) VALUES ('x')", [])
            .expect("插入数据");

        assert!(
            wal_exceeds_threshold(&db_path, 1),
            "已写 WAL 时应超过 1 字节阈值"
        );
        assert!(
            !wal_exceeds_threshold(&db_path, 512 * 1024 * 1024),
            "小 WAL 不应超过大阈值"
        );

        drop(conn);
        let _ = std::fs::remove_dir_all(db_path.parent().unwrap_or(&db_path));
    }
}
