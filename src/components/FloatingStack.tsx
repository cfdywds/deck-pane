// 桌面悬浮球 + 空间堆叠控制面板（消费 --td-* 主题令牌，支持自由拖拽、四象限防越界、悬浮展开、滚轮直翻与工作区命名）
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Layers,
  Minus,
  Palette,
  Pencil,
  Plus,
  Settings,
} from "lucide-react";
import { MAX_DESKTOP_PAGES } from "../shared/pagination";
import { createRafThrottle } from "../shared/rafScheduler";
import type { PageThumb } from "../shared/pageThumbs";
import { useDesktopOutsideDismiss } from "../shared/useDesktopOutsideDismiss";
import "./FloatingStack.css";

interface Props {
  xPct: number;
  yPct: number;
  currentPage: number; // 0-based
  pageCount: number;
  explicitPages: number;
  pageCardCounts: number[];
  /** 每页的布局缩略图（与 pageCardCounts 同序），缺省时退回密度示意 */
  pageThumbs?: PageThumb[];
  canRemoveCurrentPage: boolean;
  allCardsHidden?: boolean;

  onMove?: (xPct: number, yPct: number) => void;
  onMoveEnd: (xPct: number, yPct: number) => void;
  onDragStateChange?: (dragging: boolean) => void;
  onPageChange: (page: number) => void;
  onAddPage: () => void;
  onRemovePage: () => void;

  onNewCard: () => void;
  onCycleTheme: () => void;
  onToggleHideAllCards: () => void;
  onOpenSettings: () => void;
}

type ActionId =
  | "new-card"
  | "cycle-theme"
  | "toggle-hide-all"
  | "open-settings";

interface Action {
  id: ActionId;
  /** 按钮下方精简短标签（2~4 字，防止窄栏溢出） */
  label: string;
  /** 悬停完整说明提示 */
  tooltip: string;
  icon: ReactNode;
  active?: boolean;
  run: () => void;
}

const PAGE_NAMES_KEY = "td_workspace_page_names_v1";
const HOVER_CLOSE_DELAY_MS = 180;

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

/** 缩略图坐标系：与 CSS 中的 .fs-preview 保持同一比例，纯矢量不随窗口缩放失真 */
const PREVIEW_VIEWBOX_WIDTH = 100;
const PREVIEW_VIEWBOX_HEIGHT = 62;

function PageMiniature({
  cardCount,
  thumb,
}: {
  cardCount: number;
  thumb?: PageThumb;
}) {
  // 有真实布局数据时画等比缩略图；没有就退回"密度示意"，避免面板在无数据时空白
  if (thumb && !thumb.empty) {
    return (
      <div className="fs-preview fs-preview--live" aria-hidden="true">
        <svg
          viewBox={`0 0 ${PREVIEW_VIEWBOX_WIDTH} ${PREVIEW_VIEWBOX_HEIGHT}`}
          preserveAspectRatio="xMidYMid meet"
          role="presentation"
        >
          {thumb.rects.map((rect, index) => (
            <rect
              key={index}
              x={rect.x}
              y={rect.y}
              width={rect.width}
              height={rect.height}
              rx={1.5}
              fill="var(--td-accent)"
              fillOpacity={0.2}
              stroke="var(--td-accent)"
              strokeOpacity={0.45}
              strokeWidth={0.5}
            />
          ))}
        </svg>
      </div>
    );
  }

  const blocks = Array.from(
    { length: Math.max(1, Math.min(cardCount, 6)) },
    (_, i) => i,
  );
  return (
    <div className="fs-preview" aria-hidden="true">
      {blocks.map((i) => (
        <span
          key={i}
          className={`fs-preview__block fs-preview__block--${i % 4}`}
        />
      ))}
    </div>
  );
}

