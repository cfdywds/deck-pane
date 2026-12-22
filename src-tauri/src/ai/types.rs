//! AI 能力模块公共数据结构（面向持久化与前端 IPC 协议）

use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeMap;
use std::fmt;

/// 默认自动压缩上下文阈值（百分比，0 表示关闭，有效范围 60..=90 或 0）
pub const DEFAULT_AUTO_COMPACT_THRESHOLD_PCT: u8 = 75;

/// 默认空闲后新建会话的分钟数
pub const DEFAULT_IDLE_NEW_SESSION_MINUTES: u32 = 120;

/// 单条消息允许携带的最大图片数量
pub const MAX_IMAGE_ATTACHMENTS: usize = 4;

/// 单张图片 base64 字符串最大长度（约 4.5MB 原图）
pub const MAX_IMAGE_BASE64_LEN: usize = 6_000_000;

/// 用户随消息发送的位图图片附件（严禁 SVG 等矢量脚本格式）
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiImageAttachment {
    /// 图片 MIME 类型（仅允许 `image/png`、`image/jpeg`、`image/webp`、`image/gif`）
    pub mime_type: String,
    /// 纯 base64 编码的图片数据（不含 `data:...;base64,` 前缀）
    pub data_base64: String,
    /// 可选原始文件名
    #[serde(default)]
    pub name: Option<String>,
}

impl fmt::Debug for AiImageAttachment {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AiImageAttachment")
            .field("mime_type", &self.mime_type)
            .field("data_base64_len", &self.data_base64.len())
            .field("name", &self.name)
            .finish()
    }
}

/// 校验消息携带的图片附件：数量上限、位图 MIME 白名单（严禁 SVG）与 base64 大小上限
pub fn validate_image_attachments(images: &[AiImageAttachment]) -> Result<(), String> {
    if images.len() > MAX_IMAGE_ATTACHMENTS {
        return Err(format!(
            "单条消息最多支持 {MAX_IMAGE_ATTACHMENTS} 张图片，当前为 {} 张",
            images.len()
        ));
    }
    for (idx, img) in images.iter().enumerate() {
        let label = idx + 1;
        let mime = img.mime_type.trim().to_ascii_lowercase();
        if !matches!(
            mime.as_str(),
            "image/png" | "image/jpeg" | "image/webp" | "image/gif"
        ) {
            return Err(format!(
                "第 {label} 张图片格式不支持（仅允许 png/jpeg/webp/gif）：{}",
                img.mime_type.trim()
            ));
        }
        let data = img.data_base64.trim();
        if data.is_empty() {
            return Err(format!("第 {label} 张图片内容为空"));
        }
        if data.starts_with("data:") {
            return Err(format!(
                "第 {label} 张图片数据须为纯 base64 字符串，不能包含 data: 前缀"
            ));
        }
        if data.len() > MAX_IMAGE_BASE64_LEN {
            return Err(format!("第 {label} 张图片体积超出上限（最多约 4.5MB）"));
        }
    }
    Ok(())
}

/// AI 模型服务商协议类型
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AiProviderKind {
    /// OpenAI 兼容协议（如 OpenAI、DeepSeek、通义千问、硅基流动等）
    #[serde(rename = "openai-compatible")]
    OpenAiCompatible,
    /// Anthropic Messages API 协议
    #[serde(rename = "anthropic")]
    Anthropic,
    /// Google Gemini GenerateContent API 协议
    #[serde(rename = "gemini")]
    Gemini,
    /// 本地 Ollama 服务
    #[serde(rename = "ollama")]
    Ollama,
}

impl AiProviderKind {
    /// 判断是否为本地模型服务（仅 Ollama 返回 true）
    pub fn is_local(&self) -> bool {
        matches!(self, Self::Ollama)
    }
}

/// 敏感卡片数据访问策略
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum SensitiveAccessPolicy {
    /// 禁止 AI 访问
    Deny,
    /// 每次访问前弹出人工确认
    #[default]
    Confirm,
    /// 允许 AI 直接访问
    Allow,
}

fn default_true() -> bool {
    true
}

