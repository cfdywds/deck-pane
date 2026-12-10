// 提醒的时间模型：周期规则、条目结构，以及「下次触发 / 本次是否到点」计算
use chrono::{DateTime, Duration, Local, NaiveDate, NaiveTime, TimeZone, Timelike};
use serde::{Deserialize, Serialize};

/// 「每 N 天」的嵌套参数，与前端持久化结构一致
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EveryNInner {
    pub n: u32,
    pub anchor: String,
}

/// 周期规则，字段名与前端持久化结构（`src/shared/reminderTypes.ts`）完全对齐：
/// - cron：`{ "mode": "cron", "cron": "0 9 * * *", "time": "09:00", "human": "每天 09:00" }`
/// - everyN：`{ "mode": "everyN", "everyN": { "n": 3, "anchor": "2026-12-03" }, "time": "20:00" }`
///
/// 未声明的字段（如 `human`）由 serde 默认忽略，不得改成 `deny_unknown_fields`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum Recurrence {
    Cron {
        cron: String,
        #[serde(default)]
        time: Option<String>,
    },
    EveryN {
        #[serde(rename = "everyN")]
        every_n: EveryNInner,
        #[serde(default)]
        time: Option<String>,
    },
}

/// 一条提醒计划（由 `card.pluginConfig.todos` 派生，不落新表）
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
    /// 测试与内部构造：cron 周期条目
    pub fn recurring(title: &str, expr: &str) -> Self {
        Self {
            card_id: "c".into(),
            entry_id: "e".into(),
            title: title.into(),
            kind: "recurring".into(),
            remind_at: None,
            recurrence: Some(Recurrence::Cron {
                cron: expr.into(),
                time: None,
            }),
            last_done_date: None,
            snoozed_until: None,
        }
    }

    /// 测试与内部构造：「每 N 天」周期条目
    pub fn every_n(title: &str, n: u32, anchor: &str, time: &str) -> Self {
        Self {
            card_id: "c".into(),
            entry_id: "e".into(),
            title: title.into(),
            kind: "recurring".into(),
            remind_at: None,
            recurrence: Some(Recurrence::EveryN {
                every_n: EveryNInner {
                    n,
                    anchor: anchor.into(),
                },
                time: Some(time.into()),
            }),
            last_done_date: None,
            snoozed_until: None,
        }
    }

    /// 稍后提醒时间；非法字符串按「未稍后」处理
    fn snooze_until(&self) -> Option<DateTime<Local>> {
        self.snoozed_until
            .as_deref()
            .and_then(|raw| DateTime::parse_from_rfc3339(raw).ok())
            .map(|dt| dt.with_timezone(&Local))
    }
}

/// 抹掉秒与纳秒，统一到分钟粒度，避免同一次触发因秒数不同被算成两次
fn floor_minute(dt: DateTime<Local>) -> DateTime<Local> {
    dt - Duration::seconds(i64::from(dt.second()))
        - Duration::nanoseconds(i64::from(dt.nanosecond()))
}

/// 把前端保存的 5 字段 cron（分 时 日 月 周）补成 `cron` crate 要求的 6 字段（补 0 秒）
///
/// `cron` crate 的表达式从「秒」开始（6/7 字段），而界面与计划约定是 5 字段，
/// 解析前统一补秒，避免两套字段数约定漂移。
fn normalize_cron(expr: &str) -> String {
    let fields: Vec<&str> = expr.split_whitespace().collect();
    if fields.len() == 5 {
        return format!("0 {}", fields.join(" "));
    }
    fields.join(" ")
}

/// 解析 cron 表达式并求严格晚于 now 的下一次触发（字段按传入时区解释，即本地时间）
pub fn next_cron(expr: &str, now: DateTime<Local>) -> Option<DateTime<Local>> {
    use std::str::FromStr;
    let schedule = cron::Schedule::from_str(&normalize_cron(expr)).ok()?;
    schedule.after(&now).next().map(floor_minute)
}

