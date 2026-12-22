//! 外部应用/Agent 本地回环接入网关与通用 Topic 路由器
//!
//! 安全与轻量化设计：
//! - 仅绑定 `127.0.0.1`，默认关闭，关闭时释放监听句柄实现严格零占用；
//! - 强制 Bearer Token 常量时间校验与禁止浏览器 CORS 跨域，防止恶意网页扫描本地端口；
//! - 按 `source.id` 执行滑动窗口限流，所有合法 Topic 落入 `ingress_events` 环形表并广播
//!   `bus:event`，同时识别 `reminder.*` 领域事件写入 `ReminderStore` 并立即唤醒调度器。

use crate::commands::AppState;
use crate::reminders::BusEventInput;
use crate::reminders::ReminderPut;
use crate::reminders::ReminderStore;
use crate::storage::atomic_json::atomic_write_with_snapshots;
use crate::storage::paths::DataPaths;
use chrono::Local;
use rand::RngCore;
use serde::Deserialize;
use serde::Serialize;
use std::collections::HashMap;
use std::collections::VecDeque;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;
use std::time::Instant;
use tauri::AppHandle;
use tauri::Emitter;
use tauri::Manager;
use tokio::io::AsyncReadExt;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;
use tokio::sync::watch;

/// 本地 Bearer Token 存储文件名（位于 config_dir 下，不暴露在发现文件中）
const INGRESS_TOKEN_FILE: &str = "ingress_token.txt";

/// 外部工具自动发现文件名（位于 cache_dir 下，仅记录运行中端口、地址与 tokenPath）
const INGRESS_DISCOVERY_FILE: &str = "ingress.json";

/// HTTP 请求总上限（16KB，防畸形大包）
const MAX_HTTP_REQUEST_BYTES: usize = 16 * 1024;

/// HTTP 读写超时（秒）
const HTTP_IO_TIMEOUT_SECS: u64 = 5;

/// 单来源每 60 秒窗口允许提交的最大事件数
const RATE_LIMIT_MAX_EVENTS: usize = 30;
const RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);

/// 外部已完成一次性提醒保留上限
const MAX_EXTERNAL_COMPLETED_REMINDERS: usize = 200;

/// 外部投递事件来源元数据
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngressSource {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
}

/// 标准化外部接入事件信封
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngressEnvelope {
    pub topic: String,
    #[serde(default)]
    pub idempotency_key: Option<String>,
    pub source: IngressSource,
    pub payload: serde_json::Value,
}

/// 接入网关写库结果
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestOutcome {
    pub ok: bool,
    pub seq: i64,
    pub event_id: String,
    pub reminder_id: Option<String>,
}

/// 暴露给设置中心的网关脱敏运行态快照（绝不返回 Token 明文）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IngressStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: Option<u16>,
    pub endpoint: Option<String>,
    pub discovery_path: String,
    pub token_path: String,
    pub token_configured: bool,
}

/// 带 HTTP 状态码的网关错误
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IngressError {
    pub status_code: u16,
    pub message: String,
}

impl IngressError {
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self {
            status_code: 400,
            message: msg.into(),
        }
    }

    pub fn unauthorized(msg: impl Into<String>) -> Self {
        Self {
            status_code: 401,
            message: msg.into(),
        }
    }

    pub fn forbidden(msg: impl Into<String>) -> Self {
        Self {
            status_code: 403,
            message: msg.into(),
        }
    }

    pub fn too_many_requests(msg: impl Into<String>) -> Self {
        Self {
            status_code: 429,
            message: msg.into(),
        }
    }

    pub fn internal(msg: impl Into<String>) -> Self {
        Self {
            status_code: 500,
            message: msg.into(),
        }
    }
}

/// 按 source.id 隔离的滑动窗口限流器
#[derive(Default)]
pub struct SourceRateLimiter {
    windows: HashMap<String, VecDeque<Instant>>,
}

impl SourceRateLimiter {
    pub fn check_and_record(&mut self, source_id: &str, now: Instant) -> bool {
        let queue = self.windows.entry(source_id.to_string()).or_default();
        while let Some(&front) = queue.front() {
            if now.duration_since(front) >= RATE_LIMIT_WINDOW {
                queue.pop_front();
            } else {
                break;
            }
        }
        if queue.len() >= RATE_LIMIT_MAX_EVENTS {
            return false;
        }
        queue.push_back(now);
        // 清理长时间未活跃的空桶，防止冷来源无限累积键
        self.windows
            .retain(|key, q| key == source_id || !q.is_empty());
        true
    }
}

