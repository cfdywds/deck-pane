use super::*;
use crate::win32::clipboard_image;
use crate::win32::clipboard_watcher;

/// 启动自研工具或脚本（异步执行，避免 ShellExecuteW / 杀毒扫描阻塞主消息循环）
#[tauri::command]
pub async fn launch_tool(
    path: String,
    args: Option<String>,
    working_dir: Option<String>,
    silent: bool,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        shell_ops::launch_program(&path, args.as_deref(), working_dir.as_deref(), silent)
    })
    .await
    .map_err(|e| format!("启动工具线程异常: {e}"))?
}

/// 使用系统默认浏览器打开外部 http/https 链接（强制校验协议与主机名，直接走 ShellExecuteW，绝不经过 launch_program）
#[tauri::command]
pub async fn open_http_url(url: String) -> Result<(), String> {
    let parsed = shell_ops::validate_http_url(&url)?;
    let normalized = parsed.to_string();
    tokio::task::spawn_blocking(move || shell_ops::open_http_url(&normalized))
        .await
        .map_err(|e| format!("打开外部链接线程异常: {e}"))?
}

/// 打开指定路径所在的系统文件夹或终端（异步直连常驻预热 Shell STA 通道，零新建 explorer 进程开销）
#[tauri::command]
pub async fn open_folder_or_terminal(path: String, open_terminal: bool) -> Result<(), String> {
    shell_ops::open_folder_or_terminal_async(path, open_terminal).await
}

/// 弹出 Windows 原生文件夹选择对话框（用户取消时返回 `None`，绑定调用窗口为 owner 防止被置顶抽屉遮挡）
#[tauri::command]
pub async fn pick_directory(
    window: tauri::WebviewWindow,
    title: Option<String>,
    initial_dir: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    let owner_hwnd = window.hwnd().ok().map(|h| h.0 as isize);
    #[cfg(not(windows))]
    let owner_hwnd = {
        let _ = window;
        None
    };
    tokio::task::spawn_blocking(move || {
        shell_ops::pick_directory(title.as_deref(), initial_dir.as_deref(), owner_hwnd)
    })
    .await
    .map_err(|e| format!("文件夹选择对话框线程异常: {e}"))?
}

/// 在当前光标位置弹出指定本地文件或目录的 Windows 原生 Shell 右键菜单
#[tauri::command]
pub async fn show_native_context_menu(
    path: String,
    extended: Option<bool>,
) -> Result<crate::win32::context_menu::NativeContextMenuResult, String> {
    crate::win32::context_menu::show_native_context_menu_async(&path, extended.unwrap_or(false))
        .await
}

/// 执行主题化右键菜单选中的原生系统级文件/目录动作
#[tauri::command]
pub async fn execute_context_menu_action(
    path: String,
    action: crate::win32::context_menu::ContextMenuAction,
) -> Result<crate::win32::context_menu::NativeContextMenuResult, String> {
    crate::win32::context_menu::execute_context_menu_action_async(&path, action).await
}

/// 安全重命名指定本地文件或目录（支持仅改大小写，防覆盖同目录已有项）
#[tauri::command]
pub async fn rename_local_path(
    path: String,
    new_name: String,
) -> Result<crate::win32::context_menu::RenameLocalPathResult, String> {
    crate::win32::context_menu::rename_local_path_async(path, new_name).await
}

/// 抓取网页链接标题与 Favicon 元数据
#[tauri::command]
pub async fn fetch_url_metadata(url: String) -> Result<UrlMetadata, String> {
    shell_ops::fetch_url_metadata(&url).await
}

/// 切换系统桌面图标隐藏/显示状态（跨进程通信 Explorer 可能耗时，异步脱离 UI 主线程）
#[tauri::command]
pub async fn set_desktop_icons_hidden(app: AppHandle, hidden: bool) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        shell_ops::set_desktop_icons_hidden(&state.icon_flag_file, hidden)
    })
    .await
    .map_err(|e| format!("切换桌面图标状态线程异常: {e}"))?
}

