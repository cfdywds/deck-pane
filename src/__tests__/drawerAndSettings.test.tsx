// Task 10 TDD 回归测试：边缘滑出抽屉（EdgeDrawerBar + DrawerApp）与设置/插件中心（SettingsApp）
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
import type { LoadedPlugin, PluginUpdateInfo } from "../shared/ipc";
import type { CardInstance } from "../shared/types";
import type { DockSettings } from "../shared/types";
import { DrawerApp } from "../windows/DrawerApp";
import { SettingsApp } from "../windows/SettingsApp";

const ipcMocks = vi.hoisted(() => ({
  loadCards: vi.fn(),
  saveCards: vi.fn(),
  loadLayoutHistory: vi.fn(),
  saveLayoutHistory: vi.fn(),
  loadSettings: vi.fn(),
  saveSettings: vi.fn(),
  listPlugins: vi.fn(),
  migrateLegacyPlugins: vi.fn(),
  reloadPlugins: vi.fn(),
  uninstallPlugin: vi.fn(
    async (): Promise<{
      removed: boolean;
      kind: "removed" | "bundled" | "core";
      pluginId: string;
      path?: string | null;
    }> => ({ removed: false, kind: "core", pluginId: "", path: null }),
  ),
  checkPluginUpdates: vi.fn(async (): Promise<PluginUpdateInfo[]> => []),
  appVersion: vi.fn(async () => "1.0.0"),
  listenPluginInstallProgress: vi.fn(async () => () => {}),
  listenPluginsChanged: vi.fn(async () => () => {}),
  installPlugin: vi.fn(async () => ({ pluginId: "", version: "", path: "" })),
  cancelPluginInstall: vi.fn(async () => true),
  pluginMarketIndex: vi.fn(async () => ({
    schemaVersion: 1,
    format: 1,
    source: "cache",
    fetchedAt: null,
    stale: false,
    index: { format: 1, generatedAt: null, tags: [], plugins: [] },
  })),
  toggleDrawer: vi.fn(),
  hideDrawer: vi.fn(),
  getAdjacentEdges: vi.fn(),
  openSettingsWindow: vi.fn(),
  setDesktopIconsHidden: vi.fn(),
  restoreDesktopIconsIfDirty: vi.fn(),
  listNotes: vi.fn(),
  searchNotes: vi.fn(),
  saveNote: vi.fn(),
  readNote: vi.fn(),
  listVaultEntries: vi.fn(),
  fetchUrlMetadata: vi.fn(),
  launchTool: vi.fn(),
  openFolderOrTerminal: vi.fn(),
  copyVaultSecretAndScheduleClear: vi.fn(),
  listenCardsUpdated: vi.fn(),
  listenSettingsUpdated: vi.fn(),
  listenPluginsUpdated: vi.fn(),
  listenHotkeyNewCard: vi.fn(),
  listenHotkeyQuickNote: vi.fn(),
  listenHotkeyGlobalSearch: vi.fn(),
  listenDrawerShown: vi.fn(),
  listenLayoutHistoryUpdated: vi.fn(),
  listenSettingsNavigateTab: vi.fn(),
  listenEvent: vi.fn(),
  reminderCreateTest: vi.fn(async () => "rem-test"),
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
  migrateLegacyPlugins: ipcMocks.migrateLegacyPlugins,
  reloadPlugins: ipcMocks.reloadPlugins,
  uninstallPlugin: ipcMocks.uninstallPlugin,
  checkPluginUpdates: ipcMocks.checkPluginUpdates,
  pluginMarketIndex: ipcMocks.pluginMarketIndex,
  appVersion: ipcMocks.appVersion,
  listenPluginInstallProgress: ipcMocks.listenPluginInstallProgress,
  listenPluginsChanged: ipcMocks.listenPluginsChanged,
  installPlugin: ipcMocks.installPlugin,
  cancelPluginInstall: ipcMocks.cancelPluginInstall,
  toggleDrawer: ipcMocks.toggleDrawer,
  hideDrawer: ipcMocks.hideDrawer,
  getAdjacentEdges: ipcMocks.getAdjacentEdges,
  openSettingsWindow: ipcMocks.openSettingsWindow,
  setDesktopIconsHidden: ipcMocks.setDesktopIconsHidden,
  restoreDesktopIconsIfDirty: ipcMocks.restoreDesktopIconsIfDirty,
  listNotes: ipcMocks.listNotes,
  searchNotes: ipcMocks.searchNotes,
  saveNote: ipcMocks.saveNote,
  readNote: ipcMocks.readNote,
  listVaultEntries: ipcMocks.listVaultEntries,
  fetchUrlMetadata: ipcMocks.fetchUrlMetadata,
  launchTool: ipcMocks.launchTool,
  openFolderOrTerminal: ipcMocks.openFolderOrTerminal,
  copyVaultSecretAndScheduleClear: ipcMocks.copyVaultSecretAndScheduleClear,
  listenCardsUpdated: ipcMocks.listenCardsUpdated,
  listenSettingsUpdated: ipcMocks.listenSettingsUpdated,
  listenPluginsUpdated: ipcMocks.listenPluginsUpdated,
  listenHotkeyNewCard: ipcMocks.listenHotkeyNewCard,
  listenHotkeyQuickNote: ipcMocks.listenHotkeyQuickNote,
  listenHotkeyGlobalSearch: ipcMocks.listenHotkeyGlobalSearch,
  listenDrawerShown: ipcMocks.listenDrawerShown,
  listenLayoutHistoryUpdated: ipcMocks.listenLayoutHistoryUpdated,
  listenSettingsNavigateTab: ipcMocks.listenSettingsNavigateTab,
  listenEvent: ipcMocks.listenEvent,
  reminderCreateTest: ipcMocks.reminderCreateTest,
}));