/// 进程内接入网关运行时句柄与状态
pub struct IngressRuntime {
    inner: Mutex<IngressRuntimeInner>,
    limiter: Arc<Mutex<SourceRateLimiter>>,
}

struct IngressRuntimeInner {
    enabled: bool,
    active_port: Option<u16>,
    stop_tx: Option<watch::Sender<bool>>,
    token: String,
    token_path: PathBuf,
    discovery_path: PathBuf,
}

impl IngressRuntime {
    pub fn new(paths: &DataPaths, initial_enabled: bool) -> Self {
        let token_path = paths.config_dir.join(INGRESS_TOKEN_FILE);
        let discovery_path = paths.cache_dir.join(INGRESS_DISCOVERY_FILE);
        let token = load_or_create_token(&token_path).unwrap_or_else(|_| generate_hex_token());
        Self {
            inner: Mutex::new(IngressRuntimeInner {
                enabled: initial_enabled,
                active_port: None,
                stop_tx: None,
                token,
                token_path,
                discovery_path,
            }),
            limiter: Arc::new(Mutex::new(SourceRateLimiter::default())),
        }
    }

    /// 读取当前脱敏状态快照
    pub fn status(&self) -> IngressStatus {
        let Ok(guard) = self.inner.lock() else {
            return IngressStatus {
                enabled: false,
                running: false,
                port: None,
                endpoint: None,
                discovery_path: String::new(),
                token_path: String::new(),
                token_configured: false,
            };
        };
        let port = guard.active_port;
        IngressStatus {
            enabled: guard.enabled,
            running: guard.enabled && port.is_some(),
            port,
            endpoint: port.map(|p| format!("http://127.0.0.1:{p}/v1/events")),
            discovery_path: guard.discovery_path.to_string_lossy().into_owned(),
            token_path: guard.token_path.to_string_lossy().into_owned(),
            token_configured: !guard.token.is_empty(),
        }
    }

    /// 获取当前 Bearer Token 的克隆（仅限内部复制进系统剪贴板等显式本机用户操作，不通过只读状态返回）
    pub fn read_token_for_clipboard(&self) -> Result<String, String> {
        let guard = self
            .inner
            .lock()
            .map_err(|_| "网关状态锁已损坏".to_string())?;
        Ok(guard.token.clone())
    }

    /// 轮换本地 Token 并重启运行中的监听实例，使旧凭证立即失效
    pub fn rotate_token(
        &self,
        app: &AppHandle,
        preferred_port: Option<u16>,
    ) -> Result<IngressStatus, String> {
        let next_token = generate_hex_token();
        let enabled = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "网关状态锁已损坏".to_string())?;
            save_token_file(&guard.token_path, &next_token)?;
            guard.token = next_token;
            guard.enabled
        };
        self.reconcile(app, enabled, preferred_port)
    }

    /// 根据设置开关与期望端口启停回环监听任务；关闭时彻底释放句柄并移除发现文件
    pub fn reconcile(
        &self,
        app: &AppHandle,
        enabled: bool,
        preferred_port: Option<u16>,
    ) -> Result<IngressStatus, String> {
        // 先关闭现有监听，确保端口立即释放且无残留任务
        let (token, token_path, discovery_path) = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "网关状态锁已损坏".to_string())?;
            if let Some(tx) = guard.stop_tx.take() {
                let _ = tx.send(true);
            }
            guard.active_port = None;
            guard.enabled = enabled;
            (
                guard.token.clone(),
                guard.token_path.clone(),
                guard.discovery_path.clone(),
            )
        };

        if !enabled {
            let _ = fs::remove_file(&discovery_path);
            return Ok(self.status());
        }

        let bind_port = preferred_port.filter(|p| *p >= 1024).unwrap_or(0);
        let std_listener = std::net::TcpListener::bind(("127.0.0.1", bind_port))
            .map_err(|err| format!("绑定本地回环端口失败: {err}"))?;
        std_listener
            .set_nonblocking(true)
            .map_err(|err| format!("配置非阻塞监听 socket 失败: {err}"))?;
        let actual_port = std_listener
            .local_addr()
            .map_err(|err| format!("获取实际监听端口失败: {err}"))?
            .port();

        write_discovery_file(&discovery_path, &token_path, actual_port)?;

        let (stop_tx, stop_rx) = watch::channel(false);
        {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| "网关状态锁已损坏".to_string())?;
            guard.active_port = Some(actual_port);
            guard.stop_tx = Some(stop_tx);
        }

        let app_handle = app.clone();
        let limiter = Arc::clone(&self.limiter);
        tauri::async_runtime::spawn(async move {
            let Ok(listener) = TcpListener::from_std(std_listener) else {
                return;
            };
            run_accept_loop(listener, stop_rx, app_handle, token, limiter).await;
        });

        Ok(self.status())
    }
}

