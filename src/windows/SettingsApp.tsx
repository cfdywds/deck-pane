// 设置与插件管理中心主组件：六大分类导航、四向边缘可视化选择、防冲突快捷键录制、主题与插件热重载及数据还原
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LayoutGrid, Mail, Minus, ShieldCheck, Square, X } from "lucide-react";
import { LayoutHistoryPanel } from "../components/LayoutHistoryPanel";
import { FontSettingsSection } from "../components/FontSettingsSection";
import { PluginMarketPanel } from "../components/PluginMarketPanel";
import { PluginInstalledList } from "../components/PluginInstalledList";
import { DeckTooltipHost } from "../components/DeckTooltipHost";
import { ModalPortal } from "../components/ModalPortal";
import { installNativeContextMenuGuard } from "../shared/nativeContextMenu";
import { exportBackupJson, isTauriRuntime, openDataDir } from "../shared/ipc";
import { getAdjacentEdges } from "../shared/ipc";
import { listPlugins } from "../shared/ipc";
import { listenCardsUpdated } from "../shared/ipc";
import { isCardShownInDrawer } from "../shared/layoutTokens";
import { listenEvent } from "../shared/ipc";
import { listenLayoutHistoryUpdated } from "../shared/ipc";
import { listenPluginsUpdated } from "../shared/ipc";
import { listenSettingsNavigateTab } from "../shared/ipc";
import {
  copyIngressToken,
  getIngressStatus,
  reminderCreateTest,
  rotateIngressToken,
} from "../shared/ipc";
import { listenSettingsUpdated } from "../shared/ipc";
import { loadCards } from "../shared/ipc";
import { loadLayoutHistory } from "../shared/ipc";
import { loadHotkeyFailures, loadSettings } from "../shared/ipc";
import { migrateLegacyPlugins, reloadPlugins } from "../shared/ipc";
import { uninstallPlugin } from "../shared/ipc";
import { checkAppUpdate, checkPluginUpdates, downloadAndInstallAppUpdate, getAppUpdateSnapshot, listenAppUpdateProgress, listenAppUpdateState, openExternalUrl } from "../shared/ipc";
import { type PluginUpdateInfo } from "../shared/ipc";
import { restoreDesktopIconsIfDirty } from "../shared/ipc";
import { saveCards } from "../shared/ipc";
import { saveLayoutHistory } from "../shared/ipc";
import { saveSettings } from "../shared/ipc";
import { listSystemFonts } from "../shared/ipc";
import { setDesktopIconsHidden } from "../shared/ipc";
import { toggleDrawer } from "../shared/ipc";
import { AUTO_ORB_SKIN_ID, BUILTIN_ORB_SKIN_ID, resolveOrbSkinId } from "../shared/orbSkin";
import type { LoadedPlugin } from "../shared/ipc";
import type { LoadedTheme } from "../shared/ipc";
import {
  applyThemeTokens,
  resolveEffectiveAmbientClock,
  resolveEffectiveDesktopChrome,
  resolveThemeAppearance,
} from "../shared/themeEngine";
import {
  privacySetProtection,
  privacyUnlockWithHello,
  privacyUnlockWithMasterPassword,
} from "../shared/ipc";
import { describeHelloError, isDomainLocked } from "../shared/usePrivacyLock";
import {
  getPrivacyProtection,
  listPrivateCardTypes,
  normalizePrivacyDomain,
  withPrivacyProtection,
  MAIL_DOMAIN,
  VAULT_DOMAIN,
} from "../shared/cardPrivacy";
import { setPrivacySnapshot, usePrivacySnapshot } from "../shared/privacyStore";
import { clampCardOpacity } from "../shared/themeEngine";
import { DEFAULT_DOCK_SETTINGS } from "../shared/themeEngine";
import { resolveActiveTheme } from "../shared/themeEngine";
import { resolveAvailableThemes } from "../shared/themeEngine";
import { resolveThemeDefaultOpacity } from "../shared/themeEngine";
import {
  appendLayoutHistorySnapshot,
  restoreCardsFromLayoutSnapshot,
} from "../shared/layoutHistory";
import type { AppUpdateProgress, AppUpdateSnapshot, CardInstance, IngressStatus } from "../shared/types";
import type { DockEdge } from "../shared/types";
import type { DockSettings } from "../shared/types";
import type { HotkeyConfig } from "../shared/types";
import type { LayoutHistoryEntry } from "../shared/types";

type SettingsTabId =
  | "general"
  | "edge"
  | "hotkeys"
  | "themes"
  | "layout"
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
  // 桌面布局从「主题与外观」底部提升为一级导航：不熟悉功能的用户也能一眼看到
  { id: "layout", label: "桌面布局" },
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
  { key: "toggleDrawer", label: "呼出 / 收起抽屉", desc: "默认 Shift+Space，居中置顶" },
  { key: "newCard", label: "新建卡片", desc: "默认 Ctrl+Alt+N" },
  { key: "quickNote", label: "随笔速记", desc: "默认 Ctrl+Alt+Q" },
  { key: "globalSearch", label: "全局搜索", desc: "默认 Ctrl+Alt+F" },
];

const TRIGGERS = [
  { id: "edge", label: "仅鼠标悬停", detail: "从停靠边滑出" },
  { id: "hotkey", label: "仅快捷键", detail: "在光标所在屏幕居中" },
  { id: "both", label: "同时启用", detail: "两种方式均可呼出" },
] as const;