/// 检查并还原上次异常退出遗留的系统桌面图标隐藏状态
#[tauri::command]
pub async fn restore_desktop_icons_if_dirty(app: AppHandle) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        shell_ops::restore_desktop_icons_if_dirty(&state.icon_flag_file)
    })
    .await
    .map_err(|e| format!("恢复桌面图标状态线程异常: {e}"))?
}

/// 更新桌面态画布的可点击命中矩形集合
#[tauri::command]
pub fn update_desktop_hit_rects(rects: Vec<HitRect>, state: State<'_, AppState>) {
    state.hit_tracker.set_rects(rects);
}

/// 更新桌面态画布的结构化几何命中区集合（支持圆角、椭圆与多边形异形穿透）
#[tauri::command]
pub fn update_desktop_hit_shapes(shapes: Vec<HitShape>, state: State<'_, AppState>) {
    state.hit_tracker.set_shapes(shapes);
}

/// 切换桌面弹出层外部点击监听开关（仅允许 `desktop` 窗口控制，防止 `drawer` 等窗口互相覆写）
#[tauri::command]
pub fn set_desktop_outside_click_watch(
    window: WebviewWindow,
    armed: bool,
    state: State<'_, AppState>,
) {
    if window.label() != "desktop" {
        return;
    }
    state.hit_tracker.set_outside_click_armed(armed);
}

/// 切换边缘抽屉显隐状态（异步脱离主线程 IPC 回调，避免创建 WebView2 窗口时产生 COM/消息循环死锁）
#[tauri::command]
pub async fn toggle_drawer(app: AppHandle) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || toggle_drawer_window(&app))
        .await
        .map_err(|e| format!("切换抽屉窗口任务异常: {e}"))?
}

/// 隐藏并挂起边缘抽屉窗口（异步避免 with_webview 阻塞主线程 IPC 回调）
#[tauri::command]
pub async fn hide_drawer(app: AppHandle) -> Result<(), String> {
    tokio::task::spawn_blocking(move || hide_drawer_window(&app))
        .await
        .map_err(|e| format!("隐藏抽屉窗口任务异常: {e}"))?
}

/// 查询主显示器四个方向上是否存在相邻显示器（用于设置页跨屏冲突提示）
#[tauri::command]
pub fn get_adjacent_edges(app: AppHandle) -> Vec<DockEdge> {
    let Ok(Some(primary)) = app.primary_monitor() else {
        return Vec::new();
    };
    let Ok(available) = app.available_monitors() else {
        return Vec::new();
    };
    let primary_rect = monitor_to_screen_rect(&primary);
    let mut rects = Vec::with_capacity(available.len());
    let mut primary_idx = None;
    for monitor in &available {
        let rect = monitor_to_screen_rect(monitor);
        if rect == primary_rect && primary_idx.is_none() {
            primary_idx = Some(rects.len());
        }
        rects.push(rect);
    }
    let Some(idx) = primary_idx else {
        return Vec::new();
    };
    compute_adjacent_edges(&rects, idx)
}

/// 打开设置与插件中心窗口（异步派发至后台工作线程重建 WebView2，彻底避免在主线程 IPC 回调中 build() 死锁）
#[tauri::command]
pub async fn open_settings_window(app: AppHandle, tab: Option<String>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || show_settings_window_tab(&app, tab.as_deref()))
        .await
        .map_err(|e| format!("打开设置窗口任务异常: {e}"))?
}

/// 读取当前桌面壁纸路径信息
#[tauri::command]
pub fn read_wallpaper_info() -> WallpaperInfo {
    WallpaperInfo {
        path: read_wallpaper_path(),
    }
}

