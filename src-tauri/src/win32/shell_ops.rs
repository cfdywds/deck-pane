// Win32 Shell 启动、桌面图标崩溃保护、网页元数据抓取与保险箱剪贴板隔离模块
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use serde::Deserialize;
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// Windows 静默创建进程标志（隐藏控制台黑框）
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Explorer 桌面视图切换桌面图标显示状态的 WM_COMMAND 参数
#[cfg(windows)]
const CMD_TOGGLE_DESKTOP_ICONS: usize = 0x7402;

/// CF_UNICODETEXT 标准剪贴板格式常量
#[cfg(windows)]
const CF_UNICODETEXT_FMT: u32 = 13;

/// 网页元数据抓取最大响应体大小（256 KB）
const MAX_METADATA_BODY_BYTES: usize = 256 * 1024;

/// 网页链接元数据结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UrlMetadata {
    pub url: String,
    pub title: Option<String>,
    pub icon_url: Option<String>,
}

/// 将字符串转换为以 NUL 结尾的 UTF-16 宽字符序列
#[cfg(windows)]
fn to_wide_null(text: &str) -> Vec<u16> {
    let mut wide: Vec<u16> = text.encode_utf16().collect();
    wide.push(0);
    wide
}

/// 写入或清除“桌面图标已被本程序隐藏”的崩溃恢复标记文件
pub fn mark_icons_hidden_flag(flag_file: &Path, hidden: bool) -> std::io::Result<()> {
    if hidden {
        if let Some(parent) = flag_file.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(flag_file, "hidden")?;
    } else if flag_file.exists() {
        fs::remove_file(flag_file)?;
    }
    Ok(())
}

/// 在 Windows 桌面宿主窗口（Progman / WorkerW）中定位 SHELLDLL_DefView 与 SysListView32
#[cfg(windows)]
fn find_desktop_icon_windows() -> Option<(
    windows::Win32::Foundation::HWND,
    windows::Win32::Foundation::HWND,
)> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumWindows, FindWindowExW, FindWindowW};

    let progman_name = to_wide_null("Progman");
    let def_view_name = to_wide_null("SHELLDLL_DefView");
    let listview_name = to_wide_null("SysListView32");

    unsafe {
        if let Ok(progman) = FindWindowW(PCWSTR(progman_name.as_ptr()), PCWSTR::null()) {
            if !progman.0.is_null() {
                if let Ok(def_view) = FindWindowExW(
                    progman,
                    HWND::default(),
                    PCWSTR(def_view_name.as_ptr()),
                    PCWSTR::null(),
                ) {
                    if !def_view.0.is_null() {
                        if let Ok(listview) = FindWindowExW(
                            def_view,
                            HWND::default(),
                            PCWSTR(listview_name.as_ptr()),
                            PCWSTR::null(),
                        ) {
                            if !listview.0.is_null() {
                                return Some((def_view, listview));
                            }
                        }
                    }
                }
            }
        }

        // Win10/11 动态壁纸或切换桌面后，SHELLDLL_DefView 可能位于顶层 WorkerW 下
        struct SearchCtx {
            def_view_name: Vec<u16>,
            listview_name: Vec<u16>,
            found: Option<(HWND, HWND)>,
        }

        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let ctx = &mut *(lparam.0 as *mut SearchCtx);
            if let Ok(def_view) = FindWindowExW(
                hwnd,
                HWND::default(),
                PCWSTR(ctx.def_view_name.as_ptr()),
                PCWSTR::null(),
            ) {
                if !def_view.0.is_null() {
                    if let Ok(listview) = FindWindowExW(
                        def_view,
                        HWND::default(),
                        PCWSTR(ctx.listview_name.as_ptr()),
                        PCWSTR::null(),
                    ) {
                        if !listview.0.is_null() {
                            ctx.found = Some((def_view, listview));
                            return BOOL(0);
                        }
                    }
                }
            }
            BOOL(1)
        }

        let mut ctx = SearchCtx {
            def_view_name,
            listview_name,
            found: None,
        };
        let _ = EnumWindows(Some(enum_proc), LPARAM(&raw mut ctx as isize));
        ctx.found
    }
}

/// 执行系统桌面图标显示或隐藏操作
#[cfg(windows)]
fn apply_desktop_icons_hidden(hidden: bool) -> Result<(), String> {
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        IsWindowVisible, SendMessageTimeoutW, ShowWindow, SEND_MESSAGE_TIMEOUT_FLAGS,
        SMTO_ABORTIFHUNG, SMTO_BLOCK, SW_HIDE, SW_SHOW, WM_COMMAND,
    };

    let (def_view, listview) = find_desktop_icon_windows()
        .ok_or_else(|| "未找到系统桌面图标容器窗口 (SHELLDLL_DefView)".to_string())?;

    unsafe {
        let visible = IsWindowVisible(listview).as_bool();
        if (hidden && visible) || (!hidden && !visible) {
            // 跨进程 SendMessage 会在 explorer 忙或挂起时无限阻塞调用线程，
            // 必须用带超时的版本：目标无响应就立刻放弃，交给调用方决定重试
            let mut result: usize = 0;
            let flags = SEND_MESSAGE_TIMEOUT_FLAGS(SMTO_ABORTIFHUNG.0 | SMTO_BLOCK.0);
            let sent = SendMessageTimeoutW(
                def_view,
                WM_COMMAND,
                WPARAM(CMD_TOGGLE_DESKTOP_ICONS),
                LPARAM(0),
                flags,
                1500,
                Some(&mut result),
            );
            if sent.0 == 0 {
                return Err("系统桌面（explorer）无响应，已跳过桌面图标切换".to_string());
            }
            let still_visible = IsWindowVisible(listview).as_bool();
            if hidden && still_visible {
                let _ = ShowWindow(listview, SW_HIDE);
            } else if !hidden && !still_visible {
                let _ = ShowWindow(listview, SW_SHOW);
            }
        }
    }
    Ok(())
}

/// 非 Windows 平台桌面图标控制占位实现
#[cfg(not(windows))]
fn apply_desktop_icons_hidden(_hidden: bool) -> Result<(), String> {
    Ok(())
}

/// 切换系统桌面图标隐藏/显示状态，并维护崩溃恢复脏标记
pub fn set_desktop_icons_hidden(flag_file: &Path, hidden: bool) -> Result<(), String> {
    if hidden {
        // 先落盘脏标记再隐藏图标，确保异常退出后下次启动能自动还原
        mark_icons_hidden_flag(flag_file, true)
            .map_err(|e| format!("写入图标保护标记失败: {e}"))?;
        if let Err(err) = apply_desktop_icons_hidden(true) {
            let _ = mark_icons_hidden_flag(flag_file, false);
            return Err(err);
        }
        Ok(())
    } else {
        apply_desktop_icons_hidden(false)?;
        mark_icons_hidden_flag(flag_file, false)
            .map_err(|e| format!("清理图标保护标记失败: {e}"))?;
        Ok(())
    }
}

/// 使用可注入恢复回调检查并还原脏标记状态（便于单元测试与启动自愈复用）
pub fn restore_desktop_icons_if_dirty_with<F>(
    flag_file: &Path,
    restore_fn: F,
) -> Result<bool, String>
where
    F: FnOnce() -> Result<(), String>,
{
    if !flag_file.exists() {
        return Ok(false);
    }
    restore_fn()?;
    mark_icons_hidden_flag(flag_file, false).map_err(|e| format!("清理图标保护标记失败: {e}"))?;
    Ok(true)
}

/// 若存在上次未清理的隐藏脏标记，则自动还原系统桌面图标并清除标记
pub fn restore_desktop_icons_if_dirty(flag_file: &Path) -> Result<bool, String> {
    restore_desktop_icons_if_dirty_with(flag_file, || apply_desktop_icons_hidden(false))
}

