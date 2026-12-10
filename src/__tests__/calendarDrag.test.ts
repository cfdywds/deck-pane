// 日历月网格与拖拽改期纯函数测试（规格 §9.5 / §9.6）
import { describe, expect, it } from "vitest";
import { applyReschedule, buildMonthGrid, resolveDropTarget } from "../shared/calendarDrag";

/** 用本地钟面构造 fireAt，断言才不会随运行机器时区漂移 */
function localIso(
  year: number,
  monthIndex: number,
  day: number,
  hour: number,
  minute: number,
): string {
  return new Date(year, monthIndex, day, hour, minute, 0, 0).toISOString();
}

describe("buildMonthGrid", () => {
  it("周一起始：2026 年 12 月首格是 11 月 30 日补位格", () => {
    const cells = buildMonthGrid(2026, 11, "monday");
    // 2026-12-01 是周二，周一起始需要 1 个补位格；31 天 → 5 行 35 格
    expect(cells).toHaveLength(35);
    expect(cells.length % 7).toBe(0);
    expect(cells[0]).toEqual({ day: 30, muted: true });
    expect(cells[1]).toEqual({ day: 1, muted: false });
    expect(cells.slice(-3)).toEqual([
      { day: 1, muted: true },
      { day: 2, muted: true },
      { day: 3, muted: true },
    ]);
    expect(cells.filter((cell) => !cell.muted)).toHaveLength(31);
  });

  it("周日起始：当月 1 号就是周日时首格不补位", () => {
    // 2026-11-01 是周日
    expect(buildMonthGrid(2026, 10, "sunday")[0]).toEqual({ day: 1, muted: false });
    // 同一个月改成周一起始，首格退到 10 月 26 日
    expect(buildMonthGrid(2026, 10, "monday")[0]).toEqual({ day: 26, muted: true });
    expect(buildMonthGrid(2026, 10, "monday")).toHaveLength(42);
  });
});

describe("resolveDropTarget", () => {
  it("跨月补位格与空落点都被拒绝", () => {
    expect(resolveDropTarget(null)).toBeNull();
    expect(resolveDropTarget({ day: 30, muted: true })).toBeNull();
    expect(resolveDropTarget({ day: 1, muted: true })).toBeNull();
  });

  it("本月格子返回日期数字", () => {
    expect(resolveDropTarget({ day: 1, muted: false })).toBe(1);
    expect(resolveDropTarget({ day: 15, muted: false })).toBe(15);
    expect(resolveDropTarget({ day: 31, muted: false })).toBe(31);
  });
});

describe("applyReschedule", () => {
  it("同一天不改期，原样返回原字符串", () => {
    const fireAt = localIso(2026, 11, 9, 10, 30);
    expect(applyReschedule(fireAt, 9)).toBe(fireAt);
  });

  it("换日期保留时刻，只替换日期部分", () => {
    const fireAt = localIso(2026, 11, 9, 10, 30);
    const movedAt = applyReschedule(fireAt, 15);
    expect(movedAt).not.toBe(fireAt);
    const moved = new Date(movedAt);
    expect(moved.getFullYear()).toBe(2026);
    expect(moved.getMonth()).toBe(11);
    expect(moved.getDate()).toBe(15);
    expect(moved.getHours()).toBe(10);
    expect(moved.getMinutes()).toBe(30);
    // 输出必须是带偏移的 RFC3339，后端 chrono 才能解析
    expect(movedAt).toMatch(/T10:30:00\.000[+-]\d{2}:\d{2}$/);
  });

  it("目标日在该月不存在或输入非法时原样返回", () => {
    const feb10 = localIso(2026, 1, 10, 9, 0);
    expect(applyReschedule(feb10, 31)).toBe(feb10);
    expect(applyReschedule("not-a-date", 12)).toBe("not-a-date");
  });
});
