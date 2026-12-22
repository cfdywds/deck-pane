// 插件清单结构定义与契约校验
use serde::Deserialize;
use serde::Serialize;
use std::collections::HashMap;
use std::path::Component;
use std::path::Path;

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
    #[serde(default)]
    pub workspace_layouts: Vec<WorkspaceLayoutContribution>,
    /// 悬浮球外观：插件只提供 HTML 模板与皮肤 CSS，行为由宿主按 `data-orb` 挂载
    #[serde(default)]
    pub orb: Option<OrbContribution>,
}

/// 工作区布局变体（如机械轮转舞台的 水车/摩天轮/胶片卷/卡栈）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceLayoutVariant {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// 工作区布局插件贡献项（`contributes.workspaceLayouts[]`）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceLayoutContribution {
    pub layout_id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default = "default_workspace_layout_api_version")]
    pub api_version: u32,
    /// native 仅允许 builtin.* 插件；sandbox 留给第三方
    #[serde(default = "default_workspace_layout_rendering")]
    pub rendering: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    #[serde(default)]
    pub variants: Vec<WorkspaceLayoutVariant>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_variant: Option<String>,
}

fn default_workspace_layout_api_version() -> u32 {
    1
}

fn default_workspace_layout_rendering() -> String {
    "native".to_string()
}

/// 主题内对某个工作区布局的引用
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeWorkspaceLayoutRef {
    pub layout_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_variant: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config: Option<serde_json::Value>,
}

/// 主题表面渲染规格（默认磨砂盒 card / 极简描边 minimal / 无框浮空 frameless）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ThemeSurfaceSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_surface: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tile_style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chrome_visibility: Option<String>,
}

/// 主题配套桌面控制岛规格（悬浮球 orb / 底部居中胶囊 Dock）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ThemeChromeSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orb_id: Option<String>,
}

/// 主题配套桌面环境微件开关（居中数字时钟与边缘对比衬底）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ThemeAmbientSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clock: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clock_style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scrim: Option<bool>,
}

/// 主题推荐的桌面布局预设（用户切换主题时可选一键应用，旧布局自动留快照）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ThemeLayoutPresetSpec {
    pub kind: String,
}

/// 主题空间结构规格（由主题包自行声明：默认主题保留 organizer-left 左右分界，新主题可声明 none 取消分界）
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ThemeWorkspaceSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub split_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<ThemeWorkspaceLayoutRef>,
}

/// 主题包开放的新增卡片落位策略规格
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ThemePlacementSpec {
    /// "flow-top-left"（经典右栏左上向下） | "perimeter-spine"（贴边视觉脊线优先，留白中央视野）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strategy: Option<String>,
    /// 贴边视觉脊线参考宽度（逻辑 px，仅 perimeter-spine 参考）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spine_width: Option<u32>,
}

/// 主题预设给各卡片类型的桌面形态规格（未设定时保持标准卡片，抽屉态自动回退 standard）
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ThemeCardAppearanceSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hit_shape: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drag_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resizable: Option<bool>,
}

/// 主题插件贡献项（兼容 v1 tokens + css，并支持 v2/v3 Theme Pack 形态扩展）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeContribution {
    pub id: String,
    pub name: String,
    pub tokens: String,
    pub css: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface: Option<ThemeSurfaceSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chrome: Option<ThemeChromeSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ambient: Option<ThemeAmbientSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout_preset: Option<ThemeLayoutPresetSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<ThemeWorkspaceSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placement: Option<ThemePlacementSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card_presets: Option<HashMap<String, ThemeCardAppearanceSpec>>,
}

