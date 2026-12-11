// 错误码 → 用户文案映射
import { describe, expect, it } from "vitest";
import {
  MARKET_ERROR_CODES,
  describeMarketErrorCode,
} from "../shared/marketErrors";
import * as rustishCodes from "../shared/marketErrors";

describe("插件市场错误文案", () => {
  it("每个错误码都有标题与建议", () => {
    for (const code of MARKET_ERROR_CODES) {
      const hint = describeMarketErrorCode(code);
      expect(hint.title.length).toBeGreaterThan(0);
      expect(hint.advice.length).toBeGreaterThan(0);
      expect(hint.title).not.toBe("操作失败");
    }
  });

  it("可重试与不可重试的处置不同", () => {
    expect(describeMarketErrorCode("E_NETWORK").canRetry).toBe(true);
    expect(describeMarketErrorCode("E_INTEGRITY").canRetry).toBe(true);
    // 清单不合法换版本才有用，重试没意义
    expect(describeMarketErrorCode("E_MANIFEST").canRetry).toBe(false);
    expect(describeMarketErrorCode("E_FORMAT").canRetry).toBe(false);
  });

  it("未知错误码降级为兜底文案而不是空白", () => {
    const hint = describeMarketErrorCode("E_WHATEVER");
    expect(hint.title).toBe("操作失败");
    expect(hint.advice.length).toBeGreaterThan(0);
    expect(hint.canRetry).toBe(true);
    // 后端说不可重试时，兜底文案也要跟着不可重试
    expect(describeMarketErrorCode("E_WHATEVER", false).canRetry).toBe(false);
    expect(describeMarketErrorCode(undefined).title).toBe("操作失败");
  });

  it("导出的模块不包含未使用的野导出", () => {
    expect(Object.keys(rustishCodes).sort()).toEqual([
      "MARKET_ERROR_CODES",
      "describeMarketErrorCode",
    ]);
  });
});
