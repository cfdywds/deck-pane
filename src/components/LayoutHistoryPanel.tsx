// 设置中心「主题与外观」桌面布局记录面板：左侧历史记录列表（支持收藏/恢复/删除）+ 右侧按屏幕比例渲染的布局微缩图预览
import { useEffect, useMemo, useState } from "react";
import type { CardInstance, LayoutHistoryEntry } from "../shared/types";

interface Props {
  history: LayoutHistoryEntry[];
  cards: CardInstance[];
  onRestoreSnapshot: (entry: LayoutHistoryEntry) => void;
  onSaveManualSnapshot: () => void;
  onDeleteSnapshot: (id: string) => void;
  onTogglePinSnapshot: (id: string) => void;
  onClearUnpinned: () => void;
}

/** 将 ISO 时间格式化为紧凑本地月日时分秒 */
/** 快照卡片落在第几页（旧快照没有 paneLeftPct 时全部视为第 0 页） */
function pageOfSnapshotCard(
  entry: LayoutHistoryEntry,
  card: { desktopLayout: { xPct: number; page?: number } },
): number {
  if (card.desktopLayout.page !== undefined) return card.desktopLayout.page;
  const paneLeftPct = entry.paneLeftPct ?? 0;
  const pageW = Math.max(0.2, 1 - paneLeftPct);
  const left = card.desktopLayout.xPct;
  return left < paneLeftPct ? 0 : Math.max(0, Math.floor((left - paneLeftPct) / pageW));
}

/** 快照卡片在所在页内的横向占比 */
function inPageXOfSnapshotCard(
  entry: LayoutHistoryEntry,
  card: { desktopLayout: { xPct: number; page?: number } },
): number {
  if (card.desktopLayout.page !== undefined) return card.desktopLayout.xPct;
  const paneLeftPct = entry.paneLeftPct ?? 0;
  const pageW = Math.max(0.2, 1 - paneLeftPct);
  const left = card.desktopLayout.xPct;
  return left < paneLeftPct ? left : left - pageOfSnapshotCard(entry, card) * pageW;
}

function formatSnapshotTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 桌面布局历史记录：左侧列表 + 右侧比例微缩图预览
 */