const baseSettings: DockSettings = {
  themeId: "light-frosted",
  dockEdge: "right",
  hoverDebounceMs: 120,
  hideDelayMs: 300,
  fullscreenQuiet: true,
  layoutLocked: false,
  autostart: false,
  singleClickOpen: false,
  cardOpacity: 1,
  ignoredPluginVersions: {},
  privacy: { autoLockMinutes: 5, lockOnBlur: false, helloEnabled: true },  orbPosition: {
    xPct: 0.94,
    yPct: 0.85,
  },
  hotkeys: {
    toggleDrawer: "Alt+\\",
    newCard: "Ctrl+Alt+N",
    quickNote: "Ctrl+Alt+Q",
    globalSearch: "Ctrl+Alt+F",
  },
  enabledPlugins: ["plugin.demo"],
    reminders: { migratedAt: null, defaultDelivery: "auto", quietHours: null },
};

const sampleCards: CardInstance[] = [
  {
    id: "card-a",
    kind: "container",
    title: "开发工具箱",
    items: [
      {
        id: "item-1",
        type: "tool",
        title: "Postman",
        toolConfig: {
          path: "D:\\Tools\\Postman.exe",
          subtype: "exe",
        },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: {
      xPct: 0.12,
      yPct: 0.15,
      width: 304,
      height: 320,
    },
    drawerOrder: 0,
  },
  {
    id: "card-b",
    kind: "folder_mirror",
    title: "项目工作区",
    mirrorFolderPath: "D:\\Projects\\deck-pane",
    items: [],
    hidden: false,
    pinnedInDrawer: true,
    desktopLayout: {
      xPct: 0.55,
      yPct: 0.2,
      width: 288,
      height: 224,
    },
    drawerOrder: 1,
  },
  {
    id: "card-hidden",
    kind: "container",
    title: "已隐藏卡片",
    items: [],
    hidden: true,
    pinnedInDrawer: false,
    desktopLayout: {
      xPct: 0.3,
      yPct: 0.3,
      width: 304,
      height: 320,
    },
    drawerOrder: 2,
  },
];

const samplePlugins: LoadedPlugin[] = [
  {
    manifest: {
      apiVersion: "1.0",
      id: "plugin.demo",
      name: "赛博主题插件",
      version: "1.2.0",
      author: "Deck Pane",
      permissions: ["theme:read", "shell:launch"],
      contributes: {
        themes: [
          {
            id: "cyber-glass",
            name: "赛博玻璃",
            tokens: "tokens.json",
            css: "style.css",
          },
        ],
      },
    },
    pluginDir: "D:\\Plugins\\demo",
    themes: [
      {
        id: "cyber-glass",
        name: "赛博玻璃",
        tokens: {
          "--td-accent": "#0ea5e9",
        },
        css: "",
      },
    ],
  },
  {
    manifest: {
      apiVersion: "1.0",
      id: "plugin.extra",
      name: "系统监控面板",
      version: "0.9.0",
      permissions: ["system:stats"],
      contributes: {},
    },
    pluginDir: "D:\\Plugins\\extra",
    themes: [],
  },
];

function setupDefaultMocks(
  cards: CardInstance[] = sampleCards,
  settings: DockSettings = baseSettings,
  plugins: LoadedPlugin[] = samplePlugins,
) {
  ipcMocks.loadCards.mockResolvedValue(cards);
  ipcMocks.saveCards.mockResolvedValue(undefined);
  ipcMocks.loadLayoutHistory.mockResolvedValue([]);
  ipcMocks.saveLayoutHistory.mockResolvedValue(undefined);
  ipcMocks.loadSettings.mockResolvedValue(settings);
  ipcMocks.saveSettings.mockResolvedValue(undefined);
  ipcMocks.listPlugins.mockResolvedValue(plugins);
  ipcMocks.reloadPlugins.mockResolvedValue(plugins);
  ipcMocks.toggleDrawer.mockResolvedValue(false);
  ipcMocks.hideDrawer.mockResolvedValue(undefined);
  ipcMocks.getAdjacentEdges.mockResolvedValue([]);
  ipcMocks.openSettingsWindow.mockResolvedValue(undefined);
  ipcMocks.setDesktopIconsHidden.mockResolvedValue(undefined);
  ipcMocks.restoreDesktopIconsIfDirty.mockResolvedValue(true);
  ipcMocks.listNotes.mockResolvedValue([]);
  ipcMocks.listVaultEntries.mockResolvedValue([]);
  ipcMocks.listenCardsUpdated.mockResolvedValue(() => {});
  ipcMocks.listenSettingsUpdated.mockResolvedValue(() => {});
  ipcMocks.listenPluginsUpdated.mockResolvedValue(() => {});
  ipcMocks.listenHotkeyNewCard.mockResolvedValue(() => {});
  ipcMocks.listenHotkeyQuickNote.mockResolvedValue(() => {});
  ipcMocks.listenHotkeyGlobalSearch.mockResolvedValue(() => {});
  ipcMocks.listenDrawerShown.mockResolvedValue(() => {});
  ipcMocks.listenLayoutHistoryUpdated.mockResolvedValue(() => {});
  ipcMocks.listenSettingsNavigateTab.mockResolvedValue(() => {});
  ipcMocks.listenEvent.mockResolvedValue(() => {});
}

describe("DrawerApp 与 EdgeDrawerBar 行为验证", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupDefaultMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("支持按卡片标题或条目内容过滤搜索，并隐藏 hidden=true 卡片且不渲染悬浮球", async () => {
    render(<DrawerApp />);

    expect(await screen.findByText("开发工具箱")).toBeInTheDocument();
    expect(screen.getByText("项目工作区")).toBeInTheDocument();
    expect(screen.queryByText("已隐藏卡片")).not.toBeInTheDocument();
    expect(screen.queryByTestId("floating-orb")).not.toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText("🔍 搜索卡片/工具/随笔...");
    fireEvent.change(searchInput, { target: { value: "Postman" } });

    expect(screen.getByText("开发工具箱")).toBeInTheDocument();
    expect(screen.queryByText("项目工作区")).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "工作区" } });
    expect(screen.queryByText("开发工具箱")).not.toBeInTheDocument();
    expect(screen.getByText("项目工作区")).toBeInTheDocument();
  });

  it("根据 dockEdge 切换纵向层叠与横向滚动布局", async () => {
    render(<DrawerApp />);
    const containerVertical = await screen.findByTestId("drawer-cards-container");
    expect(containerVertical.className).toContain("flex-col");
    expect(containerVertical.className).toContain("space-y-2.5");

    cleanup();
    setupDefaultMocks(sampleCards, {
      ...baseSettings,
      dockEdge: "bottom",
    });

    render(<DrawerApp />);
    const containerHorizontal = await screen.findByTestId("drawer-cards-container");
    expect(containerHorizontal.className).toContain("flex-row");
    expect(containerHorizontal.className).toContain("overflow-x-auto");
  });

  it("在未钉住且无输入聚焦和弹窗时允许自动隐藏，钉住/输入聚焦/弹窗打开时阻止自动隐藏", async () => {
    render(<DrawerApp />);
    await screen.findByText("开发工具箱");

    // 1. 搜索框聚焦时失焦不应触发隐藏
    const searchInput = screen.getByPlaceholderText("🔍 搜索卡片/工具/随笔...");
    searchInput.focus();
    fireEvent.blur(window);
    expect(ipcMocks.hideDrawer).not.toHaveBeenCalled();

    // 2. 失焦输入框后，window blur 应触发隐藏（调用 hideDrawer 而非 toggleDrawer）
    searchInput.blur();
    fireEvent.blur(window);
    await waitFor(() => {
      expect(ipcMocks.hideDrawer).toHaveBeenCalledTimes(1);
    });
    expect(ipcMocks.toggleDrawer).not.toHaveBeenCalled();

    // 3. 钉住后失焦与鼠标离开均不应触发隐藏
    vi.useFakeTimers();
    const pinBtn = screen.getByTitle("钉住抽屉");
    fireEvent.click(pinBtn);
    fireEvent.blur(window);
    const drawerRoot = screen.getByTestId("drawer-root");
    fireEvent.mouseLeave(drawerRoot);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(ipcMocks.hideDrawer).toHaveBeenCalledTimes(1);

    // 4. 取消钉住后打开新建卡片弹窗时不应隐藏；关闭弹窗后鼠标离开等待 hideDelayMs 才隐藏
    fireEvent.click(pinBtn);
    fireEvent.click(screen.getByTitle("新建卡片"));
    expect(screen.getByTestId("card-gallery-modal")).toBeInTheDocument();
    fireEvent.blur(window);
    expect(ipcMocks.hideDrawer).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("card-gallery-modal"));
    expect(screen.queryByTestId("card-gallery-modal")).not.toBeInTheDocument();

    fireEvent.mouseLeave(drawerRoot);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(ipcMocks.hideDrawer).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(ipcMocks.hideDrawer).toHaveBeenCalledTimes(2);
  });

  it("抽屉内调整排序仅更新 drawerOrder 并保持 desktopLayout 不变，且共享 cards.json 保存", async () => {
    render(<DrawerApp />);
    await screen.findByText("开发工具箱");

    const moveDownButtons = screen.getAllByTitle("抽屉中下移");
    fireEvent.click(moveDownButtons[0]);

    await waitFor(() => {
      expect(ipcMocks.saveCards).toHaveBeenCalledTimes(1);
    });

    const savedCards = ipcMocks.saveCards.mock.calls[0][0] as CardInstance[];
    const savedA = savedCards.find((c) => c.id === "card-a")!;
    const savedB = savedCards.find((c) => c.id === "card-b")!;

    expect(savedA.drawerOrder).toBe(1);
    expect(savedB.drawerOrder).toBe(0);
    expect(savedA.desktopLayout).toEqual(sampleCards[0].desktopLayout);
    expect(savedB.desktopLayout).toEqual(sampleCards[1].desktopLayout);
  });

  it("搜索过滤后按 ↑/↓ 重排基于当前可见过滤列表 orderedCards 计算目标，且容器卡片内文件/URL 拖放不冒泡触发抽屉重排", async () => {
    const threeCards: CardInstance[] = [
      { ...sampleCards[0], id: "card-1", title: "Alpha 工具", drawerOrder: 0 },
      { ...sampleCards[1], id: "card-2", title: "Beta 目录", drawerOrder: 1 },
      { ...sampleCards[0], id: "card-3", title: "Alpha 备忘", items: [], drawerOrder: 2 },
    ];
    setupDefaultMocks(threeCards);

    render(<DrawerApp />);
    expect(await screen.findByText("Alpha 工具")).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText("🔍 搜索卡片/工具/随笔...");
    fireEvent.change(searchInput, { target: { value: "Alpha" } });

    expect(screen.getByText("Alpha 工具")).toBeInTheDocument();
    expect(screen.queryByText("Beta 目录")).not.toBeInTheDocument();
    expect(screen.getByText("Alpha 备忘")).toBeInTheDocument();

    // 在仅剩 card-1 与 card-3 的可见过滤列表中，点击 card-1 下移应与 card-3 交换位置
    const moveDownButtons = screen.getAllByTitle("抽屉中下移");
    fireEvent.click(moveDownButtons[0]);

    await waitFor(() => {
      expect(ipcMocks.saveCards).toHaveBeenCalledTimes(1);
    });
    const reordered = ipcMocks.saveCards.mock.calls[0][0] as CardInstance[];
    expect(reordered.find((c) => c.id === "card-1")!.drawerOrder).toBe(2);
    expect(reordered.find((c) => c.id === "card-2")!.drawerOrder).toBe(0);
    expect(reordered.find((c) => c.id === "card-3")!.drawerOrder).toBe(1);

    // 模拟拖拽某张卡片后再向另一个容器卡片投放 URL：ContainerCard 应阻止冒泡以免触发 DrawerApp 重排
    ipcMocks.saveCards.mockClear();
    ipcMocks.fetchUrlMetadata.mockResolvedValue({
      url: "https://example.com",
      title: "示例网站",
      iconUrl: null,
    });
    const card1El = screen.getByText("Alpha 工具").closest("[draggable='true']")!;
    const card3El = screen.getByText("Alpha 备忘").closest("[draggable='true']")!;
    fireEvent.dragStart(card1El);

    const dropZoneText = screen.getAllByText("暂无条目")[0].parentElement!;
    fireEvent.dragOver(dropZoneText, {
      dataTransfer: {
        getData: () => "",
        files: [],
      },
    });
    fireEvent.drop(dropZoneText, {
      dataTransfer: {
        getData: (type: string) =>
          type === "text/uri-list" ? "https://example.com" : "",
        files: [],
      },
    });

    await waitFor(() => {
      expect(ipcMocks.saveCards).toHaveBeenCalledTimes(1);
    });
    // 只有条目追加保存，drawerOrder 不应被冒泡重排改动
    const afterDrop = ipcMocks.saveCards.mock.calls[0][0] as CardInstance[];
    expect(afterDrop.find((c) => c.id === "card-1")!.drawerOrder).toBe(2);
    expect(afterDrop.find((c) => c.id === "card-3")!.drawerOrder).toBe(1);
    expect(afterDrop.find((c) => c.id === "card-3")!.items).toHaveLength(1);
    fireEvent.dragEnd(card3El);
  });

  it("抽屉默认隐藏桌面快捷整理菜单卡，并在 hiddenInDrawer=false 时恢复显示", async () => {
    const cardsWithMenu: CardInstance[] = [
      {
        ...sampleCards[0],
        id: "starter-organizer",
        kind: "plugin",
        title: "桌面快捷整理",
        pluginTypeId: "desktop-organizer",
        hidden: false,
        drawerOrder: 0,
      },
      {
        ...sampleCards[0],
        id: "card-normal",
        title: "常用工具卡",
        hidden: false,
        drawerOrder: 1,
      },
    ];
    setupDefaultMocks(cardsWithMenu);

    const { unmount } = render(<DrawerApp />);
    expect(await screen.findByText("常用工具卡")).toBeInTheDocument();
    expect(screen.queryByText("桌面快捷整理")).not.toBeInTheDocument();
    unmount();

    setupDefaultMocks(
      cardsWithMenu.map((c) =>
        c.id === "starter-organizer" ? { ...c, hiddenInDrawer: false } : c,
      ),
    );
    render(<DrawerApp />);
    expect(await screen.findByText("常用工具卡")).toBeInTheDocument();
    expect(screen.getByText("桌面快捷整理")).toBeInTheDocument();
  });
});

