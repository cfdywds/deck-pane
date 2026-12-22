//! AI Provider 适配器：模型拉取、连通性探测与 4 类协议流式对话代理

use crate::ai::types::AiImageAttachment;
use crate::ai::types::AiModelInfo;
use crate::ai::types::AiProviderConfig;
use crate::ai::types::AiProviderKind;
use crate::ai::types::AiToolCallRecord;
use crate::ai::types::ProviderProbeResult;
use rand::RngCore;
use serde_json::json;
use serde_json::Value;
use std::collections::BTreeMap;
use std::collections::HashMap;
use std::time::Duration;
use std::time::Instant;
use tokio::sync::watch;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const MODELS_TIMEOUT: Duration = Duration::from_secs(20);
const ANTHROPIC_VERSION: &str = "2023-06-01";
const ANTHROPIC_MAX_TOKENS: u32 = 4096;

/// 传递给 Provider 的工具定义（与 `tools.rs` 解耦）
#[derive(Debug, Clone)]
pub struct ProviderToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

/// 传递给 Provider 的单条对话消息（与 `tools.rs` 解耦）
#[derive(Debug, Clone)]
pub struct ProviderChatMessage {
    pub role: String,
    pub content: String,
    pub tool_calls: Vec<AiToolCallRecord>,
    pub tool_call_id: Option<String>,
    /// 随用户消息发送的多模态位图图片附件
    pub images: Vec<AiImageAttachment>,
}

/// 单轮流式对话聚合结果
#[derive(Debug, Clone, Default)]
pub struct ProviderTurnResult {
    pub content: String,
    pub tool_calls: Vec<AiToolCallRecord>,
    pub cancelled: bool,
}

/// 流式分片聚合用的工具调用缓冲器
#[derive(Debug, Default)]
pub struct ToolCallBuilder {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

/// 读取 JSON 字符串字段
fn s<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// 构建 `AiToolCallRecord` 并拆分 `type_id` / `action`
fn make_call(id: String, name: &str, args: String) -> AiToolCallRecord {
    let pair = name.split_once("__").or_else(|| name.split_once('.'));
    let (type_id, action) = pair.unwrap_or((name, ""));
    AiToolCallRecord {
        call_id: id,
        tool_name: name.to_string(),
        type_id: type_id.to_string(),
        action: action.to_string(),
        arguments_json: args,
    }
}

/// 解析工具参数 JSON 字符串，失败时回退为空对象
fn parse_args(raw: &str) -> Value {
    serde_json::from_str::<Value>(raw).unwrap_or_else(|_| json!({}))
}

/// 去除可能误带的 `data:...;base64,` 前缀，返回纯 base64 字符串
fn raw_image_base64(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.starts_with("data:") {
        trimmed
            .split_once(";base64,")
            .map_or(trimmed, |(_, data)| data.trim())
    } else {
        trimmed
    }
}

/// 根据模型 ID 启发式推断上下文窗口大小（token）
pub fn infer_context_window(model_id: &str) -> usize {
    let id = model_id.to_ascii_lowercase();
    if id.contains("gemini") {
        return 1_000_000;
    }
    if id.contains("claude") {
        return 200_000;
    }
    let k128 = ["gpt-4o", "gpt-4.1", "o3", "o4", "deepseek"];
    if k128.iter().any(|k| id.contains(k)) {
        128_000
    } else {
        64_000
    }
}

/// 判断模型 ID 是否属于非对话类模型
pub fn is_non_chat_model(model_id: &str) -> bool {
    let id = model_id.to_ascii_lowercase();
    let kws = [
        "embedding",
        "rerank",
        "whisper",
        "tts",
        "dall-e",
        "moderation",
        "bge-",
    ];
    kws.iter().any(|k| id.contains(k))
}

/// 归一化 OpenAI 兼容服务商 `base_url`：去尾斜杠并按需补全 `/v1`
pub fn normalize_openai_base_url(base_url: &str) -> String {
    let t = base_url.trim().trim_end_matches('/');
    if t.ends_with("/v1") {
        t.to_string()
    } else {
        format!("{t}/v1")
    }
}

/// 构建 Gemini 接口地址（使用请求头鉴权，严禁拼接 `?key=`）
fn gemini_url(base_url: &str, suffix: &str) -> String {
    let t = base_url.trim().trim_end_matches('/');
    let prefix = if t.ends_with("/v1beta") {
        t.to_string()
    } else {
        format!("{t}/v1beta")
    };
    format!("{prefix}/{suffix}")
}

/// 按协议类型与代理配置构建 `reqwest::Client`
pub fn build_http_client(
    kind: AiProviderKind,
    proxy_url: Option<&str>,
) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder().connect_timeout(CONNECT_TIMEOUT);
    if let Some(url) = proxy_url.map(str::trim).filter(|v| !v.is_empty()) {
        let proxy = reqwest::Proxy::all(url)
            .map_err(|_| "代理地址格式无效，请检查 HTTP/SOCKS 代理配置".to_string())?;
        builder = builder.proxy(proxy);
    } else if kind == AiProviderKind::Ollama {
        builder = builder.no_proxy();
    }
    builder
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))
}