/// 安全拆分命令行参数字符串（支持双引号、单引号与转义引号，兼容 Windows 尾随反斜杠目录引号）
pub fn split_command_args(input: &str) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut in_double = false;
    let mut in_single = false;
    let mut has_token = false;
    let chars: Vec<char> = input.chars().collect();
    let mut i: usize = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch == '\\' {
            if let Some(&next_ch) = chars.get(i + 1) {
                if next_ch == '"' && !in_single {
                    let after_quote = chars.get(i + 2).copied();
                    let is_closing_windows_path =
                        in_double && after_quote.map(char::is_whitespace).unwrap_or(true);
                    if !is_closing_windows_path {
                        current.push('"');
                        i += 2;
                        has_token = true;
                        continue;
                    }
                }
                if next_ch == '\'' && in_single {
                    let after_quote = chars.get(i + 2).copied();
                    let is_closing = after_quote.map(char::is_whitespace).unwrap_or(true);
                    if !is_closing {
                        current.push('\'');
                        i += 2;
                        has_token = true;
                        continue;
                    }
                }
            }
            current.push(ch);
            has_token = true;
            i += 1;
            continue;
        }

        if ch == '"' && !in_single {
            in_double = !in_double;
            has_token = true;
            i += 1;
            continue;
        }

        if ch == '\'' && !in_double {
            in_single = !in_single;
            has_token = true;
            i += 1;
            continue;
        }

        if ch.is_whitespace() && !in_double && !in_single {
            if has_token {
                args.push(std::mem::take(&mut current));
                has_token = false;
            }
            i += 1;
            continue;
        }

        current.push(ch);
        has_token = true;
        i += 1;
    }

    if in_double || in_single {
        return Err("命令行参数存在未闭合的引号".to_string());
    }

    if has_token {
        args.push(current);
    }

    Ok(args)
}

/// 判断目标路径是否应交由 Windows ShellExecuteW("open") 启动（如 .lnk、.url 及文档文件）
pub fn should_use_shell_open(path: &str, args: Option<&str>, silent: bool) -> bool {
    let has_args = args.map(|value| !value.trim().is_empty()).unwrap_or(false);
    if silent || has_args {
        return false;
    }

    let trimmed = path.trim();
    if trimmed.is_empty() {
        return false;
    }

    let ext = Path::new(trimmed)
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if ext.is_empty() {
        return false;
    }

    !matches!(ext.as_str(), "exe" | "bat" | "cmd" | "com" | "ps1")
}

/// 通过 Windows ShellExecuteW("open") 打开快捷方式、网址捷径或文档文件
#[cfg(windows)]
fn shell_open_target(path: &str, working_dir: Option<&str>) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let operation = to_wide_null("open");
    let file = to_wide_null(path);
    let dir_wide = working_dir
        .map(str::trim)
        .filter(|dir| !dir.is_empty())
        .map(to_wide_null);
    let dir_ptr = dir_wide
        .as_ref()
        .map_or(PCWSTR::null(), |dir| PCWSTR(dir.as_ptr()));

    let result = unsafe {
        ShellExecuteW(
            HWND::default(),
            PCWSTR(operation.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR::null(),
            dir_ptr,
            SW_SHOWNORMAL,
        )
    };
    let code = result.0 as isize;
    if code <= 32 {
        return Err(format!("Shell 启动失败 (code={code})"));
    }
    Ok(())
}

/// 使用系统默认浏览器打开外部 http/https 链接（严格限制协议，杜绝任意命令执行）
pub fn open_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    let lowered = trimmed.to_ascii_lowercase();
    if !(lowered.starts_with("http://") || lowered.starts_with("https://")) {
        return Err("仅允许打开 http/https 链接".to_string());
    }
    if trimmed
        .chars()
        .any(|ch| ch.is_control() || ch == '"' || ch == '\'' || ch == '\r' || ch == '\n')
    {
        return Err("链接包含非法字符，已拒绝打开".to_string());
    }

    #[cfg(windows)]
    {
        shell_open_target(trimmed, None)
    }

    #[cfg(not(windows))]
    {
        Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map(|_| ())
            .map_err(|err| format!("打开系统浏览器失败: {err}"))
    }
}

/// 启动自研工具或脚本（支持工作目录、带引号参数、PowerShell 脚本及快捷方式/文档 Shell 打开）
pub fn launch_program(
    path: &str,
    args: Option<&str>,
    working_dir: Option<&str>,
    silent: bool,
) -> Result<(), String> {
    let trimmed_path = path.trim();
    if trimmed_path.is_empty() {
        return Err("启动路径不能为空".to_string());
    }

    #[cfg(windows)]
    if should_use_shell_open(trimmed_path, args, silent) {
        return shell_open_target(trimmed_path, working_dir);
    }

    let ext = Path::new(trimmed_path)
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();

    #[cfg(windows)]
    let mut cmd = if ext == "ps1" {
        let mut ps_cmd = Command::new("powershell.exe");
        ps_cmd.args(["-ExecutionPolicy", "Bypass", "-File", trimmed_path]);
        ps_cmd
    } else {
        Command::new(trimmed_path)
    };

    #[cfg(not(windows))]
    let mut cmd = {
        let _ = ext;
        Command::new(trimmed_path)
    };

    if let Some(arg_str) = args {
        let trimmed_args = arg_str.trim();
        if !trimmed_args.is_empty() {
            let parts = split_command_args(trimmed_args)?;
            cmd.args(parts);
        }
    }

    if let Some(dir) = working_dir {
        let trimmed_dir = dir.trim();
        if !trimmed_dir.is_empty() {
            cmd.current_dir(trimmed_dir);
        }
    }

    #[cfg(windows)]
    if silent {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = silent;

    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("启动失败: {e}"))
}

/// 打开指定文件/目录的所在资源管理器位置，或在该目录启动终端
pub fn open_folder_or_terminal(path: &str, open_terminal: bool) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("目标路径不能为空".to_string());
    }

    let target = Path::new(trimmed);
    if !target.exists() {
        return Err(format!("目标路径不存在: {trimmed}"));
    }

    #[cfg(windows)]
    {
        if open_terminal {
            let dir = if target.is_file() {
                target.parent().unwrap_or(target)
            } else {
                target
            };
            let wt_res = Command::new("wt.exe").arg("-d").arg(dir).spawn();
            match wt_res {
                Ok(_) => return Ok(()),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    Command::new("cmd.exe")
                        .arg("/K")
                        .current_dir(dir)
                        .spawn()
                        .map(|_| ())
                        .map_err(|e| format!("打开终端失败: {e}"))?;
                    return Ok(());
                }
                Err(err) => return Err(format!("打开终端失败: {err}")),
            }
        }

        if target.is_file() {
            Command::new("explorer.exe")
                .arg(format!("/select,{}", target.display()))
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("打开资源管理器失败: {e}"))
        } else {
            Command::new("explorer.exe")
                .arg(target)
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("打开目录失败: {e}"))
        }
    }

    #[cfg(not(windows))]
    {
        let _ = open_terminal;
        Err("当前操作仅支持 Windows 平台".to_string())
    }
}

/// 校验 URL 必须为合法的 http:// 或 https:// 协议地址
pub fn validate_http_url(url: &str) -> Result<reqwest::Url, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("URL 不能为空".to_string());
    }

    let parsed = reqwest::Url::parse(trimmed).map_err(|e| format!("URL 格式非法: {e}"))?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("仅支持 http:// 或 https:// 协议 URL".to_string());
    }

    match parsed.host_str() {
        Some(host) if !host.is_empty() => Ok(parsed),
        _ => Err("URL 缺少有效主机名".to_string()),
    }
}

/// 解码常见 HTML 字符实体并折叠多余空白
fn decode_basic_html_entities(text: &str) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .trim()
        .to_string()
}

/// 从 HTML 文本中提取 `<title>` 标题内容（严格匹配 `<title>` 或 `<title ...>`，忽略 `<titlebar>` 等前缀标签）
pub fn extract_html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let lower_bytes = lower.as_bytes();
    let mut search_from: usize = 0;

    while let Some(rel) = lower[search_from..].find("<title") {
        let tag_idx = search_from + rel;
        let next_idx = tag_idx + "<title".len();
        let next_byte = lower_bytes.get(next_idx).copied();
        let is_title_tag = matches!(
            next_byte,
            Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\r') | Some(b'\n')
        );

        if !is_title_tag {
            search_from = next_idx;
            continue;
        }

        let after_tag = &lower[next_idx..];
        let gt_rel = after_tag.find('>')?;
        let content_start = next_idx + gt_rel + 1;
        let close_rel = lower[content_start..].find("</title>")?;
        let content_end = content_start + close_rel;

        if !html.is_char_boundary(content_start) || !html.is_char_boundary(content_end) {
            return None;
        }

        let cleaned = decode_basic_html_entities(&html[content_start..content_end]);
        return if cleaned.is_empty() {
            None
        } else {
            Some(cleaned)
        };
    }

    None
}

