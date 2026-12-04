import { afterEach, describe, expect, it } from "vitest";
import { createLayoutSnapshotEntry } from "../shared/layoutHistory";
import type { CardInstance } from "../shared/types";

function card(id: string, xPct: number): CardInstance {
  return {
    id,
    kind: "notes",
    title: id,
    items: [],
    drawerOrder: 0,
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct, yPct: 0.1, width: 320, height: 240 },
  };
}

afterEach(() => {
  window.localStorage.clear();
});

describe("布局快照的分页信息", () => {
  it("按显式页数与卡片实际落页推导 pageCount，并记录左栏占比", () => {
    window.localStorage.setItem("td_desktop_pages", "2");
    window.localStorage.setItem("td_desktop_left_width", "400");

    const entry = createLayoutSnapshotEntry(
      [card("a", 0.25), card("b", 0.1)],
      "manual_drag",
      { width: 1600, height: 900 },
      1_700_000_000_000,
    );

    expect(entry.pageCount).toBe(2);
    expect(entry.paneLeftPct).toBeCloseTo(0.25, 5);
  });

  it("卡片落在更远的页时，pageCount 跟随实际位置增长", () => {
    window.localStorage.setItem("td_desktop_pages", "1");
    window.localStorage.setItem("td_desktop_left_width", "400");

    // 左栏 400px，右栏页宽 1200px：x=1.3*1600=2080 → (2080-400)/1200 = 1.4 → 第 2 页
    const entry = createLayoutSnapshotEntry([card("a", 1.3)], "manual_drag", {
      width: 1600,
      height: 900,
    });

    expect(entry.pageCount).toBe(2);
  });

  it("读不到 localStorage 时退化为单页且不抛错", () => {
    const entry = createLayoutSnapshotEntry([card("a", 0.3)], "manual_drag", {
      width: 1600,
      height: 900,
    });

    expect(entry.pageCount).toBe(1);
    expect(entry.paneLeftPct).toBe(0);
  });
});