/// Anthropic `/v1/models` 返回 404 时的常用 Claude 模型兜底清单
pub fn anthropic_fallback_models() -> Vec<AiModelInfo> {
    [
        ("claude-sonnet-4-20250514", "Claude Sonnet 4"),
        ("claude-3-7-sonnet-20250219", "Claude 3.7 Sonnet"),
        ("claude-3-5-sonnet-20241022", "Claude 3.5 Sonnet"),
        ("claude-3-5-haiku-20241022", "Claude 3.5 Haiku"),
        ("claude-3-opus-20240229", "Claude 3 Opus"),
    ]
    .into_iter()
    .map(|(id, label)| AiModelInfo {
        id: id.to_string(),
        label: Some(label.to_string()),
        context_window: Some(200_000),
        is_chat: true,
    })
    .collect()
}

/// 注入对应协议的鉴权请求头（Ollama 免 Key）
fn apply_auth(
    req: reqwest::RequestBuilder,
    kind: AiProviderKind,
    key: Option<&str>,
) -> reqwest::RequestBuilder {
    let Some(k) = key else {
        return req;
    };
    match kind {
        AiProviderKind::OpenAiCompatible => req.bearer_auth(k),
        AiProviderKind::Gemini => req.header("x-goog-api-key", k),
        AiProviderKind::Anthropic => req.header("x-api-key", k),
        AiProviderKind::Ollama => req,
    }
}

/// 脱敏并截断错误文本，防止回显 API Key
fn sanitize_error(text: &str, key: Option<&str>) -> String {
    let mut out = text.trim().to_string();
    if let Some(k) = key {
        out = out.replace(k, "<REDACTED>");
    }
    if out.chars().count() > 280 {
        out = out.chars().take(280).collect();
        out.push_str("...");
    }
    out
}

/// 将非 2xx 响应格式化为脱敏错误文本
async fn http_error(resp: reqwest::Response, key: Option<&str>) -> String {
    let status = resp.status();
    let detail = sanitize_error(&resp.text().await.unwrap_or_default(), key);
    if detail.is_empty() {
        format!("服务商返回 HTTP {status}")
    } else {
        format!("服务商返回 HTTP {status}：{detail}")
    }
}

/// 拉取服务商模型列表并按对话模型优先排序
pub async fn fetch_models(
    provider: &AiProviderConfig,
    api_key: Option<&str>,
) -> Result<Vec<AiModelInfo>, String> {
    let client = build_http_client(provider.kind, provider.proxy_url.as_deref())?;
    let key = api_key.map(str::trim).filter(|k| !k.is_empty());
    let base = provider.base_url.trim().trim_end_matches('/');
    let req = match provider.kind {
        AiProviderKind::OpenAiCompatible => {
            client.get(format!("{}/models", normalize_openai_base_url(base)))
        }
        AiProviderKind::Ollama => client.get(format!("{base}/api/tags")),
        AiProviderKind::Gemini => client.get(gemini_url(base, "models")),
        AiProviderKind::Anthropic => client
            .get(format!("{}/models", normalize_openai_base_url(base)))
            .header("anthropic-version", ANTHROPIC_VERSION),
    };
    let resp = apply_auth(req, provider.kind, key)
        .timeout(MODELS_TIMEOUT)
        .send()
        .await
        .map_err(|e| format!("拉取模型失败：{}", sanitize_error(&e.to_string(), key)))?;
    if provider.kind == AiProviderKind::Anthropic && resp.status() == reqwest::StatusCode::NOT_FOUND
    {
        return Ok(anthropic_fallback_models());
    }
    if !resp.status().is_success() {
        return Err(http_error(resp, key).await);
    }
    let payload: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析模型列表失败：{}", sanitize_error(&e.to_string(), key)))?;
    let mut models = parse_models_payload(provider.kind, &payload);
    models.sort_by(|a, b| b.is_chat.cmp(&a.is_chat).then_with(|| a.id.cmp(&b.id)));
    Ok(models)
}

