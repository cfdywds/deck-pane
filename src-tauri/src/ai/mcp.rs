//! 内置轻量 MCP Server（JSON-RPC 2.0，复用回环网关 `/v1/mcp` 与 Bearer Token）
//!
//! 安全底线：
//! - 严禁暴露 `vault` / `vault.*` / `disabledByPolicy` / `Deny` 策略卡片；
//! - 所有外部调用强制覆写 `source = { kind: "external", id: "mcp-external", ... }`；
//! - 禁止外部 MCP 客户端免确认直调 `destructive` / `sensitive` 操作。

use serde_json::json;
use serde_json::Value;
use tauri::AppHandle;
use tauri::Manager;

use crate::ai::host_tools;
use crate::ai::tools;
use crate::ai::tools::ToolDefinition;
use crate::ai::types::AiProviderKind;
use crate::bus::contract::BusCallRequest;
use crate::bus::contract::BusSource;
use crate::bus::contract::BusTarget;
use crate::bus::dispatch_bus_call;
use crate::bus::BusRuntime;
use crate::commands::load_settings_from_paths;
use crate::commands::AppState;

const MCP_PROTOCOL_VERSION: &str = "2024-11-05";
const MCP_SERVER_NAME: &str = "deck-pane";
const MCP_EXTERNAL_SOURCE_ID: &str = "mcp-external";
const MCP_EXTERNAL_SOURCE_NAME: &str = "MCP 外部客户端";

/// 构建 JSON-RPC 2.0 成功响应
fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

/// 构建 JSON-RPC 2.0 错误响应
fn jsonrpc_err(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into()
        }
    })
}

/// 构建 MCP `tools/call` 文本返回载荷
fn mcp_tool_result(text: String, is_error: bool) -> Value {
    json!({
        "content": [
            {
                "type": "text",
                "text": text
            }
        ],
        "isError": is_error
    })
}

/// 将内部 `ToolDefinition` 集合映射为 MCP `tools/list` 结构（剔除高危或禁用项标记）
fn to_mcp_tool_list(defs: &[ToolDefinition]) -> Vec<Value> {
    defs.iter()
        .filter(|tool| {
            !tools::is_blocked_card(&tool.type_id, false) && !tools::is_blocked_action(&tool.action)
        })
        .map(|tool| {
            let risk_hint = match tool.risk.as_str() {
                "destructive" | "sensitive" => " [需应用内确认，MCP 禁止直调]",
                "write" => " [写操作]",
                _ => " [只读]",
            };
            json!({
                "name": tool.tool_name,
                "description": format!("{}{risk_hint}", tool.description),
                "inputSchema": tool.parameters
            })
        })
        .collect()
}

/// 生成供 Claude Desktop / Cursor / Codex 复制的 MCP 配置片段（严禁包含真实 Token）
pub fn build_mcp_config_snippet(port: Option<u16>, token_path: &str) -> Value {
    let endpoint = port
        .map(|p| format!("http://127.0.0.1:{p}/v1/mcp"))
        .unwrap_or_else(|| "http://127.0.0.1:<PORT>/v1/mcp".to_string());
    let snippet = json!({
        "mcpServers": {
            "deck-pane": {
                "url": endpoint,
                "headers": {
                    "Authorization": "Bearer <YOUR_INGRESS_TOKEN>"
                }
            }
        }
    });
    json!({
        "endpoint": endpoint,
        "tokenPath": token_path,
        "configJson": serde_json::to_string_pretty(&snippet).unwrap_or_default()
    })
}

/// 收集当前策略下 MCP 可见的全部工具定义（卡片能力 + 宿主外观工具）
fn collect_mcp_tools(app: &AppHandle) -> Result<Vec<ToolDefinition>, String> {
    let state = app
        .try_state::<AppState>()
        .ok_or_else(|| "应用状态未就绪".to_string())?;
    let bus = app
        .try_state::<BusRuntime>()
        .ok_or_else(|| "总线运行时未就绪".to_string())?;
    let settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    let (caps, instances) = crate::ai::orchestrator::collect_capabilities(
        &bus,
        &state,
        AiProviderKind::OpenAiCompatible,
        &settings.ai,
    );
    // MCP 外部客户端默认视作非本地受控模型（即敏感卡片按显式策略，缺省走确认/拒绝）
    let mut built = tools::build_tools_and_catalog(
        &caps,
        &instances,
        AiProviderKind::OpenAiCompatible,
        &settings.ai,
    );
    built.tools.extend(host_tools::build_host_tools());
    Ok(built.tools)
}

