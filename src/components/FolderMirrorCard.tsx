// 文件夹镜像卡片：绑定一个或多个本地目录路径并提供快捷打开与高密度条目视图
import { useEffect, useRef, useState } from "react";
import { Plus, Settings } from "lucide-react";
import type { CSSProperties } from "react";
import { launchTool, openFolderOrTerminal, pickDirectory } from "../shared/ipc";
import { METRO_TONE_RGB } from "../shared/metroTileStyle";
import { openDeckContextMenu } from "../shared/nativeContextMenu";
import type { CardInstance, CardItem, DesktopRect } from "../shared/types";
import { NATIVE_FILE_DROP_EVENT } from "../shared/useNativeFileDrop";
import type { NativeFileDropDetail } from "../shared/useNativeFileDrop";
import { CardSettingsModal } from "./CardSettingsModal";
import { CardShell } from "./CardShell";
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
  onModalOpenChange?: (open: boolean) => void;
  onUpdateCard: (next: CardInstance) => void;
  onUpdateLayout: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard: (cardId: string) => void;
}

/** 归一化路径键用于去重比较（兼容 Windows 大小写与尾部斜杠） */
function normalizePathKey(raw: string): string {
  const unified = raw.trim().replace(/\//g, "\\");
  const stripped = unified.replace(/\\+$/, "");
  // 保留磁盘根路径如 C:\ 避免与空串混淆
  const canonical = /^[a-zA-Z]:$/.test(stripped) ? `${stripped}\\` : stripped || unified;
  return canonical.toLowerCase();
}

/** 去空并按归一化键保序去重 */
function dedupeMirrorPaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of paths) {
    const trimmed = raw.trim();
    if (!trimmed) {
      continue;
    }
    const key = normalizePathKey(trimmed);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/** 读取卡片绑定的镜像目录列表（兼容仅含 mirrorFolderPath 的历史数据） */
function getMirrorPaths(card: CardInstance): string[] {
  if (Array.isArray(card.mirrorFolderPaths) && card.mirrorFolderPaths.length > 0) {
    return dedupeMirrorPaths(card.mirrorFolderPaths);
  }
  if (card.mirrorFolderPath?.trim()) {
    return [card.mirrorFolderPath.trim()];
  }
  return [];
}

/** 提取路径末尾目录名 */
function getPathBaseName(path: string): string {
  return path.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
}

/** 构造同步写回 mirrorFolderPath 与 mirrorFolderPaths 的卡片快照 */
function buildUpdatedMirrorCard(
  latest: CardInstance,
  nextPaths: readonly string[],
  extraPatch?: Partial<CardInstance>,
): CardInstance {
  const normalized = dedupeMirrorPaths(nextPaths);
  return {
    ...latest,
    ...extraPatch,
    mirrorFolderPath: normalized[0],
    mirrorFolderPaths: normalized.length > 1 ? normalized : undefined,
  };
}

/** 提取后端/异常对象中的可读错误文本 */
function formatLaunchError(err: unknown): string {
  if (typeof err === "string" && err.trim()) {
    return err.trim();
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  return "打开失败，请检查目标路径是否可用";
}

/** 同一镜像动作按钮的最短防手抖连点窗口（ms） */
const LAUNCH_COOLDOWN_MS = 260;
/** 错误提示自动消散时长（ms） */
const ERROR_DISMISS_MS = 3500;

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
  onModalOpenChange,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
}: Props) {
  const mirrorPaths = getMirrorPaths(card);
  const [editingIndex, setEditingIndex] = useState<number | "new" | null>(() =>
    mirrorPaths.length === 0 ? "new" : null,
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pickingDir, setPickingDir] = useState(false);
  // 视图形态存在卡片配置里，缺省为磁贴流
  const tileView: TileView =
    card.pluginConfig?.tileView === "grid" ? "grid" : "flow";
  const [pathDraft, setPathDraft] = useState("");
  const [launchingKeys, setLaunchingKeys] = useState<Record<string, boolean>>({});
  const [launchErrors, setLaunchErrors] = useState<Record<string, string>>({});
  // 同步防重入集合：确保同一帧/高频连点在同一动作完成冷却前只派发一次 IPC
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const timersRef = useRef<Map<string, number>>(new Map());
  const mountedRef = useRef(true);
  const cardRef = useRef(card);
  cardRef.current = card;
  const onUpdateCardRef = useRef(onUpdateCard);
  onUpdateCardRef.current = onUpdateCard;
  const onModalOpenChangeRef = useRef(onModalOpenChange);
  onModalOpenChangeRef.current = onModalOpenChange;

  const scheduleKeyTimer = (timerKey: string, delayMs: number, fn: () => void) => {
    const prev = timersRef.current.get(timerKey);
    if (prev !== undefined) {
      window.clearTimeout(prev);
    }
    const id = window.setTimeout(() => {
      timersRef.current.delete(timerKey);
      if (mountedRef.current) {
        fn();
      }
    }, delayMs);
    timersRef.current.set(timerKey, id);
  };

  const modalOpen = settingsOpen || pickingDir;
  useEffect(() => {
    onModalOpenChange?.(modalOpen);
  }, [modalOpen, onModalOpenChange]);

  useEffect(
    () => {
      mountedRef.current = true;
      const timers = timersRef.current;
      const inFlight = inFlightKeysRef.current;
      return () => {
        mountedRef.current = false;
        for (const id of timers.values()) {
          window.clearTimeout(id);
        }
        timers.clear();
        inFlight.clear();
        onModalOpenChangeRef.current?.(false);
      };
    },
    [],
  );

  useEffect(() => {
    if (mirrorPaths.length === 0 && editingIndex === null) {
      setEditingIndex("new");
      setPathDraft("");
    }
  }, [mirrorPaths.length, editingIndex]);

  useEffect(() => {
    const handleNativeDrop = (evt: Event) => {
      const detail = (evt as CustomEvent<NativeFileDropDetail>).detail;
      if (!detail || detail.cardId !== card.id) {
        return;
      }
      const droppedDirs = detail.items
        .filter((item) => item.isDir || item.kind === "folder")
        .map((item) => item.path);
      if (droppedDirs.length === 0) {
        return;
      }
      const latest = cardRef.current;
      const merged = dedupeMirrorPaths([...getMirrorPaths(latest), ...droppedDirs]);
      setPathDraft("");
      setEditingIndex(null);
      onUpdateCardRef.current(buildUpdatedMirrorCard(latest, merged));
    };
    window.addEventListener(NATIVE_FILE_DROP_EVENT, handleNativeDrop);
    return () => {
      window.removeEventListener(NATIVE_FILE_DROP_EVENT, handleNativeDrop);
    };
  }, [card.id]);

  const startAddMirror = () => {
    if (editingIndex === "new" && mirrorPaths.length > 0) {
      setEditingIndex(null);
      setPathDraft("");
      return;
    }
    setPathDraft("");
    setEditingIndex("new");
  };

  const startEditMirror = (index: number) => {
    if (editingIndex === index) {
      setEditingIndex(null);
      setPathDraft("");
      return;
    }
    setPathDraft(mirrorPaths[index] ?? "");
    setEditingIndex(index);
  };

  const cancelEditing = () => {
    if (mirrorPaths.length === 0) {
      return;
    }
    setPathDraft("");
    setEditingIndex(null);
  };

  const handlePickDirectory = async () => {
    setPickingDir(true);
    try {
      const picked = await pickDirectory({
        title: "选择镜像文件夹",
        initialDir: pathDraft.trim() || mirrorPaths[0],
      });
      if (picked?.trim()) {
        setPathDraft(picked.trim());
      }
    } catch {
      // 取消选择或宿主目录对话框失败时保留当前草稿，不产生未处理异常
    } finally {
      setPickingDir(false);
    }
  };

  const commitDraft = () => {
    const trimmed = pathDraft.trim();
    const current = getMirrorPaths(cardRef.current);
    let nextPaths: string[];
    if (editingIndex === "new" || editingIndex === null) {
      if (!trimmed) {
        return;
      }
      nextPaths = [...current, trimmed];
    } else {
      nextPaths = [...current];
      if (trimmed) {
        nextPaths[editingIndex] = trimmed;
      } else {
        nextPaths.splice(editingIndex, 1);
      }
    }
    const normalized = dedupeMirrorPaths(nextPaths);
    const changed =
      normalized.length !== current.length ||
      normalized.some((p, idx) => p !== current[idx]);
    if (changed) {
      onUpdateCard(buildUpdatedMirrorCard(cardRef.current, normalized));
    }
    setPathDraft("");
    setEditingIndex(normalized.length === 0 ? "new" : null);
  };

  const removeMirrorAt = (index: number) => {
    const latest = cardRef.current;
    const nextPaths = getMirrorPaths(latest).filter((_, idx) => idx !== index);
    onUpdateCardRef.current(buildUpdatedMirrorCard(latest, nextPaths));
    if (editingIndex === index) {
      setPathDraft("");
      setEditingIndex(nextPaths.length === 0 ? "new" : null);
    } else if (typeof editingIndex === "number" && editingIndex > index) {
      setEditingIndex(editingIndex - 1);
    }
  };

  const removeMirrorByPath = (targetPath: string) => {
    const targetKey = normalizePathKey(targetPath);
    const idx = getMirrorPaths(cardRef.current).findIndex(
      (p) => normalizePathKey(p) === targetKey,
    );
    if (idx !== -1) {
      removeMirrorAt(idx);
    }
  };

  const handleOpenMirrorTarget = (folderPath: string, openTerminal: boolean) => {
    const pathKey = normalizePathKey(folderPath);
    const actionKey = `${pathKey}:${openTerminal ? "term" : "dir"}`;
    if (inFlightKeysRef.current.has(actionKey)) {
      return;
    }
    inFlightKeysRef.current.add(actionKey);
    const startedAt = performance.now();

    setLaunchingKeys((prev) => ({ ...prev, [actionKey]: true }));
    setLaunchErrors((prev) => {
      if (!(pathKey in prev)) {
        return prev;
      }
      const next = { ...prev };
      delete next[pathKey];
      return next;
    });

    const releaseActionLock = () => {
      inFlightKeysRef.current.delete(actionKey);
      if (!mountedRef.current) {
        return;
      }
      setLaunchingKeys((prev) => {
        if (!prev[actionKey]) {
          return prev;
        }
        const next = { ...prev };
        delete next[actionKey];
        return next;
      });
    };

    void openFolderOrTerminal(folderPath, openTerminal)
      .then(() => {
        const remaining = Math.max(0, LAUNCH_COOLDOWN_MS - (performance.now() - startedAt));
        if (remaining > 0) {
          scheduleKeyTimer(`lock:${actionKey}`, remaining, releaseActionLock);
        } else {
          releaseActionLock();
        }
      })
      .catch((err: unknown) => {
        // 报错时立即释放按钮锁并就近提示原因，避免用户误判为点击无响应
        releaseActionLock();
        if (!mountedRef.current) {
          return;
        }
        const message = formatLaunchError(err);
        setLaunchErrors((prev) => ({ ...prev, [pathKey]: message }));
        scheduleKeyTimer(`err:${pathKey}`, ERROR_DISMISS_MS, () => {
          setLaunchErrors((prev) => {
            if (!(pathKey in prev)) {
              return prev;
            }
            const next = { ...prev };
            delete next[pathKey];
            return next;
          });
        });
      });
  };

  const handleLaunch = async (item: CardItem) => {
    if (item.targetPath) {
      await launchTool({ path: item.targetPath });
    }
  };

  const renderPathEditor = (mode: "new" | number) => {
    const isAdd = mode === "new";
    const heading =
      mirrorPaths.length === 0
        ? "绑定本地文件夹路径"
        : isAdd
          ? "新增镜像目录"
          : "修改镜像目录";
    return (
      <div className="space-y-1.5 rounded-xl p-2.5 td-surface-item border td-border-soft">
        <div className="text-[0.625rem] text-[var(--td-text-muted)]">{heading}</div>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={pathDraft}
            onChange={(e) => setPathDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                commitDraft();
              } else if (e.key === "Escape") {
                cancelEditing();
              }
            }}
            placeholder="例如：D:\Projects\deck-pane"
            className="min-w-0 flex-1 rounded-lg px-2 py-1 text-xs border td-border-soft td-input-surface text-slate-900"
          />
          <button
            type="button"
            onClick={handlePickDirectory}
            className="shrink-0 px-2 py-1 rounded-md td-surface-hover border td-border-soft text-[0.625rem] text-[var(--td-text-primary)]"
          >
            选择目录
          </button>
        </div>
        <div className="flex justify-end gap-1.5">
          {mirrorPaths.length > 0 && (
            <button
              type="button"
              onClick={cancelEditing}
              className="px-2 py-1 rounded-md td-surface-hover text-[0.625rem]"
            >
              取消
            </button>
          )}
          <button
            type="button"
            onClick={commitDraft}
            className="px-2.5 py-1 rounded-md bg-[var(--td-accent)] text-white text-[0.625rem] hover:brightness-110 active:scale-[0.98] transition"
          >
            {isAdd && mirrorPaths.length > 0 ? "添加镜像" : "保存路径"}
          </button>
        </div>
      </div>
    );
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
              title="新增镜像目录"
              aria-label="新增镜像目录"
              onClick={(e) => {
                e.stopPropagation();
                startAddMirror();
              }}
              className="w-6 h-6 rounded-lg flex items-center justify-center td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
            >
              <Plus size={13} strokeWidth={2.2} aria-hidden="true" />
            </button>
            <button
              type="button"
              title="修改绑定目录"
              aria-label="修改绑定目录"
              onClick={(e) => {
                e.stopPropagation();
                if (mirrorPaths.length === 0) {
                  startAddMirror();
                } else {
                  startEditMirror(0);
                }
              }}
              className="w-6 h-6 rounded-lg flex items-center justify-center text-[0.6875rem] td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
            >
              ✎
            </button>
            <button
              type="button"
              title="卡片设置"
              aria-label="卡片设置"
              onClick={(e) => {
                e.stopPropagation();
                setSettingsOpen(true);
              }}
              className="w-6 h-6 rounded-lg flex items-center justify-center text-xs td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
            >
              <Settings size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          </>
        }
      >
        <div className="space-y-2.5">
          <div
            role="status"
            data-testid="folder-mirror-deprecated-banner"
            className="rounded-lg px-2.5 py-2 text-[0.6875rem] leading-snug border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200"
          >
            此卡片已废弃，将在后续版本完全移除，请改用「通用容器」添加文件夹。
          </div>
          {mirrorPaths.map((folderPath, index) => {
            if (editingIndex === index) {
              return <div key={`edit-${index}-${folderPath}`}>{renderPathEditor(index)}</div>;
            }
            const pathKey = normalizePathKey(folderPath);
            const dirLaunching = Boolean(launchingKeys[`${pathKey}:dir`]);
            const termLaunching = Boolean(launchingKeys[`${pathKey}:term`]);
            const errorText = launchErrors[pathKey];
            return (
              <div
                key={pathKey}
                style={{ "--tile-rgb": METRO_TONE_RGB.folder } as CSSProperties}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  openDeckContextMenu({
                    kind: "local-path",
                    path: folderPath,
                    x: e.clientX,
                    y: e.clientY,
                    isDir: true,
                    title: index === 0 ? card.title : getPathBaseName(folderPath) || card.title,
                    shiftKey: e.shiftKey,
                    onRemove: () => removeMirrorByPath(folderPath),
                    onRenamed: (res) => {
                      const latest = cardRef.current;
                      const current = getMirrorPaths(latest);
                      const targetKey = normalizePathKey(folderPath);
                      const matchedIdx = current.findIndex(
                        (p) => normalizePathKey(p) === targetKey,
                      );
                      if (matchedIdx === -1) {
                        return;
                      }
                      const nextPaths = current.map((p, idx) =>
                        idx === matchedIdx ? res.newPath : p,
                      );
                      const prevBase = getPathBaseName(folderPath);
                      const shouldRenameTitle =
                        matchedIdx === 0 && (latest.title === prevBase || !latest.title.trim());
                      onUpdateCardRef.current(
                        buildUpdatedMirrorCard(
                          latest,
                          nextPaths,
                          shouldRenameTitle ? { title: res.newName } : undefined,
                        ),
                      );
                    },
                  });
                }}
                className="group td-metro-entry td-card-item p-2 space-y-2"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <span className="w-7 h-7 td-metro-entry-icon td-metro-entry-icon-folder flex items-center justify-center shrink-0">
                    <MetroTileIcon kind="folder" size={15} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[0.625rem] font-semibold uppercase tracking-wide text-[var(--td-text-muted)]">
                        镜像目录
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          title="编辑此镜像"
                          aria-label="编辑此镜像"
                          onClick={(e) => {
                            e.stopPropagation();
                            startEditMirror(index);
                          }}
                          className="w-4 h-4 rounded flex items-center justify-center text-[0.625rem] text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] td-surface-hover opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                        >
                          ✎
                        </button>
                        <button
                          type="button"
                          title="移除此镜像"
                          aria-label="移除此镜像"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeMirrorAt(index);
                          }}
                          className="w-4 h-4 rounded flex items-center justify-center text-[0.6875rem] leading-none text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] td-surface-hover opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                        >
                          ×
                        </button>
                        <span
                          data-td-tile-badge="true"
                          className="px-1 py-[1px] text-[0.5625rem] font-mono font-bold leading-none shrink-0 td-metro-entry-badge"
                        >
                          DIR
                        </span>
                      </div>
                    </div>
                    <div className="text-[0.6875rem] font-semibold break-all leading-snug text-[var(--td-text-primary)] mt-0.5">
                      {folderPath}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    aria-busy={dirLaunching || undefined}
                    data-launching={dirLaunching ? "true" : undefined}
                    onClick={() => handleOpenMirrorTarget(folderPath, false)}
                    className="td-metro-mirror-btn px-2 py-1 text-[0.6875rem] font-semibold"
                  >
                    打开文件夹
                  </button>
                  <button
                    type="button"
                    aria-busy={termLaunching || undefined}
                    data-launching={termLaunching ? "true" : undefined}
                    onClick={() => handleOpenMirrorTarget(folderPath, true)}
                    className="td-metro-mirror-btn px-2 py-1 text-[0.6875rem] font-mono font-semibold"
                  >
                    &gt;_ 在终端打开
                  </button>
                </div>

                {errorText && (
                  <div
                    role="alert"
                    className="text-[0.625rem] leading-snug text-rose-500 break-all px-0.5"
                  >
                    {errorText}
                  </div>
                )}
              </div>
            );
          })}

          {editingIndex === "new" && renderPathEditor("new")}

          {card.items.length > 0 && (() => {
            const mirrorKeySet = new Set(mirrorPaths.map((p) => normalizePathKey(p)));
            const extraErrors = Object.entries(launchErrors).filter(
              ([key]) => !mirrorKeySet.has(key),
            );
            return (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="px-0.5 text-[0.625rem] text-[var(--td-text-muted)]">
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
                  onOpenTerminal={(p) => handleOpenMirrorTarget(p, true)}
                  onCopyVault={() => {}}
                />
                {extraErrors.map(([key, msg]) => (
                  <div
                    key={`extra-err-${key}`}
                    role="alert"
                    className="text-[0.625rem] leading-snug text-rose-500 break-all px-0.5"
                  >
                    {msg}
                  </div>
                ))}
              </div>
            );
          })()}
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
