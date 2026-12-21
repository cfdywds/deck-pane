// 待办卡「日历」Tab：月网格 + 选中日明细 + 手柄拖拽改期
// 规格：docs/superpowers/specs/2026-12-09-reminder-service-design.md §9.5 / §9.6
// 手感依据：docs/design/previews/calendar-drag-demo.html（用 React 重写，去掉无关的演示开关）
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { listenRemindersUpdated, reminderExpand, reminderPatch } from "../shared/ipc";
import type { ExpandedOccurrence } from "../shared/ipc";
import {
  applyReschedule,
  buildMonthGrid,
  resolveDropTarget,
} from "../shared/calendarDrag";
import type { DayCell, WeekStartsOn } from "../shared/calendarDrag";

export interface TodoCalendarProps {
  /** 周起始日，默认周一（与卡片设置 weekStartsOn 对齐） */
  weekStartsOn?: WeekStartsOn;
}

const WEEKDAY_LABELS: Record<WeekStartsOn, string[]> = {
  monday: ["一", "二", "三", "四", "五", "六", "日"],
  sunday: ["日", "一", "二", "三", "四", "五", "六"],
};

/** 指针移动超过该阈值才进入拖拽态，避免把单击误判成拖拽（§9.6 约定 4px） */
const DRAG_THRESHOLD_PX = 4;
/** 格子内最多显示 3 个圆点 */
const DOT_LIMIT = 3;
/** 改期后的撤销窗口 */
const UNDO_WINDOW_MS = 5000;

type DotTone = "accent" | "danger" | "success" | "muted";

const DOT_CLASS: Record<DotTone, string> = {
  accent: "bg-[var(--td-accent)]",
  danger: "bg-[var(--td-danger)]",
  success: "bg-[var(--td-success)]",
  muted: "bg-[var(--td-text-muted)]",
};

/**
 * 卡片内容宽度达到这个值就左右分栏（月历 + 当天明细）。
 * 主题预设里 todo 卡常见宽度是 368（内容宽约 342），因此断点必须低于 342：
 * 左栏弹性收缩（7 列月历约 25~28px/格）+ 右栏固定 132px 明细在当前宽度下可读；
 * 更窄（如 304 宽卡，内容宽约 278）才回退为上下堆叠。
 */
const WIDE_BREAKPOINT = 320;

/** 图例项：颜色直接复用格子圆点的 DOT_CLASS，避免两处配色走散 */
const LEGEND_ITEMS: Array<{ key: string; label: string; dot: string }> = [
  { key: "accent", label: "待处理", dot: DOT_CLASS.accent },
  { key: "danger", label: "已过期", dot: DOT_CLASS.danger },
  { key: "success", label: "已完成", dot: DOT_CLASS.success },
];

/** 日历圆点图例：颜色含义在卡片上常驻弱提示，避免用户猜 */
function CalendarLegend() {
  return (
    <span
      data-testid="calendar-legend"
      className="flex items-center gap-1.5 text-[0.5625rem] text-[var(--td-text-muted)]"
    >
      {LEGEND_ITEMS.map((entry) => (
        <span key={entry.key} className="flex items-center gap-0.5">
          <i className={`block h-[4px] w-[4px] rounded-full ${entry.dot}`} />
          {entry.label}
        </span>
      ))}
    </span>
  );
}

interface DragSession {
  pointerId: number;
  grip: HTMLButtonElement;
  reminderId: string;
  fireAt: string;
  startX: number;
  startY: number;
  /** 位移是否已越过阈值 */
  active: boolean;
  /** 已被 Esc / pointercancel 取消，松手不得提交 */
  cancelled: boolean;
}

interface UndoEntry {
  reminderId: string;
  fromFireAt: string;
  targetDay: number;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 触发点的本地时刻 HH:mm（无法解析时给占位，避免显示 Invalid Date） */
function clockOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "--:--";
  }
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * 圆点语义：done 成功色、已过期（fired 或时间已过的 pending/snoozed）危险色、
 * 其余待触发强调色、跳过淡出。
 */
function dotTone(item: ExpandedOccurrence, nowMs: number): DotTone {
  if (item.state === "done") {
    return "success";
  }
  if (item.state === "skipped") {
    return "muted";
  }
  if (item.state === "fired") {
    return "danger";
  }
  const at = new Date(item.at).getTime();
  return Number.isFinite(at) && at < nowMs ? "danger" : "accent";
}