/// 停止网关并清理运行发现文件（应用退出清理调用）
pub fn shutdown_runtime(app: &AppHandle) {
    if let Some(runtime) = app.try_state::<IngressRuntime>() {
        if let Ok(mut guard) = runtime.inner.lock() {
            if let Some(tx) = guard.stop_tx.take() {
                let _ = tx.send(true);
            }
            guard.active_port = None;
            let _ = fs::remove_file(&guard.discovery_path);
        }
    }
}

fn generate_hex_token() -> String {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn save_token_file(path: &Path, token: &str) -> Result<(), String> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    atomic_write_with_snapshots(path, parent, token, 0)
        .map_err(|err| format!("保存本地接入令牌失败: {err}"))
}

fn load_or_create_token(path: &Path) -> Result<String, String> {
    if let Ok(raw) = fs::read_to_string(path) {
        let trimmed = raw.trim();
        if trimmed.len() >= 32 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
            return Ok(trimmed.to_string());
        }
    }
    let generated = generate_hex_token();
    save_token_file(path, &generated)?;
    Ok(generated)
}

fn write_discovery_file(discovery_path: &Path, token_path: &Path, port: u16) -> Result<(), String> {
    let payload = serde_json::json!({
        "version": 1,
        "enabled": true,
        "port": port,
        "endpoint": format!("http://127.0.0.1:{port}/v1/events"),
        "healthEndpoint": format!("http://127.0.0.1:{port}/v1/health"),
        "tokenPath": token_path.to_string_lossy(),
        "updatedAt": Local::now().to_rfc3339(),
    });
    let encoded = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    let snap_dir = discovery_path.parent().unwrap_or_else(|| Path::new("."));
    atomic_write_with_snapshots(discovery_path, snap_dir, &encoded, 0)
        .map_err(|err| format!("写入本地发现文件失败: {err}"))
}

