// 边缘滑出抽屉顶部快捷控制栏：搜索过滤、钉住抽屉、新建卡片、切换主题与打开设置
import type { RefObject } from "react";

interface Props {
  search: string;
  pinned: boolean;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  onSearchChange: (value: string) => void;
  onTogglePin: () => void;
  onNewCard: () => void;
  onCycleTheme: () => void;
  onOpenSettings: () => void;
}

/**
 * 边缘抽屉顶部操作栏（无悬浮球，集成搜索、钉住、新建、主题与设置入口）
 */
export function EdgeDrawerBar({
  search,
  pinned,
  searchInputRef,
  onSearchChange,
  onTogglePin,
  onNewCard,
  onCycleTheme,
  onOpenSettings,
}: Props) {
  return (
    <div className="flex items-center gap-1.5 pb-2 border-b td-border-soft shrink-0">
      <input
        ref={searchInputRef}
        type="search"
        value={search}
        onChange={(e) => onSearchChange(e.target.value)}
        placeholder="🔍 搜索卡片/工具/随笔..."
        className="flex-1 min-w-0 rounded-xl px-2.5 py-1.5 text-xs td-input-surface text-slate-900 placeholder:text-slate-500 border td-border-soft outline-none focus:ring-1 focus:ring-[var(--td-accent)]"
      />
      <button
        type="button"
        onClick={onTogglePin}
        title="钉住抽屉"
        aria-pressed={pinned}
        className={`px-2 py-1.5 rounded-xl text-xs transition shrink-0 ${
          pinned
            ? "bg-[var(--td-accent)] text-white shadow-xs"
            : "td-surface-item hover:td-input-surface text-slate-800"
        }`}
      >
        📌
      </button>
      <button
        type="button"
        onClick={onNewCard}
        title="新建卡片"
        className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-[var(--td-accent)] text-white hover:brightness-110 transition shrink-0"
      >
        +
      </button>
      <button
        type="button"
        onClick={onCycleTheme}
        title="切换主题"
        className="px-2 py-1.5 rounded-xl text-xs td-surface-item hover:td-input-surface text-slate-800 transition shrink-0"
      >
        🎨
      </button>
      <button
        type="button"
        onClick={onOpenSettings}
        title="更多设置"
        className="px-2 py-1.5 rounded-xl text-xs td-surface-item hover:td-input-surface text-slate-800 transition shrink-0"
      >
        ⋯
      </button>
    </div>
  );
}
