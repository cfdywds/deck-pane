// 待办卡局部组件：周期提醒编辑器 + 识别结果确认条（从 BuiltinPluginCards 拆出，避免主文件继续膨胀）
import { useEffect, useState } from "react";
import { draftToRecurrence, parseChineseSchedule } from "../shared/nlSchedule";
import type { NlParseResult, RecurrenceDraft } from "../shared/nlSchedule";
import { reminderPreview } from "../shared/ipc";
import type { Recurrence } from "../shared/reminderTypes";

interface ScheduleConfirmBarProps {
  /** 自然语言识别结果 */
  parsed: NlParseResult;
  /** 后端预览的下次触发时间；null 表示计算中或不可用 */
  nextFireAt: string | null;
  /** 已点过确认，禁止重复提交 */
  confirmed: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** 识别结果确认条：识别成功需人工点「确认」才落库，识别失败给出原因与可用句式 */
export function ScheduleConfirmBar({
  parsed,
  nextFireAt,
  confirmed,
  onConfirm,
  onCancel,
}: ScheduleConfirmBarProps) {
  return (
    <div
      data-testid="schedule-confirm-bar"
      className="text-[10px] text-[var(--td-text-muted)] space-y-0.5"
    >
      {parsed.ok ? (
        <>
          <div>识别为：{parsed.human}</div>
          <div>下次触发：{formatNextFire(nextFireAt)}</div>
        </>
      ) : (
        <>
          <div className="text-rose-500">{parsed.reason}</div>
          {parsed.partial && <div>{parsed.partial}</div>}
          <div>{parsed.suggestions.join("；")}</div>
        </>
      )}
      <div className="flex items-center gap-1.5 pt-0.5">
        <button
          type="button"
          data-testid="schedule-confirm"
          disabled={!parsed.ok || confirmed}
          onClick={onConfirm}
          className="px-2 py-1 rounded-lg bg-[var(--td-accent)] text-white text-[10px] disabled:opacity-50"
        >
          {confirmed ? "已保存" : "确认"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-2 py-1 rounded-lg text-[10px] td-surface-hover"
        >
          取消
        </button>
      </div>
    </div>
  );
}

interface RecurrenceEditorProps {
  /** 用户点「确认」后才回调，未确认一律不写入卡片数据 */
  onCommit: (recurrence: Recurrence) => void;
  onCancel: () => void;
}

/** 周期提醒编辑器：中文自然语言输入 → 实时预览下次触发 → 人工确认 */
export function RecurrenceEditor({ onCommit, onCancel }: RecurrenceEditorProps) {
  const [text, setText] = useState("每天早上九点");
  const [parsed, setParsed] = useState<NlParseResult>(() =>
    parseChineseSchedule(text),
  );
  const [nextFireAt, setNextFireAt] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    const result = parseChineseSchedule(text);
    setParsed(result);
    setConfirmed(false);
    if (!result.ok) {
      setNextFireAt(null);
      return;
    }
    let active = true;
    setNextFireAt(null);
    void reminderPreview(toPreview(result.draft))
      .then((iso) => {
        if (active) setNextFireAt(iso ?? "规则无效，请检查");
      })
      // 后端命令缺席（旧版本）或规则非法时静默降级为「计算中…」之外的提示
      .catch(() => {
        if (active) setNextFireAt("暂时无法预览");
      });
    return () => {
      active = false;
    };
  }, [text]);

  return (
    <div className="space-y-1.5 rounded-xl p-2 td-surface-item border td-border-soft">
      <input
        data-testid="recurrence-nl-input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="例如：每天早上九点 / 每周一三五 18:30"
        className="w-full rounded-lg px-2 py-1 text-[11px] td-input-surface border td-border-soft text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none focus:border-[var(--td-accent)]"
      />
      <p className="text-[10px] text-amber-600">
        自然语言可能有歧义，请核对识别结果再保存
      </p>
      <ScheduleConfirmBar
        parsed={parsed}
        nextFireAt={nextFireAt}
        confirmed={confirmed}
        onCancel={onCancel}
        onConfirm={() => {
          if (!parsed.ok || confirmed) return;
          setConfirmed(true);
          onCommit(draftToRecurrence(parsed.draft, parsed.human));
        }}
      />
    </div>
  );
}

