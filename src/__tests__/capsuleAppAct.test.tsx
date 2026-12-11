// CapsuleApp 的接线测试：真实走 act() 这条路径，而不是只测 reducer
//
// 这是 M7 修复的关键验证点——真机 bug 的成因是"点按钮后胶囊缩回折叠态"，
// 而那条逻辑活在 CapsuleApp.act 里，reducer 单测覆盖不到。
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipcMocks = vi.hoisted(() => ({
  loadSettings: vi.fn(),
  listPlugins: vi.fn(async () => []),
  reminderQuery: vi.fn(),
  reminderAct: vi.fn(async () => true),
  capsuleShow: vi.fn(async () => {}),
  capsuleHide: vi.fn(async () => {}),
  revealCard: vi.fn(async () => {}),
  openSettingsWindow: vi.fn(async () => {}),
  listenReminderDue: vi.fn(async () => () => {}),
  listenRemindersUpdated: vi.fn(async () => () => {}),
  listenSettingsUpdated: vi.fn(async () => () => {}),
}));

const windowMocks = vi.hoisted(() => ({
  setSize: vi.fn(async () => {}),
  destroy: vi.fn(async () => {}),
}));

vi.mock("../shared/ipc", () => ({
  loadSettings: ipcMocks.loadSettings,
  listPlugins: ipcMocks.listPlugins,
  reminderQuery: ipcMocks.reminderQuery,
  reminderAct: ipcMocks.reminderAct,
  capsuleShow: ipcMocks.capsuleShow,
  capsuleHide: ipcMocks.capsuleHide,
  revealCard: ipcMocks.revealCard,
  openSettingsWindow: ipcMocks.openSettingsWindow,
  listenReminderDue: ipcMocks.listenReminderDue,
  listenRemindersUpdated: ipcMocks.listenRemindersUpdated,
  listenSettingsUpdated: ipcMocks.listenSettingsUpdated,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => windowMocks,
  LogicalSize: class {
    constructor(
      public width: number,
      public height: number,
    ) {}
  },
}));

import { CapsuleApp } from "../windows/CapsuleApp";
import { DEFAULT_DOCK_SETTINGS } from "../shared/themeEngine";

const reminder = {
  id: "rem-1",
  producerCardId: "card-todo",
  producerEntryId: "t1",
  title: "喝水",
  kind: "once",
  nextFireAt: new Date(Date.now() + 60_000).toISOString(),
  state: "active",
  occurrences: [],
};

function clickAction(title: string) {
  const button = screen
    .getAllByRole("button")
    .find((node) => node.getAttribute("title") === title);
  if (!button) throw new Error(`找不到按钮：${title}`);
  fireEvent.click(button);
}

describe("CapsuleApp 动作接线", () => {
  beforeEach(() => {
    ipcMocks.loadSettings.mockResolvedValue({
      ...DEFAULT_DOCK_SETTINGS,
      reminders: { ...DEFAULT_DOCK_SETTINGS.reminders, capsulePinned: true },
    });
    ipcMocks.reminderQuery.mockResolvedValue([reminder]);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("点「稍后」：调用 reminderAct(snooze) 且胶囊保持展开、不隐藏窗口", async () => {
    render(<CapsuleApp />);
    // 展开是由「待处理条数变化」的 effect 触发的，晚于首帧，必须等它落地
    await screen.findByTestId("capsule-expanded");
    expect(screen.getByText("喝水")).toBeInTheDocument();

    clickAction("稍后 10 分钟");

    await waitFor(() =>
      expect(ipcMocks.reminderAct).toHaveBeenCalledWith(
        expect.objectContaining({ id: "rem-1", action: "snooze", note: expect.any(String) }),
      ),
    );
    // 关键：还有待处理项，不能收起也不能隐藏（这就是真机 bug 的表现）
    await waitFor(() =>
      expect(screen.getByTestId("capsule-expanded")).toBeInTheDocument(),
    );
    expect(ipcMocks.capsuleHide).not.toHaveBeenCalled();
  });

  it("点「跳过」：同样保持展开", async () => {
    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    clickAction("跳过本次");
    await waitFor(() =>
      expect(ipcMocks.reminderAct).toHaveBeenCalledWith(
        expect.objectContaining({ action: "skip" }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("capsule-expanded")).toBeInTheDocument(),
    );
    expect(ipcMocks.capsuleHide).not.toHaveBeenCalled();
  });

  it("点击后立刻进入处理中：按钮禁用，刷新完成后恢复", async () => {
    // 让第二次 refresh（动作后的那次）挂住，好观察"处理中"这一帧
    let release: () => void = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    ipcMocks.reminderQuery
      .mockResolvedValueOnce([reminder])
      .mockImplementationOnce(async () => {
        await blocked;
        return [reminder];
      });

    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    clickAction("稍后 10 分钟");

    // 动作一发出就禁用四个按钮，并给行打上 busy 标记
    await waitFor(() => {
      const row = screen.getByTestId("capsule-list").firstElementChild;
      expect(row).toHaveAttribute("data-busy", "true");
    });
    for (const title of ["完成", "稍后 10 分钟", "跳过本次", "打开来源"]) {
      const button = screen
        .getAllByRole("button")
        .find((node) => node.getAttribute("title") === title);
      expect(button, `${title} 应被禁用`).toBeDisabled();
    }

    release();
    await waitFor(() => {
      const row = screen.getByTestId("capsule-list").firstElementChild;
      expect(row).not.toHaveAttribute("data-busy");
    });
    const doneButton = screen
      .getAllByRole("button")
      .find((node) => node.getAttribute("title") === "完成");
    expect(doneButton).not.toBeDisabled();
  });

  it("点「完成」且没有其它待办：隐藏胶囊窗口", async () => {
    // 处理完之后查询返回空，模拟"就这一条"
    ipcMocks.reminderQuery
      .mockResolvedValueOnce([reminder])
      .mockResolvedValue([]);
    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    clickAction("完成");
    await waitFor(() =>
      expect(ipcMocks.reminderAct).toHaveBeenCalledWith(
        expect.objectContaining({ action: "done" }),
      ),
    );
    await waitFor(() => expect(ipcMocks.capsuleHide).toHaveBeenCalled());
  });

  it("点「打开来源」：打开来源卡片并隐藏胶囊", async () => {
    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    clickAction("打开来源");
    await waitFor(() =>
      expect(ipcMocks.revealCard).toHaveBeenCalledWith("card-todo"),
    );
    await waitFor(() => expect(ipcMocks.capsuleHide).toHaveBeenCalled());
  });
});
