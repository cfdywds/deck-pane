// 页码点组件测试 + 桌面翻页接线测试（页码点渲染、点击跳转、单页不渲染、平移与滚轮/键盘）
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageDots } from "../components/PageDots";
import type { CardInstance } from "../shared/types";
import { DrawerApp } from "../windows/DrawerApp";

const ipcMocks = vi.hoisted(() => ({
  loadCards: vi.fn(),
  saveCards: vi.fn(),
  loadLayoutHistory: vi.fn(),
  saveLayoutHistory: vi.fn(),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
  listPlugins: vi.fn(),
  readWallpaperInfo: vi.fn(),
  updateDesktopHitRects: vi.fn(),
  openSettingsWindow: vi.fn(),
  hideDrawer: vi.fn(),
  listenCardsUpdated: vi.fn(),
  listenSettingsUpdated: vi.fn(),
  listenPluginsUpdated: vi.fn(),
  listenHotkeyNewCard: vi.fn(),
  listenHotkeyQuickNote: vi.fn(),
  listenHotkeyGlobalSearch: vi.fn(),
  listenDrawerShown: vi.fn(),
  listenLayoutHistoryUpdated: vi.fn(),
  listenEvent: vi.fn(),
}));

vi.mock("../shared/ipc", () => ({
  isTauriRuntime: () => false,
  listenReminderDue: async () => () => {},
  loadCards: ipcMocks.loadCards,
  saveCards: ipcMocks.saveCards,
  loadLayoutHistory: ipcMocks.loadLayoutHistory,
  saveLayoutHistory: ipcMocks.saveLayoutHistory,
  loadSettings: ipcMocks.loadSettings,
  saveSettings: ipcMocks.saveSettings,
  listPlugins: ipcMocks.listPlugins,
  readWallpaperInfo: ipcMocks.readWallpaperInfo,
  updateDesktopHitRects: ipcMocks.updateDesktopHitRects,
  openSettingsWindow: ipcMocks.openSettingsWindow,
  hideDrawer: ipcMocks.hideDrawer,
  listenCardsUpdated: ipcMocks.listenCardsUpdated,
  listenSettingsUpdated: ipcMocks.listenSettingsUpdated,
  listenPluginsUpdated: ipcMocks.listenPluginsUpdated,
  listenHotkeyNewCard: ipcMocks.listenHotkeyNewCard,
  listenHotkeyQuickNote: ipcMocks.listenHotkeyQuickNote,
  listenHotkeyGlobalSearch: ipcMocks.listenHotkeyGlobalSearch,
  listenDrawerShown: ipcMocks.listenDrawerShown,
  listenLayoutHistoryUpdated: ipcMocks.listenLayoutHistoryUpdated,
  listenEvent: ipcMocks.listenEvent,
}));

afterEach(cleanup);

