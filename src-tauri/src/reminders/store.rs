// 提醒服务存储：reminders（规则）+ reminder_events（事件流水）两张表
//
// 设计要点：
// - `reminders` 是提醒的唯一事实源，一张行 = 一条规则（一次性或周期）
// - `reminder_events` 只追加，记录 fired / done / skip / snooze；
//   「本次是否已处理」全部由事件推导，因此重启后不会重复提醒
// - 幂等键是 (producer_card_id, source_entry_id)：同一来源永远只有一行
use super::model::{next_fire_at, Recurrence, ReminderItem};
use chrono::{DateTime, Duration, Local};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;

/// 标题长度上限（字符数）
const MAX_TITLE: usize = 200;
/// payload 序列化后的字节上限
const MAX_PAYLOAD: usize = 4096;
/// 单条规则一次展开的最大触发点数，防止极端 cron 拖垮查询
const MAX_EXPAND_PER_REMINDER: usize = 400;

/// 提交/更新一条提醒的入参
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

/// 局部修改（日历拖拽改期只动 fire_at）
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

/// 查询条件：区间用于日历，来源用于卡片面板
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderQuery {
    pub from: Option<String>,
    pub to: Option<String>,
    pub producer_card_id: Option<String>,
    pub include_archived: Option<bool>,
}

/// 完成 / 跳过 / 稍后 / 暂停 / 恢复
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

/// 调度器用的扁平记录
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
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
    /// 行级投递通道（未设置时为 None，回落到卡级 / 全局默认）
    pub delivery: Option<String>,
}

impl ReminderRecord {
    /// 转成时间模型可消费的条目
    pub fn to_item(&self) -> ReminderItem {
        ReminderItem {
            card_id: self.producer_card_id.clone(),
            entry_id: self.source_entry_id.clone(),
            title: self.title.clone(),
            kind: self.kind.clone(),
            remind_at: self.fire_at.clone(),
            recurrence: self
                .recurrence
                .as_deref()
                .and_then(|raw| serde_json::from_str::<Recurrence>(raw).ok()),
            last_done_date: None,
            snoozed_until: self.snoozed_until.clone(),
        }
    }
}

/// 日历展开出来的一个触发点
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExpandedOccurrence {
    pub reminder_id: String,
    pub producer_card_id: String,
    pub producer_entry_id: String,
    pub title: String,
    pub at: String,
    pub state: String,
    pub recurring: bool,
}