/// 抓取网页标题与 Favicon 元数据（内置安全协议校验、HTTP 状态校验与 5 秒超时限制）
pub async fn fetch_url_metadata(url: &str) -> Result<UrlMetadata, String> {
    let parsed = validate_http_url(url)?;
    let normalized_url = parsed.to_string();
    let host = parsed.host_str().unwrap_or_default();
    let icon_url = match parsed.port() {
        Some(port) => Some(format!("{}://{host}:{port}/favicon.ico", parsed.scheme())),
        None => Some(format!("{}://{host}/favicon.ico", parsed.scheme())),
    };

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .user_agent("Deck Pane/0.1")
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;

    let mut response = client
        .get(parsed)
        .send()
        .await
        .map_err(|e| format!("请求网页失败: {e}"))?;

    if !response.status().is_success() {
        return Err(format!("网页请求返回错误状态码: {}", response.status()));
    }

    let mut body_bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("读取网页内容失败: {e}"))?
    {
        let remaining = MAX_METADATA_BODY_BYTES.saturating_sub(body_bytes.len());
        if remaining == 0 {
            break;
        }
        let take = chunk.len().min(remaining);
        body_bytes.extend_from_slice(&chunk[..take]);
        if body_bytes.len() >= MAX_METADATA_BODY_BYTES {
            break;
        }
    }

    let html = String::from_utf8_lossy(&body_bytes);
    let title = extract_html_title(&html);

    Ok(UrlMetadata {
        url: normalized_url,
        title,
        icon_url,
    })
}

/// 分配可移动全局内存并写入字节内容（供 SetClipboardData 接管所有权）
#[cfg(windows)]
unsafe fn alloc_hglobal_bytes(bytes: &[u8]) -> Result<windows::Win32::Foundation::HANDLE, String> {
    use windows::Win32::Foundation::{GlobalFree, HANDLE};
    use windows::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
    };

    let hmem = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, bytes.len())
        .map_err(|e| format!("GlobalAlloc 分配剪贴板内存失败: {e}"))?;

    let ptr = GlobalLock(hmem);
    if ptr.is_null() {
        let _ = GlobalFree(hmem);
        return Err("GlobalLock 锁定剪贴板内存失败".to_string());
    }

    std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr.cast::<u8>(), bytes.len());
    let _ = GlobalUnlock(hmem);
    Ok(HANDLE(hmem.0))
}

/// 进程级 Win32 剪贴板互斥锁：Windows 下同进程多线程并发调用 OpenClipboard(NULL) 会同时成功，
/// 若缺乏进程内互斥会导致 GetClipboardData 返回的临时 HGLOBAL 被另一线程的 CloseClipboard 提前释放，触发 STATUS_HEAP_CORRUPTION (0xc0000374)
#[cfg(windows)]
static CLIPBOARD_PROCESS_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 获取进程级 Win32 剪贴板互斥锁，串行化全进程所有 OpenClipboard~CloseClipboard 临界区
#[cfg(windows)]
pub(crate) fn lock_process_clipboard() -> std::sync::MutexGuard<'static, ()> {
    CLIPBOARD_PROCESS_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 持有进程级剪贴板互斥锁并自动调用 CloseClipboard 的 RAII 会话守卫
#[cfg(windows)]
struct ClipboardSession {
    _lock: std::sync::MutexGuard<'static, ()>,
}

#[cfg(windows)]
impl ClipboardSession {
    /// 先获取进程级锁再带重试打开系统剪贴板，离开作用域时先 CloseClipboard 再释放进程锁
    unsafe fn open_with_retry() -> Result<Self, String> {
        let lock = lock_process_clipboard();
        open_clipboard_with_retry()?;
        Ok(Self { _lock: lock })
    }
}

#[cfg(windows)]
impl Drop for ClipboardSession {
    fn drop(&mut self) {
        use windows::Win32::System::DataExchange::CloseClipboard;
        unsafe {
            let _ = CloseClipboard();
        }
    }
}

/// 打开系统剪贴板（短暂重试以应对其他进程瞬时占用；调用前须已持有 CLIPBOARD_PROCESS_LOCK）
#[cfg(windows)]
unsafe fn open_clipboard_with_retry() -> Result<(), String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::DataExchange::OpenClipboard;

    for attempt in 0..5 {
        if OpenClipboard(HWND::default()).is_ok() {
            return Ok(());
        }
        if attempt < 4 {
            std::thread::sleep(Duration::from_millis(12));
        }
    }
    Err("无法打开系统剪贴板".to_string())
}

/// 向 Windows 剪贴板写入敏感明文并附加防监听、禁入历史记录标记，返回当前剪贴板序列号
#[cfg(windows)]
fn write_isolated_secret_to_clipboard(secret: &str) -> Result<u32, String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{GlobalFree, HGLOBAL};
    use windows::Win32::System::DataExchange::{
        EmptyClipboard, GetClipboardSequenceNumber, RegisterClipboardFormatW, SetClipboardData,
    };

    let wide = to_wide_null(secret);
    let text_bytes =
        unsafe { std::slice::from_raw_parts(wide.as_ptr().cast::<u8>(), wide.len() * 2) };

    let exclude_fmt_name = to_wide_null("ExcludeClipboardContentFromMonitorProcessing");
    let history_fmt_name = to_wide_null("CanIncludeInClipboardHistory");

    unsafe {
        let exclude_fmt = RegisterClipboardFormatW(PCWSTR(exclude_fmt_name.as_ptr()));
        let history_fmt = RegisterClipboardFormatW(PCWSTR(history_fmt_name.as_ptr()));
        if exclude_fmt == 0 || history_fmt == 0 {
            return Err("注册 Windows 剪贴板隔离格式失败".to_string());
        }

        let seq = {
            let _session = ClipboardSession::open_with_retry()?;
            EmptyClipboard().map_err(|e| format!("清空剪贴板失败: {e}"))?;

            let text_handle = alloc_hglobal_bytes(text_bytes)?;
            if let Err(err) = SetClipboardData(CF_UNICODETEXT_FMT, text_handle) {
                let _ = GlobalFree(HGLOBAL(text_handle.0));
                return Err(format!("写入 CF_UNICODETEXT 失败: {err}"));
            }

            let exclude_dword: u32 = 1;
            let exclude_handle = alloc_hglobal_bytes(&exclude_dword.to_ne_bytes())?;
            if let Err(err) = SetClipboardData(exclude_fmt, exclude_handle) {
                let _ = GlobalFree(HGLOBAL(exclude_handle.0));
                return Err(format!(
                    "写入 ExcludeClipboardContentFromMonitorProcessing 失败: {err}"
                ));
            }

            let history_disabled: u32 = 0;
            let history_handle = alloc_hglobal_bytes(&history_disabled.to_ne_bytes())?;
            if let Err(err) = SetClipboardData(history_fmt, history_handle) {
                let _ = GlobalFree(HGLOBAL(history_handle.0));
                return Err(format!("写入 CanIncludeInClipboardHistory 失败: {err}"));
            }

            GetClipboardSequenceNumber()
        };
        Ok(seq)
    }
}

/// 若系统剪贴板序列号仍等于预期值，则安全清空剪贴板
#[cfg(windows)]
fn clear_clipboard_if_sequence_matches(expected_seq: u32) {
    use windows::Win32::System::DataExchange::{EmptyClipboard, GetClipboardSequenceNumber};

    if expected_seq == 0 {
        return;
    }

    unsafe {
        if GetClipboardSequenceNumber() != expected_seq {
            return;
        }
        let Ok(_session) = ClipboardSession::open_with_retry() else {
            return;
        };
        if GetClipboardSequenceNumber() == expected_seq {
            let _ = EmptyClipboard();
        }
    }
}

