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
/// 单条通用总线事件主题最大长度
const MAX_BUS_TOPIC_CHARS: usize = 80;
/// 通用总线事件载荷 JSON 字节上限
const MAX_BUS_PAYLOAD_BYTES: usize = 12 * 1024;
/// 通用事件收件箱保留上限（超出按最旧序号淘汰，控制 data.db 体积）
pub const MAX_INGRESS_EVENTS: usize = 500;
/// 单条规则一次展开的最大触发点数，防止极端 cron 拖垮查询
const MAX_EXPAND_PER_REMINDER: usize = 400;

/// 提交/更新一条提醒的入参
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderPut {
    pub producer_card_id: String,
    pub producer_plugin_id: Option<String>,
    pub source_entry_id: String,
    #[serde(default)]
    pub source_kind: Option<String>,
    #[serde(default)]
    pub source_name: Option<String>,
    #[serde(default)]
    pub open_target: Option<String>,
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
    #[serde(default)]
    pub open_target: Option<String>,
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
    pub source_kind: String,
    pub source_name: Option<String>,
    pub open_target: Option<String>,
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
    pub source_kind: String,
    pub source_name: Option<String>,
    pub open_target: Option<String>,
    pub title: String,
    pub kind: String,
    pub fire_at: Option<String>,
    pub recurrence: Option<String>,
    pub state: String,
    pub snoozed_until: Option<String>,
    /// 行级投递通道（未设置时为 None，回落到卡级 / 全局默认）
    pub delivery: Option<String>,
}

/// 写入通用事件收件箱的标准化载荷
#[derive(Debug, Clone)]
pub struct BusEventInput {
    pub topic: String,
    pub source_kind: String,
    pub source_id: String,
    pub source_name: Option<String>,
    pub idempotency_key: Option<String>,
    pub payload: serde_json::Value,
    pub open_target: Option<String>,
}

/// 持久化在 ingress_events 表中的总线事件记录（供任意卡片/插件实时订阅与离线回放）
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BusEventRecord {
    pub seq: i64,
    pub id: String,
    pub topic: String,
    pub source_kind: String,
    pub source_id: String,
    pub source_name: Option<String>,
    pub idempotency_key: Option<String>,
    pub payload: serde_json::Value,
    pub open_target: Option<String>,
    pub created_at: String,
}

