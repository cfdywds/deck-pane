# 提醒卡片与桌面翻页 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给待办条目加上「到点提醒」（一次性 + 周期），新增提醒卡片，并让桌面在存在桌面整理卡时支持右侧视口翻页。

**Architecture:** 时间计算只在 Rust 侧实现一次（`cron` crate + `everyN` 分支），前端通过 `reminder_preview` 命令拿到「下次触发」用于预览，避免两套 cron 实现漂移。调度器监听 `save_cards` 后重建内存计划表，30s 扫描、分钟级去重、10 分钟宽限补发；通知走 `tauri-plugin-notification`，失败降级为 `reminder:due` 事件。翻页是纯视图层：卡片坐标保持全屏百分比，只对右侧容器做 `translateX`。

**Tech Stack:** Tauri 2（Rust 2021）、React 19 + TypeScript 5.7、Tailwind v4、Vitest、`cron` crate、`tauri-plugin-notification`。

## Global Constraints

- 门禁全绿才提交：`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`、`npx tsc --noEmit`、`npx vitest run`、`npm run tauri build`。
- 代码注释用中文；提交信息用中文 Conventional Commit。
- 不新增除 `cron` 与 `tauri-plugin-notification` 之外的依赖。
- 卡片坐标仍是全屏百分比，翻页不得写入卡片数据。
- 提醒数据只存在 `card.pluginConfig.todos`，不新增数据库表。
- cron 为 5 字段（分 时 日 月 周），周日用 0 或 7。
- 新增 UI 必须使用 `--td-*` 令牌与 `.td-surface*` 工具类，禁止 `bg-white/xx`、`bg-black/xx`、`backdrop-blur-xl/2xl`（`styleGuard` 会拦）。
- 弹层/弹窗需要 `data-hit-region="modal"`（抽屉自动隐藏依赖它）。

---

## File Structure

**Rust**

| 文件 | 职责 |
| :--- | :--- |
| `src-tauri/src/reminders/mod.rs` | 对外接口：`rebuild`、`start`、`next_fire_at` 转发 |
| `src-tauri/src/reminders/model.rs` | `ReminderItem`、`Recurrence`、cron/everyN 求下次触发 |
| `src-tauri/src/reminders/scheduler.rs` | 30s 扫描、去重、宽限补发、发通知 |
| `src-tauri/src/commands.rs` | 新增 `reminder_preview` 命令；`save_cards` 后调用 `reminders::rebuild` |
| `src-tauri/src/lib.rs` | 注册命令、`setup` 中启动调度器与首次 rebuild |
| `src-tauri/Cargo.toml` + `capabilities/default.json` | 新依赖与通知权限 |

**TypeScript**

| 文件 | 职责 |
| :--- | :--- |
| `src/shared/reminderTypes.ts` | `TodoEntry` 扩展字段与 `Recurrence` 类型 |
| `src/shared/nlSchedule.ts` | 中文自然语言 → cron/everyN，纯函数 |
| `src/shared/pagination.ts` | 页宽、页数、骑缝吸附纯函数 |
| `src/components/TodoCardParts.tsx` | 周期编辑器 + 识别结果确认条（从待办卡拆出） |
| `src/components/BuiltinPluginCards.tsx` | 待办卡双 Tab 接入、新增 `ReminderBoardNativeCard` |
| `src/components/PageDots.tsx` | 页码点 + 边缘箭头 |
| `src/windows/DesktopApp.tsx` / `DrawerApp.tsx` | 视口平移、滚轮/键盘翻页接线 |
| `plugins/builtin.todo/manifest.json` | 新增 `reminder-board` 卡片类型 |

---

## Task 1: Rust 侧时间模型与求下次触发

**Files:**
- Create: `src-tauri/src/reminders/mod.rs`
- Create: `src-tauri/src/reminders/model.rs`
- Modify: `src-tauri/Cargo.toml`（加 `cron = "0.12"`）
- Modify: `src-tauri/src/lib.rs:1-20`（`mod reminders;`）

**Interfaces:**
- Produces:
  - `pub enum Recurrence { Cron { expr: String }, EveryN { n: u32, anchor: String } }`
  - `pub struct ReminderItem { pub card_id: String, pub entry_id: String, pub title: String, pub kind: String, pub remind_at: Option<String>, pub recurrence: Option<Recurrence>, pub last_done_date: Option<String>, pub snoozed_until: Option<String> }`
  - `pub fn next_fire_at(item: &ReminderItem, now: DateTime<Local>) -> Option<DateTime<Local>>`

- [ ] **Step 1: Write the failing test**

