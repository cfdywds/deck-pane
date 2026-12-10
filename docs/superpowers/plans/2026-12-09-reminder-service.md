# 提醒服务与胶囊 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把提醒做成独立服务（SQLite 存储 + 命令契约 + 胶囊窗口），并完成待办卡的排序 / 四态 / 卡级设置 / 日历四项改造，一次性交付。

**Architecture:** 新增 `reminders/store.rs` 作为唯一事实源（`deck-pane.db` 的 `reminders` + `reminder_events` 两张表），`commands.rs` 暴露 `reminder_*` 命令并广播 `state:reminders-updated`；调度器改为每 30 秒查表、用事件去重、按 `delivery` 决定走胶囊还是系统通知；胶囊是新的 `capsule` 顶层窗口（`capsule.html`），前端复用主题令牌。待办卡与提醒卡共享同一套四态组件与排序函数。

**Tech Stack:** Rust + Tauri 2 + rusqlite 0.32（bundled）+ chrono + cron；React 19 + TypeScript + Tailwind 4 + Vite 多页；测试用 `cargo test` 与 `vitest`。

## Global Constraints

- 数据库：`deck-pane.db`（`storage/paths.rs` 的 `DB_FILE_NAME`），连接参数固定 `journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=5000`。
- 提醒数据唯一事实源是 `reminders` 表；禁止再把提醒字段写进 `cards.json` 的 `pluginConfig.todos`（旧字段只读、不写）。
- 颜色/圆角/阴影只用 `--td-*` 主题令牌，禁止硬编码；胶囊与其它卡片一样吃 `settings.cardOpacity`，不设不透明度下限。
- 官方卡一律原生 React 组件，禁止 `iframe`；禁止在 `tauri.conf.json` 预建常驻窗口；禁止 `backdrop-blur-xl/2xl`（胶囊用 `blur(14px)`）。
- 卡片内弹层/浮层必须带 `data-hit-region="modal"`；抽屉内打开弹层要触发 `onModalOpenChange`。
- 每个任务结束时跑该任务列出的测试；全部任务结束后跑六道门禁（见 Task 10）。
- 提交信息用中文 Conventional Commits，只暂存本任务涉及的文件。

---

### Task 1: 提醒存储层（表 + CRUD + 单测）

**Files:**
- Modify: `src-tauri/src/reminders/mod.rs`
- Create: `src-tauri/src/reminders/store.rs`
- Test: `src-tauri/src/reminders/store.rs`（同文件 `#[cfg(test)]`，与 `model.rs` 一致）

**Interfaces:**
- Consumes: `crate::reminders::model::{Recurrence, next_fire_at}`（已存在）
- Produces:
  - `ReminderStore::open(&Path) -> Result<Self, String>`
  - `ReminderStore::upsert(ReminderPut) -> Result<UpsertOutcome, String>`，`UpsertOutcome { id: String, next_fire_at: Option<String> }`
  - `ReminderStore::query(ReminderQuery) -> Result<Vec<ReminderView>, String>`
  - `ReminderStore::act(ReminderAct) -> Result<ReminderView, String>`
  - `ReminderStore::archive_by_source(&str, Option<&str>) -> Result<usize, String>`
  - `ReminderStore::delete(&str) -> Result<(), String>`
  - `ReminderStore::active(&) -> Result<Vec<ReminderRecord>, String>`
  - `ReminderStore::mark_fired(&str, &str) -> Result<bool, String>`（`false` = 已发过）
  - `ReminderStore::occurrence_action(&str, &str) -> Result<Option<String>, String>`

- [ ] **Step 1: 写失败测试（表结构、幂等、事件唯一、归档、上限）**

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use crate::reminders::store::{ReminderAct, ReminderPut, ReminderQuery, ReminderStore};

    fn store() -> ReminderStore {
        ReminderStore::open_in_memory().expect("内存库应可用")
    }

    fn put(entry: &str, title: &str) -> ReminderPut {
        ReminderPut {
            producer_card_id: "card-todo".into(),
            producer_plugin_id: None,
            source_entry_id: entry.into(),
            title: title.into(),
            body: None,
            kind: "once".into(),
            fire_at: Some("2026-12-10T09:00:00+08:00".into()),
            recurrence: None,
            payload: None,
            delivery: None,
        }
    }

    #[test]
    fn upsert_is_idempotent_by_source() {
        let s = store();
        let a = s.upsert(put("t1", "站会")).unwrap();
        let b = s.upsert(put("t1", "站会（改名）")).unwrap();
        assert_eq!(a.id, b.id, "同一来源应复用同一 id");
        assert_eq!(s.query(ReminderQuery::default()).unwrap().len(), 1);
        assert_eq!(s.query(ReminderQuery::default()).unwrap()[0].title, "站会（改名）");
    }

    #[test]
    fn fired_event_is_unique_per_occurrence() {
        let s = store();
        let r = s.upsert(put("t1", "站会")).unwrap();
        assert!(s.mark_fired(&r.id, "2026-12-10T09:00:00+08:00").unwrap());
        assert!(!s.mark_fired(&r.id, "2026-12-10T09:00:00+08:00").unwrap(), "第二次应返回 false");
    }

    #[test]
    fn archive_by_source_hides_rows_from_default_query() {
        let s = store();
        let r = s.upsert(put("t1", "站会")).unwrap();
        assert_eq!(s.archive_by_source("card-todo", None).unwrap(), 1);
        assert!(s.query(ReminderQuery::default()).unwrap().is_empty());
        let with_archived = s.query(ReminderQuery { include_archived: Some(true), ..Default::default() }).unwrap();
        assert_eq!(with_archived.len(), 1);
        assert_eq!(with_archived[0].id, r.id);
    }

    #[test]
    fn rejects_title_longer_than_200_chars() {
        let s = store();
        let mut payload = put("t1", &"长".repeat(201));
        payload.title = "长".repeat(201);
        assert!(s.upsert(payload).is_err());
    }
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders::store`
Expected: FAIL —— `unresolved import crate::reminders::store`

- [ ] **Step 3: 实现 store.rs**

```rust
// 提醒服务存储：reminders（规则）+ reminder_events（事件流水）两张表
use super::model::{next_fire_at, Recurrence, ReminderItem};
use chrono::Local;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;

