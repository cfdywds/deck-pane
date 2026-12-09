// 卡片条目网格与视图切换：磁贴流（宽条目）与方格墙（方形磁贴）共用一套尺寸指标
import { LayoutGrid, Rows3 } from "lucide-react";
import type { CardItem, OrganizerTileSize } from "../shared/types";
import {
  clampOrganizerTileSize,
  resolveFlowTileMetrics,
  resolveGridTileMetrics,
} from "../shared/metroTileStyle";
import { EntryRow } from "./EntryRow";

export type TileView = "flow" | "grid";

interface TileGridProps {
  items: CardItem[];
  tileView?: TileView;
  tileSize?: OrganizerTileSize;
  singleClickOpen?: boolean;
  onLaunch: (item: CardItem) => void;
  onOpenTerminal: (path: string) => void;
  onCopyVault: (vaultId: string) => void;
  onRemove?: (itemId: string) => void;
  onNativeContextMenuExecuted?: (item: CardItem) => void;
}

/**
 * 按磁贴流 / 方格墙渲染卡片条目，列宽与间距随卡片尺寸指标缩放
 */
export function TileGrid({
  items,
  tileView = "flow",
  tileSize,
  singleClickOpen = false,
  onLaunch,
  onOpenTerminal,
  onCopyVault,
  onRemove,
  onNativeContextMenuExecuted,
}: TileGridProps) {
  const size = clampOrganizerTileSize(tileSize);
  const metrics =
    tileView === "grid"
      ? resolveGridTileMetrics(size.grid)
      : resolveFlowTileMetrics(size.flow);

  return (
    <div
      data-metro-view={tileView}
      data-metro-size={String(metrics.minWidth)}
      style={{
        gridTemplateColumns: `repeat(auto-fill, minmax(min(${metrics.minWidth}px, 100%), 1fr))`,
        gap: `${metrics.gap}px`,
      }}
      className="grid"
    >
      {items.map((item) => (
        <EntryRow
          key={item.id}
          item={item}
          tileView={tileView}
          tileSize={size}
          singleClickOpen={singleClickOpen}
          onLaunch={onLaunch}
          onOpenTerminal={onOpenTerminal}
          onCopyVault={onCopyVault}
          onRemove={onRemove}
          onNativeContextMenuExecuted={onNativeContextMenuExecuted}
        />
      ))}
    </div>
  );
}

interface TileViewToggleProps {
  value: TileView;
  onChange: (next: TileView) => void;
}

/**
 * 磁贴流 / 方格墙切换按钮，与桌面整理卡保持一致的交互
 */
export function TileViewToggle({ value, onChange }: TileViewToggleProps) {
  return (
    <button
      type="button"
      data-testid="tile-view-toggle"
      title={value === "flow" ? "切换为方格墙" : "切换为磁贴流"}
      onClick={() => onChange(value === "flow" ? "grid" : "flow")}
      className="td-surface-tab inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px]"
    >
      {value === "flow" ? (
        <>
          <LayoutGrid size={11} aria-hidden="true" />
          <span>方格墙</span>
        </>
      ) : (
        <>
          <Rows3 size={11} aria-hidden="true" />
          <span>磁贴流</span>
        </>
      )}
    </button>
  );
}