/// 常量时间字节比对，防时序侧信道猜解 Bearer Token
pub fn constant_time_str_eq(left: &str, right: &str) -> bool {
    let lb = left.as_bytes();
    let rb = right.as_bytes();
    if lb.len() != rb.len() || lb.is_empty() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in lb.iter().zip(rb.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

/// 校验通知附带的点击跳转目标：仅放行 http(s) URL 或确实存在的本机文件/目录路径
pub fn validate_open_target(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 1024 {
        return Err("openTarget 长度不合法".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("openTarget 不允许包含控制字符".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        let parsed =
            reqwest::Url::parse(trimmed).map_err(|_| "openTarget URL 格式非法".to_string())?;
        if parsed.host_str().is_none() {
            return Err("openTarget URL 缺少有效主机名".to_string());
        }
        return Ok(trimmed.to_string());
    }
    if lower.contains("://") || lower.starts_with("javascript:") || lower.starts_with("data:") {
        return Err("openTarget 仅支持 http/https 或本机存在的文件/目录路径".to_string());
    }
    let path = Path::new(trimmed);
    if path.exists() {
        Ok(trimmed.to_string())
    } else {
        Err("openTarget 指向的本机路径不存在".to_string())
    }
}

/// Topic 路由分发核心：
/// 1. 校验格式、限流与跳转目标安全；
/// 2. 统一写入 `ingress_events` 环形表并发射 `bus:event`（覆盖所有未来自定义消费者卡片/插件）；
/// 3. 对 `reminder.*` 领域同步写入 `ReminderStore` 并立即唤醒调度器。
pub fn ingest_envelope(
    store: &mut ReminderStore,
    app: Option<&AppHandle>,
    limiter: &Mutex<SourceRateLimiter>,
    envelope: IngressEnvelope,
) -> Result<IngestOutcome, IngressError> {
    let topic = envelope.topic.trim();
    if topic.starts_with("vault.") || topic == "vault" {
        return Err(IngressError::forbidden("禁止外部网关投递 vault 域事件"));
    }
    let source_id = envelope.source.id.trim();
    if source_id.is_empty()
        || source_id.chars().count() > 64
        || !source_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(IngressError::bad_request(
            "source.id 仅允许字母、数字、.、_、-，长度 1~64",
        ));
    }

    {
        let mut guard = limiter
            .lock()
            .map_err(|_| IngressError::internal("限流器锁已损坏"))?;
        if !guard.check_and_record(source_id, Instant::now()) {
            return Err(IngressError::too_many_requests(
                "当前来源发送频率过高，已触发限流保护",
            ));
        }
    }

    let open_target = match envelope.payload.get("openTarget").and_then(|v| v.as_str()) {
        Some(raw) if !raw.trim().is_empty() => {
            Some(validate_open_target(raw).map_err(IngressError::bad_request)?)
        }
        _ => None,
    };

    let bus_record = store
        .upsert_bus_event(BusEventInput {
            topic: topic.to_string(),
            source_kind: "external".to_string(),
            source_id: source_id.to_string(),
            source_name: envelope.source.name.clone(),
            idempotency_key: envelope.idempotency_key.clone(),
            payload: envelope.payload.clone(),
            open_target: open_target.clone(),
        })
        .map_err(IngressError::bad_request)?;

    if let Some(app_handle) = app {
        let _ = app_handle.emit("bus:event", &bus_record);
    }

    let reminder_id = if topic == "reminder.notify" || topic == "reminder.schedule" {
        let rem_id = route_reminder_topic(
            store,
            topic,
            source_id,
            envelope.source.name.as_deref(),
            envelope
                .idempotency_key
                .as_deref()
                .unwrap_or(&bus_record.id),
            open_target,
            &envelope.payload,
        )?;
        let _ = store.prune_external_completed(MAX_EXTERNAL_COMPLETED_REMINDERS);
        if let Some(app_handle) = app {
            let _ = app_handle.emit("state:reminders-updated", ());
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.reminder_wakeup.notify_one();
            }
        }
        Some(rem_id)
    } else {
        None
    };

    Ok(IngestOutcome {
        ok: true,
        seq: bus_record.seq,
        event_id: bus_record.id,
        reminder_id,
    })
}

fn route_reminder_topic(
    store: &mut ReminderStore,
    topic: &str,
    source_id: &str,
    source_name: Option<&str>,
    entry_id: &str,
    open_target: Option<String>,
    payload: &serde_json::Value,
) -> Result<String, IngressError> {
    let obj = payload
        .as_object()
        .ok_or_else(|| IngressError::bad_request("reminder 事件的 payload 必须是 JSON 对象"))?;
    let title = obj
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| IngressError::bad_request("缺少有效的提醒标题 payload.title"))?
        .to_string();
    let body = obj
        .get("body")
        .and_then(|v| v.as_str())
        .map(|s| s.chars().take(500).collect::<String>());
    let delivery = match obj.get("delivery").and_then(|v| v.as_str()) {
        Some("capsule") => Some("capsule".to_string()),
        Some("system") => Some("system".to_string()),
        Some("auto") | None => None,
        Some(_) => {
            return Err(IngressError::bad_request(
                "delivery 仅支持 auto/capsule/system",
            ))
        }
    };

    let recurrence = obj.get("recurrence").cloned().filter(|v| !v.is_null());
    let timing_mode = obj
        .get("timing")
        .and_then(|v| v.get("mode"))
        .and_then(|v| v.as_str())
        .unwrap_or(if topic == "reminder.notify" {
            "immediate"
        } else {
            "scheduled"
        });

    let (kind, fire_at) = if recurrence.is_some() {
        ("recurring".to_string(), None)
    } else if timing_mode == "immediate" {
        ("once".to_string(), Some(Local::now().to_rfc3339()))
    } else {
        let raw_fire = obj
            .get("timing")
            .and_then(|v| v.get("fireAt"))
            .and_then(|v| v.as_str())
            .or_else(|| obj.get("fireAt").and_then(|v| v.as_str()))
            .ok_or_else(|| IngressError::bad_request("定时提醒缺少 RFC3339 格式的 fireAt"))?;
        chrono::DateTime::parse_from_rfc3339(raw_fire)
            .map_err(|_| IngressError::bad_request("fireAt 必须是合法的 RFC3339 时间戳"))?;
        ("once".to_string(), Some(raw_fire.to_string()))
    };

    let outcome = store
        .upsert(ReminderPut {
            producer_card_id: format!("ext:{source_id}"),
            producer_plugin_id: None,
            source_entry_id: entry_id.to_string(),
            source_kind: Some("external".to_string()),
            source_name: source_name
                .map(str::to_owned)
                .or_else(|| Some(source_id.to_string())),
            open_target,
            title,
            body,
            kind,
            fire_at,
            recurrence,
            payload: Some(serde_json::json!({ "sourceKind": "external" })),
            delivery,
        })
        .map_err(IngressError::bad_request)?;

    Ok(outcome.id)
}

/// 解析好的轻量 HTTP 请求视图
#[derive(Debug)]
struct ParsedHttpRequest<'a> {
    method: &'a str,
    path: &'a str,
    query_type_id: Option<&'a str>,
    origin_present: bool,
    auth_bearer: Option<&'a str>,
    body: &'a [u8],
}