pub struct ReminderStore {
    conn: Connection,
}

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

    /// 单测用内存库
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Self, String> {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;",
        )
        .map_err(|e| e.to_string())?;
        conn.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
        Ok(Self { conn })
    }

    /// 提交或更新：按 (card, entry) 幂等，重复提交只覆盖内容
    pub fn upsert(&mut self, put: ReminderPut) -> Result<UpsertOutcome, String> {
        if put.title.trim().is_empty() || put.title.chars().count() > MAX_TITLE {
            return Err(format!("标题长度必须在 1~{MAX_TITLE} 字符之间"));
        }
        if put.kind != "once" && put.kind != "recurring" {
            return Err("kind 只能是 once 或 recurring".to_string());
        }
        let payload_text = put.payload.as_ref().map(|value| value.to_string());
        if payload_text
            .as_ref()
            .is_some_and(|text| text.len() > MAX_PAYLOAD)
        {
            return Err("payload 超过 4KB 上限".to_string());
        }
        let recurrence_text = put.recurrence.as_ref().map(|value| value.to_string());
        let now = Local::now().to_rfc3339();

        let existing: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM reminders WHERE producer_card_id = ?1 AND source_entry_id = ?2",
                params![put.producer_card_id, put.source_entry_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let id = match existing {
            Some(id) => id,
            None => format!("rem-{}", unique_suffix()),
        };

        self.conn
            .execute(
                "INSERT INTO reminders (
                   id, producer_card_id, producer_plugin_id, source_entry_id, title, body,
                   kind, fire_at, recurrence, state, payload, delivery, created_at, updated_at
                 ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'active',?10,?11,?12,?12)
                 ON CONFLICT(producer_card_id, source_entry_id) DO UPDATE SET
                   title = excluded.title,
                   body = excluded.body,
                   kind = excluded.kind,
                   fire_at = excluded.fire_at,
                   recurrence = excluded.recurrence,
                   payload = excluded.payload,
                   delivery = excluded.delivery,
                   updated_at = excluded.updated_at",
                params![
                    id,
                    put.producer_card_id,
                    put.producer_plugin_id,
                    put.source_entry_id,
                    put.title,
                    put.body,
                    put.kind,
                    put.fire_at,
                    recurrence_text,
                    payload_text,
                    put.delivery,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;

        let item = self.item_for(&id)?;
        Ok(UpsertOutcome {
            id,
            next_fire_at: next_fire_at(&item, Local::now()).map(|dt| dt.to_rfc3339()),
        })
    }

    /// 局部修改；字段缺省表示保持原值
    pub fn patch(&mut self, id: &str, patch: ReminderPatch) -> Result<ReminderView, String> {
        if let Some(title) = patch.title.as_deref() {
            if title.trim().is_empty() || title.chars().count() > MAX_TITLE {
                return Err(format!("标题长度必须在 1~{MAX_TITLE} 字符之间"));
            }
        }
        let now = Local::now().to_rfc3339();
        let recurrence_text = patch.recurrence.as_ref().map(|value| value.to_string());
        let payload_text = patch.payload.as_ref().map(|value| value.to_string());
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
                    recurrence_text,
                    payload_text,
                    patch.delivery,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
        self.view_by_id(id)
    }

    /// 调度器用：所有 active 规则
    pub fn active(&self) -> Result<Vec<ReminderRecord>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, producer_card_id, source_entry_id, title, kind, fire_at, recurrence, state, delivery
                 FROM reminders WHERE state = 'active'",
            )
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
                    delivery: row.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    /// 写 fired 事件；返回 false 表示这个触发点已经发过（重启后依然幂等）
    pub fn mark_fired(&self, id: &str, occurrence_at: &str) -> Result<bool, String> {
        let now = Local::now().to_rfc3339();
        let affected = self
            .conn
            .execute(
                "INSERT OR IGNORE INTO reminder_events (id, reminder_id, occurrence_at, action, at)
                 VALUES (?1, ?2, ?3, 'fired', ?4)",
                params![
                    format!("ev-{}-{}", id, occurrence_at),
                    id,
                    occurrence_at,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(affected > 0)
    }

    /// 该触发点最近一次动作（fired / done / skip / snooze）
    pub fn occurrence_action(
        &self,
        id: &str,
        occurrence_at: &str,
    ) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT action FROM reminder_events
                 WHERE reminder_id = ?1 AND occurrence_at = ?2
                 ORDER BY at DESC LIMIT 1",
                params![id, occurrence_at],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    /// 如存在未到期的「稍后」，返回它的目标时刻
    pub fn snooze_target(&self, id: &str, occurrence_at: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT note FROM reminder_events
                 WHERE reminder_id = ?1 AND occurrence_at = ?2 AND action = 'snooze'
                 ORDER BY at DESC LIMIT 1",
                params![id, occurrence_at],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten()
            .map_or(Ok(None), |note| Ok(Some(note)))
    }

    /// 已到点的「稍后」目标：返回 (提醒 id, 目标时刻)
    pub fn due_snoozes(&self, from: &str, to: &str) -> Result<Vec<(String, String)>, String> {
        // note 里可能同时存在 UTC（...Z，前端写入）与本地偏移（...+08:00，后端写入）两种 RFC3339，
        // SQL 里做字符串区间比较会把东八区的 snooze 全部漏掉，所以候选交给 Rust 解析后比较。
        let lower = match chrono::DateTime::parse_from_rfc3339(from) {
            Ok(value) => value.timestamp(),
            Err(_) => return Ok(Vec::new()),
        };
        let upper = match chrono::DateTime::parse_from_rfc3339(to) {
            Ok(value) => value.timestamp(),
            Err(_) => return Ok(Vec::new()),
        };
        let mut stmt = self
            .conn
            .prepare(
                "SELECT e.reminder_id, e.note FROM reminder_events e
                 JOIN reminders r ON r.id = e.reminder_id
                 WHERE e.action = 'snooze' AND r.state = 'active'
                   AND NOT EXISTS (
                     SELECT 1 FROM reminder_events f
                     WHERE f.reminder_id = e.reminder_id AND f.occurrence_at = e.note AND f.action = 'fired'
                   )",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut due = Vec::new();
        for row in rows {
            let (reminder_id, note) = row.map_err(|e| e.to_string())?;
            if let Ok(parsed) = chrono::DateTime::parse_from_rfc3339(&note) {
                let stamp = parsed.timestamp();
                if stamp >= lower && stamp <= upper {
                    due.push((reminder_id, note));
                }
            }
        }
        Ok(due)
    }

    /// 删除单条（物理删，事件一起清）
    pub fn delete(&mut self, id: &str) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM reminder_events WHERE reminder_id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
        self.conn
            .execute("DELETE FROM reminders WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// 按来源清理：带 entry 物理删该条；不带 entry 整卡归档（停提醒、留历史）
    pub fn archive_by_source(
        &mut self,
        card_id: &str,
        entry_id: Option<&str>,
    ) -> Result<usize, String> {
        match entry_id {
            Some(entry) => {
                let ids: Vec<String> = {
                    let mut stmt = self
                        .conn
                        .prepare("SELECT id FROM reminders WHERE producer_card_id = ?1 AND source_entry_id = ?2")
                        .map_err(|e| e.to_string())?;
                    let rows = stmt
                        .query_map(params![card_id, entry], |row| row.get(0))
                        .map_err(|e| e.to_string())?;
                    rows.collect::<Result<Vec<_>, _>>()
                        .map_err(|e| e.to_string())?
                };
                for id in &ids {
                    self.conn
                        .execute(
                            "DELETE FROM reminder_events WHERE reminder_id = ?1",
                            params![id],
                        )
                        .map_err(|e| e.to_string())?;
                }
                self.conn
                    .execute(
                        "DELETE FROM reminders WHERE producer_card_id = ?1 AND source_entry_id = ?2",
                        params![card_id, entry],
                    )
                    .map_err(|e| e.to_string())?;
                Ok(ids.len())
            }
            None => {
                let now = Local::now().to_rfc3339();
                self.conn
                    .execute(
                        "UPDATE reminders SET state = 'archived', archived_at = ?2, updated_at = ?2
                         WHERE producer_card_id = ?1 AND state != 'archived'",
                        params![card_id, now],
                    )
                    .map_err(|e| e.to_string())
            }
        }
    }

    /// 卡片面板 / 胶囊用的列表
    pub fn query(&self, query: ReminderQuery) -> Result<Vec<ReminderView>, String> {
        let mut sql = String::from("SELECT id FROM reminders WHERE 1 = 1");
        if !query.include_archived.unwrap_or(false) {
            sql.push_str(" AND state != 'archived'");
        }
        if query.producer_card_id.is_some() {
            sql.push_str(" AND producer_card_id = ?1");
        }
        sql.push_str(" ORDER BY created_at ASC");

        let ids: Vec<String> = {
            let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
            let rows = match query.producer_card_id.as_deref() {
                Some(card_id) => stmt
                    .query_map(params![card_id], |row| row.get(0))
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<String>, _>>(),
                None => stmt
                    .query_map([], |row| row.get(0))
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<String>, _>>(),
            };
            rows.map_err(|e| e.to_string())?
        };

        ids.iter().map(|id| self.view_by_id(id)).collect()
    }

    /// 展开区间内的触发点（日历用）
    pub fn expand(
        &self,
        from: DateTime<Local>,
        to: DateTime<Local>,
    ) -> Result<Vec<ExpandedOccurrence>, String> {
        let mut out = Vec::new();
        for record in self.active()? {
            let item = record.to_item();
            if record.kind == "once" {
                if let Some(at) = record.fire_at.as_deref() {
                    if let Ok(dt) = DateTime::parse_from_rfc3339(at) {
                        let dt = dt.with_timezone(&Local);
                        if dt >= from && dt <= to {
                            out.push(self.expanded(&record, dt.to_rfc3339(), false)?);
                        }
                    }
                }
                continue;
            }
            let mut cursor = from - Duration::minutes(1);
            for _ in 0..MAX_EXPAND_PER_REMINDER {
                let Some(next) = next_fire_at(&item, cursor) else {
                    break;
                };
                if next > to {
                    break;
                }
                if next >= from {
                    out.push(self.expanded(&record, next.to_rfc3339(), true)?);
                }
                cursor = next;
            }
        }
        out.sort_by(|a, b| a.at.cmp(&b.at));
        Ok(out)
    }

    fn expanded(
        &self,
        record: &ReminderRecord,
        at: String,
        recurring: bool,
    ) -> Result<ExpandedOccurrence, String> {
        let state = match self.occurrence_action(&record.id, &at)? {
            Some(action) => match action.as_str() {
                "done" => "done",
                "skip" => "skipped",
                "snooze" => "snoozed",
                _ => "fired",
            }
            .to_string(),
            None => "pending".to_string(),
        };
        Ok(ExpandedOccurrence {
            reminder_id: record.id.clone(),
            producer_card_id: record.producer_card_id.clone(),
            producer_entry_id: record.source_entry_id.clone(),
            title: record.title.clone(),
            at,
            state,
            recurring,
        })
    }

    /// 写入动作事件或切换暂停状态
    pub fn act(&mut self, act: ReminderAct) -> Result<ReminderView, String> {
        let now = Local::now().to_rfc3339();
        match act.action.as_str() {
            "done" | "skip" | "snooze" => {
                self.conn
                    .execute(
                        "INSERT INTO reminder_events (id, reminder_id, occurrence_at, action, at, note)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                         ON CONFLICT(reminder_id, occurrence_at, action)
                         DO UPDATE SET at = excluded.at, note = excluded.note",
                        params![
                            format!("ev-{}-{}-{}", act.id, act.occurrence_at, act.action),
                            act.id,
                            act.occurrence_at,
                            act.action,
                            now,
                            act.note
                        ],
                    )
                    .map_err(|e| e.to_string())?;
            }
            "pause" | "resume" => {
                let paused = act.action == "pause";
                let updated_at = now.clone();
                self.conn
                    .execute(
                        "UPDATE reminders SET state = ?1, paused_at = ?2, updated_at = ?3 WHERE id = ?4",
                        params![
                            if paused { "paused" } else { "active" },
                            if paused { Some(now) } else { None },
                            updated_at,
                            act.id
                        ],
                    )
                    .map_err(|e| e.to_string())?;
            }
            other => return Err(format!("未知动作: {other}")),
        }
        self.view_by_id(&act.id)
    }

    fn item_for(&self, id: &str) -> Result<ReminderItem, String> {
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
            recurrence: recurrence_text
                .and_then(|raw| serde_json::from_str::<Recurrence>(&raw).ok()),
            last_done_date: None,
            snoozed_until: None,
        })
    }

    fn view_by_id(&self, id: &str) -> Result<ReminderView, String> {
        let mut view = self
            .conn
            .query_row(
                "SELECT id, producer_card_id, source_entry_id, title, body, kind, fire_at,
                        recurrence, state, delivery
                 FROM reminders WHERE id = ?1",
                params![id],
                |row| {
                    let recurrence_text: Option<String> = row.get(7)?;
                    Ok(ReminderView {
                        id: row.get(0)?,
                        producer_card_id: row.get(1)?,
                        producer_entry_id: row.get(2)?,
                        title: row.get(3)?,
                        body: row.get(4)?,
                        kind: row.get(5)?,
                        fire_at: row.get(6)?,
                        recurrence: recurrence_text.and_then(|raw| serde_json::from_str(&raw).ok()),
                        state: row.get(8)?,
                        delivery: row.get(9)?,
                        next_fire_at: None,
                        occurrences: Vec::new(),
                        error: None,
                    })
                },
            )
            .map_err(|e| e.to_string())?;

        let item = self.item_for(id)?;
        view.next_fire_at = next_fire_at(&item, Local::now()).map(|dt| dt.to_rfc3339());
        view.occurrences = self.events_for(id)?;
        Ok(view)
    }

    fn events_for(&self, id: &str) -> Result<Vec<OccurrenceView>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT occurrence_at, action, note FROM reminder_events
                 WHERE reminder_id = ?1 ORDER BY occurrence_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![id], |row| {
                let action: String = row.get(1)?;
                Ok(OccurrenceView {
                    at: row.get(0)?,
                    state: match action.as_str() {
                        "done" => "done",
                        "skip" => "skipped",
                        "snooze" => "snoozed",
                        _ => "fired",
                    }
                    .to_string(),
                    snooze_until: row.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }
}

/// 简易唯一后缀：时间戳纳秒 + 进程内计数，避免引入 uuid 依赖
fn unique_suffix() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{nanos:x}{seq:x}")
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let mut store = store();
        let first = store.upsert(put("t1", "站会")).unwrap();
        let second = store.upsert(put("t1", "站会（改名）")).unwrap();
        assert_eq!(first.id, second.id, "同一来源应复用同一 id");
        let rows = store.query(ReminderQuery::default()).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].title, "站会（改名）");
    }

    #[test]
    fn fired_event_is_unique_per_occurrence() {
        let mut store = store();
        let id = store.upsert(put("t1", "站会")).unwrap().id;
        assert!(store.mark_fired(&id, "2026-12-10T09:00:00+08:00").unwrap());
        assert!(!store.mark_fired(&id, "2026-12-10T09:00:00+08:00").unwrap());
    }

    #[test]
    fn archive_by_source_hides_rows_from_default_query() {
        let mut store = store();
        let id = store.upsert(put("t1", "站会")).unwrap().id;
        assert_eq!(store.archive_by_source("card-todo", None).unwrap(), 1);
        assert!(store.query(ReminderQuery::default()).unwrap().is_empty());
        let with_archived = store
            .query(ReminderQuery {
                include_archived: Some(true),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(with_archived.len(), 1);
        assert_eq!(with_archived[0].id, id);
    }

    #[test]
    fn delete_entry_source_removes_row_and_events() {
        let mut store = store();
        let id = store.upsert(put("t1", "站会")).unwrap().id;
        store.mark_fired(&id, "2026-12-10T09:00:00+08:00").unwrap();
        assert_eq!(store.archive_by_source("card-todo", Some("t1")).unwrap(), 1);
        assert!(store.query(ReminderQuery::default()).unwrap().is_empty());
    }

    #[test]
    fn rejects_title_longer_than_limit() {
        let mut store = store();
        let mut payload = put("t1", "站会");
        payload.title = "长".repeat(MAX_TITLE + 1);
        assert!(store.upsert(payload).is_err());
    }

    #[test]
    fn done_action_is_visible_in_query() {
        let mut store = store();
        let id = store.upsert(put("t1", "站会")).unwrap().id;
        store
            .act(ReminderAct {
                id: id.clone(),
                occurrence_at: "2026-12-10T09:00:00+08:00".into(),
                action: "done".into(),
                note: None,
            })
            .unwrap();
        let rows = store.query(ReminderQuery::default()).unwrap();
        assert_eq!(rows[0].occurrences[0].state, "done");
    }

    #[test]
    fn pause_and_resume_flip_state() {
        let mut store = store();
        let id = store.upsert(put("t1", "站会")).unwrap().id;
        store
            .act(ReminderAct {
                id: id.clone(),
                occurrence_at: String::new(),
                action: "pause".into(),
                note: None,
            })
            .unwrap();
        assert_eq!(store.view_by_id(&id).unwrap().state, "paused");
        store
            .act(ReminderAct {
                id: id.clone(),
                occurrence_at: String::new(),
                action: "resume".into(),
                note: None,
            })
            .unwrap();
        assert_eq!(store.view_by_id(&id).unwrap().state, "active");
    }

    #[test]
    fn expand_returns_recurring_occurrences_in_range() {
        let mut store = store();
        let mut payload = put("r1", "打卡");
        payload.kind = "recurring".into();
        payload.fire_at = None;
        payload.recurrence = Some(serde_json::json!({
            "mode": "cron", "cron": "0 9 * * *", "time": "09:00", "human": "每天 09:00"
        }));
        store.upsert(payload).unwrap();
        let from = Local::now();
        let to = from + Duration::days(3);
        let expanded = store.expand(from, to).unwrap();
        assert_eq!(expanded.len(), 3, "三天应展开出三个触发点");
        assert!(expanded.iter().all(|item| item.recurring));
    }
}
