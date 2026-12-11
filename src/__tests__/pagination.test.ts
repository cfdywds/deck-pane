// 视口翻页几何纯函数测试：页数计算、整页偏移、骑缝吸附与抽屉分页切片
import { describe, expect, it } from "vitest";
import {
  arrangeCompactPagedLayout,
  findCrossPageSlot,
  pageLayout,
  paginateItems,
  shiftCardsAfterPageRemoval,
  splitterSnap,
} from "../shared/pagination";
import type { CardInstance } from "../shared/types";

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

describe("findCrossPageSlot", () => {
  it("当前页已满时自动流转到下一页一屏安全区内", () => {
    const res = findCrossPageSlot({
      preferredPage: 0,
      pageWidth: 600,
      pageHeight: 680,
      getOccupied: (p) =>
        p === 0 ? [{ x: 16, y: 16, width: 540, height: 620 }] : [],
      desired: { width: 320, height: 240 },
    });
    expect(res).not.toBeNull();
    expect(res!.page).toBe(1);
    expect(res!.slot.y + res!.slot.height).toBeLessThanOrEqual(680);
  });

  it("所有页都放不下时返回 null", () => {
    const res = findCrossPageSlot({
      preferredPage: 0,
      pageWidth: 600,
      pageHeight: 680,
      getOccupied: () => [{ x: 16, y: 16, width: 540, height: 620 }],
      desired: { width: 320, height: 240 },
      maxPages: 4,
    });
    expect(res).toBeNull();
  });
});

describe("shiftCardsAfterPageRemoval", () => {
  const mkCard = (id: string, page: number, xPct = 0.5): CardInstance => ({
    id,
    kind: "container",
    title: id,
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    drawerOrder: 0,
    desktopLayout: { page, xPct, yPct: 0.1, width: 300, height: 220 },
  });

  it("删除中间空白页后自动将后续页卡片页码前移 1 位", () => {
    const cards = [mkCard("c0", 0), mkCard("c2", 2)];
    const shifted = shiftCardsAfterPageRemoval(
      cards,
      1,
      1200,
      400,
      800,
      new Set(),
    );
    expect(shifted).not.toBeNull();
    expect(shifted!.find((c) => c.id === "c0")!.desktopLayout.page).toBe(0);
    expect(shifted!.find((c) => c.id === "c2")!.desktopLayout.page).toBe(1);
  });

  it("删除末尾空白页无需移动卡片时返回 null", () => {
    const cards = [mkCard("c0", 0)];
    expect(
      shiftCardsAfterPageRemoval(cards, 1, 1200, 400, 800, new Set()),
    ).toBeNull();
  });

  it("传入 viewportHeight 时同步刷新当前视口档案 desktopLayoutsByViewport", () => {
    const cards = [mkCard("c0", 0), mkCard("c2", 2)];
    const shifted = shiftCardsAfterPageRemoval(
      cards,
      1,
      1200,
      400,
      800,
      new Set(),
      800,
    );
    expect(shifted).not.toBeNull();
    const moved = shifted!.find((c) => c.id === "c2")!;
    expect(moved.desktopLayout.page).toBe(1);
    expect(moved.desktopLayoutsByViewport?.["1200x800"]?.page).toBe(1);
  });
});

