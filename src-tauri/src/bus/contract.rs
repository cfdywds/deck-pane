//! 卡片消息总线契约结构、请求/回执信封与轻量 JSON Schema 校验

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 最大跳数（防多卡互调或联动导致死循环风暴）
pub const MAX_BUS_HOP: u32 = 4;

/// 默认 frontend 调用超时（毫秒）
pub const DEFAULT_BUS_TIMEOUT_MS: u64 = 5_000;

/// 最大允许超时（毫秒）
pub const MAX_BUS_TIMEOUT_MS: u64 = 30_000;

/// 内存 Trace 环形日志上限
pub const MAX_BUS_TRACE_ENTRIES: usize = 100;

/// 卡片对外声明的消息总线能力契约（核心卡与插件 manifest 共用同一结构）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardBusContract {
    /// 契约版本，默认 "1"
    #[serde(default = "default_contract_version")]
    pub version: String,
    /// 一句话说明该卡片可被 AI / 外部程序用来做什么
    pub summary: String,
    /// 是否允许多实例寻址；缺省自动取 `!unique`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multi_instance: Option<bool>,
    /// 安全策略显式禁用标记（如 vault 仅展示原因，不开放任何 API）
    #[serde(default)]
    pub disabled_by_policy: bool,
    /// 若 disabled_by_policy 为 true，记录展示原因
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disabled_reason: Option<String>,
    /// 该卡片声明的消息总线 API 列表（emit / command / query）
    #[serde(default)]
    pub apis: Vec<CardBusApiSpec>,
}

fn default_contract_version() -> String {
    "1".to_string()
}

/// 单条卡片总线 API 描述
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardBusApiSpec {
    /// 全局唯一动作或事件 ID，推荐 `<typeId>.<action>`
    pub id: String,
    /// 消息原语：`emit` | `command` | `query`
    pub kind: String,
    /// 简短中文标题（UI 视图与 AI 摘要）
    pub title: String,
    /// 语义描述（供 AI 作为 Tool description）
    pub description: String,
    /// 执行端：`backend` | `frontend`（command / query 必填）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handler: Option<String>,
    /// 风险分级标签：`read` | `write` | `destructive` | `sensitive`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub risk: Option<String>,
    /// 入参 JSON Schema（或 emit payload Schema）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_schema: Option<Value>,
    /// 出参 JSON Schema
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_schema: Option<Value>,
    /// 示例 JSON（用于快捷 API 面板展示、复制 curl 与一键试调）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub example: Option<Value>,
}

/// 调用/事件来源元数据
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusSource {
    /// `"card" | "plugin" | "ai" | "external" | "system"`
    pub kind: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// 调用目标寻址
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusTarget {
    pub type_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card_id: Option<String>,
    #[serde(default)]
    pub broadcast: bool,
}

/// 统一 `command` / `query` 调用信封
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusCallRequest {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub trace_id: Option<String>,
    #[serde(default)]
    pub hop: u32,
    #[serde(default)]
    pub source: Option<BusSource>,
    pub target: BusTarget,
    pub action: String,
    pub kind: String,
    #[serde(default)]
    pub params: Option<Value>,
    #[serde(default)]
    pub idempotency_key: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
}

/// 统一 `emit` 发布入参（供内部卡片 / AI 使用）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusPublishInput {
    pub topic: String,
    #[serde(default)]
    pub idempotency_key: Option<String>,
    #[serde(default)]
    pub source: Option<BusSource>,
    #[serde(default)]
    pub payload: Value,
    #[serde(default)]
    pub open_target: Option<String>,
}

/// 前端 `frontend` 处理器回执入参
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusReplyInput {
    pub id: String,
    pub ok: bool,
    #[serde(default)]
    pub data: Option<Value>,
    #[serde(default)]
    pub error: Option<BusErrorDetail>,
}

/// 标准错误码
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BusErrorCode {
    NotFound,
    AmbiguousTarget,
    CardOffline,
    InvalidParams,
    Locked,
    Forbidden,
    LoopDetected,
    Timeout,
    HandlerError,
}

