use super::*;

/// 并发同步指定账号（或全部启用账号）邮件，单账号失败仅记录 `lastError`
/// （隐私锁锁定期间仍允许后台同步收件箱以刷新未读提醒，仅保险箱未解密时拒止）
#[tauri::command]
pub async fn sync_mail_accounts(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: Option<String>,
    limit: u32,
    folder: Option<String>,
) -> Result<MailOverviewResponse, String> {
    let limit = presets::normalize_fetch_limit(limit);
    let privacy_locked = mail_privacy_locked(&state);
    // 隐私锁期间后台同步仅拉取收件箱，避免额外拉取「已发送」带宽；返回值也会由 build_mail_overview_in_folder 脱敏清空消息列表
    let target_folder = if privacy_locked {
        "inbox"
    } else {
        normalize_mail_folder(folder.as_deref())
    };
    if let Some(reason) = state.mail_locked_reason() {
        return Err(format!("保险箱已锁定，请先解锁后再同步邮箱: {reason}"));
    }

    let accounts: Vec<MailAccountRow> = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        match account_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
        {
            Some(id) => db.get_account(id)?.into_iter().collect(),
            None => db
                .list_accounts()?
                .into_iter()
                .filter(|row| row.enabled)
                .collect(),
        }
    };
    if accounts.is_empty() {
        return build_mail_overview_in_folder(&state, limit, Some(target_folder));
    }

    // 凭据读取失败的账号单独记录错误，不阻断其它账号同步
    let mut jobs: Vec<(MailAccountRow, MailCredentials)> = Vec::new();
    for account in accounts {
        match state.read_mail_credentials(&account.id) {
            Ok(credentials) => jobs.push((account, credentials)),
            Err(err) => {
                let db = state
                    .mail_db
                    .lock()
                    .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
                db.record_sync_result(&account.id, None, Some(&err))?;
            }
        }
    }

    struct FolderSyncOutcome {
        inputs: Vec<MailMessageInput>,
        complete: bool,
        warning: Option<String>,
    }

    let semaphore = Arc::new(tokio::sync::Semaphore::new(MAIL_SYNC_MAX_CONCURRENCY));
    let mut tasks = tokio::task::JoinSet::new();
    for (account, credentials) in jobs {
        let permit = semaphore
            .clone()
            .acquire_owned()
            .await
            .map_err(|err| format!("邮箱同步并发控制失败: {err}"))?;
        let folder_for_job = target_folder.to_string();
        let account_id_for_job = account.id.clone();
        let skip_imap_hint = is_exchange_account(&account) || is_gmail_api_account(&account);
        let provider_for_job = account.provider.clone();
        let account_for_persist = account.clone();
        let credentials_for_persist = credentials.clone();
        tasks.spawn(async move {
            let _permit = permit;
            let blocking = tokio::task::spawn_blocking(move || {
                let outcome: Result<(FolderSyncOutcome, Option<String>), String> =
                    if is_exchange_account(&account) {
                        build_ews_target(&account)
                            .and_then(|target| {
                                resolve_ews_auth(&account, &credentials).map(|auth| (target, auth))
                            })
                            .and_then(|(target, auth)| {
                                ews_client::fetch_recent_in_folder(
                                    &target,
                                    &auth,
                                    &folder_for_job,
                                    limit,
                                )
                            })
                            .map(|fetched| {
                                (
                                    FolderSyncOutcome {
                                        inputs: fetched
                                            .records
                                            .iter()
                                            .map(ews_to_message_input)
                                            .collect(),
                                        complete: fetched.complete,
                                        warning: fetched.first_error,
                                    },
                                    None,
                                )
                            })
                    } else if is_gmail_api_account(&account) {
                        run_with_gmail_api_token(&account.id, &credentials, |token| {
                            gmail_api::fetch_recent_in_folder(token, &folder_for_job, limit)
                        })
                        .map_err(|err| err.message)
                        .map(|(fetched, rotated)| {
                            (
                                FolderSyncOutcome {
                                    inputs: fetched
                                        .records
                                        .iter()
                                        .map(gmail_to_message_input)
                                        .collect(),
                                    complete: fetched.complete,
                                    warning: fetched.first_error,
                                },
                                rotated,
                            )
                        })
                    } else {
                        let target = build_imap_target(&account);
                        resolve_imap_auth(&account, &credentials)
                            .and_then(|auth| {
                                imap_client::fetch_recent_in_folder(
                                    &target,
                                    &auth,
                                    &folder_for_job,
                                    limit,
                                )
                            })
                            .map(|messages| {
                                (
                                    FolderSyncOutcome {
                                        inputs: messages.iter().map(to_message_input).collect(),
                                        complete: true,
                                        warning: None,
                                    },
                                    None,
                                )
                            })
                    };
                outcome
            })
            .await;
            let outcome = match blocking {
                Ok(result) => result,
                Err(join_err) => Err(format!("邮件同步线程异常中止: {join_err}")),
            };
            (
                account_id_for_job,
                account_for_persist,
                credentials_for_persist,
                skip_imap_hint,
                provider_for_job,
                outcome,
            )
        });
    }

    while let Some(joined) = tasks.join_next().await {
        let Ok((account_id, account_row, credentials_row, skip_imap_hint, provider, outcome)) =
            joined
        else {
            continue;
        };
        match outcome {
            Ok((sync_outcome, rotated_refresh)) => {
                persist_rotated_gmail_refresh_token(
                    &state,
                    &account_row,
                    &credentials_row,
                    rotated_refresh,
                );
                let db = state
                    .mail_db
                    .lock()
                    .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
                if sync_outcome.complete {
                    db.sync_messages_in_folder(
                        &account_id,
                        target_folder,
                        &sync_outcome.inputs,
                        limit as usize,
                    )?;
                    db.record_sync_result(&account_id, Some(current_unix_seconds()), None)?;
                } else {
                    // 批量拉取存在非 404 失败（如限流/超时/服务端忙）：严禁执行 prune 清空其余缓存，仅增量合并
                    db.upsert_messages_in_folder(
                        &account_id,
                        target_folder,
                        &sync_outcome.inputs,
                        limit as usize,
                    )?;
                    db.record_sync_result(
                        &account_id,
                        Some(current_unix_seconds()),
                        sync_outcome.warning.as_deref(),
                    )?;
                }
            }
            Err(err) => {
                let db = state
                    .mail_db
                    .lock()
                    .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
                let hinted = if skip_imap_hint {
                    err
                } else {
                    presets::with_provider_hint(&provider, &err)
                };
                db.record_sync_result(&account_id, None, Some(&hinted))?;
            }
        }
    }

    let _ = app.emit("state:mail-updated", ());
    build_mail_overview_in_folder(&state, limit, Some(target_folder))
}

