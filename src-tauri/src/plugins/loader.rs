// 插件目录扫描、主题资源加载与 CSS 安全净化
use super::manifest::parse_and_validate_manifest;
use super::manifest::PluginManifest;
use super::manifest::ThemeAmbientSpec;
use super::manifest::ThemeCardAppearanceSpec;
use super::manifest::ThemeChromeSpec;
use super::manifest::ThemeLayoutPresetSpec;
use super::manifest::ThemePlacementSpec;
use super::manifest::ThemeSurfaceSpec;
use super::manifest::ThemeWorkspaceSpec;
use serde::Deserialize;
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;

/// 已加载的主题数据（供前端应用 CSS 变量、表面模式与控制岛配置）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedTheme {
    pub id: String,
    pub name: String,
    pub tokens: HashMap<String, String>,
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

/// 已加载的悬浮球外观（HTML 模板 + 清洗后的皮肤 CSS + 主题令牌）
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedOrb {
    pub id: String,
    pub name: String,
    /// 已清洗的 HTML 模板内容
    pub html: String,
    /// 已清洗的皮肤 CSS；空字符串表示插件未提供或读取失败
    pub css: String,
    /// 覆盖 --td-* 的令牌；空表示插件未提供或读取失败
    pub tokens: HashMap<String, String>,
}

/// 已加载的完整插件描述（可序列化并通过 Tauri IPC 返回前端）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedPlugin {
    pub manifest: PluginManifest,
    pub plugin_dir: String,
    pub themes: Vec<LoadedTheme>,
    /// 悬浮球外观资源；未声明或资源读取失败时不序列化该字段（前端按 undefined 处理）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orb: Option<LoadedOrb>,
    /// 来源：`builtin`（随应用安装目录分发，删不掉）或 `user`（市场装进数据目录，可卸载）
    #[serde(default)]
    pub source: String,
}

