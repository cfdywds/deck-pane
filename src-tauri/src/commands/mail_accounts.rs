use super::*;

/// 列出全部已绑定邮箱账号（脱敏摘要，不含任何凭据）
#[tauri::command]
pub fn list_mail_accounts(state: State<'_, AppState>) -> Result<Vec<MailAccountSummary>, String> {
    let db = state
        .mail_db
        .lock()
        .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
    let mut summaries: Vec<MailAccountSummary> = Vec::new();
    for account in db.list_accounts()? {
        let unread = db.count_unread(&account.id)?;
        summaries.push(account.to_summary(unread));
    }
    Ok(summaries)
}

/// 新增或更新邮箱账号（凭据加密写入保险箱，元数据写入 SQLite）
#[tauri::command]
pub fn upsert_mail_account(
    app: AppHandle,
    state: State<'_, AppState>,
    input: MailAccountInput,
) -> Result<MailAccountSummary, String> {
    let preset = presets::preset_for(&input.provider);
    let email = input.email.trim().to_string();
    if email.is_empty() {
        return Err("邮箱地址不能为空".to_string());
    }
    let account_id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            format!("mail-{nanos}")
        });

    let protocol = normalize_account_protocol(input.protocol.as_deref(), preset.provider_id);
    let (imap_host, imap_port, tls_mode, auth_type) = if protocol == "exchange" {
        let raw_host = input
            .imap_host
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| "请填写 Exchange 服务器地址（如 mail.company.com）".to_string())?;
        let tls_mode = if input
            .tls_mode
            .as_deref()
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("ssl_no_host"))
        {
            "ssl_no_host".to_string()
        } else {
            "ssl".to_string()
        };
        let parsed = ews_client::parse_ews_target_with_tls(
            raw_host,
            input.imap_port.unwrap_or(ews_client::DEFAULT_EWS_PORT),
            &tls_mode,
        )?;
        let auth_type = if input.auth_type.trim().eq_ignore_ascii_case("basic") {
            "basic".to_string()
        } else {
            "ntlm".to_string()
        };
        (parsed.host, parsed.port, tls_mode, auth_type)
    } else {
        let tls_mode = input
            .tls_mode
            .as_deref()
            .map(TlsMode::parse)
            .unwrap_or(preset.tls_mode);
        let imap_host = input
            .imap_host
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .or_else(|| (!preset.imap_host.is_empty()).then(|| preset.imap_host.to_string()))
            .ok_or_else(|| "请填写企业邮箱的 IMAP 主机地址（如 mail.company.com）".to_string())?;
        let imap_port = input
            .imap_port
            .filter(|port| *port > 0)
            .unwrap_or(tls_mode.default_port());
        let auth_type =
            if input.auth_type.trim().eq_ignore_ascii_case("oauth2") && preset.supports_oauth {
                "oauth2".to_string()
            } else {
                "password".to_string()
            };
        (imap_host, imap_port, tls_mode.id().to_string(), auth_type)
    };
    let webmail_url = {
        let resolved =
            presets::resolve_webmail_url(preset.provider_id, input.webmail_url.as_deref());
        if resolved.is_empty() && preset.provider_id == "enterprise" {
            presets::infer_webmail_url_from_email(&email).unwrap_or_default()
        } else {
            resolved
        }
    };
    let color = input
        .color
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| preset.color_hex.to_string());
    let username = input
        .username
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| email.clone());

    let existing = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
    };

    // 合并凭据：未提交新密文时保留既有加密凭据，避免编辑别名时丢失密码
    let mut credentials = state
        .read_mail_credentials_optional(&account_id)?
        .unwrap_or_default();
    if let Some(secret) = input
        .secret
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        credentials.password = Some(secret.to_string());
    }
    if let Some(client_id) = input
        .oauth_client_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        credentials.oauth_client_id = Some(client_id.to_string());
    }
    if let Some(client_secret) = input
        .oauth_client_secret
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        credentials.oauth_client_secret = Some(client_secret.to_string());
    }
    if auth_type != "oauth2" && !credentials.has_password() {
        return Err("请填写邮箱密码或授权码（将加密保存至本地保险箱）".to_string());
    }

    let row = MailAccountRow {
        id: account_id.clone(),
        provider: preset.provider_id.to_string(),
        protocol,
        label: resolve_account_label(&input.label, &preset),
        email,
        username,
        imap_host,
        imap_port,
        tls_mode,
        auth_type,
        webmail_url,
        color,
        enabled: input.enabled.unwrap_or(true),
        last_sync_at: existing.as_ref().and_then(|item| item.last_sync_at),
        last_error: existing.as_ref().and_then(|item| item.last_error.clone()),
        sort_order: existing
            .as_ref()
            .map(|item| item.sort_order)
            .unwrap_or_else(current_unix_seconds),
    };

    // 先写加密凭据：保险箱锁定时立即拒绝，避免元数据与凭据状态不一致
    state.save_mail_credentials(&row, &credentials)?;
    invalidate_gmail_token_cache(&row.id);

    let summary = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.upsert_account(&row)?;
        if let Some(mut channel) = db.get_channel_settings(&row.id)? {
            let old_username = existing.as_ref().map(|item| item.username.as_str());
            let mut changed = false;
            if channel.smtp_login.trim().is_empty()
                || old_username.is_some_and(|old| channel.smtp_login.trim() == old)
            {
                channel.smtp_login = row.username.clone();
                changed = true;
            }
            if channel.ldap_bind_name.trim().is_empty()
                || old_username.is_some_and(|old| channel.ldap_bind_name.trim() == old)
            {
                channel.ldap_bind_name = row.username.clone();
                changed = true;
            }
            if changed {
                db.save_channel_settings(&channel)?;
            }
        }
        row.to_summary(db.count_unread(&row.id)?)
    };
    let _ = app.emit("state:mail-updated", ());
    // 凭据以 mail:<id> 写入保险箱，必须同时通知保险箱卡片刷新（双态同步）
    let _ = app.emit("state:vault-updated", ());
    Ok(summary)
}

