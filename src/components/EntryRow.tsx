// 卡片内部异构条目 Metro 宽磁贴渲染组件（工具、文件夹、文件、网页、随笔、保险箱引用）
import type { CSSProperties, MouseEvent } from "react";
import { resolveCardItemTileVisual } from "../shared/metroTileStyle";
import {
  openDeckContextMenu,
  resolveCardItemLocalPath,
} from "../shared/nativeContextMenu";
import { selectTileElement } from "../shared/tileSelection";
import type { CardItem } from "../shared/types";
import { MetroTileIcon } from "./MetroTileIcon";

interface Props {
  item: CardItem;
  singleClickOpen?: boolean;
  onLaunch: (item: CardItem) => void;
  onOpenTerminal: (path: string) => void;
  onCopyVault: (vaultId: string) => void;
  onRemove?: (itemId: string) => void;
  onNativeContextMenuExecuted?: (item: CardItem) => void;
}

/**
 * 按条目类型呈现差异化视觉标记与悬停快捷操作
 */
export function EntryRow({
  item,
  singleClickOpen = false,
  onLaunch,
  onOpenTerminal,
  onCopyVault,
  onRemove,
  onNativeContextMenuExecuted,
}: Props) {
  const handleActivate = () => {
    if (item.type === "vault" && item.vaultId) {
      onCopyVault(item.vaultId);
      return;
    }
    onLaunch(item);
  };

  const handleContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    selectTileElement(e.currentTarget);
    const localPath = resolveCardItemLocalPath(item);
    if (localPath) {
      e.preventDefault();
      e.stopPropagation();
      openDeckContextMenu({
        kind: "local-path",
        path: localPath,
        x: e.clientX,
        y: e.clientY,
        isDir: item.type === "folder",
        title: item.title,
        shiftKey: e.shiftKey,
        onRemove: onRemove ? () => onRemove(item.id) : undefined,
        onExecuted: () => {
          onNativeContextMenuExecuted?.(item);
        },
      });
      return;
    }

    if (item.type === "url" && item.url) {
      const targetUrl = item.url;
      e.preventDefault();
      e.stopPropagation();
      openDeckContextMenu({
        kind: "custom",
        title: item.title,
        subtitle: targetUrl,
        badge: "网址",
        iconKind: "url",
        x: e.clientX,
        y: e.clientY,
        actions: [
          {
            id: "open-url",
            label: "打开网页",
            shortcut: "Enter",
            icon: "open",
            primary: true,
            onSelect: () => onLaunch(item),
          },
          {
            id: "copy-url",
            label: "复制网址",
            icon: "link",
            feedbackText: "已复制网页地址",
            onSelect: async () => {
              await navigator.clipboard?.writeText(targetUrl);
            },
          },
          ...(onRemove
            ? [
                {
                  id: "remove-item",
                  label: "从卡片移除",
                  icon: "remove" as const,
                  danger: true,
                  feedbackText: "已从卡片移除",
                  onSelect: () => onRemove(item.id),
                },
              ]
            : []),
        ],
      });
      return;
    }

    if (item.type === "vault" && item.vaultId) {
      const targetVaultId = item.vaultId;
      e.preventDefault();
      e.stopPropagation();
      openDeckContextMenu({
        kind: "custom",
        title: item.title,
        subtitle: item.subtitle ?? "加密凭据",
        badge: "凭据",
        iconKind: "vault",
        x: e.clientX,
        y: e.clientY,
        actions: [
          {
            id: "copy-vault",
            label: "复制凭据（30s 自动清空）",
            shortcut: "Enter",
            icon: "copy",
            primary: true,
            onSelect: () => onCopyVault(targetVaultId),
          },
          ...(onRemove
            ? [
                {
                  id: "remove-item",
                  label: "从卡片移除",
                  icon: "remove" as const,
                  danger: true,
                  feedbackText: "已从卡片移除",
                  onSelect: () => onRemove(item.id),
                },
              ]
            : []),
        ],
      });
    }
  };

  const visual = resolveCardItemTileVisual(item);
  const iconShapeClass =
    visual.shape === "folder"
      ? "td-metro-entry-icon-folder"
      : visual.shape === "file"
        ? "td-metro-entry-icon-file"
        : "";
  const detailText =
    item.type === "vault"
      ? `${item.subtitle ?? ""} · ••••••••`
      : item.subtitle ??
        (item.type === "url" ? visual.metaText : undefined) ??
        item.targetPath ??
        item.toolConfig?.path ??
        visual.metaText;

  const actionTitle =
    item.type === "vault"
      ? singleClickOpen
        ? "单击复制凭据"
        : "双击复制凭据"
      : singleClickOpen
        ? "单击打开"
        : "双击打开";

  return (
    <div
      tabIndex={0}
      title={actionTitle}
      data-selectable-tile="true"
      data-metro-tone={visual.tone}
      style={{ "--tile-rgb": visual.rgb } as CSSProperties}
      onClick={(e) => {
        selectTileElement(e.currentTarget);
        if (singleClickOpen) {
          handleActivate();
        }
      }}
      onDoubleClick={!singleClickOpen ? handleActivate : undefined}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleActivate();
        }
      }}
      onContextMenu={handleContextMenu}
      className="group td-metro-entry flex items-center justify-between gap-1.5 px-2 py-1.5 cursor-pointer select-none min-w-0"
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <span
          className={`w-7 h-7 td-metro-entry-icon ${iconShapeClass} flex items-center justify-center shrink-0`}
        >
          <MetroTileIcon kind={visual.iconKind} size={15} />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-[11.5px] font-semibold leading-tight truncate text-[var(--td-text-primary)]">
              {item.title}
            </span>
            <span className="px-1.5 py-[1px] text-[9px] font-mono font-bold leading-none shrink-0 td-metro-entry-badge">
              {visual.badge}
            </span>
          </div>
          <div className="text-[10px] leading-tight truncate text-[var(--td-text-muted)] mt-0.5">
            {detailText}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {item.type === "folder" && item.targetPath && (
          <button
            type="button"
            title="在终端打开"
            onClick={(e) => {
              e.stopPropagation();
              onOpenTerminal(item.targetPath ?? "");
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="opacity-0 group-hover:opacity-100 transition-opacity px-1.5 py-0.5 rounded-lg td-surface-hover hover:td-backdrop text-[10px] font-mono text-[var(--td-text-primary)]"
          >
            &gt;_
          </button>
        )}

        {onRemove && (
          <button
            type="button"
            title="移除条目"
            onClick={(e) => {
              e.stopPropagation();
              onRemove(item.id);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            className="opacity-0 group-hover:opacity-100 transition-opacity px-1.5 py-0.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-[10px] text-rose-700"
          >
            ×
          </button>
        )}
      </div>
    </div>
  );
}
