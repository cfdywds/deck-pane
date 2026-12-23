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
      className="text-[0.625rem] text-[var(--td-text-muted)] space-y-0.5"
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
          className="px-2 py-1 rounded-lg bg-[var(--td-accent)] text-white text-[0.625rem] disabled:opacity-50 hover:brightness-110 active:scale-[0.98] transition"
        >
          {confirmed ? "已保存" : "确认"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-2 py-1 rounded-lg text-[0.625rem] td-surface-hover"
        >
          取消
        </button>
      </div>
    </div>
  );
}

interface RecurrenceEditorProps {
  /** 编辑已有条目时传入原周期规则，用于回填 */
  initial?: Recurrence;
  /** 编辑已有条目或从输入框带入的标题，用于回填 */
  initialTitle?: string;
  /** 用户点「确认」后才回调，未确认一律不写入卡片数据 */
  onCommit: (recurrence: Recurrence, title?: string) => void;
  onCancel: () => void;
}

type EditorMode = "quick" | "everyN" | "cron" | "nl";
type QuickPreset = "daily" | "weekly" | "monthly" | "weekdays";

const EDITOR_MODE_TABS: Array<{ id: EditorMode; label: string }> = [
  { id: "quick", label: "快捷" },
  { id: "everyN", label: "每 N 天" },
  { id: "cron", label: "cron" },
  { id: "nl", label: "自然语言" },
];

const QUICK_PRESETS: Array<{ id: QuickPreset; label: string }> = [
  { id: "daily", label: "每天" },
  { id: "weekly", label: "每周几" },
  { id: "monthly", label: "每月几号" },
  { id: "weekdays", label: "工作日" },
];

const WEEKDAY_CHOICES: Array<{ value: number; label: string }> = [
  { value: 1, label: "一" },
  { value: 2, label: "二" },
  { value: 3, label: "三" },
  { value: 4, label: "四" },
  { value: 5, label: "五" },
  { value: 6, label: "六" },
  { value: 0, label: "日" },
];

function two(value: number): string {
  return String(value).padStart(2, "0");
}

function todayIsoDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** 从 HH:MM 拆出 cron 需要的分与时（cron 不需要前导零） */
function splitClock(time: string): { minute: string; hour: string } {
  const [hourRaw, minuteRaw] = time.split(":");
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw);
  return {
    hour: Number.isNaN(hour) ? "9" : String(hour),
    minute: Number.isNaN(minute) ? "0" : String(minute),
  };
}

/** 从 cron 表达式反推 HH:MM，用于落盘时记录时间 */
function clockFromCron(expr: string): string {
  const parts = expr.trim().split(/\s+/);
  if (parts.length < 2) {
    return "09:00";
  }
  // 兼容带秒位的 6/7 字段写法：秒 分 时 日 月 周
  const hasSeconds = parts.length >= 6;
  const minute = Number(hasSeconds ? parts[1] : parts[0]);
  const hour = Number(hasSeconds ? parts[2] : parts[1]);
  if (Number.isNaN(minute) || Number.isNaN(hour)) {
    return "09:00";
  }
  return `${two(hour)}:${two(minute)}`;
}

/**
 * 周期提醒编辑器：快捷 / 每 N 天 / cron / 自然语言四种输入方式，统一落成 cron 或 everyN。
 *
 * 无论哪种方式，都必须先看到「识别结果 + 下次触发」再点确认，未确认不写入卡片。
 */