/// 结构化错误详情
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusErrorDetail {
    pub code: BusErrorCode,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

/// 统一调用回执
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusCallResult {
    pub id: String,
    pub trace_id: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<BusErrorDetail>,
}

impl BusCallResult {
    pub fn ok(id: String, trace_id: String, data: Value) -> Self {
        Self {
            id,
            trace_id,
            ok: true,
            data: Some(data),
            error: None,
        }
    }

    pub fn err(
        id: String,
        trace_id: String,
        code: BusErrorCode,
        message: impl Into<String>,
        details: Option<Value>,
    ) -> Self {
        Self {
            id,
            trace_id,
            ok: false,
            data: None,
            error: Some(BusErrorDetail {
                code,
                message: message.into(),
                details,
            }),
        }
    }
}

/// 在线前端卡片实例摘要
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineCardInstance {
    pub card_id: String,
    pub type_id: String,
    pub title: String,
    pub window_label: String,
}

/// 一级能力发现摘要（供 AI 省 Token 发现）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardCapabilitySummary {
    pub type_id: String,
    pub title: String,
    pub origin: String,
    pub summary: String,
    pub version: String,
    pub multi_instance: bool,
    pub privacy: bool,
    pub privacy_locked: bool,
    pub disabled_by_policy: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disabled_reason: Option<String>,
    pub command_count: usize,
    pub query_count: usize,
    pub emit_count: usize,
    pub online_instances: Vec<OnlineCardInstance>,
}

/// 二级能力详情（含完整契约与 JSON Schema）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardCapabilityDetail {
    pub type_id: String,
    pub title: String,
    pub origin: String,
    pub version: String,
    pub summary: String,
    pub multi_instance: bool,
    pub privacy: bool,
    pub privacy_locked: bool,
    pub disabled_by_policy: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disabled_reason: Option<String>,
    pub apis: Vec<CardBusApiSpec>,
    pub online_instances: Vec<OnlineCardInstance>,
}

/// 轻量调用追踪记录
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusTraceEntry {
    pub id: String,
    pub trace_id: String,
    pub at: String,
    pub kind: String,
    pub source_kind: String,
    pub source_id: String,
    pub target_type_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_card_id: Option<String>,
    pub action: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
    pub duration_ms: u64,
}

/// 校验插件或核心卡声明的 `busContract` 合法性
pub fn validate_bus_contract(type_id: &str, contract: &CardBusContract) -> Result<(), String> {
    if contract.summary.trim().is_empty() {
        return Err(format!("卡片 {type_id} 的 busContract.summary 不能为空"));
    }
    let mut seen_ids = std::collections::HashSet::new();
    for api in &contract.apis {
        let id = api.id.trim();
        if id.is_empty() {
            return Err(format!("卡片 {type_id} 的 busContract 存在空 api.id"));
        }
        if id.starts_with("vault.") || id == "vault" {
            return Err(format!("卡片 {type_id} 不允许声明 vault 域接口: {id}"));
        }
        if !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        {
            return Err(format!("卡片 {type_id} 的 api.id 含有非法字符: {id}"));
        }
        if !seen_ids.insert(id.to_string()) {
            return Err(format!(
                "卡片 {type_id} 的 busContract 存在重复 api.id: {id}"
            ));
        }
        if !matches!(api.kind.as_str(), "emit" | "command" | "query") {
            return Err(format!(
                "卡片 {type_id} 的 api {id} kind 非法: {}（仅支持 emit / command / query）",
                api.kind
            ));
        }
        if api.title.trim().is_empty() {
            return Err(format!("卡片 {type_id} 的 api {id} title 不能为空"));
        }
        if api.kind == "command" || api.kind == "query" {
            match api.handler.as_deref() {
                Some("backend") | Some("frontend") => {}
                Some(other) => {
                    return Err(format!(
                        "卡片 {type_id} 的 api {id} handler 非法: {other}（仅支持 backend / frontend）"
                    ));
                }
                None => {
                    return Err(format!(
                        "卡片 {type_id} 的 {kind} 接口 {id} 必须声明 handler",
                        kind = api.kind
                    ));
                }
            }
        }
        if let Some(risk) = api.risk.as_deref() {
            if !matches!(risk, "read" | "write" | "destructive" | "sensitive") {
                return Err(format!(
                    "卡片 {type_id} 的 api {id} risk 非法: {risk}（仅支持 read / write / destructive / sensitive）"
                ));
            }
        }
    }
    Ok(())
}

