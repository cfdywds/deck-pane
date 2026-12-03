// 桌面散开态透明画布主组件：无外框纯画布、主题注入、五类卡片分发、悬浮球控制与动态命中矩形上报
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CardContent } from "../components/CardContent";
import { CardGalleryModal } from "../components/CardGalleryModal";
import { FloatingOrb } from "../components/FloatingOrb";
import { CardLayerProvider } from "../shared/cardLayer";
import { isTauriRuntime } from "../shared/ipc";
import { openSettingsWindow } from "../shared/ipc";
import { readWallpaperInfo } from "../shared/ipc";
import { saveSettings } from "../shared/ipc";
import { updateDesktopHitRects } from "../shared/ipc";
import type { HitRect } from "../shared/ipc";
import type { DockSettings } from "../shared/types";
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

  return (
    <main
      ref={canvasRef}
      data-window="desktop"
      className="relative w-screen h-screen overflow-hidden bg-transparent select-none"
    >
      <CardLayerProvider value={cardLayerValue}>
        {visibleCards.map((card) => (
          <CardContent
            key={card.id}
            card={card}
            plugins={plugins}
            enabledPluginIds={settings.enabledPlugins}
            dockEdge={settings.dockEdge}
            themeTokens={activeTheme.tokens}
            layoutLocked={settings.layoutLocked}
            onUpdateCard={handleUpdateCard}
            onUpdateLayout={handleUpdateLayout}
            onDeleteCard={handleDeleteCard}
          />
        ))}
      </CardLayerProvider>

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
        onCreateCard={handleCreateCard}
        onClose={() => setGalleryOpen(false)}
      />
    </main>
  );
}