export function RecurrenceEditor({
  initial,
  initialTitle = "",
  onCommit,
  onCancel,
}: RecurrenceEditorProps) {
  const [title, setTitle] = useState(initialTitle);
  const [mode, setMode] = useState<EditorMode>(
    initial?.mode === "everyN" ? "everyN" : initial ? "cron" : "quick",
  );
  const [preset, setPreset] = useState<QuickPreset>("daily");
  const [weeklyDays, setWeeklyDays] = useState<number[]>([1]);
  const [monthlyDay, setMonthlyDay] = useState(1);
  const [time, setTime] = useState(initial?.time ?? "09:00");
  const [everyN, setEveryN] = useState<number>(initial?.everyN?.n ?? 3);
  const [anchor, setAnchor] = useState(initial?.everyN?.anchor ?? todayIsoDate());
  const [expr, setExpr] = useState(initial?.cron ?? "0 9 * * *");
  const [text, setText] = useState(initial?.human || "每天早上九点");
  const [parsed, setParsed] = useState<NlParseResult | null>(null);
  const [nextFireAt, setNextFireAt] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  const quickMeta = (() => {
    const { hour, minute } = splitClock(time);
    if (preset === "weekdays") {
      return { cron: `${minute} ${hour} * * 1-5`, human: `工作日 ${time}` };
    }
    if (preset === "weekly") {
      const days = (weeklyDays.length > 0 ? weeklyDays : [1]).slice().sort((a, b) => a - b);
      const labels = days
        .map((day) => WEEKDAY_CHOICES.find((choice) => choice.value === day)?.label ?? "")
        .join("、");
      return { cron: `${minute} ${hour} * * ${days.join(",")}`, human: `每周${labels} ${time}` };
    }
    if (preset === "monthly") {
      return { cron: `${minute} ${hour} ${monthlyDay} * *`, human: `每月 ${monthlyDay} 号 ${time}` };
    }
    return { cron: `${minute} ${hour} * * *`, human: `每天 ${time}` };
  })();

  useEffect(() => {
    setConfirmed(false);
    if (mode === "nl") {
      const result = parseChineseSchedule(text);
      setParsed(result);
      setNextFireAt(null);
      if (!result.ok) {
        return;
      }
      let active = true;
      void reminderPreview(toPreview(result.draft))
        .then((iso) => {
          if (active) setNextFireAt(iso ?? "规则无效，请检查");
        })
        .catch(() => {
          if (active) setNextFireAt("暂时无法预览");
        });
      return () => {
        active = false;
      };
    }

    const draft: RecurrenceDraft =
      mode === "everyN"
        ? { mode: "everyN", n: Math.max(1, everyN), anchor, time }
        : mode === "cron"
          ? { mode: "cron", cron: expr, time: clockFromCron(expr) }
          : { mode: "cron", cron: quickMeta.cron, time };
    const human =
      mode === "everyN"
        ? `每 ${Math.max(1, everyN)} 天 ${time}`
        : mode === "cron"
          ? `自定义 cron：${expr}`
          : quickMeta.human;

    setParsed({ ok: true, draft, human });
    setNextFireAt(null);
    let active = true;
    void reminderPreview(toPreview(draft))
      .then((iso) => {
        if (!active) {
          return;
        }
        if (iso) {
          setNextFireAt(iso);
        } else {
          setParsed({
            ok: false,
            reason: "这个周期规则算不出下次触发",
            suggestions: ["换用「快捷」模式，或改成 5 字段 cron（分 时 日 月 周）"],
          });
        }
      })
      .catch(() => {
        if (active) setNextFireAt("暂时无法预览");
      });
    return () => {
      active = false;
    };
  }, [mode, preset, weeklyDays, monthlyDay, everyN, anchor, expr, text, time, quickMeta.cron, quickMeta.human]);

  const toggleWeekday = (value: number) => {
    setWeeklyDays((prev) =>
      prev.includes(value) ? prev.filter((day) => day !== value) : [...prev, value].sort((a, b) => a - b),
    );
  };

  return (
    <div className="space-y-1.5 rounded-xl p-2 td-surface-item border td-border-soft">
      <input
        type="text"
        data-testid="recurrence-title-input"
        value={title}
        onChange={(e) => {
          setTitle(e.target.value);
          setConfirmed(false);
        }}
        placeholder="周期提醒标题（必填，如：每日签到）"
        aria-label="周期提醒标题"
        className="w-full rounded-lg px-2 py-1 text-[0.6875rem] td-input-surface border td-border-soft text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none focus:border-[var(--td-accent)]"
      />
      <div className="flex gap-1" data-testid="recurrence-mode-tabs">
        {EDITOR_MODE_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            data-testid={`recurrence-mode-${tab.id}`}
            data-active={mode === tab.id ? "true" : "false"}
            onClick={() => setMode(tab.id)}
            className="td-surface-tab px-1.5 py-0.5 rounded-md text-[0.625rem]"
          >
            {tab.label}
          </button>
        ))}
      </div>

      {mode === "quick" && (
        <div className="space-y-1">
          <div className="flex flex-wrap gap-1">
            {QUICK_PRESETS.map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid={`recurrence-preset-${item.id}`}
                data-active={preset === item.id ? "true" : "false"}
                onClick={() => setPreset(item.id)}
                className="td-surface-tab px-1.5 py-0.5 rounded-md text-[0.625rem]"
              >
                {item.label}
              </button>
            ))}
          </div>
          {preset === "weekly" && (
            <div className="flex flex-wrap gap-1" data-testid="recurrence-weekdays">
              {WEEKDAY_CHOICES.map((choice) => (
                <button
                  key={choice.value}
                  type="button"
                  data-active={weeklyDays.includes(choice.value) ? "true" : "false"}
                  onClick={() => toggleWeekday(choice.value)}
                  className="td-surface-tab w-5 h-5 rounded-md text-[0.625rem]"
                >
                  {choice.label}
                </button>
              ))}
            </div>
          )}
          {preset === "monthly" && (
            <div className="flex items-center gap-1 text-[0.625rem] text-[var(--td-text-muted)]">
              <span>每月</span>
              <input
                type="number"
                min={1}
                max={31}
                value={monthlyDay}
                onChange={(e) => setMonthlyDay(Math.min(31, Math.max(1, Number(e.target.value) || 1)))}
                data-testid="recurrence-monthly-day"
                className="w-12 rounded-md border td-border-soft px-1 py-0.5 text-[0.625rem] td-input-surface text-[var(--td-text-primary)]"
              />
              <span>号</span>
            </div>
          )}
          <input
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            data-testid="recurrence-time-input"
            className="w-[70px] rounded-md border td-border-soft px-1 py-0.5 text-[0.625rem] td-input-surface text-[var(--td-text-primary)]"
          />
        </div>
      )}

      {mode === "everyN" && (
        <div className="flex flex-wrap items-center gap-1 text-[0.625rem] text-[var(--td-text-muted)]">
          <span>每</span>
          <input
            type="number"
            min={1}
            max={365}
            value={everyN}
            onChange={(e) => setEveryN(Math.min(365, Math.max(1, Number(e.target.value) || 1)))}
            data-testid="recurrence-everyn-input"
            className="w-12 rounded-md border td-border-soft px-1 py-0.5 text-[0.625rem] td-input-surface text-[var(--td-text-primary)]"
          />
          <span>天，从</span>
          <input
            type="date"
            value={anchor}
            onChange={(e) => setAnchor(e.target.value)}
            data-testid="recurrence-anchor-input"
            className="w-[108px] rounded-md border td-border-soft px-1 py-0.5 text-[0.625rem] td-input-surface text-[var(--td-text-primary)]"
          />
          <span>起</span>
          <input
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className="w-[70px] rounded-md border td-border-soft px-1 py-0.5 text-[0.625rem] td-input-surface text-[var(--td-text-primary)]"
          />
        </div>
      )}

      {mode === "cron" && (
        <input
          value={expr}
          onChange={(e) => setExpr(e.target.value)}
          data-testid="recurrence-cron-input"
          placeholder="分 时 日 月 周，例如 0 9 * * 1-5"
          className="w-full rounded-lg px-2 py-1 text-[0.6875rem] td-input-surface border td-border-soft text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none focus:border-[var(--td-accent)]"
        />
      )}

      {mode === "nl" && (
        <>
          <input
            data-testid="recurrence-nl-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="例如：每天早上九点 / 每周一三五 18:30"
            className="w-full rounded-lg px-2 py-1 text-[0.6875rem] td-input-surface border td-border-soft text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none focus:border-[var(--td-accent)]"
          />
          <p className="text-[0.625rem] text-amber-600">自然语言可能有歧义，请核对识别结果再保存</p>
        </>
      )}

      {parsed && (
        <ScheduleConfirmBar
          parsed={parsed}
          nextFireAt={nextFireAt}
          confirmed={confirmed}
          onCancel={onCancel}
          onConfirm={() => {
            if (!parsed.ok || confirmed) {
              return;
            }
            setConfirmed(true);
            const nextTitle = title.trim();
            onCommit(
              draftToRecurrence(parsed.draft, parsed.human),
              nextTitle || undefined,
            );
          }}
        />
      )}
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
        className="flex max-w-[88px] items-center gap-0.5 rounded-md border td-border-soft px-1.5 py-0.5 text-[0.5625rem] td-surface-hover text-[var(--td-text-muted)]"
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
              className="w-[104px] rounded-md border td-border-soft px-1 py-0.5 text-[0.625rem] td-input-surface text-[var(--td-text-primary)]"
            />
            <input
              type="time"
              data-testid="reminder-time-input"
              value={time}
              onChange={(e) => {
                setTime(e.target.value);
                commit(date, e.target.value);
              }}
              className="w-[62px] rounded-md border td-border-soft px-1 py-0.5 text-[0.625rem] td-input-surface text-[var(--td-text-primary)]"
            />
          </div>
          <div className="flex items-center justify-between gap-1">
            <button
              type="button"
              onClick={() => {
                onChange(undefined);
                setOpen(false);
              }}
              className="rounded-md px-1.5 py-0.5 text-[0.5625rem] td-surface-hover text-[var(--td-text-muted)]"
            >
              清除
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md px-1.5 py-0.5 text-[0.5625rem] font-medium text-white bg-[var(--td-accent)] hover:brightness-110 active:scale-[0.98] transition"
            >
              完成
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
