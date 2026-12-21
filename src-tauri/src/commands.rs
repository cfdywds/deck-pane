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
use crate::plugins::loader::scan_plugin_dirs;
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
use crate::win32::clipboard_image;
use crate::win32::clipboard_watcher;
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
const VAULT_CLIPBOARD_CLEAR_SECS: u64 = 30;

/// 配置文件保留的最大滚动快照数
const MAX_CONFIG_SNAPSHOTS: usize = 5;

/// 邮箱多账号并发同步的最大并发数（限制瞬时连接与内存占用）
const MAIL_SYNC_MAX_CONCURRENCY: usize = 4;

/// 邮箱凭据在 VaultStore 中的键前缀（完整键为 `mail:<account_id>`）
const MAIL_VAULT_KEY_PREFIX: &str = "mail:";

/// 构造邮箱凭据在保险箱中的唯一键
fn mail_vault_key(account_id: &str) -> String {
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

fn default_privacy_protection() -> std::collections::HashMap<String, bool> {
    let mut map = std::collections::HashMap::new();
    map.insert(MAIL_DOMAIN.to_string(), true);
    map.insert(VAULT_DOMAIN.to_string(), true);
    map
}

fn default_orb_style() -> String {
    "auto".to_string()
}

fn default_auto_mode() -> String {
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

fn default_font_scale() -> f64 {
    1.0
}

fn default_true() -> bool {
    true
}

/// 字体家族名的最大字符数：只用于挡住手改配置塞进来的超长垃圾串
const FONT_FAMILY_MAX_CHARS: usize = 96;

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
    /// 本地外部应用/Agent 事件接入网关开关（默认关闭，关闭时不占端口、零后台任务）
    #[serde(default)]
    pub ingress_enabled: bool,
    /// 可选固定监听端口（>=1024；留空由系统分配空闲端口并写入 discovery 文件）
    #[serde(default)]
    pub ingress_port: Option<u16>,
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
            ],
            ignored_plugin_versions: Default::default(),
            font_family: String::new(),
            font_scale: default_font_scale(),
            desktop_chrome_mode: default_auto_mode(),
            ambient_clock: default_auto_mode(),
            auto_check_updates: true,
            ignored_app_version: None,
            ingress_enabled: false,
            ingress_port: None,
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

/// 将邮箱凭据载荷整体加密写入保险箱（键约定 `mail:<account_id>`）
pub fn write_mail_credentials_to_vault(
    vault: &mut VaultSession,
    master_pw: Option<&str>,
    account: &MailAccountRow,
    credentials: &MailCredentials,
) -> Result<(), String> {
    let payload = credentials.encode()?;
    let store = vault.store_mut()?;
    store.upsert_entry(
        VaultPlainEntry {
            id: mail_vault_key(&account.id),
            label: account.label.clone(),
            host: account.imap_host.clone(),
            username: account.username.clone(),
            secret: payload,
            // 标记为邮箱卡片联动写入，前端据此打标签并限制直接编辑
            source: Some("mail".to_string()),
        },
        master_pw,
    )
}

/// 从保险箱读取并解密邮箱凭据（锁定状态下拒绝读取，条目不存在时返回 `Ok(None)`）
pub fn read_mail_credentials_from_vault(
    vault: &VaultSession,
    account_id: &str,
) -> Result<Option<MailCredentials>, String> {
    let store = vault.store_ref()?;
    match store.reveal_secret(&mail_vault_key(account_id)) {
        Some(payload) => MailCredentials::decode(&payload).map(Some),
        None => Ok(None),
    }
}

/// 未保存账号的连接测试入参（授权码仅用于本次测试，绝不落盘、绝不回传）
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailConnectionDraft {
    pub provider: String,
    #[serde(default)]
    pub protocol: Option<String>,
    pub email: String,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub imap_host: Option<String>,
    #[serde(default)]
    pub imap_port: Option<u16>,
    #[serde(default)]
    pub tls_mode: Option<String>,
    pub auth_type: String,
    #[serde(default)]
    pub secret: Option<String>,
}

/// 邮箱账号新增/修改入参（`secret` 等敏感字段仅单向上行，绝不回传前端）
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailAccountInput {
    #[serde(default)]
    pub id: Option<String>,
    pub provider: String,
    #[serde(default)]
    pub protocol: Option<String>,
    pub label: String,
    pub email: String,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub imap_host: Option<String>,
    #[serde(default)]
    pub imap_port: Option<u16>,
    #[serde(default)]
    pub tls_mode: Option<String>,
    pub auth_type: String,
    #[serde(default)]
    pub webmail_url: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub secret: Option<String>,
    #[serde(default)]
    pub oauth_client_id: Option<String>,
    #[serde(default)]
    pub oauth_client_secret: Option<String>,
}

/// 邮箱总览响应（附保险箱锁定状态，锁定期间仍可读取本地脱敏缓存）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailOverviewResponse {
    pub accounts: Vec<MailAccountSummary>,
    pub messages: Vec<MailMessageHeader>,
    pub total_unread: u32,
    pub locked: bool,
    pub locked_reason: Option<String>,
}

impl MailOverviewResponse {
    /// 由本地快照构造响应，并标记保险箱是否处于锁定状态
    fn from_snapshot(snapshot: MailOverviewSnapshot, locked_reason: Option<String>) -> Self {
        Self {
            locked: locked_reason.is_some(),
            locked_reason,
            accounts: snapshot.accounts,
            messages: snapshot.messages,
            total_unread: snapshot.total_unread,
        }
    }
}

/// Gmail OAuth2 授权结果（仅回传已授权邮箱地址，绝不回传任何 Token）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GmailOAuthResult {
    pub email: String,
    pub authorized: bool,
}

/// 读取本地指定文件夹（`inbox` / `sent`）的邮箱总览快照（私密锁定时仅回传未读汇总与账号状态，严禁下发正文头元数据）
fn build_mail_overview_in_folder(
    state: &AppState,
    limit: u32,
    folder: Option<&str>,
) -> Result<MailOverviewResponse, String> {
    let limit_per_account = presets::normalize_fetch_limit(limit) as usize;
    let folder = normalize_mail_folder(folder);
    let mut snapshot = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.query_overview_in_folder(limit_per_account, folder)?
    };
    if mail_privacy_locked(state) {
        snapshot.messages.clear();
    }
    Ok(MailOverviewResponse::from_snapshot(
        snapshot,
        state.mail_locked_reason(),
    ))
}

/// 从账号记录构造 IMAP 连接参数
fn build_imap_target(account: &MailAccountRow) -> ImapTarget {
    ImapTarget {
        provider: account.provider.clone(),
        email: account.email.clone(),
        username: account.username.clone(),
        host: account.imap_host.clone(),
        port: account.imap_port,
        tls_mode: TlsMode::parse(&account.tls_mode),
    }
}

/// Gmail OAuth2 短期 Access Token 提前刷新余量（秒）
const GMAIL_TOKEN_REFRESH_MARGIN_SECS: u64 = 90;

/// 内存中缓存的 Gmail Access Token（仅驻留进程内存，绝不落盘）
#[derive(Clone)]
struct CachedGmailToken {
    access_token: String,
    expires_at: std::time::Instant,
    refresh_token_hash: u64,
}

static GMAIL_TOKEN_CACHE: std::sync::OnceLock<
    Mutex<std::collections::HashMap<String, CachedGmailToken>>,
> = std::sync::OnceLock::new();

fn gmail_token_cache() -> &'static Mutex<std::collections::HashMap<String, CachedGmailToken>> {
    GMAIL_TOKEN_CACHE.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

fn hash_refresh_token(refresh_token: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in refresh_token.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// 失效指定账号在内存中的 Gmail Access Token 缓存（用于重新授权、删除账号或收到 401 时）
fn invalidate_gmail_token_cache(account_id: &str) {
    if let Ok(mut guard) = gmail_token_cache().lock() {
        guard.remove(account_id);
    }
}

/// 按账号认证方式解析 IMAP 凭据（Gmail OAuth2 优先命中内存缓存，过期前 90 秒自动刷新）
fn resolve_imap_auth(
    account: &MailAccountRow,
    credentials: &MailCredentials,
) -> Result<ImapAuth, String> {
    if account.auth_type == "oauth2" {
        let (access_token, _) = resolve_gmail_access_token_cached(&account.id, credentials, false)?;
        Ok(ImapAuth::oauth2(access_token))
    } else {
        let password = credentials
            .password
            .clone()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "未保存邮箱密码或 IMAP 授权码，请重新填写".to_string())?;
        Ok(ImapAuth::password(password))
    }
}

/// 获取 Gmail OAuth2 短期 Access Token（按账号内存缓存，过期前 90 秒自动刷新；
/// 若 Google 轮换返回新的 `refresh_token`，一并返回供上层加密回写保险箱）
fn resolve_gmail_access_token_cached(
    account_id: &str,
    credentials: &MailCredentials,
    force_refresh: bool,
) -> Result<(String, Option<String>), String> {
    let refresh_token = credentials
        .oauth_refresh_token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "Gmail 账号缺少 OAuth2 刷新令牌，请重新完成浏览器授权".to_string())?;
    let client_id = credentials
        .oauth_client_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "缺少 Google OAuth Client ID，请重新完成浏览器授权".to_string())?;
    let rt_hash = hash_refresh_token(refresh_token);

    if !force_refresh && !account_id.is_empty() {
        if let Ok(guard) = gmail_token_cache().lock() {
            if let Some(cached) = guard.get(account_id) {
                if cached.refresh_token_hash == rt_hash
                    && std::time::Instant::now() < cached.expires_at
                {
                    return Ok((cached.access_token.clone(), None));
                }
            }
        }
    }

    let tokens = oauth_gmail::refresh_access_token(
        client_id,
        credentials.oauth_client_secret.as_deref(),
        refresh_token,
    )?;
    let rotated_refresh = tokens
        .refresh_token
        .filter(|new_rt| !new_rt.trim().is_empty() && new_rt.trim() != refresh_token);
    let effective_hash = rotated_refresh
        .as_deref()
        .map(hash_refresh_token)
        .unwrap_or(rt_hash);
    let ttl = tokens
        .expires_in
        .saturating_sub(GMAIL_TOKEN_REFRESH_MARGIN_SECS);
    if ttl > 0 && !account_id.is_empty() {
        if let Ok(mut guard) = gmail_token_cache().lock() {
            guard.insert(
                account_id.to_string(),
                CachedGmailToken {
                    access_token: tokens.access_token.clone(),
                    expires_at: std::time::Instant::now() + std::time::Duration::from_secs(ttl),
                    refresh_token_hash: effective_hash,
                },
            );
        }
    }
    Ok((tokens.access_token, rotated_refresh))
}

/// 将 OAuth2 令牌刷新错误归类为结构化 `GmailApiError`（区分配置缺失、网络故障与授权失败）
fn classify_gmail_token_refresh_error(message: String) -> gmail_api::GmailApiError {
    if message.contains("Client ID") {
        return gmail_api::GmailApiError {
            kind: gmail_api::GmailApiErrorKind::Config,
            status: None,
            message,
            retryable: false,
        };
    }
    let is_network = message.contains("初始化 HTTP 客户端失败")
        || (message.contains("刷新 Gmail Access Token 失败:") && !message.contains("HTTP 4"));
    gmail_api::GmailApiError {
        kind: if is_network {
            gmail_api::GmailApiErrorKind::Network
        } else {
            gmail_api::GmailApiErrorKind::Auth
        },
        status: None,
        message,
        retryable: is_network,
    }
}

/// 统一执行需要 Gmail Access Token 的 REST API 调用：
/// 先命中内存缓存，遇到 HTTP 401 时立即失效缓存、强刷一次令牌并重试。
fn run_with_gmail_api_token<T, F>(
    account_id: &str,
    credentials: &MailCredentials,
    mut op: F,
) -> Result<(T, Option<String>), gmail_api::GmailApiError>
where
    F: FnMut(&str) -> Result<T, gmail_api::GmailApiError>,
{
    let (token, mut rotated) = resolve_gmail_access_token_cached(account_id, credentials, false)
        .map_err(classify_gmail_token_refresh_error)?;
    match op(&token) {
        Ok(value) => Ok((value, rotated)),
        Err(err) if err.is_unauthorized() => {
            invalidate_gmail_token_cache(account_id);
            let (fresh_token, fresh_rotated) =
                resolve_gmail_access_token_cached(account_id, credentials, true)
                    .map_err(classify_gmail_token_refresh_error)?;
            if fresh_rotated.is_some() {
                rotated = fresh_rotated;
            }
            let value = op(&fresh_token)?;
            Ok((value, rotated))
        }
        Err(err) => Err(err),
    }
}

/// 当 Google 轮换返回新的 `refresh_token` 时加密回写凭据保险箱（静默落盘，不阻断主流程）
fn persist_rotated_gmail_refresh_token(
    state: &AppState,
    account: &MailAccountRow,
    credentials: &MailCredentials,
    rotated_refresh_token: Option<String>,
) {
    let Some(new_rt) = rotated_refresh_token else {
        return;
    };
    let mut updated = credentials.clone();
    updated.oauth_refresh_token = Some(new_rt);
    let _ = state.save_mail_credentials(account, &updated);
}

/// 判断账号是否采用 Gmail REST API（纯 HTTPS 443，绕开代理节点对 993/465 邮件端口的封禁）
fn is_gmail_api_account(account: &MailAccountRow) -> bool {
    account.provider.eq_ignore_ascii_case("gmail")
        && account.auth_type.eq_ignore_ascii_case("oauth2")
}

/// 归一化协议标识（当前仅企业邮箱支持 `exchange`，其余统一为 `imap`）
fn normalize_account_protocol(raw: Option<&str>, provider: &str) -> String {
    if provider.eq_ignore_ascii_case("enterprise")
        && raw.is_some_and(|value| value.trim().eq_ignore_ascii_case("exchange"))
    {
        "exchange".to_string()
    } else {
        "imap".to_string()
    }
}

/// 判断账号是否采用 Exchange (EWS) 协议
fn is_exchange_account(account: &MailAccountRow) -> bool {
    account.protocol.eq_ignore_ascii_case("exchange")
}

/// 构造 Exchange (EWS) 连接目标
fn build_ews_target(account: &MailAccountRow) -> Result<EwsTarget, String> {
    ews_client::parse_ews_target_with_tls(&account.imap_host, account.imap_port, &account.tls_mode)
}

/// 解析 Exchange (EWS) 认证凭据（与 IMAP 共用保险箱中的同一条密码凭据）
fn resolve_ews_auth(
    account: &MailAccountRow,
    credentials: &MailCredentials,
) -> Result<EwsAuth, String> {
    let password = credentials
        .password
        .clone()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "未保存 Exchange 账号密码，请重新填写".to_string())?;
    let login = if account.username.trim().is_empty() {
        account.email.clone()
    } else {
        account.username.clone()
    };
    let auth_type = if account.auth_type.eq_ignore_ascii_case("basic") {
        "basic".to_string()
    } else {
        "ntlm".to_string()
    };
    Ok(EwsAuth {
        login,
        password,
        auth_type,
    })
}

/// 将 IMAP 拉取结果转换为可写入 SQLite 的邮件头缓存
fn to_message_input(message: &FetchedMessage) -> MailMessageInput {
    MailMessageInput {
        uid: message.uid,
        remote_id: String::new(),
        message_id: message.message_id.clone(),
        subject: message.subject.clone(),
        sender: message.sender.clone(),
        recipients: message.recipients.clone(),
        cc: message.cc.clone(),
        snippet: message.snippet.clone(),
        date_ts: message.date_ts,
        date_display: message.date_display.clone(),
        seen: message.seen,
    }
}

/// 将 Exchange (EWS) 拉取记录转换为可写入 SQLite 的邮件头缓存
fn ews_to_message_input(record: &EwsMessageRecord) -> MailMessageInput {
    let mut input = to_message_input(&record.header);
    input.remote_id = record.remote_id.clone();
    input
}

/// 将 Gmail REST API 拉取记录转换为可写入 SQLite 的邮件头缓存
fn gmail_to_message_input(record: &GmailMessageRecord) -> MailMessageInput {
    let mut input = to_message_input(&record.header);
    input.remote_id = record.remote_id.clone();
    input
}

/// 将 Exchange EWS 联系人转换为本地通讯录落库行
fn ews_contact_to_row(
    account_id: &str,
    contact: &EwsContact,
    source: &str,
    now: i64,
) -> ContactRow {
    ContactRow {
        id: format!("{account_id}:{}", contact.email.to_ascii_lowercase()),
        account_id: account_id.to_string(),
        email: contact.email.clone(),
        display_name: contact.display_name.clone(),
        department: contact.department.clone(),
        title: contact.title.clone(),
        phone: contact.phone.clone(),
        mobile: contact.mobile.clone(),
        office: contact.office.clone(),
        source: source.to_string(),
        usn: None,
        hit_count: 0,
        updated_at: now,
    }
}

/// 判断正文缓存是否需要重新拉取：未缓存、尚未写过附件元数据，或缓存 HTML 仍残留无法渲染的 `cid:` 内嵌图片引用
fn mail_body_needs_refresh(detail: &MailMessageDetail) -> bool {
    if !detail.attachments_cached {
        return true;
    }
    match (detail.body_text.as_deref(), detail.body_html.as_deref()) {
        (None, None) => true,
        (_, Some(html)) => html.contains("cid:"),
        _ => false,
    }
}

/// 按本地通讯录映射把裸邮箱补全为 `显示名 <邮箱>`，避免已发送即时回显退化为纯账号
fn format_recipients_with_contacts(
    raw_list: &[String],
    contact_names: &std::collections::HashMap<String, String>,
) -> String {
    raw_list
        .iter()
        .map(|entry| entry.trim())
        .filter(|entry| !entry.is_empty())
        .map(|entry| {
            if entry.contains('<') && entry.contains('>') {
                return entry.to_string();
            }
            let key = entry.to_ascii_lowercase();
            if let Some(name) = contact_names.get(&key) {
                let clean = name.trim();
                if !clean.is_empty() && !clean.eq_ignore_ascii_case(entry) {
                    return format!("{clean} <{entry}>");
                }
            }
            entry.to_string()
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// 将刚发出的邮件构造为本地「已发送」缓存输入项（后续同步服务端时会按 Message-ID 或主题时间窗口去重替换）
fn build_local_sent_input(
    account: &MailAccountRow,
    message_id: &str,
    request: &SendMailRequest,
    accepted_recipients: &[String],
    contact_names: &std::collections::HashMap<String, String>,
    now: i64,
) -> MailMessageInput {
    let mut hash: u32 = 2_166_136_261;
    for byte in message_id.as_bytes() {
        hash ^= *byte as u32;
        hash = hash.wrapping_mul(16_777_619);
    }
    let synthetic_uid = hash | 0x8000_0000;
    let sender = if account.label.trim().is_empty() {
        account.email.clone()
    } else {
        format!("{} <{}>", account.label.trim(), account.email.trim())
    };
    let recipient_list = if !request.to.is_empty() {
        request.to.as_slice()
    } else {
        accepted_recipients
    };
    let recipients = format_recipients_with_contacts(recipient_list, contact_names);
    let cc = format_recipients_with_contacts(&request.cc, contact_names);
    let plain_for_snippet =
        if request.body_text.trim().is_empty() && !request.body_html.trim().is_empty() {
            mime::html_to_text(&request.body_html)
        } else {
            request.body_text.clone()
        };
    let snippet: String = plain_for_snippet
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(120)
        .collect();
    let date_display = chrono::Local::now().format("%Y-%m-%d %H:%M").to_string();
    MailMessageInput {
        uid: synthetic_uid,
        remote_id: "__local_sent__".to_string(),
        message_id: Some(message_id.to_string()),
        subject: if request.subject.trim().is_empty() {
            "(无主题)".to_string()
        } else {
            request.subject.trim().to_string()
        },
        sender,
        recipients,
        cc,
        snippet,
        date_ts: now,
        date_display,
        seen: true,
    }
}

/// 读取当前 Unix 秒级时间戳
fn current_unix_seconds() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

/// 归一化邮箱账号显示别名（留空时回退至服务商默认名称）
fn resolve_account_label(input_label: &str, preset: &presets::ProviderPreset) -> String {
    let trimmed = input_label.trim();
    if trimmed.is_empty() {
        preset.label.to_string()
    } else {
        trimmed.to_string()
    }
}

/// 列出全部已绑定邮箱账号（脱敏摘要，不含任何凭据）
#[tauri::command]
pub fn list_mail_accounts(state: State<'_, AppState>) -> Result<Vec<MailAccountSummary>, String> {
    let db = state
        .mail_db
        .lock()
        .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
    let mut summaries: Vec<MailAccountSummary> = Vec::new();
    for account in db.list_accounts()? {
        let unread = db.count_unread(&account.id)?;
        summaries.push(account.to_summary(unread));
    }
    Ok(summaries)
}

/// 新增或更新邮箱账号（凭据加密写入保险箱，元数据写入 SQLite）
#[tauri::command]
pub fn upsert_mail_account(
    app: AppHandle,
    state: State<'_, AppState>,
    input: MailAccountInput,
) -> Result<MailAccountSummary, String> {
    let preset = presets::preset_for(&input.provider);
    let email = input.email.trim().to_string();
    if email.is_empty() {
        return Err("邮箱地址不能为空".to_string());
    }
    let account_id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            format!("mail-{nanos}")
        });

    let protocol = normalize_account_protocol(input.protocol.as_deref(), preset.provider_id);
    let (imap_host, imap_port, tls_mode, auth_type) = if protocol == "exchange" {
        let raw_host = input
            .imap_host
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| "请填写 Exchange 服务器地址（如 mail.company.com）".to_string())?;
        let tls_mode = if input
            .tls_mode
            .as_deref()
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("ssl_no_host"))
        {
            "ssl_no_host".to_string()
        } else {
            "ssl".to_string()
        };
        let parsed = ews_client::parse_ews_target_with_tls(
            raw_host,
            input.imap_port.unwrap_or(ews_client::DEFAULT_EWS_PORT),
            &tls_mode,
        )?;
        let auth_type = if input.auth_type.trim().eq_ignore_ascii_case("basic") {
            "basic".to_string()
        } else {
            "ntlm".to_string()
        };
        (parsed.host, parsed.port, tls_mode, auth_type)
    } else {
        let tls_mode = input
            .tls_mode
            .as_deref()
            .map(TlsMode::parse)
            .unwrap_or(preset.tls_mode);
        let imap_host = input
            .imap_host
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .or_else(|| (!preset.imap_host.is_empty()).then(|| preset.imap_host.to_string()))
            .ok_or_else(|| "请填写企业邮箱的 IMAP 主机地址（如 mail.company.com）".to_string())?;
        let imap_port = input
            .imap_port
            .filter(|port| *port > 0)
            .unwrap_or(tls_mode.default_port());
        let auth_type =
            if input.auth_type.trim().eq_ignore_ascii_case("oauth2") && preset.supports_oauth {
                "oauth2".to_string()
            } else {
                "password".to_string()
            };
        (imap_host, imap_port, tls_mode.id().to_string(), auth_type)
    };
    let webmail_url = {
        let resolved =
            presets::resolve_webmail_url(preset.provider_id, input.webmail_url.as_deref());
        if resolved.is_empty() && preset.provider_id == "enterprise" {
            presets::infer_webmail_url_from_email(&email).unwrap_or_default()
        } else {
            resolved
        }
    };
    let color = input
        .color
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| preset.color_hex.to_string());
    let username = input
        .username
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| email.clone());

    let existing = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
    };

    // 合并凭据：未提交新密文时保留既有加密凭据，避免编辑别名时丢失密码
    let mut credentials = state
        .read_mail_credentials_optional(&account_id)?
        .unwrap_or_default();
    if let Some(secret) = input
        .secret
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        credentials.password = Some(secret.to_string());
    }
    if let Some(client_id) = input
        .oauth_client_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        credentials.oauth_client_id = Some(client_id.to_string());
    }
    if let Some(client_secret) = input
        .oauth_client_secret
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        credentials.oauth_client_secret = Some(client_secret.to_string());
    }
    if auth_type != "oauth2" && !credentials.has_password() {
        return Err("请填写邮箱密码或授权码（将加密保存至本地保险箱）".to_string());
    }

    let row = MailAccountRow {
        id: account_id.clone(),
        provider: preset.provider_id.to_string(),
        protocol,
        label: resolve_account_label(&input.label, &preset),
        email,
        username,
        imap_host,
        imap_port,
        tls_mode,
        auth_type,
        webmail_url,
        color,
        enabled: input.enabled.unwrap_or(true),
        last_sync_at: existing.as_ref().and_then(|item| item.last_sync_at),
        last_error: existing.as_ref().and_then(|item| item.last_error.clone()),
        sort_order: existing
            .as_ref()
            .map(|item| item.sort_order)
            .unwrap_or_else(current_unix_seconds),
    };

    // 先写加密凭据：保险箱锁定时立即拒绝，避免元数据与凭据状态不一致
    state.save_mail_credentials(&row, &credentials)?;
    invalidate_gmail_token_cache(&row.id);

    let summary = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.upsert_account(&row)?;
        if let Some(mut channel) = db.get_channel_settings(&row.id)? {
            let old_username = existing.as_ref().map(|item| item.username.as_str());
            let mut changed = false;
            if channel.smtp_login.trim().is_empty()
                || old_username.is_some_and(|old| channel.smtp_login.trim() == old)
            {
                channel.smtp_login = row.username.clone();
                changed = true;
            }
            if channel.ldap_bind_name.trim().is_empty()
                || old_username.is_some_and(|old| channel.ldap_bind_name.trim() == old)
            {
                channel.ldap_bind_name = row.username.clone();
                changed = true;
            }
            if changed {
                db.save_channel_settings(&channel)?;
            }
        }
        row.to_summary(db.count_unread(&row.id)?)
    };
    let _ = app.emit("state:mail-updated", ());
    // 凭据以 mail:<id> 写入保险箱，必须同时通知保险箱卡片刷新（双态同步）
    let _ = app.emit("state:vault-updated", ());
    Ok(summary)
}

/// 删除邮箱账号与其本地缓存，并同步清理保险箱中的加密凭据
#[tauri::command]
pub fn delete_mail_account(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
) -> Result<(), String> {
    // 先删凭据：保险箱锁定时中止操作，避免留下无法清理的残留密文
    state.delete_mail_credentials(&account_id)?;
    invalidate_gmail_token_cache(&account_id);
    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.delete_account(&account_id)?;
    }
    let _ = app.emit("state:mail-updated", ());
    // 同步清理了保险箱条目，需一并通知保险箱卡片
    let _ = app.emit("state:vault-updated", ());
    Ok(())
}

