// 剪贴板历史 SQLite 存储与配额淘汰模块
use rusqlite::params;
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicI64;
use std::sync::atomic::Ordering;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

/// 文本/链接类剪贴板历史保留上限
const MAX_TEXT_ENTRIES: i64 = 200;

/// 图片类剪贴板历史保留上限
const MAX_IMAGE_ENTRIES: i64 = 30;

/// 单调递增序列，确保同一毫秒/纳秒内连续写入时排序稳定
static MONOTONIC_SEQ: AtomicI64 = AtomicI64::new(0);

/// 剪贴板历史条目数据结构
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardEntry {
    pub id: String,
    pub kind: String,
    pub content: String,
    pub image_path: Option<String>,
    pub pinned: bool,
}

/// 剪贴板历史 SQLite 管理器
pub struct ClipboardDb {
    conn: Connection,
}

impl ClipboardDb {
    /// 打开或初始化剪贴板历史数据库表
    pub fn open(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             CREATE TABLE IF NOT EXISTS clipboard_history (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                content TEXT NOT NULL,
                image_path TEXT,
                pinned INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_clipboard_kind_created
            ON clipboard_history (kind, pinned DESC, created_at DESC);",
        )
        .map_err(|e| e.to_string())?;
        Ok(Self { conn })
    }

