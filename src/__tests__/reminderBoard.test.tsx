// 提醒卡片分组渲染与跨卡聚合测试
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuiltinPluginCard } from "../components/BuiltinPluginCards";
import { TodoSourcesContext } from "../shared/todoSources";
import type { TodoSource } from "../shared/todoSources";

const plugin = {
  manifest: {
    apiVersion: "1.0" as const,
    id: "builtin.todo",
    name: "待办",
    version: "1.0.0",
    permissions: [],
    contributes: {
      cardTypes: [
        {
          typeId: "todo-list",
          title: "待办清单",
          entry: "dist/index.html",
          defaultSize: { width: 304, height: 320 },
          unique: true,
        },
        {
          typeId: "reminder-board",
          title: "提醒",
          entry: "",
          rendering: "native" as const,
          defaultSize: { width: 320, height: 288 },
          unique: true,
        },
      ],
    },
  },
  pluginDir: "/plugins/builtin.todo",
  themes: [],
};

/** 提醒卡自身只带很少数据（真实场景里提醒来自待办卡） */
function reminderCard(todos: unknown[], id = "card-reminder") {
  return {
    id,
    kind: "plugin" as const,
    title: "提醒",
    pluginTypeId: "reminder-board",
    pluginConfig: { todos },
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.2, yPct: 0.2, width: 320, height: 288 },
    drawerOrder: 0,
  };
}

const tomorrow = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
const nowIso = new Date().toISOString();

function renderBoard(options: {
  cardTodos?: unknown[];
  sources?: TodoSource[];
  onUpdateCard?: () => void;
  onPatchCard?: (cardId: string, todos: unknown[]) => void;
}) {
  const board = (
    <BuiltinPluginCard
      card={reminderCard(options.cardTodos ?? [])}
      plugin={plugin}
      layoutLocked={false}
      onUpdateCard={options.onUpdateCard ?? vi.fn()}
      onPatchCard={options.onPatchCard}
      onUpdateLayout={vi.fn()}
      onDeleteCard={vi.fn()}
    />
  );
  return render(
    options.sources ? (
      <TodoSourcesContext.Provider value={options.sources}>
        {board}
      </TodoSourcesContext.Provider>
    ) : (
      board
    ),
  );
}

afterEach(cleanup);

describe("提醒卡片", () => {
  it("按今天/未来分组展示，并显示周期摘要", () => {
    renderBoard({
      cardTodos: [
        { id: "a", text: "明天交材料", kind: "once", remindAt: tomorrow },
        {
          id: "b",
          text: "打卡",
          kind: "recurring",
          recurrence: {
            mode: "cron",
            cron: "0 9 * * *",
            time: "09:00",
            human: "每天 09:00",
          },
        },
      ],
    });
    expect(screen.getByText("明天交材料")).toBeInTheDocument();
    expect(screen.getByText("打卡")).toBeInTheDocument();
    expect(screen.getByTestId("reminder-group-today")).toBeInTheDocument();
    expect(screen.getByTestId("reminder-group-tomorrow")).toBeInTheDocument();
  });

  it("没有跨卡上下文时回退到自身卡片数据", () => {
    renderBoard({
      cardTodos: [{ id: "own-1", text: "自身卡里的待办", kind: "once", remindAt: nowIso }],
    });
    expect(screen.getByText("自身卡里的待办")).toBeInTheDocument();
    // 自身数据始终可写，即使没有 onPatchCard
    expect(screen.getByTestId("reminder-snooze-own-1")).toBeEnabled();
  });

  it("有跨卡上下文时展示另一张卡片里的待办", () => {
    renderBoard({
      cardTodos: [],
      sources: [
        {
          cardId: "card-todo",
          cardTitle: "待办清单",
          todos: [
            {
              id: "foreign-1",
              text: "来自待办卡的提醒",
              priority: "medium",
              done: false,
              kind: "once",
              remindAt: nowIso,
            },
          ],
        },
      ],
    });
    // 核心回归：提醒卡不再因为自身 pluginConfig 为空而显示空卡
    expect(screen.getByText("来自待办卡的提醒")).toBeInTheDocument();
    // 未提供 onPatchCard 时来源卡片只读，操作按钮禁用
    expect(screen.getByTestId("reminder-snooze-foreign-1")).toBeDisabled();
    expect(screen.getByTestId("reminder-skip-foreign-1")).toBeDisabled();
  });

  it("跨卡勾选写回来源卡片而不是覆盖自身卡片", () => {
    const onUpdateCard = vi.fn();
    const onPatchCard = vi.fn();
    renderBoard({
      cardTodos: [],
      onUpdateCard,
      onPatchCard,
      sources: [
        {
          cardId: "card-todo",
          cardTitle: "待办清单",
          todos: [
            {
              id: "foreign-2",
              text: "跨卡勾选",
              priority: "high",
              done: false,
              kind: "once",
              remindAt: nowIso,
            },
          ],
        },
      ],
    });

    fireEvent.click(screen.getByText("跨卡勾选"));

    expect(onUpdateCard).not.toHaveBeenCalled();
    expect(onPatchCard).toHaveBeenCalledTimes(1);
    expect(onPatchCard).toHaveBeenCalledWith("card-todo", [
      expect.objectContaining({ id: "foreign-2", done: true }),
    ]);
  });
});