describe("PageDots", () => {
  it("渲染页码点并高亮当前页", () => {
    render(<PageDots page={1} pageCount={3} onJump={vi.fn()} />);
    expect(screen.getAllByRole("button")).toHaveLength(3);
    expect(screen.getByTestId("page-dot-1")).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("点击跳转到目标页", () => {
    const onJump = vi.fn();
    render(<PageDots page={0} pageCount={3} onJump={onJump} />);
    fireEvent.click(screen.getByTestId("page-dot-2"));
    expect(onJump).toHaveBeenCalledWith(2);
  });

  it("单页时不渲染", () => {
    const { container } = render(
      <PageDots page={0} pageCount={1} onJump={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });
});

// 1024px 窗口下：整理卡 x=0.02/宽 400 → 左栏右边界 420.48px，页宽 603.52px；
// 右侧卡片右边界 1452.8px（窗口变窄后遗留的越界坐标）→ 内容宽 1032.32px → 2 页
const PAGE_WIDTH_PX = 603.52;

const organizerCard: CardInstance = {
  id: "starter-organizer",
  kind: "plugin",
  title: "桌面快捷整理",
  pluginTypeId: "desktop-organizer",
  items: [],
  hidden: false,
  pinnedInDrawer: false,
  desktopLayout: { xPct: 0.02, yPct: 0.02, width: 400, height: 600 },
  drawerOrder: 0,
};

const oversizeCard: CardInstance = {
  id: "card-tools",
  kind: "container",
  title: "开发工具 & 入口",
  items: [],
  hidden: false,
  pinnedInDrawer: false,
  desktopLayout: { xPct: 0.95, yPct: 0.1, width: 480, height: 320 },
  drawerOrder: 1,
};

describe("DesktopApp 视口翻页接线", () => {
  const originalWidth = window.innerWidth;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 1024,
    });
    ipcMocks.loadCards.mockResolvedValue([organizerCard, oversizeCard]);
    ipcMocks.loadLayoutHistory.mockResolvedValue([]);
    ipcMocks.loadSettings.mockResolvedValue({
      themeId: "light-frosted",
      dockEdge: "right",
      hoverDebounceMs: 120,
      hideDelayMs: 300,
      fullscreenQuiet: true,
      layoutLocked: false,
      autostart: false,
      orbPosition: { xPct: 0.9, yPct: 0.8 },
      hotkeys: {
        toggleDrawer: "Alt+\\",
        newCard: "Ctrl+Alt+N",
        quickNote: "Ctrl+Alt+Q",
        globalSearch: "Ctrl+Alt+F",
      },
      enabledPlugins: [],
    });
    ipcMocks.listPlugins.mockResolvedValue([]);
    ipcMocks.readWallpaperInfo.mockResolvedValue({ path: null });
    ipcMocks.updateDesktopHitRects.mockResolvedValue(undefined);
    ipcMocks.saveCards.mockResolvedValue(undefined);
    ipcMocks.saveSettings.mockResolvedValue(undefined);
    ipcMocks.saveLayoutHistory.mockResolvedValue(undefined);
    ipcMocks.listenCardsUpdated.mockResolvedValue(() => {});
    ipcMocks.listenSettingsUpdated.mockResolvedValue(() => {});
    ipcMocks.listenPluginsUpdated.mockResolvedValue(() => {});
    ipcMocks.listenHotkeyNewCard.mockResolvedValue(() => {});
    ipcMocks.listenHotkeyQuickNote.mockResolvedValue(() => {});
    ipcMocks.listenDrawerShown.mockResolvedValue(() => {});
    ipcMocks.listenLayoutHistoryUpdated.mockResolvedValue(() => {});
    ipcMocks.listenEvent.mockResolvedValue(() => {});
  });

  afterEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: originalWidth,
    });
  });

  it("左栏整理卡留在平移容器外，右侧卡片随页码点平移", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);

    // 左栏固定卡在容器外，右侧卡片在平移容器内
    const organizer = (await screen.findByText("桌面快捷整理")).closest(
      "section",
    )!;
    expect(
      organizer.closest('[data-testid="desktop-paged-layer"]'),
    ).toBeNull();
    const pagedCard = screen.getByText("开发工具 & 入口").closest("section")!;
    expect(
      pagedCard.closest('[data-testid="desktop-paged-layer"]'),
    ).not.toBeNull();

    const layer = screen.getByTestId("desktop-paged-layer");
    expect(layer.style.transform).toBe("translateX(0px)");

    // 三页以下时页码点只在多页时出现，点击第 2 页按页宽整页平移
    expect(screen.getAllByTestId(/page-dot-/)).toHaveLength(2);
    fireEvent.click(screen.getByTestId("page-dot-1"));
    expect(layer.style.transform).toBe(`translateX(-${PAGE_WIDTH_PX}px)`);

    fireEvent.click(screen.getByTestId("page-dot-0"));
    expect(layer.style.transform).toBe("translateX(0px)");
  });

  it("横向滚轮超过 40px 才翻页且 400ms 内不连翻，PageUp/PageDown 可翻页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);
    await screen.findByText("开发工具 & 入口");
    const layer = screen.getByTestId("desktop-paged-layer");

    // 阈值内的横向滚动不翻页
    act(() => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaX: 30 }));
    });
    expect(layer.style.transform).toBe("translateX(0px)");

    // 超过阈值翻到第 2 页，紧接着的滚动被 400ms 冷却吞掉（不越界翻页）
    act(() => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaX: 60 }));
    });
    expect(layer.style.transform).toBe(`translateX(-${PAGE_WIDTH_PX}px)`);
    act(() => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaX: 60 }));
    });
    expect(layer.style.transform).toBe(`translateX(-${PAGE_WIDTH_PX}px)`);

    // PageUp / PageDown 回到首页并再次翻页
    fireEvent.keyDown(window, { key: "PageUp" });
    expect(layer.style.transform).toBe("translateX(0px)");
    fireEvent.keyDown(window, { key: "PageDown" });
    expect(layer.style.transform).toBe(`translateX(-${PAGE_WIDTH_PX}px)`);
  });

  it("拖拽落点被夹在左栏固定区右侧，不会侵入左栏", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);
    const title = await screen.findByText("开发工具 & 入口");
    ipcMocks.saveCards.mockClear();

    // 从右向左拖 600px：原始落点 372.8px 已在左栏（右边界 420.48px）内
    fireEvent.mouseDown(title, { clientX: 1000, clientY: 200 });
    fireEvent.mouseMove(window, { clientX: 400, clientY: 200 });
    fireEvent.mouseUp(window);

    await vi.waitFor(() => {
      expect(ipcMocks.saveCards).toHaveBeenCalled();
    });
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    const moved = saved.find((card) => card.id === "card-tools")!;
    // 左边缘不得小于左栏右边界（xPct 保留 4 位小数，留 0.1px 舍入容差）
    expect(moved.desktopLayout.xPct * 1024).toBeGreaterThanOrEqual(420.3);
    // 确实发生了拖拽（从 0.95 向左移动），而不是拖拽未生效
    expect(moved.desktopLayout.xPct).toBeLessThan(0.95);
  });
});

