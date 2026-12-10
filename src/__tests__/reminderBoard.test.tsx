// 提醒管理面板：数据来自 reminder_query，写操作走 reminder_act / reminder_delete
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReminderView } from "../shared/ipc";

const ipc = vi.hoisted(() => ({
  reminderQuery: vi.fn(),
  reminderAct: vi.fn(),
  reminderDelete: vi.fn(),
}));

vi.mock("../shared/ipc", async () => {
  const actual = await vi.importActual<typeof import("../shared/ipc")>("../shared/ipc");
  return {
    ...actual,
    reminderQuery: ipc.reminderQuery,
    reminderAct: ipc.reminderAct,
    reminderDelete: ipc.reminderDelete,
    openSettingsWindow: vi.fn(async () => {}),
    listenRemindersUpdated: async () => () => {},
  };
});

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
          title: "提醒 · 管理",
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

function reminderCard(id = "card-reminder") {
  return {
    id,
    kind: "plugin" as const,
    title: "提醒 · 管理",
    pluginTypeId: "reminder-board",
    pluginConfig: {},
    items: [],
    hidden: true,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.2, yPct: 0.2, width: 320, height: 288 },
    drawerOrder: 0,
  };
}

function view(overrides: Partial<ReminderView> = {}): ReminderView {
  return {
    id: "rem-1",
    producerCardId: "card-todo",
    producerEntryId: "t1",
    title: "明天交材料",
    kind: "once",
    fireAt: "2026-12-10T09:00:00+08:00",
    state: "active",
    nextFireAt: "2026-12-10T09:00:00+08:00",
    occurrences: [],
    ...overrides,
  };
}

const sources: TodoSource[] = [
  {
    cardId: "card-todo",
    cardTitle: "待办清单",
    todos: [],
  },
];

function renderBoard() {
  return render(
    <TodoSourcesContext.Provider value={sources}>
      <BuiltinPluginCard
        card={reminderCard()}
        plugin={plugin}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />
    </TodoSourcesContext.Provider>,
  );
}

beforeEach(() => {
  ipc.reminderQuery.mockReset();
  ipc.reminderAct.mockReset();
  ipc.reminderDelete.mockReset();
  ipc.reminderAct.mockResolvedValue(view());
  ipc.reminderDelete.mockResolvedValue(undefined);
});

afterEach(cleanup);

describe("提醒管理面板", () => {
  it("展示来源、标题与统计", async () => {
    ipc.reminderQuery.mockResolvedValue([view()]);
    renderBoard();

    expect((await screen.findAllByText("提醒 · 管理")).length).toBeGreaterThan(0);
    expect(await screen.findByText("明天交材料")).toBeInTheDocument();
    expect(screen.getByText("待办清单")).toBeInTheDocument();
    await waitFor(() => expect(ipc.reminderQuery).toHaveBeenCalled());
  });

  it("暂停按钮调用 reminder_act(pause)", async () => {
    ipc.reminderQuery
      .mockResolvedValueOnce([view()])
      .mockResolvedValue([view({ state: "paused" })]);
    renderBoard();

    fireEvent.click(await screen.findByTitle("暂停"));
    await waitFor(() =>
      expect(ipc.reminderAct).toHaveBeenCalledWith(
        expect.objectContaining({ id: "rem-1", action: "pause" }),
      ),
    );
  });

  it("已暂停条目可以恢复", async () => {
    ipc.reminderQuery.mockResolvedValue([view({ state: "paused" })]);
    renderBoard();

    fireEvent.click(await screen.findByTitle("恢复"));
    await waitFor(() =>
      expect(ipc.reminderAct).toHaveBeenCalledWith(
        expect.objectContaining({ id: "rem-1", action: "resume" }),
      ),
    );
  });

  it("删除按钮调用 reminder_delete", async () => {
    ipc.reminderQuery.mockResolvedValue([view()]);
    renderBoard();

    fireEvent.click(await screen.findByTitle("删除这条提醒"));
    await waitFor(() => expect(ipc.reminderDelete).toHaveBeenCalledWith("rem-1"));
  });

  it("没有数据时给出空状态", async () => {
    ipc.reminderQuery.mockResolvedValue([]);
    renderBoard();
    expect(await screen.findByText("这里还没有提醒")).toBeInTheDocument();
  });
});