fn parse_http_request(raw: &[u8]) -> Result<ParsedHttpRequest<'_>, IngressError> {
    let Some(header_end) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        return Err(IngressError::bad_request("HTTP 请求头不完整"));
    };
    let head_str = std::str::from_utf8(&raw[..header_end])
        .map_err(|_| IngressError::bad_request("HTTP 请求头必须是有效 UTF-8"))?;
    let mut lines = head_str.split("\r\n");
    let request_line = lines
        .next()
        .ok_or_else(|| IngressError::bad_request("缺少 HTTP 请求行"))?;
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| IngressError::bad_request("缺少 HTTP 方法"))?;
    let full_target = parts
        .next()
        .ok_or_else(|| IngressError::bad_request("缺少请求路径"))?;
    let (path, query_type_id) = match full_target.split_once('?') {
        Some((p, q)) => {
            let tid = q.split('&').find_map(|pair| {
                let (k, v) = pair.split_once('=')?;
                if k == "typeId" && !v.trim().is_empty() {
                    Some(v.trim())
                } else {
                    None
                }
            });
            (p, tid)
        }
        None => (full_target, None),
    };

    let mut origin_present = false;
    let mut auth_bearer: Option<&str> = None;
    let mut content_length: usize = 0;

    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        let key = name.trim().to_ascii_lowercase();
        let val = value.trim();
        if key == "origin" {
            origin_present = true;
        } else if key == "authorization" {
            if let Some(rest) = val
                .strip_prefix("Bearer ")
                .or_else(|| val.strip_prefix("bearer "))
            {
                auth_bearer = Some(rest.trim());
            }
        } else if key == "content-length" {
            content_length = val
                .parse::<usize>()
                .map_err(|_| IngressError::bad_request("Content-Length 非法"))?;
        }
    }

    let body_slice = &raw[header_end + 4..];
    if body_slice.len() < content_length {
        return Err(IngressError::bad_request("HTTP 请求体截断"));
    }
    let body = &body_slice[..content_length];

    Ok(ParsedHttpRequest {
        method,
        path,
        query_type_id,
        origin_present,
        auth_bearer,
        body,
    })
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn parse_content_length_from_head(head: &[u8]) -> Result<usize, IngressError> {
    let text =
        std::str::from_utf8(head).map_err(|_| IngressError::bad_request("HTTP 请求头非 UTF-8"))?;
    for line in text.split("\r\n").skip(1) {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                return v
                    .trim()
                    .parse::<usize>()
                    .map_err(|_| IngressError::bad_request("Content-Length 非法"));
            }
        }
    }
    Ok(0)
}

async fn run_accept_loop(
    listener: TcpListener,
    mut stop_rx: watch::Receiver<bool>,
    app: AppHandle,
    token: String,
    limiter: Arc<Mutex<SourceRateLimiter>>,
) {
    loop {
        tokio::select! {
            _ = stop_rx.changed() => {
                if *stop_rx.borrow() {
                    break;
                }
            }
            accepted = listener.accept() => {
                let Ok((stream, _addr)) = accepted else {
                    break;
                };
                let app_clone = app.clone();
                let token_clone = token.clone();
                let limiter_clone = Arc::clone(&limiter);
                tauri::async_runtime::spawn(async move {
                    handle_connection(stream, app_clone, token_clone, limiter_clone).await;
                });
            }
        }
    }
}

