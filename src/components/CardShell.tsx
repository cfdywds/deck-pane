// 桌面悬浮卡片通用外壳：毛玻璃样式、拖拽定位（16px 吸附）、悬停显隐操作栏、更多菜单与右下角拖拽缩放
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useCardLayer } from "../shared/cardLayer";
import { MAX_DESKTOP_PAGES, PAGE_BAR_RESERVE_PX } from "../shared/pagination";
import type { CardInstance } from "../shared/types";
import type { DesktopRect } from "../shared/types";

interface Props {
  card: CardInstance;
  layoutLocked: boolean;
  variant?: "desktop" | "drawer";
  drawerAxis?: "vertical" | "horizontal";
  onMoveInDrawer?: (direction: -1 | 1) => void;
  onUpdateCard: (next: CardInstance) => void;
  onUpdateLayout: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard: (cardId: string) => void;
  onOpenAddEntry?: () => void;
  extraHeaderActions?: ReactNode;
  children: ReactNode;
}

const MIN_CARD_WIDTH = 224;
const MIN_CARD_HEIGHT = 176;
/** 拖拽卡片靠近左右边缘触发跨页引导与停留自动翻页的像素热区 */
const DRAG_EDGE_ZONE_PX = 28;
/** 光标在边缘停留后自动翻页的延迟（ms） */
const DRAG_EDGE_HOLD_MS = 450;

/**
 * 桌面悬浮卡片容器外壳：日常隐藏编辑按钮，悬停标题栏淡入 + 与 ⋯ 控制按钮
 */
