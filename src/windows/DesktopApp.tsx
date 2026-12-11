// 桌面散开态透明画布主组件：无外框纯画布、主题注入、五类卡片分发、悬浮球控制与动态命中矩形上报

import { getCurrentWindow } from "@tauri-apps/api/window";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CardContent } from "../components/CardContent";

import { CardGalleryModal } from "../components/CardGalleryModal";

import { DeckContextMenuHost } from "../components/DeckContextMenuHost";

import {
  FloatingRadialStack,
  type RadialPagePreview,
} from "../components/FloatingRadialStack";

import { FloatingStack } from "../components/FloatingStack";

import type { PageSummary } from "../components/PageDots";

import { TodoSourcesProvider } from "../shared/todoSources";


import { CardLayerProvider } from "../shared/cardLayer";
import {
  MAX_DESKTOP_PAGES,
  PAGE_BAR_RESERVE_PX,
  resolveCardPage,
  shiftCardsAfterPageRemoval,
} from "../shared/pagination";
import { findSmartSlot } from "../shared/smartSlot";

import {

  isTauriRuntime,

  listenCardReveal,

  listenEvent,

  openSettingsWindow,

  readWallpaperInfo,

  saveSettings,

  updateDesktopHitRects,

} from "../shared/ipc";

import type { HitRect } from "../shared/ipc";

import type { CardInstance, DesktopRect, DockSettings } from "../shared/types";

import { useCardWorkspace } from "../shared/useCardWorkspace";

import { installNativeContextMenuGuard } from "../shared/nativeContextMenu";

import { installTileSelectionGuard } from "../shared/tileSelection";

import { useNativeFileDrop } from "../shared/useNativeFileDrop";



