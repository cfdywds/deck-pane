// 视口翻页几何：页数 / 整页平移偏移 / 骑缝吸附 / 抽屉分页切片 / 多页自动落位与删空页重排
import { findSmartSlot, type SmartRect } from "./smartSlot";
import type { CardInstance } from "./types";

/** 桌面最大页数上限 */
export const MAX_DESKTOP_PAGES = 4;

/** 底部边距安全区高度（取消底部分页栏后与左侧整理卡底边距保持一致，释放全部底部空间） */
export const PAGE_BAR_RESERVE_PX = 20;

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

/** 统一解析卡片归属页码（优先显式 page，旧数据按横向页宽换算） */
export function resolveCardPage(
  card: CardInstance,
  viewportWidth: number,
  paneLeftPx: number,
  pageWidthPx: number,
): number {
  if (card.desktopLayout.page !== undefined) {
    return Math.max(0, Math.floor(card.desktopLayout.page));
  }
  const left = card.desktopLayout.xPct * viewportWidth;
  if (left < paneLeftPx - 0.5) {
    return 0;
  }
  const width = Math.max(1, pageWidthPx);
  return Math.max(0, Math.floor((left - paneLeftPx + 0.5) / width));
}

export interface CrossPageSlotInput {
  /** 优先尝试摆放的页码（通常为当前页） */
  preferredPage: number;
  /** 单页可用内容宽度（不含左栏固定区） */
  pageWidth: number;
  /** 单页可用内容高度（已扣除底部分页栏安全区） */
  pageHeight: number;
  /** 读取某页上已被占用的页内局部矩形 */
  getOccupied: (page: number) => SmartRect[];
  /** 期望放置的卡片尺寸 */
  desired: { width: number; height: number };
  /** 最大允许页数上限，默认 MAX_DESKTOP_PAGES */
  maxPages?: number;
}

/**
 * 纯横向多页智能选位：优先放当前页一屏内；放不下自动顺序流转到后续页（自动开新页），
 * 后续页全满再回溯更早的空页，避免无限纵向拉长页面。
 */
export function findCrossPageSlot(
  input: CrossPageSlotInput,
): { page: number; slot: SmartRect } | null {
  const limit = Math.max(1, input.maxPages ?? MAX_DESKTOP_PAGES);
  const start = Math.min(limit - 1, Math.max(0, Math.floor(input.preferredPage)));
  const order: number[] = [];
  for (let p = start; p < limit; p += 1) {
    order.push(p);
  }
  for (let p = 0; p < start; p += 1) {
    order.push(p);
  }

  const usableHeight = Math.max(200, input.pageHeight);
  for (const page of order) {
    const slot = findSmartSlot(
      { width: input.pageWidth, height: usableHeight },
      input.getOccupied(page),
      input.desired,
    );
    if (slot) {
      return { page, slot };
    }
  }
  return null;
}

/**
 * 删除任意空白页时，把其后所有页面的卡片页码前移 1 位（兼容未迁移的旧横向坐标）。
 * 若无卡片需要前移，返回 null（无需写盘）。
 */
