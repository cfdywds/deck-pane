// Tauri IPC 命令集合与应用共享状态管理
use crate::mail::ews_client;
use crate::mail::ews_client::{EwsAuth, EwsContact, EwsMessageRecord, EwsTarget};
use crate::mail::gmail_api;
use crate::mail::gmail_api::GmailMessageRecord;
use crate::mail::imap_client;
use crate::mail::imap_client::FetchedMessage;
use crate::mail::imap_client::ImapAuth;
use crate::mail::imap_client::ImapTarget;
use crate::mail::ldap_client;
use crate::mail::mime;
use crate::mail::mime::Attachment as MailAttachment;
use crate::mail::mime::InlineImage;
use crate::mail::mime::OutgoingMessage;
use crate::mail::ntlm::NtlmIdentity;
use crate::mail::oauth_gmail;
use crate::mail::presets;
use crate::mail::presets::TlsMode;
use crate::mail::smtp_client;
use crate::mail::smtp_client::SmtpCredential;
use crate::mail::smtp_client::SmtpTarget;
use crate::mail::MailCredentials;
use crate::plugins::loader::read_plugin_entry_from_plugins;
use crate::plugins::loader::scan_plugin_dirs_with_sources;
use crate::plugins::loader::LoadedPlugin;
use crate::storage::atomic_json::atomic_write_with_snapshots;
use crate::storage::clipboard_db::ClipboardDb;
use crate::storage::clipboard_db::ClipboardEntry;
use crate::storage::mail_db::normalize_mail_folder;
use crate::storage::mail_db::ContactRow;
use crate::storage::mail_db::MailAccountRow;
use crate::storage::mail_db::MailAccountSummary;
use crate::storage::mail_db::MailAttachmentData;
use crate::storage::mail_db::MailAttachmentMeta;
use crate::storage::mail_db::MailChannelSettings;
use crate::storage::mail_db::MailDb;
use crate::storage::mail_db::MailDraft;
use crate::storage::mail_db::MailMessageDetail;
use crate::storage::mail_db::MailMessageHeader;
use crate::storage::mail_db::MailMessageInput;
use crate::storage::mail_db::MailOverviewSnapshot;
use crate::storage::notes::NoteDetail;
use crate::storage::notes::NoteMeta;
use crate::storage::notes::NotesStore;
use crate::storage::paths::write_bootstrap_custom_dir;
use crate::storage::paths::DataPaths;
use crate::storage::privacy::{
    normalize_domain, normalize_protection_map, protection_enabled, PrivacySnapshot, MAIL_DOMAIN,
    VAULT_DOMAIN,
};
use crate::storage::vault::VaultMaskedEntry;
use crate::storage::vault::VaultPlainEntry;
use crate::storage::vault::VaultStore;
use crate::win32::acrylic::apply_dwm_acrylic;
use crate::win32::acrylic::read_wallpaper_path;
use crate::win32::desktop_layer::HitRect;
use crate::win32::desktop_layer::HitRegionTracker;
use crate::win32::desktop_layer::HitShape;
use crate::win32::edge_handle::compute_adjacent_edges;
use crate::win32::edge_handle::compute_drawer_bounds;
use crate::win32::edge_handle::DockEdge;
use crate::win32::edge_handle::ScreenRect;
use crate::win32::hotkeys::HotkeyConfig;
use crate::win32::shell_ops;
use crate::win32::shell_ops::DesktopShortcut;
use crate::win32::shell_ops::QuickCommandResult;
use crate::win32::shell_ops::UrlMetadata;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use serde::Deserialize;
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;
use tauri::AppHandle;
use tauri::Emitter;
use tauri::Manager;
use tauri::PhysicalPosition;
use tauri::PhysicalSize;
use tauri::Position;
use tauri::Size;
use tauri::State;
use tauri::WebviewUrl;
use tauri::WebviewWindow;
use tauri::WebviewWindowBuilder;

/// 保险箱剪贴板自动清空超时时间（秒）
pub(super) const VAULT_CLIPBOARD_CLEAR_SECS: u64 = 30;

/// 配置文件保留的最大滚动快照数
pub(super) const MAX_CONFIG_SNAPSHOTS: usize = 5;

/// 邮箱多账号并发同步的最大并发数（限制瞬时连接与内存占用）
pub(super) const MAIL_SYNC_MAX_CONCURRENCY: usize = 4;

