use super::*;

/// 将邮箱凭据载荷整体加密写入保险箱（键约定 `mail:<account_id>`）
pub fn write_mail_credentials_to_vault(
    vault: &mut VaultSession,
    master_pw: Option<&str>,
    account: &MailAccountRow,
    credentials: &MailCredentials,
) -> Result<(), String> {
    let payload = credentials.encode()?;
    let store = vault.store_mut()?;
    store.upsert_entry(
        VaultPlainEntry {
            id: mail_vault_key(&account.id),
            label: account.label.clone(),
            host: account.imap_host.clone(),
            username: account.username.clone(),
            secret: payload,
            // 标记为邮箱卡片联动写入，前端据此打标签并限制直接编辑
            source: Some("mail".to_string()),
        },
        master_pw,
    )
}

/// 从保险箱读取并解密邮箱凭据（锁定状态下拒绝读取，条目不存在时返回 `Ok(None)`）
pub fn read_mail_credentials_from_vault(
    vault: &VaultSession,
    account_id: &str,
) -> Result<Option<MailCredentials>, String> {
    let store = vault.store_ref()?;
    match store.reveal_secret(&mail_vault_key(account_id)) {
        Some(payload) => MailCredentials::decode(&payload).map(Some),
        None => Ok(None),
    }
}

/// 未保存账号的连接测试入参（授权码仅用于本次测试，绝不落盘、绝不回传）
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailConnectionDraft {
    pub provider: String,
    #[serde(default)]
    pub protocol: Option<String>,
    pub email: String,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub imap_host: Option<String>,
    #[serde(default)]
    pub imap_port: Option<u16>,
    #[serde(default)]
    pub tls_mode: Option<String>,
    pub auth_type: String,
    #[serde(default)]
    pub secret: Option<String>,
}

/// 邮箱账号新增/修改入参（`secret` 等敏感字段仅单向上行，绝不回传前端）
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailAccountInput {
    #[serde(default)]
    pub id: Option<String>,
    pub provider: String,
    #[serde(default)]
    pub protocol: Option<String>,
    pub label: String,
    pub email: String,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub imap_host: Option<String>,
    #[serde(default)]
    pub imap_port: Option<u16>,
    #[serde(default)]
    pub tls_mode: Option<String>,
    pub auth_type: String,
    #[serde(default)]
    pub webmail_url: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub secret: Option<String>,
    #[serde(default)]
    pub oauth_client_id: Option<String>,
    #[serde(default)]
    pub oauth_client_secret: Option<String>,
}

/// 邮箱总览响应（附保险箱锁定状态，锁定期间仍可读取本地脱敏缓存）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailOverviewResponse {
    pub accounts: Vec<MailAccountSummary>,
    pub messages: Vec<MailMessageHeader>,
    pub total_unread: u32,
    pub locked: bool,
    pub locked_reason: Option<String>,
}

impl MailOverviewResponse {
    /// 由本地快照构造响应，并标记保险箱是否处于锁定状态
    fn from_snapshot(snapshot: MailOverviewSnapshot, locked_reason: Option<String>) -> Self {
        Self {
            locked: locked_reason.is_some(),
            locked_reason,
            accounts: snapshot.accounts,
            messages: snapshot.messages,
            total_unread: snapshot.total_unread,
        }
    }
}

/// Gmail OAuth2 授权结果（仅回传已授权邮箱地址，绝不回传任何 Token）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GmailOAuthResult {
    pub email: String,
    pub authorized: bool,
}

/// 读取本地指定文件夹（`inbox` / `sent`）的邮箱总览快照（私密锁定时仅回传未读汇总与账号状态，严禁下发正文头元数据）
pub(super) fn build_mail_overview_in_folder(
    state: &AppState,
    limit: u32,
    folder: Option<&str>,
) -> Result<MailOverviewResponse, String> {
    let limit_per_account = presets::normalize_fetch_limit(limit) as usize;
    let folder = normalize_mail_folder(folder);
    let mut snapshot = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.query_overview_in_folder(limit_per_account, folder)?
    };
    if mail_privacy_locked(state) {
        snapshot.messages.clear();
    }
    Ok(MailOverviewResponse::from_snapshot(
        snapshot,
        state.mail_locked_reason(),
    ))
}

/// 从账号记录构造 IMAP 连接参数
pub(super) fn build_imap_target(account: &MailAccountRow) -> ImapTarget {
    ImapTarget {
        provider: account.provider.clone(),
        email: account.email.clone(),
        username: account.username.clone(),
        host: account.imap_host.clone(),
        port: account.imap_port,
        tls_mode: TlsMode::parse(&account.tls_mode),
    }
}

/// Gmail OAuth2 短期 Access Token 提前刷新余量（秒）
pub(super) const GMAIL_TOKEN_REFRESH_MARGIN_SECS: u64 = 90;

