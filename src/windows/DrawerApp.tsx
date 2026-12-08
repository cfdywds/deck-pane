// 边缘滑出抽屉主组件：支持四向停靠布局、全局搜索过滤、仅抽屉重排、单源落盘与防误触自动隐藏保护
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CardContent } from "../components/CardContent";
import { CardGalleryModal } from "../components/CardGalleryModal";
import { DeckContextMenuHost } from "../components/DeckContextMenuHost";
import { EdgeDrawerBar } from "../components/EdgeDrawerBar";
import { PageDots } from "../components/PageDots";
import { hideDrawer } from "../shared/ipc";
import { isTauriRuntime } from "../shared/ipc";
import { listenHotkeyGlobalSearch } from "../shared/ipc";
import { openSettingsWindow } from "../shared/ipc";
import { saveCards } from "../shared/ipc";
import type { LoadedPlugin } from "../shared/ipc";
import { reorderDrawerCards } from "../shared/layoutEngine";
import { paginateItems } from "../shared/pagination";
import type { CardInstance } from "../shared/types";
import type { DockSettings } from "../shared/types";
import { TodoSourcesProvider } from "../shared/todoSources";
import { useCardWorkspace } from "../shared/useCardWorkspace";
import {
  installNativeContextMenuGuard,
  isNativeContextMenuOpen,
} from "../shared/nativeContextMenu";
import { installTileSelectionGuard } from "../shared/tileSelection";
import { useNativeFileDrop } from "../shared/useNativeFileDrop";

interface DrawerAppProps {
  initialCards?: CardInstance[];
  initialSettings?: DockSettings;
  initialPlugins?: LoadedPlugin[];
}

/** 抽屉每页卡片数：横向 4 张一排、纵向 2×2，均可在一屏内完整显示 */
const DRAWER_PAGE_SIZE = 4;

/**
 * 判断卡片是否匹配抽屉顶部搜索关键词
 */
function matchesSearchQuery(card: CardInstance, keyword: string): boolean {
  if (!keyword) {
    return true;
  }
  const needle = keyword.toLowerCase();
  if (card.title.toLowerCase().includes(needle)) {
    return true;
  }
  if (card.mirrorFolderPath?.toLowerCase().includes(needle)) {
    return true;
  }
  return card.items.some((item) => {
    const fields = [item.title, item.subtitle, item.url, item.targetPath];
    return fields.some((field) => field?.toLowerCase().includes(needle));
  });
}

/**
 * 边缘滑出抽屉窗口主视图
 */
