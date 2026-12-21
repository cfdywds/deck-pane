// Windows 桌面目录原生低占用实时监听模块（ReadDirectoryChangesW + Overlapped I/O + 自适应防抖）
//
// 设计目标：
// 1. 零轮询、零空闲 CPU：单后台线程阻塞于内核 WaitForMultipleObjects(INFINITE)，平时 0 唤醒；
// 2. 极低内存占用：仅监听用户桌面与公共桌面顶层目录（非递归），每目录固定 16 KB 对齐缓冲；
// 3. 防抖与快照去重：突发写入/下载/安装事件合并为单次扫描，若可见列表与上次完全一致且无重命名则不推送 IPC；
// 4. 外部重命名保区：原生捕获 FILE_ACTION_RENAMED_OLD_NAME / NEW_NAME，推送给前端无缝迁移自定义分区归属。

use crate::win32::shell_ops::{
    self, is_ignored_desktop_entry_name, resolve_desktop_dirs, DesktopShortcut,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// 连续事件防抖静默窗口（等待最后一次变更后 280ms 合并执行）
const DEFAULT_DEBOUNCE_WINDOW: Duration = Duration::from_millis(280);

/// 持续突发写入时的最大刷新等待上限，防止大文件持续写入饿死自发现
const DEFAULT_MAX_DEBOUNCE_WAIT: Duration = Duration::from_millis(1200);

/// 单个目录通知缓冲区的 u32 元素数（4096 * 4 = 16 KB，天然满足 4 字节对齐）
#[cfg(windows)]
const NOTIFY_BUFFER_WORDS: usize = 4096;

/// 桌面外部重命名记录（供前端自动迁移自定义分区布局路径键）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPathRename {
    pub old_path: String,
    pub new_path: String,
}

/// 推送给前端的桌面项目变更快照载荷
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopShortcutsChangedPayload {
    pub shortcuts: Vec<DesktopShortcut>,
    pub renames: Vec<DesktopPathRename>,
}

/// 单批次解析出的通知摘要
#[derive(Debug, Default, PartialEq, Eq)]
struct ParsedNotifyBatch {
    has_relevant_change: bool,
    renames: Vec<DesktopPathRename>,
}

/// 合并同一防抖批次内的连续重命名链（如 `A -> B` 后紧接 `B -> C` 折叠为 `A -> C`；`A -> B -> A` 直接抵消）
fn append_rename_coalesced(
    renames: &mut Vec<DesktopPathRename>,
    old_path: String,
    new_path: String,
) {
    if old_path.eq_ignore_ascii_case(&new_path) {
        return;
    }
    if let Some(idx) = renames
        .iter()
        .position(|item| item.new_path.eq_ignore_ascii_case(&old_path))
    {
        if renames[idx].old_path.eq_ignore_ascii_case(&new_path) {
            renames.remove(idx);
        } else {
            renames[idx].new_path = new_path;
        }
        return;
    }
    renames.push(DesktopPathRename { old_path, new_path });
}

