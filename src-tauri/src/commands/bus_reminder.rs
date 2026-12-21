use super::*;

// ===== 提醒服务：设置结构、命令与胶囊窗口 =====

/// 勿扰时段（HH:MM，支持跨零点）
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuietHours {
    pub enabled: bool,
    pub start: String,
    pub end: String,
}

/// 提醒相关全局设置
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderSettings {
    /// 旧数据是否已完成一次性迁移
    pub migrated_at: Option<String>,
    /// 全局默认通道：auto / capsule / system
    pub default_delivery: Option<String>,
    /// 勿扰时段
    pub quiet_hours: Option<QuietHours>,
    /// 新建提醒默认提前分钟数（0 表示不提前）
    pub default_lead_minutes: Option<i64>,
    /// 是否启用胶囊；关掉后全部走系统通知
    pub capsule_enabled: Option<bool>,
    /// 胶囊常驻：开启后胶囊一直挂在屏幕顶部，没有待提醒时也保持折叠态
    pub capsule_pinned: Option<bool>,
}

/// 提交或更新一条提醒（幂等键：producerCardId + sourceEntryId）
#[tauri::command]
pub async fn reminder_put(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: crate::reminders::ReminderPut,
) -> Result<crate::reminders::UpsertOutcome, String> {
    let outcome = {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        store.upsert(payload)?
    };
    let _ = app.emit("state:reminders-updated", ());
    state.reminder_wakeup.notify_one();
    Ok(outcome)
}

/// 按主题前缀与增量游标查询通用事件收件箱（支持任意原生卡/沙箱插件消费外部或总线消息）
#[tauri::command]
pub async fn bus_query_events(
    state: State<'_, AppState>,
    query: crate::reminders::BusEventQuery,
) -> Result<Vec<crate::reminders::BusEventRecord>, String> {
    let store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
    store.query_bus_events(query)
}

/// 一级能力发现：列出声明了消息总线契约的卡片摘要列表（省 Token）
#[tauri::command]
pub fn bus_list_capabilities(
    app: AppHandle,
    state: State<'_, AppState>,
    include_offline: Option<bool>,
) -> Vec<crate::bus::CardCapabilitySummary> {
    app.try_state::<crate::bus::BusRuntime>()
        .map(|rt| rt.list_capabilities(&state, include_offline.unwrap_or(true)))
        .unwrap_or_default()
}

/// 二级能力发现：获取指定卡片类型的完整总线契约与 JSON Schema
#[tauri::command]
pub fn bus_describe_card(
    app: AppHandle,
    state: State<'_, AppState>,
    type_id: String,
) -> Result<crate::bus::CardCapabilityDetail, String> {
    let rt = app
        .try_state::<crate::bus::BusRuntime>()
        .ok_or_else(|| "总线运行时未初始化".to_string())?;
    rt.describe_card(&state, type_id.trim())
}

/// 统一 `command` / `query` 调用入口（供 AI 卡片、内部卡片与快捷 API 试调面板使用）
#[tauri::command]
pub async fn bus_call(
    app: AppHandle,
    request: crate::bus::BusCallRequest,
) -> crate::bus::BusCallResult {
    crate::bus::dispatch_bus_call(&app, request, None).await
}

/// 内部卡片或 AI 发布 `emit` 事件到统一总线
#[tauri::command]
pub fn bus_publish(
    app: AppHandle,
    event: crate::bus::BusPublishInput,
) -> Result<crate::ingress::IngestOutcome, String> {
    crate::bus::publish_bus_event(&app, event, None)
}

/// 前端卡片完成 `bus:call` 后回传执行结果
#[tauri::command]
pub fn bus_reply(app: AppHandle, reply: crate::bus::BusReplyInput) -> bool {
    app.try_state::<crate::bus::BusRuntime>()
        .map(|rt| rt.complete_pending(reply))
        .unwrap_or(false)
}

