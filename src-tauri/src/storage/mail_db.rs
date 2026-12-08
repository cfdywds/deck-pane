// 邮箱账号与邮件缓存 SQLite 存储模块（复用 data.db 的 mail_accounts / mail_messages 表）
use rusqlite::params;
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use rusqlite::Row;
use serde::Deserialize;
use serde::Serialize;
use std::fs;
use std::path::Path;

/// 邮箱账号落库结构（`username` 与本机未加密元数据同属非敏感字段）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailAccountRow {
    pub id: String,
    pub provider: String,
    /// 账号协议形态：`imap`（默认，含 QQ/163/Gmail/标准企业邮）或 `exchange`（通用 EWS over HTTPS）
    pub protocol: String,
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
    pub protocol: String,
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
            protocol: self.protocol.clone(),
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

/// 归一化邮箱文件夹名称（当前仅开放 `inbox` 与 `sent`，其余统一回退 `inbox`）
pub fn normalize_mail_folder(raw: Option<&str>) -> &'static str {
    if raw.is_some_and(|value| value.trim().eq_ignore_ascii_case("sent")) {
        "sent"
    } else {
        "inbox"
    }
}

/// 邮件列表头元数据（不含正文）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailMessageHeader {
    pub account_id: String,
    pub folder: String,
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
    /// Exchange EWS 等非数字主键协议的远端 ItemId（IMAP 留空）
    pub remote_id: String,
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

/// 发件与地址簿通道设置（与账号一对一；独立成表，避免改动既有账号查询的列序）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailChannelSettings {
    pub account_id: String,
    /// SMTP 主机（留空表示该账号暂不支持发件）
    pub smtp_host: String,
    /// SMTP 端口：465 隐式 TLS，587 / 25 STARTTLS
    pub smtp_port: u16,
    /// 加密方式：`ssl` / `starttls`
    pub smtp_tls_mode: String,
    /// 认证方式：`plain` / `ntlm`
    pub smtp_auth: String,
    /// SMTP 登录名（支持 `域\账号` 与 UPN），留空回退账号用户名
    pub smtp_login: String,
    /// LDAP 主机（留空表示不启用地址簿同步）
    pub ldap_host: String,
    /// LDAP 端口（389 明文）
    pub ldap_port: u16,
    /// LDAP 搜索基准 DN
    pub ldap_base_dn: String,
    /// LDAP 绑定名（支持 `域\账号` 与 UPN）
    pub ldap_bind_name: String,
    /// 上次通讯录同步时间
    pub ldap_last_sync_at: Option<i64>,
    /// 上次通讯录同步错误
    pub ldap_last_error: Option<String>,
}

