// 独立 Markdown 随笔存储与 SQLite FTS5 全文检索
use rusqlite::params;
use rusqlite::Connection;
use rusqlite::Row;
use serde::Deserialize;
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::path::PathBuf;

/// 随笔元数据摘要
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeta {
    pub id: String,
    pub title: String,
    pub tags: Vec<String>,
    pub preview: String,
    pub file_name: String,
}

/// 随笔完整内容详情
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteDetail {
    pub id: String,
    pub title: String,
    pub tags: Vec<String>,
    pub body: String,
}

/// 独立 Markdown 随笔与 FTS5 索引存储
pub struct NotesStore {
    notes_dir: PathBuf,
    conn: Connection,
}

impl NotesStore {
    /// 打开随笔目录与 SQLite FTS5 索引库并初始化表结构
    pub fn open(notes_dir: &Path, db_path: &Path) -> Result<Self, String> {
        fs::create_dir_all(notes_dir).map_err(|e| e.to_string())?;
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(id UNINDEXED, title, tags, body);
             CREATE TABLE IF NOT EXISTS notes_meta (id TEXT PRIMARY KEY, title TEXT, tags TEXT, preview TEXT, file_name TEXT);",
        )
        .map_err(|e| e.to_string())?;
        Ok(Self {
            notes_dir: notes_dir.to_path_buf(),
            conn,
        })
    }

    /// 将单条随笔写为独立 .md 文件并更新 FTS5 索引
    pub fn save_note(
        &self,
        id: &str,
        title: &str,
        tags: &[String],
        body: &str,
    ) -> Result<NoteMeta, String> {
        validate_note_id(id)?;
        let file_name = format!("{id}.md");
        let file_path = self.notes_dir.join(&file_name);
        let tags_joined = tags.join(", ");
        let md_content = format!("---\ntitle: {title}\ntags: [{tags_joined}]\n---\n\n{body}");
        fs::write(&file_path, md_content).map_err(|e| e.to_string())?;

        let preview: String = body.chars().take(120).collect();
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT OR REPLACE INTO notes_meta (id, title, tags, preview, file_name) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, title, tags_joined, preview, file_name],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM notes_fts WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO notes_fts (id, title, tags, body) VALUES (?1, ?2, ?3, ?4)",
            params![id, title, tags_joined, body],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;

        Ok(NoteMeta {
            id: id.to_string(),
            title: title.to_string(),
            tags: tags.to_vec(),
            preview,
            file_name,
        })
    }

    /// 列出已保存的全部随笔元数据
    pub fn list_notes(&self) -> Result<Vec<NoteMeta>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, title, tags, preview, file_name
                 FROM notes_meta
                 ORDER BY rowid DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], map_note_meta_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    /// 基于 SQLite FTS5 检索匹配的随笔元数据
    pub fn search(&self, query: &str) -> Result<Vec<NoteMeta>, String> {
        if query.trim().is_empty() {
            return self.list_notes();
        }
        let safe_query = quote_fts5_query(query);
        let mut stmt = self
            .conn
            .prepare(
                "SELECT m.id, m.title, m.tags, m.preview, m.file_name
                 FROM notes_fts f JOIN notes_meta m ON f.id = m.id
                 WHERE notes_fts MATCH ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![safe_query], map_note_meta_row)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    /// 读取单条随笔的完整 Markdown 内容与元数据
    pub fn read_note(&self, id: &str) -> Result<NoteDetail, String> {
        validate_note_id(id)?;
        let file_name = format!("{id}.md");
        let file_path = self.notes_dir.join(&file_name);
        let raw = fs::read_to_string(&file_path)
            .map_err(|e| format!("读取随笔文件失败 ({file_name}): {e}"))?;
        Ok(parse_note_markdown(id, &raw))
    }

    /// 删除指定随笔文件与 FTS5 索引记录
    pub fn delete_note(&self, id: &str) -> Result<bool, String> {
        validate_note_id(id)?;
        let file_name = format!("{id}.md");
        let file_path = self.notes_dir.join(&file_name);
        let existed_file = file_path.exists();
        if existed_file {
            fs::remove_file(&file_path).map_err(|e| format!("删除随笔文件失败: {e}"))?;
        }
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|e| e.to_string())?;
        let deleted_rows = tx
            .execute("DELETE FROM notes_meta WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM notes_fts WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(existed_file || deleted_rows > 0)
    }
}