/** 预览用载荷：与持久化结构一致，human 留空由后端忽略 */
function toPreview(draft: RecurrenceDraft): Recurrence {
  return draft.mode === "cron"
    ? { mode: "cron", cron: draft.cron, time: draft.time, human: "" }
    : {
        mode: "everyN",
        everyN: { n: draft.n, anchor: draft.anchor },
        time: draft.time,
        human: "",
      };
}

/** 把 RFC3339 渲染成本地「YYYY-MM-DD HH:mm」，无法解析时原样展示 */
function formatNextFire(iso: string | null): string {
  if (!iso) return "计算中…";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
/** 把 ISO 时间显示成「今天 09:00 / 明天 09:00 / 8/12 09:00」 */
export function formatRemindLabel(iso?: string): string {
  if (!iso) {
    return "设置提醒";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "设置提醒";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const today = new Date();
  const tomorrow = new Date(today.getTime() + 86_400_000);
  if (date.toDateString() === today.toDateString()) {
    return `今天 ${clock}`;
  }
  if (date.toDateString() === tomorrow.toDateString()) {
    return `明天 ${clock}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${clock}`;
}

/**
 * 提醒时间控件：折叠态是一枚小胶囊，展开后是主题化的日期 + 时间输入。
 *
 * 不用原生 datetime-local 直接外露：它的占位文案（yyyy/mm/日 --:--）既不美观、
 * 宽度也压不住；这里只在外层胶囊被点开时才渲染原生控件，并通过
 * `data-td-scheme` 让它跟随主题明暗。
 */
export function ReminderTimeField({
  value,
  onChange,
}: {
  value?: string;
  onChange: (iso?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("09:00");

  useEffect(() => {
    if (!open) {
      return;
    }
    const base = value ? new Date(value) : new Date(Date.now() + 3_600_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    setDate(`${base.getFullYear()}-${pad(base.getMonth() + 1)}-${pad(base.getDate())}`);
    setTime(`${pad(base.getHours())}:${pad(base.getMinutes())}`);
  }, [open, value]);

  const commit = (nextDate: string, nextTime: string) => {
    if (!nextDate) {
      onChange(undefined);
      return;
    }
    const parsed = new Date(`${nextDate}T${nextTime || "09:00"}`);
    if (Number.isNaN(parsed.getTime())) {
      return;
    }
    onChange(parsed.toISOString());
  };

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        data-testid="reminder-chip"
        title="设置提醒时间"
        onClick={() => setOpen((prev) => !prev)}
        className="flex max-w-[88px] items-center gap-0.5 rounded-md border td-border-soft px-1.5 py-0.5 text-[9px] td-surface-hover text-[var(--td-text-muted)]"
      >
        <span aria-hidden>⏰</span>
        <span className="truncate">{formatRemindLabel(value)}</span>
      </button>
      {open && (
        <div
          data-hit-region="modal"
          className="absolute right-0 top-full z-30 mt-1 flex flex-col gap-1 rounded-lg border td-border-soft p-1.5 td-surface shadow-lg"
        >
          <div className="flex items-center gap-1">
            <input
              type="date"
              data-testid="reminder-date-input"
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
                commit(e.target.value, time);
              }}
              className="w-[104px] rounded-md border td-border-soft px-1 py-0.5 text-[10px] td-input-surface text-[var(--td-text-primary)]"
            />
            <input
              type="time"
              data-testid="reminder-time-input"
              value={time}
              onChange={(e) => {
                setTime(e.target.value);
                commit(date, e.target.value);
              }}
              className="w-[62px] rounded-md border td-border-soft px-1 py-0.5 text-[10px] td-input-surface text-[var(--td-text-primary)]"
            />
          </div>
          <div className="flex items-center justify-between gap-1">
            <button
              type="button"
              onClick={() => {
                onChange(undefined);
                setOpen(false);
              }}
              className="rounded-md px-1.5 py-0.5 text-[9px] td-surface-hover text-[var(--td-text-muted)]"
            >
              清除
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md px-1.5 py-0.5 text-[9px] font-medium text-white bg-[var(--td-accent)]"
            >
              完成
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
