// 待办排序纯函数测试：未完成按提醒时间升序、已完成按完成时间倒序、周期条目两边都不进
import { describe, expect, it } from "vitest";
import { sortTodos } from "../shared/todoSort";
import type { TodoEntry } from "../shared/types";

function todo(partial: Partial<TodoEntry> & { id: string }): TodoEntry {
  return {
    text: partial.id,
    priority: "medium",
    done: false,
    ...partial,
  };
}

describe("sortTodos", () => {
  it("未完成按 remindAt 升序，无提醒的排后面并保持原顺序", () => {
    const list: TodoEntry[] = [
      todo({ id: "no-time-1" }),
      todo({ id: "late", remindAt: "2026-12-10T18:00:00+08:00" }),
      todo({ id: "no-time-2" }),
      todo({ id: "early", remindAt: "2026-12-09T09:00:00+08:00" }),
    ];

    const { active, done } = sortTodos(list);

    expect(active.map((item) => item.id)).toEqual([
      "early",
      "late",
      "no-time-1",
      "no-time-2",
    ]);
    expect(done).toEqual([]);
  });

  it("已完成按 completedAt 倒序，缺完成时间的排最后", () => {
    const list: TodoEntry[] = [
      todo({ id: "old", done: true, completedAt: "2026-12-01T09:00:00+08:00" }),
      todo({ id: "no-stamp", done: true }),
      todo({ id: "new", done: true, completedAt: "2026-12-09T09:00:00+08:00" }),
      todo({ id: "middle", done: true, completedAt: "2026-12-05T09:00:00+08:00" }),
    ];

    const { active, done } = sortTodos(list);

    expect(active).toEqual([]);
    expect(done.map((item) => item.id)).toEqual([
      "new",
      "middle",
      "old",
      "no-stamp",
    ]);
  });

  it("周期条目被排除：既不在未完成也不在已完成", () => {
    const list: TodoEntry[] = [
      todo({ id: "once", remindAt: "2026-12-09T09:00:00+08:00" }),
      todo({
        id: "recurring-done-today",
        kind: "recurring",
        lastDoneDate: "2026-12-09",
        done: true,
        completedAt: "2026-12-09T10:00:00+08:00",
      }),
      todo({ id: "finished", done: true, completedAt: "2026-12-08T10:00:00+08:00" }),
    ];

    const { active, done } = sortTodos(list);

    expect(active.map((item) => item.id)).toEqual(["once"]);
    expect(done.map((item) => item.id)).toEqual(["finished"]);
  });
});
