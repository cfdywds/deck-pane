//! AI 服务商、会话与消息的 SQLite 持久化存储（`ai_` 前缀表，严禁存放密钥明文）

use crate::ai::types::AiMessage;
use crate::ai::types::AiModelInfo;
use crate::ai::types::AiProviderConfig;
use crate::ai::types::AiProviderKind;
use crate::ai::types::AiSession;
use rusqlite::params;
use rusqlite::types::Type;
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use rusqlite::Row;
use rusqlite::TransactionBehavior;
use std::fs;
use std::path::PathBuf;
use std::time::Duration;

/// 建表与索引 SQL（所有业务表统一使用 `ai_` 前缀，且 `ai_providers` 严禁包含 `api_key` 列）
const INIT_SCHEMA_SQL: &str = "
CREATE TABLE IF NOT EXISTS ai_providers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    base_url TEXT NOT NULL,
    model TEXT NOT NULL,
    context_window INTEGER NOT NULL,
    proxy_url TEXT,
    models_cache_json TEXT NOT NULL DEFAULT '[]',
    models_fetched_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    summary TEXT,
    summary_upto_seq INTEGER NOT NULL DEFAULT 0,
    ephemeral INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_sessions_ephemeral_updated
ON ai_sessions (ephemeral, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    tool_calls_json TEXT,
    tool_call_id TEXT,
    token_est INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    attachments_json TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_messages_session_seq
ON ai_messages (session_id, seq ASC);
";

/// AI SQLite 存储访问器（每次操作按需打开连接并启用 WAL 与外键约束）
pub struct AiStore {
    /// SQLite 数据库文件路径
    db_path: PathBuf,
}

impl AiStore {
    /// 基于给定数据库文件路径创建存储访问器
    pub fn new(db_path: PathBuf) -> Self {
        Self { db_path }
    }

    /// 打开数据库连接，配置 `busy_timeout(5s)`、`WAL` 与外键约束，并确保表结构就绪
    pub fn open_conn(&self) -> Result<Connection, String> {
        if let Some(parent) = self.db_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|e| format!("创建 AI 数据库目录失败：{e}"))?;
            }
        }
        let conn =
            Connection::open(&self.db_path).map_err(|e| format!("打开 AI 数据库失败：{e}"))?;
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(|e| format!("设置 SQLite busy_timeout 失败：{e}"))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA foreign_keys = ON;",
        )
        .map_err(|e| format!("配置 SQLite PRAGMA 失败：{e}"))?;
        Self::init_schema(&conn)?;
        Ok(conn)
    }

    /// 初始化 `ai_providers`、`ai_sessions`、`ai_messages` 表与索引，并兼容老库缺失列迁移
    pub fn init_schema(conn: &Connection) -> Result<(), String> {
        conn.execute_batch(INIT_SCHEMA_SQL)
            .map_err(|e| format!("初始化 AI 数据库表结构失败：{e}"))?;
        ensure_message_attachments_column(conn)
    }

    /// 查询全部服务商配置（按创建时间升序）
    pub fn list_providers(&self) -> Result<Vec<AiProviderConfig>, String> {
        let conn = self.open_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, kind, base_url, model, context_window, proxy_url,
                        models_cache_json, models_fetched_at, created_at, updated_at
                 FROM ai_providers
                 ORDER BY created_at ASC, id ASC",
            )
            .map_err(|e| format!("准备查询服务商列表失败：{e}"))?;
        let rows = stmt
            .query_map([], map_provider_row)
            .map_err(|e| format!("查询服务商列表失败：{e}"))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| format!("读取服务商记录失败：{e}"))
    }

    /// 按 ID 查询单个服务商配置
    pub fn get_provider(&self, id: &str) -> Result<Option<AiProviderConfig>, String> {
        let conn = self.open_conn()?;
        conn.query_row(
            "SELECT id, name, kind, base_url, model, context_window, proxy_url,
                    models_cache_json, models_fetched_at, created_at, updated_at
             FROM ai_providers
             WHERE id = ?1",
            params![id],
            map_provider_row,
        )
        .optional()
        .map_err(|e| format!("查询服务商详情失败：{e}"))
    }

    /// 新增或更新服务商配置（主键冲突时保留既有 `created_at`，且绝不保存密钥）
    pub fn upsert_provider(&self, config: &AiProviderConfig) -> Result<(), String> {
        let conn = self.open_conn()?;
        let context_window = i64::try_from(config.context_window)
            .map_err(|_| "context_window 超出 SQLite 整数范围".to_string())?;
        let models_json = serde_json::to_string(&config.models_cache)
            .map_err(|e| format!("序列化模型缓存失败：{e}"))?;
        conn.execute(
            "INSERT INTO ai_providers (
                id, name, kind, base_url, model, context_window, proxy_url,
                models_cache_json, models_fetched_at, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                kind = excluded.kind,
                base_url = excluded.base_url,
                model = excluded.model,
                context_window = excluded.context_window,
                proxy_url = excluded.proxy_url,
                models_cache_json = excluded.models_cache_json,
                models_fetched_at = excluded.models_fetched_at,
                updated_at = excluded.updated_at",
            params![
                config.id,
                config.name,
                provider_kind_to_str(config.kind),
                config.base_url,
                config.model,
                context_window,
                config.proxy_url,
                models_json,
                config.models_fetched_at,
                config.created_at,
                config.updated_at,
            ],
        )
        .map_err(|e| format!("写入服务商配置失败：{e}"))?;
        Ok(())
    }

    /// 删除指定服务商配置（存在并删除返回 `true`）
    pub fn delete_provider(&self, id: &str) -> Result<bool, String> {
        let conn = self.open_conn()?;
        let changed = conn
            .execute("DELETE FROM ai_providers WHERE id = ?1", params![id])
            .map_err(|e| format!("删除服务商配置失败：{e}"))?;
        Ok(changed > 0)
    }

    /// 更新指定服务商的模型列表缓存与拉取时间戳
    pub fn update_provider_models_cache(
        &self,
        id: &str,
        models: &[AiModelInfo],
        fetched_at: i64,
    ) -> Result<bool, String> {
        let conn = self.open_conn()?;
        let models_json =
            serde_json::to_string(models).map_err(|e| format!("序列化模型缓存失败：{e}"))?;
        let changed = conn
            .execute(
                "UPDATE ai_providers
                 SET models_cache_json = ?1, models_fetched_at = ?2
                 WHERE id = ?3",
                params![models_json, fetched_at, id],
            )
            .map_err(|e| format!("更新服务商模型缓存失败：{e}"))?;
        Ok(changed > 0)
    }

    /// 查询会话列表（按 `updated_at DESC` 排序，可选择是否包含临时会话）
    pub fn list_sessions(&self, include_ephemeral: bool) -> Result<Vec<AiSession>, String> {
        let conn = self.open_conn()?;
        let sql = if include_ephemeral {
            "SELECT id, title, summary, summary_upto_seq, ephemeral, created_at, updated_at
             FROM ai_sessions
             ORDER BY updated_at DESC, created_at DESC, id DESC"
        } else {
            "SELECT id, title, summary, summary_upto_seq, ephemeral, created_at, updated_at
             FROM ai_sessions
             WHERE ephemeral = 0
             ORDER BY updated_at DESC, created_at DESC, id DESC"
        };
        let mut stmt = conn
            .prepare(sql)
            .map_err(|e| format!("准备查询会话列表失败：{e}"))?;
        let rows = stmt
            .query_map([], map_session_row)
            .map_err(|e| format!("查询会话列表失败：{e}"))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| format!("读取会话记录失败：{e}"))
    }

    /// 按 ID 查询单个会话元数据
    pub fn get_session(&self, id: &str) -> Result<Option<AiSession>, String> {
        let conn = self.open_conn()?;
        conn.query_row(
            "SELECT id, title, summary, summary_upto_seq, ephemeral, created_at, updated_at
             FROM ai_sessions
             WHERE id = ?1",
            params![id],
            map_session_row,
        )
        .optional()
        .map_err(|e| format!("查询会话详情失败：{e}"))
    }

    /// 创建新会话记录并返回完整元数据
    pub fn create_session(
        &self,
        id: &str,
        title: &str,
        ephemeral: bool,
        now_ms: i64,
    ) -> Result<AiSession, String> {
        let conn = self.open_conn()?;
        let ephemeral_flag: i64 = if ephemeral { 1 } else { 0 };
        conn.execute(
            "INSERT INTO ai_sessions (
                id, title, summary, summary_upto_seq, ephemeral, created_at, updated_at
             ) VALUES (?1, ?2, NULL, 0, ?3, ?4, ?4)",
            params![id, title, ephemeral_flag, now_ms],
        )
        .map_err(|e| format!("创建会话失败：{e}"))?;
        Ok(AiSession {
            id: id.to_string(),
            title: title.to_string(),
            summary: None,
            summary_upto_seq: 0,
            ephemeral,
            created_at: now_ms,
            updated_at: now_ms,
        })
    }

    /// 更新会话标题并刷新更新时间
    pub fn update_session_title(&self, id: &str, title: &str, now_ms: i64) -> Result<bool, String> {
        let conn = self.open_conn()?;
        let changed = conn
            .execute(
                "UPDATE ai_sessions SET title = ?1, updated_at = ?2 WHERE id = ?3",
                params![title, now_ms, id],
            )
            .map_err(|e| format!("更新会话标题失败：{e}"))?;
        Ok(changed > 0)
    }

    /// 更新会话历史摘要与覆盖序号，并刷新更新时间
    pub fn update_session_summary(
        &self,
        id: &str,
        summary: &str,
        summary_upto_seq: i64,
        now_ms: i64,
    ) -> Result<bool, String> {
        let conn = self.open_conn()?;
        let changed = conn
            .execute(
                "UPDATE ai_sessions
                 SET summary = ?1, summary_upto_seq = ?2, updated_at = ?3
                 WHERE id = ?4",
                params![summary, summary_upto_seq, now_ms, id],
            )
            .map_err(|e| format!("更新会话摘要失败：{e}"))?;
        Ok(changed > 0)
    }

    /// 将临时会话晋升为正式会话（幂等：目标会话存在即置 `ephemeral = 0` 并返回 `true`）
    pub fn promote_session_from_ephemeral(&self, id: &str, now_ms: i64) -> Result<bool, String> {
        let conn = self.open_conn()?;
        let changed = conn
            .execute(
                "UPDATE ai_sessions SET ephemeral = 0, updated_at = ?1 WHERE id = ?2",
                params![now_ms, id],
            )
            .map_err(|e| format!("晋升临时会话失败：{e}"))?;
        Ok(changed > 0)
    }

    /// 删除指定会话及其级联消息
    pub fn delete_session(&self, id: &str) -> Result<bool, String> {
        let conn = self.open_conn()?;
        let changed = conn
            .execute("DELETE FROM ai_sessions WHERE id = ?1", params![id])
            .map_err(|e| format!("删除会话失败：{e}"))?;
        Ok(changed > 0)
    }

    /// 清理超出最近 `keep_latest` 条的临时会话（仅删除 `ephemeral = 1`，绝不影响正式会话）
    pub fn clear_ephemeral_sessions(&self, keep_latest: usize) -> Result<usize, String> {
        let conn = self.open_conn()?;
        let keep = i64::try_from(keep_latest).unwrap_or(i64::MAX);
        let changed = conn
            .execute(
                "DELETE FROM ai_sessions
                 WHERE ephemeral = 1
                   AND id NOT IN (
                       SELECT id FROM ai_sessions
                       WHERE ephemeral = 1
                       ORDER BY updated_at DESC, created_at DESC, id DESC
                       LIMIT ?1
                   )",
                params![keep],
            )
            .map_err(|e| format!("清理临时会话失败：{e}"))?;
        Ok(changed)
    }

    /// 清空全部会话及级联消息（保留 `ai_providers` 服务商配置）
    pub fn clear_all_sessions(&self) -> Result<usize, String> {
        let conn = self.open_conn()?;
        let changed = conn
            .execute("DELETE FROM ai_sessions", [])
            .map_err(|e| format!("清空全部会话失败：{e}"))?;
        Ok(changed)
    }

    /// 在事务内为指定会话追加一条消息（默认无图片附件，兼容既有调用）
    #[allow(clippy::too_many_arguments)]
    pub fn append_message(
        &self,
        id: &str,
        session_id: &str,
        role: &str,
        content: &str,
        tool_calls_json: Option<&str>,
        tool_call_id: Option<&str>,
        token_est: usize,
        created_at: i64,
    ) -> Result<AiMessage, String> {
        self.append_message_with_attachments(
            id,
            session_id,
            role,
            content,
            tool_calls_json,
            tool_call_id,
            None,
            token_est,
            created_at,
        )
    }

    /// 在事务内为指定会话追加一条可携带图片附件 JSON 的消息（自动分配 `MAX(seq) + 1` 并刷新会话 `updated_at`）
    #[allow(clippy::too_many_arguments)]
    pub fn append_message_with_attachments(
        &self,
        id: &str,
        session_id: &str,
        role: &str,
        content: &str,
        tool_calls_json: Option<&str>,
        tool_call_id: Option<&str>,
        attachments_json: Option<&str>,
        token_est: usize,
        created_at: i64,
    ) -> Result<AiMessage, String> {
        let mut conn = self.open_conn()?;
        let token_est_i64 =
            i64::try_from(token_est).map_err(|_| "token_est 超出 SQLite 整数范围".to_string())?;
        // 使用 Immediate 事务提前获取写锁，保证并发追加时 seq 单调递增不冲突
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("开启追加消息事务失败：{e}"))?;
        let next_seq: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(seq), 0) + 1 FROM ai_messages WHERE session_id = ?1",
                params![session_id],
                |row| row.get(0),
            )
            .map_err(|e| format!("计算消息序号失败：{e}"))?;
        tx.execute(
            "INSERT INTO ai_messages (
                id, session_id, seq, role, content, tool_calls_json,
                tool_call_id, token_est, created_at, attachments_json
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id,
                session_id,
                next_seq,
                role,
                content,
                tool_calls_json,
                tool_call_id,
                token_est_i64,
                created_at,
                attachments_json,
            ],
        )
        .map_err(|e| format!("写入会话消息失败：{e}"))?;
        tx.execute(
            "UPDATE ai_sessions SET updated_at = ?1 WHERE id = ?2",
            params![created_at, session_id],
        )
        .map_err(|e| format!("刷新会话更新时间失败：{e}"))?;
        tx.commit()
            .map_err(|e| format!("提交追加消息事务失败：{e}"))?;
        Ok(AiMessage {
            id: id.to_string(),
            session_id: session_id.to_string(),
            seq: next_seq,
            role: role.to_string(),
            content: content.to_string(),
            tool_calls_json: tool_calls_json.map(str::to_string),
            tool_call_id: tool_call_id.map(str::to_string),
            token_est,
            created_at,
            attachments_json: attachments_json.map(str::to_string),
        })
    }

    /// 按序号升序查询指定会话的全部消息
    pub fn list_messages(&self, session_id: &str) -> Result<Vec<AiMessage>, String> {
        let conn = self.open_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, session_id, seq, role, content, tool_calls_json,
                        tool_call_id, token_est, created_at, attachments_json
                 FROM ai_messages
                 WHERE session_id = ?1
                 ORDER BY seq ASC",
            )
            .map_err(|e| format!("准备查询会话消息失败：{e}"))?;
        let rows = stmt
            .query_map(params![session_id], map_message_row)
            .map_err(|e| format!("查询会话消息失败：{e}"))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| format!("读取会话消息记录失败：{e}"))
    }
}