/// 解析 Win32 `FILE_NOTIFY_INFORMATION` 原始字节流（纯函数，便于跨场景单元测试）
#[cfg(any(windows, test))]
fn parse_file_notify_buffer(dir: &Path, bytes: &[u8]) -> ParsedNotifyBatch {
    const ACTION_ADDED: u32 = 1;
    const ACTION_REMOVED: u32 = 2;
    const ACTION_MODIFIED: u32 = 3;
    const ACTION_RENAMED_OLD_NAME: u32 = 4;
    const ACTION_RENAMED_NEW_NAME: u32 = 5;

    let mut batch = ParsedNotifyBatch::default();
    if bytes.is_empty() {
        // 字节数为 0 表示内核缓冲溢出（瞬时大量文件变化），保守触发一次重扫确保不漏项
        batch.has_relevant_change = true;
        return batch;
    }

    let mut offset: usize = 0;
    let mut pending_old_name: Option<String> = None;

    while offset + 12 <= bytes.len() {
        let next_entry_offset = u32::from_le_bytes([
            bytes[offset],
            bytes[offset + 1],
            bytes[offset + 2],
            bytes[offset + 3],
        ]) as usize;
        let action = u32::from_le_bytes([
            bytes[offset + 4],
            bytes[offset + 5],
            bytes[offset + 6],
            bytes[offset + 7],
        ]);
        let name_byte_len = u32::from_le_bytes([
            bytes[offset + 8],
            bytes[offset + 9],
            bytes[offset + 10],
            bytes[offset + 11],
        ]) as usize;

        let name_start = offset + 12;
        let name_end = name_start.saturating_add(name_byte_len);
        if name_end <= bytes.len() && name_byte_len >= 2 {
            let utf16_units: Vec<u16> = bytes[name_start..name_end]
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| u16::from_le_bytes(*pair))
                .collect();
            let rel_name = String::from_utf16_lossy(&utf16_units);
            let trimmed_name = rel_name.trim_matches('\0');

            if !trimmed_name.is_empty() && !is_ignored_desktop_entry_name(trimmed_name) {
                match action {
                    ACTION_ADDED | ACTION_REMOVED | ACTION_MODIFIED => {
                        batch.has_relevant_change = true;
                        pending_old_name = None;
                    }
                    ACTION_RENAMED_OLD_NAME => {
                        batch.has_relevant_change = true;
                        pending_old_name =
                            Some(dir.join(trimmed_name).to_string_lossy().into_owned());
                    }
                    ACTION_RENAMED_NEW_NAME => {
                        batch.has_relevant_change = true;
                        let new_path = dir.join(trimmed_name).to_string_lossy().into_owned();
                        if let Some(old_path) = pending_old_name.take() {
                            append_rename_coalesced(&mut batch.renames, old_path, new_path);
                        }
                    }
                    _ => {}
                }
            } else if action == ACTION_RENAMED_OLD_NAME {
                pending_old_name = None;
            }
        }

        if next_entry_offset == 0 {
            break;
        }
        let Some(next_offset) = offset.checked_add(next_entry_offset) else {
            break;
        };
        if next_offset <= offset || next_offset >= bytes.len() {
            break;
        }
        offset = next_offset;
    }

    batch
}

/// 根据防抖状态计算下一次等待超时（返回 `None` 表示应立即执行刷新）
fn compute_debounce_wait(
    first_dirty_at: Option<Instant>,
    last_dirty_at: Option<Instant>,
    now: Instant,
    debounce: Duration,
    max_wait: Duration,
) -> Option<Duration> {
    let (Some(first), Some(last)) = (first_dirty_at, last_dirty_at) else {
        return None;
    };
    let since_last = now.saturating_duration_since(last);
    let since_first = now.saturating_duration_since(first);
    if since_last >= debounce || since_first >= max_wait {
        return Some(Duration::ZERO);
    }
    let until_debounce = debounce.saturating_sub(since_last);
    let until_max = max_wait.saturating_sub(since_first);
    Some(until_debounce.min(until_max))
}

/// 判断本轮扫描快照是否需要广播给前端（内容未变且无重命名则静默跳过）
fn should_emit_snapshot(
    last_snapshot: Option<&[DesktopShortcut]>,
    next_shortcuts: &[DesktopShortcut],
    renames: &[DesktopPathRename],
) -> bool {
    if !renames.is_empty() {
        return true;
    }
    match last_snapshot {
        Some(prev) => prev != next_shortcuts,
        None => true,
    }
}

/// 桌面目录监听句柄（由 `RuntimeHandles` 统一托管，应用退出时安全停止后台线程并释放内核句柄）
pub struct DesktopWatcherHandle {
    #[cfg(windows)]
    stop_event_raw: isize,
    thread: Option<JoinHandle<()>>,
}