async fn handle_connection(
    mut stream: tokio::net::TcpStream,
    app: AppHandle,
    expected_token: String,
    limiter: Arc<Mutex<SourceRateLimiter>>,
) {
    let io_timeout = Duration::from_secs(HTTP_IO_TIMEOUT_SECS);
    let mut buf: Vec<u8> = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let mut expected_total_len: Option<usize> = None;

    loop {
        match tokio::time::timeout(io_timeout, stream.read(&mut chunk)).await {
            Ok(Ok(0)) => break,
            Ok(Ok(n)) => {
                if buf.len() + n > MAX_HTTP_REQUEST_BYTES {
                    let _ = write_json_response(
                        &mut stream,
                        413,
                        &serde_json::json!({ "ok": false, "error": "请求体积超过 16KB 上限" }),
                    )
                    .await;
                    return;
                }
                buf.extend_from_slice(&chunk[..n]);
                if expected_total_len.is_none() {
                    if let Some(header_end) = find_header_end(&buf) {
                        match parse_content_length_from_head(&buf[..header_end]) {
                            Ok(content_len) => {
                                if header_end + 4 + content_len > MAX_HTTP_REQUEST_BYTES {
                                    let _ = write_json_response(
                                        &mut stream,
                                        413,
                                        &serde_json::json!({ "ok": false, "error": "请求体积超过 16KB 上限" }),
                                    )
                                    .await;
                                    return;
                                }
                                expected_total_len = Some(header_end + 4 + content_len);
                            }
                            Err(err) => {
                                let _ = write_json_response(
                                    &mut stream,
                                    err.status_code,
                                    &serde_json::json!({ "ok": false, "error": err.message }),
                                )
                                .await;
                                return;
                            }
                        }
                    }
                }
                if let Some(total) = expected_total_len {
                    if buf.len() >= total {
                        break;
                    }
                }
            }
            _ => return,
        }
    }

    let (status, body) = process_raw_request_async(&buf, &app, &expected_token, &limiter).await;
    let _ = write_json_response(&mut stream, status, &body).await;
}

async fn process_raw_request_async(
    raw: &[u8],
    app: &AppHandle,
    expected_token: &str,
    limiter: &Mutex<SourceRateLimiter>,
) -> (u16, serde_json::Value) {
    let req = match parse_http_request(raw) {
        Ok(r) => r,
        Err(err) => {
            return (
                err.status_code,
                serde_json::json!({ "ok": false, "error": err.message }),
            )
        }
    };

    if req.origin_present || req.method.eq_ignore_ascii_case("OPTIONS") {
        return (
            403,
            serde_json::json!({ "ok": false, "error": "禁止浏览器跨域请求" }),
        );
    }

    if req.method.eq_ignore_ascii_case("GET") && req.path == "/v1/health" {
        return (
            200,
            serde_json::json!({ "ok": true, "version": env!("CARGO_PKG_VERSION") }),
        );
    }

    let provided = req.auth_bearer.unwrap_or("");
    if !constant_time_str_eq(provided, expected_token) {
        return (
            401,
            serde_json::json!({ "ok": false, "error": "无效的 Bearer Token" }),
        );
    }

    if req.method.eq_ignore_ascii_case("GET") && req.path == "/v1/capabilities" {
        let Some(state) = app.try_state::<AppState>() else {
            return (
                500,
                serde_json::json!({ "ok": false, "error": "应用状态未就绪" }),
            );
        };
        let Some(bus) = app.try_state::<crate::bus::BusRuntime>() else {
            return (
                500,
                serde_json::json!({ "ok": false, "error": "总线运行时未就绪" }),
            );
        };
        if let Some(type_id) = req.query_type_id {
            return match bus.describe_card(&state, type_id) {
                Ok(detail) => (
                    200,
                    serde_json::to_value(detail)
                        .unwrap_or_else(|_| serde_json::json!({ "ok": false })),
                ),
                Err(msg) => (404, serde_json::json!({ "ok": false, "error": msg })),
            };
        }
        let list = bus.list_capabilities(&state, true);
        return (200, serde_json::json!({ "ok": true, "capabilities": list }));
    }

    if req.method.eq_ignore_ascii_case("POST") && req.path == "/v1/call" {
        let call_req: crate::bus::BusCallRequest = match serde_json::from_slice(req.body) {
            Ok(r) => r,
            Err(err) => {
                return (
                    400,
                    serde_json::json!({ "ok": false, "error": format!("JSON 解析失败: {err}") }),
                )
            }
        };
        let src_id = call_req
            .source
            .as_ref()
            .map(|s| s.id.clone())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "http-external".to_string());
        let src_name = call_req.source.as_ref().and_then(|s| s.name.clone());
        {
            let Ok(mut guard) = limiter.lock() else {
                return (
                    500,
                    serde_json::json!({ "ok": false, "error": "限流器锁已损坏" }),
                );
            };
            if !guard.check_and_record(&src_id, Instant::now()) {
                return (
                    429,
                    serde_json::json!({ "ok": false, "error": "当前来源调用频率过高，已触发限流保护" }),
                );
            }
        }
        let forced_source = crate::bus::BusSource {
            kind: "external".to_string(),
            id: src_id,
            name: src_name,
        };
        let outcome = crate::bus::dispatch_bus_call(app, call_req, Some(forced_source)).await;
        let status = if outcome.ok { 200 } else { 400 };
        return (
            status,
            serde_json::to_value(outcome).unwrap_or_else(|_| serde_json::json!({ "ok": false })),
        );
    }

    if req.method.eq_ignore_ascii_case("POST") && req.path == "/v1/mcp" {
        {
            let Ok(mut guard) = limiter.lock() else {
                return (
                    500,
                    serde_json::json!({ "ok": false, "error": "限流器锁已损坏" }),
                );
            };
            if !guard.check_and_record("mcp-external", Instant::now()) {
                return (
                    429,
                    serde_json::json!({ "ok": false, "error": "MCP 请求频率过高，已触发限流保护" }),
                );
            }
        }
        return crate::ai::mcp::handle_mcp_http_request(app, req.body).await;
    }

    process_raw_request(raw, app, expected_token, limiter)
}

