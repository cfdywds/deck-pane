//! 桌面主题与布局级自然语言控制宿主工具（`deck_*` 前缀，独立于卡片 `busContract`）

use serde::Serialize;
use serde_json::json;
use serde_json::Value;
use tauri::AppHandle;
use tauri::Emitter;
use tauri::Manager;

use crate::ai::tools::ToolDefinition;
use crate::commands::clamp_font_scale;
use crate::commands::load_cards_from_paths;
use crate::commands::load_settings_from_paths;
use crate::commands::normalize_ambient_clock_mode;
use crate::commands::normalize_desktop_chrome_mode;
use crate::commands::save_cards_to_paths;
use crate::commands::save_settings_to_paths;
use crate::commands::AppState;
use crate::commands::DockSettingsData;
use crate::plugins::loader::LoadedPlugin;
use crate::win32::edge_handle::DockEdge;

pub const HOST_TYPE_ID: &str = "deck-host";

pub const TOOL_LIST_THEMES: &str = "deck_list_themes";
pub const TOOL_GET_LAYOUT: &str = "deck_get_workspace_layout";
pub const TOOL_SET_THEME: &str = "deck_set_theme";
pub const TOOL_SET_APPEARANCE: &str = "deck_set_appearance";
pub const TOOL_SET_CARD_VISIBILITY: &str = "deck_set_card_visibility";

const FALLBACK_THEMES: [(&str, &str); 2] = [
    ("adaptive-clear", "Adaptive Clear（清透自适应）"),
    ("minimal-frameless", "Minimal Frameless（极简无框）"),
];

const CARD_OPACITY_MIN: f64 = 0.30;
const CARD_OPACITY_MAX: f64 = 1.0;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeSummaryItem {
    pub id: String,
    pub name: String,
    pub source: String,
    pub active: bool,
}

/// 判断工具名是否属于桌面宿主控制工具
pub fn is_host_tool(tool_name: &str) -> bool {
    matches!(
        tool_name,
        TOOL_LIST_THEMES
            | TOOL_GET_LAYOUT
            | TOOL_SET_THEME
            | TOOL_SET_APPEARANCE
            | TOOL_SET_CARD_VISIBILITY
    )
}

/// 构建面向 AI / MCP 的宿主控制工具定义列表
pub fn build_host_tools() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            tool_name: TOOL_LIST_THEMES.to_string(),
            type_id: HOST_TYPE_ID.to_string(),
            action: "list_themes".to_string(),
            kind: "query".to_string(),
            risk: "read".to_string(),
            privacy: false,
            description: "列出 Deck Pane 当前全部可用主题（含 ID、名称与是否正在使用）".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            tool_name: TOOL_GET_LAYOUT.to_string(),
            type_id: HOST_TYPE_ID.to_string(),
            action: "get_workspace_layout".to_string(),
            kind: "query".to_string(),
            risk: "read".to_string(),
            privacy: false,
            description: "读取当前桌面主题、透明度、字号缩放、控制岛模式、停靠边缘与卡片显示状态（不含保险箱明细）".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            tool_name: TOOL_SET_THEME.to_string(),
            type_id: HOST_TYPE_ID.to_string(),
            action: "set_theme".to_string(),
            kind: "command".to_string(),
            risk: "write".to_string(),
            privacy: false,
            description: "切换 Deck Pane 桌面主题（请先通过 deck_list_themes 获取合法 themeId）".to_string(),
            parameters: json!({
                "type": "object",
                "required": ["themeId"],
                "properties": {
                    "themeId": { "type": "string", "description": "目标主题 ID" }
                },
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            tool_name: TOOL_SET_APPEARANCE.to_string(),
            type_id: HOST_TYPE_ID.to_string(),
            action: "set_appearance".to_string(),
            kind: "command".to_string(),
            risk: "write".to_string(),
            privacy: false,
            description: "调整桌面外观与布局偏好：透明度(0.30~1.0)、字号缩放(0.85~1.30)、控制岛模式(auto/orb/bottom-dock)、环境时钟(auto/on/off)、抽屉停靠边缘(top/bottom/left/right)、布局锁定".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "cardOpacity": { "type": "number", "minimum": 0.30, "maximum": 1.0 },
                    "fontScale": { "type": "number", "minimum": 0.85, "maximum": 1.30 },
                    "desktopChromeMode": { "type": "string", "enum": ["auto", "orb", "bottom-dock"] },
                    "ambientClock": { "type": "string", "enum": ["auto", "on", "off"] },
                    "dockEdge": { "type": "string", "enum": ["top", "bottom", "left", "right"] },
                    "layoutLocked": { "type": "boolean" }
                },
                "additionalProperties": false
            }),
        },
        ToolDefinition {
            tool_name: TOOL_SET_CARD_VISIBILITY.to_string(),
            type_id: HOST_TYPE_ID.to_string(),
            action: "set_card_visibility".to_string(),
            kind: "command".to_string(),
            risk: "write".to_string(),
            privacy: false,
            description: "显示/隐藏、折叠/展开或切换某张卡片在边缘抽屉中的可见性（可传 cardId 或精确 title；禁止操作 vault）".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "cardId": { "type": "string", "description": "卡片实例 ID" },
                    "title": { "type": "string", "description": "卡片标题（仅当未传 cardId 时匹配）" },
                    "hidden": { "type": "boolean", "description": "是否在桌面隐藏" },
                    "collapsed": { "type": "boolean", "description": "是否折叠为标题栏" },
                    "hiddenInDrawer": { "type": "boolean", "description": "是否在边缘抽屉隐藏" }
                },
                "additionalProperties": false
            }),
        },
    ]
}

