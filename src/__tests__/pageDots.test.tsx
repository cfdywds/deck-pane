// 页码点组件测试 + 桌面翻页接线测试（页码点渲染、点击跳转、单页不渲染、平移与滚轮/键盘）
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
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
  listenReminderActed: async () => () => {},
  listenRemindersUpdated: async () => () => {},
  reminderDeleteBySource: async () => {},
  reminderQuery: async () => [],
  capsuleShow: async () => {},
  isTauriRuntime: () => false,
  listenReminderDue: async () => () => {},
  listenCardReveal: async () => () => {},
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
    window.localStorage.clear();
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

  it("显式页码独立于页内横坐标，切页后显示对应卡片", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const explicit = { ...oversizeCard, desktopLayout: { ...oversizeCard.desktopLayout, page: 1, xPct: 0.55 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, explicit]);
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");
    expect(screen.queryByText("开发工具 & 入口")).toBeNull();
    fireEvent.click(screen.getByTestId("page-dot-1"));
    expect(await screen.findByText("开发工具 & 入口")).toBeInTheDocument();
  });

  it("拖动显式分页卡片后仍保存页内坐标和页码", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const explicit = { ...oversizeCard, desktopLayout: { ...oversizeCard.desktopLayout, page: 1, xPct: 0.5 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, explicit]);
    render(<DesktopApp />);
    fireEvent.click(await screen.findByTestId("page-dot-1"));
    const title = await screen.findByText("开发工具 & 入口");
    ipcMocks.saveCards.mockClear();
    fireEvent.mouseDown(title, { clientX: 550, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 600, clientY: 150 });
    fireEvent.mouseUp(window);
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    const rect = saved.find((c) => c.id === explicit.id)!.desktopLayout;
    expect(rect.page).toBe(1);
    expect(rect.xPct).toBeLessThan(1);
  });

  it("显式分页卡片可以手动拖到下一页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const explicit = { ...oversizeCard, desktopLayout: { ...oversizeCard.desktopLayout, page: 0, xPct: 0.5 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, explicit]);
    window.localStorage.setItem("td_desktop_pages", "2");
    render(<DesktopApp />);
    const title = await screen.findByText("开发工具 & 入口");
    ipcMocks.saveCards.mockClear();
    fireEvent.mouseDown(title, { clientX: 550, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 1000, clientY: 100 });
    fireEvent.mouseUp(window);
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    expect(saved.find((c) => c.id === explicit.id)!.desktopLayout.page).toBe(1);
  });

  it("没有整理卡时显式分页卡片也能拖到下一页，并可从左边缘松手拖回上一页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const explicit = { ...oversizeCard, desktopLayout: { ...oversizeCard.desktopLayout, page: 0, xPct: 0.1 } };
    ipcMocks.loadCards.mockResolvedValue([explicit]);
    window.localStorage.setItem("td_desktop_pages", "2");
    render(<DesktopApp />);
    const title = await screen.findByText("开发工具 & 入口");
    ipcMocks.saveCards.mockClear();
    fireEvent.mouseDown(title, { clientX: 100, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 1010, clientY: 100 });
    fireEvent.mouseUp(window);
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    let saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    expect(saved.find((c) => c.id === explicit.id)!.desktopLayout.page).toBe(1);

    // 在第 2 页把卡片拖到左边缘热区（clientX = 12 <= 28）松手，应顺利回到第 1 页
    ipcMocks.saveCards.mockClear();
    const titleOnP1 = await screen.findByText("开发工具 & 入口");
    fireEvent.mouseDown(titleOnP1, { clientX: 300, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 12, clientY: 100 });
    fireEvent.mouseUp(window);
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    expect(saved.find((c) => c.id === explicit.id)!.desktopLayout.page).toBe(0);
  });

  it("拖拽卡片到右边缘停留触发自动翻页后直接松手，只翻 1 页不重复跳页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const explicit = { ...oversizeCard, desktopLayout: { ...oversizeCard.desktopLayout, page: 0, xPct: 0.5 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, explicit]);
    window.localStorage.setItem("td_desktop_pages", "3");
    render(<DesktopApp />);
    const title = await screen.findByText("开发工具 & 入口");
    ipcMocks.saveCards.mockClear();

    fireEvent.mouseDown(title, { clientX: 550, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 1015, clientY: 100 });
    // 等待 450ms 停留自动翻页触发（从第 0 页翻到第 1 页）
    await new Promise((r) => setTimeout(r, 520));
    // 直接松手，卡片应稳稳落在第 1 页，而不会被再次推到第 2 页
    fireEvent.mouseUp(window);

    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    expect(saved.find((c) => c.id === explicit.id)!.desktopLayout.page).toBe(1);
  });

  it("底部分页栏精准居中在右栏工作区，且悬停滚轮可直接翻页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");
    const pageBar = screen.getByTestId("desktop-page-bar");
    // 1024px 窗口下左栏右界 420.48px、右栏宽 603.52px → 右栏中心约 722px，绝不落到全屏 512px 撞上左卡
    expect(Number.parseInt(pageBar.style.left, 10)).toBeGreaterThan(700);
    expect(screen.queryByRole("scrollbar", { name: "桌面页面滚动" })).toBeNull();

    // 普通鼠标在底部分页栏上直接纵向滚轮即可丝滑翻页
    fireEvent.wheel(pageBar, { deltaY: 100 });
    expect(await screen.findByText("开发工具 & 入口")).toBeInTheDocument();
  });

  it("一体化桌面控制岛：工具菜单支持悬停/点击锁定、主题连点不关、与页签预览互斥，隐藏全部卡片后自动收缩为恢复胶囊", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const p0 = { ...oversizeCard, id: "p0", title: "待办卡", desktopLayout: { ...oversizeCard.desktopLayout, page: 0, xPct: 0.5 } };
    const p1 = { ...oversizeCard, id: "p1", title: "次页卡", desktopLayout: { ...oversizeCard.desktopLayout, page: 1, xPct: 0.5 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, p0, p1]);
    render(<DesktopApp />);
    await screen.findByText("待办卡");

    // 1. 当前页有卡片时不渲染多余的「删除空白页」按钮
    expect(screen.queryByTestId("page-remove")).toBeNull();

    // 2. 先悬停页签弹出预览，再点击品牌工具图标锁定展开：页签预览互斥自动收起
    fireEvent.mouseEnter(screen.getByTestId("page-dot-1"));
    expect(await screen.findByTestId("page-preview-1")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("floating-orb-handle"));
    expect(screen.getByTestId("dock-tools-menu")).toBeInTheDocument();
    expect(screen.queryByTestId("page-preview-1")).toBeNull();

    // 3. 点击「切换主题外观」保持菜单打开，便于连点预览；按 Esc 收起
    fireEvent.click(screen.getByTestId("orb-action-cycle-theme"));
    expect(screen.getByTestId("dock-tools-menu")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await vi.waitFor(() => expect(screen.queryByTestId("dock-tools-menu")).toBeNull());

    // 4. 隐藏全部卡片后，底栏收缩为极简「显示卡片」恢复胶囊，点击一键恢复
    fireEvent.mouseEnter(screen.getByTestId("floating-orb"));
    fireEvent.click(screen.getByTestId("orb-action-toggle-hide-all"));
    expect(screen.queryByText("待办卡")).toBeNull();
    const restoreBtn = screen.getByTestId("dock-restore-cards");
    expect(restoreBtn).toHaveTextContent("显示卡片");

    fireEvent.click(restoreBtn);
    expect(await screen.findByText("待办卡")).toBeInTheDocument();
  });

  it("切页时通过像素级 GPU 滑轨丝滑平移，首屏懒挂载、访问过即保活防快滚卡顿，动画结束释放 will-change", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const p0 = { ...oversizeCard, id: "p0", title: "第一页卡片", desktopLayout: { ...oversizeCard.desktopLayout, page: 0, xPct: 0.5 } };
    const p1 = { ...oversizeCard, id: "p1", title: "第二页卡片", desktopLayout: { ...oversizeCard.desktopLayout, page: 1, xPct: 0.5 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, p0, p1]);
    render(<DesktopApp />);
    await screen.findByText("第一页卡片");
    // 首屏未访问第 2 页时懒加载不挂载，省内存
    expect(screen.queryByText("第二页卡片")).toBeNull();
    const track = screen.getByTestId("desktop-slide-track");
    expect(track.style.transform).toBe("translate3d(0px, 0, 0)");

    fireEvent.click(screen.getByTestId("page-dot-1"));
    expect(screen.getByText("第二页卡片")).toBeInTheDocument();
    expect(track.style.transform).not.toBe("translate3d(0px, 0, 0)");
    expect(track.style.willChange).toBe("transform");

    // 动画结束后撤掉 will-change 释放合成层，同时第 1 页保活在非激活槽位（再次切回 0 重挂载）
    await vi.waitFor(() => expect(track.style.willChange).toBe("auto"));
    expect(screen.getByText("第一页卡片").closest("[data-page-slot]")).toHaveAttribute(
      "data-page-active",
      "false",
    );
    expect(screen.getByText("第二页卡片").closest("[data-page-slot]")).toHaveAttribute(
      "data-page-active",
      "true",
    );
  });

  it("新建空白页展示轻盈引导卡，支持删除任意中间空白页并自动前移后续页卡片", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const p0 = { ...oversizeCard, id: "p0", title: "首卡", desktopLayout: { ...oversizeCard.desktopLayout, page: 0, xPct: 0.5 } };
    const p2 = { ...oversizeCard, id: "p2", title: "末页卡", desktopLayout: { ...oversizeCard.desktopLayout, page: 2, xPct: 0.5 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, p0, p2]);
    render(<DesktopApp />);
    await screen.findByText("首卡");

    // 切到空的中间页（第 2 页）
    fireEvent.click(screen.getByTestId("page-dot-1"));
    expect(await screen.findByTestId("empty-page-guide")).toHaveTextContent("第 2 页为空白页");
    expect(screen.getByTestId("page-remove")).not.toBeDisabled();

    // 删除中间空白页后，原第 3 页的卡片前移到第 2 页
    ipcMocks.saveCards.mockClear();
    fireEvent.click(screen.getByTestId("page-remove"));
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)![0] as CardInstance[];
    expect(saved.find((c) => c.id === "p2")?.desktopLayout.page).toBe(1);
    expect(screen.getAllByTestId(/page-dot-/)).toHaveLength(2);
  });

  it("卡片更多菜单支持一键移动到指定页面或新建空白页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const card0 = { ...oversizeCard, id: "move-me", title: "待移动卡片", desktopLayout: { ...oversizeCard.desktopLayout, page: 0, xPct: 0.5 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, card0]);
    render(<DesktopApp />);
    const title = await screen.findByText("待移动卡片");
    const section = title.closest("section")!;
    ipcMocks.saveCards.mockClear();

    fireEvent.click(within(section).getByTitle("卡片选项"));
    fireEvent.click(screen.getByTestId("card-move-page-new"));

    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)![0] as CardInstance[];
    expect(saved.find((c) => c.id === "move-me")?.desktopLayout.page).toBe(1);
    expect(screen.getAllByTestId(/page-dot-/)).toHaveLength(2);
  });

  it("触控板连续小幅横向滚轮累计超过阈值即可顺滑翻页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");
    // 连续 3 次 18px 微小横滑，累计 54px > 40px 触发翻页
    act(() => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaX: 18 }));
      window.dispatchEvent(new WheelEvent("wheel", { deltaX: 18 }));
      window.dispatchEvent(new WheelEvent("wheel", { deltaX: 18 }));
    });
    expect(await screen.findByText("开发工具 & 入口")).toBeInTheDocument();
  });

  it("页签直接展示各页卡片摘要，悬停可预览并一键直达卡片；侧边翻页耳翼与 Alt+数字键/鼠标侧键均可切页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const p0 = { ...oversizeCard, id: "p0", title: "Todo 待办", desktopLayout: { ...oversizeCard.desktopLayout, page: 0, xPct: 0.5 } };
    const p1 = { ...oversizeCard, id: "p1", title: "邮箱聚合", desktopLayout: { ...oversizeCard.desktopLayout, page: 1, xPct: 0.5 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, p0, p1]);
    render(<DesktopApp />);
    await screen.findByText("Todo 待办");

    // 页签不再只是盲点，直接显示该页卡片名称摘要
    expect(screen.getByTestId("page-dot-0")).toHaveTextContent("Todo");
    expect(screen.getByTestId("page-dot-1")).toHaveTextContent("邮箱聚合");

    // 右侧中段翻页耳翼可直接点击切到下一页
    fireEvent.click(screen.getByTestId("page-wing-next"));
    expect(await screen.findByText("邮箱聚合")).toBeInTheDocument();

    // 鼠标大拇指后退侧键（button=3）切回上一页
    fireEvent.mouseUp(window, { button: 3 });
    await vi.waitFor(() =>
      expect(screen.getByTestId("page-dot-0")).toHaveAttribute("aria-current", "page"),
    );

    // 悬停第 2 页页签弹出卡片列表气泡，点击卡片名直接切过去
    fireEvent.mouseEnter(screen.getByTestId("page-dot-1"));
    const jumpCardBtn = await screen.findByTestId("page-preview-card-p1");
    fireEvent.click(jumpCardBtn);
    expect(await screen.findByText("邮箱聚合")).toBeInTheDocument();

    // Alt + 1 一键直达第 1 页
    fireEvent.keyDown(window, { key: "1", altKey: true });
    await vi.waitFor(() =>
      expect(screen.getByTestId("page-dot-0")).toHaveAttribute("aria-current", "page"),
    );
  });

  it("右栏智能滚轮：标题栏与无溢出卡片内容区直接滚轮翻页，长列表卡片不抢滚轮，空白桌面事件仅右栏生效", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    let blankWheelHandler: ((payload: unknown) => void) | undefined;
    ipcMocks.listenEvent.mockImplementation(async (eventName: string, handler: (p: unknown) => void) => {
      if (eventName === "desktop:blank-wheel") {
        blankWheelHandler = handler;
      }
      return () => {};
    });

    const p0 = { ...oversizeCard, id: "p0", title: "短待办卡", desktopLayout: { ...oversizeCard.desktopLayout, page: 0, xPct: 0.5 } };
    const p1 = { ...oversizeCard, id: "p1", title: "次页监控", desktopLayout: { ...oversizeCard.desktopLayout, page: 1, xPct: 0.5 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, p0, p1]);
    render(<DesktopApp />);
    const cardTitle = await screen.findByText("短待办卡");
    const cardSection = cardTitle.closest("[data-card-id]")!;

    // 1. 有内部滚动条的卡片内容区：绝不抢滚轮
    const scrollableBody = document.createElement("div");
    scrollableBody.style.overflowY = "auto";
    Object.defineProperty(scrollableBody, "scrollHeight", { value: 600 });
    Object.defineProperty(scrollableBody, "clientHeight", { value: 200 });
    cardSection.appendChild(scrollableBody);
    fireEvent.wheel(scrollableBody, { deltaY: 120 });
    expect(screen.getByTestId("page-dot-0")).toHaveAttribute("aria-current", "page");
    scrollableBody.remove();

    // 2. 卡片标题栏直接向下滚轮 → 丝滑翻到下一页
    fireEvent.wheel(cardTitle, { deltaY: 120 });
    expect(await screen.findByText("次页监控")).toBeInTheDocument();

    // 3. Rust 空白桌面滚轮事件：落在左栏区域（screenX = 100 < 420）不误翻，落在右栏（screenX = 700）向上滚回第 1 页
    await new Promise((r) => setTimeout(r, 360));
    expect(blankWheelHandler).toBeDefined();
    act(() => {
      blankWheelHandler!({ delta: -120, screenX: 100, screenY: 300 });
    });
    expect(screen.getByTestId("page-dot-1")).toHaveAttribute("aria-current", "page");

    act(() => {
      blankWheelHandler!({ delta: -120, screenX: 700, screenY: 300 });
    });
    await vi.waitFor(() =>
      expect(screen.getByTestId("page-dot-0")).toHaveAttribute("aria-current", "page"),
    );

    // 4. 无内部溢出的卡片内容区直接向下滚轮 → 让渡给翻页
    await new Promise((r) => setTimeout(r, 360));
    const freshSection = (await screen.findByText("短待办卡")).closest("[data-card-id]")!;
    const plainBody = document.createElement("div");
    freshSection.appendChild(plainBody);
    fireEvent.wheel(plainBody, { deltaY: 120 });
    expect(await screen.findByText("次页监控")).toBeInTheDocument();
    plainBody.remove();
  });

  it("视口变化时迁移旧页码并保留原分辨率档案", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");
    ipcMocks.saveCards.mockClear();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    fireEvent(window, new Event("resize"));
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    const rect = saved.find((c) => c.id === oversizeCard.id)!;
    expect(rect.desktopLayout.page).toBe(1);
    expect(rect.desktopLayoutsByViewport?.[`${1024}x${window.innerHeight}`]?.page).toBe(1);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    fireEvent(window, new Event("resize"));
    await vi.waitFor(() => expect(ipcMocks.saveCards.mock.calls.length).toBeGreaterThanOrEqual(2));
    const restored = (ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[]).find((c) => c.id === oversizeCard.id)!;
    expect(restored.desktopLayout.width).toBe(oversizeCard.desktopLayout.width);
    expect(restored.desktopLayout.page).toBe(1);
  });

  it("连续尺寸变化合并为一次布局切换", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");
    ipcMocks.saveCards.mockClear();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
    fireEvent(window, new Event("resize"));
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    fireEvent(window, new Event("resize"));
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    expect(ipcMocks.saveCards).toHaveBeenCalledTimes(1);
    const saved = ipcMocks.saveCards.mock.calls[0][0] as CardInstance[];
    expect(saved.find((c) => c.id === oversizeCard.id)?.desktopLayoutsByViewport?.[`800x${window.innerHeight}`]).toBeDefined();
  });

  it("切屏期间其他窗口新增卡片时重新读取并重新计算", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const added = { ...oversizeCard, id: "concurrent", title: "并发新增", desktopLayout: { ...oversizeCard.desktopLayout, xPct: 0.5 } };
    ipcMocks.loadCards.mockResolvedValueOnce([organizerCard, oversizeCard]).mockResolvedValue([organizerCard, oversizeCard, added]);
    ipcMocks.saveCards.mockRejectedValueOnce("卡片列表已变化，请重新计算布局").mockResolvedValue(undefined);
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    fireEvent(window, new Event("resize"));
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalledTimes(2));
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    expect(saved.find((c) => c.id === "concurrent")?.desktopLayoutsByViewport?.[`800x${window.innerHeight}`]).toBeDefined();
  });

  it("重启时切回已有分辨率并还原对应布局", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    window.localStorage.setItem("td_active_viewport_v1", "1200x800");
    const targetKey = `1024x${window.innerHeight}`;
    const initial = { ...oversizeCard, desktopLayout: { ...oversizeCard.desktopLayout, page: 0, xPct: 0.5 }, desktopLayoutsByViewport: { [targetKey]: { page: 0, xPct: 0.5, yPct: 0.1, canvasY: 70, width: 300, height: 240 } } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, initial]);
    render(<DesktopApp />);
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    expect(saved.find((c) => c.id === initial.id)?.desktopLayout.width).toBe(300);
  });

  it("屏幕过窄时整理卡进入可滚动页面以释放横向空间", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 480 });
    ipcMocks.loadCards.mockResolvedValue([organizerCard]);
    render(<DesktopApp />);
    const organizer = (await screen.findByText("桌面快捷整理")).closest("section");
    expect(organizer?.closest('[data-testid="desktop-paged-layer"]')).not.toBeNull();
  });

  it("屏幕过窄时仍能切换已有分页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 480 });
    const page2 = { ...oversizeCard, desktopLayout: { ...oversizeCard.desktopLayout, page: 1, xPct: 0.1 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, page2]);
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");
    fireEvent.click(screen.getByTestId("page-dot-1"));
    expect(await screen.findByText("开发工具 & 入口")).toBeInTheDocument();
  });

  it("窄屏整理卡占满首屏后，新卡片自动流转到下一页而不重叠", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 480 });
    ipcMocks.loadCards.mockResolvedValue([organizerCard]);
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");
    ipcMocks.saveCards.mockClear();
    fireEvent.mouseEnter(screen.getByTestId("floating-orb"));
    fireEvent.click(await screen.findByTestId("orb-action-new-card"));
    fireEvent.click(await screen.findByTestId("gallery-core-notes"));
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    const notes = saved.find((c) => c.kind === "notes")!;
    expect(notes.desktopLayout.page).toBe(1);
    expect(notes.desktopLayout.canvasY).toBeLessThan(200);
  });

  it("手动新建页面不得超过四页", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    ipcMocks.loadCards.mockResolvedValue([organizerCard]);
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByTestId("page-add"));
    expect(screen.getAllByTestId(/page-dot-/)).toHaveLength(4);
    expect(screen.getByTestId("page-add")).toBeDisabled();
  });

  it("工作区过窄无法安全放置时提醒用户并保留原数据", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");
    ipcMocks.saveCards.mockClear();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 });
    fireEvent(window, new Event("resize"));
    expect(await screen.findByRole("alert")).toHaveTextContent("空间不足");
    expect(ipcMocks.saveCards).not.toHaveBeenCalled();
  });

  it("启动时工作区过窄后再扩大，仍按原视口迁移旧页码", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    window.localStorage.setItem("td_active_viewport_v1", `1024x${window.innerHeight}`);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 320 });
    render(<DesktopApp />);
    expect(await screen.findByRole("alert")).toHaveTextContent("空间不足");
    ipcMocks.saveCards.mockClear();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    fireEvent(window, new Event("resize"));
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    expect(saved.find((c) => c.id === oversizeCard.id)?.desktopLayout.page).toBe(1);
  });

  it("切屏保存失败回退后不会误记新视口为原始视口", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);
    await screen.findByText("桌面快捷整理");
    ipcMocks.saveCards.mockClear();
    ipcMocks.saveCards.mockRejectedValueOnce(new Error("synthetic write failure"));
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 800 });
    fireEvent(window, new Event("resize"));
    expect(await screen.findByRole("alert")).toHaveTextContent("保存失败");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    fireEvent(window, new Event("resize"));
    expect(ipcMocks.saveCards).toHaveBeenCalledTimes(1);
  });

  it("当前页满屏后新增卡片自动流转到下一页并平滑切过去", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const full = { ...oversizeCard, desktopLayout: { page: 0, xPct: 0.45, yPct: 0.03, canvasY: 32, width: 500, height: 700 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, full]);
    render(<DesktopApp />);
    await screen.findByText("开发工具 & 入口");
    ipcMocks.saveCards.mockClear();
    fireEvent.mouseEnter(screen.getByTestId("floating-orb"));
    fireEvent.click(await screen.findByTestId("orb-action-new-card"));
    fireEvent.click(await screen.findByTestId("gallery-core-notes"));
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    const created = saved.find((c) => c.kind === "notes")!;
    expect(created.desktopLayout.page).toBe(1);
    expect(created.desktopLayout.canvasY).toBeLessThan(200);
    expect(screen.getByTestId("page-dot-1")).toHaveAttribute("aria-current", "page");
  });

  it("快捷随笔入口在当前页已满时自动落到下一页安全空位", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const full = { ...oversizeCard, desktopLayout: { page: 0, xPct: 0.45, yPct: 0.03, canvasY: 32, width: 500, height: 700 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, full]);
    render(<DesktopApp />);
    await screen.findByText("开发工具 & 入口");
    ipcMocks.saveCards.mockClear();
    const callback = ipcMocks.listenHotkeyQuickNote.mock.calls[0][0] as () => void;
    act(() => callback());
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    expect(saved.find((c) => c.kind === "notes")?.desktopLayout.page).toBe(1);
  });

  it("一键补齐在首屏已满时自动流转到后续页而不重叠压在满页上", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const full = { ...oversizeCard, desktopLayout: { page: 0, xPct: 0.45, yPct: 0.03, canvasY: 32, width: 500, height: 700 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, full]);
    render(<DesktopApp />);
    await screen.findByText("开发工具 & 入口");
    ipcMocks.saveCards.mockClear();
    fireEvent.mouseEnter(screen.getByTestId("floating-orb"));
    fireEvent.click(await screen.findByTestId("orb-action-new-card"));
    fireEvent.click(screen.getByRole("button", { name: "一键补齐" }));
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    const added = saved.filter((c) => c.id.startsWith("starter-") && c.id !== "starter-organizer");
    expect(added.length).toBeGreaterThan(0);
    for (const item of added) expect(item.desktopLayout.page).toBeGreaterThanOrEqual(1);
  });

  it("重排紧凑布局时保留各卡片的显式页码", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const one = { ...oversizeCard, id: "one", title: "第一页卡片", desktopLayout: { ...oversizeCard.desktopLayout, page: 0, xPct: 0.5 } };
    const two = { ...oversizeCard, id: "two", title: "第二页卡片", desktopLayout: { ...oversizeCard.desktopLayout, page: 1, xPct: 0.5 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, one, two]);
    render(<DesktopApp />);
    await screen.findByText("第一页卡片");
    ipcMocks.saveCards.mockClear();
    fireEvent.mouseEnter(screen.getByTestId("floating-orb"));
    fireEvent.click(await screen.findByTestId("orb-action-new-card"));
    fireEvent.click(within(screen.getByTestId("card-gallery-modal")).getByRole("button", { name: "重排紧凑布局" }));
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    expect(saved.find((c) => c.id === "one")?.desktopLayout.page).toBe(0);
    expect(saved.find((c) => c.id === "two")?.desktopLayout.page).toBe(1);
  });

  it("恢复隐藏卡片时若原页已满则自动流转到下一页并避开已有卡片", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const full = { ...oversizeCard, desktopLayout: { page: 0, xPct: 0.45, yPct: 0.03, canvasY: 32, width: 500, height: 700 } };
    const hidden = { ...full, id: "hidden-note", title: "隐藏卡", hidden: true, desktopLayout: { ...full.desktopLayout, width: 320, height: 240 } };
    ipcMocks.loadCards.mockResolvedValue([organizerCard, full, hidden]);
    render(<DesktopApp />);
    await screen.findByText("开发工具 & 入口");
    ipcMocks.saveCards.mockClear();
    fireEvent.mouseEnter(screen.getByTestId("floating-orb"));
    fireEvent.click(await screen.findByTestId("orb-action-new-card"));
    fireEvent.click(screen.getByRole("button", { name: "恢复显示" }));
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    const restored = saved.find((c) => c.id === hidden.id)!;
    expect(restored.hidden).toBe(false);
    expect(restored.desktopLayout.page).toBe(1);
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
    await vi.waitFor(() =>
      expect(
        screen.getByText("开发工具 & 入口").closest("[data-page-slot]"),
      ).toHaveAttribute("data-page-active", "false"),
    );
  });

  it("在旧格式第二页折叠卡片不会覆盖其原始分页坐标", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    render(<DesktopApp />);
    fireEvent.click(await screen.findByTestId("page-dot-1"));
    await screen.findByText("开发工具 & 入口");
    ipcMocks.saveCards.mockClear();
    fireEvent.click(screen.getByTestId("card-collapse-toggle-card-tools"));
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    expect(saved.find((c) => c.id === oversizeCard.id)!.desktopLayout.xPct).toBe(1.2);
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
    await vi.waitFor(() =>
      expect(screen.getByTestId("page-dot-0")).toHaveAttribute("aria-current", "page"),
    );

    fireEvent.keyDown(window, { key: "ArrowRight" });
    await vi.waitFor(() =>
      expect(screen.getByTestId("page-dot-1")).toHaveAttribute("aria-current", "page"),
    );

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    await vi.waitFor(() =>
      expect(screen.getByTestId("page-dot-0")).toHaveAttribute("aria-current", "page"),
    );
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
    expect(created.desktopLayout.page).toBe(1);
    expect(created.desktopLayout.xPct * 1024).toBeGreaterThanOrEqual(420);

    // 不与第 2 页已有卡片「系统资源监控」重叠
    const aLeft = created.desktopLayout.xPct * 1024;
    const aTop = created.desktopLayout.yPct * window.innerHeight;
    const bLeft = page2Existing.desktopLayout.xPct * 1024 - (1024 - 420.48);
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
    window.localStorage.clear();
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

  it("从抽屉新增卡片使用当前桌面视口和页码", async () => {
    window.localStorage.setItem("td_active_viewport_v1", "1000x700");
    window.localStorage.setItem("td_desktop_page", "2");
    render(<DrawerApp />);
    await screen.findByText("抽屉卡片 0");
    ipcMocks.saveCards.mockClear();
    fireEvent.click(screen.getByTitle("新建卡片"));
    fireEvent.click(await screen.findByTestId("gallery-core-notes"));
    await vi.waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    expect(saved.find((c) => c.kind === "notes")?.desktopLayout.page).toBe(2);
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
