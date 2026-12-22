//! 双源汇聚的能力注册表：合并核心内置卡片静态契约与已加载插件 manifest 中的 `busContract`

use crate::bus::contract::{CardBusApiSpec, CardBusContract};
use crate::plugins::loader::LoadedPlugin;
use serde_json::json;

/// 能力注册表中的单个卡片条目
#[derive(Debug, Clone)]
pub struct RegisteredCardCapability {
    pub type_id: String,
    pub title: String,
    /// `"core"` | `"builtin"` | `"plugin"`
    pub origin: String,
    pub privacy: bool,
    pub privacy_domain: Option<String>,
    pub multi_instance: bool,
    pub contract: CardBusContract,
}

impl RegisteredCardCapability {
    pub fn find_api(&self, action: &str) -> Option<&CardBusApiSpec> {
        self.contract.apis.iter().find(|api| api.id == action)
    }
}

/// 汇聚核心卡片 + 插件声明的能力注册表
pub fn build_capability_registry(plugins: &[LoadedPlugin]) -> Vec<RegisteredCardCapability> {
    let mut entries = core_card_contracts();
    for plugin in plugins {
        let origin = if plugin.manifest.id.starts_with("builtin.") {
            "builtin"
        } else {
            "plugin"
        };
        for card_type in &plugin.manifest.contributes.card_types {
            let Some(contract) = &card_type.bus_contract else {
                continue;
            };
            // 防重复 type_id 覆盖核心安全项
            if entries.iter().any(|e| e.type_id == card_type.type_id) {
                continue;
            }
            let privacy_domain = if card_type.privacy {
                Some(format!("plugin:{}", card_type.type_id))
            } else {
                None
            };
            let multi_instance = contract.multi_instance.unwrap_or(!card_type.unique);
            entries.push(RegisteredCardCapability {
                type_id: card_type.type_id.clone(),
                title: card_type.title.clone(),
                origin: origin.to_string(),
                privacy: card_type.privacy,
                privacy_domain,
                multi_instance,
                contract: contract.clone(),
            });
        }
    }
    entries
}

