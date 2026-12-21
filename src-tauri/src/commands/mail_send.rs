use super::*;

/* ==================== 发件 / 地址簿（第 2 期） ==================== */

/// 发件与地址簿命令的统一错误：前端按 `kind` 决定文案与是否给「重试」
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailCommandError {
    /// `locked` / `config` / `auth` / `network` / `tls` / `protocol` / `recipientRejected`
    /// / `tooLarge` / `serverTemp` / `serverPermanent`
    pub kind: String,
    /// 可直接展示的中文说明
    pub message: String,
    /// 是否值得原样重试
    pub retryable: bool,
    /// 服务器原文（可选）
    pub server_reply: Option<String>,
}

impl MailCommandError {
    /// 构造错误
    fn new(kind: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            message: message.into(),
            retryable: false,
            server_reply: None,
        }
    }
}

impl From<String> for MailCommandError {
    fn from(message: String) -> Self {
        Self::new("config", message)
    }
}

impl From<&str> for MailCommandError {
    fn from(message: &str) -> Self {
        Self::new("config", message)
    }
}

impl From<smtp_client::SmtpFailure> for MailCommandError {
    fn from(failure: smtp_client::SmtpFailure) -> Self {
        let kind = match failure.kind {
            smtp_client::SmtpFailureKind::Network => "network",
            smtp_client::SmtpFailureKind::Tls => "tls",
            smtp_client::SmtpFailureKind::Protocol => "protocol",
            smtp_client::SmtpFailureKind::Auth => "auth",
            smtp_client::SmtpFailureKind::RecipientRejected => "recipientRejected",
            smtp_client::SmtpFailureKind::TooLarge => "tooLarge",
            smtp_client::SmtpFailureKind::ServerTemp => "serverTemp",
            smtp_client::SmtpFailureKind::ServerPermanent => "serverPermanent",
        };
        Self {
            kind: kind.to_string(),
            message: failure.message,
            retryable: failure.retryable,
            server_reply: failure.server_reply,
        }
    }
}

impl From<gmail_api::GmailApiError> for MailCommandError {
    fn from(err: gmail_api::GmailApiError) -> Self {
        Self {
            kind: err.kind_str().to_string(),
            message: err.message,
            retryable: err.retryable,
            server_reply: None,
        }
    }
}

/// 待发送附件（前端以 base64 传入，避免后端再碰文件系统）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendAttachmentInput {
    /// 文件名
    pub name: String,
    /// MIME 类型
    #[serde(default)]
    pub mime: String,
    /// base64 内容
    pub data_base64: String,
}

/// 正文内嵌图片输入（`cid:` 引用）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendInlineImageInput {
    /// Content-ID（前端生成，不含尖括号）
    pub content_id: String,
    /// MIME 类型
    #[serde(default)]
    pub mime: String,
    /// base64 内容
    pub data_base64: String,
}

/// 发件请求
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendMailRequest {
    /// 发件账号
    pub account_id: String,
    /// 收件人
    #[serde(default)]
    pub to: Vec<String>,
    /// 抄送
    #[serde(default)]
    pub cc: Vec<String>,
    /// 密送
    #[serde(default)]
    pub bcc: Vec<String>,
    /// 主题
    #[serde(default)]
    pub subject: String,
    /// 富文本正文
    #[serde(default)]
    pub body_html: String,
    /// 纯文本正文
    #[serde(default)]
    pub body_text: String,
    /// 附件
    #[serde(default)]
    pub attachments: Vec<SendAttachmentInput>,
    /// 正文内嵌图片（粘贴/插入到正文的图片，走 cid 引用）
    #[serde(default)]
    pub inline_images: Vec<SendInlineImageInput>,
    /// 复用同一个 Message-ID（重试幂等）；为空则由后端生成
    #[serde(default)]
    pub message_id: Option<String>,
    /// 发送成功后要删除的草稿
    #[serde(default)]
    pub draft_id: Option<String>,
}

/// 发件结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendMailOutcome {
    /// 本次邮件的 Message-ID（重试时复用保证幂等）
    pub message_id: String,
    /// 被服务器接受的收件人
    pub accepted: Vec<String>,
    /// 被拒绝的收件人及原因
    pub rejected: Vec<(String, String)>,
    /// 是否成功写入「已发送」
    pub saved_to_sent: bool,
    /// 写入的文件夹名
    pub sent_folder: Option<String>,
    /// 非致命告警（例如存档失败）
    pub warning: Option<String>,
}

