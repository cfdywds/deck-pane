// 存储、插件、邮箱、提醒调度与 Win32 桌面双态引擎模块声明
pub mod ai;
pub mod bus;
pub mod commands;
pub mod ingress;
pub mod mail;
mod organizer_wallpaper;
pub mod plugins;
pub mod reminders;
pub mod storage;
pub mod updater;
pub mod win32;

use crate::commands::AppState;
use crate::commands::DockSettingsData;
use crate::commands::DrawerTrigger;
use crate::commands::VaultSession;
use crate::plugins::loader::scan_plugin_dirs_with_sources;
use crate::plugins::loader::LoadedPlugin;
use crate::storage::clipboard_db::ClipboardDb;
use crate::storage::mail_db::MailDb;
use crate::storage::notes::NotesStore;
use crate::storage::paths::bootstrap_file_path;
#[cfg(debug_assertions)]
use crate::storage::paths::parse_dev_plugins_env;
use crate::storage::paths::read_bootstrap_custom_dir;
use crate::storage::paths::DataPaths;
use crate::win32::clipboard_watcher::start_clipboard_watcher;
use crate::win32::clipboard_watcher::ClipboardWatcherHandle;
use crate::win32::desktop_layer::apply_click_through;
use crate::win32::desktop_layer::configure_desktop_window;
use crate::win32::desktop_layer::request_ensure_desktop_layer;
use crate::win32::desktop_layer::start_hit_test_hook;
use crate::win32::desktop_layer::DesktopLayerHandle;
use crate::win32::desktop_layer::HitRegionTracker;
use crate::win32::desktop_layer::HitTestHookHandle;
use crate::win32::desktop_watcher::start_desktop_watcher;
use crate::win32::desktop_watcher::DesktopWatcherHandle;
use crate::win32::edge_handle::EdgeHandleWindow;
use crate::win32::edge_handle::ScreenRect;
use crate::win32::foreground_hook::start_foreground_watcher;
use crate::win32::foreground_hook::ForegroundWatcherHandle;
use crate::win32::hotkeys::start_hotkey_listener;
use crate::win32::hotkeys::HotkeyAction;
use crate::win32::hotkeys::HotkeyConfig;
use crate::win32::hotkeys::HotkeyListenerHandle;
use crate::win32::shell_ops;
use std::path::Path;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::sync::Mutex;
use tauri::menu::CheckMenuItem;
use tauri::menu::Menu;
use tauri::menu::MenuItem;
use tauri::menu::PredefinedMenuItem;
use tauri::tray::MouseButton;
use tauri::tray::MouseButtonState;
use tauri::tray::TrayIconBuilder;
use tauri::tray::TrayIconEvent;
use tauri::AppHandle;
use tauri::Emitter;
use tauri::Manager;
use tauri::PhysicalPosition;
use tauri::PhysicalSize;
use tauri::Position;
use tauri::RunEvent;
use tauri::Size;
use tauri::WebviewWindow;
use tauri::WindowEvent;

/// 系统运行时 Win32 原生句柄托管容器（随应用生命周期存活并在退出时有序释放）
#[derive(Default)]
pub struct RuntimeHandles {
    pub desktop_layer: Option<DesktopLayerHandle>,
    pub hit_test_hook: Option<HitTestHookHandle>,
    pub foreground_watcher: Option<ForegroundWatcherHandle>,
    pub desktop_watcher: Option<DesktopWatcherHandle>,
    pub clipboard_watcher: Option<ClipboardWatcherHandle>,
    pub hotkey_listener: Option<HotkeyListenerHandle>,
    pub hotkey_failures: Vec<String>,
    pub edge_handle: Option<EdgeHandleWindow>,
    desktop_active: Arc<AtomicBool>,
    pub autostart_menu_item: Option<CheckMenuItem<tauri::Wry>>,
}

impl RuntimeHandles {
    /// 优雅停止全部后台监听线程与原生窗口句柄
    pub fn shutdown(&mut self) {
        if let Some(mut hit_hook) = self.hit_test_hook.take() {
            hit_hook.stop();
        }
        if let Some(layer) = self.desktop_layer.take() {
            layer.set_allow_hide(true);
            layer.detach();
        }
        if let Some(mut watcher) = self.foreground_watcher.take() {
            watcher.stop();
        }
        if let Some(mut desktop_watcher) = self.desktop_watcher.take() {
            desktop_watcher.stop();
        }
        if let Some(mut clipboard_watcher) = self.clipboard_watcher.take() {
            clipboard_watcher.stop();
        }
        if let Some(mut hotkeys) = self.hotkey_listener.take() {
            hotkeys.stop();
        }
        self.edge_handle.take();
        self.autostart_menu_item.take();
    }
}

/// 判断当前是否需要运行后台剪贴板监听：仅当存在已启用且声明 `clipboard.read` 权限的插件时才启用
pub fn should_run_clipboard_watcher(plugins: &[LoadedPlugin], enabled_plugins: &[String]) -> bool {
    plugins.iter().any(|plugin| {
        enabled_plugins.contains(&plugin.manifest.id)
            && plugin
                .manifest
                .permissions
                .iter()
                .any(|perm| perm == "clipboard.read")
    })
}

