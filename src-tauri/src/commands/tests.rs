use super::*;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

#[test]
fn old_settings_json_without_new_fields_still_loads() {
    // 1.0.0 之前的 settings.json：没有 ignoredPluginVersions / reminders 等后加字段，
    // 必须能读进来（serde default），否则升级后用户会丢全部设置。
    let legacy = r#"{
        "themeId": "soft-mica",
        "dockEdge": "left",
        "hoverDebounceMs": 200,
        "hideDelayMs": 400,
        "fullscreenQuiet": false,
        "layoutLocked": true,
        "autostart": true,
        "singleClickOpen": true,
        "cardOpacity": 0.8,
        "enabledPlugins": ["builtin.todo"]
    }"#;
    let settings: DockSettingsData = serde_json::from_str(legacy).expect("旧配置应能解析");
    assert_eq!(settings.theme_id, "soft-mica");
    assert_eq!(settings.dock_edge, DockEdge::Left);
    assert!(settings.layout_locked);
    assert_eq!(settings.enabled_plugins, vec!["builtin.todo".to_string()]);
    // 新字段走默认值
    assert!(settings.ignored_plugin_versions.is_empty());
    assert!(settings.custom_data_dir.is_none());
    assert_eq!(settings.desktop_chrome_mode, "auto");
    assert_eq!(settings.ambient_clock, "auto");

    let mut invalid = settings.clone();
    invalid.desktop_chrome_mode = "invalid-chrome".to_string();
    invalid.ambient_clock = "invalid-clock".to_string();
    invalid.normalize_font_settings();
    assert_eq!(invalid.desktop_chrome_mode, "auto");
    assert_eq!(invalid.ambient_clock, "auto");
}

#[test]
fn privacy_protection_legacy_keys_migrate_to_unified_domains() {
    let (root, paths) = temp_paths("privacy_migration");
    let settings = DockSettingsData::default();
    let mut legacy = serde_json::to_value(&settings).unwrap();
    legacy["privacy"]["protection"] = serde_json::json!({
        "mail": false,
        "vault": true
    });
    fs::write(
        paths.config_dir.join("settings.json"),
        serde_json::to_string_pretty(&legacy).unwrap(),
    )
    .unwrap();

    let loaded = load_settings_from_paths(&paths).unwrap();
    assert_eq!(loaded.privacy.protection.get(MAIL_DOMAIN), Some(&false));
    assert_eq!(loaded.privacy.protection.get(VAULT_DOMAIN), Some(&true));
    assert!(!loaded.privacy.protection.contains_key("mail"));
    assert!(!loaded.privacy.protection.contains_key("vault"));
    fs::remove_dir_all(root).ok();
}

#[test]
fn legacy_settings_json_without_font_fields_uses_safe_defaults() {
    // 1.1.2 及更早版本的 settings.json 没有 fontFamily / fontScale：
    // 必须能读进来并回退「跟随系统默认字体 + 100% 缩放」，否则升级即丢设置。
    let legacy = r#"{
        "themeId": "light-frosted",
        "dockEdge": "right",
        "hoverDebounceMs": 120,
        "hideDelayMs": 300,
        "fullscreenQuiet": true,
        "layoutLocked": false,
        "autostart": false,
        "singleClickOpen": false,
        "cardOpacity": 0.66,
        "enabledPlugins": []
    }"#;
    let settings: DockSettingsData = serde_json::from_str(legacy).expect("旧配置应能解析");
    assert_eq!(settings.font_family, "");
    assert!((settings.font_scale - 1.0).abs() < f64::EPSILON);
}

#[test]
fn font_scale_is_clamped_and_font_family_is_sanitized() {
    // 越界缩放、NaN、None 之外的垃圾值统一钳位 / 回退
    assert!((clamp_font_scale(0.10) - FONT_SCALE_MIN).abs() < f64::EPSILON);
    assert!((clamp_font_scale(9.99) - FONT_SCALE_MAX).abs() < f64::EPSILON);
    assert!((clamp_font_scale(f64::NAN) - 1.0).abs() < f64::EPSILON);
    assert!((clamp_font_scale(1.2349) - 1.23).abs() < 1e-9);

    // 样式注入串里的分号 / 花括号 / 引号 / 反斜杠必须被剔除
    assert_eq!(
        sanitize_font_family("  Microsoft YaHei UI  "),
        "Microsoft YaHei UI"
    );
    assert_eq!(
        sanitize_font_family("Arial; body{display:none}\"x\""),
        "Arial bodydisplaynonex"
    );
    assert_eq!(sanitize_font_family("   "), "");
    assert_eq!(sanitize_font_family("\\@import"), "@import");

    // 超长垃圾串被截断，避免把整段 CSS 塞进 settings.json
    let long = "F".repeat(200);
    assert_eq!(sanitize_font_family(&long).chars().count(), 96);
}

#[test]
fn settings_font_fields_survive_serialization_roundtrip() {
    let settings = DockSettingsData {
        font_family: "Source Han Sans SC".to_string(),
        font_scale: 1.15,
        ..Default::default()
    };
    let raw = serde_json::to_string(&settings).expect("应能序列化");
    assert!(raw.contains("fontFamily"));
    assert!(raw.contains("fontScale"));
    let back: DockSettingsData = serde_json::from_str(&raw).expect("应能反序列化");
    assert_eq!(back.font_family, "Source Han Sans SC");
    assert!((back.font_scale - 1.15).abs() < f64::EPSILON);
}

#[test]
fn load_and_save_normalize_font_fields_on_disk() {
    let (root, paths) = temp_paths("font_settings");
    // 手改配置文件塞进越界缩放与注入串：读取时应被归一
    let raw = serde_json::json!({
        "fontFamily": "Segoe UI; body{visibility:hidden}",
        "fontScale": 5.0,
    });
    fs::write(
        paths.config_dir.join("settings.json"),
        serde_json::to_string(&raw).unwrap(),
    )
    .unwrap();
    let loaded = load_settings_from_paths(&paths).unwrap();
    assert_eq!(loaded.font_family, "Segoe UI bodyvisibilityhidden");
    assert!((loaded.font_scale - FONT_SCALE_MAX).abs() < f64::EPSILON);

    // 保存侧再归一一次：写入磁盘的值一定是合法且清洗过的
    let dirty = DockSettingsData {
        font_family: "  \"Cascadia Mono\"  ".to_string(),
        font_scale: 0.01,
        ..Default::default()
    };
    save_settings_to_paths(&paths, &dirty).unwrap();
    let saved: DockSettingsData =
        serde_json::from_str(&fs::read_to_string(paths.config_dir.join("settings.json")).unwrap())
            .unwrap();
    assert_eq!(saved.font_family, "Cascadia Mono");
    assert!((saved.font_scale - FONT_SCALE_MIN).abs() < f64::EPSILON);
    fs::remove_dir_all(root).ok();
}

