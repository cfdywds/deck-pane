// Task 9 审查修复回归测试：NotesCard 完整正文读取、DesktopApp 主题合并/DPI 命中矩形/Observer 稳定性、AddEntryPopover、CardShell 与 FloatingOrb
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddEntryPopover } from "../components/AddEntryPopover";
import { CardContent } from "../components/CardContent";
import { CardGalleryModal } from "../components/CardGalleryModal";
import { CardShell } from "../components/CardShell";
import { FloatingOrb } from "../components/FloatingOrb";
import { NotesCard } from "../components/NotesCard";
import type { LoadedPlugin } from "../shared/ipc";
import type { CardInstance } from "../shared/types";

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
  listNotes: vi.fn(),
  searchNotes: vi.fn(),
  saveNote: vi.fn(),
  readNote: vi.fn(),
  listVaultEntries: vi.fn(),
  fetchUrlMetadata: vi.fn(),
  listDesktopShortcuts: vi.fn(),
  launchTool: vi.fn(),
  openFolderOrTerminal: vi.fn(),
  setDesktopIconsHidden: vi.fn(),
  listenCardsUpdated: vi.fn(),
  listenSettingsUpdated: vi.fn(),
  listenPluginsUpdated: vi.fn(),
  listenHotkeyNewCard: vi.fn(),
  listenHotkeyQuickNote: vi.fn(),
  listenDrawerShown: vi.fn(),
  listenLayoutHistoryUpdated: vi.fn(),
  listenSettingsNavigateTab: vi.fn(),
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
  listNotes: ipcMocks.listNotes,
  searchNotes: ipcMocks.searchNotes,
  saveNote: ipcMocks.saveNote,
  readNote: ipcMocks.readNote,
  listVaultEntries: ipcMocks.listVaultEntries,
  fetchUrlMetadata: ipcMocks.fetchUrlMetadata,
  listDesktopShortcuts: ipcMocks.listDesktopShortcuts,
  launchTool: ipcMocks.launchTool,
  openFolderOrTerminal: ipcMocks.openFolderOrTerminal,
  setDesktopIconsHidden: ipcMocks.setDesktopIconsHidden,
  listenCardsUpdated: ipcMocks.listenCardsUpdated,
  listenSettingsUpdated: ipcMocks.listenSettingsUpdated,
  listenPluginsUpdated: ipcMocks.listenPluginsUpdated,
  listenHotkeyNewCard: ipcMocks.listenHotkeyNewCard,
  listenHotkeyQuickNote: ipcMocks.listenHotkeyQuickNote,
  listenDrawerShown: ipcMocks.listenDrawerShown,
  listenLayoutHistoryUpdated: ipcMocks.listenLayoutHistoryUpdated,
  listenSettingsNavigateTab: ipcMocks.listenSettingsNavigateTab,
  listenEvent: ipcMocks.listenEvent,
}));

const sampleNoteCard: CardInstance = {
  id: "card-notes-1",
  kind: "notes",
  title: "Markdown 随笔",
  items: [],
  hidden: false,
  pinnedInDrawer: false,
  desktopLayout: {
    xPct: 0.1,
    yPct: 0.1,
    width: 320,
    height: 320,
  },
  drawerOrder: 0,
};

