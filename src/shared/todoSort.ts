// 待办列表排序纯函数：待办卡与提醒面板共用，保证「已完成排最后」两处一致
import type { TodoEntry } from "./types";

/** 解析 RFC3339 时间戳；缺失或非法一律返回 null */
function parseTime(iso?: string): number | null {
  if (!iso) {
    return null;
  }
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : time;
}

/**
 * 把待办拆成「未完成 / 已完成」两段并各自排序。
 *
 * - 未完成：有 `remindAt` 的按时间升序在前；没有（或非法）`remindAt` 的排在后面，
 *   彼此保持原数组顺序（也就是插入顺序）
 * - 已完成：按 `completedAt` 倒序（最近完成的在前）；没有完成时间的排最后，
 *   彼此保持原数组顺序
 * - 周期条目（`kind === "recurring"`）两边都不进：每次触发都是新的一次，没有
 *   「已完成」这个终态（完成/跳过只属于某一次 occurrence）
 */
export function sortTodos(todos: TodoEntry[]): {
  active: TodoEntry[];
  done: TodoEntry[];
} {
  // 带上原始下标做稳定排序：JS 的 sort 虽然规范上稳定，但显式带下标更不容易被将来的改造破坏
  const active: Array<{ todo: TodoEntry; at: number | null; index: number }> = [];
  const done: Array<{ todo: TodoEntry; at: number | null; index: number }> = [];

  todos.forEach((todo, index) => {
    if (todo.kind === "recurring") {
      return;
    }
    if (todo.done) {
      done.push({ todo, at: parseTime(todo.completedAt), index });
      return;
    }
    active.push({ todo, at: parseTime(todo.remindAt), index });
  });

  active.sort((left, right) => {
    const a = left.at ?? Number.POSITIVE_INFINITY;
    const b = right.at ?? Number.POSITIVE_INFINITY;
    if (a !== b) {
      return a < b ? -1 : 1;
    }
    return left.index - right.index;
  });

  done.sort((left, right) => {
    // 没有 completedAt 视为最早，倒序后自然落在最后
    const a = left.at ?? Number.NEGATIVE_INFINITY;
    const b = right.at ?? Number.NEGATIVE_INFINITY;
    if (a !== b) {
      return a > b ? -1 : 1;
    }
    return left.index - right.index;
  });

  return {
    active: active.map((item) => item.todo),
    done: done.map((item) => item.todo),
  };
}