/// 测试邮箱账号 IMAP 连接；未保存的草稿可用表单里的授权码直接测试且不落盘
#[tauri::command]
pub async fn test_mail_connection(
    state: State<'_, AppState>,
    account_id: Option<String>,
    draft: Option<MailConnectionDraft>,
) -> Result<String, String> {
    // 草稿 / 编辑态表单测试：优先使用表单参数；编辑已保存账号时若未重新填密码则回退保险箱原密码
    let editing_id = account_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string);
    if let Some(draft) = draft {
        let preset = presets::preset_for(&draft.provider);
        let provider_id = preset.provider_id.to_string();
        let protocol = normalize_account_protocol(draft.protocol.as_deref(), &provider_id);
        let email = draft.email.trim().to_string();
        if email.is_empty() {
            return Err("请先填写邮箱地址再测试连接".to_string());
        }
        let username = draft
            .username
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| email.clone());
        // Gmail OAuth2 表单测试：已保存账号按当前表单参数 + 保险箱 OAuth2 Refresh Token 换票测试
        if draft.auth_type.trim().eq_ignore_ascii_case("oauth2") {
            let id = editing_id.ok_or_else(|| {
                "Gmail OAuth2 账号请先点击「保存账号」并完成「Gmail 授权」后再测试连接".to_string()
            })?;
            let mut account = {
                let db = state
                    .mail_db
                    .lock()
                    .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
                db.get_account(&id)?
                    .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
            };
            // 叠加表单中未保存的改动（含密码模式切换为 oauth2、主机/端口/加密方式调整）
            account.provider = provider_id.clone();
            account.email = email;
            account.username = username;
            account.auth_type = "oauth2".to_string();
            if let Some(host) = draft
                .imap_host
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                account.imap_host = host.to_string();
            } else if account.imap_host.trim().is_empty() && !preset.imap_host.is_empty() {
                account.imap_host = preset.imap_host.to_string();
            }
            if let Some(tls_mode) = draft
                .tls_mode
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                account.tls_mode = TlsMode::parse(tls_mode).id().to_string();
            }
            if let Some(port) = draft.imap_port.filter(|port| *port > 0) {
                account.imap_port = port;
            }
            let credentials = state.read_mail_credentials(&id)?;
            let account_for_persist = account.clone();
            let credentials_for_persist = credentials.clone();
            let (greeting, rotated_refresh) = tokio::task::spawn_blocking(move || {
                if is_gmail_api_account(&account) {
                    run_with_gmail_api_token(&account.id, &credentials, gmail_api::test_connection)
                        .map_err(|err| err.message)
                } else {
                    let target = build_imap_target(&account);
                    let auth = resolve_imap_auth(&account, &credentials)?;
                    imap_client::test_connection(&target, &auth)
                        .map(|msg| (msg, None))
                        .map_err(|err| presets::with_provider_hint(&account.provider, &err))
                }
            })
            .await
            .map_err(|err| format!("Gmail 连接测试线程异常: {err}"))??;
            persist_rotated_gmail_refresh_token(
                &state,
                &account_for_persist,
                &credentials_for_persist,
                rotated_refresh,
            );
            return Ok(greeting);
        }
        let secret = match draft
            .secret
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            Some(value) => value.to_string(),
            None => {
                let id = editing_id
                    .clone()
                    .ok_or_else(|| "请先填写密码 / 授权码，或保存账号后再测试连接".to_string())?;
                let saved = state.read_mail_credentials(&id)?;
                saved
                    .password
                    .filter(|value| !value.trim().is_empty())
                    .ok_or_else(|| "未保存账号密码，请重新填写后再测试".to_string())?
            }
        };

        if protocol == "exchange" {
            let raw_host = draft
                .imap_host
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .ok_or_else(|| "请先填写 Exchange 服务器地址（如 mail.company.com）".to_string())?;
            let tls_mode = draft.tls_mode.as_deref().unwrap_or("ssl");
            let target = ews_client::parse_ews_target_with_tls(
                raw_host,
                draft.imap_port.unwrap_or(ews_client::DEFAULT_EWS_PORT),
                tls_mode,
            )?;
            let auth = EwsAuth {
                login: username,
                password: secret,
                auth_type: if draft.auth_type.trim().eq_ignore_ascii_case("basic") {
                    "basic".to_string()
                } else {
                    "ntlm".to_string()
                },
            };
            return tokio::task::spawn_blocking(move || {
                ews_client::test_connection(&target, &auth)
            })
            .await
            .map_err(|err| format!("Exchange 连接测试线程异常: {err}"))?;
        }

        let tls_mode = draft
            .tls_mode
            .as_deref()
            .map(TlsMode::parse)
            .unwrap_or(preset.tls_mode);
        let host = draft
            .imap_host
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .or_else(|| (!preset.imap_host.is_empty()).then(|| preset.imap_host.to_string()))
            .ok_or_else(|| "请先填写企业邮箱的 IMAP 主机地址（如 mail.company.com）".to_string())?;
        let port = draft
            .imap_port
            .filter(|port| *port > 0)
            .unwrap_or(tls_mode.default_port());
        let target = ImapTarget {
            provider: provider_id.clone(),
            email,
            username,
            host,
            port,
            tls_mode,
        };
        return tokio::task::spawn_blocking(move || {
            imap_client::test_connection(&target, &ImapAuth::password(secret))
                .map_err(|err| presets::with_provider_hint(&provider_id, &err))
        })
        .await
        .map_err(|err| format!("IMAP 连接测试线程异常: {err}"))?;
    }

    // 已保存账号测试：读取保险箱中的加密凭据
    let account_id =
        editing_id.ok_or_else(|| "请先填写密码 / 授权码，或保存账号后再测试连接".to_string())?;
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
    };
    let credentials = state.read_mail_credentials(&account_id)?;

    if is_exchange_account(&account) {
        return tokio::task::spawn_blocking(move || {
            let target = build_ews_target(&account)?;
            let auth = resolve_ews_auth(&account, &credentials)?;
            ews_client::test_connection(&target, &auth)
        })
        .await
        .map_err(|err| format!("Exchange 连接测试线程异常: {err}"))?;
    }

    if is_gmail_api_account(&account) {
        let account_for_persist = account.clone();
        let credentials_for_persist = credentials.clone();
        let (greeting, rotated_refresh) = tokio::task::spawn_blocking(move || {
            run_with_gmail_api_token(&account.id, &credentials, gmail_api::test_connection)
                .map_err(|err| err.message)
        })
        .await
        .map_err(|err| format!("Gmail API 连接测试线程异常: {err}"))??;
        persist_rotated_gmail_refresh_token(
            &state,
            &account_for_persist,
            &credentials_for_persist,
            rotated_refresh,
        );
        return Ok(greeting);
    }

    tokio::task::spawn_blocking(move || {
        let target = build_imap_target(&account);
        let auth = resolve_imap_auth(&account, &credentials)?;
        imap_client::test_connection(&target, &auth)
            .map_err(|err| presets::with_provider_hint(&account.provider, &err))
    })
    .await
    .map_err(|err| format!("IMAP 连接测试线程异常: {err}"))?
}

/// 解析本次 Gmail OAuth2 授权使用的 `(client_id, client_secret)`：
/// 仅当沿用同一个已保存 Client ID（或入参留空）时，才回退复用旧 Client Secret，
/// 避免更换新 Client ID 后误把旧 Secret 错配给新客户端。
fn resolve_oauth_client_pair(
    provided_id: &str,
    provided_secret: Option<&str>,
    saved: &MailCredentials,
) -> Result<(String, Option<String>), String> {
    let saved_id = saved
        .oauth_client_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let trimmed_id = provided_id.trim();
    let (client_id, changed_client_id) = if !trimmed_id.is_empty() {
        let changed = saved_id.is_some_and(|existing| existing != trimmed_id);
        (trimmed_id.to_string(), changed)
    } else {
        let existing =
            saved_id.ok_or_else(|| "请填写 Google Cloud Desktop 客户端 Client ID".to_string())?;
        (existing.to_string(), false)
    };

    let provided_secret = provided_secret
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let client_secret = if provided_secret.is_some() || changed_client_id {
        provided_secret
    } else {
        saved
            .oauth_client_secret
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    Ok((client_id, client_secret))
}

/// 按 Google 授权结果同步回写账号元数据（强制切为 `oauth2` 并在邮箱不一致时同步地址与登录名）
fn apply_gmail_oauth_account_update(
    account: &MailAccountRow,
    authorized_email: &str,
) -> MailAccountRow {
    let mut updated = account.clone();
    updated.auth_type = "oauth2".to_string();
    let authorized_email = authorized_email.trim();
    if !authorized_email.is_empty() && !updated.email.eq_ignore_ascii_case(authorized_email) {
        let old_email = updated.email.clone();
        updated.email = authorized_email.to_string();
        if updated.username.trim().is_empty() || updated.username.eq_ignore_ascii_case(&old_email) {
            updated.username = authorized_email.to_string();
        }
        if updated.label.trim().is_empty() || updated.label.eq_ignore_ascii_case(&old_email) {
            updated.label = authorized_email.to_string();
        }
    }
    updated
}

/// 发起 Gmail OAuth2 浏览器授权（Loopback + PKCE），仅回传授权邮箱地址
#[tauri::command]
pub async fn start_gmail_oauth(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    client_id: String,
    client_secret: Option<String>,
) -> Result<GmailOAuthResult, String> {
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
    };
    if account.provider != "gmail" {
        return Err("仅 Gmail 账号支持 OAuth2 浏览器授权".to_string());
    }
    let mut credentials = state
        .read_mail_credentials_optional(&account_id)?
        .unwrap_or_default();
    let (client_id, client_secret) =
        resolve_oauth_client_pair(&client_id, client_secret.as_deref(), &credentials)?;

    let grant = {
        let client_id = client_id.clone();
        let client_secret = client_secret.clone();
        tokio::task::spawn_blocking(move || {
            oauth_gmail::run_loopback_authorization(&client_id, client_secret.as_deref())
        })
        .await
        .map_err(|err| format!("Gmail 授权线程异常: {err}"))??
    };

    credentials.oauth_client_id = Some(client_id);
    credentials.oauth_client_secret = client_secret;
    if let Some(refresh_token) = grant.refresh_token {
        credentials.oauth_refresh_token = Some(refresh_token);
    }
    if !credentials.has_refresh_token() {
        return Err("Google 未返回刷新令牌，请重新发起授权".to_string());
    }

    // 同步 auth_type 与真实授权邮箱，确保发件人地址与 XOAUTH2 身份一致
    let updated_account = apply_gmail_oauth_account_update(&account, &grant.email);

    state.save_mail_credentials(&updated_account, &credentials)?;
    invalidate_gmail_token_cache(&updated_account.id);
    if updated_account.email != account.email
        || updated_account.username != account.username
        || updated_account.label != account.label
        || updated_account.auth_type != account.auth_type
    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.upsert_account(&updated_account)?;
        if updated_account.username != account.username {
            if let Some(mut channel) = db.get_channel_settings(&updated_account.id)? {
                if channel.smtp_login.trim().is_empty()
                    || channel
                        .smtp_login
                        .trim()
                        .eq_ignore_ascii_case(&account.username)
                {
                    channel.smtp_login = updated_account.username.clone();
                    db.save_channel_settings(&channel)?;
                }
            }
        }
    }

    let _ = app.emit("state:mail-updated", ());
    // refresh_token 写入保险箱条目，需通知保险箱卡片
    let _ = app.emit("state:vault-updated", ());
    Ok(GmailOAuthResult {
        email: grant.email,
        authorized: true,
    })
}

/// 并发同步指定账号（或全部启用账号）邮件，单账号失败仅记录 `lastError`
/// （隐私锁锁定期间仍允许后台同步收件箱以刷新未读提醒，仅保险箱未解密时拒止）
#[tauri::command]
pub async fn sync_mail_accounts(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: Option<String>,
    limit: u32,
    folder: Option<String>,
) -> Result<MailOverviewResponse, String> {
    let limit = presets::normalize_fetch_limit(limit);
    let privacy_locked = mail_privacy_locked(&state);
    // 隐私锁期间后台同步仅拉取收件箱，避免额外拉取「已发送」带宽；返回值也会由 build_mail_overview_in_folder 脱敏清空消息列表
    let target_folder = if privacy_locked {
        "inbox"
    } else {
        normalize_mail_folder(folder.as_deref())
    };
    if let Some(reason) = state.mail_locked_reason() {
        return Err(format!("保险箱已锁定，请先解锁后再同步邮箱: {reason}"));
    }

    let accounts: Vec<MailAccountRow> = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        match account_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
        {
            Some(id) => db.get_account(id)?.into_iter().collect(),
            None => db
                .list_accounts()?
                .into_iter()
                .filter(|row| row.enabled)
                .collect(),
        }
    };
    if accounts.is_empty() {
        return build_mail_overview_in_folder(&state, limit, Some(target_folder));
    }

    // 凭据读取失败的账号单独记录错误，不阻断其它账号同步
    let mut jobs: Vec<(MailAccountRow, MailCredentials)> = Vec::new();
    for account in accounts {
        match state.read_mail_credentials(&account.id) {
            Ok(credentials) => jobs.push((account, credentials)),
            Err(err) => {
                let db = state
                    .mail_db
                    .lock()
                    .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
                db.record_sync_result(&account.id, None, Some(&err))?;
            }
        }
    }

    struct FolderSyncOutcome {
        inputs: Vec<MailMessageInput>,
        complete: bool,
        warning: Option<String>,
    }

    let semaphore = Arc::new(tokio::sync::Semaphore::new(MAIL_SYNC_MAX_CONCURRENCY));
    let mut tasks = tokio::task::JoinSet::new();
    for (account, credentials) in jobs {
        let permit = semaphore
            .clone()
            .acquire_owned()
            .await
            .map_err(|err| format!("邮箱同步并发控制失败: {err}"))?;
        let folder_for_job = target_folder.to_string();
        let account_id_for_job = account.id.clone();
        let skip_imap_hint = is_exchange_account(&account) || is_gmail_api_account(&account);
        let provider_for_job = account.provider.clone();
        let account_for_persist = account.clone();
        let credentials_for_persist = credentials.clone();
        tasks.spawn(async move {
            let _permit = permit;
            let blocking = tokio::task::spawn_blocking(move || {
                let outcome: Result<(FolderSyncOutcome, Option<String>), String> =
                    if is_exchange_account(&account) {
                        build_ews_target(&account)
                            .and_then(|target| {
                                resolve_ews_auth(&account, &credentials).map(|auth| (target, auth))
                            })
                            .and_then(|(target, auth)| {
                                ews_client::fetch_recent_in_folder(
                                    &target,
                                    &auth,
                                    &folder_for_job,
                                    limit,
                                )
                            })
                            .map(|fetched| {
                                (
                                    FolderSyncOutcome {
                                        inputs: fetched
                                            .records
                                            .iter()
                                            .map(ews_to_message_input)
                                            .collect(),
                                        complete: fetched.complete,
                                        warning: fetched.first_error,
                                    },
                                    None,
                                )
                            })
                    } else if is_gmail_api_account(&account) {
                        run_with_gmail_api_token(&account.id, &credentials, |token| {
                            gmail_api::fetch_recent_in_folder(token, &folder_for_job, limit)
                        })
                        .map_err(|err| err.message)
                        .map(|(fetched, rotated)| {
                            (
                                FolderSyncOutcome {
                                    inputs: fetched
                                        .records
                                        .iter()
                                        .map(gmail_to_message_input)
                                        .collect(),
                                    complete: fetched.complete,
                                    warning: fetched.first_error,
                                },
                                rotated,
                            )
                        })
                    } else {
                        let target = build_imap_target(&account);
                        resolve_imap_auth(&account, &credentials)
                            .and_then(|auth| {
                                imap_client::fetch_recent_in_folder(
                                    &target,
                                    &auth,
                                    &folder_for_job,
                                    limit,
                                )
                            })
                            .map(|messages| {
                                (
                                    FolderSyncOutcome {
                                        inputs: messages.iter().map(to_message_input).collect(),
                                        complete: true,
                                        warning: None,
                                    },
                                    None,
                                )
                            })
                    };
                outcome
            })
            .await;
            let outcome = match blocking {
                Ok(result) => result,
                Err(join_err) => Err(format!("邮件同步线程异常中止: {join_err}")),
            };
            (
                account_id_for_job,
                account_for_persist,
                credentials_for_persist,
                skip_imap_hint,
                provider_for_job,
                outcome,
            )
        });
    }

    while let Some(joined) = tasks.join_next().await {
        let Ok((account_id, account_row, credentials_row, skip_imap_hint, provider, outcome)) =
            joined
        else {
            continue;
        };
        match outcome {
            Ok((sync_outcome, rotated_refresh)) => {
                persist_rotated_gmail_refresh_token(
                    &state,
                    &account_row,
                    &credentials_row,
                    rotated_refresh,
                );
                let db = state
                    .mail_db
                    .lock()
                    .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
                if sync_outcome.complete {
                    db.sync_messages_in_folder(
                        &account_id,
                        target_folder,
                        &sync_outcome.inputs,
                        limit as usize,
                    )?;
                    db.record_sync_result(&account_id, Some(current_unix_seconds()), None)?;
                } else {
                    // 批量拉取存在非 404 失败（如限流/超时/服务端忙）：严禁执行 prune 清空其余缓存，仅增量合并
                    db.upsert_messages_in_folder(
                        &account_id,
                        target_folder,
                        &sync_outcome.inputs,
                        limit as usize,
                    )?;
                    db.record_sync_result(
                        &account_id,
                        Some(current_unix_seconds()),
                        sync_outcome.warning.as_deref(),
                    )?;
                }
            }
            Err(err) => {
                let db = state
                    .mail_db
                    .lock()
                    .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
                let hinted = if skip_imap_hint {
                    err
                } else {
                    presets::with_provider_hint(&provider, &err)
                };
                db.record_sync_result(&account_id, None, Some(&hinted))?;
            }
        }
    }

    let _ = app.emit("state:mail-updated", ());
    build_mail_overview_in_folder(&state, limit, Some(target_folder))
}

/// 从本地 SQLite 快速读取邮箱总览（未读聚合与最新邮件头）
#[tauri::command]
pub fn query_mail_overview(
    state: State<'_, AppState>,
    limit_per_account: u32,
    folder: Option<String>,
) -> Result<MailOverviewResponse, String> {
    build_mail_overview_in_folder(&state, limit_per_account, folder.as_deref())
}

/// 读取邮件正文详情（缓存命中直接返回，未命中按需连 IMAP / EWS 抓取并回写缓存）
#[tauri::command]
pub async fn read_mail_detail(
    state: State<'_, AppState>,
    account_id: String,
    uid: u32,
    folder: Option<String>,
) -> Result<MailMessageDetail, String> {
    if mail_privacy_locked(&state) {
        return Err("邮件已锁定，请先解锁后再查看正文".to_string());
    }
    let folder = normalize_mail_folder(folder.as_deref()).to_string();
    let cached = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.read_detail_in_folder(&account_id, &folder, uid)?
    };
    let detail = cached.ok_or_else(|| "本地缓存中未找到该邮件，请先同步邮箱".to_string())?;
    // 正文缓存命中即返回；但旧版本缓存里的 cid: 内嵌图片引用无法渲染，
    // 命中带 cid: 的 HTML 时按未命中处理并重新拉取，实现平滑自愈。
    if !mail_body_needs_refresh(&detail) {
        return Ok(detail);
    }

    let (account, remote_id, is_local_sent) = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        let account = db
            .get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?;
        let remote_id = db.read_remote_id_in_folder(&account_id, &folder, uid)?;
        let is_local_sent = db.is_local_sent_in_folder(&account_id, &folder, uid)?;
        (account, remote_id, is_local_sent)
    };
    // 刚发出的本地已发送占位记录（尚未从远端同步到真实 ID）直接返回本地缓存详情，不再强制拉远端报错
    if is_local_sent {
        return Ok(detail);
    }
    let credentials = state.read_mail_credentials(&account_id)?;
    let account_for_persist = account.clone();
    let credentials_for_persist = credentials.clone();
    let provider = account.provider.clone();
    let folder_for_fetch = folder.clone();
    let (body, rotated_refresh) = tokio::task::spawn_blocking(move || {
        if is_exchange_account(&account) {
            let item_id = remote_id
                .ok_or_else(|| "缺少 Exchange 邮件 ItemId，请先刷新同步邮箱".to_string())?;
            let target = build_ews_target(&account)?;
            let auth = resolve_ews_auth(&account, &credentials)?;
            ews_client::fetch_body(&target, &auth, &item_id).map(|b| (b, None))
        } else if is_gmail_api_account(&account) {
            let msg_id = remote_id
                .ok_or_else(|| "缺少 Gmail 邮件 ID，请先点击「收件」同步最新列表".to_string())?;
            run_with_gmail_api_token(&account.id, &credentials, |token| {
                gmail_api::fetch_body(token, &msg_id)
            })
            .map_err(|err| err.message)
        } else {
            let target = build_imap_target(&account);
            let auth = resolve_imap_auth(&account, &credentials)?;
            imap_client::fetch_body_in_folder(&target, &auth, &folder_for_fetch, uid)
                .map(|b| (b, None))
                .map_err(|err| presets::with_provider_hint(&provider, &err))
        }
    })
    .await
    .map_err(|err| format!("邮件正文拉取线程异常: {err}"))??;
    persist_rotated_gmail_refresh_token(
        &state,
        &account_for_persist,
        &credentials_for_persist,
        rotated_refresh,
    );

    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.save_body_and_attachments_cache_in_folder(
            &account_id,
            &folder,
            uid,
            body.text.as_deref(),
            body.html.as_deref(),
            Some(&body.attachments),
        )?;
    }

    let refreshed = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.read_detail_in_folder(&account_id, &folder, uid)?
    };
    refreshed.ok_or_else(|| "本地缓存中未找到该邮件，请先同步邮箱".to_string())
}

/// 按需从 IMAP / Exchange 拉取单封邮件的独立附件完整载荷（供转发带入或下载保存）
#[tauri::command]
pub async fn fetch_mail_attachments(
    state: State<'_, AppState>,
    account_id: String,
    uid: u32,
    folder: Option<String>,
) -> Result<Vec<MailAttachmentData>, String> {
    if mail_privacy_locked(&state) {
        return Err("邮件已锁定，请先解锁后再读取附件".to_string());
    }
    let folder = normalize_mail_folder(folder.as_deref()).to_string();
    let (account, remote_id) = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        let account = db
            .get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?;
        let remote_id = db.read_remote_id_in_folder(&account_id, &folder, uid)?;
        (account, remote_id)
    };
    let credentials = state.read_mail_credentials(&account_id)?;
    let account_for_persist = account.clone();
    let credentials_for_persist = credentials.clone();
    let provider = account.provider.clone();
    let (attachments, rotated_refresh) = tokio::task::spawn_blocking(move || {
        if is_exchange_account(&account) {
            let item_id = remote_id
                .ok_or_else(|| "缺少 Exchange 邮件 ItemId，请先刷新同步邮箱".to_string())?;
            let target = build_ews_target(&account)?;
            let auth = resolve_ews_auth(&account, &credentials)?;
            ews_client::fetch_attachments(&target, &auth, &item_id).map(|a| (a, None))
        } else if is_gmail_api_account(&account) {
            let msg_id = remote_id
                .ok_or_else(|| "缺少 Gmail 邮件 ID，请先点击「收件」同步最新列表".to_string())?;
            run_with_gmail_api_token(&account.id, &credentials, |token| {
                gmail_api::fetch_attachments(token, &msg_id)
            })
            .map_err(|err| err.message)
        } else {
            let target = build_imap_target(&account);
            let auth = resolve_imap_auth(&account, &credentials)?;
            imap_client::fetch_attachments_in_folder(&target, &auth, &folder, uid)
                .map(|a| (a, None))
                .map_err(|err| presets::with_provider_hint(&provider, &err))
        }
    })
    .await
    .map_err(|err| format!("邮件附件拉取线程异常: {err}"))??;
    persist_rotated_gmail_refresh_token(
        &state,
        &account_for_persist,
        &credentials_for_persist,
        rotated_refresh,
    );
    Ok(attachments)
}

/// 邮箱附件落盘下载结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailAttachmentDownloadResult {
    pub saved_path: String,
    pub file_name: String,
    pub size: u64,
}

/// 清洗邮件附件文件名，彻底杜绝路径穿越、非法字符与 Windows 保留设备名
pub fn sanitize_attachment_filename(raw_name: &str) -> String {
    // 先取最后一段非空路径组件，避免恶意附件名携带 `../../` 或盘符
    let leaf = raw_name
        .rsplit(['/', '\\'])
        .find(|seg| !seg.trim().is_empty())
        .unwrap_or("")
        .trim();

    let mut cleaned: String = leaf
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '_'
            } else {
                ch
            }
        })
        .collect();

    // Windows 不允许文件名以空格或句点结尾
    while cleaned.ends_with([' ', '.']) {
        cleaned.pop();
    }
    let cleaned = cleaned.trim().to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return "attachment.bin".to_string();
    }

    // 避免 Windows 保留设备名（CON/PRN/AUX/NUL/COM1..9/LPT1..9），按首个 `.` 前并去尾空格判定（拦截 CON.tar.gz / NUL .txt）
    let stem_upper = cleaned
        .split('.')
        .next()
        .unwrap_or(&cleaned)
        .trim_end()
        .to_ascii_uppercase();
    let is_reserved = matches!(
        stem_upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );
    let mut safe = if is_reserved {
        format!("_{cleaned}")
    } else {
        cleaned
    };

    // 限制单段文件名最大长度（保留扩展名与去重后缀余量，避免撞上 Windows 文件名/MAX_PATH 限制）
    const MAX_ATTACHMENT_FILENAME_CHARS: usize = 180;
    if safe.chars().count() > MAX_ATTACHMENT_FILENAME_CHARS {
        let dot_pos = safe.rfind('.').filter(|&p| p > 0 && p < safe.len() - 1);
        if let Some(pos) = dot_pos {
            let ext_with_dot = &safe[pos..];
            let ext_chars = ext_with_dot.chars().count();
            if ext_chars < MAX_ATTACHMENT_FILENAME_CHARS {
                let stem_budget = MAX_ATTACHMENT_FILENAME_CHARS - ext_chars;
                let mut truncated_stem: String = safe[..pos].chars().take(stem_budget).collect();
                while truncated_stem.ends_with([' ', '.']) {
                    truncated_stem.pop();
                }
                if truncated_stem.is_empty() {
                    truncated_stem.push_str("attachment");
                }
                safe = format!("{truncated_stem}{ext_with_dot}");
            } else {
                safe = safe.chars().take(MAX_ATTACHMENT_FILENAME_CHARS).collect();
            }
        } else {
            safe = safe.chars().take(MAX_ATTACHMENT_FILENAME_CHARS).collect();
        }
        while safe.ends_with([' ', '.']) {
            safe.pop();
        }
        if safe.is_empty() {
            return "attachment.bin".to_string();
        }
    }
    safe
}