/// 将敏感凭据写入隔离剪贴板，并在指定秒数后仅当剪贴板序列号未变化时自动清空
pub fn copy_secret_with_auto_clear(secret: String, clear_after_secs: u64) -> Result<(), String> {
    #[cfg(windows)]
    {
        let seq = write_isolated_secret_to_clipboard(&secret)?;
        drop(secret);

        if clear_after_secs > 0 {
            std::thread::Builder::new()
                .name("deck-pane-vault-clipboard-clear".to_string())
                .spawn(move || {
                    std::thread::sleep(Duration::from_secs(clear_after_secs));
                    clear_clipboard_if_sequence_matches(seq);
                })
                .map_err(|e| format!("启动剪贴板定时清理线程失败: {e}"))?;
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = secret;
        let _ = clear_after_secs;
        Err("剪贴板隔离写入仅支持 Windows 平台".to_string())
    }
}

/// 自启动注册表值名（与产品名一致）
const AUTOSTART_VALUE_NAME: &str = "Deck Pane";
/// 改名前的自启动注册表值名
const LEGACY_AUTOSTART_VALUE_NAME: &str = "Tool-Dock";

/// 删除 Run 键下指定值（不存在视为成功）
#[cfg(windows)]
fn delete_run_value(name: &str) -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE,
    };

    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let value_name = to_wide_null(name);
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        )
        .is_err()
        {
            return false;
        }
        let status = RegDeleteValueW(hkey, PCWSTR(value_name.as_ptr()));
        let _ = RegCloseKey(hkey);
        status.is_ok() || status == ERROR_FILE_NOT_FOUND
    }
}

/// 改名前的自启动注册表值是否仍存在（启动时据此迁移）
#[cfg(windows)]
pub fn is_legacy_autostart_enabled() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
    };

    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let value_name = to_wide_null(LEGACY_AUTOSTART_VALUE_NAME);
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return false;
        }
        let status = RegQueryValueExW(hkey, PCWSTR(value_name.as_ptr()), None, None, None, None);
        let _ = RegCloseKey(hkey);
        status.is_ok()
    }
}

#[cfg(not(windows))]
pub fn is_legacy_autostart_enabled() -> bool {
    false
}
/// 设置当前用户的 Windows 开机自启注册表项
#[cfg(windows)]
pub fn set_autostart_enabled(enabled: bool) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_SET_VALUE, REG_SZ,
    };

    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let value_name = to_wide_null(AUTOSTART_VALUE_NAME);

    unsafe {
        let mut hkey = HKEY::default();
        let status = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        );
        if status.is_err() {
            return Err(format!("打开自启动注册表项失败: {status:?}"));
        }

        let result = if enabled {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let exe_quoted = format!("\"{}\"", exe.display());
            let data = to_wide_null(&exe_quoted);
            let byte_len = (data.len() * 2) as u32;
            let bytes = std::slice::from_raw_parts(data.as_ptr().cast::<u8>(), byte_len as usize);
            let set_status =
                RegSetValueExW(hkey, PCWSTR(value_name.as_ptr()), 0, REG_SZ, Some(bytes));
            if set_status.is_err() {
                Err(format!("写入自启动注册表项失败: {set_status:?}"))
            } else {
                // 改名后清掉旧产品名对应的自启项，避免注册表残留
                let _ = delete_run_value(LEGACY_AUTOSTART_VALUE_NAME);
                Ok(())
            }
        } else {
            let del_status = RegDeleteValueW(hkey, PCWSTR(value_name.as_ptr()));
            if del_status.is_ok() || del_status == ERROR_FILE_NOT_FOUND {
                Ok(())
            } else {
                Err(format!("移除自启动注册表项失败: {del_status:?}"))
            }
        };

        let _ = RegCloseKey(hkey);
        result
    }
}

/// 非 Windows 平台开机自启占位实现
#[cfg(not(windows))]
pub fn set_autostart_enabled(_enabled: bool) -> Result<(), String> {
    Ok(())
}

/// 查询当前用户是否已配置 Deck Pane 开机自启
#[cfg(windows)]
pub fn is_autostart_enabled() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
    };

    let subkey = to_wide_null(r"Software\Microsoft\Windows\CurrentVersion\Run");
    let value_name = to_wide_null(AUTOSTART_VALUE_NAME);

    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return false;
        }
        let exists =
            RegQueryValueExW(hkey, PCWSTR(value_name.as_ptr()), None, None, None, None).is_ok();
        let _ = RegCloseKey(hkey);
        exists
    }
}

/// 非 Windows 平台开机自启查询占位实现
#[cfg(not(windows))]
pub fn is_autostart_enabled() -> bool {
    false
}

/// 桌面快捷方式与项目元数据（供桌面整理与分类插件使用）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopShortcut {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub scope: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_data_url: Option<String>,
}

/// 计算标准 IEEE PNG CRC-32 校验码
fn png_crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// 追加一个标准 PNG 数据块（长度 + 4 字节类型 + 载荷 + CRC32）
fn push_png_chunk(out: &mut Vec<u8>, chunk_type: [u8; 4], payload: &[u8]) {
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(&chunk_type);
    out.extend_from_slice(payload);
    let mut crc_buf = Vec::with_capacity(4 + payload.len());
    crc_buf.extend_from_slice(&chunk_type);
    crc_buf.extend_from_slice(payload);
    out.extend_from_slice(&png_crc32(&crc_buf).to_be_bytes());
}

/// 将 RGBA 像素缓冲区编码为标准无压缩 PNG 字节流（零第三方图像编码依赖）
pub fn encode_rgba_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let expected_len = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if width == 0 || height == 0 || rgba.len() != expected_len {
        return Vec::new();
    }

    let stride = (width as usize) * 4;
    let mut scanlines = Vec::with_capacity((height as usize) * (stride + 1));
    for row in 0..(height as usize) {
        scanlines.push(0u8);
        let start = row * stride;
        scanlines.extend_from_slice(&rgba[start..start + stride]);
    }

    let mut zlib = Vec::with_capacity(scanlines.len() + 64);
    zlib.push(0x78);
    zlib.push(0x01);

    let mut offset = 0usize;
    while offset < scanlines.len() {
        let remaining = scanlines.len() - offset;
        let block_len = remaining.min(65_535);
        let is_final = if offset + block_len >= scanlines.len() {
            1u8
        } else {
            0u8
        };
        zlib.push(is_final);
        let len_u16 = block_len as u16;
        zlib.extend_from_slice(&len_u16.to_le_bytes());
        zlib.extend_from_slice(&(!len_u16).to_le_bytes());
        zlib.extend_from_slice(&scanlines[offset..offset + block_len]);
        offset += block_len;
    }

    let mut s1: u32 = 1;
    let mut s2: u32 = 0;
    for &byte in &scanlines {
        s1 = (s1 + u32::from(byte)) % 65_521;
        s2 = (s2 + s1) % 65_521;
    }
    let adler32 = (s2 << 16) | s1;
    zlib.extend_from_slice(&adler32.to_be_bytes());

    let mut png = Vec::with_capacity(64 + zlib.len());
    png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.push(8);
    ihdr.push(6);
    ihdr.push(0);
    ihdr.push(0);
    ihdr.push(0);
    push_png_chunk(&mut png, *b"IHDR", &ihdr);
    push_png_chunk(&mut png, *b"IDAT", &zlib);
    push_png_chunk(&mut png, *b"IEND", &[]);
    png
}

/// 进程内桌面图标 DataURL 缓存上限（防止极端目录扫描无限膨胀）
#[cfg(windows)]
const MAX_ICON_CACHE_ENTRIES: usize = 512;