/// 检索本地剪贴板历史记录
#[tauri::command]
pub fn query_clipboard_history(
    kind_filter: String,
    keyword: String,
    state: State<'_, AppState>,
) -> Result<Vec<ClipboardEntry>, String> {
    let guard = state
        .clipboard
        .lock()
        .map_err(|_| "剪贴板存储锁已损坏".to_string())?;
    guard.query(&kind_filter, &keyword)
}

/// 切换剪贴板历史记录的星标置顶状态
#[tauri::command]
pub fn toggle_clipboard_pin(
    id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let pinned = {
        let guard = state
            .clipboard
            .lock()
            .map_err(|_| "剪贴板存储锁已损坏".to_string())?;
        guard.toggle_pin(&id)?
    };
    let _ = app.emit("state:clipboard-updated", ());
    Ok(pinned)
}

/// 剪贴板同步条目 ID 单调自增序号，避免同一系统时钟 tick 内主键冲突覆盖
static CLIPBOARD_SYNC_ID_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// 校验外部插入的剪贴板图片路径：仅允许托管 `<hex>.png` 文件名或安全位图 base64 Data URL
fn validate_inserted_clipboard_image_path(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(path) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if let Some(clean_name) = clipboard_image::sanitize_clipboard_image_name(path) {
        return Ok(Some(clean_name));
    }
    let lower = path.to_ascii_lowercase();
    if lower.starts_with("data:image/png;base64,")
        || lower.starts_with("data:image/jpeg;base64,")
        || lower.starts_with("data:image/jpg;base64,")
        || lower.starts_with("data:image/webp;base64,")
        || lower.starts_with("data:image/gif;base64,")
    {
        return Ok(Some(path.to_string()));
    }
    Err("无效的剪贴板图片路径（仅允许托管图片缓存或常见位图 Data URL）".to_string())
}

/// 写入一条剪贴板历史记录；若来自剪贴板监听且存在防监听隔离标记（ExcludeClipboardContentFromMonitorProcessing）则安全跳过
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn insert_clipboard_entry(
    id: String,
    kind: String,
    content: String,
    image_path: Option<String>,
    pinned: bool,
    from_clipboard: Option<bool>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    if !matches!(kind.as_str(), "text" | "link" | "image") {
        return Err("无效的剪贴板记录类型".to_string());
    }
    let validated_image_path = validate_inserted_clipboard_image_path(image_path.as_deref())?;
    if from_clipboard.unwrap_or(true) && shell_ops::is_clipboard_excluded_from_monitor() {
        return Ok(false);
    }
    {
        let guard = state
            .clipboard
            .lock()
            .map_err(|_| "剪贴板存储锁已损坏".to_string())?;
        let orphan_images = guard.insert_entry(
            &id,
            &kind,
            &content,
            validated_image_path.as_deref(),
            pinned,
        )?;
        // 在剪贴板存储锁内回收孤儿图片，消除与并发写入同哈希图片的 TOCTOU 删文件竞态
        clipboard_image::remove_clipboard_image_files(
            &state.paths.clipboard_images_dir,
            &orphan_images,
        );
    }
    let _ = app.emit("state:clipboard-updated", ());
    Ok(true)
}

/// 删除单条剪贴板历史记录，并回收不再被引用的本地图片缓存文件
#[tauri::command]
pub fn delete_clipboard_entry(
    id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let deleted = {
        let guard = state
            .clipboard
            .lock()
            .map_err(|_| "剪贴板存储锁已损坏".to_string())?;
        let (deleted, orphan_images) = guard.delete_entry(&id)?;
        clipboard_image::remove_clipboard_image_files(
            &state.paths.clipboard_images_dir,
            &orphan_images,
        );
        deleted
    };
    if deleted {
        let _ = app.emit("state:clipboard-updated", ());
    }
    Ok(deleted)
}