/// 校验并解析插件目录内的相对资源路径，防止路径穿越与符号链接逃逸
pub fn resolve_plugin_asset(plugin_dir: &Path, relative: &str) -> Option<PathBuf> {
    let rel_path = Path::new(relative);
    if rel_path.is_absolute() {
        return None;
    }
    for component in rel_path.components() {
        match component {
            Component::Normal(_) | Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    let canonical_root = fs::canonicalize(plugin_dir).ok()?;
    let canonical_target = fs::canonicalize(plugin_dir.join(rel_path)).ok()?;
    if !canonical_target.starts_with(&canonical_root) {
        return None;
    }
    Some(canonical_target)
}

/// 读取指定已加载插件声明的卡片入口 HTML 内容（经 resolve_plugin_asset 校验防止路径穿越）
pub fn read_plugin_entry_from_plugins(
    plugins: &[LoadedPlugin],
    plugin_id: &str,
    entry: &str,
) -> Result<String, String> {
    let plugin = plugins
        .iter()
        .find(|p| p.manifest.id == plugin_id)
        .ok_or_else(|| format!("未找到插件: {plugin_id}"))?;

    let matched_card = plugin
        .manifest
        .contributes
        .card_types
        .iter()
        .find(|ct| ct.entry == entry)
        .ok_or_else(|| format!("插件 {plugin_id} 未声明入口文件: {entry}"))?;

    let asset_path = resolve_plugin_asset(Path::new(&plugin.plugin_dir), entry)
        .ok_or_else(|| "非法插件入口路径".to_string())?;
    let content =
        fs::read_to_string(&asset_path).map_err(|e| format!("读取插件入口文件失败: {e}"))?;
    if matched_card.rendering.as_deref() == Some("declarative") {
        // 声明式卡片直接在宿主 DOM 挂载：剥离脚本/iframe/on* 以及 backdrop-filter
        let html_clean = sanitize_orb_html(&content);
        let no_std = strip_css_property(&html_clean, "backdrop-filter");
        return Ok(strip_css_property(&no_std, "-webkit-backdrop-filter"));
    }
    Ok(content)
}

/// 从指定起始字节查找平衡括号结束位置的下一索引
fn find_matching_paren_end(bytes: &[u8], open_idx: usize) -> Option<usize> {
    if bytes.get(open_idx) != Some(&b'(') {
        return None;
    }
    let mut depth: usize = 0;
    let mut i = open_idx;
    while i < bytes.len() {
        match bytes[i] {
            b'(' => {
                depth += 1;
            }
            b')' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(i + 1);
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

/// 剥离 ASCII 大小写不敏感的 `<script` 标签及 `@import` 指令、外链 `url(http...)` 与 `expression(...)`
pub fn sanitize_theme_css(css_text: &str) -> String {
    let mut out = String::with_capacity(css_text.len());
    let bytes = css_text.as_bytes();
    let lower = css_text.to_ascii_lowercase();
    let lower_bytes = lower.as_bytes();
    let mut i: usize = 0;

    while i < bytes.len() {
        // 1. 剥离 <script ...> ... </script> 或残留 <script 标签
        if lower[i..].starts_with("<script") {
            if let Some(close_rel) = lower[i..].find("</script>") {
                i += close_rel + "</script>".len();
                continue;
            }
            if let Some(gt_rel) = lower[i..].find('>') {
                i += gt_rel + 1;
                continue;
            }
            break;
        }

        // 2. 剥离 @import ...; 指令
        if lower[i..].starts_with("@import") {
            if let Some(semi_rel) = lower[i..].find(';') {
                i += semi_rel + 1;
                continue;
            }
            if let Some(nl_rel) = lower[i..].find('\n') {
                i += nl_rel + 1;
                continue;
            }
            break;
        }

        // 3. 拦截 expression(...) 调用
        if lower[i..].starts_with("expression") {
            let mut k = i + "expression".len();
            while k < lower_bytes.len() && lower_bytes[k].is_ascii_whitespace() {
                k += 1;
            }
            if lower_bytes.get(k) == Some(&b'(') {
                if let Some(end_idx) = find_matching_paren_end(lower_bytes, k) {
                    out.push_str("none");
                    i = end_idx;
                    continue;
                }
            }
        }

        // 4. 拦截包含 http:// 或 https:// 的外链 url(...)
        if lower[i..].starts_with("url") {
            let mut k = i + "url".len();
            while k < lower_bytes.len() && lower_bytes[k].is_ascii_whitespace() {
                k += 1;
            }
            if lower_bytes.get(k) == Some(&b'(') {
                if let Some(end_idx) = find_matching_paren_end(lower_bytes, k) {
                    let inner = lower[k + 1..end_idx - 1]
                        .trim()
                        .trim_matches(|c| c == '\'' || c == '"')
                        .trim_start();
                    if inner.starts_with("http://") || inner.starts_with("https://") {
                        out.push_str("none");
                        i = end_idx;
                        continue;
                    }
                }
            }
        }

        // 安全复制当前 UTF-8 字符
        if let Some(ch) = css_text[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    out
}

/// 剥离指定 CSS 属性声明（守住桌面透明层禁用 backdrop-filter 的 GPU 红线）
fn strip_css_property(css_text: &str, prop_name: &str) -> String {
    let mut out = String::with_capacity(css_text.len());
    let lower = css_text.to_ascii_lowercase();
    let lower_bytes = lower.as_bytes();
    let prop_len = prop_name.len();
    let mut i: usize = 0;

    while i < css_text.len() {
        if lower[i..].starts_with(prop_name) {
            let prev_ok = i == 0
                || lower_bytes[i - 1].is_ascii_whitespace()
                || matches!(lower_bytes[i - 1], b'{' | b';' | b'*' | b'/');
            if prev_ok {
                let mut k = i + prop_len;
                while k < lower_bytes.len() && lower_bytes[k].is_ascii_whitespace() {
                    k += 1;
                }
                if lower_bytes.get(k) == Some(&b':') {
                    // 跳到当前声明结束分号或块闭合右花括号前
                    k += 1;
                    while k < lower_bytes.len() {
                        if lower_bytes[k] == b';' {
                            k += 1;
                            break;
                        }
                        if lower_bytes[k] == b'}' {
                            break;
                        }
                        k += 1;
                    }
                    i = k;
                    continue;
                }
            }
        }
        if let Some(ch) = css_text[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    out
}

/// 桌面主题包的专用 CSS 净化器：在安全清洗之上剥离 backdrop-filter，防止全屏合成显存飙升
pub fn sanitize_desktop_theme_css(css_text: &str) -> String {
    let safe = sanitize_theme_css(css_text);
    let no_std = strip_css_property(&safe, "backdrop-filter");
    strip_css_property(&no_std, "-webkit-backdrop-filter")
}

/// 从 `at` 起找到标签 `>` 之后的下一字节（跳过引号内的 `>`）
fn find_html_tag_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut i = start;
    let mut quote: Option<u8> = None;
    while i < bytes.len() {
        let byte = bytes[i];
        match quote {
            Some(current) => {
                if byte == current {
                    quote = None;
                }
            }
            None => match byte {
                b'"' | b'\'' => quote = Some(byte),
                b'>' => return Some(i + 1),
                _ => {}
            },
        }
        i += 1;
    }
    None
}

/// 大小写不敏感地判断 `at` 处是否是 `name` 标签（要求标签名后是空白 / `>` / `/`）
fn html_starts_with_tag(lower: &str, at: usize, name: &str) -> bool {
    let Some(tail) = lower.get(at..).and_then(|rest| rest.strip_prefix(name)) else {
        return false;
    };
    matches!(tail.as_bytes().first(), Some(byte) if byte.is_ascii_whitespace() || *byte == b'>' || *byte == b'/')
}

/// 跳过一个成对标签元素；没有闭合标签时只跳过开标签，避免把后续内容一起吃光
fn skip_html_element(lower: &str, start: usize, close_tag: &str) -> usize {
    let bytes = lower.as_bytes();
    let Some(tag_end) = find_html_tag_end(bytes, start) else {
        return bytes.len();
    };
    // 自闭合写法（`<script />`）没有内容，只剥开标签
    if lower[start..tag_end].trim_end().ends_with("/>") {
        return tag_end;
    }
    match lower[tag_end..].find(close_tag) {
        Some(rel) => tag_end + rel + close_tag.len(),
        None => tag_end,
    }
}

/// 清洗单个标签：剥掉 `on*` 事件属性与 `javascript:` 协议，其它属性原样保留
fn sanitize_orb_tag(tag: &str) -> String {
    let mut out = String::with_capacity(tag.len());
    let bytes = tag.as_bytes();
    let lower = tag.to_ascii_lowercase();
    let mut i: usize = 0;
    // 引号内是属性值，不做属性名匹配，只继续剥 `javascript:`
    let mut quote: Option<u8> = None;

    // 标签名区间（含开头的 `<` 与可选的 `/`）：标签名本身绝不当作 `on*` 属性处理
    let mut tag_name_end = usize::from(bytes.first() == Some(&b'<'));
    if bytes.get(tag_name_end) == Some(&b'/') {
        tag_name_end += 1;
    }
    while tag_name_end < bytes.len()
        && !bytes[tag_name_end].is_ascii_whitespace()
        && !matches!(bytes[tag_name_end], b'>' | b'/')
    {
        tag_name_end += 1;
    }

    while i < bytes.len() {
        // 1. 标签名区间原样复制
        if i < tag_name_end {
            let Some(ch) = tag[i..].chars().next() else {
                break;
            };
            out.push(ch);
            i += ch.len_utf8();
            continue;
        }

        // 2. 剥离 javascript: 协议（大小写不敏感，属性值内外都处理）
        if lower[i..].starts_with("javascript:") {
            i += "javascript:".len();
            continue;
        }

        // 3. 引号内的内容原样复制，遇到收尾引号退出
        if let Some(current) = quote {
            let byte = bytes[i];
            let Some(ch) = tag[i..].chars().next() else {
                break;
            };
            out.push(ch);
            i += ch.len_utf8();
            if byte == current {
                quote = None;
            }
            continue;
        }

        // 4. 进入属性值引号
        if matches!(bytes[i], b'"' | b'\'') {
            quote = Some(bytes[i]);
            out.push(char::from(bytes[i]));
            i += 1;
            continue;
        }

        // 5. 属性起始位置：前一个字符是空白、`<`、`/` 或刚闭合的引号
        let at_attr_start = i == 0
            || bytes.get(i - 1).is_some_and(|byte| {
                byte.is_ascii_whitespace() || matches!(*byte, b'<' | b'/' | b'"' | b'\'')
            });
        if at_attr_start {
            let mut name_end = i;
            while name_end < bytes.len()
                && (bytes[name_end].is_ascii_alphanumeric()
                    || matches!(bytes[name_end], b':' | b'-' | b'_'))
            {
                name_end += 1;
            }
            let name = &lower[i..name_end];
            if name.len() > 2
                && name.starts_with("on")
                && name[2..].bytes().all(|byte| byte.is_ascii_alphabetic())
            {
                // 连同 `= 属性值` 一起剥掉
                let mut end = name_end;
                while end < bytes.len() && bytes[end].is_ascii_whitespace() {
                    end += 1;
                }
                if bytes.get(end) == Some(&b'=') {
                    end += 1;
                    while end < bytes.len() && bytes[end].is_ascii_whitespace() {
                        end += 1;
                    }
                    match bytes.get(end) {
                        // 引号属性值：跳到收尾引号之后
                        Some(&value_quote @ (b'"' | b'\'')) => {
                            end += 1;
                            while end < bytes.len() && bytes[end] != value_quote {
                                end += 1;
                            }
                            if end < bytes.len() {
                                end += 1;
                            }
                        }
                        // 无引号属性值：到空白或标签结束为止
                        Some(_) => {
                            while end < bytes.len()
                                && !bytes[end].is_ascii_whitespace()
                                && bytes[end] != b'>'
                            {
                                end += 1;
                            }
                        }
                        None => {}
                    }
                }
                i = end;
                continue;
            }
        }

        // 6. 安全复制当前 UTF-8 字符
        let Some(ch) = tag[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

/// 清洗 orb 模板 HTML：剥离 `<script>` / `<iframe>` / `<object>` / `<embed>`、
/// `on*` 事件属性与 `javascript:` 协议；`<template>`、`data-orb`、`data-orb-value`
/// 等绑定节点与属性必须保留（宿主靠它们挂载行为）。
pub fn sanitize_orb_html(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let bytes = html.as_bytes();
    // to_ascii_lowercase 只改 ASCII 字母，字节长度与原文一致，索引可直接复用
    let lower = html.to_ascii_lowercase();
    let mut i: usize = 0;

    while i < bytes.len() {
        if bytes[i] == b'<' {
            // 1. 整段剥离危险元素（含其内容）
            if html_starts_with_tag(&lower, i, "<script") {
                i = skip_html_element(&lower, i, "</script>");
                continue;
            }
            if html_starts_with_tag(&lower, i, "<iframe") {
                i = skip_html_element(&lower, i, "</iframe>");
                continue;
            }
            if html_starts_with_tag(&lower, i, "<object") {
                i = skip_html_element(&lower, i, "</object>");
                continue;
            }
            // embed 是空元素，没有闭合标签，只剥开标签
            if html_starts_with_tag(&lower, i, "<embed") {
                i = find_html_tag_end(bytes, i).unwrap_or(bytes.len());
                continue;
            }
            // 2. 残留的闭合标签（开标签缺失时也不能漏出去）
            if html_starts_with_tag(&lower, i, "</script")
                || html_starts_with_tag(&lower, i, "</iframe")
                || html_starts_with_tag(&lower, i, "</object")
                || html_starts_with_tag(&lower, i, "</embed")
            {
                i = find_html_tag_end(bytes, i).unwrap_or(bytes.len());
                continue;
            }
            // 3. 注释整段剥掉，避免注释里的标签干扰扫描
            if lower[i..].starts_with("<!--") {
                i = match lower[i + 4..].find("-->") {
                    Some(rel) => i + 4 + rel + 3,
                    None => bytes.len(),
                };
                continue;
            }
            // 4. 普通标签只清洗标签本身，标签间的文本原样保留
            match find_html_tag_end(bytes, i) {
                Some(end) => {
                    out.push_str(&sanitize_orb_tag(&html[i..end]));
                    i = end;
                    continue;
                }
                None => break,
            }
        }

        if let Some(ch) = html[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    out
}

/// 单个 orb 模板 HTML 的体积上限（256 KB），超出则忽略该 orb
const MAX_ORB_HTML_BYTES: u64 = 256 * 1024;
/// 单个 orb 皮肤 CSS 的体积上限（128 KB），超出则忽略该 orb
const MAX_ORB_CSS_BYTES: u64 = 128 * 1024;

/// 加载插件的悬浮球外观资源；任一必需资源缺失或超限时返回 None（不 panic）
fn load_plugin_orb(plugin_dir: &Path, manifest: &PluginManifest) -> Option<LoadedOrb> {
    let contrib = manifest.contributes.orb.as_ref()?;

    // 清单已校验过路径形状，这里再经 resolve_plugin_asset 兜底符号链接逃逸
    let Some(entry_path) = resolve_plugin_asset(plugin_dir, contrib.entry.trim()) else {
        eprintln!(
            "[plugins] 插件 {} 的 orb 入口路径非法，已忽略: {}",
            manifest.id, contrib.entry
        );
        return None;
    };
    let entry_len = fs::metadata(&entry_path)
        .map(|meta| meta.len())
        .unwrap_or(0);
    if entry_len > MAX_ORB_HTML_BYTES {
        eprintln!(
            "[plugins] 插件 {} 的 orb 模板超过 256 KB（{entry_len} 字节），已忽略",
            manifest.id
        );
        return None;
    }
    let Ok(html_raw) = fs::read_to_string(&entry_path) else {
        eprintln!("[plugins] 插件 {} 的 orb 模板读取失败，已忽略", manifest.id);
        return None;
    };

    let mut css = String::new();
    if let Some(css_rel) = contrib
        .css
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        match resolve_plugin_asset(plugin_dir, css_rel) {
            Some(path) => {
                let css_len = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
                if css_len > MAX_ORB_CSS_BYTES {
                    eprintln!(
                        "[plugins] 插件 {} 的 orb 皮肤 CSS 超过 128 KB（{css_len} 字节），已忽略该 orb",
                        manifest.id
                    );
                    return None;
                }
                match fs::read_to_string(&path) {
                    Ok(raw) => css = sanitize_theme_css(&raw),
                    Err(_) => eprintln!(
                        "[plugins] 插件 {} 的 orb 皮肤 CSS 读取失败，已按无样式处理",
                        manifest.id
                    ),
                }
            }
            None => eprintln!(
                "[plugins] 插件 {} 的 orb 皮肤 CSS 路径非法，已按无样式处理: {css_rel}",
                manifest.id
            ),
        }
    }

    let mut tokens = HashMap::new();
    if let Some(tokens_rel) = contrib
        .tokens
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        match resolve_plugin_asset(plugin_dir, tokens_rel)
            .and_then(|path| fs::read_to_string(path).ok())
            .and_then(|raw| serde_json::from_str::<HashMap<String, String>>(&raw).ok())
        {
            Some(parsed) => tokens = parsed,
            None => eprintln!(
                "[plugins] 插件 {} 的 orb 主题令牌读取或解析失败，已按无令牌处理: {tokens_rel}",
                manifest.id
            ),
        }
    }

    Some(LoadedOrb {
        id: contrib.id.clone(),
        name: contrib.name.clone(),
        html: sanitize_orb_html(&html_raw),
        css,
        tokens,
    })
}

/// 加载单个插件声明的所有主题资源
fn load_plugin_themes(plugin_dir: &Path, manifest: &PluginManifest) -> Vec<LoadedTheme> {
    let mut themes = Vec::new();
    for contrib in &manifest.contributes.themes {
        let Some(tokens_path) = resolve_plugin_asset(plugin_dir, &contrib.tokens) else {
            continue;
        };
        let Ok(tokens_raw) = fs::read_to_string(&tokens_path) else {
            continue;
        };
        let Ok(tokens) = serde_json::from_str::<HashMap<String, String>>(&tokens_raw) else {
            continue;
        };

        let css_raw = resolve_plugin_asset(plugin_dir, &contrib.css)
            .and_then(|p| fs::read_to_string(p).ok())
            .unwrap_or_default();

        themes.push(LoadedTheme {
            id: contrib.id.clone(),
            name: contrib.name.clone(),
            tokens,
            css: sanitize_desktop_theme_css(&css_raw),
            surface: contrib.surface.clone(),
            chrome: contrib.chrome.clone(),
            ambient: contrib.ambient.clone(),
            layout_preset: contrib.layout_preset.clone(),
            workspace: contrib.workspace.clone(),
            placement: contrib.placement.clone(),
            card_presets: contrib.card_presets.clone(),
        });
    }
    themes
}

/// 扫描单个插件目录（不递归），把合法插件追加到 out
fn scan_one_dir(dir: &Path, source: &str, out: &mut Vec<LoadedPlugin>) {
    if !dir.exists() || !dir.is_dir() {
        return;
    }

    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };

    for entry in entries.flatten() {
        let plugin_dir = entry.path();
        if !plugin_dir.is_dir() {
            continue;
        }

        let manifest_path = plugin_dir.join("manifest.json");
        if !manifest_path.is_file() {
            continue;
        }

        let Ok(raw_manifest) = fs::read_to_string(&manifest_path) else {
            continue;
        };

        let Ok(manifest) = parse_and_validate_manifest(&raw_manifest) else {
            continue;
        };

        let themes = load_plugin_themes(&plugin_dir, &manifest);
        let orb = load_plugin_orb(&plugin_dir, &manifest);
        out.push(LoadedPlugin {
            manifest,
            plugin_dir: plugin_dir.to_string_lossy().into_owned(),
            themes,
            orb,
            source: source.to_string(),
        });
    }
}

/// 扫描插件根目录，跳过不合法清单并加载所有合规插件
pub fn scan_plugins(plugins_dir: &Path) -> Vec<LoadedPlugin> {
    let mut plugins = Vec::new();
    scan_one_dir(plugins_dir, "user", &mut plugins);
    plugins.sort_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
    plugins
}

/// 按显式来源与优先级扫描多个插件目录：**靠后的目录覆盖靠前的同名插件 id**。
pub fn scan_plugin_dirs_with_sources(dirs: &[(PathBuf, &str)]) -> Vec<LoadedPlugin> {
    let mut by_id: HashMap<String, LoadedPlugin> = HashMap::new();
    for (dir, source) in dirs {
        let mut found = Vec::new();
        scan_one_dir(dir, source, &mut found);
        for plugin in found {
            let id = plugin.manifest.id.as_str();
            let is_vault_id = id == "vault" || id == "builtin.vault";
            if is_vault_id && matches!(*source, "dev" | "user") {
                eprintln!(
                    "[plugins] 已拒绝 {source} 来源加载/覆盖受保护插件 ID `{id}` ({})",
                    plugin.plugin_dir
                );
                continue;
            }
            if *source == "dev" && id.starts_with("builtin.") && by_id.contains_key(id) {
                eprintln!(
                    "[plugins] [dev 调试覆盖] dev 来源覆盖内置插件 `{id}` ({})",
                    plugin.plugin_dir
                );
            }
            by_id.insert(plugin.manifest.id.clone(), plugin);
        }
    }

    let mut plugins: Vec<LoadedPlugin> = by_id.into_values().collect();
    plugins.sort_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
    plugins
}

/// 按优先级扫描多个插件目录：**靠后的目录覆盖靠前的同名插件 id**。
///
/// 典型用法是 `[内置目录（程序目录，只读）, 用户目录（数据目录，可写）]`，
/// 这样市场安装/更新的插件放在用户目录，既不会被覆盖安装抹掉，也能顶替同 id 的内置插件。
pub fn scan_plugin_dirs(dirs: &[PathBuf]) -> Vec<LoadedPlugin> {
    let pairs: Vec<(PathBuf, &str)> = dirs
        .iter()
        .enumerate()
        .map(|(index, dir)| {
            // 约定：第一个目录是随应用分发的 builtin，之后的是用户目录（市场安装于此）
            let source = if index == 0 { "builtin" } else { "user" };
            (dir.clone(), source)
        })
        .collect();
    scan_plugin_dirs_with_sources(&pairs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::SystemTime;
    use std::time::UNIX_EPOCH;

    // 创建唯一临时测试目录
    fn create_temp_dir(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("deckpane_plugin_{tag}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn user_dir_overrides_builtin_plugin_with_same_id() {
        let root = create_temp_dir("multi_dir");
        let builtin = root.join("builtin");
        let user = root.join("user");

        for (base, name) in [(&builtin, "内置版"), (&user, "用户版")] {
            let dir = base.join("demo.theme");
            fs::create_dir_all(&dir).unwrap();
            let manifest = format!(
                r#"{{"apiVersion":"1.0","id":"demo.theme","name":"{name}","version":"1.0.0","permissions":[],"contributes":{{"themes":[]}}}}"#
            );
            fs::write(dir.join("manifest.json"), manifest).unwrap();
        }

        // 用户目录在后 → 覆盖同 id 的内置插件
        let loaded = scan_plugin_dirs(&[builtin.clone(), user.clone()]);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].manifest.name, "用户版");
        assert!(loaded[0].plugin_dir.contains("user"));

        // 顺序反过来时内置版生效，证明规则是「后者覆盖前者」而不是「用户目录优先」
        let reversed = scan_plugin_dirs(&[user, builtin]);
        assert_eq!(reversed.len(), 1);
        assert_eq!(reversed[0].manifest.name, "内置版");

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn scans_temp_plugins_dir_and_skips_invalid_api_version() {
        let root = create_temp_dir("scan");

        let valid_dir = root.join("valid.theme");
        fs::create_dir_all(valid_dir.join("themes")).unwrap();
        fs::write(
            valid_dir.join("manifest.json"),
            r#"{
                "apiVersion": "1.0",
                "id": "valid.theme",
                "name": "合法主题",
                "version": "1.0.0",
                "permissions": [],
                "contributes": {
                    "themes": [
                        {
                            "id": "light-a",
                            "name": "浅色 A",
                            "tokens": "themes/light.json",
                            "css": "themes/custom.css"
                        }
                    ]
                }
            }"#,
        )
        .unwrap();
        fs::write(
            valid_dir.join("themes").join("light.json"),
            r##"{"--td-card-bg": "rgba(255, 255, 255, 0.66)", "--td-accent": "#2563eb"}"##,
        )
        .unwrap();
        fs::write(
            valid_dir.join("themes").join("custom.css"),
            r#"@import url("https://evil.example/a.css"); <script>alert(1)</script> :root { --td-card-bg: #fff; background: url(https://evil.example/bg.png); width: expression(alert(1)); }"#,
        )
        .unwrap();

        let invalid_dir = root.join("invalid.ver");
        fs::create_dir_all(&invalid_dir).unwrap();
        fs::write(
            invalid_dir.join("manifest.json"),
            r#"{
                "apiVersion": "2.0",
                "id": "invalid.ver",
                "name": "不兼容版本",
                "version": "1.0.0",
                "permissions": [],
                "contributes": {}
            }"#,
        )
        .unwrap();

        let loaded = scan_plugins(&root);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].manifest.id, "valid.theme");
        assert_eq!(loaded[0].themes.len(), 1);
        assert_eq!(
            loaded[0].themes[0]
                .tokens
                .get("--td-accent")
                .map(String::as_str),
            Some("#2563eb")
        );
        assert!(!loaded[0].themes[0].css.contains("@import"));
        assert!(!loaded[0].themes[0].css.contains("<script"));
        assert!(!loaded[0].themes[0].css.contains("https://evil.example"));
        assert!(!loaded[0].themes[0].css.contains("expression("));
        assert!(loaded[0].themes[0].css.contains("--td-card-bg"));

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn loads_builtin_themes_pack_a_b_c() {
        let workspace_bundled = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("应存在工作区根目录")
            .join("bundled-plugins");
        let loaded = scan_plugins(&workspace_bundled);
        let builtin = loaded
            .iter()
            .find(|p| p.manifest.id == "builtin.themes")
            .expect("应加载 builtin.themes 官方主题插件");
        assert_eq!(builtin.themes.len(), 3);
        let ids: Vec<&str> = builtin.themes.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["adaptive-clear", "minimal-frameless", "mechanical-reel"]
        );
        assert_eq!(
            builtin.themes[1]
                .tokens
                .get("--td-accent")
                .map(String::as_str),
            Some("#0284c7")
        );
        assert_eq!(
            builtin.themes[1]
                .surface
                .as_ref()
                .and_then(|s| s.mode.as_deref()),
            Some("minimal")
        );
        assert_eq!(
            builtin.themes[1]
                .chrome
                .as_ref()
                .and_then(|c| c.kind.as_deref()),
            Some("orb")
        );
        let mechanical = &builtin.themes[2];
        assert_eq!(
            mechanical
                .workspace
                .as_ref()
                .and_then(|w| w.layout.as_ref())
                .map(|l| l.layout_id.as_str()),
            Some("builtin.mechanical-reel")
        );
        assert_eq!(
            mechanical
                .workspace
                .as_ref()
                .and_then(|w| w.layout.as_ref())
                .and_then(|l| l.default_variant.as_deref()),
            Some("cardstack")
        );
        assert_eq!(builtin.manifest.contributes.workspace_layouts.len(), 1);
        assert_eq!(
            builtin.manifest.contributes.workspace_layouts[0]
                .variants
                .len(),
            4
        );
        assert!(builtin.themes[1]
            .card_presets
            .as_ref()
            .is_some_and(|p| p.contains_key("desktop-clock") && p.contains_key("mail")));
        assert!(builtin
            .manifest
            .contributes
            .card_types
            .iter()
            .any(|ct| ct.type_id == "desktop-clock" && ct.hit_shape.as_deref() == Some("circle")));
        let clock_html =
            read_plugin_entry_from_plugins(&loaded, "builtin.themes", "cards/clock.html")
                .expect("应成功读取并清洗桌面雪镜时钟模板");
        assert!(clock_html.contains("data-widget-value=\"time\""));
        assert!(!clock_html.contains("backdrop-filter"));
        assert_eq!(
            builtin.orb.as_ref().map(|o| o.id.as_str()),
            Some("builtin.orb-halo")
        );
    }

    /// M5 演练：Optional 三个插件迁到市场、宿主目录被删掉之后，Core 四件套必须照常加载。
    ///
    /// 不直接删仓库里的目录，而是让测试扫一个"已经删干净"的临时目录：
    /// `TD_CORE_ONLY_PLUGINS=<dir> cargo test --lib -- --ignored loads_core_only_rehearsal`
    #[test]
    #[ignore = "手动：需要 TD_CORE_ONLY_PLUGINS 指向已移除 Optional 三个插件的目录"]
    fn loads_core_only_rehearsal() {
        let dir = match std::env::var("TD_CORE_ONLY_PLUGINS") {
            Ok(value) => std::path::PathBuf::from(value),
            Err(_) => {
                eprintln!("跳过：未设置 TD_CORE_ONLY_PLUGINS");
                return;
            }
        };
        let loaded = scan_plugins(&dir);
        let ids: Vec<&str> = loaded.iter().map(|p| p.manifest.id.as_str()).collect();
        for core in [
            "builtin.themes",
            "builtin.todo",
            "builtin.desktop-organizer",
            "builtin.mail",
        ] {
            assert!(ids.contains(&core), "缺 Core 插件 {core}，实际：{ids:?}");
        }
        for migrated in [
            "builtin.commands",
            "builtin.clipboard",
            "builtin.monitor-pomodoro",
        ] {
            assert!(
                !ids.contains(&migrated),
                "{migrated} 应该已经从宿主目录移除"
            );
        }
        // 每个留下的插件都必须能读到入口（原生渲染的除外）
        for plugin in &loaded {
            for card in &plugin.manifest.contributes.card_types {
                if card.entry.is_empty() || card.rendering.as_deref() == Some("native") {
                    continue;
                }
                let entry = dir.join(&plugin.manifest.id).join(&card.entry);
                assert!(
                    entry.is_file(),
                    "{} 缺入口 {}",
                    plugin.manifest.id,
                    card.entry
                );
            }
        }
        eprintln!("Core-only 演练通过：{ids:?}");
    }

    #[test]
    fn loads_all_builtin_official_plugins_and_reads_entry_safely() {
        let workspace_bundled = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("应存在工作区根目录")
            .join("bundled-plugins");
        let loaded = scan_plugins(&workspace_bundled);
        let ids: Vec<&str> = loaded.iter().map(|p| p.manifest.id.as_str()).collect();
        // Core 档：永远随安装包附带，缺任一都算回归
        for expected_id in [
            "builtin.themes",
            "builtin.todo",
            "builtin.desktop-organizer",
            "builtin.mail",
        ] {
            assert!(
                ids.contains(&expected_id),
                "缺少内置插件: {expected_id}, 实际加载: {ids:?}"
            );
        }

        // Optional 档：已迁到插件市场分发（M5），仓库里不应再有副本。
        // 这三条的入口/清单校验改在市场安装流程里覆盖（installer 测试 + 真机验证）。
        for migrated_id in [
            "builtin.clipboard",
            "builtin.commands",
            "builtin.monitor-pomodoro",
        ] {
            assert!(
                !ids.contains(&migrated_id),
                "{migrated_id} 应已迁到市场，不应再随安装包分发：{ids:?}"
            );
        }

        // 有沙箱入口的 Core 插件：入口文件必须存在且可读
        let html = read_plugin_entry_from_plugins(&loaded, "builtin.todo", "dist/index.html")
            .expect("应成功读取官方插件入口 HTML");
        assert!(html.contains("<html"));

        // 目录穿越必须被拦住（借 builtin.todo 的目录去读隔壁清单）
        assert!(read_plugin_entry_from_plugins(
            &loaded,
            "builtin.todo",
            "../builtin.themes/manifest.json"
        )
        .is_err());
    }

    #[test]
    fn resolve_plugin_asset_requires_existing_contained_target() {
        let root = create_temp_dir("asset_escape");
        let plugin_dir = root.join("demo.plugin");
        let outside_dir = root.join("outside");
        fs::create_dir_all(plugin_dir.join("dist")).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();
        let entry_file = plugin_dir.join("dist").join("index.html");
        let outside_file = outside_dir.join("secret.txt");
        fs::write(&entry_file, "<html></html>").unwrap();
        fs::write(&outside_file, "outside").unwrap();

        assert!(resolve_plugin_asset(&plugin_dir, "dist/index.html").is_some());
        assert!(resolve_plugin_asset(&plugin_dir, "dist/missing.html").is_none());
        assert!(resolve_plugin_asset(&plugin_dir, "../outside/secret.txt").is_none());

        #[cfg(windows)]
        {
            let link_path = plugin_dir.join("dist").join("escape.html");
            if std::os::windows::fs::symlink_file(&outside_file, &link_path).is_ok() {
                assert!(resolve_plugin_asset(&plugin_dir, "dist/escape.html").is_none());
            }
        }
        #[cfg(unix)]
        {
            let link_path = plugin_dir.join("dist").join("escape.html");
            if std::os::unix::fs::symlink(&outside_file, &link_path).is_ok() {
                assert!(resolve_plugin_asset(&plugin_dir, "dist/escape.html").is_none());
            }
        }

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn program_dir_overrides_legacy_and_bundled() {
        // 三个目录同 id：程序目录 > 旧数据目录 > 内置
        let root = create_temp_dir("three_dirs");
        let bundled = root.join("bundled");
        let legacy = root.join("legacy");
        let program = root.join("program");
        for (base, title) in [
            (&bundled, "内置版"),
            (&legacy, "旧数据目录版"),
            (&program, "程序目录版"),
        ] {
            let dir = base.join("builtin.commands");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(
                dir.join("manifest.json"),
                format!(
                    r#"{{"apiVersion":"1.0","id":"builtin.commands","name":"{title}","version":"1.0.0","permissions":[],"contributes":{{}}}}"#
                ),
            )
            .unwrap();
        }

        let loaded = scan_plugin_dirs(&[bundled, legacy, program]);

        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].manifest.name, "程序目录版");
        assert_eq!(loaded[0].source, "user");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn sanitize_orb_html_strips_executable_markup_and_keeps_bindings() {
        let raw = r#"<div data-orb="drag" class="orb" onclick="steal()">
  <script>alert(1)</script>
  <SCRIPT type="text/javascript">alert(2)</SCRIPT>
  <iframe src="https://evil.example"></iframe>
  <IFRAME src="x"><p>框架内容</p></IFRAME>
  <iframe src="self-closing" />
  <object data="x"><span>对象内容</span></object>
  <embed src="x" />
  <img src="x" onerror=alert(9)>
  <template data-orb-repeat="pages">
    <div data-orb="page-card" data-orb-value="page-index" onload='bad()' OnClick=bad()>
      <a href="javascript:alert(3)">x</a>
      <span data-orb-value="page-name" data-format="padded">01</span>
    </div>
  </template>
  </script>
  <script src="unclosed.js">
</div>"#;
        let cleaned = sanitize_orb_html(raw);
        let lower = cleaned.to_ascii_lowercase();

        // 危险内容全部剥掉（标签、内容、事件属性、协议）
        for banned in [
            "<script",
            "</script",
            "<iframe",
            "</iframe",
            "<object",
            "</object",
            "<embed",
            "onclick",
            "onload",
            "onerror",
            "javascript:",
        ] {
            assert!(
                !lower.contains(banned),
                "应剥掉 {banned}，实际输出: {cleaned}"
            );
        }
        assert!(!cleaned.contains("alert(1)"), "script 内容应一并剥掉");
        assert!(!cleaned.contains("框架内容"), "iframe 内容应一并剥掉");
        assert!(!cleaned.contains("对象内容"), "object 内容应一并剥掉");

        // 行为绑定节点与普通标签/属性必须保留
        for kept in [
            r#"data-orb="drag""#,
            r#"data-orb="page-card""#,
            r#"data-orb-value="page-index""#,
            r#"data-orb-value="page-name""#,
            r#"data-orb-repeat="pages""#,
            "<template",
            r#"class="orb""#,
            r#"data-format="padded""#,
        ] {
            assert!(cleaned.contains(kept), "应保留 {kept}，实际输出: {cleaned}");
        }
    }

    #[test]
    fn loads_and_sanitizes_orb_assets() {
        let root = create_temp_dir("orb_load");
        let dir = root.join("demo.deck-orb");
        fs::create_dir_all(dir.join("orb")).unwrap();
        fs::write(
            dir.join("manifest.json"),
            r#"{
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
            }"#,
        )
        .unwrap();
        fs::write(
            dir.join("orb").join("orb.html"),
            r#"<div data-orb="drag"><script>bad()</script><template data-orb-repeat="pages"></template></div>"#,
        )
        .unwrap();
        fs::write(
            dir.join("orb").join("orb.css"),
            r#"@import url("https://evil.example/a.css"); .td-orb-skin-demo-deck-orb { color: red; }"#,
        )
        .unwrap();
        fs::write(
            dir.join("orb").join("tokens.json"),
            r##"{"--td-accent": "#123456"}"##,
        )
        .unwrap();

        let loaded = scan_plugins(&root);
        assert_eq!(loaded.len(), 1);
        let orb = loaded[0].orb.as_ref().expect("应加载出 orb 资源");
        assert_eq!(orb.id, "demo.deck-orb");
        assert_eq!(orb.name, "卡片工作区球");
        assert!(!orb.html.contains("<script"));
        assert!(orb.html.contains(r#"data-orb="drag""#));
        assert!(orb.html.contains("<template"));
        // CSS 复用现有清洗器：@import 与外链必须被剥离
        assert!(!orb.css.contains("@import"));
        assert!(!orb.css.contains("https://evil.example"));
        assert!(orb.css.contains("color: red"));
        assert_eq!(
            orb.tokens.get("--td-accent").map(String::as_str),
            Some("#123456")
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn orb_without_optional_assets_yields_empty_css_and_tokens() {
        let root = create_temp_dir("orb_min");
        let dir = root.join("demo.min-orb");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("manifest.json"),
            r#"{
                "apiVersion": "1.0",
                "id": "demo.min-orb",
                "name": "极简悬浮球",
                "version": "1.0.0",
                "permissions": [],
                "contributes": {
                    "orb": {
                        "id": "demo.min-orb",
                        "name": "极简球",
                        "entry": "orb.html"
                    }
                }
            }"#,
        )
        .unwrap();
        fs::write(dir.join("orb.html"), r#"<div data-orb="drag"></div>"#).unwrap();

        let loaded = scan_plugins(&root);
        let orb = loaded[0].orb.as_ref().expect("无 css/tokens 也应加载 orb");
        assert_eq!(orb.css, "");
        assert!(orb.tokens.is_empty());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn plugin_ipc_payload_omits_absent_orb_and_keeps_camel_case_shape() {
        let root = create_temp_dir("orb_serde");

        let plain_dir = root.join("demo.plain");
        fs::create_dir_all(&plain_dir).unwrap();
        fs::write(
            plain_dir.join("manifest.json"),
            r#"{"apiVersion":"1.0","id":"demo.plain","name":"无球插件","version":"1.0.0","permissions":[],"contributes":{}}"#,
        )
        .unwrap();

        let skin_dir = root.join("demo.skin");
        fs::create_dir_all(&skin_dir).unwrap();
        fs::write(
            skin_dir.join("manifest.json"),
            r#"{"apiVersion":"1.0","id":"demo.skin","name":"球皮肤","version":"1.0.0","permissions":[],"contributes":{"orb":{"id":"demo.skin","name":"球","entry":"orb.html"}}}"#,
        )
        .unwrap();
        fs::write(skin_dir.join("orb.html"), r#"<div data-orb="drag"></div>"#).unwrap();

        let loaded = scan_plugins(&root);
        let plain = loaded
            .iter()
            .find(|plugin| plugin.manifest.id == "demo.plain")
            .expect("应加载无 orb 插件");
        let plain_json = serde_json::to_value(plain).unwrap();
        assert!(
            plain_json.get("orb").is_none(),
            "未贡献 orb 时不应下发 orb 字段"
        );
        assert!(plain_json.get("pluginDir").is_some(), "字段应为 camelCase");

        let skin = loaded
            .iter()
            .find(|plugin| plugin.manifest.id == "demo.skin")
            .expect("应加载悬浮球皮肤插件");
        let skin_json = serde_json::to_value(skin).unwrap();
        assert_eq!(skin_json["orb"]["id"], "demo.skin");
        assert_eq!(skin_json["orb"]["name"], "球");
        assert_eq!(skin_json["orb"]["html"], r#"<div data-orb="drag"></div>"#);
        assert_eq!(skin_json["orb"]["css"], "");
        assert!(
            skin_json["orb"]["tokens"].is_object(),
            "tokens 应序列化为对象"
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn oversized_orb_assets_are_ignored_without_failing_plugin_load() {
        let root = create_temp_dir("orb_oversize");

        // 超大 HTML：该 orb 置空，插件本身照常加载
        let big_html_dir = root.join("demo.big-orb");
        fs::create_dir_all(&big_html_dir).unwrap();
        fs::write(
            big_html_dir.join("manifest.json"),
            r#"{
                "apiVersion": "1.0",
                "id": "demo.big-orb",
                "name": "超大模板球",
                "version": "1.0.0",
                "permissions": [],
                "contributes": {
                    "orb": { "id": "demo.big-orb", "name": "超大球", "entry": "orb.html" }
                }
            }"#,
        )
        .unwrap();
        fs::write(big_html_dir.join("orb.html"), "<div>".repeat(70 * 1024)).unwrap();

        // 超大 CSS：该 orb 同样置空
        let big_css_dir = root.join("demo.big-css-orb");
        fs::create_dir_all(&big_css_dir).unwrap();
        fs::write(
            big_css_dir.join("manifest.json"),
            r#"{
                "apiVersion": "1.0",
                "id": "demo.big-css-orb",
                "name": "超大样式球",
                "version": "1.0.0",
                "permissions": [],
                "contributes": {
                    "orb": {
                        "id": "demo.big-css-orb",
                        "name": "超大样式球",
                        "entry": "orb.html",
                        "css": "orb.css"
                    }
                }
            }"#,
        )
        .unwrap();
        fs::write(
            big_css_dir.join("orb.html"),
            r#"<div data-orb="drag"></div>"#,
        )
        .unwrap();
        fs::write(big_css_dir.join("orb.css"), "a".repeat(128 * 1024 + 1)).unwrap();

        let loaded = scan_plugins(&root);
        assert_eq!(loaded.len(), 2, "超限只影响 orb 资源，不应丢插件");
        assert!(loaded.iter().all(|plugin| plugin.orb.is_none()));

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn desktop_theme_css_strips_backdrop_filter_and_preserves_other_rules() {
        let raw = ".card { color: #fff; backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(12px); background: rgba(15,23,42,0.5) }";
        let sanitized = sanitize_desktop_theme_css(raw);
        assert!(
            !sanitized.contains("backdrop-filter"),
            "桌面主题 CSS 必须剥离 backdrop-filter: {sanitized}"
        );
        assert!(sanitized.contains("color: #fff;"));
        assert!(sanitized.contains("background: rgba(15,23,42,0.5)"));
    }

    #[test]
    fn loads_theme_pack_v2_fields_from_plugin_manifest() {
        let root = create_temp_dir("theme_v2");
        let dir = root.join("demo.frameless");
        fs::create_dir_all(dir.join("themes")).unwrap();
        fs::write(
            dir.join("manifest.json"),
            r#"{
                "apiVersion": "1.0",
                "id": "demo.frameless",
                "name": "极简主题",
                "version": "1.0.0",
                "permissions": [],
                "contributes": {
                    "themes": [{
                        "id": "demo.minimal",
                        "name": "极简",
                        "tokens": "themes/t.json",
                        "css": "themes/t.css",
                        "surface": { "mode": "frameless", "itemSurface": "bare" },
                        "chrome": { "kind": "bottom-dock", "orbId": "builtin.orb-halo" },
                        "ambient": { "clock": true, "clockStyle": "thin" },
                        "layoutPreset": { "kind": "minimal-symmetric" }
                    }]
                }
            }"#,
        )
        .unwrap();
        fs::write(dir.join("themes/t.json"), r##"{"--td-accent":"#e0f7fa"}"##).unwrap();
        fs::write(
            dir.join("themes/t.css"),
            ".x { backdrop-filter: blur(10px); border: none; }",
        )
        .unwrap();

        let loaded = scan_plugins(&root);
        assert_eq!(loaded.len(), 1);
        let theme = &loaded[0].themes[0];
        assert_eq!(
            theme.surface.as_ref().and_then(|s| s.mode.as_deref()),
            Some("frameless")
        );
        assert_eq!(
            theme.chrome.as_ref().and_then(|c| c.kind.as_deref()),
            Some("bottom-dock")
        );
        assert!(!theme.css.contains("backdrop-filter"));
        assert!(theme.css.contains("border: none;"));

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn blocks_dev_and_user_vault_override_while_allowing_other_dev_builtin_overrides() {
        let root = create_temp_dir("vault_guard");
        let builtin = root.join("builtin");
        let user = root.join("user");
        let dev = root.join("dev");

        let write_plugin = |base: &Path, id: &str, name: &str| {
            let dir = base.join(id);
            fs::create_dir_all(&dir).unwrap();
            let manifest = format!(
                r#"{{"apiVersion":"1.0","id":"{id}","name":"{name}","version":"1.0.0","permissions":[],"contributes":{{"themes":[]}}}}"#
            );
            fs::write(dir.join("manifest.json"), manifest).unwrap();
        };

        write_plugin(&builtin, "builtin.vault", "内置保险箱");
        write_plugin(&builtin, "builtin.clipboard", "内置剪贴板");
        write_plugin(&user, "vault", "伪造用户保险箱");
        write_plugin(&user, "builtin.vault", "伪造用户内置保险箱");
        write_plugin(&dev, "vault", "伪造开发保险箱");
        write_plugin(&dev, "builtin.vault", "伪造开发内置保险箱");
        write_plugin(&dev, "builtin.clipboard", "调试剪贴板");

        let loaded =
            scan_plugin_dirs_with_sources(&[(builtin, "builtin"), (user, "user"), (dev, "dev")]);

        assert!(!loaded.iter().any(|p| p.manifest.id == "vault"));
        let vault_plugin = loaded
            .iter()
            .find(|p| p.manifest.id == "builtin.vault")
            .expect("内置 builtin.vault 应保留");
        assert_eq!(vault_plugin.manifest.name, "内置保险箱");
        assert_eq!(vault_plugin.source, "builtin");

        let clipboard_plugin = loaded
            .iter()
            .find(|p| p.manifest.id == "builtin.clipboard")
            .expect("dev 覆盖 builtin.clipboard 调试应放行");
        assert_eq!(clipboard_plugin.manifest.name, "调试剪贴板");
        assert_eq!(clipboard_plugin.source, "dev");

        fs::remove_dir_all(&root).ok();
    }
}
