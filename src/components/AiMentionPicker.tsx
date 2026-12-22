// 轻量 `@卡片` 浮层选择器：支持按关键词筛选、点击选中与键盘上下键/回车/Esc 交互
import { useEffect, useMemo, useRef, useState } from "react";
import { Lock } from "lucide-react";
import type { AiMentionCardOption } from "../shared/aiExtrasIpc";

export interface AiMentionPickerProps {
  options: AiMentionCardOption[];
  query: string;
  onSelect: (typeId: string) => void;
  onClose: () => void;
}

/**
 * `@卡片` 提及选择器浮层，挂载后监听键盘导航并按 title/typeId/summary 实时过滤
 */
export function AiMentionPicker({
  options,
  query,
  onSelect,
  onClose,
}: AiMentionPickerProps) {
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) {
      return options;
    }
    return options.filter(
      (item) =>
        item.title.toLowerCase().includes(keyword) ||
        item.typeId.toLowerCase().includes(keyword) ||
        item.summary.toLowerCase().includes(keyword),
    );
  }, [options, query]);

  const [activeIndex, setActiveIndex] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, options.length]);

  useEffect(() => {
    const activeEl = itemRefs.current[activeIndex];
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, filtered.length]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (filtered.length === 0) {
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((prev) => (prev + 1) % filtered.length);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      } else if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const target = filtered[activeIndex] ?? filtered[0];
        if (target) {
          onSelect(target.typeId);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [activeIndex, filtered, onClose, onSelect]);

  return (
    <div
      role="listbox"
      aria-label="选择要引用的卡片"
      data-testid="ai-mention-picker"
      className="w-full max-w-sm max-h-56 overflow-y-auto rounded-xl td-modal-surface border td-border-soft p-1.5 shadow-lg space-y-0.5"
    >
      {filtered.length === 0 ? (
        <div
          data-testid="ai-mention-empty"
          className="px-2.5 py-2 text-[0.6875rem] text-[var(--td-text-muted)]"
        >
          无匹配卡片
        </div>
      ) : (
        filtered.map((item, index) => {
          const isActive = index === activeIndex;
          return (
            <button
              key={item.typeId}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              type="button"
              role="option"
              aria-selected={isActive}
              data-testid={`ai-mention-option-${item.typeId}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => onSelect(item.typeId)}
              className={`w-full text-left rounded-lg px-2.5 py-1.5 cursor-pointer transition-colors ${
                isActive ? "td-surface-item border td-border-soft" : "td-surface-hover border border-transparent"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 min-w-0 text-xs font-medium text-[var(--td-text-primary)]">
                  <span className="truncate">{item.title}</span>
                  {item.privacy ? (
                    <Lock
                      aria-label="隐私卡片"
                      className="w-3 h-3 shrink-0 text-[var(--td-text-muted)]"
                    />
                  ) : null}
                </span>
                <span className="shrink-0 font-mono text-[0.625rem] text-[var(--td-text-muted)]">
                  @{item.typeId}
                </span>
              </div>
              {item.summary ? (
                <div className="mt-0.5 text-[0.6875rem] text-[var(--td-text-muted)] truncate">
                  {item.summary}
                </div>
              ) : null}
            </button>
          );
        })
      )}
    </div>
  );
}
