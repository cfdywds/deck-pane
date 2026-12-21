// 桌面散开态与边缘抽屉共享的卡片/设置/插件工作区 Hook
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CardTemplateDraft } from "../components/CardGalleryModal";
import { isTauriRuntime } from "./ipc";
import { listPlugins } from "./ipc";
import { listenCardsUpdated } from "./ipc";
import { listenDrawerShown } from "./ipc";
import { listenEvent } from "./ipc";
import { listenHotkeyNewCard } from "./ipc";
import { listenHotkeyQuickNote } from "./ipc";
import { listenLayoutHistoryUpdated } from "./ipc";
import { listenPluginsUpdated } from "./ipc";
import { listenSettingsUpdated } from "./ipc";
import { loadCards } from "./ipc";
import { loadLayoutHistory } from "./ipc";
import { loadSettings } from "./ipc";
import { patchCard as patchCardIpc, saveCards as saveCardsIpc } from "./ipc";
import { saveLayoutHistory } from "./ipc";
import { saveSettings } from "./ipc";
import type { LoadedPlugin } from "./ipc";
import type { LoadedTheme } from "./ipc";
import type { ThemeLayoutPresetSpec } from "./ipc";
import { desktopRectsOverlap } from "./layoutEngine";
import { findEmptyDesktopSlot, type SafeInsets, type SlotBounds } from "./layoutEngine";
import { switchViewportLayout } from "./responsiveLayout";
import {
  arrangeThemeRecommendedLayout,
  findCrossPageSlot,
  MAX_DESKTOP_PAGES,
  PAGE_BAR_RESERVE_PX,
  resolveCardPage,
  resolveThemeClockHidden,
} from "./pagination";
import {
  buildGridDesktopRect,
  computeGridFrame,
  GAP,
  MARGIN_MIN,
  migrateCardsToPitchGrid,
  MIN_STANDARD_CARD_WIDTH,
  PITCH,
  pxToSpan,
  snapSize,
  spanToPx,
} from "./layoutTokens";
import { removeCardWithoutReflow } from "./layoutEngine";
import {
  appendLayoutHistorySnapshot,
  findLatestSnapshotForThemeViewport,
  type LayoutHistoryThemeMeta,
  restoreCardsFromLayoutSnapshot,
} from "./layoutHistory";
import {
  applyThemeTokens,
  resolveNewCardSizeForTheme,
  resolveThemeAppearance,
  type ResolvedThemeAppearance,
} from "./themeEngine";
import { DEFAULT_DOCK_SETTINGS } from "./themeEngine";
import { resolveActiveTheme } from "./themeEngine";
import { resolveAvailableThemes } from "./themeEngine";
import { resolveThemeDefaultOpacity } from "./themeEngine";
import { isDuplicateUniqueCard, normalizeLegacyCards, requiredPluginsForCards } from "./cardTemplates";
import { getAppliedAppearance } from "./themeEngine";
import { privacyLockAll } from "./ipc";
import { listenReminderActed, reminderDeleteBySource } from "./ipc";
import { applyReminderActed } from "./reminderWriteBack";
import type { CardInstance } from "./types";
import type { DesktopRect } from "./types";
import type { DockSettings } from "./types";
import type { LayoutHistoryEntry } from "./types";
import type { LayoutHistoryReason } from "./types";

const STARTER_BENTO_VERSION_KEY = "td_starter_bento_v4";

/**
 * 根据当前屏幕视口生成左侧大菜单卡 + 右侧严格对齐 32px 节距 / 16px 间距的对称布局模板
 */
export function buildStarterTemplates(vp: { width: number; height: number }) {
  const frame = computeGridFrame({
    width: Math.max(vp.width, 960),
    height: Math.max(vp.height, 640),
  });
  const vpW = frame.viewportWidth;
  const vpH = frame.viewportHeight;

  const leftCols = Math.max(12, Math.min(20, Math.floor(frame.cols * 0.44)));
  const leftRows = frame.rows;
  const rightStartCol = leftCols;
  const rightCols = Math.max(8, frame.cols - leftCols);
  const colSpanStd = Math.max(8, Math.min(12, Math.floor(rightCols / 2)));
  const col2StartCol = rightStartCol + colSpanStd;

  const toolsRows = Math.min(12, Math.max(8, Math.floor(frame.rows * 0.5)));
  const notesRows = Math.max(6, Math.min(8, frame.rows - toolsRows));
  const todoRows = Math.min(10, Math.max(8, Math.floor(frame.rows * 0.42)));
  const clipRows = Math.max(6, Math.min(8, frame.rows - todoRows));

  const toRect = (
    col: number,
    row: number,
    colSpan: number,
    rowSpan: number,
  ): DesktopRect => {
    const px = frame.originX + col * PITCH;
    const py = frame.originY + row * PITCH;
    return {
      page: 0,
      col,
      row,
      colSpan,
      rowSpan,
      xPct: Number((px / vpW).toFixed(6)),
      yPct: Number((py / vpH).toFixed(6)),
      canvasY: py,
      width: spanToPx(colSpan),
      height: spanToPx(rowSpan),
    };
  };

  return [
    {
      id: "starter-organizer",
      kind: "plugin" as const,
      title: "桌面快捷整理",
      pluginTypeId: "desktop-organizer",
      pluginConfig: { hideSystemIcons: true },
      hiddenInDrawer: true,
      drawerOrder: 0,
      preferredLayout: toRect(0, 0, leftCols, leftRows),
    },
    {
      id: "starter-tools",
      kind: "container" as const,
      title: "开发工具 & 入口",
      hiddenInDrawer: false,
      drawerOrder: 1,
      preferredLayout: toRect(rightStartCol, 0, colSpanStd, toolsRows),
    },
    {
      id: "starter-todo",
      kind: "plugin" as const,
      title: "Todo 待办",
      pluginTypeId: "todo-list",
      pluginConfig: { defaultPriority: "medium" },
      hiddenInDrawer: false,
      drawerOrder: 2,
      preferredLayout: toRect(col2StartCol, 0, colSpanStd, todoRows),
    },
    {
      id: "starter-notes",
      kind: "notes" as const,
      title: "随笔速记",
      hiddenInDrawer: false,
      drawerOrder: 3,
      preferredLayout: toRect(rightStartCol, toolsRows, colSpanStd, notesRows),
    },
    {
      id: "starter-clipboard",
      kind: "plugin" as const,
      title: "剪贴板历史",
      pluginTypeId: "clipboard-history",
      pluginConfig: { maxText: 200, maxImages: 30 },
      hiddenInDrawer: false,
      drawerOrder: 4,
      preferredLayout: toRect(col2StartCol, todoRows, colSpanStd, clipRows),
    },
  ];
}

/**
 * 将已有卡片与 14px 错落 Bento 推荐布局合并（更新引导卡位置，按需补齐缺失模板，并将与引导区重叠的扩展卡移入不重叠空位）
 */