/// 启动 Windows 原生零轮询剪贴板监听（AddClipboardFormatListener + 防抖 + 防重入补扫）
fn spawn_clipboard_watcher_handle(app: &AppHandle) -> Result<ClipboardWatcherHandle, String> {
    let clip_app = app.clone();
    let in_flight = Arc::new(AtomicBool::new(false));
    let pending = Arc::new(AtomicBool::new(false));
    start_clipboard_watcher(move || {
        pending.store(true, Ordering::SeqCst);
        if in_flight
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
        let app_clone = clip_app.clone();
        let in_flight_clone = Arc::clone(&in_flight);
        let pending_clone = Arc::clone(&pending);
        tauri::async_runtime::spawn_blocking(move || loop {
            pending_clone.store(false, Ordering::SeqCst);
            if let Err(err) = commands::sync_system_clipboard_blocking(&app_clone) {
                eprintln!("[clipboard-watcher] 自动同步剪贴板失败: {err}");
            }
            if !pending_clone.load(Ordering::SeqCst) {
                in_flight_clone.store(false, Ordering::SeqCst);
                // 释放锁后再二次检查 pending，消除极窄并发漏检窗口
                if pending_clone.load(Ordering::SeqCst)
                    && in_flight_clone
                        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                        .is_ok()
                {
                    continue;
                }
                break;
            }
        });
    })
}

/// 根据当前已加载与已启用插件权限，按需动态启停系统剪贴板监听线程
pub fn sync_clipboard_watcher(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let Some(handles_state) = app.try_state::<Mutex<RuntimeHandles>>() else {
        return;
    };
    let plugins_snapshot = state.plugins.lock().map(|g| g.clone()).unwrap_or_default();
    let settings = commands::load_settings_from_paths(&state.paths).unwrap_or_default();
    let needed = should_run_clipboard_watcher(&plugins_snapshot, &settings.enabled_plugins);

    let Ok(mut handles) = handles_state.lock() else {
        return;
    };
    if needed && handles.clipboard_watcher.is_none() {
        match spawn_clipboard_watcher_handle(app) {
            Ok(watcher) => handles.clipboard_watcher = Some(watcher),
            Err(err) => eprintln!("[clipboard-watcher] 动态启动剪贴板监听失败: {err}"),
        }
    } else if !needed {
        if let Some(mut watcher) = handles.clipboard_watcher.take() {
            watcher.stop();
        }
    }
}

/// 备份目录名用的时间戳（本地时间，精确到秒）
fn timestamp_stamp() -> String {
    chrono::Local::now().format("%Y%m%d-%H%M%S").to_string()
}

/// 把旧数据目录里的插件自动搬到程序目录（幂等）。
///
/// 为什么自动做：1.0.0 及以前市场装到 `%APPDATA%\deck-pane\plugins`，
/// 用户升级后打开程序目录的 `plugins` 会是空的，误以为插件丢了。
fn auto_migrate_legacy_plugins(paths: &crate::storage::paths::DataPaths) {
    let source = &paths.legacy_plugins_dir;
    let target = &paths.plugins_dir;
    if !source.exists() || !target.exists() {
        return;
    }
    if !crate::storage::paths::DataPaths::dir_is_writable(target) {
        return;
    }
    match crate::plugins::migration::migrate_plugin_dirs(source, target) {
        Ok(outcome) if !outcome.moved.is_empty() => eprintln!(
            "[plugins] 已把 {} 个旧插件迁移到程序目录：{}",
            outcome.moved.len(),
            outcome.moved.join("、")
        ),
        Ok(_) => {}
        Err(err) => eprintln!("[plugins] 自动迁移旧插件失败: {err}"),
    }
}
/// 解析运行期路径；顺带做一次「旧内置插件残留」清理
fn resolve_runtime_paths() -> Result<(DataPaths, PathBuf), String> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."));
    let bootstrap_file = bootstrap_file_path(&exe_dir);
    let custom_root = read_bootstrap_custom_dir(&bootstrap_file);
    let mut paths = DataPaths::resolve(custom_root.as_deref(), &exe_dir);
    // 开发态：target/debug 下没有随应用分发的 bundled 目录，
    // 指向工作区源码目录；用户目录（<exeDir>/plugins）保持不动，
    // 否则市场安装会写进源码树、内置插件还会被当成"可卸载"。
    if let Some(workspace_root) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
        paths.apply_dev_bundled_dir(&workspace_root.join("bundled-plugins"));
        // 仅 debug 构建允许挂载本地插件调试目录，Release 构建完全不编译该逻辑以杜绝外部环境变量注入
        #[cfg(debug_assertions)]
        match std::env::var("DECK_PANE_DEV_PLUGINS_DIR") {
            Ok(raw) => {
                let dirs = parse_dev_plugins_env(&raw);
                paths.apply_dev_plugins_dirs(&dirs);
            }
            Err(_) => {
                if let Some(sibling_plugins) = workspace_root
                    .parent()
                    .map(|p| p.join("deck-pane-plugins").join("plugins"))
                {
                    if sibling_plugins.is_dir() {
                        paths.apply_dev_plugins_dirs(&[sibling_plugins]);
                    }
                }
            }
        }
    }
    paths
        .ensure_dirs()
        .map_err(|e| format!("初始化本地数据目录失败: {e}"))?;

    // 首启动迁移：老版本的插件都在数据目录，自动搬到程序目录的 plugins。
    // 幂等（目标已有同名插件就跳过），程序目录不可写时保持原样、功能不受影响。
    auto_migrate_legacy_plugins(&paths);

    // 首启动清理：老版本把内置插件放在 <安装目录>\plugins，
    // 现在内置在 bundled\，那些同 id 同版本的残留会被当成"用户插件"扫出来。
    // 挪进 <dataRoot>\plugin-backups\ 而不是删除，误判可手工恢复。
    if paths.bundled_plugins_dir.exists() {
        let backup = paths
            .root
            .join("plugin-backups")
            .join(format!("stale-{}", timestamp_stamp()));
        match crate::plugins::migration::prune_stale_bundled_copies(
            &paths.plugins_dir,
            &paths.bundled_plugins_dir,
            &backup,
        ) {
            Ok(outcome) if !outcome.moved.is_empty() => eprintln!(
                "[plugins] 已清理 {} 个旧内置插件残留（备份在 {}）：{}",
                outcome.moved.len(),
                backup.display(),
                outcome.moved.join("、")
            ),
            Ok(outcome) if !outcome.kept.is_empty() => eprintln!(
                "[plugins] 检测到与内置同名但版本不同的插件，已保留：{}",
                outcome.kept.join("、")
            ),
            Ok(_) => {}
            Err(err) => eprintln!("[plugins] 清理旧内置插件失败: {err}"),
        }
    }

    Ok((paths, bootstrap_file))
}

