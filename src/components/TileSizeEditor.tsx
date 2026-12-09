// 卡片级磁贴尺寸编辑器：滑杆 + 预设 + 恢复默认，供卡片设置弹窗复用
import type { OrganizerTileSize } from "../shared/types";
import {
  DEFAULT_ORGANIZER_TILE_SIZE,
  ORGANIZER_FLOW_PRESETS,
  ORGANIZER_FLOW_SIZE_RANGE,
  ORGANIZER_GRID_PRESETS,
  ORGANIZER_GRID_SIZE_RANGE,
  clampOrganizerTileSize,
  resolveFlowTileMetrics,
  resolveGridTileMetrics,
} from "../shared/metroTileStyle";
import type { OrganizerTileSizePreset } from "../shared/metroTileStyle";

interface TileSizeEditorProps {
  value?: OrganizerTileSize;
  onChange: (next: OrganizerTileSize) => void;
}

interface RangeRowProps {
  label: string;
  minWidth: number;
  height: number;
  range: { min: number; max: number; step: number };
  presets: OrganizerTileSizePreset[];
  value: number;
  testId: string;
  onChange: (next: number) => void;
}

/** 单组尺寸滑杆：数值徽标 + 滑杆 + 预设档位 */
function RangeRow({
  label,
  minWidth,
  height,
  range,
  presets,
  value,
  testId,
  onChange,
}: RangeRowProps) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[var(--td-text-muted)]">{label}</span>
        <span className="font-mono text-[10px] text-[var(--td-text-primary)]">
          {minWidth} × {height} px
        </span>
      </div>
      <input
        type="range"
        aria-label={label}
        data-testid={`${testId}-slider`}
        min={range.min}
        max={range.max}
        step={range.step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[var(--td-accent)]"
      />
      <div className="flex items-center gap-1">
        {presets.map((preset) => (
          <button
            key={preset.value}
            type="button"
            data-testid={`${testId}-preset-${preset.value}`}
            onClick={() => onChange(preset.value)}
            className={`flex-1 py-0.5 rounded-md border td-border-soft text-[10px] ${
              value === preset.value
                ? "bg-[var(--td-accent)] text-white"
                : "td-surface-hover text-[var(--td-text-primary)]"
            }`}
          >
            {preset.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * 磁贴尺寸编辑器：磁贴流与方格墙各自一条滑杆，带预设档位与恢复默认
 */
export function TileSizeEditor({ value, onChange }: TileSizeEditorProps) {
  const size = clampOrganizerTileSize(value);
  const flow = resolveFlowTileMetrics(size.flow);
  const grid = resolveGridTileMetrics(size.grid);
  const isDefault =
    size.flow === DEFAULT_ORGANIZER_TILE_SIZE.flow &&
    size.grid === DEFAULT_ORGANIZER_TILE_SIZE.grid;

  return (
    <div className="space-y-2.5 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">磁贴尺寸</span>
        <button
          type="button"
          disabled={isDefault}
          data-testid="card-tile-size-reset"
          onClick={() => onChange({ ...DEFAULT_ORGANIZER_TILE_SIZE })}
          className="px-1.5 py-0.5 rounded-md border td-border-soft td-surface-hover text-[10px] disabled:opacity-45"
        >
          恢复默认
        </button>
      </div>

      <RangeRow
        label="磁贴流（横向）"
        minWidth={flow.minWidth}
        height={flow.height}
        range={ORGANIZER_FLOW_SIZE_RANGE}
        presets={ORGANIZER_FLOW_PRESETS}
        value={size.flow}
        testId="tile-flow"
        onChange={(next) => onChange({ ...size, flow: next })}
      />

      <RangeRow
        label="方格墙（矩阵）"
        minWidth={grid.minWidth}
        height={grid.height}
        range={ORGANIZER_GRID_SIZE_RANGE}
        presets={ORGANIZER_GRID_PRESETS}
        value={size.grid}
        testId="tile-grid"
        onChange={(next) => onChange({ ...size, grid: next })}
      />
    </div>
  );
}