impl DesktopWatcherHandle {
    /// 优雅停止监听线程并等待退出
    pub fn stop(&mut self) {
        #[cfg(windows)]
        if self.stop_event_raw != 0 {
            use windows::Win32::Foundation::HANDLE;
            use windows::Win32::System::Threading::SetEvent;
            unsafe {
                let _ = SetEvent(HANDLE(self.stop_event_raw as *mut std::ffi::c_void));
            }
        }
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
        #[cfg(windows)]
        if self.stop_event_raw != 0 {
            use windows::Win32::Foundation::{CloseHandle, HANDLE};
            unsafe {
                let _ = CloseHandle(HANDLE(self.stop_event_raw as *mut std::ffi::c_void));
            }
            self.stop_event_raw = 0;
        }
    }
}

impl Drop for DesktopWatcherHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// 启动当前用户桌面与公共桌面的低占用实时自发现监听器（包含回收站等系统桌面应用）
pub fn start_desktop_watcher<F>(
    icon_cache_dir: PathBuf,
    on_change: F,
) -> Result<DesktopWatcherHandle, String>
where
    F: Fn(DesktopShortcutsChangedPayload) + Send + 'static,
{
    let (user_desktop, public_desktop) = resolve_desktop_dirs();
    start_desktop_watcher_for_dirs_inner(
        user_desktop,
        public_desktop,
        icon_cache_dir,
        DEFAULT_DEBOUNCE_WINDOW,
        DEFAULT_MAX_DEBOUNCE_WAIT,
        true,
        on_change,
    )
}

/// 在指定目录集合上启动实时自发现监听器（支持测试注入临时目录与防抖参数，默认不附带系统图标）
pub fn start_desktop_watcher_for_dirs<F>(
    user_desktop: Option<PathBuf>,
    public_desktop: Option<PathBuf>,
    icon_cache_dir: PathBuf,
    debounce: Duration,
    max_wait: Duration,
    on_change: F,
) -> Result<DesktopWatcherHandle, String>
where
    F: Fn(DesktopShortcutsChangedPayload) + Send + 'static,
{
    start_desktop_watcher_for_dirs_inner(
        user_desktop,
        public_desktop,
        icon_cache_dir,
        debounce,
        max_wait,
        false,
        on_change,
    )
}

fn start_desktop_watcher_for_dirs_inner<F>(
    user_desktop: Option<PathBuf>,
    public_desktop: Option<PathBuf>,
    icon_cache_dir: PathBuf,
    debounce: Duration,
    max_wait: Duration,
    include_system_icons: bool,
    on_change: F,
) -> Result<DesktopWatcherHandle, String>
where
    F: Fn(DesktopShortcutsChangedPayload) + Send + 'static,
{
    #[cfg(windows)]
    {
        start_desktop_watcher_win32(
            user_desktop,
            public_desktop,
            icon_cache_dir,
            debounce,
            max_wait,
            include_system_icons,
            on_change,
        )
    }
    #[cfg(not(windows))]
    {
        let _ = (
            user_desktop,
            public_desktop,
            icon_cache_dir,
            debounce,
            max_wait,
            include_system_icons,
            on_change,
        );
        Ok(DesktopWatcherHandle { thread: None })
    }
}