/// 邮箱凭据在 VaultStore 中的键前缀（完整键为 `mail:<account_id>`）
pub(super) const MAIL_VAULT_KEY_PREFIX: &str = "mail:";

/// 构造邮箱凭据在保险箱中的唯一键
pub(super) fn mail_vault_key(account_id: &str) -> String {
    format!("{MAIL_VAULT_KEY_PREFIX}{account_id}")
}

/// 桌面悬浮球默认相对位置
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OrbPositionData {
    pub x_pct: f64,
    pub y_pct: f64,
}

impl Default for OrbPositionData {
    fn default() -> Self {
        Self {
            x_pct: 0.94,
            y_pct: 0.85,
        }
    }
}

/// 应用全局设置数据结构（与前端 DockSettings 契约保持一致）
/// 私密门禁设置（与前端 DockSettings.privacy 契约一致）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PrivacySettingsData {
    /// 自动锁超时（分钟），0 表示不自动锁
    pub auto_lock_minutes: u32,
    /// 失焦/切走即锁
    pub lock_on_blur: bool,
    /// 是否启用 Windows Hello
    pub hello_enabled: bool,
    /// 隐私锁保护范围（domain -> 是否启用；缺省视为启用）
    pub protection: std::collections::HashMap<String, bool>,
}

impl Default for PrivacySettingsData {
    fn default() -> Self {
        Self {
            auto_lock_minutes: 5,
            lock_on_blur: false,
            hello_enabled: true,
            protection: default_privacy_protection(),
        }
    }
}

pub(super) fn default_privacy_protection() -> std::collections::HashMap<String, bool> {
    let mut map = std::collections::HashMap::new();
    map.insert(MAIL_DOMAIN.to_string(), true);
    map.insert(VAULT_DOMAIN.to_string(), true);
    map
}

pub(super) fn default_orb_style() -> String {
    "auto".to_string()
}

pub(super) fn default_auto_mode() -> String {
    "auto".to_string()
}

/// 归一桌面控制岛覆写值：仅允许 auto / orb / bottom-dock
pub fn normalize_desktop_chrome_mode(raw: &str) -> String {
    match raw.trim() {
        "orb" => "orb".to_string(),
        "bottom-dock" => "bottom-dock".to_string(),
        _ => "auto".to_string(),
    }
}

/// 归一环境时钟开关覆写值：仅允许 auto / on / off
pub fn normalize_ambient_clock_mode(raw: &str) -> String {
    match raw.trim() {
        "on" => "on".to_string(),
        "off" => "off".to_string(),
        _ => "auto".to_string(),
    }
}

/// 全局字号缩放的合法区间与步进（与前端 clampFontScale 完全一致）
pub const FONT_SCALE_MIN: f64 = 0.85;
pub const FONT_SCALE_MAX: f64 = 1.30;

pub(super) fn default_font_scale() -> f64 {
    1.0
}

pub(super) fn default_true() -> bool {
    true
}

/// 字体家族名的最大字符数：只用于挡住手改配置塞进来的超长垃圾串
pub(super) const FONT_FAMILY_MAX_CHARS: usize = 96;

/// 归一全局字号缩放：非有限值回退 1.0，越界钳到 0.85 ~ 1.30，保留两位小数
pub fn clamp_font_scale(value: f64) -> f64 {
    if !value.is_finite() {
        return 1.0;
    }
    let rounded = (value * 100.0).round() / 100.0;
    rounded.clamp(FONT_SCALE_MIN, FONT_SCALE_MAX)
}

/// 清洗字体家族名：去首尾空白、剔除样式注入字符、限制长度
///
/// 前端会把这些值拼进 CSS `font-family`，所以这里做第二道过滤：
/// 分号 / 花括号 / 引号 / 反斜杠 / 尖括号 / 括号 / 冒号 / 逗号一律剔除，
/// 只保留字体名本身需要的字符（字母、数字、空格、连字符、下划线、点、中日韩文字等）。
pub fn sanitize_font_family(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let filtered: String = trimmed
        .chars()
        .filter(|ch| {
            if ch.is_control() {
                return false;
            }
            !matches!(
                ch,
                ';' | '{' | '}' | '"' | '\'' | '\\' | '<' | '>' | '(' | ')' | ':' | ',' | '!'
            )
        })
        .collect();
    filtered
        .trim()
        .chars()
        .take(FONT_FAMILY_MAX_CHARS)
        .collect::<String>()
        .trim()
        .to_string()
}

