//! 卡片消息总线路由器：在线实例注册表、双执行端分发、超时回执与内存 Trace 环

use crate::bus::contract::{
    validate_params_against_schema, BusCallRequest, BusCallResult, BusErrorCode, BusErrorDetail,
    BusPublishInput, BusReplyInput, BusSource, BusTraceEntry, CardCapabilityDetail,
    CardCapabilitySummary, OnlineCardInstance, DEFAULT_BUS_TIMEOUT_MS, MAX_BUS_HOP,
    MAX_BUS_TIMEOUT_MS, MAX_BUS_TRACE_ENTRIES,
};
use crate::bus::handlers;
use crate::bus::registry::{build_capability_registry, RegisteredCardCapability};
use crate::commands::AppState;
use crate::ingress::{validate_open_target, IngestOutcome};
use crate::reminders::BusEventInput;
use crate::storage::privacy::MAIL_DOMAIN;
use chrono::Local;
use rand::RngCore;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

fn next_bus_id() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    let mut out = String::with_capacity(32);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

/// 进程内总线运行时（在线前端实例、挂起回执通道与调用追踪日志）
#[derive(Default)]
pub struct BusRuntime {
    /// key: (card_id, window_label)
    online: Mutex<HashMap<(String, String), OnlineCardInstance>>,
    /// key: correlationId
    pending: Mutex<HashMap<String, oneshot::Sender<BusReplyInput>>>,
    /// 最近 100 条调用追踪
    traces: Mutex<VecDeque<BusTraceEntry>>,
}

impl BusRuntime {
    pub fn new() -> Self {
        Self::default()
    }

    /// 前端卡片挂载或标题变更时登记在线实例
    pub fn register_instance(&self, instance: OnlineCardInstance) {
        if instance.card_id.trim().is_empty() || instance.type_id.trim().is_empty() {
            return;
        }
        if let Ok(mut guard) = self.online.lock() {
            guard.insert(
                (instance.card_id.clone(), instance.window_label.clone()),
                instance,
            );
        }
    }

    /// 前端卡片卸载或挂起时注销在线实例
    pub fn unregister_instance(&self, card_id: &str, window_label: &str) {
        if let Ok(mut guard) = self.online.lock() {
            guard.remove(&(card_id.to_string(), window_label.to_string()));
        }
    }

    /// 查询指定 typeId 当前在线实例（同一 cardId 同时在桌面和抽屉挂载时优先桌面态）
    pub fn online_instances_for_type(&self, type_id: &str) -> Vec<OnlineCardInstance> {
        let Ok(guard) = self.online.lock() else {
            return Vec::new();
        };
        let mut by_card: HashMap<String, OnlineCardInstance> = HashMap::new();
        for inst in guard.values().filter(|i| i.type_id == type_id) {
            match by_card.get(&inst.card_id) {
                Some(existing) if existing.window_label == "desktop" => {}
                _ => {
                    by_card.insert(inst.card_id.clone(), inst.clone());
                }
            }
        }
        let mut out: Vec<OnlineCardInstance> = by_card.into_values().collect();
        out.sort_by(|a, b| a.card_id.cmp(&b.card_id));
        out
    }

    /// 解析某个目标在线实例（优先 desktop）
    pub fn resolve_online_instance(
        &self,
        type_id: &str,
        card_id: Option<&str>,
    ) -> Result<OnlineCardInstance, (BusErrorCode, String, Option<Value>)> {
        let list = self.online_instances_for_type(type_id);
        if list.is_empty() {
            return Err((
                BusErrorCode::CardOffline,
                format!("目标卡片 {type_id} 当前未打开或已挂起，请先在桌面或抽屉中打开"),
                None,
            ));
        }
        if let Some(target_card_id) = card_id.filter(|s| !s.trim().is_empty()) {
            return list
                .into_iter()
                .find(|i| i.card_id == target_card_id)
                .ok_or_else(|| {
                    (
                        BusErrorCode::CardOffline,
                        format!("指定卡片实例 {target_card_id} 当前不在线"),
                        None,
                    )
                });
        }
        if list.len() == 1 {
            return Ok(list[0].clone());
        }
        let candidates: Vec<Value> = list
            .iter()
            .map(|i| json!({ "cardId": i.card_id, "title": i.title }))
            .collect();
        Err((
            BusErrorCode::AmbiguousTarget,
            format!("存在多个在线的 {type_id} 卡片实例，请指定 target.cardId"),
            Some(Value::Array(candidates)),
        ))
    }

