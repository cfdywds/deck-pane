import type { CardInstance, DesktopRect } from "./types";
import { findSmartSlot, placeWithVerticalExpansion } from "./smartSlot";
import type { SmartRect } from "./smartSlot";
import { migrateLegacyRect } from "./viewportMigration";

/** 切换视口时保留各自的几何档案；无法安全放置时不产生部分结果。 */
export function switchViewportLayout(
  cards: CardInstance[],
  source: { width: number; height: number },
  target: { width: number; height: number },
  sourcePaneOverride?: number,
  reflowPage?: number,
): CardInstance[] | null {
  if ([source.width, source.height, target.width, target.height].some((n) => !Number.isFinite(n) || n <= 0)) return null;
  const sourceKey = `${Math.round(source.width)}x${Math.round(source.height)}`;
  const targetKey = `${Math.round(target.width)}x${Math.round(target.height)}`;
  const pages = new Map<number, SmartRect[]>();
  const canvasHeights = new Map<number, number>();
  const sourceOrganizer = cards.find((card) => !card.hidden && card.pluginTypeId === "desktop-organizer");
  const sourcePane = sourceOrganizer ? (sourcePaneOverride && sourcePaneOverride > 0 && sourcePaneOverride < source.width ? sourcePaneOverride : sourceOrganizer.desktopLayout.xPct * source.width + sourceOrganizer.desktopLayout.width) : 0;
  const converted = cards.map((card) => card.pluginTypeId === "desktop-organizer"
    ? { ...card.desktopLayout, page: card.desktopLayout.page ?? 0 }
    : migrateLegacyRect(card.desktopLayout, source, sourcePane));
  if (converted.some((rect) => rect === null)) return null;
  const next: Array<CardInstance & { desktopLayoutsByViewport: Record<string, DesktopRect> }> = cards.map((card, index) => ({
    ...card,
    desktopLayout: { ...converted[index]! },
    desktopLayoutsByViewport: {
      ...card.desktopLayoutsByViewport,
      [sourceKey]: { ...converted[index]! },
    },
  }));
  const organizer = next.find((card) => !card.hidden && card.pluginTypeId === "desktop-organizer");
  const organizerSaved = organizer?.desktopLayoutsByViewport[targetKey];
  const organizerWidth = organizerSaved?.width ?? organizer?.desktopLayout.width ?? 0;
  const requiredWidth = Math.max(224, ...next.filter((card) => !card.hidden && card !== organizer).map((card) => Math.max(224, Math.ceil(card.desktopLayout.width * 0.7 / 16) * 16)));
  const fixedOrganizer = organizer && target.width >= 20 + organizerWidth + 14 + requiredWidth + 40;
  let reservedLeft = 0;
  if (fixedOrganizer && organizer) {
    const current = organizer.desktopLayout;
    const saved = organizerSaved ?? { ...current, page: 0, xPct: 20 / target.width, yPct: 20 / target.height, canvasY: 20 };
    organizer.desktopLayout = { ...saved };
    organizer.desktopLayoutsByViewport[targetKey] = { ...saved };
    reservedLeft = Math.ceil((saved.xPct * target.width + saved.width + 14) / 16) * 16;
  }
  // 已存档的卡片首先还原；缺失档案的卡片随后避让它们。
  for (const card of next) {
    if (fixedOrganizer && card === organizer) continue;
    if (reflowPage !== undefined && (card.desktopLayout.page ?? 0) === reflowPage) continue;
    const saved = card.desktopLayoutsByViewport[targetKey];
    if (!saved) continue;
    card.desktopLayout = { ...saved };
    if (card.hidden) continue;
    const page = saved.page ?? 0;
    const y = saved.canvasY ?? saved.yPct * target.height;
    const rect = { x: saved.xPct * target.width, y, width: saved.width, height: saved.height };
    pages.set(page, [...(pages.get(page) ?? []), rect]);
    canvasHeights.set(page, Math.max(canvasHeights.get(page) ?? target.height, y + saved.height + 20));
  }
  // 按原布局从上到下、从左到右摆放，避免数组顺序把上方卡片挤到下方。
  const placementOrder = [...next].sort((a, b) =>
    (a.desktopLayout.page ?? 0) - (b.desktopLayout.page ?? 0) ||
    (a.desktopLayout.canvasY ?? a.desktopLayout.yPct * source.height) - (b.desktopLayout.canvasY ?? b.desktopLayout.yPct * source.height) ||
    a.desktopLayout.xPct - b.desktopLayout.xPct,
  );
  for (const card of placementOrder) {
    if (fixedOrganizer && card === organizer) continue;
    if (card.desktopLayoutsByViewport[targetKey] && (reflowPage === undefined || (card.desktopLayout.page ?? 0) !== reflowPage)) continue;
    const original = card.desktopLayout;
    const page = original.page ?? 0;
    const desired = { width: original.width, height: original.height };
    const occupied = card.hidden ? [] : pages.get(page) ?? [];
    const localOccupied = occupied.map((rect) => ({ ...rect, x: rect.x - reservedLeft }));
    const minX = Math.ceil((reservedLeft + 20) / 16) * 16;
    const maxX = Math.floor((target.width - 20 - desired.width) / 16) * 16;
    const sourceX = original.xPct * source.width;
    const projectedX = fixedOrganizer && source.width > sourcePane
      ? reservedLeft + (sourceX - sourcePane) / (source.width - sourcePane) * (target.width - reservedLeft)
      : original.xPct * target.width;
    const candidate: SmartRect = {
      x: Math.max(minX, Math.min(maxX, Math.round(projectedX / 16) * 16)),
      y: Math.max(32, Math.round((original.canvasY ?? original.yPct * source.height) / source.height * target.height / 16) * 16),
      ...desired,
    };
    const candidateFits = maxX >= minX && !occupied.some((other) => candidate.x < other.x + other.width + 14 && candidate.x + candidate.width + 14 > other.x && candidate.y < other.y + other.height + 14 && candidate.y + candidate.height + 14 > other.y);
    const upperSlot = candidate.y + candidate.height > target.height - 20
      ? findSmartSlot({ width: target.width - reservedLeft, height: target.height }, localOccupied, desired)
      : null;
    const fullUpperSlot = upperSlot && upperSlot.width === desired.width && upperSlot.height === desired.height ? upperSlot : null;
    const result = fullUpperSlot
      ? { slot: fullUpperSlot, canvasHeight: canvasHeights.get(page) ?? target.height }
      : candidateFits
      ? { slot: { ...candidate, x: candidate.x - reservedLeft }, canvasHeight: Math.max(canvasHeights.get(page) ?? target.height, candidate.y + candidate.height + 20) }
      : placeWithVerticalExpansion({ width: target.width - reservedLeft, height: canvasHeights.get(page) ?? target.height }, localOccupied, desired);
    if (!result) return null;
    const slot = { ...result.slot, x: result.slot.x + reservedLeft };
    const layout = { ...original, page, xPct: slot.x / target.width, yPct: slot.y / target.height, canvasY: slot.y, width: slot.width, height: slot.height };
    card.desktopLayout = layout;
    card.desktopLayoutsByViewport[targetKey] = { ...layout };
    if (!card.hidden) {
      pages.set(page, [...occupied, slot]);
      canvasHeights.set(page, result.canvasHeight);
    }
  }
  return next;
}