/// 删除邮箱账号与其本地缓存，并同步清理保险箱中的加密凭据
#[tauri::command]
pub fn delete_mail_account(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
) -> Result<(), String> {
    // 先删凭据：保险箱锁定时中止操作，避免留下无法清理的残留密文
    state.delete_mail_credentials(&account_id)?;
    invalidate_gmail_token_cache(&account_id);
    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.delete_account(&account_id)?;
    }
    let _ = app.emit("state:mail-updated", ());
    // 同步清理了保险箱条目，需一并通知保险箱卡片
    let _ = app.emit("state:vault-updated", ());
    Ok(())
}

/// 测试邮箱账号 IMAP 连接；未保存的草稿可用表单里的授权码直接测试且不落盘
#[tauri::command]
pub async fn test_mail_connection(
    state: State<'_, AppState>,
    account_id: Option<String>,
    draft: Option<MailConnectionDraft>,
) -> Result<String, String> {
    // 草稿 / 编辑态表单测试：优先使用表单参数；编辑已保存账号时若未重新填密码则回退保险箱原密码
    let editing_id = account_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string);
    if let Some(draft) = draft {
        let preset = presets::preset_for(&draft.provider);
        let provider_id = preset.provider_id.to_string();
        let protocol = normalize_account_protocol(draft.protocol.as_deref(), &provider_id);
        let email = draft.email.trim().to_string();
        if email.is_empty() {
            return Err("请先填写邮箱地址再测试连接".to_string());
        }
        let username = draft
            .username
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| email.clone());
        // Gmail OAuth2 表单测试：已保存账号按当前表单参数 + 保险箱 OAuth2 Refresh Token 换票测试
        if draft.auth_type.trim().eq_ignore_ascii_case("oauth2") {
            let id = editing_id.ok_or_else(|| {
                "Gmail OAuth2 账号请先点击「保存账号」并完成「Gmail 授权」后再测试连接".to_string()
            })?;
            let mut account = {
                let db = state
                    .mail_db
                    .lock()
                    .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
                db.get_account(&id)?
                    .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
            };
            // 叠加表单中未保存的改动（含密码模式切换为 oauth2、主机/端口/加密方式调整）
            account.provider = provider_id.clone();
            account.email = email;
            account.username = username;
            account.auth_type = "oauth2".to_string();
            if let Some(host) = draft
                .imap_host
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                account.imap_host = host.to_string();
            } else if account.imap_host.trim().is_empty() && !preset.imap_host.is_empty() {
                account.imap_host = preset.imap_host.to_string();
            }
            if let Some(tls_mode) = draft
                .tls_mode
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                account.tls_mode = TlsMode::parse(tls_mode).id().to_string();
            }
            if let Some(port) = draft.imap_port.filter(|port| *port > 0) {
                account.imap_port = port;
            }
            let credentials = state.read_mail_credentials(&id)?;
            let account_for_persist = account.clone();
            let credentials_for_persist = credentials.clone();
            let (greeting, rotated_refresh) = tokio::task::spawn_blocking(move || {
                if is_gmail_api_account(&account) {
                    run_with_gmail_api_token(&account.id, &credentials, gmail_api::test_connection)
                        .map_err(|err| err.message)
                } else {
                    let target = build_imap_target(&account);
                    let auth = resolve_imap_auth(&account, &credentials)?;
                    imap_client::test_connection(&target, &auth)
                        .map(|msg| (msg, None))
                        .map_err(|err| presets::with_provider_hint(&account.provider, &err))
                }
            })
            .await
            .map_err(|err| format!("Gmail 连接测试线程异常: {err}"))??;
            persist_rotated_gmail_refresh_token(
                &state,
                &account_for_persist,
                &credentials_for_persist,
                rotated_refresh,
            );
            return Ok(greeting);
        }
        let secret = match draft
            .secret
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            Some(value) => value.to_string(),
            None => {
                let id = editing_id
                    .clone()
                    .ok_or_else(|| "请先填写密码 / 授权码，或保存账号后再测试连接".to_string())?;
                let saved = state.read_mail_credentials(&id)?;
                saved
                    .password
                    .filter(|value| !value.trim().is_empty())
                    .ok_or_else(|| "未保存账号密码，请重新填写后再测试".to_string())?
            }
        };

        if protocol == "exchange" {
            let raw_host = draft
                .imap_host
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .ok_or_else(|| "请先填写 Exchange 服务器地址（如 mail.company.com）".to_string())?;
            let tls_mode = draft.tls_mode.as_deref().unwrap_or("ssl");
            let target = ews_client::parse_ews_target_with_tls(
                raw_host,
                draft.imap_port.unwrap_or(ews_client::DEFAULT_EWS_PORT),
                tls_mode,
            )?;
            let auth = EwsAuth {
                login: username,
                password: secret,
                auth_type: if draft.auth_type.trim().eq_ignore_ascii_case("basic") {
                    "basic".to_string()
                } else {
                    "ntlm".to_string()
                },
            };
            return tokio::task::spawn_blocking(move || {
                ews_client::test_connection(&target, &auth)
            })
            .await
            .map_err(|err| format!("Exchange 连接测试线程异常: {err}"))?;
        }

        let tls_mode = draft
            .tls_mode
            .as_deref()
            .map(TlsMode::parse)
            .unwrap_or(preset.tls_mode);
        let host = draft
            .imap_host
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .or_else(|| (!preset.imap_host.is_empty()).then(|| preset.imap_host.to_string()))
            .ok_or_else(|| "请先填写企业邮箱的 IMAP 主机地址（如 mail.company.com）".to_string())?;
        let port = draft
            .imap_port
            .filter(|port| *port > 0)
            .unwrap_or(tls_mode.default_port());
        let target = ImapTarget {
            provider: provider_id.clone(),
            email,
            username,
            host,
            port,
            tls_mode,
        };
        return tokio::task::spawn_blocking(move || {
            imap_client::test_connection(&target, &ImapAuth::password(secret))
                .map_err(|err| presets::with_provider_hint(&provider_id, &err))
        })
        .await
        .map_err(|err| format!("IMAP 连接测试线程异常: {err}"))?;
    }

    // 已保存账号测试：读取保险箱中的加密凭据
    let account_id =
        editing_id.ok_or_else(|| "请先填写密码 / 授权码，或保存账号后再测试连接".to_string())?;
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
    };
    let credentials = state.read_mail_credentials(&account_id)?;

    if is_exchange_account(&account) {
        return tokio::task::spawn_blocking(move || {
            let target = build_ews_target(&account)?;
            let auth = resolve_ews_auth(&account, &credentials)?;
            ews_client::test_connection(&target, &auth)
        })
        .await
        .map_err(|err| format!("Exchange 连接测试线程异常: {err}"))?;
    }

    if is_gmail_api_account(&account) {
        let account_for_persist = account.clone();
        let credentials_for_persist = credentials.clone();
        let (greeting, rotated_refresh) = tokio::task::spawn_blocking(move || {
            run_with_gmail_api_token(&account.id, &credentials, gmail_api::test_connection)
                .map_err(|err| err.message)
        })
        .await
        .map_err(|err| format!("Gmail API 连接测试线程异常: {err}"))??;
        persist_rotated_gmail_refresh_token(
            &state,
            &account_for_persist,
            &credentials_for_persist,
            rotated_refresh,
        );
        return Ok(greeting);
    }

    tokio::task::spawn_blocking(move || {
        let target = build_imap_target(&account);
        let auth = resolve_imap_auth(&account, &credentials)?;
        imap_client::test_connection(&target, &auth)
            .map_err(|err| presets::with_provider_hint(&account.provider, &err))
    })
    .await
    .map_err(|err| format!("IMAP 连接测试线程异常: {err}"))?
}