/// 解析 4 类协议的模型列表 JSON 载荷
fn parse_models_payload(kind: AiProviderKind, payload: &Value) -> Vec<AiModelInfo> {
    let key = match kind {
        AiProviderKind::OpenAiCompatible | AiProviderKind::Anthropic => "data",
        AiProviderKind::Ollama | AiProviderKind::Gemini => "models",
    };
    let Some(items) = payload.get(key).and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|it| match kind {
            AiProviderKind::Ollama => {
                let id = s(it, "name").or_else(|| s(it, "model"))?.to_string();
                let is_chat = !is_non_chat_model(&id);
                let ctx = Some(infer_context_window(&id));
                Some(AiModelInfo {
                    id,
                    label: None,
                    context_window: ctx,
                    is_chat,
                })
            }
            AiProviderKind::Gemini => {
                let raw = s(it, "name")?;
                let id = raw.strip_prefix("models/").unwrap_or(raw).to_string();
                let limit = it
                    .get("inputTokenLimit")
                    .and_then(Value::as_u64)
                    .filter(|&v| v > 0);
                let ctx = limit
                    .map(|v| v as usize)
                    .unwrap_or_else(|| infer_context_window(&id));
                let methods = it
                    .get("supportedGenerationMethods")
                    .and_then(Value::as_array);
                let can_gen = methods
                    .map(|a| a.iter().any(|m| m.as_str() == Some("generateContent")))
                    .unwrap_or(true);
                let is_chat = can_gen && !is_non_chat_model(&id);
                let label = s(it, "displayName").map(str::to_string);
                Some(AiModelInfo {
                    id,
                    label,
                    context_window: Some(ctx),
                    is_chat,
                })
            }
            AiProviderKind::OpenAiCompatible | AiProviderKind::Anthropic => {
                let id = s(it, "id")?.to_string();
                let is_chat = !is_non_chat_model(&id);
                let ctx = Some(infer_context_window(&id));
                let label = s(it, "display_name").map(str::to_string);
                Some(AiModelInfo {
                    id,
                    label,
                    context_window: ctx,
                    is_chat,
                })
            }
        })
        .collect()
}

/// 探测服务商连通性并测量往返耗时
pub async fn test_connection(
    provider: &AiProviderConfig,
    api_key: Option<&str>,
) -> Result<ProviderProbeResult, String> {
    let started = Instant::now();
    let res = fetch_models(provider, api_key).await;
    let latency_ms = started.elapsed().as_millis() as u64;
    Ok(match res {
        Ok(models) => ProviderProbeResult {
            ok: true,
            latency_ms,
            message: format!("连接成功，发现 {} 个模型", models.len()),
            models,
        },
        Err(message) => ProviderProbeResult {
            ok: false,
            latency_ms,
            models: Vec::new(),
            message,
        },
    })
}

/// 构建 OpenAI 兼容或 Ollama 流式请求体
fn build_openai_body(
    model: &str,
    system: &str,
    msgs: &[ProviderChatMessage],
    tools: &[ProviderToolSpec],
    ollama: bool,
) -> Value {
    let mut out = Vec::new();
    if !system.trim().is_empty() {
        out.push(json!({"role": "system", "content": system}));
    }
    for m in msgs {
        if m.role == "tool" {
            let mut item = json!({"role": "tool", "content": m.content});
            if !ollama {
                if let Some(id) = m.tool_call_id.as_deref() {
                    item["tool_call_id"] = json!(id);
                }
            }
            out.push(item);
        } else if m.role == "assistant" && !m.tool_calls.is_empty() {
            let calls: Vec<Value> = m.tool_calls.iter().map(|tc| {
                if ollama {
                    json!({"function": {"name": tc.tool_name, "arguments": parse_args(&tc.arguments_json)}})
                } else {
                    json!({"id": tc.call_id, "type": "function", "function": {"name": tc.tool_name, "arguments": tc.arguments_json}})
                }
            }).collect();
            out.push(json!({"role": "assistant", "content": m.content, "tool_calls": calls}));
        } else if m.role == "user" && !m.images.is_empty() {
            if ollama {
                let images: Vec<&str> = m
                    .images
                    .iter()
                    .map(|img| raw_image_base64(&img.data_base64))
                    .collect();
                out.push(json!({"role": m.role, "content": m.content, "images": images}));
            } else {
                let mut parts = Vec::new();
                if !m.content.is_empty() {
                    parts.push(json!({"type": "text", "text": m.content}));
                }
                for img in &m.images {
                    let mime = img.mime_type.trim().to_ascii_lowercase();
                    let b64 = raw_image_base64(&img.data_base64);
                    parts.push(json!({
                        "type": "image_url",
                        "image_url": { "url": format!("data:{mime};base64,{b64}") }
                    }));
                }
                out.push(json!({"role": m.role, "content": parts}));
            }
        } else {
            out.push(json!({"role": m.role, "content": m.content}));
        }
    }
    let mut body = json!({"model": model, "stream": true, "messages": out});
    if !tools.is_empty() {
        let defs: Vec<Value> = tools.iter().map(|t| {
            json!({"type": "function", "function": {"name": t.name, "description": t.description, "parameters": t.parameters}})
        }).collect();
        body["tools"] = Value::Array(defs);
    }
    body
}

