use super::*;

/// 把前端生成的配置备份 JSON 落到数据目录下的 backups/ 并返回完整路径，
/// 这样界面可以明确告诉用户文件在哪，而不是让它消失在浏览器下载目录里。
#[tauri::command]
pub fn export_backup_json(content: String, state: State<'_, AppState>) -> Result<String, String> {
    let dir = state.paths.root.join("backups");
    std::fs::create_dir_all(&dir).map_err(|err| format!("创建备份目录失败: {err}"))?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let file = dir.join(format!("deck-pane-backup-{stamp}.json"));
    std::fs::write(&file, content).map_err(|err| format!("写入备份文件失败: {err}"))?;
    Ok(file.to_string_lossy().to_string())
}

/// 打开数据根目录（不存在时先创建），返回实际路径供界面提示
#[tauri::command]
pub async fn open_data_dir(app: AppHandle) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let dir = state.paths.root.clone();
        std::fs::create_dir_all(&dir).map_err(|err| format!("创建数据目录失败: {err}"))?;
        shell_ops::open_folder_or_terminal(&dir.to_string_lossy(), false)?;
        Ok(dir.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("打开数据目录任务异常: {e}"))?
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || shell_ops::open_url(&url))
        .await
        .map_err(|e| format!("打开外部链接任务异常: {e}"))?
}

/// 根据实际工作区逻辑分辨率（vp_w x vp_h）生成 5 张非等高 14px 错落紧凑 Bento 默认引导卡片
pub fn default_starter_cards_for_viewport(vp_w: f64, vp_h: f64) -> serde_json::Value {
    let vp_w = vp_w.max(960.0);
    let vp_h = vp_h.max(640.0);
    let snap16 = |val: f64| -> f64 { (val / 16.0).round().max(1.0) * 16.0 };
    let clamp = |val: f64, min: f64, max: f64| -> f64 { val.clamp(min, max) };

    let margin = 20.0;
    let gap = 14.0;
    let left_w = snap16(clamp(vp_w * 0.46, 448.0, (vp_w - 560.0).max(448.0)));
    let left_h = snap16(clamp(vp_h - 64.0, 480.0, vp_h - 48.0));

    let right_x = margin + left_w + gap;
    let col_w = snap16(((vp_w - right_x - margin - gap) / 2.0).max(240.0));
    let right_col2_x = right_x + col_w + gap;

    let tools_h = snap16(clamp(vp_h * 0.48, 288.0, 416.0));
    let notes_top = margin + tools_h + gap;
    let notes_h = snap16(clamp(
        vp_h * 0.27,
        208.0,
        (vp_h - notes_top - 24.0).max(208.0),
    ));

    let todo_h = snap16(clamp(vp_h * 0.37, 256.0, 336.0));
    let clip_top = margin + todo_h + gap;
    let clip_h = snap16(clamp(
        vp_h * 0.27,
        208.0,
        (vp_h - clip_top - 96.0).max(208.0),
    ));

    let rect = |px: f64, py: f64, w: f64, h: f64| -> serde_json::Value {
        serde_json::json!({
            "xPct": (px / vp_w * 10000.0).round() / 10000.0,
            "yPct": (py / vp_h * 10000.0).round() / 10000.0,
            "width": w as i32,
            "height": h as i32
        })
    };

    serde_json::json!([
        {
            "id": "starter-organizer",
            "kind": "plugin",
            "title": "桌面快捷整理",
            "pluginTypeId": "desktop-organizer",
            "pluginConfig": {
                "hideSystemIcons": true
            },
            "items": [],
            "hidden": false,
            "hiddenInDrawer": true,
            "pinnedInDrawer": false,
            "desktopLayout": rect(margin, margin, left_w, left_h),
            "drawerOrder": 0
        },
        {
            "id": "starter-tools",
            "kind": "container",
            "title": "开发工具 & 入口",
            "items": [],
            "hidden": false,
            "hiddenInDrawer": false,
            "pinnedInDrawer": false,
            "desktopLayout": rect(right_x, margin, col_w, tools_h),
            "drawerOrder": 1
        },
        {
            "id": "starter-todo",
            "kind": "plugin",
            "title": "Todo 待办",
            "pluginTypeId": "todo-list",
            "pluginConfig": {
                "defaultPriority": "medium"
            },
            "items": [],
            "hidden": false,
            "hiddenInDrawer": false,
            "pinnedInDrawer": false,
            "desktopLayout": rect(right_col2_x, margin, col_w, todo_h),
            "drawerOrder": 2
        },
        {
            "id": "starter-notes",
            "kind": "notes",
            "title": "随笔速记",
            "items": [],
            "hidden": false,
            "hiddenInDrawer": false,
            "pinnedInDrawer": false,
            "desktopLayout": rect(right_x, notes_top, col_w, notes_h),
            "drawerOrder": 3
        },
        {
            "id": "starter-clipboard",
            "kind": "plugin",
            "title": "剪贴板历史",
            "pluginTypeId": "clipboard-history",
            "pluginConfig": {
                "maxText": 200,
                "maxImages": 30
            },
            "items": [],
            "hidden": false,
            "hiddenInDrawer": false,
            "pinnedInDrawer": false,
            "desktopLayout": rect(right_col2_x, clip_top, col_w, clip_h),
            "drawerOrder": 4
        }
    ])
}