/// 按路径键值缓存已提取图标 DataURL，减少重复 GDI/PNG 编解码与内存分配
#[cfg(windows)]
fn icon_data_url_cache(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, Option<String>>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, Option<String>>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// 从 Windows 文件/快捷方式/文件夹提取与桌面一致的真实原生图标（PNG Data URL，带轻量缓存）
#[cfg(windows)]
pub fn extract_path_icon_data_url(path: &Path) -> Option<String> {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;
    use std::ffi::c_void;
    use windows::core::PCWSTR;
    use windows::Win32::Graphics::Gdi::{
        DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
    };
    use windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES;
    use windows::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, ICONINFO};

    let cache_key = path.to_string_lossy().to_ascii_lowercase();
    if let Ok(guard) = icon_data_url_cache().lock() {
        if let Some(cached) = guard.get(&cache_key) {
            return cached.clone();
        }
    }

    let wide = to_wide_null(&path.to_string_lossy());
    let mut shfi = SHFILEINFOW::default();
    let ok = unsafe {
        SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut shfi),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if ok == 0 || shfi.hIcon.is_invalid() {
        return None;
    }

    let hicon = shfi.hIcon;
    let result = unsafe {
        let mut icon_info = ICONINFO::default();
        if GetIconInfo(hicon, &mut icon_info).is_err() {
            let _ = DestroyIcon(hicon);
            return None;
        }

        let target_bmp: HBITMAP = if !icon_info.hbmColor.is_invalid() {
            icon_info.hbmColor
        } else {
            icon_info.hbmMask
        };
        if target_bmp.is_invalid() {
            if !icon_info.hbmColor.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(icon_info.hbmColor.0));
            }
            if !icon_info.hbmMask.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(icon_info.hbmMask.0));
            }
            let _ = DestroyIcon(hicon);
            return None;
        }

        let mut bmp = BITMAP::default();
        let got_obj = GetObjectW(
            HGDIOBJ(target_bmp.0),
            std::mem::size_of::<BITMAP>() as i32,
            Some((&raw mut bmp).cast::<c_void>()),
        );
        let w = bmp.bmWidth.clamp(1, 64);
        let raw_h = if icon_info.hbmColor.is_invalid() {
            (bmp.bmHeight / 2).max(1)
        } else {
            bmp.bmHeight
        };
        let h = raw_h.clamp(1, 64);

        let mut extracted: Option<String> = None;
        if got_obj > 0 && w > 0 && h > 0 {
            let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };

            let hdc = GetDC(None);
            let lines = GetDIBits(
                hdc,
                target_bmp,
                0,
                h as u32,
                Some(pixels.as_mut_ptr().cast::<c_void>()),
                &mut bmi,
                DIB_RGB_COLORS,
            );
            if lines > 0 {
                let (pixel_chunks, _) = pixels.as_chunks_mut::<4>();
                let has_alpha = pixel_chunks.iter().any(|px| px[3] != 0);
                if !has_alpha && !icon_info.hbmMask.is_invalid() {
                    let mut mask_pixels = vec![0u8; pixel_chunks.len() * 4];
                    let mask_lines = GetDIBits(
                        hdc,
                        icon_info.hbmMask,
                        0,
                        h as u32,
                        Some(mask_pixels.as_mut_ptr().cast::<c_void>()),
                        &mut bmi,
                        DIB_RGB_COLORS,
                    );
                    if mask_lines > 0 {
                        let (mask_chunks, _) = mask_pixels.as_chunks::<4>();
                        for (px, mk) in pixel_chunks.iter_mut().zip(mask_chunks.iter()) {
                            px[3] = if mk[0] == 0 { 255 } else { 0 };
                        }
                    } else {
                        for px in pixel_chunks.iter_mut() {
                            px[3] = 255;
                        }
                    }
                }
                for px in pixel_chunks.iter_mut() {
                    px.swap(0, 2);
                }
                let png = encode_rgba_png(w as u32, h as u32, &pixels);
                if !png.is_empty() {
                    extracted = Some(format!("data:image/png;base64,{}", STANDARD.encode(&png)));
                }
            }
            if !hdc.is_invalid() {
                let _ = ReleaseDC(None, hdc);
            }
        }

        if !icon_info.hbmColor.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(icon_info.hbmColor.0));
        }
        if !icon_info.hbmMask.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(icon_info.hbmMask.0));
        }
        let _ = DestroyIcon(hicon);
        extracted
    };
    if let Ok(mut guard) = icon_data_url_cache().lock() {
        if guard.len() >= MAX_ICON_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(cache_key, result.clone());
    }
    result
}

/// 非 Windows 平台图标提取占位实现
#[cfg(not(windows))]
pub fn extract_path_icon_data_url(_path: &Path) -> Option<String> {
    None
}

/// 扫描给定用户桌面与公共桌面目录的只读快捷方式及文件元数据
pub fn scan_desktop_shortcuts_in_dirs(
    user_desktop: Option<&Path>,
    public_desktop: Option<&Path>,
) -> Vec<DesktopShortcut> {
    let mut results = Vec::new();
    let mut seen_paths = HashSet::new();

    let sources = [(user_desktop, "user"), (public_desktop, "public")];
    for (dir_opt, scope) in sources {
        let Some(dir) = dir_opt else {
            continue;
        };
        if !dir.exists() || !dir.is_dir() {
            continue;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };

        for entry in entries.flatten() {
            let path = entry.path();
            let file_name = entry.file_name().to_string_lossy().into_owned();
            let lower_name = file_name.to_ascii_lowercase();
            if lower_name == "desktop.ini" || lower_name == "thumbs.db" || lower_name == ".ds_store"
            {
                continue;
            }

            let full_path = path.to_string_lossy().into_owned();
            let dedup_key = full_path.to_ascii_lowercase();
            if !seen_paths.insert(dedup_key) {
                continue;
            }

            let is_dir = path.is_dir();
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(str::to_ascii_lowercase)
                .unwrap_or_default();

            let kind = if is_dir {
                "folder"
            } else if matches!(ext.as_str(), "lnk" | "exe" | "bat" | "cmd" | "ps1") {
                "app"
            } else if ext == "url" {
                "url"
            } else {
                "file"
            };

            let display_name = if !is_dir && matches!(ext.as_str(), "lnk" | "url") {
                path.file_stem()
                    .map(|s| s.to_string_lossy().into_owned())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(file_name)
            } else {
                file_name
            };

            let icon_data_url = extract_path_icon_data_url(&path);

            results.push(DesktopShortcut {
                name: display_name,
                path: full_path,
                kind: kind.to_string(),
                scope: scope.to_string(),
                icon_data_url,
            });
        }
    }

    results.sort_by(|a, b| {
        a.kind
            .cmp(&b.kind)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    results
}

/// 扫描当前 Windows 用户桌面（USERPROFILE\Desktop）与公共桌面（PUBLIC\Desktop）
pub fn list_desktop_shortcuts() -> Vec<DesktopShortcut> {
    let user_desktop = std::env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join("Desktop"));
    let public_desktop = std::env::var_os("PUBLIC").map(|p| PathBuf::from(p).join("Desktop"));
    scan_desktop_shortcuts_in_dirs(user_desktop.as_deref(), public_desktop.as_deref())
}

/// 快捷命令执行结果（静默模式保留末尾 20 行输出）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickCommandResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub launched_in_terminal: bool,
}

/// 截取文本末尾最多 `max_lines` 行，避免长日志撑爆插件卡片内存
pub fn truncate_last_lines(text: &str, max_lines: usize) -> String {
    if max_lines == 0 {
        return String::new();
    }
    let normalized = text.replace("\r\n", "\n");
    let trimmed_end = normalized.trim_end_matches('\n');
    if trimmed_end.is_empty() {
        return String::new();
    }
    let lines: Vec<&str> = trimmed_end.split('\n').collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join("\n")
}

/// 快捷命令使用的 Shell（由前端选择，默认 PowerShell）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuickCommandShell {
    PowerShell,
    Pwsh,
    Cmd,
}

impl QuickCommandShell {
    /// 解析前端传入的 shell 标识，未知值统一回落到 Windows PowerShell
    pub fn parse(raw: Option<&str>) -> Self {
        match raw
            .map(|value| value.trim().to_ascii_lowercase())
            .as_deref()
        {
            Some("cmd") => Self::Cmd,
            Some("pwsh") => Self::Pwsh,
            _ => Self::PowerShell,
        }
    }

    fn program(self) -> &'static str {
        match self {
            Self::PowerShell => "powershell.exe",
            Self::Pwsh => "pwsh.exe",
            Self::Cmd => "cmd.exe",
        }
    }

    /// 交互终端下 -NoExit 的参数序列
    ///
    /// PowerShell 一律走 `-EncodedCommand`：wt 把 `;` 当作命令分隔符，
    /// 直接把含分号的脚本塞进命令行会被拆成多条命令（表现为 0x80070002）。
    fn interactive_args(self, command: &str) -> Vec<String> {
        match self {
            Self::Cmd => vec!["/K".to_string(), command.to_string()],
            Self::Pwsh => vec![
                "-NoProfile".to_string(),
                "-NoExit".to_string(),
                "-EncodedCommand".to_string(),
                encode_powershell_command(command),
            ],
            Self::PowerShell => vec![
                "-NoProfile".to_string(),
                "-NoExit".to_string(),
                "-ExecutionPolicy".to_string(),
                "Bypass".to_string(),
                "-EncodedCommand".to_string(),
                encode_powershell_command(command),
            ],
        }
    }
}

/// 把脚本文本编码成 PowerShell `-EncodedCommand` 需要的 UTF-16LE Base64
fn encode_powershell_command(script: &str) -> String {
    let utf16_bytes: Vec<u8> = script
        .encode_utf16()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    BASE64_STANDARD.encode(utf16_bytes)
}

