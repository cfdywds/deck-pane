// 主题引擎：颜色拆分、表面令牌归一、全局透明度与对比度兜底
import { describe, expect, it } from "vitest";
import {
  ALPHA_CONTRAST_THRESHOLD,
  BUILTIN_FALLBACK_THEMES,
  applyThemeTokens,
  clampCardOpacity,
  normalizeSurfaceTokens,
  resolveThemeDefaultOpacity,
  splitColorToken,
} from "../shared/themeEngine";

describe("splitColorToken", () => {
  it("拆解 rgba 与 rgb 空格语法", () => {
    expect(splitColorToken("rgba(34, 40, 52, 0.72)")).toEqual({
      rgb: "34 40 52",
      alpha: "0.72",
    });
    expect(splitColorToken("rgb(255 255 255 / 0.56)")).toEqual({
      rgb: "255 255 255",
      alpha: "0.56",
    });
    expect(splitColorToken("rgb(10, 20, 30)")).toEqual({
      rgb: "10 20 30",
      alpha: "1",
    });
  });

  it("拆解 hex（含 3 位与 8 位）", () => {
    expect(splitColorToken("#fff")).toEqual({ rgb: "255 255 255", alpha: "1" });
    expect(splitColorToken("#0f172a")).toEqual({
      rgb: "15 23 42",
      alpha: "1",
    });
    const withAlpha = splitColorToken("#0f172a80");
    expect(withAlpha.rgb).toBe("15 23 42");
    expect(Number(withAlpha.alpha)).toBeCloseTo(0.502, 2);
  });

  it("无法识别时回退不透明白色，保证卡片可见", () => {
    expect(splitColorToken("")).toEqual({ rgb: "255 255 255", alpha: "1" });
    expect(splitColorToken("currentColor")).toEqual({
      rgb: "255 255 255",
      alpha: "1",
    });
  });
});

describe("normalizeSurfaceTokens", () => {
  it("从旧式 rgba 令牌补出 rgb 与 base-alpha，并保留原令牌", () => {
    const normalized = normalizeSurfaceTokens({
      "--td-card-bg": "rgba(255, 255, 255, 0.66)",
      "--td-item-bg": "rgba(255, 255, 255, 0.56)",
      "--td-card-border": "rgba(255, 255, 255, 0.78)",
    });
    expect(normalized["--td-card-rgb"]).toBe("255 255 255");
    expect(normalized["--td-card-base-alpha"]).toBe("0.66");
    expect(normalized["--td-item-base-alpha"]).toBe("0.56");
    expect(normalized["--td-border-base-alpha"]).toBe("0.78");
    expect(normalized["--td-card-bg"]).toBe("rgba(255, 255, 255, 0.66)");
  });

  it("新式主题显式提供 rgb 与 alpha 时不被覆盖", () => {
    const normalized = normalizeSurfaceTokens({
      "--td-card-bg": "rgba(0, 0, 0, 0.9)",
      "--td-card-rgb": "10 10 10",
      "--td-card-base-alpha": "0.5",
    });
    expect(normalized["--td-card-rgb"]).toBe("10 10 10");
    expect(normalized["--td-card-base-alpha"]).toBe("0.5");
  });
});

describe("clampCardOpacity", () => {
  it("夹到 0.30 ~ 1，非法值回退 0.66", () => {
    expect(clampCardOpacity(0.1)).toBe(0.3);
    expect(clampCardOpacity(2)).toBe(1);
    expect(clampCardOpacity(0.6)).toBe(0.6);
    expect(clampCardOpacity(undefined)).toBe(0.66);
    expect(clampCardOpacity("abc")).toBe(0.66);
  });
});

describe("resolveThemeDefaultOpacity", () => {
  it("提取内置三套主题各自对应的默认透明度", () => {
    const byId = new Map(BUILTIN_FALLBACK_THEMES.map((t) => [t.id, t]));
    expect(resolveThemeDefaultOpacity(byId.get("light-frosted")!)).toBe(0.66);
    expect(resolveThemeDefaultOpacity(byId.get("adaptive-clear")!)).toBe(0.34);
    expect(resolveThemeDefaultOpacity(byId.get("soft-mica")!)).toBe(0.72);
  });

  it("内置三套主题均完整提供头像令牌与语义色令牌", () => {
    const required = [
      "--td-avatar-1",
      "--td-avatar-2",
      "--td-avatar-3",
      "--td-avatar-4",
      "--td-avatar-5",
      "--td-avatar-6",
      "--td-danger",
      "--td-success",
    ];
    for (const theme of BUILTIN_FALLBACK_THEMES) {
      for (const token of required) {
        expect(theme.tokens[token], `${theme.id} 缺少 ${token}`).toBeTruthy();
      }
    }
  });
});

describe("applyThemeTokens", () => {
  it("写入 rgb/alpha 与实效 --td-card-bg（100% 即实心 1）", () => {
    applyThemeTokens(
      document,
      { "--td-card-bg": "rgba(34, 40, 52, 0.72)" },
      "",
      { alpha: 0.8 },
    );
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--td-card-rgb")).toBe("34 40 52");
    expect(style.getPropertyValue("--td-card-base-alpha")).toBe("0.72");
    expect(style.getPropertyValue("--td-alpha")).toBe("0.8");
    expect(style.getPropertyValue("--td-card-bg")).toBe("rgb(34 40 52 / 0.8)");
    expect(document.documentElement.dataset.tdAlphaContrast).toBe("0");

    // 100% 应产生真正实心的 alpha=1 背景
    applyThemeTokens(
      document,
      { "--td-card-bg": "rgba(255, 255, 255, 0.66)" },
      "",
      { alpha: 1 },
    );
    expect(style.getPropertyValue("--td-card-bg")).toBe("rgb(255 255 255 / 1)");
  });

  it("低于对比度阈值时标记 data-td-alpha-contrast", () => {
    applyThemeTokens(document, {}, "", {
      alpha: ALPHA_CONTRAST_THRESHOLD - 0.1,
    });
    expect(document.documentElement.dataset.tdAlphaContrast).toBe("1");
  });
});