/// 将附件字节原子写入目标目录，遇同名文件自动追加 `(1)` / `(2)` 后缀绝不覆盖已有文件
pub fn write_attachment_unique(
    target_dir: &Path,
    raw_name: &str,
    bytes: &[u8],
) -> Result<MailAttachmentDownloadResult, String> {
    use std::io::Write;

    if !target_dir.exists() || !target_dir.is_dir() {
        return Err("附件下载目录不存在或不可访问，请重新选择下载位置".to_string());
    }

    let safe_name = sanitize_attachment_filename(raw_name);
    let safe_path = Path::new(&safe_name);
    let stem = safe_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("attachment");
    let ext = safe_path
        .extension()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty());

    for idx in 0..=999usize {
        let candidate_name = if idx == 0 {
            safe_name.clone()
        } else if let Some(ext_str) = ext {
            format!("{stem} ({idx}).{ext_str}")
        } else {
            format!("{stem} ({idx})")
        };
        let candidate_path = target_dir.join(&candidate_name);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate_path)
        {
            Ok(mut file) => {
                if let Err(err) = file.write_all(bytes) {
                    drop(file);
                    let _ = std::fs::remove_file(&candidate_path);
                    return Err(format!("写入附件文件失败: {err}"));
                }
                return Ok(MailAttachmentDownloadResult {
                    saved_path: candidate_path.to_string_lossy().into_owned(),
                    file_name: candidate_name,
                    size: bytes.len() as u64,
                });
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(format!("保存附件到目标目录失败: {err}"));
            }
        }
    }

    Err("目标目录中同名附件过多，请清理后重试".to_string())
}

/// 直接从邮箱服务端拉取单个附件并落盘到指定目录（免 Base64 回传前端、原子防重名）
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn download_mail_attachment(
    state: State<'_, AppState>,
    account_id: String,
    uid: u32,
    folder: Option<String>,
    attachment_id: Option<String>,
    attachment_name: String,
    attachment_size: Option<u64>,
    target_dir: String,
) -> Result<MailAttachmentDownloadResult, String> {
    if mail_privacy_locked(&state) {
        return Err("邮件已锁定，请先解锁后再下载附件".to_string());
    }
    let trimmed_dir = target_dir.trim().to_string();
    if trimmed_dir.is_empty() {
        return Err("请先选择附件下载位置".to_string());
    }
    let target_path = PathBuf::from(&trimmed_dir);
    if !target_path.exists() || !target_path.is_dir() {
        return Err("附件下载目录不存在或不可访问，请重新选择下载位置".to_string());
    }

    let folder = normalize_mail_folder(folder.as_deref()).to_string();
    let (account, remote_id) = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        let account = db
            .get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?;
        let remote_id = db.read_remote_id_in_folder(&account_id, &folder, uid)?;
        (account, remote_id)
    };
    let credentials = state.read_mail_credentials(&account_id)?;
    let account_for_persist = account.clone();
    let credentials_for_persist = credentials.clone();
    let provider = account.provider.clone();
    let expected_size = attachment_size.and_then(|v| usize::try_from(v).ok());

    let (result, rotated_refresh) = tokio::task::spawn_blocking(move || {
        let (attachment, rotated) = if is_exchange_account(&account) {
            let item_id = remote_id
                .ok_or_else(|| "缺少 Exchange 邮件 ItemId，请先刷新同步邮箱".to_string())?;
            let target = build_ews_target(&account)?;
            let auth = resolve_ews_auth(&account, &credentials)?;
            ews_client::fetch_single_attachment(
                &target,
                &auth,
                &item_id,
                attachment_id.as_deref(),
                &attachment_name,
                expected_size,
            )
            .map(|a| (a, None))?
        } else if is_gmail_api_account(&account) {
            let msg_id = remote_id
                .ok_or_else(|| "缺少 Gmail 邮件 ID，请先点击「收件」同步最新列表".to_string())?;
            run_with_gmail_api_token(&account.id, &credentials, |token| {
                gmail_api::fetch_single_attachment(
                    token,
                    &msg_id,
                    attachment_id.as_deref(),
                    &attachment_name,
                    expected_size,
                )
            })
            .map_err(|err| err.message)?
        } else {
            let target = build_imap_target(&account);
            let auth = resolve_imap_auth(&account, &credentials)?;
            imap_client::fetch_single_attachment_in_folder(
                &target,
                &auth,
                &folder,
                uid,
                attachment_id.as_deref(),
                &attachment_name,
                expected_size,
            )
            .map(|a| (a, None))
            .map_err(|err| presets::with_provider_hint(&provider, &err))?
        };

        let preferred_name = if attachment.name.trim().is_empty() {
            attachment_name.as_str()
        } else {
            attachment.name.as_str()
        };
        let saved = write_attachment_unique(&target_path, preferred_name, &attachment.data)?;
        Ok::<_, String>((saved, rotated))
    })
    .await
    .map_err(|err| format!("附件下载线程异常: {err}"))??;

    persist_rotated_gmail_refresh_token(
        &state,
        &account_for_persist,
        &credentials_for_persist,
        rotated_refresh,
    );
    Ok(result)
}

/// 标已读 / 标未读（双向同步 IMAP `\Seen` / EWS 与本地缓存）
#[tauri::command]
pub async fn set_mail_seen(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    uid: u32,
    seen: bool,
    folder: Option<String>,
) -> Result<(), String> {
    if mail_privacy_locked(&state) {
        return Err("邮件已锁定，请先解锁后再标记已读".to_string());
    }
    let folder = normalize_mail_folder(folder.as_deref()).to_string();
    let (account, remote_id) = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        let account = db
            .get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?;
        let remote_id = db.read_remote_id_in_folder(&account_id, &folder, uid)?;
        (account, remote_id)
    };
    let credentials = state.read_mail_credentials(&account_id)?;
    let account_for_persist = account.clone();
    let credentials_for_persist = credentials.clone();
    let provider = account.provider.clone();
    let folder_for_seen = folder.clone();

    let ((), rotated_refresh) = tokio::task::spawn_blocking(move || {
        if is_exchange_account(&account) {
            let item_id = remote_id
                .ok_or_else(|| "缺少 Exchange 邮件 ItemId，请先刷新同步邮箱".to_string())?;
            let target = build_ews_target(&account)?;
            let auth = resolve_ews_auth(&account, &credentials)?;
            ews_client::store_seen(&target, &auth, &item_id, seen).map(|_| ((), None))
        } else if is_gmail_api_account(&account) {
            let msg_id = remote_id
                .ok_or_else(|| "缺少 Gmail 邮件 ID，请先点击「收件」同步最新列表".to_string())?;
            run_with_gmail_api_token(&account.id, &credentials, |token| {
                gmail_api::store_seen(token, &msg_id, seen)
            })
            .map_err(|err| err.message)
        } else {
            let target = build_imap_target(&account);
            let auth = resolve_imap_auth(&account, &credentials)?;
            imap_client::store_seen_in_folder(&target, &auth, &folder_for_seen, uid, seen)
                .map(|_| ((), None))
                .map_err(|err| presets::with_provider_hint(&provider, &err))
        }
    })
    .await
    .map_err(|err| format!("已读状态同步线程异常: {err}"))??;
    persist_rotated_gmail_refresh_token(
        &state,
        &account_for_persist,
        &credentials_for_persist,
        rotated_refresh,
    );

    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.update_seen_in_folder(&account_id, &folder, uid, seen)?;
    }
    let _ = app.emit("state:mail-updated", ());
    Ok(())
}

/* ==================== 发件 / 地址簿（第 2 期） ==================== */

/// 发件与地址簿命令的统一错误：前端按 `kind` 决定文案与是否给「重试」
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailCommandError {
    /// `locked` / `config` / `auth` / `network` / `tls` / `protocol` / `recipientRejected`
    /// / `tooLarge` / `serverTemp` / `serverPermanent`
    pub kind: String,
    /// 可直接展示的中文说明
    pub message: String,
    /// 是否值得原样重试
    pub retryable: bool,
    /// 服务器原文（可选）
    pub server_reply: Option<String>,
}

impl MailCommandError {
    /// 构造错误
    fn new(kind: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            kind: kind.into(),
            message: message.into(),
            retryable: false,
            server_reply: None,
        }
    }
}

impl From<String> for MailCommandError {
    fn from(message: String) -> Self {
        Self::new("config", message)
    }
}

impl From<&str> for MailCommandError {
    fn from(message: &str) -> Self {
        Self::new("config", message)
    }
}

impl From<smtp_client::SmtpFailure> for MailCommandError {
    fn from(failure: smtp_client::SmtpFailure) -> Self {
        let kind = match failure.kind {
            smtp_client::SmtpFailureKind::Network => "network",
            smtp_client::SmtpFailureKind::Tls => "tls",
            smtp_client::SmtpFailureKind::Protocol => "protocol",
            smtp_client::SmtpFailureKind::Auth => "auth",
            smtp_client::SmtpFailureKind::RecipientRejected => "recipientRejected",
            smtp_client::SmtpFailureKind::TooLarge => "tooLarge",
            smtp_client::SmtpFailureKind::ServerTemp => "serverTemp",
            smtp_client::SmtpFailureKind::ServerPermanent => "serverPermanent",
        };
        Self {
            kind: kind.to_string(),
            message: failure.message,
            retryable: failure.retryable,
            server_reply: failure.server_reply,
        }
    }
}

impl From<gmail_api::GmailApiError> for MailCommandError {
    fn from(err: gmail_api::GmailApiError) -> Self {
        Self {
            kind: err.kind_str().to_string(),
            message: err.message,
            retryable: err.retryable,
            server_reply: None,
        }
    }
}

/// 待发送附件（前端以 base64 传入，避免后端再碰文件系统）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendAttachmentInput {
    /// 文件名
    pub name: String,
    /// MIME 类型
    #[serde(default)]
    pub mime: String,
    /// base64 内容
    pub data_base64: String,
}

/// 正文内嵌图片输入（`cid:` 引用）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendInlineImageInput {
    /// Content-ID（前端生成，不含尖括号）
    pub content_id: String,
    /// MIME 类型
    #[serde(default)]
    pub mime: String,
    /// base64 内容
    pub data_base64: String,
}

/// 发件请求
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendMailRequest {
    /// 发件账号
    pub account_id: String,
    /// 收件人
    #[serde(default)]
    pub to: Vec<String>,
    /// 抄送
    #[serde(default)]
    pub cc: Vec<String>,
    /// 密送
    #[serde(default)]
    pub bcc: Vec<String>,
    /// 主题
    #[serde(default)]
    pub subject: String,
    /// 富文本正文
    #[serde(default)]
    pub body_html: String,
    /// 纯文本正文
    #[serde(default)]
    pub body_text: String,
    /// 附件
    #[serde(default)]
    pub attachments: Vec<SendAttachmentInput>,
    /// 正文内嵌图片（粘贴/插入到正文的图片，走 cid 引用）
    #[serde(default)]
    pub inline_images: Vec<SendInlineImageInput>,
    /// 复用同一个 Message-ID（重试幂等）；为空则由后端生成
    #[serde(default)]
    pub message_id: Option<String>,
    /// 发送成功后要删除的草稿
    #[serde(default)]
    pub draft_id: Option<String>,
}

/// 发件结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendMailOutcome {
    /// 本次邮件的 Message-ID（重试时复用保证幂等）
    pub message_id: String,
    /// 被服务器接受的收件人
    pub accepted: Vec<String>,
    /// 被拒绝的收件人及原因
    pub rejected: Vec<(String, String)>,
    /// 是否成功写入「已发送」
    pub saved_to_sent: bool,
    /// 写入的文件夹名
    pub sent_folder: Option<String>,
    /// 非致命告警（例如存档失败）
    pub warning: Option<String>,
}

/// 通讯录同步结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactSyncSummary {
    /// 同步后该账号联系人总数
    pub total: u32,
    /// 本次拉取条数
    pub fetched: u32,
    /// 是否为增量同步
    pub incremental: bool,
    /// 同步时间
    pub last_sync_at: Option<i64>,
}

/// 默认发件 / 地址簿设置：服务商预设 + 账号本身的信息
fn default_channel_settings(account: &MailAccountRow) -> MailChannelSettings {
    let preset = presets::preset_for(&account.provider);
    let smtp_host = if preset.smtp_host.is_empty() {
        // 企业邮箱的 SMTP 与 IMAP 同主机
        account.imap_host.clone()
    } else {
        preset.smtp_host.to_string()
    };
    let ldap_host = if account.provider == "enterprise" {
        account.imap_host.clone()
    } else {
        String::new()
    };
    MailChannelSettings {
        account_id: account.id.clone(),
        smtp_host,
        smtp_port: preset.smtp_port,
        smtp_tls_mode: preset.smtp_tls_mode.id().to_string(),
        smtp_auth: preset.smtp_auth.to_string(),
        smtp_login: account.username.clone(),
        ldap_host,
        ldap_port: 389,
        ldap_base_dn: String::new(),
        ldap_bind_name: account.username.clone(),
        ldap_last_sync_at: None,
        ldap_last_error: None,
        signature_enabled: false,
        signature_html: String::new(),
        signature_on_reply: true,
    }
}

/// 读取账号通道设置（未配置时返回服务商默认值，不写库）
fn load_channel_settings(
    state: &AppState,
    account: &MailAccountRow,
) -> Result<MailChannelSettings, String> {
    let db = state
        .mail_db
        .lock()
        .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
    Ok(db
        .get_channel_settings(&account.id)?
        .unwrap_or_else(|| default_channel_settings(account)))
}

/// 按通道设置构造 SMTP 目标
fn build_smtp_target(settings: &MailChannelSettings) -> SmtpTarget {
    SmtpTarget {
        host: settings.smtp_host.trim().to_string(),
        port: settings.smtp_port,
        tls_mode: TlsMode::parse(&settings.smtp_tls_mode),
    }
}

/// 按通道设置与凭据构造 SMTP 认证信息（密码与短期 Token 只在内存中出现；OAuth2 会刷新令牌，请在阻塞线程中调用）
fn build_smtp_credential(
    account: &MailAccountRow,
    settings: &MailChannelSettings,
    credentials: &MailCredentials,
) -> Result<SmtpCredential, MailCommandError> {
    if account.auth_type == "oauth2" {
        let (access_token, _) = resolve_gmail_access_token_cached(&account.id, credentials, false)
            .map_err(|err| MailCommandError::from(classify_gmail_token_refresh_error(err)))?;
        return Ok(SmtpCredential::OAuth2Bearer {
            email: account.email.clone(),
            access_token,
        });
    }
    let password = credentials
        .password
        .clone()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| MailCommandError::new("auth", "缺少邮箱密码或授权码，请重新填写"))?;
    let login = if settings.smtp_login.trim().is_empty() {
        account.username.clone()
    } else {
        settings.smtp_login.trim().to_string()
    };
    if settings.smtp_auth.eq_ignore_ascii_case("ntlm") {
        Ok(SmtpCredential::Ntlm(
            NtlmIdentity::parse(&login, password).map_err(MailCommandError::from)?,
        ))
    } else {
        Ok(SmtpCredential::Plain {
            username: login,
            password,
        })
    }
}

/// 读取账号的发件 / 地址簿设置（未配置时返回默认值）
#[tauri::command]
pub fn get_mail_channel_settings(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<MailChannelSettings, String> {
    ensure_mail_unlocked(&state, "读取发件与通讯录设置")?;
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
    };
    load_channel_settings(&state, &account)
}

/// 保存账号的发件 / 地址簿设置
#[tauri::command]
pub fn save_mail_channel_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: MailChannelSettings,
) -> Result<MailChannelSettings, String> {
    ensure_mail_unlocked(&state, "保存发件与通讯录设置")?;
    let account_id = settings.account_id.trim().to_string();
    if account_id.is_empty() {
        return Err("缺少账号标识".to_string());
    }
    if settings.signature_html.len() > 4 * 1024 * 1024 {
        return Err("签名图文内容过大，请压缩或裁剪签名图片后再保存（上限 4 MB）".to_string());
    }
    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?;
        db.save_channel_settings(&settings)?;
    }
    let _ = app.emit("state:mail-updated", ());
    Ok(settings)
}

/// 诊断发件通道：连接、TLS、EHLO、认证后立即 QUIT，不投递任何邮件
#[tauri::command]
pub async fn test_smtp_channel(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<smtp_client::SmtpProbeReport, MailCommandError> {
    if mail_privacy_locked(&state) {
        return Err(MailCommandError::new(
            "locked",
            "邮件已锁定，请先解锁后再测试发件通道",
        ));
    }
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| MailCommandError::new("config", "邮箱数据库锁已损坏"))?;
        db.get_account(&account_id)
            .map_err(MailCommandError::from)?
            .ok_or_else(|| MailCommandError::new("config", "未找到对应的邮箱账号"))?
    };
    let credentials = state
        .read_mail_credentials(&account_id)
        .map_err(MailCommandError::from)?;
    if is_exchange_account(&account) {
        let target = build_ews_target(&account).map_err(MailCommandError::from)?;
        let auth = resolve_ews_auth(&account, &credentials).map_err(MailCommandError::from)?;
        let mechanism = auth.auth_type.to_ascii_uppercase();
        let greeting =
            tokio::task::spawn_blocking(move || ews_client::test_connection(&target, &auth))
                .await
                .map_err(|err| {
                    MailCommandError::new("config", format!("Exchange 探测线程异常：{err}"))
                })?
                .map_err(MailCommandError::from)?;
        return Ok(smtp_client::SmtpProbeReport {
            tls: "https".to_string(),
            greeting,
            capabilities: vec!["Exchange EWS (SendAndSaveCopy)".to_string()],
            auth_mechanism: mechanism,
        });
    }

    if is_gmail_api_account(&account) {
        let account_for_persist = account.clone();
        let credentials_for_persist = credentials.clone();
        let (greeting, rotated_refresh) = tokio::task::spawn_blocking(move || {
            run_with_gmail_api_token(&account.id, &credentials, gmail_api::test_connection)
        })
        .await
        .map_err(|err| MailCommandError::new("config", format!("Gmail API 探测线程异常：{err}")))?
        .map_err(MailCommandError::from)?;
        persist_rotated_gmail_refresh_token(
            &state,
            &account_for_persist,
            &credentials_for_persist,
            rotated_refresh,
        );
        return Ok(smtp_client::SmtpProbeReport {
            tls: "https".to_string(),
            greeting,
            capabilities: vec!["Gmail REST API (HTTPS 443)".to_string()],
            auth_mechanism: "OAUTH2".to_string(),
        });
    }

    let settings = load_channel_settings(&state, &account).map_err(MailCommandError::from)?;
    if settings.smtp_host.trim().is_empty() {
        return Err(MailCommandError::new(
            "config",
            "该账号尚未填写 SMTP 服务器地址",
        ));
    }
    let target = build_smtp_target(&settings);

    tokio::task::spawn_blocking(move || {
        let credential = build_smtp_credential(&account, &settings, &credentials)?;
        smtp_client::test_connection(&target, &credential).map_err(MailCommandError::from)
    })
    .await
    .map_err(|err| MailCommandError::new("config", format!("发件通道探测线程异常：{err}")))?
}

/// 发送邮件：组装 MIME → SMTP / EWS 投递 → 写入已发送 → 记录最近联系人
#[tauri::command]
pub async fn send_mail(
    app: AppHandle,
    state: State<'_, AppState>,
    request: SendMailRequest,
) -> Result<SendMailOutcome, MailCommandError> {
    if mail_privacy_locked(&state) {
        return Err(MailCommandError::new(
            "locked",
            "邮件已锁定，请先解锁后再发送",
        ));
    }
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| MailCommandError::new("config", "邮箱数据库锁已损坏"))?;
        db.get_account(&request.account_id)
            .map_err(MailCommandError::from)?
            .ok_or_else(|| MailCommandError::new("config", "未找到对应的邮箱账号"))?
    };
    let credentials = state
        .read_mail_credentials(&request.account_id)
        .map_err(MailCommandError::from)?;
    let is_exchange = is_exchange_account(&account);
    let is_gmail_api = is_gmail_api_account(&account);
    let settings = if is_exchange || is_gmail_api {
        None
    } else {
        let loaded = load_channel_settings(&state, &account).map_err(MailCommandError::from)?;
        if loaded.smtp_host.trim().is_empty() {
            return Err(MailCommandError::new(
                "config",
                "该账号尚未配置 SMTP 发件服务器",
            ));
        }
        Some(loaded)
    };

    let mut attachments = Vec::with_capacity(request.attachments.len());
    for item in &request.attachments {
        let data = BASE64_STANDARD
            .decode(item.data_base64.trim().as_bytes())
            .map_err(|_| {
                MailCommandError::new(
                    "config",
                    format!("附件「{}」不是合法的 base64 数据", item.name),
                )
            })?;
        attachments.push(MailAttachment {
            name: item.name.clone(),
            mime: item.mime.clone(),
            data,
        });
    }

    let domain = account
        .email
        .split_once('@')
        .map(|(_, domain)| domain.to_string())
        .unwrap_or_else(|| "deck-pane.local".to_string());
    // 重试时沿用同一 Message-ID，避免收件人收到重复邮件
    let message_id = request
        .message_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| mime::generate_message_id(&domain));

    let mut inline_images = Vec::with_capacity(request.inline_images.len());
    for item in &request.inline_images {
        if item.content_id.trim().is_empty() {
            return Err(MailCommandError::new("config", "内嵌图片缺少 Content-ID"));
        }
        let data = BASE64_STANDARD
            .decode(item.data_base64.trim().as_bytes())
            .map_err(|_| MailCommandError::new("config", "内嵌图片不是合法的 base64 数据"))?;
        inline_images.push(InlineImage {
            content_id: item.content_id.trim().to_string(),
            mime: item.mime.clone(),
            data,
        });
    }

    let sent_attachment_metas: Vec<MailAttachmentMeta> = attachments
        .iter()
        .enumerate()
        .map(|(idx, item)| MailAttachmentMeta {
            id: format!("local-sent-{idx}"),
            name: item.name.clone(),
            mime: if item.mime.trim().is_empty() {
                "application/octet-stream".to_string()
            } else {
                item.mime.trim().to_string()
            },
            size: item.data.len(),
        })
        .collect();

    let message = OutgoingMessage {
        from: account.email.clone(),
        from_name: account.label.clone(),
        to: request.to.clone(),
        cc: request.cc.clone(),
        bcc: request.bcc.clone(),
        subject: request.subject.clone(),
        body_html: request.body_html.clone(),
        body_text: request.body_text.clone(),
        attachments,
        inline_images,
        message_id: Some(message_id.clone()),
    };

    let (
        accepted_recipients,
        rejected_recipients,
        saved_to_sent,
        sent_folder,
        warning,
        gmail_sent_id,
    ) = if is_exchange {
        let target = build_ews_target(&account).map_err(MailCommandError::from)?;
        let auth = resolve_ews_auth(&account, &credentials).map_err(MailCommandError::from)?;
        let outgoing = message;
        let accepted =
            tokio::task::spawn_blocking(move || ews_client::send_mail(&target, &auth, &outgoing))
                .await
                .map_err(|err| {
                    MailCommandError::new("config", format!("Exchange 发件线程异常：{err}"))
                })?
                .map_err(MailCommandError::from)?;
        (
            accepted,
            Vec::new(),
            true,
            Some("已发送 (Exchange)".to_string()),
            None,
            None,
        )
    } else if is_gmail_api {
        // Gmail API 无独立信封参数，必须写入 Bcc 头（服务端会在投递前剥离 Bcc 头）
        let raw = mime::build_with_options(&message, true).map_err(MailCommandError::from)?;
        let envelope = message.envelope_recipients();
        let account_id_for_send = account.id.clone();
        let credentials_for_send = credentials.clone();
        let (sent_id, rotated_refresh) = tokio::task::spawn_blocking(move || {
            run_with_gmail_api_token(&account_id_for_send, &credentials_for_send, |token| {
                gmail_api::send_mail(token, &raw)
            })
        })
        .await
        .map_err(|err| MailCommandError::new("config", format!("Gmail API 发件线程异常：{err}")))?
        .map_err(MailCommandError::from)?;
        persist_rotated_gmail_refresh_token(&state, &account, &credentials, rotated_refresh);
        let real_sent_id = (!sent_id.trim().is_empty()).then(|| sent_id.trim().to_string());
        (
            envelope,
            Vec::new(),
            true,
            Some("已发送 (Gmail API 443)".to_string()),
            None,
            real_sent_id,
        )
    } else {
        let settings = settings.expect("非 Exchange 分支已加载通道设置");
        let raw = std::sync::Arc::new(mime::build(&message).map_err(MailCommandError::from)?);
        let envelope = message.envelope_recipients();
        let target = build_smtp_target(&settings);
        let from = account.email.clone();

        let send_raw = std::sync::Arc::clone(&raw);
        let account_for_send = account.clone();
        let credentials_for_send = credentials.clone();
        let report = tokio::task::spawn_blocking(move || {
            let credential =
                build_smtp_credential(&account_for_send, &settings, &credentials_for_send)?;
            smtp_client::send(&target, &credential, &from, &envelope, send_raw.as_slice())
                .map_err(MailCommandError::from)
        })
        .await
        .map_err(|err| MailCommandError::new("config", format!("发送线程异常：{err}")))??;

        // QQ / Gmail 的 SMTP 服务器会自动将发出邮件归档到「已发送」，跳过重复 IMAP APPEND
        let (saved, folder, warn) = if presets::preset_for(&account.provider).server_auto_saves_sent
        {
            (true, Some("已发送（服务器自动保存）".to_string()), None)
        } else {
            // 写入「已发送」：失败不影响「已发送成功」的结论，只作为告警返回
            let account_for_append = account.clone();
            let credentials_for_append = credentials.clone();
            let raw_for_append = std::sync::Arc::clone(&raw);
            match tokio::task::spawn_blocking(move || -> Result<String, String> {
                let target = build_imap_target(&account_for_append);
                let auth = resolve_imap_auth(&account_for_append, &credentials_for_append)?;
                imap_client::append_to_sent(&target, &auth, raw_for_append.as_slice())
            })
            .await
            {
                Ok(Ok(folder)) => (true, Some(folder), None),
                Ok(Err(err)) => (
                    false,
                    None,
                    Some(format!("邮件已发出，但写入「已发送」失败：{err}")),
                ),
                Err(err) => (
                    false,
                    None,
                    Some(format!("邮件已发出，但存档线程异常：{err}")),
                ),
            }
        };
        (report.accepted, report.rejected, saved, folder, warn, None)
    };

    // 最近联系人 + 本地即时已发送归档 + 清理草稿
    let now = current_unix_seconds();
    let body_text_cache =
        (!request.body_text.trim().is_empty()).then_some(request.body_text.as_str());
    let body_html_cache =
        (!request.body_html.trim().is_empty()).then_some(request.body_html.as_str());
    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| MailCommandError::new("config", "邮箱数据库锁已损坏"))?;
        let contact_names: std::collections::HashMap<String, String> = db
            .list_contacts(&account.id)
            .unwrap_or_default()
            .into_iter()
            .filter(|row| !row.display_name.trim().is_empty())
            .map(|row| (row.email.trim().to_ascii_lowercase(), row.display_name))
            .collect();
        let mut local_sent_input = build_local_sent_input(
            &account,
            &message_id,
            &request,
            &accepted_recipients,
            &contact_names,
            now,
        );
        // Gmail API 发件直接返回真实远端消息 ID：用真实 remote_id 与稳定 UID 落库，避免占位记录与二次同步冲突
        if let Some(sent_id) = gmail_sent_id {
            local_sent_input.uid = gmail_api::stable_gmail_uid(&sent_id);
            local_sent_input.remote_id = sent_id;
        }
        let _ = db.insert_local_sent_message_with_attachments(
            &account.id,
            &local_sent_input,
            body_text_cache,
            body_html_cache,
            &sent_attachment_metas,
            50,
        );
        for address in &accepted_recipients {
            let _ = db.touch_contact(&account.id, address, "", now);
        }
        if let Some(draft_id) = request.draft_id.as_deref() {
            let _ = db.delete_draft(draft_id);
        }
    }
    let _ = app.emit("state:mail-updated", ());

    Ok(SendMailOutcome {
        message_id,
        accepted: accepted_recipients,
        rejected: rejected_recipients,
        saved_to_sent,
        sent_folder,
        warning,
    })
}

