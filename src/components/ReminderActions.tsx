// 提醒行动作组件：行首圆形「完成本次」+ 行尾 ⋯ 菜单（完成 / 跳过 / 暂停 / 编辑 / 删除）
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

export interface ReminderActionsProps {
  /** row = 待办卡行内（默认尺寸）；compact = 密集面板（缩小按钮与间距） */
  variant: "row" | "compact";
  disabled?: boolean;
  /** 该条的下一次触发时间（已格式化），用于「完成本次」按钮的提示文案 */
  nextFireLabel?: string;
  onDone(): void;
  onSkip(): void;
  onPause(): void;
  onEdit(): void;
  onDelete(): void;
  /** 行内容（标题 / 规则摘要）：放在行首圆圈与行尾 ⋯ 之间 */
  children?: ReactNode;
}

interface MenuItem {
  id: "done" | "skip" | "pause" | "edit" | "delete";
  label: string;
  danger?: boolean;
}

/** 菜单项顺序照 visual preview：完成与跳过相邻，删除放最后且标危险色 */
const MENU_ITEMS: MenuItem[] = [
  { id: "done", label: "完成本次" },
  { id: "skip", label: "跳过本次" },
  { id: "pause", label: "暂停此周期" },
  { id: "edit", label: "编辑" },
  { id: "delete", label: "删除", danger: true },
];

/** 行首圆形「完成本次」按钮的勾号图标（不引入新依赖，直接内联 svg） */
function CheckIcon({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3.2"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}

/**
 * 周期/提醒条目的统一动作区，行内只有两个入口。
 *
 * 「完成本次」与「跳过本次」语义必须分开：完成计入历史，跳过不计数，所以圆圈只承载
 * 「完成」，其余动作收进 ⋯ 菜单降低误触。行内容通过 children 放在两者之间，保证
 * 「圆圈在行首、⋯ 在行尾」的布局不被调用方各写一套。
 */
export function ReminderActions({
  variant,
  disabled = false,
  nextFireLabel,
  onDone,
  onSkip,
  onPause,
  onEdit,
  onDelete,
  children,
}: ReminderActionsProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // 点击组件外部或按 Esc 关闭菜单，避免菜单一直挂在行尾
  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current?.contains(event.target as Node)) {
        return;
      }
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const compact = variant === "compact";
  const circleSize = compact ? "h-[15px] w-[15px]" : "h-[17px] w-[17px]";
  const iconSize = compact ? 8 : 9;
  // aria-label 与 title 都带上下次触发时间：周期条目的「完成」是「完成这一次」，
  // 不说清下一次什么时候来，用户会误以为是永久完成
  const doneHint = nextFireLabel
    ? `完成本次（下次 ${nextFireLabel}）`
    : "完成本次";

  const handlers: Record<MenuItem["id"], () => void> = {
    done: onDone,
    skip: onSkip,
    pause: onPause,
    edit: onEdit,
    delete: onDelete,
  };

  return (
    <div
      ref={rootRef}
      data-testid="reminder-actions"
      data-variant={variant}
      className={`flex min-w-0 flex-1 items-center ${compact ? "gap-1" : "gap-2"}`}
    >
      <button
        type="button"
        data-testid="reminder-action-done"
        aria-label={doneHint}
        title={doneHint}
        disabled={disabled}
        onClick={onDone}
        style={{ borderColor: "var(--td-accent)", color: "var(--td-accent)" }}
        className={`${circleSize} shrink-0 rounded-full border-[1.5px] bg-transparent grid place-items-center p-0 transition hover:brightness-110 active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed`}
      >
        <CheckIcon size={iconSize} />
      </button>
      <div className="min-w-0 flex-1">{children}</div>
      <div className="relative shrink-0">
        <button
          type="button"
          data-testid="reminder-action-more"
          aria-label="更多提醒操作"
          aria-haspopup="menu"
          aria-expanded={menuOpen ? "true" : "false"}
          title="更多"
          disabled={disabled}
          onClick={() => setMenuOpen((prev) => !prev)}
          className={`${
            compact ? "h-[18px] w-[18px]" : "h-5 w-5"
          } shrink-0 rounded-md leading-none text-[var(--td-text-muted)] hover:td-surface-hover disabled:opacity-40 disabled:cursor-not-allowed`}
        >
          ⋯
        </button>
        {menuOpen && (
          <div
            role="menu"
            data-testid="reminder-action-menu"
            className="absolute right-0 top-full z-30 mt-1 w-32 rounded-[10px] border td-border-soft p-1 td-surface shadow-lg"
          >
            {MENU_ITEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-testid={`reminder-menu-${item.id}`}
                onClick={() => {
                  setMenuOpen(false);
                  handlers[item.id]();
                }}
                className={`block w-full rounded-[7px] px-1.5 py-1 text-left text-[0.625rem] hover:td-surface-hover ${
                  item.danger
                    ? "text-[var(--td-danger)]"
                    : "text-[var(--td-text-primary)]"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
