// 通用容器卡片：承载异构条目，支持拖拽文件/目录/URL 自动生成条目与 + 弹窗添加
import { useEffect, useRef, useState } from "react";
import { copyVaultSecretAndScheduleClear } from "../shared/ipc";
import { fetchUrlMetadata } from "../shared/ipc";
import { launchTool } from "../shared/ipc";
import { openFolderOrTerminal } from "../shared/ipc";
import type { CardInstance } from "../shared/types";
import type { CardItem } from "../shared/types";
import type { DesktopRect } from "../shared/types";
import { NATIVE_DRAG_HOVER_EVENT } from "../shared/useNativeFileDrop";
import { NATIVE_FILE_DROP_EVENT } from "../shared/useNativeFileDrop";
import type { NativeDragHoverDetail } from "../shared/useNativeFileDrop";
import type { NativeFileDropDetail } from "../shared/useNativeFileDrop";
import { AddEntryPopover } from "./AddEntryPopover";
import { CardShell } from "./CardShell";
import { CardSettingsModal } from "./CardSettingsModal";
import { TileGrid, TileViewToggle } from "./TileGrid";
import type { TileView } from "./TileGrid";

interface Props {
  card: CardInstance;
  layoutLocked: boolean;
  singleClickOpen?: boolean;
  variant?: "desktop" | "drawer";
  drawerAxis?: "vertical" | "horizontal";
  onMoveInDrawer?: (direction: -1 | 1) => void;
  onModalOpenChange?: (open: boolean) => void;
  onUpdateCard: (next: CardInstance) => void;
  onUpdateLayout: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard: (cardId: string) => void;
}

const TOOL_EXT_PATTERN = /\.(exe|bat|cmd|ps1|sh)$/i;
const SCRIPT_EXT_PATTERN = /\.(bat|cmd|ps1|sh)$/i;

/**
 * 判断拖拽文本是否为 HTTP/HTTPS 网页地址
 */
function isHttpUrl(raw: string): boolean {
  return /^https?:\/\/\S+/i.test(raw.trim());
}

/**
 * 通用异构条目容器卡片
 */
