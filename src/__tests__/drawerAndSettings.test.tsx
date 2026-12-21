// Task 10 TDD 回归测试：边缘滑出抽屉（EdgeDrawerBar + DrawerApp）与设置/插件中心（SettingsApp）
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoadedPlugin, PluginUpdateInfo } from "../shared/ipc";
import type { AppUpdateProgress, AppUpdateSnapshot, CardInstance, DockSettings, IngressStatus, PrivacySnapshot } from "../shared/types";
import { DrawerApp } from "../windows/DrawerApp";
import { SettingsApp } from "../windows/SettingsApp";

const ipcMocks = vi.hoisted(() => ({
  loadCards: vi.fn(),
  saveCards: vi.fn(),
  loadLayoutHistory: vi.fn(),
  saveLayoutHistory: vi.fn(),
  loadSettings: vi.fn(),
  loadHotkeyFailures: vi.fn(async (): Promise<string[]> => []),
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
  listSystemFonts: vi.fn(async (): Promise<string[]> => []),
  getAppUpdateSnapshot: vi.fn<() => Promise<AppUpdateSnapshot>>(),
  checkAppUpdate: vi.fn<(force?: boolean) => Promise<AppUpdateSnapshot>>(),
  downloadAndInstallAppUpdate: vi.fn(async () => undefined),
  listenAppUpdateState: vi.fn(
    async (_cb: (snap: AppUpdateSnapshot) => void) => () => {},
  ),
  listenAppUpdateProgress: vi.fn(
    async (_cb: (prog: AppUpdateProgress) => void) => () => {},
  ),
  openExternalUrl: vi.fn(async () => undefined),
  getIngressStatus: vi.fn<() => Promise<IngressStatus>>(),
  rotateIngressToken: vi.fn<() => Promise<IngressStatus>>(),
  copyIngressToken: vi.fn(async () => undefined),
  privacyStatus: vi.fn(async (): Promise<PrivacySnapshot> => ({
    vault: { enabled: true, unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
    mail: { enabled: true, unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
  })),
  listenPrivacyUpdated: vi.fn(async () => () => {}),
  privacySetOptions: vi.fn(),
  privacySetTimeout: vi.fn(),
  privacySetProtection: vi.fn(
    async (
      domain: "vault" | "mail",
      enabled: boolean,
    ): Promise<PrivacySnapshot> => ({
      vault:
        domain === "vault"
          ? { enabled, unlockedUntil: enabled ? null : 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 }
          : { enabled: true, unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
      mail:
        domain === "mail"
          ? { enabled, unlockedUntil: enabled ? null : 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 }
          : { enabled: true, unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
    }),
  ),
  privacyUnlockWithHello: vi.fn(async (): Promise<PrivacySnapshot> => ({
    vault: { enabled: true, unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
    mail: { enabled: true, unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
  })),
  privacyUnlockWithMasterPassword: vi.fn(async (): Promise<PrivacySnapshot> => ({
    vault: { enabled: true, unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
    mail: { enabled: true, unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
  })),
}));

vi.mock("../shared/ipc", () => ({
  // 组件只用到图标地址解析：测试环境没有 tdicon 协议，直接回退内联 data URL
  resolveShortcutIconSrc: (item: { iconDataUrl?: string | null }) => item.iconDataUrl ?? undefined,
  listenReminderActed: async () => () => {},
  listenRemindersUpdated: async () => () => {},
  reminderDeleteBySource: async () => {},
  reminderQuery: async () => [],
  capsuleShow: async () => {},
  isTauriRuntime: () => false,
  listenReminderDue: async () => () => {},
  listenCardReveal: async () => () => {},
  listenDesktopShortcutsChanged: async () => () => {},
  DEFAULT_DESKTOP_NEW_TEMPLATES: [],
  listDesktopNewTemplates: async () => [],
  createDesktopItem: async () => null,
  openUserDesktopFolder: async () => undefined,
  renameLocalPath: async () => null,
  loadCards: ipcMocks.loadCards,
  saveCards: ipcMocks.saveCards,
  patchCard: async () => 0,
  listenCardPatched: async () => () => {},
  loadLayoutHistory: ipcMocks.loadLayoutHistory,
  saveLayoutHistory: ipcMocks.saveLayoutHistory,
  loadSettings: ipcMocks.loadSettings,
  loadHotkeyFailures: ipcMocks.loadHotkeyFailures,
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
  listSystemFonts: ipcMocks.listSystemFonts,
  getAppUpdateSnapshot: ipcMocks.getAppUpdateSnapshot,
  checkAppUpdate: ipcMocks.checkAppUpdate,
  downloadAndInstallAppUpdate: ipcMocks.downloadAndInstallAppUpdate,
  listenAppUpdateState: ipcMocks.listenAppUpdateState,
  listenAppUpdateProgress: ipcMocks.listenAppUpdateProgress,
  openExternalUrl: ipcMocks.openExternalUrl,
  getIngressStatus: ipcMocks.getIngressStatus,
  rotateIngressToken: ipcMocks.rotateIngressToken,
  copyIngressToken: ipcMocks.copyIngressToken,
  privacyStatus: ipcMocks.privacyStatus,
  listenPrivacyUpdated: ipcMocks.listenPrivacyUpdated,
  privacySetOptions: ipcMocks.privacySetOptions,
  privacySetTimeout: ipcMocks.privacySetTimeout,
  privacySetProtection: ipcMocks.privacySetProtection,
  privacyUnlockWithHello: ipcMocks.privacyUnlockWithHello,
  privacyUnlockWithMasterPassword: ipcMocks.privacyUnlockWithMasterPassword,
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
    toggleDrawer: "Shift+Space",
    newCard: "Ctrl+Alt+N",
    quickNote: "Ctrl+Alt+Q",
    globalSearch: "Ctrl+Alt+F",
  },
  enabledPlugins: ["plugin.demo"],
  reminders: { migratedAt: null, defaultDelivery: "auto", quietHours: null },
};

function privacySnapshot(options?: {
  mailLocked?: boolean;
  mailEnabled?: boolean;
  vaultLocked?: boolean;
  vaultEnabled?: boolean;
}): PrivacySnapshot {
  return {
    "plugin:mail": {
      enabled: options?.mailEnabled ?? true,
      unlockedUntil:
        (options?.mailEnabled ?? true) && (options?.mailLocked ?? false)
          ? null
          : 9_999_999_999,
      timeoutMinutes: 5,
      lastActivity: 0,
    },
    "core:vault": {
      enabled: options?.vaultEnabled ?? true,
      unlockedUntil:
        (options?.vaultEnabled ?? true) && (options?.vaultLocked ?? false)
          ? null
          : 9_999_999_999,
      timeoutMinutes: 5,
      lastActivity: 0,
    },
  };
}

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
  {
    manifest: {
      apiVersion: "1.0",
      id: "plugin.orb",
      name: "环形悬浮球插件",
      version: "1.0.0",
      permissions: [],
      contributes: {
        orb: {
          id: "deckpane.orb-radial",
          name: "环形菜单悬浮球",
          entry: "orb.html",
          css: "orb.css",
        },
      },
    },
    pluginDir: "D:\\Plugins\\orb",
    themes: [],
    orb: {
      id: "deckpane.orb-radial",
      name: "环形菜单悬浮球",
      html: '<div><button data-orb="drag"></button></div>',
      css: "",
      tokens: {},
    },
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
  ipcMocks.getAppUpdateSnapshot.mockResolvedValue({
    currentVersion: "1.2.0",
    installMode: "installed",
    status: "up_to_date",
    latestVersion: null,
    notes: null,
    pubDate: null,
    releaseUrl: "https://github.com/lylyuanliang/deck-pane/releases/latest",
    checkedAt: 1700000000,
    error: null,
  });
  ipcMocks.checkAppUpdate.mockResolvedValue({
    currentVersion: "1.2.0",
    installMode: "installed",
    status: "up_to_date",
    latestVersion: null,
    notes: null,
    pubDate: null,
    releaseUrl: "https://github.com/lylyuanliang/deck-pane/releases/latest",
    checkedAt: 1700000100,
    error: null,
  });
  ipcMocks.downloadAndInstallAppUpdate.mockResolvedValue(undefined);
  ipcMocks.listenAppUpdateState.mockResolvedValue(() => {});
  ipcMocks.listenAppUpdateProgress.mockResolvedValue(() => {});
  ipcMocks.openExternalUrl.mockResolvedValue(undefined);
  ipcMocks.getIngressStatus.mockResolvedValue({
    enabled: false,
    running: false,
    port: null,
    endpoint: null,
    discoveryPath: "C:\\data\\cache\\ingress.json",
    tokenPath: "C:\\data\\config\\ingress_token.txt",
    tokenConfigured: true,
  });
  ipcMocks.rotateIngressToken.mockResolvedValue({
    enabled: true,
    running: true,
    port: 19421,
    endpoint: "http://127.0.0.1:19421/v1/events",
    discoveryPath: "C:\\data\\cache\\ingress.json",
    tokenPath: "C:\\data\\config\\ingress_token.txt",
    tokenConfigured: true,
  });
  ipcMocks.copyIngressToken.mockResolvedValue(undefined);
  ipcMocks.listenSettingsUpdated.mockResolvedValue(() => {});
  ipcMocks.listenPluginsUpdated.mockResolvedValue(() => {});
  ipcMocks.listenHotkeyNewCard.mockResolvedValue(() => {});
  ipcMocks.listenHotkeyQuickNote.mockResolvedValue(() => {});
  ipcMocks.listenHotkeyGlobalSearch.mockResolvedValue(() => {});
  ipcMocks.listenDrawerShown.mockResolvedValue(() => {});
  ipcMocks.listenLayoutHistoryUpdated.mockResolvedValue(() => {});
  ipcMocks.listenSettingsNavigateTab.mockResolvedValue(() => {});
  ipcMocks.listenEvent.mockResolvedValue(() => {});
  ipcMocks.privacyStatus.mockResolvedValue(privacySnapshot());
  ipcMocks.listenPrivacyUpdated.mockResolvedValue(() => {});
  ipcMocks.privacySetOptions.mockResolvedValue(undefined);
  ipcMocks.privacySetTimeout.mockResolvedValue(undefined);
  ipcMocks.privacySetProtection.mockImplementation(
    async (domain: string, enabled: boolean) => ({
      ...privacySnapshot(),
      [domain]: {
        enabled,
        unlockedUntil: enabled ? null : 9_999_999_999,
        timeoutMinutes: 5,
        lastActivity: 0,
      },
    }),
  );
  ipcMocks.privacyUnlockWithHello.mockResolvedValue(privacySnapshot());
  ipcMocks.privacyUnlockWithMasterPassword.mockResolvedValue(privacySnapshot());
  ipcMocks.listSystemFonts.mockResolvedValue([
    "Arial",
    "Consolas",
    "Microsoft YaHei",
    "Microsoft YaHei UI",
    "Segoe UI",
    "Source Han Sans SC",
  ]);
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

  it("根据 dockEdge 切换纵向层叠与横向滚动布局，且不跟随桌面窄卡片强制切分半宽窄列", async () => {
    const narrowDesktopCards: CardInstance[] = sampleCards.slice(0, 2).map((c) => ({
      ...c,
      desktopLayout: { ...c.desktopLayout, width: 168, height: 148 },
    }));
    setupDefaultMocks(narrowDesktopCards);
    render(<DrawerApp />);
    const containerVertical = await screen.findByTestId("drawer-cards-container");
    expect(containerVertical.className).toContain("flex-col");
    expect(containerVertical.className).toContain("space-y-2.5");
    // 抽屉内不耦合 desktopLayout.width，窄桌面贴纸卡仍全宽舒展展示
    const firstCardWrapper = screen
      .getByText("开发工具箱")
      .closest("[draggable='true']") as HTMLElement;
    expect(firstCardWrapper.className).toContain("w-full");
    expect(firstCardWrapper.className).not.toContain("col-span-2");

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

  it("两种触发复用抽屉，居中时取消离开计时，启动成功或 Esc 收起", async () => {
    render(<DrawerApp />);
    await screen.findByText("开发工具箱");
    const root = screen.getByTestId("drawer-root");
    const shown = ipcMocks.listenDrawerShown.mock.calls.at(-1)![0] as (centered: boolean) => void;
    const before = screen.getByTestId("drawer-cards-container").textContent;
    vi.useFakeTimers();
    fireEvent.mouseLeave(root);
    act(() => shown(true));
    expect(screen.getByRole("searchbox")).toHaveFocus();
    expect(screen.getByTestId("drawer-cards-container").textContent).toBe(before);
    fireEvent.mouseLeave(root);
    act(() => vi.advanceTimersByTime(500));
    expect(ipcMocks.hideDrawer).not.toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new Event("deck:launch-succeeded")); });
    expect(ipcMocks.hideDrawer).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); });
    expect(ipcMocks.hideDrawer).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTitle("钉住抽屉"));
    act(() => { window.dispatchEvent(new Event("deck:launch-succeeded")); });
    expect(ipcMocks.hideDrawer).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTitle("钉住抽屉"));
    act(() => shown(false));
    expect(screen.getByRole("searchbox")).not.toHaveFocus();
    act(() => { window.dispatchEvent(new Event("deck:launch-succeeded")); });
    expect(ipcMocks.hideDrawer).toHaveBeenCalledTimes(2);
    fireEvent.mouseLeave(root);
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(ipcMocks.hideDrawer).toHaveBeenCalledTimes(3);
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
    setupDefaultMocks(
      sampleCards.map((c) => ({ ...c, pinnedInDrawer: false })),
    );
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

  it("声明 drawerBehavior=desktopOnly 的异形卡片在抽屉中自动隐藏，标准与 compact 卡片正常显示", async () => {
    const shapedPlugin: LoadedPlugin = {
      manifest: {
        apiVersion: "1.0",
        id: "demo.shaped",
        name: "异形微件",
        version: "1.0.0",
        permissions: [],
        contributes: {
          cardTypes: [
            {
              typeId: "desktop-pet",
              title: "桌面桌宠",
              entry: "pet.html",
              rendering: "sandbox",
              shell: "shaped",
              hitShape: "custom",
              drawerBehavior: "desktopOnly",
              defaultSize: { width: 240, height: 240 },
            },
          ],
        },
      },
      pluginDir: "D:/Plugins/demo.shaped",
      themes: [],
    };
    const petCard: CardInstance = {
      ...sampleCards[0],
      id: "card-pet",
      kind: "plugin",
      pluginTypeId: "desktop-pet",
      title: "桌宠小挂件",
      drawerOrder: 3,
    };
    render(
      <DrawerApp
        initialCards={[sampleCards[0], petCard]}
        initialSettings={{
          ...baseSettings,
          enabledPlugins: ["demo.shaped"],
        }}
        initialPlugins={[shapedPlugin]}
      />,
    );

    expect(await screen.findByText("开发工具箱")).toBeInTheDocument();
    expect(screen.queryByText("桌宠小挂件")).toBeNull();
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

  it("所有抽屉内显示的卡片菜单文案为「取消在抽屉显示」，点击后隐藏并保留桌面坐标，与桌面广播双向联动", async () => {
    let emitCardsUpdated: ((next: CardInstance[]) => void) | null = null;
    const initial: CardInstance[] = [
      {
        ...sampleCards[0],
        id: "card-1",
        title: "随笔卡片",
        hidden: false,
        hiddenInDrawer: false,
        pinnedInDrawer: false,
        drawerOrder: 0,
      },
      {
        ...sampleCards[1],
        id: "card-2",
        title: "项目工作区",
        hidden: false,
        hiddenInDrawer: false,
        pinnedInDrawer: false,
        drawerOrder: 1,
      },
      {
        ...sampleCards[0],
        id: "starter-organizer",
        kind: "plugin",
        title: "桌面快捷整理",
        pluginTypeId: "desktop-organizer",
        hidden: false,
        pinnedInDrawer: false,
        drawerOrder: 2,
      },
    ];
    setupDefaultMocks(initial);
    ipcMocks.listenCardsUpdated.mockImplementation(async (cb: (next: CardInstance[]) => void) => {
      emitCardsUpdated = cb;
      return () => {
        emitCardsUpdated = null;
      };
    });

    render(<DrawerApp />);
    const container = await screen.findByTestId("drawer-cards-container");
    await waitFor(() => expect(emitCardsUpdated).toBeTypeOf("function"));
    // 默认不在抽屉显示桌面快捷整理
    expect(within(container).queryByText("桌面快捷整理")).not.toBeInTheDocument();

    // 在抽屉里点击第 2 张卡的 ⋯，文案应为「取消在抽屉显示」
    const card2El = container.querySelector<HTMLElement>('[data-card-id="card-2"]')!;
    fireEvent.click(within(card2El).getByTitle("卡片选项"));
    fireEvent.click(within(card2El).getByText("取消在抽屉显示"));

    await waitFor(() => expect(ipcMocks.saveCards).toHaveBeenCalled());
    const [savedList, saveOpts] = ipcMocks.saveCards.mock.calls.at(-1)!;
    expect(saveOpts).toEqual({ preserveDesktop: true });
    const savedCard2 = (savedList as CardInstance[]).find((c) => c.id === "card-2")!;
    expect(savedCard2.hiddenInDrawer).toBe(true);
    expect(savedCard2.pinnedInDrawer).toBe(false);
    expect(within(container).queryByText("项目工作区")).not.toBeInTheDocument();

    // 模拟桌面端把桌面快捷整理设为「在抽屉中显示」并广播
    await act(async () => {
      emitCardsUpdated?.(
        (savedList as CardInstance[]).map((c) =>
          c.id === "starter-organizer"
            ? { ...c, hiddenInDrawer: false, pinnedInDrawer: true }
            : c,
        ),
      );
    });
    expect(within(container).getByText("桌面快捷整理")).toBeInTheDocument();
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

  it("悬浮球样式列表包含内置兜底与已装插件皮肤，点击插件项写入 orbStyle", async () => {
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "主题与外观" }));

    const pluginOption = await screen.findByTestId("orb-style-deckpane.orb-radial");
    expect(pluginOption).toBeInTheDocument();
    expect(screen.getByTestId("orb-style-builtin.orb-stack")).toBeInTheDocument();

    fireEvent.click(pluginOption);
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ orbStyle: "deckpane.orb-radial" }),
      );
    });
  });
  it("边缘页选择触发方式，并与全局快捷键共享同一组录制值", async () => {
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "边缘与热区" }));
    expect(screen.getByRole("button", { name: "同时启用" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "仅鼠标悬停" }));
    expect(screen.queryByTestId("hotkey-recorder-toggleDrawer")).toBeNull();
    expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({drawerTrigger: "edge"}));
    fireEvent.click(screen.getByRole("button", { name: "仅快捷键" }));
    const recorder = screen.getByTestId("hotkey-recorder-toggleDrawer");
    expect(recorder).toHaveTextContent("Shift+Space");
    fireEvent.click(recorder);
    fireEvent.keyDown(recorder, { key: " ", code: "Space", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
      expect.objectContaining({ drawerTrigger: "hotkey", hotkeys: expect.objectContaining({ toggleDrawer: "Ctrl+Shift+Space" }) }),
    ));
    fireEvent.click(screen.getByRole("button", { name: "全局快捷键" }));
    expect(screen.getByTestId("hotkey-recorder-toggleDrawer")).toHaveTextContent("Ctrl+Shift+Space");
    expect(screen.queryByText("桌面快捷启动")).not.toBeInTheDocument();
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

    await screen.findByText(/风格 B/);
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

  it("字体区块：预设芯片与浮层选字器写盘，:root 字体令牌同步刷新", async () => {
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "主题与外观" }));

    // 常态只暴露触发器与预设芯片，浮层列表默认收起（不再常驻大列表）
    expect(await screen.findByTestId("font-section")).toBeInTheDocument();
    expect(screen.getByTestId("font-picker-trigger")).toBeInTheDocument();
    expect(screen.queryByTestId("font-popover")).toBeNull();
    expect(screen.queryByTestId("font-option-Arial")).toBeNull();

    // 精选预设只保留本机确实装了的候选
    expect(await screen.findByTestId("font-preset-Source Han Sans SC")).toBeInTheDocument();

    // 微软雅黑 UI 预设：点一下即写入设置
    ipcMocks.saveSettings.mockClear();
    fireEvent.click(screen.getByTestId("font-preset-yahei"));
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ fontFamily: "Microsoft YaHei UI" }),
      );
    });
    await waitFor(() => {
      expect(
        document.documentElement.style.getPropertyValue("--td-font-family"),
      ).toContain("Microsoft YaHei UI");
    });

    // 点触发器展开浮层选字器
    fireEvent.click(screen.getByTestId("font-picker-trigger"));
    expect(await screen.findByTestId("font-popover")).toBeInTheDocument();

    // 悬停试看：触发器样字临时切到悬停字体，并给出「悬停试看」提示
    const consolasOption = screen.getByTestId("font-option-Consolas");
    fireEvent.mouseEnter(consolasOption);
    expect(await screen.findByTestId("font-hover-hint")).toBeInTheDocument();
    expect(screen.getByTestId("font-trigger-sample").style.fontFamily).toContain(
      "Consolas",
    );

    // 移开恢复当前字体
    fireEvent.mouseLeave(screen.getByTestId("font-list"));
    await waitFor(() => {
      expect(screen.queryByTestId("font-hover-hint")).toBeNull();
    });
    expect(screen.getByTestId("font-trigger-sample").style.fontFamily).toContain(
      "Microsoft YaHei UI",
    );

    // 点击落盘并自动收起浮层
    ipcMocks.saveSettings.mockClear();
    fireEvent.click(screen.getByTestId("font-option-Consolas"));
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ fontFamily: "Consolas" }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByTestId("font-popover")).toBeNull();
    });

    // 再次展开后按 Escape 收起
    fireEvent.click(screen.getByTestId("font-picker-trigger"));
    expect(await screen.findByTestId("font-popover")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("font-popover")).toBeNull();
    });

    // 「收起」按钮同样能关闭浮层
    fireEvent.click(screen.getByTestId("font-picker-trigger"));
    fireEvent.click(await screen.findByTestId("font-popover-close"));
    await waitFor(() => {
      expect(screen.queryByTestId("font-popover")).toBeNull();
    });
  });

  it("浮层选字器：中文优先排序，Bahnschrift 变体不会压过中文字体", async () => {
    ipcMocks.listSystemFonts.mockResolvedValue([
      "Bahnschrift Light",
      "Bahnschrift",
      "Arial",
      "Consolas",
      "Microsoft YaHei UI",
      "Source Han Sans SC",
    ]);
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "主题与外观" }));
    await screen.findByTestId("font-section");
    fireEvent.click(screen.getByTestId("font-picker-trigger"));
    await screen.findByTestId("font-popover");

    // 全部列表里中文字体排在最前，Bahnschrift 变体被压到后面
    await screen.findByTestId("font-option-Microsoft YaHei UI");
    const order = screen
      .getAllByTestId(/^font-option-/)
      .map((node) => node.getAttribute("data-testid") ?? "");
    expect(order.indexOf("font-option-Microsoft YaHei UI")).toBeLessThan(
      order.indexOf("font-option-Bahnschrift"),
    );
    expect(order.indexOf("font-option-Consolas")).toBeLessThan(
      order.indexOf("font-option-Bahnschrift Light"),
    );

    // 分类胶囊：等宽编程只剩等宽字体
    fireEvent.click(screen.getByTestId("font-category-mono"));
    expect(screen.getByTestId("font-option-Consolas")).toBeInTheDocument();
    expect(screen.queryByTestId("font-option-Arial")).toBeNull();
    expect(screen.queryByTestId("font-option-Microsoft YaHei UI")).toBeNull();

    // 切回全部后按关键词过滤
    fireEvent.click(screen.getByTestId("font-category-all"));
    fireEvent.change(screen.getByTestId("font-search-input"), {
      target: { value: "bahn" },
    });
    expect(await screen.findByTestId("font-option-Bahnschrift Light")).toBeInTheDocument();
    expect(screen.queryByTestId("font-option-Consolas")).toBeNull();

    // 中文推荐分类里只留中文家族
    fireEvent.change(screen.getByTestId("font-search-input"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTestId("font-category-cjk"));
    expect(screen.getByTestId("font-option-Source Han Sans SC")).toBeInTheDocument();
    expect(screen.queryByTestId("font-option-Bahnschrift")).toBeNull();
  });

  it("字体区块：字号滑杆与快捷档位写入 fontScale 并同步胶囊封顶令牌", async () => {
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "主题与外观" }));
    await screen.findByTestId("font-section");

    // 档位按钮：大字 125%
    ipcMocks.saveSettings.mockClear();
    fireEvent.click(screen.getByTestId("font-scale-preset-125"));
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ fontScale: 1.25 }),
      );
    });
    await waitFor(() => {
      expect(
        document.documentElement.style.getPropertyValue("--td-font-scale"),
      ).toBe("1.25");
    });
    // 胶囊独立封顶：1.25 被压到 1.08
    expect(
      document.documentElement.style.getPropertyValue("--td-capsule-font-scale"),
    ).toBe("1.08");

    // 滑杆：拖到 130% 时本地即时生效（防抖后落盘）
    const slider = screen.getByTestId("font-scale-slider") as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "130" } });
    expect(slider.value).toBe("130");
    await waitFor(() => {
      expect(
        document.documentElement.style.getPropertyValue("--td-font-scale"),
      ).toBe("1.3");
    });

    // 恢复默认：字体回空串、缩放回 100%，按钮随之消失
    ipcMocks.saveSettings.mockClear();
    fireEvent.click(await screen.findByTestId("font-reset-default"));
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ fontFamily: "", fontScale: 1 }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByTestId("font-reset-default")).toBeNull();
    });
  });

  it("「桌面布局」是独立一级导航：主题页不再内嵌布局面板，可从跳转按钮直达", async () => {
    render(<SettingsApp />);

    // 左侧导航里能直接看到「桌面布局」
    const layoutNav = await screen.findByTestId("nav-tab-layout");
    expect(layoutNav).toBeInTheDocument();
    expect(layoutNav).toHaveTextContent("桌面布局");

    // 「主题与外观」里只剩跳转入口，不再渲染布局历史面板
    fireEvent.click(screen.getByRole("button", { name: "主题与外观" }));
    await screen.findByTestId("font-section");
    expect(screen.queryByTestId("layout-history-panel")).toBeNull();
    expect(screen.getByTestId("themes-open-layout")).toBeInTheDocument();

    // 点跳转按钮直达「桌面布局」页签
    fireEvent.click(screen.getByTestId("themes-open-layout"));
    expect(await screen.findByTestId("layout-history-panel")).toBeInTheDocument();

    // 直接点左侧导航同样能进去
    fireEvent.click(layoutNav);
    expect(await screen.findByTestId("layout-history-panel")).toBeInTheDocument();
  });

  it("「桌面布局」导航项按快照数量显示角标", async () => {
    ipcMocks.loadLayoutHistory.mockResolvedValue([
      {
        id: "lh-1",
        createdAt: "2026-12-03T06:00:00.000Z",
        updatedAt: "2026-12-03T06:00:00.000Z",
        reason: "manual_save",
        label: "当前布局",
        viewport: { width: 1920, height: 1080 },
        cards: [],
      },
    ]);
    render(<SettingsApp />);

    const badge = await screen.findByTestId("nav-layout-badge");
    expect(badge).toHaveTextContent("1");
  });

  it("支持在主题与外观中独立覆写控制岛形态与居中时钟开关", async () => {
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "主题与外观" }));

    expect(await screen.findByTestId("desktop-chrome-mode-group")).toBeInTheDocument();
    expect(screen.getByTestId("ambient-clock-mode-group")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("chrome-mode-bottom-dock"));
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ desktopChromeMode: "bottom-dock" }),
      );
    });

    fireEvent.click(screen.getByTestId("ambient-clock-on"));
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ ambientClock: "on" }),
      );
    });
  });

  it("自定义无边框标题栏就绪，主题列表仅保留 B 与 D 且合并控制器无高亮冲突", async () => {
    render(<SettingsApp />);
    expect(await screen.findByTestId("settings-custom-titlebar")).toBeInTheDocument();
    expect(screen.getByTestId("settings-win-minimize")).toBeInTheDocument();
    expect(screen.getByTestId("settings-win-maximize")).toBeInTheDocument();
    expect(screen.getByTestId("settings-win-close")).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "主题与外观" }));
    expect(await screen.findByTestId("theme-option-adaptive-clear")).toBeInTheDocument();
    expect(screen.getByTestId("theme-option-minimal-frameless")).toBeInTheDocument();
    expect(screen.queryByTestId("theme-option-light-frosted")).toBeNull();
    expect(screen.queryByTestId("theme-option-soft-mica")).toBeNull();
    // 桌面展示形态标题语义清晰，不含「微件」概念，且悬浮球皮肤显式提供「跟随主题」选项
    expect(screen.getByText("桌面展示形态")).toBeInTheDocument();
    expect(screen.queryByText(/环境微件/)).toBeNull();
    const autoOrbBtn = screen.getByTestId("orb-style-auto");
    expect(autoOrbBtn).toBeInTheDocument();
    fireEvent.click(autoOrbBtn);
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ orbStyle: "auto" }),
      );
    });
  });

  it("NSIS 安装版发现新版本时展示小红点、支持下载进度条与跳过版本消除红点", async () => {
    let emitState: ((snap: AppUpdateSnapshot) => void) | undefined;
    let emitProgress: ((prog: AppUpdateProgress) => void) | undefined;
    ipcMocks.listenAppUpdateState.mockImplementation(async (cb) => {
      emitState = cb;
      return () => {};
    });
    ipcMocks.listenAppUpdateProgress.mockImplementation(async (cb) => {
      emitProgress = cb;
      return () => {};
    });
    ipcMocks.getAppUpdateSnapshot.mockResolvedValue({
      currentVersion: "1.2.0",
      installMode: "installed",
      status: "available",
      latestVersion: "1.3.0",
      notes: "- 修复在线更新稳定性",
      pubDate: "2026-12-16T00:00:00Z",
      releaseUrl: "https://github.com/lylyuanliang/deck-pane/releases/tag/v1.3.0",
      checkedAt: 1700000000,
      error: null,
    });

    render(<SettingsApp />);

    expect(await screen.findByTestId("nav-about-update-dot")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("nav-tab-about"));

    expect(await screen.findByTestId("about-settings-panel")).toBeInTheDocument();
    expect(screen.getByTestId("about-current-version")).toHaveTextContent("v1.2.0");
    expect(screen.getByTestId("app-install-mode-badge")).toHaveTextContent("NSIS 安装版");
    expect(screen.getByTestId("app-update-available-box")).toHaveTextContent("v1.3.0");
    expect(screen.getByTestId("app-update-available-box")).toHaveTextContent("修复在线更新稳定性");

    fireEvent.click(screen.getByTestId("about-repo-link-deck-pane"));
    expect(ipcMocks.openExternalUrl).toHaveBeenCalledWith(
      "https://github.com/lylyuanliang/deck-pane",
    );
    fireEvent.click(screen.getByTestId("about-repo-link-plugins"));
    expect(ipcMocks.openExternalUrl).toHaveBeenCalledWith(
      "https://github.com/lylyuanliang/deck-pane-plugins",
    );

    // 跳过此版本：保存 ignoredAppVersion 并立即隐藏侧边栏红点
    fireEvent.click(screen.getByTestId("skip-app-update-btn"));
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ ignoredAppVersion: "1.3.0" }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByTestId("nav-about-update-dot")).toBeNull();
    });

    // 关闭启动静默检查开关
    fireEvent.click(screen.getByTestId("auto-check-updates-toggle"));
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ autoCheckUpdates: false }),
      );
    });

    // 点击立即更新并接收后端下载进度推送
    fireEvent.click(screen.getByTestId("install-app-update-btn"));
    expect(ipcMocks.downloadAndInstallAppUpdate).toHaveBeenCalledTimes(1);

    await act(async () => {
      emitState?.({
        currentVersion: "1.2.0",
        installMode: "installed",
        status: "downloading",
        latestVersion: "1.3.0",
        notes: "- 修复在线更新稳定性",
        pubDate: "2026-12-16T00:00:00Z",
        releaseUrl: "https://github.com/lylyuanliang/deck-pane/releases/tag/v1.3.0",
        checkedAt: 1700000000,
        error: null,
      });
      emitProgress?.({ downloaded: 64, total: 100, percent: 64 });
    });

    expect(screen.getByTestId("app-update-progress-bar")).toHaveTextContent("64%");
  });

  it("绿色便携版检测到新版本时提示不支持原地更新并引导跳转 Releases 下载页", async () => {
    const portableAvailable: AppUpdateSnapshot = {
      currentVersion: "1.2.0",
      installMode: "portable",
      status: "available",
      latestVersion: "1.4.0",
      notes: "- 便携版说明",
      pubDate: null,
      releaseUrl: "https://github.com/lylyuanliang/deck-pane/releases/tag/v1.4.0",
      checkedAt: 1700000000,
      error: null,
    };
    ipcMocks.getAppUpdateSnapshot.mockResolvedValue({
      currentVersion: "1.2.0",
      installMode: "portable",
      status: "idle",
      latestVersion: null,
      notes: null,
      pubDate: null,
      releaseUrl: "https://github.com/lylyuanliang/deck-pane/releases/latest",
      checkedAt: null,
      error: null,
    });
    ipcMocks.checkAppUpdate.mockResolvedValue(portableAvailable);

    render(<SettingsApp />);
    fireEvent.click(await screen.findByTestId("nav-tab-about"));

    expect(await screen.findByTestId("app-install-mode-badge")).toHaveTextContent("绿色便携版");
    fireEvent.click(screen.getByTestId("check-app-update-btn"));

    expect(await screen.findByTestId("portable-update-disabled-notice")).toBeInTheDocument();
    expect(screen.queryByTestId("install-app-update-btn")).toBeNull();

    fireEvent.click(screen.getByTestId("open-app-release-url-btn"));
    expect(ipcMocks.openExternalUrl).toHaveBeenCalledWith(
      "https://github.com/lylyuanliang/deck-pane/releases/tag/v1.4.0",
    );
  });

  it("提醒页签支持开关外部事件接入网关、设置端口与复制/轮换本地令牌", async () => {
    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "提醒" }));

    expect(await screen.findByTestId("ingress-gateway-section")).toBeInTheDocument();
    expect(screen.getByTestId("ingress-runtime-badge")).toHaveTextContent("已停用");

    fireEvent.click(screen.getByTestId("ingress-enabled-toggle"));
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ ingressEnabled: true }),
      );
    });

    fireEvent.change(screen.getByTestId("ingress-port-input"), {
      target: { value: "18421" },
    });
    fireEvent.click(screen.getByTestId("ingress-port-save-btn"));
    await waitFor(() => {
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ ingressPort: 18421 }),
      );
    });

    fireEvent.click(screen.getByTestId("copy-ingress-token-btn"));
    await waitFor(() => {
      expect(ipcMocks.copyIngressToken).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByTestId("rotate-ingress-token-btn"));
    await waitFor(() => {
      expect(ipcMocks.rotateIngressToken).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByTestId("ingress-runtime-badge")).toHaveTextContent(
      "127.0.0.1:19421",
    );
  });

  it("抽屉表面与卡片底色由主题扩展驱动：切换主题时令牌与主题 CSS 同步生效", async () => {
    const mechanicalPlugin: LoadedPlugin = {
      manifest: {
        apiVersion: "1.0",
        id: "plugin.mech",
        name: "机械卡栈主题",
        version: "1.0.0",
        permissions: [],
        contributes: {
          themes: [
            {
              id: "mechanical-reel",
              name: "机械卡栈",
              tokens: "themes/mechanical-reel.json",
              css: "themes/mechanical-reel.css",
            },
          ],
        },
      },
      pluginDir: "",
      themes: [
        {
          id: "mechanical-reel",
          name: "机械卡栈",
          tokens: {
            "--td-card-bg": "rgba(214, 227, 238, 0.94)",
            "--td-item-bg": "rgba(246, 250, 254, 0.74)",
          },
          css:
            'html [data-window="drawer"] { background: linear-gradient(180deg, #cfdbe6 0%, #c8d5e1 100%); border: 6px solid transparent; }',
          workspace: {
            splitMode: "none",
            layout: { layoutId: "builtin.mechanical-reel", defaultVariant: "cardstack" },
          },
        },
      ],
    };
    setupDefaultMocks(
      sampleCards,
      {
        ...baseSettings,
        themeId: "mechanical-reel",
        enabledPlugins: [...baseSettings.enabledPlugins, "plugin.mech"],
      },
      [...samplePlugins, mechanicalPlugin],
    );
    render(<DrawerApp />);
    await screen.findByText("开发工具箱");
    const mechanicalRoot = screen.getByTestId("drawer-root");
    // 抽屉不再内联写死底色，也不再靠代码里硬编码主题 layoutId
    expect(mechanicalRoot.style.backgroundColor).toBe("");
    expect(mechanicalRoot.getAttribute("data-workspace-layout")).toBeNull();
    // 主题包 CSS 与令牌在异步加载主题插件后的副作用中写入，需等待其生效，避免与 passive effect 竞态
    await waitFor(() => {
      const themeStyle = document.getElementById("td-theme-plugin-css");
      expect(themeStyle?.textContent).toContain('[data-window="drawer"]');
      expect(themeStyle?.textContent).toContain("#cfdbe6");
      // 主题包令牌同步写入根变量：所有卡片（含放大预览/抽屉卡片）底色随主题切换
      expect(document.documentElement.style.getPropertyValue("--td-card-bg")).toContain(
        "214 227 238",
      );
      expect(document.documentElement.style.getPropertyValue("--td-item-bg")).toContain(
        "246 250 254",
      );
    });
    cleanup();

    setupDefaultMocks();
    render(<DrawerApp />);
    await screen.findByText("开发工具箱");
    const plainRoot = screen.getByTestId("drawer-root");
    expect(plainRoot.getAttribute("data-workspace-layout")).toBeNull();
    expect(plainRoot.style.backgroundColor).toBe("");
    await waitFor(() => {
      expect(document.getElementById("td-theme-plugin-css")?.textContent ?? "").not.toContain(
        "#cfdbe6",
      );
      expect(document.documentElement.style.getPropertyValue("--td-card-bg")).not.toContain(
        "214 227 238",
      );
    });
  });

  it("隐私锁保护范围可关闭邮箱保护，锁定态关闭前必须先通过 Hello 验证", async () => {
    const mailPlugin: LoadedPlugin = {
      manifest: {
        apiVersion: "1.0",
        id: "builtin.mail",
        name: "邮箱聚合",
        version: "1.0.0",
        author: "Deck Pane",
        permissions: ["net.fetch"],
        contributes: {
          cardTypes: [
            {
              typeId: "mail",
              title: "邮箱聚合",
              rendering: "native",
              privacy: true,
              entry: "",
              defaultSize: { width: 352, height: 384 },
              unique: true,
            },
          ],
        },
      },
      pluginDir: "",
      themes: [],
    };
    ipcMocks.listPlugins.mockResolvedValue([...samplePlugins, mailPlugin]);
    ipcMocks.loadSettings.mockResolvedValue({
      ...baseSettings,
      privacy: {
        ...baseSettings.privacy,
        protection: { "core:vault": true, "plugin:mail": true },
      },
    });
    ipcMocks.privacyStatus.mockResolvedValue(
      privacySnapshot({ mailLocked: true }),
    );
    ipcMocks.privacyUnlockWithHello.mockResolvedValue(
      privacySnapshot({ mailLocked: false }),
    );

    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "隐私与安全" }));
    expect(await screen.findByText("隐私锁保护范围")).toBeInTheDocument();

    const mailSwitch = screen.getByLabelText(
      "邮箱聚合隐私锁",
    ) as HTMLInputElement;
    expect(mailSwitch.checked).toBe(true);
    fireEvent.click(mailSwitch);

    const dialog = await screen.findByTestId("privacy-protection-dialog");
    expect(
      within(dialog).getByText("关闭邮箱聚合的隐私锁？"),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/当前处于锁定状态/)).toBeInTheDocument();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "关闭保护并验证身份" }),
    );

    await waitFor(() => {
      expect(ipcMocks.privacyUnlockWithHello).toHaveBeenCalledWith("plugin:mail");
      expect(ipcMocks.privacySetProtection).toHaveBeenCalledWith("plugin:mail", false);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("privacy-protection-dialog")).toBeNull();
      expect(ipcMocks.saveSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({
          privacy: expect.objectContaining({
            protection: { "core:vault": true, "plugin:mail": false },
          }),
        }),
      );
    });

    // 重新开启保护：后端会立即锁定该领域
    fireEvent.click(screen.getByLabelText("邮箱聚合隐私锁"));
    await waitFor(() => {
      expect(ipcMocks.privacySetProtection).toHaveBeenLastCalledWith("plugin:mail", true);
    });
  });

  it("隐私锁保护范围按统一注册表动态列出核心与插件私密卡片", async () => {
    const secretPlugin: LoadedPlugin = {
      manifest: {
        apiVersion: "1.0",
        id: "demo.secret",
        name: "演示隐私插件",
        version: "1.0.0",
        permissions: [],
        contributes: {
          cardTypes: [
            {
              typeId: "demo-secret",
              title: "绝密笔记",
              entry: "index.html",
              rendering: "sandbox",
              privacy: true,
              defaultSize: { width: 280, height: 240 },
            },
            {
              typeId: "demo-public",
              title: "普通卡片",
              entry: "public.html",
              rendering: "sandbox",
              defaultSize: { width: 280, height: 240 },
            },
          ],
        },
      },
      pluginDir: "",
      themes: [],
    };
    ipcMocks.listPlugins.mockResolvedValue([secretPlugin]);

    render(<SettingsApp />);
    fireEvent.click(await screen.findByRole("button", { name: "隐私与安全" }));
    expect(await screen.findByText("隐私锁保护范围")).toBeInTheDocument();
    expect(screen.getByLabelText("密钥保险箱隐私锁")).toBeInTheDocument();
    expect(screen.getByLabelText("绝密笔记隐私锁")).toBeInTheDocument();
    expect(screen.queryByLabelText("普通卡片隐私锁")).not.toBeInTheDocument();
  });
});