    /// 挂起一条等待前端回执的请求通道
    pub fn insert_pending(&self, req_id: &str) -> oneshot::Receiver<BusReplyInput> {
        let (tx, rx) = oneshot::channel();
        if let Ok(mut guard) = self.pending.lock() {
            guard.insert(req_id.to_string(), tx);
        }
        rx
    }

    /// 移除超时/取消的挂起通道
    pub fn remove_pending(&self, req_id: &str) {
        if let Ok(mut guard) = self.pending.lock() {
            guard.remove(req_id);
        }
    }

    /// 前端调用 `bus_reply` 回传执行结果
    pub fn complete_pending(&self, reply: BusReplyInput) -> bool {
        let sender = self
            .pending
            .lock()
            .ok()
            .and_then(|mut guard| guard.remove(&reply.id));
        if let Some(tx) = sender {
            tx.send(reply).is_ok()
        } else {
            false
        }
    }

    /// 写入内存环形 Trace
    pub fn record_trace(&self, entry: BusTraceEntry) {
        if let Ok(mut guard) = self.traces.lock() {
            guard.push_front(entry);
            while guard.len() > MAX_BUS_TRACE_ENTRIES {
                guard.pop_back();
            }
        }
    }

    /// 查询最近 Trace
    pub fn list_traces(&self, limit: usize) -> Vec<BusTraceEntry> {
        let capped = limit.clamp(1, MAX_BUS_TRACE_ENTRIES);
        let Ok(guard) = self.traces.lock() else {
            return Vec::new();
        };
        guard.iter().take(capped).cloned().collect()
    }

    /// 构建一级能力摘要列表（省 Token）
    pub fn list_capabilities(
        &self,
        state: &AppState,
        include_offline: bool,
    ) -> Vec<CardCapabilitySummary> {
        let registry = current_registry(state);
        registry
            .into_iter()
            .filter_map(|cap| {
                let online_instances = self.online_instances_for_type(&cap.type_id);
                if !include_offline
                    && !cap.contract.disabled_by_policy
                    && online_instances.is_empty()
                    && !cap
                        .contract
                        .apis
                        .iter()
                        .any(|api| api.handler.as_deref() == Some("backend"))
                {
                    return None;
                }
                let command_count = cap
                    .contract
                    .apis
                    .iter()
                    .filter(|a| a.kind == "command")
                    .count();
                let query_count = cap
                    .contract
                    .apis
                    .iter()
                    .filter(|a| a.kind == "query")
                    .count();
                let emit_count = cap
                    .contract
                    .apis
                    .iter()
                    .filter(|a| a.kind == "emit")
                    .count();
                let privacy_locked = is_capability_privacy_locked(state, &cap);
                Some(CardCapabilitySummary {
                    type_id: cap.type_id,
                    title: cap.title,
                    origin: cap.origin,
                    summary: cap.contract.summary,
                    version: cap.contract.version,
                    multi_instance: cap.multi_instance,
                    privacy: cap.privacy,
                    privacy_locked,
                    disabled_by_policy: cap.contract.disabled_by_policy,
                    disabled_reason: cap.contract.disabled_reason,
                    command_count,
                    query_count,
                    emit_count,
                    online_instances,
                })
            })
            .collect()
    }

