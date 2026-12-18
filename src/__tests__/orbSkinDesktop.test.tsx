// 悬浮球插件皮肤在桌面主窗的接线测试：命中已装插件走插件渲染，未命中回退内置组件并改写存储值
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CardInstance, DockSettings } from "../shared/types";
import { DesktopApp } from "../windows/DesktopApp";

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
  // 组件只用到图标地址解析：测试环境没有 tdicon 协议，直接回退内联 data URL
  resolveShortcutIconSrc: (item: { iconDataUrl?: string | null }) => item.iconDataUrl ?? undefined,
  isTauriRuntime: () => false,
  listenReminderActed: async () => () => {},
  listenRemindersUpdated: async () => () => {},
  listenReminderDue: async () => () => {},
  listenCardReveal: async () => () => {},
  listenDesktopShortcutsChanged: async () => () => {},
  DEFAULT_DESKTOP_NEW_TEMPLATES: [],
  listDesktopNewTemplates: async () => [],
  createDesktopItem: async () => null,
  openUserDesktopFolder: async () => undefined,
  renameLocalPath: async () => null,
  reminderDeleteBySource: async () => {},
  reminderQuery: async () => [],
  capsuleShow: async () => {},
  loadCards: ipcMocks.loadCards,
  saveCards: ipcMocks.saveCards,
  patchCard: async () => 0,
  listenCardPatched: async () => () => {},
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

const baseSettings: Partial<DockSettings> = {
  themeId: "light-frosted",
  dockEdge: "right",
  orbPosition: { xPct: 0.9, yPct: 0.8 },
  hotkeys: {
    toggleDrawer: "Alt+\\",
    newCard: "Ctrl+Alt+N",
    quickNote: "Ctrl+Alt+Q",
    globalSearch: "Ctrl+Alt+F",
  },
  enabledPlugins: ["plugin.orb"],
};

const cards: CardInstance[] = [
  {
    id: "starter-organizer",
    kind: "plugin",
    title: "桌面快捷整理",
    pluginTypeId: "desktop-organizer",
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.02, yPct: 0.02, width: 400, height: 600 },
    drawerOrder: 0,
  },
];

const orbPlugin = {
  manifest: {
    apiVersion: "1.0" as const,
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
    html: `
      <div class="demo-orb">
        <button data-orb="drag" class="ball"></button>
        <div data-orb="panel" hidden>
          <div data-orb="stage">
            <template data-orb-repeat="pages">
              <div data-orb="page-card"><span data-orb-value="page-name"></span></div>
            </template>
          </div>
        </div>
      </div>
    `,
    css: ".td-orb-skin-deckpane-orb-radial .ball { width: 56px; height: 56px; }",
    tokens: {},
  },
};

function setup(settings: Partial<DockSettings>) {
  ipcMocks.loadCards.mockResolvedValue(cards);
  ipcMocks.loadSettings.mockResolvedValue({ ...baseSettings, ...settings } as DockSettings);
  ipcMocks.listPlugins.mockResolvedValue([orbPlugin]);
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
  ipcMocks.listenHotkeyGlobalSearch.mockResolvedValue(() => {});
  ipcMocks.listenDrawerShown.mockResolvedValue(() => {});
  ipcMocks.listenLayoutHistoryUpdated.mockResolvedValue(() => {});
  ipcMocks.listenEvent.mockResolvedValue(() => {});
}

describe("桌面悬浮球插件皮肤", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  afterEach(cleanup);

  it("orbStyle 命中已装插件时渲染插件皮肤，并上报命中矩形", async () => {
    setup({ orbStyle: "deckpane.orb-radial", enabledPlugins: ["plugin.orb"] });
    render(<DesktopApp />);

    expect(await screen.findByTestId("orb-plugin-skin")).toBeInTheDocument();
    // 内置堆叠面板不应同时出现
    expect(screen.queryByTestId("floating-orb")).toBeNull();
    await waitFor(() => expect(ipcMocks.updateDesktopHitRects).toHaveBeenCalled());
  });

  it("orbStyle 指向未安装插件时回退内置并把存储值改写成内置 id", async () => {
    setup({ orbStyle: "deckpane.orb-radial-missing" });
    render(<DesktopApp />);

    expect(await screen.findByTestId("floating-orb")).toBeInTheDocument();
    expect(screen.queryByTestId("orb-plugin-skin")).toBeNull();
    await waitFor(() =>
      expect(ipcMocks.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ orbStyle: "builtin.orb-stack" }),
      ),
    );
  });

  it("插件已安装但被禁用时回退内置，且不覆写用户的选择", async () => {
    setup({ orbStyle: "deckpane.orb-radial", enabledPlugins: [] });
    render(<DesktopApp />);

    expect(await screen.findByTestId("floating-orb")).toBeInTheDocument();
    expect(screen.queryByTestId("orb-plugin-skin")).toBeNull();
    // 已安装（只是禁用）不应改写 orbStyle，否则重新启用后选择会丢
    expect(ipcMocks.saveSettings).not.toHaveBeenCalledWith(
      expect.objectContaining({ orbStyle: "builtin.orb-stack" }),
    );
  });
  it("旧值 stack 直接使用内置组件，不写入额外设置", async () => {
    setup({ orbStyle: "stack" });
    render(<DesktopApp />);

    expect(await screen.findByTestId("floating-orb")).toBeInTheDocument();
    // 会一次性改写为 builtin.orb-stack，之后不再重复
    await waitFor(() =>
      expect(ipcMocks.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ orbStyle: "builtin.orb-stack" }),
      ),
    );
    expect(ipcMocks.saveSettings).toHaveBeenCalledTimes(1);
  });
});
