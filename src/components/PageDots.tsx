// 视口页码与内容页签：抽屉侧保持精简页码点；桌面侧传入 pageSummaries 后升级为可见卡片摘要页签 + 悬停速览直达
import { useEffect, useRef, useState } from "react";

export interface PageSummary {
  cards: Array<{ id: string; title: string }>;
}

interface PageDotsProps {
  page: number;
  pageCount: number;
  onJump: (page: number) => void;
  /** 嵌入到外部统一胶囊条内时关闭独立边框与背景，避免双重套娃 */
  embedded?: boolean;
  /** 各页卡片摘要：提供后页签直接显示该页卡片简名，悬停可预览并一键直达指定卡片 */
  pageSummaries?: PageSummary[];
  /** 点击悬停预览中的某张卡片时，直接切页并置顶该卡片 */
  onFocusCard?: (pageIndex: number, cardId: string) => void;
  /** 外部气泡打开时递增该信号，立刻收起当前页签预览（保持控制岛上方单气泡互斥） */
  dismissSignal?: number;
  /** 页签预览展开/收起时通知宿主，以便关闭相邻工具菜单 */
  onPreviewOpenChange?: (open: boolean) => void;
}

/** 提炼卡片短名，让页签一眼看清内容又不臃肿 */
function compactCardLabel(title: string, maxChars: number): string {
  const cleaned = title.trim().split(/[&·|/]/)[0]?.trim() || title.trim();
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned;
}

/** 合成单个页签的紧凑内容摘要（如「工具·待办 +2」或「空白」） */
function formatPageBadge(summary?: PageSummary): string {
  const list = summary?.cards ?? [];
  if (list.length === 0) return "空白";
  if (list.length === 1) return compactCardLabel(list[0].title, 5);
  const firstTwo = list
    .slice(0, 2)
    .map((c) => compactCardLabel(c.title, 3))
    .join("·");
  return list.length > 2 ? `${firstTwo} +${list.length - 2}` : firstTwo;
}

/** 视口页码点 / 内容页签：单页时不渲染 */
export function PageDots({
  page,
  pageCount,
  onJump,
  embedded = false,
  pageSummaries,
  onFocusCard,
  dismissSignal,
  onPreviewOpenChange,
}: PageDotsProps) {
  const [hoveredPage, setHoveredPage] = useState<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (dismissSignal === undefined) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setHoveredPage(null);
  }, [dismissSignal]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  if (pageCount <= 1) {
    return null;
  }

  const current = Math.min(Math.max(0, page), pageCount - 1);
  const useSummaryTabs = Array.isArray(pageSummaries) && pageSummaries.length > 0;

  const scheduleClose = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setHoveredPage(null);
    }, 120);
  };

  const openPreview = (idx: number) => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setHoveredPage(idx);
    onPreviewOpenChange?.(true);
  };

  if (!useSummaryTabs) {
    return (
      <div
        role="group"
        aria-label="翻页页码"
        data-testid="page-dots"
        data-hit-region={embedded ? undefined : "card"}
        className={
          embedded
            ? "flex items-center justify-center gap-1 px-1"
            : "flex items-center justify-center gap-1.5 rounded-full border td-border-soft td-surface px-2.5 py-1.5"
        }
      >
        {Array.from({ length: pageCount }, (_, pageIndex) => {
          const active = pageIndex === current;
          return (
            <button
              key={pageIndex}
              type="button"
              data-testid={`page-dot-${pageIndex}`}
              aria-label={`第 ${pageIndex + 1} 页`}
              aria-current={active ? "page" : undefined}
              title={`切换到第 ${pageIndex + 1} 页`}
              onClick={() => onJump(pageIndex)}
              className="flex h-6 items-center justify-center px-1 rounded-full cursor-pointer focus:outline-none"
            >
              <span
                className={`block h-1.5 rounded-full transition-[width,background-color] duration-200 ${
                  active ? "w-5 bg-[var(--td-accent)]" : "w-1.5 td-surface-hover"
                }`}
              />
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label="翻页页码"
      data-testid="page-dots"
      className="flex items-center justify-center gap-1 px-0.5"
    >
      {Array.from({ length: pageCount }, (_, pageIndex) => {
        const active = pageIndex === current;
        const summary = pageSummaries[pageIndex];
        const cardList = summary?.cards ?? [];
        const badgeText = formatPageBadge(summary);
        const showPopover = hoveredPage === pageIndex && cardList.length > 0;

        return (
          <div
            key={pageIndex}
            className="relative"
            onMouseEnter={() => openPreview(pageIndex)}
            onMouseLeave={scheduleClose}
          >
            <button
              type="button"
              data-testid={`page-dot-${pageIndex}`}
              aria-label={`第 ${pageIndex + 1} 页：${badgeText}`}
              aria-current={active ? "page" : undefined}
              onClick={() => {
                setHoveredPage(null);
                onJump(pageIndex);
              }}
              className={`h-7 max-w-[152px] px-2.5 rounded-full text-[11px] font-medium flex items-center truncate cursor-pointer transition-colors duration-150 active:scale-[0.96] focus:outline-none ${
                active
                  ? "bg-[var(--td-accent)] text-white shadow-sm"
                  : "td-surface-hover text-[var(--td-text-primary)] hover:brightness-95"
              }`}
            >
              <span className="truncate tabular-nums">
                {`${pageIndex + 1} · ${badgeText}`}
              </span>
            </button>

            {showPopover && (
              <div
                data-hit-region="modal"
                onMouseEnter={() => openPreview(pageIndex)}
                onMouseLeave={scheduleClose}
                className="absolute bottom-full left-1/2 -translate-x-1/2 pb-2 z-[75]"
              >
                <div
                  data-testid={`page-preview-${pageIndex}`}
                  className="td-dock-popover-enter w-48 rounded-xl border td-border-soft td-modal-surface shadow-xl p-1.5 text-xs"
                >
                  <div className="px-2 py-1 text-[10px] font-medium text-[var(--td-text-muted)] flex items-center justify-between">
                    <span>第 {pageIndex + 1} 页</span>
                    <span>{cardList.length} 张卡片</span>
                  </div>
                  <div className="space-y-0.5 max-h-44 overflow-y-auto">
                    {cardList.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`page-preview-card-${item.id}`}
                        onClick={() => {
                          setHoveredPage(null);
                          if (onFocusCard) {
                            onFocusCard(pageIndex, item.id);
                          } else {
                            onJump(pageIndex);
                          }
                        }}
                        className="w-full text-left px-2 py-1.5 rounded-lg text-[11px] text-[var(--td-text-primary)] hover:td-surface-hover truncate cursor-pointer transition-colors"
                      >
                        {item.title}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