/// 通讯录同步结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactSyncSummary {
    /// 同步后该账号联系人总数
    pub total: u32,
    /// 本次拉取条数
    pub fetched: u32,
    /// 是否为增量同步
    pub incremental: bool,
    /// 同步时间
    pub last_sync_at: Option<i64>,
}

/// 默认发件 / 地址簿设置：服务商预设 + 账号本身的信息
pub(super) fn default_channel_settings(account: &MailAccountRow) -> MailChannelSettings {
    let preset = presets::preset_for(&account.provider);
    let smtp_host = if preset.smtp_host.is_empty() {
        // 企业邮箱的 SMTP 与 IMAP 同主机
        account.imap_host.clone()
    } else {
        preset.smtp_host.to_string()
    };
    let ldap_host = if account.provider == "enterprise" {
        account.imap_host.clone()
    } else {
        String::new()
    };
    MailChannelSettings {
        account_id: account.id.clone(),
        smtp_host,
        smtp_port: preset.smtp_port,
        smtp_tls_mode: preset.smtp_tls_mode.id().to_string(),
        smtp_auth: preset.smtp_auth.to_string(),
        smtp_login: account.username.clone(),
        ldap_host,
        ldap_port: 389,
        ldap_base_dn: String::new(),
        ldap_bind_name: account.username.clone(),
        ldap_last_sync_at: None,
        ldap_last_error: None,
        signature_enabled: false,
        signature_html: String::new(),
        signature_on_reply: true,
    }
}

/// 读取账号通道设置（未配置时返回服务商默认值，不写库）
pub(super) fn load_channel_settings(
    state: &AppState,
    account: &MailAccountRow,
) -> Result<MailChannelSettings, String> {
    let db = state
        .mail_db
        .lock()
        .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
    Ok(db
        .get_channel_settings(&account.id)?
        .unwrap_or_else(|| default_channel_settings(account)))
}

/// 按通道设置构造 SMTP 目标
pub(super) fn build_smtp_target(settings: &MailChannelSettings) -> SmtpTarget {
    SmtpTarget {
        host: settings.smtp_host.trim().to_string(),
        port: settings.smtp_port,
        tls_mode: TlsMode::parse(&settings.smtp_tls_mode),
    }
}

/// 按通道设置与凭据构造 SMTP 认证信息（密码与短期 Token 只在内存中出现；OAuth2 会刷新令牌，请在阻塞线程中调用）
pub(super) fn build_smtp_credential(
    account: &MailAccountRow,
    settings: &MailChannelSettings,
    credentials: &MailCredentials,
) -> Result<SmtpCredential, MailCommandError> {
    if account.auth_type == "oauth2" {
        let (access_token, _) = resolve_gmail_access_token_cached(&account.id, credentials, false)
            .map_err(|err| MailCommandError::from(classify_gmail_token_refresh_error(err)))?;
        return Ok(SmtpCredential::OAuth2Bearer {
            email: account.email.clone(),
            access_token,
        });
    }
    let password = credentials
        .password
        .clone()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| MailCommandError::new("auth", "缺少邮箱密码或授权码，请重新填写"))?;
    let login = if settings.smtp_login.trim().is_empty() {
        account.username.clone()
    } else {
        settings.smtp_login.trim().to_string()
    };
    if settings.smtp_auth.eq_ignore_ascii_case("ntlm") {
        Ok(SmtpCredential::Ntlm(
            NtlmIdentity::parse(&login, password).map_err(MailCommandError::from)?,
        ))
    } else {
        Ok(SmtpCredential::Plain {
            username: login,
            password,
        })
    }
}

/// 读取账号的发件 / 地址簿设置（未配置时返回默认值）
#[tauri::command]
pub fn get_mail_channel_settings(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<MailChannelSettings, String> {
    ensure_mail_unlocked(&state, "读取发件与通讯录设置")?;
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
    };
    load_channel_settings(&state, &account)
}