/// 前端卡片挂载或标题变更时登记在线实例
#[tauri::command]
pub fn bus_register_instance(app: AppHandle, instance: crate::bus::OnlineCardInstance) {
    if let Some(rt) = app.try_state::<crate::bus::BusRuntime>() {
        rt.register_instance(instance);
    }
}

/// 前端卡片卸载或挂起时注销在线实例
#[tauri::command]
pub fn bus_unregister_instance(app: AppHandle, card_id: String, window_label: String) {
    if let Some(rt) = app.try_state::<crate::bus::BusRuntime>() {
        rt.unregister_instance(&card_id, &window_label);
    }
}

/// 读取最近调用追踪记录（上限 100 条）
#[tauri::command]
pub fn bus_list_trace(app: AppHandle, limit: Option<usize>) -> Vec<crate::bus::BusTraceEntry> {
    app.try_state::<crate::bus::BusRuntime>()
        .map(|rt| rt.list_traces(limit.unwrap_or(50)))
        .unwrap_or_default()
}

/// 查询外部接入网关脱敏状态（不含 Token 明文）
#[tauri::command]
pub fn get_ingress_status(app: AppHandle) -> crate::ingress::IngressStatus {
    app.try_state::<crate::ingress::IngressRuntime>()
        .map(|rt| rt.status())
        .unwrap_or_else(|| crate::ingress::IngressStatus {
            enabled: false,
            running: false,
            port: None,
            endpoint: None,
            discovery_path: String::new(),
            token_path: String::new(),
            token_configured: false,
        })
}

/// 轮换本地 Bearer Token 并立即重载运行中的网关实例
#[tauri::command]
pub fn rotate_ingress_token(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<crate::ingress::IngressStatus, String> {
    let runtime = app
        .try_state::<crate::ingress::IngressRuntime>()
        .ok_or_else(|| "接入网关未初始化".to_string())?;
    let preferred_port = load_settings_from_paths(&state.paths)
        .ok()
        .and_then(|s| s.ingress_port);
    runtime.rotate_token(&app, preferred_port)
}

/// 将本地 Bearer Token 直接写入系统剪贴板（不在前端状态或日志回传明文）
#[tauri::command]
pub fn copy_ingress_token(app: AppHandle) -> Result<(), String> {
    let runtime = app
        .try_state::<crate::ingress::IngressRuntime>()
        .ok_or_else(|| "接入网关未初始化".to_string())?;
    let token = runtime.read_token_for_clipboard()?;
    shell_ops::write_clipboard_text(&token)
}

/// 安全打开提醒附带的外部目标（仅放行 http/https 链接或通过资源管理器定位本机存在路径）
#[tauri::command]
pub async fn open_reminder_target(target: String) -> Result<(), String> {
    let validated = crate::ingress::validate_open_target(&target)?;
    let lower = validated.to_ascii_lowercase();
    tokio::task::spawn_blocking(move || {
        if lower.starts_with("http://") || lower.starts_with("https://") {
            shell_ops::open_url(&validated)
        } else {
            shell_ops::open_folder_or_terminal(&validated, false)
        }
    })
    .await
    .map_err(|e| format!("打开目标任务异常: {e}"))?
}

/// 局部修改（日历拖拽改期只改 fireAt）
#[tauri::command]
pub async fn reminder_patch(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    patch: crate::reminders::ReminderPatch,
) -> Result<crate::reminders::ReminderView, String> {
    let view = {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        store.patch(&id, patch)?
    };
    let _ = app.emit("state:reminders-updated", ());
    Ok(view)
}

/// 查询提醒（卡片面板与胶囊共用）
#[tauri::command]
pub async fn reminder_query(
    state: State<'_, AppState>,
    query: crate::reminders::ReminderQuery,
) -> Result<Vec<crate::reminders::ReminderView>, String> {
    let store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
    store.query(query)
}

/// 展开区间内的触发点（日历月视图用）
#[tauri::command]
pub async fn reminder_expand(
    state: State<'_, AppState>,
    from: String,
    to: String,
) -> Result<Vec<crate::reminders::ExpandedOccurrence>, String> {
    let from = chrono::DateTime::parse_from_rfc3339(&from)
        .map_err(|e| format!("起始时间格式不正确: {e}"))?
        .with_timezone(&chrono::Local);
    let to = chrono::DateTime::parse_from_rfc3339(&to)
        .map_err(|e| format!("结束时间格式不正确: {e}"))?
        .with_timezone(&chrono::Local);
    let store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
    store.expand(from, to)
}

/// 完成 / 跳过 / 稍后 / 暂停 / 恢复
#[tauri::command]
pub async fn reminder_act(
    app: AppHandle,
    state: State<'_, AppState>,
    act: crate::reminders::ReminderAct,
) -> Result<crate::reminders::ReminderView, String> {
    let mut act = act;
    let view = {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        // 先把时间点校正到真实触发点，保证事件与广播都用同一个 occurrence_at
        act.occurrence_at = store.resolve_action_occurrence(&act.id, &act.occurrence_at)?;
        store.act(act.clone())?
    };
    let _ = app.emit("state:reminders-updated", ());
    let _ = app.emit(
        "reminder:acted",
        serde_json::json!({
            "id": view.id,
            "producerCardId": view.producer_card_id,
            "producerEntryId": view.producer_entry_id,
            "occurrenceAt": act.occurrence_at,
            "action": act.action,
        }),
    );
    Ok(view)
}

/// 删除单条提醒（物理删）
#[tauri::command]
pub async fn reminder_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        store.delete(&id)?;
    }
    let _ = app.emit("state:reminders-updated", ());
    Ok(())
}