    /// 构建单卡二级能力详情（含完整 JSON Schema 与示例）
    pub fn describe_card(
        &self,
        state: &AppState,
        type_id: &str,
    ) -> Result<CardCapabilityDetail, String> {
        let cap = current_registry(state)
            .into_iter()
            .find(|e| e.type_id == type_id)
            .ok_or_else(|| format!("未找到声明了总线契约的卡片类型: {type_id}"))?;
        let privacy_locked = is_capability_privacy_locked(state, &cap);
        let online_instances = self.online_instances_for_type(&cap.type_id);
        Ok(CardCapabilityDetail {
            type_id: cap.type_id,
            title: cap.title,
            origin: cap.origin,
            version: cap.contract.version,
            summary: cap.contract.summary,
            multi_instance: cap.multi_instance,
            privacy: cap.privacy,
            privacy_locked,
            disabled_by_policy: cap.contract.disabled_by_policy,
            disabled_reason: cap.contract.disabled_reason,
            apis: cap.contract.apis,
            online_instances,
        })
    }
}

fn current_registry(state: &AppState) -> Vec<RegisteredCardCapability> {
    let plugins = state.plugins.lock().map(|g| g.clone()).unwrap_or_default();
    build_capability_registry(&plugins)
}

fn is_capability_privacy_locked(state: &AppState, cap: &RegisteredCardCapability) -> bool {
    if !cap.privacy {
        return false;
    }
    let domain = cap
        .privacy_domain
        .as_deref()
        .unwrap_or(if cap.type_id == "mail" {
            MAIL_DOMAIN
        } else {
            cap.type_id.as_str()
        });
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    state
        .privacy
        .lock()
        .map(|guard| {
            // builtin.mail 历史隐私域固定为 "mail"，兼容旧配置
            if cap.type_id == "mail" {
                guard.is_locked(MAIL_DOMAIN, now)
            } else {
                guard.is_locked(domain, now)
            }
        })
        .unwrap_or(true)
}

/// 内部卡片/AI 发布 `emit` 事件到统一总线（写入 `ingress_events` 环形表并广播 `bus:event`）
pub fn publish_bus_event(
    app: &AppHandle,
    input: BusPublishInput,
    forced_source: Option<BusSource>,
) -> Result<IngestOutcome, String> {
    let topic = input.topic.trim();
    if topic.is_empty() {
        return Err("topic 不能为空".to_string());
    }
    if topic.starts_with("vault.") || topic == "vault" {
        return Err("安全限制：禁止向 vault 域发布总线事件".to_string());
    }
    let source = forced_source.or(input.source).unwrap_or(BusSource {
        kind: "card".to_string(),
        id: "internal".to_string(),
        name: None,
    });
    let open_target = match input.open_target.as_deref() {
        Some(raw) if !raw.trim().is_empty() => Some(validate_open_target(raw)?),
        _ => None,
    };
    let source_kind = source.kind.clone();
    let state = app.state::<AppState>();
    let record = {
        let mut store = state
            .reminders
            .lock()
            .map_err(|_| "提醒与总线存储锁失效".to_string())?;
        store.upsert_bus_event(BusEventInput {
            topic: topic.to_string(),
            source_kind: source.kind,
            source_id: source.id,
            source_name: source.name,
            idempotency_key: input.idempotency_key,
            payload: input.payload,
            open_target,
        })?
    };
    let _ = app.emit("bus:event", &record);
    crate::ai::extras::dispatch_matching_automations(app, topic, &record.payload, &source_kind);
    Ok(IngestOutcome {
        ok: true,
        seq: record.seq,
        event_id: record.id,
        reminder_id: None,
    })
}

fn error_code_str(code: &BusErrorCode) -> &'static str {
    match code {
        BusErrorCode::NotFound => "not_found",
        BusErrorCode::AmbiguousTarget => "ambiguous_target",
        BusErrorCode::CardOffline => "card_offline",
        BusErrorCode::InvalidParams => "invalid_params",
        BusErrorCode::Locked => "locked",
        BusErrorCode::Forbidden => "forbidden",
        BusErrorCode::LoopDetected => "loop_detected",
        BusErrorCode::Timeout => "timeout",
        BusErrorCode::HandlerError => "handler_error",
    }
}