/// 边缘抽屉的呼出方式：热区边缘 / 全局快捷键 / 两者都启用
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DrawerTrigger {
    Edge,
    Hotkey,
    #[default]
    Both,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DockSettingsData {
    pub drawer_trigger: DrawerTrigger,
    pub theme_id: String,
    pub dock_edge: DockEdge,
    pub hover_debounce_ms: u64,
    pub hide_delay_ms: u64,
    pub fullscreen_quiet: bool,
    pub layout_locked: bool,
    pub autostart: bool,
    /// 是否允许单击打开应用、文件与快捷方式（默认 false，即双击打开）
    pub single_click_open: bool,
    /// 卡片全局透明度系数（0.35 ~ 1）
    pub card_opacity: f64,
    pub custom_data_dir: Option<String>,
    pub orb_position: OrbPositionData,
    /// 桌面悬浮控制球样式（"stack" | "radial-stack"）
    #[serde(default = "default_orb_style")]
    pub orb_style: String,
    pub hotkeys: HotkeyConfig,
    pub enabled_plugins: Vec<String>,
    pub privacy: PrivacySettingsData,
    /// 提醒相关全局设置（勿扰、默认通道、迁移标记）
    #[serde(default)]
    pub reminders: ReminderSettings,
    /// 用户选择"忽略此版本"的插件更新：插件 id → 被忽略的版本号
    #[serde(default)]
    pub ignored_plugin_versions: std::collections::BTreeMap<String, String>,
    /// 全局字体样式（空串表示跟随系统默认字体栈）
    #[serde(default)]
    pub font_family: String,
    /// 全局字号缩放（0.85 ~ 1.30，步进 0.05）
    #[serde(default = "default_font_scale")]
    pub font_scale: f64,
    /// 桌面控制岛偏好：auto（跟随主题）/ orb（悬浮球）/ bottom-dock（底部胶囊）
    #[serde(default = "default_auto_mode")]
    pub desktop_chrome_mode: String,
    /// 桌面环境时钟微件开关：auto（跟随主题）/ on / off
    #[serde(default = "default_auto_mode")]
    pub ambient_clock: String,
    /// 启动后低频静默检查应用更新开关（默认开启，24 小时冷却）
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    /// 用户点击“跳过此版本”的应用版本号（隐藏设置小红点，不屏蔽手动检查）
    #[serde(default)]
    pub ignored_app_version: Option<String>,
    /// 本地外部应用/Agent 事件接入网关开关（默认常开，仅绑 127.0.0.1 + Bearer Token 校验）
    #[serde(default = "default_true")]
    pub ingress_enabled: bool,
    /// 可选固定监听端口（>=1024；留空由系统分配空闲端口并写入 discovery 文件）
    #[serde(default)]
    pub ingress_port: Option<u16>,
    /// AI 助手全局配置
    #[serde(default)]
    pub ai: crate::ai::types::AiSettings,
    /// 老用户一次性自动开启 `builtin.ai` 的迁移完成标记（避免覆盖后续手动关闭）
    #[serde(default)]
    pub ai_builtin_migrated: bool,
}

impl Default for DockSettingsData {
    fn default() -> Self {
        Self {
            theme_id: "adaptive-clear".to_string(),
            drawer_trigger: DrawerTrigger::Both,
            dock_edge: DockEdge::Right,
            hover_debounce_ms: 120,
            hide_delay_ms: 300,
            fullscreen_quiet: true,
            layout_locked: false,
            autostart: false,
            single_click_open: false,
            card_opacity: 0.34,
            custom_data_dir: None,
            orb_position: OrbPositionData::default(),
            orb_style: default_orb_style(),
            hotkeys: HotkeyConfig::default(),
            privacy: PrivacySettingsData::default(),
            reminders: ReminderSettings::default(),
            enabled_plugins: vec![
                "builtin.themes".to_string(),
                "builtin.clipboard".to_string(),
                "builtin.todo".to_string(),
                "builtin.commands".to_string(),
                "builtin.monitor-pomodoro".to_string(),
                "builtin.desktop-organizer".to_string(),
                "builtin.mail".to_string(),
                "builtin.ai".to_string(),
            ],
            ignored_plugin_versions: Default::default(),
            font_family: String::new(),
            font_scale: default_font_scale(),
            desktop_chrome_mode: default_auto_mode(),
            ambient_clock: default_auto_mode(),
            auto_check_updates: true,
            ignored_app_version: None,
            ingress_enabled: true,
            ingress_port: None,
            ai: crate::ai::types::AiSettings::default(),
            ai_builtin_migrated: true,
        }
    }
}

impl DockSettingsData {
    /// 归一字体与桌面外观相关字段：字号钳位、字体名清洗与模式枚举校验
    ///
    /// 读盘与 save_settings 入参两处共用，保证手改配置文件或旧客户端传上来的
    /// 非法值不会落进 settings.json。
    pub fn normalize_font_settings(&mut self) {
        self.font_scale = clamp_font_scale(self.font_scale);
        self.font_family = sanitize_font_family(&self.font_family);
        self.desktop_chrome_mode = normalize_desktop_chrome_mode(&self.desktop_chrome_mode);
        self.ambient_clock = normalize_ambient_clock_mode(&self.ambient_clock);
    }
}

/// 按需采样的系统资源实时统计（隐藏态零后台轮询）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemStats {
    pub cpu_percent: f32,
    pub used_memory_mb: u64,
    pub total_memory_mb: u64,
    pub memory_percent: f32,
}