/// 内存中缓存的 Gmail Access Token（仅驻留进程内存，绝不落盘）
#[derive(Clone)]
pub(super) struct CachedGmailToken {
    access_token: String,
    expires_at: std::time::Instant,
    refresh_token_hash: u64,
}

pub(super) static GMAIL_TOKEN_CACHE: std::sync::OnceLock<
    Mutex<std::collections::HashMap<String, CachedGmailToken>>,
> = std::sync::OnceLock::new();

pub(super) fn gmail_token_cache(
) -> &'static Mutex<std::collections::HashMap<String, CachedGmailToken>> {
    GMAIL_TOKEN_CACHE.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

pub(super) fn hash_refresh_token(refresh_token: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in refresh_token.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// 失效指定账号在内存中的 Gmail Access Token 缓存（用于重新授权、删除账号或收到 401 时）
pub(super) fn invalidate_gmail_token_cache(account_id: &str) {
    if let Ok(mut guard) = gmail_token_cache().lock() {
        guard.remove(account_id);
    }
}

/// 按账号认证方式解析 IMAP 凭据（Gmail OAuth2 优先命中内存缓存，过期前 90 秒自动刷新）
pub(super) fn resolve_imap_auth(
    account: &MailAccountRow,
    credentials: &MailCredentials,
) -> Result<ImapAuth, String> {
    if account.auth_type == "oauth2" {
        let (access_token, _) = resolve_gmail_access_token_cached(&account.id, credentials, false)?;
        Ok(ImapAuth::oauth2(access_token))
    } else {
        let password = credentials
            .password
            .clone()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "未保存邮箱密码或 IMAP 授权码，请重新填写".to_string())?;
        Ok(ImapAuth::password(password))
    }
}

/// 获取 Gmail OAuth2 短期 Access Token（按账号内存缓存，过期前 90 秒自动刷新；
/// 若 Google 轮换返回新的 `refresh_token`，一并返回供上层加密回写保险箱）
pub(super) fn resolve_gmail_access_token_cached(
    account_id: &str,
    credentials: &MailCredentials,
    force_refresh: bool,
) -> Result<(String, Option<String>), String> {
    let refresh_token = credentials
        .oauth_refresh_token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "Gmail 账号缺少 OAuth2 刷新令牌，请重新完成浏览器授权".to_string())?;
    let client_id = credentials
        .oauth_client_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "缺少 Google OAuth Client ID，请重新完成浏览器授权".to_string())?;
    let rt_hash = hash_refresh_token(refresh_token);

    if !force_refresh && !account_id.is_empty() {
        if let Ok(guard) = gmail_token_cache().lock() {
            if let Some(cached) = guard.get(account_id) {
                if cached.refresh_token_hash == rt_hash
                    && std::time::Instant::now() < cached.expires_at
                {
                    return Ok((cached.access_token.clone(), None));
                }
            }
        }
    }

    let tokens = oauth_gmail::refresh_access_token(
        client_id,
        credentials.oauth_client_secret.as_deref(),
        refresh_token,
    )?;
    let rotated_refresh = tokens
        .refresh_token
        .filter(|new_rt| !new_rt.trim().is_empty() && new_rt.trim() != refresh_token);
    let effective_hash = rotated_refresh
        .as_deref()
        .map(hash_refresh_token)
        .unwrap_or(rt_hash);
    let ttl = tokens
        .expires_in
        .saturating_sub(GMAIL_TOKEN_REFRESH_MARGIN_SECS);
    if ttl > 0 && !account_id.is_empty() {
        if let Ok(mut guard) = gmail_token_cache().lock() {
            guard.insert(
                account_id.to_string(),
                CachedGmailToken {
                    access_token: tokens.access_token.clone(),
                    expires_at: std::time::Instant::now() + std::time::Duration::from_secs(ttl),
                    refresh_token_hash: effective_hash,
                },
            );
        }
    }
    Ok((tokens.access_token, rotated_refresh))
}

/// 将 OAuth2 令牌刷新错误归类为结构化 `GmailApiError`（区分配置缺失、网络故障与授权失败）
pub(super) fn classify_gmail_token_refresh_error(message: String) -> gmail_api::GmailApiError {
    if message.contains("Client ID") {
        return gmail_api::GmailApiError {
            kind: gmail_api::GmailApiErrorKind::Config,
            status: None,
            message,
            retryable: false,
        };
    }
    let is_network = message.contains("初始化 HTTP 客户端失败")
        || (message.contains("刷新 Gmail Access Token 失败:") && !message.contains("HTTP 4"));
    gmail_api::GmailApiError {
        kind: if is_network {
            gmail_api::GmailApiErrorKind::Network
        } else {
            gmail_api::GmailApiErrorKind::Auth
        },
        status: None,
        message,
        retryable: is_network,
    }
}