/// 构建 Anthropic Messages 流式请求体（自动合并连续 `tool_result`）
fn build_anthropic_body(
    model: &str,
    system: &str,
    msgs: &[ProviderChatMessage],
    tools: &[ProviderToolSpec],
) -> Value {
    let mut out = Vec::new();
    let mut pending = Vec::new();
    for m in msgs {
        if m.role == "tool" {
            let uid = m.tool_call_id.as_deref().unwrap_or_default();
            pending.push(json!({"type": "tool_result", "tool_use_id": uid, "content": m.content}));
            continue;
        }
        if !pending.is_empty() {
            out.push(json!({"role": "user", "content": std::mem::take(&mut pending)}));
        }
        if m.role == "assistant" && !m.tool_calls.is_empty() {
            let mut bs = Vec::new();
            if !m.content.is_empty() {
                bs.push(json!({"type": "text", "text": m.content}));
            }
            for tc in &m.tool_calls {
                let inp = parse_args(&tc.arguments_json);
                bs.push(json!({"type": "tool_use", "id": tc.call_id, "name": tc.tool_name, "input": inp}));
            }
            out.push(json!({"role": "assistant", "content": bs}));
        } else if m.role == "user" && !m.images.is_empty() {
            let mut blocks = Vec::new();
            if !m.content.is_empty() {
                blocks.push(json!({"type": "text", "text": m.content}));
            }
            for img in &m.images {
                let mime = img.mime_type.trim().to_ascii_lowercase();
                let b64 = raw_image_base64(&img.data_base64);
                blocks.push(json!({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": mime,
                        "data": b64
                    }
                }));
            }
            out.push(json!({"role": m.role, "content": blocks}));
        } else {
            out.push(json!({"role": m.role, "content": m.content}));
        }
    }
    if !pending.is_empty() {
        out.push(json!({"role": "user", "content": pending}));
    }
    let mut body = json!({"model": model, "max_tokens": ANTHROPIC_MAX_TOKENS, "stream": true, "messages": out});
    if !system.trim().is_empty() {
        body["system"] = json!(system);
    }
    if !tools.is_empty() {
        let defs: Vec<Value> = tools.iter().map(|t| {
            json!({"name": t.name, "description": t.description, "input_schema": t.parameters})
        }).collect();
        body["tools"] = Value::Array(defs);
    }
    body
}

/// 构建 Gemini GenerateContent 流式请求体
fn build_gemini_body(
    system: &str,
    msgs: &[ProviderChatMessage],
    tools: &[ProviderToolSpec],
) -> Value {
    let mut names: HashMap<&str, &str> = HashMap::new();
    let mut contents = Vec::new();
    for m in msgs {
        if m.role == "tool" {
            let id = m.tool_call_id.as_deref().unwrap_or("tool");
            let name = names.get(id).copied().unwrap_or(id);
            contents.push(json!({"role": "user", "parts": [{"functionResponse": {"name": name, "response": {"content": m.content}}}]}));
        } else if m.role == "assistant" {
            let mut parts = Vec::new();
            if !m.content.is_empty() {
                parts.push(json!({"text": m.content}));
            }
            for tc in &m.tool_calls {
                names.insert(&tc.call_id, &tc.tool_name);
                parts.push(json!({"functionCall": {"name": tc.tool_name, "args": parse_args(&tc.arguments_json)}}));
            }
            contents.push(json!({"role": "model", "parts": parts}));
        } else {
            let mut parts = Vec::new();
            if !m.content.is_empty() || m.images.is_empty() {
                parts.push(json!({"text": m.content}));
            }
            for img in &m.images {
                let mime = img.mime_type.trim().to_ascii_lowercase();
                let b64 = raw_image_base64(&img.data_base64);
                parts.push(json!({
                    "inlineData": {
                        "mimeType": mime,
                        "data": b64
                    }
                }));
            }
            contents.push(json!({"role": "user", "parts": parts}));
        }
    }
    let mut body = json!({"contents": contents});
    if !system.trim().is_empty() {
        body["systemInstruction"] = json!({"parts": [{"text": system}]});
    }
    if !tools.is_empty() {
        let decls: Vec<Value> = tools.iter().map(|t| {
            json!({"name": t.name, "description": t.description, "parameters": t.parameters})
        }).collect();
        body["tools"] = json!([{"functionDeclarations": decls}]);
    }
    body
}