/// AI 全局设置
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AiSettings {
    /// 默认对话模型服务商 ID
    pub default_provider_id: Option<String>,
    /// 摘要压缩专用模型服务商 ID（为空时回退至默认服务商）
    pub summary_provider_id: Option<String>,
    /// 写操作工具调用前是否要求用户确认
    pub confirm_write: bool,
    /// 自动压缩上下文阈值（百分比，0 表示关闭，有效范围 60..=90 或 0）
    pub auto_compact_threshold_pct: u8,
    /// 空闲多少分钟后自动开启新会话
    pub idle_new_session_minutes: u32,
    /// 是否启用内置 MCP Server（复用回环网关 `/v1/mcp` 与 Bearer Token）
    #[serde(default = "default_true")]
    pub mcp_enabled: bool,
    /// 按卡片 `typeId` 配置的敏感访问策略（如 `"mail"` / `"clipboard-history"`）
    pub sensitive_access_policies: BTreeMap<String, SensitiveAccessPolicy>,
}

impl Default for AiSettings {
    fn default() -> Self {
        Self {
            default_provider_id: None,
            summary_provider_id: None,
            confirm_write: false,
            auto_compact_threshold_pct: DEFAULT_AUTO_COMPACT_THRESHOLD_PCT,
            idle_new_session_minutes: DEFAULT_IDLE_NEW_SESSION_MINUTES,
            mcp_enabled: true,
            sensitive_access_policies: BTreeMap::new(),
        }
    }
}

/// 模型元信息
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelInfo {
    /// 模型标识 ID
    pub id: String,
    /// 模型展示名称
    pub label: Option<String>,
    /// 上下文窗口 token 数（未知时为空）
    pub context_window: Option<usize>,
    /// 是否为对话类模型
    pub is_chat: bool,
}

/// 后端持久化服务商配置（严禁包含任何 API Key 明文字段）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderConfig {
    /// 服务商唯一 ID
    pub id: String,
    /// 展示名称
    pub name: String,
    /// 协议类型
    pub kind: AiProviderKind,
    /// API 基础地址
    pub base_url: String,
    /// 当前选中模型 ID
    pub model: String,
    /// 上下文窗口大小（token）
    pub context_window: usize,
    /// 可选 HTTP/SOCKS 代理地址
    pub proxy_url: Option<String>,
    /// 已缓存的模型列表
    pub models_cache: Vec<AiModelInfo>,
    /// 模型列表最近拉取时间戳（毫秒）
    pub models_fetched_at: Option<i64>,
    /// 创建时间戳（毫秒）
    pub created_at: i64,
    /// 最近更新时间戳（毫秒）
    pub updated_at: i64,
}

/// 返回前端的服务商脱敏摘要（绝不包含明文 Key）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderSummary {
    /// 服务商唯一 ID
    pub id: String,
    /// 展示名称
    pub name: String,
    /// 协议类型
    pub kind: AiProviderKind,
    /// API 基础地址
    pub base_url: String,
    /// 当前选中模型 ID
    pub model: String,
    /// 上下文窗口大小（token）
    pub context_window: usize,
    /// 可选 HTTP/SOCKS 代理地址
    pub proxy_url: Option<String>,
    /// 是否已配置密钥
    pub has_key: bool,
    /// 已缓存的模型列表
    pub models_cache: Vec<AiModelInfo>,
    /// 模型列表最近拉取时间戳（毫秒）
    pub models_fetched_at: Option<i64>,
    /// 创建时间戳（毫秒）
    pub created_at: i64,
    /// 最近更新时间戳（毫秒）
    pub updated_at: i64,
}

/// 新增或编辑服务商的入参
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderUpsertInput {
    /// 编辑时传入既有 ID，新增时为空
    pub id: Option<String>,
    /// 展示名称
    pub name: String,
    /// 协议类型
    pub kind: AiProviderKind,
    /// API 基础地址
    pub base_url: String,
    /// 当前选中模型 ID
    pub model: String,
    /// 上下文窗口大小（token）
    pub context_window: usize,
    /// 可选 HTTP/SOCKS 代理地址
    pub proxy_url: Option<String>,
    /// 可选 API Key（仅用于写入 DPAPI 密钥库，不落入普通配置）
    pub api_key: Option<String>,
    /// 为 true 时清除已保存的 API Key
    #[serde(default)]
    pub clear_api_key: bool,
}

impl fmt::Debug for AiProviderUpsertInput {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let masked_key = self.api_key.as_ref().map(|_| "<REDACTED>");
        f.debug_struct("AiProviderUpsertInput")
            .field("id", &self.id)
            .field("name", &self.name)
            .field("kind", &self.kind)
            .field("base_url", &self.base_url)
            .field("model", &self.model)
            .field("context_window", &self.context_window)
            .field("proxy_url", &self.proxy_url)
            .field("api_key", &masked_key)
            .field("clear_api_key", &self.clear_api_key)
            .finish()
    }
}

