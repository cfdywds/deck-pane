// 桌面悬浮球 + 空间堆叠控制面板（消费 --td-* 主题令牌，支持自由拖拽、四象限防越界、悬浮展开、滚轮直翻与工作区命名）
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { MAX_DESKTOP_PAGES } from "../shared/pagination";
import "./FloatingStack.css";

interface Props {
  xPct: number;
  yPct: number;
  currentPage: number; // 0-based
  pageCount: number;
  explicitPages: number;
  pageCardCounts: number[];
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
  | "cycle-theme"
  | "align-desktop"
  | "toggle-hide-all"
  | "open-settings";

interface Action {
  id: ActionId;
  label: string;
  icon: ReactNode;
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

function PageMiniature({ cardCount }: { cardCount: number }) {
  // 仅作页面内容密度示意，不伪装成真实桌面截图，零内存与零重排开销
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
      clearHoverCloseTimer();
      if (wheelTimer.current !== null) window.clearTimeout(wheelTimer.current);
    },
    [clearHoverCloseTimer],
  );

  // 点击锁定态或编辑重命名态时监听外部点击 / Esc 收起，空闲态零全局监听
  useEffect(() => {
    if (!open || (!pinned && editingPage === null)) {
      return;
    }
    const handleOutside = (evt: MouseEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(evt.target as Node)) {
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
  const nextPage = safePage + 1;
  const currentName =
    names[safePage] || `工作区 ${String(safePage + 1).padStart(2, "0")}`;
  const nextName =
    names[nextPage] || `工作区 ${String(nextPage + 1).padStart(2, "0")}`;
  const nextExists = nextPage < pageCount;

  const actions: Action[] = useMemo(
    () => [
      { id: "new-card", label: "新建卡片", icon: <span>＋</span>, run: onNewCard },
      { id: "cycle-theme", label: "切换主题外观", icon: <span>◐</span>, run: onCycleTheme },
      { id: "align-desktop", label: "重排紧凑布局", icon: <span>▦</span>, run: onAlignDesktop },
      {
        id: "toggle-hide-all",
        label: allCardsHidden ? "显示全部卡片" : "隐藏卡片显示桌面",
        icon: <span>{allCardsHidden ? "◉" : "◌"}</span>,
        run: onToggleHideAllCards,
      },
      { id: "open-settings", label: "设置与插件中心", icon: <span>•••</span>, run: onOpenSettings },
    ],
    [
      allCardsHidden,
      onNewCard,
      onCycleTheme,
      onAlignDesktop,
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
      const x = Math.max(28, Math.min(width - 40, baseX + dx));
      const y = Math.max(28, Math.min(height - 40, baseY + dy));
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
          const nextPinned = !prev;
          setOpen(nextPinned);
          return nextPinned;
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
                className="fs-action"
                type="button"
                title={action.label}
                aria-label={action.label}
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
                <PageMiniature cardCount={currentCount} />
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
                  <PageMiniature cardCount={nextCount} />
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
                <button
                  type="button"
                  data-testid="page-add"
                  aria-label="新建空白页"
                  disabled={pageCount >= MAX_DESKTOP_PAGES}
                  onClick={onAddPage}
                >
                  ＋
                </button>
                <button
                  type="button"
                  data-testid="page-remove"
                  aria-label="删除当前空白页"
                  disabled={!canRemoveCurrentPage}
                  onClick={onRemovePage}
                >
                  －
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
                      onClick={() => startRename(index)}
                    >
                      ✎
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
        title={`${currentName} · ${safePage + 1}/${pageCount}（悬停展开 / 滚轮切页 / 拖动移动）`}
      >
        <span className="fs-orb__glyph">▦</span>
        <span className="fs-orb__count">
          {safePage + 1}/{pageCount}
        </span>
      </button>
    </div>
  );
}
