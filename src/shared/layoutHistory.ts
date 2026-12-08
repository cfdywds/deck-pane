// 桌面布局历史记录引擎：快照构建、连续调整防刷屏合并、去重裁剪与纯几何恢复（不回滚业务数据）
import { desktopRectsOverlap, findEmptyDesktopSlot } from "./layoutEngine";
import { migrateLegacyRect } from "./viewportMigration";
import { placeWithVerticalExpansion } from "./smartSlot";
import type {
  CardInstance,
  LayoutHistoryCardSnapshot,
  LayoutHistoryEntry,
  LayoutHistoryReason,
} from "./types";

export const MAX_LAYOUT_HISTORY = 20;
/** 连续手拖/缩放合并窗口（ms）：窗口期内的连贯调整仅保留进入本轮调整前的那一次快照 */
export const MANUAL_MERGE_WINDOW_MS = 8000;
/** 认定布局发生有效变化的最小像素位移/尺寸变化阈值 */
const MIN_PIXEL_CHANGE = 8;

const REASON_LABEL: Record<LayoutHistoryReason, string> = {
  manual_drag: "手动拖拽前",
  manual_resize: "调整尺寸前",
  compact_bento: "重排紧凑布局前",
  add_starter: "补齐引导卡片前",
  card_change: "卡片增删/显隐前",
  before_restore: "恢复布局前",
  manual_save: "手动保存快照",
};

export interface RecordSnapshotInput {
  history: LayoutHistoryEntry[];
  beforeCards: CardInstance[];
  afterCards: CardInstance[];
  reason: LayoutHistoryReason;
  viewport: { width: number; height: number };
  nowMs?: number;
  lastManualSessionAtMs?: number | null;
}

export interface RecordSnapshotOutput {
  history: LayoutHistoryEntry[];
  recorded: boolean;
  entry: LayoutHistoryEntry | null;
  nextManualSessionAtMs: number | null;
}

/** 生成卡片布局纯几何指纹，用于快速判重 */
export function buildLayoutSignature(
  cards: ReadonlyArray<
    Pick<
      CardInstance,
      "id" | "hidden" | "collapsed" | "desktopLayout"
    >
  >,
): string {
  return [...cards]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(
      (c) =>
        `${c.id}:${c.hidden ? 1 : 0}:${c.collapsed ? 1 : 0}:${c.desktopLayout.page ?? 0}:${c.desktopLayout.canvasY ?? "legacy"}:${Math.round(c.desktopLayout.xPct * 1000)}:${Math.round(c.desktopLayout.yPct * 1000)}:${Math.round(c.desktopLayout.width)}:${Math.round(c.desktopLayout.height)}`,
    )
    .join("|");
}

function buildSnapshotSignature(cards: LayoutHistoryCardSnapshot[]): string {
  return [...cards]
    .sort((a, b) => a.cardId.localeCompare(b.cardId))
    .map(
      (c) =>
        `${c.cardId}:${c.hidden ? 1 : 0}:${c.collapsed ? 1 : 0}:${c.desktopLayout.page ?? 0}:${c.desktopLayout.canvasY ?? "legacy"}:${Math.round(c.desktopLayout.xPct * 1000)}:${Math.round(c.desktopLayout.yPct * 1000)}:${Math.round(c.desktopLayout.width)}:${Math.round(c.desktopLayout.height)}`,
    )
    .join("|");
}

