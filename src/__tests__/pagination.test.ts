// 视口翻页几何纯函数测试：页数计算、整页偏移、骑缝吸附与抽屉分页切片
import { describe, expect, it } from "vitest";
import { pageLayout, paginateItems, splitterSnap } from "../shared/pagination";

describe("pageLayout", () => {
  it("按内容总宽计算页数，至少一页", () => {
    const layout = pageLayout({
      paneLeftPx: 800,
      paneRightPx: 1920,
      pageWidthPx: 1120,
      contentRightPx: 900,
    });
    expect(layout.pageCount).toBe(1);
    const wide = pageLayout({
      paneLeftPx: 800,
      paneRightPx: 1920,
      pageWidthPx: 1120,
      contentRightPx: 3200,
    });
    expect(wide.pageCount).toBe(3);
  });

  it("偏移按页宽整页平移", () => {
    const layout = pageLayout({
      paneLeftPx: 800,
      paneRightPx: 1920,
      pageWidthPx: 1120,
      contentRightPx: 3200,
    });
    expect(layout.offsetFor(0)).toBe(0);
    expect(layout.offsetFor(1)).toBe(-1120);
    expect(layout.offsetFor(5)).toBe(-(layout.pageCount - 1) * 1120);
  });

  it("页宽缺省时回退左右视口宽度，内容右边界不足左栏时仍有一页", () => {
    const layout = pageLayout({
      paneLeftPx: 600,
      paneRightPx: 1600,
      pageWidthPx: 0,
      contentRightPx: 400,
    });
    expect(layout.pageCount).toBe(1);
    expect(layout.offsetFor(-3)).toBe(0);
  });
});

describe("splitterSnap", () => {
  it("落在页缝 ±24px 内时向原所在侧推开，超出容差不动", () => {
    // 页缝在 1120：右侧 10px 内向右推开，左侧 10px 内向左推开
    expect(splitterSnap(1120 + 10, 1120)).toBe(1120 + 25);
    expect(splitterSnap(1120 - 10, 1120)).toBe(1120 - 25);
    expect(splitterSnap(1120 + 40, 1120)).toBe(1120 + 40);
  });

  it("推离后的中心点与页缝距离大于容差，不会半张卡骑缝", () => {
    for (const offset of [-24, -10, -1, 0, 1, 10, 24]) {
      const snapped = splitterSnap(1120 + offset, 1120);
      expect(Math.abs(snapped - 1120)).toBeGreaterThan(24);
    }
  });

  it("页宽非正时原样返回", () => {
    expect(splitterSnap(123, 0)).toBe(123);
  });
});

describe("paginateItems", () => {
  it("按页容量切片并夹取越界页码", () => {
    const items = ["a", "b", "c", "d", "e"];
    expect(paginateItems(items, 0, 2)).toEqual({
      pageCount: 3,
      page: 0,
      items: ["a", "b"],
    });
    expect(paginateItems(items, 9, 2)).toEqual({
      pageCount: 3,
      page: 2,
      items: ["e"],
    });
    expect(paginateItems([], 3, 4)).toEqual({
      pageCount: 1,
      page: 0,
      items: [],
    });
  });
});
