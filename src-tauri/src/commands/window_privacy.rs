use super::*;

/// 控制边缘抽屉 WebView2 挂起（TrySuspend）与恢复（Resume）状态
#[cfg(windows)]
pub fn set_drawer_suspended(drawer: &tauri::WebviewWindow, suspend: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_13;
    use webview2_com::TrySuspendCompletedHandler;
    use windows_core::Interface;

    let _ = drawer.with_webview(move |wv| unsafe {
        if let Ok(core) = wv.controller().CoreWebView2() {
            if let Ok(wv13) = core.cast::<ICoreWebView2_13>() {
                if suspend {
                    let handler = TrySuspendCompletedHandler::create(Box::new(|_, _| Ok(())));
                    let _ = wv13.TrySuspend(&handler);
                } else {
                    let _ = wv13.Resume();
                }
            }
        }
    });
}

/// 非 Windows 平台 WebView 挂起控制占位实现
#[cfg(not(windows))]
pub fn set_drawer_suspended(_drawer: &tauri::WebviewWindow, _suspend: bool) {}

/// 将 Tauri Monitor 矩形转换为 ScreenRect
pub(super) fn monitor_to_screen_rect(monitor: &tauri::Monitor) -> ScreenRect {
    let pos = monitor.position();
    let size = monitor.size();
    ScreenRect {
        left: pos.x,
        top: pos.y,
        right: pos.x.saturating_add(size.width as i32),
        bottom: pos.y.saturating_add(size.height as i32),
    }
}

pub(super) fn drawer_bounds(work: ScreenRect, edge: DockEdge, centered: bool) -> ScreenRect {
    let bounds = compute_drawer_bounds(work, edge);
    if !centered {
        return bounds;
    }
    // 沿用同一抽屉尺寸和方向，只平移到目标屏幕的工作区中心。
    let width = bounds.right - bounds.left;
    let height = bounds.bottom - bounds.top;
    let left = work.left + (work.right - work.left - width) / 2;
    let top = work.top + (work.bottom - work.top - height) / 2;
    ScreenRect {
        left,
        top,
        right: left + width,
        bottom: top + height,
    }
}

#[tauri::command]
pub fn drawer_centered(state: State<'_, AppState>) -> bool {
    state
        .drawer_centered
        .load(std::sync::atomic::Ordering::Acquire)
}

/// 居中呼出优先使用光标所在显示器，边缘呼出沿用主屏停靠。
pub fn position_drawer_window(app: &AppHandle, edge: DockEdge) -> Result<(), String> {
    let drawer = app
        .get_webview_window("drawer")
        .ok_or_else(|| "未找到抽屉窗口实例".to_string())?;
    let centered = drawer_centered(app.state::<AppState>());
    let target = if centered {
        app.cursor_position()
            .ok()
            .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
    } else {
        None
    }
    .or_else(|| app.primary_monitor().ok().flatten());
    let work_area_rect = if let Some(monitor) = target {
        let work_area = monitor.work_area();
        ScreenRect {
            left: work_area.position.x,
            top: work_area.position.y,
            right: work_area
                .position
                .x
                .saturating_add(work_area.size.width as i32),
            bottom: work_area
                .position
                .y
                .saturating_add(work_area.size.height as i32),
        }
    } else {
        ScreenRect {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1080,
        }
    };

    let bounds = drawer_bounds(work_area_rect, edge, centered);
    let width = (bounds.right - bounds.left).max(1) as u32;
    let height = (bounds.bottom - bounds.top).max(1) as u32;
    drawer
        .set_position(Position::Physical(PhysicalPosition::new(
            bounds.left,
            bounds.top,
        )))
        .map_err(|e| e.to_string())?;
    drawer
        .set_size(Size::Physical(PhysicalSize::new(width, height)))
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    if let Ok(hwnd) = drawer.hwnd() {
        let _ = apply_dwm_acrylic(hwnd.0 as isize, false);
    }
    Ok(())
}

