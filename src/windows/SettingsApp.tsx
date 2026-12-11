// 设置与插件管理中心主组件：六大分类导航、四向边缘可视化选择、防冲突快捷键录制、主题与插件热重载及数据还原
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LayoutHistoryPanel } from "../components/LayoutHistoryPanel";
import { PluginMarketPanel } from "../components/PluginMarketPanel";
import { PluginInstalledList } from "../components/PluginInstalledList";
import { installNativeContextMenuGuard } from "../shared/nativeContextMenu";
import { exportBackupJson, openDataDir } from "../shared/ipc";
import { getAdjacentEdges } from "../shared/ipc";
import { listPlugins } from "../shared/ipc";
import { listenCardsUpdated } from "../shared/ipc";
import { listenEvent } from "../shared/ipc";
import { listenLayoutHistoryUpdated } from "../shared/ipc";
import { listenPluginsUpdated } from "../shared/ipc";
import { listenSettingsNavigateTab } from "../shared/ipc";
import { reminderCreateTest } from "../shared/ipc";
import { listenSettingsUpdated } from "../shared/ipc";
import { loadCards } from "../shared/ipc";
import { loadLayoutHistory } from "../shared/ipc";
import { loadSettings } from "../shared/ipc";
import { migrateLegacyPlugins, reloadPlugins } from "../shared/ipc";
import { uninstallPlugin } from "../shared/ipc";
import { checkPluginUpdates } from "../shared/ipc";
import { type PluginUpdateInfo } from "../shared/ipc";
import { restoreDesktopIconsIfDirty } from "../shared/ipc";
import { saveCards } from "../shared/ipc";
import { saveLayoutHistory } from "../shared/ipc";
import { saveSettings } from "../shared/ipc";
import { setDesktopIconsHidden } from "../shared/ipc";
import { toggleDrawer } from "../shared/ipc";
import type { LoadedPlugin } from "../shared/ipc";
import type { LoadedTheme } from "../shared/ipc";
import { applyThemeTokens } from "../shared/themeEngine";
import { privacySetOptions, privacySetTimeout } from "../shared/ipc";
import { clampCardOpacity } from "../shared/themeEngine";
import { DEFAULT_DOCK_SETTINGS } from "../shared/themeEngine";
import { resolveActiveTheme } from "../shared/themeEngine";
import { resolveAvailableThemes } from "../shared/themeEngine";
import { resolveThemeDefaultOpacity } from "../shared/themeEngine";
import {
  appendLayoutHistorySnapshot,
  restoreCardsFromLayoutSnapshot,
} from "../shared/layoutHistory";
import type { CardInstance } from "../shared/types";
import type { DockEdge } from "../shared/types";
import type { DockSettings } from "../shared/types";
import type { HotkeyConfig } from "../shared/types";
import type { LayoutHistoryEntry } from "../shared/types";

type SettingsTabId =
  | "general"
  | "edge"
  | "hotkeys"
  | "themes"
  | "plugins"
  | "data"
  | "reminders"
  | "privacy";

type HotkeyField = keyof HotkeyConfig;

interface SettingsAppProps {
  initialSettings?: DockSettings;
  initialPlugins?: LoadedPlugin[];
  adjacentEdges?: DockEdge[];
}

const NAV_TABS: Array<{ id: SettingsTabId; label: string }> = [
  { id: "general", label: "通用与双态" },
  { id: "reminders", label: "提醒" },
  { id: "edge", label: "边缘与热区" },
  { id: "hotkeys", label: "全局快捷键" },
  { id: "themes", label: "主题与外观" },
  { id: "plugins", label: "插件管理" },
  { id: "data", label: "数据与备份" },
    { id: "privacy", label: "隐私与安全" },
];

const EDGE_OPTIONS: Array<{ id: DockEdge; label: string }> = [
  { id: "top", label: "上" },
  { id: "bottom", label: "下" },
  { id: "left", label: "左" },
  { id: "right", label: "右" },
];

const HOTKEY_FIELDS: Array<{
  key: HotkeyField;
  label: string;
  desc: string;
}> = [
  { key: "toggleDrawer", label: "呼出 / 收起抽屉", desc: "默认 Alt+\\" },
  { key: "newCard", label: "新建卡片", desc: "默认 Ctrl+Alt+N" },
  { key: "quickNote", label: "随笔速记", desc: "默认 Ctrl+Alt+Q" },
  { key: "globalSearch", label: "全局搜索", desc: "默认 Ctrl+Alt+F" },
];

const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta"]);

/**
 * 将键盘事件主键标准化为后端 parse_hotkey 支持的按键名称
 */
function normalizeMainKey(key: string, code?: string): string | null {
  if (MODIFIER_KEYS.has(key)) {
    return null;
  }
  if (key === "\\" || code === "Backslash") {
    return "\\";
  }
  if (key === " " || code === "Space") {
    return "Space";
  }
  if (key.length === 1 && /^[a-z0-9]$/i.test(key)) {
    return key.toUpperCase();
  }
  if (code && /^Key([A-Z])$/.test(code)) {
    return code.slice(3);
  }
  if (code && /^Digit([0-9])$/.test(code)) {
    return code.slice(5);
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(key)) {
    return key.toUpperCase();
  }
  const aliasMap: Record<string, string> = {
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    Enter: "Enter",
    Tab: "Tab",
    Backspace: "Backspace",
    Delete: "Delete",
    Insert: "Insert",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown",
    Escape: "Esc",
    "/": "/",
    ";": ";",
    "=": "=",
    ",": ",",
    "-": "-",
    ".": ".",
    "`": "`",
    "[": "[",
    "]": "]",
    "'": "'",
  };
  return aliasMap[key] ?? null;
}

/**
 * 从 KeyboardEvent 提取标准快捷键字符串（如 Ctrl+Alt+N）
 */
function formatHotkeyFromEvent(e: React.KeyboardEvent): string | null {
  const mainKey = normalizeMainKey(e.key, e.code);
  if (!mainKey) {
    return null;
  }
  const modifiers: string[] = [];
  if (e.ctrlKey) {
    modifiers.push("Ctrl");
  }
  if (e.altKey) {
    modifiers.push("Alt");
  }
  if (e.shiftKey) {
    modifiers.push("Shift");
  }
  if (e.metaKey) {
    modifiers.push("Win");
  }
  if (modifiers.length === 0) {
    return null;
  }
  return [...modifiers, mainKey].join("+");
}

function isValidSettingsTab(value: string | null | undefined): value is SettingsTabId {
  return (
    value === "general" ||
    value === "edge" ||
    value === "hotkeys" ||
    value === "themes" ||
    value === "plugins" ||
    value === "data" ||
    value === "privacy" ||
    value === "reminders"
  );
}

function resolveInitialSettingsTab(): SettingsTabId {
  try {
    const param = new URLSearchParams(window.location.search).get("tab");
    if (isValidSettingsTab(param)) {
      return param;
    }
  } catch {
    // 忽略非浏览器参数读取异常
  }
  return "general";
}

/**
 * Deck Pane 设置与插件管理中心窗口
 */