/// 构建首次启动默认引导卡片（默认按 1280x720 基准视口生成，实际启动由 setup 按主屏尺寸调用）
pub fn default_starter_cards() -> serde_json::Value {
    default_starter_cards_for_viewport(1280.0, 720.0)
}

/// 若配置目录尚未生成 cards.json，按当前主屏幕工作区逻辑尺寸直接生成并持久化紧凑 Bento 引导卡
pub fn seed_starter_cards_if_absent(paths: &DataPaths, vp_w: f64, vp_h: f64) {
    let cards_path = paths.config_dir.join("cards.json");
    if !cards_path.exists() {
        let starter = default_starter_cards_for_viewport(vp_w, vp_h);
        let _ = save_cards_to_paths(paths, &starter);
    }
}

/// 从配置目录读取 cards.json（首次启动文件不存在时生成并持久化引导卡片）
pub fn load_cards_from_paths(paths: &DataPaths) -> Result<serde_json::Value, String> {
    let cards_path = paths.config_dir.join("cards.json");
    if !cards_path.exists() {
        let starter = default_starter_cards();
        let _ = save_cards_to_paths(paths, &starter);
        return Ok(starter);
    }
    let raw = fs::read_to_string(&cards_path).map_err(|e| format!("读取卡片配置失败: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("解析卡片配置失败: {e}"))
}

/// 使用原子写盘与滚动快照保存 cards.json
pub fn save_cards_to_paths(paths: &DataPaths, cards: &serde_json::Value) -> Result<(), String> {
    let cards_path = paths.config_dir.join("cards.json");
    let introduces_pages = cards.as_array().is_some_and(|items| {
        items.iter().any(|card| {
            card.get("desktopLayout")
                .and_then(|v| v.get("page"))
                .is_some()
        })
    });
    let backup_path = paths.snapshots_dir.join("cards.pre-layout-v1.json");
    if introduces_pages && cards_path.exists() && !backup_path.exists() {
        let old_raw =
            fs::read_to_string(&cards_path).map_err(|e| format!("读取旧布局失败: {e}"))?;
        let old: serde_json::Value =
            serde_json::from_str(&old_raw).map_err(|e| format!("解析旧布局失败: {e}"))?;
        let has_legacy = old.as_array().is_some_and(|items| {
            items.iter().any(|card| {
                card.get("desktopLayout")
                    .is_some_and(|layout| layout.get("page").is_none())
            })
        });
        if has_legacy {
            atomic_write_with_snapshots(&backup_path, &paths.snapshots_dir, &old_raw, 0)
                .map_err(|e| format!("备份旧布局失败: {e}"))?;
        }
    }
    let encoded = serde_json::to_string_pretty(cards).map_err(|e| e.to_string())?;
    atomic_write_with_snapshots(
        &cards_path,
        &paths.snapshots_dir,
        &encoded,
        MAX_CONFIG_SNAPSHOTS,
    )
    .map_err(|e| format!("保存卡片配置失败: {e}"))
}

/// 从配置目录读取 layout_history.json（不存在时返回空数组）
pub fn load_layout_history_from_paths(paths: &DataPaths) -> Result<serde_json::Value, String> {
    let history_path = paths.config_dir.join("layout_history.json");
    if !history_path.exists() {
        return Ok(serde_json::json!([]));
    }
    let raw =
        fs::read_to_string(&history_path).map_err(|e| format!("读取布局历史记录失败: {e}"))?;
    let parsed: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析布局历史记录失败: {e}"))?;
    if parsed.is_array() {
        Ok(parsed)
    } else {
        Ok(serde_json::json!([]))
    }
}

/// 使用原子写盘保存 layout_history.json（限制最多保留 30 条记录）
pub fn save_layout_history_to_paths(
    paths: &DataPaths,
    history: &serde_json::Value,
) -> Result<(), String> {
    let arr = history
        .as_array()
        .ok_or_else(|| "布局历史记录必须为数组格式".to_string())?;
    let capped: Vec<serde_json::Value> = arr.iter().take(30).cloned().collect();
    let history_path = paths.config_dir.join("layout_history.json");
    let encoded = serde_json::to_string_pretty(&capped).map_err(|e| e.to_string())?;
    atomic_write_with_snapshots(
        &history_path,
        &paths.snapshots_dir,
        &encoded,
        MAX_CONFIG_SNAPSHOTS,
    )
    .map_err(|e| format!("保存布局历史记录失败: {e}"))
}

/// 从配置目录读取 settings.json（缺省字段自动回退默认值）
pub fn load_settings_from_paths(paths: &DataPaths) -> Result<DockSettingsData, String> {
    let settings_path = paths.config_dir.join("settings.json");
    if !settings_path.exists() {
        return Ok(DockSettingsData::default());
    }
    let raw = fs::read_to_string(&settings_path).map_err(|e| format!("读取设置失败: {e}"))?;
    let mut data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析设置失败: {e}"))?;
    // 新版允许用户显式改回原快捷键，仅迁移没有触发方式的旧配置。
    if data.get("drawerTrigger").is_none() {
        if let Some(keys) = data.get_mut("hotkeys").and_then(|v| v.as_object_mut()) {
            let old = keys
                .get("toggleDrawer")
                .and_then(|v| v.as_str())
                .unwrap_or("Alt+\\");
            if old == "Alt+\\" || old.is_empty() {
                let candidate = keys
                    .get("desktopLauncher")
                    .and_then(|v| v.as_str())
                    .filter(|key| !key.trim().is_empty())
                    .unwrap_or("Shift+Space");
                let taken = ["newCard", "quickNote", "globalSearch"]
                    .iter()
                    .any(|field| {
                        keys.get(*field)
                            .and_then(|v| v.as_str())
                            .is_some_and(|key| key.eq_ignore_ascii_case(candidate))
                    });
                let chosen = if taken { "Alt+\\" } else { candidate };
                keys.insert("toggleDrawer".into(), chosen.into());
            }
        }
    }
    let mut settings: DockSettingsData =
        serde_json::from_value(data).map_err(|e| format!("解析设置失败: {e}"))?;
    // 透明度与磁贴尺寸做边界归一，防止手改配置文件后写入非法系数
    settings.card_opacity = settings.card_opacity.clamp(0.30, 1.0);
    settings.normalize_font_settings();
    settings.privacy.protection = normalize_protection_map(&settings.privacy.protection)
        .into_iter()
        .collect();
    Ok(settings)
}

/// 使用原子写盘与滚动快照保存 settings.json
pub fn save_settings_to_paths(
    paths: &DataPaths,
    settings: &DockSettingsData,
) -> Result<(), String> {
    let settings_path = paths.config_dir.join("settings.json");
    // 落盘前再归一一次字体字段：任何调用方（命令、导入备份、未来的批量入口）都绕不过去
    let mut normalized = settings.clone();
    normalized.normalize_font_settings();
    normalized.privacy.protection = normalize_protection_map(&normalized.privacy.protection)
        .into_iter()
        .collect();
    let encoded = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
    atomic_write_with_snapshots(
        &settings_path,
        &paths.snapshots_dir,
        &encoded,
        MAX_CONFIG_SNAPSHOTS,
    )
    .map_err(|e| format!("保存设置失败: {e}"))
}

/// 重新扫描本地插件目录并广播更新事件
pub fn reload_plugins_state(
    app: &AppHandle,
    state: &AppState,
) -> Result<Vec<LoadedPlugin>, String> {
    // 顺序：内置 → 旧数据目录 → 程序目录 → 本地调试目录；后面的覆盖前面的
    let scanned = scan_plugin_dirs_with_sources(&state.paths.plugin_scan_dirs_with_sources());
    let mut guard = state
        .plugins
        .lock()
        .map_err(|_| "插件状态锁已损坏".to_string())?;
    *guard = scanned.clone();
    let _ = app.emit("state:plugins-updated", &scanned);
    drop(guard);
    sync_privacy_domains(app, state, false);
    crate::sync_clipboard_watcher(app);
    Ok(scanned)
}

/// 加载全部卡片配置
#[tauri::command]
pub fn load_cards(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    load_cards_from_paths(&state.paths)
}

/// 保存卡片配置并向所有窗口广播同步事件
#[tauri::command]
pub fn save_cards(
    mut cards: serde_json::Value,
    preserve_desktop: Option<bool>,
    geometry_only: Option<bool>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    {
        let _guard = state
            .cards_write_lock
            .lock()
            .map_err(|_| "卡片存储锁已损坏".to_string())?;
        if geometry_only.unwrap_or(false) {
            let current = load_cards_from_paths(&state.paths)?;
            if !same_card_ids(&current, &cards) {
                return Err("卡片列表已变化，请重新计算布局".to_string());
            }
            cards = merge_viewport_geometry(current, &cards);
        } else if preserve_desktop.unwrap_or(false) {
            let current = load_cards_from_paths(&state.paths)?;
            cards = preserve_desktop_geometry(cards, &current);
        }
        save_cards_to_paths(&state.paths, &cards)?;
    }
    state
        .cards_rev
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let _ = app.emit("state:cards-updated", &cards);
    Ok(())
}

/// 在已持久化卡片列表中按 id 原位替换单张卡片，未找到则拒绝覆写
pub fn apply_card_patch_in_list(
    cards: &mut serde_json::Value,
    mut card: serde_json::Value,
    preserve_desktop: bool,
) -> Result<serde_json::Value, String> {
    let target_id = card
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|id| !id.trim().is_empty())
        .ok_or_else(|| "局部更新缺少有效的卡片 id".to_string())?
        .to_string();
    let list = cards
        .as_array_mut()
        .ok_or_else(|| "cards.json 根节点不是数组".to_string())?;
    let slot = list
        .iter_mut()
        .find(|item| item.get("id").and_then(|v| v.as_str()) == Some(target_id.as_str()))
        .ok_or_else(|| format!("未找到待更新的卡片: {target_id}"))?;
    if preserve_desktop {
        if let (Some(target_obj), Some(existing_obj)) = (card.as_object_mut(), slot.as_object()) {
            for field in ["desktopLayout", "desktopLayoutsByViewport"] {
                if let Some(value) = existing_obj.get(field) {
                    target_obj.insert(field.to_string(), value.clone());
                } else {
                    target_obj.remove(field);
                }
            }
        }
    }
    *slot = card.clone();
    Ok(card)
}

/// 单卡增量保存并仅广播变更的卡片对象（免除全量 cards.json IPC 序列化与全体组件重绘）
#[tauri::command]
pub fn patch_card(
    card: serde_json::Value,
    preserve_desktop: Option<bool>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<u64, String> {
    let updated = {
        let _guard = state
            .cards_write_lock
            .lock()
            .map_err(|_| "卡片存储锁已损坏".to_string())?;
        let mut cards = load_cards_from_paths(&state.paths)?;
        let updated =
            apply_card_patch_in_list(&mut cards, card, preserve_desktop.unwrap_or(false))?;
        save_cards_to_paths(&state.paths, &cards)?;
        updated
    };
    let rev = state
        .cards_rev
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        + 1;
    let _ = app.emit(
        "state:card-patched",
        serde_json::json!({
            "card": updated,
            "rev": rev,
        }),
    );
    Ok(rev)
}

/// 预览周期规则的下次触发时间（前端「识别结果确认条」用）
#[tauri::command]
pub fn reminder_preview(recurrence: serde_json::Value) -> Result<Option<String>, String> {
    let parsed: crate::reminders::Recurrence =
        serde_json::from_value(recurrence).map_err(|e| format!("周期规则格式不正确: {e}"))?;
    let item = crate::reminders::ReminderItem {
        card_id: String::new(),
        entry_id: String::new(),
        title: String::new(),
        kind: "recurring".to_string(),
        remind_at: None,
        recurrence: Some(parsed),
        last_done_date: None,
        snoozed_until: None,
    };
    Ok(crate::reminders::next_fire_at(&item, chrono::Local::now()).map(|d| d.to_rfc3339()))
}

/// 加载桌面布局历史记录
#[tauri::command]
pub fn load_layout_history(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    load_layout_history_from_paths(&state.paths)
}

/// 保存桌面布局历史记录并广播同步事件
#[tauri::command]
pub fn save_layout_history(
    history: serde_json::Value,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    save_layout_history_to_paths(&state.paths, &history)?;
    let _ = app.emit("state:layout-history-updated", &history);
    Ok(())
}

/// 加载应用全局设置
#[tauri::command]
pub fn load_settings(state: State<'_, AppState>) -> Result<DockSettingsData, String> {
    load_settings_from_paths(&state.paths)
}

/// 保存应用全局设置，更新引导目录指针、同步系统自启与运行时句柄并广播更新
#[tauri::command]
pub fn save_settings(
    mut settings: DockSettingsData,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    settings.card_opacity = settings.card_opacity.clamp(0.30, 1.0);
    settings.normalize_font_settings();
    settings.privacy.auto_lock_minutes =
        crate::storage::privacy::normalize_timeout(settings.privacy.auto_lock_minutes);
    let prev_settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    save_settings_to_paths(&state.paths, &settings)?;
    write_bootstrap_custom_dir(&state.bootstrap_file, settings.custom_data_dir.as_deref())?;
    shell_ops::set_autostart_enabled(settings.autostart)?;

    let edge_changed = prev_settings.dock_edge != settings.dock_edge;
    let hotkeys_changed = prev_settings.hotkeys != settings.hotkeys
        || (prev_settings.drawer_trigger == DrawerTrigger::Edge)
            != (settings.drawer_trigger == DrawerTrigger::Edge);
    crate::apply_runtime_settings_reload(&app, &settings, edge_changed, hotkeys_changed)?;

    // 胶囊常驻开关即时生效：开→挂出来，关→收起。
    // 注意：save_settings 是同步命令，跑在 UI 线程上；在这里直接建窗口会把事件循环卡死
    // （真机表现为窗口「未响应」），所以一律丢到异步运行时里做。
    if prev_settings.reminders.capsule_pinned != settings.reminders.capsule_pinned {
        let handle = app.clone();
        match settings.reminders.capsule_pinned {
            Some(true) => {
                tauri::async_runtime::spawn(async move {
                    let _ = show_capsule(&handle, 220.0, 44.0);
                });
            }
            Some(false) => {
                tauri::async_runtime::spawn(async move {
                    let _ = hide_capsule(&handle);
                });
            }
            None => {}
        }
    }

    if prev_settings.ingress_enabled != settings.ingress_enabled
        || prev_settings.ingress_port != settings.ingress_port
    {
        if let Some(runtime) = app.try_state::<crate::ingress::IngressRuntime>() {
            runtime.reconcile(&app, settings.ingress_enabled, settings.ingress_port)?;
        }
    }

    // 同步私密门禁自动锁超时（含导入备份等任意 save_settings 入口）；仅在确实变化时重算截止时间
    let privacy_timeout_changed = state
        .privacy
        .lock()
        .map(|mut guard| {
            let target = settings.privacy.auto_lock_minutes;
            if guard.default_timeout() == target {
                return false;
            }
            let now = now_secs();
            guard.set_timeout_all(target, now);
            true
        })
        .unwrap_or(false);
    if privacy_timeout_changed {
        broadcast_privacy(&app, &state);
    }

    if prev_settings.enabled_plugins != settings.enabled_plugins {
        crate::sync_clipboard_watcher(&app);
    }

    let _ = app.emit("state:settings-updated", &settings);
    Ok(())
}

/// 枚举本机已安装字体家族名（只返回字体名，不加载也不分发任何字体文件）
#[tauri::command]
pub fn list_system_fonts() -> Result<Vec<String>, String> {
    crate::win32::fonts::list_system_fonts()
}

/// 列出当前已加载的全部合法插件
#[tauri::command]
pub fn list_plugins(state: State<'_, AppState>) -> Result<Vec<LoadedPlugin>, String> {
    let guard = state
        .plugins
        .lock()
        .map_err(|_| "插件状态锁已损坏".to_string())?;
    Ok(guard.clone())
}

/// 热重载本地插件目录并广播更新
#[tauri::command]
pub fn reload_plugins(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<LoadedPlugin>, String> {
    reload_plugins_state(&app, &state)
}

/// 保存独立 Markdown 随笔、更新 FTS5 索引并向桌面态与抽屉态广播刷新通知
#[tauri::command]
pub fn save_note(
    id: String,
    title: String,
    tags: Vec<String>,
    body: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<NoteMeta, String> {
    let meta = {
        let guard = state
            .notes
            .lock()
            .map_err(|_| "随笔存储锁已损坏".to_string())?;
        guard.save_note(&id, &title, &tags, &body)?
    };
    let _ = app.emit("state:notes-updated", ());
    Ok(meta)
}

/// 列出全部已保存随笔的元数据摘要
#[tauri::command]
pub fn list_notes(state: State<'_, AppState>) -> Result<Vec<NoteMeta>, String> {
    let guard = state
        .notes
        .lock()
        .map_err(|_| "随笔存储锁已损坏".to_string())?;
    guard.list_notes()
}

/// 基于 SQLite FTS5 检索随笔元数据
#[tauri::command]
pub fn search_notes(query: String, state: State<'_, AppState>) -> Result<Vec<NoteMeta>, String> {
    let guard = state
        .notes
        .lock()
        .map_err(|_| "随笔存储锁已损坏".to_string())?;
    guard.search(&query)
}

/// 读取指定随笔的完整内容详情（含超过 120 字符的完整正文）
#[tauri::command]
pub fn read_note(id: String, state: State<'_, AppState>) -> Result<NoteDetail, String> {
    let guard = state
        .notes
        .lock()
        .map_err(|_| "随笔存储锁已损坏".to_string())?;
    guard.read_note(&id)
}

/// 使用可选主密码解锁保险箱会话
#[tauri::command]
pub fn unlock_vault(
    master_password: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.unlock_vault_inner(master_password)
}

/// 列出全部脱敏后的保险箱条目（严禁返回明文凭据）
#[tauri::command]
pub fn list_vault_entries(state: State<'_, AppState>) -> Result<Vec<VaultMaskedEntry>, String> {
    state.list_vault_entries_inner()
}

/// 新增或更新保险箱条目并立即加密落盘，同时广播双态刷新事件
#[tauri::command]
pub fn upsert_vault_entry(
    entry: VaultPlainEntry,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.upsert_vault_entry_inner(entry)?;
    let _ = app.emit("state:vault-updated", ());
    Ok(())
}

/// 删除保险箱条目并广播刷新事件
#[tauri::command]
pub fn delete_vault_entry(
    id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let removed = state.delete_vault_entry_inner(&id)?;
    if removed {
        let _ = app.emit("state:vault-updated", ());
    }
    Ok(removed)
}

/// 复制保险箱凭据到隔离剪贴板并安排 30 秒后自动清空
#[tauri::command]
pub fn copy_vault_secret(id: String, state: State<'_, AppState>) -> Result<(), String> {
    copy_vault_secret_internal(&id, &state)
}

/// 复制保险箱凭据到隔离剪贴板并安排 30 秒后自动清空（兼容计划书命名）
#[tauri::command]
pub fn copy_vault_secret_and_schedule_clear(
    id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    copy_vault_secret_internal(&id, &state)
}