/// AI 对话会话元数据
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSession {
    /// 会话唯一 ID
    pub id: String,
    /// 会话标题
    pub title: String,
    /// 压缩生成的历史摘要
    pub summary: Option<String>,
    /// 摘要已覆盖到的最大消息序号
    pub summary_upto_seq: i64,
    /// 是否为临时会话（不计入长期历史列表）
    pub ephemeral: bool,
    /// 创建时间戳（毫秒）
    pub created_at: i64,
    /// 最近更新时间戳（毫秒）
    pub updated_at: i64,
}

/// AI 会话单条消息记录
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiMessage {
    /// 消息唯一 ID
    pub id: String,
    /// 所属会话 ID
    pub session_id: String,
    /// 会话内单调递增序号
    pub seq: i64,
    /// 角色：`"user"` / `"assistant"` / `"tool"`
    pub role: String,
    /// 消息正文内容
    pub content: String,
    /// 可选工具调用数组 JSON
    pub tool_calls_json: Option<String>,
    /// 关联的工具调用 ID（`role == "tool"` 时使用）
    pub tool_call_id: Option<String>,
    /// 估算 token 数
    pub token_est: usize,
    /// 创建时间戳（毫秒）
    pub created_at: i64,
    /// 可选图片附件数组 JSON（`Vec<AiImageAttachment>`）
    #[serde(default)]
    pub attachments_json: Option<String>,
}

/// 单次工具调用记录
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiToolCallRecord {
    /// 模型生成的工具调用 ID
    pub call_id: String,
    /// 暴露给模型的工具名
    pub tool_name: String,
    /// 目标卡片 `typeId`
    pub type_id: String,
    /// 目标动作名
    pub action: String,
    /// 工具参数 JSON 字符串
    pub arguments_json: String,
}

/// 推送给前端的工具调用人工确认请求
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfirmRequest {
    /// 确认请求唯一 ID
    pub confirm_id: String,
    /// 所属对话请求 ID
    pub request_id: String,
    /// 所属会话 ID
    pub session_id: String,
    /// 目标卡片 `typeId`
    pub type_id: String,
    /// 目标动作名
    pub action: String,
    /// 风险等级说明
    pub risk: String,
    /// 需要用户确认的原因
    pub reason: String,
    /// 脱敏后的参数预览文本
    pub params_preview: String,
    /// 当前调用的模型服务商名称
    pub provider_name: String,
    /// 是否使用本地模型
    pub is_local_model: bool,
}

/// 流式对话推送事件
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AiStreamEvent {
    /// 增量文本片段
    #[serde(rename_all = "camelCase")]
    TextDelta {
        request_id: String,
        session_id: String,
        delta: String,
    },
    /// 工具调用开始
    #[serde(rename_all = "camelCase")]
    ToolStart {
        request_id: String,
        session_id: String,
        call_id: String,
        type_id: String,
        action: String,
        arguments_json: String,
    },
    /// 工具调用完成
    #[serde(rename_all = "camelCase")]
    ToolResult {
        request_id: String,
        session_id: String,
        call_id: String,
        type_id: String,
        action: String,
        ok: bool,
        summary: String,
    },
    /// 上下文历史已完成压缩
    #[serde(rename_all = "camelCase")]
    Compacted {
        request_id: String,
        session_id: String,
        summary: String,
    },
    /// 上下文用量更新
    #[serde(rename_all = "camelCase")]
    Usage {
        request_id: String,
        session_id: String,
        used_tokens: usize,
        context_window: usize,
        ratio: f32,
    },
    /// 本轮流式响应完成
    #[serde(rename_all = "camelCase")]
    Done {
        request_id: String,
        session_id: String,
        message_id: String,
    },
    /// 本轮流式响应出错
    #[serde(rename_all = "camelCase")]
    Error {
        request_id: String,
        session_id: String,
        message: String,
    },
}

/// 服务商连通性探测结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderProbeResult {
    /// 是否探测成功
    pub ok: bool,
    /// 往返耗时（毫秒）
    pub latency_ms: u64,
    /// 拉取到的模型列表
    pub models: Vec<AiModelInfo>,
    /// 状态描述消息
    pub message: String,
}