```rust
// src-tauri/src/reminders/model.rs
use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, NaiveTime, TimeZone};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum Recurrence {
    Cron { expr: String, #[serde(default)] time: Option<String> },
    EveryN { n: u32, anchor: String, #[serde(default)] time: Option<String> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderItem {
    pub card_id: String,
    pub entry_id: String,
    pub title: String,
    pub kind: String,
    pub remind_at: Option<String>,
    pub recurrence: Option<Recurrence>,
    pub last_done_date: Option<String>,
    pub snoozed_until: Option<String>,
}

impl ReminderItem {
    pub fn recurring(title: &str, expr: &str) -> Self {
        Self {
            card_id: "c".into(),
            entry_id: "e".into(),
            title: title.into(),
            kind: "recurring".into(),
            remind_at: None,
            recurrence: Some(Recurrence::Cron { expr: expr.into(), time: None }),
            last_done_date: None,
            snoozed_until: None,
        }
    }

    pub fn every_n(title: &str, n: u32, anchor: &str, time: &str) -> Self {
        Self {
            card_id: "c".into(),
            entry_id: "e".into(),
            title: title.into(),
            kind: "recurring".into(),
            remind_at: None,
            recurrence: Some(Recurrence::EveryN {
                n,
                anchor: anchor.into(),
                time: Some(time.into()),
            }),
            last_done_date: None,
            snoozed_until: None,
        }
    }
}

/// 抹掉秒与纳秒，统一到分钟粒度，避免同一次触发因秒数不同被算成两次
fn floor_minute(dt: DateTime<Local>) -> DateTime<Local> {
    dt - Duration::seconds(i64::from(dt.second())) - Duration::nanoseconds(i64::from(dt.nanosecond()))
}

/// 严格晚于 now 的下一次触发（供前端预览）
pub fn next_fire_at(item: &ReminderItem, now: DateTime<Local>) -> Option<DateTime<Local>> {
    match (&item.kind[..], &item.recurrence) {
        ("recurring", Some(Recurrence::Cron { expr, .. })) => {
            use std::str::FromStr;
            let schedule = cron::Schedule::from_str(expr).ok()?;
            schedule.after(&now).next().map(floor_minute)
        }
        ("recurring", Some(Recurrence::EveryN { n, anchor, time })) => {
            let step = i64::from((*n).max(1));
            let anchor_date = NaiveDate::parse_from_str(anchor, "%Y-%m-%d").ok()?;
            let hhmm = NaiveTime::parse_from_str(time.as_deref().unwrap_or("09:00"), "%H:%M").ok()?;
            let mut k = ((now.date_naive() - anchor_date).num_days() / step).max(0);
            for _ in 0..3 {
                let date = anchor_date + Duration::days(k * step);
                let dt = Local.from_local_datetime(&date.and_time(hhmm)).single()?;
                if dt > now {
                    return Some(floor_minute(dt));
                }
                k += 1;
            }
            None
        }
        _ => item
            .remind_at
            .as_deref()
            .and_then(|raw| DateTime::parse_from_rfc3339(raw).ok())
            .map(|dt| floor_minute(dt.with_timezone(&Local)))
            .filter(|dt| *dt > now),
    }
}

/// 本次是否「到点」：把落在 [now-grace, now] 内的触发点返回（一次性条目也覆盖补发）
pub fn due_at(item: &ReminderItem, now: DateTime<Local>, grace_minutes: i64) -> Option<DateTime<Local>> {
    // 稍后提醒：取原触发点与 snoozedUntil 中更晚的那个
    let snooze = item
        .snoozed_until
        .as_deref()
        .and_then(|raw| DateTime::parse_from_rfc3339(raw).ok())
        .map(|dt| dt.with_timezone(&Local));

    match (&item.kind[..], &item.recurrence) {
        ("recurring", Some(Recurrence::Cron { expr, .. })) => {
            use std::str::FromStr;
            let schedule = cron::Schedule::from_str(expr).ok()?;
            let from = now - Duration::minutes(grace_minutes + 1);
            let candidate = schedule.after(&from).next()?;
            let candidate = snooze.map_or(candidate, |s| candidate.max(s));
            (candidate <= now).then(|| floor_minute(candidate))
        }
        ("recurring", Some(Recurrence::EveryN { n, anchor, time })) => {
            let step = i64::from((*n).max(1));
            let anchor_date = NaiveDate::parse_from_str(anchor, "%Y-%m-%d").ok()?;
            let hhmm = NaiveTime::parse_from_str(time.as_deref().unwrap_or("09:00"), "%H:%M").ok()?;
            let mut k = ((now.date_naive() - anchor_date).num_days() / step).max(0);
            for _ in 0..2 {
                let date = anchor_date + Duration::days(k * step);
                let dt = Local.from_local_datetime(&date.and_time(hhmm)).single()?;
                if dt <= now {
                    let candidate = snooze.map_or(dt, |s| dt.max(s));
                    return ((now - candidate).num_minutes() <= grace_minutes)
                        .then(|| floor_minute(candidate));
                }
                if k == 0 {
                    return None;
                }
                k -= 1;
            }
            None
        }
        _ => {
            let fire = item
                .remind_at
                .as_deref()
                .and_then(|raw| DateTime::parse_from_rfc3339(raw).ok())
                .map(|dt| dt.with_timezone(&Local))?;
            let candidate = snooze.map_or(fire, |s| fire.max(s));
            let gap = (now - candidate).num_minutes();
            (0..=grace_minutes).contains(&gap).then(|| floor_minute(candidate))
        }
    }
}
```
- [ ] **Step 4: Run test to verify it passes**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders::model`
Expected: PASS（3 个用例）

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/reminders src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/src/lib.rs
git commit -m "feat(reminder): 时间模型与下次触发计算"
```

---

## Task 2: 调度器（扫描、去重、宽限补发）

**Files:**
- Create: `src-tauri/src/reminders/scheduler.rs`
- Modify: `src-tauri/src/reminders/mod.rs`

**Interfaces:**
- Consumes: `ReminderItem`、`next_fire_at`
- Produces:
  - `pub fn rebuild(items: Vec<ReminderItem>)`
  - `pub fn start(app: AppHandle)`
  - `pub fn collect_due(items: &[ReminderItem], now: DateTime<Local>, fired: &mut HashSet<String>) -> Vec<ReminderItem>`

