//! AI 三期能力 Tauri IPC 命令：MCP 配置导出与剪贴板图片（`tdclip`）多模态读取

use serde::Serialize;
use tauri::State;

use crate::ai::clipboard_vision;
use crate::ai::clipboard_vision::ClipboardImageItem;
use crate::ai::mcp;
use crate::ai::store::AiStore;
use crate::ai::types::AiImageAttachment;
use crate::ai::types::AiProviderKind;
use crate::ingress::IngressRuntime;

use super::load_settings_from_paths;
use super::AppState;

/// MCP 接入配置脱敏返回载荷（绝不包含真实 Bearer Token）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConfigSnippet {
    pub running: bool,
    pub mcp_enabled: bool,
    pub endpoint: String,
    pub token_path: String,
    pub config_json: String,
}

fn resolve_provider_kind(state: &AppState, provider_id: Option<&str>) -> AiProviderKind {
    let settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    let target_id = provider_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(settings.ai.default_provider_id.as_deref());
    let Some(pid) = target_id else {
        return AiProviderKind::OpenAiCompatible;
    };
    AiStore::new(state.paths.db_file.clone())
        .get_provider(pid)
        .ok()
        .flatten()
        .map(|cfg| cfg.kind)
        .unwrap_or(AiProviderKind::OpenAiCompatible)
}

/// 获取内置 MCP Server 状态与脱敏客户端配置片段（使用 `<YOUR_INGRESS_TOKEN>` 占位符）
#[tauri::command]
pub fn ai_get_mcp_config_snippet(
    state: State<'_, AppState>,
    ingress: State<'_, IngressRuntime>,
) -> Result<McpConfigSnippet, String> {
    let settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    let status = ingress.status();
    let raw = mcp::build_mcp_config_snippet(status.port, &status.token_path);
    Ok(McpConfigSnippet {
        running: status.running,
        mcp_enabled: settings.ai.mcp_enabled,
        endpoint: raw["endpoint"].as_str().unwrap_or_default().to_string(),
        token_path: status.token_path,
        config_json: raw["configJson"].as_str().unwrap_or_default().to_string(),
    })
}

/// 直接将包含真实端口与 Bearer Token 的完整 MCP 配置 JSON 写入系统剪贴板
/// （令牌仅在宿主内存拼接并直写剪贴板，绝不回传前端或写入日志）
#[tauri::command]
pub fn ai_copy_mcp_config(ingress: State<'_, IngressRuntime>) -> Result<(), String> {
    let status = ingress.status();
    let Some(port) = status.port else {
        return Err("本地回环网关尚未就绪，请先在「网关与总线」确认运行状态".to_string());
    };
    let token = ingress.read_token_for_clipboard()?;
    let endpoint = format!("http://127.0.0.1:{port}/v1/mcp");
    let config = serde_json::json!({
        "mcpServers": {
            "deck-pane": {
                "url": endpoint,
                "headers": {
                    "Authorization": format!("Bearer {token}")
                }
            }
        }
    });
    let text =
        serde_json::to_string_pretty(&config).map_err(|e| format!("序列化 MCP 配置失败：{e}"))?;
    crate::win32::shell_ops::write_clipboard_text(&text)
}

/// 列出最近剪贴板图片（`tdclip`），受 `clipboard-history` 敏感授权管控
#[tauri::command]
pub fn ai_list_clipboard_images(
    limit: Option<usize>,
    provider_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<ClipboardImageItem>, String> {
    let settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    let kind = resolve_provider_kind(&state, provider_id.as_deref());
    clipboard_vision::ensure_clipboard_image_access(kind, &settings.ai)?;
    let db = state
        .clipboard
        .lock()
        .map_err(|_| "剪贴板数据库锁已损坏".to_string())?;
    clipboard_vision::list_recent_clipboard_images(&db, limit)
}

/// 将指定剪贴板图片（`tdclip`）安全读取为 base64 `AiImageAttachment`
#[tauri::command]
pub fn ai_load_clipboard_image_attachment(
    entry_id: String,
    provider_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<AiImageAttachment, String> {
    let settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    let kind = resolve_provider_kind(&state, provider_id.as_deref());
    clipboard_vision::ensure_clipboard_image_access(kind, &settings.ai)?;
    let db = state
        .clipboard
        .lock()
        .map_err(|_| "剪贴板数据库锁已损坏".to_string())?;
    clipboard_vision::load_clipboard_image_as_attachment(
        &db,
        &state.paths.clipboard_images_dir,
        &entry_id,
    )
}