export function SettingsApp({
  initialSettings,
  initialPlugins,
  adjacentEdges,
}: SettingsAppProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(() =>
    resolveInitialSettingsTab(),
  );
  const [settings, setSettings] = useState<DockSettings>(
    initialSettings ?? DEFAULT_DOCK_SETTINGS,
  );
  const [plugins, setPlugins] = useState<LoadedPlugin[]>(initialPlugins ?? []);
  const [cards, setCards] = useState<CardInstance[]>([]);
  const [layoutHistory, setLayoutHistory] = useState<LayoutHistoryEntry[]>([]);
  const [fetchedAdjacentEdges, setFetchedAdjacentEdges] = useState<DockEdge[]>(
    [],
  );
  const [recordingField, setRecordingField] = useState<HotkeyField | null>(
    null,
  );
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  const [dataDirDraft, setDataDirDraft] = useState(
    initialSettings?.customDataDir ?? "",
  );
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [reminderTestNotice, setReminderTestNotice] = useState<string | null>(null);
  const [reloadingPlugins, setReloadingPlugins] = useState(false);
  /** 插件管理页的子 Tab：已安装 / 发现 */
  const [pluginsSubTab, setPluginsSubTab] = useState<"installed" | "discover">(
    "installed",
  );
  /** 可更新的插件（只提醒，不自动装） */
  const [pluginUpdates, setPluginUpdates] = useState<PluginUpdateInfo[]>([]);
  /** 已装插件版本表：pluginId → version（供市场页判断"可更新"） */
  const installedVersionMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const plugin of plugins) {
      map[plugin.manifest.id] = plugin.manifest.version;
    }
    return map;
  }, [plugins]);

  const settingsRef = useRef<DockSettings>(settings);
  settingsRef.current = settings;
  const resolvedAdjacentEdges = adjacentEdges ?? fetchedAdjacentEdges;
  const sliderSaveTimerRef = useRef<number | null>(null);
  const pendingSliderSettingsRef = useRef<DockSettings | null>(null);
  const sliderSavePrevRef = useRef<DockSettings | null>(null);

  useEffect(() => {
    return () => {
      if (sliderSaveTimerRef.current !== null && pendingSliderSettingsRef.current) {
        window.clearTimeout(sliderSaveTimerRef.current);
        sliderSaveTimerRef.current = null;
        void saveSettings(pendingSliderSettingsRef.current);
        pendingSliderSettingsRef.current = null;
        sliderSavePrevRef.current = null;
      }
    };
  }, []);

  useEffect(() => installNativeContextMenuGuard(), []);

  useEffect(() => {
    let active = true;
    void (async () => {
      const [
        loadedSettings,
        loadedPlugins,
        loadedCards,
        loadedHistory,
        loadedAdjacent,
      ] = await Promise.all([
        loadSettings(),
        listPlugins(),
        loadCards(),
        typeof loadLayoutHistory === "function"
          ? loadLayoutHistory()
          : Promise.resolve<LayoutHistoryEntry[]>([]),
        adjacentEdges === undefined
          ? getAdjacentEdges()
          : Promise.resolve(adjacentEdges),
      ]);
      if (!active) {
        return;
      }
      if (!initialSettings) {
        settingsRef.current = loadedSettings;
        setSettings(loadedSettings);
        setDataDirDraft(loadedSettings.customDataDir ?? "");
      }
      if (!initialPlugins) {
        setPlugins(loadedPlugins);
      }
      setCards(loadedCards);
      if (Array.isArray(loadedHistory)) {
        setLayoutHistory(loadedHistory);
      }
      if (adjacentEdges === undefined) {
        setFetchedAdjacentEdges(loadedAdjacent);
      }
    })();

    const unlistenPromises = [
      listenCardsUpdated((nextCards) => {
        if (active) {
          setCards(nextCards);
        }
      }),
      ...(typeof listenLayoutHistoryUpdated === "function"
        ? [
            listenLayoutHistoryUpdated((nextHistory) => {
              if (active && Array.isArray(nextHistory)) {
                setLayoutHistory(nextHistory);
              }
            }),
          ]
        : []),
      listenSettingsUpdated((nextSettings) => {
        if (active) {
          settingsRef.current = nextSettings;
          setSettings(nextSettings);
          setDataDirDraft(nextSettings.customDataDir ?? "");
        }
      }),
      listenPluginsUpdated((nextPlugins) => {
        if (active) {
          setPlugins(nextPlugins);
        }
      }),
      ...(typeof listenSettingsNavigateTab === "function"
        ? [
            listenSettingsNavigateTab((tab) => {
              if (active && isValidSettingsTab(tab)) {
                setActiveTab(tab);
              }
            }),
          ]
        : []),
      listenEvent("ui:open-backup", () => {
        if (active) {
          setActiveTab("data");
        }
      }),
    ];

    return () => {
      active = false;
      void Promise.all(unlistenPromises).then((unsubs) => {
        unsubs.forEach((fn) => fn());
      });
    };
  }, [adjacentEdges, initialPlugins, initialSettings]);

  const availableThemes = useMemo<LoadedTheme[]>(() => {
    return resolveAvailableThemes(plugins, settings.enabledPlugins);
  }, [plugins, settings.enabledPlugins]);

  const activeTheme = useMemo<LoadedTheme>(() => {
    return resolveActiveTheme(availableThemes, settings.themeId);
  }, [availableThemes, settings.themeId]);

  useEffect(() => {
    applyThemeTokens(document, activeTheme.tokens, activeTheme.css, {
      alpha: settings.cardOpacity,
    });
  }, [activeTheme, settings.cardOpacity]);

  /** 忽略当前提示的所有更新：记下 插件 id → 版本，重新检查后同版本不再提示 */
  const handleIgnorePluginUpdates = useCallback(async () => {
    if (pluginUpdates.length === 0) return;
    const nextIgnored = { ...settings.ignoredPluginVersions };
    for (const item of pluginUpdates) {
      nextIgnored[item.pluginId] = item.latest;
    }
    setSettings({ ...settings, ignoredPluginVersions: nextIgnored });
    await saveSettings({ ...settings, ignoredPluginVersions: nextIgnored });
    const remaining = await checkPluginUpdates().catch(() => []);
    setPluginUpdates(remaining);
  }, [pluginUpdates, settings]);

  const updateAndSaveSettings = useCallback(
    async (next: DockSettings, notice?: string) => {
      if (sliderSaveTimerRef.current !== null) {
        window.clearTimeout(sliderSaveTimerRef.current);
        sliderSaveTimerRef.current = null;
      }
      pendingSliderSettingsRef.current = null;
      const prevSettings = sliderSavePrevRef.current ?? settingsRef.current;
      sliderSavePrevRef.current = null;
      settingsRef.current = next;
      setSettings(next);
      try {
        await saveSettings(next);
        if (notice) {
          setStatusNotice(notice);
        }
      } catch (err) {
        settingsRef.current = prevSettings;
        setSettings(prevSettings);
        setDataDirDraft(prevSettings.customDataDir ?? "");
        setStatusNotice(err instanceof Error ? err.message : "保存设置失败");
      }
    },
    [],
  );

  // 滑块连续拖动时即时更新本地预览，仅在停止拖动 160ms 后落盘并广播，避免高频磁盘 IO
  const scheduleSliderSettingsSave = useCallback((next: DockSettings) => {
    if (sliderSavePrevRef.current === null) {
      sliderSavePrevRef.current = settingsRef.current;
    }
    settingsRef.current = next;
    pendingSliderSettingsRef.current = next;
    setSettings(next);
    if (sliderSaveTimerRef.current !== null) {
      window.clearTimeout(sliderSaveTimerRef.current);
    }
    sliderSaveTimerRef.current = window.setTimeout(() => {
      sliderSaveTimerRef.current = null;
      const target = pendingSliderSettingsRef.current;
      const fallback = sliderSavePrevRef.current;
      pendingSliderSettingsRef.current = null;
      sliderSavePrevRef.current = null;
      if (!target) {
        return;
      }
      void saveSettings(target).catch((err) => {
        if (fallback) {
          settingsRef.current = fallback;
          setSettings(fallback);
          setDataDirDraft(fallback.customDataDir ?? "");
        }
        setStatusNotice(err instanceof Error ? err.message : "保存设置失败");
      });
    }, 160);
  }, []);

  const handleHotkeyKeyDown = (
    field: HotkeyField,
    e: React.KeyboardEvent<HTMLButtonElement>,
  ) => {
    if (recordingField !== field) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();

    if (
      e.key === "Escape" &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      !e.metaKey
    ) {
      setRecordingField(null);
      setHotkeyError(null);
      return;
    }

    if (MODIFIER_KEYS.has(e.key)) {
      return;
    }

    const formatted = formatHotkeyFromEvent(e);
    if (!formatted) {
      setHotkeyError("快捷键必须包含修饰键（Ctrl / Alt / Shift / Win）与有效主键");
      return;
    }

    const normalizedCandidate = formatted.toLowerCase();
    const conflictEntry = HOTKEY_FIELDS.find(
      (item) =>
        item.key !== field &&
        settings.hotkeys[item.key].trim().toLowerCase() === normalizedCandidate,
    );

    if (conflictEntry) {
      setHotkeyError(
        `快捷键冲突：${formatted} 已被「${conflictEntry.label}」占用`,
      );
      return;
    }

    setHotkeyError(null);
    setRecordingField(null);
    const next: DockSettings = {
      ...settings,
      hotkeys: {
        ...settings.hotkeys,
        [field]: formatted,
      },
    };
    void updateAndSaveSettings(next, `快捷键已更新为 ${formatted}`);
  };

  const handleTogglePlugin = (pluginId: string) => {
    const exists = settings.enabledPlugins.includes(pluginId);
    const nextEnabled = exists
      ? settings.enabledPlugins.filter((id) => id !== pluginId)
      : [...settings.enabledPlugins, pluginId];
    const next: DockSettings = {
      ...settings,
      enabledPlugins: nextEnabled,
    };
    void updateAndSaveSettings(
      next,
      exists ? `已禁用插件 ${pluginId}` : `已启用插件 ${pluginId}`,
    );
  };

  /** 只在"插件管理 → 已安装"页可见时检查一次更新（只提醒，不自动装） */
  useEffect(() => {
    if (activeTab !== "plugins" || pluginsSubTab !== "installed") return;
    let cancelled = false;
    void checkPluginUpdates()
      .then((list) => {
        if (!cancelled) setPluginUpdates(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeTab, pluginsSubTab, plugins]);

  const handleUninstallPlugin = async (pluginId: string, name: string) => {
    try {
      const outcome = await uninstallPlugin(pluginId);
      if (outcome.removed) {
        setStatusNotice(`已卸载插件：${name}（卡片与数据保留）`);
      } else if (outcome.kind === "bundled") {
        // 在程序安装目录里：可能是老版本随包分发残留，安装包升级不会删它
        setStatusNotice(
          `${name} 位于应用安装目录（${outcome.path ?? "plugins"}），随程序分发，无法卸载；` +
            `如需彻底移除，关掉应用后删除该目录再启动`,
        );
      } else {
        setStatusNotice(`${name} 是内置核心插件，无法卸载，只能禁用`);
      }
      const reloaded = await reloadPlugins();
      setPlugins(Array.isArray(reloaded) ? reloaded : plugins);
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : "卸载插件失败");
    }
  };

  const handleReloadPlugins = async () => {
    setReloadingPlugins(true);
    try {
      const reloaded = await reloadPlugins();
      const nextPlugins = Array.isArray(reloaded) ? reloaded : plugins;
      setPlugins(nextPlugins);
      setStatusNotice(`插件热重载完成，共加载 ${nextPlugins.length} 个插件`);
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : "热重载插件失败");
    } finally {
      setReloadingPlugins(false);
    }
  };
  const [migratingPlugins, setMigratingPlugins] = useState(false);
  const handleMigrateLegacyPlugins = async () => {
    setMigratingPlugins(true);
    try {
      const report = await migrateLegacyPlugins();
      const pruned = Array.isArray(report.pruned) ? report.pruned : [];
      const prunedNote =
        pruned.length > 0 ? `；顺带清理了 ${pruned.length} 个旧内置残留` : "";
      if (report.moved.length === 0 && report.skipped.length === 0) {
        setStatusNotice(
          prunedNote
            ? `没有需要迁移的旧插件${prunedNote}（已移到 plugin-backups，可手工恢复）`
            : "没有需要迁移的旧插件（已是最新目录结构）",
        );
      } else if (report.moved.length === 0) {
        setStatusNotice(
          `跳过 ${report.skipped.length} 个（目标目录已有同名插件）：${report.skipped.join("、")}`,
        );
      } else {
        const skippedNote =
          report.skipped.length > 0 ? `，跳过 ${report.skipped.join("、")}` : "";
        setStatusNotice(
          `已迁移 ${report.moved.length} 个插件到 ${report.targetDir}${skippedNote}${prunedNote}`,
        );
      }
      const reloaded = await reloadPlugins();
      setPlugins(Array.isArray(reloaded) ? reloaded : plugins);
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : "迁移旧插件失败");
    } finally {
      setMigratingPlugins(false);
    }
  };


  const handleRestoreDesktopIcons = async () => {
    try {
      await setDesktopIconsHidden(false);
      await restoreDesktopIconsIfDirty();
      setStatusNotice("已还原系统桌面图标显示状态");
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : "还原系统桌面图标失败");
    }
  };

  const handleExportBackup = async () => {
    try {
      const currentCards = await loadCards();
      const payload = JSON.stringify(
        {
          version: 1,
          exportedAt: new Date().toISOString(),
          settings,
          cards: currentCards,
        },
        null,
        2,
      );
      const savedPath = await exportBackupJson(payload);
      setStatusNotice(savedPath ? `配置备份已导出：${savedPath}` : "配置备份已导出");
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : "导出备份失败");
    }
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        settings?: DockSettings;
        cards?: CardInstance[];
      };
      if (Array.isArray(parsed.cards)) {
        await saveCards(parsed.cards);
      }
      if (parsed.settings && typeof parsed.settings === "object") {
        const merged: DockSettings = {
          ...DEFAULT_DOCK_SETTINGS,
          ...parsed.settings,
          hotkeys: {
            ...DEFAULT_DOCK_SETTINGS.hotkeys,
            ...(parsed.settings.hotkeys ?? {}),
          },
          orbPosition: {
            ...DEFAULT_DOCK_SETTINGS.orbPosition,
            ...(parsed.settings.orbPosition ?? {}),
          },
        };
        setDataDirDraft(merged.customDataDir ?? "");
        await updateAndSaveSettings(merged, "备份已导入并立即生效");
      } else {
        setStatusNotice("卡片备份已导入");
      }
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : "导入备份文件失败");
    } finally {
      e.target.value = "";
    }
  };

  return (
    <div
      data-window="settings"
      className="h-screen overflow-hidden bg-[var(--td-item-bg)] text-[var(--td-text-primary)] flex text-xs select-none"
    >
      <aside className="w-52 shrink-0 h-full overflow-y-auto border-r border-[var(--td-card-border)] bg-[var(--td-card-bg)] p-4 flex flex-col justify-between">
        <div className="space-y-4">
          <div className="px-2">
            <h1 className="text-sm font-bold tracking-tight text-[var(--td-text-primary)]">
              Deck Pane 工具坞
            </h1>
            <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">设置与插件中心</p>
          </div>

          <nav className="space-y-1">
            {NAV_TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`w-full text-left px-3 py-2 rounded-xl font-medium border transition duration-150 ${
                    active
                      ? "bg-[var(--td-accent)] border-[var(--td-accent)] text-[var(--td-on-accent)] shadow-[0_3px_10px_rgb(var(--td-accent-rgb)/0.35)]"
                      : "bg-gradient-to-r from-transparent via-transparent to-transparent border-[var(--td-card-border)] text-[var(--td-text-secondary)] shadow-none hover:text-[var(--td-text-primary)] hover:border-[var(--td-accent)] hover:shadow-none"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="px-2 pt-4 border-t border-[var(--td-card-border)] text-[10px] text-[var(--td-text-muted)]">
          Deck Pane 双模桌面引擎
        </div>
      </aside>

      <main className="flex-1 h-full min-h-0 p-6 overflow-y-auto space-y-5">
        {statusNotice && (
          <div className="rounded-xl px-3.5 py-2 bg-[var(--td-item-bg)] border border-[var(--td-card-border)] text-[var(--td-text-primary)] flex items-center justify-between">
            <span>{statusNotice}</span>
            <button
              type="button"
              onClick={() => setStatusNotice(null)}
              className="text-[var(--td-accent)] hover:text-[var(--td-accent)] px-1"
            >
              ×
            </button>
          </div>
        )}

        {activeTab === "general" && (
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4">
            <div>
              <h2 className="text-sm font-semibold">通用与双态控制</h2>
              <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                桌面态与边缘抽屉共享同一份卡片配置，互为双态入口
              </p>
            </div>

            <div className="divide-y divide-[var(--td-card-border)]">
              <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="font-medium">开机自启</div>
                  <div className="text-[11px] text-[var(--td-text-secondary)]">
                    登录 Windows 时自动启动 Deck Pane 常驻托盘
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.autostart}
                  onChange={(e) =>
                    void updateAndSaveSettings({
                      ...settings,
                      autostart: e.target.checked,
                    })
                  }
                  className="td-switch"
                />
              </label>

              <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="font-medium">锁定桌面卡片位置与尺寸</div>
                  <div className="text-[11px] text-[var(--td-text-secondary)]">
                    开启后禁止拖拽移动桌面卡片及右下角缩放手柄
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.layoutLocked}
                  onChange={(e) =>
                    void updateAndSaveSettings({
                      ...settings,
                      layoutLocked: e.target.checked,
                    })
                  }
                  className="td-switch"
                />
              </label>

              <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="font-medium">全屏静默免打扰</div>
                  <div className="text-[11px] text-[var(--td-text-secondary)]">
                    检测到全屏游戏、演示或视频播放时暂停边缘悬停呼出
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.fullscreenQuiet}
                  onChange={(e) =>
                    void updateAndSaveSettings({
                      ...settings,
                      fullscreenQuiet: e.target.checked,
                    })
                  }
                  className="td-switch"
                />
              </label>

              <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="font-medium">单击打开应用与文件</div>
                  <div className="text-[11px] text-[var(--td-text-secondary)]">
                    默认双击打开应用、文件与快捷方式；开启后单击条目即可直接打开
                  </div>
                </div>
                <input
                  type="checkbox"
                  data-testid="single-click-open-toggle"
                  checked={Boolean(settings.singleClickOpen)}
                  onChange={(e) =>
                    void updateAndSaveSettings({
                      ...settings,
                      singleClickOpen: e.target.checked,
                    })
                  }
                  className="td-switch"
                />
              </label>
            </div>

            <div className="pt-3 border-t border-[var(--td-card-border)] space-y-2.5">
              <div>
                <h3 className="text-xs font-semibold text-[var(--td-text-primary)]">
                  侧边滑出抽屉显示卡片
                </h3>
                <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                  桌面整理菜单卡默认仅驻留桌面，可按需开启或隐藏任意卡片在侧边抽屉中的显示
                </p>
              </div>
              {cards.filter((c) => !c.hidden).length === 0 ? (
                <div className="text-[11px] text-[var(--td-text-muted)] py-2">
                  暂无可配置卡片
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {cards
                    .filter((c) => !c.hidden)
                    .map((card) => {
                      const shownInDrawer = !(
                        card.hiddenInDrawer ??
                        card.pluginTypeId === "desktop-organizer"
                      );
                      return (
                        <label
                          key={card.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-[var(--td-card-border)] bg-[var(--td-item-bg)]/70 cursor-pointer"
                        >
                          <span className="truncate font-medium text-[var(--td-text-secondary)]">
                            {card.title}
                          </span>
                          <input
                            type="checkbox"
                            data-testid={`drawer-visible-toggle-${card.id}`}
                            checked={shownInDrawer}
                            onChange={(e) => {
                              const nextShown = e.target.checked;
                              const nextCards = cards.map((item) =>
                                item.id === card.id
                                  ? { ...item, hiddenInDrawer: !nextShown }
                                  : item,
                              );
                              setCards(nextCards);
                              void saveCards(nextCards);
                            }}
                            className="td-switch"
                          />
                        </label>
                      );
                    })}
                </div>
              )}
            </div>

            <div className="pt-2 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void toggleDrawer()}
                className="px-3.5 py-2 rounded-xl bg-[var(--td-accent)] text-[var(--td-on-accent)] font-medium hover:bg-[var(--td-accent)] transition"
              >
                立即切换抽屉显隐
              </button>
            </div>
          </section>
        )}

        {activeTab === "reminders" && (
          <>
            <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4">
              <div>
                <h2 className="text-sm font-semibold">提醒通道</h2>
                <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                  到点提醒走哪条路；卡片自己的设置优先级更高，这里是全局默认
                </p>
              </div>
              <div className="space-y-2">
                {[
                  {
                    value: "auto" as const,
                    label: "自动",
                    desc: "能用胶囊就走胶囊；全屏、勿扰或胶囊不可用时退回 Windows 通知中心",
                    recommended: true,
                  },
                  {
                    value: "capsule" as const,
                    label: "只走胶囊",
                    desc: "不弹系统通知；胶囊暂时不可用时记成未读，恢复后显示",
                    recommended: false,
                  },
                  {
                    value: "system" as const,
                    label: "只走系统通知",
                    desc: "完全不弹胶囊，所有提醒进通知中心",
                    recommended: false,
                  },
                ].map((option) => {
                  const active =
                    (settings.reminders?.defaultDelivery ?? "auto") === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      data-testid={`reminder-channel-${option.value}`}
                      onClick={() =>
                        void updateAndSaveSettings({
                          ...settings,
                          reminders: {
                            ...(settings.reminders ?? {}),
                            defaultDelivery: option.value,
                          },
                        })
                      }
                      className={`w-full text-left flex items-start gap-2.5 rounded-xl border px-3 py-2.5 ${
                        active
                          ? "border-[var(--td-accent)] bg-[var(--td-item-bg)]"
                          : "border-[var(--td-card-border)] hover:border-[var(--td-accent)]"
                      }`}
                    >
                      <span
                        className={`mt-0.5 h-3.5 w-3.5 shrink-0 rounded-full border ${
                          active ? "border-[4px] border-[var(--td-accent)]" : "border-[var(--td-text-muted)]"
                        }`}
                      />
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5 font-semibold">
                          {option.label}
                          {option.recommended && (
                            <span className="rounded-full bg-[var(--td-item-bg)] px-1.5 py-0.5 text-[9px] font-semibold text-[var(--td-accent)]">
                              推荐
                            </span>
                          )}
                        </span>
                        <span className="mt-0.5 block text-[11px] text-[var(--td-text-secondary)]">
                          {option.desc}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-3">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold">勿扰时段</h2>
                  <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                    时段内的提醒只进通知中心；结束后胶囊会带着未读角标回来
                  </p>
                </div>
                <input
                  type="checkbox"
                  className="td-switch"
                  data-testid="reminder-quiet-toggle"
                  checked={settings.reminders?.quietHours?.enabled ?? false}
                  onChange={(e) =>
                    void updateAndSaveSettings({
                      ...settings,
                      reminders: {
                        ...(settings.reminders ?? {}),
                        quietHours: {
                          enabled: e.target.checked,
                          start: settings.reminders?.quietHours?.start ?? "22:00",
                          end: settings.reminders?.quietHours?.end ?? "07:00",
                        },
                      },
                    })
                  }
                />
              </div>
              <div className="flex items-center justify-between gap-4 border-t border-[var(--td-card-border)] pt-3">
                <div>
                  <div className="font-medium">时段</div>
                  <div className="text-[11px] text-[var(--td-text-secondary)]">支持跨零点，例如 22:00 — 07:00</div>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="time"
                    className="rounded-lg border border-[var(--td-card-border)] px-2 py-1"
                    value={settings.reminders?.quietHours?.start ?? "22:00"}
                    onChange={(e) =>
                      void updateAndSaveSettings({
                        ...settings,
                        reminders: {
                          ...(settings.reminders ?? {}),
                          quietHours: {
                            enabled: settings.reminders?.quietHours?.enabled ?? false,
                            start: e.target.value,
                            end: settings.reminders?.quietHours?.end ?? "07:00",
                          },
                        },
                      })
                    }
                  />
                  <span className="text-[var(--td-text-muted)]">—</span>
                  <input
                    type="time"
                    className="rounded-lg border border-[var(--td-card-border)] px-2 py-1"
                    value={settings.reminders?.quietHours?.end ?? "07:00"}
                    onChange={(e) =>
                      void updateAndSaveSettings({
                        ...settings,
                        reminders: {
                          ...(settings.reminders ?? {}),
                          quietHours: {
                            enabled: settings.reminders?.quietHours?.enabled ?? false,
                            start: settings.reminders?.quietHours?.start ?? "22:00",
                            end: e.target.value,
                          },
                        },
                      })
                    }
                  />
                </div>
              </div>
            </section>

            <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-3">
              <div>
                <h2 className="text-sm font-semibold">新建提醒的默认值</h2>
                <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                  卡片里没有单独设置时用它；已有提醒不会被改写
                </p>
              </div>
              <div className="flex items-center justify-between gap-4 border-t border-[var(--td-card-border)] pt-3">
                <div>
                  <div className="font-medium">默认提前量</div>
                  <div className="text-[11px] text-[var(--td-text-secondary)]">在设定的时间点之前多少分钟提醒</div>
                </div>
                <select
                  className="rounded-lg border border-[var(--td-card-border)] px-2 py-1"
                  data-testid="reminder-lead"
                  value={String(settings.reminders?.defaultLeadMinutes ?? 0)}
                  onChange={(e) =>
                    void updateAndSaveSettings({
                      ...settings,
                      reminders: {
                        ...(settings.reminders ?? {}),
                        defaultLeadMinutes: Number(e.target.value),
                      },
                    })
                  }
                >
                  <option value="0">不提前</option>
                  <option value="5">提前 5 分钟</option>
                  <option value="10">提前 10 分钟</option>
                  <option value="30">提前 30 分钟</option>
                </select>
              </div>
            </section>

            <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-3">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold">胶囊</h2>
                  <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                    屏幕顶部居中的那条提醒，不抢焦点、不占任务栏
                  </p>
                </div>
                <input
                  type="checkbox"
                  className="td-switch"
                  data-testid="reminder-capsule-toggle"
                  checked={settings.reminders?.capsuleEnabled ?? true}
                  onChange={(e) =>
                    void updateAndSaveSettings({
                      ...settings,
                      reminders: {
                        ...(settings.reminders ?? {}),
                        capsuleEnabled: e.target.checked,
                      },
                    })
                  }
                />
              </div>
                <label className="mt-3 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium">胶囊常驻显示</div>
                    <div className="text-[11px] text-[var(--td-text-secondary)]">
                      开启后胶囊一直挂在屏幕顶部；没有待提醒时保持折叠态，显示「没有待提醒」
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="reminder-capsule-pinned"
                    checked={settings.reminders?.capsulePinned ?? false}
                    onChange={(event) =>
                      void updateAndSaveSettings({
                        ...settings,
                        reminders: {
                          ...(settings.reminders ?? {}),
                          capsulePinned: event.target.checked,
                        },
                      })
                    }
                    className="td-switch"
                  />
                </label>
              <div className="flex items-center justify-between gap-4 border-t border-[var(--td-card-border)] pt-3">
                <div>
                  <div className="font-medium">隐藏 5 分钟后自动回收</div>
                  <div className="text-[11px] text-[var(--td-text-secondary)]">
                    下次到点重新创建；常驻会一直占着屏幕顶部一条，所以不做成开关
                  </div>
                </div>
                <span className="rounded-full bg-[var(--td-item-bg)] px-2 py-0.5 text-[9px] font-semibold text-[var(--td-accent)]">
                  固定行为
                </span>
              </div>
            </section>

            <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-3">
              <div>
                <h2 className="text-sm font-semibold">验证一下</h2>
                <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                  生成一条 15 秒后的提醒，用来确认从数据到弹出的整条链路是通的
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  data-testid="reminder-send-test"
                  onClick={() => {
                    setReminderTestNotice("已发送，15 秒后到点");
                    void reminderCreateTest()
                      .then(() => setReminderTestNotice("已发送，15 秒后到点，留意屏幕顶部"))
                      .catch((err: unknown) =>
                        setReminderTestNotice(
                          err instanceof Error ? err.message : "发送测试提醒失败",
                        ),
                      );
                  }}
                  className="rounded-lg px-3 py-1.5 text-[11px] font-semibold text-[var(--td-on-accent)]"
                  style={{ background: "var(--td-accent)" }}
                >
                  发送测试提醒
                </button>
                <span className="text-[11px] text-[var(--td-text-secondary)]">
                  {reminderTestNotice ?? "测试提醒不会进入待办，也不会被统计"}
                </span>
              </div>
            </section>
          </>
        )}

        {activeTab === "edge" && (
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-5">
            <div>
              <h2 className="text-sm font-semibold">边缘触发条与热区灵敏度</h2>
              <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                仅在停靠边中段 30%~70% 挂载 4px 原生感应条，避开屏幕四角与相邻显示器跨屏边
              </p>
            </div>

            <div className="rounded-2xl bg-[var(--td-item-bg)] border border-[var(--td-card-border)] p-4 flex flex-col items-center gap-3">
              <div className="text-[11px] text-[var(--td-text-secondary)]">
                可视化四向边缘选择（当前停靠：{settings.dockEdge}）
              </div>
              <div className="grid grid-cols-3 grid-rows-3 gap-2 w-72 items-center justify-items-center">
                <div />
                {EDGE_OPTIONS.filter((e) => e.id === "top").map((edge) => (
                  <button
                    key={edge.id}
                    type="button"
                    onClick={() =>
                      void updateAndSaveSettings({
                        ...settings,
                        dockEdge: edge.id,
                      })
                    }
                    className={`w-full px-3 py-1.5 rounded-lg border font-medium transition ${
                      settings.dockEdge === edge.id
                        ? "bg-[var(--td-accent)] text-[var(--td-on-accent)] border-[var(--td-accent)]"
                        : "bg-[var(--td-card-bg)] border-[var(--td-card-border)] hover:border-[var(--td-accent)]"
                    }`}
                  >
                    {edge.label}
                    {resolvedAdjacentEdges.includes(edge.id) ? " (相邻屏冲突)" : ""}
                  </button>
                ))}
                <div />

                {EDGE_OPTIONS.filter((e) => e.id === "left").map((edge) => (
                  <button
                    key={edge.id}
                    type="button"
                    onClick={() =>
                      void updateAndSaveSettings({
                        ...settings,
                        dockEdge: edge.id,
                      })
                    }
                    className={`w-full px-3 py-2 rounded-lg border font-medium transition ${
                      settings.dockEdge === edge.id
                        ? "bg-[var(--td-accent)] text-[var(--td-on-accent)] border-[var(--td-accent)]"
                        : "bg-[var(--td-card-bg)] border-[var(--td-card-border)] hover:border-[var(--td-accent)]"
                    }`}
                  >
                    {edge.label}
                    {resolvedAdjacentEdges.includes(edge.id) ? " (相邻屏冲突)" : ""}
                  </button>
                ))}

                <div className="w-full h-16 rounded-xl border-2 border-dashed border-[var(--td-card-border)] bg-[var(--td-card-bg)] flex items-center justify-center text-[11px] text-[var(--td-text-muted)]">
                  主显示器屏幕
                </div>

                {EDGE_OPTIONS.filter((e) => e.id === "right").map((edge) => (
                  <button
                    key={edge.id}
                    type="button"
                    onClick={() =>
                      void updateAndSaveSettings({
                        ...settings,
                        dockEdge: edge.id,
                      })
                    }
                    className={`w-full px-3 py-2 rounded-lg border font-medium transition ${
                      settings.dockEdge === edge.id
                        ? "bg-[var(--td-accent)] text-[var(--td-on-accent)] border-[var(--td-accent)]"
                        : "bg-[var(--td-card-bg)] border-[var(--td-card-border)] hover:border-[var(--td-accent)]"
                    }`}
                  >
                    {edge.label}
                    {resolvedAdjacentEdges.includes(edge.id) ? " (相邻屏冲突)" : ""}
                  </button>
                ))}

                <div />
                {EDGE_OPTIONS.filter((e) => e.id === "bottom").map((edge) => (
                  <button
                    key={edge.id}
                    type="button"
                    onClick={() =>
                      void updateAndSaveSettings({
                        ...settings,
                        dockEdge: edge.id,
                      })
                    }
                    className={`w-full px-3 py-1.5 rounded-lg border font-medium transition ${
                      settings.dockEdge === edge.id
                        ? "bg-[var(--td-accent)] text-[var(--td-on-accent)] border-[var(--td-accent)]"
                        : "bg-[var(--td-card-bg)] border-[var(--td-card-border)] hover:border-[var(--td-accent)]"
                    }`}
                  >
                    {edge.label}
                    {resolvedAdjacentEdges.includes(edge.id) ? " (相邻屏冲突)" : ""}
                  </button>
                ))}
                <div />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <label className="block space-y-1.5">
                <span className="font-medium text-[var(--td-text-secondary)]">
                  边缘悬停防抖延迟（ms）
                </span>
                <input
                  type="number"
                  min={0}
                  max={2000}
                  step={10}
                  value={settings.hoverDebounceMs}
                  onChange={(e) => {
                    const value = Math.max(0, Number(e.target.value) || 0);
                    void updateAndSaveSettings({
                      ...settings,
                      hoverDebounceMs: value,
                    });
                  }}
                  className="w-full rounded-xl px-3 py-2 border border-[var(--td-card-border)] bg-[var(--td-item-bg)] font-mono"
                />
              </label>


              <label className="block space-y-1.5">
                <span className="font-medium text-[var(--td-text-secondary)]">
                  移出抽屉自动收起延迟（ms）
                </span>
                <input
                  type="number"
                  min={0}
                  max={5000}
                  step={50}
                  value={settings.hideDelayMs}
                  onChange={(e) => {
                    const value = Math.max(0, Number(e.target.value) || 0);
                    void updateAndSaveSettings({
                      ...settings,
                      hideDelayMs: value,
                    });
                  }}
                  className="w-full rounded-xl px-3 py-2 border border-[var(--td-card-border)] bg-[var(--td-item-bg)] font-mono"
                />
              </label>
            </div>
          </section>
        )}

        {activeTab === "hotkeys" && (
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold">全局快捷键录制</h2>
                <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                  点击对应按键框后按下组合键即可绑定，系统会自动检测跨动作冲突
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setHotkeyError(null);
                  setRecordingField(null);
                  void updateAndSaveSettings(
                    {
                      ...settings,
                      hotkeys: { ...DEFAULT_DOCK_SETTINGS.hotkeys },
                    },
                    "已恢复默认全局快捷键",
                  );
                }}
                className="px-3 py-1.5 rounded-xl border border-[var(--td-card-border)] hover:bg-[var(--td-item-bg)] text-[11px]"
              >
                恢复默认快捷键
              </button>
            </div>

            {hotkeyError && (
              <div className="rounded-xl px-3 py-2 bg-[var(--td-item-bg)] border border-[var(--td-danger)] text-[var(--td-danger)]">
                {hotkeyError}
              </div>
            )}

            <div className="space-y-2.5">
              {HOTKEY_FIELDS.map((field) => {
                const isRecording = recordingField === field.key;
                return (
                  <div
                    key={field.key}
                    className="flex items-center justify-between p-3 rounded-xl border border-[var(--td-card-border)] bg-[var(--td-item-bg)]/70"
                  >
                    <div>
                      <div className="font-medium">{field.label}</div>
                      <div className="text-[11px] text-[var(--td-text-secondary)]">
                        {field.desc}
                      </div>
                    </div>

                    <button
                      type="button"
                      data-testid={`hotkey-recorder-${field.key}`}
                      onClick={() => {
                        setHotkeyError(null);
                        setRecordingField(isRecording ? null : field.key);
                      }}
                      onKeyDown={(e) => handleHotkeyKeyDown(field.key, e)}
                      className={`min-w-40 px-3 py-1.5 rounded-xl font-mono text-center border transition ${
                        isRecording
                          ? "bg-[var(--td-accent)] text-[var(--td-on-accent)] border-[var(--td-accent)] ring-2 ring-[var(--td-accent)]"
                          : "bg-[var(--td-card-bg)] text-[var(--td-text-primary)] border-[var(--td-card-border)] hover:border-[var(--td-accent)]"
                      }`}
                    >
                      {isRecording
                        ? "请按下组合键（Esc 取消）"
                        : settings.hotkeys[field.key]}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {activeTab === "themes" && (
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4">
            <div>
              <h2 className="text-sm font-semibold">主题与外观</h2>
              <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                包含内置 3 套高颜磨砂/云母主题及已启用插件贡献的主题资产
              </p>
            </div>

            <div className="rounded-xl border border-[var(--td-card-border)] p-3 space-y-2">
              {(() => {
                const currentPct = Math.round(settings.cardOpacity * 100);
                const recommendedOpacity =
                  resolveThemeDefaultOpacity(activeTheme);
                const recommendedPct = Math.round(recommendedOpacity * 100);
                const isSolid = currentPct >= 100;
                const isRecommended = currentPct === recommendedPct;
                return (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[var(--td-text-secondary)]">
                        卡片透明度
                      </span>
                      <div className="flex items-center gap-2">
                        {!isRecommended && (
                          <button
                            type="button"
                            onClick={() => {
                              void updateAndSaveSettings({
                                ...settings,
                                cardOpacity: recommendedOpacity,
                              });
                            }}
                            className="text-[10px] text-[var(--td-accent)] hover:underline"
                          >
                            恢复主题默认 ({recommendedPct}%)
                          </button>
                        )}
                        <span className="text-[11px] font-mono text-[var(--td-text-secondary)]">
                          {currentPct}%
                          {isSolid
                            ? "（实心）"
                            : isRecommended
                              ? "（主题默认）"
                              : ""}
                        </span>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={30}
                      max={100}
                      step={1}
                      value={currentPct}
                      aria-label="卡片透明度"
                      onChange={(e) => {
                        scheduleSliderSettingsSave({
                          ...settings,
                          cardOpacity: clampCardOpacity(
                            Number(e.target.value) / 100,
                          ),
                        });
                      }}
                      className="w-full accent-[var(--td-accent)]"
                    />
                    <div className="flex items-center justify-between text-[10px] font-medium text-[var(--td-text-secondary)]">
                      <span>通透</span>
                      <span>实心</span>
                    </div>
                    <p className="text-[10px] text-[var(--td-text-secondary)]">
                      100% 为完全不透明（实心），切换主题时自动同步为该主题默认透明度；低于 55% 时自动加文字阴影保证可读。
                    </p>
                  </>
                );
              })()}
            </div>

            <div className="rounded-xl border border-[var(--td-card-border)] p-3 space-y-2.5">
              <div>
                <h3 className="text-xs font-medium text-[var(--td-text-primary)]">
                  桌面悬浮球样式
                </h3>
                <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                  切换悬浮控制球展开后的视觉与分页布局，支持悬停展开、滚轮切页与自由拖拽
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {[
                  {
                    id: "stack" as const,
                    title: "卡片堆叠面板",
                    desc: "左侧竖排快捷工具 + 右侧堆叠工作区与完整页表",
                  },
                  {
                    id: "radial-stack" as const,
                    title: "环形菜单 + 堆叠页卡",
                    desc: "五向环形悬浮按钮 + 景深迷你布局缩略图，全元素跟随主题",
                  },
                ].map((opt) => {
                  const active = (settings.orbStyle ?? "stack") === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`orb-style-${opt.id}`}
                      onClick={() =>
                        void updateAndSaveSettings(
                          {
                            ...settings,
                            orbStyle: opt.id,
                          },
                          `已切换悬浮球样式为「${opt.title}」`,
                        )
                      }
                      className={`text-left rounded-xl border p-3 transition cursor-pointer ${
                        active
                          ? "border-[var(--td-accent)] bg-[var(--td-item-bg)]"
                          : "border-[var(--td-card-border)] hover:border-[var(--td-accent)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[var(--td-text-primary)]">
                          {opt.title}
                        </span>
                        {active && (
                          <span className="px-1.5 py-0.5 rounded-full text-[9px] font-semibold bg-[var(--td-accent)] text-[var(--td-on-accent)]">
                            当前
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-[var(--td-text-secondary)] mt-1 leading-relaxed">
                        {opt.desc}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>


            <div className="grid grid-cols-2 gap-3">
              {availableThemes.map((theme) => {
                const selected = settings.themeId === theme.id;
                const themeDefaultPct = Math.round(
                  resolveThemeDefaultOpacity(theme) * 100,
                );
                return (
                  <button
                    key={theme.id}
                    type="button"
                    onClick={() =>
                      void updateAndSaveSettings(
                        {
                          ...settings,
                          themeId: theme.id,
                          cardOpacity: resolveThemeDefaultOpacity(theme),
                        },
                        `已切换主题：${theme.name}（默认 ${themeDefaultPct}%）`,
                      )
                    }
                    className={`text-left p-3.5 rounded-2xl border transition space-y-2 ${
                      selected
                        ? "border-[var(--td-accent)] ring-2 ring-[var(--td-card-border)] bg-[var(--td-item-bg)]"
                        : "border-[var(--td-card-border)] hover:border-[var(--td-accent)] bg-[var(--td-card-bg)]"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[var(--td-text-primary)]">
                        {theme.name}
                      </span>
                      {selected && (
                        <span className="px-2 py-0.5 rounded-full bg-[var(--td-accent)] text-[var(--td-on-accent)] text-[10px]">
                          当前使用
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span
                        className="w-5 h-5 rounded-md border border-[var(--td-card-border)]"
                        style={{
                          backgroundColor:
                            theme.tokens["--td-card-bg"] ?? "#ffffff",
                        }}
                      />
                      <span
                        className="w-5 h-5 rounded-md border border-[var(--td-card-border)]"
                        style={{
                          backgroundColor:
                            theme.tokens["--td-accent"] ?? "#2563eb",
                        }}
                      />
                      <span className="text-[10px] font-mono text-[var(--td-text-secondary)]">
                        {theme.id}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            <LayoutHistoryPanel
              history={layoutHistory}
              cards={cards}
              onRestoreSnapshot={(entry) => {
                const { nextCards, restoredCount, skippedDeletedCount } =
                  restoreCardsFromLayoutSnapshot(cards, entry);
                const backupRes = appendLayoutHistorySnapshot({
                  history: layoutHistory,
                  beforeCards: cards,
                  afterCards: nextCards,
                  reason: "before_restore",
                  viewport: entry.viewport,
                });
                setCards(nextCards);
                void saveCards(nextCards);
                if (backupRes.history !== layoutHistory) {
                  setLayoutHistory(backupRes.history);
                  if (typeof saveLayoutHistory === "function") {
                    void saveLayoutHistory(backupRes.history);
                  }
                }
                setStatusNotice(
                  skippedDeletedCount > 0
                    ? `已恢复 ${restoredCount} 张卡片的布局（已跳过 ${skippedDeletedCount} 张已删除卡片）`
                    : `已恢复 ${restoredCount} 张卡片布局（卡片内数据未变动）`,
                );
              }}
              onSaveManualSnapshot={() => {
                const vp = {
                  width: Math.max(window.screen?.availWidth ?? 1920, 960),
                  height: Math.max(window.screen?.availHeight ?? 1080, 640),
                };
                const res = appendLayoutHistorySnapshot({
                  history: layoutHistory,
                  beforeCards: cards,
                  afterCards: cards,
                  reason: "manual_save",
                  viewport: vp,
                });
                setLayoutHistory(res.history);
                if (typeof saveLayoutHistory === "function") {
                  void saveLayoutHistory(res.history);
                }
                setStatusNotice("已保存当前桌面布局快照");
              }}
              onDeleteSnapshot={(id) => {
                const next = layoutHistory.filter((item) => item.id !== id);
                setLayoutHistory(next);
                if (typeof saveLayoutHistory === "function") {
                  void saveLayoutHistory(next);
                }
              }}
              onTogglePinSnapshot={(id) => {
                const next = layoutHistory.map((item) =>
                  item.id === id ? { ...item, pinned: !item.pinned } : item,
                );
                setLayoutHistory(next);
                if (typeof saveLayoutHistory === "function") {
                  void saveLayoutHistory(next);
                }
              }}
              onClearUnpinned={() => {
                const next = layoutHistory.filter((item) => item.pinned);
                setLayoutHistory(next);
                if (typeof saveLayoutHistory === "function") {
                  void saveLayoutHistory(next);
                }
                setStatusNotice("已清空未收藏的布局记录");
              }}
            />
          </section>
        )}

        {activeTab === "plugins" && (
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold">
                  已安装插件与主题 ({plugins.length})
                </h2>
                <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                  插件运行在 sandbox 隔离环境中，仅可访问已声明并启用的能力权限
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="plugins-migrate-legacy"
                  disabled={migratingPlugins}
                  onClick={() => void handleMigrateLegacyPlugins()}
                  title="把旧版本装到数据目录的插件搬到程序目录，三种安装方式从此只有一个位置"
                  className="px-3 py-1.5 rounded-xl border text-[11px] disabled:opacity-60"
                  style={{
                    borderColor: "var(--td-card-border)",
                    color: "var(--td-text-secondary)",
                  }}
                >
                  {migratingPlugins ? "迁移中..." : "迁移旧插件"}
                </button>
                <button
                  type="button"
                  disabled={reloadingPlugins}
                  onClick={() => void handleReloadPlugins()}
                  className="px-3.5 py-1.5 rounded-xl bg-[var(--td-accent)] text-[var(--td-on-accent)] font-medium hover:bg-[var(--td-accent)] disabled:opacity-60"
                >
                  {reloadingPlugins ? "重载中..." : "热重载插件"}
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: "installed", label: `已安装 (${plugins.length})` },
                  { id: "discover", label: "发现" },
                ] as const
              ).map((tab) => {
                const active = pluginsSubTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`plugins-subtab-${tab.id}`}
                    onClick={() => setPluginsSubTab(tab.id)}
                    className="px-3 py-1 rounded-full text-[11px] border transition-colors"
                    style={{
                      borderColor: active
                        ? "var(--td-accent)"
                        : "var(--td-card-border)",
                      color: active
                        ? "var(--td-accent)"
                        : "var(--td-text-muted)",
                      fontWeight: active ? 600 : 400,
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {pluginsSubTab === "installed" && pluginUpdates.length > 0 && (
              <div
                data-testid="plugin-updates-banner"
                className="rounded-xl border px-3 py-2 text-[12px] flex items-center justify-between gap-3"
                style={{
                  borderColor: "var(--td-accent)",
                  background: "rgba(var(--td-card-rgb) / 0.55)",
                  color: "var(--td-text-primary)",
                }}
              >
                <span>
                  有 {pluginUpdates.length} 个更新可用：
                  {pluginUpdates
                    .map((item) => `${item.name} ${item.current}→${item.latest}`)
                    .join("、")}
                  （不会自动安装）
                </span>
                <span className="shrink-0 flex items-center gap-3">
                  <button
                    type="button"
                    data-testid="plugin-updates-ignore"
                    onClick={handleIgnorePluginUpdates}
                    className="underline text-[11px]"
                    style={{ color: "var(--td-text-muted)" }}
                  >
                    忽略这些版本
                  </button>
                  <button
                    type="button"
                    onClick={() => setPluginsSubTab("discover")}
                    className="underline text-[11px]"
                    style={{ color: "var(--td-accent)" }}
                  >
                    去更新
                  </button>
                </span>
              </div>
            )}

            {pluginsSubTab === "discover" ? (
              <PluginMarketPanel
                installedIds={plugins.map((plugin) => plugin.manifest.id)}
                installedVersions={installedVersionMap}
                onPluginsChanged={handleReloadPlugins}
              />
            ) : (
              <PluginInstalledList
                plugins={plugins}
                enabledPlugins={settings.enabledPlugins}
                onToggle={handleTogglePlugin}
                onUninstall={(pluginId, name) =>
                  void handleUninstallPlugin(pluginId, name)
                }
              />
            )}
          </section>
        )}

        {activeTab === "privacy" && (
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4">
            <div>
              <h2 className="text-sm font-semibold">隐私与安全</h2>
              <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                密钥保险箱与邮箱聚合在锁定时不挂载正文，解锁优先使用 Windows Hello
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-[var(--td-text-secondary)]">自动锁超时</div>
              <div className="flex flex-wrap gap-1.5">
                {[0, 1, 3, 5, 10, 15].map((minutes) => {
                  const active = settings.privacy.autoLockMinutes === minutes;
                  return (
                    <button
                      key={minutes}
                      type="button"
                      onClick={() => {
                        void updateAndSaveSettings({
                          ...settings,
                          privacy: { ...settings.privacy, autoLockMinutes: minutes },
                        });
                        void privacySetTimeout("vault", minutes);
                        void privacySetTimeout("mail", minutes);
                      }}
                      className={`px-2.5 py-1 rounded-lg text-[11px] border ${
                        active
                          ? "border-[var(--td-accent)] bg-[var(--td-item-bg)] text-[var(--td-accent)] font-medium"
                          : "border-[var(--td-card-border)] text-[var(--td-text-secondary)] hover:border-[var(--td-accent)]"
                      }`}
                    >
                      {minutes === 0 ? "不自动锁" : `${minutes} 分钟`}
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="flex items-center justify-between gap-3 rounded-xl border border-[var(--td-card-border)] px-3 py-2">
              <span className="min-w-0">
                <span className="block text-xs font-medium text-[var(--td-text-secondary)]">失焦即锁</span>
                <span className="block text-[10px] text-[var(--td-text-secondary)]">
                  切到其他窗口后立刻锁定，回来需要重新验证
                </span>
              </span>
              <input
                type="checkbox"
                checked={settings.privacy.lockOnBlur}
                onChange={(e) => {
                  const next = {
                    ...settings,
                    privacy: { ...settings.privacy, lockOnBlur: e.target.checked },
                  };
                  void updateAndSaveSettings(next);
                  void privacySetOptions(
                    e.target.checked,
                    settings.privacy.helloEnabled,
                  );
                }}
                className="w-4 h-4 shrink-0"
              />
            </label>

            <label className="flex items-center justify-between gap-3 rounded-xl border border-[var(--td-card-border)] px-3 py-2">
              <span className="min-w-0">
                <span className="block text-xs font-medium text-[var(--td-text-secondary)]">启用 Windows Hello</span>
                <span className="block text-[10px] text-[var(--td-text-secondary)]">
                  关闭后仅保留主密码解锁
                </span>
              </span>
              <input
                type="checkbox"
                checked={settings.privacy.helloEnabled}
                onChange={(e) => {
                  const next = {
                    ...settings,
                    privacy: { ...settings.privacy, helloEnabled: e.target.checked },
                  };
                  void updateAndSaveSettings(next);
                  void privacySetOptions(
                    settings.privacy.lockOnBlur,
                    e.target.checked,
                  );
                }}
                className="w-4 h-4 shrink-0"
              />
            </label>
          </section>
        )}

        {activeTab === "data" && (
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-5">
            <div>
              <h2 className="text-sm font-semibold">数据目录、备份与紧急还原</h2>
              <p className="text-[11px] text-[var(--td-text-secondary)] mt-0.5">
                支持便携式自定义数据根目录、JSON 备份导出导入以及系统桌面图标一键恢复
              </p>
            </div>

            <div className="space-y-2">
              <label className="block font-medium text-[var(--td-text-secondary)]">
                自定义数据目录（customDataDir）
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={dataDirDraft}
                  onChange={(e) => setDataDirDraft(e.target.value)}
                  placeholder="自定义数据根目录（留空使用程序同级 data/ 或 AppData）"
                  className="flex-1 rounded-xl px-3 py-2 border border-[var(--td-card-border)] bg-[var(--td-item-bg)] font-mono"
                />
                <button
                  type="button"
                  onClick={() =>
                    void updateAndSaveSettings(
                      {
                        ...settings,
                        customDataDir: dataDirDraft.trim() || undefined,
                      },
                      "数据目录配置已保存（重启应用后切换至新目录）",
                    )
                  }
                  className="px-4 py-2 rounded-xl bg-[var(--td-accent)] text-[var(--td-on-accent)] font-medium hover:bg-[var(--td-accent)] shrink-0"
                >
                  保存目录
                </button>
              </div>
            </div>

            <div className="pt-2 border-t border-[var(--td-card-border)] flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => void handleExportBackup()}
                className="px-3.5 py-2 rounded-xl border border-[var(--td-card-border)] bg-[var(--td-card-bg)] hover:bg-[var(--td-item-bg)] font-medium"
              >
                导出配置备份 JSON
              </button>

              <button
                type="button"
                onClick={() => {
                  void (async () => {
                    try {
                      const dir = await openDataDir();
                      setStatusNotice(dir ? `已打开数据目录：${dir}` : "已请求打开数据目录");
                    } catch (err) {
                      setStatusNotice(err instanceof Error ? err.message : "打开数据目录失败");
                    }
                  })();
                }}
                className="px-3.5 py-2 rounded-xl border border-[var(--td-card-border)] bg-[var(--td-card-bg)] hover:bg-[var(--td-item-bg)] font-medium"
              >
                打开数据目录
              </button>

              <label className="px-3.5 py-2 rounded-xl border border-[var(--td-card-border)] bg-[var(--td-card-bg)] hover:bg-[var(--td-item-bg)] font-medium cursor-pointer">
                导入配置备份 JSON
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleImportBackup(e)}
                  className="hidden"
                />
              </label>

              <button
                type="button"
                onClick={() => void handleRestoreDesktopIcons()}
                className="px-3.5 py-2 rounded-xl bg-[var(--td-warning)] text-[var(--td-on-accent)] font-medium hover:bg-[var(--td-warning)]"
              >
                一键还原系统桌面图标
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
