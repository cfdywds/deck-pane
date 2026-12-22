// 桌面散开态透明画布主组件：无外框纯画布、主题注入、五类卡片分发、悬浮球控制与动态命中矩形上报

import { getCurrentWindow } from "@tauri-apps/api/window";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CardContent } from "../components/CardContent";
import { MechanicalReelStage } from "../components/MechanicalReelStage";

import { CardGalleryModal } from "../components/CardGalleryModal";
import { DESKTOP_MODAL_ROOT_ID } from "../components/ModalPortal";

import { DeckContextMenuHost } from "../components/DeckContextMenuHost";
import { DeckTooltipHost } from "../components/DeckTooltipHost";
import { AmbientClock } from "../components/AmbientClock";
import { BottomCapsuleDock } from "../components/BottomCapsuleDock";
import { FloatingStack } from "../components/FloatingStack";
import { OrbPluginSkin } from "../components/orb/OrbPluginSkin";
import { pageThumbnails } from "../shared/pageThumbs";
import {
  AUTO_ORB_SKIN_ID,
  BUILTIN_ORB_SKIN_ID,
  resolveOrbSkinId,
  type OrbSkinAssets,
} from "../shared/orbSkin";
import type { PageThumb } from "../shared/pageThumbs";

import type { PageSummary } from "../components/PageDots";

import { TodoSourcesProvider } from "../shared/todoSources";
import { listenAiOpenSession, setPendingAiSessionId } from "../shared/aiIpc";


import { CardLayerProvider } from "../shared/cardLayer";
import {
  collectDesktopHitRegions,
  type RelativeHitShape,
} from "../shared/hitShapes";
import {
  MAX_DESKTOP_PAGES,
  PAGE_BAR_RESERVE_PX,
  resolveCardPage,
  shiftCardsAfterPageRemoval,
} from "../shared/pagination";
import {
  buildGridDesktopRect,
  computeGridFrame,
  GAP,
  MARGIN_MIN,
  MIN_STANDARD_CARD_WIDTH,
  PITCH,
  pxToSpan,
  snapPxToGridCoord,
} from "../shared/layoutTokens";
import {
  clampResizeAgainstPeers,
  extractCardGridBox,
  resolveDragCollision,
  resolveRightPaneMinCol,
} from "../shared/gridReflow";
import { findSmartSlot } from "../shared/smartSlot";

import {

  isTauriRuntime,

  listenCardReveal,

  listenEvent,

  openSettingsWindow,

  readWallpaperInfo,

  saveSettings,
  listPlugins,
  listenPluginsUpdated,

  updateDesktopHitRects,
  updateDesktopHitShapes,

} from "../shared/ipc";

import type { CardInstance, DesktopRect, DockSettings } from "../shared/types";

import {
  buildRuntimeFontTokens,
  resolveEffectiveAmbientClock,
  resolveEffectiveDesktopChrome,
  resolveThemeAppearance,
} from "../shared/themeEngine";
import type { LoadedTheme } from "../shared/ipc";

import { useCardWorkspace } from "../shared/useCardWorkspace";

import {
  installNativeContextMenuGuard,
  isNativeContextMenuOpen,
} from "../shared/nativeContextMenu";

import { installTileSelectionGuard } from "../shared/tileSelection";

import { useNativeFileDrop } from "../shared/useNativeFileDrop";
import {
  DESKTOP_OUTSIDE_CLICK_EVENT,
  type DesktopOutsideClickDetail,
} from "../shared/useDesktopOutsideDismiss";



const CARD_Z_ORDER_KEY = "td_card_z_order";

/** 桌面热缓存页数上限：当前页 + 最近离开的 1 页，兼顾快滚体验与离屏 DOM 数量 */
const MAX_WARM_DESKTOP_PAGES = 2;

/** 停留在同一页超过该时长后卸载所有离屏页（彻底释放卡片 DOM、iframe 与定时器） */
const IDLE_PAGE_EVICT_MS = 60_000;



function loadStoredZOrder(): string[] {

  try {

    const raw = window.localStorage.getItem(CARD_Z_ORDER_KEY);

    const parsed = raw ? (JSON.parse(raw) as unknown) : [];

    return Array.isArray(parsed)

      ? parsed.filter((id): id is string => typeof id === "string")

      : [];

  } catch {

    return [];

  }

}



/**

 * 桌面散开态透明画布组件

 */