/// 从本地 SQLite 快速读取邮箱总览（未读聚合与最新邮件头）
#[tauri::command]
pub fn query_mail_overview(
    state: State<'_, AppState>,
    limit_per_account: u32,
    folder: Option<String>,
) -> Result<MailOverviewResponse, String> {
    build_mail_overview_in_folder(&state, limit_per_account, folder.as_deref())
}

/// 读取邮件正文详情（缓存命中直接返回，未命中按需连 IMAP / EWS 抓取并回写缓存）
#[tauri::command]
pub async fn read_mail_detail(
    state: State<'_, AppState>,
    account_id: String,
    uid: u32,
    folder: Option<String>,
) -> Result<MailMessageDetail, String> {
    if mail_privacy_locked(&state) {
        return Err("邮件已锁定，请先解锁后再查看正文".to_string());
    }
    let folder = normalize_mail_folder(folder.as_deref()).to_string();
    let cached = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.read_detail_in_folder(&account_id, &folder, uid)?
    };
    let detail = cached.ok_or_else(|| "本地缓存中未找到该邮件，请先同步邮箱".to_string())?;
    // 正文缓存命中即返回；但旧版本缓存里的 cid: 内嵌图片引用无法渲染，
    // 命中带 cid: 的 HTML 时按未命中处理并重新拉取，实现平滑自愈。
    if !mail_body_needs_refresh(&detail) {
        return Ok(detail);
    }

    let (account, remote_id, is_local_sent) = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        let account = db
            .get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?;
        let remote_id = db.read_remote_id_in_folder(&account_id, &folder, uid)?;
        let is_local_sent = db.is_local_sent_in_folder(&account_id, &folder, uid)?;
        (account, remote_id, is_local_sent)
    };
    // 刚发出的本地已发送占位记录（尚未从远端同步到真实 ID）直接返回本地缓存详情，不再强制拉远端报错
    if is_local_sent {
        return Ok(detail);
    }
    let credentials = state.read_mail_credentials(&account_id)?;
    let account_for_persist = account.clone();
    let credentials_for_persist = credentials.clone();
    let provider = account.provider.clone();
    let folder_for_fetch = folder.clone();
    let (body, rotated_refresh) = tokio::task::spawn_blocking(move || {
        if is_exchange_account(&account) {
            let item_id = remote_id
                .ok_or_else(|| "缺少 Exchange 邮件 ItemId，请先刷新同步邮箱".to_string())?;
            let target = build_ews_target(&account)?;
            let auth = resolve_ews_auth(&account, &credentials)?;
            ews_client::fetch_body(&target, &auth, &item_id).map(|b| (b, None))
        } else if is_gmail_api_account(&account) {
            let msg_id = remote_id
                .ok_or_else(|| "缺少 Gmail 邮件 ID，请先点击「收件」同步最新列表".to_string())?;
            run_with_gmail_api_token(&account.id, &credentials, |token| {
                gmail_api::fetch_body(token, &msg_id)
            })
            .map_err(|err| err.message)
        } else {
            let target = build_imap_target(&account);
            let auth = resolve_imap_auth(&account, &credentials)?;
            imap_client::fetch_body_in_folder(&target, &auth, &folder_for_fetch, uid)
                .map(|b| (b, None))
                .map_err(|err| presets::with_provider_hint(&provider, &err))
        }
    })
    .await
    .map_err(|err| format!("邮件正文拉取线程异常: {err}"))??;
    persist_rotated_gmail_refresh_token(
        &state,
        &account_for_persist,
        &credentials_for_persist,
        rotated_refresh,
    );

    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.save_body_and_attachments_cache_in_folder(
            &account_id,
            &folder,
            uid,
            body.text.as_deref(),
            body.html.as_deref(),
            Some(&body.attachments),
        )?;
    }

    let refreshed = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.read_detail_in_folder(&account_id, &folder, uid)?
    };
    refreshed.ok_or_else(|| "本地缓存中未找到该邮件，请先同步邮箱".to_string())
}