/// 按来源清理：带 entryId 物理删该条，不带则整卡归档
#[tauri::command]
pub async fn reminder_delete_by_source(
    app: AppHandle,
    state: State<'_, AppState>,
    producer_card_id: String,
    entry_id: Option<String>,
) -> Result<usize, String> {
    let affected = {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        store.archive_by_source(&producer_card_id, entry_id.as_deref())?
    };
    let _ = app.emit("state:reminders-updated", ());
    Ok(affected)
}

/// 按需懒创建提醒胶囊窗口（透明、置顶、不占任务栏、不夺焦）
pub fn ensure_capsule_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("capsule") {
        return Ok(existing);
    }
    let _guard = window_create_lock()
        .lock()
        .map_err(|_| "窗口创建锁已损坏".to_string())?;
    if let Some(existing) = app.get_webview_window("capsule") {
        return Ok(existing);
    }
    let window = WebviewWindowBuilder::new(app, "capsule", WebviewUrl::App("capsule.html".into()))
        .title("Deck Pane 提醒胶囊")
        .inner_size(CAPSULE_COLLAPSED_WIDTH, CAPSULE_COLLAPSED_HEIGHT)
        .transparent(true)
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .focused(false)
        .visible(false)
        .shadow(false)
        .build()
        .map_err(|e| format!("创建胶囊窗口失败: {e}"))?;
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        // 胶囊不使用系统 Acrylic / 圆角：那会按窗口矩形填充，圆角处漏出白边
        let _ = crate::win32::capsule::mark_clickable_overlay(hwnd.0 as isize);
    }
    Ok(window)
}

/// 胶囊折叠态宽度（窗口即胶囊，不留透明外框）
pub(super) const CAPSULE_COLLAPSED_WIDTH: f64 = 220.0;
/// 胶囊折叠态高度
pub(super) const CAPSULE_COLLAPSED_HEIGHT: f64 = 44.0;

