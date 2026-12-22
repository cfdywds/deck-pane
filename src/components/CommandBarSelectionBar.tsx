// Command Bar 划词选中文本上下文条与一键快捷动作按钮
import { X } from "lucide-react";
import type { CapturedSelection } from "../shared/aiPhase3Ipc";

const SELECTION_ACTIONS: ReadonlyArray<{ label: string; prefix: string }> = [
  { label: "翻译", prefix: "请将以下内容翻译为自然流畅的中文（若原本是中文则译为英文）：" },
  { label: "总结", prefix: "请用简明要点总结以下内容：" },
  { label: "润色", prefix: "请优化润色以下文本，保持原意但表达更清晰专业：" },
  { label: "解释", prefix: "请通俗清晰地解释以下内容：" },
  { label: "提取待办", prefix: "请从以下内容中提取待办事项并调用 todo-list 工具创建：" },
];

export interface CommandBarSelectionBarProps {
  selection: CapturedSelection;
  disabled?: boolean;
  onAction: (prompt: string) => void;
  onClear: () => void;
}

export function CommandBarSelectionBar({
  selection,
  disabled = false,
  onAction,
  onClear,
}: CommandBarSelectionBarProps) {
  return (
    <div
      data-testid="command-bar-selection-bar"
      className="td-surface-item td-border-soft flex flex-col gap-1.5 rounded-xl border px-2.5 py-2"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 text-[11px] leading-relaxed text-[var(--td-text-muted)]">
          <span className="mr-1.5 font-medium text-[var(--td-text-primary)]">
            已捕获选中文本{selection.truncated ? "（已截断）" : ""}：
          </span>
          <span className="line-clamp-2 break-words">{selection.text}</span>
        </div>
        <button
          type="button"
          aria-label="清除选中文本"
          onClick={onClear}
          className="td-surface-hover inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--td-text-muted)]"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
      <div className="flex flex-wrap gap-1">
        {SELECTION_ACTIONS.map((action) => (
          <button
            key={action.label}
            type="button"
            disabled={disabled}
            onClick={() =>
              onAction(`${action.prefix}\n\n"""\n${selection.text}\n"""`)
            }
            className="td-surface td-border-soft hover:td-surface-hover cursor-pointer rounded-md border px-2 py-0.5 text-[11px] text-[var(--td-text-primary)] transition-colors disabled:opacity-40"
          >
            {action.label}
          </button>
        ))}
      </div>
    </div>
  );
}