// 抽屉侧：无左栏固定，按每页 4 张切分，搜索变化回到第一页
const drawerSettingsSeed = {
  themeId: "light-frosted",
  dockEdge: "right",
  hoverDebounceMs: 120,
  hideDelayMs: 300,
  fullscreenQuiet: true,
  layoutLocked: false,
  autostart: false,
  orbPosition: { xPct: 0.9, yPct: 0.8 },
  hotkeys: {
    toggleDrawer: "Alt+\\",
    newCard: "Ctrl+Alt+N",
    quickNote: "Ctrl+Alt+Q",
    globalSearch: "Ctrl+Alt+F",
  },
  enabledPlugins: [],
};

describe("DrawerApp 抽屉翻页", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const cards: CardInstance[] = Array.from({ length: 5 }, (_, index) => ({
      id: `drawer-card-${index}`,
      kind: "container" as const,
      title: `抽屉卡片 ${index}`,
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: {
        xPct: Number((0.1 * index).toFixed(2)),
        yPct: 0.1,
        width: 300,
        height: 260,
      },
      drawerOrder: index,
    }));
    ipcMocks.loadCards.mockResolvedValue(cards);
    ipcMocks.loadLayoutHistory.mockResolvedValue([]);
    ipcMocks.loadSettings.mockResolvedValue(drawerSettingsSeed);
    ipcMocks.listPlugins.mockResolvedValue([]);
    ipcMocks.saveCards.mockResolvedValue(undefined);
    ipcMocks.saveSettings.mockResolvedValue(undefined);
    ipcMocks.saveLayoutHistory.mockResolvedValue(undefined);
    ipcMocks.hideDrawer.mockResolvedValue(undefined);
    ipcMocks.listenCardsUpdated.mockResolvedValue(() => {});
    ipcMocks.listenSettingsUpdated.mockResolvedValue(() => {});
    ipcMocks.listenPluginsUpdated.mockResolvedValue(() => {});
    ipcMocks.listenHotkeyNewCard.mockResolvedValue(() => {});
    ipcMocks.listenHotkeyQuickNote.mockResolvedValue(() => {});
    ipcMocks.listenHotkeyGlobalSearch.mockResolvedValue(() => {});
    ipcMocks.listenDrawerShown.mockResolvedValue(() => {});
    ipcMocks.listenLayoutHistoryUpdated.mockResolvedValue(() => {});
    ipcMocks.listenEvent.mockResolvedValue(() => {});
  });

  it("超过每页容量时出现页码点，翻页切换可见卡片且搜索重置回第一页", async () => {
    render(<DrawerApp />);

    expect(await screen.findByText("抽屉卡片 0")).toBeInTheDocument();
    expect(screen.getByText("抽屉卡片 3")).toBeInTheDocument();
    expect(screen.queryByText("抽屉卡片 4")).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/page-dot-/)).toHaveLength(2);

    fireEvent.click(screen.getByTestId("page-dot-1"));
    expect(screen.getByText("抽屉卡片 4")).toBeInTheDocument();
    expect(screen.queryByText("抽屉卡片 0")).not.toBeInTheDocument();

    // 搜索条件变化后回到第一页
    fireEvent.change(
      screen.getByPlaceholderText("🔍 搜索卡片/工具/随笔..."),
      { target: { value: "抽屉卡片" } },
    );
    expect(screen.getByText("抽屉卡片 0")).toBeInTheDocument();
    expect(screen.queryByText("抽屉卡片 4")).not.toBeInTheDocument();
  });
});