/// 保存账号的发件 / 地址簿设置
#[tauri::command]
pub fn save_mail_channel_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: MailChannelSettings,
) -> Result<MailChannelSettings, String> {
    ensure_mail_unlocked(&state, "保存发件与通讯录设置")?;
    let account_id = settings.account_id.trim().to_string();
    if account_id.is_empty() {
        return Err("缺少账号标识".to_string());
    }
    if settings.signature_html.len() > 4 * 1024 * 1024 {
        return Err("签名图文内容过大，请压缩或裁剪签名图片后再保存（上限 4 MB）".to_string());
    }
    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?;
        db.save_channel_settings(&settings)?;
    }
    let _ = app.emit("state:mail-updated", ());
    Ok(settings)
}

/// 诊断发件通道：连接、TLS、EHLO、认证后立即 QUIT，不投递任何邮件
#[tauri::command]
pub async fn test_smtp_channel(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<smtp_client::SmtpProbeReport, MailCommandError> {
    if mail_privacy_locked(&state) {
        return Err(MailCommandError::new(
            "locked",
            "邮件已锁定，请先解锁后再测试发件通道",
        ));
    }
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| MailCommandError::new("config", "邮箱数据库锁已损坏"))?;
        db.get_account(&account_id)
            .map_err(MailCommandError::from)?
            .ok_or_else(|| MailCommandError::new("config", "未找到对应的邮箱账号"))?
    };
    let credentials = state
        .read_mail_credentials(&account_id)
        .map_err(MailCommandError::from)?;
    if is_exchange_account(&account) {
        let target = build_ews_target(&account).map_err(MailCommandError::from)?;
        let auth = resolve_ews_auth(&account, &credentials).map_err(MailCommandError::from)?;
        let mechanism = auth.auth_type.to_ascii_uppercase();
        let greeting =
            tokio::task::spawn_blocking(move || ews_client::test_connection(&target, &auth))
                .await
                .map_err(|err| {
                    MailCommandError::new("config", format!("Exchange 探测线程异常：{err}"))
                })?
                .map_err(MailCommandError::from)?;
        return Ok(smtp_client::SmtpProbeReport {
            tls: "https".to_string(),
            greeting,
            capabilities: vec!["Exchange EWS (SendAndSaveCopy)".to_string()],
            auth_mechanism: mechanism,
        });
    }

    if is_gmail_api_account(&account) {
        let account_for_persist = account.clone();
        let credentials_for_persist = credentials.clone();
        let (greeting, rotated_refresh) = tokio::task::spawn_blocking(move || {
            run_with_gmail_api_token(&account.id, &credentials, gmail_api::test_connection)
        })
        .await
        .map_err(|err| MailCommandError::new("config", format!("Gmail API 探测线程异常：{err}")))?
        .map_err(MailCommandError::from)?;
        persist_rotated_gmail_refresh_token(
            &state,
            &account_for_persist,
            &credentials_for_persist,
            rotated_refresh,
        );
        return Ok(smtp_client::SmtpProbeReport {
            tls: "https".to_string(),
            greeting,
            capabilities: vec!["Gmail REST API (HTTPS 443)".to_string()],
            auth_mechanism: "OAUTH2".to_string(),
        });
    }

    let settings = load_channel_settings(&state, &account).map_err(MailCommandError::from)?;
    if settings.smtp_host.trim().is_empty() {
        return Err(MailCommandError::new(
            "config",
            "该账号尚未填写 SMTP 服务器地址",
        ));
    }
    let target = build_smtp_target(&settings);

    tokio::task::spawn_blocking(move || {
        let credential = build_smtp_credential(&account, &settings, &credentials)?;
        smtp_client::test_connection(&target, &credential).map_err(MailCommandError::from)
    })
    .await
    .map_err(|err| MailCommandError::new("config", format!("发件通道探测线程异常：{err}")))?
}