export function CardShell({
  card,
  layoutLocked,
  variant = "desktop",
  drawerAxis = "vertical",
  onMoveInDrawer,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
  onOpenAddEntry,
  extraHeaderActions,
  children,
}: Props) {
  const isDrawer = variant === "drawer";
  const isCollapsed = Boolean(card.collapsed);
  const {
    zIndex: desktopZIndex,
    bringToFront,
    paneLeftPx,
    isFixed,
    pageCount,
    maxPages,
    currentPage,
    onMoveCardToPage,
    onDragEdgeHint,
    onDragEdgeFlip,
  } = useCardLayer(card.id);
  const inPagedSlot = !isDrawer && !isFixed && onMoveCardToPage !== undefined;
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState(card.title);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setTitleDraft(card.title);
  }, [card.title]);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const handleOutsideMouseDown = (evt: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(evt.target as Node)) {
        setMenuOpen(false);
        setConfirmDelete(false);
      }
    };
    const handleKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") {
        setMenuOpen(false);
        setConfirmDelete(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuOpen]);

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (layoutLocked || isDrawer) {
      return;
    }
    if ((e.target as HTMLElement).closest("button, input, textarea, select")) {
      return;
    }
    e.preventDefault();

    const vpW = Math.max(window.innerWidth, 320);
    const vpH = Math.max(window.innerHeight, 240);
    const startX = e.clientX;
    const startY = e.clientY;
    const baseX = Math.round(card.desktopLayout.xPct * vpW);
    const baseY = card.desktopLayout.canvasY ?? Math.round(card.desktopLayout.yPct * vpH);
    let activePage = currentPage;
    let edgeHint: "prev" | "next" | null = null;
    let edgeTimer: number | null = null;
    // 停留自动翻页后锁定边缘，避免松手瞬间再次触发跨页导致一次操作连翻两页
    let flippedByHold = false;
    let latestLayout = card.desktopLayout;

    const clearEdgeTimer = () => {
      if (edgeTimer !== null) {
        window.clearTimeout(edgeTimer);
        edgeTimer = null;
      }
    };

    const updateEdgeHint = (next: "prev" | "next" | null) => {
      if (edgeHint === next) return;
      edgeHint = next;
      onDragEdgeHint?.(next);
      clearEdgeTimer();
      if (next && onDragEdgeFlip) {
        const direction: -1 | 1 = next === "prev" ? -1 : 1;
        edgeTimer = window.setTimeout(() => {
          edgeTimer = null;
          if (onDragEdgeFlip(direction)) {
            activePage = Math.max(0, Math.min(maxPages - 1, activePage + direction));
            flippedByHold = true;
            edgeHint = null;
            onDragEdgeHint?.(null);
            // 翻入新页后将卡片坐标钳回页内合法区间，避免松手时因仍处于边缘越界坐标触发二次跨页
            const safeMinX = Math.max(8, paneLeftPx + 16);
            const safeMaxX = Math.max(safeMinX, vpW - latestLayout.width - 16);
            const landedX = direction > 0 ? safeMinX : safeMaxX;
            latestLayout = {
              ...latestLayout,
              page: activePage,
              xPct: Number((landedX / vpW).toFixed(4)),
            };
            onUpdateLayout(card.id, latestLayout, false);
          }
        }, DRAG_EDGE_HOLD_MS);
      }
    };

    const computeSnappedLayout = (clientX: number, clientY: number): DesktopRect => {
      const rawX = baseX + (clientX - startX);
      const rawY = baseY + (clientY - startY);
      const snappedX = Math.round(rawX / 16) * 16;
      const snappedY = Math.round(rawY / 16) * 16;
      const maxX = Math.max(8, vpW * MAX_DESKTOP_PAGES - card.desktopLayout.width - 8);
      const bottomReserve = inPagedSlot ? PAGE_BAR_RESERVE_PX : 8;
      const maxY = Math.max(8, vpH - card.desktopLayout.height - bottomReserve);
      const clampedX = Math.max(8, Math.min(maxX, snappedX));
      const clampedY = Math.max(8, Math.min(maxY, snappedY));
      return {
        ...card.desktopLayout,
        ...(card.desktopLayout.page !== undefined ? { page: activePage } : {}),
        xPct: Number((clampedX / vpW).toFixed(4)),
        yPct: Number((clampedY / vpH).toFixed(4)),
        ...(card.desktopLayout.canvasY !== undefined ? { canvasY: clampedY } : {}),
      };
    };

    let lastClientX = startX;
    let movedHorizontally = false;

    const onMouseMove = (mv: MouseEvent) => {
      lastClientX = mv.clientX;
      if (Math.abs(mv.clientX - startX) > 12) {
        movedHorizontally = true;
      }
      latestLayout = computeSnappedLayout(mv.clientX, mv.clientY);
      onUpdateLayout(card.id, latestLayout, false);
      if (inPagedSlot) {
        const inPrevEdge = activePage > 0 && mv.clientX <= paneLeftPx + DRAG_EDGE_ZONE_PX;
        const inNextEdge = activePage + 1 < maxPages && mv.clientX >= vpW - DRAG_EDGE_ZONE_PX;
        if (!inPrevEdge && !inNextEdge) {
          flippedByHold = false;
          updateEdgeHint(null);
        } else if (!flippedByHold) {
          updateEdgeHint(inPrevEdge ? "prev" : "next");
        }
      }
    };

    const onMouseUp = () => {
      clearEdgeTimer();
      const releaseEdge = edgeHint;
      edgeHint = null;
      onDragEdgeHint?.(null);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      // 仅对显式分页卡片，在真正拖动到边缘热区松手且未由停留自动翻页时触发跨页信号
      let finalLayout = latestLayout;
      if (inPagedSlot && flippedByHold && card.desktopLayout.page !== undefined) {
        const safeMinX = Math.max(8, paneLeftPx);
        const safeMaxX = Math.max(safeMinX, vpW - latestLayout.width - 8);
        const clampedScreenX = Math.max(
          safeMinX,
          Math.min(safeMaxX, latestLayout.xPct * vpW),
        );
        finalLayout = {
          ...latestLayout,
          page: activePage,
          xPct: Number((clampedScreenX / vpW).toFixed(4)),
        };
      } else if (
        inPagedSlot &&
        !flippedByHold &&
        movedHorizontally &&
        card.desktopLayout.page !== undefined &&
        releaseEdge === "prev" &&
        activePage > 0 &&
        lastClientX <= paneLeftPx + DRAG_EDGE_ZONE_PX
      ) {
        finalLayout = {
          ...latestLayout,
          xPct: Number(((paneLeftPx - 48) / vpW).toFixed(4)),
        };
      } else if (
        inPagedSlot &&
        !flippedByHold &&
        movedHorizontally &&
        releaseEdge === "next" &&
        activePage + 1 < maxPages &&
        lastClientX >= vpW - DRAG_EDGE_ZONE_PX
      ) {
        finalLayout = {
          ...latestLayout,
          xPct: Number(((vpW - latestLayout.width + 48) / vpW).toFixed(4)),
        };
      }
      onUpdateLayout(card.id, finalLayout, true);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  const handleResizeMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (layoutLocked) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();

    const vpW = Math.max(window.innerWidth, 320);
    const vpH = Math.max(window.innerHeight, 240);
    const startX = e.clientX;
    const startY = e.clientY;
    const baseW = card.desktopLayout.width;
    const baseH = card.desktopLayout.height;
    const leftPx = Math.round(card.desktopLayout.xPct * vpW);
    const topPx = card.desktopLayout.canvasY ?? Math.round(card.desktopLayout.yPct * vpH);
    const maxW = Math.max(MIN_CARD_WIDTH, vpW - leftPx - 8);
    const bottomReserve = inPagedSlot ? PAGE_BAR_RESERVE_PX : 8;
    const maxH = Math.max(MIN_CARD_HEIGHT, vpH - topPx - bottomReserve);
    let latestLayout = card.desktopLayout;

    const computeResizedLayout = (clientX: number, clientY: number): DesktopRect => {
      const snappedW = Math.round((baseW + (clientX - startX)) / 16) * 16;
      const snappedH = Math.round((baseH + (clientY - startY)) / 16) * 16;
      return {
        ...card.desktopLayout,
        width: Math.max(MIN_CARD_WIDTH, Math.min(maxW, snappedW)),
        height: Math.max(MIN_CARD_HEIGHT, Math.min(maxH, snappedH)),
      };
    };

    const onMouseMove = (mv: MouseEvent) => {
      latestLayout = computeResizedLayout(mv.clientX, mv.clientY);
      onUpdateLayout(card.id, latestLayout, false);
    };

    const onMouseUp = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      onUpdateLayout(card.id, latestLayout, true);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  const commitRename = () => {
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== card.title) {
      onUpdateCard({
        ...card,
        title: trimmed,
      });
    } else {
      setTitleDraft(card.title);
    }
    setRenaming(false);
    setMenuOpen(false);
  };

  const vpW = Math.max(window.innerWidth, 320);
  const vpH = Math.max(window.innerHeight, 240);
  const resolvedTopPx =
    card.desktopLayout.canvasY !== undefined
      ? Math.max(8, Math.min(card.desktopLayout.canvasY, Math.max(8, vpH - PAGE_BAR_RESERVE_PX - 80)))
      : undefined;

  const sectionStyle = isDrawer
    ? {
        backgroundColor: "var(--td-card-bg)",
        borderColor: "var(--td-card-border)",
        borderRadius: "var(--td-card-radius)",
        color: "var(--td-text-primary)",
      }
    : {
        left: inPagedSlot
          ? `${Math.max(0, Math.round(card.desktopLayout.xPct * vpW - paneLeftPx))}px`
          : `${card.desktopLayout.xPct * 100}%`,
        top:
          resolvedTopPx !== undefined
            ? `${resolvedTopPx}px`
            : `${card.desktopLayout.yPct * 100}%`,
        width: `${card.desktopLayout.width}px`,
        height: isCollapsed ? "44px" : `${card.desktopLayout.height}px`,
        zIndex: desktopZIndex,
        backgroundColor: "var(--td-card-bg)",
        borderColor: "var(--td-card-border)",
        borderRadius: "var(--td-card-radius)",
        color: "var(--td-text-primary)",
      };

  const sectionClassName = isDrawer
    ? `group/card relative flex flex-col border shadow-sm transition-shadow ${
        drawerAxis === "horizontal"
          ? "w-[300px] shrink-0 h-full min-h-0"
          : isCollapsed
            ? "w-full shrink-0"
            : "w-full shrink-0 min-h-[240px] max-h-[340px]"
      }`
    : `group/card ${inPagedSlot ? "absolute" : "fixed"} z-20 flex flex-col border shadow-[0_12px_30px_rgba(15,23,42,0.14),inset_0_1px_0_rgba(255,255,255,0.42)] transition-shadow`;

  return (
    <section
      data-hit-region="card"
      data-card-id={card.id}
      onMouseDownCapture={!isDrawer ? bringToFront : undefined}
      style={sectionStyle}
      className={sectionClassName}
    >
      <header
        onMouseDown={handleHeaderMouseDown}
        className={`flex items-center justify-between gap-2 px-3.5 shrink-0 ${
          isCollapsed ? "py-2.5" : "pt-3 pb-2"
        } ${
          layoutLocked || isDrawer
            ? "cursor-default"
            : "cursor-grab active:cursor-grabbing"
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          {renaming ? (
            <input
              type="text"
              value={titleDraft}
              autoFocus
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  commitRename();
                } else if (e.key === "Escape") {
                  setTitleDraft(card.title);
                  setRenaming(false);
                }
              }}
              className="w-full rounded-md px-1.5 py-0.5 text-xs font-semibold td-input-surface text-slate-900 border td-border-soft outline-none"
            />
          ) : (
            <h2 className="text-xs font-semibold truncate tracking-tight text-[var(--td-text-primary)]">
              {card.title}
            </h2>
          )}
          {card.pinnedInDrawer && (
            <span
              title="已固定到边缘抽屉"
              className="text-[10px] text-[var(--td-accent)] shrink-0"
            >
              📌
            </span>
          )}
        </div>

        <div
          data-testid="card-header-actions"
          className={`flex items-center gap-1 transition-opacity shrink-0 ${
            menuOpen || isCollapsed
              ? "opacity-100"
              : isDrawer
                ? "opacity-80 group-hover/card:opacity-100 focus-within:opacity-100"
                : "opacity-0 group-hover/card:opacity-100 focus-within:opacity-100"
          }`}
        >
          <button
            type="button"
            data-testid={`card-collapse-toggle-${card.id}`}
            title={isCollapsed ? "展开卡片" : "折叠卡片"}
            aria-label={isCollapsed ? "展开卡片" : "折叠卡片"}
            onClick={(e) => {
              e.stopPropagation();
              onUpdateCard({
                ...card,
                collapsed: !isCollapsed,
              });
            }}
            className="w-6 h-6 rounded-lg flex items-center justify-center td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
          >
            <svg
              viewBox="0 0 24 24"
              className={`w-3.5 h-3.5 transition-transform ${
                isCollapsed ? "-rotate-90" : "rotate-0"
              }`}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M6 9l6 6 6-6" />
            </svg>
          </button>
          {isDrawer && onMoveInDrawer && (
            <>
              <button
                type="button"
                title="抽屉中上移"
                onClick={(e) => {
                  e.stopPropagation();
                  onMoveInDrawer(-1);
                }}
                className="w-6 h-6 rounded-lg flex items-center justify-center text-[11px] td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
              >
                {drawerAxis === "horizontal" ? "←" : "↑"}
              </button>
              <button
                type="button"
                title="抽屉中下移"
                onClick={(e) => {
                  e.stopPropagation();
                  onMoveInDrawer(1);
                }}
                className="w-6 h-6 rounded-lg flex items-center justify-center text-[11px] td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
              >
                {drawerAxis === "horizontal" ? "→" : "↓"}
              </button>
            </>
          )}

          {extraHeaderActions}

          {onOpenAddEntry && (
            <button
              type="button"
              title="添加条目"
              onClick={(e) => {
                e.stopPropagation();
                onOpenAddEntry();
              }}
              className="w-6 h-6 rounded-lg flex items-center justify-center text-xs font-bold td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
            >
              +
            </button>
          )}

          <div ref={menuRef} className="relative">
            <button
              type="button"
              title="卡片选项"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmDelete(false);
                setMenuOpen((prev) => !prev);
              }}
              className="w-6 h-6 rounded-lg flex items-center justify-center text-xs td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
            >
              ⋯
            </button>

            {menuOpen && (
              <div
                data-hit-region="modal"
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-7 z-50 w-44 rounded-xl border td-border-soft td-modal-surface shadow-xl p-1.5 text-xs space-y-1 text-[var(--td-text-primary)]"
              >
                <button
                  type="button"
                  onClick={() => {
                    setRenaming(true);
                    setMenuOpen(false);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:td-surface-hover"
                >
                  重命名
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onUpdateCard({
                      ...card,
                      collapsed: !isCollapsed,
                    });
                    setMenuOpen(false);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:td-surface-hover"
                >
                  {isCollapsed ? "展开卡片内容" : "折叠卡片"}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onUpdateCard({
                      ...card,
                      pinnedInDrawer: !card.pinnedInDrawer,
                    });
                    setMenuOpen(false);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:td-surface-hover"
                >
                  {card.pinnedInDrawer ? "取消固定到抽屉" : "固定到抽屉"}
                </button>

                {onMoveCardToPage && (
                  <div className="px-2 py-1.5 rounded-lg border td-border-subtle space-y-1">
                    <div className="text-[10px] text-[var(--td-text-muted)]">
                      移动到页面
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {Array.from({ length: pageCount }, (_, pIdx) => {
                        const isCurrent = pIdx === currentPage;
                        return (
                          <button
                            key={pIdx}
                            type="button"
                            disabled={isCurrent}
                            data-testid={`card-move-page-${pIdx}`}
                            onClick={() => {
                              setMenuOpen(false);
                              onMoveCardToPage(pIdx);
                            }}
                            className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                              isCurrent
                                ? "bg-[var(--td-accent)] text-white cursor-default"
                                : "td-surface-hover text-[var(--td-text-primary)] hover:brightness-95"
                            }`}
                          >
                            {pIdx + 1}
                          </button>
                        );
                      })}
                      {pageCount < maxPages && (
                        <button
                          type="button"
                          data-testid="card-move-page-new"
                          title="新建空白页并将卡片移入"
                          onClick={() => {
                            setMenuOpen(false);
                            onMoveCardToPage(pageCount);
                          }}
                          className="px-2 py-0.5 rounded-md text-[11px] font-medium td-surface-hover text-[var(--td-accent)] hover:brightness-95"
                        >
                          + 新页
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    onUpdateCard({
                      ...card,
                      hidden: true,
                    });
                    setMenuOpen(false);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:td-surface-hover"
                >
                  隐藏卡片
                </button>

                {!confirmDelete ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg text-rose-600 hover:bg-rose-500/15"
                  >
                    删除卡片
                  </button>
                ) : (
                  <div className="flex items-center gap-1 px-1 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onDeleteCard(card.id);
                      }}
                      className="flex-1 px-2 py-1 rounded-md bg-rose-600 text-white text-[10px] font-semibold"
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="px-2 py-1 rounded-md td-surface-hover text-[10px]"
                    >
                      取消
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {!isCollapsed && (
        <div className="flex-1 min-h-0 px-3 pb-3 overflow-y-auto">
          {children}
        </div>
      )}

      {!isCollapsed && !layoutLocked && !isDrawer && (
        <div
          role="separator"
          title="拖拽调整卡片尺寸"
          aria-label="调整卡片尺寸"
          onMouseDown={handleResizeMouseDown}
          className="absolute right-1 bottom-1 z-10 w-5 h-5 flex items-center justify-center text-[11px] text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] opacity-0 group-hover/card:opacity-100 cursor-nwse-resize select-none"
        >
          ↘
        </div>
      )}
    </section>
  );
}