/// 串行保护按需创建的窗口，仅由后台或异步线程获取，严禁在主 UI 线程同步等待。
pub(super) fn window_create_lock() -> &'static Mutex<()> {
    static LOCK: std::sync::OnceLock<Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// 按需懒创建边缘抽屉窗口（启动时不预创建，减少空闲 WebView2 进程常驻内存）
pub fn ensure_drawer_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("drawer") {
        return Ok(existing);
    }
    let _guard = window_create_lock()
        .lock()
        .map_err(|_| "窗口创建锁已损坏".to_string())?;
    if let Some(existing) = app.get_webview_window("drawer") {
        return Ok(existing);
    }
    WebviewWindowBuilder::new(app, "drawer", WebviewUrl::App("drawer.html".into()))
        .title("Deck Pane Drawer")
        .transparent(true)
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .build()
        .map_err(|e| format!("创建抽屉窗口失败: {e}"))
}

/// 按需懒创建设置与插件中心窗口（关闭后自动销毁释放 WebView2 进程）
pub fn ensure_settings_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    ensure_settings_window_with_tab(app, None)
}

/// 白名单校验设置窗体目标页签，防止注入非法 URL 片段
pub(super) fn sanitize_settings_tab(tab: Option<&str>) -> Option<&'static str> {
    match tab {
        Some("general") => Some("general"),
        Some("edge") => Some("edge"),
        Some("hotkeys") => Some("hotkeys"),
        Some("themes") => Some("themes"),
        Some("plugins") => Some("plugins"),
        Some("data") => Some("data"),
        Some("privacy") => Some("privacy"),
        Some("reminders") => Some("reminders"),
        _ => None,
    }
}

/// 按需懒创建设置与插件中心窗口，并支持在首次创建时携带目标页签参数
pub(super) fn ensure_settings_window_with_tab(
    app: &AppHandle,
    tab: Option<&str>,
) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("settings") {
        return Ok(existing);
    }
    let _guard = window_create_lock()
        .lock()
        .map_err(|_| "窗口创建锁已损坏".to_string())?;
    if let Some(existing) = app.get_webview_window("settings") {
        return Ok(existing);
    }
    let url = match sanitize_settings_tab(tab) {
        Some(target_tab) => format!("settings.html?tab={target_tab}"),
        None => "settings.html".to_string(),
    };
    WebviewWindowBuilder::new(app, "settings", WebviewUrl::App(url.into()))
        .title("Deck Pane 设置与插件中心")
        .inner_size(980.0, 680.0)
        .decorations(false)
        .shadow(true)
        .visible(false)
        .build()
        .map_err(|e| format!("创建设置窗口失败: {e}"))
}

/// 恢复并显示聚焦边缘抽屉窗口
pub fn show_drawer_window(app: &AppHandle) -> Result<(), String> {
    show_drawer_at(app, false)
}

pub fn toggle_centered_drawer(app: &AppHandle) -> Result<(), String> {
    if drawer_centered(app.state::<AppState>())
        && app
            .get_webview_window("drawer")
            .is_some_and(|window| window.is_visible().unwrap_or(false))
    {
        return hide_drawer_window(app);
    }
    show_drawer_at(app, true)
}

pub(super) fn show_drawer_at(app: &AppHandle, centered: bool) -> Result<(), String> {
    // 先记录位置，首次加载时前端即使错过 shown 事件也能读取。
    app.state::<AppState>()
        .drawer_centered
        .store(centered, std::sync::atomic::Ordering::Release);
    let drawer = ensure_drawer_window(app)?;
    let edge = app
        .try_state::<AppState>()
        .and_then(|state| load_settings_from_paths(&state.paths).ok())
        .map(|settings| settings.dock_edge)
        .unwrap_or(DockEdge::Right);
    position_drawer_window(app, edge)?;
    set_drawer_suspended(&drawer, false);
    drawer.show().map_err(|e| e.to_string())?;
    let _ = drawer.set_focus();
    let _ = app.emit("drawer:shown", centered);
    Ok(())
}