/// 按需从 IMAP / Exchange 拉取单封邮件的独立附件完整载荷（供转发带入或下载保存）
#[tauri::command]
pub async fn fetch_mail_attachments(
    state: State<'_, AppState>,
    account_id: String,
    uid: u32,
    folder: Option<String>,
) -> Result<Vec<MailAttachmentData>, String> {
    if mail_privacy_locked(&state) {
        return Err("邮件已锁定，请先解锁后再读取附件".to_string());
    }
    let folder = normalize_mail_folder(folder.as_deref()).to_string();
    let (account, remote_id) = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        let account = db
            .get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?;
        let remote_id = db.read_remote_id_in_folder(&account_id, &folder, uid)?;
        (account, remote_id)
    };
    let credentials = state.read_mail_credentials(&account_id)?;
    let account_for_persist = account.clone();
    let credentials_for_persist = credentials.clone();
    let provider = account.provider.clone();
    let (attachments, rotated_refresh) = tokio::task::spawn_blocking(move || {
        if is_exchange_account(&account) {
            let item_id = remote_id
                .ok_or_else(|| "缺少 Exchange 邮件 ItemId，请先刷新同步邮箱".to_string())?;
            let target = build_ews_target(&account)?;
            let auth = resolve_ews_auth(&account, &credentials)?;
            ews_client::fetch_attachments(&target, &auth, &item_id).map(|a| (a, None))
        } else if is_gmail_api_account(&account) {
            let msg_id = remote_id
                .ok_or_else(|| "缺少 Gmail 邮件 ID，请先点击「收件」同步最新列表".to_string())?;
            run_with_gmail_api_token(&account.id, &credentials, |token| {
                gmail_api::fetch_attachments(token, &msg_id)
            })
            .map_err(|err| err.message)
        } else {
            let target = build_imap_target(&account);
            let auth = resolve_imap_auth(&account, &credentials)?;
            imap_client::fetch_attachments_in_folder(&target, &auth, &folder, uid)
                .map(|a| (a, None))
                .map_err(|err| presets::with_provider_hint(&provider, &err))
        }
    })
    .await
    .map_err(|err| format!("邮件附件拉取线程异常: {err}"))??;
    persist_rotated_gmail_refresh_token(
        &state,
        &account_for_persist,
        &credentials_for_persist,
        rotated_refresh,
    );
    Ok(attachments)
}