/// 统一执行需要 Gmail Access Token 的 REST API 调用：
/// 先命中内存缓存，遇到 HTTP 401 时立即失效缓存、强刷一次令牌并重试。
pub(super) fn run_with_gmail_api_token<T, F>(
    account_id: &str,
    credentials: &MailCredentials,
    mut op: F,
) -> Result<(T, Option<String>), gmail_api::GmailApiError>
where
    F: FnMut(&str) -> Result<T, gmail_api::GmailApiError>,
{
    let (token, mut rotated) = resolve_gmail_access_token_cached(account_id, credentials, false)
        .map_err(classify_gmail_token_refresh_error)?;
    match op(&token) {
        Ok(value) => Ok((value, rotated)),
        Err(err) if err.is_unauthorized() => {
            invalidate_gmail_token_cache(account_id);
            let (fresh_token, fresh_rotated) =
                resolve_gmail_access_token_cached(account_id, credentials, true)
                    .map_err(classify_gmail_token_refresh_error)?;
            if fresh_rotated.is_some() {
                rotated = fresh_rotated;
            }
            let value = op(&fresh_token)?;
            Ok((value, rotated))
        }
        Err(err) => Err(err),
    }
}

/// 当 Google 轮换返回新的 `refresh_token` 时加密回写凭据保险箱（静默落盘，不阻断主流程）
pub(super) fn persist_rotated_gmail_refresh_token(
    state: &AppState,
    account: &MailAccountRow,
    credentials: &MailCredentials,
    rotated_refresh_token: Option<String>,
) {
    let Some(new_rt) = rotated_refresh_token else {
        return;
    };
    let mut updated = credentials.clone();
    updated.oauth_refresh_token = Some(new_rt);
    let _ = state.save_mail_credentials(account, &updated);
}

/// 判断账号是否采用 Gmail REST API（纯 HTTPS 443，绕开代理节点对 993/465 邮件端口的封禁）
pub(super) fn is_gmail_api_account(account: &MailAccountRow) -> bool {
    account.provider.eq_ignore_ascii_case("gmail")
        && account.auth_type.eq_ignore_ascii_case("oauth2")
}

/// 归一化协议标识（当前仅企业邮箱支持 `exchange`，其余统一为 `imap`）
pub(super) fn normalize_account_protocol(raw: Option<&str>, provider: &str) -> String {
    if provider.eq_ignore_ascii_case("enterprise")
        && raw.is_some_and(|value| value.trim().eq_ignore_ascii_case("exchange"))
    {
        "exchange".to_string()
    } else {
        "imap".to_string()
    }
}

/// 判断账号是否采用 Exchange (EWS) 协议
pub(super) fn is_exchange_account(account: &MailAccountRow) -> bool {
    account.protocol.eq_ignore_ascii_case("exchange")
}

/// 构造 Exchange (EWS) 连接目标
pub(super) fn build_ews_target(account: &MailAccountRow) -> Result<EwsTarget, String> {
    ews_client::parse_ews_target_with_tls(&account.imap_host, account.imap_port, &account.tls_mode)
}

/// 解析 Exchange (EWS) 认证凭据（与 IMAP 共用保险箱中的同一条密码凭据）
pub(super) fn resolve_ews_auth(
    account: &MailAccountRow,
    credentials: &MailCredentials,
) -> Result<EwsAuth, String> {
    let password = credentials
        .password
        .clone()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "未保存 Exchange 账号密码，请重新填写".to_string())?;
    let login = if account.username.trim().is_empty() {
        account.email.clone()
    } else {
        account.username.clone()
    };
    let auth_type = if account.auth_type.eq_ignore_ascii_case("basic") {
        "basic".to_string()
    } else {
        "ntlm".to_string()
    };
    Ok(EwsAuth {
        login,
        password,
        auth_type,
    })
}

/// 将 IMAP 拉取结果转换为可写入 SQLite 的邮件头缓存
pub(super) fn to_message_input(message: &FetchedMessage) -> MailMessageInput {
    MailMessageInput {
        uid: message.uid,
        remote_id: String::new(),
        message_id: message.message_id.clone(),
        subject: message.subject.clone(),
        sender: message.sender.clone(),
        recipients: message.recipients.clone(),
        cc: message.cc.clone(),
        snippet: message.snippet.clone(),
        date_ts: message.date_ts,
        date_display: message.date_display.clone(),
        seen: message.seen,
    }
}

/// 将 Exchange (EWS) 拉取记录转换为可写入 SQLite 的邮件头缓存
pub(super) fn ews_to_message_input(record: &EwsMessageRecord) -> MailMessageInput {
    let mut input = to_message_input(&record.header);
    input.remote_id = record.remote_id.clone();
    input
}

