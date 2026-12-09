// 文件夹镜像卡片：绑定本地目录路径并提供 Metro 主磁贴与高密度条目视图
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { launchTool } from "../shared/ipc";
import { openFolderOrTerminal } from "../shared/ipc";
import {
  METRO_TONE_RGB,
} from "../shared/metroTileStyle";
import { openDeckContextMenu } from "../shared/nativeContextMenu";
import type { CardInstance } from "../shared/types";
import type { CardItem } from "../shared/types";
import type { DesktopRect } from "../shared/types";
import { NATIVE_FILE_DROP_EVENT } from "../shared/useNativeFileDrop";
import type { NativeFileDropDetail } from "../shared/useNativeFileDrop";
import { CardShell } from "./CardShell";
import { CardSettingsModal } from "./CardSettingsModal";
import { MetroTileIcon } from "./MetroTileIcon";
import { TileGrid, TileViewToggle } from "./TileGrid";
import type { TileView } from "./TileGrid";

interface Props {
  card: CardInstance;
  layoutLocked: boolean;
  singleClickOpen?: boolean;
  variant?: "desktop" | "drawer";
  drawerAxis?: "vertical" | "horizontal";
  onMoveInDrawer?: (direction: -1 | 1) => void;
  onUpdateCard: (next: CardInstance) => void;
  onUpdateLayout: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard: (cardId: string) => void;
}

/**
 * 文件夹镜像卡片：展示绑定目录路径与快速进入目录/终端按钮
 */
