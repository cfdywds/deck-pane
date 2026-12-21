use super::*;

/// 草稿写入参数
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailDraftInput {
    /// 草稿 ID（为空表示新建）
    #[serde(default)]
    pub id: Option<String>,
    /// 所属账号
    pub account_id: String,
    /// 收件人
    #[serde(default)]
    pub to_addrs: Vec<String>,
    /// 抄送
    #[serde(default)]
    pub cc_addrs: Vec<String>,
    /// 密送
    #[serde(default)]
    pub bcc_addrs: Vec<String>,
    /// 主题
    #[serde(default)]
    pub subject: String,
    /// 富文本正文
    #[serde(default)]
    pub body_html: String,
    /// 纯文本正文
    #[serde(default)]
    pub body_text: String,
}

/// 列出草稿（可选按账号过滤）
#[tauri::command]
pub fn list_mail_drafts(
    state: State<'_, AppState>,
    account_id: Option<String>,
) -> Result<Vec<MailDraft>, String> {
    ensure_mail_unlocked(&state, "查看草稿")?;
    let db = state
        .mail_db
        .lock()
        .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
    db.list_drafts(account_id.as_deref())
}

/// 保存草稿（新建或覆盖），返回落库后的完整草稿
#[tauri::command]
pub fn save_mail_draft(
    app: AppHandle,
    state: State<'_, AppState>,
    draft: MailDraftInput,
) -> Result<MailDraft, String> {
    ensure_mail_unlocked(&state, "保存草稿")?;
    let now = current_unix_seconds();
    let id = draft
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
            format!("draft-{nanos}")
        });
    let created_at = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_draft(&id)?
            .map(|item| item.created_at)
            .unwrap_or(now)
    };
    let record = MailDraft {
        id: id.clone(),
        account_id: draft.account_id,
        to_addrs: draft.to_addrs,
        cc_addrs: draft.cc_addrs,
        bcc_addrs: draft.bcc_addrs,
        subject: draft.subject,
        body_html: draft.body_html,
        body_text: draft.body_text,
        created_at,
        updated_at: now,
    };
    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.upsert_draft(&record)?;
    }
    let _ = app.emit("state:mail-updated", ());
    Ok(record)
}

/// 删除草稿
#[tauri::command]
pub fn delete_mail_draft(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    ensure_mail_unlocked(&state, "删除草稿")?;
    let removed = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.delete_draft(&id)?
    };
    let _ = app.emit("state:mail-updated", ());
    Ok(removed)
}

/// 诊断 LDAP 地址簿通道
#[tauri::command]
pub async fn test_ldap_connection(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<String, String> {
    if mail_privacy_locked(&state) {
        return Err("邮件已锁定，请先解锁后再测试通讯录".to_string());
    }
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
    };
    let settings = load_channel_settings(&state, &account)?;
    if settings.ldap_host.trim().is_empty() || settings.ldap_base_dn.trim().is_empty() {
        return Err("请先填写 LDAP 主机与基准 DN".to_string());
    }
    let credentials = state.read_mail_credentials(&account_id)?;
    let password = credentials
        .password
        .clone()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "缺少邮箱密码，无法绑定 LDAP".to_string())?;
    let bind_name = if settings.ldap_bind_name.trim().is_empty() {
        account.username.clone()
    } else {
        settings.ldap_bind_name.trim().to_string()
    };
    let target = ldap_client::LdapTarget {
        host: settings.ldap_host.trim().to_string(),
        port: settings.ldap_port,
        base_dn: settings.ldap_base_dn.trim().to_string(),
    };
    match tokio::time::timeout(
        std::time::Duration::from_secs(30),
        ldap_client::test_connection(&target, &bind_name, &password),
    )
    .await
    {
        Ok(result) => result,
        Err(_) => Err("LDAP 连接超时（30 秒）".to_string()),
    }
}