/// 静默执行时按 shell 组装命令行（Windows 下无黑框）
#[cfg(windows)]
fn build_silent_command(
    shell: QuickCommandShell,
    command: &str,
    working_dir: Option<&str>,
) -> Command {
    let mut cmd = Command::new(shell.program());
    match shell {
        QuickCommandShell::Cmd => {
            cmd.args(["/C", command]);
        }
        QuickCommandShell::Pwsh => {
            let encoded = encode_powershell_command(command);
            cmd.args(["-NoProfile", "-EncodedCommand", encoded.as_str()]);
        }
        QuickCommandShell::PowerShell => {
            let encoded = encode_powershell_command(command);
            cmd.args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-EncodedCommand",
                encoded.as_str(),
            ]);
        }
    }
    cmd.creation_flags(CREATE_NO_WINDOW);
    if let Some(dir) = working_dir {
        cmd.current_dir(dir);
    }
    cmd
}

/// 执行快捷 CLI 命令：silent=true 时无黑框静默执行并截取末尾 20 行；silent=false 时打开终端交互运行
pub fn run_quick_command(
    command: &str,
    working_dir: Option<&str>,
    silent: bool,
    shell: Option<&str>,
) -> Result<QuickCommandResult, String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("命令不能为空".to_string());
    }

    let shell = QuickCommandShell::parse(shell);
    let dir_opt = working_dir.map(str::trim).filter(|s| !s.is_empty());

    if silent {
        #[cfg(windows)]
        let output = match build_silent_command(shell, trimmed, dir_opt).output() {
            Ok(output) => output,
            // pwsh 未安装时静默回退到 Windows PowerShell
            Err(err)
                if shell == QuickCommandShell::Pwsh
                    && err.kind() == std::io::ErrorKind::NotFound =>
            {
                build_silent_command(QuickCommandShell::PowerShell, trimmed, dir_opt)
                    .output()
                    .map_err(|fallback| format!("命令执行失败: {fallback}"))?
            }
            Err(err) => return Err(format!("命令执行失败: {err}")),
        };
        #[cfg(not(windows))]
        let output = {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", trimmed]);
            if let Some(dir) = dir_opt {
                cmd.current_dir(dir);
            }
            cmd.output().map_err(|e| format!("命令执行失败: {e}"))?
        };

        let stdout = truncate_last_lines(&String::from_utf8_lossy(&output.stdout), 20);
        let stderr = truncate_last_lines(&String::from_utf8_lossy(&output.stderr), 20);
        return Ok(QuickCommandResult {
            exit_code: output.status.code().unwrap_or(-1),
            stdout,
            stderr,
            launched_in_terminal: false,
        });
    }

    #[cfg(windows)]
    {
        // cmd 的 /K 参数可能带分号，而 wt 把分号当命令分隔符，故 cmd 直接拉起
        if shell == QuickCommandShell::Cmd {
            let mut direct = Command::new("cmd.exe");
            direct.args(["/K", trimmed]);
            if let Some(dir) = dir_opt {
                direct.current_dir(dir);
            }
            direct
                .spawn()
                .map_err(|e| format!("在终端中启动命令失败: {e}"))?;
            return Ok(QuickCommandResult {
                exit_code: 0,
                stdout: String::new(),
                stderr: String::new(),
                launched_in_terminal: true,
            });
        }

        let mut wt_cmd = Command::new("wt.exe");
        if let Some(dir) = dir_opt {
            wt_cmd.arg("-d").arg(dir);
        }
        wt_cmd
            .arg(shell.program())
            .args(shell.interactive_args(trimmed));
        match wt_cmd.spawn() {
            Ok(_) => Ok(QuickCommandResult {
                exit_code: 0,
                stdout: String::new(),
                stderr: String::new(),
                launched_in_terminal: true,
            }),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                // 无 Windows Terminal 时直接启动所选 shell，pwsh 缺失则回落 powershell
                let fallback_shell = if shell == QuickCommandShell::Pwsh {
                    QuickCommandShell::PowerShell
                } else {
                    shell
                };
                let mut fallback = Command::new(fallback_shell.program());
                fallback.args(fallback_shell.interactive_args(trimmed));
                if let Some(dir) = dir_opt {
                    fallback.current_dir(dir);
                }
                fallback
                    .spawn()
                    .map_err(|e| format!("在终端中启动命令失败: {e}"))?;
                Ok(QuickCommandResult {
                    exit_code: 0,
                    stdout: String::new(),
                    stderr: String::new(),
                    launched_in_terminal: true,
                })
            }
            Err(err) => Err(format!("在终端中启动命令失败: {err}")),
        }
    }

    #[cfg(not(windows))]
    {
        Err("交互终端模式仅支持 Windows 平台".to_string())
    }
}

/// 在已打开剪贴板的前提下，检测 CanIncludeInClipboardHistory 是否显式设为 0
#[cfg(windows)]
unsafe fn is_clipboard_history_disabled_while_open(history_fmt: u32) -> bool {
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::DataExchange::{GetClipboardData, IsClipboardFormatAvailable};
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

    if history_fmt == 0 || IsClipboardFormatAvailable(history_fmt).is_err() {
        return false;
    }

    let Ok(hist_handle) = GetClipboardData(history_fmt) else {
        return false;
    };
    if hist_handle.0.is_null() {
        return false;
    }
    let hist_hmem = HGLOBAL(hist_handle.0);
    let hist_ptr = GlobalLock(hist_hmem);
    if hist_ptr.is_null() {
        return false;
    }
    let hist_size = GlobalSize(hist_hmem);
    let mut blocked = false;
    if hist_size >= 4 {
        let bytes = std::slice::from_raw_parts(hist_ptr.cast::<u8>(), 4);
        if u32::from_ne_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) == 0 {
            blocked = true;
        }
    }
    let _ = GlobalUnlock(hist_hmem);
    blocked
}

/// 检测系统剪贴板当前是否包含防监听/禁入历史标记（同时校验 ExcludeClipboardContentFromMonitorProcessing 与 CanIncludeInClipboardHistory == 0）
pub fn is_clipboard_excluded_from_monitor() -> bool {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::System::DataExchange::{
            IsClipboardFormatAvailable, RegisterClipboardFormatW,
        };

        let exclude_fmt_name = to_wide_null("ExcludeClipboardContentFromMonitorProcessing");
        let history_fmt_name = to_wide_null("CanIncludeInClipboardHistory");
        unsafe {
            let exclude_fmt = RegisterClipboardFormatW(PCWSTR(exclude_fmt_name.as_ptr()));
            if exclude_fmt != 0 && IsClipboardFormatAvailable(exclude_fmt).is_ok() {
                return true;
            }

            let history_fmt = RegisterClipboardFormatW(PCWSTR(history_fmt_name.as_ptr()));
            if history_fmt != 0 && IsClipboardFormatAvailable(history_fmt).is_ok() {
                if let Ok(_session) = ClipboardSession::open_with_retry() {
                    return is_clipboard_history_disabled_while_open(history_fmt);
                }
            }
        }
        false
    }

    #[cfg(not(windows))]
    {
        false
    }
}

/// 将普通文本写入系统剪贴板（供剪贴板历史卡片点击回写使用）
pub fn write_clipboard_text(text: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{GlobalFree, HGLOBAL};
        use windows::Win32::System::DataExchange::{EmptyClipboard, SetClipboardData};

        let wide = to_wide_null(text);
        let text_bytes =
            unsafe { std::slice::from_raw_parts(wide.as_ptr().cast::<u8>(), wide.len() * 2) };

        unsafe {
            let _session = ClipboardSession::open_with_retry()?;
            EmptyClipboard().map_err(|e| format!("清空剪贴板失败: {e}"))?;
            let text_handle = alloc_hglobal_bytes(text_bytes)?;
            if let Err(err) = SetClipboardData(CF_UNICODETEXT_FMT, text_handle) {
                let _ = GlobalFree(HGLOBAL(text_handle.0));
                return Err(format!("写入 CF_UNICODETEXT 失败: {err}"));
            }
            Ok(())
        }
    }

    #[cfg(not(windows))]
    {
        let _ = text;
        Err("系统剪贴板写入仅支持 Windows 平台".to_string())
    }
}