/// 处理 `POST /v1/mcp` HTTP JSON-RPC 2.0 请求，返回 `(HTTP 状态码, JSON 响应体)`
pub async fn handle_mcp_http_request(app: &AppHandle, body: &[u8]) -> (u16, Value) {
    let Some(state) = app.try_state::<AppState>() else {
        return (500, jsonrpc_err(Value::Null, -32603, "应用状态未就绪"));
    };
    let settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    if !settings.ai.mcp_enabled {
        return (
            403,
            jsonrpc_err(
                Value::Null,
                -32000,
                "内置 MCP Server 已在「设置 → AI 助手」中关闭",
            ),
        );
    }

    let req: Value = match serde_json::from_slice(body) {
        Ok(v) => v,
        Err(err) => {
            return (
                400,
                jsonrpc_err(Value::Null, -32700, format!("JSON-RPC 解析失败：{err}")),
            )
        }
    };
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => (
            200,
            jsonrpc_ok(
                id,
                json!({
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {
                        "tools": {}
                    },
                    "serverInfo": {
                        "name": MCP_SERVER_NAME,
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
            ),
        ),
        "notifications/initialized" => (202, json!({ "ok": true })),
        "ping" => (200, jsonrpc_ok(id, json!({}))),
        "tools/list" => match collect_mcp_tools(app) {
            Ok(defs) => (
                200,
                jsonrpc_ok(id, json!({ "tools": to_mcp_tool_list(&defs) })),
            ),
            Err(err) => (500, jsonrpc_err(id, -32603, err)),
        },
        "tools/call" => {
            let outcome = handle_tools_call(app, &params).await;
            (200, jsonrpc_ok(id, outcome))
        }
        _ => (
            200,
            jsonrpc_err(id, -32601, format!("不支持的 MCP 方法：{method}")),
        ),
    }
}

/// 校验 MCP 工具是否允许外部免确认直调（纯函数，便于安全回归测试）
pub fn check_mcp_call_allowed(tool: &ToolDefinition) -> Result<(), String> {
    if tools::is_blocked_card(&tool.type_id, false) || tools::is_blocked_action(&tool.action) {
        return Err("目标能力受系统级安全策略硬封禁，禁止 MCP 访问".to_string());
    }
    if tool.risk == "destructive" || tool.risk == "sensitive" {
        return Err(
            "高危或敏感操作（destructive/sensitive）禁止外部 MCP 免确认直调，请在 Deck Pane 应用内确认执行"
                .to_string(),
        );
    }
    Ok(())
}

async fn handle_tools_call(app: &AppHandle, params: &Value) -> Value {
    let tool_name = params
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if tool_name.is_empty() {
        return mcp_tool_result("缺少有效的 tools/call name".to_string(), true);
    }
    if tool_name.contains("vault") {
        return mcp_tool_result(
            "vault 域受系统级安全策略永久封禁，禁止 MCP 调用".to_string(),
            true,
        );
    }
    let arguments = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));

    let defs = match collect_mcp_tools(app) {
        Ok(list) => list,
        Err(err) => return mcp_tool_result(err, true),
    };
    let Some(tool_def) = defs.iter().find(|t| t.tool_name == tool_name) else {
        return mcp_tool_result(format!("未找到已授权工具：{tool_name}"), true);
    };
    if let Err(reason) = check_mcp_call_allowed(tool_def) {
        return mcp_tool_result(reason, true);
    }

    if tool_name == tools::DESCRIBE_CARD_TOOL_NAME {
        let Some(state) = app.try_state::<AppState>() else {
            return mcp_tool_result("应用状态未就绪".to_string(), true);
        };
        let Some(bus) = app.try_state::<BusRuntime>() else {
            return mcp_tool_result("总线运行时未就绪".to_string(), true);
        };
        let type_id = arguments
            .get("typeId")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if type_id.is_empty() || tools::is_blocked_card(type_id, false) {
            return mcp_tool_result("目标卡片不存在或受安全策略禁止".to_string(), true);
        }
        return match bus.describe_card(&state, type_id) {
            Ok(detail) if !detail.disabled_by_policy => {
                mcp_tool_result(serde_json::to_string(&detail).unwrap_or_default(), false)
            }
            _ => mcp_tool_result("目标卡片不存在或受安全策略禁止".to_string(), true),
        };
    }

    if host_tools::is_host_tool(tool_name) {
        let args_str = serde_json::to_string(&arguments).unwrap_or_else(|_| "{}".to_string());
        return match host_tools::execute_host_tool(app, tool_name, &args_str) {
            Some((ok, out, _summary)) => mcp_tool_result(out, !ok),
            None => mcp_tool_result("宿主工具执行失败".to_string(), true),
        };
    }

    let card_id = arguments
        .get("cardId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let bus_req = BusCallRequest {
        id: None,
        trace_id: None,
        hop: 0,
        source: None,
        target: BusTarget {
            type_id: tool_def.type_id.clone(),
            card_id,
            broadcast: false,
        },
        action: tool_def.action.clone(),
        kind: tool_def.kind.clone(),
        params: Some(arguments),
        idempotency_key: None,
        timeout_ms: None,
    };
    let forced_source = BusSource {
        kind: "external".to_string(),
        id: MCP_EXTERNAL_SOURCE_ID.to_string(),
        name: Some(MCP_EXTERNAL_SOURCE_NAME.to_string()),
    };
    let result = dispatch_bus_call(app, bus_req, Some(forced_source)).await;
    if result.ok {
        let raw = serde_json::to_string(&result.data.unwrap_or(Value::Null))
            .unwrap_or_else(|_| "null".to_string());
        let wrapped = tools::wrap_untrusted_tool_output(&tool_def.type_id, &raw);
        mcp_tool_result(wrapped, false)
    } else {
        let msg = result
            .error
            .as_ref()
            .map(|e| e.message.clone())
            .unwrap_or_else(|| "总线调用失败".to_string());
        mcp_tool_result(msg, true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_tool(type_id: &str, action: &str, risk: &str) -> ToolDefinition {
        ToolDefinition {
            tool_name: tools::sanitize_tool_name(type_id, action),
            type_id: type_id.to_string(),
            action: action.to_string(),
            kind: "command".to_string(),
            risk: risk.to_string(),
            privacy: false,
            description: "示例".to_string(),
            parameters: json!({ "type": "object", "properties": {} }),
        }
    }

    #[test]
    fn mcp_tool_list_filters_vault_and_blocks_destructive() {
        let defs = vec![
            sample_tool("todo-list", "todo.list", "read"),
            sample_tool("todo-list", "todo.delete", "destructive"),
            sample_tool("mail", "mail.get_message", "sensitive"),
            sample_tool("vault", "vault.list", "read"),
        ];
        let listed = to_mcp_tool_list(&defs);
        assert_eq!(listed.len(), 3);
        assert!(listed
            .iter()
            .all(|t| !t["name"].as_str().unwrap().contains("vault")));

        assert!(check_mcp_call_allowed(&defs[0]).is_ok());
        assert!(check_mcp_call_allowed(&defs[1]).is_err());
        assert!(check_mcp_call_allowed(&defs[2]).is_err());
        assert!(check_mcp_call_allowed(&defs[3]).is_err());
    }

    #[test]
    fn mcp_config_snippet_uses_placeholder_token_only() {
        let snippet = build_mcp_config_snippet(Some(19876), "C:/demo/ingress_token.txt");
        let cfg = snippet["configJson"].as_str().unwrap();
        assert!(cfg.contains("http://127.0.0.1:19876/v1/mcp"));
        assert!(cfg.contains("<YOUR_INGRESS_TOKEN>"));
    }
}