/// 邮箱附件落盘下载结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailAttachmentDownloadResult {
    pub saved_path: String,
    pub file_name: String,
    pub size: u64,
}

/// 清洗邮件附件文件名，彻底杜绝路径穿越、非法字符与 Windows 保留设备名
pub fn sanitize_attachment_filename(raw_name: &str) -> String {
    // 先取最后一段非空路径组件，避免恶意附件名携带 `../../` 或盘符
    let leaf = raw_name
        .rsplit(['/', '\\'])
        .find(|seg| !seg.trim().is_empty())
        .unwrap_or("")
        .trim();

    let mut cleaned: String = leaf
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '_'
            } else {
                ch
            }
        })
        .collect();

    // Windows 不允许文件名以空格或句点结尾
    while cleaned.ends_with([' ', '.']) {
        cleaned.pop();
    }
    let cleaned = cleaned.trim().to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return "attachment.bin".to_string();
    }

    // 避免 Windows 保留设备名（CON/PRN/AUX/NUL/COM1..9/LPT1..9），按首个 `.` 前并去尾空格判定（拦截 CON.tar.gz / NUL .txt）
    let stem_upper = cleaned
        .split('.')
        .next()
        .unwrap_or(&cleaned)
        .trim_end()
        .to_ascii_uppercase();
    let is_reserved = matches!(
        stem_upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );
    let mut safe = if is_reserved {
        format!("_{cleaned}")
    } else {
        cleaned
    };

    // 限制单段文件名最大长度（保留扩展名与去重后缀余量，避免撞上 Windows 文件名/MAX_PATH 限制）
    const MAX_ATTACHMENT_FILENAME_CHARS: usize = 180;
    if safe.chars().count() > MAX_ATTACHMENT_FILENAME_CHARS {
        let dot_pos = safe.rfind('.').filter(|&p| p > 0 && p < safe.len() - 1);
        if let Some(pos) = dot_pos {
            let ext_with_dot = &safe[pos..];
            let ext_chars = ext_with_dot.chars().count();
            if ext_chars < MAX_ATTACHMENT_FILENAME_CHARS {
                let stem_budget = MAX_ATTACHMENT_FILENAME_CHARS - ext_chars;
                let mut truncated_stem: String = safe[..pos].chars().take(stem_budget).collect();
                while truncated_stem.ends_with([' ', '.']) {
                    truncated_stem.pop();
                }
                if truncated_stem.is_empty() {
                    truncated_stem.push_str("attachment");
                }
                safe = format!("{truncated_stem}{ext_with_dot}");
            } else {
                safe = safe.chars().take(MAX_ATTACHMENT_FILENAME_CHARS).collect();
            }
        } else {
            safe = safe.chars().take(MAX_ATTACHMENT_FILENAME_CHARS).collect();
        }
        while safe.ends_with([' ', '.']) {
            safe.pop();
        }
        if safe.is_empty() {
            return "attachment.bin".to_string();
        }
    }
    safe
}

