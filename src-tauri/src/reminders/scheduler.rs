// 提醒调度：每 30 秒查表，事件去重，按通道决定胶囊或系统通知
//
// 与旧实现的差别：计划表不再放在内存里（旧 `PLAN` / `FIRED` 已删除），
// 数据源是 `reminders` 表，去重靠 `reminder_events` 的唯一约束，
// 因此进程重启不会重复补发。
use super::model::due_at;
use super::store::{ReminderRecord, ReminderStore};
use chrono::{DateTime, Duration, Local};
use tauri::{AppHandle, Emitter, Manager};

/// 错过时间在 10 分钟内补发一次，更久不补（避免开机弹一堆）
const GRACE_MINUTES: i64 = 10;

/// 一条待发送的提醒
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DueItem {
    pub id: String,
    pub card_id: String,
    pub entry_id: String,
    pub source_kind: String,
    pub source_name: Option<String>,
    pub open_target: Option<String>,
    pub title: String,
    pub occurrence_at: String,
    /// 行级投递通道（reminders.delivery），None 表示回落到卡级 / 全局
    pub delivery: Option<String>,
}

/// 通道求值：行上的 delivery 优先，其次来源卡，最后全局默认
pub fn resolve_delivery(row: Option<&str>, card: &str, capsule_ready: bool) -> &'static str {
    match row.unwrap_or(card) {
        "capsule" => "capsule",
        "system" => "system",
        _ if capsule_ready => "capsule",
        _ => "system",
    }
}

/// 最终投递决定：全局关掉胶囊时一律 system；否则按行级 > 卡级 > 全局求值
pub fn decide_delivery(
    row: Option<&str>,
    card: &str,
    capsule_enabled: bool,
    capsule_ready: bool,
) -> &'static str {
    if !capsule_enabled {
        return "system";
    }
    resolve_delivery(row, card, capsule_ready)
}

/// 找出本轮应触发的条目；已在事件表里的触发点不会被重复返回
pub fn collect_due(store: &ReminderStore, now: DateTime<Local>) -> Result<Vec<DueItem>, String> {
    let mut due = Vec::new();
    for record in store.active()? {
        if let Some(item) = due_from_plan(store, &record, now)? {
            due.push(item);
        }
    }
    due.extend(due_from_snooze(store, now)?);
    Ok(due)
}

fn due_from_plan(
    store: &ReminderStore,
    record: &ReminderRecord,
    now: DateTime<Local>,
) -> Result<Option<DueItem>, String> {
    let item = record.to_item();
    let Some(occurrence) = due_at(&item, now, GRACE_MINUTES) else {
        return Ok(None);
    };
    let occurrence_at = occurrence.to_rfc3339();
    match store.occurrence_action(&record.id, &occurrence_at)? {
        // 已发过、已完成、已跳过、或已稍后，都不再处理
        Some(_) => Ok(None),
        None => {
            if !store.mark_fired(&record.id, &occurrence_at)? {
                return Ok(None);
            }
            Ok(Some(DueItem {
                id: record.id.clone(),
                delivery: record.delivery.clone(),
                card_id: record.producer_card_id.clone(),
                entry_id: record.source_entry_id.clone(),
                source_kind: record.source_kind.clone(),
                source_name: record.source_name.clone(),
                open_target: record.open_target.clone(),
                title: record.title.clone(),
                occurrence_at,
            }))
        }
    }
}

fn due_from_snooze(store: &ReminderStore, now: DateTime<Local>) -> Result<Vec<DueItem>, String> {
    let from = (now - Duration::minutes(GRACE_MINUTES)).to_rfc3339();
    let to = now.to_rfc3339();
    let mut out = Vec::new();
    for (id, note) in store.due_snoozes(&from, &to)? {
        if !store.mark_fired(&id, &note)? {
            continue;
        }
        if let Some(record) = store.active()?.into_iter().find(|row| row.id == id) {
            out.push(DueItem {
                id: record.id,
                card_id: record.producer_card_id,
                entry_id: record.source_entry_id,
                source_kind: record.source_kind,
                source_name: record.source_name,
                open_target: record.open_target,
                title: record.title,
                occurrence_at: note,
                delivery: record.delivery.clone(),
            });
        }
    }
    Ok(out)
}