/// 草稿写入参数
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailDraftInput {
    /// 草稿 ID（为空表示新建）
    #[serde(default)]
    pub id: Option<String>,
    /// 所属账号
    pub account_id: String,
    /// 收件人
    #[serde(default)]
    pub to_addrs: Vec<String>,
    /// 抄送
    #[serde(default)]
    pub cc_addrs: Vec<String>,
    /// 密送
    #[serde(default)]
    pub bcc_addrs: Vec<String>,
    /// 主题
    #[serde(default)]
    pub subject: String,
    /// 富文本正文
    #[serde(default)]
    pub body_html: String,
    /// 纯文本正文
    #[serde(default)]
    pub body_text: String,
}

/// 列出草稿（可选按账号过滤）
#[tauri::command]
pub fn list_mail_drafts(
    state: State<'_, AppState>,
    account_id: Option<String>,
) -> Result<Vec<MailDraft>, String> {
    ensure_mail_unlocked(&state, "查看草稿")?;
    let db = state
        .mail_db
        .lock()
        .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
    db.list_drafts(account_id.as_deref())
}

/// 保存草稿（新建或覆盖），返回落库后的完整草稿
#[tauri::command]
pub fn save_mail_draft(
    app: AppHandle,
    state: State<'_, AppState>,
    draft: MailDraftInput,
) -> Result<MailDraft, String> {
    ensure_mail_unlocked(&state, "保存草稿")?;
    let now = current_unix_seconds();
    let id = draft
        .id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            format!("draft-{nanos}")
        });
    let created_at = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_draft(&id)?
            .map(|item| item.created_at)
            .unwrap_or(now)
    };
    let record = MailDraft {
        id: id.clone(),
        account_id: draft.account_id,
        to_addrs: draft.to_addrs,
        cc_addrs: draft.cc_addrs,
        bcc_addrs: draft.bcc_addrs,
        subject: draft.subject,
        body_html: draft.body_html,
        body_text: draft.body_text,
        created_at,
        updated_at: now,
    };
    {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.upsert_draft(&record)?;
    }
    let _ = app.emit("state:mail-updated", ());
    Ok(record)
}

/// 删除草稿
#[tauri::command]
pub fn delete_mail_draft(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    ensure_mail_unlocked(&state, "删除草稿")?;
    let removed = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.delete_draft(&id)?
    };
    let _ = app.emit("state:mail-updated", ());
    Ok(removed)
}

/// 诊断 LDAP 地址簿通道
#[tauri::command]
pub async fn test_ldap_connection(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<String, String> {
    if mail_privacy_locked(&state) {
        return Err("邮件已锁定，请先解锁后再测试通讯录".to_string());
    }
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
    };
    let settings = load_channel_settings(&state, &account)?;
    if settings.ldap_host.trim().is_empty() || settings.ldap_base_dn.trim().is_empty() {
        return Err("请先填写 LDAP 主机与基准 DN".to_string());
    }
    let credentials = state.read_mail_credentials(&account_id)?;
    let password = credentials
        .password
        .clone()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "缺少邮箱密码，无法绑定 LDAP".to_string())?;
    let bind_name = if settings.ldap_bind_name.trim().is_empty() {
        account.username.clone()
    } else {
        settings.ldap_bind_name.trim().to_string()
    };
    let target = ldap_client::LdapTarget {
        host: settings.ldap_host.trim().to_string(),
        port: settings.ldap_port,
        base_dn: settings.ldap_base_dn.trim().to_string(),
    };
    match tokio::time::timeout(
        std::time::Duration::from_secs(30),
        ldap_client::test_connection(&target, &bind_name, &password),
    )
    .await
    {
        Ok(result) => result,
        Err(_) => Err("LDAP 连接超时（30 秒）".to_string()),
    }
}

/// 同步通讯录：Exchange 账号同步 EWS 个人联系人；标准账号按 LDAP 首次全量 + 之后 uSNChanged 增量
#[tauri::command]
pub async fn sync_contacts(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
) -> Result<ContactSyncSummary, String> {
    ensure_mail_unlocked(&state, "同步通讯录")?;
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
    };

    if is_exchange_account(&account) {
        let credentials = state.read_mail_credentials(&account_id)?;
        let target = build_ews_target(&account)?;
        let auth = resolve_ews_auth(&account, &credentials)?;
        let fetched = match tokio::task::spawn_blocking(move || {
            ews_client::fetch_personal_contacts(&target, &auth)
        })
        .await
        {
            Ok(Ok(list)) => list,
            Ok(Err(err)) => {
                record_ldap_error(&state, &account_id, &err);
                return Err(err);
            }
            Err(err) => {
                let msg = format!("Exchange 联系人同步线程异常: {err}");
                record_ldap_error(&state, &account_id, &msg);
                return Err(msg);
            }
        };
        let now = current_unix_seconds();
        let rows: Vec<ContactRow> = fetched
            .iter()
            .map(|contact| ews_contact_to_row(&account_id, contact, "ews", now))
            .collect();
        let total = {
            let db = state
                .mail_db
                .lock()
                .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
            if db.get_channel_settings(&account_id)?.is_none() {
                db.save_channel_settings(&default_channel_settings(&account))?;
            }
            db.replace_contacts_by_source(&account_id, "ews", &rows)?;
            db.record_ldap_sync(&account_id, Some(now), None)?;
            db.count_contacts(&account_id)?
        };
        let _ = app.emit("state:contacts-updated", ());
        return Ok(ContactSyncSummary {
            total,
            fetched: rows.len() as u32,
            incremental: false,
            last_sync_at: Some(now),
        });
    }

    let settings = load_channel_settings(&state, &account)?;
    if settings.ldap_host.trim().is_empty() || settings.ldap_base_dn.trim().is_empty() {
        return Err("请先在「通讯录」中填写 LDAP 主机与基准 DN".to_string());
    }
    let credentials = state.read_mail_credentials(&account_id)?;
    let password = credentials
        .password
        .clone()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "缺少邮箱密码，无法绑定 LDAP".to_string())?;
    let bind_name = if settings.ldap_bind_name.trim().is_empty() {
        account.username.clone()
    } else {
        settings.ldap_bind_name.trim().to_string()
    };
    let since_usn = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.max_contact_usn(&account_id)?
    };
    let target = ldap_client::LdapTarget {
        host: settings.ldap_host.trim().to_string(),
        port: settings.ldap_port,
        base_dn: settings.ldap_base_dn.trim().to_string(),
    };

    let fetched = match tokio::time::timeout(
        std::time::Duration::from_secs(180),
        ldap_client::fetch_contacts(&target, &bind_name, &password, since_usn),
    )
    .await
    {
        Ok(Ok(contacts)) => contacts,
        Ok(Err(err)) => {
            record_ldap_error(&state, &account_id, &err);
            return Err(err);
        }
        Err(_) => {
            let err = "LDAP 同步超时（180 秒）".to_string();
            record_ldap_error(&state, &account_id, &err);
            return Err(err);
        }
    };

    let now = current_unix_seconds();
    let rows: Vec<ContactRow> = fetched
        .iter()
        .map(|contact| ContactRow {
            id: format!("{account_id}:{}", contact.email.to_ascii_lowercase()),
            account_id: account_id.clone(),
            email: contact.email.clone(),
            display_name: contact.display_name.clone(),
            department: contact.department.clone(),
            title: contact.title.clone(),
            phone: contact.phone.clone(),
            mobile: contact.mobile.clone(),
            office: contact.office.clone(),
            source: "ldap".to_string(),
            usn: contact.usn,
            hit_count: 0,
            updated_at: now,
        })
        .collect();

    let total = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        if db.get_channel_settings(&account_id)?.is_none() {
            db.save_channel_settings(&default_channel_settings(&account))?;
        }
        if since_usn.is_none() {
            db.replace_ldap_contacts(&account_id, &rows)?;
        } else {
            db.upsert_ldap_contacts(&rows)?;
        }
        db.record_ldap_sync(&account_id, Some(now), None)?;
        db.count_contacts(&account_id)?
    };
    let _ = app.emit("state:contacts-updated", ());
    Ok(ContactSyncSummary {
        total,
        fetched: rows.len() as u32,
        incremental: since_usn.is_some(),
        last_sync_at: Some(now),
    })
}

/// 按关键词即时查询 Exchange GAL 全局地址簿（EWS ResolveNames）并缓存进本地 contacts
#[tauri::command]
pub async fn resolve_exchange_contacts(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
    query: String,
) -> Result<Vec<ContactRow>, String> {
    ensure_mail_unlocked(&state, "搜索企业通讯录")?;
    let trimmed = query.trim().to_string();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let account = {
        let db = state
            .mail_db
            .lock()
            .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
        db.get_account(&account_id)?
            .ok_or_else(|| "未找到对应的邮箱账号".to_string())?
    };
    if !is_exchange_account(&account) {
        return Ok(Vec::new());
    }
    let credentials = state.read_mail_credentials(&account_id)?;
    let target = build_ews_target(&account)?;
    let auth = resolve_ews_auth(&account, &credentials)?;
    let resolved = match tokio::time::timeout(
        std::time::Duration::from_secs(15),
        tokio::task::spawn_blocking(move || ews_client::resolve_names(&target, &auth, &trimmed)),
    )
    .await
    {
        Ok(Ok(res)) => res?,
        Ok(Err(err)) => return Err(format!("Exchange 通讯录解析线程异常：{err}")),
        Err(_) => return Err("Exchange 企业通讯录查询超时（15 秒）".to_string()),
    };
    let now = current_unix_seconds();
    let rows: Vec<ContactRow> = resolved
        .iter()
        .map(|contact| ews_contact_to_row(&account_id, contact, "ews_gal", now))
        .collect();
    if !rows.is_empty() {
        {
            let db = state
                .mail_db
                .lock()
                .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
            db.upsert_contacts(&rows)?;
        }
        let _ = app.emit("state:contacts-updated", ());
    }
    Ok(rows)
}

/// 读取通讯录（前端在内存里做拼音检索）
#[tauri::command]
pub fn query_contacts(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Vec<ContactRow>, String> {
    ensure_mail_unlocked(&state, "读取通讯录")?;
    let db = state
        .mail_db
        .lock()
        .map_err(|_| "邮箱数据库锁已损坏".to_string())?;
    let mut contacts = db.list_contacts(&account_id)?;
    contacts.truncate(5000);
    Ok(contacts)
}

/// 记录通讯录同步失败原因（不覆盖上次成功时间）
fn record_ldap_error(state: &AppState, account_id: &str, message: &str) {
    if let Ok(db) = state.mail_db.lock() {
        let _ = db.record_ldap_sync(account_id, None, Some(message));
    }
}

/// 把前端生成的配置备份 JSON 落到数据目录下的 backups/ 并返回完整路径，
/// 这样界面可以明确告诉用户文件在哪，而不是让它消失在浏览器下载目录里。
#[tauri::command]
pub fn export_backup_json(content: String, state: State<'_, AppState>) -> Result<String, String> {
    let dir = state.paths.root.join("backups");
    std::fs::create_dir_all(&dir).map_err(|err| format!("创建备份目录失败: {err}"))?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let file = dir.join(format!("deck-pane-backup-{stamp}.json"));
    std::fs::write(&file, content).map_err(|err| format!("写入备份文件失败: {err}"))?;
    Ok(file.to_string_lossy().to_string())
}

/// 打开数据根目录（不存在时先创建），返回实际路径供界面提示
#[tauri::command]
pub async fn open_data_dir(app: AppHandle) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let dir = state.paths.root.clone();
        std::fs::create_dir_all(&dir).map_err(|err| format!("创建数据目录失败: {err}"))?;
        shell_ops::open_folder_or_terminal(&dir.to_string_lossy(), false)?;
        Ok(dir.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("打开数据目录任务异常: {e}"))?
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || shell_ops::open_url(&url))
        .await
        .map_err(|e| format!("打开外部链接任务异常: {e}"))?
}

/// 根据实际工作区逻辑分辨率（vp_w x vp_h）生成 5 张非等高 14px 错落紧凑 Bento 默认引导卡片
pub fn default_starter_cards_for_viewport(vp_w: f64, vp_h: f64) -> serde_json::Value {
    let vp_w = vp_w.max(960.0);
    let vp_h = vp_h.max(640.0);
    let snap16 = |val: f64| -> f64 { (val / 16.0).round().max(1.0) * 16.0 };
    let clamp = |val: f64, min: f64, max: f64| -> f64 { val.clamp(min, max) };

    let margin = 20.0;
    let gap = 14.0;
    let left_w = snap16(clamp(vp_w * 0.46, 448.0, (vp_w - 560.0).max(448.0)));
    let left_h = snap16(clamp(vp_h - 64.0, 480.0, vp_h - 48.0));

    let right_x = margin + left_w + gap;
    let col_w = snap16(((vp_w - right_x - margin - gap) / 2.0).max(240.0));
    let right_col2_x = right_x + col_w + gap;

    let tools_h = snap16(clamp(vp_h * 0.48, 288.0, 416.0));
    let notes_top = margin + tools_h + gap;
    let notes_h = snap16(clamp(
        vp_h * 0.27,
        208.0,
        (vp_h - notes_top - 24.0).max(208.0),
    ));

    let todo_h = snap16(clamp(vp_h * 0.37, 256.0, 336.0));
    let clip_top = margin + todo_h + gap;
    let clip_h = snap16(clamp(
        vp_h * 0.27,
        208.0,
        (vp_h - clip_top - 96.0).max(208.0),
    ));

    let rect = |px: f64, py: f64, w: f64, h: f64| -> serde_json::Value {
        serde_json::json!({
            "xPct": (px / vp_w * 10000.0).round() / 10000.0,
            "yPct": (py / vp_h * 10000.0).round() / 10000.0,
            "width": w as i32,
            "height": h as i32
        })
    };

    serde_json::json!([
        {
            "id": "starter-organizer",
            "kind": "plugin",
            "title": "桌面快捷整理",
            "pluginTypeId": "desktop-organizer",
            "pluginConfig": {
                "hideSystemIcons": true
            },
            "items": [],
            "hidden": false,
            "hiddenInDrawer": true,
            "pinnedInDrawer": false,
            "desktopLayout": rect(margin, margin, left_w, left_h),
            "drawerOrder": 0
        },
        {
            "id": "starter-tools",
            "kind": "container",
            "title": "开发工具 & 入口",
            "items": [],
            "hidden": false,
            "hiddenInDrawer": false,
            "pinnedInDrawer": false,
            "desktopLayout": rect(right_x, margin, col_w, tools_h),
            "drawerOrder": 1
        },
        {
            "id": "starter-todo",
            "kind": "plugin",
            "title": "Todo 待办",
            "pluginTypeId": "todo-list",
            "pluginConfig": {
                "defaultPriority": "medium"
            },
            "items": [],
            "hidden": false,
            "hiddenInDrawer": false,
            "pinnedInDrawer": false,
            "desktopLayout": rect(right_col2_x, margin, col_w, todo_h),
            "drawerOrder": 2
        },
        {
            "id": "starter-notes",
            "kind": "notes",
            "title": "随笔速记",
            "items": [],
            "hidden": false,
            "hiddenInDrawer": false,
            "pinnedInDrawer": false,
            "desktopLayout": rect(right_x, notes_top, col_w, notes_h),
            "drawerOrder": 3
        },
        {
            "id": "starter-clipboard",
            "kind": "plugin",
            "title": "剪贴板历史",
            "pluginTypeId": "clipboard-history",
            "pluginConfig": {
                "maxText": 200,
                "maxImages": 30
            },
            "items": [],
            "hidden": false,
            "hiddenInDrawer": false,
            "pinnedInDrawer": false,
            "desktopLayout": rect(right_col2_x, clip_top, col_w, clip_h),
            "drawerOrder": 4
        }
    ])
}

/// 构建首次启动默认引导卡片（默认按 1280x720 基准视口生成，实际启动由 setup 按主屏尺寸调用）
pub fn default_starter_cards() -> serde_json::Value {
    default_starter_cards_for_viewport(1280.0, 720.0)
}

/// 若配置目录尚未生成 cards.json，按当前主屏幕工作区逻辑尺寸直接生成并持久化紧凑 Bento 引导卡
pub fn seed_starter_cards_if_absent(paths: &DataPaths, vp_w: f64, vp_h: f64) {
    let cards_path = paths.config_dir.join("cards.json");
    if !cards_path.exists() {
        let starter = default_starter_cards_for_viewport(vp_w, vp_h);
        let _ = save_cards_to_paths(paths, &starter);
    }
}

/// 从配置目录读取 cards.json（首次启动文件不存在时生成并持久化引导卡片）
pub fn load_cards_from_paths(paths: &DataPaths) -> Result<serde_json::Value, String> {
    let cards_path = paths.config_dir.join("cards.json");
    if !cards_path.exists() {
        let starter = default_starter_cards();
        let _ = save_cards_to_paths(paths, &starter);
        return Ok(starter);
    }
    let raw = fs::read_to_string(&cards_path).map_err(|e| format!("读取卡片配置失败: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("解析卡片配置失败: {e}"))
}

/// 使用原子写盘与滚动快照保存 cards.json
pub fn save_cards_to_paths(paths: &DataPaths, cards: &serde_json::Value) -> Result<(), String> {
    let cards_path = paths.config_dir.join("cards.json");
    let introduces_pages = cards.as_array().is_some_and(|items| {
        items.iter().any(|card| {
            card.get("desktopLayout")
                .and_then(|v| v.get("page"))
                .is_some()
        })
    });
    let backup_path = paths.snapshots_dir.join("cards.pre-layout-v1.json");
    if introduces_pages && cards_path.exists() && !backup_path.exists() {
        let old_raw =
            fs::read_to_string(&cards_path).map_err(|e| format!("读取旧布局失败: {e}"))?;
        let old: serde_json::Value =
            serde_json::from_str(&old_raw).map_err(|e| format!("解析旧布局失败: {e}"))?;
        let has_legacy = old.as_array().is_some_and(|items| {
            items.iter().any(|card| {
                card.get("desktopLayout")
                    .is_some_and(|layout| layout.get("page").is_none())
            })
        });
        if has_legacy {
            atomic_write_with_snapshots(&backup_path, &paths.snapshots_dir, &old_raw, 0)
                .map_err(|e| format!("备份旧布局失败: {e}"))?;
        }
    }
    let encoded = serde_json::to_string_pretty(cards).map_err(|e| e.to_string())?;
    atomic_write_with_snapshots(
        &cards_path,
        &paths.snapshots_dir,
        &encoded,
        MAX_CONFIG_SNAPSHOTS,
    )
    .map_err(|e| format!("保存卡片配置失败: {e}"))
}

/// 从配置目录读取 layout_history.json（不存在时返回空数组）
pub fn load_layout_history_from_paths(paths: &DataPaths) -> Result<serde_json::Value, String> {
    let history_path = paths.config_dir.join("layout_history.json");
    if !history_path.exists() {
        return Ok(serde_json::json!([]));
    }
    let raw =
        fs::read_to_string(&history_path).map_err(|e| format!("读取布局历史记录失败: {e}"))?;
    let parsed: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析布局历史记录失败: {e}"))?;
    if parsed.is_array() {
        Ok(parsed)
    } else {
        Ok(serde_json::json!([]))
    }
}

/// 使用原子写盘保存 layout_history.json（限制最多保留 30 条记录）
pub fn save_layout_history_to_paths(
    paths: &DataPaths,
    history: &serde_json::Value,
) -> Result<(), String> {
    let arr = history
        .as_array()
        .ok_or_else(|| "布局历史记录必须为数组格式".to_string())?;
    let capped: Vec<serde_json::Value> = arr.iter().take(30).cloned().collect();
    let history_path = paths.config_dir.join("layout_history.json");
    let encoded = serde_json::to_string_pretty(&capped).map_err(|e| e.to_string())?;
    atomic_write_with_snapshots(
        &history_path,
        &paths.snapshots_dir,
        &encoded,
        MAX_CONFIG_SNAPSHOTS,
    )
    .map_err(|e| format!("保存布局历史记录失败: {e}"))
}

/// 从配置目录读取 settings.json（缺省字段自动回退默认值）
pub fn load_settings_from_paths(paths: &DataPaths) -> Result<DockSettingsData, String> {
    let settings_path = paths.config_dir.join("settings.json");
    if !settings_path.exists() {
        return Ok(DockSettingsData::default());
    }
    let raw = fs::read_to_string(&settings_path).map_err(|e| format!("读取设置失败: {e}"))?;
    let mut data: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析设置失败: {e}"))?;
    // 新版允许用户显式改回原快捷键，仅迁移没有触发方式的旧配置。
    if data.get("drawerTrigger").is_none() {
        if let Some(keys) = data.get_mut("hotkeys").and_then(|v| v.as_object_mut()) {
            let old = keys
                .get("toggleDrawer")
                .and_then(|v| v.as_str())
                .unwrap_or("Alt+\\");
            if old == "Alt+\\" || old.is_empty() {
                let candidate = keys
                    .get("desktopLauncher")
                    .and_then(|v| v.as_str())
                    .filter(|key| !key.trim().is_empty())
                    .unwrap_or("Shift+Space");
                let taken = ["newCard", "quickNote", "globalSearch"]
                    .iter()
                    .any(|field| {
                        keys.get(*field)
                            .and_then(|v| v.as_str())
                            .is_some_and(|key| key.eq_ignore_ascii_case(candidate))
                    });
                let chosen = if taken { "Alt+\\" } else { candidate };
                keys.insert("toggleDrawer".into(), chosen.into());
            }
        }
    }
    let mut settings: DockSettingsData =
        serde_json::from_value(data).map_err(|e| format!("解析设置失败: {e}"))?;
    // 透明度与磁贴尺寸做边界归一，防止手改配置文件后写入非法系数
    settings.card_opacity = settings.card_opacity.clamp(0.30, 1.0);
    settings.normalize_font_settings();
    settings.privacy.protection = normalize_protection_map(&settings.privacy.protection)
        .into_iter()
        .collect();
    Ok(settings)
}

/// 使用原子写盘与滚动快照保存 settings.json
pub fn save_settings_to_paths(
    paths: &DataPaths,
    settings: &DockSettingsData,
) -> Result<(), String> {
    let settings_path = paths.config_dir.join("settings.json");
    // 落盘前再归一一次字体字段：任何调用方（命令、导入备份、未来的批量入口）都绕不过去
    let mut normalized = settings.clone();
    normalized.normalize_font_settings();
    normalized.privacy.protection = normalize_protection_map(&normalized.privacy.protection)
        .into_iter()
        .collect();
    let encoded = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
    atomic_write_with_snapshots(
        &settings_path,
        &paths.snapshots_dir,
        &encoded,
        MAX_CONFIG_SNAPSHOTS,
    )
    .map_err(|e| format!("保存设置失败: {e}"))
}

/// 重新扫描本地插件目录并广播更新事件
pub fn reload_plugins_state(
    app: &AppHandle,
    state: &AppState,
) -> Result<Vec<LoadedPlugin>, String> {
    // 顺序：内置 → 旧数据目录 → 程序目录；后面的覆盖前面的，所以用户装的优先
    let scanned = scan_plugin_dirs(&state.paths.plugin_scan_dirs());
    let mut guard = state
        .plugins
        .lock()
        .map_err(|_| "插件状态锁已损坏".to_string())?;
    *guard = scanned.clone();
    let _ = app.emit("state:plugins-updated", &scanned);
    drop(guard);
    sync_privacy_domains(app, state, false);
    Ok(scanned)
}

/// 控制边缘抽屉 WebView2 挂起（TrySuspend）与恢复（Resume）状态
#[cfg(windows)]
pub fn set_drawer_suspended(drawer: &tauri::WebviewWindow, suspend: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_13;
    use webview2_com::TrySuspendCompletedHandler;
    use windows_core::Interface;

    let _ = drawer.with_webview(move |wv| unsafe {
        if let Ok(core) = wv.controller().CoreWebView2() {
            if let Ok(wv13) = core.cast::<ICoreWebView2_13>() {
                if suspend {
                    let handler = TrySuspendCompletedHandler::create(Box::new(|_, _| Ok(())));
                    let _ = wv13.TrySuspend(&handler);
                } else {
                    let _ = wv13.Resume();
                }
            }
        }
    });
}

/// 非 Windows 平台 WebView 挂起控制占位实现
#[cfg(not(windows))]
pub fn set_drawer_suspended(_drawer: &tauri::WebviewWindow, _suspend: bool) {}

/// 将 Tauri Monitor 矩形转换为 ScreenRect
fn monitor_to_screen_rect(monitor: &tauri::Monitor) -> ScreenRect {
    let pos = monitor.position();
    let size = monitor.size();
    ScreenRect {
        left: pos.x,
        top: pos.y,
        right: pos.x.saturating_add(size.width as i32),
        bottom: pos.y.saturating_add(size.height as i32),
    }
}

fn drawer_bounds(work: ScreenRect, edge: DockEdge, centered: bool) -> ScreenRect {
    let bounds = compute_drawer_bounds(work, edge);
    if !centered {
        return bounds;
    }
    // 沿用同一抽屉尺寸和方向，只平移到目标屏幕的工作区中心。
    let width = bounds.right - bounds.left;
    let height = bounds.bottom - bounds.top;
    let left = work.left + (work.right - work.left - width) / 2;
    let top = work.top + (work.bottom - work.top - height) / 2;
    ScreenRect {
        left,
        top,
        right: left + width,
        bottom: top + height,
    }
}

#[tauri::command]
pub fn drawer_centered(state: State<'_, AppState>) -> bool {
    state
        .drawer_centered
        .load(std::sync::atomic::Ordering::Acquire)
}

/// 居中呼出优先使用光标所在显示器，边缘呼出沿用主屏停靠。
pub fn position_drawer_window(app: &AppHandle, edge: DockEdge) -> Result<(), String> {
    let drawer = app
        .get_webview_window("drawer")
        .ok_or_else(|| "未找到抽屉窗口实例".to_string())?;
    let centered = drawer_centered(app.state::<AppState>());
    let target = if centered {
        app.cursor_position()
            .ok()
            .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
    } else {
        None
    }
    .or_else(|| app.primary_monitor().ok().flatten());
    let work_area_rect = if let Some(monitor) = target {
        let work_area = monitor.work_area();
        ScreenRect {
            left: work_area.position.x,
            top: work_area.position.y,
            right: work_area
                .position
                .x
                .saturating_add(work_area.size.width as i32),
            bottom: work_area
                .position
                .y
                .saturating_add(work_area.size.height as i32),
        }
    } else {
        ScreenRect {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1080,
        }
    };

    let bounds = drawer_bounds(work_area_rect, edge, centered);
    let width = (bounds.right - bounds.left).max(1) as u32;
    let height = (bounds.bottom - bounds.top).max(1) as u32;
    drawer
        .set_position(Position::Physical(PhysicalPosition::new(
            bounds.left,
            bounds.top,
        )))
        .map_err(|e| e.to_string())?;
    drawer
        .set_size(Size::Physical(PhysicalSize::new(width, height)))
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    if let Ok(hwnd) = drawer.hwnd() {
        let _ = apply_dwm_acrylic(hwnd.0 as isize, false);
    }
    Ok(())
}

/// 串行保护按需创建的窗口，仅由后台或异步线程获取，严禁在主 UI 线程同步等待。
fn window_create_lock() -> &'static Mutex<()> {
    static LOCK: std::sync::OnceLock<Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// 按需懒创建边缘抽屉窗口（启动时不预创建，减少空闲 WebView2 进程常驻内存）
pub fn ensure_drawer_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("drawer") {
        return Ok(existing);
    }
    let _guard = window_create_lock()
        .lock()
        .map_err(|_| "窗口创建锁已损坏".to_string())?;
    if let Some(existing) = app.get_webview_window("drawer") {
        return Ok(existing);
    }
    WebviewWindowBuilder::new(app, "drawer", WebviewUrl::App("drawer.html".into()))
        .title("Deck Pane Drawer")
        .transparent(true)
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .build()
        .map_err(|e| format!("创建抽屉窗口失败: {e}"))
}

/// 按需懒创建设置与插件中心窗口（关闭后自动销毁释放 WebView2 进程）
pub fn ensure_settings_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    ensure_settings_window_with_tab(app, None)
}

