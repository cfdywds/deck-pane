// 剪贴板历史 SQLite 存储与配额淘汰模块
use rusqlite::params;
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::sync::atomic::AtomicI64;
use std::sync::atomic::Ordering;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

/// 文本/链接类剪贴板历史默认保留上限
const DEFAULT_MAX_TEXT_ENTRIES: i64 = 200;
const MIN_TEXT_ENTRIES: i64 = 10;
const MAX_TEXT_ENTRIES_CAP: i64 = 2000;

/// 图片类剪贴板历史默认保留上限
const DEFAULT_MAX_IMAGE_ENTRIES: i64 = 30;
const MIN_IMAGE_ENTRIES: i64 = 5;
const MAX_IMAGE_ENTRIES_CAP: i64 = 300;

/// 剪贴板元数据表配额持久化键名
const META_KEY_MAX_TEXT_ENTRIES: &str = "max_text_entries";
const META_KEY_MAX_IMAGE_ENTRIES: &str = "max_image_entries";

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
    max_text_entries: i64,
    max_image_entries: i64,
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
            ON clipboard_history (kind, pinned DESC, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_clipboard_image_path
            ON clipboard_history (image_path) WHERE image_path IS NOT NULL;
            CREATE TABLE IF NOT EXISTS clipboard_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );",
        )
        .map_err(|e| e.to_string())?;
        let max_text_entries = Self::read_meta_limit(
            &conn,
            META_KEY_MAX_TEXT_ENTRIES,
            DEFAULT_MAX_TEXT_ENTRIES,
            MIN_TEXT_ENTRIES,
            MAX_TEXT_ENTRIES_CAP,
        );
        let max_image_entries = Self::read_meta_limit(
            &conn,
            META_KEY_MAX_IMAGE_ENTRIES,
            DEFAULT_MAX_IMAGE_ENTRIES,
            MIN_IMAGE_ENTRIES,
            MAX_IMAGE_ENTRIES_CAP,
        );
        Ok(Self {
            conn,
            max_text_entries,
            max_image_entries,
        })
    }

    /// 从元数据表读取整数配额并钳位到合法范围，缺失或异常时回退默认值
    fn read_meta_limit(
        conn: &Connection,
        key: &str,
        default_val: i64,
        min_val: i64,
        max_val: i64,
    ) -> i64 {
        conn.query_row(
            "SELECT value FROM clipboard_meta WHERE key = ?1",
            params![key],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .and_then(|raw| raw.trim().parse::<i64>().ok())
        .map(|val| val.clamp(min_val, max_val))
        .unwrap_or(default_val)
    }

    /// 读取当前内存生效的 `(文本上限, 图片上限)` 配额（仅供单元测试验证持久化）
    #[cfg(test)]
    pub fn limits(&self) -> (i64, i64) {
        (self.max_text_entries, self.max_image_entries)
    }

    /// 更新文本与图片保留上限并持久化到元数据表，立即按新配额裁剪未星标条目（返回实际删除行数与孤儿图片列表）
    pub fn set_limits(
        &mut self,
        max_text: Option<i64>,
        max_images: Option<i64>,
    ) -> Result<(usize, Vec<String>), String> {
        let next_text = max_text
            .map(|limit| limit.clamp(MIN_TEXT_ENTRIES, MAX_TEXT_ENTRIES_CAP))
            .unwrap_or(self.max_text_entries);
        let next_images = max_images
            .map(|limit| limit.clamp(MIN_IMAGE_ENTRIES, MAX_IMAGE_ENTRIES_CAP))
            .unwrap_or(self.max_image_entries);
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        if max_text.is_some() {
            tx.execute(
                "INSERT OR REPLACE INTO clipboard_meta (key, value) VALUES (?1, ?2)",
                params![META_KEY_MAX_TEXT_ENTRIES, next_text.to_string()],
            )
            .map_err(|e| e.to_string())?;
        }
        if max_images.is_some() {
            tx.execute(
                "INSERT OR REPLACE INTO clipboard_meta (key, value) VALUES (?1, ?2)",
                params![META_KEY_MAX_IMAGE_ENTRIES, next_images.to_string()],
            )
            .map_err(|e| e.to_string())?;
        }
        let mut candidate_images = Vec::new();
        let img_deleted =
            Self::evict_overflow_in_tx(&tx, "image", next_images, &mut candidate_images)?;
        let text_deleted =
            Self::evict_overflow_in_tx(&tx, "text", next_text, &mut candidate_images)?;
        let orphans = Self::collect_unreferenced_images(&tx, candidate_images)?;
        tx.commit().map_err(|e| e.to_string())?;
        self.max_text_entries = next_text;
        self.max_image_entries = next_images;
        Ok((img_deleted + text_deleted, orphans))
    }

    /// 在已有事务内按类型执行未星标条目配额淘汰，返回删除行数并收集被淘汰条目的图片路径
    fn evict_overflow_in_tx(
        tx: &rusqlite::Transaction<'_>,
        kind: &str,
        limit: i64,
        candidate_images: &mut Vec<String>,
    ) -> Result<usize, String> {
        let deleted = if kind == "image" {
            {
                let mut stmt = tx
                    .prepare(
                        "SELECT image_path FROM clipboard_history
                         WHERE kind = 'image' AND pinned = 0 AND image_path IS NOT NULL
                           AND id NOT IN (
                             SELECT id FROM clipboard_history
                             WHERE kind = 'image' AND pinned = 0
                             ORDER BY created_at DESC, rowid DESC
                             LIMIT ?1
                           )",
                    )
                    .map_err(|e| e.to_string())?;
                let evicted = stmt
                    .query_map(params![limit], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                for path in evicted {
                    let path = path.map_err(|e| e.to_string())?;
                    if !path.trim().is_empty() {
                        candidate_images.push(path);
                    }
                }
            }
            tx.execute(
                "DELETE FROM clipboard_history
                 WHERE kind = 'image' AND pinned = 0 AND id NOT IN (
                   SELECT id FROM clipboard_history
                   WHERE kind = 'image' AND pinned = 0
                   ORDER BY created_at DESC, rowid DESC
                   LIMIT ?1
                 )",
                params![limit],
            )
            .map_err(|e| e.to_string())?
        } else {
            {
                let mut stmt = tx
                    .prepare(
                        "SELECT image_path FROM clipboard_history
                         WHERE kind != 'image' AND pinned = 0 AND image_path IS NOT NULL
                           AND id NOT IN (
                             SELECT id FROM clipboard_history
                             WHERE kind != 'image' AND pinned = 0
                             ORDER BY created_at DESC, rowid DESC
                             LIMIT ?1
                           )",
                    )
                    .map_err(|e| e.to_string())?;
                let evicted = stmt
                    .query_map(params![limit], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                for path in evicted {
                    let path = path.map_err(|e| e.to_string())?;
                    if !path.trim().is_empty() {
                        candidate_images.push(path);
                    }
                }
            }
            tx.execute(
                "DELETE FROM clipboard_history
                 WHERE kind != 'image' AND pinned = 0 AND id NOT IN (
                   SELECT id FROM clipboard_history
                   WHERE kind != 'image' AND pinned = 0
                   ORDER BY created_at DESC, rowid DESC
                   LIMIT ?1
                 )",
                params![limit],
            )
            .map_err(|e| e.to_string())?
        };
        Ok(deleted)
    }

    /// 写入剪贴板历史并强制执行配额淘汰（文本上限 200 / 图片上限 30，星标条目豁免）
    /// 返回因淘汰而不再被任何剩余记录引用的本地图片路径列表，供调用方清理磁盘文件
    pub fn insert_entry(
        &self,
        id: &str,
        kind: &str,
        content: &str,
        image_path: Option<&str>,
        pinned: bool,
    ) -> Result<Vec<String>, String> {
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

        // 若为同 id 覆盖写入，先记录旧 image_path，提交前检查是否变成孤儿
        let replaced_image: Option<String> = tx
            .query_row(
                "SELECT image_path FROM clipboard_history WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();

        tx.execute(
            "INSERT OR REPLACE INTO clipboard_history (id, kind, content, image_path, pinned, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, kind, content, image_path, if pinned { 1 } else { 0 }, now],
        )
        .map_err(|e| e.to_string())?;

        let mut candidate_images: Vec<String> = Vec::new();
        if let Some(old_path) = replaced_image {
            if !old_path.trim().is_empty() {
                candidate_images.push(old_path);
            }
        }

        if kind == "image" {
            Self::evict_overflow_in_tx(
                &tx,
                "image",
                self.max_image_entries,
                &mut candidate_images,
            )?;
        } else {
            Self::evict_overflow_in_tx(&tx, "text", self.max_text_entries, &mut candidate_images)?;
        }

        let orphan_images = Self::collect_unreferenced_images(&tx, candidate_images)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(orphan_images)
    }

    /// 过滤出在当前事务视图中已不再被任何记录引用的图片路径（去重保序）
    fn collect_unreferenced_images(
        tx: &rusqlite::Transaction<'_>,
        candidates: Vec<String>,
    ) -> Result<Vec<String>, String> {
        let mut seen = HashSet::with_capacity(candidates.len());
        let mut unique = Vec::new();
        for path in candidates {
            if !path.trim().is_empty() && seen.insert(path.clone()) {
                unique.push(path);
            }
        }
        let mut orphans = Vec::new();
        for path in unique {
            let count: i64 = tx
                .query_row(
                    "SELECT COUNT(1) FROM clipboard_history WHERE image_path = ?1",
                    params![&path],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if count == 0 {
                orphans.push(path);
            }
        }
        Ok(orphans)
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

    /// 读取最近一条剪贴板记录内容与图片路径（用于按需同步去重）
    pub fn latest_entry(&self) -> Result<Option<(String, String, Option<String>)>, String> {
        self.conn
            .query_row(
                "SELECT kind, content, image_path FROM clipboard_history
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT 1",
                [],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    /// 读取最近一条非置顶或置顶剪贴板记录内容（兼容既有调用）
    #[allow(dead_code)]
    pub fn latest_content(&self) -> Result<Option<(String, String)>, String> {
        Ok(self
            .latest_entry()?
            .map(|(kind, content, _)| (kind, content)))
    }

    /// 按 ID 删除单条剪贴板历史记录，返回 `(是否删除成功, 不再被引用的图片路径列表)`
    pub fn delete_entry(&self, id: &str) -> Result<(bool, Vec<String>), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;

        let image_path: Option<String> = tx
            .query_row(
                "SELECT image_path FROM clipboard_history WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();

        let deleted = tx
            .execute("DELETE FROM clipboard_history WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;

        let candidates = image_path.into_iter().collect();
        let orphan_images = if deleted > 0 {
            Self::collect_unreferenced_images(&tx, candidates)?
        } else {
            Vec::new()
        };

        tx.commit().map_err(|e| e.to_string())?;
        Ok((deleted > 0, orphan_images))
    }

    /// 按 ID 列表批量删除剪贴板历史记录，返回 `(实际删除条数, 不再被引用的图片路径列表)`
    pub fn delete_entries(&self, ids: &[String]) -> Result<(usize, Vec<String>), String> {
        let mut seen = HashSet::with_capacity(ids.len());
        let mut unique_ids = Vec::new();
        for raw in ids {
            let trimmed = raw.trim();
            if !trimmed.is_empty() && seen.insert(trimmed) {
                unique_ids.push(trimmed.to_string());
            }
        }
        if unique_ids.is_empty() {
            return Ok((0, Vec::new()));
        }

        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;

        let mut candidate_images = Vec::new();
        let mut total_deleted: usize = 0;

        for id in &unique_ids {
            let image_path: Option<String> = tx
                .query_row(
                    "SELECT image_path FROM clipboard_history WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .flatten();

            let changed = tx
                .execute("DELETE FROM clipboard_history WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
            if changed > 0 {
                total_deleted += changed;
                if let Some(path) = image_path {
                    if !path.trim().is_empty() {
                        candidate_images.push(path);
                    }
                }
            }
        }

        let orphan_images = if total_deleted > 0 {
            Self::collect_unreferenced_images(&tx, candidate_images)?
        } else {
            Vec::new()
        };

        tx.commit().map_err(|e| e.to_string())?;
        Ok((total_deleted, orphan_images))
    }

    /// 批量清空剪贴板历史记录，支持按类型过滤与是否保留星标置顶条目；
    /// 返回 `(实际删除条数, 不再被引用的图片路径列表)`
    pub fn clear_entries(
        &self,
        keep_pinned: bool,
        kind_filter: &str,
    ) -> Result<(usize, Vec<String>), String> {
        let trimmed_filter = if kind_filter.trim().is_empty() {
            "all"
        } else {
            kind_filter.trim()
        };
        let keep_flag: i32 = if keep_pinned { 1 } else { 0 };

        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;

        let mut candidate_images = Vec::new();
        {
            let mut stmt = tx
                .prepare(
                    "SELECT image_path FROM clipboard_history
                     WHERE (?1 = 'all' OR kind = ?1)
                       AND (?2 = 0 OR pinned = 0)
                       AND image_path IS NOT NULL",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![trimmed_filter, keep_flag], |r| {
                    r.get::<_, String>(0)
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let path = row.map_err(|e| e.to_string())?;
                if !path.trim().is_empty() {
                    candidate_images.push(path);
                }
            }
        }

        let deleted = tx
            .execute(
                "DELETE FROM clipboard_history
                 WHERE (?1 = 'all' OR kind = ?1)
                   AND (?2 = 0 OR pinned = 0)",
                params![trimmed_filter, keep_flag],
            )
            .map_err(|e| e.to_string())?;

        let orphan_images = if deleted > 0 {
            Self::collect_unreferenced_images(&tx, candidate_images)?
        } else {
            Vec::new()
        };

        tx.commit().map_err(|e| e.to_string())?;
        Ok((deleted, orphan_images))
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

    /// 清空全部未置顶记录并返回 `(实际删除条数, 不再被引用的图片路径列表)`
    #[allow(dead_code)]
    pub fn clear_unpinned(&self) -> Result<(usize, Vec<String>), String> {
        self.clear_entries(true, "all")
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

    #[test]
    fn deletes_single_entry_and_tracks_orphan_images_safely() {
        let dir = std::env::temp_dir().join("deckpane_clip_delete_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let db = ClipboardDb::open(&dir.join("clip.db")).unwrap();

        db.insert_entry("img-1", "image", "图1", Some("shared.png"), false)
            .unwrap();
        db.insert_entry("img-2", "image", "图2", Some("shared.png"), true)
            .unwrap();
        db.insert_entry("img-3", "image", "图3", Some("solo.png"), false)
            .unwrap();

        // 删掉共享图片的其中一条，文件仍被 img-2 引用，不应回收
        let (deleted_1, orphans_1) = db.delete_entry("img-1").unwrap();
        assert!(deleted_1);
        assert!(orphans_1.is_empty());

        // 删掉独享图片的条目，文件应立即返回以便回收
        let (deleted_3, orphans_3) = db.delete_entry("img-3").unwrap();
        assert!(deleted_3);
        assert_eq!(orphans_3, vec!["solo.png".to_string()]);

        // 删掉最后一条共享图片引用，shared.png 此时可安全回收
        let (deleted_2, orphans_2) = db.delete_entry("img-2").unwrap();
        assert!(deleted_2);
        assert_eq!(orphans_2, vec!["shared.png".to_string()]);

        // 删除不存在的记录返回 false 且不报错
        let (deleted_missing, orphans_missing) = db.delete_entry("not-exist").unwrap();
        assert!(!deleted_missing);
        assert!(orphans_missing.is_empty());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn batch_deletes_entries_and_reclaims_unreferenced_images_only() {
        let dir = std::env::temp_dir().join("deckpane_clip_batch_delete_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let db = ClipboardDb::open(&dir.join("clip.db")).unwrap();

        db.insert_entry("b-1", "text", "alpha", None, false)
            .unwrap();
        db.insert_entry("b-2", "image", "图A", Some("only-b2.png"), false)
            .unwrap();
        db.insert_entry("b-3", "image", "图B1", Some("shared-b.png"), true)
            .unwrap();
        db.insert_entry("b-4", "image", "图B2", Some("shared-b.png"), false)
            .unwrap();

        let (deleted, orphans) = db
            .delete_entries(&[
                "b-1".to_string(),
                "b-2".to_string(),
                "b-2".to_string(), // 重复 ID 应安全去重
                "b-3".to_string(),
                "missing".to_string(),
            ])
            .unwrap();
        assert_eq!(deleted, 3);
        // shared-b.png 仍被 b-4 引用，仅 only-b2.png 应被回收
        assert_eq!(orphans, vec!["only-b2.png".to_string()]);

        let remaining = db.query("all", "").unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, "b-4");

        // 空批次直接返回 0
        assert_eq!(db.delete_entries(&[]).unwrap(), (0, Vec::new()));

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn clears_entries_by_pin_and_kind_and_returns_evicted_images() {
        let dir = std::env::temp_dir().join("deckpane_clip_clear_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let db = ClipboardDb::open(&dir.join("clip.db")).unwrap();

        db.insert_entry("txt-1", "text", "hello", None, false)
            .unwrap();
        db.insert_entry("txt-pin", "text", "keep-me", None, true)
            .unwrap();
        db.insert_entry("img-1", "image", "shot-1", Some("a.png"), false)
            .unwrap();
        db.insert_entry("img-pin", "image", "shot-pin", Some("b.png"), true)
            .unwrap();

        // 仅清空未星标的图片记录
        let (cleared_imgs, orphan_imgs) = db.clear_entries(true, "image").unwrap();
        assert_eq!(cleared_imgs, 1);
        assert_eq!(orphan_imgs, vec!["a.png".to_string()]);
        assert_eq!(db.query("all", "").unwrap().len(), 3);

        // 清空全部未星标记录（保留两条星标）
        let (cleared_unpinned, orphan_unpinned) = db.clear_entries(true, "all").unwrap();
        assert_eq!(cleared_unpinned, 1);
        assert!(orphan_unpinned.is_empty());
        assert_eq!(db.query("all", "").unwrap().len(), 2);

        // 全部清空（含星标）
        let (cleared_all, orphan_all) = db.clear_entries(false, "all").unwrap();
        assert_eq!(cleared_all, 2);
        assert_eq!(orphan_all, vec!["b.png".to_string()]);
        assert!(db.query("all", "").unwrap().is_empty());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn quota_eviction_returns_evicted_image_paths_and_latest_entry_exposes_image() {
        let dir = std::env::temp_dir().join("deckpane_clip_evict_img_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let db = ClipboardDb::open(&dir.join("clip.db")).unwrap();

        for i in 0..30 {
            let evicted = db
                .insert_entry(
                    &format!("img-{i}"),
                    "image",
                    "图片 100×100",
                    Some(&format!("img-{i}.png")),
                    false,
                )
                .unwrap();
            assert!(evicted.is_empty());
        }

        // 第 31 张图片写入时应淘汰最旧的 img-0.png
        let evicted = db
            .insert_entry("img-30", "image", "图片 100×100", Some("img-30.png"), false)
            .unwrap();
        assert_eq!(evicted, vec!["img-0.png".to_string()]);

        let latest = db.latest_entry().unwrap();
        assert_eq!(
            latest,
            Some((
                "image".to_string(),
                "图片 100×100".to_string(),
                Some("img-30.png".to_string()),
            ))
        );

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn set_limits_trims_overflow_and_returns_orphan_images() {
        let dir = std::env::temp_dir().join("deckpane_clip_set_limits_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let mut db = ClipboardDb::open(&dir.join("clip.db")).unwrap();

        for i in 0..8 {
            db.insert_entry(
                &format!("img-{i}"),
                "image",
                "图片 100×100",
                Some(&format!("img-{i}.png")),
                false,
            )
            .unwrap();
        }

        for i in 0..14 {
            db.insert_entry(
                &format!("txt-{i}"),
                "text",
                &format!("文本 {i}"),
                None,
                false,
            )
            .unwrap();
        }

        // 将图片配额下调至 5、文本配额下调至 10，应淘汰 3 张图片 + 4 条文本
        let (deleted, orphans) = db.set_limits(Some(10), Some(5)).unwrap();
        assert_eq!(deleted, 7);
        assert_eq!(orphans.len(), 3);
        assert!(orphans.contains(&"img-0.png".to_string()));
        assert!(orphans.contains(&"img-1.png".to_string()));
        assert!(orphans.contains(&"img-2.png".to_string()));

        assert_eq!(db.query("image", "").unwrap().len(), 5);
        assert_eq!(db.query("text", "").unwrap().len(), 10);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn persists_limits_across_reopen_without_truncating_history_to_defaults() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "deckpane_clip_persist_limits_{}_{}",
            std::process::id(),
            nanos
        ));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("clip.db");

        {
            let mut db = ClipboardDb::open(&db_path).unwrap();
            assert_eq!(
                db.limits(),
                (DEFAULT_MAX_TEXT_ENTRIES, DEFAULT_MAX_IMAGE_ENTRIES)
            );
            db.set_limits(Some(500), Some(80)).unwrap();
            assert_eq!(db.limits(), (500, 80));
        }

        let reopened = ClipboardDb::open(&db_path).unwrap();
        assert_eq!(reopened.limits(), (500, 80));

        // 连续写入 220 条非置顶文本，重启后必须保留全部 220 条而不按默认 200 条误删
        for i in 0..220 {
            reopened
                .insert_entry(&format!("p-{i}"), "text", &format!("内容-{i}"), None, false)
                .unwrap();
        }
        assert_eq!(reopened.query("text", "").unwrap().len(), 220);

        drop(reopened);
        std::fs::remove_dir_all(&dir).ok();
    }
}
