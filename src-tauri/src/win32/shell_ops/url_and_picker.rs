use super::*;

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

/// 使用系统默认浏览器打开已校验的 http/https 链接（直接走 ShellExecuteW，绝不经过 should_use_shell_open / Command::new / PowerShell）
pub fn open_http_url(url: &str) -> Result<(), String> {
    let parsed = validate_http_url(url)?;
    #[cfg(windows)]
    {
        shell_open_target(parsed.as_str(), None)
    }
    #[cfg(not(windows))]
    {
        let _ = parsed;
        Err("当前平台暂不支持打开系统浏览器".to_string())
    }
}

/// 解码常见 HTML 字符实体并折叠多余空白
pub(super) fn decode_basic_html_entities(text: &str) -> String {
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

/// 调起 Windows 原生文件夹选择对话框（独立 COM STA 线程，避免阻塞异步运行时）
///
/// - 用户取消时返回 `Ok(None)`；
/// - `initial_dir` 无效或为空时自动定位到系统默认「下载」目录。
#[cfg(windows)]
pub fn pick_directory(
    title: Option<&str>,
    initial_dir: Option<&str>,
    owner_hwnd: Option<isize>,
) -> Result<Option<String>, String> {
    use windows::core::{HRESULT, PCWSTR};
    use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
        FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
    };

    let title_owned = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let initial_path = initial_dir
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.exists() && p.is_dir())
        .or_else(|| resolve_downloads_dir().filter(|p| p.exists() && p.is_dir()));

    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("deck-pane-pick-dir".to_string())
        .spawn(move || {
            let res: Result<Option<String>, String> = unsafe {
                let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
                let should_uninit = hr.is_ok();
                struct ComGuard(bool);
                impl Drop for ComGuard {
                    fn drop(&mut self) {
                        if self.0 {
                            unsafe { CoUninitialize() };
                        }
                    }
                }
                let _com_guard = ComGuard(should_uninit);

                let dialog: IFileOpenDialog =
                    match CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER) {
                        Ok(d) => d,
                        Err(err) => {
                            let _ = tx.send(Err(format!("初始化系统文件夹选择框失败: {err}")));
                            return;
                        }
                    };

                if let Ok(mut opts) = dialog.GetOptions() {
                    opts |= FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST;
                    let _ = dialog.SetOptions(opts);
                }

                if let Some(ref t) = title_owned {
                    let wide_title = to_wide_null(t);
                    let _ = dialog.SetTitle(PCWSTR(wide_title.as_ptr()));
                }

                if let Some(ref init_dir) = initial_path {
                    let init_str = init_dir.to_string_lossy();
                    let wide_init = to_wide_null(&init_str);
                    if let Ok(folder_item) = SHCreateItemFromParsingName::<_, _, IShellItem>(
                        PCWSTR(wide_init.as_ptr()),
                        None,
                    ) {
                        let _ = dialog.SetFolder(&folder_item);
                    }
                }

                let owner = owner_hwnd
                    .filter(|&h| h != 0)
                    .map(|h| HWND(h as *mut std::ffi::c_void))
                    .unwrap_or_default();
                match dialog.Show(owner) {
                    Ok(()) => match dialog.GetResult() {
                        Ok(item) => match item.GetDisplayName(SIGDN_FILESYSPATH) {
                            Ok(raw_path) => {
                                let out = raw_path.to_string().ok().map(|s| s.trim().to_string());
                                CoTaskMemFree(Some(raw_path.0 as *const std::ffi::c_void));
                                Ok(out.filter(|s| !s.is_empty()))
                            }
                            Err(err) => Err(format!("读取所选文件夹路径失败: {err}")),
                        },
                        Err(err) => Err(format!("获取所选文件夹失败: {err}")),
                    },
                    Err(err) => {
                        if err.code() == HRESULT::from_win32(ERROR_CANCELLED.0) {
                            Ok(None)
                        } else {
                            Err(format!("打开系统文件夹选择框失败: {err}"))
                        }
                    }
                }
            };
            let _ = tx.send(res);
        })
        .map_err(|e| format!("启动文件夹选择线程失败: {e}"))?;

    rx.recv()
        .map_err(|_| "系统文件夹选择对话框意外中断".to_string())?
}

#[cfg(not(windows))]
pub fn pick_directory(
    _title: Option<&str>,
    _initial_dir: Option<&str>,
    _owner_hwnd: Option<isize>,
) -> Result<Option<String>, String> {
    Err("当前平台暂不支持原生文件夹选择对话框".to_string())
}