#[test]
fn ignored_plugin_versions_roundtrip_through_json() {
    let mut settings = DockSettingsData::default();
    settings
        .ignored_plugin_versions
        .insert("builtin.commands".to_string(), "1.1.0".to_string());
    let raw = serde_json::to_string(&settings).expect("应能序列化");
    assert!(raw.contains("ignoredPluginVersions"));
    let back: DockSettingsData = serde_json::from_str(&raw).expect("应能反序列化");
    assert_eq!(
        back.ignored_plugin_versions
            .get("builtin.commands")
            .map(String::as_str),
        Some("1.1.0")
    );
}

#[test]
fn drawer_save_preserves_newer_desktop_geometry() {
    let current = serde_json::json!([{ "id": "a", "title": "old", "desktopLayout": { "page": 2, "xPct": 0.7 }, "desktopLayoutsByViewport": { "1000x700": { "page": 2 } } }]);
    let incoming = serde_json::json!([{ "id": "a", "title": "edited", "desktopLayout": { "page": 0, "xPct": 0.1 } }, { "id": "b", "desktopLayout": { "page": 1 } }]);
    let merged = preserve_desktop_geometry(incoming, &current);
    assert_eq!(merged[0]["title"], "edited");
    assert_eq!(merged[0]["desktopLayout"]["page"], 2);
    assert_eq!(merged[0]["desktopLayoutsByViewport"]["1000x700"]["page"], 2);
    assert_eq!(merged[1]["desktopLayout"]["page"], 1);
}

#[test]
fn viewport_save_preserves_concurrent_content_additions_and_deletions() {
    let current = serde_json::json!([{ "id": "a", "title": "new title", "desktopLayout": { "page": 0 } }, { "id": "c", "title": "new card", "desktopLayout": { "page": 0 } }]);
    let incoming = serde_json::json!([{ "id": "a", "title": "old title", "desktopLayout": { "page": 1 } }, { "id": "b", "title": "deleted", "desktopLayout": { "page": 1 } }]);
    let merged = merge_viewport_geometry(current.clone(), &incoming);
    assert_eq!(merged.as_array().unwrap().len(), 2);
    assert_eq!(merged[0]["title"], "new title");
    assert_eq!(merged[0]["desktopLayout"]["page"], 1);
    assert_eq!(merged[1]["id"], "c");
    assert!(!same_card_ids(&current, &incoming));
    assert!(same_card_ids(&current, &current));
}

#[test]
fn apply_card_patch_updates_only_matching_card_and_rejects_missing() {
    let mut cards = serde_json::json!([
        { "id": "c1", "title": "旧标题", "collapsed": false, "desktopLayout": { "xPct": 0.4, "yPct": 0.2, "width": 320, "height": 280 } },
        { "id": "c2", "title": "保留卡", "collapsed": false }
    ]);
    let updated = apply_card_patch_in_list(
        &mut cards,
        serde_json::json!({ "id": "c1", "title": "新标题", "collapsed": true, "desktopLayout": { "xPct": 0.1, "yPct": 0.1, "width": 200, "height": 200 } }),
        true,
    )
    .expect("patch matching card");
    assert_eq!(updated["title"], "新标题");
    assert_eq!(cards[0]["collapsed"], true);
    assert_eq!(cards[0]["desktopLayout"]["xPct"], 0.4);
    assert_eq!(cards[1]["title"], "保留卡");

    let missing_err = apply_card_patch_in_list(
        &mut cards,
        serde_json::json!({ "id": "missing", "title": "不存在" }),
        false,
    )
    .expect_err("missing card must fail");
    assert!(missing_err.contains("未找到待更新的卡片"));
}

fn temp_paths(tag: &str) -> (PathBuf, DataPaths) {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let root = std::env::temp_dir().join(format!("deckpane_cmd_{tag}_{nanos}"));
    let exe_dir = root.join("app");
    let custom_data = root.join("data");
    fs::create_dir_all(&exe_dir).unwrap();
    let paths = DataPaths::resolve(Some(&custom_data), &exe_dir);
    paths.ensure_dirs().unwrap();
    (root, paths)
}

#[test]
fn keeps_original_layout_backup_across_subsequent_saves() {
    let (root, paths) = temp_paths("layout_migration_backup");
    let old = serde_json::json!([{ "id": "a", "desktopLayout": { "xPct": 1.2, "yPct": 0.1, "width": 300, "height": 200 } }]);
    save_cards_to_paths(&paths, &old).unwrap();
    let new = serde_json::json!([{ "id": "a", "desktopLayout": { "page": 1, "xPct": 0.6, "yPct": 0.1, "width": 300, "height": 200 } }]);
    save_cards_to_paths(&paths, &new).unwrap();
    for _ in 0..8 {
        save_cards_to_paths(&paths, &new).unwrap();
    }
    let backup = fs::read_to_string(paths.snapshots_dir.join("cards.pre-layout-v1.json")).unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&backup).unwrap(),
        old
    );
    fs::remove_dir_all(root).ok();
}

#[test]
fn drawer_centering_preserves_all_four_layouts() {
    let work = ScreenRect {
        left: -1920,
        top: 40,
        right: 0,
        bottom: 1080,
    };
    for edge in [
        DockEdge::Left,
        DockEdge::Right,
        DockEdge::Top,
        DockEdge::Bottom,
    ] {
        let side = drawer_bounds(work, edge, false);
        let center = drawer_bounds(work, edge, true);
        assert_eq!(side, compute_drawer_bounds(work, edge));
        assert_eq!(side.right - side.left, center.right - center.left);
        assert_eq!(side.bottom - side.top, center.bottom - center.top);
        assert!((center.left + center.right - work.left - work.right).abs() <= 1);
        assert!((center.top + center.bottom - work.top - work.bottom).abs() <= 1);
    }
}

