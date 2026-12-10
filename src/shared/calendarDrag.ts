// 日历月视图与拖拽改期的纯函数（无 DOM、无 IPC，便于单测）
// 规格：docs/superpowers/specs/2026-12-09-reminder-service-design.md §9.5 / §9.6

/** 月网格里的一格：day 为当月或相邻月的日期数字，muted 表示跨月补位格 */
export interface DayCell {
  day: number;
  muted: boolean;
}

/** 周起始日：周一或周日 */
export type WeekStartsOn = "monday" | "sunday";

const WEEK_LENGTH = 7;

/**
 * 构造整月网格（含前后补位格，总格数一定是 7 的倍数）。
 *
 * 补位格带上相邻月的真实日期数字（如 12 月 1 日是周二且周一起始时，首格是 11月30日），
 * 这样视觉上不会出现「0 号」这种怪格子；但补位格一律 muted，选中与拖拽落点都会拒绝它。
 */
export function buildMonthGrid(
  year: number,
  monthIndex: number,
  weekStartsOn: WeekStartsOn,
): DayCell[] {
  // 当月 1 号是周几：Date#getDay() 里 0 是周日
  const firstWeekday = new Date(year, monthIndex, 1).getDay();
  const lead = weekStartsOn === "monday" ? (firstWeekday + 6) % WEEK_LENGTH : firstWeekday;
  // 当月天数与上月天数：Date 会自动处理 monthIndex 越界（如 12 表示下一年 1 月）
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const daysInPrevMonth = new Date(year, monthIndex, 0).getDate();
  const totalCells = Math.ceil((lead + daysInMonth) / WEEK_LENGTH) * WEEK_LENGTH;

  const cells: DayCell[] = [];
  for (let offset = lead; offset > 0; offset -= 1) {
    cells.push({ day: daysInPrevMonth - offset + 1, muted: true });
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push({ day, muted: false });
  }
  // 尾部补位：从下月 1 号开始填满最后一行
  for (let day = 1; cells.length < totalCells; day += 1) {
    cells.push({ day, muted: true });
  }
  return cells;
}

/**
 * 把落点格子解析成可改期的日期数字。
 *
 * 补位格（muted）与空落点一律返回 null：跨月补位格的日期语义容易误判，
 * 用户必须先翻月再拖（§9.6「跨月」约定）。
 */
export function resolveDropTarget(cell: DayCell | null): number | null {
  if (!cell || cell.muted) {
    return null;
  }
  return Number.isInteger(cell.day) && cell.day >= 1 ? cell.day : null;
}

/** 本地时区的两位补零 */
function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** 按本地时区输出带显式偏移的 RFC3339，保证后端 chrono 能直接解析 */
function formatLocalRfc3339(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const clock =
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `.${pad(date.getMilliseconds(), 3)}`;
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${clock}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/**
 * 只换日期、保留原时刻：把 fireAt 落到 targetDay，返回新的 RFC3339 字符串。
 *
 * - 同一天原样返回（连字符串都不变，调用方可直接用 `===` 判断「没改期」）。
 * - 时刻（时/分/秒/毫秒）按本地钟面保留；目标日在该月不存在时（如 2 月 31 日）
 *   视为非法落点，原样返回而不是让 Date 溢出到下个月。
 * - 输入不可解析时原样返回，绝不让脏数据写回后端。
 */
export function applyReschedule(fireAt: string, targetDay: number): string {
  if (!Number.isInteger(targetDay) || targetDay < 1 || targetDay > 31) {
    return fireAt;
  }
  const source = new Date(fireAt);
  if (Number.isNaN(source.getTime())) {
    return fireAt;
  }
  if (source.getDate() === targetDay) {
    return fireAt;
  }
  const next = new Date(
    source.getFullYear(),
    source.getMonth(),
    targetDay,
    source.getHours(),
    source.getMinutes(),
    source.getSeconds(),
    source.getMilliseconds(),
  );
  // 目标日溢出到下个月说明这一天不存在，保持原值
  if (next.getMonth() !== source.getMonth() || next.getDate() !== targetDay) {
    return fireAt;
  }
  return formatLocalRfc3339(next);
}