/** 判断两组卡片布局相比参考视口是否发生了实质性几何或可见性变化 */
export function isLayoutMeaningfullyDifferent(
  beforeCards: CardInstance[],
  afterCards: CardInstance[],
  vp: { width: number; height: number },
): boolean {
  if (beforeCards.length !== afterCards.length) {
    return true;
  }
  const afterMap = new Map(afterCards.map((c) => [c.id, c]));
  const vpW = Math.max(vp.width, 960);
  const vpH = Math.max(vp.height, 640);

  for (const prev of beforeCards) {
    const next = afterMap.get(prev.id);
    if (!next) {
      return true;
    }
    if (Boolean(prev.hidden) !== Boolean(next.hidden)) {
      return true;
    }
    if (Boolean(prev.collapsed) !== Boolean(next.collapsed)) {
      return true;
    }
    if ((prev.desktopLayout.page ?? 0) !== (next.desktopLayout.page ?? 0)) return true;
    const dx = Math.abs(
      Math.round(prev.desktopLayout.xPct * vpW) -
        Math.round(next.desktopLayout.xPct * vpW),
    );
    const dy = Math.abs(
      Math.round(prev.desktopLayout.canvasY ?? prev.desktopLayout.yPct * vpH) -
        Math.round(next.desktopLayout.canvasY ?? next.desktopLayout.yPct * vpH),
    );
    const dw = Math.abs(prev.desktopLayout.width - next.desktopLayout.width);
    const dh = Math.abs(prev.desktopLayout.height - next.desktopLayout.height);
    if (
      dx >= MIN_PIXEL_CHANGE ||
      dy >= MIN_PIXEL_CHANGE ||
      dw >= MIN_PIXEL_CHANGE ||
      dh >= MIN_PIXEL_CHANGE
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 读取桌面布局元信息（左栏宽度、显式页数）。
 *
 * 注意：桌面窗口与设置窗口是两个独立 webview，模块级变量不共享，
 * 所以这里只从两边都能读到的 localStorage 推导，避免快照丢了分页信息。
 */
function readLayoutMeta(viewportWidth: number) {
  let leftWidth = 0;
  let explicitPages = 1;
  try {
    const rawLeft = Number(window.localStorage.getItem("td_desktop_left_width") ?? 0);
    const rawPages = Number(window.localStorage.getItem("td_desktop_pages") ?? 1);
    leftWidth = Number.isFinite(rawLeft) && rawLeft > 0 ? rawLeft : 0;
    explicitPages = Number.isFinite(rawPages) && rawPages >= 1 ? Math.floor(rawPages) : 1;
  } catch {
    // 隐私模式等场景读不到 localStorage 时按单页处理
  }
  return {
    leftWidth: Math.min(leftWidth, viewportWidth * 0.6),
    explicitPages,
  };
}

/** 从卡片集合抽取纯布局快照（不含条目内容/凭据/配置数据） */
export function createLayoutSnapshotEntry(
  cards: CardInstance[],
  reason: LayoutHistoryReason,
  viewport: { width: number; height: number },
  nowMs = Date.now(),
): LayoutHistoryEntry {
  const iso = new Date(nowMs).toISOString();
  const vpWidth = Math.max(Math.round(viewport.width), 1);
  const { leftWidth, explicitPages } = readLayoutMeta(vpWidth);
  const pageW = Math.max(240, vpWidth - leftWidth);
  // 页数 = max(显式页数, 卡片实际落在的最远页 + 1)
  const maxPageIndex = cards.reduce((max, card) => {
    const left = card.desktopLayout.xPct * vpWidth;
    const index = card.desktopLayout.page ?? (left < leftWidth ? 0 : Math.max(0, Math.floor((left - leftWidth) / pageW)));
    return Math.max(max, index);
  }, 0);
  const meta = {
    paneLeftPct: vpWidth > 0 ? leftWidth / vpWidth : 0,
    pageCount: Math.max(explicitPages, maxPageIndex + 1, 1),
  };
  return {
    id: `lh-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: iso,
    updatedAt: iso,
    reason,
    label: REASON_LABEL[reason],
    viewport: {
      width: Math.max(Math.round(viewport.width), 1),
      height: Math.max(Math.round(viewport.height), 1),
    },
    paneLeftPct: meta.paneLeftPct,
    pageCount: meta.pageCount,
    cards: cards.map((card) => ({
      cardId: card.id,
      title: card.title,
      kind: card.kind,
      pluginTypeId: card.pluginTypeId,
      hidden: Boolean(card.hidden),
      collapsed: Boolean(card.collapsed),
      drawerOrder: card.drawerOrder,
      desktopLayout: { ...card.desktopLayout },
    })),
  };
}

/** 保持收藏记录尽量不被滚动裁剪的同时限制历史总数 */
export function trimLayoutHistory(
  entries: LayoutHistoryEntry[],
  limit = MAX_LAYOUT_HISTORY,
): LayoutHistoryEntry[] {
  if (entries.length <= limit) {
    return entries;
  }
  const pinned = entries.filter((e) => e.pinned);
  const unpinned = entries.filter((e) => !e.pinned);
  const keepUnpinnedCount = Math.max(0, limit - pinned.length);
  const keptIds = new Set([
    ...pinned.slice(0, limit).map((e) => e.id),
    ...unpinned.slice(0, keepUnpinnedCount).map((e) => e.id),
  ]);
  return entries.filter((e) => keptIds.has(e.id));
}

/**
 * 尝试向历史栈写入一条布局快照，内置防刷屏机制：
 * 1. 无实质几何变化不记录；
 * 2. manual_drag / manual_resize 在合并窗口内连续微调仅延续同一会话，不生成碎片记录；
 * 3. 与栈顶最近一条几何签名完全相同时不重复写入。
 */
export function appendLayoutHistorySnapshot({
  history,
  beforeCards,
  afterCards,
  reason,
  viewport,
  nowMs = Date.now(),
  lastManualSessionAtMs = null,
}: RecordSnapshotInput): RecordSnapshotOutput {
  if (beforeCards.length === 0 && reason !== "manual_save") {
    return {
      history,
      recorded: false,
      entry: null,
      nextManualSessionAtMs: lastManualSessionAtMs,
    };
  }

  const isManual = reason === "manual_drag" || reason === "manual_resize";
  if (
    reason !== "manual_save" &&
    !isLayoutMeaningfullyDifferent(beforeCards, afterCards, viewport)
  ) {
    return {
      history,
      recorded: false,
      entry: null,
      nextManualSessionAtMs: lastManualSessionAtMs,
    };
  }

  // 连续手拖/缩放合并窗口：8 秒内连续调卡片位置或尺寸时，保留进入该调整会话前的旧快照并刷新会话时间戳，不刷屏
  if (
    isManual &&
    lastManualSessionAtMs !== null &&
    nowMs - lastManualSessionAtMs < MANUAL_MERGE_WINDOW_MS &&
    history.length > 0 &&
    (history[0].reason === "manual_drag" || history[0].reason === "manual_resize")
  ) {
    const updatedHead: LayoutHistoryEntry = {
      ...history[0],
      updatedAt: new Date(nowMs).toISOString(),
    };
    return {
      history: [updatedHead, ...history.slice(1)],
      recorded: false,
      entry: null,
      nextManualSessionAtMs: nowMs,
    };
  }

  const candidate = createLayoutSnapshotEntry(
    beforeCards,
    reason,
    viewport,
    nowMs,
  );
  const candidateSig = buildSnapshotSignature(candidate.cards);
  if (
    history.length > 0 &&
    buildSnapshotSignature(history[0].cards) === candidateSig &&
    reason !== "manual_save"
  ) {
    return {
      history,
      recorded: false,
      entry: null,
      nextManualSessionAtMs: isManual ? nowMs : lastManualSessionAtMs,
    };
  }

  const nextHistory = trimLayoutHistory([candidate, ...history]);
  return {
    history: nextHistory,
    recorded: true,
    entry: candidate,
    nextManualSessionAtMs: isManual ? nowMs : null,
  };
}

/**
 * 将布局快照还原到当前卡片列表中：
 * - 仅还原几何坐标、尺寸、隐藏/折叠状态，绝不回滚卡片内部业务数据（随笔/待办/邮箱/保险箱等）；
 * - 快照之后新建的卡片保留在原位；若与已还原卡片冲突，则自动避让到不重叠空位。
 */
export function restoreCardsFromLayoutSnapshot(
  currentCards: CardInstance[],
  snapshot: LayoutHistoryEntry,
): {
  nextCards: CardInstance[];
  restoredCount: number;
  skippedDeletedCount: number;
} {
  const snapMap = new Map(snapshot.cards.map((s) => [s.cardId, s]));
  const currentIdSet = new Set(currentCards.map((c) => c.id));
  const skippedDeletedCount = snapshot.cards.filter(
    (s) => !currentIdSet.has(s.cardId),
  ).length;

  let restoredCount = 0;
  const restoredVisible: CardInstance[] = [];
  const vp = snapshot.viewport ?? { width: 1920, height: 1080 };

  const provisionallyRestored = currentCards.map((card) => {
    const snap = snapMap.get(card.id);
    if (!snap) {
      return card;
    }
    restoredCount += 1;
    const migrated = card.desktopLayout.page !== undefined && snap.desktopLayout.page === undefined
      ? migrateLegacyRect(snap.desktopLayout, vp, (snapshot.paneLeftPct ?? 0) * vp.width)
      : snap.desktopLayout;
    const nextCard: CardInstance = {
      ...card,
      hidden: snap.hidden,
      collapsed: snap.collapsed,
      drawerOrder: snap.drawerOrder,
      desktopLayout: { ...(migrated ?? snap.desktopLayout) },
    };
    if (!nextCard.hidden) {
      restoredVisible.push(nextCard);
    }
    return nextCard;
  });

  // 快照之后新增的可见卡片，如果和恢复出来的卡片发生重叠，则挪到空位
  const placedVisible: CardInstance[] = [...restoredVisible];
  let couldNotPlace = false;
  const nextCards = provisionallyRestored.map((card) => {
    if (card.hidden || snapMap.has(card.id)) {
      return card;
    }
    const collides = placedVisible.some((other) =>
      desktopRectsOverlap(card.desktopLayout, other.desktopLayout, vp),
    );
    const smartSlot = collides && card.desktopLayout.page !== undefined
      ? placeWithVerticalExpansion(vp, placedVisible.filter((other) => (other.desktopLayout.page ?? 0) === card.desktopLayout.page).map((other) => ({ x: other.desktopLayout.xPct * vp.width, y: other.desktopLayout.canvasY ?? other.desktopLayout.yPct * vp.height, width: other.desktopLayout.width, height: other.desktopLayout.height })), { width: card.desktopLayout.width, height: card.desktopLayout.height })
      : null;
    if (collides && card.desktopLayout.page !== undefined && !smartSlot) {
      couldNotPlace = true;
      return card;
    }
    const resolved = !collides
      ? card
      : smartSlot
        ? { ...card, desktopLayout: { ...card.desktopLayout, xPct: smartSlot.slot.x / vp.width, yPct: smartSlot.slot.y / vp.height, canvasY: smartSlot.slot.y, width: smartSlot.slot.width, height: smartSlot.slot.height } }
      : {
          ...card,
          desktopLayout: findEmptyDesktopSlot(
            placedVisible,
            {
              width: card.desktopLayout.width,
              height: card.desktopLayout.height,
            },
            vp,
          ),
        };
    placedVisible.push(resolved);
    return resolved;
  });

  return {
    nextCards: couldNotPlace ? currentCards : nextCards,
    restoredCount: couldNotPlace ? 0 : restoredCount,
    skippedDeletedCount,
  };
}
