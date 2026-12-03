// 邮箱账号与邮件缓存 SQLite 存储模块（复用 data.db 的 mail_accounts / mail_messages 表）
use rusqlite::params;
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use rusqlite::Row;
use serde::Serialize;
use std::fs;
use std::path::Path;

/// 邮箱账号落库结构（`username` 与本机未加密元数据同属非敏感字段）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailAccountRow {
    pub id: String,
    pub provider: String,
    pub label: String,
    pub email: String,
    pub username: String,
    pub imap_host: String,
    pub imap_port: u16,
    pub tls_mode: String,
    pub auth_type: String,
    pub webmail_url: String,
    pub color: String,
    pub enabled: bool,
    pub last_sync_at: Option<i64>,
    pub last_error: Option<String>,
    pub sort_order: i64,
}

/// 脱敏账号摘要：仅返回非敏感字段供前端展示，严禁携带任何凭据
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailAccountSummary {
    pub id: String,
    pub provider: String,
    pub label: String,
    pub email: String,
    pub username: String,
    pub imap_host: String,
    pub imap_port: u16,
    pub tls_mode: String,
    pub auth_type: String,
    pub webmail_url: String,
    pub color_hex: String,
    pub enabled: bool,
    pub unread_count: u32,
    pub last_sync_at: Option<i64>,
    pub last_error: Option<String>,
}

impl MailAccountRow {
    /// 附加未读计数后转换为脱敏摘要
    pub fn to_summary(&self, unread_count: u32) -> MailAccountSummary {
        MailAccountSummary {
            id: self.id.clone(),
            provider: self.provider.clone(),
            label: self.label.clone(),
            email: self.email.clone(),
            username: self.username.clone(),
            imap_host: self.imap_host.clone(),
            imap_port: self.imap_port,
            tls_mode: self.tls_mode.clone(),
            auth_type: self.auth_type.clone(),
            webmail_url: self.webmail_url.clone(),
            color_hex: self.color.clone(),
            enabled: self.enabled,
            unread_count,
            last_sync_at: self.last_sync_at,
            last_error: self.last_error.clone(),
        }
    }
}

/// 邮件列表头元数据（不含正文）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailMessageHeader {
    pub account_id: String,
    pub uid: u32,
    pub subject: String,
    pub sender: String,
    pub recipients: String,
    pub snippet: String,
    pub date_ts: i64,
    pub date_display: String,
    pub seen: bool,
}

/// 邮件详情（含懒加载正文缓存）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailMessageDetail {
    pub account_id: String,
    pub uid: u32,
    pub subject: String,
    pub sender: String,
    pub recipients: String,
    pub date_display: String,
    pub seen: bool,
    pub body_text: Option<String>,
    pub body_html: Option<String>,
}

/// 待写入缓存的邮件头元数据
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailMessageInput {
    pub uid: u32,
    pub message_id: Option<String>,
    pub subject: String,
    pub sender: String,
    pub recipients: String,
    pub snippet: String,
    pub date_ts: i64,
    pub date_display: String,
    pub seen: bool,
}

/// 邮箱总览快照（账号摘要 + 最新邮件头 + 未读聚合）
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MailOverviewSnapshot {
    pub accounts: Vec<MailAccountSummary>,
    pub messages: Vec<MailMessageHeader>,
    pub total_unread: u32,
}

/// 邮箱账号与邮件缓存 SQLite 管理器
pub struct MailDb {
    conn: Connection,
}

impl MailDb {
    /// 打开或初始化邮箱相关数据表（复用现有 data.db）
    pub fn open(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
        let conn = Connection::open(db_path).map_err(|err| err.to_string())?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS mail_accounts (
                id TEXT PRIMARY KEY,
                provider TEXT NOT NULL,
                label TEXT NOT NULL,
                email TEXT NOT NULL,
                username TEXT NOT NULL,
                imap_host TEXT NOT NULL,
                imap_port INTEGER NOT NULL,
                tls_mode TEXT NOT NULL,
                auth_type TEXT NOT NULL,
                webmail_url TEXT NOT NULL,
                color TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_sync_at INTEGER,
                last_error TEXT,
                sort_order INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS mail_messages (
                account_id TEXT NOT NULL,
                uid INTEGER NOT NULL,
                message_id TEXT,
                subject TEXT NOT NULL,
                sender TEXT NOT NULL,
                recipients TEXT NOT NULL,
                snippet TEXT NOT NULL,
                date_ts INTEGER NOT NULL,
                date_display TEXT NOT NULL,
                seen INTEGER NOT NULL DEFAULT 0,
                body_text TEXT,
                body_html TEXT,
                PRIMARY KEY (account_id, uid)
            );
            CREATE INDEX IF NOT EXISTS idx_mail_messages_account_date
            ON mail_messages (account_id, date_ts DESC, uid DESC);",
        )
        .map_err(|err| err.to_string())?;
        Ok(Self { conn })
    }

