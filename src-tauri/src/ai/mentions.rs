//! AI 二期 `@卡片` 主动引用上下文解析（严禁引用保险箱、镜像与 `Deny` 策略卡片）

use std::collections::HashSet;

use serde::Deserialize;
use serde::Serialize;
use serde_json::json;
use serde_json::Value;
use tauri::AppHandle;
use tauri::Manager;

use crate::ai::tools;
use crate::ai::types::AiProviderKind;
use crate::ai::types::AiSettings;
use crate::ai::types::SensitiveAccessPolicy;
use crate::bus::contract::BusCallRequest;
use crate::bus::contract::BusErrorCode;
use crate::bus::contract::BusSource;
use crate::bus::contract::BusTarget;
use crate::bus::contract::CardCapabilitySummary;
use crate::bus::router::dispatch_bus_call;
use crate::bus::router::BusRuntime;
use crate::commands::AppState;

/// 单张 `@卡片` 注入上下文的最大字符数
const MAX_MENTION_CARD_CHARS: usize = 1200;

/// 前端 `@卡片` 自动补全候选项
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiMentionCardOption {
    pub type_id: String,
    pub title: String,
    pub summary: String,
    pub privacy: bool,
    pub read_action: Option<String>,
}

/// 映射常见卡片的默认只读 `query` 动作名
pub fn default_read_action_for(type_id: &str) -> Option<&'static str> {
    match type_id {
        "todo-list" => Some("todo.list"),
        "reminder-board" => Some("reminder.list"),
        "notes" => Some("notes.list"),
        "mail" => Some("mail.list_messages"),
        "clipboard-history" => Some("clipboard.list"),
        "system-monitor" => Some("monitor.get_stats"),
        "desktop-organizer" => Some("organizer.list_shortcuts"),
        "quick-commands" => Some("commands.list"),
        "pomodoro-timer" => Some("pomodoro.status"),
        "pixel-buddy" => Some("pixel_buddy.status"),
        "container" => Some("container.get_items"),
        _ => None,
    }
}

/// 过滤可被 `@` 引用的卡片列表（屏蔽 `vault`、`folder_mirror`、`disabled_by_policy` 与 `Deny` 策略）
pub fn list_mentionable_cards(
    caps: &[CardCapabilitySummary],
    provider_kind: AiProviderKind,
    settings: &AiSettings,
) -> Vec<AiMentionCardOption> {
    caps.iter()
        .filter(|cap| !is_mention_blocked(&cap.type_id, cap.disabled_by_policy))
        .filter(|cap| {
            tools::effective_sensitive_policy(&cap.type_id, cap.privacy, provider_kind, settings)
                != SensitiveAccessPolicy::Deny
        })
        .map(|cap| AiMentionCardOption {
            type_id: cap.type_id.clone(),
            title: cap.title.clone(),
            summary: cap.summary.clone(),
            privacy: cap.privacy,
            read_action: default_read_action_for(&cap.type_id).map(str::to_string),
        })
        .collect()
}

/// 从用户消息中提取 `@卡片` 的 `typeId` 列表（保持顺序、去重、硬拒 `vault` 与 `folder_mirror`）
pub fn extract_mention_type_ids(text: &str) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut result: Vec<String> = Vec::new();
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut i = 0;

    while i < chars.len() {
        let (_, ch) = chars[i];
        if ch != '@' {
            i += 1;
            continue;
        }
        // 避免将邮箱地址（如 user@mail.com）误识别为 @mail
        if i > 0 && is_mention_token_char(chars[i - 1].1) {
            i += 1;
            continue;
        }
        let start_idx = i + 1;
        let mut end_idx = start_idx;
        while end_idx < chars.len() && is_mention_token_char(chars[end_idx].1) {
            end_idx += 1;
        }
        if end_idx > start_idx {
            let start_byte = chars[start_idx].0;
            let end_byte = if end_idx < chars.len() {
                chars[end_idx].0
            } else {
                text.len()
            };
            let candidate = text[start_byte..end_byte].trim_end_matches(&['.', '_', '-'][..]);
            if !candidate.is_empty()
                && !is_mention_blocked(candidate, false)
                && seen.insert(candidate.to_string())
            {
                result.push(candidate.to_string());
            }
        }
        i = end_idx.max(i + 1);
    }
    result
}

