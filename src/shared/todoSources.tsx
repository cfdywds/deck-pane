// 跨卡片待办数据源：提醒卡从上下文聚合所有卡片里的待办，而不只看自己卡片的 pluginConfig
import { createContext, useContext, useMemo } from "react";
import type { ReactNode } from "react";
import type { CardInstance, TodoEntry } from "./types";

export interface TodoSource {
  cardId: string;
  cardTitle: string;
  todos: TodoEntry[];
}

/** 跨卡片聚合待办数据源；未提供时提醒卡回退到自身 pluginConfig */
export const TodoSourcesContext = createContext<TodoSource[] | null>(null);

export function useTodoSources(): TodoSource[] | null {
  return useContext(TodoSourcesContext);
}

/** 从全部卡片里筛出含待办数据的来源（隐藏卡片不参与） */
export function buildTodoSources(cards: CardInstance[]): TodoSource[] {
  return cards
    .filter((card) => !card.hidden && Array.isArray(card.pluginConfig?.todos))
    .map((card) => ({
      cardId: card.id,
      cardTitle: card.title,
      todos: (card.pluginConfig?.todos ?? []) as TodoEntry[],
    }));
}

/** 把全部卡片包成待办数据源，供提醒卡跨卡聚合 */
export function TodoSourcesProvider({
  cards,
  children,
}: {
  cards: CardInstance[];
  children: ReactNode;
}) {
  const value = useMemo(() => buildTodoSources(cards), [cards]);
  return <TodoSourcesContext.Provider value={value}>{children}</TodoSourcesContext.Provider>;
}