const CARD_Z_ORDER_KEY = "td_card_z_order";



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
  const currentPageRef = useRef(page);
  const paneLeftPxRef = useRef(0);
  const pageCountRef = useRef(1);
  // 记录正在执行拖拽缩放的卡片 ID，避免 mouseup 持久化时因尺寸已同步而误判为拖拽跨页
  const resizingCardIdsRef = useRef<Set<string>>(new Set());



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

    activeTheme,

    galleryOpen,

    setGalleryOpen,

    layoutNotice,

    dismissLayoutNotice,

    handleUndoLastLayout,

    handleUpdateCard,

    handleBatchUpdateCards,

    handleViewportChange,

    handleUpdateLayout,

    handleDeleteCard,

    handleRestoreCard,

    handleAddStarterCards,

    handleApplyRecommendedLayout,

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



  const reportHitRects = useCallback(() => {

    const root = canvasRef.current;

    if (!root) {

      return;

    }

    const dpr = window.devicePixelRatio || 1;

    const originX =

      windowOriginRef.current?.x ?? Math.round((window.screenX || 0) * dpr);

    const originY =

      windowOriginRef.current?.y ?? Math.round((window.screenY || 0) * dpr);

    const nodes = root.querySelectorAll<HTMLElement>("[data-hit-region]");

    const rects: HitRect[] = [];

    nodes.forEach((node) => {
      // 跳过离屏非激活分页内的卡片，避免无谓回流测量与误报离屏命中区
      if (node.closest('[data-page-active="false"]')) {
        return;
      }

      const box = node.getBoundingClientRect();

      const left = Math.max(0, box.left);
      const top = Math.max(0, box.top);
      const right = Math.min(window.innerWidth, box.right);
      const bottom = Math.min(window.innerHeight, box.bottom);
      if (right > left && bottom > top) {

        rects.push({

          x: Math.round(left * dpr + originX),

          y: Math.round(top * dpr + originY),

          width: Math.round((right - left) * dpr),

          height: Math.round((bottom - top) * dpr),

        });

      }

    });

    void updateDesktopHitRects(rects);

  }, []);



  useEffect(() => {

    let active = true;

    let rafId = 0;

    const scheduleReport = () => {
      // 翻页动画期间暂缓上报，防止强制同步回流打断 GPU 合成帧率；动画结束会统一上报一次
      if (isSlidingRef.current || rafId !== 0) {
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
            mutation.target instanceof Element &&
            mutation.target.hasAttribute("data-hit-region")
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

      observer.disconnect();

      void Promise.all(unlistenWindowPromises).then((unsubs) => {

        unsubs.forEach((fn) => fn());

      });

    };

  }, [reportHitRects]);



  const handleOrbMove = useCallback(
    (xPct: number, yPct: number) => {
      setSettings((prev) => ({
        ...prev,
        orbPosition: { xPct, yPct },
      }));
    },
    [setSettings],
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

  const visibleCards = allCardsHidden ? [] : cards.filter((c) => !c.hidden);

  const hiddenCards = cards.filter((c) => c.hidden);



  // 翻页几何：桌面整理卡占据左栏固定区，其右侧按页宽平移（卡片坐标零迁移）

  const organizerCandidate = visibleCards.find(

    (card) => card.pluginTypeId === "desktop-organizer",

  );

  const organizerCard = organizerCandidate &&
    viewportWidth >= organizerCandidate.desktopLayout.xPct * viewportWidth + organizerCandidate.desktopLayout.width + 14 + 224 + 40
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

  useEffect(() => cancelSlideTimers, [cancelSlideTimers]);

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
      setMountedPages((prev) => (prev.includes(next) ? prev : [...prev, next]));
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

      const left = organizerCard ? paneLeftPx + 14 : 0;
      const usableW = Math.max(240, viewportWidth - left);
      const usableH = Math.max(220, viewportHeight - PAGE_BAR_RESERVE_PX);
      const occupiedOnTarget = pagedCards
        .filter((c) => c.id !== cardId && pageIndexOf(c) === targetPage)
        .map((c) => ({
          x: Math.max(0, paneLeftPx + inPageXOf(c) - left),
          y: c.desktopLayout.canvasY ?? Math.round(c.desktopLayout.yPct * viewportHeight),
          width: c.desktopLayout.width,
          height: c.desktopLayout.height,
        }));

      const slot = findSmartSlot(
        { width: usableW, height: usableH },
        occupiedOnTarget,
        { width: target.desktopLayout.width, height: target.desktopLayout.height },
      );

      const nextX = slot ? left + slot.x : left + 16;
      const nextY = slot ? slot.y : 20;
      const nextW = slot ? slot.width : target.desktopLayout.width;
      const nextH = slot ? slot.height : target.desktopLayout.height;

      const nextPageCount = Math.max(pagedLayout.pageCount, explicitPages, targetPage + 1);
      if (nextPageCount > explicitPages) {
        setExplicitPages(nextPageCount);
      }

      handleUpdateLayout(
        cardId,
        {
          ...target.desktopLayout,
          page: targetPage,
          xPct: Number((nextX / viewportWidth).toFixed(4)),
          yPct: Number((nextY / viewportHeight).toFixed(4)),
          canvasY: nextY,
          width: nextW,
          height: nextH,
        },
        true,
      );
      goToPage(targetPage, nextPageCount);
    },
    [
      cards,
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



  // 拖拽落点夹取：卡片在当前页右栏屏幕坐标内自由拖动（不会侵入左栏），支持双向跨页并平滑滑动
  const handlePagedUpdateLayout = useCallback(
    (cardId: string, layout: DesktopRect, persist: boolean) => {
      const source = cards.find((card) => card.id === cardId);
      if (cardId === organizerCard?.id || (!organizerCard && source?.desktopLayout.page === undefined)) {
        handleUpdateLayout(cardId, layout, persist);
        return;
      }

      const sizeChanged =
        source !== undefined &&
        (source.desktopLayout.width !== layout.width ||
          source.desktopLayout.height !== layout.height);
      if (!persist && sizeChanged) {
        resizingCardIdsRef.current.add(cardId);
      }
      const resizing = sizeChanged || resizingCardIdsRef.current.has(cardId);
      if (persist) {
        resizingCardIdsRef.current.delete(cardId);
      }
      if (source?.desktopLayout.page !== undefined) {
        const activePage = layout.page ?? currentPageRef.current;
        const right = Math.max(paneLeftPx, viewportWidth - layout.width - 8);
        const screenX = layout.xPct * viewportWidth;
        let nextPage = activePage;
        if (persist && !resizing) {
          if (screenX + layout.width > viewportWidth + 32 && activePage + 1 < MAX_DESKTOP_PAGES) {
            nextPage = activePage + 1;
          } else if (screenX < paneLeftPx - 32 && activePage > 0) {
            nextPage = activePage - 1;
          }
        }
        const crossChanged = nextPage !== source.desktopLayout.page;
        const nextPageCount = Math.max(pagedLayout.pageCount, explicitPages, nextPage + 1);
        if (crossChanged && nextPageCount > explicitPages) {
          setExplicitPages(nextPageCount);
        }
        const x =
          nextPage > activePage
            ? paneLeftPx + 16
            : nextPage < activePage
              ? Math.max(paneLeftPx + 16, right - 16)
              : Math.min(right, Math.max(paneLeftPx, screenX));
        if (nextPage !== currentPageRef.current) {
          goToPage(nextPage, nextPageCount);
        }
        handleUpdateLayout(
          cardId,
          {
            ...layout,
            page: nextPage,
            xPct: Number((x / viewportWidth).toFixed(4)),
          },
          persist,
        );
        return;
      }

      // CardShell 传入的是屏幕坐标（paneLeftPx + inPageX），必须先在当前页屏幕区间内夹取，再偏移回全局页坐标
      const screenX = layout.xPct * viewportWidth;
      const minScreenX = paneLeftPx;
      const maxScreenX = Math.max(
        paneLeftPx,
        paneLeftPx + pageWidthPx - layout.width - 8,
      );
      const clampedScreenX = Math.min(Math.max(screenX, minScreenX), maxScreenX);

      let targetPage = currentPageRef.current;
      let globalX = targetPage * pageWidthPx + clampedScreenX;
      if (
        persist &&
        !resizing &&
        screenX + layout.width > paneLeftPx + pageWidthPx + 32 &&
        targetPage + 1 < MAX_DESKTOP_PAGES
      ) {
        targetPage = targetPage + 1;
        const nextPageCount = Math.max(pagedLayout.pageCount, explicitPages, targetPage + 1);
        if (nextPageCount > explicitPages) {
          setExplicitPages(nextPageCount);
        }
        globalX = paneLeftPx + targetPage * pageWidthPx + 16;
        goToPage(targetPage, nextPageCount);
      }

      // 避免 xPct 保留 4 位小数向零舍入导致落回上一页边界
      const minGlobalX = paneLeftPx + targetPage * pageWidthPx;
      globalX = Math.max(minGlobalX, globalX);
      let nextXPct = Number((globalX / viewportWidth).toFixed(4));
      if (nextXPct * viewportWidth < minGlobalX - 0.25) {
        nextXPct = Number((Math.ceil((minGlobalX / viewportWidth) * 10000) / 10000).toFixed(4));
      }

      if (nextXPct === layout.xPct && targetPage === 0) {
        handleUpdateLayout(cardId, layout, persist);
        return;
      }

      handleUpdateLayout(cardId, { ...layout, xPct: nextXPct }, persist);
    },
    [
      cards,
      explicitPages,
      goToPage,
      handleUpdateLayout,
      organizerCard,
      pagedLayout.pageCount,
      paneLeftPx,
      pageWidthPx,
      viewportWidth,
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



  const cardLayerValue = useMemo(() => {
    const rankMap = new Map(resolvedZOrder.map((id, idx) => [id, idx]));
    return {
      getCardZIndex: (cardId: string) => {
        const rank = rankMap.get(cardId);
        return rank === undefined ? 20 : 20 + Math.min(rank, 45);
      },
      bringToFront,
      paneLeftPx,
      pageCount: pagedLayout.pageCount,
      maxPages: MAX_DESKTOP_PAGES,
      currentPage,
      isFixedCard: (cardId: string) => fixedCardIds.has(cardId),
      onMoveCardToPage: handleMoveCardToPage,
      onDragEdgeHint: setDragEdgeHint,
      onDragEdgeFlip: handleDragEdgeFlip,
    };
  }, [
    bringToFront,
    resolvedZOrder,
    paneLeftPx,
    pagedLayout.pageCount,
    currentPage,
    fixedCardIds,
    handleMoveCardToPage,
    handleDragEdgeFlip,
  ]);



  /** 跨卡写回：提醒卡编辑其他卡片的待办时，按来源卡片 id 更新 */

  const handlePatchCard = useCallback(

    (cardId: string, todos: unknown[]) => {

      const target = cards.find((c) => c.id === cardId);

      if (!target) {

        return;

      }

      handleUpdateCard({

        ...target,

        pluginConfig: { ...(target.pluginConfig ?? {}), todos },

      } as CardInstance);

    },

    [cards, handleUpdateCard],

  );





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
        minX: organizerCard ? paneLeftPx + 14 : 0,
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

  // 一键重排紧凑布局：归位左栏、每页按紧凑 Bento 网格排布，并同步收紧多余空尾页
  const handleAlignDesktopCompact = useCallback(() => {
    setLeftPaneWidth(0);
    const arrangedCount = handleApplyRecommendedLayout();
    if (arrangedCount !== null) {
      setExplicitPages(arrangedCount);
      if (currentPageRef.current >= arrangedCount) {
        goToPage(arrangedCount - 1, arrangedCount);
      }
    }
  }, [handleApplyRecommendedLayout, goToPage]);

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

  const renderDesktopCard = (card: CardInstance) => (

    <CardContent

      key={card.id}

      card={card}

      plugins={plugins}

      enabledPluginIds={settings.enabledPlugins}

      dockEdge={settings.dockEdge}

      themeTokens={activeTheme.tokens}

      layoutLocked={settings.layoutLocked}

      singleClickOpen={Boolean(settings.singleClickOpen)}

      onUpdateCard={(updated) => {
        const source = cards.find((item) => item.id === updated.id);
        handleUpdateCard({ ...updated, desktopLayout: source?.desktopLayout ?? updated.desktopLayout });
      }}

      onPatchCard={handlePatchCard}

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
          contain: "layout style",
        }}
      >
        {slotCards.map((card) =>
          renderDesktopCard({
            ...card,
            desktopLayout: {
              ...card.desktopLayout,
              xPct: Number(
                ((paneLeftPx + inPageXOf(card)) / viewportWidth).toFixed(4),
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
              <p className="mt-1 text-[11px] leading-relaxed text-[var(--td-text-muted)]">
                点击下方添加新卡片，或从其他页卡片的「⋯」菜单 / 拖到屏幕边缘移入
              </p>
              <div className="mt-3 flex items-center justify-center gap-2">
                <button
                  type="button"
                  data-testid="empty-page-add-card"
                  onClick={() => setGalleryOpen(true)}
                  className="px-3 py-1.5 rounded-xl bg-[var(--td-accent)] text-white text-[11px] font-medium hover:brightness-110 transition-all cursor-pointer"
                >
                  ＋ 添加卡片
                </button>
                {canRemoveCurrentPage && slotPage === currentPage && (
                  <button
                    type="button"
                    data-testid="empty-page-delete"
                    onClick={handleRemoveCurrentEmptyPage}
                    className="px-3 py-1.5 rounded-xl border td-border-soft td-surface-hover text-[11px] text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] transition-colors cursor-pointer"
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
  // 迷你几何缩略图（纯坐标归一化，零截图、零额外 DOM 挂载）
  const radialPagePreviews = useMemo<RadialPagePreview[]>(() => {
    const usableW = Math.max(240, pageWidthPx);
    const usableH = Math.max(200, viewportHeight - PAGE_BAR_RESERVE_PX);
    return Array.from({ length: pagedLayout.pageCount }, (_, pIdx) => {
      const list = pagedCards.filter((c) => pageIndexOf(c) === pIdx);
      return {
        cardCount: list.length,
        wireframes: list.map((card, cIdx) => {
          const x = Math.max(0, Math.min(92, (inPageXOf(card) / usableW) * 100));
          const yPx =
            card.desktopLayout.canvasY ??
            card.desktopLayout.yPct * viewportHeight;
          const y = Math.max(0, Math.min(88, (yPx / usableH) * 100));
          const w = Math.max(
            12,
            Math.min(100 - x, (card.desktopLayout.width / usableW) * 100),
          );
          const h = Math.max(
            14,
            Math.min(100 - y, (card.desktopLayout.height / usableH) * 100),
          );
          return {
            xPct: Number(x.toFixed(1)),
            yPct: Number(y.toFixed(1)),
            wPct: Number(w.toFixed(1)),
            hPct: Number(h.toFixed(1)),
            accent: cIdx === 0,
          };
        }),
      };
    });
  }, [
    pagedLayout.pageCount,
    pagedCards,
    pageIndexOf,
    inPageXOf,
    pageWidthPx,
    viewportHeight,
  ]);

  return (
    <main
      ref={canvasRef}
      data-window="desktop"
      className="relative w-screen h-screen overflow-hidden bg-transparent select-none"
    >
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
                <span className="rounded-lg bg-[var(--td-accent)] px-1.5 py-1 text-[10px] font-medium text-white shadow">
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
                <span className="rounded-lg bg-[var(--td-accent)] px-1.5 py-1 text-[10px] font-medium text-white shadow">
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
              className="fixed top-1/2 -translate-y-1/2 z-[67] h-16 w-6 flex items-center justify-center rounded-full border td-border-soft td-surface text-base text-[var(--td-text-primary)] opacity-45 hover:opacity-100 hover:w-7 shadow-md transition-all cursor-pointer"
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
                className="fixed right-1.5 top-1/2 -translate-y-1/2 z-[67] h-16 w-6 flex items-center justify-center rounded-full border td-border-soft td-surface text-base text-[var(--td-text-primary)] opacity-45 hover:opacity-100 hover:w-7 shadow-md transition-all cursor-pointer"
              >
                ›
              </button>
            )}
        </CardLayerProvider>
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

            已备份「{layoutNotice.entry.label}」，可在 设置 → 主题与外观 → 桌面布局记录 中恢复

          </span>

          <div className="flex items-center gap-1.5">

            <button

              type="button"

              onClick={handleUndoLastLayout}

              className="px-2.5 py-1 rounded-lg bg-[var(--td-accent)] text-white text-[11px] font-medium hover:brightness-110"

            >

              撤销到上次

            </button>

            <button

              type="button"

              onClick={() => {

                dismissLayoutNotice();

                void openSettingsWindow("themes");

              }}

              className="px-2.5 py-1 rounded-lg border td-border-soft td-surface-hover text-[11px] font-medium"

            >

              查看记录

            </button>

            {(layoutNotice.reason === "manual_drag" ||

              layoutNotice.reason === "manual_resize") && (

              <button

                type="button"

                onClick={() => dismissLayoutNotice(true)}

                className="px-2 py-1 rounded-lg text-[10px] text-[var(--td-text-muted)] hover:td-surface-hover"

              >

                微调不再提醒

              </button>

            )}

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



      {(settings.orbStyle ?? "stack") === "radial-stack" ? (
        <FloatingRadialStack
          xPct={settings.orbPosition.xPct}
          yPct={settings.orbPosition.yPct}
          currentPage={currentPage}
          pageCount={pagedLayout.pageCount}
          explicitPages={explicitPages}
          pagePreviews={radialPagePreviews}
          canRemoveCurrentPage={canRemoveCurrentPage}
          allCardsHidden={allCardsHidden}
          onMove={handleOrbMove}
          onMoveEnd={handleOrbMoveEnd}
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
          onAlignDesktop={handleAlignDesktopCompact}
          onToggleHideAllCards={() => setAllCardsHidden((prev) => !prev)}
          onOpenSettings={() => void openSettingsWindow()}
        />
      ) : (
        <FloatingStack
          xPct={settings.orbPosition.xPct}
          yPct={settings.orbPosition.yPct}
          currentPage={currentPage}
          pageCount={pagedLayout.pageCount}
          explicitPages={explicitPages}
          pageCardCounts={pageCardCounts}
          canRemoveCurrentPage={canRemoveCurrentPage}
          allCardsHidden={allCardsHidden}
          onMove={handleOrbMove}
          onMoveEnd={handleOrbMoveEnd}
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
          onAlignDesktop={handleAlignDesktopCompact}
          onToggleHideAllCards={() => setAllCardsHidden((prev) => !prev)}
          onOpenSettings={() => void openSettingsWindow()}
        />
      )}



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

        onApplyRecommendedLayout={() => {
          handleAlignDesktopCompact();
          setGalleryOpen(false);
        }}

        onCreateCard={handleCreateCardOnPage}

        onClose={() => setGalleryOpen(false)}

      />

      <DeckContextMenuHost />

    </main>

  );

}