export function shiftCardsAfterPageRemoval(
  cards: readonly CardInstance[],
  removedPage: number,
  viewportWidth: number,
  paneLeftPx: number,
  pageWidthPx: number,
  fixedCardIds: ReadonlySet<string>,
  viewportHeight?: number,
): CardInstance[] | null {
  const viewportKey =
    viewportHeight !== undefined && viewportHeight > 0
      ? `${Math.max(320, Math.round(viewportWidth))}x${Math.max(240, Math.round(viewportHeight))}`
      : null;
  let changed = false;
  const next = cards.map((card) => {
    if (fixedCardIds.has(card.id)) {
      return card;
    }
    const page = resolveCardPage(card, viewportWidth, paneLeftPx, pageWidthPx);
    if (page <= removedPage) {
      return card;
    }
    changed = true;
    const nextPage = page - 1;
    // 若该卡片仍为旧版全局拼接坐标，顺手归一为显式分页坐标
    const left = card.desktopLayout.xPct * viewportWidth;
    const inPageX =
      card.desktopLayout.page !== undefined
        ? Math.max(0, left - paneLeftPx)
        : Math.max(0, left - paneLeftPx - page * pageWidthPx);
    const nextXPct = Number(((paneLeftPx + inPageX) / Math.max(1, viewportWidth)).toFixed(4));
    const nextLayout = {
      ...card.desktopLayout,
      page: nextPage,
      xPct: nextXPct,
    };
    return {
      ...card,
      desktopLayout: nextLayout,
      ...(viewportKey
        ? {
            desktopLayoutsByViewport: {
              ...(card.desktopLayoutsByViewport ?? {}),
              [viewportKey]: { ...nextLayout },
            },
          }
        : {}),
    };
  });
  return changed ? next : null;
}

const COMPACT_MARGIN = 20;
const COMPACT_GAP = 14;
const COMPACT_MIN_CARD_W = 224;
const COMPACT_MIN_CARD_H = 176;
const COMPACT_MIN_ORGANIZER_W = 280;
const COMPACT_MIN_ORGANIZER_H = 220;

