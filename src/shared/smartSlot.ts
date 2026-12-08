export interface SmartRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 优先补现有空位；空间不足时延伸同一页，宽度不足则明确失败。 */
export function placeWithVerticalExpansion(
  viewport: { width: number; height: number },
  occupied: SmartRect[],
  desired: { width: number; height: number },
): { slot: SmartRect; canvasHeight: number } | null {
  const existing = findSmartSlot(viewport, occupied, desired);
  if (existing) return { slot: existing, canvasHeight: viewport.height };
  const bottom = Math.max(20, ...occupied.map((r) => r.y + r.height + 14));
  const canvasHeight = Math.ceil((bottom + desired.height + 52) / 16) * 16;
  const slot = findSmartSlot({ ...viewport, height: Math.max(viewport.height, canvasHeight) }, occupied, desired);
  return slot ? { slot, canvasHeight: Math.max(viewport.height, canvasHeight) } : null;
}

/** 在已知画布内寻找空矩形；没有满足安全尺寸的空间时返回 null。 */
export function findSmartSlot(
  viewport: { width: number; height: number },
  occupied: SmartRect[],
  desired: { width: number; height: number },
): SmartRect | null {
  if ([viewport.width, viewport.height, desired.width, desired.height].some((value) => !Number.isFinite(value) || value <= 0) || occupied.some((rect) => [rect.x, rect.y, rect.width, rect.height].some((value) => !Number.isFinite(value)) || rect.width <= 0 || rect.height <= 0)) return null;
  const step = 16;
  const margin = 20;
  const gap = 14;
  const ceil = (n: number) => Math.ceil(n / step) * step;
  const floor = (n: number) => Math.floor(n / step) * step;
  let free: SmartRect[] = [{ x: margin, y: margin, width: viewport.width - margin * 2, height: viewport.height - margin * 2 }];
  for (const rect of occupied) {
    const left = rect.x - gap, top = rect.y - gap;
    const right = rect.x + rect.width + gap, bottom = rect.y + rect.height + gap;
    free = free.flatMap((f) => {
      const fr = f.x + f.width, fb = f.y + f.height;
      if (right <= f.x || left >= fr || bottom <= f.y || top >= fb) return [f];
      return [
        { x: f.x, y: f.y, width: left - f.x, height: f.height },
        { x: right, y: f.y, width: fr - right, height: f.height },
        { x: f.x, y: f.y, width: f.width, height: top - f.y },
        { x: f.x, y: bottom, width: f.width, height: fb - bottom },
      ].filter((r) => r.width > 0 && r.height > 0);
    });
    free = free.filter((r, i, all) => !all.some((o, j) => j !== i && o.x <= r.x && o.y <= r.y && o.x + o.width >= r.x + r.width && o.y + o.height >= r.y + r.height && (j < i || o.x < r.x || o.y < r.y || o.width > r.width || o.height > r.height)));
  }
  const aligned = free.map((r) => {
    const x = ceil(r.x), y = ceil(r.y);
    return { x, y, width: floor(r.x + r.width) - x, height: floor(r.y + r.height) - y };
  });
  const minWidth = ceil(Math.max(224, desired.width * 0.7));
  const minHeight = ceil(Math.max(176, desired.height * 0.7));
  const full = aligned.filter((r) => r.width >= desired.width && r.height >= desired.height)
    .sort((a, b) => a.y - b.y || a.x - b.x)[0];
  if (full) return { x: full.x, y: full.y, width: desired.width, height: desired.height };
  const candidates = aligned.filter((r) => r.width >= minWidth && r.height >= minHeight)
    .map((r) => ({ ...r, width: Math.min(floor(desired.width), r.width), height: Math.min(floor(desired.height), r.height) }))
    .sort((a, b) => b.width * b.height - a.width * a.height || a.y - b.y || a.x - b.x);
  return candidates[0] ?? null;
}
