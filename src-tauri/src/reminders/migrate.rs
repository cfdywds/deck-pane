// 旧数据迁移：把 cards.json 里 pluginConfig.todos 的提醒字段一次性搬进 reminders 表
//
// 幂等：同一 (card, entry) 已存在就跳过，因此可以每次启动都调用。
// 迁移后前端不再写旧字段；旧字段原样保留，便于回退。
use super::store::{ReminderPut, ReminderStore};

/// 返回本次实际迁移的条数
pub fn migrate_legacy_reminders(
    store: &mut ReminderStore,
    cards: &serde_json::Value,
) -> Result<usize, String> {
    let Some(list) = cards.as_array() else {
        return Ok(0);
    };
    let mut migrated = 0;
    for card in list {
        let Some(card_id) = card["id"].as_str() else {
            continue;
        };
        let Some(todos) = card["pluginConfig"]["todos"].as_array() else {
            continue;
        };
        for todo in todos {
            let kind = todo["kind"].as_str().unwrap_or("once");
            let remind_at = todo["remindAt"].as_str().map(str::to_string);
            let recurrence = todo["recurrence"]
                .as_object()
                .cloned()
                .map(serde_json::Value::Object);
            if remind_at.is_none() && recurrence.is_none() {
                continue;
            }
            let Some(entry_id) = todo["id"].as_str() else {
                continue;
            };
            if entry_id.is_empty() {
                continue;
            }
            let already = store
                .query(Default::default())?
                .iter()
                .any(|row| row.producer_card_id == card_id && row.producer_entry_id == entry_id);
            if already {
                continue;
            }
            store.upsert(ReminderPut {
                producer_card_id: card_id.to_string(),
                producer_plugin_id: None,
                source_entry_id: entry_id.to_string(),
                title: todo["text"].as_str().unwrap_or("待办提醒").to_string(),
                body: None,
                kind: kind.to_string(),
                fire_at: remind_at,
                recurrence,
                payload: Some(serde_json::json!({
                    "onAct": "mark-done",
                    "reveal": { "cardId": card_id, "entryId": entry_id }
                })),
                delivery: None,
            })?;
            migrated += 1;
        }
    }
    Ok(migrated)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cards() -> serde_json::Value {
        serde_json::json!([{
            "id": "card-todo",
            "pluginConfig": { "todos": [
                { "id": "t1", "text": "打卡", "kind": "recurring",
                  "recurrence": { "mode": "cron", "cron": "0 9 * * *", "time": "09:00", "human": "每天 09:00" } },
                { "id": "t2", "text": "没提醒的待办", "done": false },
                { "id": "t3", "text": "交材料", "remindAt": "2026-12-10T09:00:00+08:00" }
            ] }
        }])
    }

    #[test]
    fn migrates_only_timed_entries_and_is_idempotent() {
        let mut store = ReminderStore::open_in_memory().unwrap();
        assert_eq!(
            migrate_legacy_reminders(&mut store, &cards()).unwrap(),
            2,
            "只迁移带提醒的两条"
        );
        assert_eq!(
            migrate_legacy_reminders(&mut store, &cards()).unwrap(),
            0,
            "重复调用不应重复插入"
        );
        assert_eq!(store.query(Default::default()).unwrap().len(), 2);
    }

    #[test]
    fn keeps_recurring_shape() {
        let mut store = ReminderStore::open_in_memory().unwrap();
        migrate_legacy_reminders(&mut store, &cards()).unwrap();
        let rows = store.query(Default::default()).unwrap();
        let recurring = rows.iter().find(|row| row.kind == "recurring").unwrap();
        assert_eq!(
            recurring.recurrence.as_ref().unwrap()["mode"],
            serde_json::json!("cron")
        );
        assert!(recurring.next_fire_at.is_some());
    }
}