/// 将 Gmail REST API 拉取记录转换为可写入 SQLite 的邮件头缓存
pub(super) fn gmail_to_message_input(record: &GmailMessageRecord) -> MailMessageInput {
    let mut input = to_message_input(&record.header);
    input.remote_id = record.remote_id.clone();
    input
}

/// 将 Exchange EWS 联系人转换为本地通讯录落库行
pub(super) fn ews_contact_to_row(
    account_id: &str,
    contact: &EwsContact,
    source: &str,
    now: i64,
) -> ContactRow {
    ContactRow {
        id: format!("{account_id}:{}", contact.email.to_ascii_lowercase()),
        account_id: account_id.to_string(),
        email: contact.email.clone(),
        display_name: contact.display_name.clone(),
        department: contact.department.clone(),
        title: contact.title.clone(),
        phone: contact.phone.clone(),
        mobile: contact.mobile.clone(),
        office: contact.office.clone(),
        source: source.to_string(),
        usn: None,
        hit_count: 0,
        updated_at: now,
    }
}

/// 判断正文缓存是否需要重新拉取：未缓存、尚未写过附件元数据，或缓存 HTML 仍残留无法渲染的 `cid:` 内嵌图片引用
pub(super) fn mail_body_needs_refresh(detail: &MailMessageDetail) -> bool {
    if !detail.attachments_cached {
        return true;
    }
    match (detail.body_text.as_deref(), detail.body_html.as_deref()) {
        (None, None) => true,
        (_, Some(html)) => html.contains("cid:"),
        _ => false,
    }
}

/// 按本地通讯录映射把裸邮箱补全为 `显示名 <邮箱>`，避免已发送即时回显退化为纯账号
pub(super) fn format_recipients_with_contacts(
    raw_list: &[String],
    contact_names: &std::collections::HashMap<String, String>,
) -> String {
    raw_list
        .iter()
        .map(|entry| entry.trim())
        .filter(|entry| !entry.is_empty())
        .map(|entry| {
            if entry.contains('<') && entry.contains('>') {
                return entry.to_string();
            }
            let key = entry.to_ascii_lowercase();
            if let Some(name) = contact_names.get(&key) {
                let clean = name.trim();
                if !clean.is_empty() && !clean.eq_ignore_ascii_case(entry) {
                    return format!("{clean} <{entry}>");
                }
            }
            entry.to_string()
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// 将刚发出的邮件构造为本地「已发送」缓存输入项（后续同步服务端时会按 Message-ID 或主题时间窗口去重替换）
pub(super) fn build_local_sent_input(
    account: &MailAccountRow,
    message_id: &str,
    request: &SendMailRequest,
    accepted_recipients: &[String],
    contact_names: &std::collections::HashMap<String, String>,
    now: i64,
) -> MailMessageInput {
    let mut hash: u32 = 2_166_136_261;
    for byte in message_id.as_bytes() {
        hash ^= *byte as u32;
        hash = hash.wrapping_mul(16_777_619);
    }
    let synthetic_uid = hash | 0x8000_0000;
    let sender = if account.label.trim().is_empty() {
        account.email.clone()
    } else {
        format!("{} <{}>", account.label.trim(), account.email.trim())
    };
    let recipient_list = if !request.to.is_empty() {
        request.to.as_slice()
    } else {
        accepted_recipients
    };
    let recipients = format_recipients_with_contacts(recipient_list, contact_names);
    let cc = format_recipients_with_contacts(&request.cc, contact_names);
    let plain_for_snippet =
        if request.body_text.trim().is_empty() && !request.body_html.trim().is_empty() {
            mime::html_to_text(&request.body_html)
        } else {
            request.body_text.clone()
        };
    let snippet: String = plain_for_snippet
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(120)
        .collect();
    let date_display = chrono::Local::now().format("%Y-%m-%d %H:%M").to_string();
    MailMessageInput {
        uid: synthetic_uid,
        remote_id: "__local_sent__".to_string(),
        message_id: Some(message_id.to_string()),
        subject: if request.subject.trim().is_empty() {
            "(无主题)".to_string()
        } else {
            request.subject.trim().to_string()
        },
        sender,
        recipients,
        cc,
        snippet,
        date_ts: now,
        date_display,
        seen: true,
    }
}

/// 读取当前 Unix 秒级时间戳
pub(super) fn current_unix_seconds() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

/// 归一化邮箱账号显示别名（留空时回退至服务商默认名称）
pub(super) fn resolve_account_label(input_label: &str, preset: &presets::ProviderPreset) -> String {
    let trimmed = input_label.trim();
    if trimmed.is_empty() {
        preset.label.to_string()
    } else {
        trimmed.to_string()
    }
}
