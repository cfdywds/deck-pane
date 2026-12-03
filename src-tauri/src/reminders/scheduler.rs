// 提醒调度器：30 秒扫描内存计划表，同一触发分钟内去重，10 分钟宽限内补发
use super::model::{due_at, ReminderItem};
use chrono::{DateTime, Local};
use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

/// 补发宽限：错过时间在 10 分钟内补发一次，更久不补（避免开机弹一堆）
const GRACE_MINUTES: i64 = 10;

static PLAN: OnceLock<Mutex<Vec<ReminderItem>>> = OnceLock::new();
static FIRED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn plan() -> &'static Mutex<Vec<ReminderItem>> {
    PLAN.get_or_init(|| Mutex::new(Vec::new()))
}

fn fired_set() -> &'static Mutex<HashSet<String>> {
    FIRED.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 由 cards.json 派生计划表（save_cards 与启动时调用）
pub fn rebuild(items: Vec<ReminderItem>) {
    if let Ok(mut guard) = plan().lock() {
        *guard = items;
    }
}

/// 去重键：条目 + 触发分钟
fn dedupe_key(item: &ReminderItem, fire_at: DateTime<Local>) -> String {
    format!("{}@{}", item.entry_id, fire_at.format("%Y%m%d%H%M"))
}

/// 找出本次应触发的条目（同一次触发只返回一次）
pub fn collect_due(
    items: &[ReminderItem],
    now: DateTime<Local>,
    fired: &mut HashSet<String>,
) -> Vec<ReminderItem> {
    let today = now.format("%Y-%m-%d").to_string();
    let mut due = Vec::new();
    for item in items {
        // 周期条目在「今天已完成」后当天不再提醒
        if item.kind == "recurring" && item.last_done_date.as_deref() == Some(today.as_str()) {
            continue;
        }
        let Some(fire_at) = due_at(item, now, GRACE_MINUTES) else {
            continue;
        };
        let key = dedupe_key(item, fire_at);
        if fired.insert(key) {
            due.push(item.clone());
        }
    }
    due
}

/// 启动 30 秒扫描循环
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(30));
        loop {
            ticker.tick().await;
            let items = plan().lock().map(|g| g.clone()).unwrap_or_default();
            let now = Local::now();
            let due = match fired_set().lock() {
                Ok(mut fired) => collect_due(&items, now, &mut fired),
                Err(_) => continue,
            };
            for item in due {
                // 应用内提示始终发一份（桌面卡脉冲 / 抽屉滑出），Toast 只是额外通道
                let _ = app.emit(
                    "reminder:due",
                    serde_json::json!({
                        "cardId": item.card_id,
                        "entryId": item.entry_id,
                        "title": item.title,
                        "firedAt": now.to_rfc3339(),
                    }),
                );
                let _ = crate::reminders::notify::send_toast(&app, &item.title, "点开查看这条提醒");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Local, TimeZone};

    fn at(hh: u32, mm: u32) -> DateTime<Local> {
        Local.with_ymd_and_hms(2026, 12, 3, hh, mm, 0).unwrap()
    }

    #[test]
    fn fires_once_per_minute() {
        let item = ReminderItem::recurring("打卡", "0 9 * * *");
        let mut fired = HashSet::new();
        assert_eq!(
            collect_due(std::slice::from_ref(&item), at(9, 0), &mut fired).len(),
            1
        );
        assert_eq!(
            collect_due(std::slice::from_ref(&item), at(9, 0), &mut fired).len(),
            0
        );
    }

    #[test]
    fn catches_up_within_grace_window_only() {
        let item = ReminderItem {
            kind: "once".into(),
            remind_at: Some("2026-12-03T08:55:00+08:00".into()),
            recurrence: None,
            ..ReminderItem::recurring("x", "0 9 * * *")
        };
        let mut fired = HashSet::new();
        assert_eq!(
            collect_due(std::slice::from_ref(&item), at(9, 2), &mut fired).len(),
            1,
            "10 分钟内补发"
        );
        let mut fired2 = HashSet::new();
        assert_eq!(
            collect_due(std::slice::from_ref(&item), at(9, 20), &mut fired2).len(),
            0,
            "超出宽限不补"
        );
    }

    #[test]
    fn overdue_single_reminder_is_dropped_after_firing() {
        let item = ReminderItem {
            kind: "once".into(),
            remind_at: Some("2026-12-03T08:00:00+08:00".into()),
            recurrence: None,
            ..ReminderItem::recurring("x", "0 9 * * *")
        };
        let mut fired = HashSet::new();
        assert_eq!(collect_due(&[item], at(8, 50), &mut fired).len(), 0);
    }
}
