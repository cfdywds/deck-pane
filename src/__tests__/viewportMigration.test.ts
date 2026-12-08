import { describe, expect, it } from "vitest";
import { migrateLegacyRect } from "../shared/viewportMigration";

describe("旧桌面分页迁移", () => {
  it("将旧全局坐标转换为显式页码和页内坐标", () => {
    expect(migrateLegacyRect({ xPct: 1.2, yPct: 0.1, width: 300, height: 200 }, { width: 1000, height: 700 }, 400)).toEqual({ page: 1, xPct: 0.6, yPct: 0.1, width: 300, height: 200 });
  });

  it("重复迁移时不改变已迁移数据", () => {
    const rect = { page: 2, xPct: 0.7, yPct: 0.2, width: 300, height: 200 };
    expect(migrateLegacyRect(rect, { width: 1000, height: 700 }, 400)).toEqual(rect);
  });

  it("缺少可靠的源视口时拒绝迁移", () => {
    expect(migrateLegacyRect({ xPct: 1.2, yPct: 0.1, width: 300, height: 200 }, { width: 0, height: 700 }, 400)).toBeNull();
  });
});