/// 获取主显示器物理像素矩形区域（无法获取时回退至 1920x1080）
fn resolve_primary_screen_rect(app: &AppHandle) -> ScreenRect {
    if let Ok(Some(monitor)) = app.primary_monitor() {
        let pos = monitor.position();
        let size = monitor.size();
        return ScreenRect {
            left: pos.x,
            top: pos.y,
            right: pos.x.saturating_add(size.width as i32),
            bottom: pos.y.saturating_add(size.height as i32),
        };
    }
    ScreenRect {
        left: 0,
        top: 0,
        right: 1920,
        bottom: 1080,
    }
}

/// 将桌面态窗口尺寸和位置对齐至主显示器工作区（避开任务栏区域）
fn position_desktop_to_work_area(desktop_win: &WebviewWindow, app: &AppHandle) {
    if let Ok(Some(monitor)) = app.primary_monitor() {
        let work_area = monitor.work_area();
        let _ = desktop_win.set_position(Position::Physical(work_area.position));
        let _ = desktop_win.set_size(Size::Physical(work_area.size));
        return;
    }

    let fallback = resolve_primary_screen_rect(app);
    let width = (fallback.right - fallback.left).max(1) as u32;
    let height = (fallback.bottom - fallback.top).max(1) as u32;
    let _ = desktop_win.set_position(Position::Physical(PhysicalPosition::new(
        fallback.left,
        fallback.top,
    )));
    let _ = desktop_win.set_size(Size::Physical(PhysicalSize::new(width, height)));
}

/// 防抖后在主线程重新对齐桌面、触发条与抽屉，避免在窗口过程内重入 WebView。
#[cfg(windows)]
fn start_display_change_worker(app: AppHandle, rx: std::sync::mpsc::Receiver<()>) {
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            while rx
                .recv_timeout(std::time::Duration::from_millis(120))
                .is_ok()
            {}
            let main_app = app.clone();
            let _ = app.run_on_main_thread(move || {
                let settings = main_app
                    .try_state::<AppState>()
                    .and_then(|state| commands::load_settings_from_paths(&state.paths).ok());
                let Some(settings) = settings else { return };
                if let Some(desktop) = main_app.get_webview_window("desktop") {
                    position_desktop_to_work_area(&desktop, &main_app);
                    if let Ok(hwnd) = desktop.hwnd() {
                        request_ensure_desktop_layer(hwnd.0 as isize);
                    }
                }
                let rect = resolve_primary_screen_rect(&main_app);
                if let Some(handles) = main_app.try_state::<Mutex<RuntimeHandles>>() {
                    if let Ok(mut handles) = handles.lock() {
                        if let Some(edge) = handles.edge_handle.as_mut() {
                            edge.update_position(rect, settings.dock_edge);
                        }
                    }
                }
                if main_app.get_webview_window("drawer").is_some() {
                    let _ = commands::position_drawer_window(&main_app, settings.dock_edge);
                }
                if let Some(state) = main_app.try_state::<AppState>() {
                    state.hit_tracker.notify_sync();
                }
                let _ = main_app.emit("display:metrics-changed", ());
            });
        }
    });
}

/// 保留系统实际拒绝的热键，便于在设置中提示其他程序占用的组合键。
#[tauri::command]
fn hotkey_failures(state: tauri::State<'_, Mutex<RuntimeHandles>>) -> Result<Vec<String>, String> {
    state
        .lock()
        .map(|handles| handles.hotkey_failures.clone())
        .map_err(|_| "运行时句柄锁已损坏".to_string())
}

/// 关闭悬停时销毁原生热区，避免透明窗口继续占用屏幕边缘。
fn sync_edge_handle(app: &AppHandle, handles: &mut RuntimeHandles, settings: &DockSettingsData) {
    if settings.drawer_trigger == DrawerTrigger::Hotkey {
        handles.edge_handle.take();
        return;
    }
    if let Some(edge) = handles.edge_handle.as_ref() {
        edge.update_runtime_options(settings.hover_debounce_ms, settings.fullscreen_quiet);
        return;
    }
    let edge_app = app.clone();
    let active = Arc::clone(&handles.desktop_active);
    let edge = EdgeHandleWindow::spawn(
        resolve_primary_screen_rect(app),
        settings.dock_edge,
        Arc::clone(&active),
        settings.hover_debounce_ms,
        settings.fullscreen_quiet,
        move || {
            if active.load(Ordering::Acquire) {
                return;
            }
            // 创建 WebView 需等待主线程，不能阻塞原生热区消息循环。
            let app = edge_app.clone();
            std::thread::spawn(move || {
                if app
                    .get_webview_window("drawer")
                    .is_some_and(|w| w.is_visible().unwrap_or(false))
                {
                    return;
                }
                if commands::show_drawer_window(&app).is_ok() {
                    let _ = app.emit("dual-mode:edge-triggered", ());
                }
            });
        },
    );
    match edge {
        Ok(handle) => handles.edge_handle = Some(handle),
        Err(err) => eprintln!("创建边缘热区失败：{err}"),
    }
}