/// 发送邮件：组装 MIME → SMTP / EWS 投递 → 写入已发送 → 记录最近联系人
#[tauri::command]
pub async fn send_mail(
    app: AppHandle,
    state: State<'_, AppState>,
    request: SendMailRequest,
) -> Result<SendMailOutcome, MailCommandError> {
    if mail_privacy_locked(&state) {
        return Err(MailCommandError::new(
            "locked",
            "邮件已锁定，请先解锁后再发送",
        ));
    }
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| MailCommandError::new("config", "邮箱数据库锁已损坏"))?;
        db.get_account(&request.account_id)
            .map_err(MailCommandError::from)?
            .ok_or_else(|| MailCommandError::new("config", "未找到对应的邮箱账号"))?
    };
    let credentials = state
        .read_mail_credentials(&request.account_id)
        .map_err(MailCommandError::from)?;
    let is_exchange = is_exchange_account(&account);
    let is_gmail_api = is_gmail_api_account(&account);
    let settings = if is_exchange || is_gmail_api {
        None
    } else {
        let loaded = load_channel_settings(&state, &account).map_err(MailCommandError::from)?;
        if loaded.smtp_host.trim().is_empty() {
            return Err(MailCommandError::new(
                "config",
                "该账号尚未配置 SMTP 发件服务器",
            ));
        }
        Some(loaded)
    };

    let mut attachments = Vec::with_capacity(request.attachments.len());
    for item in &request.attachments {
        let data = BASE64_STANDARD
            .decode(item.data_base64.trim().as_bytes())
            .map_err(|_| {
                MailCommandError::new(
                    "config",
                    format!("附件「{}」不是合法的 base64 数据", item.name),
                )
            })?;
        attachments.push(MailAttachment {
            name: item.name.clone(),
            mime: item.mime.clone(),
            data,
        });
    }

    let domain = account
        .email
        .split_once('@')
        .map(|(_, domain)| domain.to_string())
        .unwrap_or_else(|| "deck-pane.local".to_string());
    // 重试时沿用同一 Message-ID，避免收件人收到重复邮件
    let message_id = request
        .message_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| mime::generate_message_id(&domain));

    let mut inline_images = Vec::with_capacity(request.inline_images.len());
    for item in &request.inline_images {
        if item.content_id.trim().is_empty() {
            return Err(MailCommandError::new("config", "内嵌图片缺少 Content-ID"));
        }
        let data = BASE64_STANDARD
            .decode(item.data_base64.trim().as_bytes())
            .map_err(|_| MailCommandError::new("config", "内嵌图片不是合法的 base64 数据"))?;
        inline_images.push(InlineImage {
            content_id: item.content_id.trim().to_string(),
            mime: item.mime.clone(),
            data,
        });
    }

    let sent_attachment_metas: Vec<MailAttachmentMeta> = attachments
        .iter()
        .enumerate()
        .map(|(idx, item)| MailAttachmentMeta {
            id: format!("local-sent-{idx}"),
            name: item.name.clone(),
            mime: if item.mime.trim().is_empty() {
                "application/octet-stream".to_string()
            } else {
                item.mime.trim().to_string()
            },
            size: item.data.len(),
        })
        .collect();

    let message = OutgoingMessage {
        from: account.email.clone(),
        from_name: account.label.clone(),
        to: request.to.clone(),
        cc: request.cc.clone(),
        bcc: request.bcc.clone(),
        subject: request.subject.clone(),
        body_html: request.body_html.clone(),
        body_text: request.body_text.clone(),
        attachments,
        inline_images,
        message_id: Some(message_id.clone()),
    };

    let (
        accepted_recipients,
        rejected_recipients,
        saved_to_sent,
        sent_folder,
        warning,
        gmail_sent_id,
    ) = if is_exchange {
        let target = build_ews_target(&account).map_err(MailCommandError::from)?;
        let auth = resolve_ews_auth(&account, &credentials).map_err(MailCommandError::from)?;
        let outgoing = message;
        let accepted =
            tokio::task::spawn_blocking(move || ews_client::send_mail(&target, &auth, &outgoing))
                .await
                .map_err(|err| {
                    MailCommandError::new("config", format!("Exchange 发件线程异常：{err}"))
                })?
                .map_err(MailCommandError::from)?;
        (
            accepted,
            Vec::new(),
            true,
            Some("已发送 (Exchange)".to_string()),
            None,
            None,
        )
    } else if is_gmail_api {
        // Gmail API 无独立信封参数，必须写入 Bcc 头（服务端会在投递前剥离 Bcc 头）
        let raw = mime::build_with_options(&message, true).map_err(MailCommandError::from)?;
        let envelope = message.envelope_recipients();
        let account_id_for_send = account.id.clone();
        let credentials_for_send = credentials.clone();
        let (sent_id, rotated_refresh) = tokio::task::spawn_blocking(move || {
            run_with_gmail_api_token(&account_id_for_send, &credentials_for_send, |token| {
                gmail_api::send_mail(token, &raw)
            })
        })
        .await
        .map_err(|err| MailCommandError::new("config", format!("Gmail API 发件线程异常：{err}")))?
        .map_err(MailCommandError::from)?;
        persist_rotated_gmail_refresh_token(&state, &account, &credentials, rotated_refresh);
        let real_sent_id = (!sent_id.trim().is_empty()).then(|| sent_id.trim().to_string());
        (
            envelope,
            Vec::new(),
            true,
            Some("已发送 (Gmail API 443)".to_string()),
            None,
            real_sent_id,
        )
    } else {
        let settings = settings.expect("非 Exchange 分支已加载通道设置");
        let raw = std::sync::Arc::new(mime::build(&message).map_err(MailCommandError::from)?);
        let envelope = message.envelope_recipients();
        let target = build_smtp_target(&settings);
        let from = account.email.clone();

        let send_raw = std::sync::Arc::clone(&raw);
        let account_for_send = account.clone();
        let credentials_for_send = credentials.clone();
        let report = tokio::task::spawn_blocking(move || {
            let credential =
                build_smtp_credential(&account_for_send, &settings, &credentials_for_send)?;
            smtp_client::send(&target, &credential, &from, &envelope, send_raw.as_slice())
                .map_err(MailCommandError::from)
        })
        .await
        .map_err(|err| MailCommandError::new("config", format!("发送线程异常：{err}")))??;

        // QQ / Gmail 的 SMTP 服务器会自动将发出邮件归档到「已发送」，跳过重复 IMAP APPEND
        let (saved, folder, warn) = if presets::preset_for(&account.provider).server_auto_saves_sent
        {
            (true, Some("已发送（服务器自动保存）".to_string()), None)
        } else {
            // 写入「已发送」：失败不影响「已发送成功」的结论，只作为告警返回
            let account_for_append = account.clone();
            let credentials_for_append = credentials.clone();
            let raw_for_append = std::sync::Arc::clone(&raw);
            match tokio::task::spawn_blocking(move || -> Result<String, String> {
                let target = build_imap_target(&account_for_append);
                let auth = resolve_imap_auth(&account_for_append, &credentials_for_append)?;
                imap_client::append_to_sent(&target, &auth, raw_for_append.as_slice())
            })
            .await
            {
                Ok(Ok(folder)) => (true, Some(folder), None),
                Ok(Err(err)) => (
                    false,
                    None,
                    Some(format!("邮件已发出，但写入「已发送」失败：{err}")),
                ),
                Err(err) => (
                    false,
                    None,
                    Some(format!("邮件已发出，但存档线程异常：{err}")),
                ),
            }
        };
        (report.accepted, report.rejected, saved, folder, warn, None)
    };

    // 最近联系人 + 本地即时已发送归档 + 清理草稿
    let now = current_unix_seconds();
    let body_text_cache =
        (!request.body_text.trim().is_empty()).then_some(request.body_text.as_str());
    let body_html_cache =
        (!request.body_html.trim().is_empty()).then_some(request.body_html.as_str());
    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| MailCommandError::new("config", "邮箱数据库锁已损坏"))?;
        let contact_names: std::collections::HashMap<String, String> = db
            .list_contacts(&account.id)
            .unwrap_or_default()
            .into_iter()
            .filter(|row| !row.display_name.trim().is_empty())
            .map(|row| (row.email.trim().to_ascii_lowercase(), row.display_name))
            .collect();
        let mut local_sent_input = build_local_sent_input(
            &account,
            &message_id,
            &request,
            &accepted_recipients,
            &contact_names,
            now,
        );
        // Gmail API 发件直接返回真实远端消息 ID：用真实 remote_id 与稳定 UID 落库，避免占位记录与二次同步冲突
        if let Some(sent_id) = gmail_sent_id {
            local_sent_input.uid = gmail_api::stable_gmail_uid(&sent_id);
            local_sent_input.remote_id = sent_id;
        }
        let _ = db.insert_local_sent_message_with_attachments(
            &account.id,
            &local_sent_input,
            body_text_cache,
            body_html_cache,
            &sent_attachment_metas,
            50,
        );
        for address in &accepted_recipients {
            let _ = db.touch_contact(&account.id, address, "", now);
        }
        if let Some(draft_id) = request.draft_id.as_deref() {
            let _ = db.delete_draft(draft_id);
        }
    }
    let _ = app.emit("state:mail-updated", ());

    Ok(SendMailOutcome {
        message_id,
        accepted: accepted_recipients,
        rejected: rejected_recipients,
        saved_to_sent,
        sent_folder,
        warning,
    })
}