/// 统一 `command` / `query` 路由器（供 IPC `bus_call` 与外部网关 `POST /v1/call` 共用）
pub async fn dispatch_bus_call(
    app: &AppHandle,
    mut request: BusCallRequest,
    forced_source: Option<BusSource>,
) -> BusCallResult {
    let started = Instant::now();
    let id = request
        .id
        .take()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(next_bus_id);
    let trace_id = request
        .trace_id
        .take()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(next_bus_id);
    let source = forced_source
        .or(request.source.take())
        .unwrap_or(BusSource {
            kind: "ai".to_string(),
            id: "internal".to_string(),
            name: None,
        });
    let bus_runtime = app.state::<BusRuntime>();
    let state = app.state::<AppState>();

    let result = dispatch_inner(app, &state, &bus_runtime, &id, &trace_id, &source, &request).await;

    let elapsed = started.elapsed().as_millis() as u64;
    bus_runtime.record_trace(BusTraceEntry {
        id: id.clone(),
        trace_id: trace_id.clone(),
        at: Local::now().to_rfc3339(),
        kind: request.kind.clone(),
        source_kind: source.kind,
        source_id: source.id,
        target_type_id: request.target.type_id.clone(),
        target_card_id: request.target.card_id.clone(),
        action: request.action.clone(),
        ok: result.ok,
        error_code: result
            .error
            .as_ref()
            .map(|e| error_code_str(&e.code).to_string()),
        error_message: result.error.as_ref().map(|e| e.message.clone()),
        duration_ms: elapsed,
    });

    result
}

