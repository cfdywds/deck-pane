// 胶囊「完成 / 跳过」回写待办卡的纯逻辑：抽出来便于单测，宿主只负责订阅与落盘
import type { ReminderActedPayload } from "./ipc";
import type { CardInstance, TodoEntry } from "./types";

/** 本地日期戳 YYYY-MM-DD */
function stampOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/**
 * 把一次提醒动作应用到卡片列表上。
 * 返回 null 表示无需改动（非待办来源、条目不存在、状态已经一致）。
 */
export function applyReminderActed(
  cards: CardInstance[],
  payload: ReminderActedPayload,
  now: Date = new Date(),
): CardInstance[] | null {
  if (payload.action !== "done" && payload.action !== "skip") {
    return null;
  }
  if (!payload.producerCardId || !payload.producerEntryId) {
    return null;
  }
  const target = cards.find((card) => card.id === payload.producerCardId);
  if (!target) {
    return null;
  }
  const config = (target.pluginConfig ?? {}) as Record<string, unknown>;
  const todos = Array.isArray(config.todos) ? (config.todos as TodoEntry[]) : null;
  if (!todos) {
    // 非待办来源（设置页的测试提醒、第三方卡）直接跳过
    return null;
  }
  const today = stampOf(now);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(0, 0, 0, 0);
  let changed = false;
  const nextTodos = todos.map((todo) => {
    if (todo.id !== payload.producerEntryId) {
      return todo;
    }
    if (payload.action === "done") {
      if (todo.recurrence) {
        // 周期条目：只记今天完成，明天照常复活
        if (todo.lastDoneDate === today) {
          return todo;
        }
        changed = true;
        return { ...todo, lastDoneDate: today };
      }
      if (todo.done) {
        return todo;
      }
      changed = true;
      return { ...todo, done: true, completedAt: now.toISOString() };
    }
    // 跳过：一次性条目没有「跳过本次」语义，周期条目把今天压过去
    if (!todo.recurrence || todo.snoozedUntil === tomorrow.toISOString()) {
      return todo;
    }
    changed = true;
    return { ...todo, snoozedUntil: tomorrow.toISOString() };
  });
  if (!changed) {
    return null;
  }
  return cards.map((card) =>
    card.id === target.id
      ? { ...card, pluginConfig: { ...config, todos: nextTodos } }
      : card,
  );
}
