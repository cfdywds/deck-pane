// 提醒管理面板：提醒卡被隐藏后，这里是唯一的完整入口
//
// 胶囊只负责「到点的那一条」；看未来、改规则、停用来源、查状态都要回到这张面板。
// 数据全部来自 reminder_query，写操作全部走 reminder_act / reminder_delete。
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  listenRemindersUpdated,
  reminderAct,
  reminderDelete,
  reminderQuery,
} from "../shared/ipc";
import type { ReminderView } from "../shared/ipc";
import { useTodoSources } from "../shared/todoSources";
import type { CardInstance } from "../shared/types";

type Filter = "all" | "pending" | "paused";

export interface ReminderManagerPanelProps {
  card: CardInstance;
  /** 打开胶囊预览（由宿主决定是显示胶囊还是切到卡片） */
  onOpenCapsule?: () => void;
  /** 打开卡片设置 */
  onOpenSettings?: () => void;
  /** 新建提醒（暂无创建入口时隐藏按钮） */
  onCreate?: () => void;
}

/** 由 nextFireAt 推出展示文案 */
function nextLabel(view: ReminderView): string {
  if (view.state === "paused") {
    return "已暂停，手动恢复后继续";
  }
  if (!view.nextFireAt) {
    return view.kind === "recurring" ? "规则无效，请检查" : "已过期";
  }
  const next = new Date(view.nextFireAt);
  if (Number.isNaN(next.getTime())) {
    return "时间格式异常";
  }
  const pad = (value: number) => String(value).padStart(2, "0");
  const today = new Date();
  const sameDay =
    next.getFullYear() === today.getFullYear() &&
    next.getMonth() === today.getMonth() &&
    next.getDate() === today.getDate();
  const clock = `${pad(next.getHours())}:${pad(next.getMinutes())}`;
  if (sameDay) {
    return `今天 ${clock}`;
  }
  return `${next.getMonth() + 1}/${next.getDate()} ${clock}`;
}

/** 角标文案：优先显示「待处理 / 已暂停 / 已完成」 */
function stateLabel(view: ReminderView): string {
  if (view.state === "paused") {
    return "已暂停";
  }
  if (view.state === "archived") {
    return "已归档";
  }
  return "待处理";
}

