import type { DesktopRect } from "./types";

/** 转换旧版横向全局坐标；上下文不可靠时保留原数据并拒绝转换。 */
export function migrateLegacyRect(
  rect: DesktopRect & { page?: number },
  viewport: { width: number; height: number },
  paneLeft: number,
): (DesktopRect & { page: number }) | null {
  if (rect.page !== undefined) return { ...rect, page: rect.page };
  if (
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0 ||
    !Number.isFinite(paneLeft) ||
    paneLeft < 0 ||
    paneLeft >= viewport.width ||
    !Number.isFinite(rect.xPct)
  ) {
    return null;
  }
  const left = rect.xPct * viewport.width;
  if (left < 0) return null;
  if (paneLeft > 0 && left + rect.width <= paneLeft + 0.5) return { ...rect, page: 0 };
  const pageWidth = Math.max(320, viewport.width - paneLeft);
  const page = Math.max(0, Math.floor((left - paneLeft + 0.5) / pageWidth));
  if (page > 3) return null;
  const xPct = Number(((left - page * pageWidth) / viewport.width).toFixed(6));
  return { ...rect, page, xPct };
}