/// 将附件字节原子写入目标目录，遇同名文件自动追加 `(1)` / `(2)` 后缀绝不覆盖已有文件
pub fn write_attachment_unique(
    target_dir: &Path,
    raw_name: &str,
    bytes: &[u8],
) -> Result<MailAttachmentDownloadResult, String> {
    use std::io::Write;

    if !target_dir.exists() || !target_dir.is_dir() {
        return Err("附件下载目录不存在或不可访问，请重新选择下载位置".to_string());
    }

    let safe_name = sanitize_attachment_filename(raw_name);
    let safe_path = Path::new(&safe_name);
    let stem = safe_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("attachment");
    let ext = safe_path
        .extension()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty());

    for idx in 0..=999usize {
        let candidate_name = if idx == 0 {
            safe_name.clone()
        } else if let Some(ext_str) = ext {
            format!("{stem} ({idx}).{ext_str}")
        } else {
            format!("{stem} ({idx})")
        };
        let candidate_path = target_dir.join(&candidate_name);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate_path)
        {
            Ok(mut file) => {
                if let Err(err) = file.write_all(bytes) {
                    drop(file);
                    let _ = std::fs::remove_file(&candidate_path);
                    return Err(format!("写入附件文件失败: {err}"));
                }
                return Ok(MailAttachmentDownloadResult {
                    saved_path: candidate_path.to_string_lossy().into_owned(),
                    file_name: candidate_name,
                    size: bytes.len() as u64,
                });
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(format!("保存附件到目标目录失败: {err}"));
            }
        }
    }

    Err("目标目录中同名附件过多，请清理后重试".to_string())
}

/// 直接从邮箱服务端拉取单个附件并落盘到指定目录（免 Base64 回传前端、原子防重名）
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn download_mail_attachment(
    state: State<'_, AppState>,
    account_id: String,
    uid: u32,
    folder: Option<String>,
    attachment_id: Option<String>,
    attachment_name: String,
    attachment_size: Option<u64>,
    target_dir: String,
) -> Result<MailAttachmentDownloadResult, String> {
    if mail_privacy_locked(&state) {
        return Err("邮件已锁定，请先解锁后再下载附件".to_string());
    }
    let trimmed_dir = target_dir.trim().to_string();
    if trimmed_dir.is_empty() {
        return Err("请先选择附件下载位置".to_string());
    }
    let target_path = PathBuf::from(&trimmed_dir);
    if !target_path.exists() || !target_path.is_dir() {
        return Err("附件下载目录不存在或不可访问，请重新选择下载位置".to_string());
    }

    let folder = normalize_mail_folder(folder.as_deref()).to_string();
    let (account, remote_id) = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        let account = db
            .get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?;
        let remote_id = db.read_remote_id_in_folder(&account_id, &folder, uid)?;
        (account, remote_id)
    };
    let credentials = state.read_mail_credentials(&account_id)?;
    let account_for_persist = account.clone();
    let credentials_for_persist = credentials.clone();
    let provider = account.provider.clone();
    let expected_size = attachment_size.and_then(|v| usize::try_from(v).ok());

    let (result, rotated_refresh) = tokio::task::spawn_blocking(move || {
        let (attachment, rotated) = if is_exchange_account(&account) {
            let item_id = remote_id
                .ok_or_else(|| "缺少 Exchange 邮件 ItemId，请先刷新同步邮箱".to_string())?;
            let target = build_ews_target(&account)?;
            let auth = resolve_ews_auth(&account, &credentials)?;
            ews_client::fetch_single_attachment(
                &target,
                &auth,
                &item_id,
                attachment_id.as_deref(),
                &attachment_name,
                expected_size,
            )
            .map(|a| (a, None))?
        } else if is_gmail_api_account(&account) {
            let msg_id = remote_id
                .ok_or_else(|| "缺少 Gmail 邮件 ID，请先点击「收件」同步最新列表".to_string())?;
            run_with_gmail_api_token(&account.id, &credentials, |token| {
                gmail_api::fetch_single_attachment(
                    token,
                    &msg_id,
                    attachment_id.as_deref(),
                    &attachment_name,
                    expected_size,
                )
            })
            .map_err(|err| err.message)?
        } else {
            let target = build_imap_target(&account);
            let auth = resolve_imap_auth(&account, &credentials)?;
            imap_client::fetch_single_attachment_in_folder(
                &target,
                &auth,
                &folder,
                uid,
                attachment_id.as_deref(),
                &attachment_name,
                expected_size,
            )
            .map(|a| (a, None))
            .map_err(|err| presets::with_provider_hint(&provider, &err))?
        };

        let preferred_name = if attachment.name.trim().is_empty() {
            attachment_name.as_str()
        } else {
            attachment.name.as_str()
        };
        let saved = write_attachment_unique(&target_path, preferred_name, &attachment.data)?;
        Ok::<_, String>((saved, rotated))
    })
    .await
    .map_err(|err| format!("附件下载线程异常: {err}"))??;

    persist_rotated_gmail_refresh_token(
        &state,
        &account_for_persist,
        &credentials_for_persist,
        rotated_refresh,
    );
    Ok(result)
}

