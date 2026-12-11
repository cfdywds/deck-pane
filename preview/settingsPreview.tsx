// 设置窗的浏览器预览（仅开发自测，不参与生产构建）
//
// 目的：不启动 Tauri 也能在浅色/深色下看设置窗各分组，检查"主题切换后是否还看得清"。
// 做法同 marketPreview：给 IPC 打桩，组件与样式都是真的。

import { createRoot } from "react-dom/client";
import { StrictMode } from "react";
import "../src/index.css";
import { SettingsApp } from "../src/windows/SettingsApp";

const plugins = [
  {
    manifest: {
      apiVersion: "1.0",
      id: "builtin.themes",
      name: "官方主题包",
      version: "1.0.0",
      author: "Deck Pane",
      permissions: [],
      contributes: { themes: [], cardTypes: [] },
      minAppVersion: "1.0.0",
    },
    pluginDir: "D:/soft/Deck Pane/plugins/builtin.themes",
    source: "builtin",
    entryExists: true,
    enabled: true,
  },
  {
    manifest: {
      apiVersion: "1.0",
      id: "builtin.commands",
      name: "快捷命令台",
      version: "1.0.0",
      author: "Deck Pane",
      permissions: ["shell.launch"],
      contributes: { themes: [], cardTypes: [{ typeId: "quick-commands" }] },
      minAppVersion: "1.0.0",
    },
    pluginDir: "C:/Users/demo/AppData/Roaming/deck-pane/plugins/builtin.commands",
    source: "user",
    entryExists: true,
    enabled: true,
  },
  {
    manifest: {
      apiVersion: "1.0",
      id: "custom.atelier-themes",
      name: "质感美学主题集",
      version: "1.0.0",
      author: "Deck Pane",
      permissions: [],
      contributes: { themes: [{ id: "atelier" }], cardTypes: [] },
      minAppVersion: "1.0.0",
    },
    pluginDir: "D:/soft/Deck Pane/plugins/custom.atelier-themes",
    source: "builtin",
    entryExists: true,
    enabled: true,
  },
];

const settings = {
  themeId: "light-frosted",
  dockEdge: "right",
  hoverDebounceMs: 120,
  hideDelayMs: 300,
  fullscreenQuiet: true,
  layoutLocked: false,
  autostart: false,
  singleClickOpen: false,
  cardOpacity: 0.9,
  privacy: { autoLockMinutes: 5, lockOnBlur: false, helloEnabled: true },
  orbPosition: { xPct: 0.94, yPct: 0.85 },
  hotkeys: {
    toggleDrawer: "Alt+\\",
    newCard: "Ctrl+Alt+N",
    quickNote: "Ctrl+Alt+Q",
    globalSearch: "Ctrl+Alt+F",
  },
  reminders: {
    migratedAt: null,
    defaultDelivery: "auto",
    quietHours: null,
    capsuleEnabled: true,
    capsulePinned: false,
  },
  ignoredPluginVersions: {},
  enabledPlugins: ["builtin.themes", "builtin.commands", "custom.atelier-themes"],
  customDataDir: null,
};

// 允许 ?theme=soft-mica 直接以深色启动，便于对比截图
const themeOverride = new URLSearchParams(window.location.search).get("theme");
const activeSettings = themeOverride
  ? { ...settings, themeId: themeOverride }
  : settings;

const responses: Record<string, unknown> = {
  load_settings: activeSettings,
  list_plugins: plugins,
  load_cards: [],
  load_layout_history: [],
  get_backup_state: { autoBackupEnabled: true, lastBackupAt: null, backupCount: 2 },
  get_app_version: "1.0.0",
  app_version: "1.0.0",
  get_data_dir: "C:\\Users\\demo\\AppData\\Roaming\\deck-pane",
  get_cache_size: { bytes: 12_345_678, files: 42 },
  plugin_market_index: {
    schemaVersion: 1,
    format: 1,
    source: "network",
    fetchedAt: new Date().toISOString(),
    stale: false,
    index: { format: 1, generatedAt: new Date().toISOString(), tags: [], plugins: [] },
  },
  check_plugin_updates: [],
  plugin_market_detail: "",
  get_hotkey_state: { available: true, conflict: null },
  list_themes: [],
  get_privacy_state: { helloAvailable: true, vaultLocked: false },
  get_clipboard_stats: { entries: 12, images: 2, pinned: 1 },
  get_mail_accounts: [],
};

let callbackId = 1;
const callbacks = new Map<number, unknown>();

const internals = {
  transformCallback: (callback: unknown) => {
    const id = callbackId++;
    callbacks.set(id, callback);
    return id;
  },
  unregisterCallback: (id: number) => callbacks.delete(id),
  invoke: async (command: string) => {
    if (command.startsWith("plugin:event|")) return 1;
    if (command in responses) return responses[command];
    return null;
  },
};

const globals = window as unknown as Record<string, unknown>;
globals.__TAURI_INTERNALS__ = internals;
globals.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SettingsApp />
  </StrictMode>,
);