export function DrawerApp({
  initialCards,
  initialSettings,
  initialPlugins,
}: DrawerAppProps) {
  useNativeFileDrop();
  const getDrawerViewport = useCallback(
    () => ({
      width: Math.max(window.screen?.availWidth ?? 1280, 800),
      height: Math.max(window.screen?.availHeight ?? 720, 600),
    }),
    [],
  );

  const {
    cards,
    setCards,
    settings,
    plugins,
    activeTheme,
    galleryOpen,
    setGalleryOpen,
    handleUpdateCard,
    handleUpdateLayout,
    handleDeleteCard,
    handleRestoreCard,
    handleAddStarterCards,
    handleCreateCard,
    handleCycleTheme,
    handleUpdateOrganizerTileSize,
  } = useCardWorkspace({
    initialCards,
    initialSettings,
    initialPlugins,
    getViewportSize: getDrawerViewport,
  });

  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [pinned, setPinned] = useState(false);
  const [addEntryCardId, setAddEntryCardId] = useState<string | null>(null);
  const [dragSourceCardId, setDragSourceCardId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const internalDragActiveRef = useRef(false);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    const unlistenPromise = listenHotkeyGlobalSearch(() => {
      if (active) {
        searchInputRef.current?.focus();
      }
    });

    return () => {
      active = false;
      clearHideTimer();
      void unlistenPromise.then((fn) => fn());
    };
  }, [clearHideTimer]);

  useEffect(() => installNativeContextMenuGuard(), []);
  useEffect(() => installTileSelectionGuard(), []);

  const canAutoHide = useCallback(() => {
    if (pinned || internalDragActiveRef.current) {
      return false;
    }
    if (isNativeContextMenuOpen()) {
      return false;
    }
    if (galleryOpen || addEntryCardId !== null) {
      return false;
    }
    if (document.querySelector('[data-hit-region="modal"]') !== null) {
      return false;
    }
    const activeTag = document.activeElement?.tagName?.toUpperCase() ?? "";
    if (
      activeTag === "INPUT" ||
      activeTag === "TEXTAREA" ||
      activeTag === "SELECT" ||
      activeTag === "IFRAME"
    ) {
      return false;
    }
    return true;
  }, [addEntryCardId, galleryOpen, pinned]);

  const requestHideDrawer = useCallback(async () => {
    if (!canAutoHide()) {
      return;
    }
    if (isTauriRuntime()) {
      const visible = await getCurrentWindow()
        .isVisible()
        .catch(() => true);
      if (!visible) {
        return;
      }
    }
    await hideDrawer();
  }, [canAutoHide]);

  useEffect(() => {
    const handleWindowBlur = () => {
      clearHideTimer();
      void requestHideDrawer();
    };
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      window.removeEventListener("blur", handleWindowBlur);
    };
  }, [clearHideTimer, requestHideDrawer]);

  const handleMouseEnter = () => {
    clearHideTimer();
  };

  const handleMouseLeave = () => {
    if (internalDragActiveRef.current) {
      return;
    }
    clearHideTimer();
    const delayMs = Math.max(0, settings.hideDelayMs);
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      void requestHideDrawer();
    }, delayMs);
  };

  /** 跨卡写回：提醒卡编辑其他卡片的待办时，按来源卡片 id 更新 */
  const handlePatchCard = (cardId: string, todos: unknown[]) => {
    const target = cards.find((c) => c.id === cardId);
    if (!target) {
      return;
    }
    handleUpdateCard({
      ...target,
      pluginConfig: { ...(target.pluginConfig ?? {}), todos },
    } as CardInstance);
  };

  const orderedCards = useMemo(() => {
    const keyword = search.trim();
    return [...cards]
      .filter(
        (c) =>
          !c.hidden &&
          !(c.hiddenInDrawer ?? c.pluginTypeId === "desktop-organizer"),
      )
      .sort((a, b) => a.drawerOrder - b.drawerOrder)
      .filter((c) => matchesSearchQuery(c, keyword));
  }, [cards, search]);

  // 抽屉无左栏固定：按固定容量分页并夹取越界页码
  const pagedDrawer = paginateItems(orderedCards, page, DRAWER_PAGE_SIZE);

  const handleMoveCardInDrawer = useCallback(
    (cardId: string, direction: -1 | 1) => {
      const currentIdx = orderedCards.findIndex((c) => c.id === cardId);
      const targetIdx = currentIdx + direction;
      if (
        currentIdx < 0 ||
        targetIdx < 0 ||
        targetIdx >= orderedCards.length
      ) {
        return;
      }
      const targetId = orderedCards[targetIdx].id;
      setCards((prev) => {
        const next = reorderDrawerCards(prev, cardId, targetId);
        void saveCards(next, { preserveDesktop: true });
        return next;
      });
    },
    [orderedCards, setCards],
  );

  const handleDropReorder = useCallback(
    (targetCardId: string) => {
      if (!dragSourceCardId || dragSourceCardId === targetCardId) {
        setDragSourceCardId(null);
        return;
      }
      setCards((prev) => {
        const next = reorderDrawerCards(prev, dragSourceCardId, targetCardId);
        void saveCards(next, { preserveDesktop: true });
        return next;
      });
      setDragSourceCardId(null);
    },
    [dragSourceCardId, setCards],
  );

  const isHorizontal =
    settings.dockEdge === "top" || settings.dockEdge === "bottom";
  const drawerAxis = isHorizontal ? "horizontal" : "vertical";
  const hiddenCards = useMemo(
    () => cards.filter((c) => c.hidden),
    [cards],
  );

  return (
    <main
      data-window="drawer"
      data-testid="drawer-root"
      data-dock-edge={settings.dockEdge}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onMouseDownCapture={clearHideTimer}
      onWheelCapture={clearHideTimer}
      onScrollCapture={clearHideTimer}
      style={{
        backgroundColor: "var(--td-card-bg)",
        borderColor: "var(--td-card-border)",
        color: "var(--td-text-primary)",
      }}
      className="h-screen w-screen p-3 rounded-2xl border shadow-2xl flex flex-col gap-2.5 overflow-hidden select-none"
    >
      <TodoSourcesProvider cards={cards}>
      <EdgeDrawerBar
        search={search}
        pinned={pinned}
        searchInputRef={searchInputRef}
        onSearchChange={(value) => {
          setSearch(value);
          setPage(0);
        }}
        onTogglePin={() => setPinned((prev) => !prev)}
        onNewCard={() => setGalleryOpen(true)}
        onCycleTheme={handleCycleTheme}
        onOpenSettings={() => void openSettingsWindow()}
      />

      <div
        data-testid="drawer-cards-container"
        className={
          isHorizontal
            ? "flex-1 min-h-0 flex flex-row gap-2.5 overflow-x-auto overflow-y-hidden pb-1"
            : "flex-1 min-h-0 flex flex-col space-y-2.5 overflow-y-auto overflow-x-hidden pr-1"
        }
      >
        {orderedCards.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-xs text-[var(--td-text-muted)]">
            <div>
              {search.trim() ? "没有找到匹配的卡片或条目" : "抽屉暂无可见卡片"}
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => setGalleryOpen(true)}
                className="px-3 py-1.5 rounded-xl bg-[var(--td-accent)] text-white text-[11px] font-medium"
              >
                + 新建第一张卡片
              </button>
              {!search.trim() && (
                <button
                  type="button"
                  onClick={handleAddStarterCards}
                  className="px-3 py-1.5 rounded-xl border td-border-soft td-surface-item text-[var(--td-text-primary)] text-[11px] font-medium hover:brightness-105"
                >
                  ✨ 一键生成默认卡片组
                </button>
              )}
            </div>
          </div>
        ) : isHorizontal ? (
          pagedDrawer.items.map((card) => (
            <div
              key={card.id}
              draggable
              onDragStart={(e) => {
                const target = e.target as HTMLElement | null;
                if (
                  target &&
                  target.closest(
                    "input,textarea,button,select,a,.overflow-y-auto",
                  )
                ) {
                  e.preventDefault();
                  return;
                }
                internalDragActiveRef.current = true;
                clearHideTimer();
                setDragSourceCardId(card.id);
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                internalDragActiveRef.current = false;
                handleDropReorder(card.id);
              }}
              onDragEnd={() => {
                internalDragActiveRef.current = false;
                setDragSourceCardId(null);
              }}
              className="h-full shrink-0"
            >
              <CardContent
                card={card}
                plugins={plugins}
                enabledPluginIds={settings.enabledPlugins}
                dockEdge={settings.dockEdge}
                themeTokens={activeTheme.tokens}
                layoutLocked={settings.layoutLocked}
                singleClickOpen={Boolean(settings.singleClickOpen)}
                organizerTileSize={settings.organizerTileSize}
                onUpdateOrganizerTileSize={handleUpdateOrganizerTileSize}
                variant="drawer"
                drawerAxis={drawerAxis}
                onMoveInDrawer={(dir) => handleMoveCardInDrawer(card.id, dir)}
                onModalOpenChange={(open) =>
                  setAddEntryCardId((prev) =>
                    open ? card.id : prev === card.id ? null : prev,
                  )
                }
                onUpdateCard={handleUpdateCard}
                onUpdateLayout={handleUpdateLayout}
                onDeleteCard={handleDeleteCard}
              />
            </div>
          ))
        ) : (
          <div className="grid grid-cols-2 gap-2.5 items-start">
            {pagedDrawer.items.map((card) => (
              <div
                key={card.id}
                draggable
                onDragStart={(e) => {
                  const target = e.target as HTMLElement | null;
                  if (
                    target &&
                    target.closest(
                      "input,textarea,button,select,a,.overflow-y-auto",
                    )
                  ) {
                    e.preventDefault();
                    return;
                  }
                  internalDragActiveRef.current = true;
                  clearHideTimer();
                  setDragSourceCardId(card.id);
                }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  internalDragActiveRef.current = false;
                  handleDropReorder(card.id);
                }}
                onDragEnd={() => {
                  internalDragActiveRef.current = false;
                  setDragSourceCardId(null);
                }}
                className={
                  card.desktopLayout.width >= 480 ? "col-span-2" : "min-w-0"
                }
              >
                <CardContent
                  card={card}
                  plugins={plugins}
                  enabledPluginIds={settings.enabledPlugins}
                  dockEdge={settings.dockEdge}
                  themeTokens={activeTheme.tokens}
                  layoutLocked={settings.layoutLocked}
                  singleClickOpen={Boolean(settings.singleClickOpen)}
                  organizerTileSize={settings.organizerTileSize}
                  onUpdateOrganizerTileSize={handleUpdateOrganizerTileSize}
                  variant="drawer"
                  drawerAxis={drawerAxis}
                  onMoveInDrawer={(dir) => handleMoveCardInDrawer(card.id, dir)}
                  onModalOpenChange={(open) =>
                    setAddEntryCardId((prev) =>
                      open ? card.id : prev === card.id ? null : prev,
                    )
                  }
                  onUpdateCard={handleUpdateCard}
                  onPatchCard={handlePatchCard}
                  onUpdateLayout={handleUpdateLayout}
                  onDeleteCard={handleDeleteCard}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {pagedDrawer.pageCount > 1 && (
        <div className="flex items-center justify-center shrink-0">
          <PageDots
            page={pagedDrawer.page}
            pageCount={pagedDrawer.pageCount}
            onJump={setPage}
          />
        </div>
      )}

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
        onCreateCard={(draft) => Boolean(handleCreateCard(draft))}
        onClose={() => setGalleryOpen(false)}
      />
      <DeckContextMenuHost />
      </TodoSourcesProvider>
    </main>
  );
}
