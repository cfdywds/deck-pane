//! AI 二期能力 Tauri IPC 命令：会话增强、长期记忆、预设、自动化规则与 `@卡片` 候选

use std::time::SystemTime;
use std::time::UNIX_EPOCH;

use tauri::State;

use crate::ai::extras::AiAutomation;
use crate::ai::extras::AiAutomationUpsertInput;
use crate::ai::extras::AiExtrasStore;
use crate::ai::extras::AiMemory;
use crate::ai::extras::AiMemoryUpsertInput;
use crate::ai::extras::AiPreset;
use crate::ai::extras::AiPresetUpsertInput;
use crate::ai::mentions;
use crate::ai::mentions::AiMentionCardOption;
use crate::ai::store::AiStore;
use crate::ai::types::AiProviderKind;
use crate::ai::types::AiSession;
use crate::bus::router::BusRuntime;

use super::load_settings_from_paths;
use super::AppState;

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn extras_store(state: &AppState) -> AiExtrasStore {
    AiExtrasStore::new(state.paths.db_file.clone())
}

/// 重命名指定会话（限 60 字符）
#[tauri::command]
pub fn ai_rename_session(
    session_id: String,
    title: String,
    state: State<'_, AppState>,
) -> Result<AiSession, String> {
    extras_store(&state).rename_session(&session_id, &title, now_millis())
}

/// 检索会话（同时匹配标题、摘要与消息正文）
#[tauri::command]
pub fn ai_search_sessions(
    query: String,
    include_ephemeral: bool,
    state: State<'_, AppState>,
) -> Result<Vec<AiSession>, String> {
    extras_store(&state).search_sessions(&query, include_ephemeral)
}

/// 列出全部长期记忆条目
#[tauri::command]
pub fn ai_list_memories(state: State<'_, AppState>) -> Result<Vec<AiMemory>, String> {
    extras_store(&state).list_memories()
}

/// 新增或更新长期记忆条目
#[tauri::command]
pub fn ai_upsert_memory(
    input: AiMemoryUpsertInput,
    state: State<'_, AppState>,
) -> Result<AiMemory, String> {
    extras_store(&state).upsert_memory(input, now_millis())
}

/// 删除指定长期记忆条目
#[tauri::command]
pub fn ai_delete_memory(id: String, state: State<'_, AppState>) -> Result<bool, String> {
    extras_store(&state).delete_memory(&id)
}

/// 列出全部常用提示词预设
#[tauri::command]
pub fn ai_list_presets(state: State<'_, AppState>) -> Result<Vec<AiPreset>, String> {
    extras_store(&state).list_presets()
}

/// 新增或更新常用提示词预设
#[tauri::command]
pub fn ai_upsert_preset(
    input: AiPresetUpsertInput,
    state: State<'_, AppState>,
) -> Result<AiPreset, String> {
    extras_store(&state).upsert_preset(input, now_millis())
}

/// 删除指定常用提示词预设
#[tauri::command]
pub fn ai_delete_preset(id: String, state: State<'_, AppState>) -> Result<bool, String> {
    extras_store(&state).delete_preset(&id)
}

/// 列出全部总线事件自动化规则
#[tauri::command]
pub fn ai_list_automations(state: State<'_, AppState>) -> Result<Vec<AiAutomation>, String> {
    extras_store(&state).list_automations()
}

/// 新增或更新自动化规则（硬拒 `vault` / `vault.*`）
#[tauri::command]
pub fn ai_upsert_automation(
    input: AiAutomationUpsertInput,
    state: State<'_, AppState>,
) -> Result<AiAutomation, String> {
    extras_store(&state).upsert_automation(input, now_millis())
}

/// 删除指定自动化规则
#[tauri::command]
pub fn ai_delete_automation(id: String, state: State<'_, AppState>) -> Result<bool, String> {
    extras_store(&state).delete_automation(&id)
}

/// 列出当前服务商与敏感策略下允许 `@` 引用的卡片列表
#[tauri::command]
pub fn ai_list_mention_cards(
    state: State<'_, AppState>,
    bus: State<'_, BusRuntime>,
) -> Result<Vec<AiMentionCardOption>, String> {
    let ai_settings = load_settings_from_paths(&state.paths)?.ai;
    let provider_kind = ai_settings
        .default_provider_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|pid| {
            AiStore::new(state.paths.db_file.clone())
                .get_provider(pid)
                .ok()
                .flatten()
        })
        .map(|cfg| cfg.kind)
        // 未选默认服务商时按云端保守策略过滤敏感卡片
        .unwrap_or(AiProviderKind::OpenAiCompatible);
    let caps = bus.list_capabilities(&state, true);
    Ok(mentions::list_mentionable_cards(
        &caps,
        provider_kind,
        &ai_settings,
    ))
}
