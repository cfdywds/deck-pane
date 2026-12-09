// 卡片级磁贴尺寸编辑器：滑杆 + 预设 + 恢复默认，附带标题栏弹出入口
import { useEffect, useRef, useState } from "react";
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

interface CardTileSizeMenuProps {
  value?: OrganizerTileSize;
  onChange: (next: OrganizerTileSize) => void;
}

/**
 * 卡片标题栏的「磁贴外观」入口：按钮 + 浮层，浮层里是尺寸编辑器
 */
export function CardTileSizeMenu({ value, onChange }: CardTileSizeMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleOutsideMouseDown = (evt: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(evt.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        title="磁贴外观"
        aria-label="磁贴外观"
        data-testid="card-tile-size-toggle"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className="w-6 h-6 rounded-lg flex items-center justify-center text-xs td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
      >
        ▦
      </button>

      {open && (
        <div
          data-hit-region="modal"
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-7 z-50 w-64 rounded-xl border td-border-soft td-modal-surface shadow-xl p-3 text-[var(--td-text-primary)]"
        >
          <TileSizeEditor value={value} onChange={onChange} />
        </div>
      )}
    </div>
  );
}