export function DesktopApp() {

  useNativeFileDrop();

  const canvasRef = useRef<HTMLDivElement | null>(null);

  const windowOriginRef = useRef<{ x: number; y: number } | null>(null);

  const [allCardsHidden, setAllCardsHidden] = useState(false);

  const [cardZOrder, setCardZOrder] = useState<string[]>(() =>

    loadStoredZOrder(),

  );

  const [toastHovered, setToastHovered] = useState(false);

  // 翻页状态：viewportWidth 与 CardShell 的坐标基准保持一致（真实窗口宽度）

  const [viewportWidth, setViewportWidth] = useState(() =>

    Math.max(window.innerWidth, 320),

  );
  const [viewportHeight, setViewportHeight] = useState(() => Math.max(window.innerHeight, 240));
  const previousViewportRef = useRef({ width: window.innerWidth, height: window.innerHeight });
  const viewportInitializedRef = useRef(false);

  const [page, setPage] = useState(() => Number(window.localStorage.getItem("td_desktop_page") ?? 0) || 0);
  // 已访问页集合：首屏按需懒挂载省内存，访问过即保活在 GPU 轨道中（最多 4 页），快滚零重挂载/零重复 IPC 卡顿
  const [mountedPages, setMountedPages] = useState<number[]>(() => [
    Math.max(0, Number(window.localStorage.getItem("td_desktop_page") ?? 0) || 0),
  ]);
  // 仅在 220ms 滑动过渡期间启用 will-change 并暂停高频 HitRect 回流上报
  const [isSliding, setIsSliding] = useState(false);
  const [dragEdgeHint, setDragEdgeHint] = useState<"prev" | "next" | null>(null);
  // 显式页数：＋ 建空白页、－ 删任意空页；左栏宽度也可拖动调整，两者都持久化
  const [explicitPages, setExplicitPages] = useState<number>(() => {
    const raw = Number(window.localStorage.getItem("td_desktop_pages") ?? 1);
    return Number.isFinite(raw) && raw >= 1 ? Math.min(MAX_DESKTOP_PAGES, Math.floor(raw)) : 1;
  });
  const [leftPaneWidth, setLeftPaneWidth] = useState<number>(() => {
    const raw = Number(window.localStorage.getItem("td_desktop_left_width") ?? 0);
    return Number.isFinite(raw) && raw > 200 ? raw : 0;
  });
  const lastFlipRef = useRef(0);
  const wheelAccumRef = useRef({ sum: 0, lastAt: 0 });
  const slideTimerRef = useRef<number | null>(null);
  const isSlidingRef = useRef(false);
  const isOrbDraggingRef = useRef(false);
  const currentPageRef = useRef(page);
  const paneLeftPxRef = useRef(0);
  const pageCountRef = useRef(1);
  // 记录正在执行拖拽缩放的卡片 ID，避免 mouseup 持久化时因尺寸已同步而误判为拖拽跨页
  const resizingCardIdsRef = useRef<Set<string>>(new Set());
  // 拖拽会话基准快照：拖拽中始终基于拖动前干净状态推演避让，移开自动归位，挤不下松手弹回原位
  const dragSessionRef = useRef<{
    cardId: string;
    baseCards: CardInstance[];
    basePage: number;
    baseExplicitPages: number;
    isResizing: boolean;
    invalid: boolean;
  } | null>(null);
  const [draggingCardId, setDraggingCardId] = useState<string | null>(null);
  const [dragInvalidCardId, setDragInvalidCardId] = useState<string | null>(null);
  const hitRectResyncTimerRef = useRef<number | null>(null);



  // 抑制非输入区 WebView2 默认浏览器菜单，保持与 Windows 原生桌面一致
  useEffect(() => installNativeContextMenuGuard(), []);
  // 点击卡片外/空白区或按 Esc 清除磁贴/条目单选态（空闲态零开销）
  useEffect(() => installTileSelectionGuard(), []);
  const getDesktopViewport = useCallback(

    () => ({ width: window.innerWidth, height: window.innerHeight }),

    [],

  );



  const {

    cards,

    viewportError,

    settings,

    setSettings,

    plugins,

    workspaceReady,

    activeTheme,

    galleryOpen,

    setGalleryOpen,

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

    handleSwitchThemeLayout,

    handleCreateCard,

    handleCycleTheme,

  } = useCardWorkspace({

    autoApplyStarterBento: true,

    enableLayoutHistory: true,

    getViewportSize: getDesktopViewport,

    onAfterInitialLoad: () => {

      void readWallpaperInfo();

    },

  });

  useEffect(() => {
    if (viewportInitializedRef.current || cards.length === 0) return;
    viewportInitializedRef.current = true;
    const target = { width: window.innerWidth, height: window.innerHeight };
    try {
      const stored = window.localStorage.getItem("td_active_viewport_v1");
      const match = stored?.match(/^(\d+)x(\d+)$/);
      if (match) {
        const source = { width: Number(match[1]), height: Number(match[2]) };
        previousViewportRef.current = source;
        if ((source.width !== target.width || source.height !== target.height) && handleViewportChange(source, target)) {
          previousViewportRef.current = target;
        }
      } else {
        window.localStorage.setItem("td_active_viewport_v1", `${target.width}x${target.height}`);
      }
    } catch { /* 受限存储环境不阻塞应用 */ }
  }, [cards, handleViewportChange]);

  useEffect(() => {
    let timer: number | undefined;
    const onResize = () => {
      const target = { width: window.innerWidth, height: window.innerHeight };
      if (target.width < 320 || target.height < 240) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const source = previousViewportRef.current;
        setViewportWidth(target.width);
        setViewportHeight(target.height);
        if (source.width === target.width && source.height === target.height) return;
        if (handleViewportChange(source, target)) previousViewportRef.current = target;
      }, 120);
    };
    const onRollback = (event: Event) => {
      const source = (event as CustomEvent<{ width: number; height: number }>).detail;
      if (source && source.width > 0 && source.height > 0) previousViewportRef.current = source;
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("td:viewport-rollback", onRollback);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("td:viewport-rollback", onRollback);
    };
  }, [handleViewportChange]);



  const shapedHitByCardRef = useRef<Map<string, RelativeHitShape[]>>(new Map());

  const reportHitRects = useCallback(() => {
    const root = canvasRef.current;
    if (!root || isOrbDraggingRef.current) {
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    const originX =
      windowOriginRef.current?.x ?? Math.round((window.screenX || 0) * dpr);
    const originY =
      windowOriginRef.current?.y ?? Math.round((window.screenY || 0) * dpr);

    const { rects, shapes, hasNonRectShape } = collectDesktopHitRegions(root, {
      dpr,
      originX,
      originY,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      customShapesByCard: shapedHitByCardRef.current,
    });

    if (hasNonRectShape) {
      void updateDesktopHitShapes(shapes);
    } else {
      void updateDesktopHitRects(rects);
    }
  }, []);



  useEffect(() => {

    let active = true;

    let rafId = 0;

    const scheduleReport = () => {
      // 翻页动画或悬浮球拖拽期间暂缓上报，防止强制同步回流打断 GPU 合成帧率；结束后会统一上报一次
      if (isSlidingRef.current || isOrbDraggingRef.current || rafId !== 0) {
        return;
      }

      rafId = window.requestAnimationFrame(() => {

        rafId = 0;

        reportHitRects();

      });

    };



    const unlistenWindowPromises: Array<Promise<() => void>> = [];

    if (isTauriRuntime()) {

      const win = getCurrentWindow();

      void win

        .innerPosition()

        .then((pos) => {

          if (!active) {

            return;

          }

          windowOriginRef.current = { x: pos.x, y: pos.y };

          scheduleReport();

        })

        .catch(() => {

          // 无法读取窗口物理坐标时保持 null，自动回退至 screenX/screenY * dpr

        });

      unlistenWindowPromises.push(

        win.onMoved(({ payload }) => {

          if (!active) {

            return;

          }

          windowOriginRef.current = { x: payload.x, y: payload.y };

          scheduleReport();

        }),

      );

      unlistenWindowPromises.push(

        win.onScaleChanged(() => {

          if (active) {

            scheduleReport();

          }

        }),

      );

    }



    scheduleReport();

    window.addEventListener("resize", scheduleReport);
    const onResyncHitRegions = () => scheduleReport();
    window.addEventListener("td:resync-hit-regions", onResyncHitRegions);



    const isOrContainsHitRegion = (node: Node): boolean => {
      if (!(node instanceof Element)) {
        return false;
      }
      return (
        node.hasAttribute("data-hit-region") ||
        node.querySelector("[data-hit-region]") !== null
      );
    };

    const observer = new MutationObserver((mutations) => {
      const relevant = mutations.some((mutation) => {
        if (mutation.type === "attributes") {
          return (
            mutation.attributeName === "data-hit-region" ||
            (mutation.target instanceof Element &&
              mutation.target.hasAttribute("data-hit-region"))
          );
        }
        if (mutation.type === "childList") {
          for (const node of mutation.addedNodes) {
            if (isOrContainsHitRegion(node)) {
              return true;
            }
          }
          for (const node of mutation.removedNodes) {
            if (isOrContainsHitRegion(node)) {
              return true;
            }
          }
        }
        return false;
      });
      if (relevant) {
        scheduleReport();
      }
    });

    if (canvasRef.current) {

      observer.observe(canvasRef.current, {

        childList: true,

        subtree: true,

        attributes: true,

        attributeFilter: ["style", "class", "data-hit-region"],

      });

    }



    return () => {

      active = false;

      if (rafId !== 0) {

        window.cancelAnimationFrame(rafId);

      }

      window.removeEventListener("resize", scheduleReport);
      window.removeEventListener("td:resync-hit-regions", onResyncHitRegions);

      observer.disconnect();

      void Promise.all(unlistenWindowPromises).then((unsubs) => {

        unsubs.forEach((fn) => fn());

      });

    };

  }, [reportHitRects]);



  const handleOrbDragStateChange = useCallback(
    (dragging: boolean) => {
      if (isOrbDraggingRef.current === dragging) {
        return;
      }
      isOrbDraggingRef.current = dragging;
      if (dragging) {
        // 拖拽期间一次性将命中区扩至整屏，避免光标快速移出球体时 Win32 反复切换 WS_EX_TRANSPARENT 引发 DWM 卡顿
        const dpr = window.devicePixelRatio || 1;
        const originX =
          windowOriginRef.current?.x ?? Math.round((window.screenX || 0) * dpr);
        const originY =
          windowOriginRef.current?.y ?? Math.round((window.screenY || 0) * dpr);
        void updateDesktopHitRects([
          {
            x: originX,
            y: originY,
            width: Math.max(1, Math.round(window.innerWidth * dpr)),
            height: Math.max(1, Math.round(window.innerHeight * dpr)),
          },
        ]);
        return;
      }
      reportHitRects();
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(() => {
          if (!isOrbDraggingRef.current) {
            reportHitRects();
          }
        });
      }
    },
    [reportHitRects],
  );

  const handleOrbMoveEnd = useCallback(
    (xPct: number, yPct: number) => {
      setSettings((prev) => {
        const next: DockSettings = {
          ...prev,
          orbPosition: { xPct, yPct },
        };
        void saveSettings(next);
        return next;
      });
    },
    [setSettings],
  );

  // 悬浮球皮肤：从已加载插件里筛出 contributes.orb，并按 settings.orbStyle 解析出可用 id
  const [orbSkins, setOrbSkins] = useState<Array<OrbSkinAssets & { pluginId: string }>>([]);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const loaded = await listPlugins();
        if (cancelled) return;
        const skins = (loaded ?? [])
          .filter((plugin) => Boolean(plugin.orb?.html?.trim()))
          .map((plugin) => ({ ...(plugin.orb as OrbSkinAssets), pluginId: plugin.manifest.id }));
        setOrbSkins(skins);
      } catch {
        if (!cancelled) setOrbSkins([]);
      }
    };
    void load();
    const unlisten = listenPluginsUpdated(() => void load());
    return () => {
      cancelled = true;
      void unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);

  const themeAppearance = useMemo(
    () => resolveThemeAppearance(activeTheme),
    [activeTheme],
  );
  const mechanicalLayout =
    themeAppearance.workspace.layout?.layoutId === "builtin.mechanical-reel";
  const effectiveChrome = useMemo(
    () => resolveEffectiveDesktopChrome(settings.desktopChromeMode, activeTheme),
    [settings.desktopChromeMode, activeTheme],
  );
  const effectiveClock = useMemo(
    () => resolveEffectiveAmbientClock(settings.ambientClock, activeTheme),
    [settings.ambientClock, activeTheme],
  );
  const desktopSafeInsets = useMemo(
    () => ({
      top: effectiveClock ? 116 : MARGIN_MIN,
      bottom: effectiveChrome === "bottom-dock" ? 76 : PAGE_BAR_RESERVE_PX,
      left: MARGIN_MIN,
      right: MARGIN_MIN,
    }),
    [effectiveChrome, effectiveClock],
  );

  const persistedOrbSkinId = useMemo(
    () => resolveOrbSkinId(settings.orbStyle, orbSkins.map((skin) => skin.id)),
    [orbSkins, settings.orbStyle],
  );
  const effectiveOrbSkinId = useMemo(() => {
    if (persistedOrbSkinId === AUTO_ORB_SKIN_ID) {
      const themeOrb = themeAppearance.chrome.orbId;
      if (
        themeOrb &&
        orbSkins.some(
          (skin) =>
            skin.id === themeOrb &&
            (settings.enabledPlugins ?? []).includes(skin.pluginId),
        )
      ) {
        return themeOrb;
      }
      return BUILTIN_ORB_SKIN_ID;
    }
    return persistedOrbSkinId;
  }, [orbSkins, persistedOrbSkinId, settings.enabledPlugins, themeAppearance.chrome.orbId]);
  // 禁用插件不参与渲染：已安装但被禁用的皮肤保留存储值，渲染回退内置（不覆写选择）
  const activeOrbSkin = useMemo(
    () =>
      orbSkins.find(
        (skin) =>
          skin.id === effectiveOrbSkinId &&
          (settings.enabledPlugins ?? []).includes(skin.pluginId),
      ),
    [effectiveOrbSkinId, orbSkins, settings.enabledPlugins],
  );

  // 未命中（插件被卸载/禁用、或旧值 stack/radial-stack）→ 写回内置 id，避免每次启动重复回退
  useEffect(() => {
    if ((settings.orbStyle ?? "") === persistedOrbSkinId) return;
    setSettings((prev) => {
      if ((prev.orbStyle ?? "") === persistedOrbSkinId) return prev;
      const next: DockSettings = { ...prev, orbStyle: persistedOrbSkinId };
      void saveSettings(next);
      return next;
    });
  }, [persistedOrbSkinId, setSettings, settings.orbStyle]);

  // 页名与内置堆叠面板共用同一个存储键，切皮肤不丢名字
  const [orbPageNames, setOrbPageNames] = useState<Record<string, string>>(() => {
    try {
      const raw = window.localStorage.getItem("td_workspace_page_names_v1");
      const parsed = raw ? JSON.parse(raw) : {};
      return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, string>) : {};
    } catch {
      return {};
    }
  });
  const renameOrbPage = useCallback((page: number, name: string) => {
    setOrbPageNames((prev) => {
      const next = { ...prev, [String(page)]: name };
      try {
        window.localStorage.setItem("td_workspace_page_names_v1", JSON.stringify(next));
      } catch {
        // localStorage 不可用时只保留内存态
      }
      return next;
    });
  }, []);

  const visibleCards = allCardsHidden ? [] : cards.filter((c) => !c.hidden);

  const hiddenCards = cards.filter((c) => c.hidden);



  // 翻页几何：是否锁定左侧整理区与左右分界，由当前主题包的 workspace.splitMode 决定；
  // 默认经典主题（organizer-left）保留左栏固定区 + 右侧分页，自由画布/新主题（none）彻底取消分界线
  const splitOrganizerEnabled = themeAppearance.workspace.splitMode !== "none";

  const organizerCandidate = splitOrganizerEnabled
    ? visibleCards.find(
        (card) => card.pluginTypeId === "desktop-organizer",
      )
    : undefined;

  const organizerCard = organizerCandidate &&
    viewportWidth >= organizerCandidate.desktopLayout.xPct * viewportWidth + organizerCandidate.desktopLayout.width + GAP + MIN_STANDARD_CARD_WIDTH + MARGIN_MIN * 2
    ? organizerCandidate : undefined;

  const inferredPaneLeft = organizerCard
    ? organizerCard.desktopLayout.xPct * viewportWidth + organizerCard.desktopLayout.width
    : 0;
  // 显式分页架构以当前整理卡右缘为准；仅未迁移的历史布局保留带越界校验的左栏宽度回退
  const maxValidLeftPane = Math.max(inferredPaneLeft + 64, viewportWidth * 0.6);
  const safeLegacyLeftPane =
    leftPaneWidth > 0 && leftPaneWidth <= maxValidLeftPane
      ? leftPaneWidth
      : inferredPaneLeft;
  const paneLeftPx = organizerCard
    ? organizerCard.desktopLayout.page !== undefined
      ? inferredPaneLeft
      : safeLegacyLeftPane
    : 0;

  const pageWidthPx = Math.max(320, viewportWidth - paneLeftPx);

  const pagedLayout = useMemo(() => {

    const width = Math.max(320, viewportWidth - paneLeftPx);

    const maxIndex = visibleCards.reduce((max, card) => {

      const left = card.desktopLayout.xPct * viewportWidth;

      const index = card.desktopLayout.page ?? (left < paneLeftPx - 0.5 ? 0 : Math.floor((left - paneLeftPx + 0.5) / width));

      return Math.max(max, index);

    }, 0);

    return {
      pageCount: Math.min(MAX_DESKTOP_PAGES, Math.max(maxIndex + 1, explicitPages)),
      offsetFor: () => 0,
    };

  }, [visibleCards, organizerCard, paneLeftPx, viewportWidth, explicitPages]);

  const currentPage = Math.min(page, pagedLayout.pageCount - 1);
  currentPageRef.current = currentPage;
  paneLeftPxRef.current = paneLeftPx;
  pageCountRef.current = pagedLayout.pageCount;

  // 右栏分页几何：每页是独立坐标空间，卡片在页内自由摆放，永远不会叠到左栏上
  const paneWidthPx = Math.max(320, viewportWidth - paneLeftPx);

  const pageIndexOf = useCallback(
    (card: CardInstance): number =>
      resolveCardPage(card, viewportWidth, paneLeftPx, paneWidthPx),
    [viewportWidth, paneLeftPx, paneWidthPx],
  );

  const inPageXOf = useCallback(
    (card: CardInstance): number => {
      const left = card.desktopLayout.xPct * viewportWidth;
      if (card.desktopLayout.page !== undefined) return Math.max(0, left - paneLeftPx);
      if (left < paneLeftPx - 0.5) {
        return 0;
      }
      return Math.max(0, left - paneLeftPx - pageIndexOf(card) * paneWidthPx);
    },
    [viewportWidth, paneLeftPx, paneWidthPx, pageIndexOf],
  );

  const cancelSlideTimers = useCallback(() => {
    if (slideTimerRef.current !== null) {
      window.clearTimeout(slideTimerRef.current);
      slideTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cancelSlideTimers();
      if (hitRectResyncTimerRef.current !== null) {
        window.clearTimeout(hitRectResyncTimerRef.current);
        hitRectResyncTimerRef.current = null;
      }
    };
  }, [cancelSlideTimers]);

  const finishSlide = useCallback(() => {
    cancelSlideTimers();
    isSlidingRef.current = false;
    setIsSliding(false);
    reportHitRects();
  }, [cancelSlideTimers, reportHitRects]);

  /** 统一零延迟丝滑切页入口：单次状态更新直驱 GPU translate3d，快滚自动无缝转向不卡顿 */
  const goToPage = useCallback(
    (targetPage: number, overridePageCount?: number) => {
      const limit = Math.max(1, overridePageCount ?? pagedLayout.pageCount);
      const next = Math.min(limit - 1, Math.max(0, Math.floor(targetPage)));
      const from = currentPageRef.current;
      if (next === from) {
        return false;
      }
      cancelSlideTimers();
      // 热缓存收敛：只保活「目标页 + 刚离开的上一页」，超出上限的最冷页立刻卸载
      setMountedPages(() =>
        Array.from(new Set([next, from]))
          .filter((value) => value >= 0 && value < limit)
          .sort((left, right) => left - right)
          .slice(-MAX_WARM_DESKTOP_PAGES),
      );
      setPage(next);
      currentPageRef.current = next;

      const reducedMotion =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reducedMotion) {
        isSlidingRef.current = false;
        setIsSliding(false);
        return true;
      }

      isSlidingRef.current = true;
      setIsSliding(true);
      // 250ms 兜底结束（略大于 220ms transition），动画完毕立刻撤掉 will-change 并校准一次命中矩形
      slideTimerRef.current = window.setTimeout(() => {
        slideTimerRef.current = null;
        isSlidingRef.current = false;
        setIsSliding(false);
        reportHitRects();
      }, 250);
      return true;
    },
    [pagedLayout.pageCount, cancelSlideTimers, reportHitRects],
  );

  // 闲置淘汰：停留在同一页超过 IDLE_PAGE_EVICT_MS 且仍有离屏页时，收回到只剩当前页
  useEffect(() => {
    if (mountedPages.length <= 1) {
      return;
    }
    const timer = window.setTimeout(() => {
      setMountedPages((prev) =>
        prev.length > 1 && prev.includes(currentPage) ? [currentPage] : prev,
      );
    }, IDLE_PAGE_EVICT_MS);
    return () => window.clearTimeout(timer);
  }, [currentPage, mountedPages]);


  // 页数与左栏宽度持久化
  useEffect(() => {
    window.localStorage.setItem("td_desktop_pages", String(explicitPages));
  }, [explicitPages]);
  useEffect(() => {
    window.localStorage.setItem("td_desktop_left_width", String(leftPaneWidth));
  }, [leftPaneWidth]);

  // 页码持久化：重启后回到上次停留的页
  useEffect(() => {
    window.localStorage.setItem("td_desktop_page", String(currentPage));
  }, [currentPage]);

  // 完全落在左栏固定区内的卡片不参与平移（桌面整理卡本身即为左栏）
  const fixedCardIds = useMemo(
    () =>
      new Set(
        visibleCards
          .filter(
            (card) =>
              paneLeftPx > 0 &&
              (card.desktopLayout.page === undefined || card.id === organizerCard?.id) &&
              card.desktopLayout.xPct * viewportWidth + card.desktopLayout.width <=
                paneLeftPx,
          )
          .map((card) => card.id),
      ),
    [visibleCards, paneLeftPx, organizerCard, viewportWidth],
  );

  const fixedCards = useMemo(
    () => visibleCards.filter((card) => fixedCardIds.has(card.id)),
    [visibleCards, fixedCardIds],
  );

  const pagedCards = useMemo(
    () => visibleCards.filter((card) => !fixedCardIds.has(card.id)),
    [visibleCards, fixedCardIds],
  );
  const currentPageCards = useMemo(
    () => pagedCards.filter((card) => pageIndexOf(card) === currentPage),
    [pagedCards, pageIndexOf, currentPage],
  );

  // 各页卡片摘要：供底部内容页签与左右侧边翻页耳翼直接展示每页藏着什么卡片，避免后面页被遗忘
  const pageSummaries = useMemo<PageSummary[]>(() => {
    const count = pagedLayout.pageCount;
    const buckets: PageSummary[] = Array.from({ length: count }, () => ({
      cards: [],
    }));
    for (const card of pagedCards) {
      const idx = Math.min(count - 1, Math.max(0, pageIndexOf(card)));
      buckets[idx].cards.push({ id: card.id, title: card.title });
    }
    return buckets;
  }, [pagedCards, pagedLayout.pageCount, pageIndexOf]);

  const formatWingPreview = (targetPage: number): string => {
    const list = pageSummaries[targetPage]?.cards ?? [];
    if (list.length === 0) return `第 ${targetPage + 1} 页（空白页）`;
    const names = list.slice(0, 3).map((c) => c.title).join("、");
    return list.length > 3
      ? `第 ${targetPage + 1} 页：${names} 等 ${list.length} 张`
      : `第 ${targetPage + 1} 页：${names}`;
  };

  /** 侧边耳翼或分页栏滚轮切页（180ms 轻量冷却，快滚跟手不吞帧） */
  const handleQuickWheelFlip = useCallback(
    (event: React.WheelEvent) => {
      if (pagedLayout.pageCount <= 1) return;
      const raw =
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
          ? event.deltaX
          : event.deltaY;
      if (!raw) return;
      event.stopPropagation();
      const now = Date.now();
      if (now - lastFlipRef.current < 180) return;
      lastFlipRef.current = now;
      goToPage(currentPageRef.current + Math.sign(raw));
    },
    [pagedLayout.pageCount, goToPage],
  );

  /** 将指定卡片安全移动到目标页的不重叠空位（支持移入新空白页） */
  const handleMoveCardToPage = useCallback(
    (cardId: string, rawTargetPage: number) => {
      const target = cards.find((c) => c.id === cardId);
      if (!target || fixedCardIds.has(cardId)) return;
      const targetPage = Math.max(0, Math.min(MAX_DESKTOP_PAGES - 1, Math.floor(rawTargetPage)));
      const sourcePage = pageIndexOf(target);
      if (targetPage === sourcePage && target.desktopLayout.page !== undefined) return;

      const frame = computeGridFrame(
        { width: viewportWidth, height: viewportHeight },
        desktopSafeInsets,
      );
      const minCol =
        organizerCard && paneLeftPx > 0 ? resolveRightPaneMinCol(frame, paneLeftPx) : 0;
      const colSpan = target.desktopLayout.colSpan ?? pxToSpan(target.desktopLayout.width, 1);
      const rowSpan = target.desktopLayout.rowSpan ?? pxToSpan(target.desktopLayout.height, 1);
      const occupiedOnTarget = pagedCards
        .filter((c) => c.id !== cardId && pageIndexOf(c) === targetPage)
        .map((c) => ({
          x: Math.round(paneLeftPx + inPageXOf(c)),
          y: c.desktopLayout.canvasY ?? Math.round(c.desktopLayout.yPct * viewportHeight),
          width: c.desktopLayout.width,
          height: c.desktopLayout.height,
        }))
        .filter((rect) => rect.width > 0 && rect.height > 0);
      // 分栏模式下在完整视口栅格中占位左栏，避免局部宽度二次扣除安全边距
      if (minCol > 0) {
        const reservedWidth = minCol * PITCH - GAP;
        if (reservedWidth > 0) {
          occupiedOnTarget.push({
            x: frame.originX,
            y: frame.originY,
            width: reservedWidth,
            height: frame.contentHeight,
          });
        }
      }

      const slot = findSmartSlot(
        { width: viewportWidth, height: viewportHeight },
        occupiedOnTarget,
        { width: target.desktopLayout.width, height: target.desktopLayout.height },
        desktopSafeInsets,
      );

      const maxCol = Math.max(minCol, frame.cols - colSpan);
      const maxRow = Math.max(0, frame.rows - rowSpan);
      const nextCol = slot
        ? Math.max(minCol, snapPxToGridCoord(slot.x, frame.originX, maxCol))
        : Math.min(minCol, maxCol);
      const nextRow = slot
        ? snapPxToGridCoord(slot.y, frame.originY, maxRow)
        : 0;
      const nextRect = buildGridDesktopRect(target.desktopLayout, frame, {
        page: targetPage,
        col: nextCol,
        row: nextRow,
        colSpan,
        rowSpan,
      });

      const nextPageCount = Math.max(pagedLayout.pageCount, explicitPages, targetPage + 1);
      if (nextPageCount > explicitPages) {
        setExplicitPages(nextPageCount);
      }

      handleUpdateLayout(cardId, nextRect, true);
      goToPage(targetPage, nextPageCount);
    },
    [
      cards,
      desktopSafeInsets,
      fixedCardIds,
      pageIndexOf,
      organizerCard,
      paneLeftPx,
      viewportWidth,
      viewportHeight,
      pagedCards,
      inPageXOf,
      pagedLayout.pageCount,
      explicitPages,
      handleUpdateLayout,
      goToPage,
    ],
  );

  /** 删除任意空白页（不再局限最后一页，后面页的卡片自动前移补齐） */
  const canRemoveCurrentPage =
    pagedLayout.pageCount > 1 && currentPageCards.length === 0;

  const handleRemoveCurrentEmptyPage = useCallback(() => {
    if (!canRemoveCurrentPage) return;
    const removed = currentPage;
    const nextCount = Math.max(1, pagedLayout.pageCount - 1);
    const shifted = shiftCardsAfterPageRemoval(
      cards,
      removed,
      viewportWidth,
      paneLeftPx,
      paneWidthPx,
      fixedCardIds,
      viewportHeight,
    );
    if (shifted) {
      handleBatchUpdateCards(shifted, "card_change");
    }
    setExplicitPages(nextCount);
    setMountedPages((prev) => prev.filter((p) => p < nextCount));
    const target = Math.max(0, Math.min(removed, nextCount - 1));
    if (target !== removed) {
      goToPage(target, nextCount);
    }
  }, [
    canRemoveCurrentPage,
    currentPage,
    pagedLayout.pageCount,
    cards,
    viewportWidth,
    viewportHeight,
    paneLeftPx,
    paneWidthPx,
    fixedCardIds,
    handleBatchUpdateCards,
    goToPage,
  ]);

  /** 拖拽卡片靠近左右边缘停留触发自动翻页（支持拖到最后一页右边缘自动开新页） */
  const handleDragEdgeFlip = useCallback(
    (direction: -1 | 1): boolean => {
      const next = currentPageRef.current + direction;
      if (next < 0 || next >= MAX_DESKTOP_PAGES) return false;
      const nextCount = Math.max(pagedLayout.pageCount, explicitPages, next + 1);
      if (nextCount > explicitPages) {
        setExplicitPages(nextCount);
      }
      return goToPage(next, nextCount);
    },
    [pagedLayout.pageCount, explicitPages, goToPage],
  );



  // 拖拽实时碰撞避让与跨页调度：拖动中基于基准快照实时推演邻居让位，本页挤不下则松手弹回原位；缩放保持单卡硬阻挡不推散整页
  const handlePagedUpdateLayout = useCallback(
    (cardId: string, layout: DesktopRect, persist: boolean) => {
      const activeSession =
        dragSessionRef.current?.cardId === cardId ? dragSessionRef.current : null;
      const baseCards = activeSession?.baseCards ?? cards;
      const source = baseCards.find((card) => card.id === cardId);
      if (!source) {
        handleUpdateLayout(cardId, layout, persist);
        return;
      }

      const sizeChanged =
        source.desktopLayout.width !== layout.width ||
        source.desktopLayout.height !== layout.height;
      if (!persist && sizeChanged) {
        resizingCardIdsRef.current.add(cardId);
      }
      const resizing =
        activeSession?.isResizing || sizeChanged || resizingCardIdsRef.current.has(cardId);
      if (persist) {
        resizingCardIdsRef.current.delete(cardId);
      }

      // 分栏模式下拖动左栏整理卡本身（右栏整体跟随平移）或正在调整卡片尺寸（已在 CardShell 硬阻挡）：走单卡更新
      if ((cardId === organizerCard?.id && splitOrganizerEnabled) || resizing) {
        if (persist) {
          dragSessionRef.current = null;
          setDraggingCardId(null);
          setDragInvalidCardId(null);
        }
        handleUpdateLayout(cardId, layout, persist);
        return;
      }

      // 首次进入拖拽会话时记录干净的基准快照，确保后续帧拖走再拖回时邻居精准归位
      let session = activeSession;
      if (!session) {
        session = {
          cardId,
          baseCards: cards,
          basePage: pageIndexOf(source),
          baseExplicitPages: explicitPages,
          isResizing: false,
          invalid: false,
        };
        if (!persist) {
          dragSessionRef.current = session;
          setDraggingCardId(cardId);
        }
      }

      const frame = computeGridFrame(
        { width: viewportWidth, height: viewportHeight },
        desktopSafeInsets,
      );
      const isFixedMoved = fixedCardIds.has(cardId);
      const minCol =
        !isFixedMoved && paneLeftPx > 0
          ? resolveRightPaneMinCol(frame, paneLeftPx)
          : 0;
      const minScreenX = frame.originX + minCol * PITCH;
      const maxScreenX = Math.max(
        minScreenX,
        frame.originX + frame.contentWidth - layout.width,
      );

      const activePage = layout.page ?? currentPageRef.current;
      const screenX = layout.xPct * viewportWidth;
      let nextPage = activePage;
      if (persist && !isFixedMoved) {
        if (
          screenX + layout.width > viewportWidth + 32 &&
          activePage + 1 < MAX_DESKTOP_PAGES
        ) {
          nextPage = activePage + 1;
        } else if (screenX < paneLeftPx - 32 && activePage > 0) {
          nextPage = activePage - 1;
        }
      }

      const clampedScreenX =
        nextPage > activePage
          ? minScreenX
          : nextPage < activePage
            ? maxScreenX
            : Math.min(maxScreenX, Math.max(minScreenX, screenX));

      const normalizedDesired: DesktopRect = {
        ...layout,
        page: nextPage,
        xPct: Number((clampedScreenX / viewportWidth).toFixed(6)),
      };

      const resolved = resolveDragCollision(
        session.baseCards,
        cardId,
        normalizedDesired,
        { width: viewportWidth, height: viewportHeight },
        {
          targetPage: nextPage,
          safeInsets: desktopSafeInsets,
          fixedCardIds,
          paneLeftPx,
          pageWidthPx,
          updateViewportProfile: persist,
        },
      );

      const scheduleHitRectResync = () => {
        if (hitRectResyncTimerRef.current !== null) {
          window.clearTimeout(hitRectResyncTimerRef.current);
        }
        // 等待邻居平滑让位过渡动画（200ms）结束，补报一次精确命中矩形，避免鼠标穿透区域滞后
        hitRectResyncTimerRef.current = window.setTimeout(() => {
          hitRectResyncTimerRef.current = null;
          reportHitRects();
        }, 230);
      };

      if (resolved.ok) {
        session.invalid = false;
        setDragInvalidCardId((prev) => (prev === cardId ? null : prev));

        if (!persist) {
          handlePreviewCardsLayout(resolved.cards);
          return;
        }

        const nextPageCount = Math.max(
          pagedLayout.pageCount,
          explicitPages,
          nextPage + 1,
        );
        if (nextPageCount > explicitPages) {
          setExplicitPages(nextPageCount);
        }
        if (nextPage !== currentPageRef.current) {
          goToPage(nextPage, nextPageCount);
        }

        dragSessionRef.current = null;
        setDraggingCardId(null);
        setDragInvalidCardId(null);
        handleCommitCardsLayout(resolved.cards, "manual_drag");
        scheduleHitRectResync();
        return;
      }

      // 本页实在挤不下：拖动中保持邻居在原位并标红提示，松手瞬间弹回拖动前原位且不写盘
      session.invalid = true;
      if (!persist) {
        setDragInvalidCardId(cardId);
        const invalidPreview = session.baseCards.map((item) =>
          item.id === cardId
            ? { ...item, desktopLayout: normalizedDesired }
            : item,
        );
        handlePreviewCardsLayout(invalidPreview);
        return;
      }

      const rollbackCards = session.baseCards;
      const rollbackPage = session.basePage;
      const rollbackExplicitPages = session.baseExplicitPages;
      dragSessionRef.current = null;
      setDraggingCardId(null);
      setDragInvalidCardId(null);
      setExplicitPages(rollbackExplicitPages);
      if (rollbackPage !== currentPageRef.current) {
        goToPage(rollbackPage, rollbackExplicitPages);
      }
      handleCommitCardsLayout(rollbackCards, "manual_drag", { rollback: true });
      scheduleHitRectResync();
    },
    [
      cards,
      desktopSafeInsets,
      explicitPages,
      fixedCardIds,
      goToPage,
      handleCommitCardsLayout,
      handlePreviewCardsLayout,
      handleUpdateLayout,
      organizerCard,
      pageIndexOf,
      pageWidthPx,
      pagedLayout.pageCount,
      paneLeftPx,
      reportHitRects,
      splitOrganizerEnabled,
      viewportHeight,
      viewportWidth,
    ],
  );

  // 右下角缩放硬阻挡：计算当前缩放卡在同页邻居约束下的最大合法跨度（单轴独立卡停，不推散其他卡片）
  const resolveResizeBounds = useCallback(
    (
      cardId: string,
      prevSpan: { colSpan: number; rowSpan: number },
      desiredSpan: { colSpan: number; rowSpan: number },
      limits: {
        minSpan: { colSpan: number; rowSpan: number };
        maxSpan: { colSpan: number; rowSpan: number };
      },
    ) => {
      const target = cards.find((c) => c.id === cardId);
      if (!target) {
        return desiredSpan;
      }
      const frame = computeGridFrame(
        { width: viewportWidth, height: viewportHeight },
        desktopSafeInsets,
      );
      const isFixedTarget = fixedCardIds.has(cardId);
      const minCol =
        !isFixedTarget && paneLeftPx > 0
          ? resolveRightPaneMinCol(frame, paneLeftPx)
          : 0;
      const targetPage = pageIndexOf(target);
      const originBox = extractCardGridBox(target, frame, {
        minCol: isFixedTarget ? 0 : minCol,
        maxColExclusive: frame.cols,
        paneLeftPx,
        pageWidthPx,
      });

      const peerBoxes = visibleCards
        .filter((item) => {
          if (item.id === cardId) return false;
          if (!isFixedTarget && fixedCardIds.has(item.id)) return false;
          return pageIndexOf(item) === targetPage;
        })
        .map((item) =>
          extractCardGridBox(item, frame, {
            minCol: fixedCardIds.has(item.id) ? 0 : minCol,
            maxColExclusive: frame.cols,
            paneLeftPx,
            pageWidthPx,
          }),
        );

      return clampResizeAgainstPeers({
        origin: { col: originBox.col, row: originBox.row },
        prevSpan,
        desiredSpan,
        minSpan: limits.minSpan,
        maxSpan: limits.maxSpan,
        peers: peerBoxes,
      });
    },
    [
      cards,
      desktopSafeInsets,
      fixedCardIds,
      pageIndexOf,
      pageWidthPx,
      paneLeftPx,
      viewportHeight,
      viewportWidth,
      visibleCards,
    ],
  );



  // 页数收缩后把页码状态归一，避免卡片/整理卡变动后跳回旧页

  useEffect(() => {

    setPage((prev) => Math.min(prev, pagedLayout.pageCount - 1));

  }, [pagedLayout.pageCount]);



  // 触控板横滑增量累加（180ms 窗口累计 > 40px）+ 340ms 冷却；支持 Alt+1~4 直达、鼠标侧键与 Shift/Alt+滚轮翻页
  useEffect(() => {
    const pageCount = pagedLayout.pageCount;
    if (pageCount <= 1) {
      return;
    }

    const onWheel = (event: WheelEvent) => {
      const delta =
        event.shiftKey || event.altKey ? event.deltaY : event.deltaX;
      if (!Number.isFinite(delta) || delta === 0) {
        return;
      }
      const now = Date.now();
      if (now - lastFlipRef.current < 180) {
        wheelAccumRef.current = { sum: 0, lastAt: now };
        return;
      }
      if (now - wheelAccumRef.current.lastAt > 180) {
        wheelAccumRef.current.sum = 0;
      }
      wheelAccumRef.current.lastAt = now;
      wheelAccumRef.current.sum += delta;

      if (Math.abs(wheelAccumRef.current.sum) <= 40) {
        return;
      }
      const step = Math.sign(wheelAccumRef.current.sum);
      wheelAccumRef.current.sum = 0;
      lastFlipRef.current = now;
      goToPage(currentPageRef.current + step, pageCount);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isNativeContextMenuOpen()) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey) {
        const digit = Number(event.key);
        if (digit >= 1 && digit <= pageCount) {
          event.preventDefault();
          goToPage(digit - 1, pageCount);
          return;
        }
      }
      if (event.key === "ArrowRight" || event.key === "PageDown") {
        goToPage(currentPageRef.current + 1, pageCount);
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        goToPage(currentPageRef.current - 1, pageCount);
      }
    };

    // 鼠标大拇指侧键（Back=3 / Forward=4）直接切上/下一页，并拦截 WebView2 默认历史导航
    const onMouseUp = (event: MouseEvent) => {
      if (event.button === 3) {
        event.preventDefault();
        goToPage(currentPageRef.current - 1, pageCount);
      } else if (event.button === 4) {
        event.preventDefault();
        goToPage(currentPageRef.current + 1, pageCount);
      }
    };

    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [pagedLayout.pageCount, goToPage]);

  /** 右栏空白桌面/缝隙的 Rust 底层滚轮事件接入（仅在右栏区域且多页时触发，左栏互不干扰；用 ref 读取坐标防拖动整理卡时频繁重绑 IPC） */
  const blankWheelEnabled = pagedLayout.pageCount > 1 && !allCardsHidden;
  useEffect(() => {
    if (!blankWheelEnabled) {
      return;
    }
    const unlistenPromise = listenEvent("desktop:blank-wheel", (payload) => {
      const pageCount = pageCountRef.current;
      if (pageCount <= 1) return;
      const data = payload as {
        delta?: number;
        screenX?: number;
      } | null;
      const delta = Number(data?.delta ?? 0);
      if (!Number.isFinite(delta) || delta === 0) return;

      const curPaneLeft = paneLeftPxRef.current;
      if (curPaneLeft > 0 && typeof data?.screenX === "number") {
        const dpr = window.devicePixelRatio || 1;
        const originX =
          windowOriginRef.current?.x ?? Math.round((window.screenX || 0) * dpr);
        const logicalX = (data.screenX - originX) / dpr;
        if (logicalX < curPaneLeft) return;
      }

      const now = Date.now();
      if (now - lastFlipRef.current < 180) {
        wheelAccumRef.current = { sum: 0, lastAt: now };
        return;
      }
      if (now - wheelAccumRef.current.lastAt > 180) {
        wheelAccumRef.current.sum = 0;
      }
      wheelAccumRef.current.lastAt = now;
      wheelAccumRef.current.sum += delta;
      if (Math.abs(wheelAccumRef.current.sum) <= 40) return;

      const step = Math.sign(wheelAccumRef.current.sum);
      wheelAccumRef.current.sum = 0;
      lastFlipRef.current = now;
      goToPage(currentPageRef.current + step, pageCount);
    });
    return () => {
      void unlistenPromise.then((fn) => fn());
    };
  }, [blankWheelEnabled, goToPage]);

  /** 桥接 Rust 底层全局外部点击事件（穿透空白桌面 / 上层应用窗口），换算视口逻辑坐标后广播给已展开的桌面弹出菜单 */
  useEffect(() => {
    const unlistenPromise = listenEvent("desktop:outside-click", (payload) => {
      const data = payload as {
        screenX?: number;
        screenY?: number;
        occluded?: boolean;
      } | null;
      const dpr = window.devicePixelRatio || 1;
      const originX =
        windowOriginRef.current?.x ?? Math.round((window.screenX || 0) * dpr);
      const originY =
        windowOriginRef.current?.y ?? Math.round((window.screenY || 0) * dpr);
      const clientX =
        typeof data?.screenX === "number"
          ? (data.screenX - originX) / dpr
          : Number.NaN;
      const clientY =
        typeof data?.screenY === "number"
          ? (data.screenY - originY) / dpr
          : Number.NaN;
      const detail: DesktopOutsideClickDetail = {
        clientX,
        clientY,
        occluded: Boolean(data?.occluded),
      };
      window.dispatchEvent(
        new CustomEvent<DesktopOutsideClickDetail>(DESKTOP_OUTSIDE_CLICK_EVENT, {
          detail,
        }),
      );
    });
    return () => {
      void unlistenPromise.then((fn) => fn());
    };
  }, []);

  /** 右栏卡片区智能滚轮：标题栏直接翻页；无内部滚动条的卡片内容区让渡给翻页；有内部滚动条的卡片严格不抢滚轮 */
  const handlePagedLayerWheel = useCallback(
    (event: React.WheelEvent<HTMLDivElement>) => {
      const pageCount = pagedLayout.pageCount;
      if (
        pageCount <= 1 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      if (event.deltaY === 0 || Math.abs(event.deltaY) < Math.abs(event.deltaX)) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('[data-hit-region="modal"]')) {
        return;
      }
      if (target.closest("input, textarea, select, [contenteditable=true]")) {
        return;
      }

      const inHeader = Boolean(target.closest("header"));
      if (!inHeader) {
        const cardSection = target.closest<HTMLElement>("[data-card-id]");
        if (cardSection) {
          let node: HTMLElement | null = target;
          while (node && node !== cardSection) {
            const overflowY = window.getComputedStyle(node).overflowY;
            if (
              (overflowY === "auto" || overflowY === "scroll") &&
              node.scrollHeight > node.clientHeight + 2
            ) {
              // 卡片内部有真实滚动空间：绝不抢滚轮，防止浏览长列表时误翻页
              return;
            }
            node = node.parentElement;
          }
        }
      }

      event.stopPropagation();
      const now = Date.now();
      if (now - lastFlipRef.current < 180) {
        wheelAccumRef.current = { sum: 0, lastAt: now };
        return;
      }
      if (now - wheelAccumRef.current.lastAt > 180) {
        wheelAccumRef.current.sum = 0;
      }
      wheelAccumRef.current.lastAt = now;
      wheelAccumRef.current.sum += event.deltaY;
      if (Math.abs(wheelAccumRef.current.sum) <= 40) {
        return;
      }
      const step = Math.sign(wheelAccumRef.current.sum);
      wheelAccumRef.current.sum = 0;
      lastFlipRef.current = now;
      goToPage(currentPageRef.current + step, pageCount);
    },
    [pagedLayout.pageCount, goToPage],
  );

  // 仅在非滑动静止态同步一次命中矩形，避免动画首帧同步回流打断 GPU 帧率
  useEffect(() => {
    if (!isSlidingRef.current) {
      reportHitRects();
    }
  }, [currentPage, reportHitRects]);



  // 计算每张桌面卡片当前层级栈（[20 .. 65]，严格低于悬浮球 70 与弹窗 80）

  const resolvedZOrder = useMemo(() => {

    const existingSet = new Set(cards.map((c) => c.id));

    const ordered = cardZOrder.filter((id) => existingSet.has(id));

    const orderedSet = new Set(ordered);

    for (const c of cards) {

      if (!orderedSet.has(c.id)) {

        ordered.push(c.id);

      }

    }

    return ordered;

  }, [cardZOrder, cards]);



  const bringToFront = useCallback(

    (cardId: string) => {

      setCardZOrder((prev) => {

        const current = prev.filter((id) => cards.some((c) => c.id === id));

        for (const c of cards) {

          if (!current.includes(c.id)) {

            current.push(c.id);

          }

        }

        if (current[current.length - 1] === cardId) {

          return prev;

        }

        const next = [...current.filter((id) => id !== cardId), cardId];

        try {

          window.localStorage.setItem(CARD_Z_ORDER_KEY, JSON.stringify(next));

        } catch {

          // 忽略受限存储异常

        }

        return next;

      });

    },

    [cards],

  );



  // 沙箱 iframe 内点击不会冒泡至父窗体 mousedown，通过窗口失焦检测 activeElement iframe 实现同步置顶

  useEffect(() => {

    const handleWindowBlur = () => {

      const activeEl = document.activeElement;

      if (activeEl instanceof HTMLIFrameElement) {

        const hostSection = activeEl.closest<HTMLElement>("[data-card-id]");

        const targetCardId = hostSection?.dataset.cardId;

        if (targetCardId) {

          bringToFront(targetCardId);

        }

      }

    };

    window.addEventListener("blur", handleWindowBlur);

    return () => window.removeEventListener("blur", handleWindowBlur);

  }, [bringToFront]);



  // 布局调整提醒条 5.5 秒后自动收起（鼠标悬停时暂停计时）

  useEffect(() => {

    if (!layoutNotice || toastHovered) {

      return;

    }

    const timer = window.setTimeout(() => {

      dismissLayoutNotice();

    }, 5500);

    return () => window.clearTimeout(timer);

  }, [dismissLayoutNotice, layoutNotice, toastHovered]);



  const handleShapedHitChange = useCallback(
    (cardId: string, shapes: RelativeHitShape[]) => {
      if (shapes.length === 0) {
        shapedHitByCardRef.current.delete(cardId);
      } else {
        shapedHitByCardRef.current.set(cardId, shapes);
      }
      reportHitRects();
    },
    [reportHitRects],
  );

  const cardLayerValue = useMemo(() => {
    const rankMap = new Map(resolvedZOrder.map((id, idx) => [id, idx]));
    return {
      getCardZIndex: (cardId: string) => {
        const rank = rankMap.get(cardId);
        return rank === undefined ? 20 : 20 + Math.min(rank, 45);
      },
      bringToFront,
      paneLeftPx,
      safeInsets: desktopSafeInsets,
      draggingCardId,
      dragInvalidCardId,
      pageCount: pagedLayout.pageCount,
      maxPages: MAX_DESKTOP_PAGES,
      currentPage,
      isFixedCard: (cardId: string) => fixedCardIds.has(cardId),
      onMoveCardToPage: handleMoveCardToPage,
      onDragEdgeHint: setDragEdgeHint,
      onDragEdgeFlip: handleDragEdgeFlip,
      onShapedHitChange: handleShapedHitChange,
      resolveResizeBounds,
    };
  }, [
    bringToFront,
    resolvedZOrder,
    paneLeftPx,
    desktopSafeInsets,
    draggingCardId,
    dragInvalidCardId,
    pagedLayout.pageCount,
    currentPage,
    fixedCardIds,
    handleMoveCardToPage,
    handleDragEdgeFlip,
    handleShapedHitChange,
    resolveResizeBounds,
  ]);



  // 胶囊里点「打开来源」：置顶并丝滑翻页到来源卡（兼容显式分页与旧横向坐标）
  useEffect(() => {
    const unlisten = listenCardReveal(({ cardId }) => {
      const target = cards.find((c) => c.id === cardId);
      if (!target) {
        return;
      }
      bringToFront(target.id);
      if (fixedCardIds.has(target.id)) {
        return;
      }
      const targetPage = pageIndexOf(target);
      if (targetPage !== currentPageRef.current) {
        goToPage(targetPage);
      }
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [cards, fixedCardIds, pageIndexOf, bringToFront, goToPage]);



  // 新建卡片直接按当前页右栏安全区寻位；当前页放不下时自动流转到下一页并平滑切换过去
  const handleCreateCardOnPage = useCallback(
    (draft: Parameters<typeof handleCreateCard>[0]) => {
      const bounds = {
        minX: organizerCard ? paneLeftPx + GAP : 0,
        maxRight: viewportWidth,
        page: currentPage,
        legacyPageWidth: pageWidthPx,
        paneLeft: paneLeftPx,
      };
      const created = handleCreateCard(draft, bounds);
      if (!created) return false;
      if (created.page !== undefined) {
        const nextCount = Math.max(pagedLayout.pageCount, explicitPages, created.page + 1);
        if (nextCount > explicitPages) {
          setExplicitPages(nextCount);
        }
        if (created.page !== currentPageRef.current) {
          goToPage(created.page, nextCount);
        }
      }
      return true;
    },
    [
      currentPage,
      explicitPages,
      goToPage,
      handleCreateCard,
      organizerCard,
      pageWidthPx,
      pagedLayout.pageCount,
      paneLeftPx,
      viewportWidth,
    ],
  );

  const hasArmedThemeSwitchRef = useRef(false);
  const prevThemeForSwitchRef = useRef<LoadedTheme | null>(null);

  useEffect(() => {
    if (!workspaceReady) {
      return;
    }
    if (!hasArmedThemeSwitchRef.current) {
      hasArmedThemeSwitchRef.current = true;
      prevThemeForSwitchRef.current = activeTheme;
      return;
    }
    const prevTheme = prevThemeForSwitchRef.current;
    prevThemeForSwitchRef.current = activeTheme;
    if (!prevTheme || prevTheme.id === activeTheme.id) {
      return;
    }
    setLeftPaneWidth(0);
    const hasClockTemplate = plugins.some(
      (plugin) =>
        settings.enabledPlugins.includes(plugin.manifest.id) &&
        plugin.manifest.contributes.cardTypes?.some(
          (ct) => ct.typeId === "desktop-clock",
        ),
    );
    const arrangedCount = handleSwitchThemeLayout({
      prevTheme: {
        id: prevTheme.id,
        name: prevTheme.name,
        layoutId: prevTheme.workspace?.layout?.layoutId,
      },
      nextTheme: activeTheme,
      safeInsets: desktopSafeInsets,
      ensureClockCard: hasClockTemplate,
    });
    if (arrangedCount !== null) {
      setExplicitPages(arrangedCount);
      if (currentPageRef.current >= arrangedCount) {
        goToPage(arrangedCount - 1, arrangedCount);
      }
    }
  }, [
    workspaceReady,
    activeTheme,
    desktopSafeInsets,
    goToPage,
    handleSwitchThemeLayout,
    plugins,
    settings.enabledPlugins,
  ]);

  const allCardsCollapsed = useMemo(
    () => visibleCards.length > 0 && visibleCards.every((card) => Boolean(card.collapsed)),
    [visibleCards],
  );

  const handleToggleCollapseAll = useCallback(() => {
    const nextCollapsed = !allCardsCollapsed;
    const next = cards.map((card) =>
      card.hidden ? card : { ...card, collapsed: nextCollapsed },
    );
    handleBatchUpdateCards(next, "card_change");
  }, [allCardsCollapsed, cards, handleBatchUpdateCards]);

  const handleToggleAmbientClock = useCallback(() => {
    const nextClock: DockSettings["ambientClock"] = effectiveClock ? "off" : "on";
    setSettings((prev) => {
      const next: DockSettings = { ...prev, ambientClock: nextClock };
      void saveSettings(next);
      return next;
    });
  }, [effectiveClock, setSettings]);

  // 恢复隐藏卡片时若自动流转到了其他页，同步翻过去方便立刻看到
  const handleRestoreCardOnPage = useCallback(
    (cardId: string) => {
      const restored = handleRestoreCard(cardId);
      if (restored?.page !== undefined) {
        const nextCount = Math.max(pagedLayout.pageCount, explicitPages, restored.page + 1);
        if (nextCount > explicitPages) {
          setExplicitPages(nextCount);
        }
        if (restored.page !== currentPageRef.current) {
          goToPage(restored.page, nextCount);
        }
      }
    },
    [explicitPages, goToPage, handleRestoreCard, pagedLayout.pageCount],
  );

  // 响应 Command Bar「在 AI 卡片中继续」：通过 ref 读取最新卡片列表与分页函数，避免退订重订丢事件
  const aiCardsRef = useRef(cards);
  aiCardsRef.current = cards;
  const aiPageIndexOfRef = useRef(pageIndexOf);
  aiPageIndexOfRef.current = pageIndexOf;
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    listenAiOpenSession((payload) => {
      if (!payload?.sessionId) {
        return;
      }
      const existing = aiCardsRef.current.find(
        (card) => card.pluginTypeId === "ai-assistant",
      );
      if (existing) {
        setPendingAiSessionId(payload.sessionId);
        if (existing.hidden) {
          handleRestoreCardOnPage(existing.id);
        } else {
          const targetPage = aiPageIndexOfRef.current(existing);
          if (targetPage !== currentPageRef.current) {
            goToPage(
              targetPage,
              Math.max(pagedLayout.pageCount, explicitPages, targetPage + 1),
            );
          }
        }
        return;
      }
      if (!payload.autoCreate) {
        return;
      }
      setPendingAiSessionId(payload.sessionId);
      handleCreateCardOnPage({
        kind: "plugin",
        title: "AI 助手",
        pluginTypeId: "ai-assistant",
        defaultSize: { width: 384, height: 480 },
        unique: true,
      });
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // 非 Tauri 测试环境静默跳过
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [explicitPages, goToPage, handleCreateCardOnPage, handleRestoreCardOnPage, pagedLayout.pageCount]);

  // 下发给卡片的令牌：主题令牌 + 字体相关运行时时令
  // 沙箱插件在独立 iframe 里拿不到宿主 :root，只能靠这里一并下发字体族与缩放
  const runtimeThemeTokens = useMemo(
    () => ({
      ...activeTheme.tokens,
      ...buildRuntimeFontTokens(settings.fontFamily, settings.fontScale),
    }),
    [activeTheme, settings.fontFamily, settings.fontScale],
  );

  const renderDesktopCard = (card: CardInstance) => (

    <CardContent

      key={card.id}

      card={card}

      plugins={plugins}

      enabledPluginIds={settings.enabledPlugins}

      dockEdge={settings.dockEdge}

      themeTokens={runtimeThemeTokens}

      layoutLocked={settings.layoutLocked}

      singleClickOpen={Boolean(settings.singleClickOpen)}

      onUpdateCard={(updated) => {
        const source = cards.find((item) => item.id === updated.id);
        handleUpdateCard({ ...updated, desktopLayout: source?.desktopLayout ?? updated.desktopLayout });
      }}

      onUpdateLayout={handlePagedUpdateLayout}

      onDeleteCard={handleDeleteCard}

    />

  );



  /** 渲染单个分页槽位（首屏懒挂载、访问过即保活，配合 contain 隔离重排，快滚 0 卡顿） */
  const renderPageSlot = (slotPage: number) => {
    const isActive = slotPage === currentPage;
    const isMounted = isActive || mountedPages.includes(slotPage);
    const slotCards = isMounted
      ? pagedCards.filter((card) => pageIndexOf(card) === slotPage)
      : [];
    const showEmptyGuide =
      isMounted &&
      !allCardsHidden &&
      slotCards.length === 0 &&
      pagedLayout.pageCount > 1;
    const slotWidthPx = Math.round(pageWidthPx);

    return (
      <div
        key={`page-slot-${slotPage}`}
        data-page-slot={slotPage}
        data-page-active={isActive ? "true" : "false"}
        aria-hidden={isActive ? undefined : true}
        className="relative h-full shrink-0"
        style={{
          width: `${slotWidthPx}px`,
          pointerEvents: isActive ? "auto" : "none",
          // 静止时隐藏非当前页：不再参与合成与绘制；滑动期间统一恢复可见避免进场闪烁
          visibility: isActive || isSliding ? "visible" : "hidden",
          contain: isActive ? "layout style" : "layout style paint",
        }}
      >
        {slotCards.map((card) =>
          renderDesktopCard({
            ...card,
            desktopLayout: {
              ...card.desktopLayout,
              xPct: Number(
                ((paneLeftPx + inPageXOf(card)) / viewportWidth).toFixed(6),
              ),
            },
          }),
        )}
        {showEmptyGuide && (
          <div className="absolute inset-0 flex items-center justify-center pb-14 pointer-events-none">
            <div
              data-testid="empty-page-guide"
              data-hit-region={isActive ? "card" : undefined}
              className="pointer-events-auto max-w-[300px] rounded-2xl border border-dashed td-border-soft td-surface px-5 py-4 text-center shadow-sm"
            >
              <div className="text-xs font-semibold text-[var(--td-text-primary)]">
                第 {slotPage + 1} 页为空白页
              </div>
              <p className="mt-1 text-[0.6875rem] leading-relaxed text-[var(--td-text-muted)]">
                点击下方添加新卡片，或从其他页卡片的「⋯」菜单 / 拖到屏幕边缘移入
              </p>
              <div className="mt-3 flex items-center justify-center gap-2">
                <button
                  type="button"
                  data-testid="empty-page-add-card"
                  onClick={() => setGalleryOpen(true)}
                  className="px-3 py-1.5 rounded-xl bg-[var(--td-accent)] text-white text-[0.6875rem] font-medium hover:brightness-110 transition-[filter,opacity] duration-150 cursor-pointer"
                >
                  ＋ 添加卡片
                </button>
                {canRemoveCurrentPage && slotPage === currentPage && (
                  <button
                    type="button"
                    data-testid="empty-page-delete"
                    onClick={handleRemoveCurrentEmptyPage}
                    className="px-3 py-1.5 rounded-xl border td-border-soft td-surface-hover text-[0.6875rem] text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] transition-colors cursor-pointer"
                  >
                    删除空白页
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  const trackSlotWidthPx = Math.round(pageWidthPx);
  const trackTranslateX = -currentPage * trackSlotWidthPx;
  const pageCardCounts = useMemo(
    () => pageSummaries.map((item) => item.cards.length),
    [pageSummaries],
  );
  // 堆叠面板的真实布局缩略图：与 pageCardCounts 同序，坐标系 100×62（与 FloatingStack.css 的 .fs-preview 比例一致）
  const stackPageThumbs = useMemo<PageThumb[]>(() => {
    const usableW = Math.max(240, pageWidthPx);
    const usableH = Math.max(200, viewportHeight - PAGE_BAR_RESERVE_PX);
    const rectsByPage = Array.from({ length: pagedLayout.pageCount }, (_, pIdx) =>
      pagedCards
        .filter((card) => pageIndexOf(card) === pIdx)
        .map((card) => ({
          x: (inPageXOf(card) / usableW) * 100,
          y: ((card.desktopLayout.canvasY ?? card.desktopLayout.yPct * viewportHeight) / usableH) * 100,
          width: (card.desktopLayout.width / usableW) * 100,
          height: (card.desktopLayout.height / usableH) * 100,
        })),
    );
    return pageThumbnails(rectsByPage, { width: 100, height: 62, padding: 4 });
  }, [
    pagedLayout.pageCount,
    pagedCards,
    pageIndexOf,
    inPageXOf,
    pageWidthPx,
    viewportHeight,
  ]);

  const orbSkinData = useMemo(
    () => ({
      pages: stackPageThumbs.map((thumb, index) => ({
        index,
        name: orbPageNames[String(index)]?.trim() || `工作区 ${index + 1}`,
        cardCount: pageCardCounts[index] ?? 0,
        thumb,
      })),
      currentPage,
      explicitPages,
      allCardsHidden,
    }),
    [allCardsHidden, currentPage, explicitPages, orbPageNames, pageCardCounts, stackPageThumbs],
  );

  const handleOrbSkinAction = useCallback(
    (action: string) => {
      switch (action) {
        case "new-card":
          setGalleryOpen(true);
          break;
        case "cycle-theme":
          handleCycleTheme();
          break;
        case "toggle-hide-all":
          setAllCardsHidden((prev) => !prev);
          break;
        case "toggle-collapse-all":
          handleToggleCollapseAll();
          break;
        case "toggle-ambient":
          handleToggleAmbientClock();
          break;
        case "open-settings":
          void openSettingsWindow();
          break;
        default:
          break;
      }
    },
    [
      handleCycleTheme,
      handleToggleAmbientClock,
      handleToggleCollapseAll,
    ],
  );

  return (
    <main
      ref={canvasRef}
      data-window="desktop"
      className="relative w-screen h-screen overflow-hidden bg-transparent select-none"
    >
      {themeAppearance.ambient.scrim && (
        <div
          data-testid="ambient-scrim"
          aria-hidden="true"
          style={{
            background:
              "radial-gradient(ellipse at center, transparent 48%, rgb(15 23 42 / 0.28) 100%)",
          }}
          className="fixed inset-0 z-[5] pointer-events-none"
        />
      )}

      <AmbientClock
        visible={effectiveClock}
        styleMode={themeAppearance.ambient.clockStyle}
      />
      {viewportError && (
        <div
          role="alert"
          data-hit-region="modal"
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[90] max-w-[90vw] rounded-xl border td-border-soft td-modal-surface px-4 py-3 text-sm text-[var(--td-text-primary)]"
        >
          {viewportError}
        </div>
      )}

      <TodoSourcesProvider cards={cards}>
        {mechanicalLayout ? (
          <MechanicalReelStage
            cards={cards}
            viewportWidth={viewportWidth}
            viewportHeight={viewportHeight}
            plugins={plugins}
            enabledPluginIds={settings.enabledPlugins}
            dockEdge={settings.dockEdge}
            themeTokens={runtimeThemeTokens}
            layoutLocked={settings.layoutLocked}
            singleClickOpen={Boolean(settings.singleClickOpen)}
            onOpenSettings={() => void openSettingsWindow()}
            onCycleTheme={handleCycleTheme}
            onOpenGallery={() => setGalleryOpen(true)}
            newCardDialogOpen={galleryOpen}
            onUpdateCard={(updated) => {
              const source = cards.find((item) => item.id === updated.id);
              handleUpdateCard({
                ...updated,
                desktopLayout: source?.desktopLayout ?? updated.desktopLayout,
              });
            }}
            onUpdateLayout={handlePagedUpdateLayout}
            onDeleteCard={handleDeleteCard}
          />
        ) : (
        <CardLayerProvider value={cardLayerValue}>
          {/* 右栏分页裁剪视口：像素级 GPU translate3d 连续滑轨 + 首屏懒挂载访问即保活，快滚零重挂载、零回流卡顿 */}
          <div
            id="desktop-page-content"
            data-testid="desktop-paged-layer"
            data-sliding={isSliding ? "true" : "false"}
            onWheel={handlePagedLayerWheel}
            style={{
              position: "fixed",
              top: 0,
              bottom: 0,
              left: `${paneLeftPx}px`,
              width: `${trackSlotWidthPx}px`,
              overflow: "hidden",
            }}
          >
            <div
              data-testid="desktop-slide-track"
              onTransitionEnd={(e) => {
                if (e.target === e.currentTarget && e.propertyName === "transform") {
                  finishSlide();
                }
              }}
              style={{
                display: "flex",
                width: `${pagedLayout.pageCount * trackSlotWidthPx}px`,
                height: "100%",
                transform: `translate3d(${trackTranslateX}px, 0, 0)`,
                transition: "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)",
                willChange: isSliding ? "transform" : "auto",
              }}
            >
              {Array.from({ length: pagedLayout.pageCount }, (_, idx) =>
                renderPageSlot(idx),
              )}
            </div>

            {/* 拖拽卡片靠近左右边缘时的轻量跨页视觉引导（纯 CSS 渐变，零模糊零开销） */}
            {dragEdgeHint === "prev" && (
              <div
                data-testid="drag-edge-hint-prev"
                style={{
                  background:
                    "linear-gradient(to right, rgb(var(--td-accent-rgb) / 0.22), transparent)",
                }}
                className="pointer-events-none absolute inset-y-3 left-0 z-[67] flex w-14 items-center justify-start pl-2 rounded-r-2xl"
              >
                <span className="rounded-lg bg-[var(--td-accent)] px-1.5 py-1 text-[0.625rem] font-medium text-white shadow">
                  ‹ 上页
                </span>
              </div>
            )}
            {dragEdgeHint === "next" && (
              <div
                data-testid="drag-edge-hint-next"
                style={{
                  background:
                    "linear-gradient(to left, rgb(var(--td-accent-rgb) / 0.22), transparent)",
                }}
                className="pointer-events-none absolute inset-y-3 right-0 z-[67] flex w-14 items-center justify-end pr-2 rounded-l-2xl"
              >
                <span className="rounded-lg bg-[var(--td-accent)] px-1.5 py-1 text-[0.625rem] font-medium text-white shadow">
                  {currentPage + 1 < pagedLayout.pageCount ? "下页 ›" : "＋ 新页"}
                </span>
              </div>
            )}
          </div>

          {fixedCards.map(renderDesktopCard)}

          {/* 右栏左右中段轻盈翻页耳翼：多页时不用大老远跑到底部，鼠标在屏幕中段即可点击或滚轮丝滑切页 */}
          {!allCardsHidden && pagedLayout.pageCount > 1 && currentPage > 0 && (
            <button
              type="button"
              data-hit-region="card"
              data-testid="page-wing-prev"
              aria-label="左侧切到上一页"
              title={`上一页 · ${formatWingPreview(currentPage - 1)}（支持滚轮切换）`}
              style={{ left: `${Math.round(paneLeftPx) + 6}px` }}
              onClick={() => goToPage(currentPage - 1)}
              onWheel={handleQuickWheelFlip}
              className="fixed top-1/2 -translate-y-1/2 z-[67] h-16 w-6 flex items-center justify-center rounded-full border td-border-soft td-surface text-base text-[var(--td-text-primary)] opacity-45 hover:opacity-100 hover:scale-x-110 shadow-md transition-[transform,opacity] duration-150 cursor-pointer"
            >
              ‹
            </button>
          )}
          {!allCardsHidden &&
            pagedLayout.pageCount > 1 &&
            currentPage < pagedLayout.pageCount - 1 && (
              <button
                type="button"
                data-hit-region="card"
                data-testid="page-wing-next"
                aria-label="右侧切到下一页"
                title={`下一页 · ${formatWingPreview(currentPage + 1)}（支持滚轮切换）`}
                onClick={() => goToPage(currentPage + 1)}
                onWheel={handleQuickWheelFlip}
                className="fixed right-1.5 top-1/2 -translate-y-1/2 z-[67] h-16 w-6 flex items-center justify-center rounded-full border td-border-soft td-surface text-base text-[var(--td-text-primary)] opacity-45 hover:opacity-100 hover:scale-x-110 shadow-md transition-[transform,opacity] duration-150 cursor-pointer"
              >
                ›
              </button>
            )}
        </CardLayerProvider>
        )}
      </TodoSourcesProvider>







      {layoutNotice && (

        <div

          data-testid="layout-history-toast"

          data-hit-region="modal"

          onMouseEnter={() => setToastHovered(true)}

          onMouseLeave={() => setToastHovered(false)}

          style={{

            borderColor: "var(--td-card-border)",

            color: "var(--td-text-primary)",

          }}

          className="fixed top-4 left-1/2 -translate-x-1/2 z-[78] flex flex-wrap items-center gap-2 px-3.5 py-2 rounded-2xl border td-modal-surface shadow-xl text-xs max-w-[92vw]"

        >

          <span className="font-medium">

            {`已备份「${layoutNotice.entry.label}」，可在 设置 → 桌面布局 中恢复`}

          </span>

          <div className="flex items-center gap-1.5">

            <button

              type="button"

              onClick={handleUndoLastLayout}

              className="px-2.5 py-1 rounded-lg bg-[var(--td-accent)] text-white text-[0.6875rem] font-medium hover:brightness-110"

            >

              撤销到上次

            </button>

            <button

              type="button"

              onClick={() => {

                dismissLayoutNotice();

                void openSettingsWindow("layout");

              }}

              className="px-2.5 py-1 rounded-lg border td-border-soft td-surface-hover text-[0.6875rem] font-medium"

            >

              查看记录

            </button>

            <button

              type="button"

              aria-label="关闭布局提示"

              onClick={() => dismissLayoutNotice()}

              className="w-6 h-6 rounded-lg flex items-center justify-center text-xs text-[var(--td-text-muted)] hover:td-surface-hover"

            >

              ×

            </button>

          </div>

        </div>

      )}



      {!mechanicalLayout && (effectiveChrome === "bottom-dock" ? (
        <BottomCapsuleDock
          currentPage={currentPage}
          pageCount={pagedLayout.pageCount}
          pageNames={orbPageNames}
          pageCardCounts={pageCardCounts}
          pageThumbs={stackPageThumbs}
          canRemoveCurrentPage={canRemoveCurrentPage}
          allCardsHidden={allCardsHidden}
          allCardsCollapsed={allCardsCollapsed}
          ambientClockEnabled={effectiveClock}
          onPageChange={(target) => goToPage(target)}
          onAddPage={() => {
            const next = Math.min(
              MAX_DESKTOP_PAGES,
              Math.max(explicitPages, pagedLayout.pageCount) + 1,
            );
            setExplicitPages(next);
            goToPage(next - 1, next);
          }}
          onRemovePage={handleRemoveCurrentEmptyPage}
          onToggleCollapseAll={handleToggleCollapseAll}
          onToggleHideAll={() => setAllCardsHidden((prev) => !prev)}
          onToggleAmbientClock={handleToggleAmbientClock}
          onNewCard={() => setGalleryOpen(true)}
          onCycleTheme={handleCycleTheme}
          onOpenSettings={() => void openSettingsWindow()}
        />
      ) : activeOrbSkin ? (
        <OrbPluginSkin
          skin={activeOrbSkin}
          xPct={settings.orbPosition.xPct}
          yPct={settings.orbPosition.yPct}
          data={orbSkinData}
          onMoveEnd={handleOrbMoveEnd}
          onDragStateChange={handleOrbDragStateChange}
          onPageChange={(target) => goToPage(target)}
          onAddPage={() => {
            const next = Math.min(
              MAX_DESKTOP_PAGES,
              Math.max(explicitPages, pagedLayout.pageCount) + 1,
            );
            setExplicitPages(next);
            goToPage(next - 1, next);
          }}
          onRemovePage={handleRemoveCurrentEmptyPage}
          onAction={(action) => handleOrbSkinAction(action)}
          onPageRename={renameOrbPage}
          onRequestHitRects={reportHitRects}
        />
      ) : (
        <FloatingStack
          xPct={settings.orbPosition.xPct}
          yPct={settings.orbPosition.yPct}
          currentPage={currentPage}
          pageCount={pagedLayout.pageCount}
          explicitPages={explicitPages}
          pageCardCounts={pageCardCounts}
          pageThumbs={stackPageThumbs}
          canRemoveCurrentPage={canRemoveCurrentPage}
          allCardsHidden={allCardsHidden}
          onMoveEnd={handleOrbMoveEnd}
          onDragStateChange={handleOrbDragStateChange}
          onPageChange={(target) => goToPage(target)}
          onAddPage={() => {
            const next = Math.min(
              MAX_DESKTOP_PAGES,
              Math.max(explicitPages, pagedLayout.pageCount) + 1,
            );
            setExplicitPages(next);
            goToPage(next - 1, next);
          }}
          onRemovePage={handleRemoveCurrentEmptyPage}
          onNewCard={() => setGalleryOpen(true)}
          onCycleTheme={handleCycleTheme}
          onToggleHideAllCards={() => setAllCardsHidden((prev) => !prev)}
          onOpenSettings={() => void openSettingsWindow()}
        />
      ))}



      <div id={DESKTOP_MODAL_ROOT_ID} className="relative z-[80]" />

      <CardGalleryModal

        open={galleryOpen}

        plugins={plugins}

        enabledPluginIds={settings.enabledPlugins}

        cards={cards}

      hiddenCards={hiddenCards}

        onRestoreCard={handleRestoreCardOnPage}

        onAddStarterCards={() => {

          handleAddStarterCards();

          setGalleryOpen(false);

        }}

        onCreateCard={handleCreateCardOnPage}

        onClose={() => setGalleryOpen(false)}

      />

      <DeckContextMenuHost />

      <DeckTooltipHost />

    </main>

  );

}