/// 从独立 Markdown 文件内容中解析标题、标签与完整正文
fn parse_note_markdown(id: &str, raw: &str) -> NoteDetail {
    let mut title = id.to_string();
    let mut tags = Vec::new();
    let mut body = raw.to_string();

    let frontmatter_prefix = if raw.starts_with("---\r\n") {
        Some(5usize)
    } else if raw.starts_with("---\n") {
        Some(4usize)
    } else {
        None
    };

    if let Some(start_idx) = frontmatter_prefix {
        let rest = &raw[start_idx..];
        let mut cursor = 0usize;
        let mut closing_end: Option<usize> = None;

        for segment in rest.split_inclusive('\n') {
            let trimmed = segment.trim_end_matches(['\r', '\n']);
            cursor += segment.len();
            if trimmed == "---" {
                closing_end = Some(cursor);
                break;
            }
            if let Some(val) = trimmed.strip_prefix("title:") {
                title = val.trim().to_string();
            } else if let Some(val) = trimmed.strip_prefix("tags:") {
                let inner = val.trim().trim_start_matches('[').trim_end_matches(']');
                tags = inner
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
        }

        if let Some(end_idx) = closing_end {
            let after_fence = &rest[end_idx..];
            let stripped = after_fence
                .strip_prefix("\r\n")
                .or_else(|| after_fence.strip_prefix('\n'))
                .unwrap_or(after_fence);
            body = stripped.to_string();
        }
    }

    NoteDetail {
        id: id.to_string(),
        title,
        tags,
        body,
    }
}

/// 校验随笔 ID 是否合法，防止路径穿越写入目标目录之外
fn validate_note_id(id: &str) -> Result<(), String> {
    let valid = !id.is_empty()
        && !id.contains("..")
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if !valid {
        return Err("随笔 ID 非法：仅允许字母、数字、下划线和连字符".to_string());
    }
    Ok(())
}

/// 将用户查询词逐个用 FTS5 双引号转义为字面量检索词，避免特殊字符触发语法错误
fn quote_fts5_query(query: &str) -> String {
    query
        .split_whitespace()
        .map(|token| {
            let escaped = token.replace('"', "\"\"");
            format!("\"{escaped}\"")
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// 将 SQLite 查询行映射为 NoteMeta 结构体
fn map_note_meta_row(row: &Row<'_>) -> rusqlite::Result<NoteMeta> {
    let tags_raw: String = row.get(2)?;
    let tags = tags_raw
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    Ok(NoteMeta {
        id: row.get(0)?,
        title: row.get(1)?,
        tags,
        preview: row.get(3)?,
        file_name: row.get(4)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_individual_markdown_and_finds_via_fts() {
        let dir = std::env::temp_dir().join("deckpane_notes_fts_test");
        std::fs::remove_dir_all(&dir).ok();
        let store = NotesStore::open(&dir.join("notes"), &dir.join("idx.db")).unwrap();

        store
            .save_note(
                "n1",
                "API 联调纪要",
                &["开发".into()],
                "修复 WebSocket 心跳保活",
            )
            .unwrap();
        store
            .save_note("n2", "周会记录", &["会议".into()], "确认下周发布计划")
            .unwrap();

        let hits = store.search("WebSocket").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "n1");
        assert!(dir.join("notes").join("n1.md").exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn lists_all_saved_notes_and_updates_existing_note() {
        let dir = std::env::temp_dir().join("deckpane_notes_list_test");
        std::fs::remove_dir_all(&dir).ok();
        let store = NotesStore::open(&dir.join("notes"), &dir.join("idx.db")).unwrap();

        store
            .save_note(
                "n1",
                "第一条随笔",
                &["标签A".into(), "标签B".into()],
                "初始内容",
            )
            .unwrap();
        store
            .save_note("n2", "第二条随笔", &["工作".into()], "待办事项记录")
            .unwrap();
        store
            .save_note("n1", "第一条随笔-更新", &["标签A".into()], "更新后内容")
            .unwrap();

        let all = store.list_notes().unwrap();
        assert_eq!(all.len(), 2);
        let n1 = all.iter().find(|n| n.id == "n1").unwrap();
        assert_eq!(n1.title, "第一条随笔-更新");
        assert_eq!(n1.tags, vec!["标签A".to_string()]);
        assert_eq!(n1.file_name, "n1.md");

        let hits = store.search("更新后内容").unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "n1");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rejects_path_traversal_note_id() {
        let dir = std::env::temp_dir().join("deckpane_notes_traversal_test");
        std::fs::remove_dir_all(&dir).ok();
        let store = NotesStore::open(&dir.join("notes"), &dir.join("idx.db")).unwrap();

        assert!(store
            .save_note("../escape", "非法路径", &[], "内容")
            .is_err());
        assert!(store.save_note("", "空ID", &[], "内容").is_err());
        assert!(store.save_note("sub/note", "斜杠", &[], "内容").is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn handles_special_characters_in_fts_query() {
        let dir = std::env::temp_dir().join("deckpane_notes_fts_special_test");
        std::fs::remove_dir_all(&dir).ok();
        let store = NotesStore::open(&dir.join("notes"), &dir.join("idx.db")).unwrap();

        store
            .save_note(
                "cpp-1",
                "C++ 笔记",
                &["foo-bar".into()],
                "学习 C++ 与 foo-bar",
            )
            .unwrap();

        let cpp_hits = store.search("C++").unwrap();
        assert_eq!(cpp_hits.len(), 1);
        assert_eq!(cpp_hits[0].id, "cpp-1");

        let hyphen_hits = store.search("foo-bar").unwrap();
        assert_eq!(hyphen_hits.len(), 1);
        assert_eq!(hyphen_hits[0].id, "cpp-1");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn reads_full_note_body_beyond_120_chars_and_rejects_invalid_id() {
        let dir = std::env::temp_dir().join("deckpane_notes_read_full_test");
        std::fs::remove_dir_all(&dir).ok();
        let store = NotesStore::open(&dir.join("notes"), &dir.join("idx.db")).unwrap();

        let long_body = format!(
            "{}\n\n第二段正文内容：包含超过一百二十个字符的完整随笔详情，用于验证编辑前不会发生静默截断。",
            "A".repeat(150)
        );
        store
            .save_note(
                "long-1",
                "长篇随笔测试",
                &["长文".into(), "归档".into()],
                &long_body,
            )
            .unwrap();

        let detail = store.read_note("long-1").unwrap();
        assert_eq!(detail.id, "long-1");
        assert_eq!(detail.title, "长篇随笔测试");
        assert_eq!(detail.tags, vec!["长文".to_string(), "归档".to_string()]);
        assert_eq!(detail.body, long_body);
        assert!(detail.body.chars().count() > 120);

        assert!(store.read_note("../escape").is_err());
        assert!(store.read_note("missing-id").is_err());
        std::fs::remove_dir_all(&dir).ok();
    }
}
