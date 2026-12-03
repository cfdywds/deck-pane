// 主题化下拉菜单：替代原生 select，全部颜色走 --td-* 令牌，随主题切换自动生效
import { useEffect, useRef, useState } from "react";

export interface ThemeMenuItem {
  value: string;
  label: string;
}

interface ThemeSelectProps {
  /** 触发按钮上的文字 */
  label: string;
  items: ThemeMenuItem[];
  onSelect: (value: string) => void;
  /** 菜单展开方向，默认向下 */
  placement?: "up" | "down";
  testId?: string;
  title?: string;
  disabled?: boolean;
}

/**
 * 轻量下拉：一个令牌化按钮 + 浮层列表。
 *
 * 刻意不用原生 `<select>`：它在深色主题下会渲染成系统控件，
 * 与本应用的玻璃质感冲突，也没有办法跟随 `--td-*` 令牌。
 */
export function ThemeSelect({
  label,
  items,
  onSelect,
  placement = "down",
  testId,
  title,
  disabled = false,
}: ThemeSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onDocDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        data-testid={testId}
        title={title}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex items-center gap-1 rounded-lg border td-border-soft px-1.5 py-0.5 text-[10px] td-surface-item text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] disabled:opacity-50"
      >
        <span>{label}</span>
        <span aria-hidden className="text-[8px] leading-none">
          ▾
        </span>
      </button>
      {open && (
        <div
          role="menu"
          data-hit-region="modal"
          className={`absolute right-0 z-30 min-w-[92px] overflow-hidden rounded-xl border td-border-soft td-surface py-1 shadow-lg ${
            placement === "up" ? "bottom-full mb-1" : "top-full mt-1"
          }`}
        >
          <div className="max-h-[180px] overflow-y-auto">
            {items.map((item) => (
              <button
                key={item.value}
                type="button"
                role="menuitem"
                data-testid={`${testId}-item-${item.value}`}
                onClick={() => {
                  setOpen(false);
                  onSelect(item.value);
                }}
                className="block w-full px-2.5 py-1 text-left text-[10px] td-surface-hover text-[var(--td-text-primary)]"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