/// 启动全局快捷键监听线程并绑定应用事件派发
fn spawn_app_hotkey_listener(
    app: &AppHandle,
    config: HotkeyConfig,
    trigger: DrawerTrigger,
) -> Result<(HotkeyListenerHandle, Vec<String>), String> {
    let hk_app = app.clone();
    start_hotkey_listener(
        config,
        trigger != DrawerTrigger::Edge,
        move |action| match action {
            HotkeyAction::ToggleDrawer => {
                let app = hk_app.clone();
                std::thread::spawn(move || {
                    if let Err(err) = commands::toggle_centered_drawer(&app) {
                        eprintln!("居中呼出抽屉失败：{err}");
                    }
                });
            }
            HotkeyAction::NewCard => {
                let _ = hk_app.emit("hotkey:new-card", ());
            }
            HotkeyAction::QuickNote => {
                let _ = hk_app.emit("hotkey:quick-note", ());
            }
            HotkeyAction::GlobalSearch => {
                let app = hk_app.clone();
                std::thread::spawn(move || {
                    let _ = commands::show_drawer_window(&app);
                    let _ = app.emit("hotkey:global-search", ());
                });
            }
            HotkeyAction::ToggleCommandBar => {
                let app = hk_app.clone();
                std::thread::spawn(move || {
                    if let Err(err) = commands::command_bar_show_inner(&app) {
                        eprintln!("唤起 Command Bar 失败：{err}");
                    }
                });
            }
            HotkeyAction::ToggleSelectionAi => {
                let app = hk_app.clone();
                std::thread::spawn(move || {
                    let selection = win32::selection::capture_selected_text();
                    if let Err(err) = commands::command_bar_show_inner(&app) {
                        eprintln!("划词唤起 Command Bar 失败：{err}");
                        return;
                    }
                    if let Some(captured) = selection {
                        let _ = app.emit("ai:selection-captured", &captured);
                    }
                });
            }
        },
    )
}

/// 在设置保存后热重载边缘触发位置、全局热键监听并同步托盘自启勾选状态
pub fn apply_runtime_settings_reload(
    app: &AppHandle,
    settings: &DockSettingsData,
    edge_changed: bool,
    hotkeys_changed: bool,
) -> Result<(), String> {
    let Some(handles_state) = app.try_state::<Mutex<RuntimeHandles>>() else {
        return Ok(());
    };
    let mut handles = handles_state
        .lock()
        .map_err(|_| "运行时句柄锁已损坏".to_string())?;

    if let Some(autostart_item) = handles.autostart_menu_item.as_ref() {
        let _ = autostart_item.set_checked(settings.autostart);
    }

    sync_edge_handle(app, &mut handles, settings);

    if edge_changed {
        if let Some(edge_win) = handles.edge_handle.as_mut() {
            let primary_rect = resolve_primary_screen_rect(app);
            edge_win.update_position(primary_rect, settings.dock_edge);
        }
        if let Some(drawer) = app.get_webview_window("drawer") {
            if drawer.is_visible().unwrap_or(false) {
                commands::position_drawer_window(app, settings.dock_edge)?;
            }
        }
    }

    if hotkeys_changed {
        if let Some(mut old_hotkeys) = handles.hotkey_listener.take() {
            old_hotkeys.stop();
        }
        match spawn_app_hotkey_listener(app, settings.hotkeys.clone(), settings.drawer_trigger) {
            Ok((new_hotkeys, failed)) => {
                handles.hotkey_failures = failed;
                handles.hotkey_listener = Some(new_hotkeys);
            }
            Err(err) => handles.hotkey_failures = vec![err],
        }
    }

    Ok(())
}

/// 构建并挂载系统托盘菜单与交互事件，返回开机自启复选菜单项句柄
fn setup_tray_icon(
    app: &AppHandle,
    initial_autostart: bool,
) -> tauri::Result<CheckMenuItem<tauri::Wry>> {
    let open_settings_item = MenuItem::with_id(
        app,
        "open_settings",
        "打开设置与插件中心",
        true,
        None::<&str>,
    )?;
    let toggle_dual_item =
        MenuItem::with_id(app, "toggle_dual_mode", "切换双态视图", true, None::<&str>)?;
    let restore_icons_item = MenuItem::with_id(
        app,
        "restore_desktop_icons",
        "一键还原系统桌面图标",
        true,
        None::<&str>,
    )?;
    let reload_plugins_item =
        MenuItem::with_id(app, "reload_plugins", "重载本地插件", true, None::<&str>)?;
    let backup_item = MenuItem::with_id(
        app,
        "backup_export_import",
        "导出或导入备份",
        true,
        None::<&str>,
    )?;
    let autostart_item = CheckMenuItem::with_id(
        app,
        "toggle_autostart",
        "开机自启",
        true,
        initial_autostart,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &open_settings_item,
            &toggle_dual_item,
            &restore_icons_item,
            &reload_plugins_item,
            &backup_item,
            &autostart_item,
            &separator,
            &quit_item,
        ],
    )?;

    let autostart_handle = autostart_item.clone();
    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("Deck Pane")
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "open_settings" => {
                // 菜单事件跑在菜单的模态消息循环里，创建 WebView2 窗口会等嵌套消息循环而死锁
                let handle = app.clone();
                std::thread::spawn(move || {
                    let _ = commands::show_settings_window(&handle);
                });
            }
            "toggle_dual_mode" => {
                let handle = app.clone();
                std::thread::spawn(move || {
                    let _ = commands::toggle_drawer_window(&handle);
                });
            }
            "restore_desktop_icons" => {
                let state = app.state::<AppState>();
                let _ = shell_ops::set_desktop_icons_hidden(&state.icon_flag_file, false);
            }
            "reload_plugins" => {
                let state = app.state::<AppState>();
                let _ = commands::reload_plugins_state(app, &state);
            }
            "backup_export_import" => {
                let handle = app.clone();
                std::thread::spawn(move || {
                    let _ = commands::show_settings_window(&handle);
                    let _ = handle.emit("ui:open-backup", ());
                });
            }
            "toggle_autostart" => {
                let state = app.state::<AppState>();
                if let Ok(mut settings) = commands::load_settings_from_paths(&state.paths) {
                    let next = !settings.autostart;
                    if shell_ops::set_autostart_enabled(next).is_ok() {
                        settings.autostart = next;
                        let _ = commands::save_settings_to_paths(&state.paths, &settings);
                        let _ = autostart_handle.set_checked(next);
                        let _ = app.emit("state:settings-updated", &settings);
                    }
                }
            }
            "quit" => {
                cleanup_on_exit(app);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let handle = tray.app_handle().clone();
                std::thread::spawn(move || {
                    let _ = commands::toggle_drawer_window(&handle);
                });
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(autostart_item)
}

