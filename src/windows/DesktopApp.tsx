// 桌面散开态透明画布主组件：无外框纯画布、主题注入、五类卡片分发、悬浮球控制与动态命中矩形上报

import { getCurrentWindow } from "@tauri-apps/api/window";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CardContent } from "../components/CardContent";

import { CardGalleryModal } from "../components/CardGalleryModal";

import { DeckContextMenuHost } from "../components/DeckContextMenuHost";

import { FloatingOrb } from "../components/FloatingOrb";

import { PageDots } from "../components/PageDots";

import { TodoSourcesProvider } from "../shared/todoSources";


import { CardLayerProvider } from "../shared/cardLayer";

import {

  isTauriRuntime,

  listenReminderDue,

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

  const [page, setPage] = useState(() => Number(window.localStorage.getItem("td_desktop_page") ?? 0) || 0);
  // 显式页数：＋ 建空白页、－ 删空页；左栏宽度也可拖动调整，两者都持久化
  const [explicitPages, setExplicitPages] = useState<number>(() => {
    const raw = Number(window.localStorage.getItem("td_desktop_pages") ?? 1);
    return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
  });
  const [leftPaneWidth, setLeftPaneWidth] = useState<number>(() => {
    const raw = Number(window.localStorage.getItem("td_desktop_left_width") ?? 0);
    return Number.isFinite(raw) && raw > 200 ? raw : 0;
  });
  const lastFlipRef = useRef(0);



  // 窗口尺寸变化时同步页宽基准（翻页为纯视图层，不触碰卡片坐标）

  useEffect(() => {

    const syncViewportWidth = () =>

      setViewportWidth(Math.max(window.innerWidth, 320));

    window.addEventListener("resize", syncViewportWidth);

    return () => window.removeEventListener("resize", syncViewportWidth);

  }, []);

  // 抑制非输入区 WebView2 默认浏览器菜单，保持与 Windows 原生桌面一致
  useEffect(() => installNativeContextMenuGuard(), []);
  // 点击卡片外/空白区或按 Esc 清除磁贴/条目单选态（空闲态零开销）
  useEffect(() => installTileSelectionGuard(), []);



  const getDesktopViewport = useCallback(

    () => ({

      width: Math.max(

        window.innerWidth > 900

          ? window.innerWidth

          : (window.screen?.availWidth ?? window.innerWidth),

        960,

      ),

      height: Math.max(

        window.innerHeight > 650

          ? window.innerHeight

          : (window.screen?.availHeight ?? window.innerHeight),

        640,

      ),

    }),

    [],

  );



  const {

    cards,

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

    handleUpdateLayout,

    handleDeleteCard,

    handleRestoreCard,

    handleAddStarterCards,

    handleApplyRecommendedLayout,

    handleCreateCard,

    handleCycleTheme,

    handleUpdateOrganizerTileSize,

  } = useCardWorkspace({

    autoApplyStarterBento: true,

    enableLayoutHistory: true,

    getViewportSize: getDesktopViewport,

    onAfterInitialLoad: () => {

      void readWallpaperInfo();

    },

  });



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

      const box = node.getBoundingClientRect();

      if (box.width > 0 && box.height > 0) {

        rects.push({

          x: Math.round(box.left * dpr + originX),

          y: Math.round(box.top * dpr + originY),

          width: Math.round(box.width * dpr),

          height: Math.round(box.height * dpr),

        });

      }

    });

    void updateDesktopHitRects(rects);

  }, []);



  useEffect(() => {

    let active = true;

    let rafId = 0;

    const scheduleReport = () => {

      if (rafId !== 0) {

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

  const organizerCard = visibleCards.find(

    (card) => card.pluginTypeId === "desktop-organizer",

  );

  const inferredPaneLeft = organizerCard
    ? organizerCard.desktopLayout.xPct * viewportWidth + organizerCard.desktopLayout.width
    : 0;
  // 分界线拖动过的合理宽度优先；若历史缓存异常越界（如超出屏幕 60% 或远超整理卡右缘）则自动回退整理卡宽度
  const maxValidLeftPane = Math.max(inferredPaneLeft + 64, viewportWidth * 0.6);
  const paneLeftPx =
    leftPaneWidth > 0 && leftPaneWidth <= maxValidLeftPane
      ? leftPaneWidth
      : inferredPaneLeft;

  const pageWidthPx = Math.max(320, viewportWidth - paneLeftPx);

  const pagedLayout = useMemo(() => {

    if (!organizerCard) {

      return { pageCount: 1, offsetFor: () => 0 };

    }

    const width = Math.max(320, viewportWidth - paneLeftPx);

    const maxIndex = visibleCards.reduce((max, card) => {

      const left = card.desktopLayout.xPct * viewportWidth;

      const index = left < paneLeftPx - 0.5 ? 0 : Math.floor((left - paneLeftPx + 0.5) / width);

      return Math.max(max, index);

    }, 0);

    return { pageCount: Math.max(maxIndex + 1, explicitPages), offsetFor: () => 0 };

  }, [visibleCards, organizerCard, paneLeftPx, viewportWidth, explicitPages]);

  const currentPage = Math.min(page, pagedLayout.pageCount - 1);

  // 右栏分页几何：每页是独立坐标空间，卡片在页内自由摆放，永远不会叠到左栏上

  const paneWidthPx = Math.max(320, viewportWidth - paneLeftPx);

  const pageIndexOf = (card: CardInstance): number => {

    const left = card.desktopLayout.xPct * viewportWidth;

    if (left < paneLeftPx - 0.5) {

      return 0;

    }

    return Math.max(0, Math.floor((left - paneLeftPx + 0.5) / paneWidthPx));

  };

  const inPageXOf = (card: CardInstance): number => {

    const left = card.desktopLayout.xPct * viewportWidth;

    if (left < paneLeftPx - 0.5) {

      return 0;

    }

    return Math.max(0, left - paneLeftPx - pageIndexOf(card) * paneWidthPx);

  };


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

  const fixedCardIds = new Set(

    visibleCards

      .filter(

        (card) =>

          paneLeftPx > 0 &&

          card.desktopLayout.xPct * viewportWidth + card.desktopLayout.width <=

            paneLeftPx,

      )

      .map((card) => card.id),

  );

  const fixedCards = visibleCards.filter((card) => fixedCardIds.has(card.id));

  const pagedCards = visibleCards.filter((card) => !fixedCardIds.has(card.id));



  // 拖拽落点夹取：卡片在当前页右栏屏幕坐标内自由拖动（不会侵入左栏），再映射回该页的全局坐标
  const handlePagedUpdateLayout = useCallback(
    (cardId: string, layout: DesktopRect, persist: boolean) => {
      if (!organizerCard || cardId === organizerCard.id) {
        handleUpdateLayout(cardId, layout, persist);
        return;
      }

      const source = cards.find((card) => card.id === cardId);
      const resizing =
        source !== undefined &&
        (source.desktopLayout.width !== layout.width ||
          source.desktopLayout.height !== layout.height);

      // CardShell 传入的是屏幕坐标（paneLeftPx + inPageX），必须先在当前页屏幕区间内夹取，再偏移回全局页坐标
      const screenX = layout.xPct * viewportWidth;
      const minScreenX = paneLeftPx;
      const maxScreenX = Math.max(
        paneLeftPx,
        paneLeftPx + pageWidthPx - layout.width - 8,
      );
      const clampedScreenX = Math.min(Math.max(screenX, minScreenX), maxScreenX);

      let targetPage = currentPage;
      let globalX = currentPage * pageWidthPx + clampedScreenX;
      if (
        persist &&
        !resizing &&
        screenX + layout.width > paneLeftPx + pageWidthPx + 32 &&
        currentPage + 1 < pagedLayout.pageCount
      ) {
        targetPage = currentPage + 1;
        globalX = paneLeftPx + targetPage * pageWidthPx + 16;
        setPage(targetPage);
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
      currentPage,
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



  // 滚轮横向阈值 40px + 400ms 冷却，避免触控板一次滑动连翻多页

  useEffect(() => {

    const pageCount = pagedLayout.pageCount;

    if (pageCount <= 1) {

      return;

    }

    const onWheel = (event: WheelEvent) => {

      const delta = event.shiftKey ? event.deltaY : event.deltaX;

      if (Math.abs(delta) <= 40) {

        return;

      }

      const now = Date.now();

      if (now - lastFlipRef.current < 400) {

        return;

      }

      lastFlipRef.current = now;

      setPage((prev) =>

        Math.min(pageCount - 1, Math.max(0, prev + Math.sign(delta))),

      );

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

      if (event.key === "ArrowRight") {

        setPage((prev) => Math.min(pageCount - 1, prev + 1));

      } else if (event.key === "ArrowLeft") {

        setPage((prev) => Math.max(0, prev - 1));

      } else if (event.key === "PageDown") {

        setPage((prev) => Math.min(pageCount - 1, prev + 1));

      } else if (event.key === "PageUp") {

        setPage((prev) => Math.max(0, prev - 1));

      }

    };

    window.addEventListener("wheel", onWheel, { passive: true });

    window.addEventListener("keydown", onKeyDown);

    return () => {

      window.removeEventListener("wheel", onWheel);

      window.removeEventListener("keydown", onKeyDown);

    };

  }, [pagedLayout.pageCount]);



  // 翻页动画（220ms）结束后重算穿透命中矩形，避免过渡中间位置被固化

  useEffect(() => {

    // 切页瞬间先同步一次，避免动画期间的旧命中区挡住点击

    reportHitRects();

    const timer = window.setTimeout(() => {

      reportHitRects();

    }, 260);

    return () => window.clearTimeout(timer);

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

    };

  }, [bringToFront, resolvedZOrder]);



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



  // 提醒到点：应用内可见兜底（Toast 失败或被系统静音时仍能看到）

  const [reminderFlash, setReminderFlash] = useState<{ title: string } | null>(null);

  useEffect(() => {

    const unlisten = listenReminderDue((payload) => {

      setReminderFlash({ title: payload.title });

      const target = cards.find((c) => c.id === payload.cardId);

      if (target) {

        // 置顶并翻到该卡所在页，否则提醒了也看不见

        bringToFront(target.id);

        const centerX = target.desktopLayout.xPct * window.innerWidth + target.desktopLayout.width / 2;

        const targetPage = Math.floor(Math.max(0, centerX - paneLeftPx) / Math.max(1, pageWidthPx));

        if (targetPage > 0) {

          setPage(targetPage);

        }

      }

      window.setTimeout(() => setReminderFlash(null), 8000);

    });

    return () => {

      void unlisten.then((fn) => fn());

    };

  }, []);



  // 新建卡片直接按当前页右栏区间寻找不重叠空位落库，避免先闪在左栏或叠在已有卡片上
  const handleCreateCardOnPage = useCallback(
    (draft: Parameters<typeof handleCreateCard>[0]) => {
      const bounds = organizerCard
        ? {
            minX: paneLeftPx + currentPage * pageWidthPx + 16,
            maxRight: paneLeftPx + (currentPage + 1) * pageWidthPx,
          }
        : undefined;
      handleCreateCard(draft, bounds);
    },
    [currentPage, handleCreateCard, organizerCard, pageWidthPx, paneLeftPx],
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

      organizerTileSize={settings.organizerTileSize}

      onUpdateOrganizerTileSize={handleUpdateOrganizerTileSize}

      onUpdateCard={handleUpdateCard}

      onPatchCard={handlePatchCard}

      onUpdateLayout={handlePagedUpdateLayout}

      onDeleteCard={handleDeleteCard}

    />

  );



  return (

    <main

      ref={canvasRef}

      data-window="desktop"

      className="relative w-screen h-screen overflow-hidden bg-transparent select-none"

    >

      <TodoSourcesProvider cards={cards}>

        <CardLayerProvider value={cardLayerValue}>


        {/* 右栏只渲染当前页：每页独立坐标空间，页内自由摆放，永远不会叠到左栏上 */}

        <div data-testid="desktop-paged-layer" style={{ position: "absolute", inset: 0 }}>

          {pagedCards

            .filter((card) => pageIndexOf(card) === currentPage)

            .map((card) =>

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

        </div>

        {fixedCards.map(renderDesktopCard)}

      </CardLayerProvider>

        </TodoSourcesProvider>



      {reminderFlash && (

        <div

          data-testid="reminder-flash"

          data-hit-region="modal"

          onClick={() => setReminderFlash(null)}

          style={{ borderColor: "var(--td-accent)", color: "var(--td-text-primary)" }}

          className="fixed top-16 left-1/2 -translate-x-1/2 z-[79] flex items-center gap-2 px-3.5 py-2 rounded-2xl border td-modal-surface shadow-xl text-xs cursor-pointer"

        >

          <span aria-hidden>⏰</span>

          <span className="font-medium">{reminderFlash.title}</span>

          <span className="text-[var(--td-text-muted)]">到时间了</span>

        </div>

      )}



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



      {organizerCard && (

        <div data-hit-region="card" className="fixed bottom-3 left-1/2 z-[68] -translate-x-1/2 flex items-center gap-1.5 px-3 py-1.5 rounded-full border td-border-soft td-surface shadow-xl">

          <button

            type="button"

            data-testid="page-prev"

            aria-label="上一页"

            onClick={() => setPage((prev) => Math.max(0, prev - 1))}

            disabled={currentPage === 0}

            className="px-1 text-xs leading-none rounded-md td-surface-hover text-[var(--td-text-muted)] disabled:opacity-30"

          >

            ‹

          </button>

          <PageDots

            page={currentPage}

            pageCount={pagedLayout.pageCount}

            onJump={setPage}

          />

          <button

            type="button"

            data-testid="page-add"
            aria-label="新建空白页"
            title="新建空白页"
            onClick={() => {
              const next = explicitPages + 1;
              setExplicitPages(next);
              setPage(next - 1);
            }}
            className="px-1 text-xs leading-none rounded-md td-surface-hover text-[var(--td-text-muted)]"
          >
            ＋
          </button>
          <button
            type="button"
            data-testid="page-remove"
            aria-label="删除当前空白页"
            title="删除当前空白页（仅空页可删）"
            disabled={explicitPages <= 1}
            onClick={() => {
              if (explicitPages <= 1) return;
              setExplicitPages(explicitPages - 1);
              setPage(Math.max(0, Math.min(currentPage, explicitPages - 2)));
            }}
            className="px-1 text-xs leading-none rounded-md td-surface-hover text-[var(--td-text-muted)] disabled:opacity-30"
          >
            －
          </button>
          <button
            type="button"
            data-testid="page-next"

            aria-label="下一页"

            onClick={() => setPage((prev) => Math.min(pagedLayout.pageCount - 1, prev + 1))}

            disabled={currentPage >= pagedLayout.pageCount - 1}

            className="px-1 text-xs leading-none rounded-md td-surface-hover text-[var(--td-text-muted)] disabled:opacity-30"

          >

            ›

          </button>

        </div>

      )}



      <FloatingOrb

        xPct={settings.orbPosition.xPct}

        yPct={settings.orbPosition.yPct}

        allCardsHidden={allCardsHidden}

        onMove={handleOrbMove}

        onMoveEnd={handleOrbMoveEnd}

        onNewCard={() => setGalleryOpen(true)}

        onCycleTheme={handleCycleTheme}

        onAlignDesktop={() => {
          setLeftPaneWidth(0);
          handleApplyRecommendedLayout();
        }}

        onToggleHideAllCards={() => setAllCardsHidden((prev) => !prev)}

        onOpenSettings={() => void openSettingsWindow()}

      />



      <CardGalleryModal

        open={galleryOpen}

        plugins={plugins}

        enabledPluginIds={settings.enabledPlugins}

        cards={cards}

      hiddenCards={hiddenCards}

        onRestoreCard={handleRestoreCard}

        onAddStarterCards={() => {

          handleAddStarterCards();

          setGalleryOpen(false);

        }}

        onApplyRecommendedLayout={() => {
          setLeftPaneWidth(0);
          handleApplyRecommendedLayout();
          setGalleryOpen(false);
        }}

        onCreateCard={handleCreateCardOnPage}

        onClose={() => setGalleryOpen(false)}

      />

      <DeckContextMenuHost />

    </main>

  );

}


