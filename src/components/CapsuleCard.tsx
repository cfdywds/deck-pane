// 胶囊卡片：折叠态 220×44、展开态 380 宽，未读清零后自动消隐
// 状态机抽成纯函数，便于单测
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { ReminderView } from "../shared/ipc";

export interface CapsuleState {
  expanded: boolean;
  visible: boolean;
  unread: number;
  activeId: string | null;
}

export const initialCapsuleState: CapsuleState = {
  expanded: false,
  visible: false,
  unread: 0,
  activeId: null,
};

export type CapsuleAction =
  | { type: "due"; id: string }
  | { type: "expand" }
  | { type: "collapse" }
  | { type: "resolved"; id: string }
  | { type: "sync"; unread: number };

export function capsuleReducer(state: CapsuleState, action: CapsuleAction): CapsuleState {
  switch (action.type) {
    case "due":
      return {
        visible: true,
        expanded: true,
        unread: state.unread + 1,
        activeId: action.id,
      };
    case "expand":
      return { ...state, visible: true, expanded: true };
    case "collapse":
      return { ...state, expanded: false };
    case "resolved": {
      const unread = Math.max(0, state.unread - 1);
      return {
        ...state,
        unread,
        visible: unread > 0,
        expanded: unread > 0 ? state.expanded : false,
        activeId: state.activeId === action.id ? null : state.activeId,
      };
    }
    case "sync":
      return {
        ...state,
        unread: action.unread,
        visible: action.unread > 0,
        expanded: action.unread > 0 ? state.expanded : false,
      };
    default:
      return state;
  }
}

/** 折叠态高度 / 展开态基础高度与行高，供窗口尺寸计算 */
export const CAPSULE_COLLAPSED_WIDTH = 220;
export const CAPSULE_EXPANDED_WIDTH = 380;
export const CAPSULE_COLLAPSED_HEIGHT = 44;
/** 展开态每条提醒占的物理高度（含间距） */
export const CAPSULE_ROW_HEIGHT = 34;
/** 展开态头部 + 内边距的基础高度 */
export const CAPSULE_EXPANDED_BASE = 62;
/** 展开态最多撑开多少行，超出部分在胶囊内滚动 */
export const CAPSULE_MAX_ROWS = 4;
/** 折叠态轮播间隔：多条待提醒时轮流展示，避免一直停在同一条 */
export const CAPSULE_ROTATE_MS = 4000;

/** 展开态窗口高度：条数超过上限后固定高度，剩下的靠列表滚动 */
export function capsuleExpandedHeight(count: number): number {
  const rows = Math.min(Math.max(1, count), CAPSULE_MAX_ROWS);
  return CAPSULE_EXPANDED_BASE + rows * CAPSULE_ROW_HEIGHT;
}

export interface CapsuleCardProps {
  items: ReminderView[];
  state: CapsuleState;
  /** 常驻模式：没有待提醒时也显示折叠胶囊（显示「没有待提醒」） */
  pinned?: boolean;
  /** 正在提交动作的那一条：按钮禁用，避免连点重复提交 */
  busyId?: string | null;
  onExpand: () => void;
  onCollapse: () => void;
  onAct: (item: ReminderView, action: "done" | "skip" | "snooze", minutes?: number) => void;
  onOpenSource: (item: ReminderView) => void;
  onOpenSettings: () => void;
}

/** 常驻模式下的空折叠胶囊 */
function PinnedEmptyPill() {
  return (
    <div
      data-testid="capsule-pinned-empty"
      className="flex h-full w-full items-center gap-2 rounded-full border pl-2 pr-2.5"
      style={{
        background: "rgb(var(--td-card-rgb) / max(0.9, var(--td-alpha)))",
        borderColor: "var(--td-card-border)",
      }}
    >
      <span
        className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full text-[12px]"
        style={{ background: "rgb(var(--td-accent-rgb) / 0.16)", color: "var(--td-accent)" }}
      >
        🔔
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11.5px] font-semibold" style={{ color: "var(--td-text-primary)" }}>
          没有待提醒
        </span>
        <span className="block truncate text-[9.5px]" style={{ color: "var(--td-text-muted)" }}>
          到点会在这里出现
        </span>
      </span>
    </div>
  );
}

