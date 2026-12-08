import { describe, expect, it } from "vitest";
import type { CardInstance } from "../shared/types";
import { switchViewportLayout } from "../shared/responsiveLayout";

const card = (id: string, page: number, xPct: number): CardInstance => ({
  id, kind: "container", title: id, items: [], hidden: false,
  pinnedInDrawer: false, drawerOrder: 0,
  desktopLayout: { page, xPct, yPct: 0.05, canvasY: 32, width: 320, height: 240 },
});

describe("视口布局切换", () => {
  it("缩屏后卡片超出可视范围时优先填补上方空位", () => {
    const first = card("first", 0, 0.3);
    first.desktopLayout.canvasY = 650;
    const result = switchViewportLayout([first], { width: 1200, height: 1000 }, { width: 1000, height: 500 });
    expect(result).not.toBeNull();
    expect(result![0].desktopLayout.canvasY).toBeLessThan(100);
  });
  it("仅在用户要求时重新适配当前页已有档案，其他页面保持原样", () => {
    const first = card("first", 0, 0.3);
    first.desktopLayout.canvasY = 320;
    first.desktopLayoutsByViewport = { "1000x500": { ...first.desktopLayout } };
    const second = card("second", 1, 0.5);
    second.desktopLayout.canvasY = 400;
    second.desktopLayoutsByViewport = { "1000x500": { ...second.desktopLayout } };
    const restored = switchViewportLayout([first, second], { width: 1000, height: 500 }, { width: 1000, height: 500 });
    expect(restored![0].desktopLayout.canvasY).toBe(320);
    const adapted = switchViewportLayout([first, second], { width: 1000, height: 500 }, { width: 1000, height: 500 }, undefined, 0);
    expect(adapted![0].desktopLayout.canvasY).toBeLessThan(100);
    expect(adapted![1].desktopLayout).toEqual(second.desktopLayout);
  });
  it("切换至小屏时保留页码，切回时精确恢复原布局", () => {
    const initial = [card("a", 1, 0.05), card("b", 1, 0.55)];
    const small = switchViewportLayout(initial, { width: 1200, height: 800 }, { width: 400, height: 320 });
    expect(small).not.toBeNull();
    expect(small!.map((c) => c.desktopLayout.page)).toEqual([1, 1]);
    expect(small![1].desktopLayout.canvasY).toBeGreaterThan(240);
    const restored = switchViewportLayout(small!, { width: 400, height: 320 }, { width: 1200, height: 800 });
    expect(restored!.map((c) => c.desktopLayout)).toEqual(initial.map((c) => c.desktopLayout));
  });

  it("横向空间不足时返回失败，不修改原卡片", () => {
    const initial = [card("a", 0, 0.1)];
    expect(switchViewportLayout(initial, { width: 1200, height: 800 }, { width: 200, height: 320 })).toBeNull();
    expect(initial[0].desktopLayout.width).toBe(320);
  });

  it("有空间时保留整理卡的左栏，其他页的卡片不侵入左栏", () => {
    const organizer = { ...card("organizer", 0, 0.02), kind: "plugin" as const, pluginTypeId: "desktop-organizer" };
    const result = switchViewportLayout([organizer, card("a", 1, 0.5)], { width: 1200, height: 800 }, { width: 1000, height: 700 });
    expect(result).not.toBeNull();
    expect(result![1].desktopLayout.xPct * 1000).toBeGreaterThanOrEqual(result![0].desktopLayout.xPct * 1000 + result![0].desktopLayout.width + 14);
  });

  it("切屏时先按原视口迁移旧格式页码", () => {
    const organizer = { ...card("organizer", 0, 0.02), kind: "plugin" as const, pluginTypeId: "desktop-organizer" };
    const old = { ...card("old", 0, 1.2), desktopLayout: { xPct: 1.2, yPct: 0.1, width: 320, height: 240 } };
    const result = switchViewportLayout([organizer, old], { width: 1200, height: 800 }, { width: 1000, height: 700 });
    expect(result?.[1].desktopLayout.page).toBe(1);
  });

  it("迁移旧格式时使用用户保存的左栏宽度", () => {
    const organizer = { ...card("organizer", 0, 0.02), kind: "plugin" as const, pluginTypeId: "desktop-organizer" };
    const old = { ...card("old", 0, 1900 / 1200), desktopLayout: { xPct: 1900 / 1200, yPct: 0.1, width: 320, height: 240 } };
    const result = switchViewportLayout([organizer, old], { width: 1200, height: 800 }, { width: 1000, height: 700 }, 600);
    expect(result?.[1].desktopLayout.page).toBe(2);
  });

  it("新视口有足够空间时尽量保持用户原有相对位置", () => {
    const original = card("a", 0, 0.5);
    original.desktopLayout.canvasY = 320;
    const result = switchViewportLayout([original], { width: 1200, height: 800 }, { width: 1000, height: 800 });
    expect(result).not.toBeNull();
    expect(result![0].desktopLayout.xPct * 1000).toBeGreaterThan(450);
    expect(result![0].desktopLayout.canvasY).toBeGreaterThan(280);
  });
});