async fn dispatch_inner(
    app: &AppHandle,
    state: &AppState,
    bus_runtime: &BusRuntime,
    id: &str,
    trace_id: &str,
    source: &BusSource,
    request: &BusCallRequest,
) -> BusCallResult {
    if request.hop >= MAX_BUS_HOP {
        return BusCallResult::err(
            id.to_string(),
            trace_id.to_string(),
            BusErrorCode::LoopDetected,
            format!("调用跳数达到上限 ({MAX_BUS_HOP})，已拦截以防循环风暴"),
            None,
        );
    }

    let type_id = request.target.type_id.trim();
    let action = request.action.trim();
    if type_id == "vault" || action.starts_with("vault.") || action == "vault" {
        return BusCallResult::err(
            id.to_string(),
            trace_id.to_string(),
            BusErrorCode::Forbidden,
            "安全底线：密钥保险箱禁止通过消息总线访问",
            None,
        );
    }

    if !matches!(request.kind.as_str(), "command" | "query") {
        return BusCallResult::err(
            id.to_string(),
            trace_id.to_string(),
            BusErrorCode::InvalidParams,
            "bus_call 的 kind 仅支持 command 或 query",
            None,
        );
    }

    let Some(cap) = current_registry(state)
        .into_iter()
        .find(|e| e.type_id == type_id)
    else {
        return BusCallResult::err(
            id.to_string(),
            trace_id.to_string(),
            BusErrorCode::NotFound,
            format!("未找到声明了总线契约的卡片类型: {type_id}"),
            None,
        );
    };

    if cap.contract.disabled_by_policy {
        return BusCallResult::err(
            id.to_string(),
            trace_id.to_string(),
            BusErrorCode::Forbidden,
            cap.contract
                .disabled_reason
                .clone()
                .unwrap_or_else(|| format!("卡片 {type_id} 已按安全策略禁用总线访问")),
            None,
        );
    }

    let Some(api_spec) = cap.find_api(action) else {
        return BusCallResult::err(
            id.to_string(),
            trace_id.to_string(),
            BusErrorCode::NotFound,
            format!("卡片 {type_id} 未声明接口: {action}"),
            None,
        );
    };

    if api_spec.kind != request.kind {
        return BusCallResult::err(
            id.to_string(),
            trace_id.to_string(),
            BusErrorCode::InvalidParams,
            format!(
                "接口 {action} 的原语为 {}，与请求 kind ({}) 不匹配",
                api_spec.kind, request.kind
            ),
            None,
        );
    }

    if is_capability_privacy_locked(state, &cap) {
        return BusCallResult::err(
            id.to_string(),
            trace_id.to_string(),
            BusErrorCode::Locked,
            format!("卡片「{}」处于隐私锁定状态，请先解锁后再调用", cap.title),
            None,
        );
    }

    if let Err(msg) =
        validate_params_against_schema(api_spec.input_schema.as_ref(), request.params.as_ref())
    {
        return BusCallResult::err(
            id.to_string(),
            trace_id.to_string(),
            BusErrorCode::InvalidParams,
            msg,
            None,
        );
    }

    let params = request
        .params
        .clone()
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));

    match api_spec.handler.as_deref() {
        Some("backend") => {
            match handlers::execute_backend_api(
                app,
                state,
                type_id,
                action,
                request.target.card_id.as_deref(),
                &params,
                source,
            )
            .await
            {
                Ok(data) => BusCallResult::ok(id.to_string(), trace_id.to_string(), data),
                Err((code, msg, details)) => {
                    BusCallResult::err(id.to_string(), trace_id.to_string(), code, msg, details)
                }
            }
        }
        Some("frontend") => {
            let timeout_ms = request
                .timeout_ms
                .unwrap_or(DEFAULT_BUS_TIMEOUT_MS)
                .clamp(200, MAX_BUS_TIMEOUT_MS);

            if request.target.broadcast {
                let instances = bus_runtime.online_instances_for_type(type_id);
                if instances.is_empty() {
                    return BusCallResult::err(
                        id.to_string(),
                        trace_id.to_string(),
                        BusErrorCode::CardOffline,
                        format!("目标卡片 {type_id} 当前没有任何在线实例"),
                        None,
                    );
                }
                let mut results = Vec::new();
                for inst in instances {
                    let sub_id = next_bus_id();
                    let sub_res = dispatch_single_frontend(
                        app,
                        bus_runtime,
                        &sub_id,
                        trace_id,
                        &inst,
                        request,
                        &params,
                        source,
                        timeout_ms,
                    )
                    .await;
                    results.push(json!({
                        "cardId": inst.card_id,
                        "ok": sub_res.ok,
                        "data": sub_res.data,
                        "error": sub_res.error,
                    }));
                }
                return BusCallResult::ok(
                    id.to_string(),
                    trace_id.to_string(),
                    json!({ "instances": results }),
                );
            }

            let instance = match bus_runtime
                .resolve_online_instance(type_id, request.target.card_id.as_deref())
            {
                Ok(inst) => inst,
                Err((code, msg, details)) => {
                    return BusCallResult::err(
                        id.to_string(),
                        trace_id.to_string(),
                        code,
                        msg,
                        details,
                    );
                }
            };

            dispatch_single_frontend(
                app,
                bus_runtime,
                id,
                trace_id,
                &instance,
                request,
                &params,
                source,
                timeout_ms,
            )
            .await
        }
        _ => BusCallResult::err(
            id.to_string(),
            trace_id.to_string(),
            BusErrorCode::NotFound,
            format!("接口 {action} 缺少有效的执行端声明"),
            None,
        ),
    }
}