/// 卡片类型插件贡献项
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardTypeContribution {
    pub type_id: String,
    pub title: String,
    pub description: Option<String>,
    /// 卡片入口（沙箱与声明式卡片必填；原生渲染卡片可留空）
    #[serde(default)]
    pub entry: String,
    /// 渲染形态：`sandbox`（默认，iframe + Bridge）/ `native`（宿主原生组件）/ `declarative`（纯 HTML+CSS 宿主直渲）
    #[serde(default)]
    pub rendering: Option<String>,
    /// 卡片壳体形态：`standard`（默认）/ `frameless` / `shaped`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<String>,
    /// 异形命中轮廓：`rect`（默认）/ `circle` / `ellipse` / `custom`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hit_shape: Option<String>,
    /// 拖拽触发方式：`header`（默认）/ `body` / `handle`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drag_mode: Option<String>,
    /// 边缘抽屉表现：`card`（默认，强制转标准矩形卡）/ `compact` / `desktopOnly`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drawer_behavior: Option<String>,
    /// 是否允许右下角自由缩放（缺省 true；定比异形微件可设为 false）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resizable: Option<bool>,
    /// 私密卡片：宿主自动接入统一隐私锁（domain 为 plugin:<typeId>）
    #[serde(default)]
    pub privacy: bool,
    pub default_size: SizeSpec,
    #[serde(default)]
    pub config_schema: HashMap<String, serde_json::Value>,
    /// 唯一卡片：同一 typeId 只允许存在一张（如桌面整理、待办清单）
    #[serde(default)]
    pub unique: bool,
    /// 可选：声明式消息总线能力契约（供 AI 发现、外部网关调用与快捷 API 面板展示）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bus_contract: Option<crate::bus::CardBusContract>,
}

/// 卡片默认尺寸规格
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SizeSpec {
    pub width: u32,
    pub height: u32,
}

/// 悬浮球外观插件贡献项
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrbContribution {
    pub id: String,
    pub name: String,
    /// 相对插件目录的 HTML 模板入口
    pub entry: String,
    /// 可选：皮肤 CSS
    #[serde(default)]
    pub css: Option<String>,
    /// 可选：覆盖 --td-* 令牌的 JSON
    #[serde(default)]
    pub tokens: Option<String>,
}

/// 插件允许声明的最小权限白名单（严禁 vault.read 等高敏权限）
const ALLOWED_PERMISSIONS: &[&str] = &[
    "shell.launch",
    "url.open",
    "fs.read",
    "clipboard.read",
    "clipboard.write",
    "net.fetch",
    "system.stats",
    "desktop.icons",
    "bus.subscribe",
    "bus.publish",
];

