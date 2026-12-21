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
pub(super) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Explorer 桌面视图切换桌面图标显示状态的 WM_COMMAND 参数
#[cfg(windows)]
pub(super) const CMD_TOGGLE_DESKTOP_ICONS: usize = 0x7402;

/// CF_UNICODETEXT 标准剪贴板格式常量
#[cfg(windows)]
pub(super) const CF_UNICODETEXT_FMT: u32 = 13;

/// 网页元数据抓取最大响应体大小（256 KB）
pub(super) const MAX_METADATA_BODY_BYTES: usize = 256 * 1024;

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
pub(crate) fn to_wide_null(text: &str) -> Vec<u16> {
    let mut wide: Vec<u16> = text.encode_utf16().collect();
    wide.push(0);
    wide
}

mod desktop_icons;
mod drag_copy;
mod icon_cache;
mod launch;
mod new_item;
mod system;
mod url_and_picker;

#[cfg(test)]
mod tests;

pub use desktop_icons::*;
pub use drag_copy::*;
pub use icon_cache::*;
pub use launch::*;
pub use new_item::*;
pub use system::*;
#[cfg(windows)]
pub(crate) use system::{
    alloc_hglobal_bytes, is_clipboard_history_disabled_while_open, ClipboardSession,
};
pub use url_and_picker::*;
