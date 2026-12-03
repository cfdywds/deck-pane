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