export function ContainerCard({
  card,
  layoutLocked,
  singleClickOpen = false,
  variant = "desktop",
  drawerAxis = "vertical",
  onMoveInDrawer,
  onModalOpenChange,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
}: Props) {
  const [addOpen, setAddOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 视图形态存在卡片配置里，缺省为磁贴流
  const tileView: TileView =
    card.pluginConfig?.tileView === "grid" ? "grid" : "flow";
  const [dragOver, setDragOver] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const cardRef = useRef(card);
  cardRef.current = card;
  const onUpdateCardRef = useRef(onUpdateCard);
  onUpdateCardRef.current = onUpdateCard;

  useEffect(() => {
    const handleHover = (evt: Event) => {
      const detail = (evt as CustomEvent<NativeDragHoverDetail>).detail;
      setDragOver(detail?.cardId === card.id);
    };
    const handleNativeDrop = (evt: Event) => {
      const detail = (evt as CustomEvent<NativeFileDropDetail>).detail;
      if (!detail || detail.cardId !== card.id || detail.items.length === 0) {
        return;
      }
      setDragOver(false);
      const now = new Date().toISOString();
      const created: CardItem[] = detail.items.map((item) => {
        const id = `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        if (item.isDir || item.kind === "folder") {
          return {
            id,
            type: "folder",
            title: item.name,
            targetPath: item.path,
            createdAt: now,
            updatedAt: now,
          };
        }
        if (item.kind === "tool") {
          return {
            id,
            type: "tool",
            title: item.name,
            toolConfig: {
              path: item.path,
              subtype: item.subtype === "script" ? "script" : "exe",
            },
            createdAt: now,
            updatedAt: now,
          };
        }
        return {
          id,
          type: "file",
          title: item.name,
          targetPath: item.path,
          createdAt: now,
          updatedAt: now,
        };
      });
      const latest = cardRef.current;
      onUpdateCardRef.current({
        ...latest,
        items: [...latest.items, ...created],
      });
    };

    window.addEventListener(NATIVE_DRAG_HOVER_EVENT, handleHover);
    window.addEventListener(NATIVE_FILE_DROP_EVENT, handleNativeDrop);
    return () => {
      window.removeEventListener(NATIVE_DRAG_HOVER_EVENT, handleHover);
      window.removeEventListener(NATIVE_FILE_DROP_EVENT, handleNativeDrop);
    };
  }, [card.id]);

  const setAddModalOpen = (next: boolean) => {
    setAddOpen(next);
    onModalOpenChange?.(next);
  };

  const appendItems = (incoming: CardItem[]) => {
    if (incoming.length === 0) {
      return;
    }
    onUpdateCard({
      ...card,
      items: [...card.items, ...incoming],
    });
  };

  const handleLaunchItem = async (item: CardItem) => {
    if (item.type === "tool" && item.toolConfig?.path) {
      await launchTool({
        path: item.toolConfig.path,
        args: item.toolConfig.args,
        workingDir: item.toolConfig.workingDir,
        silent: item.toolConfig.silent,
      });
      return;
    }
    if (item.type === "folder" && item.targetPath) {
      await openFolderOrTerminal(item.targetPath, false);
      return;
    }
    if (item.type === "file" && item.targetPath) {
      await launchTool({ path: item.targetPath });
      return;
    }
    if (item.type === "url" && item.url) {
      await launchTool({ path: item.url });
    }
  };

  const handleCopyVault = async (vaultId: string) => {
    try {
      await copyVaultSecretAndScheduleClear(vaultId);
      setStatusNotice("凭据已复制，30 秒后自动清空剪贴板");
      window.setTimeout(() => setStatusNotice(null), 3000);
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : "复制失败");
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);

    const now = new Date().toISOString();
    const created: CardItem[] = [];

    const uriText =
      e.dataTransfer.getData("text/uri-list") ||
      e.dataTransfer.getData("text/plain");
    if (uriText && isHttpUrl(uriText)) {
      const cleanUrl = uriText.trim().split(/\s+/)[0];
      let title = cleanUrl;
      try {
        const meta = await fetchUrlMetadata(cleanUrl);
        if (meta.title) {
          title = meta.title;
        }
      } catch {
        // 抓取元数据失败时保留 URL 作为标题
      }
      created.push({
        id: `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: "url",
        title,
        subtitle: cleanUrl,
        url: cleanUrl,
        createdAt: now,
        updatedAt: now,
      });
      appendItems(created);
      return;
    }

    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) {
      for (const file of files) {
        const fileWithPath = file as File & { path?: string };
        const fullPath = fileWithPath.path ?? file.name;
        const id = `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        if (TOOL_EXT_PATTERN.test(fullPath)) {
          created.push({
            id,
            type: "tool",
            title: file.name,
            toolConfig: {
              path: fullPath,
              subtype: SCRIPT_EXT_PATTERN.test(fullPath) ? "script" : "exe",
            },
            createdAt: now,
            updatedAt: now,
          });
        } else {
          created.push({
            id,
            type: "file",
            title: file.name,
            targetPath: fullPath,
            createdAt: now,
            updatedAt: now,
          });
        }
      }
      appendItems(created);
      return;
    }

    if (uriText && uriText.trim()) {
      const pathText = uriText.trim();
      const baseName = pathText.split(/[\\/]/).filter(Boolean).pop() ?? pathText;
      created.push({
        id: `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: TOOL_EXT_PATTERN.test(pathText) ? "tool" : "file",
        title: baseName,
        targetPath: pathText,
        toolConfig: TOOL_EXT_PATTERN.test(pathText)
          ? {
              path: pathText,
              subtype: SCRIPT_EXT_PATTERN.test(pathText) ? "script" : "exe",
            }
          : undefined,
        createdAt: now,
        updatedAt: now,
      });
      appendItems(created);
    }
  };

  return (
    <>
      <CardShell
        card={card}
        layoutLocked={layoutLocked}
        variant={variant}
        drawerAxis={drawerAxis}
        onMoveInDrawer={onMoveInDrawer}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
        extraHeaderActions={
          <button
            type="button"
            title="卡片设置"
            onClick={(e) => {
              e.stopPropagation();
              setSettingsOpen(true);
              onModalOpenChange?.(true);
            }}
            className="w-6 h-6 rounded-lg flex items-center justify-center text-xs td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
          >
            ⚙
          </button>
        }
      >
        <div
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          className={`min-h-full space-y-1.5 rounded-xl transition ${
            dragOver ? "ring-2 ring-[var(--td-accent)] td-surface-item p-1" : ""
          }`}
        >
          {statusNotice && (
            <div className="px-2 py-1 rounded-lg bg-emerald-500/15 text-emerald-700 text-[10px]">
              {statusNotice}
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="px-0.5 text-[10px] text-[var(--td-text-muted)]">
                {card.items.length} 个条目
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="container-add-entry"
                  onClick={() => setAddModalOpen(true)}
                  className="td-surface-tab inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px]"
                >
                  ＋ 添加条目
                </button>
                <TileViewToggle
                  value={tileView}
                  onChange={(next) =>
                    onUpdateCard({
                      ...card,
                      pluginConfig: {
                        ...(card.pluginConfig ?? {}),
                        tileView: next,
                      },
                    })
                  }
                />
              </div>
            </div>

            {card.items.length === 0 ? (
              <div className="h-28 flex flex-col items-center justify-center text-center px-3 text-[11px] text-[var(--td-text-muted)] border border-dashed td-border-soft rounded-xl">
                <span>暂无条目</span>
                <span className="text-[10px] mt-1">
                  拖拽文件、目录或网址到此处，或点击「＋ 添加条目」
                </span>
              </div>
            ) : (
              <TileGrid
                items={card.items}
                tileView={tileView}
                tileSize={card.tileSize}
                singleClickOpen={singleClickOpen}
                onLaunch={handleLaunchItem}
                onOpenTerminal={(path) => openFolderOrTerminal(path, true)}
                onCopyVault={handleCopyVault}
                onRemove={(itemId) =>
                  onUpdateCard({
                    ...card,
                    items: card.items.filter((i) => i.id !== itemId),
                  })
                }
              />
            )}
          </div>
        </div>
      </CardShell>

      <AddEntryPopover
        open={addOpen}
        onAddItem={(newItem) => appendItems([newItem])}
        onClose={() => setAddModalOpen(false)}
      />

      {settingsOpen && (
        <CardSettingsModal
          card={card}
          withTileSize
          onClose={() => {
            setSettingsOpen(false);
            onModalOpenChange?.(false);
          }}
          onChange={(patch) => onUpdateCard({ ...card, ...patch })}
        />
      )}
    </>
  );
}