describe("arrangeCompactPagedLayout", () => {
  const mk = (
    id: string,
    layout: Partial<CardInstance["desktopLayout"]>,
    extra?: Partial<CardInstance>,
  ): CardInstance => ({
    id,
    kind: "container",
    title: id,
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    drawerOrder: 0,
    desktopLayout: {
      xPct: 0.5,
      yPct: 0.1,
      width: 320,
      height: 240,
      ...layout,
    },
    ...extra,
  });

  it("归位左侧整理卡并严格保留自定义宽高，右栏卡片零重叠紧凑排布且写入视口档案", () => {
    const organizer = mk(
      "org",
      { page: 0, xPct: 0.3, yPct: 0.2, width: 620, height: 700 },
      { kind: "plugin", pluginTypeId: "desktop-organizer" },
    );
    const cards = [
      organizer,
      mk("a", { page: 0, xPct: 0.5, yPct: 0.1, width: 480, height: 320 }),
      mk("b", { page: 0, xPct: 0.6, yPct: 0.2, width: 260, height: 280 }),
      mk("c", { page: 0, xPct: 0.7, yPct: 0.3, width: 400, height: 220 }),
      mk("d", { page: 0, xPct: 0.8, yPct: 0.4, width: 300, height: 260 }),
    ];
    const res = arrangeCompactPagedLayout(cards, { width: 1920, height: 1080 });
    expect(res).not.toBeNull();
    expect(res!.pageCount).toBe(1);

    const nextOrg = res!.cards.find((c) => c.id === "org")!;
    expect(nextOrg.desktopLayout.xPct).toBeLessThan(0.02);
    expect(nextOrg.desktopLayout.canvasY).toBe(20);
    // 严格保留用户自定义的左侧整理卡宽高
    expect(nextOrg.desktopLayout.width).toBe(620);
    expect(nextOrg.desktopLayout.height).toBe(700);

    // 严格保留每张右栏卡片的自定义宽高、零重叠、底部留出底栏安全区、同步写入视口档案
    const rightCards = res!.cards.filter((c) => c.id !== "org");
    expect(rightCards.find((c) => c.id === "a")!.desktopLayout.width).toBe(480);
    expect(rightCards.find((c) => c.id === "b")!.desktopLayout.width).toBe(260);
    expect(rightCards.find((c) => c.id === "c")!.desktopLayout.width).toBe(400);
    expect(rightCards.find((c) => c.id === "d")!.desktopLayout.width).toBe(300);
    for (const card of rightCards) {
      expect(card.desktopLayout.page).toBe(0);
      expect(card.desktopLayout.xPct * 1920).toBeGreaterThan(
        nextOrg.desktopLayout.xPct * 1920 + nextOrg.desktopLayout.width,
      );
      expect(
        (card.desktopLayout.canvasY ?? 0) + card.desktopLayout.height,
      ).toBeLessThanOrEqual(1080 - 56);
      expect(card.desktopLayoutsByViewport?.["1920x1080"]).toEqual(
        card.desktopLayout,
      );
    }
    // 两两严格不重叠
    for (let i = 0; i < rightCards.length; i += 1) {
      for (let j = i + 1; j < rightCards.length; j += 1) {
        const a = rightCards[i].desktopLayout;
        const b = rightCards[j].desktopLayout;
        const ax = a.xPct * 1920;
        const ay = a.canvasY ?? 0;
        const bx = b.xPct * 1920;
        const by = b.canvasY ?? 0;
        const separated =
          ax + a.width + 12 <= bx ||
          bx + b.width + 12 <= ax ||
          ay + a.height + 12 <= by ||
          by + b.height + 12 <= ay;
        expect(separated).toBe(true);
      }
    }
  });

  it("二维紧凑填洞：高卡旁矮卡下方空位会被下一张卡自动填补，并收紧中间空页", () => {
    const cards = [
      // 高卡在左，矮卡在右，第 3 张应自动塞进矮卡下方空洞（y = 20 + 200 + 14 = 234）而非另起一行
      mk("tall", { page: 0, xPct: 0.02, yPct: 0.02, width: 320, height: 420 }),
      mk("short", { page: 0, xPct: 0.4, yPct: 0.02, width: 320, height: 200 }),
      mk("fill", { page: 0, xPct: 0.7, yPct: 0.02, width: 320, height: 200 }),
      // 孤立在第 2 页的卡片（第 1 页为空）应被收紧到第 1 页
      mk("far", { page: 2, xPct: 0.1, yPct: 0.1, width: 320, height: 220 }),
    ];
    const res = arrangeCompactPagedLayout(cards, { width: 900, height: 800 });
    expect(res).not.toBeNull();
    expect(res!.pageCount).toBe(2);
    const fill = res!.cards.find((c) => c.id === "fill")!.desktopLayout;
    expect(fill.page).toBe(0);
    expect(fill.canvasY).toBe(20 + 200 + 14);
    expect(res!.cards.find((c) => c.id === "far")!.desktopLayout.page).toBe(1);
  });

  it("保留多页卡片既有分组，且单页超载时自动溢出到下一页不重叠", () => {
    const cards = Array.from({ length: 7 }, (_, i) =>
      mk(`c${i}`, { page: 0, xPct: 0.1, yPct: 0.1, width: 300, height: 200 }),
    );
    // 1024x500 无整理卡时可用宽 984、可用高 424：每页最多 3 列 x 2 行 = 6 张，第 7 张自动流转到第 2 页
    const res = arrangeCompactPagedLayout(cards, { width: 1024, height: 500 });
    expect(res).not.toBeNull();
    expect(res!.pageCount).toBe(2);
    expect(res!.cards.filter((c) => c.desktopLayout.page === 1)).toHaveLength(1);
  });

  it("卡片总数超过 4 页最大容量时返回 null，避免挤出无滚动条视口", () => {
    const cards = Array.from({ length: 25 }, (_, i) =>
      mk(`c${i}`, { page: 0, xPct: 0.1, yPct: 0.1, width: 300, height: 200 }),
    );
    expect(arrangeCompactPagedLayout(cards, { width: 1024, height: 500 })).toBeNull();
  });
});