/// 批量删除多条剪贴板历史记录，并回收不再被引用的本地图片缓存文件
#[tauri::command]
pub fn delete_clipboard_entries(
    ids: Vec<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let deleted = {
        let guard = state
            .clipboard
            .lock()
            .map_err(|_| "剪贴板存储锁已损坏".to_string())?;
        let (deleted, orphan_images) = guard.delete_entries(&ids)?;
        clipboard_image::remove_clipboard_image_files(
            &state.paths.clipboard_images_dir,
            &orphan_images,
        );
        deleted
    };
    if deleted > 0 {
        let _ = app.emit("state:clipboard-updated", ());
    }
    Ok(deleted)
}

/// 清空剪贴板历史记录（默认保留星标置顶条目，可按分类筛选），并回收不再被引用的本地图片缓存文件
#[tauri::command]
pub fn clear_clipboard_history(
    keep_pinned: Option<bool>,
    kind_filter: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let keep = keep_pinned.unwrap_or(true);
    let filter = kind_filter.as_deref().unwrap_or("all");
    let deleted = {
        let guard = state
            .clipboard
            .lock()
            .map_err(|_| "剪贴板存储锁已损坏".to_string())?;
        let (deleted, orphan_images) = guard.clear_entries(keep, filter)?;
        clipboard_image::remove_clipboard_image_files(
            &state.paths.clipboard_images_dir,
            &orphan_images,
        );
        deleted
    };
    if deleted > 0 {
        let _ = app.emit("state:clipboard-updated", ());
    }
    Ok(deleted)
}

/// 更新剪贴板文本/图片保留上限，立即裁剪超出配额的未星标记录并清理孤儿图片
#[tauri::command]
pub fn set_clipboard_limits(
    max_text: Option<i64>,
    max_images: Option<i64>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let (deleted, orphan_images) = {
        let mut guard = state
            .clipboard
            .lock()
            .map_err(|_| "剪贴板存储锁已损坏".to_string())?;
        let (deleted, orphans) = guard.set_limits(max_text, max_images)?;
        clipboard_image::remove_clipboard_image_files(&state.paths.clipboard_images_dir, &orphans);
        (deleted, orphans)
    };
    if deleted > 0 || !orphan_images.is_empty() {
        let _ = app.emit("state:clipboard-updated", ());
    }
    Ok(())
}

/// 同步一次系统剪贴板（支持文本、链接与图片）至历史库（阻塞执行体，供手动同步命令与原生实时监听共用）
pub fn sync_system_clipboard_blocking(app: &AppHandle) -> Result<bool, String> {
    // 若当前剪贴板内容是本进程点击历史记录主动回写的，直接跳过，避免重复克隆历史条目
    if clipboard_watcher::is_current_clipboard_from_self_write() {
        return Ok(false);
    }

    let state = app.state::<AppState>();
    let Some(snapshot) = clipboard_image::read_clipboard_snapshot_if_safe()? else {
        return Ok(false);
    };

    let images_dir = state.paths.clipboard_images_dir.clone();
    let (kind, content, prepared_image) = match snapshot {
        clipboard_image::ClipboardSnapshot::Text(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return Ok(false);
            }
            let kind = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                "link"
            } else {
                "text"
            };
            (kind, text, None)
        }
        clipboard_image::ClipboardSnapshot::Image(img) => {
            // 锁外写入 .tmp 临时文件；锁内再原子 rename 与 DB 写入协同，避免并发删文件竞态与孤儿残留
            let prepared =
                clipboard_image::prepare_clipboard_image_png(&images_dir, &img.png_bytes)?;
            let summary = clipboard_image::format_clipboard_image_summary(
                img.width,
                img.height,
                img.png_bytes.len(),
            );
            ("image", summary, Some(prepared))
        }
    };

    let candidate_image_name = prepared_image.as_ref().map(|p| p.file_name().to_string());

    {
        let guard = state
            .clipboard
            .lock()
            .map_err(|_| "剪贴板存储锁已损坏".to_string())?;
        if let Some((latest_kind, latest_content, latest_image)) = guard.latest_entry()? {
            let is_duplicate = if kind == "image" {
                latest_kind == "image" && latest_image == candidate_image_name
            } else {
                latest_kind == kind && latest_content == content
            };
            if is_duplicate {
                return Ok(false);
            }
        }

        let (committed_image_path, created_new_file) = match prepared_image {
            Some(prepared) => {
                let (file_name, created_new) = prepared.commit()?;
                (Some(file_name), created_new)
            }
            None => (None, false),
        };

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let seq = CLIPBOARD_SYNC_ID_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let id = format!("clip-{nanos}-{seq}");
        let orphan_images =
            match guard.insert_entry(&id, kind, &content, committed_image_path.as_deref(), false) {
                Ok(orphans) => orphans,
                Err(err) => {
                    // 若本次新落盘了目标图片但 DB 写入失败，立即在锁内回滚删除，避免留下磁盘孤儿
                    if created_new_file {
                        if let Some(ref file_name) = committed_image_path {
                            clipboard_image::remove_clipboard_image_files(
                                &images_dir,
                                std::slice::from_ref(file_name),
                            );
                        }
                    }
                    return Err(err);
                }
            };
        clipboard_image::remove_clipboard_image_files(&images_dir, &orphan_images);
    }
    let _ = app.emit("state:clipboard-updated", ());
    Ok(true)
}

