// 中文自然语言 → cron / everyN 的纯函数解析器（不引新依赖，只在渲染进程内跑）
import type { Recurrence } from "./reminderTypes";

export type RecurrenceDraft =
  | { mode: "cron"; cron: string; time: string }
  | { mode: "everyN"; n: number; anchor: string; time: string };

export type NlParseResult =
  | { ok: true; draft: RecurrenceDraft; human: string }
  | { ok: false; reason: string; suggestions: string[]; partial?: string };

const WEEKDAY_MAP: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

/** 把「早上九点」「晚上8点半」「21:30」解析成 HH:MM */
export function parseTime(input: string): string | null {
  const colon = /(\d{1,2})[:：](\d{2})/.exec(input);
  if (colon) {
    const hh = Number(colon[1]);
    const mm = Number(colon[2]);
    return hh < 24 && mm < 60
      ? `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`
      : null;
  }
  const chinese =
    /(早上|上午|中午|下午|晚上|凌晨)?\s*(\d{1,2}|[一二三四五六七八九十]{1,3})\s*点\s*(半|[一二三四五六七八九十]{1,3}分)?/.exec(
      input,
    );
  if (!chinese) {
    return null;
  }
  let hour = parseCnNumber(chinese[2]);
  if (hour === null) {
    return null;
  }
  const period = chinese[1] ?? "";
  if ((period === "下午" || period === "晚上") && hour < 12) hour += 12;
  if (period === "凌晨" && hour === 12) hour = 0;
  let minute = 0;
  if (chinese[3] === "半") minute = 30;
  else if (chinese[3]) {
    const parsed = parseCnNumber(chinese[3].replace("分", ""));
    minute = parsed ?? 0;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** 解析阿拉伯数字与「一」到「九十九」的中文数字 */
function parseCnNumber(raw: string): number | null {
  if (/^\d+$/.test(raw)) return Number(raw);
  const digits = "一二三四五六七八九十";
  if (raw === "十") return 10;
  if (raw.length === 1) {
    const idx = digits.indexOf(raw);
    return idx >= 0 && idx < 10 ? idx + 1 : null;
  }
  const parts = raw.split("十");
  if (parts.length === 2) {
    const tens = parts[0] ? digits.indexOf(parts[0]) + 1 : 1;
    const ones = parts[1] ? digits.indexOf(parts[1]) + 1 : 0;
    return tens * 10 + ones;
  }
  return null;
}

/** 解析中文周期表达；只覆盖常见句式，失败给出可执行建议 */
export function parseChineseSchedule(
  input: string,
  today: Date = new Date(),
): NlParseResult {
  const text = input.trim();
  if (!text) {
    return {
      ok: false,
      reason: "还没输入内容",
      suggestions: ["试试「每天 9 点」「每周一三五 18:30」"],
    };
  }
  const time = parseTime(text);
  const everyN = /每\s*(\d+|[一二三四五六七八九十]+)\s*天/.exec(text);
  if (everyN) {
    const n = parseCnNumber(everyN[1]);
    if (!n || n < 1) {
      return { ok: false, reason: "天数没听懂", suggestions: ["例如「每 3 天」"] };
    }
    const anchor = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    return {
      ok: true,
      draft: { mode: "everyN", n, anchor, time: time ?? "09:00" },
      human: `每 ${n} 天 ${time ?? "09:00"}`,
    };
  }
  const monthly = /每月\s*(\d{1,2})\s*[号日]/.exec(text);
  if (monthly) {
    return {
      ok: true,
      draft: {
        mode: "cron",
        cron: `${minuteOf(time)} ${hourOf(time)} ${monthly[1]} * *`,
        time: time ?? "09:00",
      },
      human: `每月 ${monthly[1]} 号 ${time ?? "09:00"}`,
    };
  }
  if (/工作日|每个工作日/.test(text)) {
    return {
      ok: true,
      draft: {
        mode: "cron",
        cron: `${minuteOf(time)} ${hourOf(time)} * * 1-5`,
        time: time ?? "09:00",
      },
      human: `工作日 ${time ?? "09:00"}`,
    };
  }
  const weekly = /每周([一二三四五六日天、,，]+)/.exec(text);
  if (weekly) {
    const days = [...weekly[1]]
      .map((ch) => WEEKDAY_MAP[ch])
      .filter((v): v is number => v !== undefined);
    const unique = [...new Set(days)].sort((a, b) => a - b);
    if (unique.length > 0) {
      return {
        ok: true,
        draft: {
          mode: "cron",
          cron: `${minuteOf(time)} ${hourOf(time)} * * ${unique.join(",")}`,
          time: time ?? "09:00",
        },
        human: `每周${weekly[1]} ${time ?? "09:00"}`,
      };
    }
  }
  if (/每天|每日/.test(text)) {
    return {
      ok: true,
      draft: {
        mode: "cron",
        cron: `${minuteOf(time)} ${hourOf(time)} * * *`,
        time: time ?? "09:00",
      },
      human: `每天 ${time ?? "09:00"}`,
    };
  }
  if (time) {
    return {
      ok: false,
      reason: "听出了时间，但没听出频率",
      suggestions: ["补上「每天」「每周一」「每月 15 号」「每 3 天」"],
      partial: `时间识别为 ${time}`,
    };
  }
  return {
    ok: false,
    reason: "没听懂周期与时间",
    suggestions: ["试试「每天 9 点」「每周一三五 18:30」「每月 15 号 10 点」"],
  };
}

// cron 字段用十进制整数，不能带前导零（09 → 9），否则部分 cron 解析器会拒绝
function hourOf(time: string | null): string {
  return String(Number((time ?? "09:00").slice(0, 2)));
}

function minuteOf(time: string | null): string {
  return String(Number((time ?? "09:00").slice(3, 5)));
}

/** 把解析结果转成持久化结构，供待办卡保存 */
export function draftToRecurrence(
  draft: RecurrenceDraft,
  human: string,
): Recurrence {
  return draft.mode === "cron"
    ? { mode: "cron", cron: draft.cron, time: draft.time, human }
    : {
        mode: "everyN",
        everyN: { n: draft.n, anchor: draft.anchor },
        time: draft.time,
        human,
      };
}
