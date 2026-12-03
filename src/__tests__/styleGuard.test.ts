// 样式守卫：卡片组件不得再使用硬编码表面色，必须走 --td-* 令牌工具类
import { describe, expect, it } from "vitest";

/** 组件源码以 ?raw 方式静态收集（Vite 转换，无需 Node 文件系统） */
const COMPONENT_SOURCES = import.meta.glob("../components/*.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const WINDOW_SOURCES = import.meta.glob("../windows/DesktopApp.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const DRAWER_SOURCES = import.meta.glob("../windows/DrawerApp.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** 禁止的硬编码表面/模糊写法（设置窗是独立浅色页面，不在此守卫内） */
const BANNED: Array<{ pattern: RegExp; hint: string }> = [
  { pattern: /\bbg-white\/\d+/, hint: "改用 td-input-surface / td-surface-item" },
  { pattern: /\bbg-black\/\d+/, hint: "改用 td-surface-hover / td-backdrop" },
  { pattern: /\bborder-white\/\d+/, hint: "改用 td-border-soft" },
  { pattern: /\bborder-black\/\d+/, hint: "改用 td-border-soft" },
  {
    pattern: /bg-\[var\(--td-(card|item)-bg\)\]/,
    hint: "改用 td-surface / td-surface-item（透明度才会跟随全局系数）",
  },
  {
    pattern: /border-\[var\(--td-card-border\)\]/,
    hint: "改用 td-border-soft",
  },
  {
    pattern: /\bbackdrop-blur-(xl|2xl)\b/,
    hint: "低内存红线：禁用大半径背景模糊",
  },
];

function collectSources(): Record<string, string> {
  return { ...COMPONENT_SOURCES, ...WINDOW_SOURCES, ...DRAWER_SOURCES };
}

describe("卡片样式守卫", () => {
  it("组件不再出现硬编码表面色与重度模糊", () => {
    const sources = collectSources();
    expect(Object.keys(sources).length).toBeGreaterThan(5);

    const violations: string[] = [];
    for (const [file, source] of Object.entries(sources)) {
      source.split(/\r?\n/).forEach((line, index) => {
        for (const rule of BANNED) {
          if (rule.pattern.test(line)) {
            violations.push(
              `${file}:${index + 1} ${rule.hint} → ${line.trim().slice(0, 80)}`,
            );
          }
        }
      });
    }
    expect(violations).toEqual([]);
  });
});
