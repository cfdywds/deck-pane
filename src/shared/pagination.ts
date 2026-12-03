// 视口翻页几何：页数 / 整页平移偏移 / 骑缝吸附 / 抽屉分页切片（纯函数，卡片坐标零迁移）

/** 骑缝吸附容差：卡片中心点距页缝小于该值时推离页缝 */
const SNAP_TOLERANCE_PX = 24;

export interface PageLayoutInput {
  /** 左栏固定区右边界（无桌面整理卡时为 0） */
  paneLeftPx: number;
  /** 右侧视口右边界（即工作区宽度） */
  paneRightPx: number;
  /** 单页页宽；传 0 时回退为左右视口宽度 */
  pageWidthPx: number;
  /** 所有可见卡片的最大右边界（全屏坐标） */
  contentRightPx: number;
}

export interface PageLayout {
  /** 页数，至少 1 页 */
  pageCount: number;
  /** 指定页的横向平移偏移（负值向左） */
  offsetFor: (page: number) => number;
}

/** 计算右侧视口页数与每页平移偏移（卡片坐标不变，仅视图平移） */
export function pageLayout(input: PageLayoutInput): PageLayout {
  const { paneLeftPx, paneRightPx, contentRightPx } = input;
  const pageWidthPx = Math.max(
    1,
    input.pageWidthPx || paneRightPx - paneLeftPx,
  );
  const contentWidth = Math.max(0, contentRightPx - paneLeftPx);
  const pageCount = Math.max(1, Math.ceil(contentWidth / pageWidthPx));
  return {
    pageCount,
    offsetFor: (page: number) => {
      const clamped = Math.min(
        Math.max(0, Number.isFinite(page) ? Math.floor(page) : 0),
        pageCount - 1,
      );
      // 避免 -0：toBe(0) 按 Object.is 比较会判为不等
      return clamped === 0 ? 0 : -clamped * pageWidthPx;
    },
  };
}

/**
 * 骑缝吸附：卡片中心点落在页缝 ±tolerance 内时，向它原本所在的一侧推开，
 * 保证结果与最近页缝的距离大于容差，卡片不会半张骑在页缝上。
 */
export function splitterSnap(
  centerX: number,
  pageWidthPx: number,
  tolerancePx = SNAP_TOLERANCE_PX,
): number {
  if (!(pageWidthPx > 0)) {
    return centerX;
  }
  const seam = Math.round(centerX / pageWidthPx) * pageWidthPx;
  if (Math.abs(centerX - seam) > tolerancePx) {
    return centerX;
  }
  return centerX < seam ? seam - tolerancePx - 1 : seam + tolerancePx + 1;
}

export interface PagedSlice<T> {
  /** 总页数，至少 1 页 */
  pageCount: number;
  /** 夹取到有效区间后的当前页 */
  page: number;
  /** 当前页包含的条目 */
  items: T[];
}

/** 抽屉等流式布局的分页切片：按固定容量切分并夹取越界页码 */
export function paginateItems<T>(
  items: readonly T[],
  page: number,
  pageSize: number,
): PagedSlice<T> {
  const size = Math.max(1, Math.floor(pageSize) || 1);
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const requested = Number.isFinite(page) ? Math.floor(page) : 0;
  const current = Math.min(Math.max(0, requested), pageCount - 1);
  return {
    pageCount,
    page: current,
    items: items.slice(current * size, current * size + size),
  };
}