/// 隐藏并挂起边缘抽屉窗口以释放内存资源
pub fn hide_drawer_window(app: &AppHandle) -> Result<(), String> {
    let Some(drawer) = app.get_webview_window("drawer") else {
        return Ok(());
    };
    drawer.hide().map_err(|e| e.to_string())?;
    set_drawer_suspended(&drawer, true);
    Ok(())
}

/// 切换边缘抽屉窗口可见状态并返回最新可见性
pub fn toggle_drawer_window(app: &AppHandle) -> Result<bool, String> {
    if let Some(drawer) = app.get_webview_window("drawer") {
        if drawer.is_visible().unwrap_or(false) {
            hide_drawer_window(app)?;
            return Ok(false);
        }
    }
    show_drawer_window(app)?;
    Ok(true)
}

/// 邮箱私密门禁：锁定期间拒绝读正文、同步、草稿、通讯录与通道配置（fail-closed）
pub(super) fn mail_privacy_locked(state: &AppState) -> bool {
    state
        .privacy
        .lock()
        .map(|guard| guard.is_locked(MAIL_DOMAIN, now_secs()))
        .unwrap_or(true)
}

/// 统一的邮箱私密门禁守卫：锁定时返回明确中文拒止提示
pub(super) fn ensure_mail_unlocked(state: &AppState, action: &str) -> Result<(), String> {
    if mail_privacy_locked(state) {
        return Err(format!("邮件已锁定，请先解锁后再{action}"));
    }
    Ok(())
}
/// 当前时间戳（Unix 秒），用于私密门禁的惰性过期判定
pub(super) fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 广播私密门禁状态（桌面态与抽屉态据此同步遮罩）
pub(super) fn broadcast_privacy(app: &AppHandle, state: &AppState) {
    let snapshot = state.privacy.lock().map(|guard| guard.snapshot(now_secs()));
    if let Ok(snapshot) = snapshot {
        let _ = app.emit("state:privacy-updated", snapshot);
    }
}

/// 由当前设置与已加载插件生成期望的隐私 domain 列表（内置 + 插件 privacy 卡片）
pub(super) fn privacy_domain_desired(
    state: &AppState,
    settings: &DockSettingsData,
) -> std::collections::BTreeMap<String, bool> {
    let mut desired = std::collections::BTreeMap::new();
    for key in [MAIL_DOMAIN, VAULT_DOMAIN] {
        desired.insert(
            key.to_string(),
            protection_enabled(&settings.privacy.protection, key),
        );
    }
    if let Ok(plugins) = state.plugins.lock() {
        for plugin in plugins.iter() {
            for card_type in &plugin.manifest.contributes.card_types {
                if card_type.privacy {
                    let domain = format!("plugin:{}", card_type.type_id);
                    desired.insert(
                        domain.clone(),
                        protection_enabled(&settings.privacy.protection, &domain),
                    );
                }
            }
        }
    }
    desired
}

/// 同步隐私 domain：启动时应用 protection 配置；插件变更时只增删 domain，保留已存在授权状态
pub fn sync_privacy_domains(app: &AppHandle, state: &AppState, apply_protection: bool) {
    let settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    let desired = privacy_domain_desired(state, &settings);
    let changed = if let Ok(mut guard) = state.privacy.lock() {
        guard.set_base_timeout(settings.privacy.auto_lock_minutes);
        if apply_protection {
            guard.apply_base_protection(&desired);
            true
        } else {
            guard.sync_domains(&desired)
        }
    } else {
        false
    };
    if apply_protection || changed {
        broadcast_privacy(app, state);
    }
}

