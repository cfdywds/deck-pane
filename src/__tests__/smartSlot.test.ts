import { describe, expect, it } from "vitest";
import { findSmartSlot, placeWithVerticalExpansion } from "../shared/smartSlot";

describe("智能桌面补空", () => {
  it("优先使用默认尺寸填入不重叠的空位", () => {
    const result = findSmartSlot({ width: 800, height: 600 }, [{ x: 32, y: 32, width: 300, height: 300 }], { width: 320, height: 240 });
    expect(result).not.toBeNull();
    expect(result?.width).toBe(320);
    expect(result?.height).toBe(240);
    expect(result!.x).toBeGreaterThanOrEqual(346);
  });

  it("默认尺寸放不下时，在下限范围内缩小以利用空位", () => {
    const result = findSmartSlot({ width: 320, height: 288 }, [], { width: 320, height: 320 });
    expect(result).not.toBeNull();
    expect(result!.width).toBeGreaterThanOrEqual(224);
    expect(result!.height).toBeGreaterThanOrEqual(224);
    expect(result!.width).toBeLessThan(320);
  });

  it("画布不足最低尺寸时返回空，不伪造重叠位置", () => {
    expect(findSmartSlot({ width: 200, height: 300 }, [], { width: 320, height: 240 })).toBeNull();
  });

  it("在不规则空档中补空并与每张卡片保持安全距离", () => {
    const occupied = [
      { x: 32, y: 32, width: 320, height: 256 },
      { x: 368, y: 32, width: 320, height: 128 },
      { x: 32, y: 304, width: 192, height: 240 },
    ];
    const slot = findSmartSlot({ width: 720, height: 576 }, occupied, { width: 256, height: 240 });
    expect(slot).not.toBeNull();
    for (const card of occupied) {
      const separated = slot!.x >= card.x + card.width + 14 || card.x >= slot!.x + slot!.width + 14 || slot!.y >= card.y + card.height + 14 || card.y >= slot!.y + slot!.height + 14;
      expect(separated).toBe(true);
    }
  });

  it("整页无可用空位时扩展画布而不是重叠", () => {
    const occupied = [{ x: 32, y: 32, width: 320, height: 240 }];
    const result = placeWithVerticalExpansion({ width: 384, height: 304 }, occupied, { width: 320, height: 240 });
    expect(result).not.toBeNull();
    expect(result!.slot.y).toBeGreaterThanOrEqual(286);
    expect(result!.canvasHeight).toBeGreaterThan(304);
  });

  it("可用宽度不足时不会通过延伸高度假装放得下", () => {
    expect(placeWithVerticalExpansion({ width: 200, height: 300 }, [], { width: 320, height: 240 })).toBeNull();
  });

  it("无效的几何数据不会生成位置", () => {
    expect(findSmartSlot({ width: 800, height: 600 }, [], { width: NaN, height: 240 })).toBeNull();
    expect(findSmartSlot({ width: 800, height: 600 }, [{ x: NaN, y: 10, width: 200, height: 200 }], { width: 320, height: 240 })).toBeNull();
  });
});
