// 胶囊「完成 / 跳过」回写待办卡：纯函数行为（含非待办来源与幂等）
import { describe, expect, it } from "vitest";
import { applyReminderActed } from "../shared/reminderWriteBack";
import type { CardInstance } from "../shared/types";

function todoCard(todos: unknown[]): CardInstance {
  return {
    id: "card-todo",
    kind: "plugin",
    title: "待办",
    pluginTypeId: "todo-list",
    pluginConfig: { todos },
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 320 },
    drawerOrder: 0,
  } as CardInstance;
}

const acted = (action: string) => ({
  id: "rem-1",
  producerCardId: "card-todo",
  producerEntryId: "t1",
  occurrenceAt: "2026-12-10T09:00:00+08:00",
  action,
});

describe("applyReminderActed", () => {
  const now = new Date(2026, 11, 10, 9, 5);

  it("一次性待办「完成」写入 done 与 completedAt", () => {
    const cards = [todoCard([{ id: "t1", text: "写周报", done: false, priority: "medium" }])];
    const next = applyReminderActed(cards, acted("done"), now);
    expect(next).not.toBeNull();
    const todos = next![0].pluginConfig!.todos as Array<Record<string, unknown>>;
    expect(todos[0].done).toBe(true);
    expect(todos[0].completedAt).toBe(now.toISOString());
  });

  it("周期待办「完成」只写 lastDoneDate，不动 done", () => {
    const cards = [
      todoCard([
        { id: "t1", text: "站会", done: false, priority: "high", recurrence: { mode: "cron", cron: "0 9 * * *", time: "09:00", human: "每天 09:00" } },
      ]),
    ];
    const next = applyReminderActed(cards, acted("done"), now);
    const todos = next![0].pluginConfig!.todos as Array<Record<string, unknown>>;
    expect(todos[0].lastDoneDate).toBe("2026-12-10");
    expect(todos[0].done).toBe(false);
  });

  it("周期待办「跳过」把 snoozedUntil 推到明天零点", () => {
    const cards = [
      todoCard([
        { id: "t1", text: "站会", done: false, priority: "high", recurrence: { mode: "cron", cron: "0 9 * * *", time: "09:00", human: "每天 09:00" } },
      ]),
    ];
    const next = applyReminderActed(cards, acted("skip"), now);
    const todos = next![0].pluginConfig!.todos as Array<Record<string, unknown>>;
    const until = new Date(String(todos[0].snoozedUntil));
    expect(until.getDate()).toBe(11);
    expect(until.getHours()).toBe(0);
  });

  it("非待办来源、未知条目、已一致状态都返回 null（不写盘）", () => {
    const cards = [todoCard([{ id: "t1", text: "写周报", done: true, priority: "medium", completedAt: now.toISOString() }])];
    expect(applyReminderActed(cards, acted("done"), now)).toBeNull();
    expect(applyReminderActed(cards, { ...acted("done"), producerCardId: "other" }, now)).toBeNull();
    expect(applyReminderActed(cards, { ...acted("done"), producerEntryId: "missing" }, now)).toBeNull();
    // 非 done/skip 动作（snooze）不在这里处理
    expect(applyReminderActed(cards, acted("snooze"), now)).toBeNull();
  });
});