// 旧备份中两个入口各有一个热键。与本地设置迁移保持一致，优先保留用户改过的抽屉键。
function importedHotkeys(source: DockSettings): HotkeyConfig {
  const { desktopLauncher, ...saved } = (source.hotkeys ?? {}) as Partial<HotkeyConfig> & {
    desktopLauncher?: string;
  };
  const keys = { ...DEFAULT_DOCK_SETTINGS.hotkeys, ...saved };
  if (!source.drawerTrigger && (!saved.toggleDrawer || saved.toggleDrawer === "Alt+\\")) {
    const candidate = desktopLauncher?.trim() || DEFAULT_DOCK_SETTINGS.hotkeys.toggleDrawer;
    const taken = [keys.quickNote, keys.newCard, keys.globalSearch].some(
      (key) => key.toLowerCase() === candidate.toLowerCase(),
    );
    keys.toggleDrawer = taken ? "Alt+\\" : candidate;
  }
  return keys;
}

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
    value === "layout" ||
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
  const [plugins, setPlugins] = useState<LoadedPlugin[]>(initialPlugins ?? []);  // 悬浮球样式选项：内置兜底 + 已装插件贡献的皮肤
  const orbStyleOptions = useMemo(() => {
    const builtin: { id: string; title: string; desc: string; pluginId?: string } = {
      id: BUILTIN_ORB_SKIN_ID,
      title: "卡片堆叠面板",
      desc: "左侧竖排快捷工具 + 右侧堆叠工作区与完整页表（内置兜底）",
    };
    const fromPlugins = plugins
      .filter((plugin) => Boolean(plugin.orb?.html?.trim()))
      .map((plugin) => ({
        id: plugin.orb!.id,
        title: plugin.orb!.name || plugin.manifest.name,
        desc: `来自插件 ${plugin.manifest.name}`,
        pluginId: plugin.manifest.id,
      }));
    return [builtin, ...fromPlugins];
  }, [plugins]);
  const pluginOrbIds = useMemo(
    () => orbStyleOptions.filter((opt) => opt.id !== BUILTIN_ORB_SKIN_ID).map((opt) => opt.id),
    [orbStyleOptions],
  );
  const [cards, setCards] = useState<CardInstance[]>([]);
  const [layoutHistory, setLayoutHistory] = useState<LayoutHistoryEntry[]>([]);
  const [fetchedAdjacentEdges, setFetchedAdjacentEdges] = useState<DockEdge[]>(
    [],
  );
  const [recordingField, setRecordingField] = useState<HotkeyField | null>(
    null,
  );
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  const [registrationErrors, setRegistrationErrors] = useState<string[]>([]);
  useEffect(() => {
    if (activeTab !== "hotkeys" && activeTab !== "edge") return;
    let active = true;
    void loadHotkeyFailures().then(
      (errors) => { if (active) setRegistrationErrors(errors); },
      () => { if (active) setRegistrationErrors(["无法读取快捷键注册状态"]); },
    );
    return () => { active = false; };
  }, [activeTab, settings.hotkeys, settings.drawerTrigger]);
  useEffect(() => {
    setHotkeyError(null);
    setRecordingField(null);
  }, [activeTab]);
  const trigger = settings.drawerTrigger ?? "both";
  const keyBinding = (field: HotkeyField) =>
    settings.hotkeys[field] ?? DEFAULT_DOCK_SETTINGS.hotkeys[field] ?? "";
  const [dataDirDraft, setDataDirDraft] = useState(
    initialSettings?.customDataDir ?? "",
  );
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const privacySnapshot = usePrivacySnapshot();
  const [protectionDialog, setProtectionDialog] = useState<{
    domain: string;
    name: string;
    locked: boolean;
    stage: "confirm" | "password";
    busy: boolean;
    error: string | null;
    password: string;
  } | null>(null);
  const [reminderTestNotice, setReminderTestNotice] = useState<string | null>(null);
  const [ingressStatus, setIngressStatus] = useState<IngressStatus | null>(null);
  const [ingressPortDraft, setIngressPortDraft] = useState("");
  const [ingressNotice, setIngressNotice] = useState<string | null>(null);
  const [reloadingPlugins, setReloadingPlugins] = useState(false);
  /** 插件管理页的子 Tab：已安装 / 发现 */
  const [pluginsSubTab, setPluginsSubTab] = useState<"installed" | "discover">(
    "installed",
  );
  /** 可更新的插件（只提醒，不自动装） */
  const [pluginUpdates, setPluginUpdates] = useState<PluginUpdateInfo[]>([]);
  /** 应用在线更新快照、实时下载进度与进行中状态 */
  const [appUpdateSnapshot, setAppUpdateSnapshot] =
    useState<AppUpdateSnapshot | null>(null);
  const [appUpdateProgress, setAppUpdateProgress] =
    useState<AppUpdateProgress | null>(null);
  const [checkingAppUpdate, setCheckingAppUpdate] = useState(false);
  const [installingAppUpdate, setInstallingAppUpdate] = useState(false);
  /** 本机已安装字体名：打开「字体与字号」区块时按需加载一次并缓存 */
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [systemFontsLoading, setSystemFontsLoading] = useState(false);
  const [systemFontsError, setSystemFontsError] = useState<string | null>(null);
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
        setIngressPortDraft(
          loadedSettings.ingressPort ? String(loadedSettings.ingressPort) : "",
        );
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
      if (typeof getAppUpdateSnapshot === "function") {
        void getAppUpdateSnapshot()
          .then((snap) => {
            if (active) {
              setAppUpdateSnapshot(snap);
            }
          })
          .catch(() => undefined);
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
      ...(typeof listenAppUpdateState === "function"
        ? [
            listenAppUpdateState((snap) => {
              if (!active) return;
              setAppUpdateSnapshot(snap);
              if (
                snap.status !== "downloading" &&
                snap.status !== "installing"
              ) {
                setInstallingAppUpdate(false);
                setAppUpdateProgress(null);
              }
            }),
          ]
        : []),
      ...(typeof listenAppUpdateProgress === "function"
        ? [
            listenAppUpdateProgress((prog) => {
              if (active) {
                setAppUpdateProgress(prog);
              }
            }),
          ]
        : []),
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
  const layoutThemeMeta = useMemo(
    () => ({
      id: activeTheme.id,
      name: activeTheme.name,
      layoutId: activeTheme.workspace?.layout?.layoutId,
    }),
    [activeTheme],
  );

  // 本机字体只在真正打开「主题与外观」页签时枚举一次：
  // 枚举要走 GDI，没必要在每个设置窗启动时都跑；结果留在本组件的 state 里，
  // 切走再切回来都不会重新枚举。
  const fontsRequestedRef = useRef(false);
  useEffect(() => {
    if (activeTab !== "themes" || fontsRequestedRef.current) {
      return;
    }
    fontsRequestedRef.current = true;
    setSystemFontsLoading(true);
    setSystemFontsError(null);
    void listSystemFonts()
      .then((fonts) => {
        setSystemFonts(Array.isArray(fonts) ? fonts : []);
      })
      .catch((err: unknown) => {
        setSystemFontsError(
          err instanceof Error ? err.message : "读取本机字体失败",
        );
      })
      .finally(() => {
        setSystemFontsLoading(false);
      });
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== "reminders" || typeof getIngressStatus !== "function") {
      return;
    }
    let active = true;
    void getIngressStatus()
      .then((status) => {
        if (active) setIngressStatus(status);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [activeTab, settings.ingressEnabled, settings.ingressPort]);

  useEffect(() => {
    applyThemeTokens(document, activeTheme.tokens, activeTheme.css, {
      alpha: settings.cardOpacity,
      fontFamily: settings.fontFamily,
      fontScale: settings.fontScale,
      appearance: resolveThemeAppearance(activeTheme),
    });
  }, [activeTheme, settings.cardOpacity, settings.fontFamily, settings.fontScale]);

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

  const showGeneralUpdateDot = useMemo(() => {
    if (
      !appUpdateSnapshot ||
      appUpdateSnapshot.status !== "available" ||
      !appUpdateSnapshot.latestVersion
    ) {
      return false;
    }
    return settings.ignoredAppVersion !== appUpdateSnapshot.latestVersion;
  }, [appUpdateSnapshot, settings.ignoredAppVersion]);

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

  const privateCards = useMemo(() => listPrivateCardTypes(plugins), [plugins]);
  const dialogDomain = protectionDialog
    ? normalizePrivacyDomain(protectionDialog.domain)
    : null;

  const isPrivacyProtected = useCallback(
    (domain: string) => getPrivacyProtection(settings.privacy.protection, domain),
    [settings.privacy.protection],
  );

  const savePrivacyProtection = useCallback(
    async (domain: string, enabled: boolean) => {
      await updateAndSaveSettings({
        ...settings,
        privacy: {
          ...settings.privacy,
          protection: withPrivacyProtection(
            settings.privacy.protection,
            domain,
            enabled,
          ),
        },
      });
    },
    [settings, updateAndSaveSettings],
  );

  const disablePrivacyProtection = useCallback(
    async (domain: string, name: string) => {
      try {
        const normalized = normalizePrivacyDomain(domain);
        const nextSnapshot = await privacySetProtection(normalized, false);
        if (nextSnapshot) setPrivacySnapshot(nextSnapshot);
        await savePrivacyProtection(normalized, false);
        setProtectionDialog(null);
        setStatusNotice(`已关闭「${name}」的隐私锁`);
      } catch (err) {
        setProtectionDialog((prev) =>
          prev
            ? {
                ...prev,
                busy: false,
                error: err instanceof Error ? err.message : "关闭隐私锁失败",
              }
            : prev,
        );
      }
    },
    [savePrivacyProtection],
  );

  const handleTogglePrivacyProtection = useCallback(
    (domain: string, name: string) => {
      const normalized = normalizePrivacyDomain(domain);
      if (!isPrivacyProtected(domain)) {
        void (async () => {
          try {
            const nextSnapshot = await privacySetProtection(normalized, true);
            if (nextSnapshot) setPrivacySnapshot(nextSnapshot);
            await savePrivacyProtection(normalized, true);
            setStatusNotice(`已开启「${name}」的隐私锁`);
          } catch (err) {
            setStatusNotice(err instanceof Error ? err.message : "开启隐私锁失败");
          }
        })();
        return;
      }
      setProtectionDialog({
        domain: normalized,
        name,
        locked: isDomainLocked(privacySnapshot, normalized),
        stage: "confirm",
        busy: false,
        error: null,
        password: "",
      });
    },
    [isPrivacyProtected, privacySnapshot, savePrivacyProtection],
  );

  const handleConfirmDisableProtection = useCallback(async () => {
    const dialog = protectionDialog;
    if (!dialog || dialog.busy) return;
    if (!dialog.locked) {
      setProtectionDialog({ ...dialog, busy: true, error: null });
      await disablePrivacyProtection(dialog.domain, dialog.name);
      return;
    }
    setProtectionDialog({ ...dialog, busy: true, error: null });
    try {
      const nextSnapshot = await privacyUnlockWithHello(dialog.domain);
      if (nextSnapshot) setPrivacySnapshot(nextSnapshot);
    } catch (err) {
      setProtectionDialog((prev) =>
        prev
          ? {
              ...prev,
              stage: "password",
              busy: false,
              error: describeHelloError(err),
              password: "",
            }
          : prev,
      );
      return;
    }
    await disablePrivacyProtection(dialog.domain, dialog.name);
  }, [disablePrivacyProtection, protectionDialog]);

  const handleConfirmDisableWithPassword = useCallback(async () => {
    const dialog = protectionDialog;
    if (!dialog || dialog.busy || !dialog.password.trim()) return;
    const password = dialog.password;
    setProtectionDialog({ ...dialog, busy: true, error: null, password: "" });
    try {
      const nextSnapshot = await privacyUnlockWithMasterPassword(
        dialog.domain,
        password,
      );
      if (nextSnapshot) setPrivacySnapshot(nextSnapshot);
    } catch (err) {
      setProtectionDialog((prev) =>
        prev
          ? { ...prev, busy: false, error: describeHelloError(err) }
          : prev,
      );
      return;
    }
    await disablePrivacyProtection(dialog.domain, dialog.name);
  }, [disablePrivacyProtection, protectionDialog]);

  const handleCheckAppUpdate = useCallback(async () => {
    if (checkingAppUpdate || installingAppUpdate) {
      return;
    }
    setCheckingAppUpdate(true);
    try {
      const snap = await checkAppUpdate(true);
      setAppUpdateSnapshot(snap);
    } catch (err) {
      setAppUpdateSnapshot((prev) => ({
        ...(prev ?? {
          currentVersion: "0.0.0",
          installMode: "portable",
          latestVersion: null,
          notes: null,
          pubDate: null,
          releaseUrl: "https://github.com/lylyuanliang/deck-pane/releases/latest",
          checkedAt: null,
        }),
        status: "error",
        error: err instanceof Error ? err.message : "检查更新失败",
      }));
    } finally {
      setCheckingAppUpdate(false);
    }
  }, [checkingAppUpdate, installingAppUpdate]);

  const handleDownloadAndInstallAppUpdate = useCallback(async () => {
    if (
      !appUpdateSnapshot ||
      appUpdateSnapshot.installMode !== "installed" ||
      installingAppUpdate
    ) {
      return;
    }
    setInstallingAppUpdate(true);
    setAppUpdateProgress({ downloaded: 0, total: null, percent: 0 });
    try {
      await downloadAndInstallAppUpdate();
    } catch (err) {
      setInstallingAppUpdate(false);
      setAppUpdateProgress(null);
      setAppUpdateSnapshot((prev) =>
        prev
          ? {
              ...prev,
              status: "error",
              error: err instanceof Error ? err.message : "下载或安装更新失败",
            }
          : prev,
      );
    }
  }, [appUpdateSnapshot, installingAppUpdate]);

  const handleSkipAppVersion = useCallback(async () => {
    const latest = appUpdateSnapshot?.latestVersion;
    if (!latest) {
      return;
    }
    await updateAndSaveSettings(
      {
        ...settingsRef.current,
        ignoredAppVersion: latest,
      },
      `已跳过 v${latest} 的红点提醒`,
    );
  }, [appUpdateSnapshot?.latestVersion, updateAndSaveSettings]);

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
        keyBinding(item.key).trim().toLowerCase() === normalizedCandidate,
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

  const hotkeyRecorder = (key: HotkeyField) => {
    const recording = recordingField === key;
    return (
      <button
        type="button"
        data-testid={`hotkey-recorder-${key}`}
        onClick={() => {
          setHotkeyError(null);
          setRecordingField(recording ? null : key);
        }}
        onKeyDown={(e) => handleHotkeyKeyDown(key, e)}
        className={`min-w-40 px-3 py-1.5 rounded-xl font-mono text-center border transition ${
          recording
            ? "bg-[var(--td-accent)] text-[var(--td-on-accent)] border-[var(--td-accent)] ring-2 ring-[var(--td-accent)]"
            : "bg-[var(--td-card-bg)] text-[var(--td-text-primary)] border-[var(--td-card-border)] hover:border-[var(--td-accent)]"
        }`}
      >
        {recording ? "请按下组合键（Esc 取消）" : keyBinding(key)}
      </button>
    );
  };

  const hotkeyNotices = (
    <>
      {registrationErrors.map((error) => (
        <div key={error} role="alert" className="text-xs text-[var(--td-danger)]">
          {HOTKEY_FIELDS.reduce((msg, field) => msg.replace(field.key + "(", field.label + "("), error)}
          。请尝试其他组合键。
        </div>
      ))}
      {hotkeyError && <div role="alert" className="text-[var(--td-danger)]">{hotkeyError}</div>}
    </>
  );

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
          hotkeys: importedHotkeys(parsed.settings),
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

  const activeTabMeta = NAV_TABS.find((t) => t.id === activeTab);

  const runWindowAction = (action: "minimize" | "toggleMaximize" | "close") => {
    if (!isTauriRuntime()) return;
    try {
      const win = getCurrentWindow();
      if (action === "minimize") void win.minimize().catch(() => {});
      else if (action === "toggleMaximize") void win.toggleMaximize().catch(() => {});
      else void win.close().catch(() => {});
    } catch {
      // 忽略测试或非桌面运行时窗口调用异常
    }
  };

  return (
    <div
      data-window="settings"
      className="h-screen overflow-hidden bg-[var(--td-item-bg)] text-[var(--td-text-primary)] flex flex-col text-xs select-none"
    >
      {/* 自定义无边框顶部标题栏：与设置页浅冰瓷/主题面板一体化，替代 Win32 原生白边标题栏 */}
      <header
        data-testid="settings-custom-titlebar"
        className="h-9 shrink-0 flex items-center justify-between px-3 border-b border-[var(--td-card-border)] bg-[var(--td-card-bg)]"
      >
        <div
          data-tauri-drag-region
          onMouseDown={(e) => {
            if (e.button === 0 && e.detail === 2) {
              runWindowAction("toggleMaximize");
            }
          }}
          className="flex-1 h-full flex items-center gap-2 min-w-0 cursor-default"
        >
          <span
            data-tauri-drag-region
            className="w-5 h-5 rounded-md bg-[var(--td-accent)] text-[var(--td-on-accent)] inline-flex items-center justify-center shrink-0 shadow-sm pointer-events-none"
          >
            <LayoutGrid size={12} />
          </span>
          <span
            data-tauri-drag-region
            className="text-[0.75rem] font-semibold text-[var(--td-text-primary)] truncate pointer-events-none"
          >
            Deck Pane 设置与插件中心
          </span>
          {activeTabMeta && (
            <span
              data-tauri-drag-region
              className="px-2 py-0.5 rounded-full bg-[var(--td-item-bg)] border border-[var(--td-card-border)] text-[0.625rem] text-[var(--td-text-secondary)] shrink-0 pointer-events-none"
            >
              {activeTabMeta.label}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            data-testid="settings-win-minimize"
            title="最小化"
            aria-label="最小化"
            onClick={() => runWindowAction("minimize")}
            className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[var(--td-text-secondary)] hover:bg-[rgb(var(--td-scrim-rgb)/0.08)] hover:text-[var(--td-text-primary)] transition-colors cursor-pointer"
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            data-testid="settings-win-maximize"
            title="最大化 / 还原"
            aria-label="最大化或还原"
            onClick={() => runWindowAction("toggleMaximize")}
            className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[var(--td-text-secondary)] hover:bg-[rgb(var(--td-scrim-rgb)/0.08)] hover:text-[var(--td-text-primary)] transition-colors cursor-pointer"
          >
            <Square size={11} />
          </button>
          <button
            type="button"
            data-testid="settings-win-close"
            title="关闭"
            aria-label="关闭窗口"
            onClick={() => runWindowAction("close")}
            className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[var(--td-text-secondary)] hover:bg-rose-500 hover:text-white transition-colors cursor-pointer"
          >
            <X size={13} />
          </button>
        </div>
      </header>

      <div className="flex-1 min-h-0 flex overflow-hidden">
      <aside className="w-52 shrink-0 h-full overflow-y-auto border-r border-[var(--td-card-border)] bg-[var(--td-card-bg)] p-4 flex flex-col justify-between">
        <div className="space-y-4">
          <div className="px-2">
            <h1 className="text-sm font-bold tracking-tight text-[var(--td-text-primary)]">
              Deck Pane 工具坞
            </h1>
            <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">设置与插件中心</p>
          </div>

          <nav className="space-y-1">
            {NAV_TABS.map((tab) => {
              const active = activeTab === tab.id;
              // 「桌面布局」带快照数角标：一眼能看出这里存了几份布局记录
              const badgeCount =
                tab.id === "layout" ? layoutHistory.length : 0;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`nav-tab-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex w-full items-center justify-between gap-2 text-left px-3 py-2 rounded-xl font-medium border transition duration-150 ${
                    active
                      ? "bg-[var(--td-accent)] border-[var(--td-accent)] text-[var(--td-on-accent)] shadow-[0_3px_10px_rgb(var(--td-accent-rgb)/0.35)]"
                      : "bg-gradient-to-r from-transparent via-transparent to-transparent border-[var(--td-card-border)] text-[var(--td-text-secondary)] shadow-none hover:text-[var(--td-text-primary)] hover:border-[var(--td-accent)] hover:shadow-none"
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.id === "general" && showGeneralUpdateDot && (
                    <span
                      data-testid="nav-general-update-dot"
                      aria-label="发现应用新版本"
                      className="shrink-0 inline-block h-2 w-2 rounded-full bg-rose-500 shadow-[0_0_0_2px_rgba(244,63,94,0.22)]"
                    />
                  )}
                  {badgeCount > 0 && (
                    <span
                      data-testid="nav-layout-badge"
                      className={`shrink-0 rounded-full px-1.5 py-[1px] text-[0.5625rem] font-semibold ${
                        active
                          ? "bg-[var(--td-on-accent)] text-[var(--td-accent)]"
                          : "bg-[var(--td-item-bg)] text-[var(--td-text-secondary)]"
                      }`}
                    >
                      {badgeCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="px-2 pt-4 border-t border-[var(--td-card-border)] text-[0.625rem] text-[var(--td-text-muted)]">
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
          <>
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4">
            <div>
              <h2 className="text-sm font-semibold">通用与双态控制</h2>
              <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                桌面态与边缘抽屉共享同一份卡片配置，互为双态入口
              </p>
            </div>

            <div className="divide-y divide-[var(--td-card-border)]">
              <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="font-medium">开机自启</div>
                  <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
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
                  <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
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
                  <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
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
                  <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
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
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                  桌面快捷整理默认仅驻留桌面。这里的卡片选择同时适用于边缘和快捷键呼出的抽屉。
                </p>
              </div>
              {cards.filter((c) => !c.hidden).length === 0 ? (
                <div className="text-[0.6875rem] text-[var(--td-text-muted)] py-2">
                  暂无可配置卡片
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {cards
                    .filter((c) => !c.hidden)
                    .map((card) => {
                      const shownInDrawer = isCardShownInDrawer(card);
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
                                  ? {
                                      ...item,
                                      hiddenInDrawer: !nextShown,
                                      pinnedInDrawer: nextShown,
                                    }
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

          <section
            data-testid="app-updater-section"
            className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">版本与在线更新</h2>
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                  仅从 GitHub Releases 拉取正式版本与签名校验包，支持低频静默检查与开关控制
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="rounded-full px-2.5 py-0.5 text-[0.6875rem] font-medium bg-[var(--td-item-bg)] text-[var(--td-text-primary)] border border-[var(--td-card-border)]">
                  当前 v{appUpdateSnapshot?.currentVersion ?? "..."}
                </span>
                <span
                  data-testid="app-install-mode-badge"
                  className="rounded-full px-2.5 py-0.5 text-[0.6875rem] font-medium bg-[var(--td-item-bg)] text-[var(--td-text-secondary)] border border-[var(--td-card-border)]"
                >
                  {appUpdateSnapshot?.installMode === "installed"
                    ? "NSIS 安装版"
                    : "绿色便携版"}
                </span>
              </div>
            </div>

            <div className="divide-y divide-[var(--td-card-border)]">
              <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="font-medium">启动后静默检查新版本</div>
                  <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
                    启动约 10 秒后低频检查一次（24 小时冷却，发现新版仅在侧栏展示小红点，不弹窗打扰）
                  </div>
                </div>
                <input
                  type="checkbox"
                  data-testid="auto-check-updates-toggle"
                  checked={settings.autoCheckUpdates ?? true}
                  onChange={(e) =>
                    void updateAndSaveSettings({
                      ...settings,
                      autoCheckUpdates: e.target.checked,
                    })
                  }
                  className="td-switch"
                />
              </label>

              <div className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
                  {appUpdateSnapshot?.checkedAt
                    ? `上次检查：${new Date(appUpdateSnapshot.checkedAt * 1000).toLocaleString("zh-CN", {
                        month: "2-digit",
                        day: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}`
                    : "尚未执行版本检查"}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="check-app-update-btn"
                    disabled={
                      checkingAppUpdate ||
                      installingAppUpdate ||
                      appUpdateSnapshot?.status === "downloading" ||
                      appUpdateSnapshot?.status === "installing"
                    }
                    onClick={() => void handleCheckAppUpdate()}
                    className="px-3.5 py-1.5 rounded-xl border border-[var(--td-card-border)] bg-[var(--td-item-bg)] font-medium hover:border-[var(--td-accent)] disabled:opacity-50 transition"
                  >
                    {checkingAppUpdate ? "正在检查..." : "检查更新"}
                  </button>
                </div>
              </div>
            </div>

            {appUpdateSnapshot?.status === "up_to_date" && (
              <div
                data-testid="app-update-uptodate"
                className="rounded-xl px-3.5 py-2.5 text-[0.75rem] border border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              >
                当前已是最新版本。
              </div>
            )}

            {(appUpdateSnapshot?.status === "available" ||
              appUpdateSnapshot?.status === "downloading" ||
              appUpdateSnapshot?.status === "installing") &&
              appUpdateSnapshot.latestVersion && (
                <div
                  data-testid="app-update-available-box"
                  className="rounded-xl p-4 border border-[var(--td-accent)]/30 bg-[var(--td-item-bg)]/80 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-[0.8125rem] text-[var(--td-text-primary)]">
                      发现新版本 v{appUpdateSnapshot.latestVersion}
                    </div>
                    {settings.ignoredAppVersion === appUpdateSnapshot.latestVersion && (
                      <span className="rounded-full px-2 py-0.5 text-[0.625rem] bg-[var(--td-card-bg)] text-[var(--td-text-muted)] border border-[var(--td-card-border)]">
                        已忽略红点提醒
                      </span>
                    )}
                  </div>

                  {appUpdateSnapshot.notes && (
                    <pre className="whitespace-pre-wrap font-sans text-[0.75rem] leading-relaxed text-[var(--td-text-secondary)] max-h-40 overflow-y-auto rounded-lg bg-[var(--td-card-bg)]/80 p-3 border border-[var(--td-card-border)]">
                      {appUpdateSnapshot.notes}
                    </pre>
                  )}

                  {appUpdateSnapshot.installMode === "installed" ? (
                    appUpdateSnapshot.status === "downloading" ||
                    appUpdateSnapshot.status === "installing" ||
                    installingAppUpdate ? (
                      <div
                        data-testid="app-update-progress-bar"
                        className="space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-[0.6875rem] text-[var(--td-text-secondary)]">
                          <span>
                            {appUpdateSnapshot.status === "installing"
                              ? "签名校验通过，正在启动安装程序并退出应用..."
                              : "正在下载签名安装包..."}
                          </span>
                          <span>
                            {appUpdateProgress?.percent !== null &&
                            appUpdateProgress?.percent !== undefined
                              ? `${appUpdateProgress.percent}%`
                              : "下载中"}
                          </span>
                        </div>
                        <div className="h-2 w-full rounded-full overflow-hidden bg-[var(--td-card-border)]">
                          <div
                            className="h-full bg-[var(--td-accent)] transition-all duration-150"
                            style={{
                              width: `${appUpdateProgress?.percent ?? 15}%`,
                            }}
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          data-testid="install-app-update-btn"
                          onClick={() => void handleDownloadAndInstallAppUpdate()}
                          className="px-3.5 py-1.5 rounded-xl bg-[var(--td-accent)] text-[var(--td-on-accent)] font-medium hover:opacity-90 transition"
                        >
                          立即更新并重启
                        </button>
                        <button
                          type="button"
                          data-testid="skip-app-update-btn"
                          onClick={() => void handleSkipAppVersion()}
                          className="px-3 py-1.5 rounded-xl border border-[var(--td-card-border)] bg-[var(--td-card-bg)] text-[var(--td-text-secondary)] hover:border-[var(--td-accent)] transition"
                        >
                          跳过此版本
                        </button>
                        <button
                          type="button"
                          data-testid="open-app-release-url-btn"
                          onClick={() => void openExternalUrl(appUpdateSnapshot.releaseUrl)}
                          className="px-3 py-1.5 rounded-xl text-[var(--td-text-secondary)] hover:text-[var(--td-text-primary)] underline-offset-2 hover:underline"
                        >
                          查看 Release
                        </button>
                      </div>
                    )
                  ) : (
                    <div className="space-y-2.5">
                      <div
                        data-testid="portable-update-disabled-notice"
                        className="rounded-lg px-3 py-2 text-[0.75rem] border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                      >
                        当前为绿色便携版，不支持原地在线更新，请前往 GitHub Releases 下载最新压缩包覆盖升级。
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          data-testid="open-app-release-url-btn"
                          onClick={() => void openExternalUrl(appUpdateSnapshot.releaseUrl)}
                          className="px-3.5 py-1.5 rounded-xl bg-[var(--td-accent)] text-[var(--td-on-accent)] font-medium hover:opacity-90 transition"
                        >
                          前往下载页
                        </button>
                        <button
                          type="button"
                          data-testid="skip-app-update-btn"
                          onClick={() => void handleSkipAppVersion()}
                          className="px-3 py-1.5 rounded-xl border border-[var(--td-card-border)] bg-[var(--td-card-bg)] text-[var(--td-text-secondary)] hover:border-[var(--td-accent)] transition"
                        >
                          跳过此版本
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

            {appUpdateSnapshot?.status === "error" && appUpdateSnapshot.error && (
              <div
                data-testid="app-update-error"
                className="rounded-xl px-3.5 py-2.5 text-[0.75rem] border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
              >
                {appUpdateSnapshot.error}
              </div>
            )}
          </section>
          </>
        )}

        {activeTab === "reminders" && (
          <>
            <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4">
              <div>
                <h2 className="text-sm font-semibold">提醒通道</h2>
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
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
                            <span className="rounded-full bg-[var(--td-item-bg)] px-1.5 py-0.5 text-[0.5625rem] font-semibold text-[var(--td-accent)]">
                              推荐
                            </span>
                          )}
                        </span>
                        <span className="mt-0.5 block text-[0.6875rem] text-[var(--td-text-secondary)]">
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
                  <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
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
                  <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">支持跨零点，例如 22:00 — 07:00</div>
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
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                  卡片里没有单独设置时用它；已有提醒不会被改写
                </p>
              </div>
              <div className="flex items-center justify-between gap-4 border-t border-[var(--td-card-border)] pt-3">
                <div>
                  <div className="font-medium">默认提前量</div>
                  <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">在设定的时间点之前多少分钟提醒</div>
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
                  <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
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
                    <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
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
                  <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
                    下次到点重新创建；常驻会一直占着屏幕顶部一条，所以不做成开关
                  </div>
                </div>
                <span className="rounded-full bg-[var(--td-item-bg)] px-2 py-0.5 text-[0.5625rem] font-semibold text-[var(--td-accent)]">
                  固定行为
                </span>
              </div>
            </section>

            <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-3">
              <div>
                <h2 className="text-sm font-semibold">验证一下</h2>
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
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
                  className="rounded-lg px-3 py-1.5 text-[0.6875rem] font-semibold text-[var(--td-on-accent)]"
                  style={{ background: "var(--td-accent)" }}
                >
                  发送测试提醒
                </button>
                <span className="text-[0.6875rem] text-[var(--td-text-secondary)]">
                  {reminderTestNotice ?? "测试提醒不会进入待办，也不会被统计"}
                </span>
              </div>
            </section>

            <section
              data-testid="ingress-gateway-section"
              className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold">外部应用与 Agent 事件网关</h2>
                  <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                    仅监听本机回环地址 127.0.0.1，允许第三方脚本或 Agent 投递标准 Topic 事件到统一总线
                  </p>
                </div>
                <span
                  data-testid="ingress-runtime-badge"
                  className="rounded-full px-2.5 py-0.5 text-[0.6875rem] font-medium border border-[var(--td-card-border)] bg-[var(--td-item-bg)]"
                >
                  {ingressStatus?.running && ingressStatus.port
                    ? `运行中 · 127.0.0.1:${ingressStatus.port}`
                    : "已停用（0 后台任务）"}
                </span>
              </div>

              <label className="py-2 flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="font-medium">开启本地 HTTP 事件接入</div>
                  <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
                    关闭时立即销毁端口并清理发现文件，零内存与零 CPU 占用；外部通知限流且仅支持 http(s)/已有路径跳转
                  </div>
                </div>
                <input
                  type="checkbox"
                  data-testid="ingress-enabled-toggle"
                  checked={Boolean(settings.ingressEnabled)}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    setIngressNotice(null);
                    void updateAndSaveSettings({
                      ...settings,
                      ingressEnabled: enabled,
                    }).then(() => {
                      if (typeof getIngressStatus === "function") {
                        void getIngressStatus().then(setIngressStatus).catch(() => undefined);
                      }
                    });
                  }}
                  className="td-switch"
                />
              </label>

              <div className="flex flex-wrap items-center gap-2 border-t border-[var(--td-card-border)] pt-3">
                <label className="text-[0.6875rem] text-[var(--td-text-secondary)]">
                  固定端口（可选 1024-65535，留空自动）：
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="自动分配"
                  value={ingressPortDraft}
                  onChange={(e) => setIngressPortDraft(e.target.value)}
                  data-testid="ingress-port-input"
                  className="w-28 rounded-lg border border-[var(--td-card-border)] bg-[var(--td-item-bg)] px-2.5 py-1 text-[0.75rem]"
                />
                <button
                  type="button"
                  data-testid="ingress-port-save-btn"
                  onClick={() => {
                    const trimmed = ingressPortDraft.trim();
                    if (!trimmed) {
                      setIngressNotice(null);
                      void updateAndSaveSettings({ ...settings, ingressPort: null }).then(() => {
                        if (typeof getIngressStatus === "function") {
                          void getIngressStatus().then(setIngressStatus).catch(() => undefined);
                        }
                      });
                      return;
                    }
                    const portNum = Number(trimmed);
                    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
                      setIngressNotice("端口号必须为 1024~65535 之间的整数");
                      return;
                    }
                    setIngressNotice(null);
                    void updateAndSaveSettings({ ...settings, ingressPort: portNum }).then(() => {
                      if (typeof getIngressStatus === "function") {
                        void getIngressStatus().then(setIngressStatus).catch(() => undefined);
                      }
                    });
                  }}
                  className="rounded-lg border border-[var(--td-card-border)] bg-[var(--td-item-bg)] px-3 py-1 text-[0.6875rem] font-medium hover:border-[var(--td-accent)]"
                >
                  应用端口
                </button>
              </div>

              <div className="rounded-xl border border-[var(--td-card-border)] bg-[var(--td-item-bg)]/70 p-3 space-y-2 text-[0.6875rem]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[var(--td-text-secondary)]">
                    接口地址：<code>{ingressStatus?.endpoint ?? "开启后自动分配或按固定端口监听"}</code>
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid="copy-ingress-token-btn"
                      onClick={() => {
                        void copyIngressToken()
                          .then(() => setIngressNotice("已将本地 Bearer 令牌复制到剪贴板"))
                          .catch((err: unknown) =>
                            setIngressNotice(
                              err instanceof Error ? err.message : "复制令牌失败",
                            ),
                          );
                      }}
                      className="rounded-lg border border-[var(--td-card-border)] bg-[var(--td-card-bg)] px-2.5 py-1 hover:border-[var(--td-accent)]"
                    >
                      复制本地令牌
                    </button>
                    <button
                      type="button"
                      data-testid="rotate-ingress-token-btn"
                      onClick={() => {
                        void rotateIngressToken()
                          .then((next) => {
                            setIngressStatus(next);
                            setIngressNotice("已生成新令牌并使旧令牌立即失效");
                          })
                          .catch((err: unknown) =>
                            setIngressNotice(
                              err instanceof Error ? err.message : "重置令牌失败",
                            ),
                          );
                      }}
                      className="rounded-lg border border-[var(--td-card-border)] bg-[var(--td-card-bg)] px-2.5 py-1 hover:border-[var(--td-accent)]"
                    >
                      重置令牌
                    </button>
                  </div>
                </div>
                {ingressStatus?.discoveryPath && (
                  <div className="text-[0.625rem] text-[var(--td-text-muted)] break-all">
                    发现文件：{ingressStatus.discoveryPath}
                  </div>
                )}
                <pre className="whitespace-pre-wrap rounded-lg bg-[var(--td-card-bg)] p-2.5 border border-[var(--td-card-border)] text-[0.625rem] text-[var(--td-text-secondary)]">
                  {`POST ${ingressStatus?.endpoint ?? "http://127.0.0.1:<PORT>/v1/events"}\nAuthorization: Bearer <YOUR_LOCAL_TOKEN>\n{"topic":"reminder.notify","idempotencyKey":"job-1","source":{"id":"agent","name":"My Agent"},"payload":{"title":"任务已完成"}}`}
                </pre>
                {ingressNotice && (
                  <div data-testid="ingress-notice" className="text-[var(--td-accent)] font-medium">
                    {ingressNotice}
                  </div>
                )}
              </div>
            </section>
          </>
        )}

        {activeTab === "edge" && (
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-5">
            <div>
              <h2 className="text-sm font-semibold">抽屉触发方式</h2>
              <p className="mt-1 text-[0.6875rem] text-[var(--td-text-secondary)]">
                两种方式打开同一个抽屉，共享卡片、排序和分页。可在「通用与双态」中选择显示的卡片。
              </p>
            </div>
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="抽屉触发方式">
              {TRIGGERS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-label={option.label}
                  aria-pressed={trigger === option.id}
                  className={`rounded-xl p-3 text-left border transition ${
                    trigger === option.id
                      ? "border-[var(--td-accent)] bg-[var(--td-accent)] text-[var(--td-on-accent)]"
                      : "border-[var(--td-card-border)] bg-[var(--td-item-bg)] hover:bg-[var(--td-card-bg)]"
                  }`}
                  onClick={() => {
                    if (trigger === option.id) return;
                    setHotkeyError(null);
                    setRecordingField(null);
                    void updateAndSaveSettings({ ...settings, drawerTrigger: option.id });
                  }}
                >
                  <span className="block font-semibold">{option.label}</span>
                  <span className="block text-[0.6875rem] mt-1 opacity-80">{option.detail}</span>
                </button>
              ))}
            </div>
            {trigger !== "edge" && (
              <div className="flex gap-2 items-center justify-between">
                <div>
                  <div className="font-medium">呼出 / 收起抽屉</div>
                  <div className="mt-1 text-[0.6875rem] text-[var(--td-text-secondary)]">
                    点击按键框重新录制。居中置顶，按同一快捷键收起。
                  </div>
                </div>
                {hotkeyRecorder("toggleDrawer")}
              </div>
            )}
            {hotkeyNotices}
            <div>
              <h3 className="font-semibold">抽屉方向与热区</h3>
              <p className="mt-1 text-[0.6875rem] text-[var(--td-text-secondary)]">
                {trigger === "hotkey"
                  ? "鼠标热区已关闭。停靠边仍决定抽屉的横向或纵向布局。"
                  : "仅在停靠边中段 30%~70% 挂载 4px 原生感应条，避开屏幕四角与相邻显示器跨屏边"}
              </p>
            </div>

            <div className="rounded-2xl bg-[var(--td-item-bg)] border border-[var(--td-card-border)] p-4 flex flex-col items-center gap-3">
              <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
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

                <div className="w-full h-16 rounded-xl border-2 border-dashed border-[var(--td-card-border)] bg-[var(--td-card-bg)] flex items-center justify-center text-[0.6875rem] text-[var(--td-text-muted)]">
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

            <fieldset disabled={trigger === "hotkey"} className="grid grid-cols-2 gap-4 disabled:opacity-50">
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
            </fieldset>
          </section>
        )}

        {activeTab === "hotkeys" && (
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold">全局快捷键录制</h2>
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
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
                className="px-3 py-1.5 rounded-xl border border-[var(--td-card-border)] hover:bg-[var(--td-item-bg)] text-[0.6875rem]"
              >
                恢复默认快捷键
              </button>
            </div>

            {hotkeyNotices}
            <div className="space-y-2.5">
              {HOTKEY_FIELDS.map((field) => (
                <div
                  key={field.key}
                  className="flex items-center justify-between p-3 rounded-xl border border-[var(--td-card-border)] bg-[var(--td-item-bg)]/70"
                >
                  <div>
                    <div className="font-medium">{field.label}</div>
                    <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
                      {field.key === "toggleDrawer" && trigger === "edge"
                        ? "当前仅鼠标悬停，快捷键已停用。可在「边缘与热区」开启。"
                        : field.desc}
                    </div>
                  </div>
                  {hotkeyRecorder(field.key)}
                </div>
              ))}
            </div>
          </section>
        )}

        {activeTab === "themes" && (
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">主题与外观</h2>
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                  字体与字号、主题风格、卡片透明度与悬浮球外观；桌面布局记录已独立成左侧「桌面布局」页签
                </p>
              </div>
              <button
                type="button"
                data-testid="themes-open-layout"
                onClick={() => setActiveTab("layout")}
                className="shrink-0 rounded-lg border border-[var(--td-card-border)] px-2.5 py-1 text-[0.625rem] text-[var(--td-text-secondary)] transition hover:border-[var(--td-accent)] hover:text-[var(--td-text-primary)]"
              >
                查看桌面布局快照 →
              </button>
            </div>

            {/* 1) 字体与字号：常态紧凑，点触发器才展开浮层选字器 */}
            <FontSettingsSection
              settings={settings}
              systemFonts={systemFonts}
              fontsLoading={systemFontsLoading}
              fontsError={systemFontsError}
              onCommit={(next, notice) => {
                void updateAndSaveSettings(next, notice);
              }}
              onScaleLive={scheduleSliderSettingsSave}
            />

            {/* 2) 主题风格与卡片透明度：主题卡片与透明度滑杆紧邻，一起看观感 */}
            <div className="rounded-xl border border-[var(--td-card-border)] p-3 space-y-2.5">
              <div>
                <h3 className="text-xs font-medium text-[var(--td-text-primary)]">
                  主题风格与卡片透明度
                </h3>
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                  切换内置主题与已启用插件贡献的主题；卡片透明度可单独微调
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {availableThemes.map((theme) => {
                  const selected = settings.themeId === theme.id;
                  const themeDefaultPct = Math.round(
                    resolveThemeDefaultOpacity(theme) * 100,
                  );
                  return (
                    <button
                      key={theme.id}
                      type="button"
                      data-testid={`theme-option-${theme.id}`}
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
                      className={`text-left p-2.5 rounded-xl border transition space-y-1.5 ${
                        selected
                          ? "border-[var(--td-accent)] ring-2 ring-[rgb(var(--td-accent-rgb)/0.22)] bg-[var(--td-item-bg)]"
                          : "border-[var(--td-card-border)] hover:border-[var(--td-accent)] bg-[var(--td-card-bg)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[0.75rem] font-semibold text-[var(--td-text-primary)]">
                          {theme.name}
                        </span>
                        {selected && (
                          <span className="shrink-0 rounded-full bg-[var(--td-accent)] px-1.5 py-0.5 text-[0.5625rem] text-[var(--td-on-accent)]">
                            当前使用
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span
                          className="w-4 h-4 rounded-md border border-[var(--td-card-border)]"
                          style={{
                            backgroundColor:
                              theme.tokens["--td-card-bg"] ?? "#ffffff",
                          }}
                        />
                        <span
                          className="w-4 h-4 rounded-md border border-[var(--td-card-border)]"
                          style={{
                            backgroundColor:
                              theme.tokens["--td-accent"] ?? "#2563eb",
                          }}
                        />
                        <span className="truncate text-[0.625rem] font-mono text-[var(--td-text-secondary)]">
                          {theme.id}
                        </span>
                        {theme.surface?.mode === "frameless" && (
                          <span className="shrink-0 rounded px-1 py-0.5 text-[0.5625rem] bg-[var(--td-item-bg)] text-[var(--td-text-secondary)]">
                            无框
                          </span>
                        )}
                        {theme.chrome?.kind === "bottom-dock" && (
                          <span className="shrink-0 rounded px-1 py-0.5 text-[0.5625rem] bg-[var(--td-item-bg)] text-[var(--td-text-secondary)]">
                            底栏
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="space-y-2 rounded-lg border border-[var(--td-card-border)] p-2.5">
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
                        <span className="text-[0.6875rem] font-medium text-[var(--td-text-secondary)]">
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
                              className="text-[0.625rem] text-[var(--td-accent)] hover:underline"
                            >
                              恢复主题默认 ({recommendedPct}%)
                            </button>
                          )}
                          <span className="text-[0.6875rem] font-mono text-[var(--td-text-secondary)]">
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
                        data-testid="card-opacity-slider"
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
                      <div className="flex items-center justify-between text-[0.625rem] font-medium text-[var(--td-text-secondary)]">
                        <span>通透</span>
                        <span>实心</span>
                      </div>
                      <p className="text-[0.625rem] text-[var(--td-text-secondary)]">
                        100% 为完全不透明（实心），切换主题时自动同步为该主题默认透明度；低于 55% 时自动加文字阴影保证可读。
                      </p>
                    </>
                  );
                })()}
              </div>
            </div>

            {/* 3) 桌面展示形态：统一管理入口样式、悬浮球皮肤（含「跟随主题」）与背景时钟 */}
            {(() => {
              const activeAppearance = resolveThemeAppearance(activeTheme);
              const themeDefaultChrome =
                activeAppearance.chrome.kind === "bottom-dock"
                  ? "底部胶囊栏"
                  : "悬浮控制球";
              const effectiveChrome = resolveEffectiveDesktopChrome(
                settings.desktopChromeMode,
                activeTheme,
              );
              const effectiveClock = resolveEffectiveAmbientClock(
                settings.ambientClock,
                activeTheme,
              );
              const persistedOrbId = resolveOrbSkinId(settings.orbStyle, pluginOrbIds);
              const themeOrbId = activeAppearance.chrome.orbId;
              const themeOrbOption = themeOrbId
                ? orbStyleOptions.find((opt) => opt.id === themeOrbId)
                : undefined;
              const effectiveOrbId =
                persistedOrbId === AUTO_ORB_SKIN_ID
                  ? themeOrbOption?.id ?? BUILTIN_ORB_SKIN_ID
                  : persistedOrbId;
              const activeOrbTitle =
                orbStyleOptions.find((opt) => opt.id === effectiveOrbId)?.title ?? "卡片堆叠面板";
              const orbSkinChoices = [
                {
                  id: AUTO_ORB_SKIN_ID,
                  title: "跟随主题",
                  desc: themeOrbOption
                    ? `当前主题自带「${themeOrbOption.title}」`
                    : "当前主题未覆盖，自动使用默认「卡片堆叠面板」",
                  pluginId: undefined,
                },
                ...orbStyleOptions,
              ];

              return (
                <div className="rounded-xl border border-[var(--td-card-border)] p-3 space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-medium text-[var(--td-text-primary)]">
                        桌面展示形态
                      </h3>
                      <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                        选择桌面控制入口、悬浮球皮肤与背景时钟的展示方式；各项默认随当前主题自动匹配（当前默认：{themeDefaultChrome}）
                      </p>
                    </div>
                  </div>

                  {/* 桌面入口样式 */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[0.6875rem]">
                      <span className="font-medium text-[var(--td-text-secondary)]">
                        桌面入口样式
                      </span>
                      <span className="font-mono text-[0.625rem] text-[var(--td-text-muted)]">
                        当前生效：
                        {effectiveChrome === "bottom-dock"
                          ? "底部胶囊栏"
                          : `悬浮控制球（${activeOrbTitle}）`}
                      </span>
                    </div>
                    <div
                      data-testid="desktop-chrome-mode-group"
                      className="grid grid-cols-3 gap-2"
                    >
                      {(
                        [
                          { id: "auto", label: "跟随主题" },
                          { id: "orb", label: "悬浮控制球" },
                          { id: "bottom-dock", label: "底部胶囊栏" },
                        ] as const
                      ).map((item) => {
                        const active = (settings.desktopChromeMode ?? "auto") === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            data-testid={`chrome-mode-${item.id}`}
                            onClick={() =>
                              void updateAndSaveSettings(
                                { ...settings, desktopChromeMode: item.id },
                                `桌面入口样式已设为「${item.label}」`,
                              )
                            }
                            className={`px-2.5 py-2 rounded-xl border text-[0.6875rem] font-medium transition cursor-pointer ${
                              active
                                ? "border-[var(--td-accent)] bg-[var(--td-item-bg)] text-[var(--td-text-primary)]"
                                : "border-[var(--td-card-border)] text-[var(--td-text-secondary)] hover:border-[var(--td-accent)]"
                            }`}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 悬浮球皮肤（含「跟随主题」，当前主题未覆盖时使用默认皮肤） */}
                  <div className="space-y-1.5 pt-2 border-t border-[var(--td-card-border)]">
                    <div className="flex items-center justify-between text-[0.6875rem]">
                      <span className="font-medium text-[var(--td-text-secondary)]">
                        悬浮球皮肤
                        {effectiveChrome === "bottom-dock" && (
                          <span className="ml-1.5 text-[0.625rem] text-[var(--td-text-muted)]">
                            （切回悬浮球后生效）
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-[0.625rem] text-[var(--td-text-muted)]">
                        当前使用：{activeOrbTitle}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {orbSkinChoices.map((opt) => {
                        const active = persistedOrbId === opt.id;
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
                                  enabledPlugins:
                                    opt.pluginId && !settings.enabledPlugins.includes(opt.pluginId)
                                      ? [...settings.enabledPlugins, opt.pluginId]
                                      : settings.enabledPlugins,
                                },
                                `悬浮球皮肤已设为「${opt.title}」`,
                              )
                            }
                            className={`text-left rounded-xl border p-2.5 transition cursor-pointer ${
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
                                <span className="px-1.5 py-0.5 rounded-full text-[0.5625rem] font-semibold bg-[var(--td-accent)] text-[var(--td-on-accent)]">
                                  当前
                                </span>
                              )}
                            </div>
                            <p className="text-[0.625rem] text-[var(--td-text-secondary)] mt-1 leading-relaxed">
                              {opt.desc}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 背景数字时钟 */}
                  <div className="space-y-1.5 pt-2 border-t border-[var(--td-card-border)]">
                    <div className="flex items-center justify-between text-[0.6875rem]">
                      <span className="font-medium text-[var(--td-text-secondary)]">
                        背景数字时钟（独立于桌面时钟卡片）
                      </span>
                      <span className="font-mono text-[0.625rem] text-[var(--td-text-muted)]">
                        当前生效：{effectiveClock ? "开启" : "关闭"}
                      </span>
                    </div>
                    <div
                      data-testid="ambient-clock-mode-group"
                      className="grid grid-cols-3 gap-2"
                    >
                      {(
                        [
                          { id: "auto", label: "跟随主题" },
                          { id: "on", label: "始终显示" },
                          { id: "off", label: "关闭" },
                        ] as const
                      ).map((item) => {
                        const active = (settings.ambientClock ?? "auto") === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            data-testid={`ambient-clock-${item.id}`}
                            onClick={() =>
                              void updateAndSaveSettings(
                                { ...settings, ambientClock: item.id },
                                `背景数字时钟已设为「${item.label}」`,
                              )
                            }
                            className={`px-2.5 py-1.5 rounded-xl border text-[0.6875rem] font-medium transition cursor-pointer ${
                              active
                                ? "border-[var(--td-accent)] bg-[var(--td-item-bg)] text-[var(--td-text-primary)]"
                                : "border-[var(--td-card-border)] text-[var(--td-text-secondary)] hover:border-[var(--td-accent)]"
                            }`}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })()}
          </section>
        )}

        {activeTab === "layout" && (
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-4">
            <div>
              <h2 className="text-sm font-semibold">桌面布局</h2>
              <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                拖动卡片、翻页与重排都会自动留档；可随时保存当前布局、一键回滚，或清理未收藏的记录
              </p>
            </div>

            <LayoutHistoryPanel
              history={layoutHistory}
              cards={cards}
              activeLayoutId={activeTheme.workspace?.layout?.layoutId}
              onRestoreSnapshot={(entry) => {
                const { nextCards, restoredCount, skippedDeletedCount } =
                  restoreCardsFromLayoutSnapshot(cards, entry);
                const backupRes = appendLayoutHistorySnapshot({
                  history: layoutHistory,
                  beforeCards: cards,
                  afterCards: nextCards,
                  reason: "before_restore",
                  viewport: entry.viewport,
                  theme: layoutThemeMeta,
                });
                setCards(nextCards);
                void saveCards(nextCards);
                if (entry.mechanicalReel) {
                  // 机械卡栈快照同时恢复左托架/右侧队列/焦点（桌面窗口通过 storage 事件实时重读）
                  try {
                    window.localStorage.setItem(
                      "td_mechanical_reel_layout_v1",
                      JSON.stringify({
                        tray: entry.mechanicalReel.trayIds,
                        queue: entry.mechanicalReel.queueIds,
                      }),
                    );
                    if (entry.mechanicalReel.focusId) {
                      window.localStorage.setItem(
                        "td_mechanical_reel_focus",
                        entry.mechanicalReel.focusId,
                      );
                    } else {
                      window.localStorage.removeItem("td_mechanical_reel_focus");
                    }
                    window.dispatchEvent(new Event("td-mechanical-reel-layout-restored"));
                  } catch {
                    // localStorage 不可用时忽略卡栈分区恢复
                  }
                }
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
                  theme: layoutThemeMeta,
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
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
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
                  className="px-3 py-1.5 rounded-xl border text-[0.6875rem] disabled:opacity-60"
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
                    className="px-3 py-1 rounded-full text-[0.6875rem] border transition-colors"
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
                className="rounded-xl border px-3 py-2 text-[0.75rem] flex items-center justify-between gap-3"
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
                    className="underline text-[0.6875rem]"
                    style={{ color: "var(--td-text-muted)" }}
                  >
                    忽略这些版本
                  </button>
                  <button
                    type="button"
                    onClick={() => setPluginsSubTab("discover")}
                    className="underline text-[0.6875rem]"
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
              <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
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
                      }}
                      className={`px-2.5 py-1 rounded-lg text-[0.6875rem] border ${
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
                <span className="block text-[0.625rem] text-[var(--td-text-secondary)]">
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
                }}
                className="w-4 h-4 shrink-0"
              />
            </label>

            <label className="flex items-center justify-between gap-3 rounded-xl border border-[var(--td-card-border)] px-3 py-2">
              <span className="min-w-0">
                <span className="block text-xs font-medium text-[var(--td-text-secondary)]">启用 Windows Hello</span>
                <span className="block text-[0.625rem] text-[var(--td-text-secondary)]">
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
                }}
                className="w-4 h-4 shrink-0"
              />
            </label>

            <div className="pt-3 border-t border-[var(--td-card-border)] space-y-2.5">
              <div>
                <h2 className="text-sm font-semibold">隐私锁保护范围</h2>
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                  选择哪些卡片需要解锁后才能查看。关闭后无需解锁即可直接查看内容，也不参与自动锁与失焦即锁
                </p>
              </div>
              <div className="space-y-2">
                {privateCards.map((item) => {
                  const protectedNow = isPrivacyProtected(item.domain);
                  const isMail = item.domain === MAIL_DOMAIN;
                  const isVault = item.domain === VAULT_DOMAIN;
                  const icon = isMail ? (
                    <Mail size={15} />
                  ) : (
                    <ShieldCheck size={15} />
                  );
                  const iconClass = isVault
                    ? "bg-emerald-500/10 text-emerald-700"
                    : "bg-[var(--td-accent)]/10 text-[var(--td-accent)]";
                  const protectedDesc = isMail
                    ? "启动、切回窗口或闲置超时后需要解锁才能查看邮件"
                    : isVault
                      ? "每次启动仍需解锁，锁屏幕、闲置超时或失焦时隐藏凭据"
                      : "启动、切回窗口或闲置超时后需要解锁才能查看卡片内容";
                  return (
                    <div
                      key={item.domain}
                      className={`flex items-center gap-3 rounded-xl border px-3 py-2 ${
                        protectedNow
                          ? "border-[var(--td-card-border)]"
                          : "border-amber-500/30 bg-amber-500/[0.04]"
                      }`}
                    >
                      <span
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${iconClass}`}
                      >
                        {icon}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold text-[var(--td-text-primary)]">
                            {item.title}
                          </span>
                          {item.pluginName && !isMail && (
                            <span className="text-[0.5625rem] text-[var(--td-text-muted)]">
                              {item.pluginName}
                            </span>
                          )}
                          <span
                            className="text-[0.5625rem] font-semibold rounded-full px-1.5 py-0.5"
                            style={
                              protectedNow
                                ? {
                                    backgroundColor:
                                      "color-mix(in srgb, var(--td-accent) 14%, transparent)",
                                    color: "var(--td-accent)",
                                  }
                                : {
                                    backgroundColor: "rgba(245, 158, 11, 0.16)",
                                    color: "#b45309",
                                  }
                            }
                          >
                            {protectedNow ? "受保护" : "隐私锁已关闭"}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[0.625rem] text-[var(--td-text-secondary)] leading-relaxed">
                          {protectedNow
                            ? protectedDesc
                            : "启动、切回窗口和点击卡片都直接显示内容，不参与自动锁与失焦即锁"}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        className="td-switch shrink-0"
                        checked={protectedNow}
                        aria-label={`${item.title}隐私锁`}
                        onChange={() =>
                          handleTogglePrivacyProtection(item.domain, item.title)
                        }
                      />
                    </div>
                  );
                })}
              </div>
              <div
                className="rounded-xl px-3 py-2 text-[0.625rem] leading-relaxed"
                style={{
                  backgroundColor: "rgba(245, 158, 11, 0.12)",
                  color: "#b45309",
                }}
              >
                ⚠ 关闭隐私锁后卡片内容无需解锁即可直接查看：邮箱主题、正文与附件信息仍明文保存在本地{" "}
                <code>data.db</code>；保险箱条目仍由宿主加密存储；插件自行保存的数据不会由宿主自动加密。
              </div>
              <p className="text-[0.625rem] text-[var(--td-text-muted)] leading-relaxed">
                关闭当前处于锁定状态的卡片保护时，需要先通过 Windows Hello 或主密码验证；重新开启保护会立即锁定该卡片。
              </p>
            </div>
          </section>
        )}

        {activeTab === "data" && (
          <section className="rounded-2xl bg-[var(--td-card-bg)] p-5 border border-[var(--td-card-border)] space-y-5">
            <div>
              <h2 className="text-sm font-semibold">数据目录、备份与紧急还原</h2>
              <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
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
      {protectionDialog && (
        <ModalPortal>
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center td-backdrop p-4"
            onClick={() => {
              if (!protectionDialog.busy) {
                setProtectionDialog(null);
              }
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`关闭${protectionDialog.name}隐私锁`}
              data-testid="privacy-protection-dialog"
              onClick={(event) => event.stopPropagation()}
              className="w-full max-w-md rounded-2xl border border-[var(--td-card-border)] td-modal-surface p-5 space-y-3 text-xs text-[var(--td-text-primary)] shadow-2xl"
            >
              <div className="flex items-start gap-2.5">
                <span
                  className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: "rgba(245, 158, 11, 0.16)",
                    color: "#b45309",
                  }}
                >
                  ⚠
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold">
                    关闭{protectionDialog.name}的隐私锁？
                  </h3>
                  <p className="text-[0.625rem] text-[var(--td-text-secondary)] mt-0.5">
                    {protectionDialog.locked
                      ? "当前处于锁定状态，需要先验证身份"
                      : "关闭后无需解锁即可直接查看内容"}
                  </p>
                </div>
              </div>
              <p className="text-[0.6875rem] leading-relaxed text-[var(--td-text-secondary)]">
                关闭后，{protectionDialog.name}在启动、切回窗口和闲置时都不会再锁定，也不需要解锁即可查看{dialogDomain === MAIL_DOMAIN ? "邮件列表与正文" : dialogDomain === VAULT_DOMAIN ? "保险箱凭据" : "卡片内容"}。
              </p>
              <div
                className="rounded-xl px-3 py-2 text-[0.625rem] leading-relaxed"
                style={{
                  backgroundColor: "rgba(245, 158, 11, 0.12)",
                  color: "#b45309",
                }}
              >
                {dialogDomain === MAIL_DOMAIN
                  ? "邮件主题、正文与附件信息仍以明文保存在本地 data.db，关闭隐私锁不会加密它们。请仅在可信设备上执行此操作。"
                  : dialogDomain === VAULT_DOMAIN
                    ? "保险箱条目仍由宿主加密存储，关闭隐私锁不等于导出明文；若配置了主密码，打开保险箱仍需输入主密码。"
                    : "关闭后该插件卡片内容无需解锁即可查看；插件自行保存的数据（pluginConfig、插件目录、网络）不会由宿主自动加密。"}
              </div>
              {protectionDialog.stage === "password" ? (
                <div className="space-y-2">
                  {protectionDialog.error && (
                    <p className="text-[0.625rem] text-red-500 leading-relaxed">
                      {protectionDialog.error}
                    </p>
                  )}
                  <div className="flex items-center gap-2">
                    <input
                      type="password"
                      autoFocus
                      value={protectionDialog.password}
                      onChange={(event) =>
                        setProtectionDialog((prev) =>
                          prev ? { ...prev, password: event.target.value } : prev,
                        )
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          void handleConfirmDisableWithPassword();
                        }
                      }}
                      placeholder="输入主密码"
                      aria-label="主密码"
                      className="flex-1 min-w-0 rounded-lg px-2.5 py-1.5 text-xs border border-[var(--td-card-border)] td-input-surface text-[var(--td-text-primary)] outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleConfirmDisableWithPassword()}
                      disabled={
                        protectionDialog.busy || !protectionDialog.password.trim()
                      }
                      className="px-2.5 py-1.5 rounded-lg bg-[var(--td-accent)] text-white text-[0.6875rem] font-medium disabled:opacity-50 shrink-0"
                    >
                      {protectionDialog.busy ? "验证中…" : "确认"}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {protectionDialog.locked && (
                    <div className="flex items-center gap-2 text-[0.625rem] text-[var(--td-text-secondary)]">
                      <span
                        className="w-4 h-4 rounded-full inline-flex items-center justify-center shrink-0"
                        style={{
                          backgroundColor: "rgba(2, 132, 199, 0.12)",
                          color: "#0284c7",
                        }}
                      >
                        ✓
                      </span>
                      确认关闭前将调用 Windows Hello；不可用时回退到主密码验证。
                    </div>
                  )}
                  {protectionDialog.error && (
                    <p className="text-[0.625rem] text-red-500 leading-relaxed">
                      {protectionDialog.error}
                    </p>
                  )}
                </>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setProtectionDialog(null)}
                  disabled={protectionDialog.busy}
                  className="px-3 py-1.5 rounded-lg border border-[var(--td-card-border)] bg-[var(--td-card-bg)] text-xs hover:bg-[var(--td-item-bg)] disabled:opacity-50"
                >
                  取消
                </button>
                {protectionDialog.stage === "confirm" && (
                  <button
                    type="button"
                    onClick={() => void handleConfirmDisableProtection()}
                    disabled={protectionDialog.busy}
                    className="px-3 py-1.5 rounded-lg border border-red-500/30 bg-red-500/5 text-red-600 text-xs font-medium hover:bg-red-500/10 disabled:opacity-50"
                  >
                    {protectionDialog.busy
                      ? "验证中…"
                      : protectionDialog.locked
                        ? "关闭保护并验证身份"
                        : "关闭保护"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setProtectionDialog(null)}
                  disabled={protectionDialog.busy}
                  className="px-3 py-1.5 rounded-lg bg-[var(--td-accent)] text-white text-xs font-medium disabled:opacity-50"
                >
                  保持保护
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      )}
      <DeckTooltipHost />
    </div>
  );
}