/// 查询通用总线历史事件的条件
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BusEventQuery {
    pub topic_prefix: Option<String>,
    pub after_seq: Option<i64>,
    pub limit: Option<usize>,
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
  source_kind        TEXT NOT NULL DEFAULT 'card',
  source_name        TEXT,
  open_target        TEXT,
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
CREATE TABLE IF NOT EXISTS ingress_events (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  id              TEXT NOT NULL UNIQUE,
  topic           TEXT NOT NULL,
  source_kind     TEXT NOT NULL DEFAULT 'external',
  source_id       TEXT NOT NULL,
  source_name     TEXT,
  idempotency_key TEXT,
  payload_json    TEXT NOT NULL,
  open_target     TEXT,
  created_at      TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ingress_events_idem
  ON ingress_events(source_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ingress_events_topic_seq ON ingress_events(topic, seq);
";

fn ensure_column(
    conn: &Connection,
    table: &str,
    column: &str,
    col_def: &str,
) -> Result<(), String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| e.to_string())?;
    let existing: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    if !existing.iter().any(|name| name == column) {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {col_def}"),
            [],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn normalize_source_kind(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim) {
        Some("external") => "external",
        Some("plugin") => "plugin",
        _ => "card",
    }
}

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
        ensure_column(
            &conn,
            "reminders",
            "source_kind",
            "TEXT NOT NULL DEFAULT 'card'",
        )?;
        ensure_column(&conn, "reminders", "source_name", "TEXT")?;
        ensure_column(&conn, "reminders", "open_target", "TEXT")?;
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
        let source_kind = normalize_source_kind(put.source_kind.as_deref());
        let source_name = put
            .source_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(64).collect::<String>());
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
                   id, producer_card_id, producer_plugin_id, source_entry_id,
                   source_kind, source_name, open_target,
                   title, body, kind, fire_at, recurrence, state, payload, delivery, created_at, updated_at
                 ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,'active',?13,?14,?15,?15)
                 ON CONFLICT(producer_card_id, source_entry_id) DO UPDATE SET
                   source_kind = excluded.source_kind,
                   source_name = excluded.source_name,
                   open_target = excluded.open_target,
                   title = excluded.title,
                   body = excluded.body,
                   kind = excluded.kind,
                   fire_at = excluded.fire_at,
                   recurrence = excluded.recurrence,
                   payload = excluded.payload,
                   delivery = excluded.delivery,
                   state = 'active',
                   archived_at = NULL,
                   updated_at = excluded.updated_at",
                params![
                    id,
                    put.producer_card_id,
                    put.producer_plugin_id,
                    put.source_entry_id,
                    source_kind,
                    source_name,
                    put.open_target,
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
                   open_target = COALESCE(?8, open_target),
                   updated_at = ?9
                 WHERE id = ?1",
                params![
                    id,
                    patch.title,
                    patch.body,
                    patch.fire_at,
                    recurrence_text,
                    payload_text,
                    patch.delivery,
                    patch.open_target,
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
                "SELECT id, producer_card_id, source_entry_id, source_kind, source_name, open_target,
                        title, kind, fire_at, recurrence, state, delivery
                 FROM reminders WHERE state = 'active'",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(ReminderRecord {
                    id: row.get(0)?,
                    producer_card_id: row.get(1)?,
                    source_entry_id: row.get(2)?,
                    source_kind: row
                        .get::<_, Option<String>>(3)?
                        .unwrap_or_else(|| "card".into()),
                    source_name: row.get(4)?,
                    open_target: row.get(5)?,
                    title: row.get(6)?,
                    kind: row.get(7)?,
                    fire_at: row.get(8)?,
                    recurrence: row.get(9)?,
                    state: row.get(10)?,
                    snoozed_until: None,
                    delivery: row.get(11)?,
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

    /// 找出「已触发但还没有 done / skip / snooze」的全部触发点（按时间升序）。
    pub fn unhandled_fired_occurrences(&self, id: &str) -> Result<Vec<String>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT e.occurrence_at FROM reminder_events e
                 WHERE e.reminder_id = ?1 AND e.action = 'fired'
                   AND NOT EXISTS (
                     SELECT 1 FROM reminder_events h
                     WHERE h.reminder_id = e.reminder_id
                       AND h.occurrence_at = e.occurrence_at
                       AND h.action IN ('done', 'skip', 'snooze')
                   )
                 ORDER BY e.occurrence_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![id], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    /// 是否还存在「已触发但还没处理」的未归档提醒（用于启动/重启后恢复胶囊窗口）
    pub fn has_unhandled_fired(&self) -> Result<bool, String> {
        for record in self.active()? {
            if !self.unhandled_fired_occurrences(&record.id)?.is_empty() {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// 找出「已触发但还没有 done / skip / snooze」的最近一个触发点。
    ///
    /// 动作必须落在界面显示的那条触发点上；客户端若带错时间（例如用了 next_fire_at
    /// 或当前时间），事件就会写到另一个 occurrence_at 上，前端 pending 过滤仍认为
    /// 这条没处理，用户看到的就是「按钮点了没反应」。
    pub fn latest_unhandled_fired(&self, id: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT e.occurrence_at FROM reminder_events e
                 WHERE e.reminder_id = ?1 AND e.action = 'fired'
                   AND NOT EXISTS (
                     SELECT 1 FROM reminder_events h
                     WHERE h.reminder_id = e.reminder_id
                       AND h.occurrence_at = e.occurrence_at
                       AND h.action IN ('done', 'skip', 'snooze')
                   )
                 ORDER BY e.occurrence_at DESC LIMIT 1",
                params![id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    /// 把客户端给的 occurrence_at 校正到真实触发点：
    /// 给的串本身是已触发点时原样保留（提前 10 分钟处理也算），否则回退到最近的未处理触发点。
    pub fn resolve_action_occurrence(
        &self,
        id: &str,
        occurrence_at: &str,
    ) -> Result<String, String> {
        let is_fired: Option<i64> = self
            .conn
            .query_row(
                "SELECT 1 FROM reminder_events
                 WHERE reminder_id = ?1 AND occurrence_at = ?2 AND action = 'fired'",
                params![id, occurrence_at],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if is_fired.is_some() {
            return Ok(occurrence_at.to_string());
        }
        Ok(self
            .latest_unhandled_fired(id)?
            .unwrap_or_else(|| occurrence_at.to_string()))
    }

    /// 写入动作事件或切换暂停状态
    pub fn act(&mut self, act: ReminderAct) -> Result<ReminderView, String> {
        let now = Local::now().to_rfc3339();
        // done / skip / snooze 落到真实触发点，避免客户端时间点漂移导致「点了没反应」
        let act = match act.action.as_str() {
            "done" | "skip" | "snooze" => ReminderAct {
                occurrence_at: self.resolve_action_occurrence(&act.id, &act.occurrence_at)?,
                ..act
            },
            _ => act,
        };
        match act.action.as_str() {
            "done" | "skip" | "snooze" => {
                self.record_occurrence_action(
                    &act.id,
                    &act.occurrence_at,
                    &act.action,
                    &now,
                    act.note.as_deref(),
                )?;
                // 周期提醒漏处理多天时会累积多条未结清的 fired 事件；一次完成/跳过/稍后
                // 应把遗留的其它未处理 fired 一并结清，避免界面停留同一条导致要连点多次。
                let cleanup_action = if act.action == "snooze" {
                    "skip"
                } else {
                    act.action.as_str()
                };
                for stale_at in self.unhandled_fired_occurrences(&act.id)? {
                    if stale_at == act.occurrence_at {
                        continue;
                    }
                    self.record_occurrence_action(&act.id, &stale_at, cleanup_action, &now, None)?;
                }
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

    fn record_occurrence_action(
        &self,
        id: &str,
        occurrence_at: &str,
        action: &str,
        at: &str,
        note: Option<&str>,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO reminder_events (id, reminder_id, occurrence_at, action, at, note)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(reminder_id, occurrence_at, action)
                 DO UPDATE SET at = excluded.at, note = excluded.note",
                params![
                    format!("ev-{id}-{occurrence_at}-{action}"),
                    id,
                    occurrence_at,
                    action,
                    at,
                    note
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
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
                "SELECT id, producer_card_id, source_entry_id, source_kind, source_name, open_target,
                        title, body, kind, fire_at, recurrence, state, delivery
                 FROM reminders WHERE id = ?1",
                params![id],
                |row| {
                    let recurrence_text: Option<String> = row.get(10)?;
                    Ok(ReminderView {
                        id: row.get(0)?,
                        producer_card_id: row.get(1)?,
                        producer_entry_id: row.get(2)?,
                        source_kind: row
                            .get::<_, Option<String>>(3)?
                            .unwrap_or_else(|| "card".into()),
                        source_name: row.get(4)?,
                        open_target: row.get(5)?,
                        title: row.get(6)?,
                        body: row.get(7)?,
                        kind: row.get(8)?,
                        fire_at: row.get(9)?,
                        recurrence: recurrence_text.and_then(|raw| serde_json::from_str(&raw).ok()),
                        state: row.get(11)?,
                        delivery: row.get(12)?,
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

    /// 裁剪已完结（done/archived）的外部一次性提醒，防止外部高频接入长期膨胀 data.db
    pub fn prune_external_completed(&mut self, keep_limit: usize) -> Result<usize, String> {
        let stale_ids: Vec<String> = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT r.id FROM reminders r
                     WHERE r.source_kind = 'external'
                       AND r.kind = 'once'
                       AND (
                         r.state = 'archived'
                         OR EXISTS (
                           SELECT 1 FROM reminder_events e
                           WHERE e.reminder_id = r.id AND e.action IN ('done', 'skip')
                         )
                       )
                     ORDER BY r.updated_at DESC",
                )
                .map_err(|e| e.to_string())?;
            let ids: Vec<String> = stmt
                .query_map([], |row| row.get(0))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            ids.into_iter().skip(keep_limit).collect()
        };
        let count = stale_ids.len();
        for id in stale_ids {
            self.delete(&id)?;
        }
        Ok(count)
    }

    /// 写入通用事件收件箱并自动淘汰超出上限的最旧记录（供任意卡片/插件实时消费与休眠回放）
    pub fn upsert_bus_event(&mut self, input: BusEventInput) -> Result<BusEventRecord, String> {
        self.upsert_bus_event_with_cap(input, MAX_INGRESS_EVENTS)
    }

    /// 带显式保留上限的写入实现（便于单测验证环形淘汰行为）
    pub fn upsert_bus_event_with_cap(
        &mut self,
        input: BusEventInput,
        cap: usize,
    ) -> Result<BusEventRecord, String> {
        let topic = input.topic.trim().to_string();
        if topic.is_empty()
            || topic.chars().count() > MAX_BUS_TOPIC_CHARS
            || !topic
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        {
            return Err("topic 格式非法（仅允许字母、数字、.、_、-，长度 1~80）".to_string());
        }
        let source_id = input.source_id.trim().to_string();
        if source_id.is_empty() || source_id.chars().count() > 64 {
            return Err("source.id 长度必须在 1~64 字符之间".to_string());
        }
        let payload_json = serde_json::to_string(&input.payload).map_err(|e| e.to_string())?;
        if payload_json.len() > MAX_BUS_PAYLOAD_BYTES {
            return Err("事件 payload 超过 12KB 上限".to_string());
        }
        let source_kind = normalize_source_kind(Some(input.source_kind.as_str())).to_string();
        let source_name = input
            .source_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(64).collect::<String>());
        let idem = input
            .idempotency_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(128).collect::<String>());
        let now = Local::now().to_rfc3339();
        let event_id = format!("evt-{}", unique_suffix());

        // 若命中同 (source_id, idempotency_key)，删除旧行后重插以推进单调 seq 保证订阅增量游标可见更新
        if let Some(key) = idem.as_deref() {
            self.conn
                .execute(
                    "DELETE FROM ingress_events WHERE source_id = ?1 AND idempotency_key = ?2",
                    params![source_id, key],
                )
                .map_err(|e| e.to_string())?;
        }

        self.conn
            .execute(
                "INSERT INTO ingress_events (
                   id, topic, source_kind, source_id, source_name, idempotency_key,
                   payload_json, open_target, created_at
                 ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                params![
                    event_id,
                    topic,
                    source_kind,
                    source_id,
                    source_name,
                    idem,
                    payload_json,
                    input.open_target,
                    now
                ],
            )
            .map_err(|e| e.to_string())?;
        let seq = self.conn.last_insert_rowid();

        let effective_cap = cap.max(1);
        self.conn
            .execute(
                "DELETE FROM ingress_events
                 WHERE seq NOT IN (
                   SELECT seq FROM ingress_events ORDER BY seq DESC LIMIT ?1
                 )",
                params![effective_cap as i64],
            )
            .map_err(|e| e.to_string())?;

        Ok(BusEventRecord {
            seq,
            id: event_id,
            topic,
            source_kind,
            source_id,
            source_name,
            idempotency_key: idem,
            payload: input.payload,
            open_target: input.open_target,
            created_at: now,
        })
    }

    /// 按主题前缀与增量游标查询事件收件箱（支持任意卡片/插件补拉休眠期间消息）
    pub fn query_bus_events(&self, query: BusEventQuery) -> Result<Vec<BusEventRecord>, String> {
        let limit = query.limit.unwrap_or(50).clamp(1, 100);
        let after_seq = query.after_seq.unwrap_or(0).max(0);
        let prefix = query
            .topic_prefix
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "*");

        let mut stmt = self
            .conn
            .prepare(
                "SELECT seq, id, topic, source_kind, source_id, source_name, idempotency_key,
                        payload_json, open_target, created_at
                 FROM ingress_events
                 WHERE seq > ?1
                 ORDER BY seq ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![after_seq], |row| {
                let raw_payload: String = row.get(7)?;
                let payload = serde_json::from_str(&raw_payload).unwrap_or(serde_json::Value::Null);
                Ok(BusEventRecord {
                    seq: row.get(0)?,
                    id: row.get(1)?,
                    topic: row.get(2)?,
                    source_kind: row.get(3)?,
                    source_id: row.get(4)?,
                    source_name: row.get(5)?,
                    idempotency_key: row.get(6)?,
                    payload,
                    open_target: row.get(8)?,
                    created_at: row.get(9)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut matched: Vec<BusEventRecord> = Vec::new();
        for item in rows {
            let record = item.map_err(|e| e.to_string())?;
            if let Some(p) = prefix {
                if !topic_matches_pattern(&record.topic, p) {
                    continue;
                }
            }
            matched.push(record);
        }
        if matched.len() > limit {
            let start = matched.len() - limit;
            matched.drain(0..start);
        }
        Ok(matched)
    }
}

/// 匹配主题表达式：支持精确（`build.status`）与通配（`agent.*` / `agent.`）
pub fn topic_matches_pattern(topic: &str, pattern: &str) -> bool {
    let trimmed = pattern.trim();
    if trimmed.is_empty() || trimmed == "*" {
        return true;
    }
    if let Some(prefix) = trimmed.strip_suffix(".*") {
        topic == prefix || topic.starts_with(&format!("{prefix}."))
    } else if let Some(prefix) = trimmed.strip_suffix('*') {
        topic.starts_with(prefix)
    } else if trimmed.ends_with('.') {
        topic.starts_with(trimmed)
    } else {
        topic == trimmed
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
            source_kind: None,
            source_name: None,
            open_target: None,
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
    fn has_unhandled_fired_tracks_pending_fired_occurrences() {
        let mut store = store();
        let id = store.upsert(put("t1", "站会")).unwrap().id;
        assert!(!store.has_unhandled_fired().unwrap());
        store.mark_fired(&id, "2026-12-10T09:00:00+08:00").unwrap();
        assert!(store.has_unhandled_fired().unwrap());
        store
            .act(ReminderAct {
                id: id.clone(),
                occurrence_at: "2026-12-10T09:00:00+08:00".into(),
                action: "done".into(),
                note: None,
            })
            .unwrap();
        assert!(!store.has_unhandled_fired().unwrap());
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
    fn act_lands_on_latest_unhandled_fired_occurrence() {
        let mut store = store();
        let id = store.upsert(put("t1", "测试提醒")).unwrap().id;
        let fired_at = "2026-12-12T00:26:00+08:00";
        store.mark_fired(&id, fired_at).unwrap();

        // 客户端带错了时间（例如 next_fire_at 或当前时间）
        let view = store
            .act(ReminderAct {
                id: id.clone(),
                occurrence_at: "2026-12-12T00:31:00+08:00".into(),
                action: "done".into(),
                note: None,
            })
            .unwrap();

        let done: Vec<&str> = view
            .occurrences
            .iter()
            .filter(|item| item.state == "done")
            .map(|item| item.at.as_str())
            .collect();
        assert_eq!(done, vec![fired_at], "done 必须落在真正触发的那一点上");
        assert!(store.latest_unhandled_fired(&id).unwrap().is_none());
    }

    #[test]
    fn act_keeps_explicit_unfired_occurrence_for_early_actions() {
        let mut store = store();
        let id = store.upsert(put("t1", "提前完成")).unwrap().id;
        // 没有任何已触发事件：提前处理时保留客户端给的触发点
        let next = "2026-12-12T18:36:00+08:00";
        let view = store
            .act(ReminderAct {
                id: id.clone(),
                occurrence_at: next.into(),
                action: "skip".into(),
                note: None,
            })
            .unwrap();
        assert!(view
            .occurrences
            .iter()
            .any(|item| item.at == next && item.state == "skipped"));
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

    #[test]
    fn act_clears_all_accumulated_unhandled_fired_occurrences_in_one_click() {
        let mut store = store();
        let mut payload = put("r1", "每日签到");
        payload.kind = "recurring".into();
        let id = store.upsert(payload).unwrap().id;
        store.mark_fired(&id, "2026-12-12T11:00:00+08:00").unwrap();
        store.mark_fired(&id, "2026-12-13T11:00:00+08:00").unwrap();
        store.mark_fired(&id, "2026-12-14T11:00:00+08:00").unwrap();

        let view = store
            .act(ReminderAct {
                id: id.clone(),
                occurrence_at: "2026-12-14T11:00:00+08:00".into(),
                action: "done".into(),
                note: None,
            })
            .unwrap();

        assert!(store.latest_unhandled_fired(&id).unwrap().is_none());
        assert_eq!(
            view.occurrences
                .iter()
                .filter(|item| item.state == "done")
                .count(),
            3
        );
    }

    #[test]
    fn snooze_marks_latest_snoozed_and_skips_older_unhandled_fired() {
        let mut store = store();
        let mut payload = put("r2", "稍后签到");
        payload.kind = "recurring".into();
        let id = store.upsert(payload).unwrap().id;
        store.mark_fired(&id, "2026-12-13T09:30:00+08:00").unwrap();
        store.mark_fired(&id, "2026-12-14T09:30:00+08:00").unwrap();

        let snooze_until = "2026-12-14T09:40:00+08:00";
        let view = store
            .act(ReminderAct {
                id: id.clone(),
                occurrence_at: "2026-12-14T09:30:00+08:00".into(),
                action: "snooze".into(),
                note: Some(snooze_until.into()),
            })
            .unwrap();

        assert!(store.latest_unhandled_fired(&id).unwrap().is_none());
        assert!(view
            .occurrences
            .iter()
            .any(|item| item.at == "2026-12-14T09:30:00+08:00" && item.state == "snoozed"));
        assert!(view
            .occurrences
            .iter()
            .any(|item| item.at == "2026-12-13T09:30:00+08:00" && item.state == "skipped"));
        let due = store
            .due_snoozes("2026-12-14T09:35:00+08:00", "2026-12-14T09:45:00+08:00")
            .unwrap();
        assert_eq!(due, vec![(id, snooze_until.to_string())]);
    }

    #[test]
    fn migrates_legacy_reminders_table_and_handles_external_metadata() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE reminders (
               id TEXT PRIMARY KEY,
               producer_card_id TEXT NOT NULL,
               producer_plugin_id TEXT,
               source_entry_id TEXT NOT NULL,
               title TEXT NOT NULL,
               body TEXT,
               kind TEXT NOT NULL,
               fire_at TEXT,
               recurrence TEXT,
               state TEXT NOT NULL DEFAULT 'active',
               paused_at TEXT,
               archived_at TEXT,
               payload TEXT,
               delivery TEXT,
               created_at TEXT NOT NULL,
               updated_at TEXT NOT NULL,
               UNIQUE (producer_card_id, source_entry_id)
             );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO reminders (id, producer_card_id, source_entry_id, title, kind, state, created_at, updated_at)
             VALUES ('old-1', 'c1', 'e1', '旧提醒', 'once', 'active', '2026-12-01T09:00:00Z', '2026-12-01T09:00:00Z')",
            [],
        )
        .unwrap();

        let mut store = ReminderStore::init(conn).unwrap();
        let legacy = store.query(ReminderQuery::default()).unwrap();
        assert_eq!(legacy.len(), 1);
        assert_eq!(legacy[0].source_kind, "card");
        assert_eq!(legacy[0].source_name, None);

        store
            .upsert(ReminderPut {
                producer_card_id: "ext:agent-1".into(),
                producer_plugin_id: None,
                source_entry_id: "job-99".into(),
                source_kind: Some("external".into()),
                source_name: Some("AI Coding Agent".into()),
                open_target: Some("https://example.com/report".into()),
                title: "任务完成".into(),
                body: Some("全量回归通过".into()),
                kind: "once".into(),
                fire_at: Some("2026-12-16T10:00:00+08:00".into()),
                recurrence: None,
                payload: None,
                delivery: Some("capsule".into()),
            })
            .unwrap();

        let rows = store.query(ReminderQuery::default()).unwrap();
        let ext = rows
            .iter()
            .find(|r| r.producer_entry_id == "job-99")
            .unwrap();
        assert_eq!(ext.source_kind, "external");
        assert_eq!(ext.source_name.as_deref(), Some("AI Coding Agent"));
        assert_eq!(
            ext.open_target.as_deref(),
            Some("https://example.com/report")
        );
    }

    #[test]
    fn bus_events_enforce_ring_cap_idempotency_and_topic_filters() {
        let mut store = store();
        let e1 = store
            .upsert_bus_event_with_cap(
                BusEventInput {
                    topic: "agent.progress".into(),
                    source_kind: "external".into(),
                    source_id: "agent".into(),
                    source_name: Some("Agent".into()),
                    idempotency_key: Some("k1".into()),
                    payload: serde_json::json!({ "pct": 20 }),
                    open_target: None,
                },
                3,
            )
            .unwrap();
        let e1_updated = store
            .upsert_bus_event_with_cap(
                BusEventInput {
                    topic: "agent.progress".into(),
                    source_kind: "external".into(),
                    source_id: "agent".into(),
                    source_name: Some("Agent".into()),
                    idempotency_key: Some("k1".into()),
                    payload: serde_json::json!({ "pct": 100 }),
                    open_target: None,
                },
                3,
            )
            .unwrap();
        assert!(e1_updated.seq > e1.seq);

        for idx in 0..4 {
            store
                .upsert_bus_event_with_cap(
                    BusEventInput {
                        topic: if idx % 2 == 0 {
                            "build.status".into()
                        } else {
                            "agent.done".into()
                        },
                        source_kind: "external".into(),
                        source_id: "ci".into(),
                        source_name: None,
                        idempotency_key: Some(format!("job-{idx}")),
                        payload: serde_json::json!({ "idx": idx }),
                        open_target: None,
                    },
                    3,
                )
                .unwrap();
        }

        let all = store.query_bus_events(BusEventQuery::default()).unwrap();
        assert_eq!(all.len(), 3, "环形收件箱超过上限 3 应自动淘汰最旧记录");

        let agent_only = store
            .query_bus_events(BusEventQuery {
                topic_prefix: Some("agent.*".into()),
                after_seq: None,
                limit: None,
            })
            .unwrap();
        assert_eq!(agent_only.len(), 2);
        assert!(agent_only.iter().all(|e| e.topic.starts_with("agent.")));

        assert!(topic_matches_pattern("agent.done", "agent.*"));
        assert!(topic_matches_pattern("agent", "agent.*"));
        assert!(!topic_matches_pattern("agentic.done", "agent.*"));
    }

    #[test]
    fn prune_external_completed_keeps_active_and_caps_finished_rows() {
        let mut store = store();
        for idx in 0..4 {
            let outcome = store
                .upsert(ReminderPut {
                    producer_card_id: "ext:ci".into(),
                    producer_plugin_id: None,
                    source_entry_id: format!("done-{idx}"),
                    source_kind: Some("external".into()),
                    source_name: Some("CI".into()),
                    open_target: None,
                    title: format!("完成 {idx}"),
                    body: None,
                    kind: "once".into(),
                    fire_at: Some("2026-12-16T09:00:00+08:00".into()),
                    recurrence: None,
                    payload: None,
                    delivery: None,
                })
                .unwrap();
            let occ = "2026-12-16T09:00:00+08:00".to_string();
            store.mark_fired(&outcome.id, &occ).unwrap();
            store
                .act(ReminderAct {
                    id: outcome.id,
                    occurrence_at: occ,
                    action: "done".into(),
                    note: None,
                })
                .unwrap();
        }
        store
            .upsert(ReminderPut {
                producer_card_id: "ext:ci".into(),
                producer_plugin_id: None,
                source_entry_id: "active-1".into(),
                source_kind: Some("external".into()),
                source_name: Some("CI".into()),
                open_target: None,
                title: "仍在执行".into(),
                body: None,
                kind: "once".into(),
                fire_at: Some("2026-12-16T12:00:00+08:00".into()),
                recurrence: None,
                payload: None,
                delivery: None,
            })
            .unwrap();

        let removed = store.prune_external_completed(1).unwrap();
        assert_eq!(removed, 3);
        let remaining = store.query(ReminderQuery::default()).unwrap();
        assert_eq!(remaining.len(), 2);
        assert!(remaining.iter().any(|r| r.producer_entry_id == "active-1"));
    }
}
