// 卡片设置弹窗：插件 configSchema + 可选的磁贴尺寸编辑，统一保存
import { useEffect, useState } from "react";
import type { SchemaField } from "../shared/types";
import type { CardInstance, OrganizerTileSize } from "../shared/types";
import { SchemaForm } from "../shared/schemaForm";
import { clampOrganizerTileSize } from "../shared/metroTileStyle";
import { TileSizeEditor } from "./TileSizeEditor";

interface Props {
  card: CardInstance;
  /** 插件声明的配置 schema；为空则不渲染配置区 */
  schema?: Record<string, SchemaField>;
  /** 是否渲染磁贴尺寸编辑（仅磁贴类卡片） */
  withTileSize?: boolean;
  onClose: () => void;
  onSave: (patch: Pick<CardInstance, "pluginConfig" | "tileSize">) => void;
}

/**
 * 卡片统一设置面板：左上标题、可选配置表单、可选磁贴尺寸、底部取消/保存
 */
export function CardSettingsModal({
  card,
  schema,
  withTileSize = false,
  onClose,
  onSave,
}: Props) {
  const [configDraft, setConfigDraft] = useState<Record<string, unknown>>(
    card.pluginConfig ?? {},
  );
  const [tileSizeDraft, setTileSizeDraft] = useState<OrganizerTileSize>(
    clampOrganizerTileSize(card.tileSize),
  );

  useEffect(() => {
    setConfigDraft(card.pluginConfig ?? {});
  }, [card.pluginConfig]);

  const hasSchema = Boolean(schema && Object.keys(schema).length > 0);

  const handleSave = () => {
    onSave({
      pluginConfig: hasSchema ? configDraft : card.pluginConfig,
      tileSize: withTileSize
        ? clampOrganizerTileSize(tileSizeDraft)
        : card.tileSize,
    });
    onClose();
  };

  return (
    <div
      data-hit-region="modal"
      onClick={onClose}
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
            onClick={onClose}
            className="w-6 h-6 rounded-lg hover:td-surface-hover text-xs"
          >
            ×
          </button>
        </div>

        {hasSchema && schema && (
          <SchemaForm
            schema={schema}
            value={configDraft}
            onChange={setConfigDraft}
          />
        )}

        {withTileSize && (
          <div className="rounded-xl border td-border-soft td-surface-item p-2.5">
            <TileSizeEditor value={tileSizeDraft} onChange={setTileSizeDraft} />
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg td-surface-hover text-xs"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="px-3 py-1.5 rounded-lg bg-[var(--td-accent)] text-white text-xs font-medium"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
