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
  desktopLayout: { xPct: 1.2, yPct: 0.1, width: 480, height: 320 },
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
      singleClickOpen: false,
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

  it("只有 1 页时页码条也常显，点「＋」能新建第 2 页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    ipcMocks.loadCards.mockResolvedValue([organizerCard]);
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");

    // 1 页时页码条必须可见，否则用户永远点不到「＋」
    expect(screen.getByTestId("page-add")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("page-add"));

    // 新建页后应出现两个页码点
    expect(screen.getAllByTestId(/page-dot-/)).toHaveLength(2);
    expect(screen.getByTestId("page-remove")).toBeInTheDocument();
  });

  it("左栏整理卡在分页容器外，右栏只渲染当前页的卡片", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);

    const organizer = (await screen.findByText("桌面快捷整理")).closest(
      "section",
    )!;
    expect(
      organizer.closest('[data-testid="desktop-paged-layer"]'),
    ).toBeNull();

    // 第 2 页的卡片在首页不渲染
    expect(screen.queryByText("开发工具 & 入口")).toBeNull();
    fireEvent.click(screen.getByTestId("page-dot-1"));
    expect(await screen.findByText("开发工具 & 入口")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("page-dot-0"));
    expect(screen.queryByText("开发工具 & 入口")).toBeNull();
  });
  it("横向滚轮超过 40px 才翻页，PageUp/PageDown 与方向键可切页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");

    // 阈值内不翻页
    act(() => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaX: 30 }));
    });
    expect(screen.queryByText("开发工具 & 入口")).toBeNull();

    // 超过阈值切到第 2 页
    act(() => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaX: 60 }));
    });
    expect(await screen.findByText("开发工具 & 入口")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "PageUp" });
    expect(screen.queryByText("开发工具 & 入口")).toBeNull();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(await screen.findByText("开发工具 & 入口")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(screen.queryByText("开发工具 & 入口")).toBeNull();
  });
  it("拖拽落点被夹在左栏固定区右侧，不会侵入左栏或退回第 1 页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);
    fireEvent.click(await screen.findByTestId("page-dot-1"));
    const title = await screen.findByText("开发工具 & 入口");
    ipcMocks.saveCards.mockClear();

    // 第 2 页起始全局 x = 1024px（屏幕 left=420.48px），向左猛拖 600px 应被夹在第 2 页左边界（xPct=1.0），不退回第 1 页也不侵入左栏
    fireEvent.mouseDown(title, { clientX: 1000, clientY: 200 });
    fireEvent.mouseMove(window, { clientX: 400, clientY: 200 });
    fireEvent.mouseUp(window);

    await vi.waitFor(() => {
      expect(ipcMocks.saveCards).toHaveBeenCalled();
    });
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    const moved = saved.find((card) => card.id === "card-tools")!;
    expect(moved.desktopLayout.xPct).toBeGreaterThanOrEqual(0.999);
    expect(moved.desktopLayout.xPct).toBeLessThan(1.2);
    // 拖完后依然留在第 2 页可视区内
    expect(await screen.findByText("开发工具 & 入口")).toBeInTheDocument();
  });

  it("第 2 页卡片支持自由横向与纵向拖动，不会被锁在中间一列", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const page2NarrowCard: CardInstance = {
      id: "card-page2-notes",
      kind: "notes",
      title: "快捷随笔",
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      // 放在第 2 页左边界附近（global x = 1040px, inPageX = 16px, width = 260px）
      desktopLayout: { xPct: 1.0156, yPct: 0.1, width: 260, height: 220 },
      drawerOrder: 1,
    };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, page2NarrowCard]);
    render(<DesktopApp />);
    fireEvent.click(await screen.findByTestId("page-dot-1"));
    const title = await screen.findByText("快捷随笔");
    ipcMocks.saveCards.mockClear();

    // 向右拖 160px、向下拖 96px
    fireEvent.mouseDown(title, { clientX: 450, clientY: 120 });
    fireEvent.mouseMove(window, { clientX: 610, clientY: 216 });
    fireEvent.mouseUp(window);

    await vi.waitFor(() => {
      expect(ipcMocks.saveCards).toHaveBeenCalled();
    });
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    const moved = saved.find((card) => card.id === "card-page2-notes")!;
    expect(moved.desktopLayout.xPct).toBeGreaterThan(1.15);
    expect(moved.desktopLayout.yPct).toBeGreaterThan(0.18);
    expect(await screen.findByText("快捷随笔")).toBeInTheDocument();
  });

  it("在第 2 页新建卡片直接落在第 2 页空位，不闪回左栏也不与已有卡片重叠", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const page2Existing: CardInstance = {
      id: "card-sys",
      kind: "plugin",
      title: "系统资源监控",
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: { xPct: 1.0156, yPct: 0.04, width: 260, height: 220 },
      drawerOrder: 1,
    };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, page2Existing]);
    render(<DesktopApp />);

    fireEvent.click(await screen.findByTestId("page-dot-1"));
    expect(await screen.findByText("系统资源监控")).toBeInTheDocument();
    ipcMocks.saveCards.mockClear();

    // 通过悬浮球打开卡片画廊并添加「Markdown 随笔」
    fireEvent.mouseEnter(screen.getByTestId("floating-orb"));
    fireEvent.click(await screen.findByTestId("orb-action-new-card"));
    fireEvent.click(await screen.findByTestId("gallery-core-notes"));

    await vi.waitFor(() => {
      expect(ipcMocks.saveCards).toHaveBeenCalled();
    });
    // 第一次持久化就应直接落在第 2 页右栏空位，而不是先落左栏再靠 effect 补挪
    const firstSaved = ipcMocks.saveCards.mock.calls[0]?.[0] as CardInstance[];
    const created = firstSaved.find((c) => c.kind === "notes")!;
    expect(created).toBeDefined();
    expect(created.desktopLayout.xPct * 1024).toBeGreaterThanOrEqual(1024);

    // 不与第 2 页已有卡片「系统资源监控」重叠
    const aLeft = created.desktopLayout.xPct * 1024;
    const aTop = created.desktopLayout.yPct * window.innerHeight;
    const bLeft = page2Existing.desktopLayout.xPct * 1024;
    const bTop = page2Existing.desktopLayout.yPct * window.innerHeight;
    const overlaps =
      aLeft < bLeft + page2Existing.desktopLayout.width &&
      aLeft + created.desktopLayout.width > bLeft &&
      aTop < bTop + page2Existing.desktopLayout.height &&
      aTop + created.desktopLayout.height > bTop;
    expect(overlaps).toBe(false);

    // 应直接渲染在分页层第 2 页中，而非左栏固定区
    const createdTitle = await screen.findByText("Markdown 随笔");
    expect(
      createdTitle.closest('[data-testid="desktop-paged-layer"]'),
    ).not.toBeNull();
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
  singleClickOpen: false,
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