export function ReminderManagerPanel({
  card,
  onOpenCapsule,
  onOpenSettings,
  onCreate,
}: ReminderManagerPanelProps) {
  const sources = useTodoSources();
  const [items, setItems] = useState<ReminderView[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const rows = await reminderQuery({});
      setItems(rows);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unlisten = listenRemindersUpdated(() => void refresh());
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [refresh]);

  const sourceLabel = useCallback(
    (cardId: string) => {
      const matched = sources?.find((source) => source.cardId === cardId);
      return matched?.cardTitle ?? (cardId === card.id ? card.title : "其它卡片");
    },
    [card.id, card.title, sources],
  );

  const counts = useMemo(() => {
    const paused = items.filter((row) => row.state === "paused").length;
    const pending = items.filter((row) => row.state === "active").length;
    return { total: items.length, paused, pending };
  }, [items]);

  const visible = useMemo(() => {
    if (filter === "paused") {
      return items.filter((row) => row.state === "paused");
    }
    if (filter === "pending") {
      return items.filter((row) => row.state === "active");
    }
    return items;
  }, [filter, items]);

  const runAct = useCallback(
    async (view: ReminderView, action: "done" | "pause" | "resume") => {
      setBusy(true);
      try {
        await reminderAct({
          id: view.id,
          occurrenceAt: view.nextFireAt ?? new Date().toISOString(),
          action,
        });
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const remove = useCallback(
    async (view: ReminderView) => {
      setBusy(true);
      try {
        await reminderDelete(view.id);
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  return (
    <div className="flex h-full flex-col gap-2 text-[var(--td-text-primary)]">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[12px] font-semibold">提醒 · 管理</div>
          <div className="mt-0.5 text-[9.5px] text-[var(--td-text-muted)]">
            {counts.total} 条规则 · {counts.paused} 条暂停 · {counts.pending} 条待处理
          </div>
        </div>
        {onOpenSettings && (
          <button
            type="button"
            title="卡片设置"
            onClick={onOpenSettings}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-lg text-[var(--td-text-muted)] hover:opacity-70"
          >
            ⚙
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {(
          [
            ["all", `全部 ${counts.total}`],
            ["pending", `待处理 ${counts.pending}`],
            ["paused", `已暂停 ${counts.paused}`],
          ] as Array<[Filter, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className="rounded-full px-2 py-0.5 text-[10px]"
            style={{
              background: filter === key ? "var(--td-item-bg)" : "transparent",
              color: filter === key ? "var(--td-accent)" : "var(--td-text-muted)",
              border: `1px solid ${
                filter === key ? "rgb(var(--td-accent-rgb) / 0.4)" : "transparent"
              }`,
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-lg px-2 py-1 text-[10px]" style={{ color: "var(--td-danger)" }}>
          {error}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto">
        {visible.length === 0 && (
          <div className="flex flex-1 items-center justify-center text-[11px] text-[var(--td-text-muted)]">
            这里还没有提醒
          </div>
        )}
        {visible.map((view) => (
          <div
            key={view.id}
            data-testid="reminder-row"
            className="flex items-center gap-2 rounded-[10px] px-2 py-1.5"
            style={{
              background: "var(--td-item-bg)",
              opacity: view.state === "paused" ? 0.55 : 1,
            }}
          >
            <span
              className="shrink-0 rounded-[5px] px-1.5 py-0.5 text-[9px]"
              title={view.producerCardId}
              style={{
                background: "rgb(var(--td-accent-rgb) / 0.12)",
                color: "var(--td-accent)",
              }}
            >
              {sourceLabel(view.producerCardId)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[11px] font-medium">{view.title}</span>
              <span className="mt-0.5 block truncate text-[9.5px] text-[var(--td-text-muted)]">
                {nextLabel(view)} · {view.kind === "recurring" ? "周期" : "一次性"}
              </span>
            </span>
            <span
              className="shrink-0 rounded-[5px] px-1.5 py-0.5 text-[9px]"
              style={{
                color: view.state === "active" ? "var(--td-success)" : "var(--td-text-muted)",
                background:
                  view.state === "active"
                    ? "color-mix(in srgb, var(--td-success) 14%, transparent)"
                    : "var(--td-item-bg)",
              }}
            >
              {stateLabel(view)}
            </span>
            <span className="flex shrink-0 gap-px">
              <button
                type="button"
                title={view.state === "paused" ? "恢复" : "暂停"}
                disabled={busy}
                onClick={() => void runAct(view, view.state === "paused" ? "resume" : "pause")}
                className="grid h-5 w-5 place-items-center rounded-md text-[var(--td-text-muted)] hover:opacity-70"
              >
                {view.state === "paused" ? "▶" : "⏸"}
              </button>
              <button
                type="button"
                title="删除这条提醒"
                disabled={busy}
                onClick={() => void remove(view)}
                className="grid h-5 w-5 place-items-center rounded-md text-[var(--td-text-muted)] hover:opacity-70"
              >
                ×
              </button>
            </span>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between gap-1.5 pt-0.5">
        {onOpenCapsule ? (
          <button
            type="button"
            onClick={onOpenCapsule}
            data-testid="reminder-open-capsule"
            className="rounded-lg border px-2 py-1 text-[10px]"
            style={{ borderColor: "var(--td-card-border)", color: "var(--td-text-muted)" }}
          >
            打开胶囊预览
          </button>
        ) : (
          // 没有回调时不渲染按钮，避免点了一点反应都没有
          <span />
        )}
        {onCreate && (
          <button
            type="button"
            onClick={onCreate}
            className="rounded-lg px-2 py-1 text-[10px] font-semibold text-white"
            style={{ background: "var(--td-accent)" }}
          >
            新建提醒
          </button>
        )}
      </div>
    </div>
  );
}