/// 白名单校验设置窗体目标页签，防止注入非法 URL 片段
fn sanitize_settings_tab(tab: Option<&str>) -> Option<&'static str> {
    match tab {
        Some("general") => Some("general"),
        Some("edge") => Some("edge"),
        Some("hotkeys") => Some("hotkeys"),
        Some("themes") => Some("themes"),
        Some("plugins") => Some("plugins"),
        Some("data") => Some("data"),
        Some("privacy") => Some("privacy"),
        Some("reminders") => Some("reminders"),
        _ => None,
    }
}

/// 按需懒创建设置与插件中心窗口，并支持在首次创建时携带目标页签参数
fn ensure_settings_window_with_tab(
    app: &AppHandle,
    tab: Option<&str>,
) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("settings") {
        return Ok(existing);
    }
    let _guard = window_create_lock()
        .lock()
        .map_err(|_| "窗口创建锁已损坏".to_string())?;
    if let Some(existing) = app.get_webview_window("settings") {
        return Ok(existing);
    }
    let url = match sanitize_settings_tab(tab) {
        Some(target_tab) => format!("settings.html?tab={target_tab}"),
        None => "settings.html".to_string(),
    };
    WebviewWindowBuilder::new(app, "settings", WebviewUrl::App(url.into()))
        .title("Deck Pane 设置与插件中心")
        .inner_size(980.0, 680.0)
        .decorations(false)
        .shadow(true)
        .visible(false)
        .build()
        .map_err(|e| format!("创建设置窗口失败: {e}"))
}

/// 恢复并显示聚焦边缘抽屉窗口
pub fn show_drawer_window(app: &AppHandle) -> Result<(), String> {
    show_drawer_at(app, false)
}

pub fn toggle_centered_drawer(app: &AppHandle) -> Result<(), String> {
    if drawer_centered(app.state::<AppState>())
        && app
            .get_webview_window("drawer")
            .is_some_and(|window| window.is_visible().unwrap_or(false))
    {
        return hide_drawer_window(app);
    }
    show_drawer_at(app, true)
}

fn show_drawer_at(app: &AppHandle, centered: bool) -> Result<(), String> {
    // 先记录位置，首次加载时前端即使错过 shown 事件也能读取。
    app.state::<AppState>()
        .drawer_centered
        .store(centered, std::sync::atomic::Ordering::Release);
    let drawer = ensure_drawer_window(app)?;
    let edge = app
        .try_state::<AppState>()
        .and_then(|state| load_settings_from_paths(&state.paths).ok())
        .map(|settings| settings.dock_edge)
        .unwrap_or(DockEdge::Right);
    position_drawer_window(app, edge)?;
    set_drawer_suspended(&drawer, false);
    drawer.show().map_err(|e| e.to_string())?;
    let _ = drawer.set_focus();
    let _ = app.emit("drawer:shown", centered);
    Ok(())
}

/// 隐藏并挂起边缘抽屉窗口以释放内存资源
pub fn hide_drawer_window(app: &AppHandle) -> Result<(), String> {
    let Some(drawer) = app.get_webview_window("drawer") else {
        return Ok(());
    };
    drawer.hide().map_err(|e| e.to_string())?;
    set_drawer_suspended(&drawer, true);
    Ok(())
}

/// 切换边缘抽屉窗口可见状态并返回最新可见性
pub fn toggle_drawer_window(app: &AppHandle) -> Result<bool, String> {
    if let Some(drawer) = app.get_webview_window("drawer") {
        if drawer.is_visible().unwrap_or(false) {
            hide_drawer_window(app)?;
            return Ok(false);
        }
    }
    show_drawer_window(app)?;
    Ok(true)
}

/// 邮箱私密门禁：锁定期间拒绝读正文、同步、草稿、通讯录与通道配置（fail-closed）
fn mail_privacy_locked(state: &AppState) -> bool {
    state
        .privacy
        .lock()
        .map(|guard| guard.is_locked(MAIL_DOMAIN, now_secs()))
        .unwrap_or(true)
}

/// 统一的邮箱私密门禁守卫：锁定时返回明确中文拒止提示
fn ensure_mail_unlocked(state: &AppState, action: &str) -> Result<(), String> {
    if mail_privacy_locked(state) {
        return Err(format!("邮件已锁定，请先解锁后再{action}"));
    }
    Ok(())
}
/// 当前时间戳（Unix 秒），用于私密门禁的惰性过期判定
fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 广播私密门禁状态（桌面态与抽屉态据此同步遮罩）
fn broadcast_privacy(app: &AppHandle, state: &AppState) {
    let snapshot = state.privacy.lock().map(|guard| guard.snapshot(now_secs()));
    if let Ok(snapshot) = snapshot {
        let _ = app.emit("state:privacy-updated", snapshot);
    }
}

/// 由当前设置与已加载插件生成期望的隐私 domain 列表（内置 + 插件 privacy 卡片）
fn privacy_domain_desired(
    state: &AppState,
    settings: &DockSettingsData,
) -> std::collections::BTreeMap<String, bool> {
    let mut desired = std::collections::BTreeMap::new();
    for key in [MAIL_DOMAIN, VAULT_DOMAIN] {
        desired.insert(
            key.to_string(),
            protection_enabled(&settings.privacy.protection, key),
        );
    }
    if let Ok(plugins) = state.plugins.lock() {
        for plugin in plugins.iter() {
            for card_type in &plugin.manifest.contributes.card_types {
                if card_type.privacy {
                    let domain = format!("plugin:{}", card_type.type_id);
                    desired.insert(
                        domain.clone(),
                        protection_enabled(&settings.privacy.protection, &domain),
                    );
                }
            }
        }
    }
    desired
}

/// 同步隐私 domain：启动时应用 protection 配置；插件变更时只增删 domain，保留已存在授权状态
pub fn sync_privacy_domains(app: &AppHandle, state: &AppState, apply_protection: bool) {
    let settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    let desired = privacy_domain_desired(state, &settings);
    let changed = if let Ok(mut guard) = state.privacy.lock() {
        guard.set_base_timeout(settings.privacy.auto_lock_minutes);
        if apply_protection {
            guard.apply_base_protection(&desired);
            true
        } else {
            guard.sync_domains(&desired)
        }
    } else {
        false
    };
    if apply_protection || changed {
        broadcast_privacy(app, state);
    }
}

/// 读取私密门禁状态
#[tauri::command]
pub fn privacy_status(state: State<'_, AppState>) -> Result<PrivacySnapshot, String> {
    let guard = state
        .privacy
        .lock()
        .map_err(|_| "隐私状态锁已损坏".to_string())?;
    Ok(guard.snapshot(now_secs()))
}

/// 记录活动并顺延授权
#[tauri::command]
pub fn privacy_touch(
    app: AppHandle,
    domain: String,
    state: State<'_, AppState>,
) -> Result<PrivacySnapshot, String> {
    let target = normalize_domain(&domain)?;
    let now = now_secs();
    let snapshot = {
        let mut guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        guard.touch(&target, now)?;
        guard.snapshot(now)
    };
    broadcast_privacy(&app, &state);
    Ok(snapshot)
}

/// 立即锁定指定领域
#[tauri::command]
pub fn privacy_lock(
    app: AppHandle,
    domain: String,
    state: State<'_, AppState>,
) -> Result<PrivacySnapshot, String> {
    let target = normalize_domain(&domain)?;
    let now = now_secs();
    let snapshot = {
        let mut guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        guard.lock(&target)?;
        guard.snapshot(now)
    };
    broadcast_privacy(&app, &state);
    Ok(snapshot)
}

/// 通过 Windows Hello 解锁私密领域（异步放到阻塞线程池，避免 WinRT 验证对话框卡死主消息循环）
#[tauri::command]
pub async fn privacy_unlock_with_hello(
    app: AppHandle,
    domain: String,
) -> Result<PrivacySnapshot, String> {
    tokio::task::spawn_blocking(move || {
        use crate::win32::hello::{
            availability, request_verification, HelloAvailability, HelloOutcome,
        };

        let state = app.state::<AppState>();
        let target = normalize_domain(&domain)?;
        // 设置里关掉 Hello 后，前端应直接走主密码
        let hello_enabled = load_settings_from_paths(&state.paths)
            .map(|settings| settings.privacy.hello_enabled)
            .unwrap_or(true);
        if !hello_enabled {
            return Err("hello_unavailable:DisabledByUser".to_string());
        }
        let available = availability();
        if available != HelloAvailability::Available {
            return Err(format!("hello_unavailable:{available:?}"));
        }
        match request_verification("解锁 Deck Pane 私密内容") {
            Ok(HelloOutcome::Verified) => {
                let snapshot = {
                    let mut guard = state
                        .privacy
                        .lock()
                        .map_err(|_| "隐私状态锁已损坏".to_string())?;
                    guard.unlock(&target, now_secs())?;
                    guard.snapshot(now_secs())
                };
                broadcast_privacy(&app, &state);
                Ok(snapshot)
            }
            Ok(outcome) => Err(format!("hello_denied:{outcome:?}")),
            Err(err) => Err(format!("hello_error:{err}")),
        }
    })
    .await
    .map_err(|e| format!("Windows Hello 解锁线程异常: {e}"))?
}
/// 立即锁定全部私密领域
#[tauri::command]
pub fn privacy_lock_all(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<PrivacySnapshot, String> {
    let snapshot = {
        let mut guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        guard.lock_all();
        guard.snapshot(now_secs())
    };
    broadcast_privacy(&app, &state);
    Ok(snapshot)
}

/// 用主密码解锁（复用保险箱校验：无主密码库直接通过，有主密码库校验 KDF）
#[tauri::command]
pub fn privacy_unlock_with_master_password(
    app: AppHandle,
    domain: String,
    password: String,
    state: State<'_, AppState>,
) -> Result<PrivacySnapshot, String> {
    let target = normalize_domain(&domain)?;
    if password.trim().is_empty() {
        return Err("master_password_invalid:密码不能为空".to_string());
    }
    let verified =
        state.unlock_vault_inner(None).is_ok() || state.unlock_vault_inner(Some(password)).is_ok();
    if !verified {
        return Err("master_password_invalid:主密码错误".to_string());
    }
    let snapshot = {
        let mut guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        guard.unlock(&target, now_secs())?;
        guard.snapshot(now_secs())
    };
    broadcast_privacy(&app, &state);
    Ok(snapshot)
}

/// 保存私密门禁选项（失焦即锁 / Hello 开关）
#[tauri::command]
pub fn privacy_set_options(
    app: AppHandle,
    lock_on_blur: bool,
    hello_enabled: bool,
    state: State<'_, AppState>,
) -> Result<PrivacySettingsData, String> {
    let mut settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    settings.privacy.lock_on_blur = lock_on_blur;
    settings.privacy.hello_enabled = hello_enabled;
    save_settings_to_paths(&state.paths, &settings)?;
    broadcast_privacy(&app, &state);
    let _ = app.emit("state:settings-updated", &settings);
    Ok(settings.privacy)
}

/// 设置单个隐私领域的保护开关：关闭必须已解锁；开启会立即重新锁定
#[tauri::command]
pub fn privacy_set_protection(
    app: AppHandle,
    domain: String,
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<PrivacySnapshot, String> {
    let target = normalize_domain(&domain)?;
    let now = now_secs();
    {
        let guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        if !guard.is_registered(&target) {
            return Err(format!("未知的私密领域: {domain}"));
        }
        if !enabled && guard.is_locked(&target, now) {
            return Err("请先解锁后再关闭该卡片的隐私锁".to_string());
        }
    }
    let mut settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    settings.privacy.protection = normalize_protection_map(&settings.privacy.protection)
        .into_iter()
        .collect();
    settings.privacy.protection.insert(target.clone(), enabled);
    save_settings_to_paths(&state.paths, &settings)?;
    let snapshot = {
        let mut guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        guard.set_protection(&target, enabled)?;
        guard.snapshot(now_secs())
    };
    broadcast_privacy(&app, &state);
    Ok(snapshot)
}
/// 设置自动锁超时（分钟，0 表示不自动锁）
#[tauri::command]
pub fn privacy_set_timeout(
    app: AppHandle,
    domain: String,
    minutes: u32,
    state: State<'_, AppState>,
) -> Result<PrivacySnapshot, String> {
    let target = normalize_domain(&domain)?;
    let snapshot = {
        let mut guard = state
            .privacy
            .lock()
            .map_err(|_| "隐私状态锁已损坏".to_string())?;
        if !guard.is_registered(&target) {
            return Err(format!("未知的私密领域: {domain}"));
        }
        guard.set_timeout_all(minutes, now_secs());
        guard.snapshot(now_secs())
    };
    broadcast_privacy(&app, &state);
    Ok(snapshot)
}
/// 显示并聚焦设置与插件中心窗口
pub fn show_settings_window(app: &AppHandle) -> Result<(), String> {
    show_settings_window_tab(app, None)
}

/// 显示并聚焦设置与插件中心窗口，并在指定了 tab 时切换到目标页签
pub fn show_settings_window_tab(app: &AppHandle, tab: Option<&str>) -> Result<(), String> {
    let target_tab = sanitize_settings_tab(tab);
    let settings = ensure_settings_window_with_tab(app, target_tab)?;
    settings.show().map_err(|e| e.to_string())?;
    let _ = settings.unminimize();
    if let Some(tab_id) = target_tab {
        let _ = settings.emit("settings:navigate-tab", tab_id);
    }
    settings.set_focus().map_err(|e| e.to_string())
}

/// 共享实现：读取指定保险箱条目明文并写入 30 秒自动清空的隔离剪贴板
/// 生成保险箱条目的可读复制文本：名称 / 主机 / 账号 / 密码
///
/// 邮箱联动条目在保险箱中保存的是加密凭据 JSON，直接复制会让用户拿到一段 JSON；
/// 这里取出其中的密码（或 OAuth2 说明），并且**绝不**包含 client secret、refresh token。
fn vault_copy_text(entry: &VaultPlainEntry) -> String {
    let mut lines: Vec<String> = vec![format!("名称：{}", entry.label)];
    if !entry.host.trim().is_empty() {
        lines.push(format!("主机：{}", entry.host));
    }
    if !entry.username.trim().is_empty() {
        lines.push(format!("账号：{}", entry.username));
    }
    lines.push(format!("密码：{}", vault_secret_display(entry)));
    if entry.source.as_deref() == Some("mail") {
        lines.push("类型：邮箱账号（由邮箱卡片联动维护）".to_string());
    }
    lines.join("\n")
}

/// 解析条目的可复制密码文本（邮箱联动条目从加密凭据中取密码，不外泄其他字段）
fn vault_secret_display(entry: &VaultPlainEntry) -> String {
    if entry.source.as_deref() != Some("mail") {
        return entry.secret.clone();
    }
    match MailCredentials::decode(&entry.secret) {
        Ok(credentials) => match credentials
            .password
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            Some(password) => password.to_string(),
            None if credentials.has_refresh_token() => "（OAuth2 授权，无固定密码）".to_string(),
            None => "（未保存密码）".to_string(),
        },
        Err(_) => entry.secret.clone(),
    }
}

/// 复制保险箱条目到隔离剪贴板（统一为可读文本格式）并安排自动清空
fn copy_vault_secret_internal(id: &str, state: &AppState) -> Result<(), String> {
    let entry = state.reveal_vault_entry_inner(id)?;
    shell_ops::copy_secret_with_auto_clear(vault_copy_text(&entry), VAULT_CLIPBOARD_CLEAR_SECS)
}

fn merge_viewport_geometry(
    mut current: serde_json::Value,
    incoming: &serde_json::Value,
) -> serde_json::Value {
    let (Some(items), Some(changes)) = (current.as_array_mut(), incoming.as_array()) else {
        return current;
    };
    for item in items {
        let Some(id) = item.get("id").and_then(|v| v.as_str()).map(str::to_owned) else {
            continue;
        };
        let Some(source) = changes
            .iter()
            .find(|card| card.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
        else {
            continue;
        };
        let Some(target) = item.as_object_mut() else {
            continue;
        };
        for field in ["desktopLayout", "desktopLayoutsByViewport"] {
            if let Some(value) = source.get(field) {
                target.insert(field.to_string(), value.clone());
            }
        }
    }
    current
}

fn same_card_ids(a: &serde_json::Value, b: &serde_json::Value) -> bool {
    let (Some(a), Some(b)) = (a.as_array(), b.as_array()) else {
        return false;
    };
    let ids = |cards: &[serde_json::Value]| -> Option<std::collections::BTreeSet<String>> {
        let values: Option<Vec<String>> = cards
            .iter()
            .map(|card| card.get("id")?.as_str().map(str::to_owned))
            .collect();
        let values = values?;
        let set: std::collections::BTreeSet<_> = values.iter().cloned().collect();
        (set.len() == values.len()).then_some(set)
    };
    matches!((ids(a), ids(b)), (Some(left), Some(right)) if left == right)
}

fn preserve_desktop_geometry(
    mut incoming: serde_json::Value,
    current: &serde_json::Value,
) -> serde_json::Value {
    let (Some(items), Some(existing)) = (incoming.as_array_mut(), current.as_array()) else {
        return incoming;
    };
    for item in items {
        let Some(id) = item.get("id").and_then(|v| v.as_str()).map(str::to_owned) else {
            continue;
        };
        let Some(source) = existing
            .iter()
            .find(|card| card.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
        else {
            continue;
        };
        let Some(target) = item.as_object_mut() else {
            continue;
        };
        for field in ["desktopLayout", "desktopLayoutsByViewport"] {
            if let Some(value) = source.get(field) {
                target.insert(field.to_string(), value.clone());
            } else {
                target.remove(field);
            }
        }
    }
    incoming
}

/// 加载全部卡片配置
#[tauri::command]
pub fn load_cards(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    load_cards_from_paths(&state.paths)
}

/// 保存卡片配置并向所有窗口广播同步事件
#[tauri::command]
pub fn save_cards(
    mut cards: serde_json::Value,
    preserve_desktop: Option<bool>,
    geometry_only: Option<bool>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    {
        let _guard = state
            .cards_write_lock
            .lock()
            .map_err(|_| "卡片存储锁已损坏".to_string())?;
        if geometry_only.unwrap_or(false) {
            let current = load_cards_from_paths(&state.paths)?;
            if !same_card_ids(&current, &cards) {
                return Err("卡片列表已变化，请重新计算布局".to_string());
            }
            cards = merge_viewport_geometry(current, &cards);
        } else if preserve_desktop.unwrap_or(false) {
            let current = load_cards_from_paths(&state.paths)?;
            cards = preserve_desktop_geometry(cards, &current);
        }
        save_cards_to_paths(&state.paths, &cards)?;
    }
    state
        .cards_rev
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let _ = app.emit("state:cards-updated", &cards);
    Ok(())
}

/// 在已持久化卡片列表中按 id 原位替换单张卡片，未找到则拒绝覆写
pub fn apply_card_patch_in_list(
    cards: &mut serde_json::Value,
    mut card: serde_json::Value,
    preserve_desktop: bool,
) -> Result<serde_json::Value, String> {
    let target_id = card
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|id| !id.trim().is_empty())
        .ok_or_else(|| "局部更新缺少有效的卡片 id".to_string())?
        .to_string();
    let list = cards
        .as_array_mut()
        .ok_or_else(|| "cards.json 根节点不是数组".to_string())?;
    let slot = list
        .iter_mut()
        .find(|item| item.get("id").and_then(|v| v.as_str()) == Some(target_id.as_str()))
        .ok_or_else(|| format!("未找到待更新的卡片: {target_id}"))?;
    if preserve_desktop {
        if let (Some(target_obj), Some(existing_obj)) = (card.as_object_mut(), slot.as_object()) {
            for field in ["desktopLayout", "desktopLayoutsByViewport"] {
                if let Some(value) = existing_obj.get(field) {
                    target_obj.insert(field.to_string(), value.clone());
                } else {
                    target_obj.remove(field);
                }
            }
        }
    }
    *slot = card.clone();
    Ok(card)
}

/// 单卡增量保存并仅广播变更的卡片对象（免除全量 cards.json IPC 序列化与全体组件重绘）
#[tauri::command]
pub fn patch_card(
    card: serde_json::Value,
    preserve_desktop: Option<bool>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<u64, String> {
    let updated = {
        let _guard = state
            .cards_write_lock
            .lock()
            .map_err(|_| "卡片存储锁已损坏".to_string())?;
        let mut cards = load_cards_from_paths(&state.paths)?;
        let updated =
            apply_card_patch_in_list(&mut cards, card, preserve_desktop.unwrap_or(false))?;
        save_cards_to_paths(&state.paths, &cards)?;
        updated
    };
    let rev = state
        .cards_rev
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        + 1;
    let _ = app.emit(
        "state:card-patched",
        serde_json::json!({
            "card": updated,
            "rev": rev,
        }),
    );
    Ok(rev)
}

/// 预览周期规则的下次触发时间（前端「识别结果确认条」用）
#[tauri::command]
pub fn reminder_preview(recurrence: serde_json::Value) -> Result<Option<String>, String> {
    let parsed: crate::reminders::Recurrence =
        serde_json::from_value(recurrence).map_err(|e| format!("周期规则格式不正确: {e}"))?;
    let item = crate::reminders::ReminderItem {
        card_id: String::new(),
        entry_id: String::new(),
        title: String::new(),
        kind: "recurring".to_string(),
        remind_at: None,
        recurrence: Some(parsed),
        last_done_date: None,
        snoozed_until: None,
    };
    Ok(crate::reminders::next_fire_at(&item, chrono::Local::now()).map(|d| d.to_rfc3339()))
}

/// 加载桌面布局历史记录
#[tauri::command]
pub fn load_layout_history(state: State<'_, AppState>) -> Result<serde_json::Value, String> {
    load_layout_history_from_paths(&state.paths)
}

/// 保存桌面布局历史记录并广播同步事件
#[tauri::command]
pub fn save_layout_history(
    history: serde_json::Value,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    save_layout_history_to_paths(&state.paths, &history)?;
    let _ = app.emit("state:layout-history-updated", &history);
    Ok(())
}

/// 加载应用全局设置
#[tauri::command]
pub fn load_settings(state: State<'_, AppState>) -> Result<DockSettingsData, String> {
    load_settings_from_paths(&state.paths)
}

/// 保存应用全局设置，更新引导目录指针、同步系统自启与运行时句柄并广播更新
#[tauri::command]
pub fn save_settings(
    mut settings: DockSettingsData,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    settings.card_opacity = settings.card_opacity.clamp(0.30, 1.0);
    settings.normalize_font_settings();
    settings.privacy.auto_lock_minutes =
        crate::storage::privacy::normalize_timeout(settings.privacy.auto_lock_minutes);
    let prev_settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    save_settings_to_paths(&state.paths, &settings)?;
    write_bootstrap_custom_dir(&state.bootstrap_file, settings.custom_data_dir.as_deref())?;
    shell_ops::set_autostart_enabled(settings.autostart)?;

    let edge_changed = prev_settings.dock_edge != settings.dock_edge;
    let hotkeys_changed = prev_settings.hotkeys != settings.hotkeys
        || (prev_settings.drawer_trigger == DrawerTrigger::Edge)
            != (settings.drawer_trigger == DrawerTrigger::Edge);
    crate::apply_runtime_settings_reload(&app, &settings, edge_changed, hotkeys_changed)?;

    // 胶囊常驻开关即时生效：开→挂出来，关→收起。
    // 注意：save_settings 是同步命令，跑在 UI 线程上；在这里直接建窗口会把事件循环卡死
    // （真机表现为窗口「未响应」），所以一律丢到异步运行时里做。
    if prev_settings.reminders.capsule_pinned != settings.reminders.capsule_pinned {
        let handle = app.clone();
        match settings.reminders.capsule_pinned {
            Some(true) => {
                tauri::async_runtime::spawn(async move {
                    let _ = show_capsule(&handle, 220.0, 44.0);
                });
            }
            Some(false) => {
                tauri::async_runtime::spawn(async move {
                    let _ = hide_capsule(&handle);
                });
            }
            None => {}
        }
    }

    if prev_settings.ingress_enabled != settings.ingress_enabled
        || prev_settings.ingress_port != settings.ingress_port
    {
        if let Some(runtime) = app.try_state::<crate::ingress::IngressRuntime>() {
            runtime.reconcile(&app, settings.ingress_enabled, settings.ingress_port)?;
        }
    }

    // 同步私密门禁自动锁超时（含导入备份等任意 save_settings 入口）；仅在确实变化时重算截止时间
    let privacy_timeout_changed = state
        .privacy
        .lock()
        .map(|mut guard| {
            let target = settings.privacy.auto_lock_minutes;
            if guard.default_timeout() == target {
                return false;
            }
            let now = now_secs();
            guard.set_timeout_all(target, now);
            true
        })
        .unwrap_or(false);
    if privacy_timeout_changed {
        broadcast_privacy(&app, &state);
    }

    let _ = app.emit("state:settings-updated", &settings);
    Ok(())
}

/// 枚举本机已安装字体家族名（只返回字体名，不加载也不分发任何字体文件）
#[tauri::command]
pub fn list_system_fonts() -> Result<Vec<String>, String> {
    crate::win32::fonts::list_system_fonts()
}

/// 列出当前已加载的全部合法插件
#[tauri::command]
pub fn list_plugins(state: State<'_, AppState>) -> Result<Vec<LoadedPlugin>, String> {
    let guard = state
        .plugins
        .lock()
        .map_err(|_| "插件状态锁已损坏".to_string())?;
    Ok(guard.clone())
}

/// 热重载本地插件目录并广播更新
#[tauri::command]
pub fn reload_plugins(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<LoadedPlugin>, String> {
    reload_plugins_state(&app, &state)
}

/// 保存独立 Markdown 随笔、更新 FTS5 索引并向桌面态与抽屉态广播刷新通知
#[tauri::command]
pub fn save_note(
    id: String,
    title: String,
    tags: Vec<String>,
    body: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<NoteMeta, String> {
    let meta = {
        let guard = state
            .notes
            .lock()
            .map_err(|_| "随笔存储锁已损坏".to_string())?;
        guard.save_note(&id, &title, &tags, &body)?
    };
    let _ = app.emit("state:notes-updated", ());
    Ok(meta)
}

/// 列出全部已保存随笔的元数据摘要
#[tauri::command]
pub fn list_notes(state: State<'_, AppState>) -> Result<Vec<NoteMeta>, String> {
    let guard = state
        .notes
        .lock()
        .map_err(|_| "随笔存储锁已损坏".to_string())?;
    guard.list_notes()
}

/// 基于 SQLite FTS5 检索随笔元数据
#[tauri::command]
pub fn search_notes(query: String, state: State<'_, AppState>) -> Result<Vec<NoteMeta>, String> {
    let guard = state
        .notes
        .lock()
        .map_err(|_| "随笔存储锁已损坏".to_string())?;
    guard.search(&query)
}

/// 读取指定随笔的完整内容详情（含超过 120 字符的完整正文）
#[tauri::command]
pub fn read_note(id: String, state: State<'_, AppState>) -> Result<NoteDetail, String> {
    let guard = state
        .notes
        .lock()
        .map_err(|_| "随笔存储锁已损坏".to_string())?;
    guard.read_note(&id)
}

/// 使用可选主密码解锁保险箱会话
#[tauri::command]
pub fn unlock_vault(
    master_password: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.unlock_vault_inner(master_password)
}

/// 列出全部脱敏后的保险箱条目（严禁返回明文凭据）
#[tauri::command]
pub fn list_vault_entries(state: State<'_, AppState>) -> Result<Vec<VaultMaskedEntry>, String> {
    state.list_vault_entries_inner()
}

/// 新增或更新保险箱条目并立即加密落盘，同时广播双态刷新事件
#[tauri::command]
pub fn upsert_vault_entry(
    entry: VaultPlainEntry,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.upsert_vault_entry_inner(entry)?;
    let _ = app.emit("state:vault-updated", ());
    Ok(())
}

/// 删除保险箱条目并广播刷新事件
#[tauri::command]
pub fn delete_vault_entry(
    id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let removed = state.delete_vault_entry_inner(&id)?;
    if removed {
        let _ = app.emit("state:vault-updated", ());
    }
    Ok(removed)
}

/// 复制保险箱凭据到隔离剪贴板并安排 30 秒后自动清空
#[tauri::command]
pub fn copy_vault_secret(id: String, state: State<'_, AppState>) -> Result<(), String> {
    copy_vault_secret_internal(&id, &state)
}

/// 复制保险箱凭据到隔离剪贴板并安排 30 秒后自动清空（兼容计划书命名）
#[tauri::command]
pub fn copy_vault_secret_and_schedule_clear(
    id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    copy_vault_secret_internal(&id, &state)
}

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
        let orphan_images =
            guard.insert_entry(&id, &kind, &content, validated_image_path.as_deref(), pinned)?;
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
        let orphan_images = match guard.insert_entry(
            &id,
            kind,
            &content,
            committed_image_path.as_deref(),
            false,
        ) {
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
pub async fn write_system_clipboard_image(image_path: String, app: AppHandle) -> Result<(), String> {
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
    rx.await
        .map_err(|_| "原生拖放会话被中断".to_string())?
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
// ===== 提醒服务：设置结构、命令与胶囊窗口 =====

/// 勿扰时段（HH:MM，支持跨零点）
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuietHours {
    pub enabled: bool,
    pub start: String,
    pub end: String,
}

/// 提醒相关全局设置
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderSettings {
    /// 旧数据是否已完成一次性迁移
    pub migrated_at: Option<String>,
    /// 全局默认通道：auto / capsule / system
    pub default_delivery: Option<String>,
    /// 勿扰时段
    pub quiet_hours: Option<QuietHours>,
    /// 新建提醒默认提前分钟数（0 表示不提前）
    pub default_lead_minutes: Option<i64>,
    /// 是否启用胶囊；关掉后全部走系统通知
    pub capsule_enabled: Option<bool>,
    /// 胶囊常驻：开启后胶囊一直挂在屏幕顶部，没有待提醒时也保持折叠态
    pub capsule_pinned: Option<bool>,
}

/// 提交或更新一条提醒（幂等键：producerCardId + sourceEntryId）
#[tauri::command]
pub async fn reminder_put(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: crate::reminders::ReminderPut,
) -> Result<crate::reminders::UpsertOutcome, String> {
    let outcome = {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        store.upsert(payload)?
    };
    let _ = app.emit("state:reminders-updated", ());
    state.reminder_wakeup.notify_one();
    Ok(outcome)
}

/// 按主题前缀与增量游标查询通用事件收件箱（支持任意原生卡/沙箱插件消费外部或总线消息）
#[tauri::command]
pub async fn bus_query_events(
    state: State<'_, AppState>,
    query: crate::reminders::BusEventQuery,
) -> Result<Vec<crate::reminders::BusEventRecord>, String> {
    let store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
    store.query_bus_events(query)
}

/// 一级能力发现：列出声明了消息总线契约的卡片摘要列表（省 Token）
#[tauri::command]
pub fn bus_list_capabilities(
    app: AppHandle,
    state: State<'_, AppState>,
    include_offline: Option<bool>,
) -> Vec<crate::bus::CardCapabilitySummary> {
    app.try_state::<crate::bus::BusRuntime>()
        .map(|rt| rt.list_capabilities(&state, include_offline.unwrap_or(true)))
        .unwrap_or_default()
}

/// 二级能力发现：获取指定卡片类型的完整总线契约与 JSON Schema
#[tauri::command]
pub fn bus_describe_card(
    app: AppHandle,
    state: State<'_, AppState>,
    type_id: String,
) -> Result<crate::bus::CardCapabilityDetail, String> {
    let rt = app
        .try_state::<crate::bus::BusRuntime>()
        .ok_or_else(|| "总线运行时未初始化".to_string())?;
    rt.describe_card(&state, type_id.trim())
}

/// 统一 `command` / `query` 调用入口（供 AI 卡片、内部卡片与快捷 API 试调面板使用）
#[tauri::command]
pub async fn bus_call(
    app: AppHandle,
    request: crate::bus::BusCallRequest,
) -> crate::bus::BusCallResult {
    crate::bus::dispatch_bus_call(&app, request, None).await
}

/// 内部卡片或 AI 发布 `emit` 事件到统一总线
#[tauri::command]
pub fn bus_publish(
    app: AppHandle,
    event: crate::bus::BusPublishInput,
) -> Result<crate::ingress::IngestOutcome, String> {
    crate::bus::publish_bus_event(&app, event, None)
}

/// 前端卡片完成 `bus:call` 后回传执行结果
#[tauri::command]
pub fn bus_reply(app: AppHandle, reply: crate::bus::BusReplyInput) -> bool {
    app.try_state::<crate::bus::BusRuntime>()
        .map(|rt| rt.complete_pending(reply))
        .unwrap_or(false)
}

/// 前端卡片挂载或标题变更时登记在线实例
#[tauri::command]
pub fn bus_register_instance(app: AppHandle, instance: crate::bus::OnlineCardInstance) {
    if let Some(rt) = app.try_state::<crate::bus::BusRuntime>() {
        rt.register_instance(instance);
    }
}

/// 前端卡片卸载或挂起时注销在线实例
#[tauri::command]
pub fn bus_unregister_instance(app: AppHandle, card_id: String, window_label: String) {
    if let Some(rt) = app.try_state::<crate::bus::BusRuntime>() {
        rt.unregister_instance(&card_id, &window_label);
    }
}

/// 读取最近调用追踪记录（上限 100 条）
#[tauri::command]
pub fn bus_list_trace(app: AppHandle, limit: Option<usize>) -> Vec<crate::bus::BusTraceEntry> {
    app.try_state::<crate::bus::BusRuntime>()
        .map(|rt| rt.list_traces(limit.unwrap_or(50)))
        .unwrap_or_default()
}

/// 查询外部接入网关脱敏状态（不含 Token 明文）
#[tauri::command]
pub fn get_ingress_status(app: AppHandle) -> crate::ingress::IngressStatus {
    app.try_state::<crate::ingress::IngressRuntime>()
        .map(|rt| rt.status())
        .unwrap_or_else(|| crate::ingress::IngressStatus {
            enabled: false,
            running: false,
            port: None,
            endpoint: None,
            discovery_path: String::new(),
            token_path: String::new(),
            token_configured: false,
        })
}

/// 轮换本地 Bearer Token 并立即重载运行中的网关实例
#[tauri::command]
pub fn rotate_ingress_token(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<crate::ingress::IngressStatus, String> {
    let runtime = app
        .try_state::<crate::ingress::IngressRuntime>()
        .ok_or_else(|| "接入网关未初始化".to_string())?;
    let preferred_port = load_settings_from_paths(&state.paths)
        .ok()
        .and_then(|s| s.ingress_port);
    runtime.rotate_token(&app, preferred_port)
}

/// 将本地 Bearer Token 直接写入系统剪贴板（不在前端状态或日志回传明文）
#[tauri::command]
pub fn copy_ingress_token(app: AppHandle) -> Result<(), String> {
    let runtime = app
        .try_state::<crate::ingress::IngressRuntime>()
        .ok_or_else(|| "接入网关未初始化".to_string())?;
    let token = runtime.read_token_for_clipboard()?;
    shell_ops::write_clipboard_text(&token)
}

/// 安全打开提醒附带的外部目标（仅放行 http/https 链接或通过资源管理器定位本机存在路径）
#[tauri::command]
pub async fn open_reminder_target(target: String) -> Result<(), String> {
    let validated = crate::ingress::validate_open_target(&target)?;
    let lower = validated.to_ascii_lowercase();
    tokio::task::spawn_blocking(move || {
        if lower.starts_with("http://") || lower.starts_with("https://") {
            shell_ops::open_url(&validated)
        } else {
            shell_ops::open_folder_or_terminal(&validated, false)
        }
    })
    .await
    .map_err(|e| format!("打开目标任务异常: {e}"))?
}

/// 局部修改（日历拖拽改期只改 fireAt）
#[tauri::command]
pub async fn reminder_patch(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    patch: crate::reminders::ReminderPatch,
) -> Result<crate::reminders::ReminderView, String> {
    let view = {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        store.patch(&id, patch)?
    };
    let _ = app.emit("state:reminders-updated", ());
    Ok(view)
}

/// 查询提醒（卡片面板与胶囊共用）
#[tauri::command]
pub async fn reminder_query(
    state: State<'_, AppState>,
    query: crate::reminders::ReminderQuery,
) -> Result<Vec<crate::reminders::ReminderView>, String> {
    let store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
    store.query(query)
}

/// 展开区间内的触发点（日历月视图用）
#[tauri::command]
pub async fn reminder_expand(
    state: State<'_, AppState>,
    from: String,
    to: String,
) -> Result<Vec<crate::reminders::ExpandedOccurrence>, String> {
    let from = chrono::DateTime::parse_from_rfc3339(&from)
        .map_err(|e| format!("起始时间格式不正确: {e}"))?
        .with_timezone(&chrono::Local);
    let to = chrono::DateTime::parse_from_rfc3339(&to)
        .map_err(|e| format!("结束时间格式不正确: {e}"))?
        .with_timezone(&chrono::Local);
    let store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
    store.expand(from, to)
}

/// 完成 / 跳过 / 稍后 / 暂停 / 恢复
#[tauri::command]
pub async fn reminder_act(
    app: AppHandle,
    state: State<'_, AppState>,
    act: crate::reminders::ReminderAct,
) -> Result<crate::reminders::ReminderView, String> {
    let mut act = act;
    let view = {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        // 先把时间点校正到真实触发点，保证事件与广播都用同一个 occurrence_at
        act.occurrence_at = store.resolve_action_occurrence(&act.id, &act.occurrence_at)?;
        store.act(act.clone())?
    };
    let _ = app.emit("state:reminders-updated", ());
    let _ = app.emit(
        "reminder:acted",
        serde_json::json!({
            "id": view.id,
            "producerCardId": view.producer_card_id,
            "producerEntryId": view.producer_entry_id,
            "occurrenceAt": act.occurrence_at,
            "action": act.action,
        }),
    );
    Ok(view)
}

/// 删除单条提醒（物理删）
#[tauri::command]
pub async fn reminder_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        store.delete(&id)?;
    }
    let _ = app.emit("state:reminders-updated", ());
    Ok(())
}

/// 按来源清理：带 entryId 物理删该条，不带则整卡归档
#[tauri::command]
pub async fn reminder_delete_by_source(
    app: AppHandle,
    state: State<'_, AppState>,
    producer_card_id: String,
    entry_id: Option<String>,
) -> Result<usize, String> {
    let affected = {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        store.archive_by_source(&producer_card_id, entry_id.as_deref())?
    };
    let _ = app.emit("state:reminders-updated", ());
    Ok(affected)
}

/// 按需懒创建提醒胶囊窗口（透明、置顶、不占任务栏、不夺焦）
pub fn ensure_capsule_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("capsule") {
        return Ok(existing);
    }
    let _guard = window_create_lock()
        .lock()
        .map_err(|_| "窗口创建锁已损坏".to_string())?;
    if let Some(existing) = app.get_webview_window("capsule") {
        return Ok(existing);
    }
    let window = WebviewWindowBuilder::new(app, "capsule", WebviewUrl::App("capsule.html".into()))
        .title("Deck Pane 提醒胶囊")
        .inner_size(CAPSULE_COLLAPSED_WIDTH, CAPSULE_COLLAPSED_HEIGHT)
        .transparent(true)
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .focused(false)
        .visible(false)
        .shadow(false)
        .build()
        .map_err(|e| format!("创建胶囊窗口失败: {e}"))?;
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        // 胶囊不使用系统 Acrylic / 圆角：那会按窗口矩形填充，圆角处漏出白边
        let _ = crate::win32::capsule::mark_clickable_overlay(hwnd.0 as isize);
    }
    Ok(window)
}

/// 胶囊折叠态宽度（窗口即胶囊，不留透明外框）
const CAPSULE_COLLAPSED_WIDTH: f64 = 220.0;
/// 胶囊折叠态高度
const CAPSULE_COLLAPSED_HEIGHT: f64 = 44.0;

/// 把胶囊摆到当前显示器顶部居中（Y 固定 8px）
fn center_capsule(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    let monitor = window
        .current_monitor()
        .map_err(|e| e.to_string())?
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return Ok(());
    };
    let scale = monitor.scale_factor();
    let monitor_size = monitor.size();
    let monitor_pos = monitor.position();
    let window_size = window.outer_size().map_err(|e| e.to_string())?;
    let x = monitor_pos.x as f64 + (monitor_size.width as f64 - window_size.width as f64) / 2.0;
    let y = monitor_pos.y as f64 + 8.0 * scale;
    window
        .set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32))
        .map_err(|e| e.to_string())
}

/// 显示胶囊（并保证尺寸与位置正确）
pub fn show_capsule(app: &AppHandle, width: f64, height: f64) -> Result<(), String> {
    let window = ensure_capsule_window(app)?;
    let scale = window.scale_factor().unwrap_or(1.0);
    // 目标尺寸是 webview 可视区；窗口外框比它大一圈，这里补上差值，避免露出边框
    let inner = window.inner_size().map_err(|e| e.to_string())?;
    let outer = window.outer_size().map_err(|e| e.to_string())?;
    let frame_w = outer.width.saturating_sub(inner.width);
    let frame_h = outer.height.saturating_sub(inner.height);
    window
        .set_size(PhysicalSize::new(
            ((width * scale).round() as u32).saturating_add(frame_w),
            ((height * scale).round() as u32).saturating_add(frame_h),
        ))
        .map_err(|e| e.to_string())?;
    center_capsule(app, &window)?;
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            let _ = crate::win32::capsule::mark_clickable_overlay(hwnd.0 as isize);
            let _ = crate::win32::capsule::show_without_activate(hwnd.0 as isize);
        }
    }
    #[cfg(not(windows))]
    window.show().map_err(|e| e.to_string())?;
    Ok(())
}