/// 本地草稿（只存本机，不写服务器草稿箱）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailDraft {
    pub id: String,
    pub account_id: String,
    pub to_addrs: Vec<String>,
    pub cc_addrs: Vec<String>,
    pub bcc_addrs: Vec<String>,
    pub subject: String,
    pub body_html: String,
    pub body_text: String,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 通讯录条目（`source` 为 `ldap` / `history` / `manual`）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactRow {
    pub id: String,
    pub account_id: String,
    pub email: String,
    pub display_name: String,
    pub department: String,
    pub title: String,
    pub phone: String,
    pub mobile: String,
    pub office: String,
    pub source: String,
    /// AD 的 `uSNChanged`，用于增量同步
    pub usn: Option<i64>,
    /// 历史联系人使用频次
    pub hit_count: i64,
    pub updated_at: i64,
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
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             CREATE TABLE IF NOT EXISTS mail_accounts (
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
                folder TEXT NOT NULL DEFAULT 'inbox',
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
                PRIMARY KEY (account_id, folder, uid)
            );
            CREATE TABLE IF NOT EXISTS mail_channel_settings (
                account_id TEXT PRIMARY KEY,
                smtp_host TEXT NOT NULL DEFAULT '',
                smtp_port INTEGER NOT NULL DEFAULT 0,
                smtp_tls_mode TEXT NOT NULL DEFAULT 'starttls',
                smtp_auth TEXT NOT NULL DEFAULT 'plain',
                smtp_login TEXT NOT NULL DEFAULT '',
                ldap_host TEXT NOT NULL DEFAULT '',
                ldap_port INTEGER NOT NULL DEFAULT 389,
                ldap_base_dn TEXT NOT NULL DEFAULT '',
                ldap_bind_name TEXT NOT NULL DEFAULT '',
                ldap_last_sync_at INTEGER,
                ldap_last_error TEXT
            );
            CREATE TABLE IF NOT EXISTS mail_drafts (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL,
                to_addrs TEXT NOT NULL DEFAULT '[]',
                cc_addrs TEXT NOT NULL DEFAULT '[]',
                bcc_addrs TEXT NOT NULL DEFAULT '[]',
                subject TEXT NOT NULL DEFAULT '',
                body_html TEXT NOT NULL DEFAULT '',
                body_text TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_mail_drafts_account
            ON mail_drafts (account_id, updated_at DESC);
            CREATE TABLE IF NOT EXISTS contacts (
                id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL,
                email TEXT NOT NULL,
                display_name TEXT NOT NULL DEFAULT '',
                department TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL DEFAULT '',
                phone TEXT NOT NULL DEFAULT '',
                mobile TEXT NOT NULL DEFAULT '',
                office TEXT NOT NULL DEFAULT '',
                source TEXT NOT NULL DEFAULT 'ldap',
                usn INTEGER,
                hit_count INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                UNIQUE (account_id, email)
            );
            CREATE INDEX IF NOT EXISTS idx_contacts_account
            ON contacts (account_id, source);",
        )
        .map_err(|err| err.to_string())?;
        // 兼容旧版 data.db 幂等迁移（避免已建库的用户升级后查询缺列）
        ensure_column(
            &conn,
            "mail_accounts",
            "protocol",
            "TEXT NOT NULL DEFAULT 'imap'",
        )?;
        ensure_column(
            &conn,
            "mail_messages",
            "remote_id",
            "TEXT NOT NULL DEFAULT ''",
        )?;
        migrate_mail_messages_folder(&conn)?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_mail_messages_account_date
             ON mail_messages (account_id, folder, date_ts DESC, uid DESC)",
            [],
        )
        .map_err(|err| err.to_string())?;
        Ok(Self { conn })
    }

    /// 列出全部邮箱账号（按排序权重与创建顺序稳定排序）
    pub fn list_accounts(&self) -> Result<Vec<MailAccountRow>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, provider, protocol, label, email, username, imap_host, imap_port,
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
                "SELECT id, provider, protocol, label, email, username, imap_host, imap_port,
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
        let protocol = if row.protocol.trim().is_empty() {
            "imap"
        } else {
            row.protocol.trim()
        };
        self.conn
            .execute(
                "INSERT INTO mail_accounts (
                    id, provider, protocol, label, email, username, imap_host, imap_port,
                    tls_mode, auth_type, webmail_url, color, enabled, last_sync_at,
                    last_error, sort_order
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
                 ON CONFLICT(id) DO UPDATE SET
                    provider = excluded.provider,
                    protocol = excluded.protocol,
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
                    protocol,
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
            "DELETE FROM mail_channel_settings WHERE account_id = ?1",
            params![account_id],
        )
        .map_err(|err| err.to_string())?;
        tx.execute(
            "DELETE FROM mail_drafts WHERE account_id = ?1",
            params![account_id],
        )
        .map_err(|err| err.to_string())?;
        tx.execute(
            "DELETE FROM contacts WHERE account_id = ?1",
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

    /// 批量写入指定文件夹的邮件头缓存并按每账号+文件夹上限裁剪旧缓存（保留最新 `limit` 条）
    pub fn upsert_messages_in_folder(
        &self,
        account_id: &str,
        folder: &str,
        messages: &[MailMessageInput],
        limit: usize,
    ) -> Result<(), String> {
        let folder = normalize_mail_folder(Some(folder));
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|err| err.to_string())?;
        for message in messages {
            // 若「已发送」从服务端拉回，自动替换本卡片此前写入的同封邮件本地即时占位记录
            // 1. 优先按归一化 Message-ID 精确匹配（去除 <> 差异，兼容 SMTP/IMAP 与部分服务端）；
            // 2. Exchange CreateItem 会改写服务端 InternetMessageId，退化按同主题 + 10 分钟窗口 + 收件人邮箱交集匹配。
            if folder == "sent" {
                if let Some(matched) = find_matching_local_sent_row(&tx, account_id, message)? {
                    tx.execute(
                        "DELETE FROM mail_messages
                         WHERE account_id = ?1 AND folder = 'sent' AND uid = ?2",
                        params![account_id, matched.uid],
                    )
                    .map_err(|err| err.to_string())?;
                    tx.execute(
                        "INSERT INTO mail_messages (
                            account_id, folder, uid, remote_id, message_id, subject, sender, recipients,
                            snippet, date_ts, date_display, seen, body_text, body_html
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                         ON CONFLICT(account_id, folder, uid) DO UPDATE SET
                            remote_id = excluded.remote_id,
                            message_id = excluded.message_id,
                            subject = excluded.subject,
                            sender = excluded.sender,
                            recipients = excluded.recipients,
                            snippet = excluded.snippet,
                            date_ts = excluded.date_ts,
                            date_display = excluded.date_display,
                            seen = excluded.seen,
                            body_text = COALESCE(mail_messages.body_text, excluded.body_text),
                            body_html = COALESCE(mail_messages.body_html, excluded.body_html)",
                        params![
                            account_id,
                            folder,
                            message.uid,
                            message.remote_id,
                            message.message_id,
                            message.subject,
                            message.sender,
                            message.recipients,
                            message.snippet,
                            message.date_ts,
                            message.date_display,
                            if message.seen { 1 } else { 0 },
                            matched.body_text,
                            matched.body_html,
                        ],
                    )
                    .map_err(|err| err.to_string())?;
                    continue;
                }
            }

            tx.execute(
                "INSERT INTO mail_messages (
                    account_id, folder, uid, remote_id, message_id, subject, sender, recipients,
                    snippet, date_ts, date_display, seen
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT(account_id, folder, uid) DO UPDATE SET
                    remote_id = excluded.remote_id,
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
                    folder,
                    message.uid,
                    message.remote_id,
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

        // 仅保留该账号当前文件夹最新 limit 条缓存，避免 SQLite 无限膨胀
        tx.execute(
            "DELETE FROM mail_messages
             WHERE account_id = ?1 AND folder = ?2 AND uid NOT IN (
                SELECT uid FROM mail_messages
                WHERE account_id = ?1 AND folder = ?2
                ORDER BY date_ts DESC, uid DESC
                LIMIT ?3
             )",
            params![account_id, folder, limit as i64],
        )
        .map_err(|err| err.to_string())?;
        tx.commit().map_err(|err| err.to_string())
    }

    /// 批量写入收件箱邮件头缓存并裁剪旧缓存
    pub fn upsert_messages(
        &self,
        account_id: &str,
        messages: &[MailMessageInput],
        limit: usize,
    ) -> Result<(), String> {
        self.upsert_messages_in_folder(account_id, "inbox", messages, limit)
    }

    /// 发信成功后立即将邮件写入本地「已发送」缓存（附正文，后续拉取服务端时按 Message-ID 去重替换）
    pub fn insert_local_sent_message(
        &self,
        account_id: &str,
        message: &MailMessageInput,
        body_text: Option<&str>,
        body_html: Option<&str>,
        limit: usize,
    ) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|err| err.to_string())?;
        tx.execute(
            "INSERT INTO mail_messages (
                account_id, folder, uid, remote_id, message_id, subject, sender, recipients,
                snippet, date_ts, date_display, seen, body_text, body_html
             ) VALUES (?1, 'sent', ?2, '__local_sent__', ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1, ?10, ?11)
             ON CONFLICT(account_id, folder, uid) DO UPDATE SET
                message_id = excluded.message_id,
                subject = excluded.subject,
                sender = excluded.sender,
                recipients = excluded.recipients,
                snippet = excluded.snippet,
                date_ts = excluded.date_ts,
                date_display = excluded.date_display,
                seen = 1,
                body_text = COALESCE(excluded.body_text, mail_messages.body_text),
                body_html = COALESCE(excluded.body_html, mail_messages.body_html)",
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
                body_text,
                body_html,
            ],
        )
        .map_err(|err| err.to_string())?;
        tx.execute(
            "DELETE FROM mail_messages
             WHERE account_id = ?1 AND folder = 'sent' AND uid NOT IN (
                SELECT uid FROM mail_messages
                WHERE account_id = ?1 AND folder = 'sent'
                ORDER BY date_ts DESC, uid DESC
                LIMIT ?2
             )",
            params![account_id, limit as i64],
        )
        .map_err(|err| err.to_string())?;
        tx.commit().map_err(|err| err.to_string())
    }

    /// 统计单账号收件箱未读邮件数
    pub fn count_unread(&self, account_id: &str) -> Result<u32, String> {
        let count: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM mail_messages WHERE account_id = ?1 AND folder = 'inbox' AND seen = 0",
                params![account_id],
                |row| row.get(0),
            )
            .map_err(|err| err.to_string())?;
        Ok(count.max(0) as u32)
    }

    /// 汇总全部启用账号的收件箱未读计数，并返回指定文件夹的最新邮件头
    pub fn query_overview_in_folder(
        &self,
        limit_per_account: usize,
        folder: &str,
    ) -> Result<MailOverviewSnapshot, String> {
        let folder = normalize_mail_folder(Some(folder));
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
                    "SELECT account_id, folder, uid, subject, sender, recipients, snippet,
                            date_ts, date_display, seen
                     FROM mail_messages
                     WHERE account_id = ?1 AND folder = ?2
                     ORDER BY date_ts DESC, uid DESC
                     LIMIT ?3",
                )
                .map_err(|err| err.to_string())?;
            let rows = stmt
                .query_map(params![account.id, folder, limit], map_message_header)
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

    /// 汇总全部启用账号的收件箱未读计数与最近邮件头
    pub fn query_overview(&self, limit_per_account: usize) -> Result<MailOverviewSnapshot, String> {
        self.query_overview_in_folder(limit_per_account, "inbox")
    }

    /// 更新指定文件夹单封邮件的已读状态
    pub fn update_seen_in_folder(
        &self,
        account_id: &str,
        folder: &str,
        uid: u32,
        seen: bool,
    ) -> Result<(), String> {
        let folder = normalize_mail_folder(Some(folder));
        let changed = self
            .conn
            .execute(
                "UPDATE mail_messages SET seen = ?4 WHERE account_id = ?1 AND folder = ?2 AND uid = ?3",
                params![account_id, folder, uid, if seen { 1 } else { 0 }],
            )
            .map_err(|err| err.to_string())?;
        if changed == 0 {
            return Err("本地缓存中未找到该邮件".to_string());
        }
        Ok(())
    }

    /// 更新收件箱单封邮件的已读状态
    pub fn update_seen(&self, account_id: &str, uid: u32, seen: bool) -> Result<(), String> {
        self.update_seen_in_folder(account_id, "inbox", uid, seen)
    }

    /// 读取指定文件夹单封邮件详情（含已缓存的正文）
    pub fn read_detail_in_folder(
        &self,
        account_id: &str,
        folder: &str,
        uid: u32,
    ) -> Result<Option<MailMessageDetail>, String> {
        let folder = normalize_mail_folder(Some(folder));
        self.conn
            .query_row(
                "SELECT account_id, uid, subject, sender, recipients, date_display, seen,
                        body_text, body_html
                 FROM mail_messages WHERE account_id = ?1 AND folder = ?2 AND uid = ?3",
                params![account_id, folder, uid],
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

    /// 读取收件箱单封邮件详情
    pub fn read_detail(
        &self,
        account_id: &str,
        uid: u32,
    ) -> Result<Option<MailMessageDetail>, String> {
        self.read_detail_in_folder(account_id, "inbox", uid)
    }

    /// 读取指定文件夹单封邮件关联的远端字符串主键（Exchange EWS ItemId 等；本地即时写入占位标记自动忽略）
    pub fn read_remote_id_in_folder(
        &self,
        account_id: &str,
        folder: &str,
        uid: u32,
    ) -> Result<Option<String>, String> {
        let folder = normalize_mail_folder(Some(folder));
        let value: Option<String> = self
            .conn
            .query_row(
                "SELECT remote_id FROM mail_messages WHERE account_id = ?1 AND folder = ?2 AND uid = ?3",
                params![account_id, folder, uid],
                |row| row.get(0),
            )
            .optional()
            .map_err(|err| err.to_string())?;
        Ok(value.filter(|item| {
            let trimmed = item.trim();
            !trimmed.is_empty() && trimmed != "__local_sent__"
        }))
    }

    /// 读取收件箱单封邮件的远端字符串主键
    pub fn read_remote_id(&self, account_id: &str, uid: u32) -> Result<Option<String>, String> {
        self.read_remote_id_in_folder(account_id, "inbox", uid)
    }

    /// 写入指定文件夹邮件正文懒加载缓存
    pub fn save_body_cache_in_folder(
        &self,
        account_id: &str,
        folder: &str,
        uid: u32,
        body_text: Option<&str>,
        body_html: Option<&str>,
    ) -> Result<(), String> {
        let folder = normalize_mail_folder(Some(folder));
        let changed = self
            .conn
            .execute(
                "UPDATE mail_messages SET body_text = ?4, body_html = ?5
                 WHERE account_id = ?1 AND folder = ?2 AND uid = ?3",
                params![account_id, folder, uid, body_text, body_html],
            )
            .map_err(|err| err.to_string())?;
        if changed == 0 {
            return Err("本地缓存中未找到该邮件，无法写入正文缓存".to_string());
        }
        Ok(())
    }

    /// 写入收件箱邮件正文懒加载缓存
    pub fn save_body_cache(
        &self,
        account_id: &str,
        uid: u32,
        body_text: Option<&str>,
        body_html: Option<&str>,
    ) -> Result<(), String> {
        self.save_body_cache_in_folder(account_id, "inbox", uid, body_text, body_html)
    }

    /* ---------------- 发件 / 地址簿通道设置 ---------------- */

    /// 读取账号的发件与地址簿通道设置
    pub fn get_channel_settings(
        &self,
        account_id: &str,
    ) -> Result<Option<MailChannelSettings>, String> {
        self.conn
            .query_row(
                "SELECT account_id, smtp_host, smtp_port, smtp_tls_mode, smtp_auth, smtp_login,
                        ldap_host, ldap_port, ldap_base_dn, ldap_bind_name,
                        ldap_last_sync_at, ldap_last_error
                 FROM mail_channel_settings WHERE account_id = ?1",
                params![account_id],
                map_channel_settings,
            )
            .optional()
            .map_err(|err| err.to_string())
    }

    /// 写入（或更新）账号的发件与地址簿通道设置
    pub fn save_channel_settings(&self, settings: &MailChannelSettings) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO mail_channel_settings (
                    account_id, smtp_host, smtp_port, smtp_tls_mode, smtp_auth, smtp_login,
                    ldap_host, ldap_port, ldap_base_dn, ldap_bind_name,
                    ldap_last_sync_at, ldap_last_error
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT(account_id) DO UPDATE SET
                    smtp_host = excluded.smtp_host,
                    smtp_port = excluded.smtp_port,
                    smtp_tls_mode = excluded.smtp_tls_mode,
                    smtp_auth = excluded.smtp_auth,
                    smtp_login = excluded.smtp_login,
                    ldap_host = excluded.ldap_host,
                    ldap_port = excluded.ldap_port,
                    ldap_base_dn = excluded.ldap_base_dn,
                    ldap_bind_name = excluded.ldap_bind_name,
                    ldap_last_sync_at = excluded.ldap_last_sync_at,
                    ldap_last_error = excluded.ldap_last_error",
                params![
                    settings.account_id,
                    settings.smtp_host,
                    settings.smtp_port,
                    settings.smtp_tls_mode,
                    settings.smtp_auth,
                    settings.smtp_login,
                    settings.ldap_host,
                    settings.ldap_port,
                    settings.ldap_base_dn,
                    settings.ldap_bind_name,
                    settings.ldap_last_sync_at,
                    settings.ldap_last_error,
                ],
            )
            .map_err(|err| err.to_string())?;
        Ok(())
    }

    /// 记录通讯录同步结果（成功写入时间并清空错误，失败只记录原因）
    pub fn record_ldap_sync(
        &self,
        account_id: &str,
        synced_at: Option<i64>,
        error: Option<&str>,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE mail_channel_settings
                 SET ldap_last_sync_at = COALESCE(?2, ldap_last_sync_at), ldap_last_error = ?3
                 WHERE account_id = ?1",
                params![account_id, synced_at, error],
            )
            .map_err(|err| err.to_string())?;
        Ok(())
    }

    /* ---------------- 本地草稿 ---------------- */

    /// 新增或更新草稿
    pub fn upsert_draft(&self, draft: &MailDraft) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO mail_drafts (
                    id, account_id, to_addrs, cc_addrs, bcc_addrs, subject,
                    body_html, body_text, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(id) DO UPDATE SET
                    account_id = excluded.account_id,
                    to_addrs = excluded.to_addrs,
                    cc_addrs = excluded.cc_addrs,
                    bcc_addrs = excluded.bcc_addrs,
                    subject = excluded.subject,
                    body_html = excluded.body_html,
                    body_text = excluded.body_text,
                    updated_at = excluded.updated_at",
                params![
                    draft.id,
                    draft.account_id,
                    encode_addrs(&draft.to_addrs),
                    encode_addrs(&draft.cc_addrs),
                    encode_addrs(&draft.bcc_addrs),
                    draft.subject,
                    draft.body_html,
                    draft.body_text,
                    draft.created_at,
                    draft.updated_at,
                ],
            )
            .map_err(|err| err.to_string())?;
        Ok(())
    }

    /// 列出草稿（可按账号过滤），按更新时间倒序
    pub fn list_drafts(&self, account_id: Option<&str>) -> Result<Vec<MailDraft>, String> {
        let mut drafts = Vec::new();
        match account_id {
            Some(id) => {
                let mut stmt = self
                    .conn
                    .prepare(
                        "SELECT id, account_id, to_addrs, cc_addrs, bcc_addrs, subject,
                                body_html, body_text, created_at, updated_at
                         FROM mail_drafts WHERE account_id = ?1 ORDER BY updated_at DESC",
                    )
                    .map_err(|err| err.to_string())?;
                let rows = stmt
                    .query_map(params![id], map_draft_row)
                    .map_err(|err| err.to_string())?;
                for row in rows {
                    drafts.push(row.map_err(|err| err.to_string())?);
                }
            }
            None => {
                let mut stmt = self
                    .conn
                    .prepare(
                        "SELECT id, account_id, to_addrs, cc_addrs, bcc_addrs, subject,
                                body_html, body_text, created_at, updated_at
                         FROM mail_drafts ORDER BY updated_at DESC",
                    )
                    .map_err(|err| err.to_string())?;
                let rows = stmt
                    .query_map([], map_draft_row)
                    .map_err(|err| err.to_string())?;
                for row in rows {
                    drafts.push(row.map_err(|err| err.to_string())?);
                }
            }
        }
        Ok(drafts)
    }

    /// 读取单份草稿
    pub fn get_draft(&self, id: &str) -> Result<Option<MailDraft>, String> {
        self.conn
            .query_row(
                "SELECT id, account_id, to_addrs, cc_addrs, bcc_addrs, subject,
                        body_html, body_text, created_at, updated_at
                 FROM mail_drafts WHERE id = ?1",
                params![id],
                map_draft_row,
            )
            .optional()
            .map_err(|err| err.to_string())
    }

    /// 删除草稿，返回是否命中
    pub fn delete_draft(&self, id: &str) -> Result<bool, String> {
        let changed = self
            .conn
            .execute("DELETE FROM mail_drafts WHERE id = ?1", params![id])
            .map_err(|err| err.to_string())?;
        Ok(changed > 0)
    }

    /* ---------------- 通讯录 ---------------- */

    /// 按来源全量替换某账号的联系人（例如 `ldap` 或 `ews`，不触及历史联系人）
    pub fn replace_contacts_by_source(
        &self,
        account_id: &str,
        source: &str,
        contacts: &[ContactRow],
    ) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|err| err.to_string())?;
        tx.execute(
            "DELETE FROM contacts WHERE account_id = ?1 AND source = ?2",
            params![account_id, source],
        )
        .map_err(|err| err.to_string())?;
        for contact in contacts {
            write_contact(&tx, contact)?;
        }
        tx.commit().map_err(|err| err.to_string())
    }

    /// 批量增量写入联系人（LDAP 增量或 Exchange GAL 解析缓存均可复用）
    pub fn upsert_contacts(&self, contacts: &[ContactRow]) -> Result<(), String> {
        let tx = self
            .conn
            .unchecked_transaction()
            .map_err(|err| err.to_string())?;
        for contact in contacts {
            write_contact(&tx, contact)?;
        }
        tx.commit().map_err(|err| err.to_string())
    }

    /// 全量替换某账号的 LDAP 联系人
    pub fn replace_ldap_contacts(
        &self,
        account_id: &str,
        contacts: &[ContactRow],
    ) -> Result<(), String> {
        self.replace_contacts_by_source(account_id, "ldap", contacts)
    }

    /// 增量写入 LDAP 联系人（按 uSNChanged 覆盖旧值）
    pub fn upsert_ldap_contacts(&self, contacts: &[ContactRow]) -> Result<(), String> {
        self.upsert_contacts(contacts)
    }

    /// 列出某账号全部联系人（按显示名排序）
    pub fn list_contacts(&self, account_id: &str) -> Result<Vec<ContactRow>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, account_id, email, display_name, department, title, phone,
                        mobile, office, source, usn, hit_count, updated_at
                 FROM contacts WHERE account_id = ?1 ORDER BY display_name ASC, email ASC",
            )
            .map_err(|err| err.to_string())?;
        let rows = stmt
            .query_map(params![account_id], map_contact_row)
            .map_err(|err| err.to_string())?;
        rows.collect::<Result<Vec<ContactRow>, _>>()
            .map_err(|err| err.to_string())
    }

    /// 该账号已同步的最大 uSNChanged（无记录时为空）
    pub fn max_contact_usn(&self, account_id: &str) -> Result<Option<i64>, String> {
        self.conn
            .query_row(
                "SELECT MAX(usn) FROM contacts WHERE account_id = ?1 AND source = 'ldap'",
                params![account_id],
                |row| row.get::<_, Option<i64>>(0),
            )
            .map_err(|err| err.to_string())
    }

    /// 统计某账号联系人数量
    pub fn count_contacts(&self, account_id: &str) -> Result<u32, String> {
        let count: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM contacts WHERE account_id = ?1",
                params![account_id],
                |row| row.get(0),
            )
            .map_err(|err| err.to_string())?;
        Ok(count.max(0) as u32)
    }

    /// 记录最近联系人（收发后累加频次，保留已有显示名）
    pub fn touch_contact(
        &self,
        account_id: &str,
        email: &str,
        display_name: &str,
        now: i64,
    ) -> Result<(), String> {
        let id = format!("{account_id}:{}", email.to_ascii_lowercase());
        self.conn
            .execute(
                "INSERT INTO contacts (
                    id, account_id, email, display_name, source, hit_count, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, 'history', 1, ?5)
                 ON CONFLICT(account_id, email) DO UPDATE SET
                    hit_count = contacts.hit_count + 1,
                    updated_at = excluded.updated_at,
                    display_name = CASE
                        WHEN contacts.display_name = '' THEN excluded.display_name
                        ELSE contacts.display_name
                    END",
                params![id, account_id, email, display_name, now],
            )
            .map_err(|err| err.to_string())?;
        Ok(())
    }
}