/// 纯函数：解析单条 OpenAI SSE `data:` 载荷并聚合分片工具调用
pub fn parse_openai_sse_data(
    data: &str,
    acc: &mut BTreeMap<usize, ToolCallBuilder>,
) -> Option<String> {
    let trimmed = data.trim();
    if trimmed.is_empty() || trimmed == "[DONE]" {
        return None;
    }
    let val: Value = serde_json::from_str(trimmed).ok()?;
    let delta = val.get("choices")?.get(0)?.get("delta")?;
    if let Some(calls) = delta.get("tool_calls").and_then(Value::as_array) {
        for call in calls {
            let idx = call.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
            let entry = acc.entry(idx).or_default();
            if let Some(id) = s(call, "id").filter(|v| !v.is_empty()) {
                entry.id = id.to_string();
            }
            if let Some(f) = call.get("function") {
                if let Some(n) = s(f, "name").filter(|v| !v.is_empty()) {
                    entry.name = n.to_string();
                }
                if let Some(a) = s(f, "arguments") {
                    entry.arguments.push_str(a);
                }
            }
        }
    }
    s(delta, "content")
        .filter(|v| !v.is_empty())
        .map(str::to_string)
}

/// 生成跨轮次不冲突的回退工具调用 ID（带随机短十六进制后缀）
fn fallback_call_id(prefix: &str, index: usize) -> String {
    let mut bytes = [0u8; 4];
    rand::thread_rng().fill_bytes(&mut bytes);
    let suffix = u32::from_be_bytes(bytes);
    format!("{prefix}_{suffix:08x}_{index}")
}

/// 解析单条 Ollama `/api/chat` NDJSON 行
fn parse_ollama_line(line: &str, out: &mut Vec<AiToolCallRecord>) -> Option<String> {
    let val: Value = serde_json::from_str(line.trim()).ok()?;
    let msg = val.get("message")?;
    if let Some(calls) = msg.get("tool_calls").and_then(Value::as_array) {
        for f in calls.iter().filter_map(|c| c.get("function")) {
            let name = s(f, "name").unwrap_or_default();
            let args = f
                .get("arguments")
                .map(Value::to_string)
                .unwrap_or_else(|| "{}".to_string());
            out.push(make_call(
                fallback_call_id("ollama_call", out.len() + 1),
                name,
                args,
            ));
        }
    }
    s(msg, "content")
        .filter(|v| !v.is_empty())
        .map(str::to_string)
}

/// 解析单条 Anthropic SSE `data:` 载荷
fn parse_anthropic_line(data: &str, acc: &mut BTreeMap<usize, ToolCallBuilder>) -> Option<String> {
    let val: Value = serde_json::from_str(data.trim()).ok()?;
    let idx = val.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
    match s(&val, "type")? {
        "content_block_start" => {
            let b = val.get("content_block")?;
            if s(b, "type") == Some("tool_use") {
                let e = acc.entry(idx).or_default();
                e.id = s(b, "id").unwrap_or_default().to_string();
                e.name = s(b, "name").unwrap_or_default().to_string();
            }
            None
        }
        "content_block_delta" => {
            let d = val.get("delta")?;
            match s(d, "type")? {
                "text_delta" => s(d, "text").filter(|v| !v.is_empty()).map(str::to_string),
                "input_json_delta" => {
                    if let Some(p) = s(d, "partial_json") {
                        acc.entry(idx).or_default().arguments.push_str(p);
                    }
                    None
                }
                _ => None,
            }
        }
        _ => None,
    }
}