export function FolderMirrorCard({
  card,
  layoutLocked,
  singleClickOpen = false,
  variant = "desktop",
  drawerAxis = "vertical",
  onMoveInDrawer,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
}: Props) {
  const [editingPath, setEditingPath] = useState(!card.mirrorFolderPath);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 视图形态存在卡片配置里，缺省为磁贴流
  const tileView: TileView =
    card.pluginConfig?.tileView === "grid" ? "grid" : "flow";
  const [pathDraft, setPathDraft] = useState(card.mirrorFolderPath ?? "");
  const cardRef = useRef(card);
  cardRef.current = card;
  const onUpdateCardRef = useRef(onUpdateCard);
  onUpdateCardRef.current = onUpdateCard;

  useEffect(() => {
    setPathDraft(card.mirrorFolderPath ?? "");
  }, [card.mirrorFolderPath]);

  useEffect(() => {
    const handleNativeDrop = (evt: Event) => {
      const detail = (evt as CustomEvent<NativeFileDropDetail>).detail;
      if (!detail || detail.cardId !== card.id) {
        return;
      }
      const firstDir = detail.items.find((item) => item.isDir || item.kind === "folder");
      if (!firstDir) {
        return;
      }
      setPathDraft(firstDir.path);
      setEditingPath(false);
      onUpdateCardRef.current({
        ...cardRef.current,
        mirrorFolderPath: firstDir.path,
      });
    };
    window.addEventListener(NATIVE_FILE_DROP_EVENT, handleNativeDrop);
    return () => {
      window.removeEventListener(NATIVE_FILE_DROP_EVENT, handleNativeDrop);
    };
  }, [card.id]);

  const saveFolderPath = () => {
    const trimmed = pathDraft.trim();
    onUpdateCard({
      ...card,
      mirrorFolderPath: trimmed || undefined,
    });
    if (trimmed) {
      setEditingPath(false);
    }
  };

  const handleLaunch = async (item: CardItem) => {
    if (item.targetPath) {
      await launchTool({ path: item.targetPath });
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
        <>
          <button
            type="button"
            title="修改绑定目录"
            onClick={(e) => {
              e.stopPropagation();
              setEditingPath((prev) => !prev);
            }}
            className="w-6 h-6 rounded-lg flex items-center justify-center text-[11px] td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
          >
            ✎
          </button>
          <button
            type="button"
            title="卡片设置"
            onClick={(e) => {
              e.stopPropagation();
              setSettingsOpen(true);
            }}
            className="w-6 h-6 rounded-lg flex items-center justify-center text-xs td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
          >
            ⚙
          </button>
        </>
      }
    >
      <div className="space-y-2.5">
        {editingPath ? (
          <div className="space-y-1.5 rounded-xl p-2.5 td-surface-item border td-border-soft">
            <div className="text-[10px] text-[var(--td-text-muted)]">
              绑定本地文件夹路径
            </div>
            <input
              type="text"
              value={pathDraft}
              onChange={(e) => setPathDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  saveFolderPath();
                }
              }}
              placeholder="例如：D:\\Projects\\deck-pane"
              className="w-full rounded-lg px-2 py-1 text-xs border td-border-soft td-input-surface text-slate-900"
            />
            <div className="flex justify-end gap-1.5">
              {card.mirrorFolderPath && (
                <button
                  type="button"
                  onClick={() => {
                    setPathDraft(card.mirrorFolderPath ?? "");
                    setEditingPath(false);
                  }}
                  className="px-2 py-1 rounded-md td-surface-hover text-[10px]"
                >
                  取消
                </button>
              )}
              <button
                type="button"
                onClick={saveFolderPath}
                className="px-2.5 py-1 rounded-md bg-[var(--td-accent)] text-white text-[10px] hover:brightness-110 active:scale-[0.98] transition"
              >
                保存路径
              </button>
            </div>
          </div>
        ) : (
          <div
            style={{ "--tile-rgb": METRO_TONE_RGB.folder } as CSSProperties}
            onContextMenu={(e) => {
              if (!card.mirrorFolderPath) {
                return;
              }
              e.preventDefault();
              e.stopPropagation();
              openDeckContextMenu({
                kind: "local-path",
                path: card.mirrorFolderPath,
                x: e.clientX,
                y: e.clientY,
                isDir: true,
                title: card.title,
                shiftKey: e.shiftKey,
              });
            }}
            className="td-metro-entry td-metro-tile-folder p-2 space-y-2"
          >
            <div className="flex items-start gap-2 min-w-0">
              <span className="w-7 h-7 td-metro-entry-icon td-metro-entry-icon-folder flex items-center justify-center shrink-0">
                <MetroTileIcon kind="folder" size={15} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--td-text-muted)]">
                    镜像目录
                  </span>
                  <span className="px-1 py-[1px] text-[9px] font-mono font-bold leading-none shrink-0 td-metro-entry-badge">
                    DIR
                  </span>
                </div>
                <div className="text-[11px] font-semibold break-all leading-snug text-[var(--td-text-primary)] mt-0.5">
                  {card.mirrorFolderPath}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() =>
                  card.mirrorFolderPath &&
                  openFolderOrTerminal(card.mirrorFolderPath, false)
                }
                className="td-metro-mirror-btn px-2 py-1 text-[11px] font-semibold"
              >
                打开文件夹
              </button>
              <button
                type="button"
                onClick={() =>
                  card.mirrorFolderPath &&
                  openFolderOrTerminal(card.mirrorFolderPath, true)
                }
                className="td-metro-mirror-btn px-2 py-1 text-[11px] font-mono font-semibold"
              >
                &gt;_ 在终端打开
              </button>
            </div>
          </div>
        )}

        {card.items.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="px-0.5 text-[10px] text-[var(--td-text-muted)]">
                {card.items.length} 个条目
              </span>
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
            <TileGrid
              items={card.items}
              tileView={tileView}
              tileSize={card.tileSize}
              singleClickOpen={singleClickOpen}
              onLaunch={handleLaunch}
              onOpenTerminal={(p) => openFolderOrTerminal(p, true)}
              onCopyVault={() => {}}
            />
          </div>
        )}
      </div>
    </CardShell>

      {settingsOpen && (
        <CardSettingsModal
          card={card}
          withTileSize
          onClose={() => setSettingsOpen(false)}
          onChange={(patch) => onUpdateCard({ ...card, ...patch })}
        />
      )}
    </>
  );
}