/// 隐藏胶囊
pub fn hide_capsule(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("capsule") {
        window.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 前端请求显示胶囊（带目标宽高，窗口尺寸即胶囊尺寸）
#[tauri::command]
pub async fn capsule_show(
    app: AppHandle,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<(), String> {
    show_capsule(
        &app,
        width.unwrap_or(CAPSULE_COLLAPSED_WIDTH),
        height.unwrap_or(CAPSULE_COLLAPSED_HEIGHT),
    )
}

/// 前端请求隐藏胶囊
#[tauri::command]
pub async fn capsule_hide(app: AppHandle) -> Result<(), String> {
    hide_capsule(&app)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::SystemTime;
    use std::time::UNIX_EPOCH;

    #[test]
    fn old_settings_json_without_new_fields_still_loads() {
        // 1.0.0 之前的 settings.json：没有 ignoredPluginVersions / reminders 等后加字段，
        // 必须能读进来（serde default），否则升级后用户会丢全部设置。
        let legacy = r#"{
            "themeId": "soft-mica",
            "dockEdge": "left",
            "hoverDebounceMs": 200,
            "hideDelayMs": 400,
            "fullscreenQuiet": false,
            "layoutLocked": true,
            "autostart": true,
            "singleClickOpen": true,
            "cardOpacity": 0.8,
            "enabledPlugins": ["builtin.todo"]
        }"#;
        let settings: DockSettingsData = serde_json::from_str(legacy).expect("旧配置应能解析");
        assert_eq!(settings.theme_id, "soft-mica");
        assert_eq!(settings.dock_edge, DockEdge::Left);
        assert!(settings.layout_locked);
        assert_eq!(settings.enabled_plugins, vec!["builtin.todo".to_string()]);
        // 新字段走默认值
        assert!(settings.ignored_plugin_versions.is_empty());
        assert!(settings.custom_data_dir.is_none());
        assert_eq!(settings.desktop_chrome_mode, "auto");
        assert_eq!(settings.ambient_clock, "auto");

        let mut invalid = settings.clone();
        invalid.desktop_chrome_mode = "invalid-chrome".to_string();
        invalid.ambient_clock = "invalid-clock".to_string();
        invalid.normalize_font_settings();
        assert_eq!(invalid.desktop_chrome_mode, "auto");
        assert_eq!(invalid.ambient_clock, "auto");
    }

    #[test]
    fn privacy_protection_legacy_keys_migrate_to_unified_domains() {
        let (root, paths) = temp_paths("privacy_migration");
        let settings = DockSettingsData::default();
        let mut legacy = serde_json::to_value(&settings).unwrap();
        legacy["privacy"]["protection"] = serde_json::json!({
            "mail": false,
            "vault": true
        });
        fs::write(
            paths.config_dir.join("settings.json"),
            serde_json::to_string_pretty(&legacy).unwrap(),
        )
        .unwrap();

        let loaded = load_settings_from_paths(&paths).unwrap();
        assert_eq!(loaded.privacy.protection.get(MAIL_DOMAIN), Some(&false));
        assert_eq!(loaded.privacy.protection.get(VAULT_DOMAIN), Some(&true));
        assert!(!loaded.privacy.protection.contains_key("mail"));
        assert!(!loaded.privacy.protection.contains_key("vault"));
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn legacy_settings_json_without_font_fields_uses_safe_defaults() {
        // 1.1.2 及更早版本的 settings.json 没有 fontFamily / fontScale：
        // 必须能读进来并回退「跟随系统默认字体 + 100% 缩放」，否则升级即丢设置。
        let legacy = r#"{
            "themeId": "light-frosted",
            "dockEdge": "right",
            "hoverDebounceMs": 120,
            "hideDelayMs": 300,
            "fullscreenQuiet": true,
            "layoutLocked": false,
            "autostart": false,
            "singleClickOpen": false,
            "cardOpacity": 0.66,
            "enabledPlugins": []
        }"#;
        let settings: DockSettingsData = serde_json::from_str(legacy).expect("旧配置应能解析");
        assert_eq!(settings.font_family, "");
        assert!((settings.font_scale - 1.0).abs() < f64::EPSILON);
    }

    #[test]
    fn font_scale_is_clamped_and_font_family_is_sanitized() {
        // 越界缩放、NaN、None 之外的垃圾值统一钳位 / 回退
        assert!((clamp_font_scale(0.10) - FONT_SCALE_MIN).abs() < f64::EPSILON);
        assert!((clamp_font_scale(9.99) - FONT_SCALE_MAX).abs() < f64::EPSILON);
        assert!((clamp_font_scale(f64::NAN) - 1.0).abs() < f64::EPSILON);
        assert!((clamp_font_scale(1.2349) - 1.23).abs() < 1e-9);

        // 样式注入串里的分号 / 花括号 / 引号 / 反斜杠必须被剔除
        assert_eq!(
            sanitize_font_family("  Microsoft YaHei UI  "),
            "Microsoft YaHei UI"
        );
        assert_eq!(
            sanitize_font_family("Arial; body{display:none}\"x\""),
            "Arial bodydisplaynonex"
        );
        assert_eq!(sanitize_font_family("   "), "");
        assert_eq!(sanitize_font_family("\\@import"), "@import");

        // 超长垃圾串被截断，避免把整段 CSS 塞进 settings.json
        let long = "F".repeat(200);
        assert_eq!(sanitize_font_family(&long).chars().count(), 96);
    }

    #[test]
    fn settings_font_fields_survive_serialization_roundtrip() {
        let settings = DockSettingsData {
            font_family: "Source Han Sans SC".to_string(),
            font_scale: 1.15,
            ..Default::default()
        };
        let raw = serde_json::to_string(&settings).expect("应能序列化");
        assert!(raw.contains("fontFamily"));
        assert!(raw.contains("fontScale"));
        let back: DockSettingsData = serde_json::from_str(&raw).expect("应能反序列化");
        assert_eq!(back.font_family, "Source Han Sans SC");
        assert!((back.font_scale - 1.15).abs() < f64::EPSILON);
    }

    #[test]
    fn load_and_save_normalize_font_fields_on_disk() {
        let (root, paths) = temp_paths("font_settings");
        // 手改配置文件塞进越界缩放与注入串：读取时应被归一
        let raw = serde_json::json!({
            "fontFamily": "Segoe UI; body{visibility:hidden}",
            "fontScale": 5.0,
        });
        fs::write(
            paths.config_dir.join("settings.json"),
            serde_json::to_string(&raw).unwrap(),
        )
        .unwrap();
        let loaded = load_settings_from_paths(&paths).unwrap();
        assert_eq!(loaded.font_family, "Segoe UI bodyvisibilityhidden");
        assert!((loaded.font_scale - FONT_SCALE_MAX).abs() < f64::EPSILON);

        // 保存侧再归一一次：写入磁盘的值一定是合法且清洗过的
        let dirty = DockSettingsData {
            font_family: "  \"Cascadia Mono\"  ".to_string(),
            font_scale: 0.01,
            ..Default::default()
        };
        save_settings_to_paths(&paths, &dirty).unwrap();
        let saved: DockSettingsData = serde_json::from_str(
            &fs::read_to_string(paths.config_dir.join("settings.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(saved.font_family, "Cascadia Mono");
        assert!((saved.font_scale - FONT_SCALE_MIN).abs() < f64::EPSILON);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn ignored_plugin_versions_roundtrip_through_json() {
        let mut settings = DockSettingsData::default();
        settings
            .ignored_plugin_versions
            .insert("builtin.commands".to_string(), "1.1.0".to_string());
        let raw = serde_json::to_string(&settings).expect("应能序列化");
        assert!(raw.contains("ignoredPluginVersions"));
        let back: DockSettingsData = serde_json::from_str(&raw).expect("应能反序列化");
        assert_eq!(
            back.ignored_plugin_versions
                .get("builtin.commands")
                .map(String::as_str),
            Some("1.1.0")
        );
    }

    #[test]
    fn drawer_save_preserves_newer_desktop_geometry() {
        let current = serde_json::json!([{ "id": "a", "title": "old", "desktopLayout": { "page": 2, "xPct": 0.7 }, "desktopLayoutsByViewport": { "1000x700": { "page": 2 } } }]);
        let incoming = serde_json::json!([{ "id": "a", "title": "edited", "desktopLayout": { "page": 0, "xPct": 0.1 } }, { "id": "b", "desktopLayout": { "page": 1 } }]);
        let merged = preserve_desktop_geometry(incoming, &current);
        assert_eq!(merged[0]["title"], "edited");
        assert_eq!(merged[0]["desktopLayout"]["page"], 2);
        assert_eq!(merged[0]["desktopLayoutsByViewport"]["1000x700"]["page"], 2);
        assert_eq!(merged[1]["desktopLayout"]["page"], 1);
    }

    #[test]
    fn viewport_save_preserves_concurrent_content_additions_and_deletions() {
        let current = serde_json::json!([{ "id": "a", "title": "new title", "desktopLayout": { "page": 0 } }, { "id": "c", "title": "new card", "desktopLayout": { "page": 0 } }]);
        let incoming = serde_json::json!([{ "id": "a", "title": "old title", "desktopLayout": { "page": 1 } }, { "id": "b", "title": "deleted", "desktopLayout": { "page": 1 } }]);
        let merged = merge_viewport_geometry(current.clone(), &incoming);
        assert_eq!(merged.as_array().unwrap().len(), 2);
        assert_eq!(merged[0]["title"], "new title");
        assert_eq!(merged[0]["desktopLayout"]["page"], 1);
        assert_eq!(merged[1]["id"], "c");
        assert!(!same_card_ids(&current, &incoming));
        assert!(same_card_ids(&current, &current));
    }

    #[test]
    fn apply_card_patch_updates_only_matching_card_and_rejects_missing() {
        let mut cards = serde_json::json!([
            { "id": "c1", "title": "旧标题", "collapsed": false, "desktopLayout": { "xPct": 0.4, "yPct": 0.2, "width": 320, "height": 280 } },
            { "id": "c2", "title": "保留卡", "collapsed": false }
        ]);
        let updated = apply_card_patch_in_list(
            &mut cards,
            serde_json::json!({ "id": "c1", "title": "新标题", "collapsed": true, "desktopLayout": { "xPct": 0.1, "yPct": 0.1, "width": 200, "height": 200 } }),
            true,
        )
        .expect("patch matching card");
        assert_eq!(updated["title"], "新标题");
        assert_eq!(cards[0]["collapsed"], true);
        assert_eq!(cards[0]["desktopLayout"]["xPct"], 0.4);
        assert_eq!(cards[1]["title"], "保留卡");

        let missing_err = apply_card_patch_in_list(
            &mut cards,
            serde_json::json!({ "id": "missing", "title": "不存在" }),
            false,
        )
        .expect_err("missing card must fail");
        assert!(missing_err.contains("未找到待更新的卡片"));
    }

    fn temp_paths(tag: &str) -> (PathBuf, DataPaths) {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("deckpane_cmd_{tag}_{nanos}"));
        let exe_dir = root.join("app");
        let custom_data = root.join("data");
        fs::create_dir_all(&exe_dir).unwrap();
        let paths = DataPaths::resolve(Some(&custom_data), &exe_dir);
        paths.ensure_dirs().unwrap();
        (root, paths)
    }

    #[test]
    fn keeps_original_layout_backup_across_subsequent_saves() {
        let (root, paths) = temp_paths("layout_migration_backup");
        let old = serde_json::json!([{ "id": "a", "desktopLayout": { "xPct": 1.2, "yPct": 0.1, "width": 300, "height": 200 } }]);
        save_cards_to_paths(&paths, &old).unwrap();
        let new = serde_json::json!([{ "id": "a", "desktopLayout": { "page": 1, "xPct": 0.6, "yPct": 0.1, "width": 300, "height": 200 } }]);
        save_cards_to_paths(&paths, &new).unwrap();
        for _ in 0..8 {
            save_cards_to_paths(&paths, &new).unwrap();
        }
        let backup =
            fs::read_to_string(paths.snapshots_dir.join("cards.pre-layout-v1.json")).unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&backup).unwrap(),
            old
        );
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn drawer_centering_preserves_all_four_layouts() {
        let work = ScreenRect {
            left: -1920,
            top: 40,
            right: 0,
            bottom: 1080,
        };
        for edge in [
            DockEdge::Left,
            DockEdge::Right,
            DockEdge::Top,
            DockEdge::Bottom,
        ] {
            let side = drawer_bounds(work, edge, false);
            let center = drawer_bounds(work, edge, true);
            assert_eq!(side, compute_drawer_bounds(work, edge));
            assert_eq!(side.right - side.left, center.right - center.left);
            assert_eq!(side.bottom - side.top, center.bottom - center.top);
            assert!((center.left + center.right - work.left - work.right).abs() <= 1);
            assert!((center.top + center.bottom - work.top - work.bottom).abs() <= 1);
        }
    }

    #[test]
    fn drawer_trigger_migrates_only_legacy_keys() {
        let (root, paths) = temp_paths("drawer-trigger");
        let path = paths.config_dir.join("settings.json");
        for (input, expected) in [
            (r#"{"hotkeys":{"toggleDrawer":"Alt+\\"}}"#, "Shift+Space"),
            (
                r#"{"hotkeys":{"desktopLauncher":"Ctrl+Space"}}"#,
                "Ctrl+Space",
            ),
            (
                r#"{"hotkeys":{"toggleDrawer":"Ctrl+D","desktopLauncher":"Ctrl+Space"}}"#,
                "Ctrl+D",
            ),
            (r#"{"hotkeys":{"globalSearch":"Shift+Space"}}"#, "Alt+\\"),
        ] {
            fs::write(&path, input).unwrap();
            let migrated = load_settings_from_paths(&paths).unwrap();
            assert_eq!(migrated.hotkeys.toggle_drawer, expected);
            assert_eq!(migrated.drawer_trigger, DrawerTrigger::Both);
            assert!(!serde_json::to_string(&migrated)
                .unwrap()
                .contains("desktopLauncher"));
        }
        fs::write(
            &path,
            r#"{"drawerTrigger":"hotkey","hotkeys":{"toggleDrawer":"Alt+\\"}}"#,
        )
        .unwrap();
        let current = load_settings_from_paths(&paths).unwrap();
        assert_eq!(current.drawer_trigger, DrawerTrigger::Hotkey);
        assert_eq!(current.hotkeys.toggle_drawer, "Alt+\\");
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn loads_defaults_and_roundtrips_cards_and_settings_atomically() {
        let (root, paths) = temp_paths("json");

        // 首次启动无 cards.json 时应生成 5 张引导示例卡片并落盘
        let default_cards = load_cards_from_paths(&paths).unwrap();
        assert_eq!(default_cards, default_starter_cards());
        let starter_arr = default_cards.as_array().unwrap();
        assert_eq!(starter_arr.len(), 5);
        assert_eq!(starter_arr[0]["title"], "桌面快捷整理");
        assert_eq!(starter_arr[0]["hiddenInDrawer"], true);
        assert_eq!(starter_arr[1]["title"], "开发工具 & 入口");
        assert_eq!(starter_arr[2]["title"], "Todo 待办");
        assert_eq!(starter_arr[3]["title"], "随笔速记");
        assert_eq!(starter_arr[4]["title"], "剪贴板历史");
        assert!(paths.config_dir.join("cards.json").exists());

        // 用户清空所有卡片后保存空数组，后续重新加载应保持 [] 而不会再次重生示例卡片
        let empty_payload = serde_json::json!([]);
        save_cards_to_paths(&paths, &empty_payload).unwrap();
        assert_eq!(load_cards_from_paths(&paths).unwrap(), empty_payload);

        let cards_payload = serde_json::json!([
            { "id": "c1", "title": "常用工具" }
        ]);
        save_cards_to_paths(&paths, &cards_payload).unwrap();
        assert_eq!(load_cards_from_paths(&paths).unwrap(), cards_payload);

        let default_settings = load_settings_from_paths(&paths).unwrap();
        assert_eq!(default_settings.dock_edge, DockEdge::Right);
        assert_eq!(default_settings.hotkeys.toggle_drawer, "Shift+Space");
        assert_eq!(default_settings.drawer_trigger, DrawerTrigger::Both);
        assert!(!default_settings.single_click_open);

        let mut updated = default_settings;
        updated.dock_edge = DockEdge::Left;
        updated.theme_id = "soft-mica".to_string();
        updated.single_click_open = true;
        save_settings_to_paths(&paths, &updated).unwrap();

        let reloaded = load_settings_from_paths(&paths).unwrap();
        assert_eq!(reloaded.dock_edge, DockEdge::Left);
        assert_eq!(reloaded.theme_id, "soft-mica");
        assert!(reloaded.single_click_open);

        // 旧版 settings.json 缺省字段时，反序列化应默认回退双击打开
        let legacy_json = r#"{"themeId":"light-frosted","dockEdge":"right"}"#;
        let legacy_parsed: DockSettingsData = serde_json::from_str(legacy_json).unwrap();
        assert!(!legacy_parsed.single_click_open);

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn locked_vault_refuses_upsert_list_and_copy_without_modifying_disk() {
        let (root, paths) = temp_paths("vault_locked");
        let bootstrap_file = root.join("bootstrap.json");

        // 先用主密码创建并落盘一条保险箱凭据
        {
            let mut initial = VaultStore::new(paths.vault_file.clone());
            initial
                .upsert_entry(
                    VaultPlainEntry {
                        id: "v1".into(),
                        label: "Test-SSH".into(),
                        host: "127.0.0.1".into(),
                        username: "tester".into(),
                        secret: "dummy-placeholder-secret".into(),
                        source: None,
                    },
                    Some("test-master-pw"),
                )
                .unwrap();
        }
        let disk_bytes_before = fs::read(&paths.vault_file).unwrap();

        // 模拟重启时无主密码加载失败 -> 保持锁定态，不得回退为空 VaultStore
        let notes = NotesStore::open(&paths.notes_dir, &paths.db_file).unwrap();
        let clipboard = ClipboardDb::open(&paths.db_file).unwrap();
        let mail_db = MailDb::open(&paths.db_file).unwrap();
        let session = VaultSession::open(&paths.vault_file, None);
        assert!(session.is_locked());

        let state = AppState::new(
            paths.clone(),
            bootstrap_file,
            notes,
            clipboard,
            mail_db,
            crate::reminders::ReminderStore::open_in_memory().unwrap(),
            session,
            HitRegionTracker::default(),
            Vec::new(),
        );

        let list_err = state.list_vault_entries_inner().unwrap_err();
        assert!(list_err.contains("锁定"));

        let copy_err = state.reveal_vault_secret_inner("v1").unwrap_err();
        assert!(copy_err.contains("锁定"));

        let upsert_err = state
            .upsert_vault_entry_inner(VaultPlainEntry {
                id: "v2".into(),
                label: "Overwrite-Attempt".into(),
                host: "127.0.0.2".into(),
                username: "admin".into(),
                secret: "dummy-overwrite-secret".into(),
                source: None,
            })
            .unwrap_err();
        assert!(upsert_err.contains("锁定"));

        // 验证磁盘上的 secrets.enc 未被改写或覆盖
        let disk_bytes_after = fs::read(&paths.vault_file).unwrap();
        assert_eq!(disk_bytes_before, disk_bytes_after);

        // 错误主密码解锁失败且仍保持锁定
        assert!(state
            .unlock_vault_inner(Some("wrong-master-pw".to_string()))
            .is_err());
        assert_eq!(fs::read(&paths.vault_file).unwrap(), disk_bytes_before);

        // 正确主密码解锁成功后可正常列出与追加条目
        state
            .unlock_vault_inner(Some("test-master-pw".to_string()))
            .unwrap();
        let masked = state.list_vault_entries_inner().unwrap();
        assert_eq!(masked.len(), 1);
        assert_eq!(masked[0].id, "v1");

        state
            .upsert_vault_entry_inner(VaultPlainEntry {
                id: "v2".into(),
                label: "Added-After-Unlock".into(),
                host: "127.0.0.2".into(),
                username: "admin".into(),
                secret: "dummy-second-secret".into(),
                source: None,
            })
            .unwrap();
        assert_eq!(state.list_vault_entries_inner().unwrap().len(), 2);

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn vault_copy_text_is_readable_and_never_leaks_oauth_tokens() {
        // 手填条目：直接给出可读四段
        let manual = VaultPlainEntry {
            id: "vault-1".into(),
            label: "机器狗测试服务器".into(),
            host: "192.168.1.225".into(),
            username: "root".into(),
            secret: "Passw0rd!".into(),
            source: Some("manual".into()),
        };
        let text = vault_copy_text(&manual);
        assert_eq!(
            text,
            "名称：机器狗测试服务器\n主机：192.168.1.225\n账号：root\n密码：Passw0rd!"
        );
        assert!(!text.contains("类型："));

        // 邮箱联动条目：从加密凭据里取密码，而不是把 JSON 原样复制出去
        let credentials = MailCredentials {
            password: Some("mail-auth-code".into()),
            oauth_client_id: Some("client-id".into()),
            oauth_client_secret: Some("client-secret-value".into()),
            oauth_refresh_token: Some("refresh-token-value".into()),
        };
        let mail_entry = VaultPlainEntry {
            id: "mail:acc-1".into(),
            label: "运达".into(),
            host: "mail.yunda-tec.com".into(),
            username: "103955@yunda-tec.com".into(),
            secret: credentials.encode().unwrap(),
            source: Some("mail".into()),
        };
        let mail_text = vault_copy_text(&mail_entry);
        assert!(mail_text.contains("名称：运达"));
        assert!(mail_text.contains("主机：mail.yunda-tec.com"));
        assert!(mail_text.contains("账号：103955@yunda-tec.com"));
        assert!(mail_text.contains("密码：mail-auth-code"));
        assert!(mail_text.contains("类型：邮箱账号"));
        // 拷贝文本绝不能出现 JSON 结构或 OAuth 敏感字段
        assert!(!mail_text.contains('{'));
        assert!(!mail_text.contains("client-secret-value"));
        assert!(!mail_text.contains("refresh-token-value"));

        // 仅 OAuth2 授权（无密码）时给出明确说明
        let oauth_only = VaultPlainEntry {
            secret: MailCredentials {
                password: None,
                oauth_client_id: None,
                oauth_client_secret: None,
                oauth_refresh_token: Some("refresh-token-value".into()),
            }
            .encode()
            .unwrap(),
            ..mail_entry
        };
        assert!(vault_copy_text(&oauth_only).contains("密码：（OAuth2 授权，无固定密码）"));
    }

    #[test]
    fn deleting_vault_entries_requires_unlocked_vault() {
        let (root, paths) = temp_paths("vault_delete");
        {
            let mut initial = VaultStore::new(paths.vault_file.clone());
            initial
                .upsert_entry(
                    VaultPlainEntry {
                        id: "vault-del".into(),
                        label: "待删除".into(),
                        host: "10.0.0.9".into(),
                        username: "root".into(),
                        secret: "dummy-delete-secret".into(),
                        source: None,
                    },
                    Some("test-master-pw"),
                )
                .unwrap();
        }
        let bootstrap_file = root.join("bootstrap.json");
        let locked_session = VaultSession::open(&paths.vault_file, None);
        assert!(locked_session.is_locked());
        let state = AppState::new(
            paths.clone(),
            bootstrap_file.clone(),
            NotesStore::open(&paths.notes_dir, &paths.db_file).unwrap(),
            ClipboardDb::open(&paths.db_file).unwrap(),
            MailDb::open(&paths.db_file).unwrap(),
            crate::reminders::ReminderStore::open_in_memory().unwrap(),
            locked_session,
            HitRegionTracker::default(),
            Vec::new(),
        );
        // 锁定状态下禁止删除，磁盘内容保持不变
        assert!(state.delete_vault_entry_inner("vault-del").is_err());
        assert!(paths.vault_file.exists());

        state
            .unlock_vault_inner(Some("test-master-pw".to_string()))
            .unwrap();
        assert!(state.delete_vault_entry_inner("vault-del").unwrap());
        assert!(state.list_vault_entries_inner().unwrap().is_empty());
        // 重复删除幂等返回 false
        assert!(!state.delete_vault_entry_inner("vault-del").unwrap());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn editing_vault_entry_keeps_original_secret_and_source_when_blank() {
        let (root, paths) = temp_paths("vault_edit");
        let state = AppState::new(
            paths.clone(),
            root.join("bootstrap.json"),
            NotesStore::open(&paths.notes_dir, &paths.db_file).unwrap(),
            ClipboardDb::open(&paths.db_file).unwrap(),
            MailDb::open(&paths.db_file).unwrap(),
            crate::reminders::ReminderStore::open_in_memory().unwrap(),
            VaultSession::open(&paths.vault_file, None),
            HitRegionTracker::default(),
            Vec::new(),
        );
        state
            .unlock_vault_inner(Some("test-master-pw".to_string()))
            .unwrap();
        state
            .upsert_vault_entry_inner(VaultPlainEntry {
                id: "mail:acc-edit".into(),
                label: "运达".into(),
                host: "mail.yunda-tec.com".into(),
                username: "me@example.com".into(),
                secret: "original-secret".into(),
                source: Some("mail".into()),
            })
            .unwrap();

        // 只改名称、留空密钥与来源：密钥与来源都保持不变
        state
            .upsert_vault_entry_inner(VaultPlainEntry {
                id: "mail:acc-edit".into(),
                label: "运达（改名）".into(),
                host: "mail.yunda-tec.com".into(),
                username: "me@example.com".into(),
                secret: String::new(),
                source: None,
            })
            .unwrap();
        let entry = state.reveal_vault_entry_inner("mail:acc-edit").unwrap();
        assert_eq!(entry.label, "运达（改名）");
        assert_eq!(entry.secret, "original-secret");
        assert_eq!(entry.source.as_deref(), Some("mail"));

        // 新建条目未指定来源时默认标记为手填
        state
            .upsert_vault_entry_inner(VaultPlainEntry {
                id: "vault-new".into(),
                label: "手填".into(),
                host: String::new(),
                username: String::new(),
                secret: "s".into(),
                source: None,
            })
            .unwrap();
        assert_eq!(
            state
                .reveal_vault_entry_inner("vault-new")
                .unwrap()
                .source
                .as_deref(),
            Some("manual")
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn locked_vault_refuses_mail_credentials_but_allows_masked_metadata_query() {
        let (root, paths) = temp_paths("mail_locked");
        let account = MailAccountRow {
            id: "mail-acc-a".to_string(),
            provider: "qq".to_string(),
            protocol: "imap".to_string(),
            label: "QQ 个人".to_string(),
            email: "acc-a@example.com".to_string(),
            username: "acc-a@example.com".to_string(),
            imap_host: "imap.qq.com".to_string(),
            imap_port: 993,
            tls_mode: "ssl".to_string(),
            auth_type: "password".to_string(),
            webmail_url: "https://mail.qq.com".to_string(),
            color: "#12b7f5".to_string(),
            enabled: true,
            last_sync_at: None,
            last_error: None,
            sort_order: 0,
        };
        let credentials = MailCredentials {
            password: Some("imap-auth-code-placeholder".to_string()),
            ..Default::default()
        };

        // 锁定态保险箱：保存与读取凭据都必须被拒绝
        let mut locked = VaultSession {
            store: None,
            locked_reason: Some("主密码错误或本地凭据无法验证".to_string()),
        };
        let write_err =
            write_mail_credentials_to_vault(&mut locked, None, &account, &credentials).unwrap_err();
        assert!(write_err.contains("锁定"));
        assert!(read_mail_credentials_from_vault(&locked, "mail-acc-a").is_err());

        // 锁定期间仍可查询已脱敏的本地元数据（不含任何凭据）
        let db = MailDb::open(&paths.db_file).unwrap();
        db.upsert_account(&account).unwrap();
        let overview = db.query_overview(25).unwrap();
        assert_eq!(overview.accounts.len(), 1);
        assert_eq!(overview.accounts[0].label, "QQ 个人");
        assert_eq!(overview.accounts[0].webmail_url, "https://mail.qq.com");
        assert!(!format!("{:?}", overview.accounts[0]).contains("imap-auth-code-placeholder"));

        // AppState 层同样拒绝在锁定态写入邮箱凭据
        let state = AppState::new(
            paths.clone(),
            root.join("bootstrap.json"),
            NotesStore::open(&paths.notes_dir, &paths.db_file).unwrap(),
            ClipboardDb::open(&paths.db_file).unwrap(),
            MailDb::open(&paths.db_file).unwrap(),
            crate::reminders::ReminderStore::open_in_memory().unwrap(),
            locked,
            HitRegionTracker::default(),
            Vec::new(),
        );
        let state_err = state
            .save_mail_credentials(&account, &credentials)
            .unwrap_err();
        assert!(state_err.contains("锁定"));
        assert!(state.read_mail_credentials_optional("mail-acc-a").is_err());

        // 未锁定保险箱可正常加密写入并与磁盘往返读取
        let mut unlocked = VaultSession {
            store: Some(VaultStore::new(paths.vault_file.clone())),
            locked_reason: None,
        };
        write_mail_credentials_to_vault(&mut unlocked, Some("master-pw"), &account, &credentials)
            .unwrap();
        let restored = read_mail_credentials_from_vault(&unlocked, "mail-acc-a")
            .unwrap()
            .expect("解锁后应能读取凭据");
        assert_eq!(
            restored.password.as_deref(),
            Some("imap-auth-code-placeholder")
        );

        let store = unlocked.store.as_mut().unwrap();
        assert!(store
            .remove_entry("mail:mail-acc-a", Some("master-pw"))
            .unwrap());
        assert!(store.reveal_secret("mail:mail-acc-a").is_none());
        assert!(!store
            .remove_entry("mail:mail-acc-a", Some("master-pw"))
            .unwrap());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn detects_stale_body_cache_with_unresolved_inline_images() {
        let mut detail = MailMessageDetail {
            account_id: "mail-acc-a".to_string(),
            uid: 1,
            subject: "主题".to_string(),
            sender: "a@example.com".to_string(),
            recipients: "b@example.com".to_string(),
            cc: String::new(),
            date_display: "2026-12-02 10:00".to_string(),
            seen: false,
            body_text: None,
            body_html: None,
            attachments: Vec::new(),
            attachments_cached: true,
        };
        // 完全未缓存 -> 需要拉取
        assert!(mail_body_needs_refresh(&detail));

        // 已缓存纯文本 -> 不需要拉取
        detail.body_text = Some("正文".to_string());
        assert!(!mail_body_needs_refresh(&detail));

        // 已缓存但 HTML 仍含 cid: 内嵌图片引用 -> 旧版本缓存，需要重新拉取
        detail.body_html = Some("<p>正文</p><img src=\"cid:logo1@local\">".to_string());
        assert!(mail_body_needs_refresh(&detail));

        // 已内联为 data URL -> 缓存可复用
        detail.body_html = Some("<p>正文</p><img src=\"data:image/png;base64,AAAA\">".to_string());
        assert!(!mail_body_needs_refresh(&detail));
    }

    #[test]
    fn classifies_dropped_dirs_tools_and_files() {
        let root = std::env::temp_dir().join(format!(
            "deck_pane_drop_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let sub_dir = root.join("中转");
        let exe_file = root.join("demo.exe");
        let bat_file = root.join("run.bat");
        let doc_file = root.join("readme.md");
        fs::create_dir_all(&sub_dir).unwrap();
        fs::write(&exe_file, b"mz").unwrap();
        fs::write(&bat_file, b"echo hi").unwrap();
        fs::write(&doc_file, b"# hi").unwrap();

        let items = classify_dropped_paths(vec![
            sub_dir.to_string_lossy().to_string(),
            exe_file.to_string_lossy().to_string(),
            bat_file.to_string_lossy().to_string(),
            doc_file.to_string_lossy().to_string(),
        ]);

        assert_eq!(items.len(), 4);
        assert!(items[0].is_dir);
        assert_eq!(items[0].kind, "folder");
        assert_eq!(items[0].name, "中转");

        assert!(!items[1].is_dir);
        assert_eq!(items[1].kind, "tool");
        assert_eq!(items[1].subtype.as_deref(), Some("exe"));

        assert_eq!(items[2].kind, "tool");
        assert_eq!(items[2].subtype.as_deref(), Some("script"));

        assert_eq!(items[3].kind, "file");

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn layout_history_roundtrips_and_caps_at_thirty_entries() {
        let (root, paths) = temp_paths("layout_history");
        let empty = load_layout_history_from_paths(&paths).unwrap();
        assert_eq!(empty, serde_json::json!([]));

        let invalid_err =
            save_layout_history_to_paths(&paths, &serde_json::json!({ "not": "array" }))
                .unwrap_err();
        assert!(invalid_err.contains("数组"));

        let entries: Vec<serde_json::Value> = (0..35)
            .map(|idx| serde_json::json!({ "id": format!("hist-{idx}"), "label": "手动调整前" }))
            .collect();
        save_layout_history_to_paths(&paths, &serde_json::Value::Array(entries)).unwrap();

        let loaded = load_layout_history_from_paths(&paths).unwrap();
        let arr = loaded.as_array().unwrap();
        assert_eq!(arr.len(), 30);
        assert_eq!(arr[0]["id"], "hist-0");
        assert_eq!(arr[29]["id"], "hist-29");
        assert_eq!(sanitize_settings_tab(Some("themes")), Some("themes"));
        assert_eq!(sanitize_settings_tab(Some("../evil")), None);

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn sanitizes_attachment_filenames_and_writes_unique_copies() {
        assert_eq!(
            sanitize_attachment_filename("../../evil/报表:2026?.pdf"),
            "报表_2026_.pdf"
        );
        assert_eq!(sanitize_attachment_filename("CON.txt"), "_CON.txt");
        assert_eq!(sanitize_attachment_filename("CON.tar.gz"), "_CON.tar.gz");
        assert_eq!(sanitize_attachment_filename("NUL .txt"), "_NUL .txt");
        assert_eq!(sanitize_attachment_filename("   ...  "), "attachment.bin");
        let long_name = format!("{}.pdf", "长".repeat(260));
        let sanitized_long = sanitize_attachment_filename(&long_name);
        assert!(sanitized_long.ends_with(".pdf"));
        assert!(sanitized_long.chars().count() <= 180);

        let root = std::env::temp_dir().join(format!(
            "deck_pane_mail_att_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();

        let first = write_attachment_unique(&root, "合同.pdf", b"v1").unwrap();
        assert_eq!(first.file_name, "合同.pdf");
        assert_eq!(first.size, 2);

        let second = write_attachment_unique(&root, "合同.pdf", b"v2-bytes").unwrap();
        assert_eq!(second.file_name, "合同 (1).pdf");
        assert_eq!(second.size, 8);
        assert_eq!(fs::read(&first.saved_path).unwrap(), b"v1");
        assert_eq!(fs::read(&second.saved_path).unwrap(), b"v2-bytes");

        let missing = root.join("not-exists");
        let missing_err = write_attachment_unique(&missing, "合同.pdf", b"v3").unwrap_err();
        assert!(missing_err.contains("目录不存在"));

        fs::remove_dir_all(&root).ok();
    }

    /// 构造用于发件通道测试的账号行
    fn smtp_account(auth_type: &str) -> MailAccountRow {
        MailAccountRow {
            id: "acc-1".to_string(),
            provider: "enterprise".to_string(),
            protocol: "imap".to_string(),
            label: "企业邮箱".to_string(),
            email: "me@example.com".to_string(),
            username: "me@example.com".to_string(),
            imap_host: "mail.example.com".to_string(),
            imap_port: 993,
            tls_mode: "ssl".to_string(),
            auth_type: auth_type.to_string(),
            webmail_url: String::new(),
            color: "#0f766e".to_string(),
            enabled: true,
            last_sync_at: None,
            last_error: None,
            sort_order: 0,
        }
    }

    #[test]
    fn smtp_channel_derives_target_and_credential_from_settings() {
        let account = smtp_account("password");
        let credentials = MailCredentials {
            password: Some("placeholder-secret".to_string()),
            ..Default::default()
        };
        let settings = MailChannelSettings {
            account_id: "acc-1".to_string(),
            smtp_host: "smtp.example.com".to_string(),
            smtp_port: 587,
            smtp_tls_mode: "starttls".to_string(),
            smtp_auth: "plain".to_string(),
            ..Default::default()
        };

        let target = build_smtp_target(&settings);
        assert_eq!(target.host, "smtp.example.com");
        assert_eq!(target.port, 587);
        assert_eq!(target.tls_mode, TlsMode::StartTls);

        // 登录名为空时回退账号 username
        match build_smtp_credential(&account, &settings, &credentials).unwrap() {
            SmtpCredential::Plain { username, .. } => assert_eq!(username, "me@example.com"),
            SmtpCredential::Ntlm(_) | SmtpCredential::OAuth2Bearer { .. } => {
                panic!("plain 设置不应产出非 PLAIN 凭据")
            }
        }

        // 企业邮箱常用 `域\账号` 登录名，应走 NTLM
        let ntlm_settings = MailChannelSettings {
            smtp_auth: "ntlm".to_string(),
            smtp_login: "CORP\\svc-mail".to_string(),
            ..settings.clone()
        };
        assert!(matches!(
            build_smtp_credential(&account, &ntlm_settings, &credentials).unwrap(),
            SmtpCredential::Ntlm(_)
        ));
    }

    #[test]
    fn smtp_channel_rejects_missing_password_and_incomplete_oauth_credentials() {
        let account = smtp_account("password");
        let settings = MailChannelSettings {
            account_id: "acc-1".to_string(),
            smtp_host: "smtp.example.com".to_string(),
            smtp_port: 587,
            smtp_tls_mode: "starttls".to_string(),
            smtp_auth: "plain".to_string(),
            ..Default::default()
        };
        // 缺密码：认证类错误，提示重新填写
        let err =
            build_smtp_credential(&account, &settings, &MailCredentials::default()).unwrap_err();
        assert_eq!(err.kind, "auth");
        // OAuth2 账号缺少刷新令牌时提示先完成浏览器授权
        let oauth_account = smtp_account("oauth2");
        let err = build_smtp_credential(
            &oauth_account,
            &settings,
            &MailCredentials {
                password: Some("placeholder-secret".to_string()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert_eq!(err.kind, "auth");
        assert!(err.message.contains("刷新令牌"));
        // 有刷新令牌但缺少 Client ID 时归类为配置缺失
        let err = build_smtp_credential(
            &oauth_account,
            &settings,
            &MailCredentials {
                oauth_refresh_token: Some("1//refresh-only".to_string()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert_eq!(err.kind, "config");
        assert!(err.message.contains("Client ID"));
    }

    #[test]
    fn gmail_oauth_client_pair_does_not_mismatch_secret_on_id_change_and_syncs_account() {
        let saved = MailCredentials {
            oauth_client_id: Some("old-id.apps.googleusercontent.com".to_string()),
            oauth_client_secret: Some("old-secret".to_string()),
            ..Default::default()
        };

        // 留空 Client ID 与 Secret：沿用已保存的一对凭据
        let (id, secret) = resolve_oauth_client_pair("", None, &saved).unwrap();
        assert_eq!(id, "old-id.apps.googleusercontent.com");
        assert_eq!(secret.as_deref(), Some("old-secret"));

        // 填入相同 Client ID 且留空 Secret：继续沿用旧 Secret
        let (id, secret) =
            resolve_oauth_client_pair("old-id.apps.googleusercontent.com", None, &saved).unwrap();
        assert_eq!(id, "old-id.apps.googleusercontent.com");
        assert_eq!(secret.as_deref(), Some("old-secret"));

        // 更换新 Client ID 且留空 Secret：不得错配旧 Secret
        let (id, secret) =
            resolve_oauth_client_pair("new-id.apps.googleusercontent.com", None, &saved).unwrap();
        assert_eq!(id, "new-id.apps.googleusercontent.com");
        assert_eq!(secret, None);

        // 更换新 Client ID 并提供新 Secret：使用新 Secret
        let (id, secret) = resolve_oauth_client_pair(
            "new-id.apps.googleusercontent.com",
            Some("new-secret"),
            &saved,
        )
        .unwrap();
        assert_eq!(id, "new-id.apps.googleusercontent.com");
        assert_eq!(secret.as_deref(), Some("new-secret"));

        // 原为 password 模式的账号授权成功后，应自动切换 auth_type 并同步真实邮箱
        let legacy = smtp_account("password");
        let updated = apply_gmail_oauth_account_update(&legacy, "real@gmail.com");
        assert_eq!(updated.auth_type, "oauth2");
        assert_eq!(updated.email, "real@gmail.com");
        assert_eq!(updated.username, "real@gmail.com");
    }

    #[test]
    fn mail_privacy_guard_blocks_drafts_and_contacts_when_locked() {
        let (root, paths) = temp_paths("mail_privacy_guard");
        let state = AppState::new(
            paths.clone(),
            root.join("bootstrap.json"),
            NotesStore::open(&paths.notes_dir, &paths.db_file).unwrap(),
            ClipboardDb::open(&paths.db_file).unwrap(),
            MailDb::open(&paths.db_file).unwrap(),
            crate::reminders::ReminderStore::open_in_memory().unwrap(),
            VaultSession::open(&paths.vault_file, None),
            HitRegionTracker::default(),
            Vec::new(),
        );
        // PrivacySession 默认从锁定态开始
        let err = ensure_mail_unlocked(&state, "读取通讯录").unwrap_err();
        assert!(err.contains("邮件已锁定"));
        assert!(err.contains("读取通讯录"));

        {
            let mut guard = state.privacy.lock().unwrap();
            guard.unlock(MAIL_DOMAIN, now_secs()).unwrap();
        }
        assert!(ensure_mail_unlocked(&state, "读取通讯录").is_ok());

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn exchange_protocol_helpers_normalize_and_resolve_credentials() {
        assert_eq!(
            normalize_account_protocol(Some("exchange"), "enterprise"),
            "exchange"
        );
        // 非企业服务商不会误启用 exchange 协议
        assert_eq!(normalize_account_protocol(Some("exchange"), "qq"), "imap");
        assert_eq!(normalize_account_protocol(None, "enterprise"), "imap");

        let mut acc = smtp_account("ntlm");
        acc.protocol = "exchange".to_string();
        acc.imap_host = "https://mail.example.com/EWS/Exchange.asmx".to_string();
        acc.imap_port = 443;
        acc.tls_mode = "ssl_no_host".to_string();
        acc.username = "CORP\\103955".to_string();
        assert!(is_exchange_account(&acc));

        let target = build_ews_target(&acc).unwrap();
        assert_eq!(target.host, "mail.example.com");
        assert_eq!(target.port, 443);
        assert!(target.accept_invalid_hostnames);

        let creds = MailCredentials {
            password: Some("fake-exchange-pw".to_string()),
            ..Default::default()
        };
        let auth = resolve_ews_auth(&acc, &creds).unwrap();
        assert_eq!(auth.login, "CORP\\103955");
        assert_eq!(auth.auth_type, "ntlm");
    }

    #[test]
    fn mail_overview_redacts_messages_while_keeping_unread_counts_when_privacy_locked() {
        let (root, paths) = temp_paths("mail_privacy_redacted_overview");
        let db = MailDb::open(&paths.db_file).unwrap();
        let acc = MailAccountRow {
            id: "acc-1".to_string(),
            provider: "enterprise".to_string(),
            protocol: "exchange".to_string(),
            label: "运达".to_string(),
            email: "user@example.com".to_string(),
            username: "user@example.com".to_string(),
            imap_host: "mail.example.com".to_string(),
            imap_port: 443,
            tls_mode: "ssl".to_string(),
            auth_type: "ntlm".to_string(),
            webmail_url: "https://mail.example.com".to_string(),
            color: "#2563eb".to_string(),
            enabled: true,
            last_sync_at: None,
            last_error: None,
            sort_order: 0,
        };
        db.upsert_account(&acc).unwrap();
        db.upsert_messages_in_folder(
            "acc-1",
            "inbox",
            &[MailMessageInput {
                uid: 101,
                remote_id: "ews-101".to_string(),
                message_id: Some("<101@example.com>".to_string()),
                subject: "机密邮件主题".to_string(),
                sender: "boss@example.com".to_string(),
                recipients: "user@example.com".to_string(),
                cc: String::new(),
                snippet: "机密正文摘要".to_string(),
                date_ts: 1_700_000_000,
                date_display: "2026-12-07 10:00".to_string(),
                seen: false,
            }],
            25,
        )
        .unwrap();

        let state = AppState::new(
            paths.clone(),
            root.join("bootstrap.json"),
            NotesStore::open(&paths.notes_dir, &paths.db_file).unwrap(),
            ClipboardDb::open(&paths.db_file).unwrap(),
            db,
            crate::reminders::ReminderStore::open_in_memory().unwrap(),
            VaultSession {
                store: Some(VaultStore::new(paths.vault_file.clone())),
                locked_reason: None,
            },
            HitRegionTracker::default(),
            Vec::new(),
        );

        // 隐私锁定时保留总未读数与账号角标计数，但绝不下发主题/发件人/摘要明细
        let locked_overview = build_mail_overview_in_folder(&state, 25, Some("inbox")).unwrap();
        assert_eq!(locked_overview.total_unread, 1);
        assert_eq!(locked_overview.accounts[0].unread_count, 1);
        assert!(locked_overview.messages.is_empty());

        // 解锁后完整返回邮件列表头
        {
            let mut guard = state.privacy.lock().unwrap();
            guard.unlock(MAIL_DOMAIN, now_secs()).unwrap();
        }
        let unlocked_overview = build_mail_overview_in_folder(&state, 25, Some("inbox")).unwrap();
        assert_eq!(unlocked_overview.total_unread, 1);
        assert_eq!(unlocked_overview.messages.len(), 1);
        assert_eq!(unlocked_overview.messages[0].subject, "机密邮件主题");

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn build_local_sent_input_resolves_contact_display_names() {
        let acc = MailAccountRow {
            id: "acc-ex".to_string(),
            provider: "enterprise".to_string(),
            protocol: "exchange".to_string(),
            label: "运达exchange".to_string(),
            email: "me@corp.example".to_string(),
            username: "CORP\\me".to_string(),
            imap_host: "mail.corp.example".to_string(),
            imap_port: 443,
            tls_mode: "ssl".to_string(),
            auth_type: "ntlm".to_string(),
            webmail_url: String::new(),
            color: "#0f766e".to_string(),
            enabled: true,
            last_sync_at: None,
            last_error: None,
            sort_order: 0,
        };
        let mut contact_names = std::collections::HashMap::new();
        contact_names.insert(
            "103954@corp.example".to_string(),
            "杨阳(技术中心)".to_string(),
        );
        let req = SendMailRequest {
            account_id: "acc-ex".to_string(),
            to: vec![
                "103954@corp.example".to_string(),
                "unknown@corp.example".to_string(),
            ],
            cc: Vec::new(),
            bcc: Vec::new(),
            subject: "机器狗发布".to_string(),
            body_html: "<p>准备上线</p>".to_string(),
            body_text: String::new(),
            attachments: Vec::new(),
            inline_images: Vec::new(),
            message_id: None,
            draft_id: None,
        };
        let input = build_local_sent_input(
            &acc,
            "<local-id@corp.example>",
            &req,
            &req.to,
            &contact_names,
            1_700_000_000,
        );
        assert_eq!(
            input.recipients,
            "杨阳(技术中心) <103954@corp.example>, unknown@corp.example"
        );
        assert_eq!(input.snippet, "准备上线");
    }
}

/// 从胶囊打开来源卡片：显示桌面窗、广播 card:reveal 让桌面定位并翻页
#[tauri::command]
pub async fn reveal_card(app: AppHandle, card_id: String) -> Result<(), String> {
    if let Some(desktop) = app.get_webview_window("desktop") {
        let _ = desktop.show();
        let _ = desktop.set_focus();
    }
    let _ = app.emit("card:reveal", serde_json::json!({ "cardId": card_id }));
    Ok(())
}

/// 设置页「发送测试提醒」：写入一条 15 秒后的提醒，用来验证整条链路
#[tauri::command]
pub async fn reminder_create_test(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let fire_at = (chrono::Local::now() + chrono::Duration::seconds(15)).to_rfc3339();
    let entry_id = format!(
        "test-{}",
        chrono::Local::now()
            .timestamp_nanos_opt()
            .unwrap_or_default()
    );
    let outcome = {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        // 先清掉上一次的测试提醒，避免测试数据堆积
        store.archive_by_source("settings-test", None)?;
        store.upsert(crate::reminders::ReminderPut {
            producer_card_id: "settings-test".into(),
            producer_plugin_id: None,
            source_entry_id: entry_id,
            source_kind: Some("plugin".into()),
            source_name: Some("设置中心测试".into()),
            open_target: None,
            title: "测试提醒".into(),
            body: Some("这条提醒来自设置页的测试按钮".into()),
            kind: "once".into(),
            fire_at: Some(fire_at),
            recurrence: None,
            payload: Some(serde_json::json!({ "onAct": "none" })),
            delivery: None,
        })?
    };
    let _ = app.emit("state:reminders-updated", ());
    Ok(outcome.id)
}

/// 拉取插件包内的 DETAIL.md（走 CDN，失败自动回退镜像）
#[tauri::command]
pub async fn plugin_market_detail(
    name: String,
    version: String,
) -> Result<String, crate::plugins::market::MarketError> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugins::market::fetch_detail(&name, &version)
    })
    .await
    .map_err(|err| {
        crate::plugins::market::MarketError::new_public(
            "E_IO",
            "读取插件说明失败",
            Some(err.to_string()),
        )
    })?
}
/// 当前应用版本（供前端判断插件兼容性与显示）
#[tauri::command]
pub fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// 获取应用更新当前状态快照（读取内存态或 24 小时磁盘缓存，不发网络请求）
#[tauri::command]
pub fn get_app_update_snapshot(app: AppHandle) -> crate::updater::AppUpdateSnapshot {
    crate::updater::get_app_update_snapshot(&app)
}

/// 主动检查应用更新（`force=true` 绕过 24 小时冷却直接请求 GitHub Releases `latest.json`）
#[tauri::command]
pub async fn check_app_update(
    app: AppHandle,
    force: Option<bool>,
) -> Result<crate::updater::AppUpdateSnapshot, String> {
    crate::updater::check_app_update(&app, force.unwrap_or(true)).await
}

/// 下载并校验签名后执行原地更新（仅限 NSIS 安装版；便携版直接拒绝并引导前往下载页）
#[tauri::command]
pub async fn download_and_install_app_update(app: AppHandle) -> Result<(), String> {
    crate::updater::download_and_install_app_update(&app).await
}
/// 拉取插件市场索引（24 小时缓存 + 网络失败降级到旧缓存）
///
/// 设计见 docs/superpowers/specs/2026-12-10-plugin-market-design.md §12 / §13
#[tauri::command]
pub async fn plugin_market_index(
    state: State<'_, AppState>,
    force: Option<bool>,
) -> Result<crate::plugins::market::IndexPayload, crate::plugins::market::MarketError> {
    let cache_dir = state.paths.cache_dir.clone();
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugins::market::load_index(
            &cache_dir,
            crate::plugins::market::DEFAULT_INDEX_URL,
            force,
        )
    })
    .await
    .map_err(|err| crate::plugins::market::MarketError::internal(err.to_string()))?
}

/// 安装插件（下载 → 校验 → 解包 → 原子落地），带进度事件与取消
///
/// `accept_permissions = true` 表示用户已确认新增权限，允许继续安装；
/// 否则新版本申请的权限超出已装版本时会以 `E_PERMISSIONS` 中止。
#[tauri::command]
pub async fn install_plugin(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    version: Option<String>,
    accept_permissions: Option<bool>,
) -> Result<crate::plugins::installer::InstallOutcome, crate::plugins::market::MarketError> {
    use crate::plugins::installer;
    use crate::plugins::market::{self, MarketError};

    let cache_dir = state.paths.cache_dir.clone();
    let install_dir = state.paths.plugin_install_dir();

    // 1) 拿索引（缓存优先）：不跟随 dist-tags，只用索引里钉死的版本
    let payload = {
        let cache_dir = cache_dir.clone();
        tauri::async_runtime::spawn_blocking(move || {
            market::load_index(&cache_dir, market::DEFAULT_INDEX_URL, false)
        })
        .await
        .map_err(|err| MarketError::internal(err.to_string()))??
    };

    let plugin = payload.index.find(&name).cloned().ok_or_else(|| {
        MarketError::new_public("E_NOT_FOUND", "索引里没有该插件", Some(name.clone()))
    })?;
    if plugin.yanked {
        return Err(MarketError::new_public(
            "E_NOT_FOUND",
            "该插件已下架",
            plugin.yanked_reason.clone(),
        ));
    }
    let chosen = plugin.resolve_version(version.as_deref())?.clone();

    // 权限升级守卫：新版本多要权限时必须先让用户确认（否则等于静默提权）
    if accept_permissions != Some(true) {
        let desired: Vec<String> = chosen.permissions.clone();
        let current: Vec<String> = match state.plugins.lock() {
            Ok(guard) => guard
                .iter()
                .find(|item| {
                    plugin
                        .plugin_id
                        .as_deref()
                        .map(|id| id == item.manifest.id)
                        .unwrap_or(false)
                })
                .map(|item| item.manifest.permissions.clone())
                .unwrap_or_default(),
            Err(_) => Vec::new(),
        };
        // 只在"已装过该插件"时才拦（首次安装由市场页展示权限清单）
        let installed = match state.plugins.lock() {
            Ok(guard) => guard.iter().any(|item| {
                plugin
                    .plugin_id
                    .as_deref()
                    .map(|id| id == item.manifest.id)
                    .unwrap_or(false)
            }),
            Err(_) => false,
        };
        if installed {
            let added = market::permission_escalation(&current, &desired);
            if !added.is_empty() {
                return Err(MarketError::new_public(
                    "E_PERMISSIONS",
                    "新版本申请了额外权限，需要你确认后才会安装",
                    Some(format!("新增权限：{}", added.join("、"))),
                ));
            }
        }
    }

    // 2) 登记取消标志（同一包并发安装直接拒绝）
    let flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let mut guard = state
            .plugin_installs
            .lock()
            .map_err(|_| MarketError::internal("安装状态锁已损坏".into()))?;
        if guard.contains_key(&name) {
            return Err(MarketError::new_public(
                "E_LOCKED",
                "已有安装任务在进行",
                Some(name.clone()),
            ));
        }
        guard.insert(name.clone(), flag.clone());
    }

    // 3) 下载 + 落地（阻塞任务）
    let progress_app = app.clone();
    let progress_name = name.clone();
    let install_target = install_dir.clone();
    let install_result = tauri::async_runtime::spawn_blocking(move || {
        installer::install(
            &install_target,
            &cache_dir,
            &plugin,
            &chosen,
            Some(&flag),
            move |stage, received, total| {
                let percent = total
                    .map(|value| {
                        if value == 0 {
                            0.0
                        } else {
                            (received as f64 / value as f64 * 100.0).round()
                        }
                    })
                    .unwrap_or(0.0);
                let _ = progress_app.emit(
                    "plugin:install-progress",
                    serde_json::json!({
                        "name": progress_name,
                        "stage": stage,
                        "received": received,
                        "total": total,
                        "percent": percent,
                    }),
                );
            },
        )
    })
    .await
    .map_err(|err| MarketError::internal(err.to_string()))?;

    if let Ok(mut guard) = state.plugin_installs.lock() {
        guard.remove(&name);
    }

    let outcome = install_result?;

    // 4) typeId 全局唯一：装完立刻复查，冲突就回滚（两张卡抢同一个入口比装不上更糟）
    let reloaded = reload_plugins_state(&app, &state).unwrap_or_default();
    let mut conflicts: Vec<(String, String)> = Vec::new();
    if let Some(new_plugin) = reloaded
        .iter()
        .find(|item| item.manifest.id == outcome.plugin_id)
    {
        let others: Vec<(String, Vec<String>)> = reloaded
            .iter()
            .filter(|item| item.manifest.id != outcome.plugin_id)
            .map(|item| {
                (
                    item.manifest.id.clone(),
                    item.manifest
                        .contributes
                        .card_types
                        .iter()
                        .map(|card| card.type_id.clone())
                        .collect(),
                )
            })
            .collect();
        conflicts = installer::find_type_id_conflicts(&new_plugin.manifest, &others);
    }
    if !conflicts.is_empty() {
        let target = install_dir.join(&outcome.plugin_id);
        let _ = fs::remove_dir_all(&target);
        let _ = reload_plugins_state(&app, &state);
        let detail = conflicts
            .iter()
            .map(|(type_id, owner)| format!("{type_id} 已被 {owner} 占用"))
            .collect::<Vec<_>>()
            .join("；");
        return Err(MarketError::new_public(
            "E_MANIFEST",
            "插件声明的卡片类型与已安装插件冲突，已回滚",
            Some(detail),
        ));
    }

    // 5) 装完即启用（否则用户装完什么都没发生），并清掉"忽略此版本"记录，最后广播刷新
    if let Ok(mut settings) = load_settings_from_paths(&state.paths) {
        let mut dirty = settings
            .ignored_plugin_versions
            .remove(&outcome.plugin_id)
            .is_some();
        if !settings
            .enabled_plugins
            .iter()
            .any(|id| id == &outcome.plugin_id)
        {
            settings.enabled_plugins.push(outcome.plugin_id.clone());
            dirty = true;
        }
        if dirty {
            let _ = save_settings_to_paths(&state.paths, &settings);
        }
    }
    let _ = app.emit(
        "plugin:plugins-changed",
        serde_json::json!({ "reason": "installed", "pluginId": outcome.plugin_id }),
    );
    Ok(outcome)
}

/// 取消进行中的安装
#[tauri::command]
pub fn cancel_plugin_install(
    state: State<'_, AppState>,
    name: String,
) -> Result<bool, crate::plugins::market::MarketError> {
    use crate::plugins::market::MarketError;
    let guard = state
        .plugin_installs
        .lock()
        .map_err(|_| MarketError::internal("安装状态锁已损坏".into()))?;
    match guard.get(&name) {
        Some(flag) => {
            flag.store(true, std::sync::atomic::Ordering::Relaxed);
            Ok(true)
        }
        None => Ok(false),
    }
}

/// 卸载结果：区分"真的删掉了"和"删不掉但原因不同"
///
/// - `removed`：用户目录里的副本已删除
/// - `bundled`：插件在**程序安装目录**里（随应用分发；老版本残留也会落到这里），只能禁用
/// - `core`：找不到目录，按内置核心插件处理
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallOutcome {
    pub removed: bool,
    pub kind: String,
    pub plugin_id: String,
    /// bundled 时给出实际路径，前端可以提示用户手动清理
    pub path: Option<String>,
}

/// 旧插件目录迁移结果
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginMigrationReport {
    pub moved: Vec<String>,
    pub skipped: Vec<String>,
    /// 顺带清理掉的旧内置插件残留（移到 plugin-backups，可手工恢复）
    pub pruned: Vec<String>,
    pub target_dir: String,
}

/// 把旧数据目录（%APPDATA%\deck-pane\plugins）里的插件搬到程序目录的 plugins。
///
/// 为什么需要：1.0.0 及以前市场装到数据目录，改成程序目录后老用户会"看不到插件"。
/// 幂等：目标已存在就跳过（不覆盖用户后来装的版本），源目录为空时直接返回。
#[tauri::command]
pub fn migrate_legacy_plugins(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<PluginMigrationReport, String> {
    let source = state.paths.legacy_plugins_dir.clone();
    let target_root = state.paths.plugins_dir.clone();

    if !source.exists() {
        return Ok(PluginMigrationReport {
            moved: Vec::new(),
            skipped: Vec::new(),
            pruned: Vec::new(),
            target_dir: target_root.to_string_lossy().to_string(),
        });
    }
    if !crate::storage::paths::DataPaths::dir_is_writable(&target_root) {
        return Err("程序目录不可写，插件仍保留在数据目录（功能不受影响）".to_string());
    }

    let outcome = crate::plugins::migration::migrate_plugin_dirs(&source, &target_root)?;
    // 顺手清一次旧内置插件残留（幂等；版本不同会保留）
    let pruned = crate::plugins::migration::prune_stale_bundled_copies(
        &target_root,
        &state.paths.bundled_plugins_dir,
        &state.paths.root.join("plugin-backups").join("stale-manual"),
    )
    .map(|outcome| outcome.moved)
    .unwrap_or_default();

    let _ = reload_plugins_state(&app, &state);
    let _ = app.emit("plugin:plugins-changed", ());
    Ok(PluginMigrationReport {
        moved: outcome.moved,
        skipped: outcome.skipped,
        pruned,
        target_dir: target_root.to_string_lossy().to_string(),
    })
}
/// 卸载插件：只删用户目录下的插件目录，不动卡片数据
#[tauri::command]
pub fn uninstall_plugin(
    app: AppHandle,
    state: State<'_, AppState>,
    plugin_id: String,
) -> Result<UninstallOutcome, crate::plugins::market::MarketError> {
    use crate::plugins::market::MarketError;

    crate::plugins::market::validate_plugin_id(&plugin_id)?;

    let bundled_target = state.paths.bundled_plugins_dir.join(&plugin_id);
    let program_target = state.paths.plugins_dir.join(&plugin_id);
    let legacy_target = state.paths.legacy_plugins_dir.join(&plugin_id);

    if bundled_target.exists() {
        // 随应用分发：安装包会重新铺，删了只能重装应用恢复
        return Ok(UninstallOutcome {
            removed: false,
            kind: "bundled".to_string(),
            plugin_id,
            path: Some(bundled_target.to_string_lossy().to_string()),
        });
    }

    // 用户装的可能在新位置（程序目录）或旧位置（数据目录），两处都认
    let target = if program_target.exists() {
        program_target
    } else if legacy_target.exists() {
        legacy_target
    } else {
        return Ok(UninstallOutcome {
            removed: false,
            kind: "core".to_string(),
            plugin_id,
            path: None,
        });
    };

    fs::remove_dir_all(&target).map_err(|err| {
        MarketError::new_public("E_IO", "删除插件目录失败", Some(err.to_string()))
    })?;

    if let Ok(mut settings) = load_settings_from_paths(&state.paths) {
        settings.enabled_plugins.retain(|id| id != &plugin_id);
        let _ = save_settings_to_paths(&state.paths, &settings);
    }
    let _ = reload_plugins_state(&app, &state);
    let _ = app.emit(
        "plugin:plugins-changed",
        serde_json::json!({ "reason": "uninstalled", "pluginId": plugin_id }),
    );

    Ok(UninstallOutcome {
        removed: true,
        kind: "removed".to_string(),
        plugin_id,
        path: None,
    })
}

/// 检查插件更新：只对比不安装
#[tauri::command]
pub async fn check_plugin_updates(
    state: State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, crate::plugins::market::MarketError> {
    use crate::plugins::market::{self, MarketError};

    let cache_dir = state.paths.cache_dir.clone();
    let payload = tauri::async_runtime::spawn_blocking(move || {
        market::load_index(&cache_dir, market::DEFAULT_INDEX_URL, false)
    })
    .await
    .map_err(|err| MarketError::internal(err.to_string()))??;

    let installed: Vec<(String, String)> = match state.plugins.lock() {
        Ok(guard) => guard
            .iter()
            .map(|plugin| (plugin.manifest.id.clone(), plugin.manifest.version.clone()))
            .collect(),
        Err(_) => return Err(MarketError::internal("插件状态锁已损坏".into())),
    };

    // 用户点过"忽略此版本"的，不再提示（精确到版本号）
    let ignored = load_settings_from_paths(&state.paths)
        .map(|settings| settings.ignored_plugin_versions)
        .unwrap_or_default();

    let mut updates = Vec::new();
    for (plugin_id, current) in installed {
        let Some(entry) = payload
            .index
            .plugins
            .iter()
            .find(|item| item.plugin_id.as_deref() == Some(plugin_id.as_str()))
        else {
            continue;
        };
        let Some(latest) = entry.default_version.as_deref() else {
            continue;
        };
        // 只有索引里严格更新的版本才算更新（避免把"侧载了更高版本"误报成可更新）
        if crate::plugins::version::is_update(&current, latest)
            && !market::is_update_ignored(&ignored, &plugin_id, latest)
        {
            updates.push(serde_json::json!({
                "name": entry.name,
                "pluginId": plugin_id,
                "current": current,
                "latest": latest,
            }));
        }
    }
    Ok(updates)
}