export function LayoutHistoryPanel({
  history,
  cards,
  onRestoreSnapshot,
  onSaveManualSnapshot,
  onDeleteSnapshot,
  onTogglePinSnapshot,
  onClearUnpinned,
}: Props) {
  // 缩略图当前预览页（多页时只画一页，配页码点与页带）
  const [thumbPage, setThumbPage] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(
    history[0]?.id ?? null,
  );

  useEffect(() => {
    if (history.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !history.some((item) => item.id === selectedId)) {
      setSelectedId(history[0].id);
    }
  }, [history, selectedId]);

  const selectedEntry = useMemo(
    () => history.find((item) => item.id === selectedId) ?? history[0] ?? null,
    [history, selectedId],
  );

  const currentCardIds = useMemo(
    () => new Set(cards.map((c) => c.id)),
    [cards],
  );

  const unpinnedCount = history.filter((e) => !e.pinned).length;

  return (
    <div
      data-testid="layout-history-panel"
      className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-slate-900">
              桌面布局记录
            </h3>
            <span className="px-1.5 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[10px] font-mono">
              {history.length}/20
            </span>
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">
            拖动卡片、缩放或「重排紧凑布局」前自动备份原布局（连续微调自动合并，不刷屏）；恢复仅还原位置与尺寸，不影响卡片内容数据
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onSaveManualSnapshot}
            className="px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-medium hover:bg-blue-700 transition"
          >
            保存当前布局
          </button>
          <button
            type="button"
            disabled={unpinnedCount === 0}
            onClick={onClearUnpinned}
            className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-600 text-[11px] hover:bg-slate-100 disabled:opacity-45 disabled:cursor-not-allowed transition"
          >
            清空未收藏
          </button>
        </div>
      </div>

      {history.length === 0 ? (
        <div className="py-8 text-center rounded-xl border border-dashed border-slate-200 bg-white text-[11px] text-slate-400">
          暂无布局记录。在桌面上拖动卡片、调整大小或点击「重排紧凑布局」时会自动保留上一次布局，也可点击右上角「保存当前布局」。
        </div>
      ) : (
        <div className="grid grid-cols-12 gap-3 items-stretch">
          {/* 左侧记录列表 */}
          <div
            data-testid="layout-history-list"
            className="col-span-5 space-y-1.5 max-h-64 overflow-y-auto pr-1"
          >
            {history.map((entry) => {
              const selected = entry.id === selectedEntry?.id;
              const visibleCount = entry.cards.filter((c) => !c.hidden).length;
              return (
                <div
                  key={entry.id}
                  data-testid={`layout-history-item-${entry.id}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedId(entry.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedId(entry.id);
                    }
                  }}
                  className={`rounded-xl border p-2.5 cursor-pointer transition space-y-1.5 ${
                    selected
                      ? "border-blue-600 bg-white ring-2 ring-blue-100"
                      : "border-slate-200 bg-white hover:border-blue-300"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="font-semibold text-[11px] text-slate-800 truncate">
                      {entry.label}
                    </span>
                    <button
                      type="button"
                      title={entry.pinned ? "取消收藏" : "收藏保留（不被滚动清理）"}
                      aria-label={entry.pinned ? "取消收藏记录" : "收藏记录"}
                      onClick={(e) => {
                        e.stopPropagation();
                        onTogglePinSnapshot(entry.id);
                      }}
                      className={`text-xs leading-none px-1 rounded ${
                        entry.pinned
                          ? "text-amber-500"
                          : "text-slate-300 hover:text-amber-400"
                      }`}
                    >
                      {entry.pinned ? "★" : "☆"}
                    </button>
                  </div>

                  <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                    <span>{formatSnapshotTime(entry.updatedAt || entry.createdAt)}</span>
                    <span>{visibleCount} 卡</span>
                  </div>

                  <div className="flex items-center justify-end gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRestoreSnapshot(entry);
                      }}
                      className="px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 hover:bg-blue-100 text-[10px] font-medium"
                    >
                      恢复
                    </button>
                    <button
                      type="button"
                      aria-label={`删除布局记录 ${entry.label}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteSnapshot(entry.id);
                      }}
                      className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-600 hover:bg-rose-100 text-[10px]"
                    >
                      删除
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* 右侧布局微缩图预览 */}
          <div
            data-testid="layout-history-preview"
            className="col-span-7 rounded-xl border border-slate-200 bg-white p-3 flex flex-col justify-between gap-2.5"
          >
            {selectedEntry ? (
              <>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="font-semibold text-slate-800 truncate">
                    {selectedEntry.label}
                  </div>
                  <div className="text-[10px] font-mono text-slate-400 shrink-0">
                    {selectedEntry.viewport.width}×{selectedEntry.viewport.height}
                  </div>
                </div>

                {/* 比例微缩桌面画布 */}
                <div
                  data-testid="layout-history-minimap"
                  style={{
                    aspectRatio: `${selectedEntry.viewport.width} / ${selectedEntry.viewport.height}`,
                  }}
                  className="relative w-full overflow-hidden rounded-lg border border-slate-700/40 bg-gradient-to-br from-slate-800 via-slate-900 to-sky-950 shadow-inner"
                >
                    <span className="absolute right-1.5 top-1.5 z-10 rounded-full bg-slate-900/70 px-1.5 py-[1px] text-[9px] text-slate-200">
                      第 {(selectedEntry.pageCount ?? 1) > 1 ? thumbPage + 1 : 1} / {selectedEntry.pageCount ?? 1} 页
                    </span>
                  {selectedEntry.cards
                    .filter((c) => !c.hidden)
                    .filter((c) => pageOfSnapshotCard(selectedEntry, c) === thumbPage)
                    .map((cardSnap) => {
                      const vpW = Math.max(selectedEntry.viewport.width, 960);
                      const vpH = Math.max(selectedEntry.viewport.height, 640);
                      const leftPct = Math.max(
                        0,
                        Math.min(94, inPageXOfSnapshotCard(selectedEntry, cardSnap) * 100),
                      );
                      const topPct = Math.max(
                        0,
                        Math.min(92, cardSnap.desktopLayout.yPct * 100),
                      );
                      const widthPct = Math.max(
                        6,
                        Math.min(
                          100 - leftPct,
                          (cardSnap.desktopLayout.width / vpW) * 100,
                        ),
                      );
                      const rawH = cardSnap.collapsed
                        ? 44
                        : cardSnap.desktopLayout.height;
                      const heightPct = Math.max(
                        4,
                        Math.min(100 - topPct, (rawH / vpH) * 100),
                      );
                      const deleted = !currentCardIds.has(cardSnap.cardId);

                      return (
                        <div
                          key={cardSnap.cardId}
                          title={`${cardSnap.title} (${cardSnap.desktopLayout.width}×${cardSnap.desktopLayout.height})${deleted ? " · 当前已删除" : ""}`}
                          style={{
                            left: `${leftPct}%`,
                            top: `${topPct}%`,
                            width: `${widthPct}%`,
                            height: `${heightPct}%`,
                          }}
                          className={`absolute rounded-[3px] border px-1 py-0.5 flex flex-col justify-between overflow-hidden ${
                            deleted
                              ? "border-dashed border-amber-300/70 bg-amber-500/20 text-amber-100"
                              : "border-sky-200/50 bg-sky-100/20 text-white"
                          }`}
                        >
                          <div className="text-[8px] leading-tight font-medium truncate drop-shadow-sm">
                            {cardSnap.title}
                          </div>
                          {cardSnap.collapsed && (
                            <span className="text-[7px] text-sky-200/80 leading-none">
                              已折叠
                            </span>
                          )}
                        </div>
                      );
                    })}
                </div>

                {(selectedEntry.pageCount ?? 1) > 1 && (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-center gap-1.5">
                      {Array.from({ length: selectedEntry.pageCount ?? 1 }, (_, index) => (
                        <button
                          key={index}
                          type="button"
                          data-testid={`layout-history-dot-${index}`}
                          aria-label={`第 ${index + 1} 页`}
                          onClick={() => setThumbPage(index)}
                          className={`h-1.5 rounded-full transition-all ${index === Math.min(thumbPage, (selectedEntry.pageCount ?? 1) - 1) ? "w-4 bg-sky-500" : "w-1.5 bg-slate-300"}`}
                        />
                      ))}
                    </div>
                    <div className="flex gap-1">
                      {Array.from({ length: selectedEntry.pageCount ?? 1 }, (_, index) => {
                        const count = selectedEntry.cards.filter(
                          (c) => !c.hidden && pageOfSnapshotCard(selectedEntry, c) === index,
                        ).length;
                        return (
                          <div
                            key={index}
                            className={`h-2.5 flex-1 rounded-sm ${index === Math.min(thumbPage, (selectedEntry.pageCount ?? 1) - 1) ? "bg-sky-100 ring-1 ring-sky-400" : "bg-slate-100"}`}
                            title={`第 ${index + 1} 页 · ${count} 张卡`}
                          >
                            <div className="h-full rounded-sm bg-slate-400/70" style={{ width: `${Math.min(100, count * 18)}%` }} />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="text-[10px] text-slate-500 truncate">
                    共 {selectedEntry.cards.filter((c) => !c.hidden).length} 张显示卡 ·{" "}
                    {selectedEntry.cards.filter((c) => c.hidden).length} 张隐藏卡
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onDeleteSnapshot(selectedEntry.id)}
                      className="px-2.5 py-1 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 text-[11px]"
                    >
                      删除此记录
                    </button>
                    <button
                      type="button"
                      onClick={() => onRestoreSnapshot(selectedEntry)}
                      className="px-3 py-1 rounded-lg bg-blue-600 text-white hover:bg-blue-700 text-[11px] font-medium"
                    >
                      恢复此布局
                    </button>
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