/// 上下文窗口使用情况
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextUsage {
    /// 已使用 token 估算值
    pub used_tokens: usize,
    /// 模型上下文窗口容量（token）
    pub context_window: usize,
    /// 使用比例（0.0 ~ 1.0+）
    pub ratio: f32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_kind_serde_and_is_local() {
        assert_eq!(
            serde_json::to_string(&AiProviderKind::OpenAiCompatible).unwrap(),
            "\"openai-compatible\""
        );
        assert_eq!(
            serde_json::to_string(&AiProviderKind::Anthropic).unwrap(),
            "\"anthropic\""
        );
        assert_eq!(
            serde_json::to_string(&AiProviderKind::Gemini).unwrap(),
            "\"gemini\""
        );
        assert_eq!(
            serde_json::to_string(&AiProviderKind::Ollama).unwrap(),
            "\"ollama\""
        );

        assert!(!AiProviderKind::OpenAiCompatible.is_local());
        assert!(!AiProviderKind::Anthropic.is_local());
        assert!(!AiProviderKind::Gemini.is_local());
        assert!(AiProviderKind::Ollama.is_local());
    }

    #[test]
    fn ai_settings_defaults_match_spec() {
        let settings: AiSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings.default_provider_id, None);
        assert_eq!(settings.summary_provider_id, None);
        assert!(!settings.confirm_write);
        assert_eq!(settings.auto_compact_threshold_pct, 75);
        assert_eq!(settings.idle_new_session_minutes, 120);
        assert!(settings.sensitive_access_policies.is_empty());
    }

    #[test]
    fn upsert_input_debug_redacts_api_key() {
        let placeholder = "test-key-placeholder";
        let input = AiProviderUpsertInput {
            id: Some("p1".to_string()),
            name: "测试服务商".to_string(),
            kind: AiProviderKind::OpenAiCompatible,
            base_url: "https://example.com/v1".to_string(),
            model: "demo-model".to_string(),
            context_window: 32000,
            proxy_url: None,
            api_key: Some(placeholder.to_string()),
            clear_api_key: false,
        };
        let debug_text = format!("{input:?}");
        assert!(!debug_text.contains(placeholder));
        assert!(debug_text.contains("<REDACTED>"));
    }

    #[test]
    fn stream_event_serializes_with_camel_case_tag_and_fields() {
        let ev = AiStreamEvent::ToolStart {
            request_id: "req-1".to_string(),
            session_id: "sess-1".to_string(),
            call_id: "call-1".to_string(),
            type_id: "notes".to_string(),
            action: "list".to_string(),
            arguments_json: "{}".to_string(),
        };
        let json = serde_json::to_value(&ev).unwrap();
        assert_eq!(json["type"], "toolStart");
        assert_eq!(json["requestId"], "req-1");
        assert_eq!(json["sessionId"], "sess-1");
        assert_eq!(json["callId"], "call-1");
        assert_eq!(json["typeId"], "notes");
        assert_eq!(json["argumentsJson"], "{}");
    }

    #[test]
    fn validate_image_attachments_allows_bitmaps_and_rejects_invalid() {
        let make = |mime: &str, data: &str| AiImageAttachment {
            mime_type: mime.to_string(),
            data_base64: data.to_string(),
            name: Some("pic".to_string()),
        };

        let valid = vec![
            make("image/png", "AAAA"),
            make("image/jpeg", "BBBB"),
            make("image/webp", "CCCC"),
            make("image/gif", "DDDD"),
        ];
        assert!(validate_image_attachments(&valid).is_ok());

        // 拒绝 SVG
        assert!(validate_image_attachments(&[make("image/svg+xml", "PHN2Zz4=")]).is_err());
        // 拒绝空串与纯空白
        assert!(validate_image_attachments(&[make("image/png", "   ")]).is_err());
        // 拒绝 data: 前缀
        assert!(
            validate_image_attachments(&[make("image/png", "data:image/png;base64,AAAA")]).is_err()
        );
        // 拒绝超过 4 张
        let too_many = vec![make("image/png", "AAAA"); MAX_IMAGE_ATTACHMENTS + 1];
        assert!(validate_image_attachments(&too_many).is_err());
        // 拒绝超出大小上限
        let oversized = "A".repeat(MAX_IMAGE_BASE64_LEN + 1);
        assert!(validate_image_attachments(&[make("image/png", &oversized)]).is_err());
    }

    #[test]
    fn image_attachment_debug_hides_base64_payload() {
        let payload = "SECRET_IMAGE_PAYLOAD_123456";
        let att = AiImageAttachment {
            mime_type: "image/png".to_string(),
            data_base64: payload.to_string(),
            name: Some("demo.png".to_string()),
        };
        let debug_text = format!("{att:?}");
        assert!(!debug_text.contains(payload));
        assert!(debug_text.contains("image/png"));
        assert!(debug_text.contains(&payload.len().to_string()));
    }
}
