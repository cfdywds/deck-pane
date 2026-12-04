// 桌面散开态透明画布主组件：无外框纯画布、主题注入、五类卡片分发、悬浮球控制与动态命中矩形上报

import { getCurrentWindow } from "@tauri-apps/api/window";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CardContent } from "../components/CardContent";

import { CardGalleryModal } from "../components/CardGalleryModal";

import { FloatingOrb } from "../components/FloatingOrb";

import { PageDots } from "../components/PageDots";

import { TodoSourcesProvider } from "../shared/todoSources";


import { CardLayerProvider } from "../shared/cardLayer";

import { splitterSnap } from "../shared/pagination";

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

  // 是否有卡内弹层打开：打开时让分界线完全让路，避免抢走卡片的拖拽
  const [overlayOpen, setOverlayOpen] = useState(false);

  const lastFlipRef = useRef(0);



  // 窗口尺寸变化时同步页宽基准（翻页为纯视图层，不触碰卡片坐标）

  useEffect(() => {

    const syncViewportWidth = () =>

      setViewportWidth(Math.max(window.innerWidth, 320));

    window.addEventListener("resize", syncViewportWidth);

    return () => window.removeEventListener("resize", syncViewportWidth);

  }, []);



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

        // 同一个观察者顺带刷新弹层状态：分界线据此让路，不再另建 observer
        setOverlayOpen(document.querySelector('[data-hit-region="modal"]') !== null);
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



    const observer = new MutationObserver(scheduleReport);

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
  // 分界线拖动过的宽度优先；未拖动时沿用整理卡宽度
  const paneLeftPx = leftPaneWidth > 0 ? leftPaneWidth : inferredPaneLeft;

  const pageWidthPx = Math.max(320, viewportWidth - paneLeftPx);

  const pagedLayout = useMemo(() => {

    if (!organizerCard) {

      return { pageCount: 1, offsetFor: () => 0 };

    }

    const width = Math.max(320, viewportWidth - paneLeftPx);

    const maxIndex = visibleCards.reduce((max, card) => {

      const left = card.desktopLayout.xPct * viewportWidth;

      const index = left < paneLeftPx ? 0 : Math.floor((left - paneLeftPx) / width);

      return Math.max(max, index);

    }, 0);

    return { pageCount: Math.max(maxIndex + 1, explicitPages), offsetFor: () => 0 };

  }, [visibleCards, organizerCard, paneLeftPx, viewportWidth, explicitPages]);

  const currentPage = Math.min(page, pagedLayout.pageCount - 1);

  // 右栏分页几何：每页是独立坐标空间，卡片在页内自由摆放，永远不会叠到左栏上

  const paneWidthPx = Math.max(320, viewportWidth - paneLeftPx);

  const pageIndexOf = (card: CardInstance): number => {

    const left = card.desktopLayout.xPct * viewportWidth;

    if (left < paneLeftPx) {

      return 0;

    }

    return Math.floor((left - paneLeftPx) / paneWidthPx);

  };

  const inPageXOf = (card: CardInstance): number => {

    const left = card.desktopLayout.xPct * viewportWidth;

    if (left < paneLeftPx) {

      return 0;

    }

    return left - paneLeftPx - pageIndexOf(card) * paneWidthPx;

  };


  // 页数与左栏宽度持久化
  useEffect(() => {
    window.localStorage.setItem("td_desktop_pages", String(explicitPages));
  }, [explicitPages]);
  useEffect(() => {
    window.localStorage.setItem("td_desktop_left_width", String(leftPaneWidth));
  }, [leftPaneWidth]);

  // 分界线拖动：改左栏宽度，给右栏留出至少 320px
  const startSplitterDrag = (event: React.MouseEvent) => {
    event.preventDefault();
    const onMove = (move: MouseEvent) => {
      const next = Math.min(Math.max(240, move.clientX), Math.max(240, viewportWidth - 320));
      setLeftPaneWidth(next);
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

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



  // 拖拽落点夹取：卡片不得进入左栏固定区，中心点压在页缝时向原侧推开

  const handlePagedUpdateLayout = useCallback(

    (cardId: string, layout: DesktopRect, persist: boolean) => {

      if (!organizerCard || cardId === organizerCard.id) {

        handleUpdateLayout(cardId, layout, persist);

        return;

      }

      const source = cards.find((card) => card.id === cardId);

      // 仅拖拽时做骑缝吸附；缩放手柄改变的是尺寸，吸附会让卡片横向跳动

      const resizing =

        source !== undefined &&

        (source.desktopLayout.width !== layout.width ||

          source.desktopLayout.height !== layout.height);

      const centerX = layout.xPct * viewportWidth + layout.width / 2;

      const snappedCenter = resizing

        ? centerX

        : splitterSnap(centerX, pageWidthPx);

      const pageStart = paneLeftPx + currentPage * pageWidthPx;
  const pageEnd = pageStart + pageWidthPx;
  const desiredX = snappedCenter - layout.width / 2;
  // 卡片夹在当前页范围内：不会跑到别的页，更不会叠进左栏
  const nextX = Math.min(
    Math.max(desiredX, pageStart),
    Math.max(pageStart, pageEnd - layout.width - 8),
  );
  // 拖到本页右边界松手：把这页的卡片移到下一页
  if (persist && desiredX + layout.width > pageEnd - 48 && currentPage + 1 < pagedLayout.pageCount) {
    setPage(currentPage + 1);
  }

      const nextXPct = Number((nextX / viewportWidth).toFixed(4));

      // 松手后视图跟到卡片所在页：拖到右边松手即“落在第 2 页”（拖拽中不切页，避免容器平移把卡片从光标下带走）

      if (persist && pageWidthPx > 0) {

        const targetPage = Math.floor((nextX + layout.width / 2) / pageWidthPx);

        if (targetPage >= 0 && targetPage !== currentPage && targetPage < 8) {

          setPage(targetPage);

        }

      }

      if (nextXPct === layout.xPct) {

        handleUpdateLayout(cardId, layout, persist);

        return;

      }

      handleUpdateLayout(cardId, { ...layout, xPct: nextXPct }, persist);

    },

    [

      cards,

      handleUpdateLayout,

      organizerCard,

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

        const targetPage = Math.floor(centerX / Math.max(1, pageWidthPx));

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



  // 新建卡片落在当前页：先记账，等新卡片进 state 后把它的坐标挪到本页
  const pendingCreatePageRef = useRef<number | null>(null);
  const handleCreateCardOnPage = useCallback(
    (draft: Parameters<typeof handleCreateCard>[0]) => {
      pendingCreatePageRef.current = currentPage;
      handleCreateCard(draft);
    },
    [currentPage, handleCreateCard],
  );
  useEffect(() => {
    const pendingPage = pendingCreatePageRef.current;
    if (pendingPage === null) {
      return;
    }
    pendingCreatePageRef.current = null;
    if (pendingPage === 0) {
      return;
    }
    const newest = cards[cards.length - 1];
    if (!newest) {
      return;
    }
    const targetX = paneLeftPx + pendingPage * pageWidthPx + 96;
    handleUpdateLayout(
      newest.id,
      { ...newest.desktopLayout, xPct: Number((targetX / viewportWidth).toFixed(4)) },
      true,
    );
  }, [cards, handleUpdateLayout, paneLeftPx, pageWidthPx, viewportWidth]);

  const renderDesktopCard = (card: CardInstance) => (

    <CardContent

      key={card.id}

      card={card}

      plugins={plugins}

      enabledPluginIds={settings.enabledPlugins}

      dockEdge={settings.dockEdge}

      themeTokens={activeTheme.tokens}

      layoutLocked={settings.layoutLocked}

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

        {organizerCard && (
          <div
            data-hit-region={overlayOpen ? undefined : "card"}
            data-testid="desktop-splitter"
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整左右栏宽度"
            onMouseDown={startSplitterDrag}
            style={{ left: paneLeftPx - 4, zIndex: overlayOpen ? -1 : 70 }}
            className={`group absolute top-0 bottom-0 w-2 cursor-col-resize ${overlayOpen ? "pointer-events-none opacity-0" : ""}`}
          >
            <span className="mx-auto block h-full w-[2px] bg-[var(--td-accent)] opacity-0 transition-opacity group-hover:opacity-60" />
          </div>
        )}
        {fixedCards.map(renderDesktopCard)}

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

        onAlignDesktop={handleApplyRecommendedLayout}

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

          handleApplyRecommendedLayout();

          setGalleryOpen(false);

        }}

        onCreateCard={handleCreateCardOnPage}

        onClose={() => setGalleryOpen(false)}

      />

    </main>

  );

}