/// 汇总内置回退主题与已启用插件提供的主题清单
pub fn collect_available_themes(
    plugins: &[LoadedPlugin],
    enabled_plugins: &[String],
    active_theme_id: &str,
) -> Vec<ThemeSummaryItem> {
    let mut items: Vec<ThemeSummaryItem> = Vec::new();
    for (id, name) in FALLBACK_THEMES {
        items.push(ThemeSummaryItem {
            id: id.to_string(),
            name: name.to_string(),
            source: "builtin".to_string(),
            active: id == active_theme_id,
        });
    }
    for plugin in plugins {
        if !enabled_plugins.iter().any(|pid| pid == &plugin.manifest.id) {
            continue;
        }
        for theme in &plugin.themes {
            if items.iter().any(|existing| existing.id == theme.id) {
                continue;
            }
            items.push(ThemeSummaryItem {
                id: theme.id.clone(),
                name: theme.name.clone(),
                source: plugin.manifest.id.clone(),
                active: theme.id == active_theme_id,
            });
        }
    }
    items
}

/// 执行宿主外观字段补丁（纯函数，便于单测）
pub fn apply_appearance_patch(
    settings: &mut DockSettingsData,
    params: &Value,
) -> Result<(Vec<String>, bool), String> {
    let obj = params
        .as_object()
        .ok_or_else(|| "外观设置参数必须是 JSON 对象".to_string())?;
    let mut changed: Vec<String> = Vec::new();
    let mut edge_changed = false;

    if let Some(opacity) = obj.get("cardOpacity").and_then(Value::as_f64) {
        if !opacity.is_finite() {
            return Err("cardOpacity 必须是有限数字".to_string());
        }
        settings.card_opacity = opacity.clamp(CARD_OPACITY_MIN, CARD_OPACITY_MAX);
        changed.push(format!("cardOpacity={:.2}", settings.card_opacity));
    }
    if let Some(scale) = obj.get("fontScale").and_then(Value::as_f64) {
        if !scale.is_finite() {
            return Err("fontScale 必须是有限数字".to_string());
        }
        settings.font_scale = clamp_font_scale(scale);
        changed.push(format!("fontScale={:.2}", settings.font_scale));
    }
    if let Some(mode) = obj.get("desktopChromeMode").and_then(Value::as_str) {
        settings.desktop_chrome_mode = normalize_desktop_chrome_mode(mode);
        changed.push(format!(
            "desktopChromeMode={}",
            settings.desktop_chrome_mode
        ));
    }
    if let Some(clock) = obj.get("ambientClock").and_then(Value::as_str) {
        settings.ambient_clock = normalize_ambient_clock_mode(clock);
        changed.push(format!("ambientClock={}", settings.ambient_clock));
    }
    if let Some(raw_edge) = obj.get("dockEdge").and_then(Value::as_str) {
        let next_edge = match raw_edge.trim().to_ascii_lowercase().as_str() {
            "top" => DockEdge::Top,
            "bottom" => DockEdge::Bottom,
            "left" => DockEdge::Left,
            "right" => DockEdge::Right,
            _ => return Err("dockEdge 仅支持 top / bottom / left / right".to_string()),
        };
        edge_changed = settings.dock_edge != next_edge;
        settings.dock_edge = next_edge;
        changed.push(format!("dockEdge={}", raw_edge.trim().to_ascii_lowercase()));
    }
    if let Some(locked) = obj.get("layoutLocked").and_then(Value::as_bool) {
        settings.layout_locked = locked;
        changed.push(format!("layoutLocked={locked}"));
    }

    if changed.is_empty() {
        return Err("未提供任何有效的外观或布局参数".to_string());
    }
    Ok((changed, edge_changed))
}

