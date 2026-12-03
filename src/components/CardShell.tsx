// 桌面悬浮卡片通用外壳：毛玻璃样式、拖拽定位（16px 吸附）、悬停显隐操作栏、更多菜单与右下角拖拽缩放
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useCardLayer } from "../shared/cardLayer";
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

const SIZE_PRESETS = [
  { label: "紧凑", width: 256, height: 224 },
  { label: "标准", width: 304, height: 320 },
  { label: "宽幅", width: 384, height: 352 },
  { label: "大屏", width: 448, height: 416 },
];

const MIN_CARD_WIDTH = 224;
/** 桌面最多允许 4 页横向空间，卡片可被拖到后续页（翻页只做视图平移） */
const MAX_DESKTOP_PAGES = 4;
const MIN_CARD_HEIGHT = 176;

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
  const { zIndex: desktopZIndex, bringToFront } = useCardLayer(card.id);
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
    const baseY = Math.round(card.desktopLayout.yPct * vpH);
    let latestLayout = card.desktopLayout;

    const computeSnappedLayout = (clientX: number, clientY: number): DesktopRect => {
      const rawX = baseX + (clientX - startX);
      const rawY = baseY + (clientY - startY);
      const snappedX = Math.round(rawX / 16) * 16;
      const snappedY = Math.round(rawY / 16) * 16;
      const maxX = Math.max(8, vpW * MAX_DESKTOP_PAGES - card.desktopLayout.width - 8);
      const maxY = Math.max(8, vpH - card.desktopLayout.height - 8);
      const clampedX = Math.max(8, Math.min(maxX, snappedX));
      const clampedY = Math.max(8, Math.min(maxY, snappedY));
      return {
        ...card.desktopLayout,
        xPct: Number((clampedX / vpW).toFixed(4)),
        yPct: Number((clampedY / vpH).toFixed(4)),
      };
    };

    const onMouseMove = (mv: MouseEvent) => {
      latestLayout = computeSnappedLayout(mv.clientX, mv.clientY);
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
    const topPx = Math.round(card.desktopLayout.yPct * vpH);
    const maxW = Math.max(MIN_CARD_WIDTH, vpW * MAX_DESKTOP_PAGES - leftPx - 8);
    const maxH = Math.max(MIN_CARD_HEIGHT, vpH - topPx - 8);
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

  const sectionStyle = isDrawer
    ? {
        backgroundColor: "var(--td-card-bg)",
        borderColor: "var(--td-card-border)",
        borderRadius: "var(--td-card-radius)",
        color: "var(--td-text-primary)",
      }
    : {
        left: `${card.desktopLayout.xPct * 100}%`,
        top: `${card.desktopLayout.yPct * 100}%`,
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
    : "group/card fixed z-20 flex flex-col border shadow-[0_12px_30px_rgba(15,23,42,0.14),inset_0_1px_0_rgba(255,255,255,0.42)] transition-shadow";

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

                {!isDrawer && card.pluginTypeId !== "desktop-organizer" && (
                  <>
                    <div className="px-2.5 py-1 text-[10px] text-[var(--td-text-muted)]">
                      调整尺寸
                    </div>
                    <div className="grid grid-cols-2 gap-1 px-1.5 pb-1">
                      {SIZE_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => {
                            onUpdateLayout(
                              card.id,
                              {
                                ...card.desktopLayout,
                                width: preset.width,
                                height: preset.height,
                              },
                              true,
                            );
                            setMenuOpen(false);
                          }}
                          className="px-2 py-1 rounded-md text-[10px] td-surface-hover hover:td-surface-hover"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </>
                )}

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