/// 「每 N 天」的下一次触发：锚点日期 + k*N 天，时刻取 `time`（缺省 09:00）
fn next_every_n(
    every_n: &EveryNInner,
    time: Option<&str>,
    now: DateTime<Local>,
) -> Option<DateTime<Local>> {
    let step = i64::from(every_n.n.max(1));
    let anchor_date = NaiveDate::parse_from_str(&every_n.anchor, "%Y-%m-%d").ok()?;
    let hhmm = NaiveTime::parse_from_str(time.unwrap_or("09:00"), "%H:%M").ok()?;
    let start = ((now.date_naive() - anchor_date).num_days() / step).max(0);
    for k in start..start + 3 {
        let date = anchor_date + Duration::days(k * step);
        let dt = Local.from_local_datetime(&date.and_time(hhmm)).single()?;
        if dt > now {
            return Some(floor_minute(dt));
        }
    }
    None
}

/// 严格晚于 now 的下一次触发（供前端预览与内部排程）
pub fn next_fire_at(item: &ReminderItem, now: DateTime<Local>) -> Option<DateTime<Local>> {
    match (item.kind.as_str(), &item.recurrence) {
        ("recurring", Some(Recurrence::Cron { cron, .. })) => next_cron(cron, now),
        ("recurring", Some(Recurrence::EveryN { every_n, time })) => {
            next_every_n(every_n, time.as_deref(), now)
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
pub fn due_at(
    item: &ReminderItem,
    now: DateTime<Local>,
    grace_minutes: i64,
) -> Option<DateTime<Local>> {
    // 稍后提醒：取原触发点与 snoozedUntil 中更晚的那个
    let snooze = item.snooze_until();

    match (item.kind.as_str(), &item.recurrence) {
        ("recurring", Some(Recurrence::Cron { cron, .. })) => {
            let from = now - Duration::minutes(grace_minutes + 1);
            let candidate = next_cron(cron, from)?;
            let candidate = snooze.map_or(candidate, |s| candidate.max(s));
            (candidate <= now).then(|| floor_minute(candidate))
        }
        ("recurring", Some(Recurrence::EveryN { every_n, time })) => {
            let step = i64::from(every_n.n.max(1));
            let anchor_date = NaiveDate::parse_from_str(&every_n.anchor, "%Y-%m-%d").ok()?;
            let hhmm =
                NaiveTime::parse_from_str(time.as_deref().unwrap_or("09:00"), "%H:%M").ok()?;
            let mut k = ((now.date_naive() - anchor_date).num_days() / step).max(0);
            for _ in 0..2 {
                let date = anchor_date + Duration::days(k * step);
                let dt = Local.from_local_datetime(&date.and_time(hhmm)).single()?;
                if dt <= now {
                    let candidate = snooze.map_or(dt, |s| dt.max(s));
                    // 候选时刻还没到必须返回 None：num_minutes() 向零截断会把 -59s 当成 0
                    if candidate > now {
                        return None;
                    }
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
            // 未到点不得提前触发：负间隔会被 num_minutes() 截断成 0，造成最多 59 秒早响
            if candidate > now {
                return None;
            }
            let gap = (now - candidate).num_minutes();
            (0..=grace_minutes)
                .contains(&gap)
                .then(|| floor_minute(candidate))
        }
    }
}

/// 给前端预览用的便捷函数：只接受 cron 表达式，返回 RFC3339 字符串
pub fn preview_next(expr: &str) -> Option<String> {
    next_cron(expr, Local::now()).map(|dt| dt.to_rfc3339())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    /// 构造本地时间，避免测试依赖机器时区
    fn at(y: i32, mo: u32, d: u32, hh: u32, mm: u32) -> DateTime<Local> {
        Local.with_ymd_and_hms(y, mo, d, hh, mm, 0).unwrap()
    }

    #[test]
    fn next_cron_fire_is_strictly_after_now() {
        let item = ReminderItem::recurring("打卡", "0 9 * * *");
        let next = next_fire_at(&item, at(2026, 12, 3, 8, 30)).expect("应能算出下次触发");
        assert_eq!(next, at(2026, 12, 3, 9, 0));
    }

    #[test]
    fn next_every_n_fire_uses_anchor_and_time() {
        // 锚点为 12-01、每 3 天一次 20:00：12-03 08:00 之后的触发点是 12-04 20:00
        let item = ReminderItem::every_n("浇花", 3, "2026-12-01", "20:00");
        let next = next_fire_at(&item, at(2026, 12, 3, 8, 0)).expect("应能算出下次触发");
        assert_eq!(
            next.format("%Y-%m-%d %H:%M").to_string(),
            "2026-12-04 20:00"
        );
    }

    #[test]
    fn once_reminder_does_not_fire_before_its_time() {
        let item = ReminderItem {
            kind: "once".into(),
            remind_at: Some(at(2026, 12, 10, 9, 0).to_rfc3339()),
            recurrence: None,
            ..ReminderItem::recurring("x", "0 9 * * *")
        };
        // 提前 10 秒：num_minutes() 会截断成 0，必须有 now < candidate 的守卫
        assert_eq!(
            due_at(&item, at(2026, 12, 10, 8, 59) + Duration::seconds(50), 10),
            None
        );
        assert_eq!(
            due_at(&item, at(2026, 12, 10, 9, 0), 10),
            Some(at(2026, 12, 10, 9, 0))
        );
        // 过点 1 秒仍在宽限窗口内
        assert_eq!(
            due_at(&item, at(2026, 12, 10, 9, 0) + Duration::seconds(1), 10),
            Some(at(2026, 12, 10, 9, 0))
        );
    }

    #[test]
    fn once_reminder_fires_at_its_own_time_only() {
        let item = ReminderItem {
            kind: "once".into(),
            remind_at: Some(at(2026, 12, 4, 9, 0).to_rfc3339()),
            recurrence: None,
            ..ReminderItem::recurring("x", "0 9 * * *")
        };
        assert_eq!(
            next_fire_at(&item, at(2026, 12, 3, 8, 0)),
            Some(at(2026, 12, 4, 9, 0))
        );
        // 已过期的一次性提醒没有「下次触发」
        assert_eq!(next_fire_at(&item, at(2026, 12, 5, 8, 0)), None);
    }

    #[test]
    fn preview_helper_returns_next_rfc3339() {
        let next = super::preview_next("0 9 * * *").expect("应能解析");
        let parsed = DateTime::parse_from_rfc3339(&next).expect("应为 RFC3339 字符串");
        assert!(
            parsed.to_utc() > Local::now().to_utc() - Duration::minutes(1),
            "下次触发时间应在未来"
        );
    }

    /// 回归防线：前端真实持久化结构必须能反序列化并算出下次触发，
    /// 字段名一旦漂移（cron/expr、嵌套 everyN/扁平 n+anchor）这里就会失败
    #[test]
    fn frontend_recurrence_json_deserializes_and_fires() {
        let payloads = [
            serde_json::json!({
                "mode": "cron",
                "cron": "0 9 * * *",
                "time": "09:00",
                "human": "每天 09:00"
            }),
            serde_json::json!({
                "mode": "everyN",
                "everyN": { "n": 3, "anchor": "2026-12-03" },
                "time": "20:00",
                "human": "每 3 天 20:00"
            }),
        ];
        for payload in payloads {
            let label = payload["mode"].as_str().unwrap_or_default().to_string();
            let recurrence: Recurrence = serde_json::from_value(payload)
                .unwrap_or_else(|err| panic!("前端 {label} 结构必须能解析: {err}"));
            let item = ReminderItem {
                kind: "recurring".into(),
                recurrence: Some(recurrence),
                ..ReminderItem::recurring("打卡", "0 9 * * *")
            };
            assert!(
                next_fire_at(&item, at(2026, 12, 3, 8, 0)).is_some(),
                "前端 {label} 结构应能算出下次触发"
            );
        }
    }
}
