//! Win32 全局划词 / 选中文本安全捕获模块（不驻留常驻键盘钩子，不记录明文日志）

/// 单次捕获选中文本的最大字符数上限
pub const MAX_SELECTION_CHARS: usize = 4000;

/// 捕获到的选中文本快照
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedSelection {
    pub text: String,
    pub truncated: bool,
}

/// 将原始文本截断至上限字符数
pub fn normalize_captured_selection(raw: &str) -> Option<CapturedSelection> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let count = trimmed.chars().count();
    if count > MAX_SELECTION_CHARS {
        let text: String = trimmed.chars().take(MAX_SELECTION_CHARS).collect();
        Some(CapturedSelection {
            text,
            truncated: true,
        })
    } else {
        Some(CapturedSelection {
            text: trimmed.to_string(),
            truncated: false,
        })
    }
}

/// 尝试捕获前台窗口当前选中的文本（Windows 模拟 `Ctrl+C` 并尽可能还原原纯文本剪贴板）
#[cfg(windows)]
pub fn capture_selected_text() -> Option<CapturedSelection> {
    use std::ffi::OsString;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStringExt;
    use std::thread;
    use std::time::{Duration, Instant};
    use windows::core::w;
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardSequenceNumber,
        OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
    };
    use windows::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
        VK_CONTROL, VK_MENU, VK_SHIFT,
    };

    const CF_UNICODETEXT_FMT: u32 = 13;

    struct ClipboardGuard;
    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            // SAFETY: 仅在 OpenClipboard 成功后构造 ClipboardGuard，保证成对调用 CloseClipboard。
            unsafe {
                let _ = CloseClipboard();
            }
        }
    }

    fn open_clipboard_retry() -> Option<ClipboardGuard> {
        for _ in 0..5 {
            // SAFETY: 传入 None 表示以当前线程打开剪贴板；成功后由 ClipboardGuard 释放。
            if unsafe { OpenClipboard(None).is_ok() } {
                return Some(ClipboardGuard);
            }
            thread::sleep(Duration::from_millis(12));
        }
        None
    }

    fn read_clipboard_text_guarded() -> (Option<String>, bool) {
        // SAFETY: 注册标准防监听剪贴板格式名，返回值仅用于存在性检测。
        let exclude_fmt =
            unsafe { RegisterClipboardFormatW(w!("ExcludeClipboardContentFromMonitorProcessing")) };
        let Some(_guard) = open_clipboard_retry() else {
            return (None, false);
        };
        if exclude_fmt != 0 {
            // SAFETY: 已持有 OpenClipboard 锁，检测敏感格式标记避免读取密码管理器凭据。
            let is_excluded = unsafe { GetClipboardData(exclude_fmt).is_ok() };
            if is_excluded {
                return (None, true);
            }
        }
        // SAFETY: 已持有 OpenClipboard 锁，读取 CF_UNICODETEXT 句柄并拷贝后解锁。
        let Ok(handle) = (unsafe { GetClipboardData(CF_UNICODETEXT_FMT) }) else {
            return (None, false);
        };
        let hglobal = HGLOBAL(handle.0);
        // SAFETY: hglobal 来自 GetClipboardData 返回的系统有效句柄，大小通过 GlobalSize 获取。
        let byte_len = unsafe { GlobalSize(hglobal) };
        if byte_len < 2 {
            return (None, false);
        }
        // SAFETY: 仅在 GlobalLock 非空期间按 UTF-16 切片读取并立即拷贝成自有 String。
        let ptr = unsafe { GlobalLock(hglobal) } as *const u16;
        if ptr.is_null() {
            return (None, false);
        }
        let u16_len = byte_len / 2;
        // SAFETY: ptr 非空且至少拥有 u16_len 个可读取的 UTF-16 元素。
        let slice = unsafe { std::slice::from_raw_parts(ptr, u16_len) };
        let nul_pos = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        let text = OsString::from_wide(&slice[..nul_pos])
            .to_string_lossy()
            .into_owned();
        // SAFETY: 与上方成功的 GlobalLock 配对调用。
        let _ = unsafe { GlobalUnlock(hglobal) };
        (Some(text), false)
    }

    fn restore_clipboard_text(previous: &str) {
        let Some(_guard) = open_clipboard_retry() else {
            return;
        };
        let mut wide: Vec<u16> = previous.encode_utf16().collect();
        wide.push(0);
        let byte_len = wide.len() * size_of::<u16>();
        // SAFETY: 分配可移动全局内存块并在拷贝成功后将所有权移交剪贴板。
        let Ok(hmem) = (unsafe { GlobalAlloc(GMEM_MOVEABLE, byte_len) }) else {
            return;
        };
        // SAFETY: hmem 刚刚成功分配且容量为 byte_len。
        let ptr = unsafe { GlobalLock(hmem) } as *mut u16;
        if ptr.is_null() {
            return;
        }
        // SAFETY: wide 与分配空间长度严格一致且互不重叠。
        unsafe {
            std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
            let _ = GlobalUnlock(hmem);
            let _ = EmptyClipboard();
            let _ = SetClipboardData(
                CF_UNICODETEXT_FMT,
                windows::Win32::Foundation::HANDLE(hmem.0),
            );
        }
    }

    fn make_key_input(vk: VIRTUAL_KEY, key_up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    dwFlags: if key_up {
                        KEYEVENTF_KEYUP
                    } else {
                        Default::default()
                    },
                    ..Default::default()
                },
            },
        }
    }

    let (previous_text, prev_excluded) = read_clipboard_text_guarded();
    // SAFETY: 无副作用查询系统剪贴板序列号。
    let seq_before = unsafe { GetClipboardSequenceNumber() };

    // 先释放可能残留按下的 Alt/Shift 修饰键再发送标准 Ctrl+C
    let inputs = [
        make_key_input(VK_MENU, true),
        make_key_input(VK_SHIFT, true),
        make_key_input(VK_CONTROL, false),
        make_key_input(VIRTUAL_KEY(b'C' as u16), false),
        make_key_input(VIRTUAL_KEY(b'C' as u16), true),
        make_key_input(VK_CONTROL, true),
    ];
    // SAFETY: inputs 为栈上合法初始化的 INPUT 数组，size_of::<INPUT>() 与 Win32 ABI 一致。
    unsafe {
        let _ = SendInput(&inputs, size_of::<INPUT>() as i32);
    }

    let deadline = Instant::now() + Duration::from_millis(240);
    let mut seq_changed = false;
    while Instant::now() < deadline {
        // SAFETY: 无副作用查询剪贴板序列号。
        if unsafe { GetClipboardSequenceNumber() } != seq_before {
            seq_changed = true;
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }

    if !seq_changed {
        return None;
    }

    let (captured_opt, excluded_now) = read_clipboard_text_guarded();
    // 尽量恢复用户原本的纯文本剪贴板，避免划词操作意外覆盖剪贴板
    if !prev_excluded && !excluded_now {
        if let Some(prev) = previous_text.as_deref() {
            restore_clipboard_text(prev);
        }
    }
    if excluded_now {
        return None;
    }
    captured_opt.and_then(|s| normalize_captured_selection(&s))
}

#[cfg(not(windows))]
pub fn capture_selected_text() -> Option<CapturedSelection> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_selection_trims_and_truncates() {
        assert!(normalize_captured_selection("   \n\t ").is_none());
        let short = normalize_captured_selection("  你好 Deck Pane  ").unwrap();
        assert_eq!(short.text, "你好 Deck Pane");
        assert!(!short.truncated);

        let long_raw = "a".repeat(MAX_SELECTION_CHARS + 50);
        let long = normalize_captured_selection(&long_raw).unwrap();
        assert_eq!(long.text.chars().count(), MAX_SELECTION_CHARS);
        assert!(long.truncated);
    }
}