/// 启动 30 秒扫描循环 + 外部/即时事件立即唤醒通道
pub fn start(app: AppHandle, wakeup: std::sync::Arc<tokio::sync::Notify>) {
    tauri::async_runtime::spawn(async move {
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(30));
        loop {
            tokio::select! {
                _ = ticker.tick() => {}
                _ = wakeup.notified() => {}
            }
            let Some(state) = app.try_state::<crate::commands::AppState>() else {
                continue;
            };
            let now = Local::now();
            let due = {
                let Ok(store) = state.reminders.lock() else {
                    continue;
                };
                match collect_due(&store, now) {
                    Ok(items) => items,
                    Err(err) => {
                        eprintln!("[reminder] 调度查询失败: {err}");
                        continue;
                    }
                }
            };
            if due.is_empty() {
                // 没有本轮新到点的提醒时，检查是否有「已触发未处理」的历史提醒（典型：重启前已 fired 的提醒）。
                // 这种提醒不会再进入 due，但 CapsuleApp 会把它们列为待处理；需要主动把胶囊窗口补显出来。
                restore_pending_capsule(&app, state.inner());
                continue;
            }

            // 每轮只读一次卡片与设置，供通道求值使用
            let cards = crate::commands::load_cards_from_paths(&state.paths).unwrap_or_default();
            let settings =
                crate::commands::load_settings_from_paths(&state.paths).unwrap_or_default();
            let global_default = settings
                .reminders
                .default_delivery
                .clone()
                .unwrap_or_else(|| "auto".to_string());
            let quiet = settings
                .reminders
                .quiet_hours
                .as_ref()
                .is_some_and(|hours| hours.enabled && in_quiet_hours(hours, now));
            let fullscreen = crate::win32::fullscreen::is_fullscreen_foreground();
            // 设置页可以整体关掉胶囊；关掉后所有提醒走系统通知
            let capsule_enabled = settings.reminders.capsule_enabled.unwrap_or(true);
            let capsule_ready = capsule_enabled
                && !fullscreen
                && !quiet
                && (app.get_webview_window("capsule").is_some()
                    || crate::commands::ensure_capsule_window(&app).is_ok());

            for item in due {
                let card_delivery = cards
                    .as_array()
                    .and_then(|list| list.iter().find(|card| card["id"] == item.card_id.as_str()))
                    .and_then(|card| card["pluginConfig"]["reminderDelivery"].as_str())
                    .map(str::to_string)
                    .unwrap_or_else(|| global_default.clone());
                // 行级 delivery 优先，其次来源卡，最后全局默认；全局关掉胶囊时一律降级系统通知
                let delivery = decide_delivery(
                    item.delivery.as_deref(),
                    &card_delivery,
                    capsule_enabled,
                    capsule_ready,
                );

                let _ = app.emit(
                    "reminder:due",
                    serde_json::json!({
                        "id": item.id,
                        "cardId": item.card_id,
                        "entryId": item.entry_id,
                        "sourceKind": item.source_kind,
                        "sourceName": item.source_name,
                        "openTarget": item.open_target,
                        "title": item.title,
                        "occurrenceAt": item.occurrence_at,
                        "delivery": delivery,
                    }),
                );

                if delivery == "system" {
                    // 勿扰时段连系统通知也不弹，事件照发（前端不展示，库里保留未读）
                    if !quiet {
                        let _ = crate::reminders::notify::send_toast(
                            &app,
                            &item.title,
                            "点开查看这条提醒",
                        );
                    }
                } else if capsule_ready {
                    // 先由后端显示窗口，避免「窗口刚创建、前端还没挂上监听」时事件丢失
                    let _ = crate::commands::show_capsule(&app, 220.0, 44.0);
                }
                // 只走胶囊但胶囊此刻不可用（全屏/勿扰）：不弹系统通知，记成未读等恢复
            }
        }
    });
}

/// 无新到点提醒时，是否应把胶囊窗口显示出来以承接之前已触发但未处理的提醒
fn should_restore_pending_capsule(
    pending: bool,
    capsule_enabled: bool,
    quiet: bool,
    fullscreen: bool,
    capsule_visible: bool,
) -> bool {
    pending && capsule_enabled && !quiet && !fullscreen && !capsule_visible
}

/// 恢复已触发未处理的提醒胶囊（应用重启 / 胶囊窗口曾被销毁 / 全屏或勿扰结束后）
fn restore_pending_capsule(app: &AppHandle, state: &crate::commands::AppState) {
    let pending = match state.reminders.lock() {
        Ok(store) => store.has_unhandled_fired().unwrap_or(false),
        Err(_) => false,
    };
    if !pending {
        return;
    }
    let settings = crate::commands::load_settings_from_paths(&state.paths).unwrap_or_default();
    let capsule_enabled = settings.reminders.capsule_enabled.unwrap_or(true);
    let quiet = settings
        .reminders
        .quiet_hours
        .as_ref()
        .is_some_and(|hours| hours.enabled && in_quiet_hours(hours, Local::now()));
    let fullscreen = crate::win32::fullscreen::is_fullscreen_foreground();
    let capsule_visible = app
        .get_webview_window("capsule")
        .is_some_and(|window| window.is_visible().unwrap_or(false));
    if should_restore_pending_capsule(pending, capsule_enabled, quiet, fullscreen, capsule_visible)
        && crate::commands::show_capsule(app, 220.0, 44.0).is_ok()
    {
        // 新窗口挂载后 CapsuleApp 会自行 refresh；已存在的隐藏窗口需要广播刷新待处理列表
        let _ = app.emit("state:reminders-updated", ());
    }
}

