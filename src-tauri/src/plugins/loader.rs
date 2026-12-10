// 插件目录扫描、主题资源加载与 CSS 安全净化
use super::manifest::parse_and_validate_manifest;
use super::manifest::PluginManifest;
use serde::Deserialize;
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;

/// 已加载的主题数据（供前端应用 CSS 变量与样式覆盖）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedTheme {
    pub id: String,
    pub name: String,
    pub tokens: HashMap<String, String>,
    pub css: String,
}

/// 已加载的完整插件描述（可序列化并通过 Tauri IPC 返回前端）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedPlugin {
    pub manifest: PluginManifest,
    pub plugin_dir: String,
    pub themes: Vec<LoadedTheme>,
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

    let is_declared_entry = plugin
        .manifest
        .contributes
        .card_types
        .iter()
        .any(|ct| ct.entry == entry);
    if !is_declared_entry {
        return Err(format!("插件 {plugin_id} 未声明入口文件: {entry}"));
    }

    let asset_path = resolve_plugin_asset(Path::new(&plugin.plugin_dir), entry)
        .ok_or_else(|| "非法插件入口路径".to_string())?;
    fs::read_to_string(&asset_path).map_err(|e| format!("读取插件入口文件失败: {e}"))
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
            css: sanitize_theme_css(&css_raw),
        });
    }
    themes
}

/// 扫描单个插件目录（不递归），把合法插件追加到 out
fn scan_one_dir(dir: &Path, out: &mut Vec<LoadedPlugin>) {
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
        out.push(LoadedPlugin {
            manifest,
            plugin_dir: plugin_dir.to_string_lossy().into_owned(),
            themes,
        });
    }
}

/// 扫描插件根目录，跳过不合法清单并加载所有合规插件
pub fn scan_plugins(plugins_dir: &Path) -> Vec<LoadedPlugin> {
    let mut plugins = Vec::new();
    scan_one_dir(plugins_dir, &mut plugins);
    plugins.sort_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
    plugins
}

/// 按优先级扫描多个插件目录：**靠后的目录覆盖靠前的同名插件 id**。
///
/// 典型用法是 `[内置目录（程序目录，只读）, 用户目录（数据目录，可写）]`，
/// 这样市场安装/更新的插件放在用户目录，既不会被覆盖安装抹掉，也能顶替同 id 的内置插件。
pub fn scan_plugin_dirs(dirs: &[PathBuf]) -> Vec<LoadedPlugin> {
    let mut by_id: HashMap<String, LoadedPlugin> = HashMap::new();
    for dir in dirs {
        let mut found = Vec::new();
        scan_one_dir(dir, &mut found);
        for plugin in found {
            by_id.insert(plugin.manifest.id.clone(), plugin);
        }
    }

    let mut plugins: Vec<LoadedPlugin> = by_id.into_values().collect();
    plugins.sort_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
    plugins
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
        let workspace_plugins = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("应存在工作区根目录")
            .join("plugins");
        let loaded = scan_plugins(&workspace_plugins);
        let builtin = loaded
            .iter()
            .find(|p| p.manifest.id == "builtin.themes")
            .expect("应加载 builtin.themes 官方主题插件");
        assert_eq!(builtin.themes.len(), 3);
        let ids: Vec<&str> = builtin.themes.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, vec!["light-frosted", "adaptive-clear", "soft-mica"]);
        assert_eq!(
            builtin.themes[2]
                .tokens
                .get("--td-accent")
                .map(String::as_str),
            Some("#38bdf8")
        );
    }

    #[test]
    fn loads_all_builtin_official_plugins_and_reads_entry_safely() {
        let workspace_plugins = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("应存在工作区根目录")
            .join("plugins");
        let loaded = scan_plugins(&workspace_plugins);
        let ids: Vec<&str> = loaded.iter().map(|p| p.manifest.id.as_str()).collect();
        for expected_id in [
            "builtin.themes",
            "builtin.clipboard",
            "builtin.todo",
            "builtin.commands",
            "builtin.monitor-pomodoro",
            "builtin.desktop-organizer",
            "builtin.mail",
        ] {
            assert!(
                ids.contains(&expected_id),
                "缺少官方插件: {expected_id}, 实际加载: {ids:?}"
            );
        }

        let monitor_plugin = loaded
            .iter()
            .find(|p| p.manifest.id == "builtin.monitor-pomodoro")
            .expect("应存在 builtin.monitor-pomodoro");
        let card_type_ids: Vec<&str> = monitor_plugin
            .manifest
            .contributes
            .card_types
            .iter()
            .map(|c| c.type_id.as_str())
            .collect();
        assert!(card_type_ids.contains(&"system-monitor"));
        assert!(card_type_ids.contains(&"pomodoro-timer"));

        // 邮箱卡片是原生渲染插件：无沙箱入口，标记 rendering = native
        let mail_plugin = loaded
            .iter()
            .find(|p| p.manifest.id == "builtin.mail")
            .expect("应存在 builtin.mail");
        let mail_card = &mail_plugin.manifest.contributes.card_types[0];
        assert_eq!(mail_card.type_id, "mail");
        assert_eq!(mail_card.rendering.as_deref(), Some("native"));
        assert!(mail_card.unique);

        let html = read_plugin_entry_from_plugins(&loaded, "builtin.clipboard", "dist/index.html")
            .expect("应成功读取官方插件入口 HTML");
        assert!(html.contains("<html"));

        assert!(read_plugin_entry_from_plugins(
            &loaded,
            "builtin.clipboard",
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
}