    /// 列出全部邮箱账号（按排序权重与创建顺序稳定排序）
    pub fn list_accounts(&self) -> Result<Vec<MailAccountRow>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, provider, label, email, username, imap_host, imap_port,
                        tls_mode, auth_type, webmail_url, color, enabled, last_sync_at,
                        last_error, sort_order
                 FROM mail_accounts
                 ORDER BY sort_order ASC, id ASC",
            )
            .map_err(|err| err.to_string())?;
        let rows = stmt
            .query_map([], map_account_row)
            .map_err(|err| err.to_string())?;
        rows.collect::<Result<Vec<MailAccountRow>, _>>()
            .map_err(|err| err.to_string())
    }

    /// 按 ID 读取单个邮箱账号
    pub fn get_account(&self, account_id: &str) -> Result<Option<MailAccountRow>, String> {
        self.conn
            .query_row(
                "SELECT id, provider, label, email, username, imap_host, imap_port,
                        tls_mode, auth_type, webmail_url, color, enabled, last_sync_at,
                        last_error, sort_order
                 FROM mail_accounts WHERE id = ?1",
                params![account_id],
                map_account_row,
            )
            .optional()
            .map_err(|err| err.to_string())
    }

    /// 新增或更新邮箱账号的非敏感元数据
    pub fn upsert_account(&self, row: &MailAccountRow) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO mail_accounts (
                    id, provider, label, email, username, imap_host, imap_port, tls_mode,
                    auth_type, webmail_url, color, enabled, last_sync_at, last_error, sort_order
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
                 ON CONFLICT(id) DO UPDATE SET
                    provider = excluded.provider,
                    label = excluded.label,
                    email = excluded.email,
                    username = excluded.username,
                    imap_host = excluded.imap_host,
                    imap_port = excluded.imap_port,
                    tls_mode = excluded.tls_mode,
                    auth_type = excluded.auth_type,
                    webmail_url = excluded.webmail_url,
                    color = excluded.color,
                    enabled = excluded.enabled,
                    sort_order = excluded.sort_order",
                params![
                    row.id,
                    row.provider,
                    row.label,
                    row.email,
                    row.username,
                    row.imap_host,
                    row.imap_port,
                    row.tls_mode,
                    row.auth_type,
                    row.webmail_url,
                    row.color,
                    if row.enabled { 1 } else { 0 },
                    row.last_sync_at,
                    row.last_error,
                    row.sort_order,
                ],
            )
            .map_err(|err| err.to_string())?;
        Ok(())
    }

    /// 删除邮箱账号及其全部邮件缓存
    pub fn delete_account(&self, account_id: &str) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|err| err.to_string())?;
        tx.execute(
            "DELETE FROM mail_messages WHERE account_id = ?1",
            params![account_id],
        )
        .map_err(|err| err.to_string())?;
        tx.execute(
            "DELETE FROM mail_accounts WHERE id = ?1",
            params![account_id],
        )
        .map_err(|err| err.to_string())?;
        tx.commit().map_err(|err| err.to_string())
    }

    /// 记录单账号同步结果（成功写入时间戳并清空错误，失败仅记录错误原因）
    pub fn record_sync_result(
        &self,
        account_id: &str,
        last_sync_at: Option<i64>,
        last_error: Option<&str>,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE mail_accounts
                 SET last_sync_at = COALESCE(?2, last_sync_at), last_error = ?3
                 WHERE id = ?1",
                params![account_id, last_sync_at, last_error],
            )
            .map_err(|err| err.to_string())?;
        Ok(())
    }

    /// 批量写入邮件头缓存并按每账号上限裁剪旧缓存（保留最新 `limit` 条）
    pub fn upsert_messages(
        &self,
        account_id: &str,
        messages: &[MailMessageInput],
        limit: usize,
    ) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|err| err.to_string())?;
        for message in messages {
            tx.execute(
                "INSERT INTO mail_messages (
                    account_id, uid, message_id, subject, sender, recipients, snippet,
                    date_ts, date_display, seen
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(account_id, uid) DO UPDATE SET
                    message_id = excluded.message_id,
                    subject = excluded.subject,
                    sender = excluded.sender,
                    recipients = excluded.recipients,
                    snippet = excluded.snippet,
                    date_ts = excluded.date_ts,
                    date_display = excluded.date_display,
                    seen = excluded.seen",
                params![
                    account_id,
                    message.uid,
                    message.message_id,
                    message.subject,
                    message.sender,
                    message.recipients,
                    message.snippet,
                    message.date_ts,
                    message.date_display,
                    if message.seen { 1 } else { 0 },
                ],
            )
            .map_err(|err| err.to_string())?;
        }

        // 仅保留该账号最新 limit 条缓存，避免 SQLite 无限膨胀
        tx.execute(
            "DELETE FROM mail_messages
             WHERE account_id = ?1 AND uid NOT IN (
                SELECT uid FROM mail_messages
                WHERE account_id = ?1
                ORDER BY date_ts DESC, uid DESC
                LIMIT ?2
             )",
            params![account_id, limit as i64],
        )
        .map_err(|err| err.to_string())?;
        tx.commit().map_err(|err| err.to_string())
    }

    /// 统计单账号未读邮件数
    pub fn count_unread(&self, account_id: &str) -> Result<u32, String> {
        let count: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM mail_messages WHERE account_id = ?1 AND seen = 0",
                params![account_id],
                |row| row.get(0),
            )
            .map_err(|err| err.to_string())?;
        Ok(count.max(0) as u32)
    }

    /// 汇总全部启用账号的未读计数与各自最近 `limit_per_account` 条邮件头
    pub fn query_overview(&self, limit_per_account: usize) -> Result<MailOverviewSnapshot, String> {
        let limit = limit_per_account.max(1) as i64;
        let mut snapshot = MailOverviewSnapshot::default();

        for account in self.list_accounts()? {
            if !account.enabled {
                continue;
            }
            let unread = self.count_unread(&account.id)?;
            snapshot.total_unread = snapshot.total_unread.saturating_add(unread);
            snapshot.accounts.push(account.to_summary(unread));

            let mut stmt = self
                .conn
                .prepare(
                    "SELECT account_id, uid, subject, sender, recipients, snippet,
                            date_ts, date_display, seen
                     FROM mail_messages
                     WHERE account_id = ?1
                     ORDER BY date_ts DESC, uid DESC
                     LIMIT ?2",
                )
                .map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map(params![account.id, limit], map_message_header)
                .map_err(|err| err.to_string())?;
            for header in rows {
                snapshot
                    .messages
                    .push(header.map_err(|err| err.to_string())?);
            }
        }

        snapshot.messages.sort_by(|left, right| {
            right
                .date_ts
                .cmp(&left.date_ts)
                .then_with(|| right.uid.cmp(&left.uid))
        });
        Ok(snapshot)
    }

    /// 更新单封邮件的已读状态
    pub fn update_seen(&self, account_id: &str, uid: u32, seen: bool) -> Result<(), String> {
        let changed = self
            .conn
            .execute(
                "UPDATE mail_messages SET seen = ?3 WHERE account_id = ?1 AND uid = ?2",
                params![account_id, uid, if seen { 1 } else { 0 }],
            )
            .map_err(|err| err.to_string())?;
        if changed == 0 {
            return Err("本地缓存中未找到该邮件".to_string());
        }
        Ok(())
    }

    /// 读取单封邮件详情（含已缓存的正文）
    pub fn read_detail(
        &self,
        account_id: &str,
        uid: u32,
    ) -> Result<Option<MailMessageDetail>, String> {
        self.conn
            .query_row(
                "SELECT account_id, uid, subject, sender, recipients, date_display, seen,
                        body_text, body_html
                 FROM mail_messages WHERE account_id = ?1 AND uid = ?2",
                params![account_id, uid],
                |row| {
                    Ok(MailMessageDetail {
                        account_id: row.get(0)?,
                        uid: row.get(1)?,
                        subject: row.get(2)?,
                        sender: row.get(3)?,
                        recipients: row.get(4)?,
                        date_display: row.get(5)?,
                        seen: row.get::<_, i32>(6)? != 0,
                        body_text: row.get(7)?,
                        body_html: row.get(8)?,
                    })
                },
            )
            .optional()
            .map_err(|err| err.to_string())
    }

    /// 写入邮件正文懒加载缓存
    pub fn save_body_cache(
        &self,
        account_id: &str,
        uid: u32,
        body_text: Option<&str>,
        body_html: Option<&str>,
    ) -> Result<(), String> {
        let changed = self
            .conn
            .execute(
                "UPDATE mail_messages SET body_text = ?3, body_html = ?4
                 WHERE account_id = ?1 AND uid = ?2",
                params![account_id, uid, body_text, body_html],
            )
            .map_err(|err| err.to_string())?;
        if changed == 0 {
            return Err("本地缓存中未找到该邮件，无法写入正文缓存".to_string());
        }
        Ok(())
    }
}

