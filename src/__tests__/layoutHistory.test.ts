// 桌面布局历史记录引擎单元测试：防频繁合并、微小抖动过滤、去重、收藏与纯几何恢复
import { describe, expect, it } from "vitest";
import {
  MANUAL_MERGE_WINDOW_MS,
  MAX_LAYOUT_HISTORY,
  appendLayoutHistorySnapshot,
  createLayoutSnapshotEntry,
  isLayoutMeaningfullyDifferent,
  restoreCardsFromLayoutSnapshot,
} from "../shared/layoutHistory";
import type { CardInstance, LayoutHistoryEntry } from "../shared/types";

const VP = { width: 1920, height: 1080 };

function makeCard(
  id: string,
  xPct: number,
  yPct: number,
  width = 320,
  height = 280,
  title = id,
): CardInstance {
  return {
    id,
    kind: "container",
    title,
    items: [
      {
        id: `item-${id}`,
        type: "url",
        title: `保留数据-${id}`,
        url: "https://example.com",
        createdAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:00.000Z",
      },
    ],
    hidden: false,
    collapsed: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct, yPct, width, height },
    drawerOrder: 0,
  };
}

describe("layoutHistory", () => {
  it("跨页移动或画布纵坐标移动会记录为布局变化", () => {
    const before = makeCard("c1", 0.1, 0.1);
    before.desktopLayout = { ...before.desktopLayout, page: 0, canvasY: 100 };
    const movedPage = { ...before, desktopLayout: { ...before.desktopLayout, page: 1 } };
    const movedY = { ...before, desktopLayout: { ...before.desktopLayout, canvasY: 150 } };
    expect(isLayoutMeaningfullyDifferent([before], [movedPage], VP)).toBe(true);
    expect(isLayoutMeaningfullyDifferent([before], [movedY], VP)).toBe(true);
  });

  it("快照保存显式页码并能还原旧分页坐标", () => {
    const current = makeCard("c1", 0.6, 0.1);
    current.desktopLayout = { ...current.desktopLayout, page: 2, canvasY: 108 };
    const snapshot = createLayoutSnapshotEntry([current], "manual_save", { width: 1000, height: 700 });
    expect(snapshot.pageCount).toBeGreaterThanOrEqual(3);
    const legacy = { ...snapshot, viewport: { width: 1000, height: 700 }, paneLeftPct: 0.4, cards: [{ ...snapshot.cards[0], desktopLayout: { xPct: 1.2, yPct: 0.1, width: 320, height: 280 } }] };
    expect(restoreCardsFromLayoutSnapshot([current], legacy).nextCards[0].desktopLayout.page).toBe(1);
  });
  it("忽略不足 8px 的微小抖动，并在合并窗口内合并连续手动拖拽而不刷屏", () => {
    const startCards = [makeCard("c1", 0.1, 0.1)];
    const microNudge = [makeCard("c1", 0.101, 0.101)];

    // 微小抖动不记录
    const r0 = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: startCards,
      afterCards: microNudge,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 1000,
    });
    expect(r0.recorded).toBe(false);
    expect(r0.history).toHaveLength(0);

    // 第 1 次有效拖动 -> 保留拖动前布局
    const moved1 = [makeCard("c1", 0.2, 0.1)];
    const r1 = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: startCards,
      afterCards: moved1,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 10_000,
    });
    expect(r1.recorded).toBe(true);
    expect(r1.history).toHaveLength(1);
    expect(r1.history[0].cards[0].desktopLayout.xPct).toBe(0.1);

    // 合并窗口内第 2 次拖动 -> 不新增碎片记录，仅更新时间窗
    const moved2 = [makeCard("c1", 0.35, 0.25)];
    const r2 = appendLayoutHistorySnapshot({
      history: r1.history,
      beforeCards: moved1,
      afterCards: moved2,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 10_000 + 2500,
      lastManualSessionAtMs: r1.nextManualSessionAtMs,
    });
    expect(r2.recorded).toBe(false);
    expect(r2.history).toHaveLength(1);
    expect(r2.history[0].cards[0].desktopLayout.xPct).toBe(0.1);

    // 超过合并窗口后的新一次拖动 -> 产生新的记录
    const moved3 = [makeCard("c1", 0.5, 0.4)];
    const r3 = appendLayoutHistorySnapshot({
      history: r2.history,
      beforeCards: moved2,
      afterCards: moved3,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 10_000 + 2500 + MANUAL_MERGE_WINDOW_MS + 500,
      lastManualSessionAtMs: r2.nextManualSessionAtMs,
    });
    expect(r3.recorded).toBe(true);
    expect(r3.history).toHaveLength(2);
    expect(r3.history[0].cards[0].desktopLayout.xPct).toBe(0.35);
  });

  it("一键重排紧凑布局绕过手拖合并窗口且与栈顶完全相同时自动去重", () => {
    const cInit = [makeCard("c1", 0.08, 0.12)];
    const cMoved = [makeCard("c1", 0.24, 0.18)];
    const r1 = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: cInit,
      afterCards: cMoved,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 1000,
    });
    expect(r1.history).toHaveLength(1);

    const cCompact = [makeCard("c1", 0.5, 0.02)];
    const r2 = appendLayoutHistorySnapshot({
      history: r1.history,
      beforeCards: cMoved,
      afterCards: cCompact,
      reason: "compact_bento",
      viewport: VP,
      nowMs: 2500,
      lastManualSessionAtMs: r1.nextManualSessionAtMs,
    });
    expect(r2.recorded).toBe(true);
    expect(r2.history).toHaveLength(2);
    expect(r2.history[0].label).toBe("重排紧凑布局前");

    // 若再次传入与栈顶完全相同的布局快照，自动去重
    const rDup = appendLayoutHistorySnapshot({
      history: r2.history,
      beforeCards: cMoved,
      afterCards: cCompact,
      reason: "compact_bento",
      viewport: VP,
      nowMs: 4000,
    });
    expect(rDup.recorded).toBe(false);
    expect(rDup.history).toHaveLength(2);
  });

  it("超过 20 条上限时优先保留收藏记录并裁剪最旧的未收藏记录", () => {
    let history: LayoutHistoryEntry[] = [
      {
        ...createLayoutSnapshotEntry(
          [makeCard("pinned", 0.05, 0.05)],
          "manual_save",
          VP,
          100,
        ),
        pinned: true,
      },
    ];
    for (let i = 1; i <= MAX_LAYOUT_HISTORY + 5; i += 1) {
      const before = [makeCard("c1", (i % 10) * 0.05, 0.1)];
      const after = [makeCard("c1", ((i + 1) % 10) * 0.05, 0.3)];
      history = appendLayoutHistorySnapshot({
        history,
        beforeCards: before,
        afterCards: after,
        reason: "compact_bento",
        viewport: VP,
        nowMs: 1000 + i * 10000,
      }).history;
    }

    expect(history).toHaveLength(MAX_LAYOUT_HISTORY);
    expect(history.some((e) => e.pinned)).toBe(true);
  });

  it("恢复布局时只还原几何坐标与显隐折叠状态，绝不回滚卡片内部业务数据", () => {
    const oldCardA = makeCard("c1", 0.02, 0.03, 880, 960, "桌面快捷整理");
    const deletedOld = makeCard("deleted-1", 0.6, 0.2, 320, 280);
    const snapshot = createLayoutSnapshotEntry(
      [oldCardA, deletedOld],
      "compact_bento",
      VP,
      1000,
    );

    const modifiedCardA: CardInstance = {
      ...oldCardA,
      desktopLayout: { xPct: 0.55, yPct: 0.4, width: 420, height: 320 },
      collapsed: true,
      items: [
        {
          id: "new-item-must-keep",
          type: "url",
          title: "恢复布局后仍必须保留的新条目",
          url: "https://keep.example.com",
          createdAt: "2026-12-03T12:00:00.000Z",
          updatedAt: "2026-12-03T12:00:00.000Z",
        },
      ],
    };
    // 快照之后新建的卡片放在 (0.02, 0.03) 与恢复出来的 c1 重叠
    const postNewCard = makeCard("new-after", 0.02, 0.03, 320, 280);

    const { nextCards, restoredCount, skippedDeletedCount } =
      restoreCardsFromLayoutSnapshot([modifiedCardA, postNewCard], snapshot);

    expect(restoredCount).toBe(1);
    expect(skippedDeletedCount).toBe(1);
    const restoredA = nextCards.find((c) => c.id === "c1")!;
    expect(restoredA.desktopLayout).toEqual(oldCardA.desktopLayout);
    expect(restoredA.collapsed).toBe(false);
    // 业务条目保留不回滚
    expect(restoredA.items[0].title).toBe("恢复布局后仍必须保留的新条目");

    // 快照之后新建卡片被自动避让出 c1 区域
    const keptNew = nextCards.find((c) => c.id === "new-after")!;
    expect(keptNew.desktopLayout.xPct).toBeGreaterThan(0.4);
  });
});
