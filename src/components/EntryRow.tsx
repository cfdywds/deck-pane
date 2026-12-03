// 卡片内部异构条目行渲染组件（工具、文件夹、文件、网页、随笔、保险箱引用）
import type { CardItem } from "../shared/types";

interface Props {
  item: CardItem;
  onLaunch: (item: CardItem) => void;
  onOpenTerminal: (path: string) => void;
  onCopyVault: (vaultId: string) => void;
  onRemove?: (itemId: string) => void;
}

/**
 * 按条目类型呈现差异化视觉标记与悬停快捷操作
 */
export function EntryRow({
  item,
  onLaunch,
  onOpenTerminal,
  onCopyVault,
  onRemove,
}: Props) {
  const handleRowClick = () => {
    if (item.type === "vault" && item.vaultId) {
      onCopyVault(item.vaultId);
      return;
    }
    onLaunch(item);
  };

  const toolSubtype = (item.toolConfig?.subtype ?? "exe").toUpperCase();
  const detailText =
    item.type === "vault"
      ? `${item.subtitle ?? ""} · ••••••••`
      : item.subtitle ?? item.url ?? item.targetPath ?? item.toolConfig?.path ?? "";

  return (
    <div
      onClick={handleRowClick}
      className="group flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 cursor-pointer transition bg-[var(--td-item-bg)] hover:brightness-105 border border-white/25"
    >
      <div className="flex items-center gap-2 min-w-0">
        {item.type === "tool" && (
          <span className="px-1.5 py-0.5 rounded-md bg-blue-600 text-white text-[10px] font-bold shrink-0">
            {toolSubtype}
          </span>
        )}
        {item.type === "folder" && (
          <span className="text-amber-500 shrink-0" aria-hidden="true">
            📁
          </span>
        )}
        {item.type === "file" && (
          <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-700 text-[10px] font-semibold shrink-0">
            FILE
          </span>
        )}
        {item.type === "url" && (
          <span className="w-5 h-5 rounded-full bg-slate-800 text-white text-[10px] flex items-center justify-center shrink-0">
            🌐
          </span>
        )}
        {item.type === "note" && (
          <span className="w-1 h-4 rounded-full bg-violet-500 shrink-0" />
        )}
        {item.type === "vault" && (
          <span className="text-amber-600 shrink-0" aria-hidden="true">
            🛡️
          </span>
        )}

        <div className="min-w-0">
          <div className="text-xs font-medium truncate text-[var(--td-text-primary)]">
            {item.title}
          </div>
          <div className="text-[10px] truncate text-[var(--td-text-muted)]">
            {detailText}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {item.type === "folder" && item.targetPath && (
          <button
            type="button"
            title="在终端打开"
            onClick={(e) => {
              e.stopPropagation();
              onOpenTerminal(item.targetPath ?? "");
            }}
            className="opacity-0 group-hover:opacity-100 transition-opacity px-1.5 py-0.5 rounded bg-black/10 hover:bg-black/20 text-[10px] font-mono text-[var(--td-text-primary)]"
          >
            &gt;_
          </button>
        )}

        {onRemove && (
          <button
            type="button"
            title="移除条目"
            onClick={(e) => {
              e.stopPropagation();
              onRemove(item.id);
            }}
            className="opacity-0 group-hover:opacity-100 transition-opacity px-1.5 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 text-[10px] text-rose-700"
          >
            ×
          </button>
        )}
      </div>
    </div>
  );
}
