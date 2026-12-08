// 桌面/抽屉双模布局引擎
import type { CardInstance } from "./types";
import type { DesktopRect } from "./types";

const GRID_STEP = 16;
const CARD_GAP = 14;

interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ViewportSize {
  width: number;
  height: number;
}

/** 将比例坐标转换为像素矩形 */
function toPixelRect(rect: DesktopRect, vp: ViewportSize): PixelRect {
  return {
    x: Math.round(rect.xPct * vp.width),
    y: Math.round(rect.canvasY ?? rect.yPct * vp.height),
    w: rect.width,
    h: rect.height,
  };
}

/** 判断两个像素矩形在保留安全间距时是否发生重叠 */
function intersects(a: PixelRect, b: PixelRect, gap: number): boolean {
  return (
    a.x < b.x + b.w + gap &&
    a.x + a.w + gap > b.x &&
    a.y < b.y + b.h + gap &&
    a.y + a.h + gap > b.y
  );
}

/** 判断两个桌面卡片矩形在保留安全间距时是否重叠 */
export function desktopRectsOverlap(
  a: DesktopRect,
  b: DesktopRect,
  vp: ViewportSize,
  gap = CARD_GAP,
): boolean {
  if (a.page !== undefined && b.page !== undefined && a.page !== b.page) return false;
  return intersects(toPixelRect(a, vp), toPixelRect(b, vp), gap);
}

export interface SlotBounds {
  minX?: number;
  maxRight?: number;
  page?: number;
  legacyPageWidth?: number;
  paneLeft?: number;
}

/** 从指定区间右侧向左侧扫描不重叠的桌面空位（按 16px 栅格步进，避免跳过窄栏空隙） */
export function findEmptyDesktopSlot(
  existingCards: CardInstance[],
  desiredSize: { width: number; height: number },
  vp: ViewportSize,
  bounds?: SlotBounds,
): DesktopRect {
  const occupied = existingCards
    .filter((c) => !c.hidden)
    .map((c) => toPixelRect(c.desktopLayout, vp));

  const margin = 24;
  const minX =
    bounds?.minX !== undefined
      ? Math.max(margin, Math.ceil(bounds.minX / GRID_STEP) * GRID_STEP)
      : margin;
  const maxRight =
    bounds?.maxRight !== undefined ? bounds.maxRight : vp.width;
  const maxX = Math.max(minX, maxRight - desiredSize.width - margin);
  const maxY = Math.max(margin, vp.height - desiredSize.height - margin);
  const alignedMaxX = Math.max(minX, Math.floor(maxX / GRID_STEP) * GRID_STEP);

  for (let x = alignedMaxX; x >= minX; x -= GRID_STEP) {
    for (let y = margin; y <= maxY; y += GRID_STEP * 2) {
      const candidate: PixelRect = {
        x,
        y,
        w: desiredSize.width,
        h: desiredSize.height,
      };
      if (!occupied.some((rect) => intersects(candidate, rect, CARD_GAP))) {
        return {
          xPct: Number((x / vp.width).toFixed(4)),
          yPct: Number((y / vp.height).toFixed(4)),
          width: desiredSize.width,
          height: desiredSize.height,
        };
      }
    }
  }

  // 兜底返回扫描区左上角（如当前页右栏起点），不落入左栏固定区
  return {
    xPct: Number((minX / vp.width).toFixed(4)),
    yPct: Number((margin / vp.height).toFixed(4)),
    width: desiredSize.width,
    height: desiredSize.height,
  };
}

/** 删除卡片时保留剩余卡片桌面原位，仅重新压缩抽屉顺序索引 */
export function removeCardWithoutReflow(
  cards: CardInstance[],
  cardId: string,
): CardInstance[] {
  const filtered = cards.filter((c) => c.id !== cardId);
  const byDrawer = [...filtered].sort((a, b) => a.drawerOrder - b.drawerOrder);
  const orderMap = new Map(byDrawer.map((c, idx) => [c.id, idx]));

  return filtered.map((c) => ({
    ...c,
    drawerOrder: orderMap.get(c.id) ?? 0,
  }));
}

/** 仅调整抽屉顺序索引，不改变卡片桌面坐标 */
export function reorderDrawerCards(
  cards: CardInstance[],
  fromId: string,
  toId: string,
): CardInstance[] {
  const sorted = [...cards].sort((a, b) => a.drawerOrder - b.drawerOrder);
  const fromIdx = sorted.findIndex((c) => c.id === fromId);
  const toIdx = sorted.findIndex((c) => c.id === toId);

  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) {
    return cards;
  }

  const [moved] = sorted.splice(fromIdx, 1);
  sorted.splice(toIdx, 0, moved);
  const orderMap = new Map(sorted.map((c, idx) => [c.id, idx]));

  return cards.map((c) => ({
    ...c,
    drawerOrder: orderMap.get(c.id) ?? c.drawerOrder,
  }));
}

/** 将可见桌面卡片依次对齐到不重叠的网格空位，隐藏卡片保持原位 */
export function autoAlignDesktopCards(
  cards: CardInstance[],
  vp: ViewportSize,
): CardInstance[] {
  const placed: CardInstance[] = [];

  for (const card of cards) {
    if (card.hidden) {
      placed.push(card);
      continue;
    }

    const slot = findEmptyDesktopSlot(
      placed,
      {
        width: card.desktopLayout.width,
        height: card.desktopLayout.height,
      },
      vp,
    );

    placed.push({
      ...card,
      desktopLayout: slot,
    });
  }

  return placed;
}