/// 系统壁纸信息（供壁纸自适应主题使用）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallpaperInfo {
    pub path: Option<String>,
}

/// 保险箱运行时会话状态（存在加密文件但未成功解密时保持锁定，严禁回退为空库覆盖磁盘文件）
pub struct VaultSession {
    pub store: Option<VaultStore>,
    pub locked_reason: Option<String>,
}

impl VaultSession {
    /// 启动时打开保险箱：文件不存在时初始化空库；文件存在但解密失败时进入锁定态
    pub fn open(vault_file: &Path, master_pw: Option<&str>) -> Self {
        if !vault_file.exists() {
            return Self {
                store: Some(VaultStore::new(vault_file.to_path_buf())),
                locked_reason: None,
            };
        }
        match VaultStore::load(vault_file, master_pw) {
            Ok(store) => Self {
                store: Some(store),
                locked_reason: None,
            },
            Err(err) => Self {
                store: None,
                locked_reason: Some(err),
            },
        }
    }

    /// 判断保险箱当前是否处于锁定状态
    pub fn is_locked(&self) -> bool {
        self.store.is_none()
    }

    /// 构造统一的锁定态错误说明
    fn format_locked_error(reason: Option<&str>) -> String {
        let detail = reason.unwrap_or("需要主密码或本地凭据验证");
        format!("保险箱已锁定，请先解锁后再操作: {detail}")
    }

    /// 获取已解锁保险箱的只读引用
    pub fn store_ref(&self) -> Result<&VaultStore, String> {
        self.store
            .as_ref()
            .ok_or_else(|| Self::format_locked_error(self.locked_reason.as_deref()))
    }

    /// 获取已解锁保险箱的可变引用
    pub fn store_mut(&mut self) -> Result<&mut VaultStore, String> {
        let err = Self::format_locked_error(self.locked_reason.as_deref());
        self.store.as_mut().ok_or(err)
    }
}

/// Tauri 全局托管应用状态
pub struct AppState {
    /// 仅记录这一次抽屉的显示位置，不修改用户的停靠边。
    drawer_centered: std::sync::atomic::AtomicBool,
    pub paths: DataPaths,
    pub bootstrap_file: PathBuf,
    pub notes: Mutex<NotesStore>,
    pub clipboard: Mutex<ClipboardDb>,
    pub mail_db: Mutex<MailDb>,
    pub reminders: Mutex<crate::reminders::ReminderStore>,
    /// 外部/即时提醒唤醒信号：投递即时事件后立即唤醒调度循环
    pub reminder_wakeup: Arc<tokio::sync::Notify>,
    pub sys_monitor: Mutex<shell_ops::SystemMonitor>,
    pub vault: Mutex<VaultSession>,
    pub hit_tracker: HitRegionTracker,
    pub cards_write_lock: Mutex<()>,
    /// 卡片状态单调版本号（用于增量事件 state:card-patched 乱序保护）
    pub cards_rev: std::sync::atomic::AtomicU64,
    pub plugins: Mutex<Vec<LoadedPlugin>>,
    pub master_password: Mutex<Option<String>>,
    pub privacy: Mutex<crate::storage::privacy::PrivacyState>,
    pub icon_flag_file: PathBuf,
    /// 进行中的插件安装任务（包名 → 取消标志）
    pub plugin_installs:
        Mutex<std::collections::HashMap<String, Arc<std::sync::atomic::AtomicBool>>>,
}

