use super::*;

/// 分配可移动全局内存并写入字节内容（供 SetClipboardData 接管所有权）
#[cfg(windows)]
pub(crate) unsafe fn alloc_hglobal_bytes(
    bytes: &[u8],
) -> Result<windows::Win32::Foundation::HANDLE, String> {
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
pub(super) static CLIPBOARD_PROCESS_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 获取进程级 Win32 剪贴板互斥锁，串行化全进程所有 OpenClipboard~CloseClipboard 临界区
#[cfg(windows)]
pub(crate) fn lock_process_clipboard() -> std::sync::MutexGuard<'static, ()> {
    CLIPBOARD_PROCESS_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 持有进程级剪贴板互斥锁并自动调用 CloseClipboard 的 RAII 会话守卫
#[cfg(windows)]
pub(crate) struct ClipboardSession {
    _lock: std::sync::MutexGuard<'static, ()>,
}

#[cfg(windows)]
impl ClipboardSession {
    /// 先获取进程级锁再带重试打开系统剪贴板，离开作用域时先 CloseClipboard 再释放进程锁
    pub(crate) unsafe fn open_with_retry() -> Result<Self, String> {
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
pub(super) unsafe fn open_clipboard_with_retry() -> Result<(), String> {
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
pub(super) fn write_isolated_secret_to_clipboard(secret: &str) -> Result<u32, String> {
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
pub(super) fn clear_clipboard_if_sequence_matches(expected_seq: u32) {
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
pub(super) const AUTOSTART_VALUE_NAME: &str = "Deck Pane";
/// 改名前的自启动注册表值名
pub(super) const LEGACY_AUTOSTART_VALUE_NAME: &str = "Tool-Dock";

/// 删除 Run 键下指定值（不存在视为成功）
#[cfg(windows)]
pub(super) fn delete_run_value(name: &str) -> bool {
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
    pub(super) fn interactive_args(self, command: &str) -> Vec<String> {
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
pub(super) fn encode_powershell_command(script: &str) -> String {
    let utf16_bytes: Vec<u8> = script
        .encode_utf16()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    BASE64_STANDARD.encode(utf16_bytes)
}

/// 静默执行时按 shell 组装命令行（Windows 下无黑框）
#[cfg(windows)]
pub(super) fn build_silent_command(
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
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-EncodedCommand",
                encoded.as_str(),
            ]);
        }
        QuickCommandShell::PowerShell => {
            let encoded = encode_powershell_command(command);
            cmd.args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-EncodedCommand",
                encoded.as_str(),
            ]);
        }
    }
    cmd.stdin(std::process::Stdio::null());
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
pub(crate) unsafe fn is_clipboard_history_disabled_while_open(history_fmt: u32) -> bool {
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
        use windows::Win32::System::DataExchange::{
            EmptyClipboard, GetClipboardSequenceNumber, SetClipboardData,
        };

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
            // 在关闭剪贴板派发 WM_CLIPBOARDUPDATE 之前登记本次回写序列号，避免监听器重复入库
            crate::win32::clipboard_watcher::record_self_clipboard_write(
                GetClipboardSequenceNumber(),
            );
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
pub(super) fn read_windows_cpu_times() -> Option<(u64, u64, u64)> {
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
