// 右侧视口页码点：当前页拉长高亮，单页时不渲染（桌面与抽屉共用）

interface PageDotsProps {
  page: number;
  pageCount: number;
  onJump: (page: number) => void;
}

/** 右侧视口页码点：当前页拉长，单页时不渲染 */
export function PageDots({ page, pageCount, onJump }: PageDotsProps) {
  if (pageCount <= 1) {
    return null;
  }
  const current = Math.min(Math.max(0, page), pageCount - 1);
  return (
    <div
      role="group"
      aria-label="翻页页码"
      data-testid="page-dots"
      data-hit-region="card"
      className="flex items-center justify-center gap-1.5 rounded-full border td-border-soft td-surface px-2.5 py-1.5"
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
            onClick={() => onJump(pageIndex)}
            className={`h-1.5 rounded-full transition-all ${
              active ? "w-5 bg-[var(--td-accent)]" : "w-1.5 td-surface-hover"
            }`}
          />
        );
      })}
    </div>
  );
}