/// 去除邮件头尖括号与空白后转小写，统一比较 Message-ID（兼容 mail-parser 去括号与 RFC 带括号格式）
fn normalize_message_id(raw: Option<&str>) -> Option<String> {
    raw.map(|value| {
        value
            .trim()
            .trim_matches(|ch| ch == '<' || ch == '>')
            .trim()
            .to_ascii_lowercase()
    })
    .filter(|value| !value.is_empty())
}

/// 从 `Name <a@b.com>, c@d.com` 格式中提取全小写邮箱集合，用于已发送去重比对
fn extract_lower_emails(raw: &str) -> std::collections::HashSet<String> {
    raw.split(|ch: char| ch == ',' || ch == ';' || ch == '<' || ch == '>' || ch.is_whitespace())
        .map(str::trim)
        .filter(|part| part.contains('@'))
        .map(str::to_ascii_lowercase)
        .collect()
}

/// 归一化主题文本（合并连续空白并 trim）
fn normalize_subject_for_match(subject: &str) -> String {
    subject.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 判断两组收件人列表是否指向同一批联系人
fn sent_recipients_overlap(local_raw: &str, remote_raw: &str) -> bool {
    let local_emails = extract_lower_emails(local_raw);
    let remote_emails = extract_lower_emails(remote_raw);
    if !local_emails.is_empty() && !remote_emails.is_empty() {
        return local_emails.iter().any(|addr| remote_emails.contains(addr));
    }
    let a = local_raw.trim().to_ascii_lowercase();
    let b = remote_raw.trim().to_ascii_lowercase();
    !a.is_empty() && a == b
}

/// 命中的本地即时已发送占位记录
struct LocalSentMatch {
    uid: u32,
    body_text: Option<String>,
    body_html: Option<String>,
}

struct LocalSentCandidate {
    uid: u32,
    message_id: Option<String>,
    subject: String,
    recipients: String,
    date_ts: i64,
    body_text: Option<String>,
    body_html: Option<String>,
}

/// 查找「已发送」中与服务端拉回邮件对应的本地即时占位记录（先比 Message-ID，再比对 Exchange 同主题+10分钟+收件人）
fn find_matching_local_sent_row(
    tx: &rusqlite::Transaction<'_>,
    account_id: &str,
    message: &MailMessageInput,
) -> Result<Option<LocalSentMatch>, String> {
    // 跳过占位记录自身，仅当拉回的真实服务端记录进入时才去重
    if message.remote_id == "__local_sent__" {
        return Ok(None);
    }

    let mut stmt = tx
        .prepare(
            "SELECT uid, message_id, subject, recipients, date_ts, body_text, body_html
             FROM mail_messages
             WHERE account_id = ?1 AND folder = 'sent'
               AND remote_id = '__local_sent__'
               AND uid != ?2
             ORDER BY date_ts DESC",
        )
        .map_err(|err| err.to_string())?;
    let rows = stmt
        .query_map(params![account_id, message.uid], |row| {
            Ok(LocalSentCandidate {
                uid: row.get(0)?,
                message_id: row.get(1)?,
                subject: row.get(2)?,
                recipients: row.get(3)?,
                date_ts: row.get(4)?,
                body_text: row.get(5)?,
                body_html: row.get(6)?,
            })
        })
        .map_err(|err| err.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|err| err.to_string())?;

    if rows.is_empty() {
        return Ok(None);
    }

    // 1. 优先按归一化 Message-ID 匹配
    if let Some(target_id) = normalize_message_id(message.message_id.as_deref()) {
        for item in &rows {
            if normalize_message_id(item.message_id.as_deref()).as_deref()
                == Some(target_id.as_str())
            {
                return Ok(Some(LocalSentMatch {
                    uid: item.uid,
                    body_text: item.body_text.clone(),
                    body_html: item.body_html.clone(),
                }));
            }
        }
    }

    // 2. 服务端（如 Exchange EWS CreateItem）会改写 InternetMessageId：
    //    退化匹配同账号 10 分钟窗口内、同主题且收件人邮箱有交集的 __local_sent__ 占位记录
    let target_subject = normalize_subject_for_match(&message.subject);
    let mut best: Option<(i64, LocalSentMatch)> = None;
    for item in rows {
        let delta = (item.date_ts - message.date_ts).abs();
        if delta > 600 {
            continue;
        }
        if normalize_subject_for_match(&item.subject) != target_subject {
            continue;
        }
        if !sent_recipients_overlap(&item.recipients, &message.recipients) {
            continue;
        }
        if best
            .as_ref()
            .is_none_or(|(best_delta, _)| delta < *best_delta)
        {
            best = Some((
                delta,
                LocalSentMatch {
                    uid: item.uid,
                    body_text: item.body_text,
                    body_html: item.body_html,
                },
            ));
        }
    }

    Ok(best.map(|(_, matched)| matched))
}

/// 写入单条联系人（历史条目的频次与来源不被 LDAP 覆盖）
fn write_contact(conn: &rusqlite::Connection, contact: &ContactRow) -> Result<(), String> {
    conn.execute(
        "INSERT INTO contacts (
            id, account_id, email, display_name, department, title, phone, mobile,
            office, source, usn, hit_count, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
         ON CONFLICT(account_id, email) DO UPDATE SET
            display_name = excluded.display_name,
            department = excluded.department,
            title = excluded.title,
            phone = excluded.phone,
            mobile = excluded.mobile,
            office = excluded.office,
            source = CASE
                WHEN contacts.source = 'history' THEN contacts.source
                ELSE excluded.source
            END,
            usn = COALESCE(excluded.usn, contacts.usn),
            updated_at = excluded.updated_at
         WHERE excluded.usn IS NULL OR contacts.usn IS NULL OR excluded.usn >= contacts.usn",
        params![
            contact.id,
            contact.account_id,
            contact.email,
            contact.display_name,
            contact.department,
            contact.title,
            contact.phone,
            contact.mobile,
            contact.office,
            contact.source,
            contact.usn,
            contact.hit_count,
            contact.updated_at,
        ],
    )
    .map_err(|err| err.to_string())?;
    Ok(())
}

/// 地址数组序列化为 JSON（空数组存 `[]`）
fn encode_addrs(addrs: &[String]) -> String {
    serde_json::to_string(addrs).unwrap_or_else(|_| "[]".to_string())
}

/// 地址数组反序列化（损坏数据按空数组处理）
fn decode_addrs(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

/// 将查询行映射为通道设置
fn map_channel_settings(row: &Row<'_>) -> rusqlite::Result<MailChannelSettings> {
    Ok(MailChannelSettings {
        account_id: row.get(0)?,
        smtp_host: row.get(1)?,
        smtp_port: row.get(2)?,
        smtp_tls_mode: row.get(3)?,
        smtp_auth: row.get(4)?,
        smtp_login: row.get(5)?,
        ldap_host: row.get(6)?,
        ldap_port: row.get(7)?,
        ldap_base_dn: row.get(8)?,
        ldap_bind_name: row.get(9)?,
        ldap_last_sync_at: row.get(10)?,
        ldap_last_error: row.get(11)?,
    })
}

/// 将查询行映射为草稿
fn map_draft_row(row: &Row<'_>) -> rusqlite::Result<MailDraft> {
    let to_addrs: String = row.get(2)?;
    let cc_addrs: String = row.get(3)?;
    let bcc_addrs: String = row.get(4)?;
    Ok(MailDraft {
        id: row.get(0)?,
        account_id: row.get(1)?,
        to_addrs: decode_addrs(&to_addrs),
        cc_addrs: decode_addrs(&cc_addrs),
        bcc_addrs: decode_addrs(&bcc_addrs),
        subject: row.get(5)?,
        body_html: row.get(6)?,
        body_text: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

/// 将查询行映射为联系人
fn map_contact_row(row: &Row<'_>) -> rusqlite::Result<ContactRow> {
    Ok(ContactRow {
        id: row.get(0)?,
        account_id: row.get(1)?,
        email: row.get(2)?,
        display_name: row.get(3)?,
        department: row.get(4)?,
        title: row.get(5)?,
        phone: row.get(6)?,
        mobile: row.get(7)?,
        office: row.get(8)?,
        source: row.get(9)?,
        usn: row.get(10)?,
        hit_count: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

/// 幂等将旧版 `mail_messages`（主键 `(account_id, uid)`）迁移到含 `folder` 的复合主键表
fn migrate_mail_messages_folder(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(mail_messages)")
        .map_err(|err| err.to_string())?;
    let has_folder = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|err| err.to_string())?
        .filter_map(Result::ok)
        .any(|name| name.eq_ignore_ascii_case("folder"));
    drop(stmt);
    if has_folder {
        return Ok(());
    }

    conn.execute_batch(
        "BEGIN IMMEDIATE;
         CREATE TABLE mail_messages_v2 (
             account_id TEXT NOT NULL,
             folder TEXT NOT NULL DEFAULT 'inbox',
             uid INTEGER NOT NULL,
             remote_id TEXT NOT NULL DEFAULT '',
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
             PRIMARY KEY (account_id, folder, uid)
         );
         INSERT INTO mail_messages_v2 (
             account_id, folder, uid, remote_id, message_id, subject, sender, recipients,
             snippet, date_ts, date_display, seen, body_text, body_html
         )
         SELECT
             account_id, 'inbox', uid, COALESCE(remote_id, ''), message_id, subject, sender,
             recipients, snippet, date_ts, date_display, seen, body_text, body_html
         FROM mail_messages;
         DROP TABLE mail_messages;
         ALTER TABLE mail_messages_v2 RENAME TO mail_messages;
         CREATE INDEX IF NOT EXISTS idx_mail_messages_account_date
         ON mail_messages (account_id, folder, date_ts DESC, uid DESC);
         COMMIT;",
    )
    .map_err(|err| err.to_string())
}

/// 若表中尚未存在目标列，则通过 ALTER TABLE 幂等补齐（兼容旧版 data.db）
fn ensure_column(conn: &Connection, table: &str, column: &str, spec: &str) -> Result<(), String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|err| err.to_string())?;
    let exists = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|err| err.to_string())?
        .filter_map(Result::ok)
        .any(|name| name.eq_ignore_ascii_case(column));
    if !exists {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {spec}"),
            [],
        )
        .map_err(|err| err.to_string())?;
    }
    Ok(())
}

/// 将查询行映射为邮箱账号记录
fn map_account_row(row: &Row<'_>) -> rusqlite::Result<MailAccountRow> {
    Ok(MailAccountRow {
        id: row.get(0)?,
        provider: row.get(1)?,
        protocol: row.get(2)?,
        label: row.get(3)?,
        email: row.get(4)?,
        username: row.get(5)?,
        imap_host: row.get(6)?,
        imap_port: row.get(7)?,
        tls_mode: row.get(8)?,
        auth_type: row.get(9)?,
        webmail_url: row.get(10)?,
        color: row.get(11)?,
        enabled: row.get::<_, i32>(12)? != 0,
        last_sync_at: row.get(13)?,
        last_error: row.get(14)?,
        sort_order: row.get(15)?,
    })
}

/// 将查询行映射为邮件头元数据
fn map_message_header(row: &Row<'_>) -> rusqlite::Result<MailMessageHeader> {
    Ok(MailMessageHeader {
        account_id: row.get(0)?,
        folder: row.get(1)?,
        uid: row.get(2)?,
        subject: row.get(3)?,
        sender: row.get(4)?,
        recipients: row.get(5)?,
        snippet: row.get(6)?,
        date_ts: row.get(7)?,
        date_display: row.get(8)?,
        seen: row.get::<_, i32>(9)? != 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// 创建独立临时目录中的邮箱数据库（避免测试互相干扰）
    fn temp_db(name: &str) -> (PathBuf, MailDb) {
        let dir = std::env::temp_dir().join(format!("deckpane_mail_db_{name}"));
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
            protocol: "imap".to_string(),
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
            remote_id: String::new(),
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

    #[test]
    fn persists_channel_settings_and_sync_state() {
        let (dir, db) = temp_db("channel");
        let settings = MailChannelSettings {
            account_id: "acc-a".to_string(),
            smtp_host: "smtp.example.com".to_string(),
            smtp_port: 587,
            smtp_tls_mode: "starttls".to_string(),
            smtp_auth: "ntlm".to_string(),
            smtp_login: "DOMAIN\\user".to_string(),
            ldap_host: "ldap.example.com".to_string(),
            ldap_port: 389,
            ldap_base_dn: "dc=example,dc=com".to_string(),
            ldap_bind_name: "DOMAIN\\user".to_string(),
            ldap_last_sync_at: None,
            ldap_last_error: None,
        };
        assert!(db.get_channel_settings("acc-a").unwrap().is_none());
        db.save_channel_settings(&settings).unwrap();

        let loaded = db.get_channel_settings("acc-a").unwrap().unwrap();
        assert_eq!(loaded, settings);

        // 保存第二次走 UPSERT，不产生重复行
        db.save_channel_settings(&MailChannelSettings {
            smtp_port: 465,
            ..settings.clone()
        })
        .unwrap();
        assert_eq!(
            db.get_channel_settings("acc-a").unwrap().unwrap().smtp_port,
            465
        );

        // 同步失败只写错误、保留上次成功时间
        db.save_channel_settings(&MailChannelSettings {
            ldap_last_sync_at: Some(1700),
            ..settings
        })
        .unwrap();
        db.record_ldap_sync("acc-a", None, Some("绑定失败"))
            .unwrap();
        let failed = db.get_channel_settings("acc-a").unwrap().unwrap();
        assert_eq!(failed.ldap_last_sync_at, Some(1700));
        assert_eq!(failed.ldap_last_error.as_deref(), Some("绑定失败"));

        // 同步成功刷新时间并清空错误
        db.record_ldap_sync("acc-a", Some(1800), None).unwrap();
        let ok = db.get_channel_settings("acc-a").unwrap().unwrap();
        assert_eq!(ok.ldap_last_sync_at, Some(1800));
        assert!(ok.ldap_last_error.is_none());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn stores_lists_and_deletes_local_drafts() {
        let (dir, db) = temp_db("drafts");
        let draft = MailDraft {
            id: "draft-1".to_string(),
            account_id: "acc-a".to_string(),
            to_addrs: vec!["a@example.com".to_string(), "b@example.com".to_string()],
            cc_addrs: vec!["c@example.com".to_string()],
            bcc_addrs: Vec::new(),
            subject: "季度汇报".to_string(),
            body_html: "<p>正文</p>".to_string(),
            body_text: "正文".to_string(),
            created_at: 100,
            updated_at: 100,
        };
        db.upsert_draft(&draft).unwrap();
        db.upsert_draft(&MailDraft {
            id: "draft-2".to_string(),
            account_id: "acc-b".to_string(),
            updated_at: 200,
            ..draft.clone()
        })
        .unwrap();

        // 地址数组经 JSON 往返后保持原样
        let loaded = db.get_draft("draft-1").unwrap().unwrap();
        assert_eq!(loaded.to_addrs, draft.to_addrs);
        assert_eq!(loaded.cc_addrs, vec!["c@example.com".to_string()]);
        // 全量按更新时间倒序，过滤按账号
        assert_eq!(db.list_drafts(None).unwrap()[0].id, "draft-2");
        assert_eq!(db.list_drafts(Some("acc-a")).unwrap().len(), 1);

        // 同名草稿为更新而非新增
        db.upsert_draft(&MailDraft {
            subject: "改过的主题".to_string(),
            updated_at: 300,
            ..draft.clone()
        })
        .unwrap();
        let updated = db.get_draft("draft-1").unwrap().unwrap();
        assert_eq!(updated.subject, "改过的主题");
        assert_eq!(updated.created_at, 100);
        assert!(db.delete_draft("draft-1").unwrap());
        assert!(!db.delete_draft("draft-1").unwrap());
        assert!(db.get_draft("draft-1").unwrap().is_none());

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn syncs_contacts_incrementally_and_keeps_history_entries() {
        let (dir, db) = temp_db("contacts");
        let contact = |email: &str, name: &str, usn: Option<i64>| ContactRow {
            id: format!("acc-a:{email}"),
            account_id: "acc-a".to_string(),
            email: email.to_string(),
            display_name: name.to_string(),
            department: "研发部".to_string(),
            title: String::new(),
            phone: String::new(),
            mobile: String::new(),
            office: String::new(),
            source: "ldap".to_string(),
            usn,
            hit_count: 0,
            updated_at: 100,
        };

        // 全量替换写入两条
        db.replace_ldap_contacts(
            "acc-a",
            &[
                contact("a@example.com", "张三", Some(10)),
                contact("b@example.com", "李四", Some(20)),
            ],
        )
        .unwrap();
        assert_eq!(db.count_contacts("acc-a").unwrap(), 2);
        assert_eq!(db.max_contact_usn("acc-a").unwrap(), Some(20));

        // 增量更新同一条目，按 uSN 覆盖
        db.upsert_ldap_contacts(&[contact("a@example.com", "张三（新）", Some(30))])
            .unwrap();
        let listed = db.list_contacts("acc-a").unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(db.max_contact_usn("acc-a").unwrap(), Some(30));

        // 历史联系人频次累加，且不被 LDAP 全量替换清掉
        db.touch_contact("acc-a", "c@example.com", "王五", 200)
            .unwrap();
        db.touch_contact("acc-a", "c@example.com", "", 300).unwrap();
        db.replace_ldap_contacts("acc-a", &[contact("a@example.com", "张三", Some(40))])
            .unwrap();
        let with_history = db.list_contacts("acc-a").unwrap();
        assert_eq!(with_history.len(), 2);
        let history = with_history
            .iter()
            .find(|row| row.email == "c@example.com")
            .expect("历史联系人应保留");
        assert_eq!(history.source, "history");
        assert_eq!(history.hit_count, 2);
        assert_eq!(history.display_name, "王五");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn isolates_inbox_and_sent_folders_with_local_sent_deduplication() {
        let (dir, db) = temp_db("sent-folder");
        db.upsert_account(&account("acc-a", "qq", true)).unwrap();

        // 同 UID 在收件箱与已发送相互隔离，且已发送不计入未读总数
        db.upsert_messages_in_folder("acc-a", "inbox", &[message(10, 1_000, false)], 25)
            .unwrap();
        let mut local_sent = message(0x8000_0001, 2_000, false);
        local_sent.message_id = Some("<msg-sent-1@example.com>".to_string());
        local_sent.subject = "刚发出的测试邮件".to_string();
        db.insert_local_sent_message(
            "acc-a",
            &local_sent,
            Some("纯文本正文"),
            Some("<p>HTML正文</p>"),
            25,
        )
        .unwrap();

        let inbox_overview = db.query_overview_in_folder(25, "inbox").unwrap();
        assert_eq!(inbox_overview.total_unread, 1);
        assert_eq!(inbox_overview.messages.len(), 1);
        assert_eq!(inbox_overview.messages[0].folder, "inbox");

        let sent_overview = db.query_overview_in_folder(25, "sent").unwrap();
        assert_eq!(sent_overview.total_unread, 1);
        assert_eq!(sent_overview.messages.len(), 1);
        assert_eq!(sent_overview.messages[0].folder, "sent");
        assert_eq!(sent_overview.messages[0].uid, 0x8000_0001);

        // 服务端已发送同期回同 Message-ID（真实 UID 10 与收件箱同号）：去重替换占位行并保留已缓存正文
        let mut remote_sent = message(10, 2_100, true);
        remote_sent.remote_id = "ews-item-sent-10".to_string();
        remote_sent.message_id = Some("<MSG-SENT-1@example.com>".to_string());
        remote_sent.subject = "刚发出的测试邮件".to_string();
        db.upsert_messages_in_folder("acc-a", "sent", &[remote_sent], 25)
            .unwrap();

        let after_sync = db.query_overview_in_folder(25, "sent").unwrap();
        assert_eq!(after_sync.messages.len(), 1);
        assert_eq!(after_sync.messages[0].uid, 10);
        let detail = db
            .read_detail_in_folder("acc-a", "sent", 10)
            .unwrap()
            .unwrap();
        assert_eq!(detail.body_text.as_deref(), Some("纯文本正文"));
        assert_eq!(detail.body_html.as_deref(), Some("<p>HTML正文</p>"));
        // 收件箱同 UID 10 原件不受影响
        assert_eq!(
            db.read_detail_in_folder("acc-a", "inbox", 10)
                .unwrap()
                .unwrap()
                .subject,
            "主题 10"
        );

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn deduplicates_exchange_local_sent_when_server_rewrites_message_id() {
        let (dir, db) = temp_db("sent-exchange-dedup");
        db.upsert_account(&account("acc-ex", "enterprise", true))
            .unwrap();

        let mut local_sent = message(0x8000_0009, 10_000, false);
        local_sent.message_id = Some("<local-client-id@corp.example>".to_string());
        local_sent.subject = "机器狗发布".to_string();
        local_sent.recipients = "103954@corp.example".to_string();
        db.insert_local_sent_message(
            "acc-ex",
            &local_sent,
            Some("今天下午推送上线"),
            Some("<p>今天下午推送上线</p>"),
            25,
        )
        .unwrap();

        // Exchange 服务端投递并存入已发送后，会生成全新的 InternetMessageId 并带回显示名
        let mut remote_sent = message(987_654, 10_025, true);
        remote_sent.remote_id = "AAMkAGI2-ews-sent-id".to_string();
        remote_sent.message_id = Some("<SERVER-EXCH-999@corp.example>".to_string());
        remote_sent.subject = "机器狗发布".to_string();
        remote_sent.recipients = "杨阳(技术中心) <103954@corp.example>".to_string();
        db.upsert_messages_in_folder("acc-ex", "sent", &[remote_sent], 25)
            .unwrap();

        let after_sync = db.query_overview_in_folder(25, "sent").unwrap();
        assert_eq!(after_sync.messages.len(), 1);
        assert_eq!(after_sync.messages[0].uid, 987_654);
        assert_eq!(
            after_sync.messages[0].recipients,
            "杨阳(技术中心) <103954@corp.example>"
        );
        let detail = db
            .read_detail_in_folder("acc-ex", "sent", 987_654)
            .unwrap()
            .unwrap();
        assert_eq!(detail.body_text.as_deref(), Some("今天下午推送上线"));
        assert_eq!(detail.body_html.as_deref(), Some("<p>今天下午推送上线</p>"));

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn migrates_legacy_mail_messages_table_without_folder_column() {
        let dir = std::env::temp_dir().join("deckpane_mail_db_legacy_migrate");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("data.db");

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE mail_accounts (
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
                CREATE TABLE mail_messages (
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
                INSERT INTO mail_accounts VALUES (
                    'acc-legacy', 'qq', '旧账号', 'legacy@qq.com', 'legacy@qq.com',
                    'imap.qq.com', 993, 'ssl', 'password', 'https://mail.qq.com',
                    '#2563eb', 1, NULL, NULL, 0
                );
                INSERT INTO mail_messages VALUES (
                    'acc-legacy', 7, '<m7>', '旧邮件', 'a@b.com', 'legacy@qq.com',
                    '摘要', 999, '2026-12-01 10:00', 0, '正文', NULL
                );",
            )
            .unwrap();
        }

        let db = MailDb::open(&db_path).unwrap();
        let inbox = db.query_overview_in_folder(25, "inbox").unwrap();
        assert_eq!(inbox.total_unread, 1);
        assert_eq!(inbox.messages.len(), 1);
        assert_eq!(inbox.messages[0].subject, "旧邮件");
        assert_eq!(inbox.messages[0].folder, "inbox");

        // 迁移后允许在相同 UID 下独立写入已发送
        db.upsert_messages_in_folder("acc-legacy", "sent", &[message(7, 1_500, true)], 25)
            .unwrap();
        assert_eq!(
            db.query_overview_in_folder(25, "sent")
                .unwrap()
                .messages
                .len(),
            1
        );

        std::fs::remove_dir_all(&dir).ok();
    }
}
