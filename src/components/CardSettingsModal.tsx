// 卡片设置弹窗：插件 configSchema + 磁贴尺寸 + 尺寸预览，修改即时生效（无需保存）
import { useEffect, useRef, useState } from "react";
import type { SchemaField } from "../shared/types";
import type { CardInstance, OrganizerTileSize } from "../shared/types";
import { SchemaForm } from "../shared/schemaForm";
import {
  clampOrganizerTileSize,
  resolveFlowTileMetrics,
  resolveGridTileMetrics,
} from "../shared/metroTileStyle";
import { TileSizeEditor } from "./TileSizeEditor";

interface Props {
  card: CardInstance;
  /** 插件声明的配置 schema；为空则不渲染配置区 */
  schema?: Record<string, SchemaField>;
  /** 是否渲染磁贴尺寸编辑与预览（仅磁贴类卡片） */
  withTileSize?: boolean;
  onClose: () => void;
  onChange: (patch: Pick<CardInstance, "pluginConfig" | "tileSize">) => void;
}

/** 修改后的落盘防抖间隔，避免拖动滑杆时高频写盘 */
const PATCH_DEBOUNCE_MS = 150;
/** 旧全局设置中磁贴流样例的缩放比例 */
const FLOW_PREVIEW_SCALE = 0.72;
/** 旧全局设置中方格墙样例的缩放比例 */
const GRID_PREVIEW_SCALE = 0.64;
/** 预览区可用内宽，尺寸过大时用于等比收窄 */
const PREVIEW_INNER_WIDTH = 248;

/**
 * 卡片统一设置面板：配置表单 + 磁贴尺寸 + 尺寸预览，改动即时回写卡片
 */
export function CardSettingsModal({
  card,
  schema,
  withTileSize = false,
  onClose,
  onChange,
}: Props) {
  const [configDraft, setConfigDraft] = useState<Record<string, unknown>>(
    card.pluginConfig ?? {},
  );
  const [tileSizeDraft, setTileSizeDraft] = useState<OrganizerTileSize>(
    clampOrganizerTileSize(card.tileSize),
  );
  const pendingRef = useRef<Pick<
    CardInstance,
    "pluginConfig" | "tileSize"
  > | null>(null);
  const timerRef = useRef<number | null>(null);

  const hasSchema = Boolean(schema && Object.keys(schema).length > 0);

  const flush = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (pending) {
      onChange(pending);
    }
  };

  const queuePatch = (next: Pick<CardInstance, "pluginConfig" | "tileSize">) => {
    pendingRef.current = next;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(flush, PATCH_DEBOUNCE_MS);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const buildPatch = (
    nextConfig: Record<string, unknown>,
    nextTile: OrganizerTileSize,
  ): Pick<CardInstance, "pluginConfig" | "tileSize"> => ({
    pluginConfig: hasSchema ? nextConfig : card.pluginConfig,
    tileSize: withTileSize ? clampOrganizerTileSize(nextTile) : card.tileSize,
  });

  const handleConfigChange = (next: Record<string, unknown>) => {
    setConfigDraft(next);
    queuePatch(buildPatch(next, tileSizeDraft));
  };

  const handleTileSizeChange = (next: OrganizerTileSize) => {
    setTileSizeDraft(next);
    queuePatch(buildPatch(configDraft, next));
  };

  const handleClose = () => {
    flush();
    onClose();
  };

  const flow = resolveFlowTileMetrics(tileSizeDraft.flow);
  const grid = resolveGridTileMetrics(tileSizeDraft.grid);
  // 沿用旧全局设置的样例比例：磁贴流 0.72、方格墙 0.64
  const flowPreviewWidth = flow.minWidth * FLOW_PREVIEW_SCALE;
  const gridPreviewWidth = grid.minWidth * GRID_PREVIEW_SCALE;
  // 大尺寸时等比收窄，保证两个样例并排不溢出弹窗
  const previewFit = Math.min(
    1,
    PREVIEW_INNER_WIDTH / (flowPreviewWidth + gridPreviewWidth + 16),
  );

  return (
    <div
      data-hit-region="modal"
      onClick={handleClose}
      className="fixed inset-0 z-50 flex items-center justify-center td-backdrop p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-80 rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 space-y-3 text-[var(--td-text-primary)]"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">{card.title} · 设置</h3>
          <button
            type="button"
            onClick={handleClose}
            className="w-6 h-6 rounded-lg hover:td-surface-hover text-xs"
          >
            ×
          </button>
        </div>

        {hasSchema && schema && (
          <SchemaForm
            schema={schema}
            value={configDraft}
            onChange={handleConfigChange}
          />
        )}

        {withTileSize && (
          <>
            <div className="rounded-xl border td-border-soft td-surface-item p-2.5">
              <TileSizeEditor
                value={tileSizeDraft}
                onChange={handleTileSizeChange}
              />
            </div>

            <div className="rounded-xl border td-border-soft td-surface-item p-2.5 space-y-1.5">
              <div className="text-[10px] text-[var(--td-text-muted)]">
                尺寸预览
              </div>
              <div className="flex items-end justify-center gap-4 py-1">
                <div
                  data-testid="tile-size-preview-flow"
                  style={{
                    width: Math.round(flowPreviewWidth * previewFit),
                    height: Math.round(flow.height * FLOW_PREVIEW_SCALE * previewFit),
                  }}
                  className="flex items-center gap-1.5 rounded-[10px] border border-slate-300 bg-white px-2 text-slate-800 shadow-sm"
                >
                  <span className="h-[18px] w-[18px] shrink-0 rounded-md border border-blue-500/20 bg-blue-500/10" />
                  <span className="truncate text-[9px] font-semibold">
                    示例磁贴
                  </span>
                </div>
                <div
                  data-testid="tile-size-preview-grid"
                  style={{
                    width: Math.round(gridPreviewWidth * previewFit),
                    height: Math.round(grid.height * GRID_PREVIEW_SCALE * previewFit),
                  }}
                  className="flex flex-col justify-between rounded-[10px] border border-slate-300 bg-white p-1.5 text-slate-800 shadow-sm"
                >
                  <span className="h-[18px] w-[18px] rounded-md border border-blue-500/20 bg-blue-500/10" />
                  <span className="truncate text-[8.5px] font-semibold">
                    示例方格
                  </span>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