/// 按需同步一次系统剪贴板（支持文本、链接与图片）至历史库，避免阻塞主消息循环
#[tauri::command]
pub async fn sync_system_clipboard(app: AppHandle) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || sync_system_clipboard_blocking(&app))
        .await
        .map_err(|e| format!("同步剪贴板线程异常: {e}"))?
}

/// 将普通文本写回系统剪贴板（异步获取剪贴板，避免重试等待阻塞 UI）
#[tauri::command]
pub async fn write_system_clipboard(text: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || shell_ops::write_clipboard_text(&text))
        .await
        .map_err(|e| format!("写入剪贴板线程异常: {e}"))?
}

/// 将本地托管的剪贴板历史图片写回系统剪贴板（同时写入 CF_DIB 与 PNG 格式）
#[tauri::command]
pub async fn write_system_clipboard_image(
    image_path: String,
    app: AppHandle,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let file = clipboard_image::resolve_clipboard_image_file(
            &state.paths.clipboard_images_dir,
            &image_path,
        )?;
        let bytes = fs::read(&file).map_err(|_| "图片缓存文件不存在或已被清理".to_string())?;
        clipboard_image::write_clipboard_image_png(&bytes)
    })
    .await
    .map_err(|e| format!("写入剪贴板图片线程异常: {e}"))?
}

/// 按需采样当前 CPU 与内存占用（异步采样避免定期锁与系统查询抖动 UI 主线程）
#[tauri::command]
pub async fn get_system_stats(app: AppHandle) -> Result<SystemStats, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let mut sys = state
            .sys_monitor
            .lock()
            .map_err(|_| "系统监控锁已损坏".to_string())?;
        let sample = sys.sample();

        Ok(SystemStats {
            cpu_percent: sample.cpu_percent,
            used_memory_mb: sample.used_memory_mb,
            total_memory_mb: sample.total_memory_mb,
            memory_percent: sample.memory_percent,
        })
    })
    .await
    .map_err(|e| format!("采样系统状态线程异常: {e}"))?
}

/// 扫描用户桌面与公共桌面的快捷方式与文件元数据（异步提取图标，防止 SHGetFileInfoW 阻塞桌面）
///
/// 图标只写本地 `icon-cache/<hash>.png` 并通过 `tdicon` 协议按需加载，
/// 不再把 512 份 base64 字符串塞进 IPC 与前端状态。
#[tauri::command]
pub async fn list_desktop_shortcuts(
    state: State<'_, AppState>,
) -> Result<Vec<DesktopShortcut>, String> {
    let icon_cache_dir = state.paths.icon_cache_dir.clone();
    tokio::task::spawn_blocking(move || {
        shell_ops::list_desktop_shortcuts_with_icon_cache(&icon_cache_dir)
    })
    .await
    .map_err(|e| format!("扫描桌面快捷方式线程异常: {e}"))
}