const MAX_TITLE: usize = 200;
const MAX_PAYLOAD: usize = 4096;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderPut {
    pub producer_card_id: String,
    pub producer_plugin_id: Option<String>,
    pub source_entry_id: String,
    pub title: String,
    pub body: Option<String>,
    pub kind: String,
    pub fire_at: Option<String>,
    pub recurrence: Option<serde_json::Value>,
    pub payload: Option<serde_json::Value>,
    pub delivery: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderQuery {
    pub from: Option<String>,
    pub to: Option<String>,
    pub producer_card_id: Option<String>,
    pub include_archived: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderAct {
    pub id: String,
    pub occurrence_at: String,
    pub action: String,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OccurrenceView {
    pub at: String,
    pub state: String,
    pub snooze_until: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReminderView {
    pub id: String,
    pub producer_card_id: String,
    pub producer_entry_id: String,
    pub title: String,
    pub body: Option<String>,
    pub kind: String,
    pub fire_at: Option<String>,
    #[serde(rename = "recurrence")]
    pub recurrence: Option<serde_json::Value>,
    pub state: String,
    pub delivery: Option<String>,
    pub next_fire_at: Option<String>,
    pub occurrences: Vec<OccurrenceView>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpsertOutcome {
    pub id: String,
    pub next_fire_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderRecord {
    pub id: String,
    pub producer_card_id: String,
    pub source_entry_id: String,
    pub title: String,
    pub kind: String,
    pub fire_at: Option<String>,
    pub recurrence: Option<String>,
    pub state: String,
    pub snoozed_until: Option<String>,
}

pub struct ReminderStore { conn: Connection }

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS reminders (
  id                 TEXT PRIMARY KEY,
  producer_card_id   TEXT NOT NULL,
  producer_plugin_id TEXT,
  source_entry_id    TEXT NOT NULL,
  title              TEXT NOT NULL,
  body               TEXT,
  kind               TEXT NOT NULL CHECK (kind IN ('once','recurring')),
  fire_at            TEXT,
  recurrence         TEXT,
  state              TEXT NOT NULL DEFAULT 'active',
  paused_at          TEXT,
  archived_at        TEXT,
  payload            TEXT,
  delivery           TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  UNIQUE (producer_card_id, source_entry_id)
);
CREATE INDEX IF NOT EXISTS idx_reminders_state_fire ON reminders(state, fire_at);
CREATE TABLE IF NOT EXISTS reminder_events (
  id            TEXT PRIMARY KEY,
  reminder_id   TEXT NOT NULL,
  occurrence_at TEXT NOT NULL,
  action        TEXT NOT NULL CHECK (action IN ('fired','done','skip','snooze')),
  at            TEXT NOT NULL,
  note          TEXT,
  UNIQUE (reminder_id, occurrence_at, action)
);
CREATE INDEX IF NOT EXISTS idx_reminder_events_occ ON reminder_events(reminder_id, occurrence_at);
";

impl ReminderStore {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        let conn = Connection::open(db_path).map_err(|e| e.to_string())?;
        Self::init(conn)
    }

    /// 单测用：内存库
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Self, String> {
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;")
            .map_err(|e| e.to_string())?;
        conn.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
        Ok(Self { conn })
    }

    pub fn upsert(&mut self, put: ReminderPut) -> Result<UpsertOutcome, String> {
        if put.title.trim().is_empty() || put.title.chars().count() > MAX_TITLE {
            return Err(format!("标题长度必须在 1~{MAX_TITLE} 字符之间"));
        }
        let payload_text = put.payload.as_ref().map(|v| v.to_string());
        if payload_text.as_ref().map_or(false, |s| s.len() > MAX_PAYLOAD) {
            return Err("payload 超过 4KB 上限".to_string());
        }
        let now = Local::now().to_rfc3339();
        let recurrence_text = put.recurrence.as_ref().map(|v| v.to_string());
        let existing: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM reminders WHERE producer_card_id = ?1 AND source_entry_id = ?2",
                params![put.producer_card_id, put.source_entry_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let id = existing.clone().unwrap_or_else(|| format!("rem-{}", uuid_like()));
        self.conn
            .execute(
                "INSERT INTO reminders (id, producer_card_id, producer_plugin_id, source_entry_id, title, body, kind, fire_at, recurrence, state, payload, delivery, created_at, updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'active',?10,?11,?12,?12)
                 ON CONFLICT(producer_card_id, source_entry_id) DO UPDATE SET
                   title = excluded.title, body = excluded.body, kind = excluded.kind,
                   fire_at = excluded.fire_at, recurrence = excluded.recurrence,
                   payload = excluded.payload, delivery = excluded.delivery,
                   updated_at = excluded.updated_at",
                params![
                    id, put.producer_card_id, put.producer_plugin_id, put.source_entry_id,
                    put.title, put.body, put.kind, put.fire_at, recurrence_text,
                    payload_text, put.delivery, now
                ],
            )
            .map_err(|e| e.to_string())?;

        let item = self.record_as_item(&id)?;
        Ok(UpsertOutcome { id, next_fire_at: next_fire_at(&item, Local::now()).map(|d| d.to_rfc3339()) })
    }

    pub fn active(&self) -> Result<Vec<ReminderRecord>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, producer_card_id, source_entry_id, title, kind, fire_at, recurrence, state FROM reminders WHERE state = 'active'")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(ReminderRecord {
                    id: row.get(0)?,
                    producer_card_id: row.get(1)?,
                    source_entry_id: row.get(2)?,
                    title: row.get(3)?,
                    kind: row.get(4)?,
                    fire_at: row.get(5)?,
                    recurrence: row.get(6)?,
                    state: row.get(7)?,
                    snoozed_until: None,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn mark_fired(&self, id: &str, occurrence_at: &str) -> Result<bool, String> {
        let now = Local::now().to_rfc3339();
        let affected = self
            .conn
            .execute(
                "INSERT OR IGNORE INTO reminder_events (id, reminder_id, occurrence_at, action, at)
                 VALUES (?1, ?2, ?3, 'fired', ?4)",
                params![format!("ev-{}-{}", id, occurrence_at), id, occurrence_at, now],
            )
            .map_err(|e| e.to_string())?;
        Ok(affected > 0)
    }

    pub fn occurrence_action(&self, id: &str, occurrence_at: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT action FROM reminder_events WHERE reminder_id = ?1 AND occurrence_at = ?2 ORDER BY at DESC LIMIT 1",
                params![id, occurrence_at],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn archive_by_source(&mut self, card_id: &str, entry_id: Option<&str>) -> Result<usize, String> {
        let now = Local::now().to_rfc3339();
        match entry_id {
            Some(entry) => Ok(self
                .conn
                .execute(
                    "DELETE FROM reminder_events WHERE reminder_id IN (SELECT id FROM reminders WHERE producer_card_id = ?1 AND source_entry_id = ?2)",
                    params![card_id, entry],
                )
                .and_then(|_| {
                    self.conn.execute(
                        "DELETE FROM reminders WHERE producer_card_id = ?1 AND source_entry_id = ?2",
                        params![card_id, entry],
                    )
                })
                .map_err(|e| e.to_string())?),
            None => Ok(self
                .conn
                .execute(
                    "UPDATE reminders SET state = 'archived', archived_at = ?2, updated_at = ?2 WHERE producer_card_id = ?1 AND state != 'archived'",
                    params![card_id, now],
                )
                .map_err(|e| e.to_string())?),
        }
    }

    pub fn delete(&mut self, id: &str) -> Result<(), String> {
        self.conn.execute("DELETE FROM reminder_events WHERE reminder_id = ?1", params![id]).map_err(|e| e.to_string())?;
        self.conn.execute("DELETE FROM reminders WHERE id = ?1", params![id]).map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn query(&self, q: ReminderQuery) -> Result<Vec<ReminderView>, String> {
        let mut sql = String::from(
            "SELECT id, producer_card_id, source_entry_id, title, body, kind, fire_at, recurrence, state, delivery
             FROM reminders WHERE state != 'archived'",
        );
        let mut args: Vec<String> = Vec::new();
        if let Some(card) = q.producer_card_id.clone() {
            sql.push_str(" AND producer_card_id = ?");
            args.push(card);
        }
        if q.include_archived.unwrap_or(false) {
            sql = sql.replace("state != 'archived'", "state IN ('active','paused','archived')");
        }
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut views = stmt
            .query_map(rusqlite::params_from_iter(args.iter()), |row| {
                let recurrence_text: Option<String> = row.get(7)?;
                Ok(ReminderView {
                    id: row.get(0)?,
                    producer_card_id: row.get(1)?,
                    producer_entry_id: row.get(2)?,
                    title: row.get(3)?,
                    body: row.get(4)?,
                    kind: row.get(5)?,
                    fire_at: row.get(6)?,
                    recurrence: recurrence_text.and_then(|s| serde_json::from_str(&s).ok()),
                    state: row.get(8)?,
                    delivery: row.get(9)?,
                    next_fire_at: None,
                    occurrences: Vec::new(),
                    error: None,
                })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        for view in &mut views {
            let item = self.record_as_item(&view.id)?;
            view.next_fire_at = next_fire_at(&item, Local::now()).map(|d| d.to_rfc3339());
            view.occurrences = self.occurrences(&view.id, q.from.as_deref(), q.to.as_deref())?;
        }
        Ok(views)
    }

    pub fn act(&mut self, act: ReminderAct) -> Result<ReminderView, String> {
        let now = Local::now().to_rfc3339();
        match act.action.as_str() {
            "done" | "skip" | "snooze" => {
                self.conn
                    .execute(
                        "INSERT INTO reminder_events (id, reminder_id, occurrence_at, action, at, note)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                         ON CONFLICT(reminder_id, occurrence_at, action) DO UPDATE SET at = excluded.at, note = excluded.note",
                        params![
                            format!("ev-{}-{}-{}", act.id, act.occurrence_at, act.action),
                            act.id, act.occurrence_at, act.action, now, act.note
                        ],
                    )
                    .map_err(|e| e.to_string())?;
            }
            "pause" | "resume" => {
                let state = if act.action == "pause" { "paused" } else { "active" };
                self.conn
                    .execute(
                        "UPDATE reminders SET state = ?1, paused_at = ?2, updated_at = ?2 WHERE id = ?3",
                        params![state, if state == "paused" { Some(now) } else { None }, act.id],
                    )
                    .map_err(|e| e.to_string())?;
            }
            other => return Err(format!("未知动作: {other}")),
        }
        let mut views = self.query(ReminderQuery::default())?;
        views
            .into_iter()
            .find(|v| v.id == act.id)
            .ok_or_else(|| "提醒不存在".to_string())
    }

    fn occurrences(&self, id: &str, from: Option<&str>, to: Option<&str>) -> Result<Vec<OccurrenceView>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT occurrence_at, action, note FROM reminder_events WHERE reminder_id = ?1 AND occurrence_at >= ?2 AND occurrence_at <= ?3")
            .map_err(|e| e.to_string())?;
        let from = from.unwrap_or("0000-00-00T00:00:00+00:00");
        let to = to.unwrap_or("9999-12-31T23:59:59+00:00");
        let rows = stmt
            .query_map(params![id, from, to], |row| {
                let action: String = row.get(1)?;
                Ok(OccurrenceView {
                    at: row.get(0)?,
                    state: match action.as_str() {
                        "done" => "done".into(),
                        "skip" => "skipped".into(),
                        "snooze" => "snoozed".into(),
                        _ => "fired".into(),
                    },
                    snooze_until: row.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    fn record_as_item(&self, id: &str) -> Result<ReminderItem, String> {
        let (kind, fire_at, recurrence_text): (String, Option<String>, Option<String>) = self
            .conn
            .query_row(
                "SELECT kind, fire_at, recurrence FROM reminders WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|e| e.to_string())?;
        Ok(ReminderItem {
            card_id: String::new(),
            entry_id: id.to_string(),
            title: String::new(),
            kind,
            remind_at: fire_at,
            recurrence: recurrence_text.and_then(|s| serde_json::from_str::<Recurrence>(&s).ok()),
            last_done_date: None,
            snoozed_until: None,
        })
    }
}

/// 简易 id 生成：时间戳 + 纳秒，避免引入 uuid 依赖
fn uuid_like() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{nanos:x}")
}
```

- [ ] **Step 4: 在 `reminders/mod.rs` 注册模块并导出**

```rust
pub mod store;
pub use store::{ReminderAct, ReminderPut, ReminderQuery, ReminderStore, ReminderView, UpsertOutcome};
```

- [ ] **Step 5: 跑测试**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders::store`
Expected: 4 passed

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/reminders/mod.rs src-tauri/src/reminders/store.rs
git commit -m "feat(reminders): 新增提醒存储层与事件流水表"
```

---

### Task 2: 命令与事件广播

**Files:**
- Modify: `src-tauri/src/commands.rs`（新增命令 + `AppState.reminders` 字段）
- Modify: `src-tauri/src/lib.rs`（`AppState::new` 传入 store + `invoke_handler!` 注册）
- Test: `src-tauri/src/reminders/store.rs`（补一条「act 写事件后 query 能读到状态」）
- Modify: `src/shared/ipc.ts`（前端封装）

**Interfaces:**
- Consumes: Task 1 的 `ReminderStore::{open, upsert, query, act, delete, archive_by_source}`
- Produces: 命令 `reminder_put` / `reminder_patch` / `reminder_query` / `reminder_act` / `reminder_delete` / `reminder_delete_by_source`；事件 `state:reminders-updated`、`reminder:acted`；前端 `reminderPut`、`reminderPatch`、`reminderQuery`、`reminderAct`、`reminderDelete`、`reminderArchiveBySource`、`listenRemindersUpdated`、`listenReminderActed`

- [ ] **Step 1: 补一条 store 测试（act 闭环）**

```rust
#[test]
fn done_action_is_visible_in_query() {
    let mut s = store();
    let r = s.upsert(put("t1", "站会")).unwrap();
    s.act(ReminderAct { id: r.id.clone(), occurrence_at: "2026-12-10T09:00:00+08:00".into(), action: "done".into(), note: None }).unwrap();
    let view = &s.query(ReminderQuery::default()).unwrap()[0];
    assert_eq!(view.occurrences[0].state, "done");
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders::store::tests::done_action_is_visible_in_query`
Expected: FAIL —— `act` 未实现或 occurrences 为空

- [ ] **Step 3: 在 `commands.rs` 增加命令**

```rust
先在 `store.rs` 补 `patch` 与它的入参（日历拖拽只改 `fireAt`）：

```rust
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderPatch {
    pub title: Option<String>,
    pub body: Option<String>,
    pub fire_at: Option<String>,
    pub recurrence: Option<serde_json::Value>,
    pub payload: Option<serde_json::Value>,
    pub delivery: Option<String>,
}

impl ReminderStore {
    pub fn patch(&mut self, id: &str, patch: ReminderPatch) -> Result<ReminderView, String> {
        let now = Local::now().to_rfc3339();
        if let Some(title) = patch.title.as_deref() {
            if title.trim().is_empty() || title.chars().count() > MAX_TITLE {
                return Err(format!("标题长度必须在 1~{MAX_TITLE} 字符之间"));
            }
        }
        self.conn
            .execute(
                "UPDATE reminders SET
                   title = COALESCE(?2, title),
                   body = COALESCE(?3, body),
                   fire_at = COALESCE(?4, fire_at),
                   recurrence = COALESCE(?5, recurrence),
                   payload = COALESCE(?6, payload),
                   delivery = COALESCE(?7, delivery),
                   updated_at = ?8
                 WHERE id = ?1",
                params![
                    id,
                    patch.title,
                    patch.body,
                    patch.fire_at,
                    patch.recurrence.map(|v| v.to_string()),
                    patch.payload.map(|v| v.to_string()),
                    patch.delivery,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
        self.query(ReminderQuery::default())?
            .into_iter()
            .find(|v| v.id == id)
            .ok_or_else(|| "提醒不存在".to_string())
    }
}
```
/// 提交或更新一条提醒（幂等键：producer_card_id + entryId）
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
    Ok(outcome)
}

/// 查询提醒（胶囊与日历共用）
#[tauri::command]
pub fn reminder_query(
    state: State<'_, AppState>,
    query: crate::reminders::ReminderQuery,
) -> Result<Vec<crate::reminders::ReminderView>, String> {
    let store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
    store.query(query)
}

/// 完成 / 跳过 / 稍后 / 暂停 / 恢复
#[tauri::command]
pub fn reminder_act(
    app: AppHandle,
    state: State<'_, AppState>,
    act: crate::reminders::ReminderAct,
) -> Result<crate::reminders::ReminderView, String> {
    let view = {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        store.act(act.clone())?
    };
    let _ = app.emit("state:reminders-updated", ());
    let _ = app.emit("reminder:acted", serde_json::json!({
        "id": view.id,
        "producerCardId": view.producer_card_id,
        "producerEntryId": view.producer_entry_id,
        "occurrenceAt": act.occurrence_at,
        "action": act.action,
        "payload": view.recurrence,
    }));
    Ok(view)
}

/// 局部修改（日历拖拽改期用）
#[tauri::command]
pub async fn reminder_patch(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    patch: crate::reminders::store::ReminderPatch,
) -> Result<crate::reminders::ReminderView, String> {
    let view = {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
        store.patch(&id, patch)?
    };
    let _ = app.emit("state:reminders-updated", ());
    Ok(view)
}

/// 删除单条提醒（物理删）
#[tauri::command]
pub fn reminder_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效")?;
    store.delete(&id)?;
    let _ = app.emit("state:reminders-updated", ());
    Ok(())
}

/// 按来源清理：带 entryId 物理删该条，不带则整卡归档
#[tauri::command]
pub fn reminder_delete_by_source(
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
```

- [ ] **Step 4: 接入 `AppState` 与启动**

`commands.rs` 的 `AppState` 增加字段与构造参数：

```rust
pub reminders: Mutex<crate::reminders::ReminderStore>,
```

`pub fn new(...)` 增加 `reminders: crate::reminders::ReminderStore` 参数，并在结构体初始化里写 `reminders: Mutex::new(reminders),`。

`lib.rs` 启动处：

```rust
let reminders = crate::reminders::ReminderStore::open(&paths.db_file)?;
```

在 `invoke_handler![...]` 里追加：

```rust
commands::reminder_put,
commands::reminder_query,
commands::reminder_act,
commands::reminder_patch,
commands::reminder_delete,
commands::reminder_delete_by_source,
```

- [ ] **Step 5: 前端 ipc 封装**

`src/shared/ipc.ts`：

```ts
export interface ReminderView {
  id: string;
  producerCardId: string;
  producerEntryId: string;
  title: string;
  body?: string;
  kind: "once" | "recurring";
  fireAt?: string;
  recurrence?: Recurrence;
  state: "active" | "paused" | "archived";
  delivery?: "auto" | "capsule" | "system";
  nextFireAt: string | null;
  occurrences: Array<{ at: string; state: "pending" | "fired" | "done" | "skipped" | "snoozed"; snoozeUntil?: string }>;
  error?: string;
}

export function reminderPut(payload: {
  producerCardId: string; entryId: string; title: string; body?: string;
  kind: "once" | "recurring"; fireAt?: string; recurrence?: Recurrence;
  payload?: Record<string, unknown>; delivery?: "auto" | "capsule" | "system";
}): Promise<{ id: string; nextFireAt: string | null }> {
  return invoke("reminder_put", { producerCardId: payload.producerCardId, producerPluginId: null, sourceEntryId: payload.entryId, title: payload.title, body: payload.body ?? null, kind: payload.kind, fireAt: payload.fireAt ?? null, recurrence: payload.recurrence ?? null, payload: payload.payload ?? null, delivery: payload.delivery ?? null });
}

export function reminderQuery(query: { from?: string; to?: string; producerCardId?: string; includeArchived?: boolean }): Promise<ReminderView[]> {
  return invoke("reminder_query", { query });
}

export function reminderAct(args: { id: string; occurrenceAt: string; action: "done" | "skip" | "snooze" | "pause" | "resume"; note?: string }): Promise<ReminderView> {
  return invoke("reminder_act", { act: args });
}

export function reminderPatch(id: string, patch: { title?: string; body?: string; fireAt?: string; recurrence?: Recurrence; payload?: Record<string, unknown>; delivery?: ''auto'' | ''capsule'' | ''system'' }): Promise<ReminderView> {
  return invoke(''reminder_patch'', { id, patch });
}

export function listenRemindersUpdated(handler: () => void) {
  return listenEvent("state:reminders-updated", () => handler());
}

export function listenReminderActed(handler: (payload: { id: string; producerCardId: string; producerEntryId: string; occurrenceAt: string; action: string }) => void) {
  return listenEvent("reminder:acted", handler);
}
```

- [ ] **Step 6: 跑测试 + tsc**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders` → 全部 passed
Run: `npx tsc --noEmit` → 0 error

- [ ] **Step 7: 提交**

```bash
git add src-tauri/src/commands.rs src-tauri/src/lib.rs src-tauri/src/reminders/store.rs src/shared/ipc.ts
git commit -m "feat(reminders): 暴露命令与事件广播"
```

---

### Task 3: 旧数据迁移

**Files:**
- Create: `src-tauri/src/reminders/migrate.rs`
- Modify: `src-tauri/src/reminders/mod.rs`
- Modify: `src-tauri/src/lib.rs`（启动时调用一次）
- Test: `src-tauri/src/reminders/migrate.rs`

**Interfaces:**
- Consumes: `ReminderStore::upsert`、`storage::atomic_json::atomic_write_with_snapshots`
- Produces: `migrate_legacy_reminders(store: &mut ReminderStore, cards: &serde_json::Value, config_dir: &Path) -> Result<usize, String>`

- [ ] **Step 1: 写失败测试**

```rust
#[test]
fn migrates_recurring_and_timed_todos_and_is_idempotent() {
    let mut store = ReminderStore::open_in_memory().unwrap();
    let cards = serde_json::json!([{
        "id": "card-todo",
        "pluginConfig": { "todos": [
            { "id": "t1", "text": "打卡", "kind": "recurring",
              "recurrence": { "mode": "cron", "cron": "0 9 * * *", "time": "09:00", "human": "每天 09:00" } },
            { "id": "t2", "text": "没提醒的待办", "done": false },
            { "id": "t3", "text": "交材料", "remindAt": "2026-12-10T09:00:00+08:00" }
        ] }
    }]);
    let tmp = std::env::temp_dir().join("td-migrate-test");
    let first = migrate_legacy_reminders(&mut store, &cards, &tmp).unwrap();
    assert_eq!(first, 2, "只迁移有提醒的两条");
    let second = migrate_legacy_reminders(&mut store, &cards, &tmp).unwrap();
    assert_eq!(second, 0, "幂等：同一来源不会重复插入");
    assert_eq!(store.query(Default::default()).unwrap().len(), 2);
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders::migrate`
Expected: FAIL —— 模块不存在

- [ ] **Step 3: 实现 migrate.rs**

```rust
// 把旧 cards.json 里的提醒字段一次性搬进 reminders 表；重复调用不会重复插入
use super::store::{ReminderPut, ReminderStore};
use std::path::Path;

pub fn migrate_legacy_reminders(
    store: &mut ReminderStore,
    cards: &serde_json::Value,
    _config_dir: &Path,
) -> Result<usize, String> {
    let mut migrated = 0;
    let Some(list) = cards.as_array() else { return Ok(0) };
    for card in list {
        let card_id = card["id"].as_str().unwrap_or_default().to_string();
        let Some(todos) = card["pluginConfig"]["todos"].as_array() else { continue };
        for todo in todos {
            let kind = todo["kind"].as_str().unwrap_or("once");
            let remind_at = todo["remindAt"].as_str();
            let recurrence = todo["recurrence"].as_object().cloned().map(serde_json::Value::Object);
            if !todo["done"].as_bool().is_some_and(|d| d) && remind_at.is_none() && recurrence.is_none() {
                continue;
            }
            if remind_at.is_none() && recurrence.is_none() {
                continue;
            }
            let entry_id = todo["id"].as_str().unwrap_or_default().to_string();
            if entry_id.is_empty() {
                continue;
            }
            let already = store
                .query(Default::default())?
                .iter()
                .any(|v| v.producer_card_id == card_id && v.producer_entry_id == entry_id);
            if already {
                continue;
            }
            store.upsert(ReminderPut {
                producer_card_id: card_id.clone(),
                producer_plugin_id: None,
                source_entry_id: entry_id,
                title: todo["text"].as_str().unwrap_or("待办提醒").to_string(),
                body: None,
                kind: kind.to_string(),
                fire_at: remind_at.map(str::to_string),
                recurrence,
                payload: Some(serde_json::json!({ "onAct": "mark-done", "reveal": { "cardId": card_id, "entryId": todo["id"] } })),
                delivery: None,
            })?;
            migrated += 1;
        }
    }
    Ok(migrated)
}
```

- [ ] **Step 4: 启动时调用并记录标记**

`lib.rs` 在 `AppState` 构建后、启动调度器前：

```rust
{
    let cards = load_cards_from_paths(&state.paths)?;
    let mut settings = load_settings_from_paths(&state.paths).unwrap_or_default();
    if settings.reminders.migrated_at.is_none() {
        let mut store = state.reminders.lock().map_err(|_| "提醒存储锁失效".to_string())?;
        let count = crate::reminders::migrate::migrate_legacy_reminders(&mut store, &serde_json::to_value(&cards).unwrap_or_default(), &state.paths.config_dir)?;
        if count > 0 {
            settings.reminders.migrated_at = Some(chrono::Local::now().to_rfc3339());
            save_settings_to_paths(&state.paths, &settings)?;
        }
    }
}
```

`DockSettingsData` 增加：

```rust
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReminderSettings {
    pub migrated_at: Option<String>,
    pub default_delivery: Option<String>,
    pub quiet_hours: Option<QuietHours>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuietHours { pub enabled: bool, pub start: String, pub end: String }
```

并在 `DockSettingsData` 里加 `#[serde(default)] pub reminders: ReminderSettings,`。

- [ ] **Step 5: 跑测试**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders::migrate`
Expected: 1 passed

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/reminders/migrate.rs src-tauri/src/reminders/mod.rs src-tauri/src/lib.rs src-tauri/src/commands.rs
git commit -m "feat(reminders): 旧待办提醒数据一次性迁移"
```

---

### Task 4: 调度器改为表驱动 + 通道求值

**Files:**
- Modify: `src-tauri/src/reminders/scheduler.rs`
- Modify: `src-tauri/src/reminders/notify.rs`（`items_from_cards` 标记为迁移期兜底）
- Create: `src-tauri/src/win32/fullscreen.rs`（`is_fullscreen_foreground()`）
- Test: `src-tauri/src/reminders/scheduler.rs`

**Interfaces:**
- Consumes: `ReminderStore::{active, mark_fired, occurrence_action}`、`model::due_at`
- Produces: `resolve_delivery(card_delivery: Option<&str>, global_default: &str, capsule_ready: bool) -> &'static str`；`collect_due(records, now, store) -> Vec<Due>>`

- [ ] **Step 1: 写失败测试**

```rust
#[test]
fn paused_and_done_occurrences_are_skipped() {
    let mut store = ReminderStore::open_in_memory().unwrap();
    let r = store.upsert(put_once("2026-12-10T09:00:00+08:00")).unwrap();
    store.act(ReminderAct { id: r.id.clone(), occurrence_at: "2026-12-10T09:00:00+08:00".into(), action: "done".into(), note: None }).unwrap();
    let now = chrono::Local.with_ymd_and_hms(2026, 12, 10, 9, 2, 0).unwrap();
    assert!(collect_due(&store, now).unwrap().is_empty(), "已完成的 occurrence 不应再触发");
}

#[test]
fn delivery_priority_prefers_row_then_card_then_global() {
    assert_eq!(resolve_delivery(Some("system"), "capsule", true), "system");
    assert_eq!(resolve_delivery(None, "capsule", true), "capsule");
    assert_eq!(resolve_delivery(None, "auto", true), "capsule");
    assert_eq!(resolve_delivery(None, "auto", false), "system");
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders::scheduler`
Expected: FAIL —— `collect_due(&store, now)` 签名不存在

- [ ] **Step 3: 重写 scheduler.rs**

```rust
// 提醒调度器：每 30 秒查表，事件去重，按通道决定胶囊或系统通知
use super::model::due_at;
use super::store::{ReminderRecord, ReminderStore};
use chrono::{DateTime, Local};
use tauri::{AppHandle, Emitter, Manager};

const GRACE_MINUTES: i64 = 10;

pub struct Due {
    pub id: String,
    pub card_id: String,
    pub entry_id: String,
    pub title: String,
    pub occurrence_at: String,
}

pub fn resolve_delivery(row: Option<&str>, card: &str, capsule_ready: bool) -> &'static str {
    let chosen = row.unwrap_or(card);
    match chosen {
        "capsule" => "capsule",
        "system" => "system",
        _ => if capsule_ready { "capsule" } else { "system" },
    }
}

pub fn collect_due(store: &ReminderStore, now: DateTime<Local>) -> Result<Vec<Due>, String> {
    let mut due = Vec::new();
    for record in store.active()? {
        let item = record.to_item();
        let Some(occurrence) = due_at(&item, now, GRACE_MINUTES) else { continue };
        let occ_text = occurrence.to_rfc3339();
        match store.occurrence_action(&record.id, &occ_text)? {
            Some(action) if action != "fired" => continue,
            Some(_) => continue,
            None => {}
        }
        if !store.mark_fired(&record.id, &occ_text)? {
            continue;
        }
        due.push(Due {
            id: record.id.clone(),
            card_id: record.producer_card_id.clone(),
            entry_id: record.source_entry_id.clone(),
            title: record.title.clone(),
            occurrence_at: occ_text,
        });
    }
    Ok(due)
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(30));
        loop {
            ticker.tick().await;
            let Some(state) = app.try_state::<crate::commands::AppState>() else { continue };
            let due = {
                let Ok(store) = state.reminders.lock() else { continue };
                collect_due(&store, Local::now()).unwrap_or_default()
            };
            for item in due {
                // Task 5 有了 ensure_capsule_window 之后，把这行替换成
                // let capsule_ready = app.get_webview_window("capsule").is_some()
                //     || crate::commands::ensure_capsule_window(&app).is_ok();
                let capsule_ready = app.get_webview_window("capsule").is_some();
                let delivery = resolve_delivery(None, "auto", capsule_ready);
                let _ = app.emit("reminder:due", serde_json::json!({
                    "id": item.id, "title": item.title,
                    "occurrenceAt": item.occurrence_at, "delivery": delivery,
                }));
                if delivery == "system" {
                    let _ = crate::reminders::notify::send_toast(&app, &item.title, "点开查看这条提醒");
                }
            }
        }
    });
}
```

`ReminderRecord` 增加：

```rust
impl ReminderRecord {
    pub fn to_item(&self) -> super::model::ReminderItem {
        super::model::ReminderItem {
            card_id: self.producer_card_id.clone(),
            entry_id: self.source_entry_id.clone(),
            title: self.title.clone(),
            kind: self.kind.clone(),
            remind_at: self.fire_at.clone(),
            recurrence: self.recurrence.as_deref().and_then(|s| serde_json::from_str(s).ok()),
            last_done_date: None,
            snoozed_until: self.snoozed_until.clone(),
        }
    }
}
```

- [ ] **Step 4: 全屏检测**

`src-tauri/src/win32/fullscreen.rs`：

```rust
// 前台窗口是否处于全屏（含 D3D 全屏与演示模式），用于胶囊降级
use windows::Win32::UI::Shell::{SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN};

pub fn is_fullscreen_foreground() -> bool {
    unsafe {
        match SHQueryUserNotificationState() {
            Ok(state) => state == QUNS_BUSY || state == QUNS_RUNNING_D3D_FULL_SCREEN || state == QUNS_PRESENTATION_MODE,
            Err(_) => false,
        }
    }
}
```

`win32/mod.rs` 注册 `pub mod fullscreen;`；`resolve_delivery` 调用处若 `is_fullscreen_foreground()` 则强制 `system`。

- [ ] **Step 5: 跑测试**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders`
Expected: 全部 passed（含原有 108 项）

- [ ] **Step 6: 提交**

```bash
git add src-tauri/src/reminders/scheduler.rs src-tauri/src/reminders/notify.rs src-tauri/src/reminders/store.rs src-tauri/src/win32/fullscreen.rs src-tauri/src/win32/mod.rs
git commit -m "feat(reminders): 调度器改为表驱动并支持通道降级"
```

---

### Task 5: 胶囊窗口骨架

**Files:**
- Create: `capsule.html`
- Create: `src/windows/capsuleMain.tsx`
- Create: `src/windows/CapsuleApp.tsx`（本任务只渲染占位与主题）
- Modify: `vite.config.ts`（第四入口）
- Modify: `src-tauri/capabilities/default.json`（`capsule` 窗口 + `core:window:allow-set-size`）
- Modify: `src-tauri/src/commands.rs`（`ensure_capsule_window` / `show_capsule` / `hide_capsule`）
- Create: `src-tauri/src/win32/capsule.rs`（`mark_no_activate`，防夺焦）
- Modify: `src-tauri/src/win32/mod.rs`（注册 `capsule` 模块）
- Test: 手动（窗口能创建、定位、不夺焦）

**Interfaces:**
- Consumes: `window_create_lock()`、`WebviewWindowBuilder`
- Produces: `ensure_capsule_window(&AppHandle) -> Result<WebviewWindow, String>`；`show_capsule(&AppHandle) -> Result<(), String>`；`hide_capsule(&AppHandle) -> Result<(), String>`；命令 `capsule_show` / `capsule_hide` / `capsule_set_expanded(bool)`

- [ ] **Step 1: 加 Vite 入口与 HTML**

`vite.config.ts` 的 `input` 增加 `capsule: resolve(__dirname, "capsule.html")`。

`capsule.html`：

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <title>Deck Pane 提醒胶囊</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/windows/capsuleMain.tsx"></script>
  </body>
</html>
```

`src/windows/capsuleMain.tsx`：

```tsx
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CapsuleApp } from "./CapsuleApp";
import "../index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CapsuleApp />
  </StrictMode>,
);
```

- [ ] **Step 2: 创建窗口命令**

`commands.rs`：

```rust
/// 懒创建提醒胶囊窗口（透明、置顶、不占任务栏、贴主屏顶部居中）
pub fn ensure_capsule_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("capsule") {
        return Ok(existing);
    }
    let _guard = window_create_lock().lock().map_err(|_| "窗口创建锁已损坏".to_string())?;
    if let Some(existing) = app.get_webview_window("capsule") {
        return Ok(existing);
    }
    let width = 380.0;
    let height = 64.0;
    let window = WebviewWindowBuilder::new(app, "capsule", WebviewUrl::App("capsule.html".into()))
        .title("Deck Pane 胶囊")
        .inner_size(width, height)
        .position(0.0, 8.0)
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
        let _ = crate::win32::acrylic::apply_dwm_acrylic(hwnd.0 as isize, false);
        let _ = crate::win32::capsule::mark_no_activate(hwnd.0);
    }
    Ok(window)
}

pub fn show_capsule(app: &AppHandle) -> Result<(), String> {
    let win = ensure_capsule_window(app)?;
    center_capsule(app, &win)?;
    win.show().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn hide_capsule(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("capsule") {
        win.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}
```

`center_capsule` 用主显示器工作区宽度计算 x：

```rust
fn center_capsule(app: &AppHandle, win: &WebviewWindow) -> Result<(), String> {
    let monitor = win.current_monitor().map_err(|e| e.to_string())?.or_else(|| win.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else { return Ok(()) };
    let size = monitor.size();
    let pos = monitor.position();
    let scale = monitor.scale_factor();
    let win_size = win.outer_size().map_err(|e| e.to_string())?;
    let x = pos.x as f64 / scale + (size.width as f64 / scale - win_size.width as f64 / scale) / 2.0;
    let y = pos.y as f64 / scale + 8.0;
    win.set_position(tauri::PhysicalPosition::new((x * scale) as i32, (y * scale) as i32)).map_err(|e| e.to_string())
}
```

`src-tauri/src/win32/capsule.rs`（防夺焦；`win32/mod.rs` 里加 `pub mod capsule;`）：

```rust
// 胶囊窗口禁止激活：show() 时不抢当前应用焦点
#[cfg(windows)]
pub fn mark_no_activate(hwnd: isize) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };
    unsafe {
        let h = HWND(hwnd);
        let style = GetWindowLongPtrW(h, GWL_EXSTYLE);
        SetWindowLongPtrW(h, GWL_EXSTYLE, style | WS_EX_NOACTIVATE.0 as isize | WS_EX_TOOLWINDOW.0 as isize) != 0
    }
}
```

窗口可用后，把 Task 4 里 `collect_due` 之后的降级判断换成带创建能力的版本：

```rust
let capsule_ready = app.get_webview_window("capsule").is_some()
    || crate::commands::ensure_capsule_window(&app).is_ok();
```
- [ ] **Step 3: 窗口能力白名单**

`src-tauri/capabilities/default.json`：

```json
"windows": ["desktop", "drawer", "settings", "capsule"],
"permissions": ["core:default", "core:event:default", "core:window:default", "core:window:allow-set-size", "core:window:allow-set-focus", "core:window:allow-inner-position", "core:window:allow-is-visible", "notification:default"]
```

- [ ] **Step 4: 占位 CapsuleApp**

```tsx
// 胶囊窗口：事件驱动显示，先渲染占位以验证窗口与主题
import { useEffect } from "react";
import { applyThemeTokens } from "../shared/themeEngine";
import { loadSettings } from "../shared/ipc";

export function CapsuleApp() {
  useEffect(() => {
    void loadSettings().then((settings) => {
      applyThemeTokens(document, {}, "", { alpha: settings.cardOpacity });
    });
  }, []);
  return <div className="h-screen w-screen flex items-center justify-center text-xs">胶囊占位</div>;
}
```

- [ ] **Step 5: 手动验证**

Run: `npm run tauri dev`，在设置里触发一次 `capsule_show`（或临时把调度器 tick 调到 5 秒并造一条 1 分钟后的提醒）
Expected: 屏幕顶部居中冒出 380×64 的透明胶囊，不抢焦点，任务栏无图标

- [ ] **Step 6: 提交**

```bash
git add capsule.html vite.config.ts src/windows/capsuleMain.tsx src/windows/CapsuleApp.tsx src-tauri/capabilities/default.json src-tauri/src/commands.rs src-tauri/src/win32/capsule.rs
git commit -m "feat(capsule): 新增胶囊窗口骨架与懒创建"
```

---

### Task 6: 胶囊 UI（折叠 / 展开 / 降级）

**Files:**
- Modify: `src/windows/CapsuleApp.tsx`
- Create: `src/components/CapsuleCard.tsx`
- Modify: `src/shared/ipc.ts`（`ReminderDuePayload` 增加 `delivery`；`listenReminderDue` 已有）
- Test: `src/__tests__/capsuleState.test.ts`

**Interfaces:**
- Consumes: `reminderQuery`、`reminderAct`、`applyThemeTokens`、`listenReminderDue`、`listenRemindersUpdated`
- Produces: `capsuleReducer(state, action)`（纯函数，可单测）；`CapsuleCard({ items, expanded, onExpand, onCollapse, onAct, onOpenSource })`

- [ ] **Step 1: 写失败测试（状态机）**

```ts
import { describe, expect, it } from "vitest";
import { capsuleReducer, initialCapsuleState } from "../components/CapsuleCard";

describe("capsuleReducer", () => {
  it("到点展开、15 秒后收起", () => {
    let s = capsuleReducer(initialCapsuleState, { type: "due", id: "r1" });
    expect(s.expanded).toBe(true);
    s = capsuleReducer(s, { type: "collapse" });
    expect(s.expanded).toBe(false);
    expect(s.unread).toBe(1);
  });
  it("处理完自动隐藏", () => {
    let s = capsuleReducer(initialCapsuleState, { type: "due", id: "r1" });
    s = capsuleReducer(s, { type: "resolved", id: "r1" });
    expect(s.unread).toBe(0);
    expect(s.visible).toBe(false);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run src/__tests__/capsuleState.test.ts`
Expected: FAIL —— 模块不存在

- [ ] **Step 3: 实现 CapsuleCard（含 reducer）**

```tsx
// 胶囊 UI：折叠 220×44、展开 380 宽、未读清零后消隐
import { useEffect, useReducer, useRef } from "react";
import type { ReminderView } from "../shared/ipc";

export interface CapsuleState {
  expanded: boolean;
  visible: boolean;
  unread: number;
  activeId: string | null;
}
export const initialCapsuleState: CapsuleState = { expanded: false, visible: false, unread: 0, activeId: null };

export type CapsuleAction =
  | { type: "due"; id: string }
  | { type: "collapse" }
  | { type: "expand" }
  | { type: "resolved"; id: string }
  | { type: "sync"; unread: number };

export function capsuleReducer(state: CapsuleState, action: CapsuleAction): CapsuleState {
  switch (action.type) {
    case "due":
      return { ...state, visible: true, expanded: true, unread: state.unread + 1, activeId: action.id };
    case "collapse":
      return { ...state, expanded: false };
    case "expand":
      return { ...state, expanded: true, visible: true };
    case "resolved": {
      const unread = Math.max(0, state.unread - 1);
      return { ...state, unread, visible: unread > 0, expanded: unread > 0 ? state.expanded : false };
    }
    case "sync":
      return { ...state, unread: action.unread, visible: action.unread > 0 };
    default:
      return state;
  }
}
```

组件本体按预览 `docs/design/previews/reminder-capsule-preview.html` 的 A/B 两态还原：同一 DOM，`expanded` 切换宽度与列表；折叠态显示最近一条 + 角标；展开态列表每行四个动作；底部「稍后 10 分钟 / 全部完成」。

- [ ] **Step 4: 接线到窗口**

```tsx
useEffect(() => {
  const unlisten = listenReminderDue(() => { void refresh(); });
  const unlistenUpdated = listenRemindersUpdated(() => { void refresh(); });
  return () => { void unlisten.then((fn) => fn()); void unlistenUpdated.then((fn) => fn()); };
}, []);
```

`refresh()` 调 `reminderQuery({ from: nowIso, to: next24hIso })`，把未处理条数 dispatch 成 `sync`；点击动作调 `reminderAct` 后 dispatch `resolved`。

窗口尺寸：`expanded ? 380×(56+rows*44) : 220×44`，用 `getCurrentWindow().setSize(new LogicalSize(w, h))` 并重新居中。

- [ ] **Step 5: 跑测试 + tsc**

Run: `npx vitest run src/__tests__/capsuleState.test.ts` → passed
Run: `npx tsc --noEmit` → 0 error

- [ ] **Step 6: 提交**

```bash
git add src/windows/CapsuleApp.tsx src/components/CapsuleCard.tsx src/shared/ipc.ts src/__tests__/capsuleState.test.ts
git commit -m "feat(capsule): 折叠展开与未读状态机"
```

---

### Task 7: 提醒卡改造（默认隐藏 + 管理面板）

**Files:**
- Modify: `plugins/builtin.todo/manifest.json`（标题/描述/configSchema）
- Modify: `src/components/BuiltinPluginCards.tsx`（`ReminderBoardNativeCard` 重写为管理面板）
- Modify: `src/shared/cardTemplates.ts` 或画廊创建路径（提醒卡默认 `hidden: true`）
- Modify: `src/components/CardGalleryModal.tsx`（隐藏卡显示「已添加（隐藏中）」+「显示到桌面」）
- Test: `src/__tests__/reminderBoard.test.tsx`（更新既有用例）

**Interfaces:**
- Consumes: `reminderQuery`、`reminderAct`、`reminderDelete`
- Produces: 管理面板组件 `ReminderManagerPanel`；画廊入口行为

- [ ] **Step 1: 更新测试断言（标题、来源标记、暂停行）**

```tsx
it("管理面板展示来源与状态", async () => {
  render(<BuiltinPluginCard card={reminderCard} plugin={todoPlugin} ... />);
  expect(await screen.findByText("提醒 · 管理")).toBeInTheDocument();
  expect(screen.getByText("待办清单")).toBeInTheDocument();
  expect(screen.getByText("已暂停")).toBeInTheDocument();
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run src/__tests__/reminderBoard.test.tsx`
Expected: FAIL —— 仍是旧的「已过期 / 今天」分组

- [ ] **Step 3: 重写 ReminderBoardNativeCard**

按 `docs/design/previews/todo-card-preview.html` 的 D 区还原：标题「提醒 · 管理」+ 齿轮 + 分组筛选（全部 / 待处理 / 已暂停）+ 列表（来源标记、标题、下次触发、状态）+ 底部「打开胶囊预览 / 新建提醒」。数据全部来自 `reminderQuery`，写操作全部走 `reminderAct`。

- [ ] **Step 4: 默认隐藏**

创建卡片路径（`useCardWorkspace.ts` 的 `handleCreateCard`）里，若 `pluginTypeId === "reminder-board"` 则落 `hidden: true`。画廊里该卡片显示「已添加（隐藏中）」，按钮文案改「显示到桌面」，点击把 `hidden` 置 false。

- [ ] **Step 5: 跑测试 + tsc**

Run: `npx vitest run src/__tests__/reminderBoard.test.tsx` → passed
Run: `npx tsc --noEmit` → 0 error

- [ ] **Step 6: 提交**

```bash
git add plugins/builtin.todo/manifest.json src/components/BuiltinPluginCards.tsx src/components/CardGalleryModal.tsx src/shared/useCardWorkspace.ts src/__tests__/reminderBoard.test.tsx
git commit -m "feat(reminder-card): 改为提醒管理面板并默认隐藏"
```

---

### Task 8: 待办卡四态 + 排序 + 卡级设置

**Files:**
- Create: `src/components/ReminderActions.tsx`
- Create: `src/shared/todoSort.ts`
- Modify: `src/shared/reminderTypes.ts`（`completedAt`）
- Modify: `src/components/BuiltinPluginCards.tsx`（`TodoListNativeCard`）
- Modify: `plugins/builtin.todo/manifest.json`（`todo-list.configSchema` 五项）
- Test: `src/__tests__/todoSort.test.ts`、`src/__tests__/reminderActions.test.tsx`

**Interfaces:**
- Consumes: `reminderAct`、`reminderPut`
- Produces: `sortTodos(todos: TodoEntry[]): { active: TodoEntry[]; done: TodoEntry[] }`；`ReminderActions({ variant, disabled, handlers })`

- [ ] **Step 1: 写排序测试**

```ts
it("未完成按提醒时间升序，无提醒按插入序在后", () => {
  const { active } = sortTodos([
    { id: "a", text: "无时间", priority: "medium", done: false },
    { id: "b", text: "明天", priority: "medium", done: false, remindAt: "2026-12-10T09:00:00+08:00" },
    { id: "c", text: "今天", priority: "medium", done: false, remindAt: "2026-12-09T15:00:00+08:00" },
  ]);
  expect(active.map((t) => t.id)).toEqual(["c", "b", "a"]);
});

it("已完成按 completedAt 倒序", () => {
  const { done } = sortTodos([
    { id: "a", text: "早", priority: "medium", done: true, completedAt: "2026-12-08T10:00:00+08:00" },
    { id: "b", text: "晚", priority: "medium", done: true, completedAt: "2026-12-09T10:00:00+08:00" },
  ]);
  expect(done.map((t) => t.id)).toEqual(["b", "a"]);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run src/__tests__/todoSort.test.ts`
Expected: FAIL —— 模块不存在

- [ ] **Step 3: 实现 todoSort.ts**

```ts
// 待办排序：未完成在前（有提醒按时间升序、无提醒按插入序），已完成按完成时间倒序
import type { TodoEntry } from "./types";

export function sortTodos(todos: TodoEntry[]): { active: TodoEntry[]; done: TodoEntry[] } {
  const active = todos.filter((t) => !t.done && t.kind !== "recurring");
  const done = todos.filter((t) => t.done && t.kind !== "recurring");
  active.sort((a, b) => {
    const at = a.remindAt ? Date.parse(a.remindAt) : Number.POSITIVE_INFINITY;
    const bt = b.remindAt ? Date.parse(b.remindAt) : Number.POSITIVE_INFINITY;
    if (at !== bt) return at - bt;
    return todos.indexOf(a) - todos.indexOf(b);
  });
  done.sort((a, b) => Date.parse(b.completedAt ?? "0") - Date.parse(a.completedAt ?? "0"));
  return { active, done };
}
```

- [ ] **Step 4: 实现 ReminderActions 并改造周期行**

`src/components/ReminderActions.tsx` 导出 `ReminderActions`（行首圆形完成按钮 + 行尾 `⋯` 菜单），按预览 B 区还原。`TodoListNativeCard` 中：

- 一次性行：保留 checkbox，勾选时写 `completedAt` 并调 `reminderAct(done)`。
- 周期行：去掉 checkbox，改 `ReminderActions`；点击完成调 `reminderAct({ action: "done" })`；`⋯` 里「跳过本次」调 `skip`、「暂停此周期」调 `pause`、「编辑规则」打开 `RecurrenceEditor`。
- 列表渲染改为 `const { active, done } = sortTodos(todos)`；默认筛选 `active`（来自 `pluginConfig.defaultFilter`），「全部」时在尾部追加已完成（灰化，无折叠）。

- [ ] **Step 5: manifest 增加五项设置**

```json
"configSchema": {
  "defaultPriority": { "type": "select", "title": "默认优先级", "default": "medium", "options": [{"label":"高","value":"high"},{"label":"中","value":"medium"},{"label":"低","value":"low"}] },
  "defaultTab": { "type": "select", "title": "默认 Tab", "default": "once", "options": [{"label":"待办","value":"once"},{"label":"周期","value":"recurring"},{"label":"日历","value":"calendar"}] },
  "defaultFilter": { "type": "select", "title": "默认筛选", "default": "active", "options": [{"label":"未完成","value":"active"},{"label":"全部","value":"all"}] },
  "defaultReminderLead": { "type": "select", "title": "默认提醒提前量", "default": "none", "options": [{"label":"不提前","value":"none"},{"label":"提前 5 分钟","value":"5"},{"label":"提前 10 分钟","value":"10"},{"label":"提前 30 分钟","value":"30"}] },
  "weekStartsOn": { "type": "select", "title": "周起始日", "default": "monday", "options": [{"label":"周一","value":"monday"},{"label":"周日","value":"sunday"}] },
  "reminderDelivery": { "type": "select", "title": "提醒通道", "default": "auto", "options": [{"label":"自动","value":"auto"},{"label":"胶囊","value":"capsule"},{"label":"系统通知","value":"system"}] }
}
```

- [ ] **Step 6: 跑测试 + tsc**

Run: `npx vitest run src/__tests__/todoSort.test.ts src/__tests__/reminderActions.test.tsx` → passed
Run: `npx tsc --noEmit` → 0 error

- [ ] **Step 7: 提交**

```bash
git add src/components/ReminderActions.tsx src/shared/todoSort.ts src/shared/reminderTypes.ts src/components/BuiltinPluginCards.tsx plugins/builtin.todo/manifest.json src/__tests__/todoSort.test.ts src/__tests__/reminderActions.test.tsx
git commit -m "feat(todo): 四态交互、已完成排序与卡级设置"
```

---

### Task 9: 日历 Tab（月网格 + 拖拽改期）

**Files:**
- Create: `src/components/TodoCalendar.tsx`
- Create: `src/shared/calendarDrag.ts`
- Modify: `src/components/BuiltinPluginCards.tsx`（第三 Tab）
- Test: `src/__tests__/calendarDrag.test.ts`

**Interfaces:**
- Consumes: `reminderQuery({ from, to })`、`reminderPatch`
- Produces: `buildMonthGrid(year, month, weekStartsOn)`、`resolveDropTarget(pointDay, fromDay)`、`applyReschedule(fireAt, targetDay)`

- [ ] **Step 1: 写纯函数测试**

```ts
it("同一天不改期，跨月格子拒绝", () => {
  expect(applyReschedule("2026-12-09T10:00:00+08:00", 9)).toBe("2026-12-09T10:00:00+08:00");
  expect(applyReschedule("2026-12-09T10:00:00+08:00", 15)).toBe("2026-12-15T10:00:00+08:00");
  expect(resolveDropTarget(null)).toBeNull();
  expect(resolveDropTarget({ day: 3, muted: true })).toBeNull();
});

it("月网格周一起始", () => {
  const grid = buildMonthGrid(2026, 11, "monday");
  expect(grid[0]).toEqual({ day: 30, muted: true });
  expect(grid[1]).toEqual({ day: 1, muted: false });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx vitest run src/__tests__/calendarDrag.test.ts`
Expected: FAIL —— 模块不存在

- [ ] **Step 3: 实现 calendarDrag.ts**

```ts
// 日历网格与拖拽落点计算：纯函数，便于单测
export interface DayCell { day: number; muted: boolean }

export function buildMonthGrid(year: number, month: number, weekStartsOn: "monday" | "sunday"): DayCell[] {
  const lead = weekStartsOn === "monday"
    ? (new Date(year, month, 1).getDay() + 6) % 7
    : new Date(year, month, 1).getDay();
  const total = new Date(year, month + 1, 0).getDate();
  const prevTotal = new Date(year, month, 0).getDate();
  const cells: DayCell[] = [];
  for (let i = lead - 1; i >= 0; i--) cells.push({ day: prevTotal - i, muted: true });
  for (let d = 1; d <= total; d++) cells.push({ day: d, muted: false });
  while (cells.length % 7 !== 0) cells.push({ day: cells.length - lead - total + 1, muted: true });
  return cells;
}

export function resolveDropTarget(cell: { day: number; muted: boolean } | null): number | null {
  if (!cell || cell.muted) return null;
  return cell.day;
}

export function applyReschedule(fireAt: string, targetDay: number): string {
  const base = new Date(fireAt);
  const same = base.getDate() === targetDay;
  if (Number.isNaN(base.getTime()) || same) return fireAt;
  base.setDate(targetDay);
  return base.toISOString();
}
```

- [ ] **Step 4: 实现 TodoCalendar 组件**

按 `docs/design/previews/calendar-drag-demo.html`：月网格只放圆点（强调/红/绿三色）、当天明细内嵌在网格下方、条目左侧 `⋮⋮` 手柄起拖（`pointerdown` + `setPointerCapture`，移动超过 4px 进入拖拽）、ghost 跟随、`.day` 高亮、`pointerup` 落点调 `reminderPatch`、5 秒 toast 可撤销、周期条目只读标「预期」。

- [ ] **Step 5: 跑测试 + tsc**

Run: `npx vitest run src/__tests__/calendarDrag.test.ts` → passed
Run: `npx tsc --noEmit` → 0 error

- [ ] **Step 6: 提交**

```bash
git add src/components/TodoCalendar.tsx src/shared/calendarDrag.ts src/components/BuiltinPluginCards.tsx src/__tests__/calendarDrag.test.ts
git commit -m "feat(todo): 新增日历月视图与拖拽改期"
```

---

### Task 10: 文档收尾与六道门禁

**Files:**
- Modify: `docs/ARCHITECTURE.md`（卡片清单加 `reminder-board` 语义、胶囊窗口、`reminders` 表与命令）
- Modify: `docs/EXTENSION-GUIDE.md`（`reminders.read|write` 权限与 `reminder_*` 接口）
- Modify: `docs/handoffs/reminder-todo-fusion.md`（状态收尾）
- Test: 六道门禁

- [ ] **Step 1: 更新 ARCHITECTURE**

在 §4.2 表格补一行 `plugin` (`reminder-board`) → `BuiltinPluginCards.tsx` → `deck-pane.db.reminders` → `state:reminders-updated`；在 §5 加「胶囊是独立顶层窗口，不预建、空闲销毁」与「提醒数据唯一事实源是 `reminders` 表」。

- [ ] **Step 2: 更新 EXTENSION-GUIDE**

补「插件提交提醒」小节：权限 `reminders.read|write`、幂等键 `(producerCardId, entryId)`、`reminder_put/query/act` 调用示例、配额上限。

- [ ] **Step 3: 跑六道门禁**

```powershell
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
npx tsc --noEmit
npx vitest run
npm run tauri build
```

Expected: 六条全部 0 退出；`cargo test` 全 passed；`vitest` 全 passed；build 产出 `src-tauri/target/release/deck-pane.exe`

- [ ] **Step 4: 真机验收清单**

- 造一条 2 分钟后的提醒 → 胶囊在顶部弹出、不夺焦、15 秒收起
- 点「完成」→ 待办卡对应条目出现 `completedAt`、排到已完成区
- 全屏打开视频 → 提醒只进通知中心，胶囊不出现
- 切三套主题 + 透明度 30% → 胶囊与卡片同步变化
- 日历拖一条到另一天 → 时间不变、日期变、可撤销
- 删除来源待办 → 提醒归档，不再弹

- [ ] **Step 5: 提交**

```bash
git add docs/ARCHITECTURE.md docs/EXTENSION-GUIDE.md
git commit -m "docs: 补充提醒服务、胶囊与插件提醒接口"
```

---

## 自检

- 规格覆盖：§4 数据模型 → Task 1；§5 契约 → Task 2；§10 迁移 → Task 3；§6 调度与通道 → Task 4；§7 胶囊窗口（含 §7.1 主题）→ Task 5/6；§8 提醒卡 → Task 7；§9.1~§9.4 → Task 8；§9.5/§9.6 → Task 9；§11 门禁 → Task 10。无遗漏章节。
- 命名一致性：`ReminderStore` / `ReminderPut` / `ReminderQuery` / `ReminderAct` / `ReminderView` / `reminder_put`… 全程一致；前端 `reminderPut` / `reminderQuery` / `reminderAct` 与命令一一对应。
- 无占位符：每个任务都给了可运行代码或明确的界面还原依据（对应预览文件的具体区块）。