/// 启动整理阈值：上次异常退出可能留下大 WAL，超过 512 KB 就先整理一次
const WAL_STARTUP_TRUNCATE_BYTES: u64 = 512 * 1024;

/// 后台周期整理阈值：1 MB 才值得做一次 TRUNCATE
const WAL_PERIODIC_TRUNCATE_BYTES: u64 = 1024 * 1024;

/// 后台周期检查间隔：10 分钟
const WAL_PERIODIC_INTERVAL: std::time::Duration = std::time::Duration::from_secs(600);

/// 尝试整理一次共享主库的 WAL：体积未达阈值或锁正忙就直接跳过，绝不阻塞前台
fn try_checkpoint_wal(app: &AppHandle, min_bytes: u64) -> bool {
    let Some(state) = app.try_state::<AppState>() else {
        return false;
    };
    if !crate::storage::wal_exceeds_threshold(&state.paths.db_file, min_bytes) {
        return false;
    }
    let Ok(mail_db) = state.mail_db.try_lock() else {
        return false;
    };
    // 只有 busy == 0 才算真的整理完成；busy == 1 说明别的连接正在写，留给下个周期
    matches!(
        mail_db.checkpoint_wal(),
        Ok((0, _log_frames, _checkpointed))
    )
}

/// 后台线程：每 10 分钟检查一次 WAL 体积，超阈值才做一次 TRUNCATE 整理
///
/// 检查与整理都放在阻塞线程池里执行，`try_lock` 拿不到锁就跳过本周期，
/// 因此用户正在收发邮件时不会多等一毫秒。
fn start_wal_checkpoint_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(WAL_PERIODIC_INTERVAL).await;
            let handle = app.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                try_checkpoint_wal(&handle, WAL_PERIODIC_TRUNCATE_BYTES);
            })
            .await;
        }
    });
}

/// 应用退出前统一恢复桌面图标状态并释放全部 Win32 句柄
pub(crate) fn cleanup_on_exit(app: &AppHandle) {
    crate::ingress::shutdown_runtime(app);
    // 退出前做一次非阻塞 WAL 收尾整理，避免下轮启动背着上一轮的日志文件跑
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mail_db) = state.mail_db.try_lock() {
            let _ = mail_db.checkpoint_wal();
        }
    }
    if let Some(state) = app.try_state::<AppState>() {
        let _ = shell_ops::restore_desktop_icons_if_dirty(&state.icon_flag_file);
    }
    if let Some(handles) = app.try_state::<Mutex<RuntimeHandles>>() {
        if let Ok(mut guard) = handles.lock() {
            guard.shutdown();
        }
    }
}

