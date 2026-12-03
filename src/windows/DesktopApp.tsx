// 桌面散开态透明画布主组件：无外框纯画布、主题注入、五类卡片分发、悬浮球控制与动态命中矩形上报
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import { CardContent } from "../components/CardContent";
import { CardGalleryModal } from "../components/CardGalleryModal";
import { FloatingOrb } from "../components/FloatingOrb";
import { isTauriRuntime } from "../shared/ipc";
import { openSettingsWindow } from "../shared/ipc";
import { readWallpaperInfo } from "../shared/ipc";
import { saveCards } from "../shared/ipc";
import { saveSettings } from "../shared/ipc";
import { updateDesktopHitRects } from "../shared/ipc";
import type { HitRect } from "../shared/ipc";
import { autoAlignDesktopCards } from "../shared/layoutEngine";
import type { DockSettings } from "../shared/types";
import { useCardWorkspace } from "../shared/useCardWorkspace";
import { useNativeFileDrop } from "../shared/useNativeFileDrop";

/**
 * 桌面散开态透明画布组件
 */
export function DesktopApp() {
  useNativeFileDrop();
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const windowOriginRef = useRef<{ x: number; y: number } | null>(null);
  const [allCardsHidden, setAllCardsHidden] = useState(false);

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
    setCards,
    settings,
    setSettings,
    plugins,
    activeTheme,
    galleryOpen,
    setGalleryOpen,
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

  const handleAlignDesktop = useCallback(() => {
    const vp = getDesktopViewport();
    setCards((prev) => {
      const aligned = autoAlignDesktopCards(prev, vp);
      void saveCards(aligned);
      return aligned;
    });
  }, [getDesktopViewport, setCards]);

  const visibleCards = allCardsHidden ? [] : cards.filter((c) => !c.hidden);
  const hiddenCards = cards.filter((c) => c.hidden);

  return (
    <main
      ref={canvasRef}
      data-window="desktop"
      className="relative w-screen h-screen overflow-hidden bg-transparent select-none"
    >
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

      <FloatingOrb
        xPct={settings.orbPosition.xPct}
        yPct={settings.orbPosition.yPct}
        allCardsHidden={allCardsHidden}
        onMove={handleOrbMove}
        onMoveEnd={handleOrbMoveEnd}
        onNewCard={() => setGalleryOpen(true)}
        onCycleTheme={handleCycleTheme}
        onAlignDesktop={handleAlignDesktop}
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