fn process_raw_request(
    raw: &[u8],
    app: &AppHandle,
    expected_token: &str,
    limiter: &Mutex<SourceRateLimiter>,
) -> (u16, serde_json::Value) {
    let req = match parse_http_request(raw) {
        Ok(r) => r,
        Err(err) => {
            return (
                err.status_code,
                serde_json::json!({ "ok": false, "error": err.message }),
            )
        }
    };

    if req.origin_present || req.method.eq_ignore_ascii_case("OPTIONS") {
        return (
            403,
            serde_json::json!({ "ok": false, "error": "禁止浏览器跨域请求" }),
        );
    }

    if req.method.eq_ignore_ascii_case("GET") && req.path == "/v1/health" {
        return (
            200,
            serde_json::json!({ "ok": true, "version": env!("CARGO_PKG_VERSION") }),
        );
    }

    let provided = req.auth_bearer.unwrap_or("");
    if !constant_time_str_eq(provided, expected_token) {
        return (
            401,
            serde_json::json!({ "ok": false, "error": "无效的 Bearer Token" }),
        );
    }

    if !req.method.eq_ignore_ascii_case("POST") || req.path != "/v1/events" {
        return (
            404,
            serde_json::json!({ "ok": false, "error": "未找到接口路由，请 POST /v1/events" }),
        );
    }

    let envelope: IngressEnvelope = match serde_json::from_slice(req.body) {
        Ok(env) => env,
        Err(err) => {
            return (
                400,
                serde_json::json!({ "ok": false, "error": format!("JSON 解析失败: {err}") }),
            )
        }
    };

    let Some(state) = app.try_state::<AppState>() else {
        return (
            500,
            serde_json::json!({ "ok": false, "error": "应用状态未就绪" }),
        );
    };
    let mut store = match state.reminders.lock() {
        Ok(s) => s,
        Err(_) => {
            return (
                500,
                serde_json::json!({ "ok": false, "error": "存储锁已损坏" }),
            )
        }
    };

    match ingest_envelope(&mut store, Some(app), limiter, envelope) {
        Ok(outcome) => (
            200,
            serde_json::to_value(outcome).unwrap_or_else(|_| serde_json::json!({ "ok": true })),
        ),
        Err(err) => (
            err.status_code,
            serde_json::json!({ "ok": false, "error": err.message }),
        ),
    }
}

