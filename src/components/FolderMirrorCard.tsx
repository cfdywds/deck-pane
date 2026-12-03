// 文件夹镜像卡片：绑定本地目录路径并提供打开目录与打开终端快捷操作
import { useEffect, useRef, useState } from "react";
import { launchTool } from "../shared/ipc";
import { openFolderOrTerminal } from "../shared/ipc";
import type { CardInstance } from "../shared/types";
import type { CardItem } from "../shared/types";
import type { DesktopRect } from "../shared/types";
import { NATIVE_FILE_DROP_EVENT } from "../shared/useNativeFileDrop";
import type { NativeFileDropDetail } from "../shared/useNativeFileDrop";
import { CardShell } from "./CardShell";
import { EntryRow } from "./EntryRow";

interface Props {
  card: CardInstance;
  layoutLocked: boolean;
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
  variant = "desktop",
  drawerAxis = "vertical",
  onMoveInDrawer,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
}: Props) {
  const [editingPath, setEditingPath] = useState(!card.mirrorFolderPath);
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
          title="修改绑定目录"
          onClick={(e) => {
            e.stopPropagation();
            setEditingPath((prev) => !prev);
          }}
          className="w-6 h-6 rounded-lg flex items-center justify-center text-[11px] td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
        >
          ✎
        </button>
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
                className="px-2.5 py-1 rounded-md bg-[var(--td-accent)] text-white text-[10px]"
              >
                保存路径
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-xl p-2.5 td-surface-item border td-border-soft space-y-2">
            <div className="flex items-start gap-2">
              <span className="text-amber-500 text-sm shrink-0">📁</span>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-medium break-all text-[var(--td-text-primary)]">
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
                className="px-2 py-1.5 rounded-lg td-surface-hover hover:td-surface-hover text-[11px] font-medium text-[var(--td-text-primary)]"
              >
                打开文件夹
              </button>
              <button
                type="button"
                onClick={() =>
                  card.mirrorFolderPath &&
                  openFolderOrTerminal(card.mirrorFolderPath, true)
                }
                className="px-2 py-1.5 rounded-lg td-surface-hover hover:td-surface-hover text-[11px] font-mono text-[var(--td-text-primary)]"
              >
                &gt;_ 在终端打开
              </button>
            </div>
          </div>
        )}

        {card.items.length > 0 && (
          <div className="space-y-1.5">
            {card.items.map((item) => (
              <EntryRow
                key={item.id}
                item={item}
                onLaunch={handleLaunch}
                onOpenTerminal={(p) => openFolderOrTerminal(p, true)}
                onCopyVault={() => {}}
              />
            ))}
          </div>
        )}
      </div>
    </CardShell>
  );
}
