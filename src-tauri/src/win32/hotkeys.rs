// Win32 全局热键解析与注册模块
use serde::{Deserialize, Serialize};

/// Win32 RegisterHotKey 修饰键常量定义
const MOD_ALT_BIT: u32 = 0x0001;
const MOD_CONTROL_BIT: u32 = 0x0002;
const MOD_SHIFT_BIT: u32 = 0x0004;
const MOD_WIN_BIT: u32 = 0x0008;
const MOD_NOREPEAT_BIT: u32 = 0x4000;

/// 全局快捷键配置（字段命名与前端 HotkeyConfig 保持一致，缺省字段回退默认值）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct HotkeyConfig {
    pub toggle_drawer: String,
    pub new_card: String,
    pub quick_note: String,
    pub global_search: String,
    pub toggle_command_bar: String,
    pub toggle_selection_ai: String,
}

impl Default for HotkeyConfig {
    fn default() -> Self {
        Self {
            toggle_drawer: "Shift+Space".to_string(),
            new_card: "Ctrl+Alt+N".to_string(),
            quick_note: "Ctrl+Alt+Q".to_string(),
            global_search: "Ctrl+Alt+F".to_string(),
            toggle_command_bar: "Ctrl+Alt+Space".to_string(),
            toggle_selection_ai: "Ctrl+Alt+A".to_string(),
        }
    }
}

/// 绑定动作类型枚举
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HotkeyAction {
    ToggleDrawer,
    NewCard,
    QuickNote,
    GlobalSearch,
    ToggleCommandBar,
    ToggleSelectionAi,
}

impl HotkeyAction {
    /// 获取供 Win32 RegisterHotKey 使用的整数动作 ID
    pub fn id(self) -> i32 {
        match self {
            Self::ToggleDrawer => 1,
            Self::NewCard => 2,
            Self::QuickNote => 3,
            Self::GlobalSearch => 4,
            Self::ToggleCommandBar => 5,
            Self::ToggleSelectionAi => 6,
        }
    }

    /// 根据 Win32 WM_HOTKEY 传入的 ID 还原动作类型
    pub fn from_id(id: i32) -> Option<Self> {
        match id {
            1 => Some(Self::ToggleDrawer),
            2 => Some(Self::NewCard),
            3 => Some(Self::QuickNote),
            4 => Some(Self::GlobalSearch),
            5 => Some(Self::ToggleCommandBar),
            6 => Some(Self::ToggleSelectionAi),
            _ => None,
        }
    }

    /// 获取动作对应的配置字段名称（用于错误报告）
    pub fn field_name(self) -> &'static str {
        match self {
            Self::ToggleDrawer => "toggleDrawer",
            Self::NewCard => "newCard",
            Self::QuickNote => "quickNote",
            Self::GlobalSearch => "globalSearch",
            Self::ToggleCommandBar => "toggleCommandBar",
            Self::ToggleSelectionAi => "toggleSelectionAi",
        }
    }
}

/// 全局热键监听线程生命周期句柄（支持配置重载前停止与 Drop 自动注销）
pub struct HotkeyListenerHandle {
    #[cfg(windows)]
    thread_id: u32,
    #[cfg(windows)]
    thread_handle: Option<std::thread::JoinHandle<()>>,
}

impl HotkeyListenerHandle {
    /// 主动停止热键监听线程并等待全部热键注销完成
    pub fn stop(&mut self) {
        #[cfg(windows)]
        {
            use windows::Win32::Foundation::{LPARAM, WPARAM};
            use windows::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};

            if let Some(handle) = self.thread_handle.take() {
                if self.thread_id != 0 {
                    unsafe {
                        let _ = PostThreadMessageW(self.thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
                    }
                }
                let _ = handle.join();
            }
        }
    }
}

impl Drop for HotkeyListenerHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// 将主按键名称映射为 Win32 虚拟键码（Virtual-Key Code）
fn parse_virtual_key(token: &str) -> Result<u32, String> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return Err("按键名称不能为空".to_string());
    }

    let upper = trimmed.to_ascii_uppercase();
    if upper.len() == 1 {
        let ch = upper.as_bytes()[0];
        if ch.is_ascii_uppercase() || ch.is_ascii_digit() {
            return Ok(u32::from(ch));
        }
    }

    if let Some(num_str) = upper.strip_prefix('F') {
        if let Ok(num) = num_str.parse::<u32>() {
            if (1..=24).contains(&num) {
                return Ok(0x70 + (num - 1));
            }
        }
    }

    match upper.as_str() {
        "\\" | "BACKSLASH" => Ok(0xDC),
        "/" | "SLASH" => Ok(0xBF),
        ";" | "SEMICOLON" => Ok(0xBA),
        "=" | "EQUAL" | "PLUS" => Ok(0xBB),
        "," | "COMMA" => Ok(0xBC),
        "-" | "MINUS" => Ok(0xBD),
        "." | "PERIOD" => Ok(0xBE),
        "`" | "BACKQUOTE" | "GRAVE" => Ok(0xC0),
        "[" | "BRACKETLEFT" => Ok(0xDB),
        "]" | "BRACKETRIGHT" => Ok(0xDD),
        "'" | "QUOTE" => Ok(0xDE),
        "SPACE" => Ok(0x20),
        "TAB" => Ok(0x09),
        "ENTER" | "RETURN" => Ok(0x0D),
        "ESC" | "ESCAPE" => Ok(0x1B),
        "BACKSPACE" => Ok(0x08),
        "DELETE" | "DEL" => Ok(0x2E),
        "INSERT" | "INS" => Ok(0x2D),
        "HOME" => Ok(0x24),
        "END" => Ok(0x23),
        "PAGEUP" => Ok(0x21),
        "PAGEDOWN" => Ok(0x22),
        "UP" => Ok(0x26),
        "DOWN" => Ok(0x28),
        "LEFT" => Ok(0x25),
        "RIGHT" => Ok(0x27),
        _ => Err(format!("不支持的快捷键主键: {trimmed}")),
    }
}