/// 解析单条 Gemini SSE `data:` 载荷
fn parse_gemini_line(data: &str, out: &mut Vec<AiToolCallRecord>) -> Option<String> {
    let val: Value = serde_json::from_str(data.trim()).ok()?;
    let parts = val
        .get("candidates")?
        .get(0)?
        .get("content")?
        .get("parts")?
        .as_array()?;
    let mut text = String::new();
    for p in parts {
        if let Some(t) = s(p, "text") {
            text.push_str(t);
        }
        if let Some(fc) = p.get("functionCall") {
            let name = s(fc, "name").unwrap_or_default();
            let args = fc
                .get("args")
                .map(Value::to_string)
                .unwrap_or_else(|| "{}".to_string());
            let id = s(fc, "id")
                .map(str::to_string)
                .unwrap_or_else(|| fallback_call_id("gemini_call", out.len() + 1));
            out.push(make_call(id, name, args));
        }
    }
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

/// 按行读取字节流（UTF-8 跨块安全拼接 + 取消监听），返回是否已取消
async fn read_lines<F: FnMut(&str)>(
    mut resp: reqwest::Response,
    sse: bool,
    api_key: Option<&str>,
    cancel_rx: &mut watch::Receiver<bool>,
    mut on_line: F,
) -> Result<bool, String> {
    let mut buf: Vec<u8> = Vec::new();
    let emit = |bytes: &[u8], cb: &mut F| {
        let text = String::from_utf8_lossy(bytes);
        let line = text.trim_end_matches(&['\r', '\n'][..]);
        if sse {
            if let Some(rest) = line.strip_prefix("data:") {
                cb(rest.trim());
            }
        } else if !line.trim().is_empty() {
            cb(line.trim());
        }
    };
    loop {
        if *cancel_rx.borrow() {
            return Ok(true);
        }
        let next = tokio::select! {
            changed = cancel_rx.changed() => {
                match changed {
                    Ok(()) if !*cancel_rx.borrow() => continue,
                    // 收到 true 或发送端已 drop（调用方不再持有任务），直接按取消退出避免忙等
                    Ok(()) | Err(_) => return Ok(true),
                }
            }
            res = resp.chunk() => {
                res.map_err(|e| format!("读取流式响应失败：{}", sanitize_error(&e.to_string(), api_key)))?
            }
        };
        let Some(chunk) = next else { break };
        buf.extend_from_slice(&chunk);
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            emit(&line, &mut on_line);
        }
    }
    if !buf.is_empty() {
        emit(&buf, &mut on_line);
    }
    Ok(false)
}