impl AppState {
    /// 构建应用状态实例
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        paths: DataPaths,
        bootstrap_file: PathBuf,
        notes: NotesStore,
        clipboard: ClipboardDb,
        mail_db: MailDb,
        reminders: crate::reminders::ReminderStore,
        vault: VaultSession,
        hit_tracker: HitRegionTracker,
        plugins: Vec<LoadedPlugin>,
    ) -> Self {
        let icon_flag_file = paths.config_dir.join("desktop_icons_hidden.flag");
        let sys_monitor = shell_ops::SystemMonitor::new();
        Self {
            drawer_centered: std::sync::atomic::AtomicBool::new(false),
            paths,
            bootstrap_file,
            notes: Mutex::new(notes),
            clipboard: Mutex::new(clipboard),
            mail_db: Mutex::new(mail_db),
            reminders: Mutex::new(reminders),
            reminder_wakeup: Arc::new(tokio::sync::Notify::new()),
            sys_monitor: Mutex::new(sys_monitor),
            vault: Mutex::new(vault),
            hit_tracker,
            cards_write_lock: Mutex::new(()),
            cards_rev: std::sync::atomic::AtomicU64::new(1),
            plugins: Mutex::new(plugins),
            master_password: Mutex::new(None),
            privacy: Mutex::new(crate::storage::privacy::PrivacyState::default()),
            icon_flag_file,
            plugin_installs: Mutex::new(std::collections::HashMap::new()),
        }
    }

    /// 返回保险箱锁定原因（未锁定时为空）
    pub fn mail_locked_reason(&self) -> Option<String> {
        self.vault
            .lock()
            .ok()
            .and_then(|guard| guard.locked_reason.clone())
    }

    /// 读取邮箱账号的加密凭据（保险箱锁定时返回锁定错误）
    pub fn read_mail_credentials_optional(
        &self,
        account_id: &str,
    ) -> Result<Option<MailCredentials>, String> {
        let guard = self
            .vault
            .lock()
            .map_err(|_| "保险箱状态锁已损坏".to_string())?;
        read_mail_credentials_from_vault(&guard, account_id)
    }

    /// 读取邮箱账号的加密凭据（缺失时返回可读错误提示）
    pub fn read_mail_credentials(&self, account_id: &str) -> Result<MailCredentials, String> {
        self.read_mail_credentials_optional(account_id)?
            .ok_or_else(|| "未找到该账号的加密凭据，请重新填写密码或重新授权".to_string())
    }

    /// 将邮箱凭据加密写入保险箱（锁定状态下严禁写入或覆盖）
    pub fn save_mail_credentials(
        &self,
        account: &MailAccountRow,
        credentials: &MailCredentials,
    ) -> Result<(), String> {
        let master_pw = self
            .master_password
            .lock()
            .map_err(|_| "主密码状态锁已损坏".to_string())?
            .clone();
        let mut guard = self
            .vault
            .lock()
            .map_err(|_| "保险箱状态锁已损坏".to_string())?;
        write_mail_credentials_to_vault(&mut guard, master_pw.as_deref(), account, credentials)
    }

    /// 删除邮箱账号的加密凭据（锁定状态下拒绝删除）
    pub fn delete_mail_credentials(&self, account_id: &str) -> Result<bool, String> {
        let master_pw = self
            .master_password
            .lock()
            .map_err(|_| "主密码状态锁已损坏".to_string())?
            .clone();
        let mut guard = self
            .vault
            .lock()
            .map_err(|_| "保险箱状态锁已损坏".to_string())?;
        let key = mail_vault_key(account_id);
        guard.store_mut()?.remove_entry(&key, master_pw.as_deref())
    }

    /// 列出脱敏后的保险箱条目（锁定状态下拒绝访问）
    pub fn list_vault_entries_inner(&self) -> Result<Vec<VaultMaskedEntry>, String> {
        let guard = self
            .vault
            .lock()
            .map_err(|_| "保险箱状态锁已损坏".to_string())?;
        Ok(guard.store_ref()?.list_masked())
    }

    /// 新增或更新保险箱条目并落盘（锁定状态下严禁写入或覆盖 secrets.enc）
    pub fn upsert_vault_entry_inner(&self, mut entry: VaultPlainEntry) -> Result<(), String> {
        let master_pw = self
            .master_password
            .lock()
            .map_err(|_| "主密码状态锁已损坏".to_string())?
            .clone();
        let mut guard = self
            .vault
            .lock()
            .map_err(|_| "保险箱状态锁已损坏".to_string())?;
        let store = guard.store_mut()?;
        // 编辑场景：secret 留空表示沿用原密钥；source 未指定时沿用原来源，新建默认为手填
        if let Some(existing) = store.find_entry(&entry.id) {
            if entry.secret.trim().is_empty() {
                entry.secret = existing.secret.clone();
            }
            if entry.source.is_none() {
                entry.source = existing.source.clone();
            }
        }
        if entry.source.is_none() {
            entry.source = Some("manual".to_string());
        }
        store.upsert_entry(entry, master_pw.as_deref())
    }

    /// 删除指定保险箱条目（锁定状态下拒绝删除）
    pub fn delete_vault_entry_inner(&self, id: &str) -> Result<bool, String> {
        let master_pw = self
            .master_password
            .lock()
            .map_err(|_| "主密码状态锁已损坏".to_string())?
            .clone();
        let mut guard = self
            .vault
            .lock()
            .map_err(|_| "保险箱状态锁已损坏".to_string())?;
        guard.store_mut()?.remove_entry(id, master_pw.as_deref())
    }

    /// 读取指定保险箱条目完整信息（锁定状态下拒绝访问）
    pub fn reveal_vault_entry_inner(&self, id: &str) -> Result<VaultPlainEntry, String> {
        let guard = self
            .vault
            .lock()
            .map_err(|_| "保险箱状态锁已损坏".to_string())?;
        guard
            .store_ref()?
            .find_entry(id)
            .cloned()
            .ok_or_else(|| "未找到对应的保险箱条目".to_string())
    }

    /// 读取指定保险箱条目明文（锁定状态下拒绝访问）
    pub fn reveal_vault_secret_inner(&self, id: &str) -> Result<String, String> {
        let guard = self
            .vault
            .lock()
            .map_err(|_| "保险箱状态锁已损坏".to_string())?;
        guard
            .store_ref()?
            .reveal_secret(id)
            .ok_or_else(|| "未找到对应的保险箱条目".to_string())
    }

    /// 使用可选主密码解锁保险箱并同步会话密码
    pub fn unlock_vault_inner(&self, master_password: Option<String>) -> Result<(), String> {
        let mut pw_guard = self
            .master_password
            .lock()
            .map_err(|_| "主密码状态锁已损坏".to_string())?;
        let mut vault_guard = self
            .vault
            .lock()
            .map_err(|_| "保险箱状态锁已损坏".to_string())?;

        if !self.paths.vault_file.exists() {
            if vault_guard.store.is_none() {
                vault_guard.store = Some(VaultStore::new(self.paths.vault_file.clone()));
            }
            vault_guard.locked_reason = None;
            *pw_guard = master_password;
            return Ok(());
        }

        match VaultStore::load(&self.paths.vault_file, master_password.as_deref()) {
            Ok(store) => {
                vault_guard.store = Some(store);
                vault_guard.locked_reason = None;
                *pw_guard = master_password;
                Ok(())
            }
            Err(err) => {
                if vault_guard.store.is_none() {
                    vault_guard.locked_reason = Some(err.clone());
                }
                Err(err)
            }
        }
    }
}

mod ai;
mod ai_extras;
mod ai_phase3;
mod bus_reminder;
mod desktop_shell;
mod mail_accounts;
mod mail_drafts_contacts;
mod mail_helpers;
mod mail_send;
mod mail_sync;
mod plugins_market;
mod storage;
mod window_privacy;
mod workspace;

#[cfg(test)]
mod tests;

pub use ai::*;
pub use ai_extras::*;
pub use ai_phase3::*;
pub use bus_reminder::*;
pub use desktop_shell::*;
pub use mail_accounts::*;
pub use mail_drafts_contacts::*;
pub use mail_helpers::*;
pub use mail_send::*;
pub use mail_sync::*;
pub use plugins_market::*;
pub use storage::*;
pub use window_privacy::*;
pub use workspace::*;