describe("SettingsApp 设置与插件管理中心验证", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupDefaultMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("渲染 6 个侧边栏导航项且不包含双击桌面空白开关，并支持四向边缘切换", async () => {
    render(
      <SettingsApp adjacentEdges={["left"]} />,
    );

    expect(await screen.findByRole("button", { name: "通用与双态" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "边缘与热区" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "全局快捷键" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "主题与外观" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "插件管理" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "数据与备份" })).toBeInTheDocument();

    expect(screen.queryByText(/双击桌面空白/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "边缘与热区" }));
    expect(screen.getByText(/相邻屏冲突/)).toBeInTheDocument();

    const topEdgeBtn = screen.getByRole("button", { name: /^上/ });
    fireEvent.click(topEdgeBtn);

    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          dockEdge: "top",
        }),
      );
    });
  });

  it("全局快捷键录制器拒绝跨动作重复热键并接受唯一有效热键", async () => {
    render(<SettingsApp />);
    await screen.findByRole("button", { name: "全局快捷键" });

    fireEvent.click(screen.getByRole("button", { name: "全局快捷键" }));

    const toggleRecorder = screen.getByTestId("hotkey-recorder-toggleDrawer");
    fireEvent.click(toggleRecorder);

    // 输入已被 newCard 占用的 Ctrl+Alt+N，应拒绝保存并给出冲突提示
    fireEvent.keyDown(toggleRecorder, {
      key: "n",
      code: "KeyN",
      ctrlKey: true,
      altKey: true,
    });

    expect(await screen.findByText(/快捷键冲突/)).toBeInTheDocument();
    expect(ipcMocks.saveSettings).not.toHaveBeenCalled();

    // 输入未冲突的 Ctrl+Shift+D，应保存成功
    fireEvent.keyDown(toggleRecorder, {
      key: "d",
      code: "KeyD",
      ctrlKey: true,
      shiftKey: true,
    });

    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          hotkeys: expect.objectContaining({
            toggleDrawer: "Ctrl+Shift+D",
          }),
        }),
      );
    });
  });

  it("插件管理可以卸载用户插件", async () => {
    ipcMocks.uninstallPlugin.mockResolvedValueOnce({
      removed: true,
      kind: "removed",
      pluginId: "plugin.extra",
      path: null,
    });
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "插件管理" }));
    fireEvent.click(screen.getByTestId("plugin-uninstall-plugin.extra"));
    await waitFor(() =>
      expect(ipcMocks.uninstallPlugin).toHaveBeenCalledWith("plugin.extra"),
    );
    await waitFor(() => expect(ipcMocks.reloadPlugins).toHaveBeenCalled());
    expect(screen.getByText(/已卸载插件/)).toBeInTheDocument();
  });

  it("点「迁移旧插件」会把数据目录里的插件搬到程序目录并提示结果", async () => {
    ipcMocks.migrateLegacyPlugins.mockResolvedValueOnce({
      moved: ["builtin.commands", "custom.pixel-buddy"],
      skipped: [],
      pruned: ["builtin.todo"],
      targetDir: "D:\\soft\\Deck Pane\\plugins",
    });
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "插件管理" }));
    fireEvent.click(screen.getByTestId("plugins-migrate-legacy"));
    await waitFor(() => expect(ipcMocks.migrateLegacyPlugins).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByText(/已迁移 2 个插件到/)).toBeInTheDocument(),
    );
    // 旧内置残留的清理结果要一并告知（否则用户以为没动作）
    expect(screen.getByText(/顺带清理了 1 个旧内置残留/)).toBeInTheDocument();
    expect(ipcMocks.reloadPlugins).toHaveBeenCalled();
  });

  it("没有旧插件可迁移时给出明确提示，而不是静默", async () => {
    ipcMocks.migrateLegacyPlugins.mockResolvedValueOnce({
      moved: [],
      skipped: [],
      pruned: [],
      targetDir: "D:\\soft\\Deck Pane\\plugins",
    });
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "插件管理" }));
    fireEvent.click(screen.getByTestId("plugins-migrate-legacy"));
    await waitFor(() =>
      expect(screen.getByText(/没有需要迁移的旧插件/)).toBeInTheDocument(),
    );
  });
  it("随应用分发的插件给出「删不掉、可手动清理」的提示，不再谎称内置", async () => {
    ipcMocks.uninstallPlugin.mockResolvedValueOnce({
      removed: false,
      kind: "bundled",
      pluginId: "plugin.extra",
      path: "D:\\soft\\Deck Pane\\plugins\\plugin.extra",
    });
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "插件管理" }));
    fireEvent.click(screen.getByTestId("plugin-uninstall-plugin.extra"));
    await waitFor(() =>
      expect(screen.getByText(/随程序分发，无法卸载/)).toBeInTheDocument(),
    );
    expect(screen.getByText(/D:\\soft\\Deck Pane\\plugins\\plugin\.extra/)).toBeInTheDocument();
  });

  it("内置核心插件提示只能禁用", async () => {
    ipcMocks.uninstallPlugin.mockResolvedValueOnce({
      removed: false,
      kind: "core",
      pluginId: "plugin.extra",
      path: null,
    });
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "插件管理" }));
    fireEvent.click(screen.getByTestId("plugin-uninstall-plugin.extra"));
    await waitFor(() =>
      expect(screen.getByText(/内置核心插件，无法卸载/)).toBeInTheDocument(),
    );
  });

  it("有可用更新时显示只提醒的横幅", async () => {
    ipcMocks.checkPluginUpdates.mockResolvedValueOnce([
      {
        name: "@deckpane/themes-atelier",
        pluginId: "custom.atelier-themes",
        current: "1.0.0",
        latest: "1.1.0",
      },
    ]);
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "插件管理" }));
    expect(await screen.findByTestId("plugin-updates-banner")).toBeInTheDocument();
    expect(screen.getByText(/不会自动安装/)).toBeInTheDocument();
  });

  it("点「忽略这些版本」会记下插件版本并重新检查更新", async () => {
    ipcMocks.checkPluginUpdates
      .mockResolvedValueOnce([
        {
          name: "@deckpane/themes-atelier",
          pluginId: "custom.atelier-themes",
          current: "1.0.0",
          latest: "1.1.0",
        },
      ])
      .mockResolvedValueOnce([]);
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "插件管理" }));
    fireEvent.click(await screen.findByTestId("plugin-updates-ignore"));
    await waitFor(() =>
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          ignoredPluginVersions: { "custom.atelier-themes": "1.1.0" },
        }),
      ),
    );
    // 重新检查后没有任何更新 → 横幅消失
    await waitFor(() =>
      expect(screen.queryByTestId("plugin-updates-banner")).toBeNull(),
    );
  });

  it("切到发现子页时渲染市场面板并拉取索引", async () => {
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "插件管理" }));
    fireEvent.click(screen.getByTestId("plugins-subtab-discover"));
    await waitFor(() => expect(ipcMocks.pluginMarketIndex).toHaveBeenCalled());
    expect(
      await screen.findByPlaceholderText("搜索插件、作者或标签"),
    ).toBeInTheDocument();
  });
  it("插件管理展示权限标签、支持启用/禁用切换与热重载，数据与备份支持还原系统桌面图标", async () => {
    render(<SettingsApp />);
    await screen.findByRole("button", { name: "插件管理" });

    fireEvent.click(screen.getByRole("button", { name: "插件管理" }));
    expect(screen.getByText("赛博主题插件")).toBeInTheDocument();
    expect(screen.getByText("theme:read")).toBeInTheDocument();
    expect(screen.getByText("shell:launch")).toBeInTheDocument();
    expect(screen.getByText("system:stats")).toBeInTheDocument();

    const extraToggle = screen.getByTestId("plugin-toggle-plugin.extra");
    fireEvent.click(extraToggle);

    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          ignoredPluginVersions: {},
    enabledPlugins: ["plugin.demo", "plugin.extra"],
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "热重载插件" }));
    await waitFor(() => {
      expect(ipcMocks.reloadPlugins).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("button", { name: "数据与备份" }));
    const dataDirInput = screen.getByPlaceholderText(/自定义数据根目录/);
    fireEvent.change(dataDirInput, { target: { value: "E:\\DeckPaneData" } });
    fireEvent.click(screen.getByRole("button", { name: "保存目录" }));

    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          customDataDir: "E:\\DeckPaneData",
        }),
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "一键还原系统桌面图标" }));
    await waitFor(() => {
      expect(ipcMocks.setDesktopIconsHidden).toHaveBeenCalledWith(false);
    });
  });

  it("未传 adjacentEdges 时挂载自动调用 getAdjacentEdges，saveSettings 失败时回滚状态并提示错误，支持 Shift+Digit 热键录制", async () => {
    ipcMocks.getAdjacentEdges.mockResolvedValue(["right"]);
    render(<SettingsApp />);

    await waitFor(() => {
      expect(ipcMocks.getAdjacentEdges).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("button", { name: "边缘与热区" }));
    expect(await screen.findByText("右 (相邻屏冲突)")).toBeInTheDocument();

    // 模拟 saveSettings 失败，验证 dockEdge 回滚为原值 right 且展示错误提示
    ipcMocks.saveSettings.mockRejectedValueOnce(new Error("磁盘写入拒绝"));
    const topEdgeBtn = screen.getByRole("button", { name: /^上/ });
    fireEvent.click(topEdgeBtn);

    expect(await screen.findByText(/磁盘写入拒绝/)).toBeInTheDocument();
    expect(screen.getByText(/当前停靠：right/)).toBeInTheDocument();

    // 验证 Shift+Digit1（浏览器 e.key === "!", e.code === "Digit1"）通过 code 回退正确录制为 Shift+1
    fireEvent.click(screen.getByRole("button", { name: "全局快捷键" }));
    const quickNoteRecorder = screen.getByTestId("hotkey-recorder-quickNote");
    fireEvent.click(quickNoteRecorder);
    fireEvent.keyDown(quickNoteRecorder, {
      key: "!",
      code: "Digit1",
      shiftKey: true,
    });

    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          hotkeys: expect.objectContaining({
            quickNote: "Shift+1",
          }),
        }),
      );
    });
  });

  it("通用设置支持按卡片切换是否在侧边滑出抽屉中显示并持久化 cards.json", async () => {
    const mixedCards: CardInstance[] = [
      {
        ...sampleCards[0],
        id: "starter-organizer",
        kind: "plugin",
        title: "桌面快捷整理",
        pluginTypeId: "desktop-organizer",
        hidden: false,
        drawerOrder: 0,
      },
      {
        ...sampleCards[1],
        id: "card-notes",
        title: "随笔速记",
        hidden: false,
        drawerOrder: 1,
      },
    ];
    setupDefaultMocks(mixedCards);

    render(<SettingsApp />);

    const menuToggle = (await screen.findByTestId(
      "drawer-visible-toggle-starter-organizer",
    )) as HTMLInputElement;
    const notesToggle = screen.getByTestId(
      "drawer-visible-toggle-card-notes",
    ) as HTMLInputElement;

    expect(menuToggle.checked).toBe(false);
    expect(notesToggle.checked).toBe(true);

    fireEvent.click(menuToggle);
    await waitFor(() => {
      expect(ipcMocks.saveCards).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            id: "starter-organizer",
            hiddenInDrawer: false,
          }),
        ]),
      );
    });
  });

  it("默认双击打开条目，在设置开启单击打开开关后切换为单击打开", async () => {
    render(<SettingsApp />);
    const singleClickToggle = (await screen.findByTestId(
      "single-click-open-toggle",
    )) as HTMLInputElement;
    expect(singleClickToggle.checked).toBe(false);

    fireEvent.click(singleClickToggle);
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          singleClickOpen: true,
        }),
      );
    });

    cleanup();
    setupDefaultMocks(sampleCards, { ...baseSettings, singleClickOpen: false });
    render(<DrawerApp />);
    const entry = await screen.findByText("Postman");

    fireEvent.click(entry);
    expect(ipcMocks.launchTool).not.toHaveBeenCalled();

    fireEvent.doubleClick(entry);
    await waitFor(() => {
      expect(ipcMocks.launchTool).toHaveBeenCalledTimes(1);
    });

    cleanup();
    vi.clearAllMocks();
    setupDefaultMocks(sampleCards, { ...baseSettings, singleClickOpen: true });
    render(<DrawerApp />);
    const entrySingle = await screen.findByText("Postman");

    fireEvent.click(entrySingle);
    await waitFor(() => {
      expect(ipcMocks.launchTool).toHaveBeenCalledTimes(1);
    });
  });

  it("主题与外观不再包含卡片级磁贴大小设置", async () => {
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "主题与外观" }));

    await screen.findByText(/风格 A/);
    expect(screen.queryByText("桌面快捷整理 · 磁贴大小")).toBeNull();
    expect(screen.queryByTestId("flow-tile-size-slider")).toBeNull();
    expect(screen.queryByTestId("grid-tile-size-slider")).toBeNull();
  });
  it("提醒页签可切换通道并立即保存", async () => {
    render(<SettingsApp />);

    fireEvent.click(await screen.findByRole("button", { name: "提醒" }));
    expect(await screen.findByText("提醒通道")).toBeInTheDocument();
    expect(screen.getByText("勿扰时段")).toBeInTheDocument();
    expect(screen.getByTestId("reminder-send-test")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("reminder-channel-system"));

    await waitFor(() => expect(ipcMocks.saveSettings).toHaveBeenCalled());

    // 胶囊常驻开关：勾选后立即保存 capsulePinned = true
    const pinnedSwitch = screen.getByTestId("reminder-capsule-pinned");
    expect(pinnedSwitch).not.toBeChecked();
    ipcMocks.saveSettings.mockClear();
    fireEvent.click(pinnedSwitch);
    await waitFor(() => expect(ipcMocks.saveSettings).toHaveBeenCalled());
    const savedSettings = ipcMocks.saveSettings.mock.calls.at(-1)?.[0] as {
      reminders?: { capsulePinned?: boolean };
    };
    expect(savedSettings.reminders?.capsulePinned).toBe(true);
    const saved = ipcMocks.saveSettings.mock.calls.at(-1)?.[0] as DockSettings;
    expect(saved.reminders?.defaultDelivery).toBe("system");
  });

});