describe("NotesCard 完整正文读取与错误处理", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("点击已有随笔时通过 readNote 加载超过 120 字符的完整正文后再打开编辑弹窗", async () => {
    const longBody = `${"X".repeat(140)}-完整结尾内容`;
    ipcMocks.listNotes.mockResolvedValue([
      {
        id: "n-long",
        title: "长随笔",
        tags: ["技术"],
        preview: longBody.slice(0, 120),
        fileName: "n-long.md",
      },
    ]);
    ipcMocks.readNote.mockResolvedValue({
      id: "n-long",
      title: "长随笔",
      tags: ["技术"],
      body: longBody,
    });

    render(
      <NotesCard
        card={sampleNoteCard}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const noteBtn = await screen.findByText("长随笔");
    fireEvent.click(noteBtn);

    await waitFor(() => {
      expect(ipcMocks.readNote).toHaveBeenCalledWith("n-long");
    });

    const textarea = await screen.findByPlaceholderText("支持 Markdown 正文...");
    expect((textarea as HTMLTextAreaElement).value).toBe(longBody);
    expect((textarea as HTMLTextAreaElement).value.length).toBeGreaterThan(120);
  });

  it("readNote 失败时显示错误提示而非静默打开截断内容", async () => {
    ipcMocks.listNotes.mockResolvedValue([
      {
        id: "n-err",
        title: "损坏随笔",
        tags: [],
        preview: "预览片段",
        fileName: "n-err.md",
      },
    ]);
    ipcMocks.readNote.mockRejectedValue(new Error("随笔文件读取失败"));

    render(
      <NotesCard
        card={sampleNoteCard}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const noteBtn = await screen.findByText("损坏随笔");
    fireEvent.click(noteBtn);

    expect(await screen.findByText(/随笔文件读取失败/)).toBeInTheDocument();
    expect(
      screen.queryByPlaceholderText("支持 Markdown 正文..."),
    ).not.toBeInTheDocument();
  });
});

describe("DesktopApp 主题合并、DPI 命中矩形与 Observer 稳定性", () => {
  const originalDpr = window.devicePixelRatio;
  const originalScreenX = window.screenX;
  const originalScreenY = window.screenY;

  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.listenCardsUpdated.mockResolvedValue(() => {});
    ipcMocks.listenSettingsUpdated.mockResolvedValue(() => {});
    ipcMocks.listenPluginsUpdated.mockResolvedValue(() => {});
    ipcMocks.listenHotkeyNewCard.mockResolvedValue(() => {});
    ipcMocks.listenHotkeyQuickNote.mockResolvedValue(() => {});
    ipcMocks.listenDrawerShown.mockResolvedValue(() => {});
    ipcMocks.listenLayoutHistoryUpdated.mockResolvedValue(() => {});
    ipcMocks.listenSettingsNavigateTab.mockResolvedValue(() => {});
    ipcMocks.listenEvent.mockResolvedValue(() => {});
    ipcMocks.readWallpaperInfo.mockResolvedValue({ path: null });
    ipcMocks.saveSettings.mockResolvedValue(undefined);
    ipcMocks.saveCards.mockResolvedValue(undefined);
    ipcMocks.loadLayoutHistory.mockResolvedValue([]);
    ipcMocks.saveLayoutHistory.mockResolvedValue(undefined);
    ipcMocks.updateDesktopHitRects.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: originalDpr,
    });
    Object.defineProperty(window, "screenX", {
      configurable: true,
      value: originalScreenX,
    });
    Object.defineProperty(window, "screenY", {
      configurable: true,
      value: originalScreenY,
    });
    vi.restoreAllMocks();
  });

  it("合并内置主题与 enabledPlugins 启用插件主题并过滤未启用插件", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    ipcMocks.loadCards.mockResolvedValue([]);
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
      enabledPlugins: ["plugin.enabled"],
    });
    ipcMocks.listPlugins.mockResolvedValue([
      {
        manifest: {
          apiVersion: "1.0",
          id: "plugin.enabled",
          name: "已启用主题插件",
          version: "1.0.0",
          permissions: [],
          contributes: { themes: [] },
        },
        pluginDir: "D:\\Plugins\\enabled",
        themes: [
          {
            id: "custom-neon",
            name: "霓虹主题",
            tokens: { "--td-accent": "#ff00ff" },
            css: "",
          },
        ],
      },
      {
        manifest: {
          apiVersion: "1.0",
          id: "plugin.disabled",
          name: "未启用主题插件",
          version: "1.0.0",
          permissions: [],
          contributes: { themes: [] },
        },
        pluginDir: "D:\\Plugins\\disabled",
        themes: [
          {
            id: "disabled-theme",
            name: "禁用主题",
            tokens: { "--td-accent": "#000000" },
            css: "",
          },
        ],
      },
    ]);

    render(<DesktopApp />);
    await waitFor(() => {
      expect(ipcMocks.listPlugins).toHaveBeenCalled();
    });

    const orb = screen.getByTestId("floating-orb");
    fireEvent.mouseEnter(orb);
    const cycleBtn = screen.getByTestId("orb-action-cycle-theme");

    // 依次切换应遍历内置 3 个主题 + 1 个已启用插件主题，且绝不切换到 disabled-theme
    fireEvent.click(cycleBtn);
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ themeId: "adaptive-clear" }),
      );
    });
    fireEvent.click(cycleBtn);
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ themeId: "soft-mica" }),
      );
    });
    fireEvent.click(cycleBtn);
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ themeId: "custom-neon" }),
      );
    });
    fireEvent.click(cycleBtn);
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ themeId: "light-frosted" }),
      );
    });
  });

  it("按 devicePixelRatio 与窗口物理原点换算 HitRect 并在拖拽期间不重建 MutationObserver", async () => {
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 1.5,
    });
    Object.defineProperty(window, "screenX", {
      configurable: true,
      value: 10,
    });
    Object.defineProperty(window, "screenY", {
      configurable: true,
      value: 20,
    });

    let hitObserverObserveCalls = 0;
    let hitObserverDisconnectCalls = 0;
    const OriginalObserver = globalThis.MutationObserver;
    class SpyMutationObserver extends OriginalObserver {
      override observe(target: Node, options?: MutationObserverInit) {
        if (options?.attributeFilter?.includes("data-hit-region")) {
          hitObserverObserveCalls += 1;
        }
        return super.observe(target, options);
      }
      override disconnect() {
        hitObserverDisconnectCalls += 1;
        return super.disconnect();
      }
    }
    vi.stubGlobal("MutationObserver", SpyMutationObserver);

    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.dataset.hitRegion === "orb") {
          return {
            left: 100,
            top: 40,
            width: 44,
            height: 44,
            right: 144,
            bottom: 84,
            x: 100,
            y: 40,
            toJSON: () => ({}),
          } as DOMRect;
        }
        return {
          left: 0,
          top: 0,
          width: 0,
          height: 0,
          right: 0,
          bottom: 0,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      },
    );

    const { DesktopApp } = await import("../windows/DesktopApp");
    ipcMocks.loadCards.mockResolvedValue([]);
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

    render(<DesktopApp />);

    await waitFor(() => {
      expect(ipcMocks.updateDesktopHitRects).toHaveBeenCalledWith([
        {
          x: 165,
          y: 90,
          width: 66,
          height: 66,
        },
      ]);
    });

    expect(hitObserverObserveCalls).toBe(1);
    const disconnectBeforeDrag = hitObserverDisconnectCalls;

    // 拖拽悬浮球触发多次位置更新，不应销毁重建 MutationObserver
    const orbHandle = screen.getByTestId("floating-orb-handle");
    act(() => {
      fireEvent.mouseDown(orbHandle, { clientX: 500, clientY: 500 });
      fireEvent.mouseMove(window, { clientX: 520, clientY: 515 });
      fireEvent.mouseMove(window, { clientX: 540, clientY: 530 });
      fireEvent.mouseUp(window);
    });

    expect(hitObserverObserveCalls).toBe(1);
    expect(hitObserverDisconnectCalls).toBe(disconnectBeforeDrag);
    vi.unstubAllGlobals();
  });

  it("FloatingOrb 点击重排紧凑布局按钮会调用推荐紧凑布局而不打乱分组", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { value: 1920, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 1080, configurable: true });
    ipcMocks.loadSettings.mockResolvedValue({
      themeId: "light-frosted",
      dockEdge: "right",
      hoverDebounceMs: 120,
      hideDelayMs: 300,
      fullscreenQuiet: true,
      layoutLocked: false,
      autostart: false,
      singleClickOpen: false,
      cardOpacity: 1,
      privacy: { autoLockMinutes: 5, lockOnBlur: true, helloEnabled: true },
      orbPosition: { xPct: 0.9, yPct: 0.8 },
      hotkeys: {
        toggleDrawer: "Alt+\\",
        newCard: "Ctrl+Alt+N",
        quickNote: "Ctrl+Alt+Q",
        globalSearch: "Ctrl+Alt+F",
      },
      enabledPlugins: ["builtin.mail"],
    });
    ipcMocks.listPlugins.mockResolvedValue([]);
    ipcMocks.loadCards.mockResolvedValue([
      {
        ...sampleNoteCard,
        id: "starter-organizer",
        kind: "plugin",
        pluginTypeId: "desktop-organizer",
        title: "桌面快捷整理",
        desktopLayout: { xPct: 0.55, yPct: 0.02, width: 880, height: 960 },
      },
      {
        ...sampleNoteCard,
        id: "starter-tools",
        kind: "container",
        title: "开发工具 & 入口",
        desktopLayout: { xPct: 0.02, yPct: 0.02, width: 480, height: 416 },
      },
      {
        ...sampleNoteCard,
        id: "extra-mail",
        kind: "container",
        title: "邮箱聚合",
        desktopLayout: { xPct: 0.01, yPct: 0.02, width: 384, height: 320 },
      },
    ]);

    try {
      render(<DesktopApp />);
      await screen.findByText("桌面快捷整理");

      fireEvent.mouseEnter(screen.getByTestId("floating-orb"));
      const compactBtn = screen.getByTestId("orb-action-align-desktop");
      expect(compactBtn).toHaveAttribute("aria-label", "重排紧凑布局");
      fireEvent.click(compactBtn);

      await waitFor(() => {
        expect(ipcMocks.saveCards).toHaveBeenCalled();
      });

      const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
      const organizer = saved.find((c) => c.id === "starter-organizer")!;
      const tools = saved.find((c) => c.id === "starter-tools")!;
      const mail = saved.find((c) => c.id === "extra-mail")!;

      // 整理卡回左侧，开发工具回右侧，碰撞的邮箱聚合被自动移出左侧主区
      expect(organizer.desktopLayout.xPct).toBeLessThan(0.05);
      expect(tools.desktopLayout.xPct).toBeGreaterThan(0.45);
      expect(mail.desktopLayout.xPct).toBeGreaterThan(0.45);

      // 重排后应弹出布局记录提醒条，支持一键跳转设置页「主题与外观」或撤销到上次
      const toast = await screen.findByTestId("layout-history-toast");
      expect(toast).toHaveTextContent("主题与外观");
      expect(ipcMocks.saveLayoutHistory).toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "查看记录" }));
      expect(ipcMocks.openSettingsWindow).toHaveBeenCalledWith("themes");
    } finally {
      Object.defineProperty(window, "innerWidth", { value: origWidth, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: origHeight, configurable: true });
    }
  });

  it("折叠与展开卡片仅持久化 collapsed，不会触发布局记录备份或提示条", async () => {
    const { DesktopApp } = await import("../windows/DesktopApp");
    ipcMocks.loadSettings.mockResolvedValue({
      themeId: "light-frosted",
      dockEdge: "right",
      hoverDebounceMs: 120,
      hideDelayMs: 300,
      fullscreenQuiet: true,
      layoutLocked: false,
      autostart: false,
      cardOpacity: 1,
      privacy: { autoLockMinutes: 5, lockOnBlur: true, helloEnabled: true },
      orbPosition: { xPct: 0.9, yPct: 0.8 },
      hotkeys: {
        toggleDrawer: "Alt+\\",
        newCard: "Ctrl+Alt+N",
        quickNote: "Ctrl+Alt+Q",
        globalSearch: "Ctrl+Alt+F",
      },
      enabledPlugins: ["builtin.themes"],
    });
    ipcMocks.listPlugins.mockResolvedValue([]);
    ipcMocks.loadCards.mockResolvedValue([
      {
        id: "card-fold-test",
        kind: "container",
        title: "折叠测试卡",
        items: [],
        hidden: false,
        collapsed: false,
        pinnedInDrawer: false,
        desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 240 },
        drawerOrder: 0,
      },
    ]);

    render(<DesktopApp />);
    await screen.findByText("折叠测试卡");
    ipcMocks.saveCards.mockClear();
    ipcMocks.saveLayoutHistory.mockClear();

    fireEvent.click(screen.getByTestId("card-collapse-toggle-card-fold-test"));
    await waitFor(() => {
      expect(ipcMocks.saveCards).toHaveBeenCalled();
    });
    const savedCollapsed = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
    expect(savedCollapsed.find((c) => c.id === "card-fold-test")?.collapsed).toBe(true);
    expect(ipcMocks.saveLayoutHistory).not.toHaveBeenCalled();
    expect(screen.queryByTestId("layout-history-toast")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("card-collapse-toggle-card-fold-test"));
    // 不写死调用次数：这里要验证的是"展开后的状态被持久化、且没触发布局备份"，
    // 精确次数会随渲染批次抖动（曾出现 3 次导致偶发失败）
    await waitFor(() => {
      const saved = ipcMocks.saveCards.mock.calls.at(-1)?.[0] as CardInstance[];
      expect(
        saved?.find((c) => c.id === "card-fold-test")?.collapsed,
      ).toBe(false);
    });
    expect(ipcMocks.saveCards.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(ipcMocks.saveLayoutHistory).not.toHaveBeenCalled();
    expect(screen.queryByTestId("layout-history-toast")).not.toBeInTheDocument();
  });

  it("点击重叠卡片中位于下层的卡片时，该卡片会置顶浮于最上层且仍低于悬浮球", async () => {
    window.localStorage.removeItem("td_card_z_order");
    const { DesktopApp } = await import("../windows/DesktopApp");
    ipcMocks.loadSettings.mockResolvedValue({
      themeId: "light-frosted",
      dockEdge: "right",
      hoverDebounceMs: 120,
      hideDelayMs: 300,
      fullscreenQuiet: true,
      layoutLocked: false,
      autostart: false,
      singleClickOpen: false,
      cardOpacity: 1,
      privacy: { autoLockMinutes: 5, lockOnBlur: true, helloEnabled: true },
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
    ipcMocks.loadCards.mockResolvedValue([
      {
        ...sampleNoteCard,
        id: "overlap-bottom",
        kind: "container",
        title: "下层卡片",
        desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 280 },
      },
      {
        ...sampleNoteCard,
        id: "overlap-top",
        kind: "container",
        title: "上层卡片",
        desktopLayout: { xPct: 0.14, yPct: 0.14, width: 320, height: 280 },
      },
    ]);

    render(<DesktopApp />);
    const bottomTitle = await screen.findByText("下层卡片");
    const topTitle = screen.getByText("上层卡片");
    const bottomSection = bottomTitle.closest("section")!;
    const topSection = topTitle.closest("section")!;

    // 初始后渲染者 zIndex 更高
    expect(Number(topSection.style.zIndex)).toBeGreaterThan(
      Number(bottomSection.style.zIndex),
    );

    // 点击下层卡片后，下层卡片立即浮到最上层
    fireEvent.mouseDown(bottomSection);
    expect(Number(bottomSection.style.zIndex)).toBeGreaterThan(
      Number(topSection.style.zIndex),
    );
    expect(Number(bottomSection.style.zIndex)).toBeLessThan(70);

    // 再点击原本的上层卡片，它重新置顶
    fireEvent.mouseDown(topSection);
    expect(Number(topSection.style.zIndex)).toBeGreaterThan(
      Number(bottomSection.style.zIndex),
    );
  });
});