/// 4 张核心内置卡片的静态总线契约（`vault` 显式标记因安全策略禁用）
pub fn core_card_contracts() -> Vec<RegisteredCardCapability> {
    vec![
        RegisteredCardCapability {
            type_id: "container".to_string(),
            title: "通用容器".to_string(),
            origin: "core".to_string(),
            privacy: false,
            privacy_domain: None,
            multi_instance: true,
            contract: CardBusContract {
                version: "1".to_string(),
                summary: "读写通用容器卡片内的工具、文件夹与网页快捷条目，并支持启动".to_string(),
                multi_instance: Some(true),
                disabled_by_policy: false,
                disabled_reason: None,
                apis: vec![
                    CardBusApiSpec {
                        id: "container.get_items".to_string(),
                        kind: "query".to_string(),
                        title: "读取条目列表".to_string(),
                        description: "查询指定通用容器卡片内的全部条目".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("read".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "properties": {}
                        })),
                        output_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "cardId": { "type": "string" },
                                "title": { "type": "string" },
                                "items": { "type": "array" }
                            }
                        })),
                        example: Some(json!({})),
                    },
                    CardBusApiSpec {
                        id: "container.add_item".to_string(),
                        kind: "command".to_string(),
                        title: "添加快捷条目".to_string(),
                        description: "向指定通用容器卡片添加网页链接或本地文件/文件夹/工具条目"
                            .to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("write".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "required": ["type", "title"],
                            "properties": {
                                "type": { "type": "string", "enum": ["url", "file", "folder", "tool"] },
                                "title": { "type": "string" },
                                "url": { "type": "string" },
                                "targetPath": { "type": "string" },
                                "subtitle": { "type": "string" }
                            }
                        })),
                        output_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "itemId": { "type": "string" },
                                "cardId": { "type": "string" }
                            }
                        })),
                        example: Some(json!({
                            "type": "url",
                            "title": "GitHub",
                            "url": "https://github.com"
                        })),
                    },
                    CardBusApiSpec {
                        id: "container.remove_item".to_string(),
                        kind: "command".to_string(),
                        title: "移除快捷条目".to_string(),
                        description: "按条目 ID 从指定通用容器卡片移除一条记录".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("destructive".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "required": ["itemId"],
                            "properties": {
                                "itemId": { "type": "string" }
                            }
                        })),
                        output_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "removed": { "type": "boolean" }
                            }
                        })),
                        example: Some(json!({ "itemId": "item-123" })),
                    },
                    CardBusApiSpec {
                        id: "container.launch_item".to_string(),
                        kind: "command".to_string(),
                        title: "启动条目".to_string(),
                        description: "按条目 ID 打开容器中的网页、文件、文件夹或可执行工具"
                            .to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("sensitive".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "required": ["itemId"],
                            "properties": {
                                "itemId": { "type": "string" }
                            }
                        })),
                        output_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "launched": { "type": "boolean" }
                            }
                        })),
                        example: Some(json!({ "itemId": "item-123" })),
                    },
                    CardBusApiSpec {
                        id: "container.item_added".to_string(),
                        kind: "emit".to_string(),
                        title: "条目已添加".to_string(),
                        description: "容器新增条目时广播".to_string(),
                        handler: None,
                        risk: Some("read".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "cardId": { "type": "string" },
                                "itemId": { "type": "string" },
                                "title": { "type": "string" }
                            }
                        })),
                        output_schema: None,
                        example: Some(json!({
                            "cardId": "card-1",
                            "itemId": "item-1",
                            "title": "GitHub"
                        })),
                    },
                    CardBusApiSpec {
                        id: "container.item_launched".to_string(),
                        kind: "emit".to_string(),
                        title: "条目已启动".to_string(),
                        description: "通过总线启动容器条目时广播".to_string(),
                        handler: None,
                        risk: Some("read".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "cardId": { "type": "string" },
                                "itemId": { "type": "string" }
                            }
                        })),
                        output_schema: None,
                        example: Some(json!({
                            "cardId": "card-1",
                            "itemId": "item-1"
                        })),
                    },
                ],
            },
        },
        RegisteredCardCapability {
            type_id: "folder_mirror".to_string(),
            title: "文件夹镜像".to_string(),
            origin: "core".to_string(),
            privacy: false,
            privacy_domain: None,
            multi_instance: true,
            contract: CardBusContract {
                version: "1".to_string(),
                summary: "[已废弃 · 将在后续版本完全移除] 查看与修改绑定的本地目录，并可一键打开资源管理器或终端"
                    .to_string(),
                multi_instance: Some(true),
                disabled_by_policy: false,
                disabled_reason: None,
                apis: vec![
                    CardBusApiSpec {
                        id: "folder_mirror.list_paths".to_string(),
                        kind: "query".to_string(),
                        title: "列出绑定目录".to_string(),
                        description: "获取指定文件夹镜像卡片绑定的目录路径与存在状态".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("read".to_string()),
                        input_schema: Some(json!({ "type": "object", "properties": {} })),
                        output_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "cardId": { "type": "string" },
                                "paths": { "type": "array" }
                            }
                        })),
                        example: Some(json!({})),
                    },
                    CardBusApiSpec {
                        id: "folder_mirror.set_paths".to_string(),
                        kind: "command".to_string(),
                        title: "设置绑定目录".to_string(),
                        description: "更新文件夹镜像卡片绑定的本地目录列表".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("write".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "required": ["paths"],
                            "properties": {
                                "paths": { "type": "array" }
                            }
                        })),
                        output_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "cardId": { "type": "string" },
                                "paths": { "type": "array" }
                            }
                        })),
                        example: Some(json!({ "paths": ["D:\\Projects"] })),
                    },
                    CardBusApiSpec {
                        id: "folder_mirror.open_explorer".to_string(),
                        kind: "command".to_string(),
                        title: "打开资源管理器".to_string(),
                        description: "在系统文件管理器中打开镜像卡片绑定的目录".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("write".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "path": { "type": "string" }
                            }
                        })),
                        output_schema: Some(json!({
                            "type": "object",
                            "properties": { "opened": { "type": "boolean" } }
                        })),
                        example: Some(json!({})),
                    },
                    CardBusApiSpec {
                        id: "folder_mirror.open_terminal".to_string(),
                        kind: "command".to_string(),
                        title: "在目录打开终端".to_string(),
                        description: "在镜像卡片绑定的目录中打开系统终端".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("sensitive".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "path": { "type": "string" }
                            }
                        })),
                        output_schema: Some(json!({
                            "type": "object",
                            "properties": { "opened": { "type": "boolean" } }
                        })),
                        example: Some(json!({})),
                    },
                    CardBusApiSpec {
                        id: "folder_mirror.paths_changed".to_string(),
                        kind: "emit".to_string(),
                        title: "绑定目录变更".to_string(),
                        description: "镜像绑定目录更新时广播".to_string(),
                        handler: None,
                        risk: Some("read".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "cardId": { "type": "string" },
                                "paths": { "type": "array" }
                            }
                        })),
                        output_schema: None,
                        example: Some(json!({ "cardId": "card-1", "paths": ["D:\\Projects"] })),
                    },
                ],
            },
        },
        RegisteredCardCapability {
            type_id: "notes".to_string(),
            title: "Markdown 随笔".to_string(),
            origin: "core".to_string(),
            privacy: false,
            privacy_domain: None,
            multi_instance: true,
            contract: CardBusContract {
                version: "1".to_string(),
                summary: "检索、读取、创建、追加、更新和删除 Markdown 随笔（支持 FTS5）"
                    .to_string(),
                multi_instance: Some(true),
                disabled_by_policy: false,
                disabled_reason: None,
                apis: vec![
                    CardBusApiSpec {
                        id: "notes.list".to_string(),
                        kind: "query".to_string(),
                        title: "列出随笔".to_string(),
                        description: "列出全部随笔的元数据摘要".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("read".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "properties": { "limit": { "type": "integer" } }
                        })),
                        output_schema: Some(json!({ "type": "array" })),
                        example: Some(json!({ "limit": 20 })),
                    },
                    CardBusApiSpec {
                        id: "notes.search".to_string(),
                        kind: "query".to_string(),
                        title: "搜索随笔".to_string(),
                        description: "使用 SQLite FTS5 按关键词检索随笔".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("read".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "required": ["query"],
                            "properties": { "query": { "type": "string" } }
                        })),
                        output_schema: Some(json!({ "type": "array" })),
                        example: Some(json!({ "query": "周报" })),
                    },
                    CardBusApiSpec {
                        id: "notes.get".to_string(),
                        kind: "query".to_string(),
                        title: "读取随笔详情".to_string(),
                        description: "按 ID 读取完整 Markdown 正文与标签".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("read".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "required": ["id"],
                            "properties": { "id": { "type": "string" } }
                        })),
                        output_schema: Some(json!({ "type": "object" })),
                        example: Some(json!({ "id": "note-1" })),
                    },
                    CardBusApiSpec {
                        id: "notes.create".to_string(),
                        kind: "command".to_string(),
                        title: "创建随笔".to_string(),
                        description: "新建一条 Markdown 随笔并更新 FTS5 索引".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("write".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "required": ["title", "body"],
                            "properties": {
                                "id": { "type": "string" },
                                "title": { "type": "string" },
                                "body": { "type": "string" },
                                "tags": { "type": "array" }
                            }
                        })),
                        output_schema: Some(json!({ "type": "object" })),
                        example: Some(json!({
                            "title": "会议纪要",
                            "body": "确定 Q1 目标",
                            "tags": ["工作"]
                        })),
                    },
                    CardBusApiSpec {
                        id: "notes.append".to_string(),
                        kind: "command".to_string(),
                        title: "追加内容".to_string(),
                        description: "向已有随笔正文末尾追加文本".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("write".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "required": ["id", "text"],
                            "properties": {
                                "id": { "type": "string" },
                                "text": { "type": "string" }
                            }
                        })),
                        output_schema: Some(json!({ "type": "object" })),
                        example: Some(json!({
                            "id": "note-1",
                            "text": "补充一条待办事项"
                        })),
                    },
                    CardBusApiSpec {
                        id: "notes.update".to_string(),
                        kind: "command".to_string(),
                        title: "更新随笔".to_string(),
                        description: "更新已有随笔的标题、标签或正文".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("write".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "required": ["id"],
                            "properties": {
                                "id": { "type": "string" },
                                "title": { "type": "string" },
                                "body": { "type": "string" },
                                "tags": { "type": "array" }
                            }
                        })),
                        output_schema: Some(json!({ "type": "object" })),
                        example: Some(json!({
                            "id": "note-1",
                            "title": "更新后的标题"
                        })),
                    },
                    CardBusApiSpec {
                        id: "notes.delete".to_string(),
                        kind: "command".to_string(),
                        title: "删除随笔".to_string(),
                        description: "删除指定 ID 的随笔文件与索引记录".to_string(),
                        handler: Some("backend".to_string()),
                        risk: Some("destructive".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "required": ["id"],
                            "properties": { "id": { "type": "string" } }
                        })),
                        output_schema: Some(json!({
                            "type": "object",
                            "properties": { "deleted": { "type": "boolean" } }
                        })),
                        example: Some(json!({ "id": "note-1" })),
                    },
                    CardBusApiSpec {
                        id: "notes.created".to_string(),
                        kind: "emit".to_string(),
                        title: "随笔已创建".to_string(),
                        description: "新增随笔时广播".to_string(),
                        handler: None,
                        risk: Some("read".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "title": { "type": "string" }
                            }
                        })),
                        output_schema: None,
                        example: Some(json!({ "id": "note-1", "title": "会议纪要" })),
                    },
                    CardBusApiSpec {
                        id: "notes.updated".to_string(),
                        kind: "emit".to_string(),
                        title: "随笔已更新".to_string(),
                        description: "随笔被修改或追加内容时广播".to_string(),
                        handler: None,
                        risk: Some("read".to_string()),
                        input_schema: Some(json!({
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "title": { "type": "string" }
                            }
                        })),
                        output_schema: None,
                        example: Some(json!({ "id": "note-1", "title": "会议纪要" })),
                    },
                ],
            },
        },
        RegisteredCardCapability {
            type_id: "vault".to_string(),
            title: "密钥保险箱".to_string(),
            origin: "core".to_string(),
            privacy: true,
            privacy_domain: Some("vault".to_string()),
            multi_instance: false,
            contract: CardBusContract {
                version: "1".to_string(),
                summary: "安全加密凭据存储（已按系统安全策略禁止接入消息总线）".to_string(),
                multi_instance: Some(false),
                disabled_by_policy: true,
                disabled_reason: Some(
                    "安全底线：密钥保险箱严禁通过消息总线读取、写入或广播任何凭据".to_string(),
                ),
                apis: Vec::new(),
            },
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::manifest::parse_and_validate_manifest;
    use std::path::Path;

    #[test]
    fn core_contracts_are_valid_and_vault_is_disabled() {
        let cores = core_card_contracts();
        assert_eq!(cores.len(), 4);
        let vault = cores.iter().find(|c| c.type_id == "vault").unwrap();
        assert!(vault.contract.disabled_by_policy);
        assert!(vault.contract.apis.is_empty());
        for entry in &cores {
            assert!(
                crate::bus::contract::validate_bus_contract(&entry.type_id, &entry.contract)
                    .is_ok()
            );
        }
    }

    #[test]
    fn all_bundled_plugin_manifests_with_bus_contracts_pass_validation() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("bundled-plugins");
        let mut contract_card_types = 0usize;
        for entry in std::fs::read_dir(&root).expect("read bundled-plugins") {
            let manifest_path = entry.expect("dir entry").path().join("manifest.json");
            if !manifest_path.exists() {
                continue;
            }
            let raw = std::fs::read_to_string(&manifest_path).expect("read manifest");
            let manifest = parse_and_validate_manifest(&raw)
                .unwrap_or_else(|e| panic!("{manifest_path:?} 校验失败: {e}"));
            for ct in &manifest.contributes.card_types {
                // 纯展示声明式卡片（desktop-clock）以及作为总线调用方的 AI 助手（ai-assistant，避免递归自调）
                // 按「不强制实现」原则可不声明 busContract
                if matches!(ct.type_id.as_str(), "desktop-clock" | "ai-assistant") {
                    continue;
                }
                assert!(
                    ct.bus_contract.is_some(),
                    "可交互内置卡片 {} 必须声明 busContract",
                    ct.type_id
                );
                contract_card_types += 1;
            }
        }
        assert_eq!(contract_card_types, 4);
    }

    #[test]
    fn mail_read_body_and_lists_require_sensitive_risk() {
        let manifest_path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("bundled-plugins")
            .join("builtin.mail")
            .join("manifest.json");
        let raw = std::fs::read_to_string(&manifest_path).expect("read builtin.mail manifest");
        let manifest = parse_and_validate_manifest(&raw).expect("builtin.mail manifest 应通过校验");
        let mail_contract = manifest
            .contributes
            .card_types
            .iter()
            .find(|ct| ct.type_id == "mail")
            .and_then(|ct| ct.bus_contract.as_ref())
            .expect("mail 卡片必须声明 busContract");

        for action in ["mail.list_messages", "mail.get_message", "mail.list_drafts"] {
            let api = mail_contract
                .apis
                .iter()
                .find(|api| api.id == action)
                .unwrap_or_else(|| panic!("缺少契约接口 {action}"));
            assert_eq!(
                api.risk.as_deref(),
                Some("sensitive"),
                "{action} 的 risk 必须为 sensitive"
            );
        }
    }
}