/// 在卡片 JSON 数组中安全修改目标卡片的可见性/折叠状态（硬拒 `vault`）
pub fn apply_card_visibility_patch(cards: &mut Value, params: &Value) -> Result<Value, String> {
    let arr = cards
        .as_array_mut()
        .ok_or_else(|| "卡片配置文件格式异常".to_string())?;
    let card_id = params
        .get("cardId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let title = params
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if card_id.is_none() && title.is_none() {
        return Err("请至少提供 cardId 或 title".to_string());
    }

    let matched_indices: Vec<usize> = arr
        .iter()
        .enumerate()
        .filter(|(_, item)| {
            if let Some(id) = card_id {
                return item.get("id").and_then(Value::as_str) == Some(id);
            }
            if let Some(target_title) = title {
                return item
                    .get("title")
                    .and_then(Value::as_str)
                    .map(|t| t.eq_ignore_ascii_case(target_title))
                    .unwrap_or(false);
            }
            false
        })
        .map(|(idx, _)| idx)
        .collect();

    if matched_indices.is_empty() {
        return Err("未找到匹配的卡片实例".to_string());
    }
    if matched_indices.len() > 1 {
        let candidates: Vec<String> = matched_indices
            .iter()
            .filter_map(|&idx| {
                let c = &arr[idx];
                let id = c.get("id").and_then(Value::as_str)?;
                let t = c.get("title").and_then(Value::as_str).unwrap_or("未命名");
                Some(format!("{t} ({id})"))
            })
            .collect();
        return Err(format!(
            "匹配到多张同名卡片，请改传 cardId 精确指定：{}",
            candidates.join("、")
        ));
    }

    let card = arr[matched_indices[0]]
        .as_object_mut()
        .ok_or_else(|| "目标卡片数据结构异常".to_string())?;
    let kind = card.get("kind").and_then(Value::as_str).unwrap_or("");
    let plugin_type = card
        .get("pluginTypeId")
        .and_then(Value::as_str)
        .unwrap_or("");
    if kind == "vault" || plugin_type == "vault" || plugin_type.starts_with("vault.") {
        return Err("密钥保险箱（vault）受系统级安全策略保护，禁止 AI 调整".to_string());
    }

    let mut changed = false;
    if let Some(hidden) = params.get("hidden").and_then(Value::as_bool) {
        card.insert("hidden".to_string(), Value::Bool(hidden));
        changed = true;
    }
    if let Some(collapsed) = params.get("collapsed").and_then(Value::as_bool) {
        card.insert("collapsed".to_string(), Value::Bool(collapsed));
        changed = true;
    }
    if let Some(hidden_in_drawer) = params.get("hiddenInDrawer").and_then(Value::as_bool) {
        card.insert("hiddenInDrawer".to_string(), Value::Bool(hidden_in_drawer));
        card.insert("pinnedInDrawer".to_string(), Value::Bool(!hidden_in_drawer));
        changed = true;
    }
    if !changed {
        return Err("请至少指定 hidden / collapsed / hiddenInDrawer 之一".to_string());
    }

    Ok(json!({
        "ok": true,
        "cardId": card.get("id").cloned().unwrap_or(Value::Null),
        "title": card.get("title").cloned().unwrap_or(Value::Null),
        "hidden": card.get("hidden").cloned().unwrap_or(Value::Bool(false)),
        "collapsed": card.get("collapsed").cloned().unwrap_or(Value::Bool(false)),
        "hiddenInDrawer": card.get("hiddenInDrawer").cloned().unwrap_or(Value::Bool(false)),
    }))
}

/// 生成不含 `vault` 的桌面布局摘要 JSON
pub fn summarize_workspace_layout(settings: &DockSettingsData, cards: &Value) -> Value {
    let items: Vec<Value> = cards
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter(|card| {
                    let kind = card.get("kind").and_then(Value::as_str).unwrap_or("");
                    let pt = card
                        .get("pluginTypeId")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    kind != "vault" && pt != "vault" && !pt.starts_with("vault.")
                })
                .map(|card| {
                    json!({
                        "cardId": card.get("id").cloned().unwrap_or(Value::Null),
                        "title": card.get("title").cloned().unwrap_or(Value::Null),
                        "kind": card.get("kind").cloned().unwrap_or(Value::Null),
                        "typeId": card.get("pluginTypeId").or_else(|| card.get("kind")).cloned().unwrap_or(Value::Null),
                        "hidden": card.get("hidden").cloned().unwrap_or(Value::Bool(false)),
                        "collapsed": card.get("collapsed").cloned().unwrap_or(Value::Bool(false)),
                        "hiddenInDrawer": card.get("hiddenInDrawer").cloned().unwrap_or(Value::Bool(false)),
                        "page": card.get("desktopLayout").and_then(|l| l.get("page")).cloned().unwrap_or(json!(0)),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    json!({
        "ok": true,
        "themeId": settings.theme_id,
        "cardOpacity": settings.card_opacity,
        "fontScale": settings.font_scale,
        "desktopChromeMode": settings.desktop_chrome_mode,
        "ambientClock": settings.ambient_clock,
        "dockEdge": settings.dock_edge,
        "layoutLocked": settings.layout_locked,
        "cards": items,
    })
}

/// 分发执行桌面宿主控制工具（返回 `Some((ok, json_str, summary))` 表示命中宿主工具）
pub fn execute_host_tool(
    app: &AppHandle,
    tool_name: &str,
    args_json: &str,
) -> Option<(bool, String, String)> {
    if !is_host_tool(tool_name) {
        return None;
    }
    let state = app.try_state::<AppState>()?;
    let parsed: Value = serde_json::from_str(args_json).unwrap_or_else(|_| json!({}));

    let result: Result<Value, String> = match tool_name {
        TOOL_LIST_THEMES => {
            let settings = load_settings_from_paths(&state.paths).unwrap_or_default();
            let plugins = state.plugins.lock().map(|g| g.clone()).unwrap_or_default();
            let themes =
                collect_available_themes(&plugins, &settings.enabled_plugins, &settings.theme_id);
            Ok(json!({ "ok": true, "activeThemeId": settings.theme_id, "themes": themes }))
        }
        TOOL_GET_LAYOUT => {
            let settings = load_settings_from_paths(&state.paths).unwrap_or_default();
            let cards = load_cards_from_paths(&state.paths).unwrap_or_else(|_| json!([]));
            Ok(summarize_workspace_layout(&settings, &cards))
        }
        TOOL_SET_THEME => {
            let target_id = parsed
                .get("themeId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "缺少有效的 themeId".to_string());
            target_id.and_then(|theme_id| {
                let mut settings = load_settings_from_paths(&state.paths)?;
                let plugins = state.plugins.lock().map(|g| g.clone()).unwrap_or_default();
                let available = collect_available_themes(
                    &plugins,
                    &settings.enabled_plugins,
                    &settings.theme_id,
                );
                let Some(found) = available.iter().find(|t| t.id == theme_id) else {
                    return Err(format!(
                        "未找到可用主题 ID：{theme_id}（请先调用 deck_list_themes 查询）"
                    ));
                };
                settings.theme_id = found.id.clone();
                save_settings_to_paths(&state.paths, &settings)?;
                let _ = app.emit("state:settings-updated", &settings);
                Ok(json!({ "ok": true, "themeId": found.id, "name": found.name }))
            })
        }
        TOOL_SET_APPEARANCE => load_settings_from_paths(&state.paths).and_then(|mut settings| {
            let (changed, edge_changed) = apply_appearance_patch(&mut settings, &parsed)?;
            save_settings_to_paths(&state.paths, &settings)?;
            if edge_changed {
                let _ = crate::apply_runtime_settings_reload(app, &settings, true, false);
            }
            let _ = app.emit("state:settings-updated", &settings);
            Ok(json!({ "ok": true, "changed": changed, "themeId": settings.theme_id }))
        }),
        TOOL_SET_CARD_VISIBILITY => {
            let outcome = state
                .cards_write_lock
                .lock()
                .map_err(|_| "卡片存储锁已损坏".to_string())
                .and_then(|_guard| {
                    let mut cards = load_cards_from_paths(&state.paths)?;
                    let summary = apply_card_visibility_patch(&mut cards, &parsed)?;
                    save_cards_to_paths(&state.paths, &cards)?;
                    Ok((cards, summary))
                });
            match outcome {
                Ok((cards, summary)) => {
                    state
                        .cards_rev
                        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let _ = app.emit("state:cards-updated", &cards);
                    Ok(summary)
                }
                Err(err) => Err(err),
            }
        }
        _ => Err("未知的宿主工具".to_string()),
    };

    match result {
        Ok(val) => {
            let raw = serde_json::to_string(&val).unwrap_or_else(|_| "{\"ok\":true}".to_string());
            Some((true, raw.clone(), raw))
        }
        Err(err) => {
            let raw = json!({ "ok": false, "error": err }).to_string();
            Some((false, raw, err))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appearance_patch_clamps_and_rejects_invalid_values() {
        let mut settings = DockSettingsData::default();
        let (changed, edge_changed) = apply_appearance_patch(
            &mut settings,
            &json!({
                "cardOpacity": 0.1,
                "fontScale": 2.0,
                "desktopChromeMode": "bottom-dock",
                "ambientClock": "off",
                "dockEdge": "left",
                "layoutLocked": true
            }),
        )
        .expect("合法补丁应成功");
        assert!(edge_changed);
        assert_eq!(changed.len(), 6);
        assert_eq!(settings.card_opacity, 0.30);
        assert_eq!(settings.font_scale, 1.30);
        assert_eq!(settings.desktop_chrome_mode, "bottom-dock");
        assert_eq!(settings.ambient_clock, "off");
        assert_eq!(settings.dock_edge, DockEdge::Left);
        assert!(settings.layout_locked);

        assert!(apply_appearance_patch(&mut settings, &json!({})).is_err());
        assert!(apply_appearance_patch(&mut settings, &json!({ "dockEdge": "middle" })).is_err());
    }

    #[test]
    fn card_visibility_patch_blocks_vault_and_handles_ambiguity() {
        let mut cards = json!([
            { "id": "c1", "kind": "vault", "title": "密码保险箱", "hidden": false },
            { "id": "c2", "kind": "plugin", "pluginTypeId": "todo-list", "title": "待办", "hidden": false },
            { "id": "c3", "kind": "plugin", "pluginTypeId": "todo-list", "title": "待办", "hidden": false }
        ]);
        assert!(apply_card_visibility_patch(
            &mut cards,
            &json!({ "cardId": "c1", "hidden": true })
        )
        .is_err());
        let amb =
            apply_card_visibility_patch(&mut cards, &json!({ "title": "待办", "collapsed": true }));
        assert!(amb.unwrap_err().contains("匹配到多张同名卡片"));

        let ok = apply_card_visibility_patch(
            &mut cards,
            &json!({ "cardId": "c2", "collapsed": true, "hiddenInDrawer": true }),
        )
        .expect("指定 cardId 应成功");
        assert_eq!(ok["collapsed"], json!(true));
        assert_eq!(ok["hiddenInDrawer"], json!(true));
        assert_eq!(cards[1]["pinnedInDrawer"], json!(false));

        let layout = summarize_workspace_layout(&DockSettingsData::default(), &cards);
        let list = layout["cards"].as_array().unwrap();
        assert_eq!(list.len(), 2);
        assert!(list.iter().all(|c| c["kind"] != "vault"));
    }
}
