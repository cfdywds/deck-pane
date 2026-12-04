// 待办卡双 Tab 与周期提醒编辑的交互测试（自然语言未确认不得写入卡片）
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuiltinPluginCard } from "../components/BuiltinPluginCards";

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return {
    ...actual,
    reminderPreview: vi.fn(async () => new Date(2026, 11, 4, 9, 0).toISOString()),
  };
});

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

function card(todos: unknown[]) {
  return {
    id: "card-todo",
    kind: "plugin" as const,
    title: "待办清单",
    pluginTypeId: "todo-list",
    pluginConfig: { todos },
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 304, height: 320 },
    drawerOrder: 0,
  };
}

afterEach(cleanup);

describe("待办卡提醒", () => {
  it("切换到周期 Tab 显示周期条目", () => {
    render(
      <BuiltinPluginCard
        card={card([
          {
            id: "a",
            text: "打卡",
            kind: "recurring",
            recurrence: {
              mode: "cron",
              cron: "0 9 * * *",
              time: "09:00",
              human: "每天 09:00",
            },
          },
        ])}
        plugin={plugin}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("todo-tab-recurring"));
    expect(screen.getByText("打卡")).toBeInTheDocument();
    expect(screen.getByText(/每天 09:00/)).toBeInTheDocument();
  });

  it("提醒时间用主题化胶囊而不是原生控件外露", () => {
    const onUpdateCard = vi.fn();
    render(
      <BuiltinPluginCard
        card={card([{ id: "a", text: "明天交材料", kind: "once" }])}
        plugin={plugin}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );
    expect(screen.getByTestId("reminder-chip")).toHaveTextContent("设置提醒");
    expect(screen.queryByTestId("reminder-date-input")).toBeNull();

    fireEvent.click(screen.getByTestId("reminder-chip"));
    // 注意：date 输入会被初始化成今天，必须改成「另一天」，否则受控值未变 React 不触发 onChange
    const future = new Date(Date.now() + 5 * 86_400_000);
    const futureDate = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, "0")}-${String(future.getDate()).padStart(2, "0")}`;
    fireEvent.change(screen.getByTestId("reminder-date-input"), {
      target: { value: futureDate },
      });

    expect(onUpdateCard).toHaveBeenCalledTimes(1);
    const nextCard = onUpdateCard.mock.calls[0][0];
    expect(nextCard.pluginConfig.todos[0].remindAt).toBeTruthy();
  });

  it("自然语言未确认前不写入卡片", async () => {
    const onUpdateCard = vi.fn();
    render(
      <BuiltinPluginCard
        card={card([])}
        plugin={plugin}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("todo-tab-recurring"));
    fireEvent.click(screen.getByTestId("todo-add-recurring"));
    fireEvent.click(screen.getByTestId("recurrence-mode-nl"));
    fireEvent.change(screen.getByTestId("recurrence-nl-input"), {
      target: { value: "每天早上九点" },
    });
    expect(screen.getByTestId("schedule-confirm-bar")).toHaveTextContent(
      "每天 09:00",
    );
    // 等预览 promise 落地，顺便验证「下次触发」确实取到了后端预览
    await waitFor(() =>
      expect(screen.getByTestId("schedule-confirm-bar")).toHaveTextContent(
        "下次触发：2026-12-04",
      ),
    );
    expect(onUpdateCard).not.toHaveBeenCalled();
  });

  it("快捷模式可选每天/每周几/每月/工作日并生成对应 cron", () => {
    const onUpdateCard = vi.fn();
    render(
      <BuiltinPluginCard
        card={card([])}
        plugin={plugin}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("todo-tab-recurring"));
    fireEvent.click(screen.getByTestId("todo-add-recurring"));
    // 默认就是快捷模式，四个预设都在
    expect(screen.getByTestId("recurrence-preset-daily")).toBeInTheDocument();
    expect(screen.getByTestId("recurrence-preset-weekly")).toBeInTheDocument();
    expect(screen.getByTestId("recurrence-preset-monthly")).toBeInTheDocument();
    expect(screen.getByTestId("recurrence-preset-weekdays")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("recurrence-preset-weekdays"));
    expect(screen.getByTestId("schedule-confirm-bar")).toHaveTextContent("工作日");
    fireEvent.click(screen.getByTestId("schedule-confirm"));

    const nextCard = onUpdateCard.mock.calls[0][0];
    expect(nextCard.pluginConfig.todos[0].recurrence.cron).toContain("1-5");
  });

  it("点击已有周期摘要进入编辑，改的是同一条而不是新增", () => {
    const onUpdateCard = vi.fn();
    render(
      <BuiltinPluginCard
        card={card([
          {
            id: "r1",
            text: "打卡",
            kind: "recurring",
            recurrence: { mode: "cron", cron: "0 9 * * *", time: "09:00", human: "每天 09:00" },
          },
        ])}
        plugin={plugin}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("todo-tab-recurring"));
    fireEvent.click(screen.getByTestId("todo-edit-recurring-r1"));

    // 编辑态回填原 cron 表达式
    expect(screen.getByTestId("recurrence-cron-input")).toHaveValue("0 9 * * *");
    fireEvent.change(screen.getByTestId("recurrence-cron-input"), {
      target: { value: "30 8 * * *" },
    });
    fireEvent.click(screen.getByTestId("schedule-confirm"));

    const nextCard = onUpdateCard.mock.calls[0][0];
    expect(nextCard.pluginConfig.todos).toHaveLength(1);
    expect(nextCard.pluginConfig.todos[0].id).toBe("r1");
    expect(nextCard.pluginConfig.todos[0].recurrence.cron).toBe("30 8 * * *");
  });

  it("点确认后才写入周期条目", () => {
    const onUpdateCard = vi.fn();
    render(
      <BuiltinPluginCard
        card={card([])}
        plugin={plugin}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId("todo-tab-recurring"));
    fireEvent.click(screen.getByTestId("todo-add-recurring"));
    fireEvent.click(screen.getByTestId("recurrence-mode-nl"));
    fireEvent.change(screen.getByTestId("recurrence-nl-input"), {
      target: { value: "每周一三五下午三点" },
    });
    fireEvent.click(screen.getByTestId("schedule-confirm"));

    expect(onUpdateCard).toHaveBeenCalledTimes(1);
    const next = onUpdateCard.mock.calls[0][0];
    expect(next.pluginConfig.todos).toHaveLength(1);
    expect(next.pluginConfig.todos[0]).toMatchObject({
      kind: "recurring",
      recurrence: {
        mode: "cron",
        cron: "0 15 * * 1,3,5",
        time: "15:00",
        human: "每周一三五 15:00",
      },
    });
  });
});