/// 安全读取系统剪贴板文本：在单次进程互斥会话内检查隐私排除标记并读取 CF_UNICODETEXT
pub fn read_clipboard_text_if_safe() -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::HGLOBAL;
        use windows::Win32::System::DataExchange::{
            GetClipboardData, IsClipboardFormatAvailable, RegisterClipboardFormatW,
        };
        use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

        let exclude_fmt_name = to_wide_null("ExcludeClipboardContentFromMonitorProcessing");
        let history_fmt_name = to_wide_null("CanIncludeInClipboardHistory");
        unsafe {
            if IsClipboardFormatAvailable(CF_UNICODETEXT_FMT).is_err() {
                return Ok(None);
            }
            let exclude_fmt = RegisterClipboardFormatW(PCWSTR(exclude_fmt_name.as_ptr()));
            if exclude_fmt != 0 && IsClipboardFormatAvailable(exclude_fmt).is_ok() {
                return Ok(None);
            }
            let history_fmt = RegisterClipboardFormatW(PCWSTR(history_fmt_name.as_ptr()));

            let _session = ClipboardSession::open_with_retry()?;

            // 会话内二次复核，消除打开剪贴板前后的 TOCTOU 窗口
            if exclude_fmt != 0 && IsClipboardFormatAvailable(exclude_fmt).is_ok() {
                return Ok(None);
            }
            if is_clipboard_history_disabled_while_open(history_fmt) {
                return Ok(None);
            }

            let Ok(handle) = GetClipboardData(CF_UNICODETEXT_FMT) else {
                return Ok(None);
            };
            if handle.0.is_null() {
                return Ok(None);
            }
            let hmem = HGLOBAL(handle.0);
            let ptr = GlobalLock(hmem);
            if ptr.is_null() {
                return Ok(None);
            }
            let byte_size = GlobalSize(hmem);
            if byte_size < 2 {
                let _ = GlobalUnlock(hmem);
                return Ok(None);
            }

            let max_u16 = byte_size / 2;
            let wide_slice = std::slice::from_raw_parts(ptr.cast::<u16>(), max_u16);
            let nul_pos = wide_slice
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(wide_slice.len());
            let text = String::from_utf16_lossy(&wide_slice[..nul_pos]);
            let _ = GlobalUnlock(hmem);
            Ok(Some(text))
        }
    }

    #[cfg(not(windows))]
    {
        Ok(None)
    }
}

/// 原生系统 CPU 与物理内存采样快照
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct NativeSystemSample {
    pub cpu_percent: f32,
    pub used_memory_mb: u64,
    pub total_memory_mb: u64,
    pub memory_percent: f32,
}

/// 根据两次 (idle, kernel, user) 计数快照计算全局 CPU 占用百分比（保留 1 位小数；Windows 下 kernel 包含 idle）
pub fn compute_cpu_usage_percent(prev: (u64, u64, u64), curr: (u64, u64, u64)) -> f32 {
    let idle_delta = curr.0.saturating_sub(prev.0);
    let kernel_delta = curr.1.saturating_sub(prev.1);
    let user_delta = curr.2.saturating_sub(prev.2);
    let total_delta = kernel_delta.saturating_add(user_delta);
    if total_delta == 0 {
        return 0.0;
    }
    let busy_delta = total_delta.saturating_sub(idle_delta);
    let raw = ((busy_delta as f64 / total_delta as f64) * 100.0).clamp(0.0, 100.0) as f32;
    (raw * 10.0).round() / 10.0
}

#[cfg(windows)]
fn read_windows_cpu_times() -> Option<(u64, u64, u64)> {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::GetSystemTimes;

    fn ft_to_u64(ft: FILETIME) -> u64 {
        (u64::from(ft.dwHighDateTime) << 32) | u64::from(ft.dwLowDateTime)
    }

    let mut idle = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    unsafe {
        GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).ok()?;
    }
    Some((ft_to_u64(idle), ft_to_u64(kernel), ft_to_u64(user)))
}

/// 轻量级原生系统资源采样器（Windows 下直接调用 GetSystemTimes + GlobalMemoryStatusEx，免引入 sysinfo/rayon/windows 0.57）
#[derive(Debug, Default)]
pub struct SystemMonitor {
    #[cfg(windows)]
    prev_cpu_times: Option<(u64, u64, u64)>,
}

impl SystemMonitor {
    /// 创建采样器并记录初始 CPU 时间基线
    pub fn new() -> Self {
        Self {
            #[cfg(windows)]
            prev_cpu_times: read_windows_cpu_times(),
        }
    }