/// 读取私密门禁状态
#[tauri::command]
pub fn privacy_status(state: State<'_, AppState>) -> Result<PrivacySnapshot, String> {
    let guard = state
        .privacy
        .lock()
        .map_err(|_| "隐私状态锁已损坏".to_string())?;
    Ok(guard.snapshot(now_secs()))
}

/// 记录活动并顺延授权
#[tauri::command]
pub fn privacy_touch(
    app: AppHandle,
    domain: String,
    state: State<'_, AppState>,
) -> Result<PrivacySnapshot, String> {
    let target = normalize_domain(&domain)?;
    let now = now_secs();
    let snapshot = {
        let mut guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        guard.touch(&target, now)?;
        guard.snapshot(now)
    };
    broadcast_privacy(&app, &state);
    Ok(snapshot)
}

/// 立即锁定指定领域
#[tauri::command]
pub fn privacy_lock(
    app: AppHandle,
    domain: String,
    state: State<'_, AppState>,
) -> Result<PrivacySnapshot, String> {
    let target = normalize_domain(&domain)?;
    let now = now_secs();
    let snapshot = {
        let mut guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        guard.lock(&target)?;
        guard.snapshot(now)
    };
    broadcast_privacy(&app, &state);
    Ok(snapshot)
}

/// 通过 Windows Hello 解锁私密领域（异步放到阻塞线程池，避免 WinRT 验证对话框卡死主消息循环）
#[tauri::command]
pub async fn privacy_unlock_with_hello(
    app: AppHandle,
    domain: String,
) -> Result<PrivacySnapshot, String> {
    tokio::task::spawn_blocking(move || {
        use crate::win32::hello::{
            availability, request_verification, HelloAvailability, HelloOutcome,
        };

        let state = app.state::<AppState>();
        let target = normalize_domain(&domain)?;
        // 设置里关掉 Hello 后，前端应直接走主密码
        let hello_enabled = load_settings_from_paths(&state.paths)
            .map(|settings| settings.privacy.hello_enabled)
            .unwrap_or(true);
        if !hello_enabled {
            return Err("hello_unavailable:DisabledByUser".to_string());
        }
        let available = availability();
        if available != HelloAvailability::Available {
            return Err(format!("hello_unavailable:{available:?}"));
        }
        match request_verification("解锁 Deck Pane 私密内容") {
            Ok(HelloOutcome::Verified) => {
                let snapshot = {
                    let mut guard = state
                        .privacy
                        .lock()
                        .map_err(|_| "隐私状态锁已损坏".to_string())?;
                    guard.unlock(&target, now_secs())?;
                    guard.snapshot(now_secs())
                };
                broadcast_privacy(&app, &state);
                Ok(snapshot)
            }
            Ok(outcome) => Err(format!("hello_denied:{outcome:?}")),
            Err(err) => Err(format!("hello_error:{err}")),
        }
    })
    .await
    .map_err(|e| format!("Windows Hello 解锁线程异常: {e}"))?
}
/// 立即锁定全部私密领域
#[tauri::command]
pub fn privacy_lock_all(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<PrivacySnapshot, String> {
    let snapshot = {
        let mut guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        guard.lock_all();
        guard.snapshot(now_secs())
    };
    broadcast_privacy(&app, &state);
    Ok(snapshot)
}

/// 用主密码解锁（复用保险箱校验：无主密码库直接通过，有主密码库校验 KDF）
#[tauri::command]
pub fn privacy_unlock_with_master_password(
    app: AppHandle,
    domain: String,
    password: String,
    state: State<'_, AppState>,
) -> Result<PrivacySnapshot, String> {
    let target = normalize_domain(&domain)?;
    if password.trim().is_empty() {
        return Err("master_password_invalid:密码不能为空".to_string());
    }
    let verified =
        state.unlock_vault_inner(None).is_ok() || state.unlock_vault_inner(Some(password)).is_ok();
    if !verified {
        return Err("master_password_invalid:主密码错误".to_string());
    }
    let snapshot = {
        let mut guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        guard.unlock(&target, now_secs())?;
        guard.snapshot(now_secs())
    };
    broadcast_privacy(&app, &state);
    Ok(snapshot)
}

/// 保存私密门禁选项（失焦即锁 / Hello 开关）
#[tauri::command]
pub fn privacy_set_options(
    app: AppHandle,
    lock_on_blur: bool,
    hello_enabled: bool,
    state: State<'_, AppState>,
) -> Result<PrivacySettingsData, String> {
    let mut settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    settings.privacy.lock_on_blur = lock_on_blur;
    settings.privacy.hello_enabled = hello_enabled;
    save_settings_to_paths(&state.paths, &settings)?;
    broadcast_privacy(&app, &state);
    let _ = app.emit("state:settings-updated", &settings);
    Ok(settings.privacy)
}

/// 设置单个隐私领域的保护开关：关闭必须已解锁；开启会立即重新锁定
#[tauri::command]
pub fn privacy_set_protection(
    app: AppHandle,
    domain: String,
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<PrivacySnapshot, String> {
    let target = normalize_domain(&domain)?;
    let now = now_secs();
    {
        let guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        if !guard.is_registered(&target) {
            return Err(format!("未知的私密领域: {domain}"));
        }
        if !enabled && guard.is_locked(&target, now) {
            return Err("请先解锁后再关闭该卡片的隐私锁".to_string());
        }
    }
    let mut settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    settings.privacy.protection = normalize_protection_map(&settings.privacy.protection)
        .into_iter()
        .collect();
    settings.privacy.protection.insert(target.clone(), enabled);
    save_settings_to_paths(&state.paths, &settings)?;
    let snapshot = {
        let mut guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        guard.set_protection(&target, enabled)?;
        guard.snapshot(now_secs())
    };
    broadcast_privacy(&app, &state);
    Ok(snapshot)
}
/// 设置自动锁超时（分钟，0 表示不自动锁）
#[tauri::command]
pub fn privacy_set_timeout(
    app: AppHandle,
    domain: String,
    minutes: u32,
    state: State<'_, AppState>,
) -> Result<PrivacySnapshot, String> {
    let target = normalize_domain(&domain)?;
    let snapshot = {
        let mut guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        if !guard.is_registered(&target) {
            return Err(format!("未知的私密领域: {domain}"));
        }
        guard.set_timeout_all(minutes, now_secs());
        guard.snapshot(now_secs())
    };
    broadcast_privacy(&app, &state);
    Ok(snapshot)
}
/// 显示并聚焦设置与插件中心窗口
pub fn show_settings_window(app: &AppHandle) -> Result<(), String> {
    show_settings_window_tab(app, None)
}

/// 显示并聚焦设置与插件中心窗口，并在指定了 tab 时切换到目标页签
pub fn show_settings_window_tab(app: &AppHandle, tab: Option<&str>) -> Result<(), String> {
    let target_tab = sanitize_settings_tab(tab);
    let settings = ensure_settings_window_with_tab(app, target_tab)?;
    settings.show().map_err(|e| e.to_string())?;
    let _ = settings.unminimize();
    if let Some(tab_id) = target_tab {
        let _ = settings.emit("settings:navigate-tab", tab_id);
    }
    settings.set_focus().map_err(|e| e.to_string())
}

/// 共享实现：读取指定保险箱条目明文并写入 30 秒自动清空的隔离剪贴板
/// 生成保险箱条目的可读复制文本：名称 / 主机 / 账号 / 密码
///
/// 邮箱联动条目在保险箱中保存的是加密凭据 JSON，直接复制会让用户拿到一段 JSON；
/// 这里取出其中的密码（或 OAuth2 说明），并且**绝不**包含 client secret、refresh token。
pub(super) fn vault_copy_text(entry: &VaultPlainEntry) -> String {
    let mut lines: Vec<String> = vec![format!("名称：{}", entry.label)];
    if !entry.host.trim().is_empty() {
        lines.push(format!("主机：{}", entry.host));
    }
    if !entry.username.trim().is_empty() {
        lines.push(format!("账号：{}", entry.username));
    }
    lines.push(format!("密码：{}", vault_secret_display(entry)));
    if entry.source.as_deref() == Some("mail") {
        lines.push("类型：邮箱账号（由邮箱卡片联动维护）".to_string());
    }
    lines.join("\n")
}

/// 解析条目的可复制密码文本（邮箱联动条目从加密凭据中取密码，不外泄其他字段）
pub(super) fn vault_secret_display(entry: &VaultPlainEntry) -> String {
    if entry.source.as_deref() != Some("mail") {
        return entry.secret.clone();
    }
    match MailCredentials::decode(&entry.secret) {
        Ok(credentials) => match credentials
            .password
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            Some(password) => password.to_string(),
            None if credentials.has_refresh_token() => "（OAuth2 授权，无固定密码）".to_string(),
            None => "（未保存密码）".to_string(),
        },
        Err(_) => entry.secret.clone(),
    }
}

/// 复制保险箱条目到隔离剪贴板（统一为可读文本格式）并安排自动清空
pub(super) fn copy_vault_secret_internal(id: &str, state: &AppState) -> Result<(), String> {
    let entry = state.reveal_vault_entry_inner(id)?;
    shell_ops::copy_secret_with_auto_clear(vault_copy_text(&entry), VAULT_CLIPBOARD_CLEAR_SECS)
}

pub(super) fn merge_viewport_geometry(
    mut current: serde_json::Value,
    incoming: &serde_json::Value,
) -> serde_json::Value {
    let (Some(items), Some(changes)) = (current.as_array_mut(), incoming.as_array()) else {
        return current;
    };
    for item in items {
        let Some(id) = item.get("id").and_then(|v| v.as_str()).map(str::to_owned) else {
            continue;
        };
        let Some(source) = changes
            .iter()
            .find(|card| card.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
        else {
            continue;
        };
        let Some(target) = item.as_object_mut() else {
            continue;
        };
        for field in ["desktopLayout", "desktopLayoutsByViewport"] {
            if let Some(value) = source.get(field) {
                target.insert(field.to_string(), value.clone());
            }
        }
    }
    current
}

pub(super) fn same_card_ids(a: &serde_json::Value, b: &serde_json::Value) -> bool {
    let (Some(a), Some(b)) = (a.as_array(), b.as_array()) else {
        return false;
    };
    let ids = |cards: &[serde_json::Value]| -> Option<std::collections::BTreeSet<String>> {
        let values: Option<Vec<String>> = cards
            .iter()
            .map(|card| card.get("id")?.as_str().map(str::to_owned))
            .collect();
        let values = values?;
        let set: std::collections::BTreeSet<_> = values.iter().cloned().collect();
        (set.len() == values.len()).then_some(set)
    };
    matches!((ids(a), ids(b)), (Some(left), Some(right)) if left == right)
}

pub(super) fn preserve_desktop_geometry(
    mut incoming: serde_json::Value,
    current: &serde_json::Value,
) -> serde_json::Value {
    let (Some(items), Some(existing)) = (incoming.as_array_mut(), current.as_array()) else {
        return incoming;
    };
    for item in items {
        let Some(id) = item.get("id").and_then(|v| v.as_str()).map(str::to_owned) else {
            continue;
        };
        let Some(source) = existing
            .iter()
            .find(|card| card.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
        else {
            continue;
        };
        let Some(target) = item.as_object_mut() else {
            continue;
        };
        for field in ["desktopLayout", "desktopLayoutsByViewport"] {
            if let Some(value) = source.get(field) {
                target.insert(field.to_string(), value.clone());
            } else {
                target.remove(field);
            }
        }
    }
    incoming
}
