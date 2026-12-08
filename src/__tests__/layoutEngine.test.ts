// 桌面/抽屉双模布局引擎单元测试
import { describe } from "vitest";
import { expect } from "vitest";
import { it } from "vitest";
import { autoAlignDesktopCards } from "../shared/layoutEngine";
import { desktopRectsOverlap } from "../shared/layoutEngine";
import { findEmptyDesktopSlot } from "../shared/layoutEngine";
import { removeCardWithoutReflow } from "../shared/layoutEngine";
import { reorderDrawerCards } from "../shared/layoutEngine";
import type { CardInstance } from "../shared/types";

/** 构造测试用卡片实例 */
const makeCard = (
  id: string,
  xPct: number,
  yPct: number,
  drawerOrder: number,
  hidden = false,
): CardInstance => ({
  id,
  kind: "container",
  title: id,
  items: [],
  hidden,
  pinnedInDrawer: false,
  desktopLayout: {
    xPct,
    yPct,
    width: 280,
    height: 220,
  },
  drawerOrder,
});

describe("layoutEngine", () => {
  it("不同显式页上的矩形不视为碰撞", () => {
    const a = { xPct: 0.2, yPct: 0.1, page: 0, canvasY: 200, width: 280, height: 220 };
    const b = { ...a, page: 1 };
    expect(desktopRectsOverlap(a, b, { width: 1000, height: 700 })).toBe(false);
  });
  it("finds a non-overlapping desktop slot for a newly added card", () => {
    const vp = { width: 1920, height: 1040 };
    const existing = [makeCard("c1", 0.82, 0.04, 0)];
    const slot = findEmptyDesktopSlot(existing, { width: 280, height: 220 }, vp);

    const c1Left = 0.82 * vp.width;
    const c1Top = 0.04 * vp.height;
    const slotLeft = slot.xPct * vp.width;
    const slotTop = slot.yPct * vp.height;
    const overlaps =
      slotLeft < c1Left + 280 &&
      slotLeft + 280 > c1Left &&
      slotTop < c1Top + 220 &&
      slotTop + 220 > c1Top;

    expect(overlaps).toBe(false);
  });

  it("keeps remaining desktop coordinates untouched when deleting a card, while compacting drawer order", () => {
    const c1 = makeCard("c1", 0.8, 0.05, 0);
    const c2 = makeCard("c2", 0.8, 0.35, 1);
    const remaining = removeCardWithoutReflow([c1, c2], "c1");

    expect(remaining).toHaveLength(1);
    expect(remaining[0].desktopLayout).toEqual(c2.desktopLayout);
    expect(remaining[0].drawerOrder).toBe(0);
  });

  it("reorders drawer sequence without mutating desktop coordinates", () => {
    const c1 = makeCard("c1", 0.7, 0.1, 0);
    const c2 = makeCard("c2", 0.7, 0.4, 1);
    const next = reorderDrawerCards([c1, c2], "c2", "c1");

    expect(next.find((c) => c.id === "c2")?.drawerOrder).toBe(0);
    expect(next.find((c) => c.id === "c2")?.desktopLayout).toEqual(c2.desktopLayout);
  });

  it("aligns 3 overlapping desktop cards into non-overlapping slots while preserving hidden card positions", () => {
    const vp = { width: 1920, height: 1040 };
    const c1 = makeCard("c1", 0.5, 0.2, 0, false);
    const c2 = makeCard("c2", 0.51, 0.21, 1, false);
    const c3 = makeCard("c3", 0.52, 0.22, 2, false);
    const hiddenCard = makeCard("c4-hidden", 0.12, 0.34, 3, true);

    const aligned = autoAlignDesktopCards([c1, c2, c3, hiddenCard], vp);
    const visibleAligned = aligned.filter((c) => !c.hidden);

    expect(aligned).toHaveLength(4);
    expect(visibleAligned).toHaveLength(3);

    // 验证 3 张可见卡片两两之间均不重叠
    for (let i = 0; i < visibleAligned.length; i += 1) {
      for (let j = i + 1; j < visibleAligned.length; j += 1) {
        const a = visibleAligned[i].desktopLayout;
        const b = visibleAligned[j].desktopLayout;
        const aLeft = Math.round(a.xPct * vp.width);
        const aTop = Math.round(a.yPct * vp.height);
        const bLeft = Math.round(b.xPct * vp.width);
        const bTop = Math.round(b.yPct * vp.height);
        const overlaps =
          aLeft < bLeft + b.width &&
          aLeft + a.width > bLeft &&
          aTop < bTop + b.height &&
          aTop + a.height > bTop;

        expect(overlaps).toBe(false);
      }
    }

    // 验证隐藏卡片保持原始桌面坐标不变
    const alignedHidden = aligned.find((c) => c.id === "c4-hidden");
    expect(alignedHidden?.desktopLayout).toEqual(hiddenCard.desktopLayout);
  });

  it("finds gaps below staggered right columns with 16px grid step", () => {
    const vp = { width: 1920, height: 1080 };
    const leftCard: CardInstance = {
      ...makeCard("left", 0.01, 0.02, 0),
      desktopLayout: { xPct: 0.0104, yPct: 0.0185, width: 880, height: 1008 },
    };
    const rightCol1: CardInstance = {
      ...makeCard("col1", 0.476, 0.0185, 1),
      desktopLayout: { xPct: 0.476, yPct: 0.0185, width: 480, height: 700 },
    };
    const rightCol2: CardInstance = {
      ...makeCard("col2", 0.7333, 0.0185, 2),
      desktopLayout: { xPct: 0.7333, yPct: 0.0185, width: 480, height: 640 },
    };

    const slot = findEmptyDesktopSlot(
      [leftCard, rightCol1, rightCol2],
      { width: 384, height: 320 },
      vp,
    );

    const slotX = Math.round(slot.xPct * vp.width);
    const slotY = Math.round(slot.yPct * vp.height);
    expect(slotX).toBeGreaterThanOrEqual(914);
    expect(slotY).toBeGreaterThan(640);
  });

  it("respects SlotBounds on page 2 without falling back into fixed left pane", () => {
    const vp = { width: 1920, height: 1080 };
    const organizer = makeCard("org", 0.02, 0.02, 0);
    // 第 2 页（右栏起点 960，页宽 960 -> 全局 x=[1920, 2880]）放一张已有卡片
    const page2Existing: CardInstance = {
      ...makeCard("sys", 1.0, 0.02, 1),
      desktopLayout: { xPct: 1.0, yPct: 0.02, width: 320, height: 240 },
    };

    const slot = findEmptyDesktopSlot(
      [organizer, page2Existing],
      { width: 320, height: 240 },
      vp,
      { minX: 1936, maxRight: 2880 },
    );
    const slotX = Math.round(slot.xPct * vp.width);
    expect(slotX).toBeGreaterThanOrEqual(1936);
    expect(slotX + 320).toBeLessThanOrEqual(2880);
    expect(desktopRectsOverlap(slot, page2Existing.desktopLayout, vp)).toBe(false);
  });
});