/// 标已读 / 标未读（双向同步 IMAP `\Seen` / EWS 与本地缓存）
#[tauri::command]
pub async fn set_mail_seen(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    uid: u32,
    seen: bool,
    folder: Option<String>,
) -> Result<(), String> {
    if mail_privacy_locked(&state) {
        return Err("邮件已锁定，请先解锁后再标记已读".to_string());
    }
    let folder = normalize_mail_folder(folder.as_deref()).to_string();
    let (account, remote_id) = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        let account = db
            .get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?;
        let remote_id = db.read_remote_id_in_folder(&account_id, &folder, uid)?;
        (account, remote_id)
    };
    let credentials = state.read_mail_credentials(&account_id)?;
    let account_for_persist = account.clone();
    let credentials_for_persist = credentials.clone();
    let provider = account.provider.clone();
    let folder_for_seen = folder.clone();

    let ((), rotated_refresh) = tokio::task::spawn_blocking(move || {
        if is_exchange_account(&account) {
            let item_id = remote_id
                .ok_or_else(|| "缺少 Exchange 邮件 ItemId，请先刷新同步邮箱".to_string())?;
            let target = build_ews_target(&account)?;
            let auth = resolve_ews_auth(&account, &credentials)?;
            ews_client::store_seen(&target, &auth, &item_id, seen).map(|_| ((), None))
        } else if is_gmail_api_account(&account) {
            let msg_id = remote_id
                .ok_or_else(|| "缺少 Gmail 邮件 ID，请先点击「收件」同步最新列表".to_string())?;
            run_with_gmail_api_token(&account.id, &credentials, |token| {
                gmail_api::store_seen(token, &msg_id, seen)
            })
            .map_err(|err| err.message)
        } else {
            let target = build_imap_target(&account);
            let auth = resolve_imap_auth(&account, &credentials)?;
            imap_client::store_seen_in_folder(&target, &auth, &folder_for_seen, uid, seen)
                .map(|_| ((), None))
                .map_err(|err| presets::with_provider_hint(&provider, &err))
        }
    })
    .await
    .map_err(|err| format!("已读状态同步线程异常: {err}"))??;
    persist_rotated_gmail_refresh_token(
        &state,
        &account_for_persist,
        &credentials_for_persist,
        rotated_refresh,
    );

    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.update_seen_in_folder(&account_id, &folder, uid, seen)?;
    }
    let _ = app.emit("state:mail-updated", ());
    Ok(())
}
