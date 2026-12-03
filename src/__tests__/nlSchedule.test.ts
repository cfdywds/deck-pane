// 中文自然语言周期解析的纯函数测试
import { describe, expect, it } from "vitest";
import { parseChineseSchedule } from "../shared/nlSchedule";

const today = new Date(2026, 11, 3);

function cronOf(input: string): string | null {
  const result = parseChineseSchedule(input, today);
  return result.ok && result.draft.mode === "cron" ? result.draft.cron : null;
}

describe("parseChineseSchedule", () => {
  it("每天 + 时刻", () => {
    expect(cronOf("每天早上九点")).toBe("0 9 * * *");
    expect(cronOf("每天 21:30")).toBe("30 21 * * *");
    expect(cronOf("每日晚上8点半")).toBe("30 20 * * *");
  });

  it("每周几（可多选）", () => {
    expect(cronOf("每周一三五下午三点")).toBe("0 15 * * 1,3,5");
    expect(cronOf("每周日上午十点")).toBe("0 10 * * 0");
  });

  it("工作日与每月几号", () => {
    expect(cronOf("工作日早上九点")).toBe("0 9 * * 1-5");
    expect(cronOf("每月15号上午十点")).toBe("0 10 15 * *");
  });

  it("每 N 天输出 everyN", () => {
    const result = parseChineseSchedule("每3天晚上八点", today);
    expect(result.ok).toBe(true);
    if (result.ok && result.draft.mode === "everyN") {
      expect(result.draft.n).toBe(3);
      expect(result.draft.time).toBe("20:00");
    } else {
      throw new Error("应解析为 everyN");
    }
  });

  it("失败时给出原因与建议", () => {
    const result = parseChineseSchedule("随便吧", today);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason.length).toBeGreaterThan(0);
      expect(result.suggestions.length).toBeGreaterThan(0);
    }
  });

  it("只有时间没有频率时给出 partial", () => {
    const result = parseChineseSchedule("九点", today);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.partial).toContain("09:00");
    }
  });
});