/// 解析快捷键配置字符串为 Win32 (modifiers, virtual_key) 组合
pub fn parse_hotkey(spec: &str) -> Result<(u32, u32), String> {
    let trimmed = spec.trim();
    if trimmed.is_empty() {
        return Err("快捷键表达式不能为空".to_string());
    }

    let parts: Vec<&str> = trimmed.split('+').map(str::trim).collect();
    if parts.iter().any(|p| p.is_empty()) {
        return Err(format!("无效的快捷键表达式: {spec}"));
    }
    if parts.len() < 2 {
        return Err(format!("快捷键必须包含修饰键与主键: {spec}"));
    }

    let mut modifiers = MOD_NOREPEAT_BIT;
    for &mod_token in &parts[..parts.len() - 1] {
        let bit = match mod_token.to_ascii_lowercase().as_str() {
            "alt" => MOD_ALT_BIT,
            "ctrl" | "control" => MOD_CONTROL_BIT,
            "shift" => MOD_SHIFT_BIT,
            "win" | "super" | "meta" => MOD_WIN_BIT,
            _ => return Err(format!("不支持的修饰键: {mod_token}")),
        };
        modifiers |= bit;
    }

    let key_token = parts[parts.len() - 1];
    let vk = parse_virtual_key(key_token)?;
    Ok((modifiers, vk))
}

impl HotkeyConfig {
    fn bindings(self, drawer_enabled: bool) -> Vec<(HotkeyAction, String)> {
        let mut bindings = vec![
            (HotkeyAction::NewCard, self.new_card),
            (HotkeyAction::QuickNote, self.quick_note),
            (HotkeyAction::GlobalSearch, self.global_search),
            (HotkeyAction::ToggleCommandBar, self.toggle_command_bar),
            (HotkeyAction::ToggleSelectionAi, self.toggle_selection_ai),
        ];
        if drawer_enabled {
            bindings.push((HotkeyAction::ToggleDrawer, self.toggle_drawer));
        }
        bindings
    }
}

/// 在独立消息循环线程注册全局热键并派发触发动作，返回句柄与失败/冲突热键列表
#[cfg(windows)]
pub fn start_hotkey_listener<F: Fn(HotkeyAction) + Send + 'static>(
    config: HotkeyConfig,
    drawer_enabled: bool,
    on_hotkey: F,
) -> Result<(HotkeyListenerHandle, Vec<String>), String> {
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, GetMessageW, TranslateMessage, MSG, WM_HOTKEY,
    };

    let bindings = config.bindings(drawer_enabled);

    let (tx, rx) = std::sync::mpsc::sync_channel::<Result<(u32, Vec<String>), String>>(1);

    let handle = std::thread::Builder::new()
        .name("deck-pane-hotkeys".to_string())
        .spawn(move || unsafe {
            let thread_id = GetCurrentThreadId();
            let mut registered_ids = Vec::new();
            let mut failed = Vec::new();

            for (action, spec) in &bindings {
                match parse_hotkey(spec) {
                    Ok((mods, vk)) => {
                        if let Err(err) =
                            RegisterHotKey(None, action.id(), HOT_KEY_MODIFIERS(mods), vk)
                        {
                            failed.push(format!(
                                "{}({spec}): 热键注册冲突或失败 ({err})",
                                action.field_name()
                            ));
                        } else {
                            registered_ids.push(action.id());
                        }
                    }
                    Err(err) => {
                        failed.push(format!("{}({spec}): {err}", action.field_name()));
                    }
                }
            }

            // 若无任何热键成功注册，直接退出线程而不空转或挂起
            if registered_ids.is_empty() {
                let _ = tx.send(Err(format!("未能注册任何全局热键: {}", failed.join("; "))));
                return;
            }

            if tx.send(Ok((thread_id, failed))).is_err() {
                for id in registered_ids {
                    let _ = UnregisterHotKey(None, id);
                }
                return;
            }

            let mut msg = MSG::default();
            // GetMessageW 返回 > 0 表示有效消息，0 为 WM_QUIT，-1 为错误
            while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                if msg.message == WM_HOTKEY {
                    if let Some(action) = HotkeyAction::from_id(msg.wParam.0 as i32) {
                        on_hotkey(action);
                    }
                }
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }

            for id in registered_ids {
                let _ = UnregisterHotKey(None, id);
            }
        })
        .map_err(|e| format!("启动全局热键监听线程失败: {e}"))?;

    match rx.recv() {
        Ok(Ok((thread_id, failed))) => Ok((
            HotkeyListenerHandle {
                thread_id,
                thread_handle: Some(handle),
            },
            failed,
        )),
        Ok(Err(err)) => {
            let _ = handle.join();
            Err(err)
        }
        Err(_) => {
            let _ = handle.join();
            Err("全局热键监听线程初始化通道意外关闭".to_string())
        }
    }
}