/**
 * 指针下的可落点日期。
 *
 * 用 elementFromPoint 而不是在格子上挂 onPointerEnter：拖拽期间指针事件被
 * setPointerCapture 收拢到起拖手柄，格子根本收不到 enter/leave。
 */
function dayUnderPointer(clientX: number, clientY: number): number | null {
  // jsdom 等环境可能没有实现 elementFromPoint，退化为「无落点」
  if (typeof document.elementFromPoint !== "function") {
    return null;
  }
  const element = document.elementFromPoint(clientX, clientY);
  const cellElement = element?.closest<HTMLElement>("[data-cal-day]");
  if (!cellElement) {
    return null;
  }
  const day = Number(cellElement.dataset.calDay);
  if (!Number.isInteger(day)) {
    return null;
  }
  const cell: DayCell = { day, muted: cellElement.dataset.muted === "true" };
  return resolveDropTarget(cell);
}

export default function TodoCalendar({ weekStartsOn = "monday" }: TodoCalendarProps) {
  const [view, setView] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), monthIndex: now.getMonth() };
  });
  const [selectedDay, setSelectedDay] = useState(() => new Date().getDate());
  const [occurrences, setOccurrences] = useState<ExpandedOccurrence[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [undo, setUndo] = useState<UndoEntry | null>(null);
  const [drag, setDrag] = useState<{
    reminderId: string;
    x: number;
    y: number;
    targetDay: number | null;
  } | null>(null);
  const [dropDay, setDropDay] = useState<number | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    const from = new Date(view.year, view.monthIndex, 1, 0, 0, 0, 0);
    // 规格要求：当月起点 → 下月起点 + 7 天（多取一周，翻页前就能画好相邻补位）
    const to = new Date(view.year, view.monthIndex + 1, 8, 0, 0, 0, 0);
    setLoading(true);
    try {
      const list = await reminderExpand(from.toISOString(), to.toISOString());
      if (loadSeqRef.current !== seq) {
        return;
      }
      setOccurrences(list);
      setErrorText(null);
    } catch (error) {
      if (loadSeqRef.current !== seq) {
        return;
      }
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      if (loadSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [view.year, view.monthIndex]);

  // 事件回调与提交逻辑都走 ref，避免订阅因翻月反复重建
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    let disposed = false;
    void listenRemindersUpdated(() => {
      void loadRef.current();
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // 浏览器预览 / 单测环境没有 Tauri 事件桥，降级为只靠本地刷新
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // 翻月后选中日回到「今天」或 1 号，避免选到不存在的日期
  useEffect(() => {
    const now = new Date();
    const inCurrentMonth =
      now.getFullYear() === view.year && now.getMonth() === view.monthIndex;
    setSelectedDay(inCurrentMonth ? now.getDate() : 1);
  }, [view.year, view.monthIndex]);

  const cells = useMemo(
    () => buildMonthGrid(view.year, view.monthIndex, weekStartsOn),
    [view.year, view.monthIndex, weekStartsOn],
  );

  // 只保留落在当前视图月份里的触发点；跨月补位格不显示数据
  const dayItems = useMemo(() => {
    const map = new Map<number, ExpandedOccurrence[]>();
    for (const item of occurrences) {
      const at = new Date(item.at);
      if (Number.isNaN(at.getTime())) {
        continue;
      }
      if (at.getFullYear() !== view.year || at.getMonth() !== view.monthIndex) {
        continue;
      }
      const list = map.get(at.getDate());
      if (list) {
        list.push(item);
      } else {
        map.set(at.getDate(), [item]);
      }
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.at.localeCompare(b.at));
    }
    return map;
  }, [occurrences, view.year, view.monthIndex]);

  const selectedItems = dayItems.get(selectedDay) ?? [];
  const now = new Date();
  const isCurrentMonth =
    now.getFullYear() === view.year && now.getMonth() === view.monthIndex;

  /** 清掉拖拽视觉与 body 上的临时态 */
  const stopDragging = useCallback(() => {
    dragRef.current = null;
    setDrag(null);
    setDropDay(null);
    document.body.classList.remove("td-dragging");
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  }, []);

  const cancelDrag = useCallback(() => {
    const session = dragRef.current;
    if (session?.grip.hasPointerCapture(session.pointerId)) {
      try {
        session.grip.releasePointerCapture(session.pointerId);
      } catch {
        // 指针已失效时浏览器会自动释放，忽略
      }
    }
    stopDragging();
  }, [stopDragging]);

  // Esc 取消拖拽：不改期
  useEffect(() => {
    if (!drag) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      cancelDrag();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drag, cancelDrag]);

  // 卸载时兜底恢复被拖拽改写的 body 状态
  useEffect(() => () => stopDragging(), [stopDragging]);

  // 撤销窗口：5 秒后自动收起
  useEffect(() => {
    if (!undo) {
      return;
    }
    const timer = window.setTimeout(() => setUndo(null), UNDO_WINDOW_MS);
    return () => window.clearTimeout(timer);
  }, [undo]);

  const commitReschedule = useCallback(
    async (
      reminderId: string,
      fromFireAt: string,
      nextFireAt: string,
      targetDay: number,
    ) => {
      try {
        await reminderPatch(reminderId, { fireAt: nextFireAt });
        setSelectedDay(targetDay);
        // 撤销保存原始 fireAt 原字符串，反向 patch 时不用重算时刻
        setUndo({ reminderId, fromFireAt, targetDay });
        await loadRef.current();
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : String(error));
      }
    },
    [],
  );

  const handleUndo = useCallback(async () => {
    const pending = undo;
    if (!pending) {
      return;
    }
    setUndo(null);
    try {
      await reminderPatch(pending.reminderId, { fireAt: pending.fromFireAt });
      const source = new Date(pending.fromFireAt);
      if (
        source.getFullYear() === view.year &&
        source.getMonth() === view.monthIndex
      ) {
        setSelectedDay(source.getDate());
      }
      await loadRef.current();
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }, [undo, view.year, view.monthIndex]);

  /** 手柄起拖：只有一次性条目有手柄，周期条目只读 */
  const handleGripPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    item: ExpandedOccurrence,
  ) => {
    if (event.button !== 0 || item.recurring) {
      return;
    }
    // 阻止选中文字；stopPropagation 防未来整卡拖拽扩展到卡片体时抢手势（§9.6）
    event.preventDefault();
    event.stopPropagation();
    const grip = event.currentTarget;
    try {
      grip.setPointerCapture(event.pointerId);
    } catch {
      // 捕获失败不阻断起拖，后续 move/up 仍可能从手柄冒泡上来
    }
    dragRef.current = {
      pointerId: event.pointerId,
      grip,
      reminderId: item.reminderId,
      fireAt: item.at,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      cancelled: false,
    };
  };

  const handleGripPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId || session.cancelled) {
      return;
    }
    if (!session.active) {
      const dx = event.clientX - session.startX;
      const dy = event.clientY - session.startY;
      if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) {
        return;
      }
      session.active = true;
      document.body.classList.add("td-dragging");
      document.body.style.cursor = "grabbing";
      document.body.style.userSelect = "none";
    }
    const targetDay = dayUnderPointer(event.clientX, event.clientY);
    setDropDay(targetDay);
    setDrag({
      reminderId: session.reminderId,
      x: event.clientX,
      y: event.clientY,
      targetDay,
    });
  };

  const handleGripPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) {
      return;
    }
    const shouldCommit = session.active && !session.cancelled;
    const targetDay = shouldCommit ? dayUnderPointer(event.clientX, event.clientY) : null;
    stopDragging();
    if (!shouldCommit || targetDay === null) {
      return;
    }
    const nextFireAt = applyReschedule(session.fireAt, targetDay);
    if (nextFireAt === session.fireAt) {
      // 落回原日 = 没改期，不提示也不调后端
      return;
    }
    void commitReschedule(session.reminderId, session.fireAt, nextFireAt, targetDay);
  };

  const handleLostPointerCapture = () => {
    if (dragRef.current?.active) {
      cancelDrag();
    }
  };

  // 卡片够宽才左右分栏，否则上下堆叠
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) {
      return undefined;
    }
    const applyWidth = (width: number) => {
      setWide(width >= WIDE_BREAKPOINT);
    };
    // 首帧同步量一次，避免已挂载的日历先按窄态绘制再跳成左右分栏
    applyWidth(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const observer = new ResizeObserver((entries) => {
      applyWidth(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const goMonth = (delta: number) => {
    const next = new Date(view.year, view.monthIndex + delta, 1);
    setView({ year: next.getFullYear(), monthIndex: next.getMonth() });
  };

  return (
    <div
      className="flex h-full flex-col gap-2"
      data-testid="todo-calendar"
      data-layout={wide ? "wide" : "stacked"}
      ref={rootRef}
    >
      {/* 卡片够宽时左右分栏（月历 / 当天明细），窄时自动折成上下 */}
      <div
        className={wide ? "flex flex-1 items-start gap-2" : "flex flex-1 flex-col gap-2"}
        data-testid="calendar-layout-body"
      >
      <div className={wide ? "flex min-w-0 flex-[1.6_1_0] flex-col gap-2 overflow-hidden" : "flex flex-1 flex-col gap-2"}>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span className="text-[0.6875rem] font-semibold">
          {view.year} 年 {view.monthIndex + 1} 月
        </span>
        <span className="flex items-center gap-2">
          <CalendarLegend />
          <button
            type="button"
            aria-label="上个月"
            onClick={() => goMonth(-1)}
            className="flex h-5 w-5 items-center justify-center rounded-md text-[0.6875rem] leading-none text-[var(--td-text-muted)] hover:bg-[rgb(var(--td-scrim-rgb)/0.08)] hover:text-[var(--td-text-primary)]"
          >
            ‹
          </button>
          <button
            type="button"
            aria-label="下个月"
            onClick={() => goMonth(1)}
            className="flex h-5 w-5 items-center justify-center rounded-md text-[0.6875rem] leading-none text-[var(--td-text-muted)] hover:bg-[rgb(var(--td-scrim-rgb)/0.08)] hover:text-[var(--td-text-primary)]"
          >
            ›
          </button>
        </span>
      </div>

      <div className="grid grid-cols-7 gap-0.5" role="grid" aria-label="月历">
        {WEEKDAY_LABELS[weekStartsOn].map((label) => (
          <span
            key={label}
            className="py-0.5 text-center text-[0.5625rem] text-[var(--td-text-muted)]"
          >
            {label}
          </span>
        ))}
        {cells.map((cell, index) => {
          const items = cell.muted ? [] : (dayItems.get(cell.day) ?? []);
          const isSelected = !cell.muted && cell.day === selectedDay;
          const isToday = !cell.muted && isCurrentMonth && cell.day === now.getDate();
          const isDropTarget = !cell.muted && dropDay !== null && cell.day === dropDay;
          return (
            <button
              key={`${cell.muted ? "muted" : "day"}-${index}`}
              type="button"
              disabled={cell.muted}
              data-cal-day={cell.day}
              data-muted={cell.muted ? "true" : "false"}
              aria-pressed={isSelected}
              aria-label={
                cell.muted
                  ? `相邻月 ${cell.day} 日`
                  : `${view.monthIndex + 1} 月 ${cell.day} 日`
              }
              onClick={() => {
                if (!cell.muted) {
                  setSelectedDay(cell.day);
                }
              }}
              className={[
                "relative flex h-8 flex-col items-center justify-center gap-0.5 rounded-lg text-[0.625rem] transition",
                cell.muted
                  ? "cursor-default text-[var(--td-text-muted)] opacity-45"
                  : "cursor-pointer hover:bg-[rgb(var(--td-scrim-rgb)/0.08)]",
                isSelected
                  ? "bg-[rgb(var(--td-accent-rgb)/0.16)] font-semibold text-[var(--td-accent)]"
                  : "",
                isToday && !isSelected ? "ring-1 ring-inset ring-[var(--td-accent)]" : "",
                isDropTarget
                  ? "bg-[rgb(var(--td-accent-rgb)/0.22)] font-semibold text-[var(--td-accent)] ring-2 ring-inset ring-[var(--td-accent)]"
                  : "",
              ].join(" ")}
            >
              <span>{cell.day}</span>
              <span className="flex h-1 items-center gap-[2px]" aria-hidden>
                {items.slice(0, DOT_LIMIT).map((item, dotIndex) => (
                  <i
                    key={`${item.reminderId}-${item.at}-${dotIndex}`}
                    className={`block h-[3.5px] w-[3.5px] rounded-full ${DOT_CLASS[dotTone(item, now.getTime())]}`}
                  />
                ))}
              </span>
            </button>
          );
        })}
      </div>

      {loading && occurrences.length === 0 && (
        <div className="text-center text-[0.59375rem] text-[var(--td-text-muted)]">加载中…</div>
      )}
      {errorText && (
        <div className="text-[0.59375rem] text-[var(--td-danger)]">提醒加载失败：{errorText}</div>
      )}
      </div>

      {/* 当天明细：宽卡在右侧，窄卡折到下方 */}
      <div
        data-testid="calendar-day-panel"
        className={
          wide
            ? "flex w-[132px] shrink-0 flex-col gap-1 overflow-y-auto rounded-xl bg-[rgb(var(--td-scrim-rgb)/0.05)] p-1.5"
            : "mt-1 flex min-h-[88px] flex-col gap-1 rounded-xl bg-[rgb(var(--td-scrim-rgb)/0.05)] p-1.5"
        }
      >

        <div className="flex items-center justify-between">
          <span className="text-[0.65625rem] font-medium">
            {view.monthIndex + 1} 月 {selectedDay} 日
          </span>
          <span className="text-[0.5625rem] text-[var(--td-text-muted)]">
            {selectedItems.length} 条
          </span>
        </div>
        <div className="flex flex-col gap-1">
          {selectedItems.length === 0 && (
            <div className="px-1 py-2 text-center text-[0.625rem] text-[var(--td-text-muted)]">
              这天没有待办
            </div>
          )}
          {selectedItems.map((item) => (
            <div
              key={`${item.reminderId}-${item.at}`}
              data-testid="calendar-day-item"
              className={[
                "flex items-center gap-1.5 rounded-lg px-2 py-1 td-surface-item",
                drag?.reminderId === item.reminderId ? "opacity-40" : "",
              ].join(" ")}
            >
              {item.recurring ? (
                <span className="shrink-0 rounded px-1 py-0.5 text-[0.53125rem] leading-none text-[var(--td-accent)] bg-[rgb(var(--td-accent-rgb)/0.12)]">
                  预期
                </span>
              ) : (
                <button
                  type="button"
                  aria-label="按住拖动改期"
                  title="按住拖动可改期"
                  className="flex h-5 w-3 shrink-0 cursor-grab touch-none items-center justify-center rounded text-[0.5625rem] leading-none tracking-[1px] text-[var(--td-text-muted)] hover:bg-[rgb(var(--td-accent-rgb)/0.1)] hover:text-[var(--td-accent)] active:cursor-grabbing"
                  onPointerDown={(event) => handleGripPointerDown(event, item)}
                  onPointerMove={handleGripPointerMove}
                  onPointerUp={handleGripPointerUp}
                  onPointerCancel={cancelDrag}
                  onLostPointerCapture={handleLostPointerCapture}
                >
                  ⋮⋮
                </button>
              )}
              {item.state === "done" && (
                <span aria-hidden className="shrink-0 text-[0.5625rem] text-[var(--td-success)]">
                  ✓
                </span>
              )}
              <span
                className={[
                  "min-w-0 flex-1 truncate text-[0.65625rem]",
                  item.state === "done" ? "line-through" : "",
                  item.state === "skipped" ? "opacity-50" : "",
                ].join(" ")}
              >
                {item.title}
              </span>
              <span className="shrink-0 text-[0.5625rem] tabular-nums text-[var(--td-text-muted)]">
                {clockOf(item.at)}
              </span>
            </div>
          ))}
        </div>
      </div>
      </div>

      {undo && (
        <div
          role="status"
          data-testid="calendar-undo"
          className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-[0.625rem] td-surface-hover"
        >
          <span className="truncate">
            已改期到 {view.monthIndex + 1} 月 {undo.targetDay} 日
          </span>
          <button
            type="button"
            onClick={() => void handleUndo()}
            className="shrink-0 rounded px-1.5 py-0.5 text-[0.625rem] text-[var(--td-accent)] hover:bg-[rgb(var(--td-accent-rgb)/0.12)]"
          >
            撤销
          </button>
        </div>
      )}

      {drag &&
        createPortal(
          <div
            className="pointer-events-none fixed z-[999] max-w-[180px] truncate rounded-md bg-[var(--td-accent)] px-2 py-1 text-[0.65625rem] font-semibold text-white shadow-lg"
            style={{ left: drag.x + 14, top: drag.y + 10 }}
          >
            {drag.targetDay === null
              ? "拖到日期格"
              : `→ ${view.monthIndex + 1}/${drag.targetDay}`}
          </div>,
          document.body,
        )}
    </div>
  );
}
