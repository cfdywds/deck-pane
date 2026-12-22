// 通用主题化自定义下拉框组件（替代原生 select，统一遵循 --td-* 主题令牌）
import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface ThemedSelectOption {
  value: string;
  label: string;
  hint?: string;
}

export interface ThemedSelectProps {
  value: string;
  options: ReadonlyArray<ThemedSelectOption>;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  testId?: string;
  className?: string;
}

/**
 * 主题化下拉选择器：支持点击外部收起、Escape 收起、方向键导航与 Enter/Space 选择
 */
export function ThemedSelect({
  value,
  options,
  onChange,
  placeholder = "请选择…",
  disabled = false,
  ariaLabel,
  testId,
  className = "",
}: ThemedSelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selectedIndex = useMemo(
    () => options.findIndex((item) => item.value === value),
    [options, value],
  );
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [open]);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  const openMenu = () => {
    if (disabled || options.length === 0) return;
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  };

  const closeMenu = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const selectOption = (opt: ThemedSelectOption) => {
    onChange(opt.value);
    closeMenu(true);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) return openMenu();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((prev) => (prev + delta + options.length) % options.length);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!open) return openMenu();
      const target = options[activeIndex] ?? options[selectedIndex];
      if (target) selectOption(target);
      else closeMenu(true);
    }
  };

  return (
    <div ref={rootRef} className={`relative w-full ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        data-testid={testId}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={handleKeyDown}
        className="w-full flex items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-xs td-input-surface border td-border-soft text-[var(--td-text-primary)] outline-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus-visible:border-[var(--td-accent)]"
      >
        <span
          className={`truncate text-left ${selectedOption ? "text-[var(--td-text-primary)]" : "text-[var(--td-text-muted)]"}`}
        >
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 text-[var(--td-text-muted)] transition-transform duration-150 ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open ? (
        <div
          role="listbox"
          aria-label={ariaLabel}
          data-testid={testId ? `${testId}-menu` : undefined}
          className="absolute left-0 right-0 z-50 mt-1 max-h-56 overflow-y-auto rounded-xl border td-border-soft td-modal-surface shadow-lg p-1"
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isActive = idx === activeIndex;
            return (
              <div
                key={opt.value}
                role="option"
                aria-selected={isSelected}
                data-testid={testId ? `${testId}-option-${opt.value}` : undefined}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => selectOption(opt)}
                className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs cursor-pointer transition-colors ${isActive ? "td-surface-hover" : ""} ${isSelected ? "text-[var(--td-accent)] font-medium" : "text-[var(--td-text-primary)]"}`}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate">{opt.label}</div>
                  {opt.hint ? (
                    <div className="truncate text-[0.625rem] font-mono font-normal text-[var(--td-text-muted)]">
                      {opt.hint}
                    </div>
                  ) : null}
                </div>
                {isSelected ? <Check className="w-3.5 h-3.5 shrink-0 text-[var(--td-accent)]" /> : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