/// 将查询行映射为邮箱账号记录
fn map_account_row(row: &Row<'_>) -> rusqlite::Result<MailAccountRow> {
    Ok(MailAccountRow {
        id: row.get(0)?,
        provider: row.get(1)?,
        label: row.get(2)?,
        email: row.get(3)?,
        username: row.get(4)?,
        imap_host: row.get(5)?,
        imap_port: row.get(6)?,
        tls_mode: row.get(7)?,
        auth_type: row.get(8)?,
        webmail_url: row.get(9)?,
        color: row.get(10)?,
        enabled: row.get::<_, i32>(11)? != 0,
        last_sync_at: row.get(12)?,
        last_error: row.get(13)?,
        sort_order: row.get(14)?,
    })
}

/// 将查询行映射为邮件头元数据
fn map_message_header(row: &Row<'_>) -> rusqlite::Result<MailMessageHeader> {
    Ok(MailMessageHeader {
        account_id: row.get(0)?,
        uid: row.get(1)?,
        subject: row.get(2)?,
        sender: row.get(3)?,
        recipients: row.get(4)?,
        snippet: row.get(5)?,
        date_ts: row.get(6)?,
        date_display: row.get(7)?,
        seen: row.get::<_, i32>(8)? != 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// 创建独立临时目录中的邮箱数据库（避免测试互相干扰）
    fn temp_db(name: &str) -> (PathBuf, MailDb) {
        let dir = std::env::temp_dir().join(format!("tooldock_mail_db_{name}"));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let db = MailDb::open(&dir.join("data.db")).unwrap();
        (dir, db)
    }

    /// 构造测试账号
    fn account(id: &str, provider: &str, enabled: bool) -> MailAccountRow {
        MailAccountRow {
            id: id.to_string(),
            provider: provider.to_string(),
            label: format!("{provider}-别名"),
            email: format!("{id}@example.com"),
            username: format!("{id}@example.com"),
            imap_host: "imap.example.com".to_string(),
            imap_port: 993,
            tls_mode: "ssl".to_string(),
            auth_type: "password".to_string(),
            webmail_url: "https://mail.example.com".to_string(),
            color: "#2563eb".to_string(),
            enabled,
            last_sync_at: None,
            last_error: None,
            sort_order: 0,
        }
    }

    /// 构造测试邮件头
    fn message(uid: u32, date_ts: i64, seen: bool) -> MailMessageInput {
        MailMessageInput {
            uid,
            message_id: Some(format!("<{uid}@example.com>")),
            subject: format!("主题 {uid}"),
            sender: "测试 <test@example.com>".to_string(),
            recipients: "me@example.com".to_string(),
            snippet: format!("摘要 {uid}"),
            date_ts,
            date_display: "2026-12-02 16:45".to_string(),
            seen,
        }
    }

    #[test]
    fn isolates_accounts_and_aggregates_unread_counts() {
        let (dir, db) = temp_db("aggregate");
        db.upsert_account(&account("acc-a", "qq", true)).unwrap();
        db.upsert_account(&account("acc-b", "163", true)).unwrap();
        db.upsert_account(&account("acc-off", "gmail", false))
            .unwrap();

        db.upsert_messages(
            "acc-a",
            &[message(1, 1_000, false), message(2, 2_000, true)],
            25,
        )
        .unwrap();
        db.upsert_messages(
            "acc-b",
            &[message(11, 1_500, false), message(12, 1_600, false)],
            25,
        )
        .unwrap();
        // 关闭的账号不参与聚合，但其缓存仍然独立存在
        db.upsert_messages("acc-off", &[message(21, 1_700, false)], 25)
            .unwrap();

        let overview = db.query_overview(25).unwrap();
        assert_eq!(overview.accounts.len(), 2);
        assert_eq!(overview.total_unread, 3);

        let acc_a = overview
            .accounts
            .iter()
            .find(|item| item.id == "acc-a")
            .unwrap();
        let acc_b = overview
            .accounts
            .iter()
            .find(|item| item.id == "acc-b")
            .unwrap();
        assert_eq!(acc_a.unread_count, 1);
        assert_eq!(acc_b.unread_count, 2);
        assert_eq!(acc_a.color_hex, "#2563eb");
        // 混排快照按时间倒序
        let date_order: Vec<i64> = overview.messages.iter().map(|m| m.date_ts).collect();
        assert_eq!(date_order, vec![2_000, 1_600, 1_500, 1_000]);
        assert_eq!(db.count_unread("acc-off").unwrap(), 1);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn trims_old_cache_per_account_limit() {
        let (dir, db) = temp_db("trim");
        db.upsert_account(&account("acc-a", "qq", true)).unwrap();

        let batch: Vec<MailMessageInput> = (1..=30)
            .map(|uid| message(uid, uid as i64, false))
            .collect();
        db.upsert_messages("acc-a", &batch, 10).unwrap();

        let overview = db.query_overview(50).unwrap();
        assert_eq!(overview.messages.len(), 10);
        // 仅保留最新 10 条（UID 21..30）
        let mut uids: Vec<u32> = overview.messages.iter().map(|m| m.uid).collect();
        uids.sort_unstable();
        assert_eq!(uids, (21..=30).collect::<Vec<u32>>());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn updates_seen_state_and_keeps_cached_body_when_resyncing() {
        let (dir, db) = temp_db("seen");
        db.upsert_account(&account("acc-a", "qq", true)).unwrap();
        db.upsert_messages("acc-a", &[message(5, 5_000, false)], 25)
            .unwrap();
        assert_eq!(db.count_unread("acc-a").unwrap(), 1);

        db.save_body_cache("acc-a", 5, Some("纯文本正文"), Some("<p>HTML 正文</p>"))
            .unwrap();
        let detail = db.read_detail("acc-a", 5).unwrap().unwrap();
        assert_eq!(detail.body_text.as_deref(), Some("纯文本正文"));
        assert_eq!(detail.body_html.as_deref(), Some("<p>HTML 正文</p>"));
        assert!(!detail.seen);

        db.update_seen("acc-a", 5, true).unwrap();
        assert_eq!(db.count_unread("acc-a").unwrap(), 0);
        assert!(db.read_detail("acc-a", 5).unwrap().unwrap().seen);

        // 再次同步头部不得清空已缓存的正文
        db.upsert_messages("acc-a", &[message(5, 5_000, true)], 25)
            .unwrap();
        let detail = db.read_detail("acc-a", 5).unwrap().unwrap();
        assert_eq!(detail.body_text.as_deref(), Some("纯文本正文"));

        assert!(db.update_seen("acc-a", 999, true).is_err());
        assert!(db.save_body_cache("acc-a", 999, Some("x"), None).is_err());
        assert!(db.read_detail("acc-a", 999).unwrap().is_none());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn records_sync_error_and_clears_it_after_success() {
        let (dir, db) = temp_db("sync-state");
        db.upsert_account(&account("acc-a", "qq", true)).unwrap();

        db.record_sync_result("acc-a", None, Some("IMAP 登录失败: invalid credentials"))
            .unwrap();
        let row = db.get_account("acc-a").unwrap().unwrap();
        assert_eq!(
            row.last_error.as_deref(),
            Some("IMAP 登录失败: invalid credentials")
        );
        assert!(row.last_sync_at.is_none());

        db.record_sync_result("acc-a", Some(1_766_000_000), None)
            .unwrap();
        let row = db.get_account("acc-a").unwrap().unwrap();
        assert!(row.last_error.is_none());
        assert_eq!(row.last_sync_at, Some(1_766_000_000));

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn deleting_account_removes_its_cached_messages() {
        let (dir, db) = temp_db("delete");
        db.upsert_account(&account("acc-a", "qq", true)).unwrap();
        db.upsert_account(&account("acc-b", "163", true)).unwrap();
        db.upsert_messages("acc-a", &[message(1, 100, false)], 25)
            .unwrap();
        db.upsert_messages("acc-b", &[message(2, 200, false)], 25)
            .unwrap();

        db.delete_account("acc-a").unwrap();

        assert!(db.get_account("acc-a").unwrap().is_none());
        assert!(db.read_detail("acc-a", 1).unwrap().is_none());
        assert_eq!(db.count_unread("acc-a").unwrap(), 0);
        // 其它账号缓存不受影响
        assert_eq!(db.count_unread("acc-b").unwrap(), 1);

        std::fs::remove_dir_all(&dir).ok();
    }
}
