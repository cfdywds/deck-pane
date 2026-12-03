// 主题引擎 CSS 净化与变量注入单元测试
import { describe, expect, it } from "vitest";
import { applyThemeTokens, sanitizeThemeCss } from "../shared/themeEngine";

describe("themeEngine", () => {
  it("strips dangerous CSS directives while preserving --td-* variables", () => {
    const dirty = `
      @import url("https://evil.example/x.css");
      :root { --td-card-bg: rgba(255,255,255,0.66); background: url(https://evil.example/track.png); width: expression(alert(1)); }
    `;
    const clean = sanitizeThemeCss(dirty);
    expect(clean).not.toContain("@import");
    expect(clean).not.toContain("https://evil.example");
    expect(clean).not.toContain("expression(");
    expect(clean).toContain("--td-card-bg");
  });

  it("applies token map onto documentElement CSS variables and injects sanitized style", () => {
    applyThemeTokens(
      document,
      {
        "--td-card-radius": "14px",
        "non-td-var": "ignored",
      },
      `@import url("https://evil.example/y.css"); :root { --td-accent: #2563eb; }`,
    );
    expect(document.documentElement.style.getPropertyValue("--td-card-radius")).toBe("14px");
    expect(document.documentElement.style.getPropertyValue("non-td-var")).toBe("");
    const styleEl = document.getElementById("td-theme-plugin-css");
    expect(styleEl).not.toBeNull();
    expect(styleEl?.textContent).not.toContain("@import");
    expect(styleEl?.textContent).toContain("--td-accent");
  });
});
