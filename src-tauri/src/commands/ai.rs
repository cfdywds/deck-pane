//! AI 助手与悬浮 Command Bar 的 Tauri IPC 命令集合（严禁向前端或日志暴露明文 API Key）

use std::fmt;
use std::sync::Arc;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

use serde::Deserialize;
use serde::Serialize;
use tauri::AppHandle;
use tauri::Emitter;
use tauri::Manager;
use tauri::PhysicalPosition;
use tauri::Position;
use tauri::State;
use tauri::WebviewUrl;
use tauri::WebviewWindow;
use tauri::WebviewWindowBuilder;

use crate::ai::orchestrator;
use crate::ai::orchestrator::ChatTurnParams;
use crate::ai::providers;
use crate::ai::secrets::AiSecretsStore;
use crate::ai::store::AiStore;
use crate::ai::types::validate_image_attachments;
use crate::ai::types::AiImageAttachment;
use crate::ai::types::AiMessage;
use crate::ai::types::AiModelInfo;
use crate::ai::types::AiProviderConfig;
use crate::ai::types::AiProviderKind;
use crate::ai::types::AiProviderSummary;
use crate::ai::types::AiProviderUpsertInput;
use crate::ai::types::AiSession;
use crate::ai::types::AiSettings;
use crate::ai::types::AiStreamEvent;
use crate::ai::types::ProviderProbeResult;
use crate::ai::AiRuntime;

use super::load_settings_from_paths;
use super::save_settings_to_paths;
use super::window_create_lock;
use super::AppState;

const COMMAND_BAR_WIDTH: f64 = 620.0;
const COMMAND_BAR_HEIGHT: f64 = 420.0;
const COMMAND_BAR_LABEL: &str = "command-bar";
const QUICK_RUN_EPHEMERAL_KEEP_LIMIT: usize = 20;
const DEFAULT_NEW_SESSION_TITLE: &str = "新会话";
const SETTINGS_UPDATED_EVENT: &str = "state:settings-updated";
const MIN_AUTO_COMPACT_PCT: u8 = 60;
const MAX_AUTO_COMPACT_PCT: u8 = 90;

/// 连通性探测与拉取模型入参（对齐 `src/shared/aiIpc.ts` 的 `AiProviderProbeInput`）
#[derive(Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AiProviderProbeInput {
    pub provider_id: Option<String>,
    pub name: Option<String>,
    pub kind: Option<AiProviderKind>,
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub context_window: Option<usize>,
    pub proxy_url: Option<String>,
    pub api_key: Option<String>,
}

impl fmt::Debug for AiProviderProbeInput {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AiProviderProbeInput")
            .field("provider_id", &self.provider_id)
            .field("name", &self.name)
            .field("kind", &self.kind)
            .field("base_url", &self.base_url)
            .field("model", &self.model)
            .field("context_window", &self.context_window)
            .field("proxy_url", &self.proxy_url)
            .field("api_key", &self.api_key.as_ref().map(|_| "<REDACTED>"))
            .finish()
    }
}

/// 发起流式对话的入参（对齐 `AiChatStreamInput`）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatStreamInput {
    pub request_id: String,
    pub session_id: String,
    pub user_text: String,
    pub provider_id: Option<String>,
    #[serde(default)]
    pub images: Vec<AiImageAttachment>,
}

/// Command Bar 快速执行指令的入参（对齐 `AiQuickRunInput`）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiQuickRunInput {
    pub request_id: String,
    pub user_text: String,
    pub provider_id: Option<String>,
    #[serde(default)]
    pub images: Vec<AiImageAttachment>,
}