/// 列出桌面卡片「新建」入口支持的文件夹与文件模板（含 Windows 注册表 ShellNew 探测项）
#[tauri::command]
pub async fn list_desktop_new_templates() -> Result<Vec<shell_ops::DesktopNewTemplate>, String> {
    tokio::task::spawn_blocking(shell_ops::list_desktop_new_templates)
        .await
        .map_err(|e| format!("读取新建模板清单线程异常: {e}"))
}

/// 在用户真实桌面目录原子新建文件夹或文件（自动防重名，支持 ShellNew 真实模板与自定义扩展名）
#[tauri::command]
pub async fn create_desktop_item(
    template_id: String,
    name: Option<String>,
) -> Result<shell_ops::CreatedDesktopItem, String> {
    tokio::task::spawn_blocking(move || {
        shell_ops::create_desktop_item(&template_id, name.as_deref())
    })
    .await
    .map_err(|e| format!("新建桌面项目线程异常: {e}"))?
}

/// 在资源管理器中打开当前用户真实桌面目录
#[tauri::command]
pub async fn open_user_desktop_folder() -> Result<(), String> {
    tokio::task::spawn_blocking(shell_ops::open_user_desktop_folder)
        .await
        .map_err(|e| format!("打开桌面目录线程异常: {e}"))?
}

/// 将外部拖入桌面卡片的文件/文件夹批量安全复制到用户真实桌面
#[tauri::command]
pub async fn copy_items_to_desktop(
    paths: Vec<String>,
) -> Result<shell_ops::CopyItemsToDesktopResult, String> {
    tokio::task::spawn_blocking(move || shell_ops::copy_items_to_desktop(&paths))
        .await
        .map_err(|e| format!("复制到桌面线程异常: {e}"))?
}

/// 从桌面卡片发起 Windows 原生 OLE 文件/目录拖动复制（投递至窗口 STA 主线程执行 DoDragDrop）
#[tauri::command]
pub async fn start_desktop_file_drag(
    window: tauri::Window,
    path: String,
) -> Result<shell_ops::DesktopFileDragResult, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let outcome = shell_ops::start_native_file_drag_copy_on_main_thread(&path);
            let _ = tx.send(outcome);
        })
        .map_err(|e| format!("调度原生拖放线程失败: {e}"))?;
    rx.await.map_err(|_| "原生拖放会话被中断".to_string())?
}

/// `tdicon` 自定义只读协议：从图标缓存目录返回 `<hash>.png`
///
/// 安全边界：文件名必须先通过 [`shell_ops::sanitize_icon_request_path`]，
/// 因此任何 `..`、路径分隔符或非 `.png` 请求在读盘前就被拒；
/// 也不依赖 `assetProtocol` 放开宽泛目录权限，用户自定义 `customDataDir` 时同样生效。
pub fn respond_icon_protocol<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{Response, StatusCode};

    let plain = |status: StatusCode, body: &'static [u8]| {
        Response::builder()
            .status(status)
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(body.to_vec())
            .unwrap_or_else(|_| Response::new(Vec::new()))
    };

    let Some(file_name) = shell_ops::sanitize_icon_request_path(request.uri().path()) else {
        return plain(StatusCode::BAD_REQUEST, b"invalid icon name");
    };
    let Some(state) = app.try_state::<AppState>() else {
        return plain(StatusCode::NOT_FOUND, b"state unavailable");
    };
    let Ok(bytes) = fs::read(state.paths.icon_cache_dir.join(&file_name)) else {
        return plain(StatusCode::NOT_FOUND, b"icon not found");
    };
    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", "image/png")
        .header("Cache-Control", "public, max-age=86400")
        .body(bytes)
        .unwrap_or_else(|_| plain(StatusCode::NOT_FOUND, b"icon not found"))
}

