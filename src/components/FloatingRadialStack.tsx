// 环形快捷菜单 + 堆叠页卡悬浮球（复刻 orb-radial-stack-demo 效果，消费 --td-* 主题令牌，纯 GPU 合成动效）
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { MAX_DESKTOP_PAGES } from "../shared/pagination";
import "./FloatingRadialStack.css";

export interface RadialPageWireframe {
  /** 页内归一化矩形（0..100 百分比） */
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  accent?: boolean;
}

export interface RadialPagePreview {
  cardCount: number;
  wireframes: RadialPageWireframe[];
}

interface Props {
  xPct: number;
  yPct: number;
  currentPage: number; // 0-based
  pageCount: number;
  explicitPages: number;
  pagePreviews: RadialPagePreview[];
  canRemoveCurrentPage: boolean;
  allCardsHidden?: boolean;

  onMove: (xPct: number, yPct: number) => void;
  onMoveEnd: (xPct: number, yPct: number) => void;
  onPageChange: (page: number) => void;
  onAddPage: () => void;
  onRemovePage: () => void;

  onNewCard: () => void;
  onCycleTheme: () => void;
  onAlignDesktop: () => void;
  onToggleHideAllCards: () => void;
  onOpenSettings: () => void;
}

type ActionId =
  | "new-card"
  | "align-desktop"
  | "open-settings"
  | "toggle-hide-all"
  | "cycle-theme";

interface RadialAction {
  id: ActionId;
  label: string;
  angleDeg: number;
  icon: ReactNode;
  run: () => void;
  keepOpen?: boolean;
}

const PAGE_NAMES_KEY = "td_workspace_page_names_v1";
const HOVER_CLOSE_DELAY_MS = 160;
const RADIAL_RADIUS_PX = 64;

function readPageNames(): Record<number, string> {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem(PAGE_NAMES_KEY) ?? "{}",
    );
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return value as Record<number, string>;
  } catch {
    return {};
  }
}