/// Command Bar 快速执行的返回载荷
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiQuickRunOutput {
    pub session_id: String,
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn ai_store(state: &AppState) -> AiStore {
    AiStore::new(state.paths.db_file.clone())
}

fn ai_secrets(state: &AppState) -> AiSecretsStore {
    AiSecretsStore::new(state.paths.root.join("ai_secrets.enc"))
}

/// 转换为脱敏摘要（绝不包含明文 Key）
fn to_summary(cfg: AiProviderConfig, secrets: &AiSecretsStore) -> AiProviderSummary {
    let has_key = secrets.has_key(&cfg.id);
    AiProviderSummary {
        id: cfg.id,
        name: cfg.name,
        kind: cfg.kind,
        base_url: cfg.base_url,
        model: cfg.model,
        context_window: cfg.context_window,
        proxy_url: cfg.proxy_url,
        has_key,
        models_cache: cfg.models_cache,
        models_fetched_at: cfg.models_fetched_at,
        created_at: cfg.created_at,
        updated_at: cfg.updated_at,
    }
}

fn non_empty_trimmed(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn normalize_ai_settings(mut settings: AiSettings) -> AiSettings {
    if settings.auto_compact_threshold_pct != 0 {
        settings.auto_compact_threshold_pct = settings
            .auto_compact_threshold_pct
            .clamp(MIN_AUTO_COMPACT_PCT, MAX_AUTO_COMPACT_PCT);
    }
    settings.default_provider_id = non_empty_trimmed(settings.default_provider_id.as_deref());
    settings.summary_provider_id = non_empty_trimmed(settings.summary_provider_id.as_deref());
    settings
}

/// 解析探测/拉取模型所需的服务商配置、临时或已保存 API Key 与已入库 ID
fn resolve_probe_config_and_key(
    input: &AiProviderProbeInput,
    store: &AiStore,
    secrets: &AiSecretsStore,
) -> Result<(AiProviderConfig, Option<String>, Option<String>), String> {
    let probe_id = non_empty_trimmed(input.provider_id.as_deref());
    let temp_key = non_empty_trimmed(input.api_key.as_deref());
    if let Some(pid) = probe_id.as_deref() {
        if let Some(existing) = store.get_provider(pid)? {
            let model = non_empty_trimmed(input.model.as_deref()).unwrap_or(existing.model);
            let ctx = input
                .context_window
                .filter(|&v| v > 0)
                .unwrap_or(existing.context_window);
            let proxy_url = match input.proxy_url.as_ref() {
                Some(raw) => non_empty_trimmed(Some(raw.as_str())),
                None => existing.proxy_url,
            };
            let cfg = AiProviderConfig {
                id: existing.id,
                name: non_empty_trimmed(input.name.as_deref()).unwrap_or(existing.name),
                kind: input.kind.unwrap_or(existing.kind),
                base_url: non_empty_trimmed(input.base_url.as_deref()).unwrap_or(existing.base_url),
                context_window: if ctx > 0 {
                    ctx
                } else {
                    providers::infer_context_window(&model)
                },
                model,
                proxy_url,
                models_cache: existing.models_cache,
                models_fetched_at: existing.models_fetched_at,
                created_at: existing.created_at,
                updated_at: existing.updated_at,
            };
            let key = temp_key.or(secrets.get_key(pid)?);
            return Ok((cfg, key, Some(pid.to_string())));
        }
    }
    let kind = input
        .kind
        .ok_or_else(|| "新建服务商探测时必须指定协议类型 kind".to_string())?;
    let base_url = non_empty_trimmed(input.base_url.as_deref())
        .ok_or_else(|| "请填写服务商 Base URL".to_string())?;
    let model = non_empty_trimmed(input.model.as_deref()).unwrap_or_default();
    let context_window = input
        .context_window
        .filter(|&v| v > 0)
        .unwrap_or_else(|| providers::infer_context_window(&model));
    let now = now_millis();
    Ok((
        AiProviderConfig {
            id: probe_id.unwrap_or_else(|| "probe".to_string()),
            name: non_empty_trimmed(input.name.as_deref())
                .unwrap_or_else(|| "临时探测".to_string()),
            kind,
            base_url,
            model,
            context_window,
            proxy_url: non_empty_trimmed(input.proxy_url.as_deref()),
            models_cache: Vec::new(),
            models_fetched_at: None,
            created_at: now,
            updated_at: now,
        },
        temp_key,
        None,
    ))
}

fn load_provider_with_key(
    store: &AiStore,
    secrets: &AiSecretsStore,
    provider_id: &str,
) -> Result<(AiProviderConfig, Option<String>), String> {
    let cfg = store
        .get_provider(provider_id)?
        .ok_or_else(|| format!("未找到指定的 AI 服务商: {provider_id}"))?;
    let key = secrets.get_key(&cfg.id)?;
    Ok((cfg, key))
}

fn resolve_provider(
    store: &AiStore,
    secrets: &AiSecretsStore,
    primary_id: Option<&str>,
    fallback_id: Option<&str>,
) -> Result<(AiProviderConfig, Option<String>), String> {
    let target_id = non_empty_trimmed(primary_id)
        .or_else(|| non_empty_trimmed(fallback_id))
        .ok_or_else(|| "请先在设置中配置并选择默认 AI 服务商".to_string())?;
    load_provider_with_key(store, secrets, &target_id)
}

fn emit_stream_error(app: &AppHandle, request_id: &str, session_id: &str, message: &str) {
    let event = AiStreamEvent::Error {
        request_id: request_id.to_string(),
        session_id: session_id.to_string(),
        message: message.to_string(),
    };
    let _ = app.emit(orchestrator::STREAM_EVENT_NAME, &event);
}

/// 校验图片附件并在无文字有图片时自动补全默认提示词
fn normalize_user_input(
    user_text: String,
    images: &[AiImageAttachment],
    empty_err: &str,
) -> Result<String, String> {
    validate_image_attachments(images)?;
    if user_text.trim().is_empty() {
        if images.is_empty() {
            return Err(empty_err.to_string());
        }
        return Ok(orchestrator::DEFAULT_IMAGE_USER_PROMPT.to_string());
    }
    Ok(user_text)
}

/// 构造参数并异步启动单轮对话编排；失败时向前端补发 `AiStreamEvent::Error`
#[allow(clippy::too_many_arguments)]
fn dispatch_chat_turn(
    app: &AppHandle,
    state: &AppState,
    runtime: &Arc<AiRuntime>,
    request_id: String,
    session_id: String,
    user_text: String,
    images: Vec<AiImageAttachment>,
    requested_provider_id: Option<String>,
) -> Result<(), String> {
    let built = (|| -> Result<ChatTurnParams, String> {
        let ai_settings = load_settings_from_paths(&state.paths)?.ai;
        let store = ai_store(state);
        let secrets = ai_secrets(state);
        let (provider, api_key) = resolve_provider(
            &store,
            &secrets,
            requested_provider_id.as_deref(),
            ai_settings.default_provider_id.as_deref(),
        )?;
        let (summary_provider, summary_api_key) =
            match non_empty_trimmed(ai_settings.summary_provider_id.as_deref()) {
                Some(sid) if sid != provider.id => {
                    match load_provider_with_key(&store, &secrets, &sid) {
                        Ok((p, k)) => (Some(p), k),
                        Err(_) => (None, None),
                    }
                }
                _ => (None, None),
            };
        Ok(ChatTurnParams {
            request_id: request_id.clone(),
            session_id: session_id.clone(),
            user_text,
            images,
            provider,
            api_key,
            summary_provider,
            summary_api_key,
            settings: ai_settings,
            store,
        })
    })();
    let params = match built {
        Ok(p) => p,
        Err(err) => {
            emit_stream_error(app, &request_id, &session_id, &err);
            return Err(err);
        }
    };
    let app_clone = app.clone();
    let rt_clone = Arc::clone(runtime);
    tauri::async_runtime::spawn(async move {
        if let Err(err) = orchestrator::run_chat_turn(app_clone.clone(), rt_clone, params).await {
            emit_stream_error(&app_clone, &request_id, &session_id, &err);
        }
    });
    Ok(())
}

/// 读取 AI 全局设置
#[tauri::command]
pub fn ai_get_settings(state: State<'_, AppState>) -> Result<AiSettings, String> {
    Ok(load_settings_from_paths(&state.paths)?.ai)
}

/// 保存 AI 全局设置并广播 `state:settings-updated`
#[tauri::command]
pub fn ai_save_settings(
    settings: AiSettings,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AiSettings, String> {
    let normalized = normalize_ai_settings(settings);
    let mut dock_settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    dock_settings.ai = normalized.clone();
    save_settings_to_paths(&state.paths, &dock_settings)?;
    let _ = app.emit(SETTINGS_UPDATED_EVENT, &dock_settings);
    Ok(normalized)
}

/// 列出全部已配置模型服务商（脱敏摘要，不含 API Key）
#[tauri::command]
pub fn ai_list_providers(state: State<'_, AppState>) -> Result<Vec<AiProviderSummary>, String> {
    let store = ai_store(&state);
    let secrets = ai_secrets(&state);
    Ok(store
        .list_providers()?
        .into_iter()
        .map(|cfg| to_summary(cfg, &secrets))
        .collect())
}

/// 新增或编辑模型服务商（API Key 单独写入 DPAPI 加密存储）
#[tauri::command]
pub fn ai_upsert_provider(
    input: AiProviderUpsertInput,
    state: State<'_, AppState>,
) -> Result<AiProviderSummary, String> {
    let name = non_empty_trimmed(Some(input.name.as_str()))
        .ok_or_else(|| "服务商名称不能为空".to_string())?;
    let base_url = non_empty_trimmed(Some(input.base_url.as_str()))
        .ok_or_else(|| "服务商 Base URL 不能为空".to_string())?;
    let model = non_empty_trimmed(Some(input.model.as_str())).unwrap_or_default();
    let context_window = if input.context_window > 0 {
        input.context_window
    } else {
        providers::infer_context_window(&model)
    };
    let store = ai_store(&state);
    let secrets = ai_secrets(&state);
    let now = now_millis();
    let id =
        non_empty_trimmed(input.id.as_deref()).unwrap_or_else(|| orchestrator::new_ai_id("prov"));
    let existing = store.get_provider(&id)?;
    let config = AiProviderConfig {
        id: id.clone(),
        name,
        kind: input.kind,
        base_url,
        model,
        context_window,
        proxy_url: non_empty_trimmed(input.proxy_url.as_deref()),
        models_cache: existing
            .as_ref()
            .map(|p| p.models_cache.clone())
            .unwrap_or_default(),
        models_fetched_at: existing.as_ref().and_then(|p| p.models_fetched_at),
        created_at: existing.as_ref().map(|p| p.created_at).unwrap_or(now),
        updated_at: now,
    };
    store.upsert_provider(&config)?;
    if input.clear_api_key {
        secrets.remove_key(&id)?;
    } else if let Some(api_key) = non_empty_trimmed(input.api_key.as_deref()) {
        secrets.set_key(&id, &api_key)?;
    }
    Ok(to_summary(config, &secrets))
}

/// 删除模型服务商并清理关联 DPAPI 密钥与默认/摘要引用
#[tauri::command]
pub fn ai_delete_provider(
    id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let target = id.trim();
    if target.is_empty() {
        return Err("服务商 ID 不能为空".to_string());
    }
    ai_store(&state).delete_provider(target)?;
    let _ = ai_secrets(&state).remove_key(target);
    let mut dock_settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    let mut changed = false;
    if dock_settings.ai.default_provider_id.as_deref() == Some(target) {
        dock_settings.ai.default_provider_id = None;
        changed = true;
    }
    if dock_settings.ai.summary_provider_id.as_deref() == Some(target) {
        dock_settings.ai.summary_provider_id = None;
        changed = true;
    }
    if changed {
        save_settings_to_paths(&state.paths, &dock_settings)?;
        let _ = app.emit(SETTINGS_UPDATED_EVENT, &dock_settings);
    }
    Ok(())
}

/// 测试服务商连通性（成功且已入库时更新模型缓存）
#[tauri::command]
pub async fn ai_test_provider(
    input: AiProviderProbeInput,
    state: State<'_, AppState>,
) -> Result<ProviderProbeResult, String> {
    let store = ai_store(&state);
    let (cfg, key, persisted_id) =
        resolve_probe_config_and_key(&input, &store, &ai_secrets(&state))?;
    let result = providers::test_connection(&cfg, key.as_deref()).await?;
    if result.ok {
        if let Some(pid) = persisted_id.as_deref() {
            let _ = store.update_provider_models_cache(pid, &result.models, now_millis());
        }
    }
    Ok(result)
}

/// 拉取服务商可用模型列表（已入库时更新模型缓存）
#[tauri::command]
pub async fn ai_fetch_provider_models(
    input: AiProviderProbeInput,
    state: State<'_, AppState>,
) -> Result<Vec<AiModelInfo>, String> {
    let store = ai_store(&state);
    let (cfg, key, persisted_id) =
        resolve_probe_config_and_key(&input, &store, &ai_secrets(&state))?;
    let models = providers::fetch_models(&cfg, key.as_deref()).await?;
    if let Some(pid) = persisted_id.as_deref() {
        let _ = store.update_provider_models_cache(pid, &models, now_millis());
    }
    Ok(models)
}

/// 列出 AI 会话列表（默认不含临时会话）
#[tauri::command]
pub fn ai_list_sessions(
    include_ephemeral: bool,
    state: State<'_, AppState>,
) -> Result<Vec<AiSession>, String> {
    ai_store(&state).list_sessions(include_ephemeral)
}

/// 创建新的 AI 正式会话
#[tauri::command]
pub fn ai_create_session(
    title: Option<String>,
    state: State<'_, AppState>,
) -> Result<AiSession, String> {
    let clean_title = non_empty_trimmed(title.as_deref())
        .unwrap_or_else(|| DEFAULT_NEW_SESSION_TITLE.to_string());
    ai_store(&state).create_session(
        &orchestrator::new_ai_id("sess"),
        &clean_title,
        false,
        now_millis(),
    )
}

/// 获取指定会话的全部消息记录
#[tauri::command]
pub fn ai_get_session_messages(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<Vec<AiMessage>, String> {
    ai_store(&state).list_messages(&session_id)
}

/// 删除指定会话及其级联消息
#[tauri::command]
pub fn ai_delete_session(session_id: String, state: State<'_, AppState>) -> Result<(), String> {
    ai_store(&state).delete_session(&session_id)?;
    Ok(())
}

/// 清理全部临时会话（返回删除数量）
#[tauri::command]
pub fn ai_clear_ephemeral_sessions(state: State<'_, AppState>) -> Result<usize, String> {
    ai_store(&state).clear_ephemeral_sessions(0)
}

/// 清空全部会话与消息（保留服务商配置，返回删除数量）
#[tauri::command]
pub fn ai_clear_all_sessions(state: State<'_, AppState>) -> Result<usize, String> {
    ai_store(&state).clear_all_sessions()
}

/// 立即压缩指定会话的历史上下文并返回更新后的会话元数据
#[tauri::command]
pub async fn ai_compact_session(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<AiSession, String> {
    let ai_settings = load_settings_from_paths(&state.paths)?.ai;
    let store = ai_store(&state);
    let (provider, key) = resolve_provider(
        &store,
        &ai_secrets(&state),
        ai_settings.summary_provider_id.as_deref(),
        ai_settings.default_provider_id.as_deref(),
    )?;
    orchestrator::compact_session_now(&store, &session_id, &provider, key.as_deref()).await?;
    store
        .get_session(&session_id)?
        .ok_or_else(|| "会话不存在或已被删除".to_string())
}

/// 压缩当前会话并新建交接会话
#[tauri::command]
pub async fn ai_handoff_new_session(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<AiSession, String> {
    let ai_settings = load_settings_from_paths(&state.paths)?.ai;
    let store = ai_store(&state);
    let (provider, key) = resolve_provider(
        &store,
        &ai_secrets(&state),
        ai_settings.summary_provider_id.as_deref(),
        ai_settings.default_provider_id.as_deref(),
    )?;
    orchestrator::handoff_to_new_session(
        &store,
        &session_id,
        &provider,
        key.as_deref(),
        now_millis(),
    )
    .await
}

/// 将临时会话晋升为正式会话并返回最新元数据
#[tauri::command]
pub fn ai_promote_session(
    session_id: String,
    state: State<'_, AppState>,
) -> Result<AiSession, String> {
    let store = ai_store(&state);
    if !store.promote_session_from_ephemeral(&session_id, now_millis())? {
        return Err("会话不存在或已被删除".to_string());
    }
    store
        .get_session(&session_id)?
        .ok_or_else(|| "会话不存在或已被删除".to_string())
}

/// 发起流式对话（立即返回，流式增量通过 `ai:stream` 推送）
#[tauri::command]
pub fn ai_chat_stream(
    input: AiChatStreamInput,
    app: AppHandle,
    state: State<'_, AppState>,
    runtime: State<'_, Arc<AiRuntime>>,
) -> Result<(), String> {
    let user_text = normalize_user_input(input.user_text, &input.images, "发送内容不能为空")?;
    dispatch_chat_turn(
        &app,
        &state,
        runtime.inner(),
        input.request_id,
        input.session_id,
        user_text,
        input.images,
        input.provider_id,
    )
}

/// 取消指定 `request_id` 的活跃流式对话
#[tauri::command]
pub fn ai_cancel_stream(
    request_id: String,
    runtime: State<'_, Arc<AiRuntime>>,
) -> Result<bool, String> {
    Ok(runtime.cancel_stream(&request_id))
}

/// 提交工具调用的人工确认结果
#[tauri::command]
pub fn ai_resolve_confirm(
    confirm_id: String,
    approved: bool,
    runtime: State<'_, Arc<AiRuntime>>,
) -> Result<bool, String> {
    Ok(runtime.resolve_confirm(&confirm_id, approved))
}

/// Command Bar 快速执行：清理旧临时会话，新建临时会话并异步发起对话
#[tauri::command]
pub fn ai_quick_run(
    input: AiQuickRunInput,
    app: AppHandle,
    state: State<'_, AppState>,
    runtime: State<'_, Arc<AiRuntime>>,
) -> Result<AiQuickRunOutput, String> {
    let user_text = normalize_user_input(input.user_text, &input.images, "指令内容不能为空")?;
    let store = ai_store(&state);
    let _ = store.clear_ephemeral_sessions(QUICK_RUN_EPHEMERAL_KEEP_LIMIT);
    let session = store.create_session(
        &orchestrator::new_ai_id("sess"),
        &orchestrator::make_session_title(&user_text),
        true,
        now_millis(),
    )?;
    dispatch_chat_turn(
        &app,
        &state,
        runtime.inner(),
        input.request_id,
        session.id.clone(),
        user_text,
        input.images,
        input.provider_id,
    )?;
    Ok(AiQuickRunOutput {
        session_id: session.id,
    })
}

fn position_command_bar_window(window: &WebviewWindow, app: &AppHandle) {
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else { return };
    let scale = monitor.scale_factor().max(1.0);
    let work = monitor.work_area();
    let win_w = (COMMAND_BAR_WIDTH * scale).round() as i32;
    let win_h = (COMMAND_BAR_HEIGHT * scale).round() as i32;
    let left = work.position.x + ((work.size.width as i32 - win_w) / 2).max(0);
    let top_offset = ((work.size.height as i32 - win_h).max(0) as f64 * 0.22).round() as i32;
    let _ = window.set_position(Position::Physical(PhysicalPosition::new(
        left,
        work.position.y + top_offset,
    )));
}

fn ensure_command_bar_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(COMMAND_BAR_LABEL) {
        return Ok(existing);
    }
    let _guard = window_create_lock()
        .lock()
        .map_err(|_| "窗口创建锁已损坏".to_string())?;
    if let Some(existing) = app.get_webview_window(COMMAND_BAR_LABEL) {
        return Ok(existing);
    }
    let window = WebviewWindowBuilder::new(
        app,
        COMMAND_BAR_LABEL,
        WebviewUrl::App("command-bar.html".into()),
    )
    .title("Deck Pane Command Bar")
    .inner_size(COMMAND_BAR_WIDTH, COMMAND_BAR_HEIGHT)
    .transparent(true)
    .decorations(false)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .skip_taskbar(true)
    .always_on_top(true)
    .shadow(false)
    .visible(false)
    .build()
    .map_err(|e| format!("创建 Command Bar 窗口失败: {e}"))?;
    // 失焦自动收起统一由前端 CommandBarApp.handleBlur 控制，避免在待确认条挂起时误隐藏窗口
    Ok(window)
}

/// 唤起或切换隐藏悬浮 Command Bar 窗口（供 IPC 命令与全局热键共用）
pub fn command_bar_show_inner(app: &AppHandle) -> Result<(), String> {
    let window = ensure_command_bar_window(app)?;
    if window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false) {
        let _ = window.hide();
        return Ok(());
    }
    position_command_bar_window(&window, app);
    window.show().map_err(|e| e.to_string())?;
    let _ = window.set_focus();
    Ok(())
}

/// IPC 命令：唤起或聚焦悬浮 Command Bar 窗口（置于阻塞池防主循环死锁）
#[tauri::command]
pub async fn command_bar_show(app: AppHandle) -> Result<(), String> {
    tokio::task::spawn_blocking(move || command_bar_show_inner(&app))
        .await
        .map_err(|e| format!("唤起 Command Bar 任务异常: {e}"))?
}

/// IPC 命令：隐藏悬浮 Command Bar 窗口
#[tauri::command]
pub fn command_bar_hide(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(COMMAND_BAR_LABEL) {
        window.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_input_debug_redacts_api_key() {
        let placeholder = "test-probe-key-placeholder";
        let input = AiProviderProbeInput {
            provider_id: Some("prov_1".to_string()),
            api_key: Some(placeholder.to_string()),
            ..Default::default()
        };
        let debug_text = format!("{input:?}");
        assert!(!debug_text.contains(placeholder));
        assert!(debug_text.contains("<REDACTED>"));
    }

    #[test]
    fn normalize_ai_settings_clamps_threshold_and_trims_ids() {
        let settings = normalize_ai_settings(AiSettings {
            default_provider_id: Some("  prov_1  ".to_string()),
            summary_provider_id: Some("   ".to_string()),
            auto_compact_threshold_pct: 95,
            ..Default::default()
        });
        assert_eq!(settings.default_provider_id.as_deref(), Some("prov_1"));
        assert_eq!(settings.summary_provider_id, None);
        assert_eq!(settings.auto_compact_threshold_pct, 90);
        assert_eq!(
            normalize_ai_settings(AiSettings {
                auto_compact_threshold_pct: 0,
                ..Default::default()
            })
            .auto_compact_threshold_pct,
            0
        );
    }

    #[test]
    fn normalize_user_input_handles_image_only_and_validation() {
        let img = AiImageAttachment {
            mime_type: "image/png".to_string(),
            data_base64: "AAAA".to_string(),
            name: None,
        };
        assert!(normalize_user_input("   ".to_string(), &[], "空").is_err());
        assert_eq!(
            normalize_user_input("  ".to_string(), &[img], "空").unwrap(),
            orchestrator::DEFAULT_IMAGE_USER_PROMPT
        );
        let svg = AiImageAttachment {
            mime_type: "image/svg+xml".to_string(),
            data_base64: "PHN2Zz4=".to_string(),
            name: None,
        };
        assert!(normalize_user_input("分析".to_string(), &[svg], "空").is_err());
    }
}
