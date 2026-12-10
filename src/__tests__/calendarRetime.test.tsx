// 日历改期不会被待办卡的全量同步冲回旧时间（P0 1.2）
import "@testing-library/jest-dom/vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { reminderPut, reminderQuery } = vi.hoisted(() => ({
  reminderPut: vi.fn(async () => ({ id: "rem-1", nextFireAt: null })),
  reminderQuery: vi.fn(async () => [
  {
    id: "rem-1",
    producerCardId: "card-todo",
    producerEntryId: "t1",
    title: "写周报",
    state: "active",
    nextFireAt: "2026-12-10T10:00:00+08:00",
    occurrences: [],
  },
  ]),
}));

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return {
    ...actual,
    reminderPut,
    reminderQuery,
    reminderDeleteBySource: vi.fn(async () => {}),
    reminderPreview: vi.fn(async () => null),
    listenRemindersUpdated: vi.fn(async () => () => {}),
    loadSettings: vi.fn(async () => ({ reminders: { defaultLeadMinutes: 0 } })),
  };
});

import { BuiltinPluginCard } from "../components/BuiltinPluginCards";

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
      ],
    },
  },
  pluginDir: "/plugins/builtin.todo",
  themes: [],
};

function card(remindAt: string) {
  return {
    id: "card-todo",
    kind: "plugin" as const,
    title: "待办清单",
    pluginTypeId: "todo-list",
    pluginConfig: {
      todos: [{ id: "t1", text: "写周报", done: false, priority: "medium", remindAt }],
    },
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 304, height: 320 },
    drawerOrder: 0,
  };
}

afterEach(() => {
  cleanup();
  reminderPut.mockClear();
});

describe("待办卡与日历改期", () => {
  it("挂载时库里已有同源提醒就不再 reminderPut（保住日历改过的时间）", async () => {
    render(<BuiltinPluginCard
        card={card("2026-12-10T18:00:00+08:00") as never}
        plugin={plugin as never}
        layoutLocked={false}
        onUpdateCard={() => {}}
        onUpdateLayout={() => {}}
        onDeleteCard={() => {}}
      />);
    await waitFor(() => expect(reminderQuery).toHaveBeenCalled());
    // 给同步循环留出时间，确认没有写回
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(reminderPut).not.toHaveBeenCalled();
  });
});
