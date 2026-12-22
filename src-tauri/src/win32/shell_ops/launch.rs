use super::*;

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

/// 校验带大括号的 Windows CLSID 文本（格式：`{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}`，仅允许十六进制与连字符）
pub(super) fn is_valid_clsid_braced(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.len() != 38 || bytes[0] != b'{' || bytes[37] != b'}' {
        return false;
    }
    for (idx, &b) in bytes[1..37].iter().enumerate() {
        let is_dash_pos = matches!(idx, 8 | 13 | 18 | 23);
        if is_dash_pos {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

/// 从 `shell:::{CLSID}` 或 `::{CLSID}` 中提取受信任的规范化大写 `{CLSID}`；
/// 仅放行 `WINDOWS_DESKTOP_SYSTEM_ICONS` 白名单内的标准桌面系统应用，其余返回 None
pub fn extract_shell_clsid(path: &str) -> Option<String> {
    let trimmed = path.trim();
    let lower = trimmed.to_ascii_lowercase();
    let clsid_slice = if lower.starts_with("shell:::") {
        trimmed.get("shell:::".len()..).unwrap_or("")
    } else if trimmed.starts_with("::") {
        trimmed.get(2..).unwrap_or("")
    } else {
        return None;
    };
    if !is_valid_clsid_braced(clsid_slice) {
        return None;
    }
    let normalized = clsid_slice.to_ascii_uppercase();
    if !WINDOWS_DESKTOP_SYSTEM_ICONS
        .iter()
        .any(|(allowed, _, _)| *allowed == normalized)
    {
        return None;
    }
    Some(normalized)
}

/// 判断目标路径是否为合法且受信任的 Windows Shell 虚拟命名空间路径（如回收站 `shell:::{645FF040-...}`）
pub fn is_shell_namespace_path(path: &str) -> bool {
    extract_shell_clsid(path).is_some()
}

/// 构造标准 `shell:::{CLSID}` 路径字符串（供 Explorer / ShellExecuteW 直接打开）
pub fn canonical_shell_namespace_path(clsid: &str) -> String {
    format!("shell:::{clsid}")
}

/// 将指定闭包投递到常驻预热的 Win32 Shell STA 线程执行（保持 COM 代理热连接并禁用 OLE1 DDE 广播卡顿）
#[cfg(windows)]
mod shell_launcher_sta {
    use super::to_wide_null;
    use super::CREATE_NO_WINDOW;
    use std::collections::VecDeque;
    use std::fs;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::sync::{Arc, Mutex, OnceLock};
    use std::time::{Duration, Instant};
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        ILCreateFromPathW, ILFree, SHGetDesktopFolder, SHOpenFolderAndSelectItems, ShellExecuteExW,
        ShellExecuteW, SEE_MASK_FLAG_NO_UI, SHELLEXECUTEINFOW,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, DispatchMessageW, GetMessageW, PeekMessageW, PostThreadMessageW,
        TranslateMessage, ASFW_ANY, MSG, PM_NOREMOVE, SW_SHOWNORMAL, WM_APP,
    };

    /// 唤醒常驻 Shell STA 工作线程消费队列的自定义线程消息
    const WM_APP_SHELL_LAUNCH: u32 = WM_APP + 57;
    /// 未安装 Windows Terminal 时的负缓存有效期（避免每次点击遍历整个 PATH，同时允许新装后自动恢复）
    const WT_NEGATIVE_CACHE_TTL: Duration = Duration::from_secs(60);

    pub(super) enum ShellStaJob {
        OpenDirectory(String),
        RevealFile(PathBuf),
        OpenNamespaceClsid {
            clsid: String,
            working_dir: Option<String>,
        },
        Warmup,
    }

    struct QueuedJob {
        job: ShellStaJob,
        reply: Box<dyn FnOnce(Result<(), String>) + Send>,
    }

    struct ShellStaWorker {
        thread_id: u32,
        queue: Arc<Mutex<VecDeque<QueuedJob>>>,
    }

    struct ComStaInitGuard {
        should_uninit: bool,
    }

    impl ComStaInitGuard {
        fn init() -> Self {
            // SAFETY: 当前线程刚创建或尚未初始化 COM STA；`should_uninit` 确保仅在成功时配对调用 `CoUninitialize`。
            let hr =
                unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
            Self {
                should_uninit: hr.is_ok(),
            }
        }
    }

    impl Drop for ComStaInitGuard {
        fn drop(&mut self) {
            if self.should_uninit {
                // SAFETY: 仅当本 Guard 的 `CoInitializeEx` 返回成功时执行一次配对清理。
                unsafe {
                    CoUninitialize();
                }
            }
        }
    }

    struct ShellPidlGuard(*mut ITEMIDLIST);

    impl Drop for ShellPidlGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` 由 `ILCreateFromPathW` 分配且由本 Guard 独占，非空时仅释放一次。
                unsafe {
                    ILFree(Some(self.0 as *const ITEMIDLIST));
                }
            }
        }
    }

    struct WtExecutableCache {
        path: Option<PathBuf>,
        checked_at: Option<Instant>,
    }

    static SHELL_STA_WORKER: OnceLock<Result<ShellStaWorker, String>> = OnceLock::new();
    static WT_EXE_CACHE: OnceLock<Mutex<WtExecutableCache>> = OnceLock::new();
    static CMD_EXE_CACHE: OnceLock<PathBuf> = OnceLock::new();

    /// 显式放行前台焦点锁，确保被跨进程唤醒的 Explorer / Windows Terminal 瞬间置顶聚焦
    pub(super) fn allow_foreground_activation() {
        // SAFETY: `AllowSetForegroundWindow(ASFW_ANY)` 无指针参数，调用失败可安全忽略。
        unsafe {
            let _ = AllowSetForegroundWindow(ASFW_ANY);
        }
    }

    fn execute_job_on_current_thread(job: ShellStaJob) -> Result<(), String> {
        match job {
            ShellStaJob::Warmup => Ok(()),
            ShellStaJob::OpenDirectory(dir_path) => open_directory_in_shell(&dir_path),
            ShellStaJob::RevealFile(file_path) => reveal_file_in_shell(&file_path),
            ShellStaJob::OpenNamespaceClsid { clsid, working_dir } => {
                super::open_shell_namespace_clsid_direct(&clsid, working_dir.as_deref())
            }
        }
    }

    fn open_directory_in_shell(dir_path: &str) -> Result<(), String> {
        allow_foreground_activation();
        let verb_open = to_wide_null("open");
        let wide_dir = to_wide_null(dir_path);
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_FLAG_NO_UI,
            hwnd: HWND::default(),
            lpVerb: PCWSTR(verb_open.as_ptr()),
            lpFile: PCWSTR(wide_dir.as_ptr()),
            lpParameters: PCWSTR::null(),
            lpDirectory: PCWSTR::null(),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        // SAFETY: `verb_open` 与 `wide_dir` 在调用期间保持存活且以 NUL 结尾，`cbSize` 与结构体大小一致。
        if unsafe { ShellExecuteExW(&mut info) }.is_ok() {
            return Ok(());
        }

        // 极端注册表定制环境下降级尝试 explore 动词，最后兜底 explorer.exe 子进程
        let verb_explore = to_wide_null("explore");
        // SAFETY: `verb_explore` 与 `wide_dir` 在调用期间保持存活且以 NUL 结尾。
        let res = unsafe {
            ShellExecuteW(
                HWND::default(),
                PCWSTR(verb_explore.as_ptr()),
                PCWSTR(wide_dir.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (res.0 as isize) > 32 {
            return Ok(());
        }

        Command::new("explorer.exe")
            .arg(dir_path)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("打开目录失败: {e}"))
    }

    fn reveal_file_in_shell(file_path: &Path) -> Result<(), String> {
        allow_foreground_activation();
        let path_str = file_path.to_string_lossy();
        let wide_path = to_wide_null(&path_str);
        // SAFETY: `wide_path` 以 NUL 结尾且在调用期间有效；返回的非空 `pidl` 由 `ShellPidlGuard` 独占释放。
        unsafe {
            let pidl = ILCreateFromPathW(PCWSTR(wide_path.as_ptr()));
            if !pidl.is_null() {
                let _guard = ShellPidlGuard(pidl);
                if SHOpenFolderAndSelectItems(pidl as *const ITEMIDLIST, None, 0).is_ok() {
                    return Ok(());
                }
            }
        }

        // 特殊路径 PIDL 解析失败时使用 raw_arg 安全降级，避免空格/逗号/引号转义破坏参数
        let raw_select = format!("/select,\"{}\"", path_str.replace('"', ""));
        Command::new("explorer.exe")
            .raw_arg(&raw_select)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("打开资源管理器失败: {e}"))
    }

    fn drain_worker_queue(queue: &Mutex<VecDeque<QueuedJob>>) {
        loop {
            let next = match queue.lock() {
                Ok(mut guard) => guard.pop_front(),
                Err(poisoned) => poisoned.into_inner().pop_front(),
            };
            let Some(item) = next else {
                break;
            };
            // 隔离单次任务 panic，防止常驻 Shell STA 线程意外退出导致后续投递失效
            let result = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                execute_job_on_current_thread(item.job)
            })) {
                Ok(res) => res,
                Err(_) => Err("打开目标时发生内部异常".to_string()),
            };
            (item.reply)(result);
        }
    }

    /// 兜底在独立短生命周期 STA 线程排空任务队列，避免阻塞或污染调用方（尤其是 Tokio 异步工作线程）的 COM 状态
    fn spawn_fallback_drain(queue: Arc<Mutex<VecDeque<QueuedJob>>>) {
        let thread_queue = Arc::clone(&queue);
        if std::thread::Builder::new()
            .name("deck-pane-shell-fallback".to_string())
            .spawn(move || {
                let _com = ComStaInitGuard::init();
                drain_worker_queue(&thread_queue);
            })
            .is_err()
        {
            let mut guard = match queue.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            while let Some(item) = guard.pop_front() {
                (item.reply)(Err("启动 Shell 兜底线程失败".to_string()));
            }
        }
    }

    fn spawn_fallback_single<F>(job: ShellStaJob, reply: F)
    where
        F: FnOnce(Result<(), String>) + Send + 'static,
    {
        let queue = Arc::new(Mutex::new(VecDeque::from([QueuedJob {
            job,
            reply: Box::new(reply),
        }])));
        spawn_fallback_drain(queue);
    }

    fn ensure_worker() -> Result<&'static ShellStaWorker, String> {
        let init_res = SHELL_STA_WORKER.get_or_init(|| {
            let queue = Arc::new(Mutex::new(VecDeque::<QueuedJob>::new()));
            let worker_queue = Arc::clone(&queue);
            let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<u32>(1);

            std::thread::Builder::new()
                .name("deck-pane-shell-sta".to_string())
                .spawn(move || {
                    let _com = ComStaInitGuard::init();
                    // 立即初始化线程 Win32 消息队列，保证握手返回后 PostThreadMessageW 100% 可达
                    let mut init_msg = MSG::default();
                    // SAFETY: 在当前工作线程初始化消息队列并获取线程 ID，无跨线程裸指针访问。
                    unsafe {
                        let _ = PeekMessageW(&mut init_msg, HWND::default(), 0, 0, PM_NOREMOVE);
                    }
                    // SAFETY: `GetCurrentThreadId` 无参数且总是返回当前 OS 线程 ID。
                    let tid = unsafe { GetCurrentThreadId() };
                    let _ = ready_tx.send(tid);

                    // 预热 shell32 桌面根命名空间缓存，消除首次点击冷启动抖动
                    // SAFETY: 本线程已通过 `ComStaInitGuard::init()` 初始化 COM STA。
                    unsafe {
                        let _ = SHGetDesktopFolder();
                    }
                    drain_worker_queue(&worker_queue);

                    let mut msg = MSG::default();
                    // SAFETY: `msg` 为当前线程有效的栈变量，仅分发本线程消息队列中的消息。
                    while unsafe { GetMessageW(&mut msg, HWND::default(), 0, 0) }.0 > 0 {
                        if msg.message == WM_APP_SHELL_LAUNCH {
                            drain_worker_queue(&worker_queue);
                        } else {
                            // SAFETY: `msg` 来自紧邻的 `GetMessageW` 成功返回。
                            unsafe {
                                let _ = TranslateMessage(&msg);
                                DispatchMessageW(&msg);
                            }
                        }
                    }
                })
                .map_err(|e| format!("启动常驻 Shell STA 线程失败: {e}"))?;

            let thread_id = ready_rx
                .recv()
                .map_err(|e| format!("等待 Shell STA 线程就绪失败: {e}"))?;
            Ok(ShellStaWorker { thread_id, queue })
        });

        init_res.as_ref().map_err(Clone::clone)
    }

    pub(super) fn dispatch_with_callback<F>(job: ShellStaJob, reply: F)
    where
        F: FnOnce(Result<(), String>) + Send + 'static,
    {
        match ensure_worker() {
            Ok(worker) => {
                {
                    let mut guard = match worker.queue.lock() {
                        Ok(g) => g,
                        Err(poisoned) => poisoned.into_inner(),
                    };
                    guard.push_back(QueuedJob {
                        job,
                        reply: Box::new(reply),
                    });
                }
                // SAFETY: `worker.thread_id` 来自就绪握手，`WM_APP_SHELL_LAUNCH` 不携带裸指针载荷。
                let posted = unsafe {
                    PostThreadMessageW(worker.thread_id, WM_APP_SHELL_LAUNCH, WPARAM(0), LPARAM(0))
                };
                if posted.is_err() {
                    // 工作线程异常退出时交由独立 STA 线程兜底排空队列，既杜绝调用方悬挂也不污染 Tokio 线程
                    spawn_fallback_drain(Arc::clone(&worker.queue));
                }
            }
            Err(_) => {
                spawn_fallback_single(job, reply);
            }
        }
    }

    pub(super) fn execute_sync(job: ShellStaJob) -> Result<(), String> {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        dispatch_with_callback(job, move |res| {
            let _ = tx.send(res);
        });
        rx.recv()
            .map_err(|e| format!("等待 Shell 打开结果异常: {e}"))?
    }

    pub(super) async fn execute_async(job: ShellStaJob) -> Result<(), String> {
        // 仅在首次冷启动尚未初始化常驻线程时走 spawn_blocking 握手，热路径零额外线程切换
        if SHELL_STA_WORKER.get().is_none() {
            let _ = tokio::task::spawn_blocking(ensure_worker).await;
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        dispatch_with_callback(job, move |res| {
            let _ = tx.send(res);
        });
        rx.await
            .map_err(|e| format!("等待 Shell 打开结果异常: {e}"))?
    }

    fn probe_wt_executable() -> Option<PathBuf> {
        // 优先命中固定 App Execution Alias 路径，避免遍历数十个 PATH 目录产生慢盘 I/O
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            let alias = PathBuf::from(local_app_data)
                .join("Microsoft")
                .join("WindowsApps")
                .join("wt.exe");
            if fs::symlink_metadata(&alias).is_ok_and(|m| !m.is_dir()) {
                return Some(alias);
            }
        }
        if let Some(path_var) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_var) {
                if dir.as_os_str().is_empty() {
                    continue;
                }
                let candidate = dir.join("wt.exe");
                if fs::symlink_metadata(&candidate).is_ok_and(|m| !m.is_dir()) {
                    return Some(candidate);
                }
            }
        }
        None
    }

    fn resolve_cached_wt_executable() -> Option<PathBuf> {
        let cache = WT_EXE_CACHE.get_or_init(|| {
            Mutex::new(WtExecutableCache {
                path: None,
                checked_at: None,
            })
        });
        let mut guard = match cache.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(existing) = &guard.path {
            return Some(existing.clone());
        }
        if let Some(checked_at) = guard.checked_at {
            if checked_at.elapsed() < WT_NEGATIVE_CACHE_TTL {
                return None;
            }
        }
        let probed = probe_wt_executable();
        guard.path = probed.clone();
        guard.checked_at = Some(Instant::now());
        probed
    }

    fn invalidate_cached_wt_executable() {
        if let Some(cache) = WT_EXE_CACHE.get() {
            let mut guard = match cache.lock() {
                Ok(g) => g,
                Err(poisoned) => poisoned.into_inner(),
            };
            guard.path = None;
            guard.checked_at = Some(Instant::now());
        }
    }

    fn resolve_cached_cmd_executable() -> &'static Path {
        CMD_EXE_CACHE
            .get_or_init(|| {
                if let Some(comspec) = std::env::var_os("COMSPEC") {
                    let candidate = PathBuf::from(&comspec);
                    if !candidate.as_os_str().is_empty() && fs::metadata(&candidate).is_ok() {
                        return candidate;
                    }
                }
                if let Some(sys_root) = std::env::var_os("SystemRoot") {
                    let candidate = PathBuf::from(sys_root).join("System32").join("cmd.exe");
                    if fs::metadata(&candidate).is_ok() {
                        return candidate;
                    }
                }
                PathBuf::from("cmd.exe")
            })
            .as_path()
    }

    /// 使用缓存的终端绝对路径极速拉起终端（省去重复 PATH 扫描，异常自动失效回退 cmd.exe）
    pub(super) fn spawn_terminal_in_dir(dir: &Path) -> Result<(), String> {
        allow_foreground_activation();
        if let Some(wt_exe) = resolve_cached_wt_executable() {
            match Command::new(&wt_exe)
                .arg("-d")
                .arg(dir)
                .current_dir(dir)
                .spawn()
            {
                Ok(_) => return Ok(()),
                Err(_) => {
                    invalidate_cached_wt_executable();
                }
            }
        }

        Command::new(resolve_cached_cmd_executable())
            .arg("/K")
            .current_dir(dir)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("打开终端失败: {e}"))
    }

    pub(super) fn prewarm() {
        let _ = resolve_cached_wt_executable();
        let _ = resolve_cached_cmd_executable();
        dispatch_with_callback(ShellStaJob::Warmup, |_| {});
    }
}

/// 后台静默预热常驻 Shell STA 发射器与终端可执行文件缓存，消除首次点击冷启动耗时
pub fn prewarm_shell_launcher() {
    #[cfg(windows)]
    {
        shell_launcher_sta::prewarm();
    }
}

/// 规范化本地文件/目录路径（统一反斜杠、对常规长度路径剥离 `\\?\` 前缀并修正盘符根与尾部冗余分隔符，避免 Win32 Shell API 与 wt.exe 解析退化）
pub(crate) fn normalize_local_target_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let unified = if trimmed.contains('/') {
        trimmed.replace('/', "\\")
    } else {
        trimmed.to_string()
    };
    // 常规长度（<= MAX_PATH）路径剥离 `\\?\` 与 `\\?\UNC\`，兼容 ShellExecuteExW / ILCreateFromPathW / wt.exe
    let clean = if let Some(rest) = unified.strip_prefix(r"\\?\UNC\") {
        let unc = format!(r"\\{rest}");
        if unc.encode_utf16().count() < 260 {
            unc
        } else {
            unified
        }
    } else if let Some(rest) = unified.strip_prefix(r"\\?\") {
        if rest.encode_utf16().count() < 260 {
            rest.to_string()
        } else {
            unified
        }
    } else {
        unified
    };
    let bytes = clean.as_bytes();
    if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return format!("{clean}\\");
    }
    let stripped = clean.trim_end_matches('\\');
    if stripped.is_empty() {
        return if clean.starts_with("\\\\") {
            "\\\\".to_string()
        } else {
            "\\".to_string()
        };
    }
    let s_bytes = stripped.as_bytes();
    if (s_bytes.len() == 2 && s_bytes[0].is_ascii_alphabetic() && s_bytes[1] == b':')
        || (s_bytes.len() == 6
            && stripped.starts_with(r"\\?\")
            && s_bytes[4].is_ascii_alphabetic()
            && s_bytes[5] == b':')
    {
        return format!("{stripped}\\");
    }
    stripped.to_string()
}

/// 统一打开已通过校验的 Windows Shell 虚拟系统应用（直连执行实现，供 STA 工作线程复用）
#[cfg(windows)]
pub(super) fn open_shell_namespace_clsid_direct(
    clsid: &str,
    working_dir: Option<&str>,
) -> Result<(), String> {
    shell_launcher_sta::allow_foreground_activation();
    let shell_uri = canonical_shell_namespace_path(clsid);
    if shell_open_target(&shell_uri, working_dir).is_ok() {
        return Ok(());
    }
    Command::new("explorer.exe")
        .arg(&shell_uri)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("打开系统应用失败: {e}"))
}

/// 统一打开已通过校验的 Windows Shell 虚拟系统应用（优先常驻 STA ShellExecuteW，失败时回退 explorer.exe）
#[cfg(windows)]
pub(super) fn open_shell_namespace_clsid(
    clsid: &str,
    working_dir: Option<&str>,
) -> Result<(), String> {
    shell_launcher_sta::execute_sync(shell_launcher_sta::ShellStaJob::OpenNamespaceClsid {
        clsid: clsid.to_string(),
        working_dir: working_dir.map(str::to_string),
    })
}

/// 判断目标路径是否应交由 Windows ShellExecuteW("open") 启动（如 .lnk、.url、文档文件及 Shell 虚拟系统应用）
pub fn should_use_shell_open(path: &str, args: Option<&str>, silent: bool) -> bool {
    let has_args = args.map(|value| !value.trim().is_empty()).unwrap_or(false);
    if silent || has_args {
        return false;
    }

    let trimmed = path.trim();
    if trimmed.is_empty() {
        return false;
    }

    if is_shell_namespace_path(trimmed) {
        return true;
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
pub(super) fn shell_open_target(path: &str, working_dir: Option<&str>) -> Result<(), String> {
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

    // SAFETY: `operation`、`file` 与非空时的 `dir_wide` 均以 NUL 结尾且在本次同步调用期间保持存活。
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
    if let Some(clsid) = extract_shell_clsid(trimmed_path) {
        return open_shell_namespace_clsid(&clsid, working_dir);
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

/// 打开指定文件/目录的所在资源管理器位置，或在该目录启动终端（同步入口）
pub fn open_folder_or_terminal(path: &str, open_terminal: bool) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("目标路径不能为空".to_string());
    }

    if let Some(clsid) = extract_shell_clsid(trimmed) {
        if open_terminal {
            return Err("系统虚拟应用不支持在终端中打开".to_string());
        }
        #[cfg(windows)]
        {
            return open_shell_namespace_clsid(&clsid, None);
        }
        #[cfg(not(windows))]
        {
            let _ = clsid;
            return Err("当前操作仅支持 Windows 平台".to_string());
        }
    }

    let normalized = normalize_local_target_path(trimmed);
    let target = Path::new(&normalized);
    // 单次 metadata 系统调用同时完成存在性与文件/目录判定，消除重复磁盘 I/O
    let meta = fs::metadata(target).map_err(|_| format!("目标路径不存在: {trimmed}"))?;

    #[cfg(windows)]
    {
        if open_terminal {
            let dir = if meta.is_file() {
                target.parent().unwrap_or(target)
            } else {
                target
            };
            return shell_launcher_sta::spawn_terminal_in_dir(dir);
        }

        if meta.is_file() {
            shell_launcher_sta::execute_sync(shell_launcher_sta::ShellStaJob::RevealFile(
                target.to_path_buf(),
            ))
        } else {
            shell_launcher_sta::execute_sync(shell_launcher_sta::ShellStaJob::OpenDirectory(
                normalized,
            ))
        }
    }

    #[cfg(not(windows))]
    {
        let _ = (meta, open_terminal);
        Err("当前操作仅支持 Windows 平台".to_string())
    }
}

/// 打开指定文件/目录的所在资源管理器位置，或在该目录启动终端（异步极速入口：隔离慢盘 I/O + 常驻 STA 热连接）
pub async fn open_folder_or_terminal_async(
    path: String,
    open_terminal: bool,
) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("目标路径不能为空".to_string());
    }

    if let Some(clsid) = extract_shell_clsid(trimmed) {
        if open_terminal {
            return Err("系统虚拟应用不支持在终端中打开".to_string());
        }
        #[cfg(windows)]
        {
            return shell_launcher_sta::execute_async(
                shell_launcher_sta::ShellStaJob::OpenNamespaceClsid {
                    clsid,
                    working_dir: None,
                },
            )
            .await;
        }
        #[cfg(not(windows))]
        {
            let _ = clsid;
            return Err("当前操作仅支持 Windows 平台".to_string());
        }
    }

    #[cfg(windows)]
    {
        enum ResolvedAction {
            OpenDirectory(String),
            RevealFile(PathBuf),
            Done,
        }

        let raw_input = trimmed.to_string();
        let action = tokio::task::spawn_blocking(move || -> Result<ResolvedAction, String> {
            let normalized = normalize_local_target_path(&raw_input);
            let target = Path::new(&normalized);
            let meta = fs::metadata(target).map_err(|_| format!("目标路径不存在: {raw_input}"))?;
            if open_terminal {
                let dir = if meta.is_file() {
                    target.parent().unwrap_or(target)
                } else {
                    target
                };
                shell_launcher_sta::spawn_terminal_in_dir(dir)?;
                return Ok(ResolvedAction::Done);
            }
            if meta.is_file() {
                Ok(ResolvedAction::RevealFile(target.to_path_buf()))
            } else {
                Ok(ResolvedAction::OpenDirectory(normalized))
            }
        })
        .await
        .map_err(|e| format!("打开路径线程异常: {e}"))??;

        match action {
            ResolvedAction::Done => Ok(()),
            ResolvedAction::OpenDirectory(dir) => {
                shell_launcher_sta::execute_async(shell_launcher_sta::ShellStaJob::OpenDirectory(
                    dir,
                ))
                .await
            }
            ResolvedAction::RevealFile(file) => {
                shell_launcher_sta::execute_async(shell_launcher_sta::ShellStaJob::RevealFile(file))
                    .await
            }
        }
    }

    #[cfg(not(windows))]
    {
        let _ = open_terminal;
        Err("当前操作仅支持 Windows 平台".to_string())
    }
}