describe("AddEntryPopover 交互完善", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.listVaultEntries.mockResolvedValue([
      {
        id: "v-prod",
        label: "Prod-HK-01",
        host: "10.0.0.1",
        username: "ops",
        maskedSecret: "••••••••",
      },
    ]);
  });

  afterEach(() => {
    cleanup();
  });

  it("点击遮罩关闭、切换类型重置字段、vault 使用 select 选择并捕获 fetchUrlMetadata 错误", async () => {
    const onAddItem = vi.fn();
    const onClose = vi.fn();
    ipcMocks.fetchUrlMetadata.mockRejectedValue(new Error("网络超时"));

    render(
      <AddEntryPopover open={true} onAddItem={onAddItem} onClose={onClose} />,
    );

    // 输入工具路径后切换到网址类型，路径应被重置
    const pathInput = screen.getByPlaceholderText(/D:\\Tools\\app\.exe/i);
    fireEvent.change(pathInput, { target: { value: "D:\\Tools\\demo.exe" } });

    fireEvent.click(screen.getByRole("button", { name: "网址" }));
    const urlInput = screen.getByPlaceholderText("https://example.com");
    fireEvent.change(urlInput, { target: { value: "https://example.com" } });

    // 抓取元数据失败时捕获异常并展示提示
    fireEvent.click(screen.getByRole("button", { name: "抓标题" }));
    expect(await screen.findByText(/网络超时/)).toBeInTheDocument();

    // 切回工具类型，path 与 url 均应已重置
    fireEvent.click(screen.getByRole("button", { name: "工具" }));
    expect(
      (screen.getByPlaceholderText(/D:\\Tools\\app.exe/i) as HTMLInputElement)
        .value,
    ).toBe("");

    // 切换到凭据类型，使用 listVaultEntries 填充 select 下拉框
    fireEvent.click(screen.getByRole("button", { name: "凭据" }));
    await waitFor(() => {
      expect(ipcMocks.listVaultEntries).toHaveBeenCalled();
    });
    const select = await screen.findByRole("combobox");
    expect(screen.getByText(/Prod-HK-01/)).toBeInTheDocument();
    fireEvent.change(select, { target: { value: "v-prod" } });

    // 点击遮罩关闭弹窗
    const backdrop = screen.getByTestId("add-entry-backdrop");
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("CardShell 与 FloatingOrb 交互完善", () => {
  afterEach(() => {
    cleanup();
  });

  it("CardShell 菜单打开时保持操作栏可见、支持 Escape/外部点击关闭及右下角拖拽缩放", () => {
    const onUpdateLayout = vi.fn();
    const card: CardInstance = {
      ...sampleNoteCard,
      id: "card-shell-1",
      kind: "container",
      title: "测试卡片",
    };

    render(
      <div>
        <div data-testid="outside-area">外部空白</div>
        <CardShell
          card={card}
          layoutLocked={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={onUpdateLayout}
          onDeleteCard={vi.fn()}
        >
          <div>内容</div>
        </CardShell>
      </div>,
    );

    const actionsBar = screen.getByTestId("card-header-actions");
    expect(actionsBar.className).toContain("opacity-0");

    const menuBtn = screen.getByTitle("卡片选项");
    fireEvent.click(menuBtn);
    expect(actionsBar.className).toContain("opacity-100");
    expect(screen.getByText("重命名")).toBeInTheDocument();

    // Escape 关闭菜单
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("重命名")).not.toBeInTheDocument();
    expect(actionsBar.className).toContain("opacity-0");

    // 再次打开并用外部点击关闭
    fireEvent.click(menuBtn);
    expect(screen.getByText("重命名")).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByTestId("outside-area"));
    expect(screen.queryByText("重命名")).not.toBeInTheDocument();

    // 右下角拖拽缩放手柄
    const resizeHandle = screen.getByTitle("拖拽调整卡片尺寸");
    fireEvent.mouseDown(resizeHandle, { clientX: 320, clientY: 320 });
    fireEvent.mouseMove(window, { clientX: 368, clientY: 352 });
    fireEvent.mouseUp(window);

    expect(onUpdateLayout).toHaveBeenLastCalledWith(
      "card-shell-1",
      expect.objectContaining({
        width: 368,
        height: 352,
      }),
      true,
    );
  });

  it("CardShell 支持折叠为标题栏高度并保留原桌面尺寸，点击展开恢复内容", () => {
    const onUpdateCard = vi.fn();
    const card: CardInstance = {
      ...sampleNoteCard,
      id: "card-collapse-1",
      kind: "container",
      title: "可折叠测试卡",
      collapsed: false,
    };

    const { rerender } = render(
      <CardShell
        card={card}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      >
        <div>可隐藏卡片正文</div>
      </CardShell>,
    );

    expect(screen.getByText("可隐藏卡片正文")).toBeInTheDocument();
    const collapseBtn = screen.getByTestId("card-collapse-toggle-card-collapse-1");
    fireEvent.click(collapseBtn);

    expect(onUpdateCard).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "card-collapse-1",
        collapsed: true,
        desktopLayout: card.desktopLayout,
      }),
    );

    rerender(
      <CardShell
        card={{ ...card, collapsed: true }}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      >
        <div>可隐藏卡片正文</div>
      </CardShell>,
    );

    expect(screen.queryByText("可隐藏卡片正文")).not.toBeInTheDocument();
    expect(screen.getByTestId("card-header-actions").className).toContain(
      "opacity-100",
    );
    const sectionEl = screen.getByText("可折叠测试卡").closest("section")!;
    expect(sectionEl.style.height).toBe("44px");
    expect(screen.queryByTitle("拖拽调整卡片尺寸")).not.toBeInTheDocument();
  });

  it("FloatingOrb 移动距离 <= 3px 时不触发 onMoveEnd，超过 3px 才触发", () => {
    const onMove = vi.fn();
    const onMoveEnd = vi.fn();

    render(
      <FloatingOrb
        xPct={0.8}
        yPct={0.8}
        onMove={onMove}
        onMoveEnd={onMoveEnd}
        onNewCard={vi.fn()}
        onCycleTheme={vi.fn()}
        onAlignDesktop={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    const orbHandle = screen.getByTestId("floating-orb-handle");

    // 悬停悬浮球时应展示跟随主题的毛玻璃气泡提示，且不再依赖原生丑陋 title 属性
    expect(orbHandle).not.toHaveAttribute("title");
    fireEvent.mouseEnter(screen.getByTestId("floating-orb"));
    expect(screen.getByTestId("floating-orb-tooltip")).toHaveTextContent(
      "Deck Pane 控制球（拖拽可移动）",
    );
    expect(screen.getByTestId("orb-action-toggle-hide-all")).toBeInTheDocument();

    // 微小抖动 (<= 3px) 不应触发 onMoveEnd
    fireEvent.mouseDown(orbHandle, { clientX: 200, clientY: 200 });
    fireEvent.mouseMove(window, { clientX: 202, clientY: 201 });
    fireEvent.mouseUp(window);
    expect(onMove).not.toHaveBeenCalled();
    expect(onMoveEnd).not.toHaveBeenCalled();

    // 实际拖拽 (> 3px) 应触发 onMove 与 onMoveEnd
    fireEvent.mouseDown(orbHandle, { clientX: 200, clientY: 200 });
    fireEvent.mouseMove(window, { clientX: 220, clientY: 215 });
    fireEvent.mouseUp(window);
    expect(onMove).toHaveBeenCalled();
    expect(onMoveEnd).toHaveBeenCalledTimes(1);
  });

  it("FloatingOrb 支持一键隐藏全部卡片显示纯净桌面并切换提示文案", () => {
    const onToggleHideAllCards = vi.fn();
    const { rerender } = render(
      <FloatingOrb
        xPct={0.8}
        yPct={0.8}
        allCardsHidden={false}
        onMove={vi.fn()}
        onMoveEnd={vi.fn()}
        onNewCard={vi.fn()}
        onCycleTheme={vi.fn()}
        onAlignDesktop={vi.fn()}
        onToggleHideAllCards={onToggleHideAllCards}
        onOpenSettings={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(screen.getByTestId("floating-orb"));
    const hideBtn = screen.getByTestId("orb-action-toggle-hide-all");
    fireEvent.mouseEnter(hideBtn);
    expect(screen.getByTestId("floating-orb-tooltip")).toHaveTextContent(
      "隐藏卡片显示桌面",
    );
    fireEvent.click(hideBtn);
    expect(onToggleHideAllCards).toHaveBeenCalledTimes(1);

    rerender(
      <FloatingOrb
        xPct={0.8}
        yPct={0.8}
        allCardsHidden
        onMove={vi.fn()}
        onMoveEnd={vi.fn()}
        onNewCard={vi.fn()}
        onCycleTheme={vi.fn()}
        onAlignDesktop={vi.fn()}
        onToggleHideAllCards={onToggleHideAllCards}
        onOpenSettings={vi.fn()}
      />,
    );

    fireEvent.mouseEnter(screen.getByTestId("orb-action-toggle-hide-all"));
    expect(screen.getByTestId("floating-orb-tooltip")).toHaveTextContent(
      "显示全部卡片",
    );
  });

  it("FloatingOrb 文字说明跟随当前悬停控制球或快捷按钮就近定位且贴边不溢出", () => {
    const origHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", {
      value: 1080,
      configurable: true,
    });

    try {
      const { rerender } = render(
        <FloatingOrb
          xPct={0.9}
          yPct={0.8}
          onMove={vi.fn()}
          onMoveEnd={vi.fn()}
          onNewCard={vi.fn()}
          onCycleTheme={vi.fn()}
          onAlignDesktop={vi.fn()}
          onToggleHideAllCards={vi.fn()}
          onOpenSettings={vi.fn()}
        />,
      );

      fireEvent.mouseEnter(screen.getByTestId("floating-orb"));
      const orbTooltip = screen.getByTestId("floating-orb-tooltip");
      expect(orbTooltip.style.top).toBe("calc(100% + 10px)");
      expect(orbTooltip.style.right).toBe("0px");

      fireEvent.mouseEnter(screen.getByTestId("orb-action-new-card"));
      expect(screen.getByTestId("floating-orb-tooltip")).toHaveTextContent("新建卡片");
      expect(screen.getByTestId("floating-orb-tooltip").style.right).toBe(
        "calc(100% + 88px)",
      );
      expect(screen.getByTestId("floating-orb-tooltip").style.top).toBe("28px");

      fireEvent.mouseEnter(screen.getByTestId("orb-action-cycle-theme"));
      expect(screen.getByTestId("floating-orb-tooltip")).toHaveTextContent(
        "切换主题外观",
      );
      expect(screen.getByTestId("floating-orb-tooltip").style.top).toBe("-13px");

      fireEvent.mouseEnter(screen.getByTestId("orb-action-align-desktop"));
      expect(screen.getByTestId("floating-orb-tooltip")).toHaveTextContent(
        "重排紧凑布局",
      );
      expect(screen.getByTestId("floating-orb-tooltip").style.top).toBe("-48px");

      fireEvent.mouseEnter(screen.getByTestId("orb-action-toggle-hide-all"));
      expect(screen.getByTestId("floating-orb-tooltip").style.bottom).toBe(
        "calc(100% + 88px)",
      );

      fireEvent.mouseEnter(screen.getByTestId("orb-action-open-settings"));
      expect(screen.getByTestId("floating-orb-tooltip")).toHaveTextContent(
        "设置与插件中心",
      );
      expect(screen.getByTestId("floating-orb-tooltip").style.bottom).toBe(
        "calc(100% + 82px)",
      );

      // 离开按钮回到控制球，并移至贴底且贴左边缘场景验证翻转保护
      fireEvent.mouseLeave(screen.getByTestId("orb-action-open-settings"), {
        relatedTarget: screen.getByTestId("floating-orb-handle"),
      });
      expect(screen.getByTestId("floating-orb-tooltip")).toHaveTextContent(
        "Deck Pane 控制球（拖拽可移动）",
      );

      rerender(
        <FloatingOrb
          xPct={0.05}
          yPct={0.94}
          onMove={vi.fn()}
          onMoveEnd={vi.fn()}
          onNewCard={vi.fn()}
          onCycleTheme={vi.fn()}
          onAlignDesktop={vi.fn()}
          onToggleHideAllCards={vi.fn()}
          onOpenSettings={vi.fn()}
        />,
      );

      const edgeTooltip = screen.getByTestId("floating-orb-tooltip");
      expect(edgeTooltip.style.bottom).toBe("calc(100% + 90px)");
      expect(edgeTooltip.style.left).toBe("0px");
    } finally {
      Object.defineProperty(window, "innerHeight", {
        value: origHeight,
        configurable: true,
      });
    }
  });
});