/// `tdclip` 自定义只读协议：从剪贴板图片目录安全返回 `<hash>.png`
///
/// 安全边界与 `tdicon` 一致：仅放行 `<16~64 位小写 hex>.png`，阻止路径穿越与越权读盘。
pub fn respond_clipboard_image_protocol<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{Response, StatusCode};

    let plain = |status: StatusCode, body: &'static [u8]| {
        Response::builder()
            .status(status)
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(body.to_vec())
            .unwrap_or_else(|_| Response::new(Vec::new()))
    };

    let Some(file_name) = clipboard_image::sanitize_clipboard_image_name(request.uri().path())
    else {
        return plain(StatusCode::BAD_REQUEST, b"invalid clipboard image name");
    };
    let Some(state) = app.try_state::<AppState>() else {
        return plain(StatusCode::NOT_FOUND, b"state unavailable");
    };
    let Ok(bytes) = fs::read(state.paths.clipboard_images_dir.join(&file_name)) else {
        return plain(StatusCode::NOT_FOUND, b"clipboard image not found");
    };
    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", "image/png")
        .header("Cache-Control", "public, max-age=86400")
        .header("Cross-Origin-Resource-Policy", "cross-origin")
        .body(bytes)
        .unwrap_or_else(|_| plain(StatusCode::NOT_FOUND, b"clipboard image not found"))
}

/// 外部拖拽路径分类元数据（区分目录、可执行工具脚本与普通文件）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DroppedPathItem {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub kind: String,
    pub subtype: Option<String>,
}

/// 解析外部拖入原生路径，准确识别文件夹、工具/脚本与普通文件
#[tauri::command]
pub fn classify_dropped_paths(paths: Vec<String>) -> Vec<DroppedPathItem> {
    paths
        .into_iter()
        .filter_map(|raw| {
            let trimmed = raw.trim().to_string();
            if trimmed.is_empty() {
                return None;
            }
            let path_obj = Path::new(&trimmed);
            let is_dir = path_obj.is_dir();
            let name = path_obj
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| trimmed.clone());
            let ext = path_obj
                .extension()
                .and_then(|e| e.to_str())
                .map(str::to_ascii_lowercase)
                .unwrap_or_default();
            let (kind, subtype) = if is_dir {
                ("folder".to_string(), None)
            } else if matches!(ext.as_str(), "bat" | "cmd" | "ps1" | "sh") {
                ("tool".to_string(), Some("script".to_string()))
            } else if ext == "exe" {
                ("tool".to_string(), Some("exe".to_string()))
            } else {
                ("file".to_string(), None)
            };
            Some(DroppedPathItem {
                path: trimmed,
                name,
                is_dir,
                kind,
                subtype,
            })
        })
        .collect()
}

/// 执行快捷 CLI 命令（异步丢入阻塞线程池，silent=true 时等待输出不再卡死桌面 UI）
#[tauri::command]
pub async fn run_quick_command(
    command: String,
    working_dir: Option<String>,
    silent: bool,
    shell: Option<String>,
) -> Result<QuickCommandResult, String> {
    tokio::task::spawn_blocking(move || {
        shell_ops::run_quick_command(&command, working_dir.as_deref(), silent, shell.as_deref())
    })
    .await
    .map_err(|e| format!("快捷命令执行线程异常: {e}"))?
}

/// 读取已加载插件的入口 HTML 内容供沙箱 iframe srcDoc 使用（内置路径穿越校验）
#[tauri::command]
pub fn read_plugin_entry(
    plugin_id: String,
    entry: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let guard = state
        .plugins
        .lock()
        .map_err(|_| "插件状态锁已损坏".to_string())?;
    read_plugin_entry_from_plugins(&guard, &plugin_id, &entry)
}