async fn write_json_response(
    stream: &mut tokio::net::TcpStream,
    status_code: u16,
    body: &serde_json::Value,
) -> std::io::Result<()> {
    let reason = match status_code {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        413 => "Payload Too Large",
        429 => "Too Many Requests",
        _ => "Internal Server Error",
    };
    let payload = body.to_string();
    let header = format!(
        "HTTP/1.1 {status_code} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n",
        payload.len()
    );
    stream.write_all(header.as_bytes()).await?;
    stream.write_all(payload.as_bytes()).await?;
    stream.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reminders::BusEventQuery;
    use crate::reminders::ReminderQuery;

    #[test]
    fn http_parser_and_constant_time_auth_guards() {
        assert!(constant_time_str_eq("abcdef1234", "abcdef1234"));
        assert!(!constant_time_str_eq("abcdef1234", "abcdef1235"));
        assert!(!constant_time_str_eq("", ""));

        let body = r#"{"topic":"agent.done"}"#;
        let raw = format!(
            "POST /v1/events HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer secret123\r\nContent-Length: {}\r\n\r\n{}",
            body.len(),
            body
        );
        let req = parse_http_request(raw.as_bytes()).expect("parse valid http");
        assert_eq!(req.method, "POST");
        assert_eq!(req.path, "/v1/events");
        assert_eq!(req.auth_bearer, Some("secret123"));
        assert!(!req.origin_present);
        assert_eq!(req.body, body.as_bytes());

        let with_origin =
            "POST /v1/events HTTP/1.1\r\nOrigin: https://evil.test\r\nContent-Length: 2\r\n\r\n{}";
        let cors_req = parse_http_request(with_origin.as_bytes()).unwrap();
        assert!(cors_req.origin_present);
    }

    #[test]
    fn validate_open_target_accepts_https_and_rejects_dangerous_schemes() {
        assert_eq!(
            validate_open_target("https://github.com/lylyuanliang/deck-pane").unwrap(),
            "https://github.com/lylyuanliang/deck-pane"
        );
        assert!(validate_open_target("javascript:alert(1)").is_err());
        assert!(validate_open_target("file:///C:/Windows/win.ini").is_err());
        assert!(validate_open_target("https://example.com\nX-Inject: 1").is_err());
    }

    #[test]
    fn ingest_envelope_routes_reminder_and_generic_bus_topics_independently() {
        let mut store = ReminderStore::open_in_memory().unwrap();
        let limiter = Mutex::new(SourceRateLimiter::default());

        // 1. reminder.notify 同时落盘总线收件箱与 ReminderStore
        let out1 = ingest_envelope(
            &mut store,
            None,
            &limiter,
            IngressEnvelope {
                topic: "reminder.notify".into(),
                idempotency_key: Some("task-1".into()),
                source: IngressSource {
                    id: "coding-agent".into(),
                    name: Some("AI Coding Agent".into()),
                },
                payload: serde_json::json!({
                    "title": "重构已完成",
                    "body": "62 个前端用例全部通过",
                    "delivery": "capsule",
                    "openTarget": "https://example.com/ci/1"
                }),
            },
        )
        .unwrap();
        assert!(out1.reminder_id.is_some());

        let reminders = store.query(ReminderQuery::default()).unwrap();
        assert_eq!(reminders.len(), 1);
        assert_eq!(reminders[0].source_kind, "external");
        assert_eq!(reminders[0].source_name.as_deref(), Some("AI Coding Agent"));
        assert_eq!(
            reminders[0].open_target.as_deref(),
            Some("https://example.com/ci/1")
        );

        // 2. 任意自定义 topic（如 build.status）仅进入通用总线收件箱，不污染提醒列表
        let out2 = ingest_envelope(
            &mut store,
            None,
            &limiter,
            IngressEnvelope {
                topic: "build.status".into(),
                idempotency_key: Some("b-42".into()),
                source: IngressSource {
                    id: "ci-runner".into(),
                    name: Some("CI Runner".into()),
                },
                payload: serde_json::json!({
                    "status": "passed",
                    "durationSec": 48
                }),
            },
        )
        .unwrap();
        assert_eq!(out2.reminder_id, None);
        assert_eq!(store.query(ReminderQuery::default()).unwrap().len(), 1);

        let build_events = store
            .query_bus_events(BusEventQuery {
                topic_prefix: Some("build.*".into()),
                after_seq: None,
                limit: None,
            })
            .unwrap();
        assert_eq!(build_events.len(), 1);
        assert_eq!(build_events[0].payload["status"], "passed");

        // 3. 禁止外部投递 vault 敏感域
        let forbidden = ingest_envelope(
            &mut store,
            None,
            &limiter,
            IngressEnvelope {
                topic: "vault.read".into(),
                idempotency_key: None,
                source: IngressSource {
                    id: "bad-script".into(),
                    name: None,
                },
                payload: serde_json::json!({}),
            },
        )
        .unwrap_err();
        assert_eq!(forbidden.status_code, 403);
    }

    #[test]
    fn rate_limiter_enforces_per_source_window() {
        let mut limiter = SourceRateLimiter::default();
        let now = Instant::now();
        for _ in 0..RATE_LIMIT_MAX_EVENTS {
            assert!(limiter.check_and_record("agent-a", now));
        }
        assert!(!limiter.check_and_record("agent-a", now));
        // 其它来源不受 agent-a 影响
        assert!(limiter.check_and_record("agent-b", now));
        // 窗口过期后恢复
        assert!(
            limiter.check_and_record("agent-a", now + RATE_LIMIT_WINDOW + Duration::from_secs(1))
        );
    }
}