export function FloatingStack({
  xPct,
  yPct,
  currentPage,
  pageCount,
  explicitPages,
  pageCardCounts,
  pageThumbs,
  canRemoveCurrentPage,
  allCardsHidden = false,
  onMoveEnd,
  onDragStateChange,
  onPageChange,
  onAddPage,
  onRemovePage,
  onNewCard,
  onCycleTheme,
  onToggleHideAllCards,
  onOpenSettings,
}: Props) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [names, setNames] = useState<Record<number, string>>(readPageNames);
  const [editingPage, setEditingPage] = useState<number | null>(null);
  const [draftName, setDraftName] = useState("");
  const [wheelLock, setWheelLock] = useState(false);

  const anchorRef = useRef<HTMLDivElement | null>(null);
  const wheelTimer = useRef<number | null>(null);
  const hoverCloseTimer = useRef<number | null>(null);
  const dragCleanup = useRef<(() => void) | null>(null);
  const isDraggingRef = useRef(false);
  const onMoveEndRef = useRef(onMoveEnd);
  onMoveEndRef.current = onMoveEnd;
  const onDragStateChangeRef = useRef(onDragStateChange);
  onDragStateChangeRef.current = onDragStateChange;
  const pendingCommitRef = useRef<{ fallbackRaf: number | null } | null>(null);

  const clearPendingDragTransform = useCallback(() => {
    const pending = pendingCommitRef.current;
    if (pending) {
      if (pending.fallbackRaf !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(pending.fallbackRaf);
      }
      pendingCommitRef.current = null;
    }
    if (anchorRef.current) {
      anchorRef.current.style.transform = "";
    }
  }, []);

  // 松手提交新坐标后，等 React 将 left/top 写入 DOM 再同步清除临时 transform，避免 1 帧闪跳
  useLayoutEffect(() => {
    if (!isDraggingRef.current && pendingCommitRef.current) {
      clearPendingDragTransform();
    }
  }, [xPct, yPct, clearPendingDragTransform]);

  useEffect(() => {
    try {
      window.localStorage.setItem(PAGE_NAMES_KEY, JSON.stringify(names));
    } catch {
      // 忽略受限存储环境异常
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
      clearPendingDragTransform();
      clearHoverCloseTimer();
      if (wheelTimer.current !== null) window.clearTimeout(wheelTimer.current);
    },
    [clearHoverCloseTimer, clearPendingDragTransform],
  );

  const dismissPanel = useCallback(() => {
    clearHoverCloseTimer();
    setPinned(false);
    setOpen(false);
    setEditingPage(null);
  }, [clearHoverCloseTimer]);

  // 面板展开态（含悬停展开、点击锁定、重命名编辑）统一监听外部点击（捕获阶段）、窗口失焦、桌面穿透区点击与 Esc，空闲态零全局监听
  useDesktopOutsideDismiss({
    active: open,
    containerRef: anchorRef,
    onDismiss: dismissPanel,
    closeOnEscape: editingPage === null,
  });

  const safePage = Math.max(0, Math.min(currentPage, pageCount - 1));
  const nextPage = safePage + 1;
  const currentName =
    names[safePage] || `工作区 ${String(safePage + 1).padStart(2, "0")}`;
  const nextName =
    names[nextPage] || `工作区 ${String(nextPage + 1).padStart(2, "0")}`;
  const nextExists = nextPage < pageCount;

  const actions: Action[] = useMemo(
    () => [
      {
        id: "new-card",
        label: "新建卡片",
        tooltip: "新建卡片",
        icon: <Plus size={16} strokeWidth={2.2} aria-hidden="true" />,
        run: onNewCard,
      },
      {
        id: "cycle-theme",
        label: "切换主题",
        tooltip: "切换主题外观",
        icon: <Palette size={15} strokeWidth={1.9} aria-hidden="true" />,
        run: onCycleTheme,
      },
      {
        id: "toggle-hide-all",
        label: allCardsHidden ? "显示卡片" : "隐藏卡片",
        tooltip: allCardsHidden ? "显示全部卡片" : "隐藏卡片显示桌面",
        icon: allCardsHidden ? (
          <Eye size={15} strokeWidth={1.9} aria-hidden="true" />
        ) : (
          <EyeOff size={15} strokeWidth={1.9} aria-hidden="true" />
        ),
        active: allCardsHidden,
        run: onToggleHideAllCards,
      },
      {
        id: "open-settings",
        label: "设置中心",
        tooltip: "设置与插件中心",
        icon: <Settings size={15} strokeWidth={1.9} aria-hidden="true" />,
        run: onOpenSettings,
      },
    ],
    [
      allCardsHidden,
      onNewCard,
      onCycleTheme,
      onToggleHideAllCards,
      onOpenSettings,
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
    dragCleanup.current?.();
    clearPendingDragTransform();

    const startX = event.clientX;
    const startY = event.clientY;
    const width = Math.max(window.innerWidth, 320);
    const height = Math.max(window.innerHeight, 240);
    const baseX = xPct * width;
    const baseY = yPct * height;
    const previousBodyCursor = document.body.style.cursor;
    let moved = false;
    let finished = false;
    let latest = { xPct, yPct, tx: 0, ty: 0 };

    const applyTransform = (tx: number, ty: number) => {
      const anchor = anchorRef.current;
      if (anchor) {
        anchor.style.transform = `translate3d(calc(-50% + ${tx}px), calc(-50% + ${ty}px), 0)`;
      }
    };

    // 拖拽期间仅更新 GPU 合成层 transform，零 React 重渲染与零 Layout 回流
    const throttledTransform = createRafThrottle(applyTransform);

    const move = (e: MouseEvent) => {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) {
        moved = true;
        isDraggingRef.current = true;
        anchorRef.current?.classList.add("is-dragging");
        document.body.style.cursor = "grabbing";
        onDragStateChangeRef.current?.(true);
        clearHoverCloseTimer();
        setPinned(false);
        setOpen(false);
      }
      const x = Math.max(28, Math.min(width - 40, baseX + dx));
      const y = Math.max(28, Math.min(height - 40, baseY + dy));
      latest = {
        xPct: Number((x / width).toFixed(4)),
        yPct: Number((y / height).toFixed(4)),
        tx: x - baseX,
        ty: y - baseY,
      };
      throttledTransform.schedule(latest.tx, latest.ty);
    };

    const finishDrag = (commit: boolean, toggleIfClick: boolean) => {
      if (finished) return;
      finished = true;
      throttledTransform.cancel();
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("blur", onWindowBlur);
      dragCleanup.current = null;

      if (moved) {
        isDraggingRef.current = false;
        anchorRef.current?.classList.remove("is-dragging");
        document.body.style.cursor = previousBodyCursor;
        const posChanged = latest.xPct !== xPct || latest.yPct !== yPct;
        if (commit && posChanged) {
          applyTransform(latest.tx, latest.ty);
          const fallbackRaf =
            typeof window.requestAnimationFrame === "function"
              ? window.requestAnimationFrame(() => {
                  if (!isDraggingRef.current) {
                    clearPendingDragTransform();
                  }
                })
              : null;
          pendingCommitRef.current = { fallbackRaf };
          onMoveEndRef.current(latest.xPct, latest.yPct);
        } else {
          clearPendingDragTransform();
          if (commit) {
            onMoveEndRef.current(latest.xPct, latest.yPct);
          }
        }
        onDragStateChangeRef.current?.(false);
      } else if (toggleIfClick) {
        setPinned((prev) => {
          const nextPinned = !prev;
          setOpen(nextPinned);
          return nextPinned;
        });
      }
    };

    const onMouseUp = () => finishDrag(true, true);
    const onWindowBlur = () => finishDrag(false, false);

    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("blur", onWindowBlur);
    dragCleanup.current = () => finishDrag(false, false);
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

  const handleWheel = (event: React.WheelEvent<HTMLElement>) => {
    if (pageCount <= 1 || Math.abs(event.deltaY) < 12 || wheelLock) return;
    event.stopPropagation();
    setWheelLock(true);
    onPageChange(
      Math.max(0, Math.min(pageCount - 1, safePage + Math.sign(event.deltaY))),
    );
    wheelTimer.current = window.setTimeout(() => setWheelLock(false), 260);
  };

  const currentCount = pageCardCounts[safePage] ?? 0;
  const nextCount = pageCardCounts[nextPage] ?? 0;
  const currentIsAuto = safePage >= explicitPages;

  const anchorClasses = [
    "floating-stack-anchor",
    xPct < 0.5 ? "opens-right" : "opens-left",
    yPct < 0.42 ? "opens-down" : "opens-up",
  ].join(" ");

  return (
    <div
      ref={anchorRef}
      className={anchorClasses}
      style={{ left: `${xPct * 100}%`, top: `${yPct * 100}%` }}
      data-hit-region="orb"
      data-testid="floating-orb"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {open && (
        <section
          className="fs-panel"
          data-hit-region="modal"
          data-testid="floating-stack-panel"
          onWheel={handleWheel}
          aria-label="Deck Pane 空间控制器"
        >
          <div className="fs-actions" aria-label="快捷操作">
            {actions.map((action) => (
              <button
                key={action.id}
                data-testid={`orb-action-${action.id}`}
                className={`fs-action ${action.active ? "is-active" : ""}`}
                type="button"
                title={action.tooltip}
                aria-label={action.label}
                aria-pressed={action.active ? true : undefined}
                onClick={action.run}
              >
                <span className="fs-action__icon">{action.icon}</span>
                <span className="fs-action__label">{action.label}</span>
              </button>
            ))}
          </div>

          <div className="fs-pages">
            <header className="fs-pages__header">
              <div>
                <div className="fs-eyebrow">WORKSPACES</div>
                <strong>页面空间</strong>
              </div>
              <span className="fs-counter">
                {safePage + 1}
                <i>/</i>
                {pageCount}
              </span>
            </header>

            <div className="fs-stack" onDoubleClick={() => startRename(safePage)}>
              <button
                type="button"
                className="fs-page-card fs-page-card--current"
                onClick={() => onPageChange(safePage)}
                title="双击页面名称可重命名"
              >
                <div className="fs-page-card__top">
                  <b>{String(safePage + 1).padStart(2, "0")}</b>
                  <span className="fs-current-mark">✓ 当前</span>
                </div>
                <PageMiniature cardCount={currentCount} thumb={pageThumbs?.[safePage]} />
                {editingPage === safePage ? (
                  <input
                    autoFocus
                    className="fs-rename"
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
                  <strong className="fs-page-card__name">{currentName}</strong>
                )}
                <span className="fs-page-card__meta">
                  {currentCount} 张卡片{currentIsAuto ? " · 自动创建" : ""}
                </span>
              </button>

              {nextExists && (
                <button
                  type="button"
                  className="fs-page-card fs-page-card--peek"
                  onClick={() => onPageChange(nextPage)}
                  title={`切换到 ${nextName}`}
                >
                  <div className="fs-page-card__top">
                    <b>{String(nextPage + 1).padStart(2, "0")}</b>
                    {nextPage >= explicitPages && (
                      <span className="fs-auto-mark">自动</span>
                    )}
                  </div>
                  <PageMiniature cardCount={nextCount} thumb={pageThumbs?.[nextPage]} />
                  <strong className="fs-page-card__name">{nextName}</strong>
                </button>
              )}
            </div>

            <footer className="fs-pages__footer">
              <button
                type="button"
                className="fs-text-button"
                onClick={() => setShowAll((v) => !v)}
              >
                {showAll ? "收起列表" : `查看全部 ${pageCount} 页`}
              </button>
              <div className="fs-page-controls">
                <button
                  type="button"
                  data-testid="page-prev"
                  aria-label="上一页"
                  disabled={safePage === 0}
                  onClick={() => onPageChange(safePage - 1)}
                >
                  <ChevronLeft size={13} strokeWidth={2.1} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  data-testid="page-next"
                  aria-label="下一页"
                  disabled={safePage >= pageCount - 1}
                  onClick={() => onPageChange(safePage + 1)}
                >
                  <ChevronRight size={13} strokeWidth={2.1} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  data-testid="page-add"
                  aria-label="新建空白页"
                  disabled={pageCount >= MAX_DESKTOP_PAGES}
                  onClick={onAddPage}
                >
                  <Plus size={13} strokeWidth={2.1} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  data-testid="page-remove"
                  aria-label="删除当前空白页"
                  disabled={!canRemoveCurrentPage}
                  onClick={onRemovePage}
                >
                  <Minus size={13} strokeWidth={2.1} aria-hidden="true" />
                </button>
              </div>
            </footer>

            {showAll && (
              <div className="fs-all-pages">
                {Array.from({ length: pageCount }, (_, index) => (
                  <div
                    className={`fs-list-row ${index === safePage ? "is-active" : ""}`}
                    key={index}
                  >
                    <button
                      type="button"
                      data-testid={`page-dot-${index}`}
                      aria-current={index === safePage ? "page" : undefined}
                      className="fs-list-row__jump"
                      onClick={() => onPageChange(index)}
                    >
                      <span className="fs-list-row__number">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <span className="fs-list-row__text">
                        <strong>
                          {names[index] ||
                            `工作区 ${String(index + 1).padStart(2, "0")}`}
                        </strong>
                        <small>
                          {pageCardCounts[index] ?? 0} 张卡片
                          {index >= explicitPages ? " · 自动创建" : ""}
                        </small>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="fs-rename-button"
                      title="重命名页面"
                      aria-label="重命名页面"
                      onClick={() => startRename(index)}
                    >
                      <Pencil size={12} strokeWidth={2} aria-hidden="true" />
                    </button>
                    {editingPage === index && (
                      <input
                        autoFocus
                        className="fs-rename fs-rename--list"
                        value={draftName}
                        maxLength={24}
                        onChange={(e) => setDraftName(e.target.value)}
                        onBlur={saveRename}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveRename();
                          if (e.key === "Escape") setEditingPage(null);
                        }}
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      <button
        type="button"
        data-testid="floating-orb-handle"
        className={`fs-orb ${open ? "is-open" : ""}`}
        onMouseDown={beginDrag}
        onWheel={handleWheel}
        aria-label={
          open
            ? "收起 Deck Pane 控制器，拖动可移动"
            : "展开 Deck Pane 控制器，拖动可移动"
        }
        aria-expanded={open}
      >
        <span className="fs-orb__glyph">
          <Layers size={21} strokeWidth={1.85} aria-hidden="true" />
        </span>
        <span className="fs-orb__count">
          {safePage + 1}/{pageCount}
        </span>
      </button>
    </div>
  );
}