describe("CardGalleryModal 与 CardContent 隐藏恢复及插件开关守卫", () => {
  const todoPlugin: LoadedPlugin = {
    manifest: {
      apiVersion: "1.0",
      id: "official.todo",
      name: "Todo 待办插件",
      version: "1.0.0",
      permissions: ["storage:read", "storage:write"],
      contributes: {
        cardTypes: [
          {
            typeId: "todo-list",
            title: "Todo 待办",
            description: "轻量任务清单",
            entry: "index.html",
            defaultSize: { width: 288, height: 256 },
          },
        ],
      },
    },
    pluginDir: "D:\\Plugins\\todo",
    themes: [],
  };

  const hiddenCard: CardInstance = {
    id: "card-hidden-1",
    kind: "notes",
    title: "隐藏的随笔卡片",
    items: [],
    hidden: true,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.2, yPct: 0.2, width: 320, height: 320 },
    drawerOrder: 0,
  };

  const pluginCard: CardInstance = {
    id: "card-plugin-todo",
    kind: "plugin",
    title: "我的 Todo",
    pluginTypeId: "todo-list",
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.5, yPct: 0.2, width: 288, height: 256 },
    drawerOrder: 1,
  };

  afterEach(() => {
    cleanup();
  });

  it("enabledPluginIds 为空数组时 CardGalleryModal 严格隐藏所有插件模板", () => {
    render(
      <CardGalleryModal
        open={true}
        plugins={[todoPlugin]}
        enabledPluginIds={[]}
        onCreateCard={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("通用容器")).toBeInTheDocument();
    expect(screen.queryByText("插件扩展卡片")).not.toBeInTheDocument();
    expect(screen.queryByText("Todo 待办")).not.toBeInTheDocument();
  });

  it("CardGalleryModal 展示 hiddenCards 并在点击恢复显示时回调 onRestoreCard", () => {
    const onRestoreCard = vi.fn();

    render(
      <CardGalleryModal
        open={true}
        plugins={[todoPlugin]}
        enabledPluginIds={["official.todo"]}
        hiddenCards={[hiddenCard]}
        onRestoreCard={onRestoreCard}
        onCreateCard={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText("已隐藏卡片（可随时恢复）")).toBeInTheDocument();
    expect(screen.getByText("隐藏的随笔卡片")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "恢复显示" }));
    expect(onRestoreCard).toHaveBeenCalledTimes(1);
    expect(onRestoreCard).toHaveBeenCalledWith("card-hidden-1");
  });

  it("CardContent 在所属插件未启用时渲染禁用提示且不挂载 iframe，启用后正常挂载", () => {
    const { rerender } = render(
      <CardContent
        card={pluginCard}
        plugins={[todoPlugin]}
        enabledPluginIds={[]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    expect(screen.getByText("插件已禁用")).toBeInTheDocument();
    expect(
      screen.getByText(/Todo 待办插件/),
    ).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();

    rerender(
      <CardContent
        card={pluginCard}
        plugins={[todoPlugin]}
        enabledPluginIds={["official.todo"]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    expect(screen.queryByText("插件已禁用")).not.toBeInTheDocument();
    expect(document.querySelector("iframe")).not.toBeNull();
  });

  it("支持在卡片画廊一键触发补齐推荐初始卡片组", () => {
    const onAddStarterCards = vi.fn();
    render(
      <CardGalleryModal
        open
        plugins={[]}
        enabledPluginIds={[]}
        onAddStarterCards={onAddStarterCards}
        onCreateCard={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const btn = screen.getByRole("button", { name: "一键补齐" });
    fireEvent.click(btn);
    expect(onAddStarterCards).toHaveBeenCalledTimes(1);
  });

  it("builtin.* 官方内置插件直通轻量原生 React 渲染且不挂载 iframe，第三方插件保持沙箱", async () => {
    const builtinTodoPlugin: LoadedPlugin = {
      ...todoPlugin,
      manifest: {
        ...todoPlugin.manifest,
        id: "builtin.todo",
      },
    };
    const onUpdateCard = vi.fn();
    render(
      <CardContent
        card={pluginCard}
        plugins={[builtinTodoPlugin]}
        enabledPluginIds={["builtin.todo"]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    expect(document.querySelector("iframe")).toBeNull();
    const input = screen.getByPlaceholderText("输入待办后按 Enter 添加...");
    fireEvent.change(input, { target: { value: "轻量化改造完成" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onUpdateCard).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginConfig: expect.objectContaining({
          todos: expect.arrayContaining([
            expect.objectContaining({ text: "轻量化改造完成" }),
          ]),
        }),
      }),
    );
  });

  it("NotesCard 收到跨窗口 state:notes-updated 或 drawer:shown 广播时自动拉取最新随笔", async () => {
    let notesUpdatedHandler: (() => void) | undefined;
    ipcMocks.listenEvent.mockImplementation(async (evt: string, handler: () => void) => {
      if (evt === "state:notes-updated") {
        notesUpdatedHandler = handler;
      }
      return () => {};
    });
    ipcMocks.listNotes
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: "note-sync-1",
          title: "桌面态新增随笔",
          tags: [],
          preview: "同步正文",
          fileName: "note-sync-1.md",
        },
      ]);

    render(
      <NotesCard
        card={sampleNoteCard}
        layoutLocked={false}
        variant="drawer"
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    expect(await screen.findByText("暂无匹配随笔")).toBeInTheDocument();
    expect(notesUpdatedHandler).toBeTypeOf("function");

    act(() => {
      notesUpdatedHandler?.();
    });

    expect(await screen.findByText("桌面态新增随笔")).toBeInTheDocument();
  });

  it("ContainerCard 接收系统原生目录拖放事件时追加 folder 类型条目且保留完整路径，Todo 已完成项显示删除线样式", () => {
    const containerCard: CardInstance = {
      id: "card-tools-drop",
      kind: "container",
      title: "开发工具 & 入口",
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: { xPct: 0.4, yPct: 0.1, width: 300, height: 300 },
      drawerOrder: 0,
    };
    const onUpdateCard = vi.fn();

    render(
      <CardContent
        card={containerCard}
        plugins={[]}
        enabledPluginIds={[]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent("td:native-file-drop", {
          detail: {
            cardId: "card-tools-drop",
            items: [
              {
                path: "D:\\file_save\\中转",
                name: "中转",
                isDir: true,
                kind: "folder",
                subtype: null,
              },
            ],
          },
        }),
      );
    });

    expect(onUpdateCard).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "card-tools-drop",
        items: [
          expect.objectContaining({
            type: "folder",
            title: "中转",
            targetPath: "D:\\file_save\\中转",
          }),
        ],
      }),
    );

    cleanup();

    const builtinTodoDoneCard: CardInstance = {
      ...pluginCard,
      pluginConfig: {
        // 默认筛选是「未完成」，这条例行要看到已完成样式必须切到「全部」
        defaultFilter: "all",
        todos: [{ id: "done-1", text: "xxx", priority: "medium", done: true }],
      },
    };
    const builtinTodoPlugin: LoadedPlugin = {
      ...todoPlugin,
      manifest: {
        ...todoPlugin.manifest,
        id: "builtin.todo",
      },
    };
    render(
      <CardContent
        card={builtinTodoDoneCard}
        plugins={[builtinTodoPlugin]}
        enabledPluginIds={["builtin.todo"]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const todoText = screen.getByText("xxx");
    expect(todoText.className).toContain("line-through");
    expect(todoText).toHaveStyle({ textDecorationLine: "line-through" });
  });

  it("所有卡片菜单均不再显示调整尺寸预设按钮但保留拖拽调整尺寸手柄", () => {
    const onUpdateLayout = vi.fn();
    const cards: CardInstance[] = [
      sampleNoteCard,
      {
        ...sampleNoteCard,
        id: "starter-organizer",
        kind: "plugin",
        pluginTypeId: "desktop-organizer",
        title: "桌面快捷整理",
        desktopLayout: { xPct: 0.01, yPct: 0.02, width: 640, height: 480 },
      },
    ];

    for (const targetCard of cards) {
      const { unmount } = render(
        <CardShell
          card={targetCard}
          layoutLocked={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={onUpdateLayout}
          onDeleteCard={vi.fn()}
        >
          <div>卡片内容</div>
        </CardShell>,
      );

      fireEvent.click(screen.getByTitle("卡片选项"));
      expect(screen.getByText("重命名")).toBeInTheDocument();
      expect(screen.queryByText("调整尺寸")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "紧凑" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "标准" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "宽幅" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "大屏" })).not.toBeInTheDocument();
      unmount();
    }

    render(
      <CardShell
        card={cards[1]}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={vi.fn()}
      >
        <div>桌面快捷内容</div>
      </CardShell>,
    );

    const resizeHandle = screen.getByTitle("拖拽调整卡片尺寸");
    fireEvent.mouseDown(resizeHandle, { clientX: 640, clientY: 480 });
    fireEvent.mouseMove(window, { clientX: 688, clientY: 512 });
    fireEvent.mouseUp(window);

    expect(onUpdateLayout).toHaveBeenLastCalledWith(
      "starter-organizer",
      expect.objectContaining({
        width: 688,
        height: 512,
      }),
      true,
    );
  });

  it("桌面快捷整理卡默认双击打开快捷方式，开启 singleClickOpen 后单击打开", async () => {
    const organizerPlugin: LoadedPlugin = {
      manifest: {
        apiVersion: "1.0",
        id: "builtin.desktop-organizer",
        name: "桌面整理",
        version: "1.0.0",
        permissions: ["fs.read", "shell.launch"],
        contributes: {
          cardTypes: [
            {
              typeId: "desktop-organizer",
              title: "桌面快捷整理",
              entry: "index.html",
              defaultSize: { width: 400, height: 480 },
            },
          ],
        },
      },
      pluginDir: "builtin",
      themes: [],
    };
    const organizerCard: CardInstance = {
      ...sampleNoteCard,
      id: "starter-organizer",
      kind: "plugin",
      pluginTypeId: "desktop-organizer",
      title: "桌面快捷整理",
      pluginConfig: { hideSystemIcons: true },
    };
    ipcMocks.listDesktopShortcuts.mockResolvedValue([
      {
        name: "VSCode",
        path: "C:\\Users\\Public\\Desktop\\VSCode.lnk",
        kind: "app",
        scope: "public",
      },
      {
        name: "项目目录",
        path: "D:\\Projects",
        kind: "folder",
        scope: "user",
      },
    ]);
    ipcMocks.launchTool.mockResolvedValue(undefined);
    ipcMocks.openFolderOrTerminal.mockResolvedValue(undefined);
    ipcMocks.setDesktopIconsHidden.mockResolvedValue(undefined);

    const { rerender } = render(
      <CardContent
        card={organizerCard}
        plugins={[organizerPlugin]}
        enabledPluginIds={["builtin.desktop-organizer"]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        singleClickOpen={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const appBtn = await screen.findByText("VSCode");
    fireEvent.click(appBtn);
    expect(ipcMocks.launchTool).not.toHaveBeenCalled();

    fireEvent.doubleClick(appBtn);
    await waitFor(() => {
      expect(ipcMocks.launchTool).toHaveBeenCalledWith({
        path: "C:\\Users\\Public\\Desktop\\VSCode.lnk",
      });
    });

    const folderBtn = screen.getByText("项目目录");
    fireEvent.doubleClick(folderBtn);
    await waitFor(() => {
      expect(ipcMocks.openFolderOrTerminal).toHaveBeenCalledWith("D:\\Projects", false);
    });

    rerender(
      <CardContent
        card={organizerCard}
        plugins={[organizerPlugin]}
        enabledPluginIds={["builtin.desktop-organizer"]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        singleClickOpen={true}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText("VSCode"));
    await waitFor(() => {
      expect(ipcMocks.launchTool).toHaveBeenCalledTimes(2);
    });
  });
});