- [ ] **Step 1: Write the failing test**

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Local, TimeZone};

    fn at(hh: u32, mm: u32) -> chrono::DateTime<Local> {
        Local.with_ymd_and_hms(2026, 12, 3, hh, mm, 0).unwrap()
    }

    #[test]
    fn fires_once_per_minute() {
        let item = ReminderItem::recurring("打卡", "0 9 * * *");
        let mut fired = HashSet::new();
        assert_eq!(collect_due(&[item.clone()], at(9, 0), &mut fired).len(), 1);
        assert_eq!(collect_due(&[item], at(9, 0), &mut fired).len(), 0);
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
        assert_eq!(collect_due(&[item.clone()], at(9, 2), &mut fired).len(), 1, "5 分钟内补发");
        let mut fired2 = HashSet::new();
        assert_eq!(collect_due(&[item], at(9, 20), &mut fired2).len(), 0, "超出宽限不补");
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
        assert_eq!(collect_due(&[item.clone()], at(8, 50), &mut fired).len(), 0);
    }
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders::scheduler`
Expected: FAIL，`collect_due` 未定义

- [ ] **Step 3: Write minimal implementation**

```rust
// src-tauri/src/reminders/scheduler.rs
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
    let mut due = Vec::new();
    for item in items {
        // 周期条目在「今天已完成」后当天不再提醒
        let today = now.format("%Y-%m-%d").to_string();
        if item.kind == "recurring" && item.last_done_date.as_deref() == Some(today.as_str()) {
            continue;
        }
        let Some(fire_at) = due_at(item, now, GRACE_MINUTES) else { continue };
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
                    }),
                );
                let _ = crate::reminders::notify::send_toast(&app, &item.title, "点开查看这条提醒");
            }
        }
    });
}
```
- [ ] **Step 4: Run test to verify it passes**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders::`
Expected: PASS（Task 1 的 3 个 + 本任务 3 个）

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/reminders
git commit -m "feat(reminder): 调度器扫描、去重与宽限补发"
```

---

## Task 3: 通知通道与卡片数据回填

**Files:**
- Create: `src-tauri/src/reminders/notify.rs`
- Modify: `src-tauri/Cargo.toml`（`tauri-plugin-notification`）
- Modify: `src-tauri/capabilities/default.json`（`notification:default`）
- Modify: `src-tauri/src/commands.rs:save_cards`（保存后 `reminders::rebuild`）
- Modify: `src-tauri/src/lib.rs`（注册插件与启动调度器）

**Interfaces:**
- Produces:
  - `pub fn send_toast(app: &tauri::AppHandle, title: &str, body: &str) -> bool`
  - `pub fn items_from_cards(cards: &serde_json::Value) -> Vec<ReminderItem>`

- [ ] **Step 1: Write the failing test**

```rust
// src-tauri/src/reminders/notify.rs 末尾
#[cfg(test)]
mod tests {
    use super::*;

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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders::notify`
Expected: FAIL，`items_from_cards` 未定义

- [ ] **Step 3: Write minimal implementation**

```rust
// src-tauri/src/reminders/notify.rs
use super::model::{Recurrence, ReminderItem};
use serde_json::Value;
use tauri_plugin_notification::NotificationExt;

/// 从 cards.json 派生提醒计划（只取带时间且未完成的一次性条目 + 所有周期条目）
pub fn items_from_cards(cards: &Value) -> Vec<ReminderItem> {
    let mut items = Vec::new();
    let Some(list) = cards.as_array() else { return items };
    for card in list {
        let card_id = card["id"].as_str().unwrap_or_default().to_string();
        let Some(todos) = card["pluginConfig"]["todos"].as_array() else { continue };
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
    match app
        .notification()
        .builder()
        .title(title)
        .body(body)
        .show()
    {
        Ok(()) => true,
        Err(err) => {
            eprintln!("[reminder] 系统通知发送失败，降级为应用内提示: {err}");
            false
        }
    }
}
```

**接线改动**（三处，逐条照做）：

1. `src-tauri/Cargo.toml` 依赖区新增：

```toml
cron = "0.12"
tauri-plugin-notification = "2"
```

2. `src-tauri/capabilities/default.json` 的 `permissions` 数组追加 `"notification:default"`。

3. `src-tauri/src/lib.rs`：

```rust
// builder 链上（.setup 之前）注册插件
.plugin(tauri_plugin_notification::init())

// setup 内、app.manage(state) 之前：首次派生计划并启动调度器
let initial_cards = commands::load_cards_from_paths(&paths).unwrap_or(serde_json::json!([]));
crate::reminders::rebuild(crate::reminders::notify::items_from_cards(&initial_cards));
crate::reminders::scheduler::start(app.handle().clone());
```

```rust
// src-tauri/src/commands.rs 的 save_cards 命令内，写盘成功之后：
crate::reminders::rebuild(crate::reminders::notify::items_from_cards(&cards));
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cargo test --manifest-path src-tauri/Cargo.toml reminders::notify`
Expected: PASS（2 个用例）

- [ ] **Step 5: Commit**

```bash
git add src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/capabilities/default.json \
  src-tauri/src/reminders src-tauri/src/commands.rs src-tauri/src/lib.rs
git commit -m "feat(reminder): 系统通知通道与卡片数据派生"
```

---

## Task 4: `reminder_preview` 命令

**Files:**
- Modify: `src-tauri/src/commands.rs`
- Modify: `src-tauri/src/lib.rs`（注册命令）

**Interfaces:**
- Produces: `#[tauri::command] pub fn reminder_preview(recurrence: serde_json::Value) -> Result<Option<String>, String>`，成功返回 RFC3339 字符串。

- [ ] **Step 1: Write the failing test**

```rust
// src-tauri/src/reminders/model.rs tests 追加
#[test]
fn preview_helper_returns_next_rfc3339() {
    let next = super::preview_next("0 9 * * *").expect("应能解析");
    assert!(next.ends_with("+08:00") || next.contains('Z'));
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --manifest-path src-tauri/Cargo.toml preview_helper`
Expected: FAIL，`preview_next` 未定义

- [ ] **Step 3: Write minimal implementation**

```rust
// src-tauri/src/reminders/model.rs 追加
/// 给前端预览用的便捷函数：只接受 cron 表达式
pub fn preview_next(expr: &str) -> Option<String> {
    next_cron(expr, Local::now()).map(|dt| dt.to_rfc3339())
}
```

```rust
// src-tauri/src/commands.rs 追加
/// 预览周期规则的下次触发时间（前端用于「识别结果确认条」）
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
```

在 `lib.rs` 的 `invoke_handler` 列表中加入 `commands::reminder_preview,`。

- [ ] **Step 4: Run test to verify it passes**

Run: `cargo test --manifest-path src-tauri/Cargo.toml preview_helper` && `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`
Expected: 测试 PASS、clippy 无告警

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/reminders src-tauri/src/commands.rs src-tauri/src/lib.rs
git commit -m "feat(reminder): 周期规则预览命令"
```

---

## Task 5: 自然语言解析器

**Files:**
- Create: `src/shared/reminderTypes.ts`
- Create: `src/shared/nlSchedule.ts`
- Create: `src/__tests__/nlSchedule.test.ts`

**Interfaces:**
- Produces:
  - `export type RecurrenceDraft = { mode: "cron"; cron: string; time: string } | { mode: "everyN"; n: number; anchor: string; time: string }`
  - `export type NlParseResult = { ok: true; draft: RecurrenceDraft; human: string } | { ok: false; reason: string; suggestions: string[]; partial?: string }`
  - `export function parseChineseSchedule(input: string, today = new Date()): NlParseResult`

- [ ] **Step 1: Write the failing test**

```ts
// src/__tests__/nlSchedule.test.ts
import { describe, expect, it } from "vitest";
import { parseChineseSchedule } from "../shared/nlSchedule";

const today = new Date(2026, 11, 3);

function cronOf(input: string): string | null {
  const result = parseChineseSchedule(input, today);
  return result.ok && result.draft.mode === "cron" ? result.draft.cron : null;
}

describe("parseChineseSchedule", () => {
  it("每天 + 时刻", () => {
    expect(cronOf("每天早上九点")).toBe("0 9 * * *");
    expect(cronOf("每天 21:30")).toBe("30 21 * * *");
    expect(cronOf("每日晚上8点半")).toBe("30 20 * * *");
  });

  it("每周几（可多选）", () => {
    expect(cronOf("每周一三五下午三点")).toBe("0 15 * * 1,3,5");
    expect(cronOf("每周日上午十点")).toBe("0 10 * * 0");
  });

  it("工作日与每月几号", () => {
    expect(cronOf("工作日早上九点")).toBe("0 9 * * 1-5");
    expect(cronOf("每月15号上午十点")).toBe("0 10 15 * *");
  });

  it("每 N 天输出 everyN", () => {
    const result = parseChineseSchedule("每3天晚上八点", today);
    expect(result.ok).toBe(true);
    if (result.ok && result.draft.mode === "everyN") {
      expect(result.draft.n).toBe(3);
      expect(result.draft.time).toBe("20:00");
    } else {
      throw new Error("应解析为 everyN");
    }
  });

  it("失败时给出原因与建议", () => {
    const result = parseChineseSchedule("随便吧", today);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason.length).toBeGreaterThan(0);
      expect(result.suggestions.length).toBeGreaterThan(0);
    }
  });

  it("只有时间没有频率时给出 partial", () => {
    const result = parseChineseSchedule("九点", today);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.partial).toContain("09:00");
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/__tests__/nlSchedule.test.ts`
Expected: FAIL，模块不存在

- [ ] **Step 3: Write minimal implementation**

```ts
// src/shared/reminderTypes.ts
export interface Recurrence {
  mode: "cron" | "everyN";
  cron?: string;
  everyN?: { n: number; anchor: string };
  time: string;
  human: string;
}

export interface TodoEntryExt {
  kind?: "once" | "recurring";
  remindAt?: string;
  recurrence?: Recurrence;
  lastDoneDate?: string;
  snoozedUntil?: string;
}
```

```ts
// src/shared/nlSchedule.ts
import type { Recurrence } from "./reminderTypes";

export type RecurrenceDraft =
  | { mode: "cron"; cron: string; time: string }
  | { mode: "everyN"; n: number; anchor: string; time: string };

export type NlParseResult =
  | { ok: true; draft: RecurrenceDraft; human: string }
  | { ok: false; reason: string; suggestions: string[]; partial?: string };

const WEEKDAY_MAP: Record<string, number> = {
  日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6,
};

/** 把「早上九点」「晚上8点半」「21:30」解析成 HH:MM */
export function parseTime(input: string): string | null {
  const colon = /(\d{1,2})[:：](\d{2})/.exec(input);
  if (colon) {
    const hh = Number(colon[1]);
    const mm = Number(colon[2]);
    return hh < 24 && mm < 60 ? `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}` : null;
  }
  const chinese = /(早上|上午|中午|下午|晚上|凌晨)?\s*(\d{1,2}|[一二三四五六七八九十]{1,3})\s*点\s*(半|[一二三四五六七八九十]{1,3}分)?/.exec(input);
  if (!chinese) {
    return null;
  }
  let hour = parseCnNumber(chinese[2]);
  if (hour === null) {
    return null;
  }
  const period = chinese[1] ?? "";
  if ((period === "下午" || period === "晚上") && hour < 12) hour += 12;
  if (period === "凌晨" && hour === 12) hour = 0;
  let minute = 0;
  if (chinese[3] === "半") minute = 30;
  else if (chinese[3]) {
    const parsed = parseCnNumber(chinese[3].replace("分", ""));
    minute = parsed ?? 0;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function parseCnNumber(raw: string): number | null {
  if (/^\d+$/.test(raw)) return Number(raw);
  const digits = "一二三四五六七八九十";
  if (raw === "十") return 10;
  if (raw.length === 1) {
    const idx = digits.indexOf(raw);
    return idx >= 0 && idx < 10 ? idx + 1 : null;
  }
  const parts = raw.split("十");
  if (parts.length === 2) {
    const tens = parts[0] ? digits.indexOf(parts[0]) + 1 : 1;
    const ones = parts[1] ? digits.indexOf(parts[1]) + 1 : 0;
    return tens * 10 + ones;
  }
  return null;
}

/** 解析中文周期表达；只覆盖常见句式，失败给出可执行建议 */
export function parseChineseSchedule(input: string, today: Date = new Date()): NlParseResult {
  const text = input.trim();
  if (!text) {
    return { ok: false, reason: "还没输入内容", suggestions: ["试试「每天 9 点」「每周一三五 18:30」"] };
  }
  const time = parseTime(text);
  const everyN = /每\s*(\d+|[一二三四五六七八九十]+)\s*天/.exec(text);
  if (everyN) {
    const n = parseCnNumber(everyN[1]);
    if (!n || n < 1) {
      return { ok: false, reason: "天数没听懂", suggestions: ["例如「每 3 天」"] };
    }
    const anchor = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    return { ok: true, draft: { mode: "everyN", n, anchor, time: time ?? "09:00" }, human: `每 ${n} 天 ${time ?? "09:00"}` };
  }
  const monthly = /每月\s*(\d{1,2})\s*[号日]/.exec(text);
  if (monthly) {
    return { ok: true, draft: { mode: "cron", cron: `${minuteOf(time)} ${hourOf(time)} ${monthly[1]} * *`, time: time ?? "09:00" }, human: `每月 ${monthly[1]} 号 ${time ?? "09:00"}` };
  }
  if (/工作日|每个工作日/.test(text)) {
    return { ok: true, draft: { mode: "cron", cron: `${minuteOf(time)} ${hourOf(time)} * * 1-5`, time: time ?? "09:00" }, human: `工作日 ${time ?? "09:00"}` };
  }
  const weekly = /每周([一二三四五六日天、,，]+)/.exec(text);
  if (weekly) {
    const days = [...weekly[1]]
      .map((ch) => WEEKDAY_MAP[ch])
      .filter((v): v is number => v !== undefined);
    const unique = [...new Set(days)].sort();
    if (unique.length > 0) {
      return { ok: true, draft: { mode: "cron", cron: `${minuteOf(time)} ${hourOf(time)} * * ${unique.join(",")}`, time: time ?? "09:00" }, human: `每周${weekly[1]} ${time ?? "09:00"}` };
    }
  }
  if (/每天|每日/.test(text)) {
    return { ok: true, draft: { mode: "cron", cron: `${minuteOf(time)} ${hourOf(time)} * * *`, time: time ?? "09:00" }, human: `每天 ${time ?? "09:00"}` };
  }
  if (time) {
    return { ok: false, reason: "听出了时间，但没听出频率", suggestions: ["补上「每天」「每周一」「每月 15 号」「每 3 天」"], partial: `时间识别为 ${time}` };
  }
  return { ok: false, reason: "没听懂周期与时间", suggestions: ["试试「每天 9 点」「每周一三五 18:30」「每月 15 号 10 点」"] };
}

function hourOf(time: string | null): string {
  return (time ?? "09:00").slice(0, 2);
}

function minuteOf(time: string | null): string {
  return (time ?? "09:00").slice(3, 5);
}

/** 把解析结果转成持久化结构，供待办卡保存 */
export function draftToRecurrence(draft: RecurrenceDraft, human: string): Recurrence {
  return draft.mode === "cron"
    ? { mode: "cron", cron: draft.cron, time: draft.time, human }
    : { mode: "everyN", everyN: { n: draft.n, anchor: draft.anchor }, time: draft.time, human };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/__tests__/nlSchedule.test.ts`
Expected: PASS（6 个用例）

- [ ] **Step 5: Commit**

```bash
git add src/shared/reminderTypes.ts src/shared/nlSchedule.ts src/__tests__/nlSchedule.test.ts
git commit -m "feat(reminder): 中文自然语言周期解析"
```

---

## Task 6: 待办卡双 Tab 与提醒编辑

**Files:**
- Create: `src/components/TodoCardParts.tsx`
- Modify: `src/components/BuiltinPluginCards.tsx:324-520`（`TodoListNativeCard`）
- Create: `src/__tests__/todoReminder.test.tsx`

**Interfaces:**
- Consumes: `parseChineseSchedule`、`draftToRecurrence`、`TodoEntryExt`
- Produces: `<RecurrenceEditor value draft onChange />`、`<ScheduleConfirmBar human nextFireAt confirmed onConfirm onCancel />`

- [ ] **Step 1: Write the failing test**

```tsx
// src/__tests__/todoReminder.test.tsx
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuiltinPluginCard } from "../components/BuiltinPluginCards";

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return { ...actual, reminderPreview: vi.fn(async () => "2026-12-04T09:00:00+08:00") };
});

const plugin = {
  manifest: {
    apiVersion: "1.0" as const,
    id: "builtin.todo",
    name: "待办",
    version: "1.0.0",
    permissions: [],
    contributes: {
      cardTypes: [
        { typeId: "todo-list", title: "待办清单", entry: "dist/index.html", defaultSize: { width: 304, height: 320 }, unique: true },
      ],
    },
  },
  pluginDir: "/plugins/builtin.todo",
  themes: [],
};

function card(todos: unknown[]) {
  return {
    id: "card-todo",
    kind: "plugin" as const,
    title: "待办清单",
    pluginTypeId: "todo-list",
    pluginConfig: { todos },
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 304, height: 320 },
    drawerOrder: 0,
  };
}

afterEach(cleanup);

describe("待办卡提醒", () => {
  it("切换到周期 Tab 显示周期条目", () => {
    render(
      <BuiltinPluginCard
        card={card([{ id: "a", text: "打卡", kind: "recurring", recurrence: { mode: "cron", cron: "0 9 * * *", time: "09:00", human: "每天 09:00" } }])}
        plugin={plugin}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("todo-tab-recurring"));
    expect(screen.getByText("打卡")).toBeInTheDocument();
    expect(screen.getByText(/每天 09:00/)).toBeInTheDocument();
  });

  it("自然语言未确认前不写入卡片", () => {
    const onUpdateCard = vi.fn();
    render(
      <BuiltinPluginCard
        card={card([])}
        plugin={plugin}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("todo-tab-recurring"));
    fireEvent.click(screen.getByTestId("todo-add-recurring"));
    fireEvent.change(screen.getByTestId("recurrence-nl-input"), { target: { value: "每天早上九点" } });
    expect(screen.getByTestId("schedule-confirm-bar")).toHaveTextContent("每天 09:00");
    expect(onUpdateCard).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/__tests__/todoReminder.test.tsx`
Expected: FAIL，找不到 `todo-tab-recurring`

- [ ] **Step 3: Write minimal implementation**

```tsx
// src/components/TodoCardParts.tsx
import { useEffect, useState } from "react";
import { parseChineseSchedule, draftToRecurrence } from "../shared/nlSchedule";
import type { RecurrenceDraft } from "../shared/nlSchedule";
import { reminderPreview } from "../shared/ipc";
import type { Recurrence } from "../shared/reminderTypes";

interface EditorProps {
  onCommit: (recurrence: Recurrence) => void;
  onCancel: () => void;
}

export function RecurrenceEditor({ onCommit, onCancel }: EditorProps) {
  const [text, setText] = useState("每天早上九点");
  const [parsed, setParsed] = useState(() => parseChineseSchedule(text));
  const [nextFireAt, setNextFireAt] = useState<string | null>(null);

  useEffect(() => {
    const result = parseChineseSchedule(text);
    setParsed(result);
    if (!result.ok) {
      setNextFireAt(null);
      return;
    }
    let active = true;
    void reminderPreview(toPreview(result.draft)).then((iso) => {
      if (active) setNextFireAt(iso);
    });
    return () => {
      active = false;
    };
  }, [text]);

  return (
    <div className="space-y-1.5 rounded-xl p-2 td-surface-item border td-border-soft">
      <input
        data-testid="recurrence-nl-input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="例如：每天早上九点 / 每周一三五 18:30"
        className="w-full rounded-lg px-2 py-1 text-[11px] td-input-surface border td-border-soft"
      />
      <p className="text-[10px] text-amber-600">
        自然语言可能有歧义，请核对识别结果再保存
      </p>
      <div data-testid="schedule-confirm-bar" className="text-[10px] text-[var(--td-text-muted)] space-y-0.5">
        {parsed.ok ? (
          <>
            <div>识别为：{parsed.human}</div>
            <div>下次触发：{nextFireAt ?? "计算中…"}</div>
          </>
        ) : (
          <>
            <div className="text-red-500">{parsed.reason}</div>
            {parsed.partial && <div>{parsed.partial}</div>}
            <div>{parsed.suggestions.join("；")}</div>
          </>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          data-testid="schedule-confirm"
          disabled={!parsed.ok}
          onClick={() => {
            if (!parsed.ok) return;
            onCommit(draftToRecurrence(parsed.draft, parsed.human));
          }}
          className="px-2 py-1 rounded-lg bg-[var(--td-accent)] text-white text-[10px] disabled:opacity-50"
        >
          确认
        </button>
        <button type="button" onClick={onCancel} className="px-2 py-1 rounded-lg text-[10px] td-surface-hover">
          取消
        </button>
      </div>
    </div>
  );
}

function toPreview(draft: RecurrenceDraft): Recurrence {
  return draft.mode === "cron"
    ? { mode: "cron", cron: draft.cron, time: draft.time, human: "" }
    : { mode: "everyN", everyN: { n: draft.n, anchor: draft.anchor }, time: draft.time, human: "" };
}
```

在 `BuiltinPluginCards.tsx` 的 `TodoListNativeCard` 中改动三处：

```tsx
// 1) 在既有 filter state 旁边新增 Tab state 与分组
const [tab, setTab] = useState<"once" | "recurring">("once");
const [editorOpen, setEditorOpen] = useState(false);
const onceItems = todos.filter((t) => (t.kind ?? "once") === "once");
const recurringItems = todos.filter((t) => t.kind === "recurring");
const scoped = tab === "once" ? onceItems : recurringItems;
const visible = scoped.filter((t) => {
  if (filter === "active") return tab === "recurring" ? t.lastDoneDate !== todayStamp() : !t.done;
  if (filter === "done") return tab === "recurring" ? t.lastDoneDate === todayStamp() : Boolean(t.done);
  return true;
});
const pendingCount = scoped.filter((t) =>
  tab === "recurring" ? t.lastDoneDate !== todayStamp() : !t.done,
).length;
```

```tsx
// 2) Tab 按钮插到「全部/未完成/已完成」筛选行之前
<div className="flex gap-1 shrink-0">
  <button
    type="button"
    data-testid="todo-tab-once"
    onClick={() => setTab("once")}
    className={`px-2 py-0.5 rounded-lg text-[10px] ${tab === "once" ? "bg-[var(--td-accent)] text-white" : "td-surface-hover"}`}
  >
    待办
  </button>
  <button
    type="button"
    data-testid="todo-tab-recurring"
    onClick={() => setTab("recurring")}
    className={`px-2 py-0.5 rounded-lg text-[10px] ${tab === "recurring" ? "bg-[var(--td-accent)] text-white" : "td-surface-hover"}`}
  >
    周期
  </button>
</div>
```

```tsx
// 3) 行内渲染：一次性条目带「⏰」改时间，周期条目显示摘要；底部是新建入口
{visible.map((todo) => (
  <div key={todo.id} className="flex items-center gap-1 px-2 py-1 rounded-lg td-surface-item border td-border-soft">
    <button
      type="button"
      onClick={() => toggle(todo)}
      className={`flex-1 text-left text-[11px] ${todo.done || todo.lastDoneDate === todayStamp() ? "line-through opacity-60" : ""}`}
    >
      {todo.text}
    </button>
    {todo.kind === "recurring" ? (
      <span className="text-[9px] text-[var(--td-text-muted)]">{todo.recurrence?.human ?? "周期"}</span>
    ) : (
      <input
        type="datetime-local"
        data-testid={`todo-remind-${todo.id}`}
        value={todo.remindAt ? todo.remindAt.slice(0, 16) : ""}
        onChange={(e) => {
          const raw = e.target.value;
          updateTodos(todos.map((t) =>
            t.id === todo.id
              ? { ...t, remindAt: raw ? new Date(raw).toISOString() : undefined }
              : t,
          ));
        }}
        className="w-[120px] rounded-md px-1 py-0.5 text-[9px] td-input-surface border td-border-soft"
      />
    )}
  </div>
))}
{tab === "recurring" && (
  editorOpen ? (
    <RecurrenceEditor
      onCancel={() => setEditorOpen(false)}
      onCommit={(recurrence) => {
        updateTodos([...todos, {
          id: `todo-${Date.now()}`,
          text: draftText.trim() || "新周期提醒",
          done: false,
          priority: draftPriority,
          kind: "recurring",
          recurrence,
        }]);
        setDraftText("");
        setEditorOpen(false);
      }}
    />
  ) : (
    <button
      type="button"
      data-testid="todo-add-recurring"
      onClick={() => setEditorOpen(true)}
      className="text-[11px] px-2 py-1 rounded-lg td-surface-hover self-start"
    >
      + 新建周期提醒
    </button>
  )
)}
```

```tsx
// 文件内工具函数（放在 TodoListNativeCard 之前）
function todayStamp(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

// toggle 的周期分支：只写 lastDoneDate，不写 done
const toggle = (todo: TodoEntry) => {
  updateTodos(todos.map((t) => {
    if (t.id !== todo.id) return t;
    if (t.kind === "recurring") {
      return { ...t, lastDoneDate: t.lastDoneDate === todayStamp() ? undefined : todayStamp() };
    }
    return { ...t, done: !t.done };
  }));
};
```

`src/shared/ipc.ts` 追加（前端调用预览命令）：

```ts
/** 预览周期规则的下次触发时间（RFC3339，解析失败返回 null） */
export function reminderPreview(recurrence: Recurrence): Promise<string | null> {
  return safeInvoke("reminder_preview", { recurrence }, () => null);
}
```

并在 `ipc.ts` 顶部补 `import type { Recurrence } from "./reminderTypes";`。
- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/__tests__/todoReminder.test.tsx`
Expected: PASS（2 个用例）

- [ ] **Step 5: Commit**

```bash
git add src/shared/reminderTypes.ts src/components/TodoCardParts.tsx \
  src/components/BuiltinPluginCards.tsx src/__tests__/todoReminder.test.tsx src/shared/ipc.ts
git commit -m "feat(reminder): 待办卡双 Tab 与周期提醒编辑"
```

---

## Task 7: 提醒卡片（`reminder-board`）

**Files:**
- Modify: `plugins/builtin.todo/manifest.json`
- Modify: `src/components/BuiltinPluginCards.tsx`（分发 + 新组件）
- Modify: `src/shared/types.ts`（`BuiltinNativeTypeId` 联合类型）
- Create: `src/__tests__/reminderBoard.test.tsx`

**Interfaces:**
- Produces: `function ReminderBoardNativeCard({ card, onUpdateCard }: { card: CardInstance; onUpdateCard: (next: CardInstance) => void })`

- [ ] **Step 1: Write the failing test**

```tsx
// src/__tests__/reminderBoard.test.tsx
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuiltinPluginCard } from "../components/BuiltinPluginCards";

const plugin = {
  manifest: {
    apiVersion: "1.0" as const, id: "builtin.todo", name: "待办", version: "1.0.0", permissions: [],
    contributes: { cardTypes: [
      { typeId: "todo-list", title: "待办清单", entry: "dist/index.html", defaultSize: { width: 304, height: 320 }, unique: true },
      { typeId: "reminder-board", title: "提醒", entry: "dist/index.html", defaultSize: { width: 320, height: 288 }, unique: true },
    ] },
  },
  pluginDir: "/plugins/builtin.todo", themes: [],
};

afterEach(cleanup);

describe("提醒卡片", () => {
  it("按今天/未来分组展示，并显示周期摘要", () => {
    const tomorrow = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    render(
      <BuiltinPluginCard
        card={{
          id: "card-reminder", kind: "plugin" as const, title: "提醒", pluginTypeId: "reminder-board",
          pluginConfig: { todos: [
            { id: "a", text: "明天交材料", kind: "once", remindAt: tomorrow },
            { id: "b", text: "打卡", kind: "recurring", recurrence: { mode: "cron", cron: "0 9 * * *", time: "09:00", human: "每天 09:00" } },
          ] },
          items: [], hidden: false, pinnedInDrawer: false,
          desktopLayout: { xPct: 0.2, yPct: 0.2, width: 320, height: 288 }, drawerOrder: 0,
        }}
        plugin={plugin}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );
    expect(screen.getByText("明天交材料")).toBeInTheDocument();
    expect(screen.getByText("打卡")).toBeInTheDocument();
    expect(screen.getByTestId("reminder-group-today")).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/__tests__/reminderBoard.test.tsx`
Expected: FAIL，`reminder-group-today` 不存在

- [ ] **Step 3: Write minimal implementation**

```json
// plugins/builtin.todo/manifest.json 的 contributes.cardTypes 追加
{
  "typeId": "reminder-board",
  "title": "提醒",
  "description": "按今天 / 明天 / 未来 7 天聚合待办与周期提醒",
  "entry": "",
  "rendering": "native",
  "defaultSize": { "width": 320, "height": 288 },
  "unique": true
}
```

```tsx
// src/components/BuiltinPluginCards.tsx 新增组件与分发
function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function ReminderBoardNativeCard({ card, onUpdateCard }: { card: CardInstance; onUpdateCard: (next: CardInstance) => void }) {
  const cfg = card.pluginConfig ?? {};
  const todos: TodoEntry[] = Array.isArray(cfg.todos) ? (cfg.todos as TodoEntry[]) : [];
  const today = startOfDay(new Date());

  const buckets = { today: [] as TodoEntry[], tomorrow: [] as TodoEntry[], week: [] as TodoEntry[], overdue: [] as TodoEntry[] };
  for (const todo of todos) {
    if (todo.kind === "recurring") {
      buckets.today.push(todo);
      continue;
    }
    if (!todo.remindAt) continue;
    const day = startOfDay(new Date(todo.remindAt));
    if (day < today) buckets.overdue.push(todo);
    else if (day === today) buckets.today.push(todo);
    else if (day === today + 86_400_000) buckets.tomorrow.push(todo);
    else if (day <= today + 7 * 86_400_000) buckets.week.push(todo);
  }

  const toggle = (todo: TodoEntry) => {
    const next = todos.map((t) => {
      if (t.id !== todo.id) return t;
      if (t.kind === "recurring") {
        const stamp = new Date().toISOString().slice(0, 10);
        return { ...t, lastDoneDate: t.lastDoneDate === stamp ? undefined : stamp };
      }
      return { ...t, done: !t.done };
    });
    onUpdateCard({ ...card, pluginConfig: { ...cfg, todos: next } });
  };

  /** 稍后提醒：写到 snoozedUntil，调度器取更晚的那个时间点 */
  const snooze = (todo: TodoEntry, minutes: number) => {
    const until = new Date(Date.now() + minutes * 60_000).toISOString();
    onUpdateCard({
      ...card,
      pluginConfig: { ...cfg, todos: todos.map((t) => (t.id === todo.id ? { ...t, snoozedUntil: until } : t)) },
    });
  };

  /** 今天跳过：周期条目写 lastDoneDate（当天不再提醒），一次性条目顺延到下一天同一时刻 */
  const skipToday = (todo: TodoEntry) => {
    const next = todos.map((t) => {
      if (t.id !== todo.id) return t;
      if (t.kind === "recurring") return { ...t, lastDoneDate: new Date().toISOString().slice(0, 10) };
      const base = t.remindAt ? new Date(t.remindAt) : new Date();
      base.setDate(base.getDate() + 1);
      return { ...t, remindAt: base.toISOString() };
    });
    onUpdateCard({ ...card, pluginConfig: { ...cfg, todos: next } });
  };

  const groups: Array<{ key: string; label: string; list: TodoEntry[] }> = [
    { key: "overdue", label: "已过期", list: buckets.overdue },
    { key: "today", label: "今天", list: buckets.today },
    { key: "tomorrow", label: "明天", list: buckets.tomorrow },
    { key: "week", label: "未来 7 天", list: buckets.week },
  ];

  return (
    <div className="h-full flex flex-col gap-1.5 min-h-0 overflow-y-auto">
      {groups.filter((g) => g.list.length > 0).map((group) => (
        <div key={group.key} data-testid={`reminder-group-${group.key}`} className="space-y-0.5">
          <div className="text-[10px] font-semibold text-[var(--td-text-muted)]">{group.label}</div>
          {group.list.map((todo) => (
            <div key={todo.id} className="flex items-center gap-1 px-2 py-1 rounded-lg td-surface-item border td-border-soft">
              <button type="button" onClick={() => toggle(todo)} className="flex-1 min-w-0 text-left text-[11px]">
                <span className={todo.done || todo.lastDoneDate === todayStamp() ? "line-through opacity-60" : ""}>{todo.text}</span>
                {todo.recurrence && <span className="ml-1 text-[9px] text-[var(--td-text-muted)]">{todo.recurrence.human}</span>}
              </button>
              <button
                type="button"
                data-testid={`reminder-snooze-${todo.id}`}
                title="稍后 10 分钟"
                onClick={() => snooze(todo, 10)}
                className="text-[9px] px-1 py-0.5 rounded-md td-surface-hover shrink-0"
              >
                稍后
              </button>
              {todo.kind === "recurring" && (
                <button
                  type="button"
                  data-testid={`reminder-skip-${todo.id}`}
                  title="今天跳过"
                  onClick={() => skipToday(todo)}
                  className="text-[9px] px-1 py-0.5 rounded-md td-surface-hover shrink-0"
                >
                  跳过
                </button>
              )}
            </div>
          ))}
        </div>
      ))}
      {todos.length === 0 && <div className="text-[11px] text-[var(--td-text-muted)]">今天没有需要提醒的事</div>}
    </div>
  );
}
```

分发处（`BuiltinPluginCard` 的 switch/映射里）新增一行：

```tsx
if (card.pluginTypeId === "reminder-board") return <ReminderBoardNativeCard card={card} onUpdateCard={onUpdateCard} />;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/__tests__/reminderBoard.test.tsx`
Expected: PASS（1 个用例）

- [ ] **Step 5: Commit**

```bash
git add plugins/builtin.todo/manifest.json src/components/BuiltinPluginCards.tsx \
  src/__tests__/reminderBoard.test.tsx src/shared/types.ts
git commit -m "feat(reminder): 新增提醒卡片视图"
```

---

## Task 8: 翻页几何（纯函数）

**Files:**
- Create: `src/shared/pagination.ts`
- Create: `src/__tests__/pagination.test.ts`

**Interfaces:**
- Produces:
  - `export function pageLayout(input: { paneLeftPx: number; paneRightPx: number; pageWidthPx: number; contentRightPx: number }): { pageCount: number; offsetFor: (page: number) => number }`
  - `export function splitterSnap(centerX: number, pageWidthPx: number, tolerancePx?: number): number`

- [ ] **Step 1: Write the failing test**

```ts
// src/__tests__/pagination.test.ts
import { describe, expect, it } from "vitest";
import { pageLayout, splitterSnap } from "../shared/pagination";

describe("pageLayout", () => {
  it("按内容总宽计算页数，至少一页", () => {
    const layout = pageLayout({ paneLeftPx: 800, paneRightPx: 1920, pageWidthPx: 1120, contentRightPx: 900 });
    expect(layout.pageCount).toBe(1);
    const wide = pageLayout({ paneLeftPx: 800, paneRightPx: 1920, pageWidthPx: 1120, contentRightPx: 3200 });
    expect(wide.pageCount).toBe(3);
  });

  it("偏移按页宽整页平移", () => {
    const layout = pageLayout({ paneLeftPx: 800, paneRightPx: 1920, pageWidthPx: 1120, contentRightPx: 3200 });
    expect(layout.offsetFor(0)).toBe(0);
    expect(layout.offsetFor(1)).toBe(-1120);
    expect(layout.offsetFor(5)).toBe(-(layout.pageCount - 1) * 1120);
  });
});

describe("splitterSnap", () => {
  it("落在页缝 ±24px 内时吸附到最近一侧", () => {
    expect(splitterSnap(1120 + 10, 1120)).toBe(1120);
    expect(splitterSnap(1120 - 10, 1120)).toBe(0);
    expect(splitterSnap(1120 + 40, 1120)).toBe(1120 + 40);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/__tests__/pagination.test.ts`
Expected: FAIL，模块不存在

- [ ] **Step 3: Write minimal implementation**

```ts
// src/shared/pagination.ts
const SNAP_TOLERANCE_PX = 24;

export interface PageLayoutInput {
  paneLeftPx: number;
  paneRightPx: number;
  pageWidthPx: number;
  contentRightPx: number;
}

export interface PageLayout {
  pageCount: number;
  offsetFor: (page: number) => number;
}

/** 计算右侧视口页数与每页平移偏移（卡片坐标不变，仅视图平移） */
export function pageLayout(input: PageLayoutInput): PageLayout {
  const { paneLeftPx, paneRightPx, contentRightPx } = input;
  const pageWidthPx = Math.max(1, input.pageWidthPx || paneRightPx - paneLeftPx);
  const contentWidth = Math.max(0, contentRightPx - paneLeftPx);
  const pageCount = Math.max(1, Math.ceil(contentWidth / pageWidthPx));
  return {
    pageCount,
    offsetFor: (page: number) => {
      const clamped = Math.min(Math.max(0, Math.floor(page)), pageCount - 1);
      return -clamped * pageWidthPx;
    },
  };
}

/** 骑缝吸附：卡片中心点落在页缝 ±tolerance 内时，吸到它当前所在的页 */
export function splitterSnap(centerX: number, pageWidthPx: number, tolerancePx = SNAP_TOLERANCE_PX): number {
  if (pageWidthPx <= 0) return centerX;
  const page = Math.floor(centerX / pageWidthPx);
  const boundary = (page + 1) * pageWidthPx;
  if (Math.abs(centerX - boundary) <= tolerancePx) {
    return centerX < boundary ? boundary - tolerancePx - 1 : boundary + tolerancePx + 1;
  }
  return centerX;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/__tests__/pagination.test.ts`
Expected: PASS（3 个用例）

- [ ] **Step 5: Commit**

```bash
git add src/shared/pagination.ts src/__tests__/pagination.test.ts
git commit -m "feat(layout): 视口翻页几何计算"
```

---

## Task 9: 翻页交互与左栏固定

**Files:**
- Create: `src/components/PageDots.tsx`
- Modify: `src/windows/DesktopApp.tsx`（右侧容器平移、滚轮/键盘、左栏边界夹取）
- Modify: `src/windows/DrawerApp.tsx`（抽屉同样支持页码点，无左栏固定）
- Create: `src/__tests__/pageDots.test.tsx`

**Interfaces:**
- Consumes: `pageLayout`、`splitterSnap`
- Produces: `<PageDots page pageCount onJump />`，`data-testid="page-dot-<i>"`

- [ ] **Step 1: Write the failing test**

```tsx
// src/__tests__/pageDots.test.tsx
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageDots } from "../components/PageDots";

afterEach(cleanup);

describe("PageDots", () => {
  it("渲染页码点并高亮当前页", () => {
    render(<PageDots page={1} pageCount={3} onJump={vi.fn()} />);
    expect(screen.getAllByRole("button")).toHaveLength(3);
    expect(screen.getByTestId("page-dot-1")).toHaveAttribute("aria-current", "page");
  });

  it("点击跳转到目标页", () => {
    const onJump = vi.fn();
    render(<PageDots page={0} pageCount={3} onJump={onJump} />);
    fireEvent.click(screen.getByTestId("page-dot-2"));
    expect(onJump).toHaveBeenCalledWith(2);
  });

  it("单页时不渲染", () => {
    const { container } = render(<PageDots page={0} pageCount={1} onJump={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/__tests__/pageDots.test.tsx`
Expected: FAIL，模块不存在

- [ ] **Step 3: Write minimal implementation**

```tsx
// src/components/PageDots.tsx
interface PageDotsProps {
  page: number;
  pageCount: number;
  onJump: (page: number) => void;
}

/** 右侧视口页码点：当前页拉长，单页时不渲染 */
export function PageDots({ page, pageCount, onJump }: PageDotsProps) {
  if (pageCount <= 1) {
    return null;
  }
  return (
    <div className="flex items-center justify-center gap-1.5 py-1" data-hit-region="card">
      {Array.from({ length: pageCount }, (_, index) => {
        const active = index === page;
        return (
          <button
            key={index}
            type="button"
            data-testid={`page-dot-${index}`}
            aria-label={`第 ${index + 1} 页`}
            aria-current={active ? "page" : undefined}
            onClick={() => onJump(index)}
            className={`h-1.5 rounded-full transition-all ${
              active ? "w-5 bg-[var(--td-accent)]" : "w-1.5 td-surface-hover"
            }`}
          />
        );
      })}
    </div>
  );
}
```

`DesktopApp.tsx` 接线（在渲染桌面卡片容器的位置）：

```tsx
// 1) 计算左栏与页宽
const organizer = cards.find((c) => !c.hidden && c.pluginTypeId === "desktop-organizer");
const paneLeftPx = organizer ? organizer.desktopLayout.xPct * viewportWidth + organizer.desktopLayout.width : 0;
const pageWidthPx = Math.max(320, viewportWidth - paneLeftPx);
const contentRightPx = Math.max(0, ...cards.filter((c) => !c.hidden).map((c) => (c.desktopLayout.xPct * viewportWidth) + c.desktopLayout.width));
const pages = pageLayout({ paneLeftPx, paneRightPx: viewportWidth, pageWidthPx, contentRightPx });
const [page, setPage] = useState(0);

// 2) 右侧容器平移（左栏容器不动）
<div style={{ transform: `translateX(${pages.offsetFor(page)}px)`, transition: "transform 220ms ease-out" }}>{/* 卡片列表 */}</div>

// 3) 页码点与键盘/滚轮
<PageDots page={page} pageCount={pages.pageCount} onJump={setPage} />
const lastFlipRef = useRef(0);
useEffect(() => {
  const onWheel = (e: WheelEvent) => {
    // 横向阈值 40px + 400ms 冷却，避免触控板一次滑动翻好几页
    if (Math.abs(e.deltaX) <= 40) return;
    const now = Date.now();
    if (now - lastFlipRef.current < 400) return;
    lastFlipRef.current = now;
    setPage((p) => Math.min(pages.pageCount - 1, Math.max(0, p + Math.sign(e.deltaX))));
  };
  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement)?.tagName === "INPUT") return;
    if (e.key === "PageDown") setPage((p) => Math.min(pages.pageCount - 1, p + 1));
    if (e.key === "PageUp") setPage((p) => Math.max(0, p - 1));
  };
  window.addEventListener("wheel", onWheel, { passive: true });
  window.addEventListener("keydown", onKey);
  return () => { window.removeEventListener("wheel", onWheel); window.removeEventListener("keydown", onKey); };
}, [pages.pageCount]);
```

拖拽落点吸附：在 `handleUpdateLayout` 持久化之前对 `x` 做一次夹取：

```tsx
const minX = paneLeftPx; // 左栏固定区右边界
const snappedCenter = splitterSnap((rect.xPct * viewportWidth) + rect.width / 2, pageWidthPx);
const nextX = Math.max(minX, snappedCenter - rect.width / 2);
onUpdateLayout(cardId, { ...rect, xPct: nextX / viewportWidth }, persist);
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/__tests__/pageDots.test.tsx && npx tsc --noEmit`
Expected: PASS + 类型检查通过

- [ ] **Step 5: Commit**

```bash
git add src/components/PageDots.tsx src/windows/DesktopApp.tsx src/windows/DrawerApp.tsx \
  src/__tests__/pageDots.test.tsx
git commit -m "feat(layout): 桌面视口翻页与左栏固定"
```

---

## 验收清单

- [ ] 新建「每天 09:00」周期提醒：待办卡周期 Tab 中出现，摘要显示「每天 09:00」
- [ ] 到点：系统 Toast 出现，点击唤起抽屉并定位条目
- [ ] 关闭系统通知：降级为卡片高亮 + 抽屉滑出
- [ ] 自然语言输入「每周一三五下午三点」：确认条显示「每周一三五 15:00」与下次触发；未点确认不落库
- [ ] 提醒卡：今天 / 明天 / 未来 7 天 / 已过期 分组正确；周期条目当天出现，勾选只影响当天
- [ ] 存在桌面整理卡时：左侧不动，右侧出现 2 页以上时页码点可翻页；滚轮与 PageUp/PageDown 生效
- [ ] 卡片拖到页缝附近被吸附，不会出现半张卡骑缝
- [ ] 六道门禁全绿