export function applyCompactStarterBento(
  prev: CardInstance[],
  vp: { width: number; height: number },
  appendMissing: boolean,
): CardInstance[] {
  const templates = buildStarterTemplates(vp);
  const matchedCardToTpl = new Map<string, (typeof templates)[number]>();
  const claimedTplIds = new Set<string>();

  // 第一轮优先按 id 精确绑定，第二轮再按 pluginTypeId / kind 绑定，且每个模板至多绑定一张卡片避免堆叠
  for (const card of prev) {
    const exact = templates.find(
      (tpl) => !claimedTplIds.has(tpl.id) && tpl.id === card.id,
    );
    if (exact) {
      matchedCardToTpl.set(card.id, exact);
      claimedTplIds.add(exact.id);
    }
  }
  for (const card of prev) {
    if (matchedCardToTpl.has(card.id)) {
      continue;
    }
    const fallback = templates.find(
      (tpl) =>
        !claimedTplIds.has(tpl.id) &&
        (tpl.pluginTypeId
          ? card.pluginTypeId === tpl.pluginTypeId
          : card.kind === tpl.kind),
    );
    if (fallback) {
      matchedCardToTpl.set(card.id, fallback);
      claimedTplIds.add(fallback.id);
    }
  }

  let next = prev.map((card) => {
    const matched = matchedCardToTpl.get(card.id);
    if (!matched) {
      return card;
    }
    return {
      ...card,
      hiddenInDrawer: card.hiddenInDrawer ?? matched.hiddenInDrawer,
      desktopLayout: matched.preferredLayout,
    };
  });

  if (appendMissing) {
    for (const tpl of templates) {
      if (!claimedTplIds.has(tpl.id)) {
        claimedTplIds.add(tpl.id);
        const createdId = tpl.id;
        matchedCardToTpl.set(createdId, tpl);
        next = [
          ...next,
          {
            id: createdId,
            kind: tpl.kind,
            title: tpl.title,
            pluginTypeId: tpl.pluginTypeId,
            pluginConfig: tpl.pluginConfig,
            items: [],
            hidden: false,
            hiddenInDrawer: tpl.hiddenInDrawer,
            pinnedInDrawer: false,
            desktopLayout: tpl.preferredLayout,
            drawerOrder: next.length,
          },
        ];
      }
    }
  }

  // 先固定引导卡片，再检查其余可见扩展卡片是否与已排布卡片重叠或越界
  const placedVisible: CardInstance[] = next.filter(
    (c) => !c.hidden && matchedCardToTpl.has(c.id),
  );
  const vpW = Math.max(vp.width, 960);
  const vpH = Math.max(vp.height, 640);

  return next.map((card) => {
    if (card.hidden || matchedCardToTpl.has(card.id)) {
      return card;
    }
    const left = Math.round(card.desktopLayout.xPct * vpW);
    const top = Math.round(card.desktopLayout.yPct * vpH);
    const outOfBounds =
      left < 8 ||
      top < 8 ||
      left + card.desktopLayout.width > vpW - 8 ||
      top + card.desktopLayout.height > vpH - 8;
    const collides = placedVisible.some((other) =>
      desktopRectsOverlap(card.desktopLayout, other.desktopLayout, {
        width: vpW,
        height: vpH,
      }),
    );
    const nextCard =
      !outOfBounds && !collides
        ? card
        : {
            ...card,
            desktopLayout: findEmptyDesktopSlot(
              placedVisible,
              {
                width: card.desktopLayout.width,
                height: card.desktopLayout.height,
              },
              { width: vpW, height: vpH },
            ),
          };
    placedVisible.push(nextCard);
    return nextCard;
  });
}

export interface UseCardWorkspaceOptions {
  initialCards?: CardInstance[];
  initialSettings?: DockSettings;
  initialPlugins?: LoadedPlugin[];
  autoApplyStarterBento?: boolean;
  enableLayoutHistory?: boolean;
  /** 是否在本工作区执行 reminder:acted 回写；主常驻桌面态开启，抽屉态关闭以防并发写盘 */
  enableReminderWriteBack?: boolean;
  getViewportSize: () => { width: number; height: number };
  onAfterInitialLoad?: () => void;
}

export interface LayoutNoticeState {
  entry: LayoutHistoryEntry;
  reason: LayoutHistoryReason;
  nonce: number;
}

/**
 * 封装双态画布共享的卡片增删改、随笔速记呼出、主题合并注入、布局记录与事件同步状态
 */
/** 新建后默认隐藏的卡片类型（提醒卡由胶囊呈现，桌面不占位） */
const REMINDER_HIDDEN_TYPES = new Set<string>(["reminder-board"]);