/// 轻量 JSON Schema 子集校验（支持 `type` / `required` / `properties` / `enum`）
pub fn validate_params_against_schema(
    schema: Option<&Value>,
    params: Option<&Value>,
) -> Result<(), String> {
    let Some(schema_obj) = schema.and_then(|v| v.as_object()) else {
        return Ok(());
    };
    let value = params
        .cloned()
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));

    // object 类型检查
    if let Some(expected_type) = schema_obj.get("type").and_then(|v| v.as_str()) {
        if !value_matches_json_type(&value, expected_type) {
            return Err(format!("参数根节点类型应为 {expected_type}"));
        }
    }

    let Some(val_obj) = value.as_object() else {
        return Ok(());
    };

    if let Some(required) = schema_obj.get("required").and_then(|v| v.as_array()) {
        for req in required {
            if let Some(field) = req.as_str() {
                match val_obj.get(field) {
                    None | Some(Value::Null) => {
                        return Err(format!("缺少必填参数: {field}"));
                    }
                    Some(Value::String(s)) if s.trim().is_empty() => {
                        return Err(format!("必填参数不能为空字符串: {field}"));
                    }
                    _ => {}
                }
            }
        }
    }

    if let Some(props) = schema_obj.get("properties").and_then(|v| v.as_object()) {
        for (key, prop_schema) in props {
            let Some(prop_val) = val_obj.get(key) else {
                continue;
            };
            if prop_val.is_null() {
                continue;
            }
            let Some(prop_obj) = prop_schema.as_object() else {
                continue;
            };
            if let Some(expected_type) = prop_obj.get("type").and_then(|v| v.as_str()) {
                if !value_matches_json_type(prop_val, expected_type) {
                    return Err(format!("参数 {key} 类型应为 {expected_type}"));
                }
            }
            if let Some(enum_vals) = prop_obj.get("enum").and_then(|v| v.as_array()) {
                if !enum_vals.iter().any(|allowed| allowed == prop_val) {
                    return Err(format!("参数 {key} 取值不在允许范围内"));
                }
            }
        }
    }

    Ok(())
}

fn value_matches_json_type(value: &Value, expected: &str) -> bool {
    match expected {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "boolean" => value.is_boolean(),
        "integer" => value.as_i64().is_some() || value.as_u64().is_some(),
        "number" => value.is_number(),
        "null" => value.is_null(),
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_contract_and_rejects_vault_or_invalid_handler() {
        let valid = CardBusContract {
            version: "1".into(),
            summary: "待办清单".into(),
            multi_instance: Some(false),
            disabled_by_policy: false,
            disabled_reason: None,
            apis: vec![CardBusApiSpec {
                id: "todo.create".into(),
                kind: "command".into(),
                title: "新建待办".into(),
                description: "创建待办项".into(),
                handler: Some("backend".into()),
                risk: Some("write".into()),
                input_schema: Some(json!({
                    "type": "object",
                    "required": ["text"],
                    "properties": { "text": { "type": "string" } }
                })),
                output_schema: None,
                example: Some(json!({ "text": "写周报" })),
            }],
        };
        assert!(validate_bus_contract("todo-list", &valid).is_ok());

        let mut bad_vault = valid.clone();
        bad_vault.apis[0].id = "vault.read".into();
        assert!(validate_bus_contract("vault", &bad_vault).is_err());

        let mut missing_handler = valid.clone();
        missing_handler.apis[0].handler = None;
        assert!(validate_bus_contract("todo-list", &missing_handler).is_err());
    }

    #[test]
    fn validates_params_required_type_and_enum() {
        let schema = json!({
            "type": "object",
            "required": ["text"],
            "properties": {
                "text": { "type": "string" },
                "priority": { "type": "string", "enum": ["high", "medium", "low"] },
                "count": { "type": "integer" }
            }
        });
        assert!(validate_params_against_schema(
            Some(&schema),
            Some(&json!({ "text": "你好", "priority": "high", "count": 2 }))
        )
        .is_ok());
        assert!(validate_params_against_schema(Some(&schema), Some(&json!({}))).is_err());
        assert!(validate_params_against_schema(
            Some(&schema),
            Some(&json!({ "text": "你好", "priority": "urgent" }))
        )
        .is_err());
        assert!(validate_params_against_schema(
            Some(&schema),
            Some(&json!({ "text": "你好", "count": 1.5 }))
        )
        .is_err());
    }
}