/// Tauri 2 应用核心入口
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // 提醒到点的系统通知通道（失败由调度器降级为应用内 reminder:due 事件）
        .plugin(tauri_plugin_notification::init())
        // 应用自更新引擎（Minisign 验签 + NSIS 原地更新，由 updater 模块封装调用）
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::AppUpdateRuntime::default())
        // 桌面图标只读协议：只放行 icon-cache 内的 `<hash>.png`，图标本体不再经 IPC 传 base64
        .register_uri_scheme_protocol("tdicon", |ctx, request| {
            commands::respond_icon_protocol(ctx.app_handle(), &request)
        })
        // 剪贴板图片只读协议：只放行 clipboard-images 内的 `<hash>.png`
        .register_uri_scheme_protocol("tdclip", |ctx, request| {
            commands::respond_clipboard_image_protocol(ctx.app_handle(), &request)
        })
        .setup(|app| {
            let (paths, bootstrap_file) = resolve_runtime_paths()?;
            let icon_flag_file = paths.config_dir.join("desktop_icons_hidden.flag");
            // 桌面图标操作要跨进程和 explorer 通信，放到后台线程，避免 setup 主线程被拖住导致窗口「未响应」

            // 若首次运行尚未存在 cards.json，按实际主屏幕工作区逻辑尺寸直接落盘 14px 紧凑 Bento 引导卡
            if let Ok(Some(monitor)) = app.primary_monitor() {
                let wa = monitor.work_area();
                let scale = monitor.scale_factor().max(1.0);
                commands::seed_starter_cards_if_absent(
                    &paths,
                    wa.size.width as f64 / scale,
                    wa.size.height as f64 / scale,
                );
            }

            // 若存在启用中的桌面整理卡且开启了隐藏系统图标（或旧配置未显式关闭），启动时自动接管隐藏系统桌面图标
            if let Ok(initial_cards) = commands::load_cards_from_paths(&paths) {
                let should_hide_icons = initial_cards
                    .as_array()
                    .map(|list| {
                        list.iter().any(|card| {
                            let not_hidden = !card["hidden"].as_bool().unwrap_or(false);
                            let is_organizer = card["kind"] == "plugin"
                                && card["pluginTypeId"] == "desktop-organizer";
                            let cfg = &card["pluginConfig"];
                            let hide_enabled = cfg["hideSystemIcons"]
                                .as_bool()
                                .or_else(|| cfg["hideSystemDesktopIcons"].as_bool())
                                .unwrap_or(true);
                            not_hidden && is_organizer && hide_enabled
                        })
                    })
                    .unwrap_or(false);
                let icon_flag_file_for_worker = icon_flag_file.clone();
                // 同一个后台线程里「先自愈、再按需隐藏」，顺带预热原生右键菜单 STA 线程消除首次弹出延迟
                std::thread::spawn(move || {
                    crate::win32::context_menu::warmup_context_menu_worker();
                    let _ = shell_ops::restore_desktop_icons_if_dirty(&icon_flag_file_for_worker);
                    if should_hide_icons {
                        let _ =
                            shell_ops::set_desktop_icons_hidden(&icon_flag_file_for_worker, true);
                    }
                });
            } else {
                // 读不到卡片也要执行崩溃自愈，否则上次留下的脏标记永远不会被清理
                let icon_flag_file_for_worker = icon_flag_file.clone();
                std::thread::spawn(move || {
                    let _ = shell_ops::restore_desktop_icons_if_dirty(&icon_flag_file_for_worker);
                });
            }

            let settings = commands::load_settings_from_paths(&paths).unwrap_or_default();
            let notes = NotesStore::open(&paths.notes_dir, &paths.db_file)?;
            let clipboard = ClipboardDb::open(&paths.db_file)?;
            let mail_db = MailDb::open(&paths.db_file)?;
            let vault_session = VaultSession::open(&paths.vault_file, None);
            let loaded_plugins =
                scan_plugin_dirs_with_sources(&paths.plugin_scan_dirs_with_sources());
            let hit_tracker = HitRegionTracker::default();

            // 打开提醒存储；调度器每 30 秒查表，不再依赖内存计划表
            let mut reminders = crate::reminders::ReminderStore::open(&paths.db_file)?;
            {
                let cards =
                    commands::load_cards_from_paths(&paths).unwrap_or(serde_json::json!([]));
                match crate::reminders::migrate::migrate_legacy_reminders(&mut reminders, &cards) {
                    Ok(count) if count > 0 => {
                        let mut settings =
                            commands::load_settings_from_paths(&paths).unwrap_or_default();
                        settings.reminders.migrated_at = Some(chrono::Local::now().to_rfc3339());
                        let _ = commands::save_settings_to_paths(&paths, &settings);
                    }
                    Ok(_) => {}
                    Err(err) => eprintln!("[reminder] 旧提醒迁移失败: {err}"),
                }
            }
            let ingress_runtime = ingress::IngressRuntime::new(&paths, settings.ingress_enabled);
            let ingress_enabled = settings.ingress_enabled;
            let ingress_port = settings.ingress_port;

            let state = AppState::new(
                paths,
                bootstrap_file,
                notes,
                clipboard,
                mail_db,
                reminders,
                vault_session,
                hit_tracker.clone(),
                loaded_plugins,
            );
            let reminder_wakeup = Arc::clone(&state.reminder_wakeup);
            app.manage(state);
            if let Some(state_ref) = app.try_state::<AppState>() {
                commands::sync_privacy_domains(app.handle(), &state_ref, true);
            }
            crate::reminders::scheduler::start(app.handle().clone(), reminder_wakeup);
            if let Err(err) = ingress_runtime.reconcile(app.handle(), ingress_enabled, ingress_port)
            {
                eprintln!("[ingress] 启动接入网关失败: {err}");
            }
            app.manage(ingress_runtime);
            app.manage(bus::BusRuntime::new());
            app.manage(Arc::new(ai::AiRuntime::new()));

            // 启动整理 + 10 分钟周期整理：都投递到后台，setup 主线程只负责发车
            {
                let startup_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        try_checkpoint_wal(&startup_handle, WAL_STARTUP_TRUNCATE_BYTES);
                    })
                    .await;
                });
                start_wal_checkpoint_loop(app.handle().clone());
            }

            // 胶囊常驻：启动时就把胶囊挂上去（无待提醒时保持折叠态），必须在 manage(AppState) 之后
            if settings.reminders.capsule_pinned.unwrap_or(false) {
                let _ = crate::commands::show_capsule(app.handle(), 220.0, 44.0);
            }

            // 改名迁移：旧产品名的开机自启项迁移到新值，避免用户开机启动失效
            if shell_ops::is_legacy_autostart_enabled() && !shell_ops::is_autostart_enabled() {
                let _ = shell_ops::set_autostart_enabled(true);
            }
            let autostart_active = settings.autostart || shell_ops::is_autostart_enabled();
            let autostart_menu_item = setup_tray_icon(app.handle(), autostart_active)?;

            let mut handles = RuntimeHandles {
                autostart_menu_item: Some(autostart_menu_item),
                ..Default::default()
            };
            let desktop_active = Arc::clone(&handles.desktop_active);
            let fg_hit_tracker = hit_tracker.clone();
            #[allow(unused_mut)]
            let mut desktop_hwnd_raw: isize = 0;

            if let Some(desktop_win) = app.get_webview_window("desktop") {
                position_desktop_to_work_area(&desktop_win, app.handle());
                #[cfg(windows)]
                if let Ok(hwnd) = desktop_win.hwnd() {
                    desktop_hwnd_raw = hwnd.0 as isize;
                    if let Ok(layer) = configure_desktop_window(desktop_hwnd_raw) {
                        apply_click_through(desktop_hwnd_raw, true);
                        handles.desktop_layer = Some(layer);
                        let wheel_app = app.handle().clone();
                        let click_app = app.handle().clone();
                        if let Ok(hit_hook) = start_hit_test_hook(
                            desktop_hwnd_raw,
                            hit_tracker,
                            Arc::clone(&desktop_active),
                            move |delta, screen_x, screen_y| {
                                let _ = wheel_app.emit_to(
                                    "desktop",
                                    "desktop:blank-wheel",
                                    serde_json::json!({
                                        "delta": delta,
                                        "screenX": screen_x,
                                        "screenY": screen_y,
                                    }),
                                );
                            },
                            move |screen_x, screen_y, occluded| {
                                let _ = click_app.emit_to(
                                    "desktop",
                                    "desktop:outside-click",
                                    serde_json::json!({
                                        "screenX": screen_x,
                                        "screenY": screen_y,
                                        "occluded": occluded,
                                    }),
                                );
                            },
                        ) {
                            handles.hit_test_hook = Some(hit_hook);
                        }
                        let _ = desktop_win.show();
                        request_ensure_desktop_layer(desktop_hwnd_raw);
                    }
                }
            }

            if let Some(drawer_win) = app.get_webview_window("drawer") {
                let _ = commands::position_drawer_window(app.handle(), settings.dock_edge);
                commands::set_drawer_suspended(&drawer_win, true);
            }

            let fg_app = app.handle().clone();
            let fg_desktop_active = Arc::clone(&desktop_active);
            if let Ok(watcher) = start_foreground_watcher(desktop_hwnd_raw, move |is_desktop| {
                fg_desktop_active.store(is_desktop, Ordering::Release);
                // 统一唤醒单一穿透同步线程按实时光标与遮挡状况校准 WS_EX_TRANSPARENT，避免跨线程状态脱节
                fg_hit_tracker.notify_sync();
                if desktop_hwnd_raw != 0 {
                    request_ensure_desktop_layer(desktop_hwnd_raw);
                    if is_desktop {
                        // Win+D 切换桌面时系统可能异步抬升 WorkerW，80ms 后二次校准层级
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_millis(80));
                            request_ensure_desktop_layer(desktop_hwnd_raw);
                        });
                    }
                }
                let _ = fg_app.emit("dual-mode:foreground-changed", is_desktop);
            }) {
                handles.foreground_watcher = Some(watcher);
            }

            sync_edge_handle(app.handle(), &mut handles, &settings);
            {
                let watch_app = app.handle().clone();
                let watch_icon_cache_dir = app.state::<AppState>().paths.icon_cache_dir.clone();
                match start_desktop_watcher(watch_icon_cache_dir, move |payload| {
                    let _ = watch_app.emit("desktop:shortcuts-changed", &payload);
                }) {
                    Ok(desktop_watcher) => handles.desktop_watcher = Some(desktop_watcher),
                    Err(err) => eprintln!("[desktop-watcher] 启动桌面目录监听失败: {err}"),
                }
            }
            // 按需启动 Windows 原生零轮询剪贴板监听：仅当存在已启用且声明了 clipboard.read 的插件时才运行
            {
                let plugins_snapshot = app
                    .state::<AppState>()
                    .plugins
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                if should_run_clipboard_watcher(&plugins_snapshot, &settings.enabled_plugins) {
                    match spawn_clipboard_watcher_handle(app.handle()) {
                        Ok(clipboard_watcher) => {
                            handles.clipboard_watcher = Some(clipboard_watcher)
                        }
                        Err(err) => eprintln!("[clipboard-watcher] 启动系统剪贴板监听失败: {err}"),
                    }
                }
            }
            match spawn_app_hotkey_listener(app.handle(), settings.hotkeys, settings.drawer_trigger)
            {
                Ok((hk_handle, failed)) => {
                    handles.hotkey_listener = Some(hk_handle);
                    handles.hotkey_failures = failed;
                }
                Err(err) => handles.hotkey_failures = vec![err],
            }

            #[cfg(windows)]
            if let Some(layer) = handles.desktop_layer.as_ref() {
                let (tx, rx) = std::sync::mpsc::sync_channel(1);
                layer.set_display_change_sender(tx);
                start_display_change_worker(app.handle().clone(), rx);
            }
            app.manage(Mutex::new(handles));
            // 后台静默预热常驻 Shell STA 发射器与终端路径缓存，消除首次点击「打开文件夹/终端」冷启动延迟
            tauri::async_runtime::spawn(async {
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                shell_ops::prewarm_shell_launcher();
            });
            // 后台静默执行轻量存储维护（清 staging 残留、裁超量临时 AI 会话、清孤立剪贴板图片）
            {
                let maint_paths = app.state::<AppState>().paths.clone();
                std::thread::spawn(move || {
                    storage::maintenance::run_startup_maintenance(&maint_paths);
                });
            }
            // 启动 10 秒后低频静默检查应用更新（受 autoCheckUpdates 与 24 小时冷却期控制）
            {
                let update_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    updater::maybe_check_on_startup(&update_handle).await;
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let label = window.label();
                if label == "drawer" {
                    api.prevent_close();
                    let _ = window.hide();
                    if let Some(drawer) = window.app_handle().get_webview_window("drawer") {
                        std::thread::spawn(move || {
                            commands::set_drawer_suspended(&drawer, true);
                        });
                    }
                }
                // settings 窗口直接允许关闭并销毁释放独立 WebView2 进程，下次打开时按需重建
            }
        })
        .invoke_handler(tauri::generate_handler![
            hotkey_failures,
            commands::load_cards,
            commands::save_cards,
            commands::patch_card,
            commands::reminder_preview,
            commands::reminder_put,
            commands::reminder_patch,
            commands::reminder_query,
            commands::reminder_expand,
            commands::reminder_act,
            commands::reminder_delete,
            commands::reminder_delete_by_source,
            commands::bus_query_events,
            commands::bus_list_capabilities,
            commands::bus_describe_card,
            commands::bus_call,
            commands::bus_publish,
            commands::bus_reply,
            commands::bus_register_instance,
            commands::bus_unregister_instance,
            commands::bus_list_trace,
            commands::ai_get_settings,
            commands::ai_save_settings,
            commands::ai_list_providers,
            commands::ai_upsert_provider,
            commands::ai_delete_provider,
            commands::ai_test_provider,
            commands::ai_fetch_provider_models,
            commands::ai_list_sessions,
            commands::ai_create_session,
            commands::ai_get_session_messages,
            commands::ai_delete_session,
            commands::ai_clear_ephemeral_sessions,
            commands::ai_clear_all_sessions,
            commands::ai_compact_session,
            commands::ai_handoff_new_session,
            commands::ai_promote_session,
            commands::ai_chat_stream,
            commands::ai_cancel_stream,
            commands::ai_resolve_confirm,
            commands::ai_quick_run,
            commands::command_bar_show,
            commands::command_bar_hide,
            commands::ai_rename_session,
            commands::ai_search_sessions,
            commands::ai_list_memories,
            commands::ai_upsert_memory,
            commands::ai_delete_memory,
            commands::ai_list_presets,
            commands::ai_upsert_preset,
            commands::ai_delete_preset,
            commands::ai_list_automations,
            commands::ai_upsert_automation,
            commands::ai_delete_automation,
            commands::ai_list_mention_cards,
            commands::ai_get_mcp_config_snippet,
            commands::ai_copy_mcp_config,
            commands::ai_list_clipboard_images,
            commands::ai_load_clipboard_image_attachment,
            commands::storage_scan_usage,
            commands::storage_clean_items,
            commands::storage_vacuum_dbs,
            commands::storage_open_dir,
            commands::get_ingress_status,
            commands::rotate_ingress_token,
            commands::copy_ingress_token,
            commands::open_reminder_target,
            commands::capsule_show,
            commands::capsule_hide,
            commands::reveal_card,
            commands::reminder_create_test,
            commands::load_layout_history,
            commands::save_layout_history,
            commands::load_settings,
            commands::save_settings,
            commands::list_plugins,
            commands::list_system_fonts,
            commands::reload_plugins,
            commands::app_version,
            commands::get_app_update_snapshot,
            commands::check_app_update,
            commands::download_and_install_app_update,
            commands::plugin_market_detail,
            commands::plugin_market_index,
            commands::install_plugin,
            commands::cancel_plugin_install,
            commands::uninstall_plugin,
            commands::migrate_legacy_plugins,
            commands::check_plugin_updates,
            commands::save_note,
            commands::read_note,
            commands::list_notes,
            commands::search_notes,
            commands::unlock_vault,
            commands::list_vault_entries,
            commands::upsert_vault_entry,
            commands::delete_vault_entry,
            commands::copy_vault_secret,
            commands::copy_vault_secret_and_schedule_clear,
            commands::launch_tool,
            commands::open_http_url,
            commands::open_folder_or_terminal,
            commands::pick_directory,
            commands::show_native_context_menu,
            commands::execute_context_menu_action,
            commands::rename_local_path,
            commands::fetch_url_metadata,
            commands::privacy_status,
            commands::privacy_touch,
            commands::privacy_lock,
            commands::privacy_unlock_with_hello,
            commands::privacy_unlock_with_master_password,
            commands::privacy_lock_all,
            commands::privacy_set_options,
            commands::privacy_set_timeout,
            commands::privacy_set_protection,
            commands::set_desktop_icons_hidden,
            commands::restore_desktop_icons_if_dirty,
            commands::update_desktop_hit_rects,
            commands::update_desktop_hit_shapes,
            commands::set_desktop_outside_click_watch,
            commands::toggle_drawer,
            commands::drawer_centered,
            commands::hide_drawer,
            commands::get_adjacent_edges,
            commands::open_settings_window,
            commands::read_wallpaper_info,
            organizer_wallpaper::save_organizer_wallpaper,
            organizer_wallpaper::load_organizer_wallpaper,
            commands::query_clipboard_history,
            commands::toggle_clipboard_pin,
            commands::insert_clipboard_entry,
            commands::delete_clipboard_entry,
            commands::delete_clipboard_entries,
            commands::clear_clipboard_history,
            commands::set_clipboard_limits,
            commands::sync_system_clipboard,
            commands::write_system_clipboard,
            commands::write_system_clipboard_image,
            commands::get_system_stats,
            commands::list_desktop_shortcuts,
            commands::list_desktop_new_templates,
            commands::create_desktop_item,
            commands::open_user_desktop_folder,
            commands::copy_items_to_desktop,
            commands::start_desktop_file_drag,
            commands::classify_dropped_paths,
            commands::run_quick_command,
            commands::read_plugin_entry,
            commands::list_mail_accounts,
            commands::upsert_mail_account,
            commands::delete_mail_account,
            commands::test_mail_connection,
            commands::start_gmail_oauth,
            commands::sync_mail_accounts,
            commands::query_mail_overview,
            commands::read_mail_detail,
            commands::fetch_mail_attachments,
            commands::download_mail_attachment,
            commands::set_mail_seen,
            commands::get_mail_channel_settings,
            commands::save_mail_channel_settings,
            commands::test_smtp_channel,
            commands::send_mail,
            commands::list_mail_drafts,
            commands::save_mail_draft,
            commands::delete_mail_draft,
            commands::test_ldap_connection,
            commands::sync_contacts,
            commands::resolve_exchange_contacts,
            commands::query_contacts,
            commands::open_external_url,
            commands::export_backup_json,
            commands::open_data_dir,
        ])
        .build(tauri::generate_context!())
        .expect("构建 Tauri 应用时发生错误");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            cleanup_on_exit(app_handle);
        }
    });
}