export function useCardWorkspace({
  initialCards,
  initialSettings,
  initialPlugins,
  autoApplyStarterBento = false,
  enableLayoutHistory = false,
  enableReminderWriteBack = true,
  getViewportSize,
  onAfterInitialLoad,
}: UseCardWorkspaceOptions) {
  const preserveDesktopOnSave = !enableLayoutHistory;
  const saveCards = useCallback(
    (items: CardInstance[], preserveDesktop = preserveDesktopOnSave) =>
      preserveDesktop ? saveCardsIpc(items, { preserveDesktop: true }) : saveCardsIpc(items),
    [preserveDesktopOnSave],
  );
  const persistSingleCard = useCallback(
    (nextCard: CardInstance, nextAll: CardInstance[]) => {
      if (isTauriRuntime() && typeof patchCardIpc === "function") {
        return patchCardIpc(nextCard, { preserveDesktop: preserveDesktopOnSave }).catch(() =>
          saveCards(nextAll),
        );
      }
      return saveCards(nextAll);
    },
    [preserveDesktopOnSave, saveCards],
  );
  const lastCardRevRef = useRef(0);
  const [cards, setCards] = useState<CardInstance[]>(initialCards ?? []);
  const [viewportError, setViewportError] = useState<string | null>(null);
  const [settings, setSettings] = useState<DockSettings>(
    initialSettings ?? DEFAULT_DOCK_SETTINGS,
  );
  const [plugins, setPlugins] = useState<LoadedPlugin[]>(initialPlugins ?? []);
  const [workspaceReady, setWorkspaceReady] = useState(
    initialCards !== undefined && initialSettings !== undefined,
  );
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [layoutHistory, setLayoutHistory] = useState<LayoutHistoryEntry[]>([]);
  const [layoutNotice, setLayoutNotice] = useState<LayoutNoticeState | null>(
    null,
  );

  const cardsRef = useRef<CardInstance[]>(cards);
  const viewportChangeSeq = useRef(0);
  cardsRef.current = cards;
  const layoutHistoryRef = useRef<LayoutHistoryEntry[]>(layoutHistory);
  layoutHistoryRef.current = layoutHistory;
  const layoutSessionBeforeRef = useRef<CardInstance[] | null>(null);
  const lastManualSessionAtRef = useRef<number | null>(null);

  const getViewportSizeRef = useRef(getViewportSize);
  getViewportSizeRef.current = getViewportSize;

  const onAfterInitialLoadRef = useRef(onAfterInitialLoad);
  onAfterInitialLoadRef.current = onAfterInitialLoad;

  const hasInitialCardsRef = useRef(initialCards !== undefined);
  const hasInitialSettingsRef = useRef(initialSettings !== undefined);
  const hasInitialPluginsRef = useRef(initialPlugins !== undefined);
  const lastResumeRefreshAtRef = useRef<number>(0);
  const settingsSaveTimerRef = useRef<number | null>(null);
  const pendingSettingsSaveRef = useRef<DockSettings | null>(null);

  useEffect(() => {
    return () => {
      if (settingsSaveTimerRef.current !== null && pendingSettingsSaveRef.current) {
        window.clearTimeout(settingsSaveTimerRef.current);
        settingsSaveTimerRef.current = null;
        void saveSettings(pendingSettingsSaveRef.current);
        pendingSettingsSaveRef.current = null;
      }
    };
  }, []);

  const refreshWorkspace = useCallback(async () => {
    const loadHistorySafe =
      enableLayoutHistory && typeof loadLayoutHistory === "function"
        ? loadLayoutHistory()
        : Promise.resolve<LayoutHistoryEntry[]>([]);
    const [rawCards, loadedSettingsRaw, loadedPlugins, loadedHistory] =
      await Promise.all([
        loadCards(),
        loadSettings(),
        listPlugins(),
        loadHistorySafe,
      ]);
    // 历史 kind:"mail" 卡片归一为内置扩展插件（builtin.mail）；仅在桌面主控窗口执行一次性节距栅格尺寸迁移，
    // 抽屉窗口保持原始 desktopLayout 原样不改动（既避免无效写盘循环，也保证抽屉拖拽排序不意外改写桌面几何）
    const normalizedCards = normalizeLegacyCards(rawCards);
    const legacyNormalized = JSON.stringify(normalizedCards) !== JSON.stringify(rawCards);
    const { cards: loadedCards, changed: gridMigrated } = enableLayoutHistory
      ? migrateCardsToPitchGrid(normalizedCards)
      : { cards: normalizedCards, changed: false };
    const requiredPlugins = requiredPluginsForCards(rawCards).filter(
      (id) => !loadedSettingsRaw.enabledPlugins.includes(id),
    );
    const loadedSettings = requiredPlugins.length
      ? {
          ...loadedSettingsRaw,
          enabledPlugins: [...loadedSettingsRaw.enabledPlugins, ...requiredPlugins],
        }
      : loadedSettingsRaw;
    if (requiredPlugins.length > 0) {
      void saveSettings(loadedSettings);
    }
    // 仅在桌面主控窗口持久化节距栅格几何迁移，避免抽屉窗口每次唤起以 preserveDesktop 触发无效写盘循环
    if (legacyNormalized || (enableLayoutHistory && gridMigrated)) {
      void saveCards(loadedCards);
    }
    if (!hasInitialCardsRef.current) {
      cardsRef.current = loadedCards;
      setCards((prev) =>
        JSON.stringify(prev) === JSON.stringify(loadedCards)
          ? prev
          : loadedCards,
      );
    }
    if (enableLayoutHistory && Array.isArray(loadedHistory)) {
      layoutHistoryRef.current = loadedHistory;
      setLayoutHistory((prev) =>
        JSON.stringify(prev) === JSON.stringify(loadedHistory)
          ? prev
          : loadedHistory,
      );
    }
    if (!hasInitialSettingsRef.current) {
      setSettings((prev) =>
        JSON.stringify(prev) === JSON.stringify(loadedSettings)
          ? prev
          : loadedSettings,
      );
    }
    if (!hasInitialPluginsRef.current) {
      setPlugins((prev) =>
        JSON.stringify(prev) === JSON.stringify(loadedPlugins)
          ? prev
          : loadedPlugins,
      );
    }
    setWorkspaceReady(true);
  }, [enableLayoutHistory, saveCards]);

  useEffect(() => {
    let active = true;
    void (async () => {
      await refreshWorkspace();
      if (!active) {
        return;
      }

      // 桌面首次启动新版时自动应用一次 14px 非等高 Bento 默认排布并补齐卡片，无需用户手动点击按钮
      if (
        autoApplyStarterBento &&
        !hasInitialCardsRef.current &&
        isTauriRuntime()
      ) {
        try {
          if (
            window.localStorage.getItem(STARTER_BENTO_VERSION_KEY) !== "1"
          ) {
            const vp = getViewportSizeRef.current();
            if (vp.width >= 960 && cardsRef.current.length === 0) {
              setCards((prev) => {
                const next = applyCompactStarterBento(prev, vp, true);
                void saveCards(next);
                return next;
              });
              window.localStorage.setItem(STARTER_BENTO_VERSION_KEY, "1");
            } else if (cardsRef.current.length > 0) {
              window.localStorage.setItem(STARTER_BENTO_VERSION_KEY, "1");
            }
          }
        } catch {
          // 忽略禁用 localStorage 的受限环境异常
        }
      }

      onAfterInitialLoadRef.current?.();
    })();

    const RESUME_REFRESH_COOLDOWN_MS = 15_000;
    const handleResumeRefresh = () => {
      if (!active || !isTauriRuntime() || document.hidden) {
        return;
      }
      const now = Date.now();
      if (now - lastResumeRefreshAtRef.current < RESUME_REFRESH_COOLDOWN_MS) {
        return;
      }
      lastResumeRefreshAtRef.current = now;
      void refreshWorkspace();
    };
    window.addEventListener("focus", handleResumeRefresh);
    document.addEventListener("visibilitychange", handleResumeRefresh);

    const unlistenPromises = [
      listenCardsUpdated((nextCards) => {
        if (active) {
          // 外部窗口/后端更新抵达时清理未提交的旧拖拽基准会话，避免覆盖其他窗口的非几何修改
          layoutSessionBeforeRef.current = null;
          cardsRef.current = nextCards;
          setCards(nextCards);
        }
      }),
      listenEvent("state:card-patched", ({ card, rev }) => {
        if (!active) return;
        if (rev > 0 && rev < lastCardRevRef.current) return;
        if (rev > lastCardRevRef.current) {
          lastCardRevRef.current = rev;
        }
        const current = cardsRef.current;
        if (!current.some((item) => item.id === card.id)) {
          return;
        }
        const next = current.map((item) => (item.id === card.id ? card : item));
        cardsRef.current = next;
        setCards(next);
      }),
      ...(enableLayoutHistory && typeof listenLayoutHistoryUpdated === "function"
        ? [
            listenLayoutHistoryUpdated((nextHistory) => {
              if (active && Array.isArray(nextHistory)) {
                layoutHistoryRef.current = nextHistory;
                setLayoutHistory(nextHistory);
              }
            }),
          ]
        : []),
      listenSettingsUpdated((nextSettings) => {
        if (active) {
          setSettings(nextSettings);
        }
      }),
      listenPluginsUpdated((nextPlugins) => {
        if (active) {
          setPlugins(nextPlugins);
        }
      }),
      listenDrawerShown(() => {
        if (active) {
          lastResumeRefreshAtRef.current = Date.now();
          void refreshWorkspace();
        }
      }),
      listenEvent("dual-mode:foreground-changed", (isDesktop) => {
        if (isDesktop !== false) {
          handleResumeRefresh();
        }
      }),
      listenHotkeyNewCard(() => {
        if (active) {
          setGalleryOpen(true);
        }
      }),
      listenHotkeyQuickNote(() => {
        if (!active) {
          return;
        }
        const existingNote = cardsRef.current.find((card) => card.kind === "notes");
        if (existingNote) {
          if (existingNote.hidden) handleRestoreCard(existingNote.id);
          return;
        }
        handleCreateCard({ kind: "notes", title: "Markdown 随笔", defaultSize: { width: 320, height: 320 } });
      }),
    ];

    return () => {
      active = false;
      window.removeEventListener("focus", handleResumeRefresh);
      document.removeEventListener("visibilitychange", handleResumeRefresh);
      void Promise.all(unlistenPromises).then((unsubs) => {
        unsubs.forEach((fn) => fn());
      });
    };
  }, [autoApplyStarterBento, refreshWorkspace]);

  const availableThemes = useMemo<LoadedTheme[]>(() => {
    return resolveAvailableThemes(plugins, settings.enabledPlugins);
  }, [plugins, settings.enabledPlugins]);

  const activeTheme = useMemo<LoadedTheme>(() => {
    return resolveActiveTheme(availableThemes, settings.themeId);
  }, [availableThemes, settings.themeId]);
  const activeThemeRef = useRef<LoadedTheme>(activeTheme);
  activeThemeRef.current = activeTheme;

  // 失焦即锁：切到其他窗口时立即锁定全部私密领域（后端惰性过期是兜底）
  useEffect(() => {
    if (!settings.privacy?.lockOnBlur) {
      return;
    }
    const lockAll = () => {
      void privacyLockAll();
    };
    const onVisibility = () => {
      if (document.hidden) {
        lockAll();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", lockAll);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", lockAll);
    };
  }, [settings.privacy?.lockOnBlur]);

  useEffect(() => {
    applyThemeTokens(document, activeTheme.tokens, activeTheme.css, {
      alpha: settings.cardOpacity,
      fontFamily: settings.fontFamily,
      fontScale: settings.fontScale,
      appearance: resolveThemeAppearance(activeTheme),
    });
  }, [activeTheme, settings.cardOpacity, settings.fontFamily, settings.fontScale]);

  const commitHistorySnapshot = useCallback(
    (
      beforeCards: CardInstance[],
      afterCards: CardInstance[],
      reason: LayoutHistoryReason,
      themeOverride?: LayoutHistoryThemeMeta,
      options?: { notify?: boolean },
    ) => {
      if (!enableLayoutHistory) {
        return;
      }
      const nowMs = Date.now();
      const vp = getViewportSizeRef.current();
      const result = appendLayoutHistorySnapshot({
        history: layoutHistoryRef.current,
        beforeCards,
        afterCards,
        reason,
        viewport: vp,
        theme: themeOverride ?? {
          id: activeThemeRef.current.id,
          name: activeThemeRef.current.name,
          layoutId: activeThemeRef.current.workspace?.layout?.layoutId,
        },
        nowMs,
        lastManualSessionAtMs: lastManualSessionAtRef.current,
      });
      lastManualSessionAtRef.current = result.nextManualSessionAtMs;
      if (result.history !== layoutHistoryRef.current) {
        layoutHistoryRef.current = result.history;
        setLayoutHistory(result.history);
        if (typeof saveLayoutHistory === "function") {
          void saveLayoutHistory(result.history);
        }
      }
      if (!result.recorded || !result.entry) {
        return;
      }
      // 仅显式整桌布局操作（重置/恢复推荐布局）才提示；日常拖拽、缩放、切主题等全部静默
      if (options?.notify === true) {
        setLayoutNotice({
          entry: result.entry,
          reason,
          nonce: nowMs,
        });
      }
    },
    [enableLayoutHistory],
  );

  const handleViewportChange = useCallback((source: { width: number; height: number }, target: { width: number; height: number }, reflowPage?: number) => {
    if (cardsRef.current.length === 0) return false;
    let previous = cardsRef.current;
    let sourcePane: number | undefined;
    try {
      if (previous.some((card) => card.pluginTypeId === "desktop-organizer" && card.desktopLayout.page === undefined)) {
        const stored = Number(window.localStorage.getItem("td_desktop_left_width"));
        if (stored > 0 && stored < source.width) sourcePane = stored;
      }
    } catch { /* 使用整理卡几何信息 */ }
    let next = switchViewportLayout(previous, source, target, sourcePane, reflowPage);
    if (!next) {
      setViewportError("当前屏幕空间不足，无法安全调整布局；原有卡片和布局已保留。");
      return false;
    }
    setViewportError(null);
    const sequence = ++viewportChangeSeq.current;
    cardsRef.current = next;
    setCards(next);
    void (async () => {
      try {
        for (let attempt = 0; ; attempt += 1) {
          try {
            await saveCardsIpc(next!, { geometryOnly: true });
            break;
          } catch (error) {
            if (sequence !== viewportChangeSeq.current) return;
            if (attempt >= 2 || !String(error).includes("卡片列表已变化")) throw error;
            previous = await loadCards();
            if (sequence !== viewportChangeSeq.current) return;
            next = switchViewportLayout(previous, source, target, sourcePane, reflowPage);
            if (!next) throw new Error("当前屏幕空间不足");
            cardsRef.current = next;
            setCards(next);
          }
        }
        if (sequence === viewportChangeSeq.current) {
          try { window.localStorage.setItem("td_active_viewport_v1", `${Math.round(target.width)}x${Math.round(target.height)}`); } catch { /* 存储不可用时保留现有布局数据 */ }
          if (reflowPage !== undefined) commitHistorySnapshot(previous, next!, "compact_bento");
        }
      } catch {
        if (sequence !== viewportChangeSeq.current) return;
        setViewportError("布局保存失败，当前变更可能未保存，请检查存储后重试。");
        // 保存失败时，仅在没有后续编辑覆盖状态的情况下回退。
        if (cardsRef.current === next) {
          cardsRef.current = previous;
          setCards(previous);
          window.dispatchEvent(new CustomEvent("td:viewport-rollback", { detail: source }));
        }
      }
    })();
    return true;
  }, [commitHistorySnapshot]);

  const handleUpdateCard = useCallback(
    (nextCard: CardInstance) => {
      const prev = cardsRef.current;
      const oldCard = prev.find((c) => c.id === nextCard.id);
      const next = prev.map((c) => (c.id === nextCard.id ? nextCard : c));
      cardsRef.current = next;
      setCards(next);
      void persistSingleCard(nextCard, next);
      // 折叠/展开只持久化卡片自身状态，不触发「桌面布局记录」备份与提示
      if (oldCard && Boolean(oldCard.hidden) !== Boolean(nextCard.hidden)) {
        commitHistorySnapshot(prev, next, "card_change");
      }
    },
    [commitHistorySnapshot, saveCards],
  );

  const handleUpdateLayout = useCallback(
    (cardId: string, layout: DesktopRect, persist: boolean) => {
      const prev = cardsRef.current;
      if (!persist && layoutSessionBeforeRef.current === null) {
        layoutSessionBeforeRef.current = prev;
      }
      const next = prev.map((c) =>
        c.id === cardId ? { ...c, desktopLayout: layout } : c,
      );
      cardsRef.current = next;
      setCards(next);
      if (persist) {
        const beforeSnapshot = layoutSessionBeforeRef.current ?? prev;
        layoutSessionBeforeRef.current = null;
        const patchedCard = next.find((c) => c.id === cardId);
        if (patchedCard) {
          void persistSingleCard(patchedCard, next);
        } else {
          void saveCards(next);
        }
        const beforeCard = beforeSnapshot.find((c) => c.id === cardId);
        const reason: LayoutHistoryReason =
          beforeCard &&
          (beforeCard.desktopLayout.width !== layout.width ||
            beforeCard.desktopLayout.height !== layout.height)
            ? "manual_resize"
            : "manual_drag";
        commitHistorySnapshot(beforeSnapshot, next, reason);
      }
    },
    [commitHistorySnapshot, saveCards],
  );

  const handleDeleteCard = useCallback(
    (cardId: string) => {
      // 删卡即归档该卡产出的全部提醒，避免留下孤儿提醒（EXTENSION-GUIDE 的约定）
      void reminderDeleteBySource(cardId).catch(() => {
        // 提醒服务不可用时不影响删卡
      });
      const prev = cardsRef.current;
      const next = removeCardWithoutReflow(prev, cardId);
      cardsRef.current = next;
      setCards(next);
      void saveCards(next);
      commitHistorySnapshot(prev, next, "card_change");
    },
    [commitHistorySnapshot, saveCards],
  );

  /**
   * 胶囊点「完成 / 跳过」后，把结果回写到来源待办卡（宿主层统一订阅，
   * 避免桌面态与抽屉态各挂一个待办卡导致重复回写）。
   */
  useEffect(() => {
    if (!enableReminderWriteBack) {
      return;
    }
    const unlisten = listenReminderActed((payload) => {
      // 纯函数算好新卡片；null 表示非待办来源或状态已一致，不写盘
      const next = applyReminderActed(cardsRef.current, payload);
      if (!next) {
        return;
      }
      const changedCard = payload.producerCardId
        ? next.find((c) => c.id === payload.producerCardId)
        : undefined;
      cardsRef.current = next;
      setCards(next);
      if (changedCard) {
        void persistSingleCard(changedCard, next);
      } else {
        void saveCards(next);
      }
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [enableReminderWriteBack]);

  // 批量更新卡片（如删除中间空白页后整体前移后续页码，只写一次盘）
  const handleBatchUpdateCards = useCallback(
    (next: CardInstance[], reason: LayoutHistoryReason = "card_change") => {
      const prev = cardsRef.current;
      cardsRef.current = next;
      setCards(next);
      void saveCards(next);
      commitHistorySnapshot(prev, next, reason);
    },
    [commitHistorySnapshot, saveCards],
  );

  // 实时拖拽避让预览：只刷新内存渲染态，并记住本轮拖拽开始前的干净快照（绝不写盘、不刷历史）
  const handlePreviewCardsLayout = useCallback((next: CardInstance[]) => {
    if (layoutSessionBeforeRef.current === null) {
      layoutSessionBeforeRef.current = cardsRef.current;
    }
    cardsRef.current = next;
    setCards(next);
  }, []);

  // 拖拽结束提交：一次性落盘并基于拖拽前快照记录单条撤销历史；若 rollback=true 则仅弹回原位不写盘
  const handleCommitCardsLayout = useCallback(
    (
      next: CardInstance[],
      reason: LayoutHistoryReason = "manual_drag",
      options?: { rollback?: boolean },
    ) => {
      const beforeSnapshot = layoutSessionBeforeRef.current ?? cardsRef.current;
      layoutSessionBeforeRef.current = null;
      cardsRef.current = next;
      setCards(next);
      if (options?.rollback) {
        return;
      }
      void saveCards(next);
      commitHistorySnapshot(beforeSnapshot, next, reason);
    },
    [commitHistorySnapshot, saveCards],
  );

  // 恢复已隐藏卡片的显示状态并持久化（优先恢复在原页一屏内，放不下自动流转到有空位的页）
  const handleRestoreCard = useCallback(
    (cardId: string) => {
      const prev = cardsRef.current;
      const target = prev.find((card) => card.id === cardId);
      if (!target) return;
      let vp = getViewportSizeRef.current();
      if (!enableLayoutHistory) {
        try {
          const match = window.localStorage.getItem("td_active_viewport_v1")?.match(/^(\d+)x(\d+)$/);
          if (match && Number(match[1]) > 0 && Number(match[2]) > 0) vp = { width: Number(match[1]), height: Number(match[2]) };
        } catch { /* 使用当前视口作为兜底 */ }
      }
      const organizer = prev.find((card) => !card.hidden && card.pluginTypeId === "desktop-organizer");
      const candidate = organizer ? organizer.desktopLayout.xPct * vp.width + organizer.desktopLayout.width : 0;
      const pane = vp.width >= candidate + GAP + MIN_STANDARD_CARD_WIDTH + MARGIN_MIN * 2 ? candidate : 0;
      const pageWidth = Math.max(320, vp.width - pane);
      const pageOf = (card: CardInstance) => resolveCardPage(card, vp.width, pane, pageWidth);
      const page = pageOf(target);
      const reservedLeftPx = pane > 0 ? pane + GAP : 0;
      const toRect = (card: CardInstance) => ({
        x: card.desktopLayout.xPct * vp.width - (card.desktopLayout.page === undefined ? pageOf(card) * pageWidth : 0),
        y: card.desktopLayout.canvasY ?? card.desktopLayout.yPct * vp.height,
        width: card.desktopLayout.width,
        height: card.desktopLayout.height,
      });
      const desired = toRect(target);
      const getOccupied = (p: number) =>
        prev
          .filter(
            (card) =>
              !card.hidden &&
              card.id !== cardId &&
              (!pane || card.pluginTypeId !== "desktop-organizer") &&
              pageOf(card) === p,
          )
          .map(toRect);
      const occupied = getOccupied(page);
      const frame = computeGridFrame(vp, { bottom: PAGE_BAR_RESERVE_PX });
      const usableBottom = frame.originY + frame.contentHeight;
      const overlaps =
        desired.x < reservedLeftPx ||
        desired.y + desired.height > usableBottom ||
        occupied.some(
          (other) =>
            desired.x < other.x + other.width + GAP &&
            desired.x + desired.width + GAP > other.x &&
            desired.y < other.y + other.height + GAP &&
            desired.y + desired.height + GAP > other.y,
        );
      let layout = target.desktopLayout;
      if (overlaps) {
        const cross = findCrossPageSlot({
          preferredPage: page,
          pageWidth: vp.width,
          pageHeight: vp.height,
          getOccupied,
          desired: { width: desired.width, height: desired.height },
          maxPages: MAX_DESKTOP_PAGES,
          safeInsets: { bottom: PAGE_BAR_RESERVE_PX },
          reservedLeftPx,
        });
        if (!cross) {
          setViewportError("当前屏幕空间不足，无法安全恢复卡片；卡片数据已保留。");
          return;
        }
        const col = Math.max(0, Math.round((cross.slot.x - frame.originX) / PITCH));
        const row = Math.max(0, Math.round((cross.slot.y - frame.originY) / PITCH));
        const colSpan = pxToSpan(cross.slot.width);
        const rowSpan = pxToSpan(cross.slot.height);
        const nextRect = buildGridDesktopRect(layout, frame, {
          page: cross.page,
          col,
          row,
          colSpan,
          rowSpan,
        });
        layout = {
          ...nextRect,
          width: cross.slot.width,
          height: cross.slot.height,
        };
      }
      const next = prev.map((c) =>
        c.id === cardId ? { ...c, hidden: false, desktopLayout: layout } : c,
      );
      cardsRef.current = next;
      setCards(next);
      void saveCards(next, !overlaps && !enableLayoutHistory);
      commitHistorySnapshot(prev, next, "card_change");
      return layout;
    },
    [commitHistorySnapshot, enableLayoutHistory, saveCards],
  );

  // 一键补齐推荐初始卡片组（不覆盖已有卡片，仅追加缺失的默认卡片）
  const handleAddStarterCards = useCallback(() => {
    const vp = getViewportSizeRef.current();
    const templates = buildStarterTemplates(vp);
    const prev = cardsRef.current;
    let next = [...prev];
    let added = false;
    for (const tpl of templates) {
      const exists = next.some(
        (c) =>
          c.id === tpl.id ||
          (tpl.pluginTypeId
            ? c.pluginTypeId === tpl.pluginTypeId
            : c.kind === tpl.kind && c.title === tpl.title),
      );
      if (exists) {
        continue;
      }
      const canUsePreferred = !next.some((other) => {
        const vpW = Math.max(vp.width, 960);
        const vpH = Math.max(vp.height, 640);
        const ax1 = tpl.preferredLayout.xPct * vpW;
        const ay1 = tpl.preferredLayout.yPct * vpH;
        const ax2 = ax1 + tpl.preferredLayout.width;
        const ay2 = ay1 + tpl.preferredLayout.height;
        const bx1 = other.desktopLayout.xPct * vpW;
        const by1 = other.desktopLayout.yPct * vpH;
        const bx2 = bx1 + other.desktopLayout.width;
        const by2 = by1 + other.desktopLayout.height;
        return ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1;
      });
      let slot = canUsePreferred
        ? tpl.preferredLayout
        : findEmptyDesktopSlot(
            next,
            {
              width: tpl.preferredLayout.width,
              height: tpl.preferredLayout.height,
            },
            vp,
          );
      if (next.some((card) => card.desktopLayout.page !== undefined) && tpl.pluginTypeId !== "desktop-organizer") {
        const organizer = next.find((card) => !card.hidden && card.pluginTypeId === "desktop-organizer");
        const candidate = organizer ? organizer.desktopLayout.xPct * vp.width + organizer.desktopLayout.width : 0;
        const pane = vp.width >= candidate + GAP + MIN_STANDARD_CARD_WIDTH + MARGIN_MIN * 2 ? candidate : 0;
        const reservedLeftPx = pane > 0 ? pane + GAP : 0;
        const preferredPage = Math.min(MAX_DESKTOP_PAGES - 1, Math.max(0, Number(window.localStorage.getItem("td_desktop_page")) || 0));
        const pageWidth = Math.max(320, vp.width - pane);
        const pageOf = (card: CardInstance) => resolveCardPage(card, vp.width, pane, pageWidth);
        const getOccupied = (p: number) =>
          next
            .filter((card) => !card.hidden && (!pane || card.pluginTypeId !== "desktop-organizer") && pageOf(card) === p)
            .map((card) => ({
              x: card.desktopLayout.xPct * vp.width - (card.desktopLayout.page === undefined ? pageOf(card) * pageWidth : 0),
              y: card.desktopLayout.canvasY ?? card.desktopLayout.yPct * vp.height,
              width: card.desktopLayout.width,
              height: card.desktopLayout.height,
            }));
        const frame = computeGridFrame(vp, { bottom: PAGE_BAR_RESERVE_PX });
        const cross = findCrossPageSlot({
          preferredPage,
          pageWidth: vp.width,
          pageHeight: vp.height,
          getOccupied,
          desired: { width: tpl.preferredLayout.width, height: tpl.preferredLayout.height },
          maxPages: MAX_DESKTOP_PAGES,
          safeInsets: { bottom: PAGE_BAR_RESERVE_PX },
          reservedLeftPx,
        });
        if (!cross) {
          setViewportError("当前屏幕空间不足，无法安全补齐卡片；已有布局未改变。");
          return;
        }
        const col = Math.max(0, Math.round((cross.slot.x - frame.originX) / PITCH));
        const row = Math.max(0, Math.round((cross.slot.y - frame.originY) / PITCH));
        const colSpan = pxToSpan(cross.slot.width);
        const rowSpan = pxToSpan(cross.slot.height);
        const nextRect = buildGridDesktopRect(tpl.preferredLayout, frame, {
          page: cross.page,
          col,
          row,
          colSpan,
          rowSpan,
        });
        slot = {
          ...nextRect,
          width: cross.slot.width,
          height: cross.slot.height,
        };
      }
      next = [
        ...next,
        {
          id: tpl.id,
          kind: tpl.kind,
          title: tpl.title,
          pluginTypeId: tpl.pluginTypeId,
          pluginConfig: tpl.pluginConfig,
          items: [],
          hidden: false,
          hiddenInDrawer: tpl.hiddenInDrawer,
          pinnedInDrawer: false,
          desktopLayout: slot,
          drawerOrder: next.length,
        },
      ];
      added = true;
    }
    if (added) {
      cardsRef.current = next;
      setCards(next);
      void saveCards(next);
      commitHistorySnapshot(prev, next, "add_starter");
    }
  }, [commitHistorySnapshot, saveCards]);

  // 按主题完整外观规范重置布局（遵循 workspace.splitMode、placement.strategy/spineWidth 与 cardPresets）
  const createClockCardForTheme = (
    vp: { width: number; height: number },
    safeInsets: SafeInsets | undefined,
    drawerOrder: number,
    appearance?: ResolvedThemeAppearance | null,
  ): CardInstance => {
    const clockFrame = computeGridFrame(vp, safeInsets);
    const presetSize = appearance?.cardPresets?.["desktop-clock"]?.defaultSize;
    const colSpan = presetSize?.width ? pxToSpan(presetSize.width, 6) : 6;
    const rowSpan = presetSize?.height ? pxToSpan(presetSize.height, 6) : 6;
    const width = spanToPx(colSpan);
    const height = spanToPx(rowSpan);
    return {
      id: `desktop-clock-${Date.now().toString(36)}`,
      kind: "plugin",
      pluginTypeId: "desktop-clock",
      title: "雪镜圆形时钟",
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: buildGridDesktopRect(
        { xPct: 0, yPct: 0, width, height },
        clockFrame,
        {
          page: 0,
          col: Math.max(0, clockFrame.cols - colSpan),
          row: 0,
          colSpan,
          rowSpan,
        },
      ),
      drawerOrder,
    };
  };

  const resolveEffectiveLayoutAppearance = useCallback(
    (options?: {
      appearance?: ResolvedThemeAppearance;
      preset?: ThemeLayoutPresetSpec;
    }): ResolvedThemeAppearance => {
      const baseAppearance = options?.appearance ?? getAppliedAppearance();
      if (
        !options?.appearance &&
        options?.preset &&
        options.preset.kind !== baseAppearance.layoutPreset?.kind
      ) {
        const presetMinimal = options.preset.kind === "minimal-symmetric";
        return {
          ...baseAppearance,
          layoutPreset: options.preset,
          workspace: {
            splitMode: presetMinimal ? "none" : "organizer-left",
            layout: undefined,
          },
          placement: {
            strategy: presetMinimal ? "perimeter-spine" : "flow-top-left",
          },
          cardPresets: undefined,
        };
      }
      return baseAppearance;
    },
    [getAppliedAppearance],
  );

  const handleApplyRecommendedLayout = useCallback(
    (options?: {
      appearance?: ResolvedThemeAppearance;
      preset?: ThemeLayoutPresetSpec;
      safeInsets?: SafeInsets;
      ensureClockCard?: boolean;
      reason?: LayoutHistoryReason;
      snapshotTheme?: LayoutHistoryThemeMeta;
      notify?: boolean;
    }): number | null => {
      const vp = getViewportSizeRef.current();
      const prev = cardsRef.current;
      const resolvedAppearance = resolveEffectiveLayoutAppearance(options);
      const shouldShowClock = !resolveThemeClockHidden(true, resolvedAppearance);
      let sourceCards = prev;
      if (shouldShowClock) {
        const hasExistingClock = prev.some((c) => c.pluginTypeId === "desktop-clock");
        if (hasExistingClock) {
          sourceCards = prev.map((c) =>
            c.pluginTypeId === "desktop-clock" && c.hidden
              ? { ...c, hidden: false }
              : c,
          );
        } else if (options?.ensureClockCard) {
          sourceCards = [
            ...prev,
            createClockCardForTheme(vp, options.safeInsets, prev.length, resolvedAppearance),
          ];
        }
      }
      const arranged = arrangeThemeRecommendedLayout(
        sourceCards,
        vp,
        options?.safeInsets,
        resolvedAppearance,
      );
      if (!arranged) {
        setViewportError("当前屏幕空间不足，无法安全重置布局；已有布局未改变。");
        return null;
      }
      setViewportError(null);
      const next = arranged.cards;
      cardsRef.current = next;
      setCards(next);
      void saveCards(next);
      commitHistorySnapshot(
        prev,
        next,
        options?.reason ?? "compact_bento",
        options?.snapshotTheme,
        { notify: options?.notify === true },
      );
      return arranged.pageCount;
    },
    [commitHistorySnapshot, resolveEffectiveLayoutAppearance, saveCards],
  );

  // 切换主题：先备份上一主题布局；若目标主题在当前分辨率有历史快照则恢复，否则套用推荐布局
  const handleSwitchThemeLayout = useCallback(
    (options: {
      prevTheme: LayoutHistoryThemeMeta;
      nextTheme: LoadedTheme;
      safeInsets?: SafeInsets;
      ensureClockCard?: boolean;
    }): number | null => {
      const vp = getViewportSizeRef.current();
      const prev = cardsRef.current;
      const targetAppearance = resolveThemeAppearance(options.nextTheme);
      const targetPreset = targetAppearance.layoutPreset;
      const isTargetMinimal = targetPreset?.kind === "minimal-symmetric";
      const hit = findLatestSnapshotForThemeViewport(
        layoutHistoryRef.current,
        options.nextTheme.id,
        vp,
      );

      if (hit) {
        const { nextCards: restored } = restoreCardsFromLayoutSnapshot(prev, hit);
        let next = restored.map((card) =>
          (card.pluginTypeId ?? card.kind) === "desktop-clock"
            ? { ...card, hidden: !isTargetMinimal }
            : card,
        );
        if (
          isTargetMinimal &&
          options.ensureClockCard &&
          !next.some((card) => card.pluginTypeId === "desktop-clock")
        ) {
          const clockFrame = computeGridFrame(vp, options.safeInsets);
          const clockSpan = 6;
          const clockSize = spanToPx(clockSpan);
          const clockCard: CardInstance = {
            id: `desktop-clock-${Date.now().toString(36)}`,
            kind: "plugin",
            pluginTypeId: "desktop-clock",
            title: "雪镜圆形时钟",
            items: [],
            hidden: false,
            pinnedInDrawer: false,
            desktopLayout: buildGridDesktopRect(
              { xPct: 0, yPct: 0, width: clockSize, height: clockSize },
              clockFrame,
              {
                page: 0,
                col: Math.max(0, clockFrame.cols - clockSpan),
                row: 0,
                colSpan: clockSpan,
                rowSpan: clockSpan,
              },
            ),
            drawerOrder: next.length,
          };
          next = [...next, clockCard];
        }
        cardsRef.current = next;
        setCards(next);
        void saveCards(next);
        commitHistorySnapshot(prev, next, "theme_switch", options.prevTheme);
        const maxPage = next
          .filter((card) => !card.hidden)
          .reduce((max, card) => Math.max(max, card.desktopLayout.page ?? 0), 0);
        return Math.max(1, maxPage + 1);
      }

      return handleApplyRecommendedLayout({
        appearance: targetAppearance,
        preset: targetPreset ?? { kind: "classic-bento" },
        safeInsets: options.safeInsets,
        ensureClockCard: options.ensureClockCard,
        reason: "theme_switch",
        snapshotTheme: options.prevTheme,
      });
    },
    [commitHistorySnapshot, handleApplyRecommendedLayout, saveCards],
  );

  const handleCreateCard = useCallback(
    (draft: CardTemplateDraft, slotBounds?: SlotBounds) => {
      let vp = getViewportSizeRef.current();
      const prev = cardsRef.current;
      // 已废弃卡片二次防线：禁止通过任何入口新建 folder_mirror（既有实例仍保留兼容）
      if (draft.kind === "folder_mirror") {
        return false;
      }
      // 唯一卡片二次防线：即使绕过画廊也不允许出现第二张（隐藏卡片同样计入）
      if (isDuplicateUniqueCard(prev, draft)) {
        return;
      }
      let bounds = slotBounds;
      if (!bounds) {
        try {
          const match = window.localStorage.getItem("td_active_viewport_v1")?.match(/^(\d+)x(\d+)$/);
          if (match && Number(match[1]) > 0 && Number(match[2]) > 0) vp = { width: Number(match[1]), height: Number(match[2]) };
          const organizer =
            getAppliedAppearance().workspace.splitMode !== "none"
              ? prev.find((card) => !card.hidden && card.pluginTypeId === "desktop-organizer")
              : undefined;
          const candidate = organizer ? organizer.desktopLayout.xPct * vp.width + organizer.desktopLayout.width : 0;
          const pane = vp.width >= candidate + GAP + MIN_STANDARD_CARD_WIDTH + MARGIN_MIN * 2 ? candidate : 0;
          const page = Math.min(MAX_DESKTOP_PAGES - 1, Math.max(0, Number(window.localStorage.getItem("td_desktop_page")) || 0));
          bounds = { minX: pane ? pane + GAP : 0, maxRight: vp.width, page, legacyPageWidth: Math.max(320, vp.width - pane), paneLeft: pane };
        } catch { bounds = { page: 0, minX: 0, maxRight: vp.width, legacyPageWidth: vp.width, paneLeft: 0 }; }
      }
      const currentAppearance = resolveThemeAppearance(activeThemeRef.current);
      const rawDesiredSize = resolveNewCardSizeForTheme(draft, currentAppearance);
      const desiredSize = {
        width: snapSize(rawDesiredSize.width),
        height: snapSize(rawDesiredSize.height),
      };
      let slot: DesktopRect;
      if (bounds.page !== undefined) {
        const reservedLeftPx = bounds.minX ?? 0;
        const legacyWidth = bounds.legacyPageWidth ?? vp.width;
        const paneLeft = bounds.paneLeft ?? 0;
        const safeInsets = bounds.safeInsets ?? { bottom: PAGE_BAR_RESERVE_PX };
        const frame = computeGridFrame(vp, safeInsets);
        const maxColExclusive =
          bounds.maxRight !== undefined &&
          Number.isFinite(bounds.maxRight) &&
          bounds.maxRight < vp.width
            ? Math.max(
                0,
                Math.min(
                  frame.cols,
                  Math.floor((bounds.maxRight + GAP - frame.originX) / PITCH),
                ),
              )
            : frame.cols;
        const oldPage = (card: CardInstance) => resolveCardPage(card, vp.width, paneLeft, legacyWidth);
        const getOccupied = (p: number) =>
          prev
            .filter((card) => !card.hidden && (!paneLeft || card.pluginTypeId !== "desktop-organizer") && oldPage(card) === p)
            .map((card) => ({
              x: card.desktopLayout.xPct * vp.width - (card.desktopLayout.page === undefined ? oldPage(card) * legacyWidth : 0),
              y: card.desktopLayout.canvasY ?? card.desktopLayout.yPct * vp.height,
              width: card.desktopLayout.width,
              height: card.desktopLayout.height,
            }));
        const cross = findCrossPageSlot({
          preferredPage: bounds.page,
          pageWidth: vp.width,
          pageHeight: vp.height,
          getOccupied,
          desired: desiredSize,
          placement: currentAppearance.placement,
          maxPages: MAX_DESKTOP_PAGES,
          safeInsets,
          reservedLeftPx,
          maxColExclusive,
        });
        if (!cross) {
          setViewportError("当前屏幕空间不足，无法安全添加该卡片；请调整屏幕设置后重试。");
          return;
        }
        setViewportError(null);
        const col = Math.max(0, Math.round((cross.slot.x - frame.originX) / PITCH));
        const row = Math.max(0, Math.round((cross.slot.y - frame.originY) / PITCH));
        const colSpan = pxToSpan(cross.slot.width);
        const rowSpan = pxToSpan(cross.slot.height);
        const nextRect = buildGridDesktopRect(
          { xPct: 0, yPct: 0, width: cross.slot.width, height: cross.slot.height },
          frame,
          {
            page: cross.page,
            col,
            row,
            colSpan,
            rowSpan,
          },
        );
        slot = {
          ...nextRect,
          width: cross.slot.width,
          height: cross.slot.height,
        };
      } else {
        slot = findEmptyDesktopSlot(prev, desiredSize, vp, bounds);
      }
      const created: CardInstance = {
        id: `card-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: draft.kind,
        title: draft.title,
        pluginTypeId: draft.pluginTypeId,
        pluginConfig: draft.pluginConfig,
        items: [],
        // 提醒卡默认隐藏：桌面只看胶囊，管理入口在胶囊齿轮与设置窗
        hidden: REMINDER_HIDDEN_TYPES.has(draft.pluginTypeId ?? ""),
        hiddenInDrawer: draft.pluginTypeId === "desktop-organizer",
        pinnedInDrawer: false,
        desktopLayout: slot,
        drawerOrder: prev.length,
      };
      const next = [...prev, created];
      cardsRef.current = next;
      setCards(next);
      void saveCards(next);
      commitHistorySnapshot(prev, next, "card_change");
      return slot;
    },
    [commitHistorySnapshot, saveCards],
  );

  const dismissLayoutNotice = useCallback(() => {
    setLayoutNotice(null);
  }, []);

  const handleUndoLastLayout = useCallback(() => {
    const target = layoutNotice?.entry ?? layoutHistoryRef.current[0];
    if (!target) {
      return;
    }
    const prev = cardsRef.current;
    const { nextCards } = restoreCardsFromLayoutSnapshot(prev, target);
    cardsRef.current = nextCards;
    setCards(nextCards);
    void saveCards(nextCards);
    commitHistorySnapshot(prev, nextCards, "before_restore");
    setLayoutNotice(null);
  }, [commitHistorySnapshot, layoutNotice, saveCards]);

  const handleCycleTheme = useCallback(() => {
    if (availableThemes.length === 0) {
      return;
    }
    setSettings((prev) => {
      const idx = availableThemes.findIndex((t) => t.id === prev.themeId);
      const nextTheme = availableThemes[(idx + 1) % availableThemes.length];
      const next: DockSettings = {
        ...prev,
        themeId: nextTheme.id,
        cardOpacity: resolveThemeDefaultOpacity(nextTheme),
      };
      if (settingsSaveTimerRef.current !== null) {
        window.clearTimeout(settingsSaveTimerRef.current);
        settingsSaveTimerRef.current = null;
        pendingSettingsSaveRef.current = null;
      }
      void saveSettings(next);
      return next;
    });
  }, [availableThemes]);

  return {
    cards,
    viewportError,
    setCards,
    settings,
    setSettings,
    plugins,
    setPlugins,
    workspaceReady,
    availableThemes,
    activeTheme,
    galleryOpen,
    setGalleryOpen,
    layoutHistory,
    layoutNotice,
    dismissLayoutNotice,
    handleUndoLastLayout,
    handleUpdateCard,
    handleBatchUpdateCards,
    handlePreviewCardsLayout,
    handleCommitCardsLayout,
    handleViewportChange,
    handleUpdateLayout,
    handleDeleteCard,
    handleRestoreCard,
    handleAddStarterCards,
    handleApplyRecommendedLayout,
    handleSwitchThemeLayout,
    handleCreateCard,
    handleCycleTheme,
    refreshWorkspace,
  };
}