#[cfg(windows)]
fn start_desktop_watcher_win32<F>(
    user_desktop: Option<PathBuf>,
    public_desktop: Option<PathBuf>,
    icon_cache_dir: PathBuf,
    debounce: Duration,
    max_wait: Duration,
    include_system_icons: bool,
    on_change: F,
) -> Result<DesktopWatcherHandle, String>
where
    F: Fn(DesktopShortcutsChangedPayload) + Send + 'static,
{
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{
        CloseHandle, ERROR_IO_PENDING, ERROR_OPERATION_ABORTED, HANDLE, INVALID_HANDLE_VALUE,
        WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, ReadDirectoryChangesW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED,
        FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
        FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        OPEN_EXISTING,
    };
    use windows::Win32::System::Threading::{
        CreateEventW, ResetEvent, WaitForMultipleObjects, WaitForSingleObject, INFINITE,
    };
    use windows::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

    /// 单个被监控目录的内核句柄与固定地址 Overlapped I/O 上下文
    struct WatchedDir {
        path: PathBuf,
        dir_handle: HANDLE,
        event_handle: HANDLE,
        overlapped: Box<OVERLAPPED>,
        buffer: Vec<u32>,
        pending: bool,
    }

    impl WatchedDir {
        fn open(path: PathBuf) -> Option<Self> {
            if !path.exists() || !path.is_dir() {
                return None;
            }
            let wide: Vec<u16> = path
                .to_string_lossy()
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            let dir_handle = unsafe {
                CreateFileW(
                    PCWSTR(wide.as_ptr()),
                    FILE_LIST_DIRECTORY.0,
                    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                    None,
                    OPEN_EXISTING,
                    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED,
                    HANDLE::default(),
                )
            }
            .ok()?;
            if dir_handle == INVALID_HANDLE_VALUE || dir_handle.0.is_null() {
                return None;
            }
            let event_handle = match unsafe { CreateEventW(None, true, false, PCWSTR::null()) } {
                Ok(h) if !h.0.is_null() => h,
                _ => {
                    unsafe {
                        let _ = CloseHandle(dir_handle);
                    }
                    return None;
                }
            };
            let mut overlapped = Box::new(OVERLAPPED::default());
            overlapped.hEvent = event_handle;
            Some(Self {
                path,
                dir_handle,
                event_handle,
                overlapped,
                buffer: vec![0u32; NOTIFY_BUFFER_WORDS],
                pending: false,
            })
        }

        /// 投递一次异步顶层目录变更监听（不递归子目录）
        fn arm(&mut self) -> bool {
            let filter = FILE_NOTIFY_CHANGE_FILE_NAME
                | FILE_NOTIFY_CHANGE_DIR_NAME
                | FILE_NOTIFY_CHANGE_LAST_WRITE;
            unsafe {
                let _ = ResetEvent(self.event_handle);
                *self.overlapped = OVERLAPPED::default();
                self.overlapped.hEvent = self.event_handle;
                let byte_len = (self.buffer.len() * std::mem::size_of::<u32>()) as u32;
                let res = ReadDirectoryChangesW(
                    self.dir_handle,
                    self.buffer.as_mut_ptr() as *mut std::ffi::c_void,
                    byte_len,
                    false,
                    filter,
                    None,
                    Some(&mut *self.overlapped),
                    None,
                );
                match res {
                    Ok(()) => {
                        self.pending = true;
                        true
                    }
                    Err(err) => {
                        if err.code() == ERROR_IO_PENDING.to_hresult() {
                            self.pending = true;
                            true
                        } else {
                            self.pending = false;
                            false
                        }
                    }
                }
            }
        }

        /// 在退出或剔除前取消未完成 I/O 并等待内核归还缓冲区所有权，彻底杜绝悬垂指针与句柄泄漏
        fn close_inner(&mut self) {
            unsafe {
                if self.pending
                    && !self.dir_handle.0.is_null()
                    && self.dir_handle != INVALID_HANDLE_VALUE
                {
                    let _ = CancelIoEx(self.dir_handle, Some(&*self.overlapped));
                    let mut transferred: u32 = 0;
                    let _ = GetOverlappedResult(
                        self.dir_handle,
                        &*self.overlapped,
                        &mut transferred,
                        true,
                    );
                    self.pending = false;
                }
                if !self.event_handle.0.is_null() {
                    let _ = CloseHandle(self.event_handle);
                    self.event_handle = HANDLE::default();
                }
                if !self.dir_handle.0.is_null() && self.dir_handle != INVALID_HANDLE_VALUE {
                    let _ = CloseHandle(self.dir_handle);
                    self.dir_handle = HANDLE::default();
                }
            }
        }
    }

    impl Drop for WatchedDir {
        fn drop(&mut self) {
            self.close_inner();
        }
    }

    let stop_event = unsafe { CreateEventW(None, true, false, PCWSTR::null()) }
        .map_err(|err| format!("创建桌面监听器停止事件失败: {err}"))?;
    let stop_event_raw = stop_event.0 as isize;

    // 收集并去重真实存在的监听目标目录（用户桌面 + 公共桌面）
    let mut unique_dirs: Vec<PathBuf> = Vec::new();
    let mut seen_keys: HashSet<String> = HashSet::new();
    for dir in [&user_desktop, &public_desktop].into_iter().flatten() {
        if dir.exists() && dir.is_dir() {
            let key = dir.to_string_lossy().to_ascii_lowercase();
            if seen_keys.insert(key) {
                unique_dirs.push(dir.clone());
            }
        }
    }

    if unique_dirs.is_empty() {
        unsafe {
            let _ = CloseHandle(stop_event);
        }
        return Ok(DesktopWatcherHandle {
            stop_event_raw: 0,
            thread: None,
        });
    }

    let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);

    let thread = std::thread::Builder::new()
        .name("deck-pane-desktop-watcher".to_string())
        .spawn(move || {
            let stop_handle = HANDLE(stop_event_raw as *mut std::ffi::c_void);
            let mut watchers: Vec<WatchedDir> = unique_dirs
                .into_iter()
                .filter_map(WatchedDir::open)
                .collect();
            for watcher in &mut watchers {
                let _ = watcher.arm();
            }
            watchers.retain(|w| w.pending);
            if watchers.is_empty() {
                let _ = ready_tx.send(Err("未能打开任何可监听的桌面目录句柄".to_string()));
                return;
            }
            // 所有目录句柄已完成首次 ReadDirectoryChangesW 投递后再通知调用方就绪，杜绝启动竞态
            let _ = ready_tx.send(Ok(()));

            let rebuild_wait_handles = |list: &[WatchedDir], buf: &mut Vec<HANDLE>| {
                buf.clear();
                buf.push(stop_handle);
                for w in list {
                    buf.push(w.event_handle);
                }
            };
            let mut wait_handles: Vec<HANDLE> = Vec::with_capacity(watchers.len() + 1);
            rebuild_wait_handles(&watchers, &mut wait_handles);

            let mut first_dirty_at: Option<Instant> = None;
            let mut last_dirty_at: Option<Instant> = None;
            let mut pending_renames: Vec<DesktopPathRename> = Vec::new();
            let mut last_snapshot: Option<Vec<DesktopShortcut>> = None;

            let flush_dirty =
                |first: &mut Option<Instant>,
                 last: &mut Option<Instant>,
                 renames_buf: &mut Vec<DesktopPathRename>,
                 snapshot: &mut Option<Vec<DesktopShortcut>>| {
                    let renames = std::mem::take(renames_buf);
                    *first = None;
                    *last = None;

                    let shortcuts = shell_ops::scan_desktop_shortcuts_with_options(
                        user_desktop.as_deref(),
                        public_desktop.as_deref(),
                        Some(&icon_cache_dir),
                        include_system_icons,
                    );
                    if should_emit_snapshot(snapshot.as_deref(), &shortcuts, &renames) {
                        *snapshot = Some(shortcuts.clone());
                        on_change(DesktopShortcutsChangedPayload { shortcuts, renames });
                    }
                };

            loop {
                let timeout_ms = match compute_debounce_wait(
                    first_dirty_at,
                    last_dirty_at,
                    Instant::now(),
                    debounce,
                    max_wait,
                ) {
                    None => INFINITE,
                    Some(dur) if dur.is_zero() => {
                        // 防抖或最大等待上限已到期：直接非阻塞检查退出信号并立即刷新，
                        // 避免持续写入时 WaitForMultipleObjects 总是命中目录事件导致 WAIT_TIMEOUT 饥饿
                        if unsafe { WaitForSingleObject(stop_handle, 0) } == WAIT_OBJECT_0 {
                            break;
                        }
                        flush_dirty(
                            &mut first_dirty_at,
                            &mut last_dirty_at,
                            &mut pending_renames,
                            &mut last_snapshot,
                        );
                        continue;
                    }
                    Some(dur) => dur.as_millis().min(u32::MAX as u128).max(1) as u32,
                };

                let wait_res = unsafe { WaitForMultipleObjects(&wait_handles, false, timeout_ms) };

                if wait_res == WAIT_OBJECT_0 {
                    // 收到退出信号
                    break;
                }

                if wait_res == WAIT_TIMEOUT {
                    // 防抖窗口到期，执行单次合并扫描并按需推送
                    flush_dirty(
                        &mut first_dirty_at,
                        &mut last_dirty_at,
                        &mut pending_renames,
                        &mut last_snapshot,
                    );
                    continue;
                }

                let idx = wait_res.0.wrapping_sub(WAIT_OBJECT_0.0) as usize;
                if idx >= 1 && idx <= watchers.len() {
                    let mut remove_watcher = false;
                    {
                        let watcher = &mut watchers[idx - 1];
                        let mut bytes_transferred: u32 = 0;
                        let ok = unsafe {
                            GetOverlappedResult(
                                watcher.dir_handle,
                                &*watcher.overlapped,
                                &mut bytes_transferred,
                                false,
                            )
                        };
                        watcher.pending = false;

                        match ok {
                            Ok(()) => {
                                let byte_len = (bytes_transferred as usize)
                                    .min(watcher.buffer.len() * std::mem::size_of::<u32>());
                                let raw_slice = unsafe {
                                    std::slice::from_raw_parts(
                                        watcher.buffer.as_ptr() as *const u8,
                                        byte_len,
                                    )
                                };
                                let parsed = parse_file_notify_buffer(&watcher.path, raw_slice);
                                if parsed.has_relevant_change {
                                    let now = Instant::now();
                                    if first_dirty_at.is_none() {
                                        first_dirty_at = Some(now);
                                    }
                                    last_dirty_at = Some(now);
                                    for r in parsed.renames {
                                        append_rename_coalesced(
                                            &mut pending_renames,
                                            r.old_path,
                                            r.new_path,
                                        );
                                    }
                                }
                                if !watcher.arm() {
                                    remove_watcher = true;
                                }
                            }
                            Err(err) => {
                                if err.code() == ERROR_OPERATION_ABORTED.to_hresult()
                                    || !watcher.arm()
                                {
                                    remove_watcher = true;
                                }
                            }
                        }
                    }
                    if remove_watcher {
                        // 仅剔除故障目录（Drop 自动关闭句柄），不影响其余健康桌面目录继续监听
                        watchers.remove(idx - 1);
                        if watchers.is_empty() {
                            break;
                        }
                        rebuild_wait_handles(&watchers, &mut wait_handles);
                    }
                } else {
                    // WAIT_FAILED 等异常情况安全退出循环避免死循环空转
                    break;
                }
            }
        })
        .map_err(|err| {
            unsafe {
                let _ = CloseHandle(stop_event);
            }
            format!("启动桌面目录监听线程失败: {err}")
        })?;

    match ready_rx.recv_timeout(Duration::from_secs(5)) {
        Ok(Ok(())) => Ok(DesktopWatcherHandle {
            stop_event_raw,
            thread: Some(thread),
        }),
        Ok(Err(err)) => {
            let mut handle = DesktopWatcherHandle {
                stop_event_raw,
                thread: Some(thread),
            };
            handle.stop();
            Err(err)
        }
        Err(_) => {
            let mut handle = DesktopWatcherHandle {
                stop_event_raw,
                thread: Some(thread),
            };
            handle.stop();
            Err("等待桌面目录监听线程就绪超时".to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_notify_entry(buf: &mut Vec<u8>, action: u32, name: &str, is_last: bool) {
        let utf16: Vec<u16> = name.encode_utf16().collect();
        let name_bytes_len = utf16.len() * 2;
        let raw_len = 12 + name_bytes_len;
        let aligned_len = (raw_len + 3) & !3;
        let next_offset: u32 = if is_last { 0 } else { aligned_len as u32 };

        buf.extend_from_slice(&next_offset.to_le_bytes());
        buf.extend_from_slice(&action.to_le_bytes());
        buf.extend_from_slice(&(name_bytes_len as u32).to_le_bytes());
        for unit in utf16 {
            buf.extend_from_slice(&unit.to_le_bytes());
        }
        buf.resize(buf.len() + (aligned_len - raw_len), 0);
    }

    #[test]
    fn ignores_system_meta_files_and_pairs_renames() {
        let dir = Path::new(r"C:\Users\Demo\Desktop");
        let mut buf = Vec::new();
        push_notify_entry(&mut buf, 3, "desktop.ini", false);
        push_notify_entry(&mut buf, 4, "旧文档.txt", false);
        push_notify_entry(&mut buf, 5, "新文档.txt", true);

        let parsed = parse_file_notify_buffer(dir, &buf);
        assert!(parsed.has_relevant_change);
        assert_eq!(parsed.renames.len(), 1);
        assert_eq!(
            parsed.renames[0],
            DesktopPathRename {
                old_path: dir.join("旧文档.txt").to_string_lossy().into_owned(),
                new_path: dir.join("新文档.txt").to_string_lossy().into_owned(),
            }
        );

        let mut ignored_only = Vec::new();
        push_notify_entry(&mut ignored_only, 3, "Desktop.INI", false);
        push_notify_entry(&mut ignored_only, 1, "Thumbs.db", true);
        let ignored_parsed = parse_file_notify_buffer(dir, &ignored_only);
        assert!(!ignored_parsed.has_relevant_change);
        assert!(ignored_parsed.renames.is_empty());
    }

    #[test]
    fn coalesces_chained_renames_and_deduplicates_snapshots() {
        let mut renames = Vec::new();
        append_rename_coalesced(&mut renames, "C:\\a.txt".into(), "C:\\b.txt".into());
        append_rename_coalesced(&mut renames, "C:\\b.txt".into(), "C:\\c.txt".into());
        assert_eq!(renames.len(), 1);
        assert_eq!(renames[0].old_path, "C:\\a.txt");
        assert_eq!(renames[0].new_path, "C:\\c.txt");

        // 改回原名（A -> B -> A）应直接抵消，不残留无效自重命名
        let mut round_trip = Vec::new();
        append_rename_coalesced(&mut round_trip, "C:\\x.txt".into(), "C:\\y.txt".into());
        append_rename_coalesced(&mut round_trip, "C:\\Y.txt".into(), "C:\\x.txt".into());
        assert!(round_trip.is_empty());

        let item = DesktopShortcut {
            name: "demo.txt".into(),
            path: "C:\\demo.txt".into(),
            kind: "file".into(),
            scope: "user".into(),
            icon_data_url: None,
            icon_cache_key: Some("abc.png".into()),
            modified_at_ms: Some(1_700_000_000_000),
            size_bytes: Some(128),
        };
        let mut updated_mtime = item.clone();
        updated_mtime.modified_at_ms = Some(1_700_000_060_000);
        assert!(should_emit_snapshot(None, std::slice::from_ref(&item), &[]));
        assert!(!should_emit_snapshot(
            Some(std::slice::from_ref(&item)),
            std::slice::from_ref(&item),
            &[]
        ));
        assert!(should_emit_snapshot(
            Some(std::slice::from_ref(&item)),
            std::slice::from_ref(&updated_mtime),
            &[]
        ));
        assert!(should_emit_snapshot(
            Some(std::slice::from_ref(&item)),
            std::slice::from_ref(&item),
            &renames
        ));
    }

    #[test]
    fn debounce_wait_respects_quiet_window_and_max_cap() {
        let t0 = Instant::now();
        let debounce = Duration::from_millis(280);
        let max_wait = Duration::from_millis(1200);

        assert_eq!(
            compute_debounce_wait(None, None, t0, debounce, max_wait),
            None
        );
        assert_eq!(
            compute_debounce_wait(
                Some(t0),
                Some(t0),
                t0 + Duration::from_millis(100),
                debounce,
                max_wait
            ),
            Some(Duration::from_millis(180))
        );
        assert_eq!(
            compute_debounce_wait(
                Some(t0),
                Some(t0),
                t0 + Duration::from_millis(300),
                debounce,
                max_wait
            ),
            Some(Duration::ZERO)
        );
        // 持续写入直到超过上限时立即刷新
        assert_eq!(
            compute_debounce_wait(
                Some(t0),
                Some(t0 + Duration::from_millis(1150)),
                t0 + Duration::from_millis(1250),
                debounce,
                max_wait
            ),
            Some(Duration::ZERO)
        );
    }

    #[cfg(windows)]
    #[test]
    fn watches_real_temp_desktop_for_add_rename_and_delete() {
        use std::sync::mpsc;

        let root =
            std::env::temp_dir().join(format!("deck_pane_watcher_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let user_dir = root.join("desktop");
        let cache_dir = root.join("icons");
        std::fs::create_dir_all(&user_dir).unwrap();
        std::fs::create_dir_all(&cache_dir).unwrap();

        let (tx, rx) = mpsc::channel::<DesktopShortcutsChangedPayload>();
        let mut handle = start_desktop_watcher_for_dirs(
            Some(user_dir.clone()),
            None,
            cache_dir,
            Duration::from_millis(80),
            Duration::from_millis(400),
            move |payload| {
                let _ = tx.send(payload);
            },
        )
        .expect("启动目录监听器应成功");

        // 1. 新增文件、快捷方式与文件夹
        let file_path = user_dir.join("新建文档.txt");
        let folder_path = user_dir.join("新建项目夹");
        let lnk_path = user_dir.join("快捷应用.lnk");
        std::fs::write(&file_path, "hello").unwrap();
        std::fs::create_dir(&folder_path).unwrap();
        std::fs::write(&lnk_path, "stub").unwrap();

        let added_payload = rx
            .recv_timeout(Duration::from_secs(3))
            .expect("新增桌面文件/文件夹/快捷方式后应收到自发现事件");
        assert!(added_payload
            .shortcuts
            .iter()
            .any(|s| s.name == "新建文档.txt" && s.kind == "file"));
        assert!(added_payload
            .shortcuts
            .iter()
            .any(|s| s.name == "新建项目夹" && s.kind == "folder"));
        assert!(added_payload
            .shortcuts
            .iter()
            .any(|s| s.name == "快捷应用" && s.kind == "app"));

        // 2. 重命名文件
        let renamed_path = user_dir.join("已改名文档.txt");
        std::fs::rename(&file_path, &renamed_path).unwrap();
        let renamed_payload = rx
            .recv_timeout(Duration::from_secs(3))
            .expect("外部重命名后应收到更新事件");
        assert!(renamed_payload
            .shortcuts
            .iter()
            .any(|s| s.name == "已改名文档.txt"));
        assert!(renamed_payload.renames.iter().any(|r| {
            r.old_path.ends_with("新建文档.txt") && r.new_path.ends_with("已改名文档.txt")
        }));

        // 3. 删除文件
        std::fs::remove_file(&renamed_path).unwrap();
        let deleted_payload = rx
            .recv_timeout(Duration::from_secs(3))
            .expect("删除文件后应收到更新事件");
        assert!(!deleted_payload
            .shortcuts
            .iter()
            .any(|s| s.name == "已改名文档.txt"));

        handle.stop();
        let _ = std::fs::remove_dir_all(&root);
    }
}