    /// 采样当前全局 CPU 与物理内存占用
    pub fn sample(&mut self) -> NativeSystemSample {
        #[cfg(windows)]
        {
            use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

            let cpu_percent = match (self.prev_cpu_times, read_windows_cpu_times()) {
                (Some(prev), Some(curr)) => {
                    self.prev_cpu_times = Some(curr);
                    compute_cpu_usage_percent(prev, curr)
                }
                (None, Some(curr)) => {
                    self.prev_cpu_times = Some(curr);
                    0.0
                }
                _ => 0.0,
            };

            let mut mem = MEMORYSTATUSEX {
                dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
                ..Default::default()
            };
            let (total_memory_mb, used_memory_mb) = unsafe {
                if GlobalMemoryStatusEx(&mut mem).is_ok() {
                    let total_mb = mem.ullTotalPhys / (1024 * 1024);
                    let used_mb = mem.ullTotalPhys.saturating_sub(mem.ullAvailPhys) / (1024 * 1024);
                    (total_mb, used_mb)
                } else {
                    (0, 0)
                }
            };
            let memory_percent = if total_memory_mb > 0 {
                ((used_memory_mb as f32 / total_memory_mb as f32) * 1000.0).round() / 10.0
            } else {
                0.0
            };

            NativeSystemSample {
                cpu_percent,
                used_memory_mb,
                total_memory_mb,
                memory_percent,
            }
        }

        #[cfg(not(windows))]
        {
            NativeSystemSample::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::Ordering;

    #[test]
    fn parses_quick_command_shell_values() {
        assert_eq!(
            QuickCommandShell::parse(None),
            QuickCommandShell::PowerShell
        );
        assert_eq!(
            QuickCommandShell::parse(Some("")),
            QuickCommandShell::PowerShell
        );
        assert_eq!(
            QuickCommandShell::parse(Some("powershell")),
            QuickCommandShell::PowerShell
        );
        assert_eq!(
            QuickCommandShell::parse(Some("PWSH")),
            QuickCommandShell::Pwsh
        );
        assert_eq!(
            QuickCommandShell::parse(Some(" cmd ")),
            QuickCommandShell::Cmd
        );
        assert_eq!(
            QuickCommandShell::parse(Some("bash")),
            QuickCommandShell::PowerShell
        );
    }

    #[test]
    fn powershell_encoded_command_keeps_semicolons_inside_script() {
        let command = r#"cd "D:\file_save\workspace\github\tool-dock"; .\scripts\build_local.ps1 -CleanRelease"#;
        let encoded = encode_powershell_command(command);
        assert!(!encoded.contains(';'));

        let bytes = BASE64_STANDARD.decode(encoded.as_bytes()).unwrap();
        let units: Vec<u16> = bytes
            .chunks(2)
            .map(|chunk| u16::from_le_bytes([chunk[0], chunk[1]]))
            .collect();
        assert_eq!(String::from_utf16(&units).unwrap(), command);

        let args = QuickCommandShell::PowerShell.interactive_args(command);
        assert!(args.iter().all(|arg| !arg.contains(';')));
        assert!(args.contains(&"-EncodedCommand".to_string()));
        assert_eq!(args.last().unwrap(), &encoded);
    }

    #[test]
    fn tracks_and_clears_desktop_icon_hidden_dirty_flag() {
        let dir = std::env::temp_dir().join("tooldock_icon_flag_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let flag_file = dir.join("desktop_icons_hidden.flag");

        mark_icons_hidden_flag(&flag_file, true).unwrap();
        assert!(flag_file.exists());
        mark_icons_hidden_flag(&flag_file, false).unwrap();
        assert!(!flag_file.exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn restores_desktop_icons_only_when_dirty_flag_exists() {
        let dir = std::env::temp_dir().join("tooldock_icon_restore_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let flag_file = dir.join("desktop_icons_hidden.flag");

        let called = AtomicBool::new(false);
        let restored = restore_desktop_icons_if_dirty_with(&flag_file, || {
            called.store(true, Ordering::SeqCst);
            Ok(())
        })
        .unwrap();
        assert!(!restored);
        assert!(!called.load(Ordering::SeqCst));
        assert!(!restore_desktop_icons_if_dirty(&flag_file).unwrap());

        mark_icons_hidden_flag(&flag_file, true).unwrap();
        let restored_dirty = restore_desktop_icons_if_dirty_with(&flag_file, || {
            called.store(true, Ordering::SeqCst);
            Ok(())
        })
        .unwrap();
        assert!(restored_dirty);
        assert!(called.load(Ordering::SeqCst));
        assert!(!flag_file.exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn extracts_html_title_and_decodes_entities() {
        let html =
            "<html><head><titlebar>Ignore</titlebar><TITLE lang=\"en\">  Tool &amp; Dock\n  Docs &#39;v1&#39; </Title></head></html>";
        assert_eq!(
            extract_html_title(html),
            Some("Tool & Dock Docs 'v1'".to_string())
        );
        assert_eq!(extract_html_title("<titlebar>Not a title</titlebar>"), None);
        assert_eq!(
            extract_html_title("<html><body>No title</body></html>"),
            None
        );
        assert_eq!(extract_html_title("<title>   </title>"), None);
    }

    #[test]
    fn validates_http_and_https_urls_only() {
        assert!(validate_http_url("https://example.com/path?a=1").is_ok());
        assert!(validate_http_url("http://localhost:1420").is_ok());
        assert!(validate_http_url("HTTP://127.0.0.1:8080").is_ok());
        assert!(validate_http_url("javascript:alert(1)").is_err());
        assert!(validate_http_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_http_url("ftp://example.com").is_err());
        assert!(validate_http_url("").is_err());
        assert!(validate_http_url("https://").is_err());
    }

    #[test]
    fn parses_command_args_with_quotes() {
        let parsed =
            split_command_args(r#"--config "C:\My Tools\cfg.json" 'hello world' --silent"#)
                .unwrap();
        assert_eq!(
            parsed,
            vec![
                "--config",
                r"C:\My Tools\cfg.json",
                "hello world",
                "--silent"
            ]
        );
        let trailing_slash =
            split_command_args(r#"--dir "C:\My Folder\" --out "D:\Out\""#).unwrap();
        assert_eq!(
            trailing_slash,
            vec!["--dir", r"C:\My Folder\", "--out", r"D:\Out\"]
        );
        let escaped_inner = split_command_args(r#"--msg "hello \"world\"""#).unwrap();
        assert_eq!(escaped_inner, vec!["--msg", r#"hello "world""#]);
        assert!(split_command_args(r#"--broken "unclosed"#).is_err());
    }

    #[test]
    fn scans_desktop_shortcuts_and_skips_desktop_ini() {
        let dir = std::env::temp_dir().join("tooldock_shortcuts_test");
        std::fs::remove_dir_all(&dir).ok();
        let user_dir = dir.join("user");
        let public_dir = dir.join("public");
        std::fs::create_dir_all(user_dir.join("Projects")).unwrap();
        std::fs::create_dir_all(&public_dir).unwrap();

        std::fs::write(user_dir.join("desktop.ini"), "[.ShellClassInfo]").unwrap();
        std::fs::write(user_dir.join("GitHub.url"), "[InternetShortcut]").unwrap();
        std::fs::write(user_dir.join("notes.txt"), "hello").unwrap();
        std::fs::write(public_dir.join("VS Code.lnk"), "lnk").unwrap();

        let items = scan_desktop_shortcuts_in_dirs(Some(&user_dir), Some(&public_dir));
        assert_eq!(items.len(), 4);
        assert!(!items
            .iter()
            .any(|i| i.name.eq_ignore_ascii_case("desktop.ini")));

        let vscode = items.iter().find(|i| i.name == "VS Code").unwrap();
        assert_eq!(vscode.kind, "app");
        assert_eq!(vscode.scope, "public");

        let github = items.iter().find(|i| i.name == "GitHub").unwrap();
        assert_eq!(github.kind, "url");

        let folder = items.iter().find(|i| i.name == "Projects").unwrap();
        assert_eq!(folder.kind, "folder");

        let txt = items.iter().find(|i| i.name == "notes.txt").unwrap();
        assert_eq!(txt.kind, "file");

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn truncates_quick_command_output_to_last_20_lines() {
        let lines: Vec<String> = (1..=30).map(|i| format!("line-{i}")).collect();
        let joined = lines.join("\n");
        let truncated = truncate_last_lines(&joined, 20);
        let out_lines: Vec<&str> = truncated.lines().collect();
        assert_eq!(out_lines.len(), 20);
        assert_eq!(out_lines[0], "line-11");
        assert_eq!(out_lines[19], "line-30");
    }

    #[test]
    fn routes_lnk_url_and_docs_to_shell_open_and_executables_to_command() {
        assert!(should_use_shell_open(
            r"C:\Users\Demo\Desktop\VS Code.lnk",
            None,
            false
        ));
        assert!(should_use_shell_open(
            r"C:\Users\Demo\Desktop\GitHub.URL",
            None,
            false
        ));
        assert!(should_use_shell_open(
            r"C:\Docs\manual.pdf",
            Some("   "),
            false
        ));
        assert!(should_use_shell_open(r"C:\Docs\notes.txt", None, false));

        assert!(!should_use_shell_open(r"C:\Tools\tool.exe", None, false));
        assert!(!should_use_shell_open(
            r"C:\Tools\tool.exe",
            Some("--help"),
            false
        ));
        assert!(!should_use_shell_open(r"C:\Tools\tool.exe", None, true));
        assert!(!should_use_shell_open(r"C:\Scripts\run.bat", None, false));
        assert!(!should_use_shell_open(r"C:\Scripts\run.cmd", None, false));
        assert!(!should_use_shell_open(r"C:\Scripts\run.com", None, false));
        assert!(!should_use_shell_open(r"C:\Scripts\run.ps1", None, false));
        assert!(!should_use_shell_open(r"C:\Docs\notes.txt", None, true));
        assert!(!should_use_shell_open(
            r"C:\Docs\notes.txt",
            Some("--arg"),
            false
        ));
    }

    #[test]
    fn encodes_valid_rgba_png_signature_and_dimensions() {
        let rgba = vec![
            10, 20, 30, 255, // (0,0)
            40, 50, 60, 128, // (1,0)
            70, 80, 90, 255, // (0,1)
            100, 110, 120, 0, // (1,1)
        ];
        let png = encode_rgba_png(2, 2, &rgba);
        assert!(png.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]));
        assert!(png.windows(4).any(|w| w == b"IHDR"));
        assert!(png.windows(4).any(|w| w == b"IDAT"));
        assert!(png.windows(4).any(|w| w == b"IEND"));
        assert_eq!(&png[16..20], &2u32.to_be_bytes());
        assert_eq!(&png[20..24], &2u32.to_be_bytes());
        assert!(encode_rgba_png(0, 2, &rgba).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn concurrent_clipboard_reads_stay_serialized_without_heap_corruption() {
        use std::sync::{Arc, Barrier};

        let worker_count = 8;
        let barrier = Arc::new(Barrier::new(worker_count));
        let mut handles = Vec::with_capacity(worker_count);

        for _ in 0..worker_count {
            let b = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                b.wait();
                for _ in 0..40 {
                    let _ = is_clipboard_excluded_from_monitor();
                    let _ = read_clipboard_text_if_safe();
                }
            }));
        }

        for h in handles {
            h.join().expect("并发读取剪贴板线程不应 panic 或崩溃");
        }
    }

    #[test]
    fn computes_cpu_usage_percent_from_kernel_user_idle_deltas() {
        // kernel_delta = 600 (含 idle 400), user_delta = 400 => total = 1000, busy = 600 => 60.0%
        let pct = compute_cpu_usage_percent((1000, 2000, 3000), (1400, 2600, 3400));
        assert!((pct - 60.0).abs() < f32::EPSILON);

        // 无时间推进时安全返回 0.0
        assert_eq!(
            compute_cpu_usage_percent((100, 200, 300), (100, 200, 300)),
            0.0
        );

        #[cfg(windows)]
        {
            let mut monitor = SystemMonitor::new();
            let sample = monitor.sample();
            assert!(sample.total_memory_mb > 0);
            assert!(sample.used_memory_mb <= sample.total_memory_mb);
            assert!((0.0..=100.0).contains(&sample.cpu_percent));
            assert!((0.0..=100.0).contains(&sample.memory_percent));
        }
    }
}