/// 统一流式对话入口（支持 4 类协议与取消信号）
pub async fn stream_chat<F: FnMut(String)>(
    provider: &AiProviderConfig,
    api_key: Option<&str>,
    system_prompt: &str,
    messages: &[ProviderChatMessage],
    tools: &[ProviderToolSpec],
    cancel_rx: &mut watch::Receiver<bool>,
    mut on_delta: F,
) -> Result<ProviderTurnResult, String> {
    if *cancel_rx.borrow() {
        return Ok(ProviderTurnResult {
            cancelled: true,
            ..Default::default()
        });
    }
    let client = build_http_client(provider.kind, provider.proxy_url.as_deref())?;
    let key = api_key.map(str::trim).filter(|k| !k.is_empty());
    let base = provider.base_url.trim().trim_end_matches('/');
    let (req, sse) = match provider.kind {
        AiProviderKind::OpenAiCompatible => {
            let body = build_openai_body(&provider.model, system_prompt, messages, tools, false);
            let url = format!("{}/chat/completions", normalize_openai_base_url(base));
            (client.post(url).json(&body), true)
        }
        AiProviderKind::Ollama => {
            let body = build_openai_body(&provider.model, system_prompt, messages, tools, true);
            (client.post(format!("{base}/api/chat")).json(&body), false)
        }
        AiProviderKind::Anthropic => {
            let body = build_anthropic_body(&provider.model, system_prompt, messages, tools);
            let url = format!("{}/messages", normalize_openai_base_url(base));
            (
                client
                    .post(url)
                    .header("anthropic-version", ANTHROPIC_VERSION)
                    .json(&body),
                true,
            )
        }
        AiProviderKind::Gemini => {
            let id = provider
                .model
                .trim()
                .strip_prefix("models/")
                .unwrap_or(provider.model.trim());
            let body = build_gemini_body(system_prompt, messages, tools);
            let url = gemini_url(base, &format!("models/{id}:streamGenerateContent?alt=sse"));
            (client.post(url).json(&body), true)
        }
    };
    let req = apply_auth(req, provider.kind, key);
    let send_fut = req.send();
    tokio::pin!(send_fut);
    let resp = loop {
        tokio::select! {
            changed = cancel_rx.changed() => {
                if changed.is_err() || *cancel_rx.borrow() {
                    return Ok(ProviderTurnResult {
                        cancelled: true,
                        ..Default::default()
                    });
                }
            }
            res = &mut send_fut => {
                break res.map_err(|e| format!("发起对话失败：{}", sanitize_error(&e.to_string(), key)))?;
            }
        }
    };
    if !resp.status().is_success() {
        return Err(http_error(resp, key).await);
    }

    let mut content = String::new();
    let mut tool_acc: BTreeMap<usize, ToolCallBuilder> = BTreeMap::new();
    let mut tool_calls: Vec<AiToolCallRecord> = Vec::new();
    let cancelled = read_lines(resp, sse, key, cancel_rx, |line| {
        let delta = match provider.kind {
            AiProviderKind::OpenAiCompatible => parse_openai_sse_data(line, &mut tool_acc),
            AiProviderKind::Ollama => parse_ollama_line(line, &mut tool_calls),
            AiProviderKind::Anthropic => parse_anthropic_line(line, &mut tool_acc),
            AiProviderKind::Gemini => parse_gemini_line(line, &mut tool_calls),
        };
        if let Some(text) = delta {
            content.push_str(&text);
            on_delta(text);
        }
    })
    .await?;
    for (idx, b) in tool_acc {
        if !b.name.is_empty() {
            let id = if b.id.trim().is_empty() {
                fallback_call_id("call", idx + 1)
            } else {
                b.id
            };
            let args = if b.arguments.trim().is_empty() {
                "{}".to_string()
            } else {
                b.arguments
            };
            tool_calls.push(make_call(id, &b.name, args));
        }
    }
    Ok(ProviderTurnResult {
        content,
        tool_calls,
        cancelled,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_openai_base_url_handles_variants() {
        assert_eq!(
            normalize_openai_base_url("https://api.openai.com"),
            "https://api.openai.com/v1"
        );
        assert_eq!(
            normalize_openai_base_url("https://api.openai.com/v1/"),
            "https://api.openai.com/v1"
        );
        assert_eq!(
            normalize_openai_base_url("https://p.example.com/api/v1"),
            "https://p.example.com/api/v1"
        );
    }

    #[test]
    fn model_classification_and_context_window() {
        assert!(is_non_chat_model("text-embedding-3-small"));
        assert!(is_non_chat_model("bge-large-zh-v1.5"));
        assert!(is_non_chat_model("whisper-1"));
        assert!(!is_non_chat_model("gpt-4o-mini"));
        assert_eq!(infer_context_window("gpt-4o"), 128_000);
        assert_eq!(infer_context_window("deepseek-chat"), 128_000);
        assert_eq!(infer_context_window("claude-3-5-sonnet"), 200_000);
        assert_eq!(infer_context_window("gemini-2.0-flash"), 1_000_000);
        assert_eq!(infer_context_window("custom-local"), 64_000);
    }

    #[test]
    fn gemini_urls_never_embed_key_query() {
        let base = "https://generativelanguage.googleapis.com/";
        let models = gemini_url(base, "models");
        let stream = gemini_url(
            base,
            "models/gemini-2.0-flash:streamGenerateContent?alt=sse",
        );
        assert!(!models.contains("key=") && !stream.contains("key="));
        assert!(models.ends_with("/v1beta/models"));
        assert!(stream.ends_with("/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse"));
    }

    #[test]
    fn parse_openai_sse_data_merges_text_and_tool_chunks() {
        let mut acc = BTreeMap::new();
        assert_eq!(
            parse_openai_sse_data(r#"{"choices":[{"delta":{"content":"你好"}}]}"#, &mut acc),
            Some("你好".to_string())
        );
        assert_eq!(
            parse_openai_sse_data(
                r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"notes__list","arguments":"{\"li"}}]}}]}"#,
                &mut acc
            ),
            None
        );
        assert_eq!(
            parse_openai_sse_data(
                r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"mit\":5}"}}]}}]}"#,
                &mut acc
            ),
            None
        );
        assert_eq!(parse_openai_sse_data("[DONE]", &mut acc), None);
        let b = acc.remove(&0).unwrap();
        assert_eq!(
            (b.id.as_str(), b.name.as_str(), b.arguments.as_str()),
            ("c1", "notes__list", r#"{"limit":5}"#)
        );
    }

    #[test]
    fn build_http_client_supports_ollama_and_proxy() {
        assert!(build_http_client(AiProviderKind::Ollama, None).is_ok());
        assert!(build_http_client(
            AiProviderKind::OpenAiCompatible,
            Some("http://127.0.0.1:7890")
        )
        .is_ok());
        assert!(build_http_client(AiProviderKind::Ollama, Some("socks5://127.0.0.1:1080")).is_ok());
    }

    #[test]
    fn read_lines_exits_cleanly_when_cancel_sender_dropped() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut sock, _) = listener.accept().await.unwrap();
                use tokio::io::AsyncReadExt;
                use tokio::io::AsyncWriteExt;
                let mut req_buf = [0u8; 512];
                let _ = sock.read(&mut req_buf).await;
                let head = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n";
                let _ = sock.write_all(head).await;
                tokio::time::sleep(Duration::from_secs(5)).await;
            });
            let resp = reqwest::Client::builder()
                .no_proxy()
                .build()
                .unwrap()
                .get(format!("http://{addr}/stream"))
                .send()
                .await
                .unwrap();
            let (tx, mut rx) = watch::channel(false);
            drop(tx);
            let res = tokio::time::timeout(
                Duration::from_secs(1),
                read_lines(resp, true, None, &mut rx, |_| {}),
            )
            .await
            .expect("cancel sender drop 后不得死循环");
            assert_eq!(res, Ok(true));
            server.abort();
        });
    }

    #[test]
    fn fallback_call_id_is_unique_across_turns() {
        let a = fallback_call_id("gemini_call", 1);
        let b = fallback_call_id("gemini_call", 1);
        assert!(a.starts_with("gemini_call_"));
        assert!(b.starts_with("gemini_call_"));
        assert_ne!(a, b);
    }

    #[test]
    fn provider_bodies_serialize_user_images_and_keep_openai_text_plain() {
        let img = AiImageAttachment {
            mime_type: "image/png".to_string(),
            data_base64: "iVBORw0KGgo=".to_string(),
            name: Some("shot.png".to_string()),
        };
        let with_img = ProviderChatMessage {
            role: "user".to_string(),
            content: "看图".to_string(),
            tool_calls: Vec::new(),
            tool_call_id: None,
            images: vec![img],
        };
        let plain = ProviderChatMessage {
            role: "user".to_string(),
            content: "纯文本".to_string(),
            tool_calls: Vec::new(),
            tool_call_id: None,
            images: Vec::new(),
        };

        // OpenAI：无图保持纯字符串，有图变为 content 数组
        let openai =
            build_openai_body("gpt-4o", "", &[plain.clone(), with_img.clone()], &[], false);
        assert_eq!(openai["messages"][0]["content"], json!("纯文本"));
        assert_eq!(openai["messages"][1]["content"][0]["type"], json!("text"));
        assert_eq!(
            openai["messages"][1]["content"][1]["image_url"]["url"],
            json!("data:image/png;base64,iVBORw0KGgo=")
        );

        // Ollama：images 字段仅存纯 base64，无 data URL 前缀
        let ollama = build_openai_body(
            "llava",
            "",
            &[
                plain,
                ProviderChatMessage {
                    images: vec![AiImageAttachment {
                        mime_type: "image/png".to_string(),
                        data_base64: "data:image/png;base64,iVBORw0KGgo=".to_string(),
                        name: None,
                    }],
                    ..with_img.clone()
                },
            ],
            &[],
            true,
        );
        assert!(ollama["messages"][0].get("images").is_none());
        assert_eq!(ollama["messages"][1]["images"], json!(["iVBORw0KGgo="]));

        // Anthropic：content 数组包含 image/source base64 块
        let anthropic = build_anthropic_body(
            "claude-3-5-sonnet",
            "",
            std::slice::from_ref(&with_img),
            &[],
        );
        assert_eq!(
            anthropic["messages"][0]["content"][0]["text"],
            json!("看图")
        );
        assert_eq!(
            anthropic["messages"][0]["content"][1],
            json!({
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/png",
                    "data": "iVBORw0KGgo="
                }
            })
        );

        // Gemini：parts 数组包含 inlineData
        let gemini = build_gemini_body("", &[with_img], &[]);
        assert_eq!(gemini["contents"][0]["parts"][0]["text"], json!("看图"));
        assert_eq!(
            gemini["contents"][0]["parts"][1],
            json!({
                "inlineData": {
                    "mimeType": "image/png",
                    "data": "iVBORw0KGgo="
                }
            })
        );
    }
}
