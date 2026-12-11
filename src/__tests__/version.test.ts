// 版本比较（与 Rust plugins/version.rs 同规则）
import { describe, expect, it } from "vitest";
import { compareVersions, parseVersion, satisfiesVersion } from "../shared/version";

describe("version 工具", () => {
  it("解析常见版本号", () => {
    expect(parseVersion("1.2.3")).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      pre: undefined,
    });
    expect(parseVersion("v1.2")).toEqual({
      major: 1,
      minor: 2,
      patch: 0,
      pre: undefined,
    });
    expect(parseVersion("1.0.0-beta.1")?.pre).toBe("beta.1");
    expect(parseVersion("abc")).toBeNull();
    expect(parseVersion("1.2.3.4")).toBeNull();
  });

  it("预发布小于同号正式版", () => {
    expect(compareVersions("1.0.0-beta.1", "1.0.0")).toBe(-1);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.1", "1.0.0")).toBe(1);
    expect(compareVersions("1.2", "1.2.0")).toBe(0);
    expect(compareVersions("bad", "1.0.0")).toBeNull();
  });

  it("匹配宿主要求表达式", () => {
    expect(satisfiesVersion("1.0.0", ">=1.0.0")).toBe(true);
    expect(satisfiesVersion("0.9.9", ">=1.0.0")).toBe(false);
    expect(satisfiesVersion("1.5.0", ">=1.0.0 <2.0.0")).toBe(true);
    expect(satisfiesVersion("2.0.0", ">=1.0.0 <2.0.0")).toBe(false);
    expect(satisfiesVersion("1.0.0", "")).toBe(true);
    expect(satisfiesVersion("1.0.0", null)).toBe(true);
    expect(satisfiesVersion("1.0.0", "*")).toBe(true);
    // 认不出来的表达式视为不满足，避免放进不兼容插件
    expect(satisfiesVersion("1.0.0", "^1.0.0")).toBe(false);
  });
});
