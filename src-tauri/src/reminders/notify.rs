// 通知通道：从卡片数据派生提醒计划，并发送系统 Toast（失败降级为应用内事件）
use super::model::{Recurrence, ReminderItem};
use serde_json::Value;
use tauri_plugin_notification::NotificationExt;

/// 从 cards.json 派生提醒计划（只取带时间且未完成的一次性条目 + 所有周期条目）
pub fn items_from_cards(cards: &Value) -> Vec<ReminderItem> {
    let mut items = Vec::new();
    let Some(list) = cards.as_array() else {
        return items;
    };
    for card in list {
        let card_id = card["id"].as_str().unwrap_or_default().to_string();
        let Some(todos) = card["pluginConfig"]["todos"].as_array() else {
            continue;
        };
        for todo in todos {
            let kind = todo["kind"].as_str().unwrap_or("once").to_string();
            let done = todo["done"].as_bool().unwrap_or(false);
            if kind == "once" && done {
                continue;
            }
            let remind_at = todo["remindAt"].as_str().map(str::to_string);
            let recurrence: Option<Recurrence> = todo["recurrence"]
                .as_object()
                .and_then(|obj| serde_json::from_value(Value::Object(obj.clone())).ok());
            if remind_at.is_none() && recurrence.is_none() {
                continue;
            }
            items.push(ReminderItem {
                card_id: card_id.clone(),
                entry_id: todo["id"].as_str().unwrap_or_default().to_string(),
                title: todo["text"].as_str().unwrap_or("待办提醒").to_string(),
                kind,
                remind_at,
                recurrence,
                last_done_date: todo["lastDoneDate"].as_str().map(str::to_string),
                snoozed_until: todo["snoozedUntil"].as_str().map(str::to_string),
            });
        }
    }
    items
}

/// 发系统 Toast；任何失败都返回 false，由调用方降级为应用内提示
pub fn send_toast(app: &tauri::AppHandle, title: &str, body: &str) -> bool {
    match app.notification().builder().title(title).body(body).show() {
        Ok(()) => true,
        Err(err) => {
            eprintln!("[reminder] 系统通知发送失败，降级为应用内提示: {err}");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // 注意：这里的 ISO 时区字面量只用于反序列化解析，不参与时刻比较，
    // 因此与时区无关；涉及「现在」的比较一律用 Local 基准构造（见 scheduler 模块）。
    #[test]
    fn extracts_only_entries_with_time() {
        let cards = serde_json::json!([{
            "id": "card-todo",
            "kind": "plugin",
            "pluginTypeId": "todo-list",
            "pluginConfig": { "todos": [
                { "id": "t1", "text": "打卡", "kind": "recurring",
                  "recurrence": { "mode": "cron", "cron": "0 9 * * *", "time": "09:00" } },
                { "id": "t2", "text": "无时间待办", "done": false },
                { "id": "t3", "text": "明天交材料", "kind": "once",
                  "remindAt": "2026-12-04T09:00:00+08:00" }
            ] }
        }]);
        let items = items_from_cards(&cards);
        assert_eq!(items.len(), 2);
        assert!(items.iter().any(|i| i.entry_id == "t1"));
        assert!(items.iter().any(|i| i.entry_id == "t3"));
    }

    #[test]
    fn skips_done_once_entries() {
        let cards = serde_json::json!([{
            "id": "c", "kind": "plugin", "pluginTypeId": "todo-list",
            "pluginConfig": { "todos": [
                { "id": "t", "text": "x", "done": true, "kind": "once",
                  "remindAt": "2026-12-04T09:00:00+08:00" }
            ] }
        }]);
        assert!(items_from_cards(&cards).is_empty());
    }
}