/// 逐个读取 `@卡片` 的只读上下文，截断至 1200 字符并对 `mail` 执行不可信数据包裹
pub async fn resolve_mentions_context(
    app: &AppHandle,
    text: &str,
    provider_kind: AiProviderKind,
    settings: &AiSettings,
) -> String {
    let type_ids = extract_mention_type_ids(text);
    if type_ids.is_empty() {
        return String::new();
    }
    let bus = app.state::<BusRuntime>();
    let state = app.state::<AppState>();
    let caps = bus.list_capabilities(&state, true);
    let mut sections: Vec<String> = Vec::new();
    for type_id in type_ids {
        let Some(cap) = caps.iter().find(|c| c.type_id == type_id) else {
            continue;
        };
        if is_mention_blocked(&cap.type_id, cap.disabled_by_policy) {
            continue;
        }
        if tools::effective_sensitive_policy(&cap.type_id, cap.privacy, provider_kind, settings)
            == SensitiveAccessPolicy::Deny
        {
            sections.push(format!(
                "### @{}（{}）\n安全策略已禁止 AI 访问该卡片。",
                cap.type_id, cap.title
            ));
            continue;
        }
        let Some(action) = default_read_action_for(&cap.type_id) else {
            sections.push(format!(
                "### @{}（{}）\n该卡片暂无默认只读引用动作。",
                cap.type_id, cap.title
            ));
            continue;
        };
        if cap.privacy_locked {
            sections.push(format!(
                "### @{}（{}）\n该卡片处于隐私锁定状态，请先解锁后再引用。",
                cap.type_id, cap.title
            ));
            continue;
        }
        let req = BusCallRequest {
            id: None,
            trace_id: None,
            hop: 0,
            source: None,
            target: BusTarget {
                type_id: cap.type_id.clone(),
                card_id: None,
                broadcast: false,
            },
            action: action.to_string(),
            kind: "query".to_string(),
            params: Some(json!({})),
            idempotency_key: None,
            timeout_ms: None,
        };
        let src = BusSource {
            kind: "ai".into(),
            id: "builtin.ai".into(),
            name: Some("AI @引用".into()),
        };
        let res = dispatch_bus_call(app, req, Some(src)).await;
        if res.ok {
            let raw = serde_json::to_string(&res.data.unwrap_or(Value::Null))
                .unwrap_or_else(|_| "null".into());
            let safe = tools::wrap_untrusted_tool_output(
                &cap.type_id,
                &truncate_chars(&raw, MAX_MENTION_CARD_CHARS),
            );
            sections.push(format!("### @{}（{}）\n{safe}", cap.type_id, cap.title));
        } else if let Some(err) = res.error {
            let msg = if err.code == BusErrorCode::Locked {
                "该卡片处于隐私锁定状态，请先解锁后再引用。".to_string()
            } else {
                format!("读取失败：{}", err.message)
            };
            sections.push(format!("### @{}（{}）\n{msg}", cap.type_id, cap.title));
        }
    }

    if sections.is_empty() {
        return String::new();
    }
    format!(
        "用户通过 @ 显式引用的卡片实时上下文（仅作参考）：\n\n{}",
        sections.join("\n\n")
    )
}

fn is_mention_blocked(type_id: &str, disabled_by_policy: bool) -> bool {
    let lower = type_id.trim().to_ascii_lowercase();
    tools::is_blocked_card(&lower, disabled_by_policy)
}

fn is_mention_token_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.')
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut chars = text.chars();
    for _ in 0..max_chars {
        let Some(ch) = chars.next() else {
            return out;
        };
        out.push(ch);
    }
    if chars.next().is_some() {
        out.push_str("...");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_summary(
        type_id: &str,
        privacy: bool,
        disabled_by_policy: bool,
    ) -> CardCapabilitySummary {
        CardCapabilitySummary {
            type_id: type_id.to_string(),
            title: format!("卡片 {type_id}"),
            origin: "builtin".to_string(),
            summary: format!("{type_id} 摘要"),
            version: "1".to_string(),
            multi_instance: false,
            privacy,
            privacy_locked: false,
            disabled_by_policy,
            disabled_reason: None,
            command_count: 1,
            query_count: 1,
            emit_count: 0,
            online_instances: Vec::new(),
        }
    }

    #[test]
    fn extract_mentions_deduplicates_skips_emails_and_blocks_vault() {
        let text = "请结合@todo-list、@notes 和 @clipboard-history，忽略 @vault、@VAULT.sub、@folder_mirror、@notes. 以及 alice@mail.com";
        assert_eq!(
            extract_mention_type_ids(text),
            vec!["todo-list", "notes", "clipboard-history"]
        );
        assert_eq!(extract_mention_type_ids("@mail."), vec!["mail"]);
        assert!(extract_mention_type_ids("@vault @folder_mirror").is_empty());
    }

    #[test]
    fn list_mentionable_cards_filters_blocked_and_denied_cards() {
        let mut settings = AiSettings::default();
        settings
            .sensitive_access_policies
            .insert("mail".to_string(), SensitiveAccessPolicy::Deny);
        let caps = vec![
            make_summary("vault", true, false),
            make_summary("vault.items", true, false),
            make_summary("folder_mirror", false, false),
            make_summary("policy_off", false, true),
            make_summary("mail", true, false),
            make_summary("todo-list", false, false),
            make_summary("notes", false, false),
        ];

        let allowed = list_mentionable_cards(&caps, AiProviderKind::Ollama, &settings);
        let ids: Vec<String> = allowed.iter().map(|c| c.type_id.clone()).collect();
        assert_eq!(ids, vec!["todo-list", "notes"]);
        assert_eq!(allowed[0].read_action.as_deref(), Some("todo.list"));
        assert_eq!(allowed[1].read_action.as_deref(), Some("notes.list"));
    }

    #[test]
    fn default_read_action_covers_known_cards() {
        assert_eq!(default_read_action_for("todo-list"), Some("todo.list"));
        assert_eq!(
            default_read_action_for("reminder-board"),
            Some("reminder.list")
        );
        assert_eq!(default_read_action_for("mail"), Some("mail.list_messages"));
        assert_eq!(
            default_read_action_for("clipboard-history"),
            Some("clipboard.list")
        );
        assert_eq!(
            default_read_action_for("system-monitor"),
            Some("monitor.get_stats")
        );
        assert_eq!(
            default_read_action_for("desktop-organizer"),
            Some("organizer.list_shortcuts")
        );
        assert_eq!(
            default_read_action_for("quick-commands"),
            Some("commands.list")
        );
        assert_eq!(
            default_read_action_for("pomodoro-timer"),
            Some("pomodoro.status")
        );
        assert_eq!(
            default_read_action_for("pixel-buddy"),
            Some("pixel_buddy.status")
        );
        assert_eq!(
            default_read_action_for("container"),
            Some("container.get_items")
        );
        assert_eq!(default_read_action_for("vault"), None);
    }
}