/// 解析本次 Gmail OAuth2 授权使用的 `(client_id, client_secret)`：
/// 仅当沿用同一个已保存 Client ID（或入参留空）时，才回退复用旧 Client Secret，
/// 避免更换新 Client ID 后误把旧 Secret 错配给新客户端。
pub(super) fn resolve_oauth_client_pair(
    provided_id: &str,
    provided_secret: Option<&str>,
    saved: &MailCredentials,
) -> Result<(String, Option<String>), String> {
    let saved_id = saved
        .oauth_client_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let trimmed_id = provided_id.trim();
    let (client_id, changed_client_id) = if !trimmed_id.is_empty() {
        let changed = saved_id.is_some_and(|existing| existing != trimmed_id);
        (trimmed_id.to_string(), changed)
    } else {
        let existing =
            saved_id.ok_or_else(|| "请填写 Google Cloud Desktop 客户端 Client ID".to_string())?;
        (existing.to_string(), false)
    };

    let provided_secret = provided_secret
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let client_secret = if provided_secret.is_some() || changed_client_id {
        provided_secret
    } else {
        saved
            .oauth_client_secret
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    Ok((client_id, client_secret))
}

/// 按 Google 授权结果同步回写账号元数据（强制切为 `oauth2` 并在邮箱不一致时同步地址与登录名）
pub(super) fn apply_gmail_oauth_account_update(
    account: &MailAccountRow,
    authorized_email: &str,
) -> MailAccountRow {
    let mut updated = account.clone();
    updated.auth_type = "oauth2".to_string();
    let authorized_email = authorized_email.trim();
    if !authorized_email.is_empty() && !updated.email.eq_ignore_ascii_case(authorized_email) {
        let old_email = updated.email.clone();
        updated.email = authorized_email.to_string();
        if updated.username.trim().is_empty() || updated.username.eq_ignore_ascii_case(&old_email) {
            updated.username = authorized_email.to_string();
        }
        if updated.label.trim().is_empty() || updated.label.eq_ignore_ascii_case(&old_email) {
            updated.label = authorized_email.to_string();
        }
    }
    updated
}

/// 发起 Gmail OAuth2 浏览器授权（Loopback + PKCE），仅回传授权邮箱地址
#[tauri::command]
pub async fn start_gmail_oauth(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    client_id: String,
    client_secret: Option<String>,
) -> Result<GmailOAuthResult, String> {
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
    };
    if account.provider != "gmail" {
        return Err("仅 Gmail 账号支持 OAuth2 浏览器授权".to_string());
    }
    let mut credentials = state
        .read_mail_credentials_optional(&account_id)?
        .unwrap_or_default();
    let (client_id, client_secret) =
        resolve_oauth_client_pair(&client_id, client_secret.as_deref(), &credentials)?;

    let grant = {
        let client_id = client_id.clone();
        let client_secret = client_secret.clone();
        tokio::task::spawn_blocking(move || {
            oauth_gmail::run_loopback_authorization(&client_id, client_secret.as_deref())
        })
        .await
        .map_err(|err| format!("Gmail 授权线程异常: {err}"))??
    };

    credentials.oauth_client_id = Some(client_id);
    credentials.oauth_client_secret = client_secret;
    if let Some(refresh_token) = grant.refresh_token {
        credentials.oauth_refresh_token = Some(refresh_token);
    }
    if !credentials.has_refresh_token() {
        return Err("Google 未返回刷新令牌，请重新发起授权".to_string());
    }

    // 同步 auth_type 与真实授权邮箱，确保发件人地址与 XOAUTH2 身份一致
    let updated_account = apply_gmail_oauth_account_update(&account, &grant.email);

    state.save_mail_credentials(&updated_account, &credentials)?;
    invalidate_gmail_token_cache(&updated_account.id);
    if updated_account.email != account.email
        || updated_account.username != account.username
        || updated_account.label != account.label
        || updated_account.auth_type != account.auth_type
    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.upsert_account(&updated_account)?;
        if updated_account.username != account.username {
            if let Some(mut channel) = db.get_channel_settings(&updated_account.id)? {
                if channel.smtp_login.trim().is_empty()
                    || channel
                        .smtp_login
                        .trim()
                        .eq_ignore_ascii_case(&account.username)
                {
                    channel.smtp_login = updated_account.username.clone();
                    db.save_channel_settings(&channel)?;
                }
            }
        }
    }

    let _ = app.emit("state:mail-updated", ());
    // refresh_token 写入保险箱条目，需通知保险箱卡片
    let _ = app.emit("state:vault-updated", ());
    Ok(GmailOAuthResult {
        email: grant.email,
        authorized: true,
    })
}