interface CompactRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 检测新矩形与已放置矩形是否保持至少 gap 的安全间距 */
function overlapsWithGap(a: CompactRect, b: CompactRect, gap: number): boolean {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

/**
 * 二维紧凑装箱（保留卡片原始宽高，优先填补左上空洞并奖励对齐基线）：
 * 候选点仅来自已放置卡片的左/右/顶/底延伸线，O(k^3) 极速求解（十余张卡耗时 < 0.1ms）
 */
function placeCompactRect(
  placed: readonly CompactRect[],
  width: number,
  height: number,
  areaWidth: number,
  areaHeight: number,
  gap: number,
): CompactRect | null {
  if (width > areaWidth || height > areaHeight) {
    return null;
  }

  const xSet = new Set<number>([0]);
  const ySet = new Set<number>([0]);
  const alignedXs = new Set<number>([0]);
  const alignedYs = new Set<number>([0]);

  for (const r of placed) {
    alignedXs.add(r.x);
    alignedYs.add(r.y);
    xSet.add(r.x);
    ySet.add(r.y);
    const nextX = r.x + r.width + gap;
    if (nextX + width <= areaWidth) {
      xSet.add(nextX);
    }
    const nextY = r.y + r.height + gap;
    if (nextY + height <= areaHeight) {
      ySet.add(nextY);
    }
  }

  const xs = [...xSet].filter((x) => x >= 0 && x + width <= areaWidth).sort((a, b) => a - b);
  const ys = [...ySet].filter((y) => y >= 0 && y + height <= areaHeight).sort((a, b) => a - b);

  let best: CompactRect | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const y of ys) {
    // 剪枝：若当前 y 本身已明显劣于已有最优解，无需继续向下搜索
    if (best && y * 1000 - 12 > bestScore) {
      break;
    }
    for (const x of xs) {
      const candidate: CompactRect = { x, y, width, height };
      if (placed.some((other) => overlapsWithGap(candidate, other, gap))) {
        continue;
      }
      // 紧凑评分：主权重靠上(y)、次权重靠左(x)；贴齐已有列线/行线给予轻微奖励，形成自然网格韵律
      const alignBonus = (alignedXs.has(x) ? -6 : 0) + (alignedYs.has(y) ? -4 : 0);
      const score = y * 1000 + x + alignBonus;
      if (score < bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
  }

  return best;
}

/**
 * 统一「重排紧凑布局」纯函数（保留用户自定义卡片尺寸 + 二维紧凑填洞 + 多页安全流转）：
 * 1. 左侧桌面整理卡归位到左上角并严格保留用户自定义宽高（仅在超出安全屏宽/屏高时做边界夹取）；
 * 2. 右栏按卡片既有页码分组，保留每张卡片自定义宽高，在页内按原有视觉顺序做二维紧密贴合排布
 *    （统一 14px 间距、自动填补矮卡下方空洞、优先对齐列线/行线、底部避开分页栏）；
 * 3. 单页超出屏幕容量时自动流转到有空位的页面（最多 MAX_DESKTOP_PAGES 页），重排后自动收紧空页；
 * 4. 同步刷新当前视口档案 desktopLayoutsByViewport，防止下次窗口缩放把重排结果覆盖回去。
 */
export function arrangeCompactPagedLayout(
  cards: readonly CardInstance[],
  vp: { width: number; height: number },
): { cards: CardInstance[]; pageCount: number } | null {
  const vpW = Math.max(320, Math.round(vp.width));
  const vpH = Math.max(240, Math.round(vp.height));
  if (!Number.isFinite(vpW) || !Number.isFinite(vpH)) {
    return null;
  }

  const viewportKey = `${vpW}x${vpH}`;
  const organizer = cards.find(
    (c) => !c.hidden && c.pluginTypeId === "desktop-organizer",
  );
  const useFixedLeftPane = Boolean(organizer && vpW >= 960);

  let organizerLayout: CardInstance["desktopLayout"] | null = null;
  let rightLeft = COMPACT_MARGIN;
  let oldPaneLeft = 0;

  if (organizer) {
    oldPaneLeft =
      organizer.desktopLayout.xPct * vpW + organizer.desktopLayout.width;
    if (oldPaneLeft >= vpW - COMPACT_MIN_CARD_W) {
      oldPaneLeft = 0;
    }
  }

  if (useFixedLeftPane && organizer) {
    // 保留用户自定义的整理卡宽高，仅在超过安全区（需为右栏留出至少一张最小卡宽）时夹取
    const maxLeftW = Math.max(
      COMPACT_MIN_ORGANIZER_W,
      vpW - COMPACT_MARGIN * 2 - COMPACT_GAP - COMPACT_MIN_CARD_W,
    );
    const leftW = Math.max(
      COMPACT_MIN_ORGANIZER_W,
      Math.min(maxLeftW, Math.round(organizer.desktopLayout.width || vpW * 0.44)),
    );
    const maxLeftH = Math.max(COMPACT_MIN_ORGANIZER_H, vpH - COMPACT_MARGIN * 2);
    const leftH = Math.max(
      COMPACT_MIN_ORGANIZER_H,
      Math.min(maxLeftH, Math.round(organizer.desktopLayout.height || maxLeftH)),
    );
    organizerLayout = {
      ...organizer.desktopLayout,
      page: 0,
      xPct: Number((COMPACT_MARGIN / vpW).toFixed(4)),
      yPct: Number((COMPACT_MARGIN / vpH).toFixed(4)),
      canvasY: COMPACT_MARGIN,
      width: leftW,
      height: leftH,
    };
    rightLeft = COMPACT_MARGIN + leftW + COMPACT_GAP;
  }

  const rightWidth = vpW - rightLeft - COMPACT_MARGIN;
  const usableHeight = Math.max(
    COMPACT_MIN_CARD_H,
    vpH - COMPACT_MARGIN - PAGE_BAR_RESERVE_PX,
  );
  if (rightWidth < COMPACT_MIN_CARD_W) {
    return null;
  }

  const oldPageWidth = Math.max(320, vpW - oldPaneLeft);

  // 收集参与右栏紧凑排布的可见卡片，按原页码分组
  const flowCards = cards.filter(
    (c) => !c.hidden && !(useFixedLeftPane && c.id === organizer?.id),
  );

  const groupedByPage = new Map<number, CardInstance[]>();
  for (const card of flowCards) {
    const p = Math.min(
      MAX_DESKTOP_PAGES - 1,
      resolveCardPage(card, vpW, oldPaneLeft, oldPageWidth),
    );
    const bucket = groupedByPage.get(p) ?? [];
    bucket.push(card);
    groupedByPage.set(p, bucket);
  }

  // 每页维护已放置矩形列表与对应卡片结果
  const placedByPage: CompactRect[][] = Array.from(
    { length: MAX_DESKTOP_PAGES },
    () => [],
  );
  const assignedByPage: Array<Array<{ card: CardInstance; rect: CompactRect }>> =
    Array.from({ length: MAX_DESKTOP_PAGES }, () => []);

  const sortedPageKeys = [...groupedByPage.keys()].sort((a, b) => a - b);
  for (const p of sortedPageKeys) {
    // 保持卡片原有视觉顺序（从上到下、从左到右，40px 容差视为同一行）
    const bucket = [...(groupedByPage.get(p) ?? [])].sort((a, b) => {
      const ay = a.desktopLayout.canvasY ?? a.desktopLayout.yPct * vpH;
      const by = b.desktopLayout.canvasY ?? b.desktopLayout.yPct * vpH;
      if (Math.abs(ay - by) > 40) return ay - by;
      return a.desktopLayout.xPct - b.desktopLayout.xPct;
    });

    // 构建当前页优先、后续页顺延、前序页回溯的搜索顺序
    const pageOrder: number[] = [];
    for (let cand = p; cand < MAX_DESKTOP_PAGES; cand += 1) {
      pageOrder.push(cand);
    }
    for (let cand = 0; cand < p; cand += 1) {
      pageOrder.push(cand);
    }

    for (const card of bucket) {
      // 严格保留用户自定义宽高，仅当超出当前视口单页可用空间时才做边界夹取
      const cardW = Math.max(
        COMPACT_MIN_CARD_W,
        Math.min(rightWidth, Math.round(card.desktopLayout.width || 320)),
      );
      const cardH = Math.max(
        COMPACT_MIN_CARD_H,
        Math.min(usableHeight, Math.round(card.desktopLayout.height || 240)),
      );

      let placedPage = -1;
      let placedRect: CompactRect | null = null;
      for (const cand of pageOrder) {
        const slot = placeCompactRect(
          placedByPage[cand],
          cardW,
          cardH,
          rightWidth,
          usableHeight,
          COMPACT_GAP,
        );
        if (slot) {
          placedPage = cand;
          placedRect = slot;
          break;
        }
      }

      if (placedPage === -1 || !placedRect) {
        return null;
      }

      placedByPage[placedPage].push(placedRect);
      assignedByPage[placedPage].push({ card, rect: placedRect });
    }
  }

  // 自动压缩中间空白页，生成连续页码 0 .. N-1
  const nonEmptyPages = assignedByPage.filter((list) => list.length > 0);
  const nextLayouts = new Map<string, CardInstance["desktopLayout"]>();
  if (useFixedLeftPane && organizer && organizerLayout) {
    nextLayouts.set(organizer.id, organizerLayout);
  }

  nonEmptyPages.forEach((items, compactPageIdx) => {
    for (const { card, rect } of items) {
      const screenX = rightLeft + rect.x;
      const screenY = COMPACT_MARGIN + rect.y;
      nextLayouts.set(card.id, {
        ...card.desktopLayout,
        page: compactPageIdx,
        xPct: Number((screenX / vpW).toFixed(4)),
        yPct: Number((screenY / vpH).toFixed(4)),
        canvasY: screenY,
        width: rect.width,
        height: rect.height,
      });
    }
  });

  const nextCards = cards.map((card) => {
    const layout = nextLayouts.get(card.id);
    if (!layout) return card;
    return {
      ...card,
      desktopLayout: layout,
      desktopLayoutsByViewport: {
        ...(card.desktopLayoutsByViewport ?? {}),
        [viewportKey]: { ...layout },
      },
    };
  });

  return {
    cards: nextCards,
    pageCount: Math.max(1, nonEmptyPages.length),
  };
}