/// 当前时刻是否落在勿扰时段（支持跨零点，HH:MM 字符串比较）
fn in_quiet_hours(hours: &crate::commands::QuietHours, now: DateTime<Local>) -> bool {
    let current = now.format("%H:%M").to_string();
    if hours.start <= hours.end {
        current >= hours.start && current <= hours.end
    } else {
        current >= hours.start || current <= hours.end
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reminders::store::{ReminderAct, ReminderPut};
    use chrono::TimeZone;

    fn put_once(entry: &str, fire_at: &str) -> ReminderPut {
        ReminderPut {
            producer_card_id: "card-todo".into(),
            producer_plugin_id: None,
            source_entry_id: entry.into(),
            source_kind: None,
            source_name: None,
            open_target: None,
            title: "站会".into(),
            body: None,
            kind: "once".into(),
            fire_at: Some(fire_at.into()),
            recurrence: None,
            payload: None,
            delivery: None,
        }
    }

    fn at(hour: u32, minute: u32) -> DateTime<Local> {
        Local
            .with_ymd_and_hms(2026, 12, 10, hour, minute, 0)
            .unwrap()
    }

    /// 把本地时间渲染成带偏移的 RFC3339。
    /// 测试里**不能**写死 `+08:00`：CI 跑在 UTC 上，写死就会和 `at()` 造出的本地时间对不上，
    /// 触发窗口判断整体偏移，表现为"只在 CI 挂"。
    fn iso(local: DateTime<Local>) -> String {
        local.to_rfc3339()
    }

    #[test]
    fn fires_once_within_grace_window() {
        let mut store = ReminderStore::open_in_memory().unwrap();
        store.upsert(put_once("t1", &iso(at(9, 0)))).unwrap();
        let first = collect_due(&store, at(9, 2)).unwrap();
        assert_eq!(first.len(), 1);
        let second = collect_due(&store, at(9, 3)).unwrap();
        assert!(second.is_empty(), "同一触发点只发一次");
    }

    #[test]
    fn done_occurrence_is_skipped() {
        let mut store = ReminderStore::open_in_memory().unwrap();
        let fire_at = at(9, 0);
        let id = store.upsert(put_once("t1", &iso(fire_at))).unwrap().id;
        store
            .act(ReminderAct {
                id,
                occurrence_at: iso(fire_at),
                action: "done".into(),
                note: None,
            })
            .unwrap();
        assert!(collect_due(&store, at(9, 2)).unwrap().is_empty());
    }

    #[test]
    fn delivery_priority_prefers_row_then_card_then_global() {
        assert_eq!(resolve_delivery(Some("system"), "capsule", true), "system");
        assert_eq!(
            resolve_delivery(Some("capsule"), "system", false),
            "capsule"
        );
        assert_eq!(resolve_delivery(None, "capsule", false), "capsule");
        assert_eq!(resolve_delivery(None, "auto", true), "capsule");
        assert_eq!(resolve_delivery(None, "auto", false), "system");
    }

    #[test]
    fn capsule_disabled_forces_system_even_if_row_wants_capsule() {
        assert_eq!(
            decide_delivery(Some("capsule"), "capsule", false, true),
            "system"
        );
        assert_eq!(decide_delivery(None, "auto", false, true), "system");
        // 开关开着时行级优先
        assert_eq!(
            decide_delivery(Some("system"), "capsule", true, true),
            "system"
        );
        assert_eq!(
            decide_delivery(Some("capsule"), "system", true, true),
            "capsule"
        );
    }

    #[test]
    fn snooze_in_other_timezone_is_found() {
        let mut store = ReminderStore::open_in_memory().unwrap();
        let id = store
            .upsert(put_once("t1", "2026-12-10T09:00:00+08:00"))
            .unwrap()
            .id;
        // 前端写入的是 UTC 形式（...Z），后端查询区间是本地 +08:00，必须仍能查到
        store
            .act(ReminderAct {
                id: id.clone(),
                occurrence_at: "2026-12-10T01:00:00Z".into(),
                action: "snooze".into(),
                note: Some("2026-12-10T02:20:00Z".into()),
            })
            .unwrap();
        let from = "2026-12-10T10:10:00+08:00";
        let to = "2026-12-10T10:30:00+08:00";
        let due = store.due_snoozes(from, to).unwrap();
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].0, id);
        assert_eq!(due[0].1, "2026-12-10T02:20:00Z");
        // 区间之外查不到
        assert!(store
            .due_snoozes("2026-12-10T09:00:00+08:00", "2026-12-10T09:30:00+08:00")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn quiet_hours_supports_cross_midnight() {
        let hours = crate::commands::QuietHours {
            enabled: true,
            start: "22:00".into(),
            end: "07:00".into(),
        };
        assert!(in_quiet_hours(&hours, at(23, 30)));
        assert!(in_quiet_hours(&hours, at(6, 30)));
        assert!(!in_quiet_hours(&hours, at(12, 0)));
    }

    #[test]
    fn pending_capsule_restore_respects_guards() {
        assert!(should_restore_pending_capsule(
            true, true, false, false, false
        ));
        assert!(!should_restore_pending_capsule(
            false, true, false, false, false
        ));
        assert!(!should_restore_pending_capsule(
            true, false, false, false, false
        ));
        assert!(!should_restore_pending_capsule(
            true, true, true, false, false
        ));
        assert!(!should_restore_pending_capsule(
            true, true, false, true, false
        ));
        assert!(!should_restore_pending_capsule(
            true, true, false, false, true
        ));
    }
}