/// 把胶囊摆到当前显示器顶部居中（Y 固定 8px）
pub(super) fn center_capsule(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return Ok(());
    };
    let scale = monitor.scale_factor();
    let monitor_size = monitor.size();
    let monitor_pos = monitor.position();
    let window_size = window.outer_size().map_err(|e| e.to_string())?;
    let x = monitor_pos.x as f64 + (monitor_size.width as f64 - window_size.width as f64) / 2.0;
    let y = monitor_pos.y as f64 + 8.0 * scale;
    window
        .set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32))
        .map_err(|e| e.to_string())
}

/// 显示胶囊（并保证尺寸与位置正确）
pub fn show_capsule(app: &AppHandle, width: f64, height: f64) -> Result<(), String> {
    let window = ensure_capsule_window(app)?;
    let scale = window.scale_factor().unwrap_or(1.0);
    // 目标尺寸是 webview 可视区；窗口外框比它大一圈，这里补上差值，避免露出边框
    let inner = window.inner_size().map_err(|e| e.to_string())?;
    let outer = window.outer_size().map_err(|e| e.to_string())?;
    let frame_w = outer.width.saturating_sub(inner.width);
    let frame_h = outer.height.saturating_sub(inner.height);
    window
        .set_size(PhysicalSize::new(
            ((width * scale).round() as u32).saturating_add(frame_w),
            ((height * scale).round() as u32).saturating_add(frame_h),
        ))
        .map_err(|e| e.to_string())?;
    center_capsule(app, &window)?;
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            let _ = crate::win32::capsule::mark_clickable_overlay(hwnd.0 as isize);
            let _ = crate::win32::capsule::show_without_activate(hwnd.0 as isize);
        }
    }
    #[cfg(not(windows))]
    window.show().map_err(|e| e.to_string())?;
    Ok(())
}

/// 隐藏胶囊
pub fn hide_capsule(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("capsule") {
        window.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 前端请求显示胶囊（带目标宽高，窗口尺寸即胶囊尺寸）
#[tauri::command]
pub async fn capsule_show(
    app: AppHandle,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<(), String> {
    show_capsule(
        &app,
        width.unwrap_or(CAPSULE_COLLAPSED_WIDTH),
        height.unwrap_or(CAPSULE_COLLAPSED_HEIGHT),
    )
}

/// 前端请求隐藏胶囊
#[tauri::command]
pub async fn capsule_hide(app: AppHandle) -> Result<(), String> {
    hide_capsule(&app)
}

/// 从胶囊打开来源卡片：显示桌面窗、广播 card:reveal 让桌面定位并翻页
#[tauri::command]
pub async fn reveal_card(app: AppHandle, card_id: String) -> Result<(), String> {
    if let Some(desktop) = app.get_webview_window("desktop") {
        let _ = desktop.show();
        let _ = desktop.set_focus();
    }
    let _ = app.emit("card:reveal", serde_json::json!({ "cardId": card_id }));
    Ok(())
}

/// 设置页「发送测试提醒」：写入一条 15 秒后的提醒，用来验证整条链路
#[tauri::command]
pub async fn reminder_create_test(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let fire_at = (chrono::Local::now() + chrono::Duration::seconds(15)).to_rfc3339();
    let entry_id = format!(
        "test-{}",
        chrono::Local::now()
            .timestamp_nanos_opt()
            .unwrap_or_default()
    );
    let outcome = {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        // 先清掉上一次的测试提醒，避免测试数据堆积
        store.archive_by_source("settings-test", None)?;
        store.upsert(crate::reminders::ReminderPut {
            producer_card_id: "settings-test".into(),
            producer_plugin_id: None,
            source_entry_id: entry_id,
            source_kind: Some("plugin".into()),
            source_name: Some("设置中心测试".into()),
            open_target: None,
            title: "测试提醒".into(),
            body: Some("这条提醒来自设置页的测试按钮".into()),
            kind: "once".into(),
            fire_at: Some(fire_at),
            recurrence: None,
            payload: Some(serde_json::json!({ "onAct": "none" })),
            delivery: None,
        })?
    };
    let _ = app.emit("state:reminders-updated", ());
    Ok(outcome.id)
}
