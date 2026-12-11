// 插件清单结构定义与契约校验
use serde::Deserialize;
use serde::Serialize;
use std::collections::HashMap;

/// 插件清单根结构（对应 manifest.json）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    pub api_version: String,
    pub id: String,
    pub name: String,
    pub version: String,
    pub author: Option<String>,
    /// 兼容性下限：低于该宿主版本的插件会被拒绝安装/灰显
    #[serde(default)]
    pub min_app_version: Option<String>,
    /// 兼容性上限（预留）：只适用于旧宿主的插件
    #[serde(default)]
    pub max_app_version: Option<String>,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub contributes: PluginContributes,
}

/// 插件能力贡献声明
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginContributes {
    #[serde(default)]
    pub themes: Vec<ThemeContribution>,
    #[serde(default)]
    pub card_types: Vec<CardTypeContribution>,
}

/// 主题插件贡献项
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeContribution {
    pub id: String,
    pub name: String,
    pub tokens: String,
    pub css: String,
}

/// 卡片类型插件贡献项
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardTypeContribution {
    pub type_id: String,
    pub title: String,
    pub description: Option<String>,
    /// 卡片入口（沙箱卡片必填；原生渲染卡片可留空）
    #[serde(default)]
    pub entry: String,
    /// 渲染形态：`sandbox`（默认，iframe + Bridge）/ `native`（宿主原生组件，如邮箱聚合）
    #[serde(default)]
    pub rendering: Option<String>,
    pub default_size: SizeSpec,
    #[serde(default)]
    pub config_schema: HashMap<String, serde_json::Value>,
    /// 唯一卡片：同一 typeId 只允许存在一张（如桌面整理、待办清单）
    #[serde(default)]
    pub unique: bool,
}

/// 卡片默认尺寸规格
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SizeSpec {
    pub width: u32,
    pub height: u32,
}

/// 插件允许声明的最小权限白名单（严禁 vault.read 等高敏权限）
const ALLOWED_PERMISSIONS: &[&str] = &[
    "shell.launch",
    "fs.read",
    "clipboard.read",
    "clipboard.write",
    "net.fetch",
    "system.stats",
    "desktop.icons",
];

/// 解析并校验插件清单 JSON，确保协议版本与权限白名单合法
pub fn parse_and_validate_manifest(raw: &str) -> Result<PluginManifest, String> {
    let manifest: PluginManifest = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    if manifest.api_version != "1.0" {
        return Err(format!("不支持的插件协议版本: {}", manifest.api_version));
    }
    for perm in &manifest.permissions {
        if !ALLOWED_PERMISSIONS.contains(&perm.as_str()) {
            return Err(format!("插件声明了未授权或受禁权限: {perm}"));
        }
    }
    for card_type in &manifest.contributes.card_types {
        let rendering = card_type.rendering.as_deref().unwrap_or("sandbox");
        if rendering != "sandbox" && rendering != "native" {
            return Err(format!(
                "卡片 {} 的渲染形态非法: {rendering}（仅支持 sandbox / native）",
                card_type.type_id
            ));
        }
        if rendering == "sandbox" && card_type.entry.trim().is_empty() {
            return Err(format!("沙箱卡片 {} 未声明入口文件", card_type.type_id));
        }
    }
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsupported_api_version_and_vault_permission() {
        let bad_ver = r#"{"apiVersion":"2.0","id":"a.b","name":"x","version":"1.0.0","permissions":[],"contributes":{}}"#;
        assert!(parse_and_validate_manifest(bad_ver).is_err());

        let bad_perm = r#"{"apiVersion":"1.0","id":"a.b","name":"x","version":"1.0.0","permissions":["vault.read"],"contributes":{}}"#;
        assert!(parse_and_validate_manifest(bad_perm).is_err());
    }

    #[test]
    fn accepts_native_rendering_card_without_entry_and_rejects_missing_sandbox_entry() {
        let native = r#"{
            "apiVersion": "1.0",
            "id": "builtin.mail",
            "name": "邮箱聚合",
            "version": "1.0.0",
            "permissions": ["net.fetch"],
            "contributes": {
                "cardTypes": [{
                    "typeId": "mail",
                    "title": "邮箱聚合",
                    "entry": "",
                    "rendering": "native",
                    "defaultSize": { "width": 352, "height": 384 },
                    "unique": true
                }]
            }
        }"#;
        let parsed = parse_and_validate_manifest(native).expect("原生渲染卡片无需入口文件");
        assert_eq!(
            parsed.contributes.card_types[0].rendering.as_deref(),
            Some("native")
        );

        let missing_entry = r#"{
            "apiVersion": "1.0",
            "id": "demo.card",
            "name": "示例",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "cardTypes": [{
                    "typeId": "demo",
                    "title": "示例卡片",
                    "entry": "",
                    "defaultSize": { "width": 300, "height": 300 }
                }]
            }
        }"#;
        assert!(parse_and_validate_manifest(missing_entry).is_err());

        let bad_rendering = r#"{
            "apiVersion": "1.0",
            "id": "demo.card",
            "name": "示例",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "cardTypes": [{
                    "typeId": "demo",
                    "title": "示例卡片",
                    "entry": "index.html",
                    "rendering": "wasm",
                    "defaultSize": { "width": 300, "height": 300 }
                }]
            }
        }"#;
        assert!(parse_and_validate_manifest(bad_rendering).is_err());
    }

    #[test]
    fn accepts_valid_manifest_with_allowed_permissions() {
        let valid = r#"{
            "apiVersion": "1.0",
            "id": "demo.card",
            "name": "示例插件",
            "version": "1.0.0",
            "permissions": ["fs.read", "net.fetch"],
            "contributes": {}
        }"#;
        let parsed = parse_and_validate_manifest(valid).expect("合法插件清单应通过校验");
        assert_eq!(parsed.id, "demo.card");
        assert_eq!(parsed.api_version, "1.0");
    }
}