/// 兼容老库：检查 `ai_messages` 表是否包含 `attachments_json` 列，缺失则自动补齐
fn ensure_message_attachments_column(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(ai_messages)")
        .map_err(|e| format!("检查 ai_messages 表结构失败：{e}"))?;
    let columns: Vec<String> = stmt
        .query_map([], |row| row.get(1))
        .map_err(|e| format!("读取 ai_messages 列信息失败：{e}"))?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| format!("解析 ai_messages 列信息失败：{e}"))?;
    drop(stmt);
    if !columns
        .iter()
        .any(|col| col.eq_ignore_ascii_case("attachments_json"))
    {
        conn.execute_batch("ALTER TABLE ai_messages ADD COLUMN attachments_json TEXT")
            .map_err(|e| format!("迁移 ai_messages.attachments_json 列失败：{e}"))?;
    }
    Ok(())
}

/// 服务商协议枚举转数据库字符串
fn provider_kind_to_str(kind: AiProviderKind) -> &'static str {
    match kind {
        AiProviderKind::OpenAiCompatible => "openai-compatible",
        AiProviderKind::Anthropic => "anthropic",
        AiProviderKind::Gemini => "gemini",
        AiProviderKind::Ollama => "ollama",
    }
}

/// 数据库字符串解析为服务商协议枚举
fn provider_kind_from_str(raw: &str, col: usize) -> rusqlite::Result<AiProviderKind> {
    match raw {
        "openai-compatible" => Ok(AiProviderKind::OpenAiCompatible),
        "anthropic" => Ok(AiProviderKind::Anthropic),
        "gemini" => Ok(AiProviderKind::Gemini),
        "ollama" => Ok(AiProviderKind::Ollama),
        other => Err(rusqlite::Error::FromSqlConversionFailure(
            col,
            Type::Text,
            format!("未知的 AI 服务商协议类型：{other}").into(),
        )),
    }
}