/// 同步通讯录：Exchange 账号同步 EWS 个人联系人；标准账号按 LDAP 首次全量 + 之后 uSNChanged 增量
#[tauri::command]
pub async fn sync_contacts(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
) -> Result<ContactSyncSummary, String> {
    ensure_mail_unlocked(&state, "同步通讯录")?;
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
    };

    if is_exchange_account(&account) {
        let credentials = state.read_mail_credentials(&account_id)?;
        let target = build_ews_target(&account)?;
        let auth = resolve_ews_auth(&account, &credentials)?;
        let fetched = match tokio::task::spawn_blocking(move || {
            ews_client::fetch_personal_contacts(&target, &auth)
        })
        .await
        {
            Ok(Ok(list)) => list,
            Ok(Err(err)) => {
                record_ldap_error(&state, &account_id, &err);
                return Err(err);
            }
            Err(err) => {
                let msg = format!("Exchange 联系人同步线程异常: {err}");
                record_ldap_error(&state, &account_id, &msg);
                return Err(msg);
            }
        };
        let now = current_unix_seconds();
        let rows: Vec<ContactRow> = fetched
            .iter()
            .map(|contact| ews_contact_to_row(&account_id, contact, "ews", now))
            .collect();
        let total = {
            let db = state
                .mail_db
                .lock()
                .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
            if db.get_channel_settings(&account_id)?.is_none() {
                db.save_channel_settings(&default_channel_settings(&account))?;
            }
            db.replace_contacts_by_source(&account_id, "ews", &rows)?;
            db.record_ldap_sync(&account_id, Some(now), None)?;
            db.count_contacts(&account_id)?
        };
        let _ = app.emit("state:contacts-updated", ());
        return Ok(ContactSyncSummary {
            total,
            fetched: rows.len() as u32,
            incremental: false,
            last_sync_at: Some(now),
        });
    }

    let settings = load_channel_settings(&state, &account)?;
    if settings.ldap_host.trim().is_empty() || settings.ldap_base_dn.trim().is_empty() {
        return Err("请先在「通讯录」中填写 LDAP 主机与基准 DN".to_string());
    }
    let credentials = state.read_mail_credentials(&account_id)?;
    let password = credentials
        .password
        .clone()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "缺少邮箱密码，无法绑定 LDAP".to_string())?;
    let bind_name = if settings.ldap_bind_name.trim().is_empty() {
        account.username.clone()
    } else {
        settings.ldap_bind_name.trim().to_string()
    };
    let since_usn = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.max_contact_usn(&account_id)?
    };
    let target = ldap_client::LdapTarget {
        host: settings.ldap_host.trim().to_string(),
        port: settings.ldap_port,
        base_dn: settings.ldap_base_dn.trim().to_string(),
    };

    let fetched = match tokio::time::timeout(
        std::time::Duration::from_secs(180),
        ldap_client::fetch_contacts(&target, &bind_name, &password, since_usn),
    )
    .await
    {
        Ok(Ok(contacts)) => contacts,
        Ok(Err(err)) => {
            record_ldap_error(&state, &account_id, &err);
            return Err(err);
        }
        Err(_) => {
            let err = "LDAP 同步超时（180 秒）".to_string();
            record_ldap_error(&state, &account_id, &err);
            return Err(err);
        }
    };

    let now = current_unix_seconds();
    let rows: Vec<ContactRow> = fetched
        .iter()
        .map(|contact| ContactRow {
            id: format!("{account_id}:{}", contact.email.to_ascii_lowercase()),
            account_id: account_id.clone(),
            email: contact.email.clone(),
            display_name: contact.display_name.clone(),
            department: contact.department.clone(),
            title: contact.title.clone(),
            phone: contact.phone.clone(),
            mobile: contact.mobile.clone(),
            office: contact.office.clone(),
            source: "ldap".to_string(),
            usn: contact.usn,
            hit_count: 0,
            updated_at: now,
        })
        .collect();

    let total = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        if db.get_channel_settings(&account_id)?.is_none() {
            db.save_channel_settings(&default_channel_settings(&account))?;
        }
        if since_usn.is_none() {
            db.replace_ldap_contacts(&account_id, &rows)?;
        } else {
            db.upsert_ldap_contacts(&rows)?;
        }
        db.record_ldap_sync(&account_id, Some(now), None)?;
        db.count_contacts(&account_id)?
    };
    let _ = app.emit("state:contacts-updated", ());
    Ok(ContactSyncSummary {
        total,
        fetched: rows.len() as u32,
        incremental: since_usn.is_some(),
        last_sync_at: Some(now),
    })
}

/// 按关键词即时查询 Exchange GAL 全局地址簿（EWS ResolveNames）并缓存进本地 contacts
#[tauri::command]
pub async fn resolve_exchange_contacts(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    query: String,
) -> Result<Vec<ContactRow>, String> {
    ensure_mail_unlocked(&state, "搜索企业通讯录")?;
    let trimmed = query.trim().to_string();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
    };
    if !is_exchange_account(&account) {
        return Ok(Vec::new());
    }
    let credentials = state.read_mail_credentials(&account_id)?;
    let target = build_ews_target(&account)?;
    let auth = resolve_ews_auth(&account, &credentials)?;
    let resolved = match tokio::time::timeout(
        std::time::Duration::from_secs(15),
        tokio::task::spawn_blocking(move || ews_client::resolve_names(&target, &auth, &trimmed)),
    )
    .await
    {
        Ok(Ok(res)) => res?,
        Ok(Err(err)) => return Err(format!("Exchange 通讯录解析线程异常：{err}")),
        Err(_) => return Err("Exchange 企业通讯录查询超时（15 秒）".to_string()),
    };
    let now = current_unix_seconds();
    let rows: Vec<ContactRow> = resolved
        .iter()
        .map(|contact| ews_contact_to_row(&account_id, contact, "ews_gal", now))
        .collect();
    if !rows.is_empty() {
        {
            let db = state
                .mail_db
                .lock()
                .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
            db.upsert_contacts(&rows)?;
        }
        let _ = app.emit("state:contacts-updated", ());
    }
    Ok(rows)
}

/// 读取通讯录（前端在内存里做拼音检索）
#[tauri::command]
pub fn query_contacts(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Vec<ContactRow>, String> {
    ensure_mail_unlocked(&state, "读取通讯录")?;
    let db = state
        .mail_db
        .lock()
        .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
    let mut contacts = db.list_contacts(&account_id)?;
    contacts.truncate(5000);
    Ok(contacts)
}

/// 记录通讯录同步失败原因（不覆盖上次成功时间）
pub(super) fn record_ldap_error(state: &AppState, account_id: &str, message: &str) {
    if let Ok(db) = state.mail_db.lock() {
        let _ = db.record_ldap_sync(account_id, None, Some(message));
    }
}
