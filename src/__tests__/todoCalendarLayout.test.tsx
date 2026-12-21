// 待办卡日历：368 宽卡片下的左右分栏适配 + 默认 Tab / 筛选配置即时同步
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipcMocks = vi.hoisted(() => ({
  reminderExpand: vi.fn(async () => []),
  listenRemindersUpdated: vi.fn(async () => () => {}),
  reminderPatch: vi.fn(async () => ({})),
}));

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return { ...actual, ...ipcMocks };
});

import TodoCalendar from "../components/TodoCalendar";
import { BuiltinPluginCard } from "../components/BuiltinPluginCards";
import { CardPreviewProvider } from "../shared/cardPreview";

type ROCallback = ResizeObserverCallback;
const originalResizeObserver = globalThis.ResizeObserver;

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  private readonly cb: ROCallback;
  constructor(cb: ROCallback) {
    this.cb = cb;
    MockResizeObserver.instances.push(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    MockResizeObserver.instances = MockResizeObserver.instances.filter(
      (item) => item !== this,
    );
  }
  trigger(width: number) {
    act(() => {
      this.cb(
        [{ contentRect: { width } } as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
    });
  }
}

const todoPlugin = {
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
          defaultSize: { width: 368, height: 304 },
          unique: true,
          configSchema: {
            defaultTab: {
              type: "select",
              title: "默认 Tab",
              default: "once",
              options: [
                { label: "待办", value: "once" },
                { label: "周期", value: "recurring" },
                { label: "日历", value: "calendar" },
              ],
            },
            defaultFilter: {
              type: "select",
              title: "默认筛选",
              default: "active",
              options: [
                { label: "未完成", value: "active" },
                { label: "全部", value: "all" },
              ],
            },
          },
        },
      ],
    },
  },
  pluginDir: "/plugins/builtin.todo",
  themes: [],
  source: "builtin" as const,
};

function todoCard(config: Record<string, unknown> = {}) {
  return {
    id: "card-todo",
    kind: "plugin" as const,
    title: "Todo 待办",
    pluginTypeId: "todo-list",
    pluginConfig: { todos: [], ...config },
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 368, height: 304 },
    drawerOrder: 0,
  };
}

function renderTodoCard(config: Record<string, unknown> = {}) {
  const props = {
    card: todoCard(config),
    plugin: todoPlugin as never,
    layoutLocked: false,
    onUpdateCard: vi.fn(),
    onUpdateLayout: vi.fn(),
    onDeleteCard: vi.fn(),
  };
  return { ...render(<BuiltinPluginCard {...props} />), props };
}