/// 安全将 SQLite 整数列转为 `usize`
fn i64_to_usize(value: i64, col: usize) -> rusqlite::Result<usize> {
    usize::try_from(value)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(col, Type::Integer, Box::new(e)))
}

/// 将查询行映射为 `AiProviderConfig`
fn map_provider_row(row: &Row<'_>) -> rusqlite::Result<AiProviderConfig> {
    let kind_raw: String = row.get(2)?;
    let kind = provider_kind_from_str(&kind_raw, 2)?;
    let context_window_raw: i64 = row.get(5)?;
    let context_window = i64_to_usize(context_window_raw, 5)?;
    let models_cache_raw: String = row.get(7)?;
    let models_cache: Vec<AiModelInfo> = serde_json::from_str(&models_cache_raw)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(7, Type::Text, Box::new(e)))?;
    Ok(AiProviderConfig {
        id: row.get(0)?,
        name: row.get(1)?,
        kind,
        base_url: row.get(3)?,
        model: row.get(4)?,
        context_window,
        proxy_url: row.get(6)?,
        models_cache,
        models_fetched_at: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

/// 将查询行映射为 `AiSession`
fn map_session_row(row: &Row<'_>) -> rusqlite::Result<AiSession> {
    let ephemeral_raw: i64 = row.get(4)?;
    Ok(AiSession {
        id: row.get(0)?,
        title: row.get(1)?,
        summary: row.get(2)?,
        summary_upto_seq: row.get(3)?,
        ephemeral: ephemeral_raw != 0,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

/// 将查询行映射为 `AiMessage`
fn map_message_row(row: &Row<'_>) -> rusqlite::Result<AiMessage> {
    let token_est_raw: i64 = row.get(7)?;
    let token_est = i64_to_usize(token_est_raw, 7)?;
    Ok(AiMessage {
        id: row.get(0)?,
        session_id: row.get(1)?,
        seq: row.get(2)?,
        role: row.get(3)?,
        content: row.get(4)?,
        tool_calls_json: row.get(5)?,
        tool_call_id: row.get(6)?,
        token_est,
        created_at: row.get(8)?,
        attachments_json: row.get(9)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;
    use std::sync::atomic::Ordering;
    use std::time::SystemTime;
    use std::time::UNIX_EPOCH;

    /// 测试用唯一临时目录序号
    static TEST_DIR_COUNTER: AtomicU64 = AtomicU64::new(0);

    /// 测试结束后自动清理临时目录的 RAII 守卫
    struct TempDbDir {
        path: PathBuf,
    }

    impl TempDbDir {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let seq = TEST_DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
            let pid = std::process::id();
            let path =
                std::env::temp_dir().join(format!("deck-pane-ai-{label}-{pid}-{nanos}-{seq}"));
            fs::create_dir_all(&path).unwrap();
            Self { path }
        }

        fn store(&self) -> AiStore {
            AiStore::new(self.path.join("ai.db"))
        }
    }

    impl Drop for TempDbDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn sample_provider(id: &str, name: &str, now_ms: i64) -> AiProviderConfig {
        AiProviderConfig {
            id: id.to_string(),
            name: name.to_string(),
            kind: AiProviderKind::OpenAiCompatible,
            base_url: "https://example.com/v1".to_string(),
            model: "demo-model".to_string(),
            context_window: 32000,
            proxy_url: Some("http://127.0.0.1:7890".to_string()),
            models_cache: Vec::new(),
            models_fetched_at: None,
            created_at: now_ms,
            updated_at: now_ms,
        }
    }

    #[test]
    fn provider_crud_and_models_cache_work_without_api_key_column() {
        let temp = TempDbDir::new("provider");
        let store = temp.store();

        // 校验 ai_providers 表严禁包含 api_key 列
        let conn = store.open_conn().unwrap();
        let mut stmt = conn.prepare("PRAGMA table_info(ai_providers)").unwrap();
        let columns: Vec<String> = stmt
            .query_map([], |row| row.get(1))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert!(!columns.iter().any(|c| c.eq_ignore_ascii_case("api_key")));
        drop(stmt);
        drop(conn);

        let p1 = sample_provider("p1", "服务商一", 1000);
        store.upsert_provider(&p1).unwrap();
        assert_eq!(store.get_provider("p1").unwrap(), Some(p1.clone()));
        assert_eq!(store.list_providers().unwrap().len(), 1);

        // 更新配置时保留原 created_at
        let mut p1_updated = p1.clone();
        p1_updated.name = "服务商一-已改".to_string();
        p1_updated.kind = AiProviderKind::Anthropic;
        p1_updated.created_at = 9999;
        p1_updated.updated_at = 2000;
        store.upsert_provider(&p1_updated).unwrap();
        let fetched = store.get_provider("p1").unwrap().unwrap();
        assert_eq!(fetched.name, "服务商一-已改");
        assert_eq!(fetched.kind, AiProviderKind::Anthropic);
        assert_eq!(fetched.created_at, 1000);
        assert_eq!(fetched.updated_at, 2000);

        // 更新模型缓存
        let models = vec![AiModelInfo {
            id: "claude-sonnet".to_string(),
            label: Some("Claude Sonnet".to_string()),
            context_window: Some(200000),
            is_chat: true,
        }];
        assert!(store
            .update_provider_models_cache("p1", &models, 3000)
            .unwrap());
        assert!(!store
            .update_provider_models_cache("missing", &models, 3000)
            .unwrap());
        let cached = store.get_provider("p1").unwrap().unwrap();
        assert_eq!(cached.models_cache, models);
        assert_eq!(cached.models_fetched_at, Some(3000));

        assert!(store.delete_provider("p1").unwrap());
        assert!(!store.delete_provider("p1").unwrap());
        assert!(store.get_provider("p1").unwrap().is_none());
    }

    #[test]
    fn session_messages_increment_seq_and_promote_from_ephemeral() {
        let temp = TempDbDir::new("session");
        let store = temp.store();

        let created = store.create_session("s1", "临时会话", true, 1000).unwrap();
        assert!(created.ephemeral);
        assert!(store.list_sessions(false).unwrap().is_empty());
        assert_eq!(store.list_sessions(true).unwrap().len(), 1);

        let m1 = store
            .append_message("m1", "s1", "user", "你好", None, None, 10, 1100)
            .unwrap();
        let m2 = store
            .append_message(
                "m2",
                "s1",
                "assistant",
                "正在查询",
                Some("[{\"id\":\"c1\"}]"),
                None,
                15,
                1200,
            )
            .unwrap();
        let m3 = store
            .append_message(
                "m3",
                "s1",
                "tool",
                "{\"ok\":true}",
                None,
                Some("c1"),
                8,
                1300,
            )
            .unwrap();
        assert_eq!((m1.seq, m2.seq, m3.seq), (1, 2, 3));

        // 追加消息后会话 updated_at 已同步刷新
        let session = store.get_session("s1").unwrap().unwrap();
        assert_eq!(session.updated_at, 1300);

        let messages = store.list_messages("s1").unwrap();
        assert_eq!(messages, vec![m1, m2, m3]);

        // 更新标题与摘要
        assert!(store.update_session_title("s1", "正式标题", 1400).unwrap());
        assert!(store
            .update_session_summary("s1", "已完成问候", 2, 1500)
            .unwrap());

        // 晋升为正式会话后出现在非临时列表中
        assert!(store.promote_session_from_ephemeral("s1", 1600).unwrap());
        let formal = store.list_sessions(false).unwrap();
        assert_eq!(formal.len(), 1);
        assert!(!formal[0].ephemeral);
        assert_eq!(formal[0].title, "正式标题");
        assert_eq!(formal[0].summary.as_deref(), Some("已完成问候"));
        assert_eq!(formal[0].summary_upto_seq, 2);
        assert_eq!(formal[0].updated_at, 1600);
    }

    #[test]
    fn clear_ephemeral_sessions_keeps_latest_and_preserves_formal() {
        let temp = TempDbDir::new("clear-ephemeral");
        let store = temp.store();

        store.create_session("f1", "正式会话", false, 100).unwrap();
        store.create_session("e1", "临时1", true, 200).unwrap();
        store.create_session("e2", "临时2", true, 300).unwrap();
        store.create_session("e3", "临时3", true, 400).unwrap();
        store.create_session("e4", "临时4", true, 500).unwrap();
        store
            .append_message("me1", "e1", "user", "将被级联删除", None, None, 5, 210)
            .unwrap();

        let deleted = store.clear_ephemeral_sessions(2).unwrap();
        assert_eq!(deleted, 2);

        let remaining_ids: Vec<String> = store
            .list_sessions(true)
            .unwrap()
            .into_iter()
            .map(|s| s.id)
            .collect();
        assert_eq!(remaining_ids, vec!["e4", "e3", "f1"]);
        assert!(store.list_messages("e1").unwrap().is_empty());
    }

    #[test]
    fn clear_all_sessions_removes_messages_and_preserves_providers() {
        let temp = TempDbDir::new("clear-all");
        let store = temp.store();

        store
            .upsert_provider(&sample_provider("p1", "保留的服务商", 1000))
            .unwrap();
        store.create_session("s1", "正式", false, 1100).unwrap();
        store.create_session("s2", "临时", true, 1200).unwrap();
        store
            .append_message("m1", "s1", "user", "hello", None, None, 4, 1150)
            .unwrap();
        store
            .append_message("m2", "s2", "user", "temp", None, None, 4, 1250)
            .unwrap();

        let deleted = store.clear_all_sessions().unwrap();
        assert_eq!(deleted, 2);
        assert!(store.list_sessions(true).unwrap().is_empty());
        assert!(store.list_messages("s1").unwrap().is_empty());
        assert!(store.list_messages("s2").unwrap().is_empty());
        assert_eq!(store.list_providers().unwrap().len(), 1);
    }

    #[test]
    fn legacy_messages_table_migrates_attachments_json_column() {
        let temp = TempDbDir::new("legacy-attachments");
        let db_path = temp.path.join("ai.db");
        // 模拟不包含 attachments_json 列的老表结构与既有数据
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE ai_sessions (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    summary TEXT,
                    summary_upto_seq INTEGER NOT NULL DEFAULT 0,
                    ephemeral INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE ai_messages (
                    id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL REFERENCES ai_sessions(id) ON DELETE CASCADE,
                    seq INTEGER NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    tool_calls_json TEXT,
                    tool_call_id TEXT,
                    token_est INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL
                );
                INSERT INTO ai_sessions VALUES ('s1', '旧会话', NULL, 0, 0, 100, 100);
                INSERT INTO ai_messages VALUES ('m1', 's1', 1, 'user', '旧消息', NULL, NULL, 3, 110);",
            )
            .unwrap();
        }

        let store = AiStore::new(db_path);
        let att_json = r#"[{"mimeType":"image/png","dataBase64":"AAAA","name":"a.png"}]"#;
        let saved = store
            .append_message_with_attachments(
                "m2",
                "s1",
                "user",
                "带图消息",
                None,
                None,
                Some(att_json),
                1005,
                120,
            )
            .unwrap();
        assert_eq!(saved.seq, 2);
        assert_eq!(saved.attachments_json.as_deref(), Some(att_json));

        let messages = store.list_messages("s1").unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].content, "旧消息");
        assert_eq!(messages[0].attachments_json, None);
        assert_eq!(messages[1].attachments_json.as_deref(), Some(att_json));
    }
}