export function FloatingRadialStack({
  xPct,
  yPct,
  currentPage,
  pageCount,
  explicitPages,
  pagePreviews,
  canRemoveCurrentPage,
  allCardsHidden = false,
  onMove,
  onMoveEnd,
  onPageChange,
  onAddPage,
  onRemovePage,
  onNewCard,
  onCycleTheme,
  onAlignDesktop,
  onToggleHideAllCards,
  onOpenSettings,
}: Props) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [names, setNames] = useState<Record<number, string>>(readPageNames);
  const [editingPage, setEditingPage] = useState<number | null>(null);
  const [draftName, setDraftName] = useState("");
  const [wheelLock, setWheelLock] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const hoverCloseTimer = useRef<number | null>(null);
  const wheelTimer = useRef<number | null>(null);
  const dragCleanup = useRef<(() => void) | null>(null);
  const isDraggingRef = useRef(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(PAGE_NAMES_KEY, JSON.stringify(names));
    } catch {
      // 忽略受限存储异常
    }
  }, [names]);

  const clearHoverCloseTimer = useCallback(() => {
    if (hoverCloseTimer.current !== null) {
      window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      dragCleanup.current?.();
      clearHoverCloseTimer();
      if (wheelTimer.current !== null) window.clearTimeout(wheelTimer.current);
    },
    [clearHoverCloseTimer],
  );

  // 点击锁定或重命名态临时监听外部点击与 Esc，空闲态零全局监听
  useEffect(() => {
    if (!open || (!pinned && editingPage === null)) return;
    const handleOutside = (evt: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(evt.target as Node)) {
        setPinned(false);
        setOpen(false);
        setEditingPage(null);
      }
    };
    const handleKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === "Escape" && editingPage === null) {
        setPinned(false);
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, pinned, editingPage]);

  const safePage = Math.max(0, Math.min(currentPage, pageCount - 1));
  const currentName =
    names[safePage] || `工作区 ${String(safePage + 1).padStart(2, "0")}`;

  const actions: RadialAction[] = useMemo(
    () => [
      {
        id: "new-card",
        label: "新建卡片",
        angleDeg: -90,
        run: onNewCard,
        icon: (
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
        ),
      },
      {
        id: "align-desktop",
        label: "重排紧凑布局",
        angleDeg: -18,
        run: onAlignDesktop,
        icon: (
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="14" width="7" height="7" rx="1.5" />
            <rect x="3" y="14" width="7" height="7" rx="1.5" />
          </svg>
        ),
      },
      {
        id: "open-settings",
        label: "设置与插件中心",
        angleDeg: 54,
        run: onOpenSettings,
        icon: (
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        ),
      },
      {
        id: "toggle-hide-all",
        label: allCardsHidden ? "显示全部卡片" : "隐藏卡片显示桌面",
        angleDeg: 126,
        run: onToggleHideAllCards,
        icon: allCardsHidden ? (
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
            <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
            <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
            <path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
            <line x1="2" y1="2" x2="22" y2="22" />
          </svg>
        ),
      },
      {
        id: "cycle-theme",
        label: "切换主题外观",
        angleDeg: 198,
        run: onCycleTheme,
        keepOpen: true,
        icon: (
          <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9">
            <circle cx="13.5" cy="6.5" r="0.8" fill="currentColor" />
            <circle cx="17.5" cy="10.5" r="0.8" fill="currentColor" />
            <circle cx="8.5" cy="7.5" r="0.8" fill="currentColor" />
            <circle cx="6.5" cy="12.5" r="0.8" fill="currentColor" />
            <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.6-.7 1.6-1.6 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16c3.3 0 6-2.7 6-6 0-4.9-4.5-8.6-10-8.6z" />
          </svg>
        ),
      },
    ],
    [
      allCardsHidden,
      onNewCard,
      onAlignDesktop,
      onOpenSettings,
      onToggleHideAllCards,
      onCycleTheme,
    ],
  );

  const handleMouseEnter = () => {
    if (isDraggingRef.current) return;
    clearHoverCloseTimer();
    setOpen(true);
  };

  const handleMouseLeave = () => {
    if (isDraggingRef.current || pinned || editingPage !== null) return;
    clearHoverCloseTimer();
    hoverCloseTimer.current = window.setTimeout(() => {
      hoverCloseTimer.current = null;
      setOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  };

  const beginDrag = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();

    const startX = event.clientX;
    const startY = event.clientY;
    const width = Math.max(window.innerWidth, 320);
    const height = Math.max(window.innerHeight, 240);
    const baseX = xPct * width;
    const baseY = yPct * height;
    let moved = false;
    let latest = { xPct, yPct };

    const move = (e: MouseEvent) => {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) {
        moved = true;
        isDraggingRef.current = true;
        clearHoverCloseTimer();
        setPinned(false);
        setOpen(false);
      }
      const x = Math.max(40, Math.min(width - 40, baseX + dx));
      const y = Math.max(48, Math.min(height - 56, baseY + dy));
      latest = {
        xPct: Number((x / width).toFixed(4)),
        yPct: Number((y / height).toFixed(4)),
      };
      onMove(latest.xPct, latest.yPct);
    };

    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      dragCleanup.current = null;
      isDraggingRef.current = false;
      if (moved) {
        onMoveEnd(latest.xPct, latest.yPct);
      } else {
        setPinned((prev) => {
          const next = !prev;
          setOpen(next);
          return next;
        });
      }
    };

    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up, { once: true });
    dragCleanup.current = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  };

  const handleWheel = (event: React.WheelEvent<HTMLElement>) => {
    if (pageCount <= 1 || Math.abs(event.deltaY) < 12 || wheelLock) return;
    event.stopPropagation();
    setWheelLock(true);
    onPageChange(
      Math.max(0, Math.min(pageCount - 1, safePage + Math.sign(event.deltaY))),
    );
    wheelTimer.current = window.setTimeout(() => setWheelLock(false), 240);
  };

  const startRename = (pageIndex: number) => {
    setPinned(true);
    setEditingPage(pageIndex);
    setDraftName(
      names[pageIndex] ?? `工作区 ${String(pageIndex + 1).padStart(2, "0")}`,
    );
  };

  const saveRename = () => {
    if (editingPage === null) return;
    const value = draftName.trim();
    setNames((prev) => {
      const next = { ...prev };
      if (value) next[editingPage] = value;
      else delete next[editingPage];
      return next;
    });
    setEditingPage(null);
  };

  const openLeft = xPct > 0.52;
  const openDown = yPct < 0.34;
  const rootClasses = [
    "frs-anchor",
    openLeft ? "opens-left" : "opens-right",
    openDown ? "opens-down" : "opens-up",
    open ? "is-open" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={rootRef}
      className={rootClasses}
      style={{ left: `${xPct * 100}%`, top: `${yPct * 100}%` }}
      data-hit-region="orb"
      data-testid="floating-orb"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {open && (
        <>
          {/* 连续透明桥接热区：无缝包住环形按钮与堆叠卡面板，防透明桌面穿透 */}
          <div
            className="frs-bridge"
            data-hit-region="modal"
            aria-hidden="true"
          />

          <div className="frs-ring" aria-hidden="true" />

          {actions.map((action, idx) => {
            const rad = (action.angleDeg * Math.PI) / 180;
            const dx = Math.round(Math.cos(rad) * RADIAL_RADIUS_PX);
            const dy = Math.round(Math.sin(rad) * RADIAL_RADIUS_PX);
            return (
              <button
                key={action.id}
                type="button"
                data-testid={`orb-action-${action.id}`}
                data-hit-region="modal"
                aria-label={action.label}
                title={action.label}
                className={`frs-radial-btn ${
                  action.id === "toggle-hide-all" && allCardsHidden
                    ? "is-active"
                    : ""
                }`}
                style={
                  {
                    "--frs-dx": `${dx}px`,
                    "--frs-dy": `${dy}px`,
                    animationDelay: `${idx * 15}ms`,
                  } as React.CSSProperties
                }
                onClick={(e) => {
                  e.stopPropagation();
                  action.run();
                  if (!action.keepOpen) {
                    setPinned(false);
                    setOpen(false);
                  }
                }}
              >
                {action.icon}
              </button>
            );
          })}

          <section
            className="frs-stack-panel"
            data-hit-region="modal"
            data-testid="radial-stack-panel"
            onWheel={handleWheel}
            aria-label="Deck Pane 堆叠工作区页面"
          >
            <header className="frs-stack-header">
              <span className="frs-stack-title">工作区页面</span>
              <div className="frs-stack-nav">
                <span className="frs-stack-counter">
                  {safePage + 1} / {pageCount}
                </span>
                <button
                  type="button"
                  data-testid="page-prev"
                  aria-label="上一页"
                  disabled={safePage === 0}
                  onClick={() => onPageChange(safePage - 1)}
                >
                  ‹
                </button>
                <button
                  type="button"
                  data-testid="page-next"
                  aria-label="下一页"
                  disabled={safePage >= pageCount - 1}
                  onClick={() => onPageChange(safePage + 1)}
                >
                  ›
                </button>
              </div>
            </header>

            <div className="frs-stack-stage">
              {Array.from({ length: pageCount }, (_, idx) => {
                const offset = (idx - safePage + pageCount) % pageCount;
                const isFront = offset === 0;
                const tx = offset * 28;
                const ty = offset * 3;
                const sc = Math.max(0.84, 1 - offset * 0.07);
                const op = Math.max(0.45, 1 - offset * 0.22);
                const preview = pagePreviews[idx] ?? {
                  cardCount: 0,
                  wireframes: [],
                };
                const label =
                  names[idx] || `工作区 ${String(idx + 1).padStart(2, "0")}`;

                return (
                  <div
                    key={idx}
                    role="button"
                    tabIndex={0}
                    data-testid={`page-dot-${idx}`}
                    aria-current={isFront ? "page" : undefined}
                    className={`frs-page-card ${isFront ? "is-front" : ""}`}
                    style={{
                      transform: `translate3d(${tx}px, ${ty}px, 0) scale(${sc})`,
                      opacity: op,
                      zIndex: 20 - offset,
                    }}
                    onClick={() => onPageChange(idx)}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      startRename(idx);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onPageChange(idx);
                      }
                    }}
                    title={isFront ? "双击可重命名工作区" : `切换到 ${label}`}
                  >
                    <div className="frs-page-card__top">
                      <span className="frs-page-card__num">
                        {String(idx + 1).padStart(2, "0")}
                      </span>
                      {isFront ? (
                        <span className="frs-page-card__check">✓</span>
                      ) : idx >= explicitPages ? (
                        <span className="frs-page-card__auto">自动</span>
                      ) : null}
                    </div>

                    <div className="frs-wireframe" aria-hidden="true">
                      {preview.wireframes.length === 0 ? (
                        <span className="frs-wireframe__empty">空白页</span>
                      ) : (
                        preview.wireframes.slice(0, 8).map((wf, wIdx) => (
                          <span
                            key={wIdx}
                            className={`frs-wireframe__rect ${
                              wf.accent ? "is-accent" : ""
                            }`}
                            style={{
                              left: `${wf.xPct}%`,
                              top: `${wf.yPct}%`,
                              width: `${wf.wPct}%`,
                              height: `${wf.hPct}%`,
                            }}
                          />
                        ))
                      )}
                    </div>

                    {editingPage === idx ? (
                      <input
                        autoFocus
                        className="frs-rename"
                        value={draftName}
                        maxLength={24}
                        onChange={(e) => setDraftName(e.target.value)}
                        onBlur={saveRename}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveRename();
                          if (e.key === "Escape") setEditingPage(null);
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    ) : (
                      <div className="frs-page-card__name">{label}</div>
                    )}
                  </div>
                );
              })}
            </div>

            <footer className="frs-stack-footer">
              <button
                type="button"
                data-testid="page-add"
                className="frs-add-btn"
                disabled={pageCount >= MAX_DESKTOP_PAGES}
                onClick={onAddPage}
              >
                <span>＋</span>
                <span>新增页面</span>
              </button>
              {canRemoveCurrentPage && (
                <button
                  type="button"
                  data-testid="page-remove"
                  aria-label="删除当前空白页"
                  title="删除当前空白页"
                  className="frs-remove-btn"
                  onClick={onRemovePage}
                >
                  －
                </button>
              )}
            </footer>
          </section>
        </>
      )}

      <button
        type="button"
        data-testid="floating-orb-handle"
        className="frs-orb"
        onMouseDown={beginDrag}
        onWheel={handleWheel}
        aria-label={
          open
            ? "收起 Deck Pane 环形控制器，拖动可移动"
            : "展开 Deck Pane 环形控制器，拖动可移动"
        }
        aria-expanded={open}
        title={`${currentName} · ${safePage + 1}/${pageCount}（悬停展开 / 滚轮切页 / 拖动移动）`}
      >
        <svg
          viewBox="0 0 24 24"
          className="frs-orb__icon"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="4" y="6" width="11" height="12" rx="2.5" />
          <path d="M9 6V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-1" />
        </svg>
        <span className="frs-orb__badge">
          {safePage + 1}/{pageCount}
        </span>
      </button>

      {!open && (
        <div className="frs-caption" aria-hidden="true">
          <span className="frs-caption__name">{currentName}</span>
          {pageCount > 1 && (
            <div className="frs-caption__dots">
              {Array.from({ length: pageCount }, (_, i) => (
                <span
                  key={i}
                  className={`frs-caption__dot ${i === safePage ? "is-active" : ""}`}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