/** 折叠态展示最近一条；展开态列全部未处理条目 */
export function CapsuleCard({
  items,
  state,
  pinned = false,
  busyId = null,
  onExpand,
  onCollapse,
  onAct,
  onOpenSource,
  onOpenSettings,
}: CapsuleCardProps) {
  // 折叠态轮播：多条待提醒时按固定间隔换一条显示
  const [spotlight, setSpotlight] = useState(0);
  useEffect(() => {
    setSpotlight(0);
  }, [items.length]);
  useEffect(() => {
    if (state.expanded || items.length <= 1) {
      return;
    }
    const timer = window.setInterval(() => {
      setSpotlight((index) => (index + 1) % items.length);
    }, CAPSULE_ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [state.expanded, items.length]);
  const latest = items[spotlight % Math.max(1, items.length)] ?? items[0];

  if (!latest) {
    // 常驻模式下即使没有待提醒也要留一个折叠胶囊，否则窗口是空白的
    if (!pinned) {
      return null;
    }
    return <PinnedEmptyPill />;
  }
  if (!state.visible) {
    return pinned ? <PinnedEmptyPill /> : null;
  }

  if (!state.expanded) {
    return (
      <button
        type="button"
        data-testid="capsule-collapsed"
        onClick={onExpand}
        className="flex h-full w-full items-center gap-2 rounded-full border pl-2 pr-2.5 text-left"
        style={{
          // 胶囊悬在任意应用之上：对比度优先，取「全局透明度」与 0.9 的较大值
          background: "rgb(var(--td-card-rgb) / max(0.9, var(--td-alpha)))",
          borderColor: "var(--td-card-border)",
        }}
      >
        <span
          className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full"
          style={{
            background: "rgb(var(--td-accent-rgb) / 0.16)",
            color: "var(--td-accent)",
          }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M18 8a6 6 0 10-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
            <path d="M10.3 21a1.94 1.94 0 003.4 0" />
          </svg>
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[11.5px] font-semibold" style={{ color: "var(--td-text-primary)" }}>
            {latest.title}
          </span>
          <span className="block truncate text-[9.5px]" style={{ color: "var(--td-text-muted)" }}>
            {state.unread > 0 ? `${state.unread} 条待提醒` : "没有待提醒"}
          </span>
        </span>
        {state.unread > 0 && (
          <span
            className="grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded-full px-1 text-[10px] font-semibold text-white"
            style={{ background: "var(--td-accent)" }}
          >
            {state.unread}
          </span>
        )}
        <span className="shrink-0 text-[10px]" style={{ color: "var(--td-text-muted)" }}>
          ⌄
        </span>
      </button>
    );
  }

  return (
    <div
      data-testid="capsule-expanded"
      className="h-full w-full rounded-[14px] border p-2.5"
      style={{
        background: "rgb(var(--td-card-rgb) / max(0.9, var(--td-alpha)))",
        borderColor: "var(--td-card-border)",
      }}
    >
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[11.5px] font-semibold" style={{ color: "var(--td-text-primary)" }}>
          待提醒 · {items.length}
        </span>
        <span className="flex gap-0.5">
          <button
            type="button"
            title="设置"
            onClick={onOpenSettings}
            className="grid h-[22px] w-[22px] place-items-center rounded-[7px]"
            style={{ color: "var(--td-text-muted)" }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 008 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06A1.65 1.65 0 003.68 15a1.65 1.65 0 00-1.51-1H2a2 2 0 110-4h.09A1.65 1.65 0 003.6 8a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06A1.65 1.65 0 008 3.68 1.65 1.65 0 009 2.17V2a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06A1.65 1.65 0 0020.32 8V9a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z" />
            </svg>
          </button>
          <button
            type="button"
            title="收起"
            onClick={onCollapse}
            className="grid h-[22px] w-[22px] place-items-center rounded-[7px]"
            style={{ color: "var(--td-text-muted)" }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M6 15l6-6 6 6" />
            </svg>
          </button>
        </span>
      </div>

      {/* 超过上限的条目在胶囊内部滚动，窗口高度不再无限变高 */}
      <div
        data-testid="capsule-list"
        className="flex flex-col gap-1 overflow-y-auto"
        style={{ maxHeight: CAPSULE_MAX_ROWS * CAPSULE_ROW_HEIGHT }}
      >
        {items.map((item) => (
          <div
            key={item.id}
            data-busy={busyId === item.id || undefined}
            className="flex items-center gap-2 rounded-[10px] px-2 py-1.5"
            style={{
              // 行底用主题前景色的 8% 叠色，深浅主题都能读出层次，且不会透出背后的窗口
              background: "color-mix(in srgb, var(--td-text-primary) 8%, transparent)",
            }}
          >
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ background: "var(--td-accent)" }}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[11px]" style={{ color: "var(--td-text-primary)" }}>
                {item.title}
              </span>
              <span className="block truncate text-[9.5px]" style={{ color: "var(--td-text-muted)" }}>
                {formatOccurrence(item)}
              </span>
            </span>
            <span className="flex shrink-0 gap-px">
              <IconAction
                title="完成"
                disabled={busyId === item.id}
                onClick={() => onAct(item, "done")}
              >
                <path d="M20 6L9 17l-5-5" strokeWidth="2.2" />
              </IconAction>
              <IconAction
                title="稍后 10 分钟"
                disabled={busyId === item.id}
                onClick={() => onAct(item, "snooze", 10)}
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </IconAction>
              <IconAction
                title="跳过本次"
                disabled={busyId === item.id}
                onClick={() => onAct(item, "skip")}
              >
                <path d="M5 4l10 8-10 8V4z" />
                <path d="M19 5v14" />
              </IconAction>
              <IconAction
                title="打开来源"
                disabled={busyId === item.id}
                onClick={() => onOpenSource(item)}
              >
                <path d="M14 4h6v6" />
                <path d="M20 4l-9 9" />
                <path d="M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" />
              </IconAction>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function IconAction({
  title,
  onClick,
  disabled = false,
  children,
}: {
  title: string;
  onClick: () => void;
  /** 该条正在提交时禁用：避免连点发出多次请求，同时给出"正在处理"的即时反馈 */
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      aria-busy={disabled || undefined}
      // 动作按钮自成一体：阻止冒泡，避免外层（含将来新增的容器点击逻辑）
      // 把"点按钮"当成"点胶囊"而收起卡片
      onClick={(event) => {
        event.stopPropagation();
        if (disabled) return;
        onClick();
      }}
      className="grid h-[22px] w-[22px] place-items-center rounded-md"
      style={{
        color: "var(--td-text-muted)",
        opacity: disabled ? 0.45 : 1,
        cursor: disabled ? "default" : "pointer",
      }}
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        {children}
      </svg>
    </button>
  );
}

/** 折叠态摘要里的时间：已到点优先，其次下一次触发 */
function formatOccurrence(item: ReminderView): string {
  const handled = new Set(
    item.occurrences
      .filter((occurrence) => occurrence.state === "done" || occurrence.state === "skipped")
      .map((occurrence) => occurrence.at),
  );
  const fired = item.occurrences.filter(
    (occurrence) => occurrence.state === "fired" && !handled.has(occurrence.at),
  );
  if (fired.length > 0) {
    const at = new Date(fired[fired.length - 1].at);
    if (!Number.isNaN(at.getTime())) {
      const padFired = (value: number) => String(value).padStart(2, "0");
      return `已到点 ${padFired(at.getHours())}:${padFired(at.getMinutes())}`;
    }
  }
  const next = item.nextFireAt ? new Date(item.nextFireAt) : null;
  if (!next || Number.isNaN(next.getTime())) {
    return item.kind === "recurring" ? "周期提醒" : "待提醒";
  }
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${next.getMonth() + 1}/${next.getDate()} ${pad(next.getHours())}:${pad(next.getMinutes())}`;
}