#[allow(clippy::too_many_arguments)]
async fn dispatch_single_frontend(
    app: &AppHandle,
    bus_runtime: &BusRuntime,
    req_id: &str,
    trace_id: &str,
    instance: &OnlineCardInstance,
    request: &BusCallRequest,
    params: &Value,
    source: &BusSource,
    timeout_ms: u64,
) -> BusCallResult {
    let rx = bus_runtime.insert_pending(req_id);
    let payload = json!({
        "id": req_id,
        "traceId": trace_id,
        "hop": request.hop + 1,
        "source": source,
        "targetCardId": instance.card_id,
        "targetTypeId": instance.type_id,
        "action": request.action,
        "kind": request.kind,
        "params": params,
    });
    let emit_res = app.emit_to(&instance.window_label, "bus:call", &payload);
    if let Err(err) = emit_res {
        bus_runtime.remove_pending(req_id);
        return BusCallResult::err(
            req_id.to_string(),
            trace_id.to_string(),
            BusErrorCode::CardOffline,
            format!("向窗口 {} 派发事件失败: {err}", instance.window_label),
            None,
        );
    }

    match tokio::time::timeout(Duration::from_millis(timeout_ms), rx).await {
        Ok(Ok(reply)) => {
            if reply.ok {
                BusCallResult::ok(
                    req_id.to_string(),
                    trace_id.to_string(),
                    reply.data.unwrap_or(Value::Null),
                )
            } else {
                let detail = reply.error.unwrap_or(BusErrorDetail {
                    code: BusErrorCode::HandlerError,
                    message: "卡片处理器返回失败".to_string(),
                    details: None,
                });
                BusCallResult {
                    id: req_id.to_string(),
                    trace_id: trace_id.to_string(),
                    ok: false,
                    data: None,
                    error: Some(detail),
                }
            }
        }
        Ok(Err(_)) => BusCallResult::err(
            req_id.to_string(),
            trace_id.to_string(),
            BusErrorCode::CardOffline,
            "等待卡片回执通道已关闭".to_string(),
            None,
        ),
        Err(_) => {
            bus_runtime.remove_pending(req_id);
            BusCallResult::err(
                req_id.to_string(),
                trace_id.to_string(),
                BusErrorCode::Timeout,
                format!("卡片在 {timeout_ms}ms 内未返回执行结果"),
                None,
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn online_instance_resolution_prefers_desktop_and_reports_ambiguous_or_offline() {
        let rt = BusRuntime::new();
        assert_eq!(
            rt.resolve_online_instance("todo-list", None).unwrap_err().0,
            BusErrorCode::CardOffline
        );

        rt.register_instance(OnlineCardInstance {
            card_id: "c1".into(),
            type_id: "todo-list".into(),
            title: "待办".into(),
            window_label: "drawer".into(),
        });
        rt.register_instance(OnlineCardInstance {
            card_id: "c1".into(),
            type_id: "todo-list".into(),
            title: "待办".into(),
            window_label: "desktop".into(),
        });
        assert_eq!(
            rt.resolve_online_instance("todo-list", None)
                .unwrap()
                .window_label,
            "desktop"
        );

        rt.register_instance(OnlineCardInstance {
            card_id: "n1".into(),
            type_id: "notes".into(),
            title: "工作随笔".into(),
            window_label: "desktop".into(),
        });
        rt.register_instance(OnlineCardInstance {
            card_id: "n2".into(),
            type_id: "notes".into(),
            title: "生活随笔".into(),
            window_label: "desktop".into(),
        });
        let (code, _, details) = rt.resolve_online_instance("notes", None).unwrap_err();
        assert_eq!(code, BusErrorCode::AmbiguousTarget);
        assert_eq!(details.unwrap().as_array().unwrap().len(), 2);

        assert_eq!(
            rt.resolve_online_instance("notes", Some("n2"))
                .unwrap()
                .title,
            "生活随笔"
        );
        rt.unregister_instance("n2", "desktop");
        assert_eq!(
            rt.resolve_online_instance("notes", None).unwrap().card_id,
            "n1"
        );
    }

    #[test]
    fn pending_reply_and_trace_ring_work() {
        let rt = BusRuntime::new();
        let mut rx = rt.insert_pending("req-1");
        assert!(rt.complete_pending(BusReplyInput {
            id: "req-1".into(),
            ok: true,
            data: Some(json!({ "done": true })),
            error: None,
        }));
        assert_eq!(rx.try_recv().unwrap().data.unwrap()["done"], true);

        for i in 0..(MAX_BUS_TRACE_ENTRIES + 5) {
            rt.record_trace(BusTraceEntry {
                id: format!("id-{i}"),
                trace_id: "t".into(),
                at: "2026-12-21T00:00:00Z".into(),
                kind: "query".into(),
                source_kind: "ai".into(),
                source_id: "agent".into(),
                target_type_id: "notes".into(),
                target_card_id: None,
                action: "notes.list".into(),
                ok: true,
                error_code: None,
                error_message: None,
                duration_ms: 1,
            });
        }
        assert_eq!(rt.list_traces(200).len(), MAX_BUS_TRACE_ENTRIES);
        assert_eq!(rt.list_traces(5)[0].id, "id-104");
    }
}