beforeEach(() => {
  MockResizeObserver.instances = [];
  vi.clearAllMocks();
  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  if (originalResizeObserver) {
    globalThis.ResizeObserver = originalResizeObserver;
  } else {
    delete (globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
  }
});

describe("TodoCalendar 响应式左右分栏", () => {
  it("内容宽 342（368 宽卡片）即左右分栏，窄于 320 断点才上下堆叠", async () => {
    render(<TodoCalendar />);
    await screen.findByTestId("todo-calendar");
    const observer = MockResizeObserver.instances[MockResizeObserver.instances.length - 1];
    expect(observer).toBeTruthy();

    observer.trigger(342);
    expect(screen.getByTestId("todo-calendar")).toHaveAttribute("data-layout", "wide");
    expect(screen.getByRole("grid", { name: "月历" })).toBeInTheDocument();
    const dayPanel = screen.getByTestId("calendar-day-panel");
    expect(dayPanel).toBeInTheDocument();
    expect(dayPanel.className).toContain("w-[132px]");
    const body = screen.getByTestId("calendar-layout-body");
    expect(body.className).not.toContain("flex-col");
    // 月历列不再有 248px 硬下限（否则 342 内容宽塞不下左右两栏）
    expect(body.innerHTML).not.toContain("min-w-[248px]");
    expect(dayPanel.className).not.toContain("min-w-[168px]");

    observer.trigger(320);
    expect(screen.getByTestId("todo-calendar")).toHaveAttribute("data-layout", "wide");

    observer.trigger(280);
    expect(screen.getByTestId("todo-calendar")).toHaveAttribute("data-layout", "stacked");
    expect(screen.getByTestId("calendar-layout-body").className).toContain("flex-col");
    expect(screen.getByTestId("calendar-day-panel")).toBeInTheDocument();
  });
});

describe("Todo 默认 Tab / 默认筛选即时同步", () => {
  it("默认 Tab 配置变化后当前卡片立即切换，手动切换不被无关配置变化重置", () => {
    const { rerender, props } = renderTodoCard({ defaultTab: "once" });
    expect(screen.getByTestId("todo-tab-once")).toHaveAttribute("data-active", "true");

    rerender(<BuiltinPluginCard {...props} card={todoCard({ defaultTab: "calendar" })} />);
    expect(screen.getByTestId("todo-tab-calendar")).toHaveAttribute("data-active", "true");

    // 用户手动切回待办
    fireEvent.click(screen.getByTestId("todo-tab-once"));
    expect(screen.getByTestId("todo-tab-once")).toHaveAttribute("data-active", "true");

    // 待办数据变化但默认 Tab 未变：保持手动选择
    rerender(
      <BuiltinPluginCard
        {...props}
        card={todoCard({
          defaultTab: "calendar",
          todos: [{ id: "t1", text: "新待办", priority: "medium", done: false }],
        })}
      />,
    );
    expect(screen.getByTestId("todo-tab-once")).toHaveAttribute("data-active", "true");
  });

  it("默认筛选配置变化后当前卡片立即应用", () => {
    const { rerender, props } = renderTodoCard({ defaultFilter: "active" });
    expect(screen.getByTestId("todo-filter-active")).toHaveAttribute("data-active", "true");

    rerender(<BuiltinPluginCard {...props} card={todoCard({ defaultFilter: "all" })} />);
    expect(screen.getByTestId("todo-filter-all")).toHaveAttribute("data-active", "true");
  });

  it("设置浮层内选择默认 Tab 后浮层保持打开并把新值写回卡片配置", async () => {
    const { props } = renderTodoCard({ defaultTab: "calendar" });
    fireEvent.click(screen.getByTitle("卡片设置"));
    const modal = await screen.findByTestId("card-settings-modal");
    const trigger = within(modal).getByRole("combobox", { name: "默认 Tab" });
    expect(trigger).toHaveTextContent("日历");

    fireEvent.click(trigger);
    const option = within(modal).getByRole("option", { name: "待办" });
    fireEvent.mouseDown(option);
    fireEvent.click(option);

    // 选择选项后设置浮层不能被外部点击逻辑收起
    expect(screen.getByTestId("card-settings-modal")).toBeInTheDocument();
    expect(within(modal).queryByRole("listbox", { name: "默认 Tab" })).toBeNull();
    await waitFor(() => {
      expect(props.onUpdateCard).toHaveBeenCalled();
    });
    const nextCard = props.onUpdateCard.mock.calls.at(-1)?.[0] as {
      pluginConfig?: { defaultTab?: string };
    };
    expect(nextCard.pluginConfig?.defaultTab).toBe("once");
  });
});

describe("Todo 预览（卡栈缩略 / hover 放大）遵循默认筛选", () => {
  it("默认筛选未完成时预览不强制展示全部，设置为全部时才显示已完成条目", () => {
    const todos = [
      { id: "a", text: "未完成事项", priority: "medium", done: false },
      {
        id: "b",
        text: "已完成事项",
        priority: "medium",
        done: true,
        completedAt: "2026-12-20T10:00:00Z",
      },
    ];
    const props = {
      plugin: todoPlugin as never,
      layoutLocked: false,
      onUpdateCard: vi.fn(),
      onUpdateLayout: vi.fn(),
      onDeleteCard: vi.fn(),
    };
    const { unmount } = render(
      <CardPreviewProvider value={{ embedded: true, interactive: true }}>
        <BuiltinPluginCard
          {...props}
          card={todoCard({ defaultFilter: "active", todos })}
        />
      </CardPreviewProvider>,
    );
    expect(screen.getByTestId("todo-filter-active")).toHaveAttribute("data-active", "true");
    expect(screen.getByText("未完成事项")).toBeInTheDocument();
    expect(screen.queryByText("已完成事项")).toBeNull();
    unmount();

    render(
      <CardPreviewProvider value={{ embedded: true, interactive: false }}>
        <BuiltinPluginCard
          {...props}
          card={todoCard({ defaultFilter: "all", todos })}
        />
      </CardPreviewProvider>,
    );
    expect(screen.getByTestId("todo-filter-all")).toHaveAttribute("data-active", "true");
    expect(screen.getByText("已完成事项")).toBeInTheDocument();
  });
});
