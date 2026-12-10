// 待办提醒的持久化类型：周期规则与条目扩展字段（只落在 card.pluginConfig.todos 内，不新增数据表）

/** 周期规则：time 为 HH:MM，human 为界面直接展示的中文摘要 */
export interface Recurrence {
  mode: "cron" | "everyN";
  /** cron 表达式（5 字段：分 时 日 月 周），mode 为 cron 时有效 */
  cron?: string;
  /** 每 N 天规则，mode 为 everyN 时有效 */
  everyN?: { n: number; anchor: string };
  /** 触发时刻 HH:MM */
  time: string;
  /** 中文可读摘要，如「每天 09:00」 */
  human: string;
}

/** 待办条目上新增的提醒字段（与既有 TodoEntry 组合使用） */
export interface TodoEntryExt {
  /** 一次性提醒（默认）或周期提醒 */
  kind?: "once" | "recurring";
  /** 一次性提醒的触发时刻（RFC3339 字符串） */
  remindAt?: string;
  /** 周期提醒规则 */
  recurrence?: Recurrence;
  /** 周期条目「今天已完成」的日期戳 YYYY-MM-DD，只影响当天 */
  lastDoneDate?: string;
  /** 「稍后提醒」推迟到的时刻（RFC3339 字符串） */
  snoozedUntil?: string;
  /** 完成时刻（RFC3339 字符串）：done 由 false 变 true 时写入，撤销时清空；周期条目不写 */
  completedAt?: string;
}