    /// 写入剪贴板历史并强制执行配额淘汰（文本上限 200 / 图片上限 30，星标条目豁免）
    pub fn insert_entry(
        &self,
        id: &str,
        kind: &str,
        content: &str,
        image_path: Option<&str>,
        pinned: bool,
    ) -> Result<(), String> {
        let base_nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as i64;
        let seq = MONOTONIC_SEQ.fetch_add(1, Ordering::Relaxed);
        let now = base_nanos.saturating_add(seq);

        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;

        tx.execute(
            "INSERT OR REPLACE INTO clipboard_history (id, kind, content, image_path, pinned, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, kind, content, image_path, if pinned { 1 } else { 0 }, now],
        )
        .map_err(|e| e.to_string())?;

        if kind == "image" {
            tx.execute(
                "DELETE FROM clipboard_history
                 WHERE kind = 'image' AND pinned = 0 AND id NOT IN (
                   SELECT id FROM clipboard_history
                   WHERE kind = 'image' AND pinned = 0
                   ORDER BY created_at DESC, rowid DESC
                   LIMIT ?1
                 )",
                params![MAX_IMAGE_ENTRIES],
            )
            .map_err(|e| e.to_string())?;
        } else {
            tx.execute(
                "DELETE FROM clipboard_history
                 WHERE kind != 'image' AND pinned = 0 AND id NOT IN (
                   SELECT id FROM clipboard_history
                   WHERE kind != 'image' AND pinned = 0
                   ORDER BY created_at DESC, rowid DESC
                   LIMIT ?1
                 )",
                params![MAX_TEXT_ENTRIES],
            )
            .map_err(|e| e.to_string())?;
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 转义 SQL LIKE 通配符（`\`、`%`、`_`），确保按字面量精确检索
    fn escape_like_keyword(keyword: &str) -> String {
        keyword
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    }

    /// 按类型与关键词检索剪贴板历史（置顶优先，时间倒序）
    pub fn query(&self, kind_filter: &str, keyword: &str) -> Result<Vec<ClipboardEntry>, String> {
        let trimmed_filter = if kind_filter.trim().is_empty() {
            "all"
        } else {
            kind_filter.trim()
        };
        let escaped_keyword = Self::escape_like_keyword(keyword);
        let like = format!("%{escaped_keyword}%");
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, kind, content, image_path, pinned FROM clipboard_history
                 WHERE (?1 = 'all' OR kind = ?1) AND content LIKE ?2 ESCAPE '\\'
                 ORDER BY pinned DESC, created_at DESC, rowid DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![trimmed_filter, like], |r| {
                Ok(ClipboardEntry {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    content: r.get(2)?,
                    image_path: r.get(3)?,
                    pinned: r.get::<_, i32>(4)? != 0,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    /// 读取最近一条非置顶或置顶剪贴板记录内容（用于按需同步去重）
    pub fn latest_content(&self) -> Result<Option<(String, String)>, String> {
        self.conn
            .query_row(
                "SELECT kind, content FROM clipboard_history
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT 1",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    /// 切换指定记录的星标置顶状态并返回最新置顶结果
    pub fn toggle_pin(&self, id: &str) -> Result<bool, String> {
        let changed = self
            .conn
            .execute(
                "UPDATE clipboard_history
                 SET pinned = CASE WHEN pinned = 0 THEN 1 ELSE 0 END
                 WHERE id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err("未找到对应的剪贴板记录".to_string());
        }
        let pinned_val: i32 = self
            .conn
            .query_row(
                "SELECT pinned FROM clipboard_history WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(pinned_val != 0)
    }

    /// 按 ID 读取单条剪贴板记录
    pub fn get_entry(&self, id: &str) -> Result<Option<ClipboardEntry>, String> {
        self.conn
            .query_row(
                "SELECT id, kind, content, image_path, pinned FROM clipboard_history WHERE id = ?1",
                params![id],
                |r| {
                    Ok(ClipboardEntry {
                        id: r.get(0)?,
                        kind: r.get(1)?,
                        content: r.get(2)?,
                        image_path: r.get(3)?,
                        pinned: r.get::<_, i32>(4)? != 0,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    /// 按 ID 删除单条剪贴板记录
    pub fn delete_entry(&self, id: &str) -> Result<bool, String> {
        let changed = self
            .conn
            .execute("DELETE FROM clipboard_history WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(changed > 0)
    }

    /// 清空全部未置顶记录并返回删除条数
    pub fn clear_unpinned(&self) -> Result<usize, String> {
        self.conn
            .execute("DELETE FROM clipboard_history WHERE pinned = 0", [])
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_max_text_quota_while_preserving_pinned_entries() {
        let dir = std::env::temp_dir().join("deckpane_clip_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let db = ClipboardDb::open(&dir.join("clip.db")).unwrap();

        db.insert_entry("pin1", "text", "important-token", None, true)
            .unwrap();
        for i in 0..205 {
            db.insert_entry(&format!("t{i}"), "text", &format!("clip-{i}"), None, false)
                .unwrap();
        }

        let all = db.query("all", "").unwrap();
        assert!(all.iter().any(|e| e.id == "pin1"));
        assert!(all.len() <= 201);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn enforces_max_image_quota_and_supports_filter_and_pin_toggle() {
        let dir = std::env::temp_dir().join("deckpane_clip_img_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let db = ClipboardDb::open(&dir.join("clip.db")).unwrap();

        db.insert_entry(
            "img-pin",
            "image",
            "pinned.png",
            Some("C:\\pinned.png"),
            true,
        )
        .unwrap();
        for i in 0..35 {
            db.insert_entry(
                &format!("img-{i}"),
                "image",
                &format!("shot-{i}.png"),
                Some(&format!("C:\\shot-{i}.png")),
                false,
            )
            .unwrap();
        }
        db.insert_entry("lnk-1", "link", "https://tauri.app", None, false)
            .unwrap();

        let images = db.query("image", "").unwrap();
        assert_eq!(images.len(), 31);
        assert!(images.iter().any(|e| e.id == "img-pin"));

        let links = db.query("link", "tauri").unwrap();
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].id, "lnk-1");

        let pinned_now = db.toggle_pin("lnk-1").unwrap();
        assert!(pinned_now);
        let pinned_after = db.toggle_pin("lnk-1").unwrap();
        assert!(!pinned_after);

        assert!(db.toggle_pin("missing-id").is_err());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn escapes_sql_like_wildcards_in_keyword_search() {
        let dir = std::env::temp_dir().join("deckpane_clip_like_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let db = ClipboardDb::open(&dir.join("clip.db")).unwrap();

        db.insert_entry("c1", "text", "Discount 100% off", None, false)
            .unwrap();
        db.insert_entry("c2", "text", "Price 1000 yuan", None, false)
            .unwrap();
        db.insert_entry("c3", "text", "snake_case_var", None, false)
            .unwrap();
        db.insert_entry("c4", "text", "snakexcasexvar", None, false)
            .unwrap();
        db.insert_entry("c5", "text", r"C:\temp\file.txt", None, false)
            .unwrap();

        let pct_hits = db.query("all", "100%").unwrap();
        assert_eq!(pct_hits.len(), 1);
        assert_eq!(pct_hits[0].id, "c1");

        let underscore_hits = db.query("all", "ke_ca").unwrap();
        assert_eq!(underscore_hits.len(), 1);
        assert_eq!(underscore_hits[0].id, "c3");

        let slash_hits = db.query("all", r"\temp\").unwrap();
        assert_eq!(slash_hits.len(), 1);
        assert_eq!(slash_hits[0].id, "c5");

        std::fs::remove_dir_all(&dir).ok();
    }
}
