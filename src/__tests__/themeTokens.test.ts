// 主题令牌铁律的机制保障（设计文档 §11.1.1 / §11.4）
//
// 这条测试直接扫源码，而不是靠人记得：
// 1) 只允许引用 THEME_TOKEN_NAMES 里的 --td-* 令牌（引用不存在的令牌 = 切主题露馅）；
// 2) 市场相关组件里不允许出现十六进制颜色、white / black 关键字（含 var() 的兜底值）。
import { describe, expect, it } from "vitest";
import { BUILTIN_FALLBACK_THEMES, THEME_TOKEN_NAMES } from "../shared/themeEngine";

// 用 Vite 的 ?raw 导入源码文本（不依赖 node 类型，也不额外装依赖）
const SOURCES = import.meta.glob(
  "../components/{PluginMarketPanel,PluginIcon,PluginMissingCard,PluginInstalledList}.tsx",
  {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const TOKEN_RE = /var\((--td-[a-z0-9-]+)/g;
const HEX_RE = /#[0-9a-fA-F]{3,8}\b/g;
const COLOR_KEYWORD_RE = /\b(white|black)\b/g;

function read(relative: string): string {
  const key = Object.keys(SOURCES).find((item) => item.endsWith(relative));
  if (!key) throw new Error(`找不到源码：${relative}`);
  return SOURCES[key];
}

/** 市场相关新增界面：必须吃令牌 */
const MARKET_COMPONENTS = [
  "PluginMarketPanel.tsx",
  "PluginIcon.tsx",
  "PluginMissingCard.tsx",
  "PluginInstalledList.tsx",
];

describe("主题令牌铁律", () => {
  it("三套内置主题都提供了新增的语义令牌", () => {
    for (const theme of BUILTIN_FALLBACK_THEMES) {
      for (const token of [
        "--td-text-secondary",
        "--td-warning",
        "--td-on-accent",
      ]) {
        expect(theme.tokens[token], `${theme.id} 缺少 ${token}`).toBeTruthy();
      }
    }
  });

  it("引用到的 --td-* 令牌都在令牌表里", () => {
    for (const file of MARKET_COMPONENTS) {
      const source = read(file);
      const found = new Set(
        Array.from(source.matchAll(TOKEN_RE), (match) => match[1]),
      );
      for (const token of found) {
        expect(THEME_TOKEN_NAMES, `${file} 引用了未定义的 ${token}`).toContain(
          token,
        );
      }
    }
  });

  it("市场组件里没有硬编码颜色与 var() 兜底色", () => {
    for (const file of MARKET_COMPONENTS) {
      const source = read(file);
      expect(
        Array.from(source.matchAll(HEX_RE), (match) => match[0]),
        `${file} 出现了十六进制颜色`,
      ).toEqual([]);
      expect(
        Array.from(source.matchAll(COLOR_KEYWORD_RE), (match) => match[0]),
        `${file} 出现了 white / black`,
      ).toEqual([]);
      // var(--td-x, #fff) 这类兜底也算硬编码：令牌一定被注入，不需要兜底
      expect(
        Array.from(source.matchAll(/var\(--td-[a-z0-9-]+,\s*[^)]+\)/g), (m) => m[0]),
        `${file} 的 var() 带了兜底值`,
      ).toEqual([]);
    }
  });
});

describe("主题基线令牌", () => {
  it("UI 引用的每个 --td-* 令牌都在基线里，主题漏声明也不会出现看不清的字", async () => {
    const { baseTokensFor } = await import("../shared/themeEngine");
    const sources = import.meta.glob("../**/*.{ts,tsx,css}", {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;

    const used = new Set<string>();
    for (const [path, text] of Object.entries(sources)) {
      if (path.includes("__tests__")) continue;
      // 只统计 var(--td-xxx) 的真实引用；--td-x 这类占位符不算
      for (const match of text.matchAll(/var\((--td-[a-z0-9-]+)/g)) {
        // 模板拼接出来的前缀（如 `--td-avatar-${i}`）不是真实令牌
        if (match[1].endsWith("-")) continue;
        used.add(match[1]);
      }
    }

    // 由主题引擎动态计算、不需要主题声明的令牌
    const computedAtRuntime = new Set([
      "--td-alpha",
      "--td-modal-alpha",
      "--td-page-scroll",
      "--td-detail-scale",
      "--td-card-rgb",
      "--td-item-rgb",
      "--td-border-rgb",
      "--td-card-base-alpha",
      "--td-item-base-alpha",
      "--td-border-base-alpha",
    ]);

    for (const scheme of ["light", "dark"] as const) {
      const base = baseTokensFor(scheme);
      const missing = [...used].filter(
        (token) => !computedAtRuntime.has(token) && !(token in base),
      );
      expect({ scheme, missing }).toEqual({ scheme, missing: [] });
    }
  });
});  it("缺令牌的主题也不会掉进继承（applyThemeTokens 会先铺基线）", async () => {
    const { applyThemeTokens } = await import("../shared/themeEngine");
    // 模拟旧版插件主题：只有部分令牌，没有 --td-text-secondary
    applyThemeTokens(
      document,
      {
        "--td-card-bg": "rgba(34, 40, 52, 0.72)",
        "--td-text-primary": "#f1f5f9",
      },
      "",
    );
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--td-text-secondary").trim()).toBe("#cbd5e1");
    expect(style.getPropertyValue("--td-warning").trim()).toBe("#fbbf24");
    expect(style.getPropertyValue("--td-on-accent").trim()).toBe("#0b1220");
    expect(document.documentElement.dataset.tdScheme).toBe("dark");
  });