#[test]
fn drawer_trigger_migrates_only_legacy_keys() {
    let (root, paths) = temp_paths("drawer-trigger");
    let path = paths.config_dir.join("settings.json");
    for (input, expected) in [
        (r#"{"hotkeys":{"toggleDrawer":"Alt+\\"}}"#, "Shift+Space"),
        (
            r#"{"hotkeys":{"desktopLauncher":"Ctrl+Space"}}"#,
            "Ctrl+Space",
        ),
        (
            r#"{"hotkeys":{"toggleDrawer":"Ctrl+D","desktopLauncher":"Ctrl+Space"}}"#,
            "Ctrl+D",
        ),
        (r#"{"hotkeys":{"globalSearch":"Shift+Space"}}"#, "Alt+\\"),
    ] {
        fs::write(&path, input).unwrap();
        let migrated = load_settings_from_paths(&paths).unwrap();
        assert_eq!(migrated.hotkeys.toggle_drawer, expected);
        assert_eq!(migrated.drawer_trigger, DrawerTrigger::Both);
        assert!(!serde_json::to_string(&migrated)
            .unwrap()
            .contains("desktopLauncher"));
    }
    fs::write(
        &path,
        r#"{"drawerTrigger":"hotkey","hotkeys":{"toggleDrawer":"Alt+\\"}}"#,
    )
    .unwrap();
    let current = load_settings_from_paths(&paths).unwrap();
    assert_eq!(current.drawer_trigger, DrawerTrigger::Hotkey);
    assert_eq!(current.hotkeys.toggle_drawer, "Alt+\\");
    fs::remove_dir_all(root).ok();
}

#[test]
fn loads_defaults_and_roundtrips_cards_and_settings_atomically() {
    let (root, paths) = temp_paths("json");

    // 首次启动无 cards.json 时应生成 4 张随包可用的引导示例卡片并落盘（市场可选插件不预置灰卡）
    let default_cards = load_cards_from_paths(&paths).unwrap();
    assert_eq!(default_cards, default_starter_cards());
    let starter_arr = default_cards.as_array().unwrap();
    assert_eq!(starter_arr.len(), 4);
    assert_eq!(starter_arr[0]["title"], "桌面快捷整理");
    assert_eq!(starter_arr[0]["hiddenInDrawer"], true);
    assert_eq!(starter_arr[1]["title"], "开发工具 & 入口");
    assert_eq!(starter_arr[2]["title"], "Todo 待办");
    assert_eq!(starter_arr[3]["title"], "随笔速记");
    assert!(paths.config_dir.join("cards.json").exists());

    // 用户清空所有卡片后保存空数组，后续重新加载应保持 [] 而不会再次重生示例卡片
    let empty_payload = serde_json::json!([]);
    save_cards_to_paths(&paths, &empty_payload).unwrap();
    assert_eq!(load_cards_from_paths(&paths).unwrap(), empty_payload);

    let cards_payload = serde_json::json!([
        { "id": "c1", "title": "常用工具" }
    ]);
    save_cards_to_paths(&paths, &cards_payload).unwrap();
    assert_eq!(load_cards_from_paths(&paths).unwrap(), cards_payload);

    let default_settings = load_settings_from_paths(&paths).unwrap();
    assert_eq!(default_settings.dock_edge, DockEdge::Right);
    assert_eq!(default_settings.hotkeys.toggle_drawer, "Shift+Space");
    assert_eq!(default_settings.drawer_trigger, DrawerTrigger::Both);
    assert!(!default_settings.single_click_open);

    let mut updated = default_settings;
    updated.dock_edge = DockEdge::Left;
    updated.theme_id = "soft-mica".to_string();
    updated.single_click_open = true;
    save_settings_to_paths(&paths, &updated).unwrap();

    let reloaded = load_settings_from_paths(&paths).unwrap();
    assert_eq!(reloaded.dock_edge, DockEdge::Left);
    assert_eq!(reloaded.theme_id, "soft-mica");
    assert!(reloaded.single_click_open);

    // 旧版 settings.json 缺省字段时，反序列化应默认回退双击打开
    let legacy_json = r#"{"themeId":"light-frosted","dockEdge":"right"}"#;
    let legacy_parsed: DockSettingsData = serde_json::from_str(legacy_json).unwrap();
    assert!(!legacy_parsed.single_click_open);

    fs::remove_dir_all(&root).ok();
}

#[test]
fn locked_vault_refuses_upsert_list_and_copy_without_modifying_disk() {
    let (root, paths) = temp_paths("vault_locked");
    let bootstrap_file = root.join("bootstrap.json");

    // 先用主密码创建并落盘一条保险箱凭据
    {
        let mut initial = VaultStore::new(paths.vault_file.clone());
        initial
            .upsert_entry(
                VaultPlainEntry {
                    id: "v1".into(),
                    label: "Test-SSH".into(),
                    host: "127.0.0.1".into(),
                    username: "tester".into(),
                    secret: "dummy-placeholder-secret".into(),
                    source: None,
                },
                Some("test-master-pw"),
            )
            .unwrap();
    }
    let disk_bytes_before = fs::read(&paths.vault_file).unwrap();

    // 模拟重启时无主密码加载失败 -> 保持锁定态，不得回退为空 VaultStore
    let notes = NotesStore::open(&paths.notes_dir, &paths.db_file).unwrap();
    let clipboard = ClipboardDb::open(&paths.db_file).unwrap();
    let mail_db = MailDb::open(&paths.db_file).unwrap();
    let session = VaultSession::open(&paths.vault_file, None);
    assert!(session.is_locked());

    let state = AppState::new(
        paths.clone(),
        bootstrap_file,
        notes,
        clipboard,
        mail_db,
        crate::reminders::ReminderStore::open_in_memory().unwrap(),
        session,
        HitRegionTracker::default(),
        Vec::new(),
    );

    let list_err = state.list_vault_entries_inner().unwrap_err();
    assert!(list_err.contains("锁定"));

    let copy_err = state.reveal_vault_secret_inner("v1").unwrap_err();
    assert!(copy_err.contains("锁定"));

    let upsert_err = state
        .upsert_vault_entry_inner(VaultPlainEntry {
            id: "v2".into(),
            label: "Overwrite-Attempt".into(),
            host: "127.0.0.2".into(),
            username: "admin".into(),
            secret: "dummy-overwrite-secret".into(),
            source: None,
        })
        .unwrap_err();
    assert!(upsert_err.contains("锁定"));

    // 验证磁盘上的 secrets.enc 未被改写或覆盖
    let disk_bytes_after = fs::read(&paths.vault_file).unwrap();
    assert_eq!(disk_bytes_before, disk_bytes_after);

    // 错误主密码解锁失败且仍保持锁定
    assert!(state
        .unlock_vault_inner(Some("wrong-master-pw".to_string()))
        .is_err());
    assert_eq!(fs::read(&paths.vault_file).unwrap(), disk_bytes_before);

    // 正确主密码解锁成功后可正常列出与追加条目
    state
        .unlock_vault_inner(Some("test-master-pw".to_string()))
        .unwrap();
    let masked = state.list_vault_entries_inner().unwrap();
    assert_eq!(masked.len(), 1);
    assert_eq!(masked[0].id, "v1");

    state
        .upsert_vault_entry_inner(VaultPlainEntry {
            id: "v2".into(),
            label: "Added-After-Unlock".into(),
            host: "127.0.0.2".into(),
            username: "admin".into(),
            secret: "dummy-second-secret".into(),
            source: None,
        })
        .unwrap();
    assert_eq!(state.list_vault_entries_inner().unwrap().len(), 2);

    fs::remove_dir_all(&root).ok();
}

#[test]
fn vault_copy_text_is_readable_and_never_leaks_oauth_tokens() {
    // 手填条目：直接给出可读四段
    let manual = VaultPlainEntry {
        id: "vault-1".into(),
        label: "机器狗测试服务器".into(),
        host: "192.168.1.225".into(),
        username: "root".into(),
        secret: "Passw0rd!".into(),
        source: Some("manual".into()),
    };
    let text = vault_copy_text(&manual);
    assert_eq!(
        text,
        "名称：机器狗测试服务器\n主机：192.168.1.225\n账号：root\n密码：Passw0rd!"
    );
    assert!(!text.contains("类型："));

    // 邮箱联动条目：从加密凭据里取密码，而不是把 JSON 原样复制出去
    let credentials = MailCredentials {
        password: Some("mail-auth-code".into()),
        oauth_client_id: Some("client-id".into()),
        oauth_client_secret: Some("client-secret-value".into()),
        oauth_refresh_token: Some("refresh-token-value".into()),
    };
    let mail_entry = VaultPlainEntry {
        id: "mail:acc-1".into(),
        label: "运达".into(),
        host: "mail.yunda-tec.com".into(),
        username: "103955@yunda-tec.com".into(),
        secret: credentials.encode().unwrap(),
        source: Some("mail".into()),
    };
    let mail_text = vault_copy_text(&mail_entry);
    assert!(mail_text.contains("名称：运达"));
    assert!(mail_text.contains("主机：mail.yunda-tec.com"));
    assert!(mail_text.contains("账号：103955@yunda-tec.com"));
    assert!(mail_text.contains("密码：mail-auth-code"));
    assert!(mail_text.contains("类型：邮箱账号"));
    // 拷贝文本绝不能出现 JSON 结构或 OAuth 敏感字段
    assert!(!mail_text.contains('{'));
    assert!(!mail_text.contains("client-secret-value"));
    assert!(!mail_text.contains("refresh-token-value"));

    // 仅 OAuth2 授权（无密码）时给出明确说明
    let oauth_only = VaultPlainEntry {
        secret: MailCredentials {
            password: None,
            oauth_client_id: None,
            oauth_client_secret: None,
            oauth_refresh_token: Some("refresh-token-value".into()),
        }
        .encode()
        .unwrap(),
        ..mail_entry
    };
    assert!(vault_copy_text(&oauth_only).contains("密码：（OAuth2 授权，无固定密码）"));
}

#[test]
fn deleting_vault_entries_requires_unlocked_vault() {
    let (root, paths) = temp_paths("vault_delete");
    {
        let mut initial = VaultStore::new(paths.vault_file.clone());
        initial
            .upsert_entry(
                VaultPlainEntry {
                    id: "vault-del".into(),
                    label: "待删除".into(),
                    host: "10.0.0.9".into(),
                    username: "root".into(),
                    secret: "dummy-delete-secret".into(),
                    source: None,
                },
                Some("test-master-pw"),
            )
            .unwrap();
    }
    let bootstrap_file = root.join("bootstrap.json");
    let locked_session = VaultSession::open(&paths.vault_file, None);
    assert!(locked_session.is_locked());
    let state = AppState::new(
        paths.clone(),
        bootstrap_file.clone(),
        NotesStore::open(&paths.notes_dir, &paths.db_file).unwrap(),
        ClipboardDb::open(&paths.db_file).unwrap(),
        MailDb::open(&paths.db_file).unwrap(),
        crate::reminders::ReminderStore::open_in_memory().unwrap(),
        locked_session,
        HitRegionTracker::default(),
        Vec::new(),
    );
    // 锁定状态下禁止删除，磁盘内容保持不变
    assert!(state.delete_vault_entry_inner("vault-del").is_err());
    assert!(paths.vault_file.exists());

    state
        .unlock_vault_inner(Some("test-master-pw".to_string()))
        .unwrap();
    assert!(state.delete_vault_entry_inner("vault-del").unwrap());
    assert!(state.list_vault_entries_inner().unwrap().is_empty());
    // 重复删除幂等返回 false
    assert!(!state.delete_vault_entry_inner("vault-del").unwrap());

    fs::remove_dir_all(&root).ok();
}

#[test]
fn editing_vault_entry_keeps_original_secret_and_source_when_blank() {
    let (root, paths) = temp_paths("vault_edit");
    let state = AppState::new(
        paths.clone(),
        root.join("bootstrap.json"),
        NotesStore::open(&paths.notes_dir, &paths.db_file).unwrap(),
        ClipboardDb::open(&paths.db_file).unwrap(),
        MailDb::open(&paths.db_file).unwrap(),
        crate::reminders::ReminderStore::open_in_memory().unwrap(),
        VaultSession::open(&paths.vault_file, None),
        HitRegionTracker::default(),
        Vec::new(),
    );
    state
        .unlock_vault_inner(Some("test-master-pw".to_string()))
        .unwrap();
    state
        .upsert_vault_entry_inner(VaultPlainEntry {
            id: "mail:acc-edit".into(),
            label: "运达".into(),
            host: "mail.yunda-tec.com".into(),
            username: "me@example.com".into(),
            secret: "original-secret".into(),
            source: Some("mail".into()),
        })
        .unwrap();

    // 只改名称、留空密钥与来源：密钥与来源都保持不变
    state
        .upsert_vault_entry_inner(VaultPlainEntry {
            id: "mail:acc-edit".into(),
            label: "运达（改名）".into(),
            host: "mail.yunda-tec.com".into(),
            username: "me@example.com".into(),
            secret: String::new(),
            source: None,
        })
        .unwrap();
    let entry = state.reveal_vault_entry_inner("mail:acc-edit").unwrap();
    assert_eq!(entry.label, "运达（改名）");
    assert_eq!(entry.secret, "original-secret");
    assert_eq!(entry.source.as_deref(), Some("mail"));

    // 新建条目未指定来源时默认标记为手填
    state
        .upsert_vault_entry_inner(VaultPlainEntry {
            id: "vault-new".into(),
            label: "手填".into(),
            host: String::new(),
            username: String::new(),
            secret: "s".into(),
            source: None,
        })
        .unwrap();
    assert_eq!(
        state
            .reveal_vault_entry_inner("vault-new")
            .unwrap()
            .source
            .as_deref(),
        Some("manual")
    );

    fs::remove_dir_all(&root).ok();
}

#[test]
fn locked_vault_refuses_mail_credentials_but_allows_masked_metadata_query() {
    let (root, paths) = temp_paths("mail_locked");
    let account = MailAccountRow {
        id: "mail-acc-a".to_string(),
        provider: "qq".to_string(),
        protocol: "imap".to_string(),
        label: "QQ 个人".to_string(),
        email: "acc-a@example.com".to_string(),
        username: "acc-a@example.com".to_string(),
        imap_host: "imap.qq.com".to_string(),
        imap_port: 993,
        tls_mode: "ssl".to_string(),
        auth_type: "password".to_string(),
        webmail_url: "https://mail.qq.com".to_string(),
        color: "#12b7f5".to_string(),
        enabled: true,
        last_sync_at: None,
        last_error: None,
        sort_order: 0,
    };
    let credentials = MailCredentials {
        password: Some("imap-auth-code-placeholder".to_string()),
        ..Default::default()
    };

    // 锁定态保险箱：保存与读取凭据都必须被拒绝
    let mut locked = VaultSession {
        store: None,
        locked_reason: Some("主密码错误或本地凭据无法验证".to_string()),
    };
    let write_err =
        write_mail_credentials_to_vault(&mut locked, None, &account, &credentials).unwrap_err();
    assert!(write_err.contains("锁定"));
    assert!(read_mail_credentials_from_vault(&locked, "mail-acc-a").is_err());

    // 锁定期间仍可查询已脱敏的本地元数据（不含任何凭据）
    let db = MailDb::open(&paths.db_file).unwrap();
    db.upsert_account(&account).unwrap();
    let overview = db.query_overview(25).unwrap();
    assert_eq!(overview.accounts.len(), 1);
    assert_eq!(overview.accounts[0].label, "QQ 个人");
    assert_eq!(overview.accounts[0].webmail_url, "https://mail.qq.com");
    assert!(!format!("{:?}", overview.accounts[0]).contains("imap-auth-code-placeholder"));

    // AppState 层同样拒绝在锁定态写入邮箱凭据
    let state = AppState::new(
        paths.clone(),
        root.join("bootstrap.json"),
        NotesStore::open(&paths.notes_dir, &paths.db_file).unwrap(),
        ClipboardDb::open(&paths.db_file).unwrap(),
        MailDb::open(&paths.db_file).unwrap(),
        crate::reminders::ReminderStore::open_in_memory().unwrap(),
        locked,
        HitRegionTracker::default(),
        Vec::new(),
    );
    let state_err = state
        .save_mail_credentials(&account, &credentials)
        .unwrap_err();
    assert!(state_err.contains("锁定"));
    assert!(state.read_mail_credentials_optional("mail-acc-a").is_err());

    // 未锁定保险箱可正常加密写入并与磁盘往返读取
    let mut unlocked = VaultSession {
        store: Some(VaultStore::new(paths.vault_file.clone())),
        locked_reason: None,
    };
    write_mail_credentials_to_vault(&mut unlocked, Some("master-pw"), &account, &credentials)
        .unwrap();
    let restored = read_mail_credentials_from_vault(&unlocked, "mail-acc-a")
        .unwrap()
        .expect("解锁后应能读取凭据");
    assert_eq!(
        restored.password.as_deref(),
        Some("imap-auth-code-placeholder")
    );

    let store = unlocked.store.as_mut().unwrap();
    assert!(store
        .remove_entry("mail:mail-acc-a", Some("master-pw"))
        .unwrap());
    assert!(store.reveal_secret("mail:mail-acc-a").is_none());
    assert!(!store
        .remove_entry("mail:mail-acc-a", Some("master-pw"))
        .unwrap());

    fs::remove_dir_all(&root).ok();
}

#[test]
fn detects_stale_body_cache_with_unresolved_inline_images() {
    let mut detail = MailMessageDetail {
        account_id: "mail-acc-a".to_string(),
        uid: 1,
        subject: "主题".to_string(),
        sender: "a@example.com".to_string(),
        recipients: "b@example.com".to_string(),
        cc: String::new(),
        date_display: "2026-12-02 10:00".to_string(),
        seen: false,
        body_text: None,
        body_html: None,
        attachments: Vec::new(),
        attachments_cached: true,
    };
    // 完全未缓存 -> 需要拉取
    assert!(mail_body_needs_refresh(&detail));

    // 已缓存纯文本 -> 不需要拉取
    detail.body_text = Some("正文".to_string());
    assert!(!mail_body_needs_refresh(&detail));

    // 已缓存但 HTML 仍含 cid: 内嵌图片引用 -> 旧版本缓存，需要重新拉取
    detail.body_html = Some("<p>正文</p><img src=\"cid:logo1@local\">".to_string());
    assert!(mail_body_needs_refresh(&detail));

    // 已内联为 data URL -> 缓存可复用
    detail.body_html = Some("<p>正文</p><img src=\"data:image/png;base64,AAAA\">".to_string());
    assert!(!mail_body_needs_refresh(&detail));
}

#[test]
fn classifies_dropped_dirs_tools_and_files() {
    let root = std::env::temp_dir().join(format!(
        "deck_pane_drop_test_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let sub_dir = root.join("中转");
    let exe_file = root.join("demo.exe");
    let bat_file = root.join("run.bat");
    let doc_file = root.join("readme.md");
    fs::create_dir_all(&sub_dir).unwrap();
    fs::write(&exe_file, b"mz").unwrap();
    fs::write(&bat_file, b"echo hi").unwrap();
    fs::write(&doc_file, b"# hi").unwrap();

    let items = classify_dropped_paths(vec![
        sub_dir.to_string_lossy().to_string(),
        exe_file.to_string_lossy().to_string(),
        bat_file.to_string_lossy().to_string(),
        doc_file.to_string_lossy().to_string(),
    ]);

    assert_eq!(items.len(), 4);
    assert!(items[0].is_dir);
    assert_eq!(items[0].kind, "folder");
    assert_eq!(items[0].name, "中转");

    assert!(!items[1].is_dir);
    assert_eq!(items[1].kind, "tool");
    assert_eq!(items[1].subtype.as_deref(), Some("exe"));

    assert_eq!(items[2].kind, "tool");
    assert_eq!(items[2].subtype.as_deref(), Some("script"));

    assert_eq!(items[3].kind, "file");

    fs::remove_dir_all(&root).ok();
}

#[test]
fn layout_history_roundtrips_and_caps_at_thirty_entries() {
    let (root, paths) = temp_paths("layout_history");
    let empty = load_layout_history_from_paths(&paths).unwrap();
    assert_eq!(empty, serde_json::json!([]));

    let invalid_err =
        save_layout_history_to_paths(&paths, &serde_json::json!({ "not": "array" })).unwrap_err();
    assert!(invalid_err.contains("数组"));

    let entries: Vec<serde_json::Value> = (0..35)
        .map(|idx| serde_json::json!({ "id": format!("hist-{idx}"), "label": "手动调整前" }))
        .collect();
    save_layout_history_to_paths(&paths, &serde_json::Value::Array(entries)).unwrap();

    let loaded = load_layout_history_from_paths(&paths).unwrap();
    let arr = loaded.as_array().unwrap();
    assert_eq!(arr.len(), 30);
    assert_eq!(arr[0]["id"], "hist-0");
    assert_eq!(arr[29]["id"], "hist-29");
    assert_eq!(sanitize_settings_tab(Some("themes")), Some("themes"));
    assert_eq!(sanitize_settings_tab(Some("../evil")), None);

    fs::remove_dir_all(&root).ok();
}

#[test]
fn sanitizes_attachment_filenames_and_writes_unique_copies() {
    assert_eq!(
        sanitize_attachment_filename("../../evil/报表:2026?.pdf"),
        "报表_2026_.pdf"
    );
    assert_eq!(sanitize_attachment_filename("CON.txt"), "_CON.txt");
    assert_eq!(sanitize_attachment_filename("CON.tar.gz"), "_CON.tar.gz");
    assert_eq!(sanitize_attachment_filename("NUL .txt"), "_NUL .txt");
    assert_eq!(sanitize_attachment_filename("   ...  "), "attachment.bin");
    let long_name = format!("{}.pdf", "长".repeat(260));
    let sanitized_long = sanitize_attachment_filename(&long_name);
    assert!(sanitized_long.ends_with(".pdf"));
    assert!(sanitized_long.chars().count() <= 180);

    let root = std::env::temp_dir().join(format!(
        "deck_pane_mail_att_test_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&root).unwrap();

    let first = write_attachment_unique(&root, "合同.pdf", b"v1").unwrap();
    assert_eq!(first.file_name, "合同.pdf");
    assert_eq!(first.size, 2);

    let second = write_attachment_unique(&root, "合同.pdf", b"v2-bytes").unwrap();
    assert_eq!(second.file_name, "合同 (1).pdf");
    assert_eq!(second.size, 8);
    assert_eq!(fs::read(&first.saved_path).unwrap(), b"v1");
    assert_eq!(fs::read(&second.saved_path).unwrap(), b"v2-bytes");

    let missing = root.join("not-exists");
    let missing_err = write_attachment_unique(&missing, "合同.pdf", b"v3").unwrap_err();
    assert!(missing_err.contains("目录不存在"));

    fs::remove_dir_all(&root).ok();
}

/// 构造用于发件通道测试的账号行
fn smtp_account(auth_type: &str) -> MailAccountRow {
    MailAccountRow {
        id: "acc-1".to_string(),
        provider: "enterprise".to_string(),
        protocol: "imap".to_string(),
        label: "企业邮箱".to_string(),
        email: "me@example.com".to_string(),
        username: "me@example.com".to_string(),
        imap_host: "mail.example.com".to_string(),
        imap_port: 993,
        tls_mode: "ssl".to_string(),
        auth_type: auth_type.to_string(),
        webmail_url: String::new(),
        color: "#0f766e".to_string(),
        enabled: true,
        last_sync_at: None,
        last_error: None,
        sort_order: 0,
    }
}

#[test]
fn smtp_channel_derives_target_and_credential_from_settings() {
    let account = smtp_account("password");
    let credentials = MailCredentials {
        password: Some("placeholder-secret".to_string()),
        ..Default::default()
    };
    let settings = MailChannelSettings {
        account_id: "acc-1".to_string(),
        smtp_host: "smtp.example.com".to_string(),
        smtp_port: 587,
        smtp_tls_mode: "starttls".to_string(),
        smtp_auth: "plain".to_string(),
        ..Default::default()
    };

    let target = build_smtp_target(&settings);
    assert_eq!(target.host, "smtp.example.com");
    assert_eq!(target.port, 587);
    assert_eq!(target.tls_mode, TlsMode::StartTls);

    // 登录名为空时回退账号 username
    match build_smtp_credential(&account, &settings, &credentials).unwrap() {
        SmtpCredential::Plain { username, .. } => assert_eq!(username, "me@example.com"),
        SmtpCredential::Ntlm(_) | SmtpCredential::OAuth2Bearer { .. } => {
            panic!("plain 设置不应产出非 PLAIN 凭据")
        }
    }

    // 企业邮箱常用 `域\账号` 登录名，应走 NTLM
    let ntlm_settings = MailChannelSettings {
        smtp_auth: "ntlm".to_string(),
        smtp_login: "CORP\\svc-mail".to_string(),
        ..settings.clone()
    };
    assert!(matches!(
        build_smtp_credential(&account, &ntlm_settings, &credentials).unwrap(),
        SmtpCredential::Ntlm(_)
    ));
}

#[test]
fn smtp_channel_rejects_missing_password_and_incomplete_oauth_credentials() {
    let account = smtp_account("password");
    let settings = MailChannelSettings {
        account_id: "acc-1".to_string(),
        smtp_host: "smtp.example.com".to_string(),
        smtp_port: 587,
        smtp_tls_mode: "starttls".to_string(),
        smtp_auth: "plain".to_string(),
        ..Default::default()
    };
    // 缺密码：认证类错误，提示重新填写
    let err = build_smtp_credential(&account, &settings, &MailCredentials::default()).unwrap_err();
    assert_eq!(err.kind, "auth");
    // OAuth2 账号缺少刷新令牌时提示先完成浏览器授权
    let oauth_account = smtp_account("oauth2");
    let err = build_smtp_credential(
        &oauth_account,
        &settings,
        &MailCredentials {
            password: Some("placeholder-secret".to_string()),
            ..Default::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.kind, "auth");
    assert!(err.message.contains("刷新令牌"));
    // 有刷新令牌但缺少 Client ID 时归类为配置缺失
    let err = build_smtp_credential(
        &oauth_account,
        &settings,
        &MailCredentials {
            oauth_refresh_token: Some("1//refresh-only".to_string()),
            ..Default::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.kind, "config");
    assert!(err.message.contains("Client ID"));
}

#[test]
fn gmail_oauth_client_pair_does_not_mismatch_secret_on_id_change_and_syncs_account() {
    let saved = MailCredentials {
        oauth_client_id: Some("old-id.apps.googleusercontent.com".to_string()),
        oauth_client_secret: Some("old-secret".to_string()),
        ..Default::default()
    };

    // 留空 Client ID 与 Secret：沿用已保存的一对凭据
    let (id, secret) = resolve_oauth_client_pair("", None, &saved).unwrap();
    assert_eq!(id, "old-id.apps.googleusercontent.com");
    assert_eq!(secret.as_deref(), Some("old-secret"));

    // 填入相同 Client ID 且留空 Secret：继续沿用旧 Secret
    let (id, secret) =
        resolve_oauth_client_pair("old-id.apps.googleusercontent.com", None, &saved).unwrap();
    assert_eq!(id, "old-id.apps.googleusercontent.com");
    assert_eq!(secret.as_deref(), Some("old-secret"));

    // 更换新 Client ID 且留空 Secret：不得错配旧 Secret
    let (id, secret) =
        resolve_oauth_client_pair("new-id.apps.googleusercontent.com", None, &saved).unwrap();
    assert_eq!(id, "new-id.apps.googleusercontent.com");
    assert_eq!(secret, None);

    // 更换新 Client ID 并提供新 Secret：使用新 Secret
    let (id, secret) = resolve_oauth_client_pair(
        "new-id.apps.googleusercontent.com",
        Some("new-secret"),
        &saved,
    )
    .unwrap();
    assert_eq!(id, "new-id.apps.googleusercontent.com");
    assert_eq!(secret.as_deref(), Some("new-secret"));

    // 原为 password 模式的账号授权成功后，应自动切换 auth_type 并同步真实邮箱
    let legacy = smtp_account("password");
    let updated = apply_gmail_oauth_account_update(&legacy, "real@gmail.com");
    assert_eq!(updated.auth_type, "oauth2");
    assert_eq!(updated.email, "real@gmail.com");
    assert_eq!(updated.username, "real@gmail.com");
}

#[test]
fn mail_privacy_guard_blocks_drafts_and_contacts_when_locked() {
    let (root, paths) = temp_paths("mail_privacy_guard");
    let state = AppState::new(
        paths.clone(),
        root.join("bootstrap.json"),
        NotesStore::open(&paths.notes_dir, &paths.db_file).unwrap(),
        ClipboardDb::open(&paths.db_file).unwrap(),
        MailDb::open(&paths.db_file).unwrap(),
        crate::reminders::ReminderStore::open_in_memory().unwrap(),
        VaultSession::open(&paths.vault_file, None),
        HitRegionTracker::default(),
        Vec::new(),
    );
    // PrivacySession 默认从锁定态开始
    let err = ensure_mail_unlocked(&state, "读取通讯录").unwrap_err();
    assert!(err.contains("邮件已锁定"));
    assert!(err.contains("读取通讯录"));

    {
        let mut guard = state.privacy.lock().unwrap();
        guard.unlock(MAIL_DOMAIN, now_secs()).unwrap();
    }
    assert!(ensure_mail_unlocked(&state, "读取通讯录").is_ok());

    fs::remove_dir_all(&root).ok();
}

#[test]
fn exchange_protocol_helpers_normalize_and_resolve_credentials() {
    assert_eq!(
        normalize_account_protocol(Some("exchange"), "enterprise"),
        "exchange"
    );
    // 非企业服务商不会误启用 exchange 协议
    assert_eq!(normalize_account_protocol(Some("exchange"), "qq"), "imap");
    assert_eq!(normalize_account_protocol(None, "enterprise"), "imap");

    let mut acc = smtp_account("ntlm");
    acc.protocol = "exchange".to_string();
    acc.imap_host = "https://mail.example.com/EWS/Exchange.asmx".to_string();
    acc.imap_port = 443;
    acc.tls_mode = "ssl_no_host".to_string();
    acc.username = "CORP\\103955".to_string();
    assert!(is_exchange_account(&acc));

    let target = build_ews_target(&acc).unwrap();
    assert_eq!(target.host, "mail.example.com");
    assert_eq!(target.port, 443);
    assert!(target.accept_invalid_hostnames);

    let creds = MailCredentials {
        password: Some("fake-exchange-pw".to_string()),
        ..Default::default()
    };
    let auth = resolve_ews_auth(&acc, &creds).unwrap();
    assert_eq!(auth.login, "CORP\\103955");
    assert_eq!(auth.auth_type, "ntlm");
}

#[test]
fn mail_overview_redacts_messages_while_keeping_unread_counts_when_privacy_locked() {
    let (root, paths) = temp_paths("mail_privacy_redacted_overview");
    let db = MailDb::open(&paths.db_file).unwrap();
    let acc = MailAccountRow {
        id: "acc-1".to_string(),
        provider: "enterprise".to_string(),
        protocol: "exchange".to_string(),
        label: "运达".to_string(),
        email: "user@example.com".to_string(),
        username: "user@example.com".to_string(),
        imap_host: "mail.example.com".to_string(),
        imap_port: 443,
        tls_mode: "ssl".to_string(),
        auth_type: "ntlm".to_string(),
        webmail_url: "https://mail.example.com".to_string(),
        color: "#2563eb".to_string(),
        enabled: true,
        last_sync_at: None,
        last_error: None,
        sort_order: 0,
    };
    db.upsert_account(&acc).unwrap();
    db.upsert_messages_in_folder(
        "acc-1",
        "inbox",
        &[MailMessageInput {
            uid: 101,
            remote_id: "ews-101".to_string(),
            message_id: Some("<101@example.com>".to_string()),
            subject: "机密邮件主题".to_string(),
            sender: "boss@example.com".to_string(),
            recipients: "user@example.com".to_string(),
            cc: String::new(),
            snippet: "机密正文摘要".to_string(),
            date_ts: 1_700_000_000,
            date_display: "2026-12-07 10:00".to_string(),
            seen: false,
        }],
        25,
    )
    .unwrap();

    let state = AppState::new(
        paths.clone(),
        root.join("bootstrap.json"),
        NotesStore::open(&paths.notes_dir, &paths.db_file).unwrap(),
        ClipboardDb::open(&paths.db_file).unwrap(),
        db,
        crate::reminders::ReminderStore::open_in_memory().unwrap(),
        VaultSession {
            store: Some(VaultStore::new(paths.vault_file.clone())),
            locked_reason: None,
        },
        HitRegionTracker::default(),
        Vec::new(),
    );

    // 隐私锁定时保留总未读数与账号角标计数，但绝不下发主题/发件人/摘要明细
    let locked_overview = build_mail_overview_in_folder(&state, 25, Some("inbox")).unwrap();
    assert_eq!(locked_overview.total_unread, 1);
    assert_eq!(locked_overview.accounts[0].unread_count, 1);
    assert!(locked_overview.messages.is_empty());

    // 解锁后完整返回邮件列表头
    {
        let mut guard = state.privacy.lock().unwrap();
        guard.unlock(MAIL_DOMAIN, now_secs()).unwrap();
    }
    let unlocked_overview = build_mail_overview_in_folder(&state, 25, Some("inbox")).unwrap();
    assert_eq!(unlocked_overview.total_unread, 1);
    assert_eq!(unlocked_overview.messages.len(), 1);
    assert_eq!(unlocked_overview.messages[0].subject, "机密邮件主题");

    fs::remove_dir_all(&root).ok();
}

#[test]
fn build_local_sent_input_resolves_contact_display_names() {
    let acc = MailAccountRow {
        id: "acc-ex".to_string(),
        provider: "enterprise".to_string(),
        protocol: "exchange".to_string(),
        label: "运达exchange".to_string(),
        email: "me@corp.example".to_string(),
        username: "CORP\\me".to_string(),
        imap_host: "mail.corp.example".to_string(),
        imap_port: 443,
        tls_mode: "ssl".to_string(),
        auth_type: "ntlm".to_string(),
        webmail_url: String::new(),
        color: "#0f766e".to_string(),
        enabled: true,
        last_sync_at: None,
        last_error: None,
        sort_order: 0,
    };
    let mut contact_names = std::collections::HashMap::new();
    contact_names.insert(
        "103954@corp.example".to_string(),
        "杨阳(技术中心)".to_string(),
    );
    let req = SendMailRequest {
        account_id: "acc-ex".to_string(),
        to: vec![
            "103954@corp.example".to_string(),
            "unknown@corp.example".to_string(),
        ],
        cc: Vec::new(),
        bcc: Vec::new(),
        subject: "机器狗发布".to_string(),
        body_html: "<p>准备上线</p>".to_string(),
        body_text: String::new(),
        attachments: Vec::new(),
        inline_images: Vec::new(),
        message_id: None,
        draft_id: None,
    };
    let input = build_local_sent_input(
        &acc,
        "<local-id@corp.example>",
        &req,
        &req.to,
        &contact_names,
        1_700_000_000,
    );
    assert_eq!(
        input.recipients,
        "杨阳(技术中心) <103954@corp.example>, unknown@corp.example"
    );
    assert_eq!(input.snippet, "准备上线");
}

#[test]
fn load_settings_enables_builtin_ai_once_and_respects_manual_disable() {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "deck_pane_ai_builtin_migrated_{}_{}",
        std::process::id(),
        nanos
    ));
    let exe_dir = dir.join("exe");
    let data_dir = dir.join("data");
    fs::create_dir_all(&exe_dir).unwrap();
    let paths = DataPaths::resolve(Some(&data_dir), &exe_dir);
    paths.ensure_dirs().unwrap();

    // 模拟旧版 settings.json：不含 builtin.ai 与 aiBuiltinMigrated 标记
    fs::write(
        paths.config_dir.join("settings.json"),
        r#"{"enabledPlugins":["builtin.todo"]}"#,
    )
    .unwrap();

    let migrated = load_settings_from_paths(&paths).unwrap();
    assert!(migrated.ai_builtin_migrated);
    assert!(migrated.enabled_plugins.iter().any(|id| id == "builtin.ai"));

    // 用户后续手动禁用 builtin.ai（标记保持 true），再次加载不得强行恢复
    let mut disabled = migrated.clone();
    disabled.enabled_plugins.retain(|id| id != "builtin.ai");
    save_settings_to_paths(&paths, &disabled).unwrap();

    let reloaded = load_settings_from_paths(&paths).unwrap();
    assert!(reloaded.ai_builtin_migrated);
    assert!(!reloaded.enabled_plugins.iter().any(|id| id == "builtin.ai"));

    let _ = fs::remove_dir_all(&dir);
}