/// 非 Windows 平台热键监听占位实现
#[cfg(not(windows))]
pub fn start_hotkey_listener<F: Fn(HotkeyAction) + Send + 'static>(
    config: HotkeyConfig,
    drawer_enabled: bool,
    on_hotkey: F,
) -> Result<(HotkeyListenerHandle, Vec<String>), String> {
    let _ = on_hotkey;
    let bindings = config.bindings(drawer_enabled);
    let mut failed = Vec::new();
    let mut valid_count = 0usize;
    for (action, spec) in bindings {
        if let Err(err) = parse_hotkey(&spec) {
            failed.push(format!("{}({spec}): {err}", action.field_name()));
        } else {
            valid_count += 1;
        }
    }
    if valid_count == 0 {
        return Err(format!("未能注册任何全局热键: {}", failed.join("; ")));
    }
    Ok((HotkeyListenerHandle {}, failed))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_default_hotkeys_and_rejects_invalid_specs() {
        let defaults = HotkeyConfig::default();

        assert_eq!(
            parse_hotkey(&defaults.toggle_drawer).unwrap(),
            (MOD_SHIFT_BIT | MOD_NOREPEAT_BIT, 0x20)
        );
        assert_eq!(
            parse_hotkey("Alt+\\").unwrap(),
            (MOD_ALT_BIT | MOD_NOREPEAT_BIT, 0xDC)
        );

        let (mods, vk) = parse_hotkey(&defaults.new_card).expect("Ctrl+Alt+N 应解析成功");
        assert_eq!(mods, MOD_CONTROL_BIT | MOD_ALT_BIT | MOD_NOREPEAT_BIT);
        assert_eq!(vk, u32::from(b'N'));

        let (mods, vk) = parse_hotkey(&defaults.quick_note).expect("Ctrl+Alt+Q 应解析成功");
        assert_eq!(mods, MOD_CONTROL_BIT | MOD_ALT_BIT | MOD_NOREPEAT_BIT);
        assert_eq!(vk, u32::from(b'Q'));

        let (mods, vk) = parse_hotkey(&defaults.global_search).expect("Ctrl+Alt+F 应解析成功");
        assert_eq!(mods, MOD_CONTROL_BIT | MOD_ALT_BIT | MOD_NOREPEAT_BIT);
        assert_eq!(vk, u32::from(b'F'));

        let (mods, vk) =
            parse_hotkey(&defaults.toggle_command_bar).expect("Ctrl+Alt+Space 应解析成功");
        assert_eq!(mods, MOD_CONTROL_BIT | MOD_ALT_BIT | MOD_NOREPEAT_BIT);
        assert_eq!(vk, 0x20);

        assert!(defaults
            .clone()
            .bindings(true)
            .iter()
            .any(|(action, _)| *action == HotkeyAction::ToggleDrawer));
        let off = defaults.bindings(false);
        assert_eq!(off.len(), 5);
        assert!(off
            .iter()
            .all(|(action, _)| *action != HotkeyAction::ToggleDrawer));
        assert!(off
            .iter()
            .any(|(action, _)| *action == HotkeyAction::ToggleCommandBar));

        assert!(parse_hotkey("").is_err());
        assert!(parse_hotkey("Ctrl+Alt").is_err());
        assert!(parse_hotkey("Ctrl+").is_err());
        assert!(parse_hotkey("InvalidMod+N").is_err());
        assert!(parse_hotkey("Ctrl+UnknownKey").is_err());
    }

    #[test]
    fn hotkey_config_uses_defaults_for_missing_fields() {
        let partial: HotkeyConfig = serde_json::from_str(r#"{"toggleDrawer":"Alt+Space"}"#)
            .expect("部分配置反序列化应成功");
        assert_eq!(partial.toggle_drawer, "Alt+Space");
        assert_eq!(partial.new_card, "Ctrl+Alt+N");
        assert_eq!(partial.quick_note, "Ctrl+Alt+Q");
        assert_eq!(partial.global_search, "Ctrl+Alt+F");
        assert_eq!(partial.toggle_command_bar, "Ctrl+Alt+Space");
        assert_eq!(partial.toggle_selection_ai, "Ctrl+Alt+A");
    }
}