/// 校验 orb 资源路径：拒绝绝对路径、盘符与 `..` 段。
///
/// 与安装器解包时的 `sanitize_relative_path` 同口径；这里再做一次是为了让
/// 手工放进插件目录的清单也能在扫描阶段被拦住，而不是等读取资源时才失败。
fn validate_orb_asset_path(field: &str, value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(format!("{field} 不能为空"));
    }
    // 同时按 `/` 与 `\` 切分，保证在任意平台上都能拦住 `..` 段
    if trimmed.split(['/', '\\']).any(|segment| segment == "..") {
        return Err(format!("{field} 不允许包含 `..` 段: {value}"));
    }
    let path = Path::new(trimmed);
    if path.is_absolute()
        || path.components().any(|component| {
            matches!(
                component,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(format!("{field} 必须是插件目录内的相对路径: {value}"));
    }
    Ok(())
}

/// 校验悬浮球外观声明：id 需带厂商前缀，name 限长，资源路径不得越界
fn validate_orb_contribution(orb: &OrbContribution) -> Result<(), String> {
    let id = orb.id.trim();
    if id.is_empty() {
        return Err("orb 的 id 不能为空".to_string());
    }
    if id.chars().count() > 64 {
        return Err(format!("orb 的 id 最长 64 个字符: {id}"));
    }
    if !id
        .chars()
        .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || matches!(ch, '.' | '_' | '-'))
    {
        return Err(format!("orb 的 id 只允许 [a-z0-9._-]: {id}"));
    }
    // 要求厂商前缀，避免市场里出现 `orb` 这种无归属的裸 id
    if !id.contains('.') {
        return Err(format!("orb 的 id 必须带厂商前缀（形如 vendor.orb）: {id}"));
    }

    let name = orb.name.trim();
    if name.is_empty() {
        return Err(format!("orb {id} 的 name 不能为空"));
    }
    if name.chars().count() > 40 {
        return Err(format!("orb {id} 的 name 最长 40 个字符: {name}"));
    }

    validate_orb_asset_path("entry", &orb.entry).map_err(|err| format!("orb {id} 的 {err}"))?;
    if let Some(css) = &orb.css {
        validate_orb_asset_path("css", css).map_err(|err| format!("orb {id} 的 {err}"))?;
    }
    if let Some(tokens) = &orb.tokens {
        validate_orb_asset_path("tokens", tokens).map_err(|err| format!("orb {id} 的 {err}"))?;
    }
    Ok(())
}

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
        if rendering != "sandbox" && rendering != "native" && rendering != "declarative" {
            return Err(format!(
                "卡片 {} 的渲染形态非法: {rendering}（仅支持 sandbox / native / declarative）",
                card_type.type_id
            ));
        }
        if (rendering == "sandbox" || rendering == "declarative")
            && card_type.entry.trim().is_empty()
        {
            return Err(format!("卡片 {} 未声明入口文件", card_type.type_id));
        }
        if let Some(shell) = card_type.shell.as_deref() {
            if !matches!(shell, "standard" | "frameless" | "shaped") {
                return Err(format!("卡片 {} 的 shell 非法: {shell}", card_type.type_id));
            }
        }
        if let Some(hit_shape) = card_type.hit_shape.as_deref() {
            if !matches!(hit_shape, "rect" | "circle" | "ellipse" | "custom") {
                return Err(format!(
                    "卡片 {} 的 hitShape 非法: {hit_shape}",
                    card_type.type_id
                ));
            }
        }
        if let Some(drag_mode) = card_type.drag_mode.as_deref() {
            if !matches!(drag_mode, "header" | "body" | "handle") {
                return Err(format!(
                    "卡片 {} 的 dragMode 非法: {drag_mode}",
                    card_type.type_id
                ));
            }
        }
        if let Some(drawer_behavior) = card_type.drawer_behavior.as_deref() {
            if !matches!(drawer_behavior, "card" | "compact" | "desktopOnly") {
                return Err(format!(
                    "卡片 {} 的 drawerBehavior 非法: {drawer_behavior}",
                    card_type.type_id
                ));
            }
        }
        if let Some(bus_contract) = &card_type.bus_contract {
            crate::bus::validate_bus_contract(&card_type.type_id, bus_contract)?;
        }
    }
    for theme in &manifest.contributes.themes {
        if let Some(workspace) = &theme.workspace {
            if let Some(split_mode) = workspace.split_mode.as_deref() {
                if !matches!(split_mode, "organizer-left" | "none") {
                    return Err(format!(
                        "主题 {} 的 workspace.splitMode 非法: {split_mode}",
                        theme.id
                    ));
                }
            }
            if let Some(layout) = &workspace.layout {
                if layout.layout_id.trim().is_empty() {
                    return Err(format!(
                        "主题 {} 的 workspace.layout.layoutId 不能为空",
                        theme.id
                    ));
                }
            }
        }
        if let Some(placement) = &theme.placement {
            if let Some(strategy) = placement.strategy.as_deref() {
                if !matches!(strategy, "flow-top-left" | "perimeter-spine") {
                    return Err(format!(
                        "主题 {} 的 placement.strategy 非法: {strategy}",
                        theme.id
                    ));
                }
            }
        }
        if let Some(presets) = &theme.card_presets {
            for (card_key, spec) in presets {
                if let Some(variant) = spec.variant.as_deref() {
                    if !matches!(variant, "standard" | "compact") {
                        return Err(format!(
                            "主题 {} 中卡片 {card_key} 的 variant 非法: {variant}",
                            theme.id
                        ));
                    }
                }
                if let Some(shell) = spec.shell.as_deref() {
                    if !matches!(shell, "standard" | "frameless" | "shaped") {
                        return Err(format!(
                            "主题 {} 中卡片 {card_key} 的 shell 非法: {shell}",
                            theme.id
                        ));
                    }
                }
                if let Some(hit_shape) = spec.hit_shape.as_deref() {
                    if !matches!(hit_shape, "rect" | "circle" | "ellipse" | "custom") {
                        return Err(format!(
                            "主题 {} 中卡片 {card_key} 的 hitShape 非法: {hit_shape}",
                            theme.id
                        ));
                    }
                }
                if let Some(drag_mode) = spec.drag_mode.as_deref() {
                    if !matches!(drag_mode, "header" | "body" | "handle") {
                        return Err(format!(
                            "主题 {} 中卡片 {card_key} 的 dragMode 非法: {drag_mode}",
                            theme.id
                        ));
                    }
                }
            }
        }
    }
    for layout in &manifest.contributes.workspace_layouts {
        if layout.layout_id.trim().is_empty() {
            return Err("workspaceLayouts 的 layoutId 不能为空".to_string());
        }
        if layout.api_version == 0 {
            return Err(format!("布局 {} 的 apiVersion 必须 >= 1", layout.layout_id));
        }
        if !matches!(layout.rendering.as_str(), "native" | "sandbox") {
            return Err(format!(
                "布局 {} 的 rendering 非法: {}",
                layout.layout_id, layout.rendering
            ));
        }
        if layout.rendering == "native" && !manifest.id.starts_with("builtin.") {
            return Err(format!(
                "第三方插件 {} 不能声明 native 工作区布局 {}",
                manifest.id, layout.layout_id
            ));
        }
        if let Some(default_variant) = layout.default_variant.as_deref() {
            if !layout.variants.is_empty()
                && !layout
                    .variants
                    .iter()
                    .any(|variant| variant.id == default_variant)
            {
                return Err(format!(
                    "布局 {} 的 defaultVariant 不在 variants 中: {}",
                    layout.layout_id, default_variant
                ));
            }
        }
    }
    if let Some(orb) = &manifest.contributes.orb {
        validate_orb_contribution(orb)?;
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

    #[test]
    fn accepts_valid_orb_contribution() {
        let valid = r#"{
            "apiVersion": "1.0",
            "id": "demo.orb-pack",
            "name": "悬浮球皮肤",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "orb": {
                    "id": "demo.deck-orb",
                    "name": "卡片工作区球",
                    "entry": "orb/orb.html",
                    "css": "orb/orb.css",
                    "tokens": "orb/tokens.json"
                }
            }
        }"#;
        let parsed = parse_and_validate_manifest(valid).expect("合法 orb 声明应通过校验");
        let orb = parsed.contributes.orb.expect("应解析出 orb 声明");
        assert_eq!(orb.id, "demo.deck-orb");
        assert_eq!(orb.name, "卡片工作区球");
        assert_eq!(orb.entry, "orb/orb.html");
        assert_eq!(orb.css.as_deref(), Some("orb/orb.css"));
        assert_eq!(orb.tokens.as_deref(), Some("orb/tokens.json"));
    }

    #[test]
    fn rejects_orb_id_without_vendor_prefix() {
        let no_prefix = r#"{
            "apiVersion": "1.0",
            "id": "demo.orb-pack",
            "name": "悬浮球皮肤",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "orb": {
                    "id": "deck-orb",
                    "name": "卡片工作区球",
                    "entry": "orb.html"
                }
            }
        }"#;
        let err = parse_and_validate_manifest(no_prefix).expect_err("无厂商前缀的 orb id 必须被拒");
        assert!(
            err.contains("厂商前缀"),
            "错误信息应说明厂商前缀要求: {err}"
        );

        // 大写字母同样不在 [a-z0-9._-] 白名单内
        let bad_chars = no_prefix.replace("deck-orb", "Demo.Deck-Orb");
        assert!(parse_and_validate_manifest(&bad_chars).is_err());
    }

    #[test]
    fn rejects_orb_entry_with_parent_dir() {
        let traversal = r#"{
            "apiVersion": "1.0",
            "id": "demo.orb-pack",
            "name": "悬浮球皮肤",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "orb": {
                    "id": "demo.deck-orb",
                    "name": "卡片工作区球",
                    "entry": "../other/orb.html"
                }
            }
        }"#;
        let err = parse_and_validate_manifest(traversal).expect_err("含 `..` 的 entry 必须被拒");
        assert!(err.contains(".."), "错误信息应说明越界路径: {err}");
        assert!(err.contains("entry"), "错误信息应指明字段: {err}");
    }

    #[test]
    fn rejects_orb_asset_paths_outside_plugin_dir() {
        let base = r#"{
            "apiVersion": "1.0",
            "id": "demo.orb-pack",
            "name": "悬浮球皮肤",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "orb": {
                    "id": "demo.deck-orb",
                    "name": "卡片工作区球",
                    "entry": "orb.html"
                }
            }
        }"#;

        // css 绝对路径
        let css_abs = base.replace(
            r#""entry": "orb.html""#,
            r#""entry": "orb.html", "css": "C:/evil/orb.css""#,
        );
        let err = parse_and_validate_manifest(&css_abs).expect_err("绝对路径 css 必须被拒");
        assert!(err.contains("css"), "错误信息应指明 css 字段: {err}");

        // tokens 目录穿越
        let tokens_traversal = base.replace(
            r#""entry": "orb.html""#,
            r#""entry": "orb.html", "tokens": "orb/../../tokens.json""#,
        );
        let err =
            parse_and_validate_manifest(&tokens_traversal).expect_err("含 `..` 的 tokens 必须被拒");
        assert!(err.contains("tokens"), "错误信息应指明 tokens 字段: {err}");

        // 空 name
        let empty_name = base.replace(r#""name": "卡片工作区球""#, r#""name": "   ""#);
        assert!(parse_and_validate_manifest(&empty_name).is_err());
    }

    #[test]
    fn ignores_unknown_orb_fields_for_forward_compatibility() {
        // 旧宿主读到新增字段必须忽略而不是报错；这里用 serde 默认行为兜底
        let future = r#"{
            "apiVersion": "1.0",
            "id": "demo.orb-pack",
            "name": "悬浮球皮肤",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "orbMotions": ["spin"],
                "orb": {
                    "id": "demo.deck-orb",
                    "name": "卡片工作区球",
                    "entry": "orb.html",
                    "futureFlag": true,
                    "motion": { "kind": "spin" }
                }
            }
        }"#;
        let parsed = parse_and_validate_manifest(future).expect("未知字段不应导致解析失败");
        assert_eq!(
            parsed.contributes.orb.as_ref().map(|orb| orb.id.as_str()),
            Some("demo.deck-orb")
        );
    }

    #[test]
    fn parses_theme_pack_v2_and_preserves_v1_compat() {
        let manifest_v2 = r#"{
            "apiVersion": "1.0",
            "id": "demo.frameless",
            "name": "极简主题",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "themes": [
                    {
                        "id": "minimal-frameless",
                        "name": "极简无框",
                        "tokens": "themes/minimal.json",
                        "css": "themes/minimal.css",
                        "surface": {
                            "mode": "frameless",
                            "itemSurface": "bare",
                            "tileStyle": "icon-only",
                            "chromeVisibility": "hover"
                        },
                        "chrome": {
                            "kind": "bottom-dock",
                            "orbId": "builtin.orb-halo"
                        },
                        "ambient": {
                            "clock": true,
                            "clockStyle": "thin",
                            "scrim": true
                        },
                        "layoutPreset": {
                            "kind": "minimal-symmetric"
                        },
                        "placement": {
                            "strategy": "perimeter-spine",
                            "spineWidth": 396
                        }
                    },
                    {
                        "id": "legacy-v1",
                        "name": "旧版主题",
                        "tokens": "themes/legacy.json",
                        "css": "themes/empty.css"
                    }
                ]
            }
        }"#;
        let parsed =
            parse_and_validate_manifest(manifest_v2).expect("Theme Pack v2 与 v1 混合清单应通过");
        assert_eq!(parsed.contributes.themes.len(), 2);
        let v2 = &parsed.contributes.themes[0];
        assert_eq!(
            v2.placement.as_ref().and_then(|p| p.strategy.as_deref()),
            Some("perimeter-spine")
        );
        assert_eq!(v2.placement.as_ref().and_then(|p| p.spine_width), Some(396));

        let bad_placement = r#"{
            "apiVersion": "1.0",
            "id": "demo.bad",
            "name": "非法落位",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "themes": [{
                    "id": "t1",
                    "name": "t1",
                    "tokens": "t.json",
                    "css": "t.css",
                    "placement": { "strategy": "random-invalid" }
                }]
            }
        }"#;
        assert!(parse_and_validate_manifest(bad_placement).is_err());
        assert_eq!(
            v2.surface.as_ref().and_then(|s| s.mode.as_deref()),
            Some("frameless")
        );
        assert_eq!(
            v2.chrome.as_ref().and_then(|c| c.orb_id.as_deref()),
            Some("builtin.orb-halo")
        );
        assert_eq!(v2.ambient.as_ref().and_then(|a| a.clock), Some(true));
        assert_eq!(
            v2.layout_preset.as_ref().map(|p| p.kind.as_str()),
            Some("minimal-symmetric")
        );

        let v1 = &parsed.contributes.themes[1];
        assert!(v1.surface.is_none());
        assert!(v1.chrome.is_none());
    }

    #[test]
    fn parses_shaped_and_declarative_card_contributions() {
        let raw = r##"{
            "apiVersion": "1.0",
            "id": "demo.shaped",
            "name": "异形卡片示例",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "cardTypes": [
                    {
                        "typeId": "desk-pet",
                        "title": "桌宠",
                        "entry": "pet.html",
                        "rendering": "sandbox",
                        "shell": "shaped",
                        "hitShape": "custom",
                        "dragMode": "handle",
                        "drawerBehavior": "desktopOnly",
                        "resizable": false,
                        "defaultSize": { "width": 224, "height": 224 }
                    },
                    {
                        "typeId": "round-clock",
                        "title": "圆钟贴纸",
                        "entry": "clock.html",
                        "rendering": "declarative",
                        "shell": "shaped",
                        "hitShape": "circle",
                        "dragMode": "body",
                        "drawerBehavior": "compact",
                        "defaultSize": { "width": 224, "height": 224 }
                    }
                ]
            }
        }"##;
        let parsed = parse_and_validate_manifest(raw).expect("异形卡片与声明式卡片应通过校验");
        assert_eq!(parsed.contributes.card_types.len(), 2);
        assert_eq!(
            parsed.contributes.card_types[0].shell.as_deref(),
            Some("shaped")
        );
        assert_eq!(parsed.contributes.card_types[0].resizable, Some(false));
        assert_eq!(
            parsed.contributes.card_types[1].rendering.as_deref(),
            Some("declarative")
        );

        let bad_shell = r##"{
            "apiVersion": "1.0",
            "id": "demo.bad",
            "name": "bad",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "cardTypes": [{
                    "typeId": "bad",
                    "title": "bad",
                    "entry": "a.html",
                    "shell": "floating-magic",
                    "defaultSize": { "width": 240, "height": 240 }
                }]
            }
        }"##;
        assert!(parse_and_validate_manifest(bad_shell).is_err());
    }

    #[test]
    fn validates_theme_card_presets_manifest() {
        let raw = r##"{
            "apiVersion": "1.0",
            "id": "demo.theme",
            "name": "theme",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "themes": [{
                    "id": "sticker-frost",
                    "name": "雪镜贴纸",
                    "tokens": "tokens.json",
                    "css": "theme.css",
                    "workspace": { "splitMode": "none" },
                    "cardPresets": {
                        "mail": {
                            "variant": "compact",
                            "shell": "shaped",
                            "hitShape": "rect",
                            "dragMode": "body",
                            "resizable": false
                        }
                    }
                }]
            }
        }"##;
        let parsed = parse_and_validate_manifest(raw).expect("合法的 theme cardPresets 应通过校验");
        let presets = parsed.contributes.themes[0]
            .card_presets
            .as_ref()
            .expect("应保留 cardPresets");
        let mail = presets.get("mail").expect("应包含 mail preset");
        assert_eq!(mail.variant.as_deref(), Some("compact"));
        assert_eq!(mail.shell.as_deref(), Some("shaped"));
        assert_eq!(mail.resizable, Some(false));

        let bad_variant = raw.replace("\"compact\"", "\"giant\"");
        assert!(parse_and_validate_manifest(&bad_variant).is_err());
    }

    #[test]
    fn parses_private_card_flag_and_rejects_non_boolean() {
        let raw = r#"{
            "apiVersion": "1.0",
            "id": "demo.secret",
            "name": "私密卡片",
            "version": "1.0.0",
            "permissions": [],
            "contributes": {
                "cardTypes": [{
                    "typeId": "demo-secret",
                    "title": "私密卡",
                    "entry": "index.html",
                    "privacy": true,
                    "defaultSize": { "width": 240, "height": 240 }
                }]
            }
        }"#;
        let parsed = parse_and_validate_manifest(raw).expect("privacy=true 应通过校验");
        assert!(parsed.contributes.card_types[0].privacy);

        let default_private = raw.replace("\"privacy\": true,", "");
        let parsed_default =
            parse_and_validate_manifest(&default_private).expect("缺省 privacy 应通过校验");
        assert!(!parsed_default.contributes.card_types[0].privacy);

        let invalid = raw.replace("\"privacy\": true", "\"privacy\": \"yes\"");
        assert!(parse_and_validate_manifest(&invalid).is_err());
    }
}
