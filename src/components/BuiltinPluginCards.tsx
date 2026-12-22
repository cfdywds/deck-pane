// 官方内置插件原生 React 卡片组件：免除沙箱 iframe 站点隔离多进程开销，与插件协议及主题变量保持 100% 一致
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  ArrowDownUp,
  Box,
  Check,
  CheckSquare,
  Clock,
  Copy,
  Eye,
  FilePlus,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  List,
  Pencil,
  Plus,
  RefreshCw,
  Rows3,
  Settings,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  METRO_TONE_RGB,
  ORGANIZER_FLOW_PRESETS,
  ORGANIZER_FLOW_SIZE_RANGE,
  ORGANIZER_GRID_PRESETS,
  ORGANIZER_GRID_SIZE_RANGE,
  buildDesktopShortcutTooltip,
  clampOrganizerTileSize,
  formatDesktopModifiedCompact,
  isShellNamespacePath,
  resolveFlowTileMetrics,
  resolveGridTileMetrics,
  resolveShortcutTileVisual,
} from "../shared/metroTileStyle";
import { MetroTileIcon } from "./MetroTileIcon";
import { OrganizerBoard } from "./OrganizerBoard";
import { OrganizerOrbit } from "./OrganizerOrbit";
import { OrbitBackground, WallpaperEditor } from "./OrganizerWallpaper";
import {
  MIN_WIDTH,
  ORBIT_SCENES,
  ORBIT_STYLES,
  classifyShortcuts,
  isOrbitScene,
  readOrbitStyle,
  readOrganizerLayout,
  readWallpaper,
  renameOrganizerLayoutPath,
} from "../shared/organizerLayout";
import type { OrbitStyle, ShortcutSize } from "../shared/organizerLayout";
import { OrganizerRecommendations } from "./OrganizerRecommendations";
import { CardSettingsModal } from "./CardSettingsModal";
import { ModalPortal } from "./ModalPortal";
import {
  DEFAULT_DESKTOP_NEW_TEMPLATES,
  copyItemsToDesktop,
  createDesktopItem,
  getSystemStats,
  launchTool,
  listDesktopNewTemplates,
  listDesktopShortcuts,
  listenDesktopShortcutsChanged,
  listenEvent,
  openFolderOrTerminal,
  openUserDesktopFolder,
  renameLocalPath,
  resolveShortcutIconSrc,
  startDesktopFileDrag,
} from "../shared/ipc";
import type { DesktopNewTemplate } from "../shared/ipc";
import {
  getLastNativeDragOutEndedAt,
  isNativeDragOutActive,
  openDeckContextMenu,
  openNativeShellContextMenu,
  setNativeDragOutActive,
  splitEditableFileName,
  validateLocalFileName,
} from "../shared/nativeContextMenu";
import {
  NATIVE_DRAG_HOVER_EVENT,
  NATIVE_FILE_DROP_EVENT,
} from "../shared/useNativeFileDrop";
import type {
  NativeDragHoverDetail,
  NativeFileDropDetail,
} from "../shared/useNativeFileDrop";
import type { CustomContextMenuAction } from "../shared/nativeContextMenu";
import { clearTileSelection, selectTileElement } from "../shared/tileSelection";
import { resolveCardPresentation } from "../shared/themeEngine";
import {
  useThemeAppearance,
  useThemeFontScale,
} from "../shared/useThemeFontScale";
import { CompactCommandsStrip } from "./CompactCommandsStrip";
import { CompactTodoSticker } from "./CompactTodoSticker";
import { clearClipboardHistory } from "../shared/ipc";
import { deleteClipboardEntries } from "../shared/ipc";
import { deleteClipboardEntry } from "../shared/ipc";
import { queryClipboardHistory } from "../shared/ipc";
import { resolveClipboardImageSrc } from "../shared/ipc";
import { runQuickCommand } from "../shared/ipc";
import { setDesktopIconsHidden } from "../shared/ipc";
import { syncSystemClipboard } from "../shared/ipc";
import { toggleClipboardPin } from "../shared/ipc";
import { writeSystemClipboard } from "../shared/ipc";
import { writeSystemClipboardImage } from "../shared/ipc";
import { reminderAct } from "../shared/ipc";
import { reminderDeleteBySource } from "../shared/ipc";
import { reminderPreview } from "../shared/ipc";
import { useCardBusHandler } from "../shared/cardBus";
import { busPublish, reminderPut } from "../shared/ipc";
import { reminderQuery } from "../shared/ipc";
import { capsuleShow } from "../shared/ipc";
import { listenRemindersUpdated } from "../shared/ipc";
import { loadSettings } from "../shared/ipc";
import { openSettingsWindow } from "../shared/ipc";
import { sortTodos } from "../shared/todoSort";
import type { ClipboardEntry } from "../shared/ipc";
import type { ReminderView } from "../shared/ipc";
import type { DesktopShortcut } from "../shared/ipc";
import type { LoadedPlugin } from "../shared/ipc";
import type { QuickCommandResult } from "../shared/ipc";
import type { QuickCommandShell } from "../shared/ipc";
import type { CardInstance, DesktopRect, SchemaField, TodoEntry } from "../shared/types";
import { CardShell } from "./CardShell";
import { AiChatCard } from "./AiChatCard";
import type { Recurrence } from "../shared/reminderTypes";
import {
  formatRemindLabel,
  RecurrenceEditor,
  ReminderTimeField,
} from "./TodoCardParts";
import { ReminderActions } from "./ReminderActions";
import { actionOccurrenceAt } from "../shared/reminderOccurrence";
import { ReminderManagerPanel } from "./ReminderManagerPanel";
import TodoCalendar from "./TodoCalendar";

const BUILTIN_NATIVE_TYPES = new Set<string>([
  "desktop-organizer",
  "todo-list",
  "reminder-board",
  "clipboard-history",
  "quick-commands",
  "system-monitor",
  "pomodoro-timer",
]);

/**
 * 判断卡片是否属于官方内置可信卡片类型（仅 builtin.* 插件直通轻量化 React 渲染，第三方插件仍走沙箱 iframe）
 */
export function isBuiltinOfficialCard(
  plugin: LoadedPlugin | undefined,
  pluginTypeId?: string,
): boolean {
  return Boolean(
    plugin?.manifest.id.startsWith("builtin.") &&
      pluginTypeId &&
      BUILTIN_NATIVE_TYPES.has(pluginTypeId),
  );
}

/**
 * 安全订阅 Tauri IPC 事件（兼容测试环境 mock 返回 undefined）
 */
function safeSubscribe(
  subscribe: () => Promise<(() => void) | void> | undefined,
  cleanups: Array<() => void>,
) {
  try {
    const res = subscribe();
    if (res && typeof res.then === "function") {
      void res.then((unsub) => {
        if (typeof unsub === "function") {
          cleanups.push(unsub);
        }
      });
    }
  } catch {
    // 忽略测试降级环境事件绑定异常
  }
}

interface BuiltinCardProps {
  card: CardInstance;
  plugin: LoadedPlugin;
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

type OrganizerGroupKind = "app" | "url" | "folder" | "file";
type OrganizerTileView = "flow" | "grid";
type OrganizerSortBy = "name" | "modified";

const ORGANIZER_GROUP_META: Record<
  OrganizerGroupKind,
  { title: string; rgb: string }
> = {
  app: { title: "应用与快捷方式", rgb: METRO_TONE_RGB.app },
  url: { title: "网页捷径", rgb: METRO_TONE_RGB.url },
  folder: { title: "桌面文件夹", rgb: METRO_TONE_RGB.folder },
  file: { title: "桌面文件", rgb: METRO_TONE_RGB["file-default"] },
};

/**
 * 原生桌面快捷整理卡片（Windows Phone 高密度 Metro 磁贴流 + 隐藏系统桌面图标联动）
 */
/**
 * 根据桌面整理卡 icon-only 容器宽高动态计算每页列数、行数与展示条数上限（随拖拽缩放自适应）。
 */
export function computeOrganizerIconGridCapacity(
  boxWidth: number,
  boxHeight: number,
  tileHeight = 74,
): { cols: number; rows: number; pageSize: number } {
  const safeW = Number.isFinite(boxWidth) && boxWidth > 0 ? boxWidth : 416;
  const safeH = Number.isFinite(boxHeight) && boxHeight > 0 ? boxHeight : 296;
  const minColW = 84;
  const colGap = 10;
  const rowGap = 10;
  const rowH = Math.max(74, tileHeight);
  // 底部预留 28px 分页圆点空间，避免多页时最底行被裁切
  const usableH = Math.max(rowH, safeH - 28);
  const cols = Math.max(3, Math.min(8, Math.floor((safeW + colGap) / (minColW + colGap))));
  const rows = Math.max(1, Math.min(8, Math.floor((usableH + rowGap) / (rowH + rowGap))));
  return { cols, rows, pageSize: cols * rows };
}

export function DesktopOrganizerNativeCard({
  card,
  singleClickOpen = false,
  onUpdateCard,
  compactVariant = false,
  settingsOpen = false,
  onCloseSettings,
  settingsSchema,
  createMenuRequest,
  refreshSeq = 0,
  onModalOpenChange,
}: {
  card: CardInstance;
  singleClickOpen?: boolean;
  onUpdateCard: (next: CardInstance) => void;
  compactVariant?: boolean;
  settingsOpen?: boolean;
  onCloseSettings?: () => void;
  settingsSchema?: Record<string, SchemaField>;
  /** 标题栏「+ 新建」按钮触发坐标请求（seq 变化时弹出新建菜单） */
  createMenuRequest?: { seq: number; x: number; y: number } | null;
  /** 外部「⋯」菜单触发的手工刷新序号 */
  refreshSeq?: number;
  onModalOpenChange?: (open: boolean) => void;
}) {
  const launching = useRef(false);
  const cfg = card.pluginConfig ?? {};
  const hideSystemIcons =
    typeof cfg.hideSystemIcons === "boolean"
      ? cfg.hideSystemIcons
      : typeof cfg.hideSystemDesktopIcons === "boolean"
        ? cfg.hideSystemDesktopIcons
        : true;
  const tileView: OrganizerTileView = cfg.tileView === "grid" ? "grid" : "flow";
  const sortBy: OrganizerSortBy = cfg.sortBy === "modified" ? "modified" : "name";
  const [recommending, setRecommending] = useState(false);
  const [editingBackground, setEditingBackground] = useState(false);
  const lastRefreshSeqRef = useRef(refreshSeq);
  const container = useRef<HTMLDivElement>(null);
  const mode = cfg.organizerMode === "custom" || cfg.organizerMode === "orbit"
    ? cfg.organizerMode : "auto";
  const custom = mode === "custom";
  const orbit = mode === "orbit";
  const orbitStyle = readOrbitStyle(cfg.orbitStyle);
  const orbitBackground = readWallpaper(cfg.orbitBackground, true);
  const orbitBackgroundLabel = orbitBackground
    ? isOrbitScene(orbitBackground.id)
      ? ORBIT_SCENES[orbitBackground.id]
      : "自定义图片"
    : "跟随主题";
  const layout = useMemo(() => readOrganizerLayout(cfg.organizerLayout), [cfg.organizerLayout]);
  const [boardEditing, setBoardEditing] = useState(
    () => custom && !layout.areas.length && !layout.loose.length,
  );
  // 切换至空白自定义画布时自动进入编辑态，方便用户直接拖画分区
  useEffect(() => {
    if (custom && !layout.areas.length && !layout.loose.length) {
      setBoardEditing(true);
    }
  }, [custom, layout.areas.length, layout.loose.length]);

  const [shortcuts, setShortcuts] = useState<DesktopShortcut[]>([]);
  const [activeKind, setActiveKind] = useState<"all" | OrganizerGroupKind>(
    "all",
  );
  const [iconPage, setIconPage] = useState(0);
  const iconGridBoxRef = useRef<HTMLDivElement | null>(null);
  const [iconBoxSize, setIconBoxSize] = useState<{ width: number; height: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [externalDragOver, setExternalDragOver] = useState(false);
  const draggingOutRef = useRef(false);
  const copyingInFlightRef = useRef(false);
  const noticeTimerRef = useRef<number | null>(null);
  // 懒加载缓存的桌面「新建」模板清单（含 Windows 注册表 ShellNew 探测项）
  const newTemplatesCacheRef = useRef<DesktopNewTemplate[] | null>(null);
  // 建完即命名（对齐 Windows 原生右键新建）与自定义文件创建弹窗状态
  const [createDialog, setCreateDialog] = useState<
    | {
        mode: "rename-created";
        path: string;
        originalName: string;
        isDir: boolean;
        draft: string;
        hiddenExt: string;
        selectionEnd: number;
        error: string | null;
        submitting: boolean;
      }
    | {
        mode: "custom-file";
        draft: string;
        error: string | null;
        submitting: boolean;
      }
    | null
  >(null);
  const createInputRef = useRef<HTMLInputElement | null>(null);
  const lastCreateSeqRef = useRef<number>(0);
  const cardRef = useRef(card);
  cardRef.current = card;
  const onUpdateCardRef = useRef(onUpdateCard);
  onUpdateCardRef.current = onUpdateCard;
  const syncedMissingPrefRef = useRef(false);

  useEffect(() => {
    onModalOpenChange?.(Boolean(createDialog) || editingBackground || recommending);
  }, [createDialog, editingBackground, recommending, onModalOpenChange]);

  // 命名弹窗打开后自动聚焦并按 Windows 规则仅选中文件名主干（保留扩展名）
  useEffect(() => {
    if (!createDialog) return;
    const timer = window.setTimeout(() => {
      const input = createInputRef.current;
      if (!input) return;
      input.focus();
      if (createDialog.mode === "rename-created") {
        input.setSelectionRange(0, createDialog.selectionEnd);
      } else {
        input.select();
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [createDialog?.mode, createDialog?.mode === "rename-created" ? createDialog.path : ""]);

  const updateOrganizer = useCallback((patch: Record<string, unknown>) => {
    const current = cardRef.current;
    onUpdateCardRef.current({
      ...current,
      pluginConfig: { ...current.pluginConfig, ...patch },
    });
  }, []);

  const loadShortcuts = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listDesktopShortcuts();
      setShortcuts(Array.isArray(list) ? list : []);
    } catch {
      setShortcuts([]);
      setErrorMsg("读取桌面项目失败，请重试");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadShortcuts();
    const hasPref =
      typeof cfg.hideSystemIcons === "boolean" ||
      typeof cfg.hideSystemDesktopIcons === "boolean";
    if (!hasPref && !syncedMissingPrefRef.current) {
      syncedMissingPrefRef.current = true;
      void setDesktopIconsHidden(true).catch(() => {});
      updateOrganizer({ hideSystemIcons: true });
    }
  }, [loadShortcuts]);

  // 订阅后端桌面目录原生自发现事件：外部新增/删除/重命名快捷方式、文件夹、文件时零轮询实时同步
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenDesktopShortcutsChanged((payload) => {
      if (disposed || !payload) return;
      if (Array.isArray(payload.shortcuts)) {
        setShortcuts(payload.shortcuts);
        setErrorMsg(null);
      }
      if (Array.isArray(payload.renames) && payload.renames.length > 0) {
        const rawLayout = cardRef.current.pluginConfig?.organizerLayout;
        if (rawLayout) {
          let nextLayout = readOrganizerLayout(rawLayout);
          let changed = false;
          for (const rename of payload.renames) {
            if (!rename?.oldPath || !rename?.newPath) continue;
            const migrated = renameOrganizerLayoutPath(
              nextLayout,
              rename.oldPath,
              rename.newPath,
            );
            if (migrated) {
              nextLayout = migrated;
              changed = true;
            }
          }
          if (changed) {
            updateOrganizer({ organizerLayout: nextLayout });
          }
        }
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const handleToggleIcons = async (checked: boolean) => {
    setErrorMsg(null);
    updateOrganizer({ hideSystemIcons: checked });
    try {
      await setDesktopIconsHidden(checked);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "切换桌面图标显示状态失败",
      );
    }
  };

  const handleSelectTileView = (next: OrganizerTileView) => {
    if (next === tileView) return;
    updateOrganizer({ tileView: next });
  };

  // 按需加载并缓存本机桌面新建模板（仅首次点击新建/空白右键时查询，启动 0 开销）
  const ensureDesktopNewTemplates = useCallback(async (): Promise<DesktopNewTemplate[]> => {
    if (newTemplatesCacheRef.current) {
      return newTemplatesCacheRef.current;
    }
    try {
      const fetched = await listDesktopNewTemplates();
      const resolved =
        Array.isArray(fetched) && fetched.length > 0
          ? fetched
          : [...DEFAULT_DESKTOP_NEW_TEMPLATES];
      newTemplatesCacheRef.current = resolved;
      return resolved;
    } catch {
      return [...DEFAULT_DESKTOP_NEW_TEMPLATES];
    }
  }, []);

  // 执行模板一键新建（落盘后自动刷新并弹出即时命名浮层，还原 Windows 原生桌面右键新建手感）
  const handleQuickCreateFromTemplate = useCallback(
    async (template: DesktopNewTemplate) => {
      setErrorMsg(null);
      try {
        const created = await createDesktopItem({ templateId: template.id });
        if (!created) {
          setErrorMsg(`当前环境暂不支持新建${template.isDir ? "文件夹" : "文件"}`);
          return;
        }
        void loadShortcuts();
        const split = splitEditableFileName(created.name, created.isDir);
        setCreateDialog({
          mode: "rename-created",
          path: created.path,
          originalName: created.name,
          isDir: created.isDir,
          draft: split.editableName,
          hiddenExt: split.hiddenExt,
          selectionEnd: split.selectionEnd,
          error: null,
          submitting: false,
        });
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : typeof err === "string"
              ? err
              : `新建${template.label}失败`,
        );
      }
    },
    [loadShortcuts],
  );

  // 打开主题化「新建 / 桌面空白」右键菜单（同时服务于标题栏 + 按钮与空白区鼠标右键）
  const openCreateContextMenu = useCallback(
    async (x: number, y: number, source: "blank" | "button") => {
      const templates = await ensureDesktopNewTemplates();
      const mapTemplateIcon = (tpl: DesktopNewTemplate): CustomContextMenuAction["icon"] => {
        if (tpl.isDir) return "folder-plus";
        if (tpl.iconKind === "zip") return "archive";
        return "file-text";
      };

      const actions: CustomContextMenuAction[] = templates.map((tpl) => ({
        id: `desktop-new-${tpl.id}`,
        label: tpl.isDir
          ? "新建文件夹"
          : tpl.extension
            ? `新建${tpl.label} (${tpl.extension})`
            : `新建${tpl.label}`,
        icon: mapTemplateIcon(tpl),
        primary: tpl.isDir,
        onSelect: () => handleQuickCreateFromTemplate(tpl),
      }));

      actions.push({
        id: "desktop-new-custom-file",
        label: "新建自定义文件…",
        icon: "file-plus",
        onSelect: () => {
          setErrorMsg(null);
          setCreateDialog({
            mode: "custom-file",
            draft: "",
            error: null,
            submitting: false,
          });
        },
      });

      if (source === "blank") {
        if (mode === "auto") {
          actions.push(
            {
              id: "desktop-sort-name",
              label: "按名称排序",
              shortcut: sortBy === "name" ? "当前" : undefined,
              icon: "sort",
              onSelect: () => {
                if (sortBy !== "name") {
                  updateOrganizer({ sortBy: "name" });
                }
              },
            },
            {
              id: "desktop-sort-modified",
              label: "按修改日期排序",
              shortcut: sortBy === "modified" ? "当前" : undefined,
              icon: "sort",
              onSelect: () => {
                if (sortBy !== "modified") {
                  updateOrganizer({ sortBy: "modified" });
                }
              },
            },
          );
        }
        actions.push(
          {
            id: "desktop-refresh",
            label: "刷新桌面",
            icon: "refresh",
            onSelect: () => {
              void loadShortcuts();
            },
          },
          {
            id: "desktop-open-folder",
            label: "在资源管理器中打开桌面",
            icon: "folder-open",
            onSelect: async () => {
              try {
                await openUserDesktopFolder();
              } catch (err) {
                setErrorMsg(
                  err instanceof Error ? err.message : "打开桌面文件夹失败",
                );
              }
            },
          },
        );
      }

      openDeckContextMenu({
        kind: "custom",
        title: source === "blank" ? "桌面快捷操作" : "新建到桌面",
        subtitle: "参考 Windows 原生右键新建能力",
        badge: "新建",
        iconKind: "folder",
        x,
        y,
        actions,
      });
    },
    [ensureDesktopNewTemplates, handleQuickCreateFromTemplate, loadShortcuts, mode, sortBy, updateOrganizer],
  );

  // 响应标题栏「⋯」菜单的手动刷新触发
  useEffect(() => {
    if (refreshSeq === lastRefreshSeqRef.current) {
      return;
    }
    lastRefreshSeqRef.current = refreshSeq;
    void loadShortcuts();
  }, [refreshSeq, loadShortcuts]);

  // 响应标题栏「+」按钮的坐标触发
  useEffect(() => {
    if (!createMenuRequest || createMenuRequest.seq === lastCreateSeqRef.current) {
      return;
    }
    lastCreateSeqRef.current = createMenuRequest.seq;
    void openCreateContextMenu(createMenuRequest.x, createMenuRequest.y, "button");
  }, [createMenuRequest, openCreateContextMenu]);

  // 提交「建完即命名」或「自定义新建文件」弹窗
  const handleSubmitCreateDialog = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (!createDialog || createDialog.submitting) return;

      if (createDialog.mode === "custom-file") {
        const validationError = validateLocalFileName(createDialog.draft);
        if (validationError) {
          setCreateDialog((prev) =>
            prev ? { ...prev, error: validationError } : null,
          );
          return;
        }
        const trimmedName = createDialog.draft.trim();
        setCreateDialog((prev) =>
          prev ? { ...prev, submitting: true, error: null } : null,
        );
        try {
          const created = await createDesktopItem({
            templateId: "custom",
            name: trimmedName,
          });
          if (!created) {
            setCreateDialog((prev) =>
              prev
                ? { ...prev, submitting: false, error: "当前环境暂不支持新建文件" }
                : null,
            );
            return;
          }
          setCreateDialog(null);
          void loadShortcuts();
        } catch (err) {
          const msg =
            err instanceof Error
              ? err.message
              : typeof err === "string"
                ? err
                : "新建文件失败";
          setCreateDialog((prev) =>
            prev ? { ...prev, submitting: false, error: msg } : null,
          );
        }
        return;
      }

      // 建完即命名模式：未改动名称时直接完成，无需额外重命名 IPC
      const finalName = `${createDialog.draft.trim()}${createDialog.hiddenExt}`;
      const validationError = validateLocalFileName(finalName);
      if (validationError) {
        setCreateDialog((prev) =>
          prev ? { ...prev, error: validationError } : null,
        );
        return;
      }
      if (finalName === createDialog.originalName) {
        setCreateDialog(null);
        return;
      }

      setCreateDialog((prev) =>
        prev ? { ...prev, submitting: true, error: null } : null,
      );
      try {
        const renamed = await renameLocalPath(createDialog.path, finalName);
        if (renamed) {
          const rawLayout = cardRef.current.pluginConfig?.organizerLayout;
          if (rawLayout) {
            const migrated = renameOrganizerLayoutPath(
              readOrganizerLayout(rawLayout),
              renamed.oldPath,
              renamed.newPath,
            );
            if (migrated) {
              updateOrganizer({ organizerLayout: migrated });
            }
          }
        }
        setCreateDialog(null);
        void loadShortcuts();
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : typeof err === "string"
              ? err
              : "重命名失败";
        setCreateDialog((prev) =>
          prev ? { ...prev, submitting: false, error: msg } : null,
        );
      }
    },
    [createDialog, loadShortcuts],
  );

  const showNotice = useCallback((message: string) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    setNoticeMsg(message);
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setNoticeMsg(null);
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      if (draggingOutRef.current) {
        draggingOutRef.current = false;
        setNativeDragOutActive(false);
      }
    };
  }, []);

  // 接管外部文件/目录拖入桌面卡片：自动安全复制到真实桌面（跨多卡片共享拖出状态，防并发重入与自拖出误落回）
  useEffect(() => {
    const handleHover = (evt: Event) => {
      const detail = (evt as CustomEvent<NativeDragHoverDetail>).detail;
      setExternalDragOver(
        Boolean(detail?.cardId === card.id) &&
          !draggingOutRef.current &&
          !isNativeDragOutActive(),
      );
    };

    const handleNativeDrop = (evt: Event) => {
      const detail = (evt as CustomEvent<NativeFileDropDetail>).detail;
      if (!detail || detail.cardId !== card.id || detail.items.length === 0) {
        return;
      }
      setExternalDragOver(false);
      if (
        draggingOutRef.current ||
        isNativeDragOutActive() ||
        Date.now() - getLastNativeDragOutEndedAt() < 450
      ) {
        return;
      }
      if (copyingInFlightRef.current) {
        showNotice("正在复制到桌面，请稍候…");
        return;
      }
      const paths = detail.items.map((item) => item.path).filter(Boolean);
      if (paths.length === 0) {
        return;
      }
      copyingInFlightRef.current = true;
      setErrorMsg(null);
      void copyItemsToDesktop(paths)
        .then((res) => {
          if (!res) {
            return;
          }
          if (res.copied.length > 0) {
            void loadShortcuts();
            showNotice(
              res.copied.length === 1
                ? `已复制「${res.copied[0].name}」到桌面`
                : `已复制 ${res.copied.length} 项到桌面`,
            );
          }
          if (res.failed.length > 0) {
            setErrorMsg(res.failed[0]);
          }
        })
        .catch((err) => {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : typeof err === "string"
                ? err
                : "复制文件到桌面失败",
          );
        })
        .finally(() => {
          copyingInFlightRef.current = false;
        });
    };

    window.addEventListener(NATIVE_DRAG_HOVER_EVENT, handleHover);
    window.addEventListener(NATIVE_FILE_DROP_EVENT, handleNativeDrop);
    return () => {
      window.removeEventListener(NATIVE_DRAG_HOVER_EVENT, handleHover);
      window.removeEventListener(NATIVE_FILE_DROP_EVENT, handleNativeDrop);
    };
  }, [card.id, loadShortcuts, showNotice]);

  // 发起 Windows 原生 OLE 拖动复制，支持将桌面文件/文件夹拖到微信、浏览器、资源管理器等外部窗口
  const handleDragOutShortcut = useCallback(async (item: DesktopShortcut) => {
    if (draggingOutRef.current || isNativeDragOutActive()) {
      return;
    }
    draggingOutRef.current = true;
    setNativeDragOutActive(true);
    setErrorMsg(null);
    try {
      await startDesktopFileDrag(item.path);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : typeof err === "string"
            ? err
            : `拖动复制「${item.name}」失败`,
      );
    } finally {
      draggingOutRef.current = false;
      setNativeDragOutActive(false);
    }
  }, []);

  const handleOpenShortcut = async (item: DesktopShortcut, kind: OrganizerGroupKind) => {
    if (launching.current) return;
    launching.current = true;
    setErrorMsg(null);
    try {
      if (kind === "folder") await openFolderOrTerminal(item.path, false);
      else await launchTool({ path: item.path });
    } catch (err) {
      setErrorMsg(`打开「${item.name}」失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      launching.current = false;
    }
  };

  const lockedKind: OrganizerGroupKind | null =
    cfg.categoryFilter === "app" ||
    cfg.categoryFilter === "url" ||
    cfg.categoryFilter === "folder" ||
    cfg.categoryFilter === "file"
      ? cfg.categoryFilter
      : null;
  const effectiveKind: "all" | OrganizerGroupKind = lockedKind ?? activeKind;

  const { kindCounts, grouped, filtered } = useMemo(() => {
    const compareByModified = (a: DesktopShortcut, b: DesktopShortcut) => {
      const aMs = typeof a.modifiedAtMs === "number" && Number.isFinite(a.modifiedAtMs) ? a.modifiedAtMs : -1;
      const bMs = typeof b.modifiedAtMs === "number" && Number.isFinite(b.modifiedAtMs) ? b.modifiedAtMs : -1;
      if (bMs !== aMs) {
        return bMs - aMs;
      }
      return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    };

    const sortedShortcuts =
      sortBy === "modified" ? [...shortcuts].sort(compareByModified) : shortcuts;

    const counts: Record<"all" | OrganizerGroupKind, number> = {
      all: sortedShortcuts.length,
      app: 0,
      url: 0,
      folder: 0,
      file: 0,
    };
    const buckets: Record<OrganizerGroupKind, DesktopShortcut[]> = {
      app: [],
      url: [],
      folder: [],
      file: [],
    };
    for (const item of sortedShortcuts) {
      if (
        item.kind === "app" ||
        item.kind === "url" ||
        item.kind === "folder" ||
        item.kind === "file"
      ) {
        counts[item.kind] += 1;
        buckets[item.kind].push(item);
      }
    }
    return {
      kindCounts: counts,
      grouped: buckets,
      filtered: effectiveKind === "all" ? sortedShortcuts : buckets[effectiveKind],
    };
  }, [shortcuts, effectiveKind, sortBy]);

  const order: OrganizerGroupKind[] = ["app", "url", "folder", "file"];
  const appearance = useThemeAppearance();
  const isIconOnly = appearance.surface.tileStyle === "icon-only";
  const resolvedTileSize = clampOrganizerTileSize(card.tileSize);
  // 磁贴字号是内联 px（几何由 tileSize 决定），只能订阅全局缩放后交给度量函数封顶
  const fontScale = useThemeFontScale();
  const baseFlow = resolveFlowTileMetrics(resolvedTileSize.flow, fontScale);
  const baseGrid = resolveGridTileMetrics(resolvedTileSize.grid, fontScale);
  const activeMetrics = tileView === "grid" ? baseGrid : baseFlow;
  const sizeRange = tileView === "grid" ? ORGANIZER_GRID_SIZE_RANGE : ORGANIZER_FLOW_SIZE_RANGE;

  useEffect(() => {
    if (!isIconOnly || typeof ResizeObserver === "undefined") {
      return;
    }
    const target = iconGridBoxRef.current;
    if (!target) {
      return;
    }
    const syncSize = () => {
      const w = target.clientWidth;
      const h = target.clientHeight;
      if (w > 0 && h > 0) {
        setIconBoxSize((prev) =>
          prev && Math.abs(prev.width - w) < 4 && Math.abs(prev.height - h) < 4
            ? prev
            : { width: w, height: h },
        );
      }
    };
    syncSize();
    const ro = new ResizeObserver(syncSize);
    ro.observe(target);
    return () => ro.disconnect();
  }, [isIconOnly, custom, orbit]);

  const iconOnlyTileHeight = Math.max(baseGrid.height, 74);
  const iconGridCapacity = useMemo(() => {
    const estW = iconBoxSize?.width ?? Math.max(220, (card.desktopLayout?.width ?? 440) - 24);
    const estH = iconBoxSize?.height ?? Math.max(120, (card.desktopLayout?.height ?? 408) - 108);
    return computeOrganizerIconGridCapacity(estW, estH, iconOnlyTileHeight);
  }, [iconBoxSize, card.desktopLayout?.width, card.desktopLayout?.height, iconOnlyTileHeight]);

  const iconPageCount = Math.max(1, Math.ceil(filtered.length / iconGridCapacity.pageSize));
  const safeIconPage = Math.min(iconPage, iconPageCount - 1);
  const iconPageItems = useMemo(
    () =>
      filtered.slice(
        safeIconPage * iconGridCapacity.pageSize,
        (safeIconPage + 1) * iconGridCapacity.pageSize,
      ),
    [filtered, safeIconPage, iconGridCapacity.pageSize],
  );
  const tileGridStyle: CSSProperties = {
    gridTemplateColumns: isIconOnly && !custom && !orbit
      ? `repeat(${iconGridCapacity.cols}, minmax(0, 1fr))`
      : `repeat(auto-fill, minmax(min(100%, ${activeMetrics.minWidth}px), 1fr))`,
    gap: isIconOnly && !custom && !orbit ? "10px" : `${activeMetrics.gap}px`,
  };

  const orbitLayout = useMemo(
    () => orbit && !cfg.organizerLayout
      ? classifyShortcuts(shortcuts, card.desktopLayout?.width ?? MIN_WIDTH, activeMetrics.height)
      : layout,
    [orbit, cfg.organizerLayout, shortcuts, card.desktopLayout?.width, activeMetrics.height, layout],
  );

  const renderTile = (item: DesktopShortcut, kind: OrganizerGroupKind, size?: ShortcutSize) => {
    const bound = size === "small" ? "min" : "max";
    const flowMetrics = size ? resolveFlowTileMetrics(ORGANIZER_FLOW_SIZE_RANGE[bound], fontScale) : baseFlow;
    const gridMetrics = size ? resolveGridTileMetrics(ORGANIZER_GRID_SIZE_RANGE[bound], fontScale) : baseGrid;
    const metrics = tileView === "grid" ? gridMetrics : flowMetrics;
    const visual = resolveShortcutTileVisual(item);
    // 图标走 tdicon 协议按需加载（旧数据/单测回退内联 data URL），避免 base64 常驻内存
    const iconSrc = resolveShortcutIconSrc(item);
    // 文件夹磁贴与镜像卡片保持一致，不挂载顶部短横线装饰类
    const shapeClass = visual.shape === "file" ? "td-metro-tile-file" : "";

    const tileStyle: CSSProperties =
      tileView === "grid"
        ? ({
            "--tile-rgb": visual.rgb,
            height: `${gridMetrics.height}px`,
            padding: `${gridMetrics.pad}px`,
          } as CSSProperties)
        : ({
            "--tile-rgb": visual.rgb,
            height: `${flowMetrics.height}px`,
            padding: `${flowMetrics.padY}px ${flowMetrics.padX}px`,
            gap: `${flowMetrics.innerGap}px`,
          } as CSSProperties);

    const iconOnlyTileStyle: CSSProperties = {
      "--tile-rgb": visual.rgb,
      height: `${Math.max(gridMetrics.height, 74)}px`,
      padding: "6px 4px",
    } as CSSProperties;

    const isSystemApp = item.scope === "system" || isShellNamespacePath(item.path);
    const canDragOut = !isSystemApp && !(custom && boardEditing) && !orbit;
    const tileTooltip = buildDesktopShortcutTooltip(item, visual, singleClickOpen);
    const compactModified = formatDesktopModifiedCompact(item.modifiedAtMs);
    const flowMetaText = compactModified
      ? `${visual.metaText} · ${compactModified}`
      : visual.metaText;

    return (
      <button
        key={`${kind}-${item.path}`}
        type="button"
        draggable={canDragOut}
        data-selectable-tile="true"
        data-metro-kind={kind}
        data-metro-tone={visual.tone}
        data-metro-view={isIconOnly ? "icon-only" : tileView}
        data-metro-size={String(metrics.minWidth)}
        style={isIconOnly && !custom && !orbit ? iconOnlyTileStyle : tileStyle}
        title={tileTooltip}
        onDragStart={
          canDragOut
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                void handleDragOutShortcut(item);
              }
            : undefined
        }
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          selectTileElement(e.currentTarget);
          setErrorMsg(null);
          if (isSystemApp) {
            if (e.shiftKey) {
              void openNativeShellContextMenu(item.path, { extended: true })
                .then((res) => {
                  if (res.invoked) {
                    window.setTimeout(() => void loadShortcuts(), 300);
                  }
                })
                .catch((err) => {
                  setErrorMsg(
                    `打开「${item.name}」系统菜单失败：${
                      err instanceof Error ? err.message : String(err)
                    }`,
                  );
                });
              return;
            }
            openDeckContextMenu({
              kind: "custom",
              title: item.name,
              subtitle: "Windows 系统应用",
              badge: "SYS",
              iconKind: "folder",
              x: e.clientX,
              y: e.clientY,
              actions: [
                {
                  id: "system-open",
                  label: "打开",
                  shortcut: "Enter",
                  icon: "open",
                  primary: true,
                  onSelect: () => handleOpenShortcut(item, kind),
                },
                {
                  id: "system-native-menu",
                  label: "系统原生菜单（属性 / 管理）",
                  shortcut: "Shift+右键",
                  icon: "shield",
                  onSelect: async () => {
                    try {
                      const res = await openNativeShellContextMenu(item.path, {
                        extended: false,
                      });
                      if (res.invoked) {
                        window.setTimeout(() => void loadShortcuts(), 300);
                      }
                    } catch (err) {
                      setErrorMsg(
                        `打开「${item.name}」系统菜单失败：${
                          err instanceof Error ? err.message : String(err)
                        }`,
                      );
                    }
                  },
                },
              ],
            });
            return;
          }
          openDeckContextMenu({
            kind: "local-path",
            path: item.path,
            x: e.clientX,
            y: e.clientY,
            isDir: kind === "folder",
            title: item.name,
            iconDataUrl: item.iconDataUrl,
            iconCacheKey: item.iconCacheKey,
            modifiedAtMs: item.modifiedAtMs,
            sizeBytes: item.sizeBytes,
            shiftKey: e.shiftKey,
            onRenamed: (res) => {
              const currentLayout = readOrganizerLayout(
                cardRef.current.pluginConfig?.organizerLayout,
              );
              const migrated = renameOrganizerLayoutPath(
                currentLayout,
                res.oldPath,
                res.newPath,
              );
              if (migrated) {
                updateOrganizer({ organizerLayout: migrated });
              }
            },
            onExecuted: (action) => {
              if (
                action === "rename" ||
                action === "duplicate" ||
                action === "compressZip"
              ) {
                void loadShortcuts();
              } else {
                window.setTimeout(() => {
                  void loadShortcuts();
                }, 300);
              }
            },
            onError: (err) => {
              setErrorMsg(
                `打开「${item.name}」右键菜单失败：${
                  err instanceof Error ? err.message : "未知错误"
                }`,
              );
            },
          });
        }}
        onClick={(e) => {
          selectTileElement(e.currentTarget);
          if (singleClickOpen) {
            handleOpenShortcut(item, kind);
          }
        }}
        onDoubleClick={
          !singleClickOpen ? () => handleOpenShortcut(item, kind) : undefined
        }
        onKeyDown={(e) => {
          if (!singleClickOpen && e.key === "Enter") {
            e.preventDefault();
            handleOpenShortcut(item, kind);
          }
        }}
        className={`td-metro-tile td-card-item ${shapeClass} ${
          isIconOnly && !custom && !orbit
            ? "flex flex-col items-center justify-center gap-1.5 text-center"
            : tileView === "grid"
              ? "text-left flex flex-col justify-between"
              : "text-left flex items-center"
        } min-w-0`}
      >
        {isIconOnly && !custom && !orbit ? (
          <>
            {iconSrc ? (
              <span
                style={{
                  width: `${Math.max(gridMetrics.iconBox, 36)}px`,
                  height: `${Math.max(gridMetrics.iconBox, 36)}px`,
                }}
                className="td-metro-icon-plate inline-flex items-center justify-center shrink-0"
              >
                <img
                  src={iconSrc}
                  alt=""
                  style={{
                    width: `${Math.max(gridMetrics.iconImg, 28)}px`,
                    height: `${Math.max(gridMetrics.iconImg, 28)}px`,
                  }}
                  className="object-contain rounded-lg"
                />
              </span>
            ) : (
              <span
                style={{
                  width: `${Math.max(gridMetrics.iconBox, 36)}px`,
                  height: `${Math.max(gridMetrics.iconBox, 36)}px`,
                }}
                className="td-metro-icon-glyph inline-flex items-center justify-center shrink-0"
              >
                <MetroTileIcon
                  kind={visual.iconKind}
                  size={Math.max(gridMetrics.iconGlyph, 20)}
                />
              </span>
            )}
            <span
              style={{ fontSize: `${Math.max(gridMetrics.titleSize, 11)}px` }}
              className="font-medium leading-tight line-clamp-2 break-words w-full text-[var(--td-text-primary)]"
            >
              {item.name}
            </span>
          </>
        ) : tileView === "grid" ? (
          <>
            <div className="flex items-start justify-between gap-1 w-full">
              {iconSrc ? (
                <span
                  style={{
                    width: `${gridMetrics.iconBox}px`,
                    height: `${gridMetrics.iconBox}px`,
                  }}
                  className="td-metro-icon-plate inline-flex items-center justify-center shrink-0"
                >
                  <img
                    src={iconSrc}
                    alt=""
                    style={{
                      width: `${gridMetrics.iconImg}px`,
                      height: `${gridMetrics.iconImg}px`,
                    }}
                    className="object-contain rounded-md"
                  />
                </span>
              ) : (
                <span
                  style={{
                    width: `${gridMetrics.iconBox}px`,
                    height: `${gridMetrics.iconBox}px`,
                  }}
                  className="td-metro-icon-glyph inline-flex items-center justify-center shrink-0"
                >
                  <MetroTileIcon
                    kind={visual.iconKind}
                    size={gridMetrics.iconGlyph}
                  />
                </span>
              )}
              <span
                data-td-tile-badge="true"
                style={{ fontSize: `${gridMetrics.badgeSize}px` }}
                className="px-1.5 py-[1px] font-mono font-bold tracking-tight shrink-0 td-metro-badge"
              >
                {visual.badge}
              </span>
            </div>
            <span
              style={{ fontSize: `${gridMetrics.titleSize}px` }}
              className="font-semibold leading-[1.2] line-clamp-2 break-words w-full"
            >
              {item.name}
            </span>
          </>
        ) : (
          <>
            {iconSrc ? (
              <span
                style={{
                  width: `${flowMetrics.iconBox}px`,
                  height: `${flowMetrics.iconBox}px`,
                }}
                className="td-metro-icon-plate inline-flex items-center justify-center shrink-0"
              >
                <img
                  src={iconSrc}
                  alt=""
                  style={{
                    width: `${flowMetrics.iconImg}px`,
                    height: `${flowMetrics.iconImg}px`,
                  }}
                  className="object-contain"
                />
              </span>
            ) : (
              <span
                style={{
                  width: `${flowMetrics.iconBox}px`,
                  height: `${flowMetrics.iconBox}px`,
                }}
                className="td-metro-icon-glyph inline-flex items-center justify-center shrink-0"
              >
                <MetroTileIcon
                  kind={visual.iconKind}
                  size={flowMetrics.iconGlyph}
                />
              </span>
            )}
            <div className="min-w-0 flex-1 flex flex-col justify-center gap-0.5">
              <div
                style={{ fontSize: `${flowMetrics.titleSize}px` }}
                className="font-semibold leading-tight truncate"
              >
                {item.name}
              </div>
              <div
                data-td-tile-subtitle="true"
                className="flex items-center justify-between gap-1 leading-none"
              >
                <span
                  style={{ fontSize: `${flowMetrics.metaSize}px` }}
                  className="truncate tabular-nums td-metro-meta"
                >
                  {flowMetaText}
                </span>
                <span
                  data-td-tile-badge="true"
                  style={{ fontSize: `${flowMetrics.badgeSize}px` }}
                  className="px-1.5 py-[1px] font-mono font-bold tracking-tight shrink-0 td-metro-badge"
                >
                  {visual.badge}
                </span>
              </div>
            </div>
          </>
        )}
      </button>
    );
  };

  // 隐藏系统桌面图标已统一收敛进第三区「桌面接管」，从 schema 中过滤避免出现重复盒子
  const filteredSettingsSchema = useMemo(() => {
    if (!settingsSchema) return undefined;
    const entries = Object.entries(settingsSchema).filter(
      ([key]) => key !== "hideSystemIcons" && key !== "hideSystemDesktopIcons",
    );
    return entries.length > 0 ? Object.fromEntries(entries) : undefined;
  }, [settingsSchema]);

  const isIconOnlyMode = isIconOnly && !custom && !orbit;
  const activeSizeView: OrganizerTileView =
    isIconOnlyMode || tileView === "grid" ? "grid" : "flow";
  const activeSizePresets =
    activeSizeView === "grid" ? ORGANIZER_GRID_PRESETS : ORGANIZER_FLOW_PRESETS;
  const activeSizeValue =
    activeSizeView === "grid" ? resolvedTileSize.grid : resolvedTileSize.flow;

  const modeHintText =
    mode === "auto"
      ? "按类型自动归类"
      : mode === "custom"
        ? "卡内自由画框分区"
        : "立体 3D 轮播分区";

  const handleSelectSizePreset = (value: number) => {
    if (value === activeSizeValue) return;
    const nextSize = clampOrganizerTileSize(
      activeSizeView === "grid"
        ? { ...resolvedTileSize, grid: value }
        : { ...resolvedTileSize, flow: value },
    );
    onUpdateCardRef.current({
      ...cardRef.current,
      tileSize: nextSize,
    });
  };

  // 卡片设置：展示模式（含 3D 形态与场景背景）、排列样式与尺寸、桌面接管
  const settingsExtraContent = (
    <div className="space-y-2.5 text-xs">
      {/* 第一区：展示模式（3 选 1 即时切换 + 极简模式联动） */}
      <div className="td-settings-section rounded-xl p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[0.6875rem] font-semibold text-[var(--td-text-primary)]">
            展示模式
          </span>
          <span className="text-[0.625rem] text-[var(--td-text-muted)]">
            {modeHintText}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="展示模式">
          {(
            [
              { id: "auto", label: "分类列表", icon: <List size={14} strokeWidth={1.9} /> },
              { id: "custom", label: "自由分区", icon: <LayoutDashboard size={14} strokeWidth={1.9} /> },
              { id: "orbit", label: "3D 轮播", icon: <Box size={14} strokeWidth={1.9} /> },
            ] as const
          ).map((opt) => {
            const active = mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`organizer-mode-${opt.id}`}
                aria-pressed={active}
                data-active={active ? "true" : "false"}
                onClick={() => {
                  if (mode === opt.id) return;
                  if (opt.id !== "custom") setBoardEditing(false);
                  updateOrganizer({ organizerMode: opt.id });
                }}
                className="td-surface-tab flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl text-[0.6875rem] font-medium cursor-pointer transition-colors"
              >
                {opt.icon}
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>

        {/* 自由分区快捷工具 */}
        {custom && (
          <div className="grid grid-cols-2 gap-1.5 pt-2 border-t td-border-subtle">
            <button
              type="button"
              data-active={boardEditing ? "true" : "false"}
              className="td-surface-tab flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[0.6875rem] font-medium cursor-pointer"
              onClick={() => {
                setBoardEditing((prev) => !prev);
                onCloseSettings?.();
              }}
            >
              {boardEditing ? <Check size={13} /> : <Pencil size={13} />}
              <span>{boardEditing ? "完成编辑" : "编辑分区"}</span>
            </button>
            <button
              type="button"
              aria-label="智能分组"
              title="按名称与文件类型自动生成自由分区"
              className="td-surface-tab flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[0.6875rem] font-medium cursor-pointer"
              onClick={() => {
                onCloseSettings?.();
                setRecommending(true);
              }}
            >
              <Sparkles size={13} />
              <span>智能分组</span>
            </button>
          </div>
        )}

        {/* 3D 轮播：仅保留清爽的 1 行形态切换，通透沿用全局毛玻璃主题 */}
        {orbit && (
          <div className="space-y-1.5 pt-2 border-t td-border-subtle">
            <div className="text-[0.625rem] text-[var(--td-text-muted)]">
              3D 切换形态
            </div>
            <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="3D 切换形态">
              {(Object.keys(ORBIT_STYLES) as OrbitStyle[]).map((styleKey) => {
                const active = orbitStyle === styleKey;
                return (
                  <button
                    key={styleKey}
                    type="button"
                    aria-pressed={active}
                    data-active={active ? "true" : "false"}
                    onClick={() => updateOrganizer({ orbitStyle: styleKey })}
                    className="td-surface-tab py-1.5 px-1.5 rounded-lg text-[0.6875rem] font-medium cursor-pointer"
                  >
                    {ORBIT_STYLES[styleKey]}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center justify-between gap-2 pt-2 border-t td-border-subtle">
              <div className="min-w-0">
                <div className="text-[0.625rem] text-[var(--td-text-muted)]">
                  场景背景
                </div>
                <div className="text-[0.6875rem] font-medium text-[var(--td-text-primary)] truncate">
                  {orbitBackgroundLabel}
                </div>
              </div>
              <button
                type="button"
                data-testid="organizer-background-open"
                onClick={() => {
                  onCloseSettings?.();
                  setEditingBackground(true);
                }}
                className="td-surface-tab inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[0.6875rem] font-medium shrink-0 cursor-pointer"
              >
                <ImageIcon size={13} />
                <span>设置背景</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 第二区：排列样式与尺寸（双态分段器 + 4 档预设，零滑杆零假预览） */}
      <div className="td-settings-section rounded-xl p-3 space-y-2.5">
        {isIconOnlyMode ? (
          <div className="px-2.5 py-1.5 rounded-xl td-settings-accent-badge text-[0.625rem] leading-relaxed">
            当前主题使用纯图标网格，可直接选择下方尺寸档位。
          </div>
        ) : (
          <div className="space-y-1.5">
            <span className="block text-[0.6875rem] font-semibold text-[var(--td-text-primary)]">
              排列样式
            </span>
            <div
              className="grid grid-cols-2 gap-1 p-1 rounded-xl td-surface-hover"
              role="group"
              aria-label="排列视图"
            >
              <button
                type="button"
                data-testid="organizer-view-flow"
                aria-pressed={tileView === "flow"}
                data-active={tileView === "flow" ? "true" : "false"}
                onClick={() => handleSelectTileView("flow")}
                className="td-surface-tab flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[0.6875rem] font-medium cursor-pointer"
              >
                <Rows3 size={13} />
                <span>磁贴流</span>
              </button>
              <button
                type="button"
                data-testid="organizer-view-grid"
                aria-pressed={tileView === "grid"}
                data-active={tileView === "grid" ? "true" : "false"}
                onClick={() => handleSelectTileView("grid")}
                className="td-surface-tab flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[0.6875rem] font-medium cursor-pointer"
              >
                <LayoutGrid size={13} />
                <span>方格墙</span>
              </button>
            </div>
          </div>
        )}

        {mode === "auto" && (
          <div className="space-y-1.5">
            <span className="block text-[0.6875rem] font-semibold text-[var(--td-text-primary)]">
              排序方式
            </span>
            <div
              className="grid grid-cols-2 gap-1 p-1 rounded-xl td-surface-hover"
              role="group"
              aria-label="排序方式"
            >
              <button
                type="button"
                data-testid="organizer-sort-name"
                aria-pressed={sortBy === "name"}
                data-active={sortBy === "name" ? "true" : "false"}
                onClick={() => {
                  if (sortBy !== "name") updateOrganizer({ sortBy: "name" });
                }}
                className="td-surface-tab flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[0.6875rem] font-medium cursor-pointer"
              >
                <ArrowDownUp size={13} />
                <span>按名称</span>
              </button>
              <button
                type="button"
                data-testid="organizer-sort-modified"
                aria-pressed={sortBy === "modified"}
                data-active={sortBy === "modified" ? "true" : "false"}
                onClick={() => {
                  if (sortBy !== "modified") updateOrganizer({ sortBy: "modified" });
                }}
                className="td-surface-tab flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[0.6875rem] font-medium cursor-pointer"
              >
                <Clock size={13} />
                <span>按修改日期</span>
              </button>
            </div>
          </div>
        )}

        <div className="space-y-1.5">
          <span className="block text-[0.6875rem] font-semibold text-[var(--td-text-primary)]">
            图标尺寸
          </span>
          <div className="grid grid-cols-4 gap-1" role="group" aria-label="图标尺寸">
            {(() => {
              // 兼容历史滑杆保存的非预设数值：高亮距离最近的档位，避免 4 个按钮全不亮
              const activePresetValue = activeSizePresets.reduce((best, item) =>
                Math.abs(item.value - activeSizeValue) <
                Math.abs(best.value - activeSizeValue)
                  ? item
                  : best,
              ).value;
              return activeSizePresets.map((preset) => {
                const active = activePresetValue === preset.value;
                return (
                  <button
                    key={preset.value}
                    type="button"
                    data-testid={`tile-${activeSizeView}-preset-${preset.value}`}
                    aria-pressed={active}
                    data-active={active ? "true" : "false"}
                    onClick={() => handleSelectSizePreset(preset.value)}
                    className="td-surface-tab py-1.5 rounded-lg text-[0.6875rem] font-medium cursor-pointer"
                  >
                    {preset.label}
                  </button>
                );
              });
            })()}
          </div>
        </div>
      </div>

      {/* 第三区：桌面接管（单行开关） */}
      <div className="td-settings-section rounded-xl p-3">
        <label
          className="flex items-center justify-between gap-2.5 text-xs cursor-pointer select-none"
          title="隐藏系统桌面图标"
        >
          <div className="min-w-0">
            <div className="font-medium text-[var(--td-text-primary)]">
              隐藏系统桌面图标
            </div>
            <div className="text-[0.625rem] text-[var(--td-text-muted)]">
              开启后由本卡片接管桌面图标
            </div>
          </div>
          <input
            type="checkbox"
            aria-label="隐藏系统桌面图标"
            checked={hideSystemIcons}
            onChange={(e) => void handleToggleIcons(e.target.checked)}
            className="td-switch"
          />
        </label>
      </div>
    </div>
  );

  return (
    <div
      ref={container}
      className={`relative h-full flex flex-col gap-1.5 ${orbit ? "organizer-3d" : "min-h-0"} ${
        externalDragOver ? "ring-2 ring-[var(--td-accent)] rounded-xl" : ""
      }`}
      data-organizer-custom={custom}
      data-external-drag-over={externalDragOver ? "true" : undefined}
      onContextMenu={(e) => {
        const targetEl = e.target as HTMLElement | null;
        if (
          targetEl?.closest(
            'input, textarea, [contenteditable="true"], [data-hit-region="modal"]',
          )
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        void openCreateContextMenu(e.clientX, e.clientY, "blank");
      }}
    >
      {createDialog && (
        <ModalPortal>
          <div
            data-hit-region="modal"
            data-testid="organizer-create-modal"
            className="fixed inset-0 z-50 flex items-center justify-center td-backdrop p-4"
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setCreateDialog(null);
              }
            }}
          >
            <form
              onSubmit={(event) => void handleSubmitCreateDialog(event)}
              className="w-full max-w-sm rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 space-y-3 text-xs text-[var(--td-text-primary)]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-sm">
                  {createDialog.mode === "rename-created" && createDialog.isDir ? (
                    <FolderPlus size={15} className="text-amber-500" />
                  ) : (
                    <FilePlus size={15} className="text-[var(--td-accent)]" />
                  )}
                  <span>
                    {createDialog.mode === "custom-file"
                      ? "新建自定义文件"
                      : createDialog.isDir
                        ? "命名新建文件夹"
                        : "命名新建文件"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setCreateDialog(null)}
                  className="px-2 py-1 rounded-md td-surface-hover text-[0.625rem] font-medium text-[var(--td-text-secondary)]"
                >
                  {createDialog.mode === "rename-created" ? "保留默认名" : "取消"}
                </button>
              </div>

              <div className="space-y-1">
                <input
                  ref={createInputRef}
                  data-testid="organizer-create-name-input"
                  type="text"
                  value={createDialog.draft}
                  disabled={createDialog.submitting}
                  placeholder={
                    createDialog.mode === "custom-file"
                      ? "例如：notes.json、script.py、todo.txt"
                      : "输入新名称后按回车确认"
                  }
                  onChange={(event) => {
                    const value = event.target.value;
                    setCreateDialog((prev) =>
                      prev ? { ...prev, draft: value, error: null } : null,
                    );
                  }}
                  className="w-full rounded-xl px-2.5 py-1.5 text-xs border td-border-soft td-input-surface text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] caret-[var(--td-accent)] select-text selection:bg-[var(--td-accent)]/30 selection:text-[var(--td-text-primary)] outline-none focus:ring-2 focus:ring-[var(--td-accent)]"
                />
                {createDialog.mode === "rename-created" && (
                  <p className="text-[0.625rem] text-[var(--td-text-muted)]">
                    已在桌面创建「{createDialog.originalName}」，直接输入新名称回车即可改名，按 Esc 保留默认名。
                  </p>
                )}
                {createDialog.error && (
                  <div
                    role="alert"
                    className="px-2 py-1 rounded-lg td-error-surface text-[0.625rem] break-words"
                  >
                    {createDialog.error}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCreateDialog(null)}
                  className="px-2.5 py-1 rounded-lg td-surface-hover text-[0.6875rem] text-[var(--td-text-secondary)]"
                >
                  {createDialog.mode === "rename-created" ? "保留默认" : "取消"}
                </button>
                <button
                  type="submit"
                  data-testid="organizer-create-confirm"
                  disabled={createDialog.submitting || !createDialog.draft.trim()}
                  className="px-3 py-1 rounded-lg bg-[var(--td-accent)] text-white text-[0.6875rem] font-medium hover:brightness-110 disabled:opacity-60"
                >
                  {createDialog.submitting
                    ? "处理中…"
                    : createDialog.mode === "custom-file"
                      ? "立即新建"
                      : "确认命名"}
                </button>
              </div>
            </form>
          </div>
        </ModalPortal>
      )}
      {settingsOpen && onCloseSettings && (
        <CardSettingsModal
          card={card}
          schema={filteredSettingsSchema}
          withTileSize={false}
          extraContent={settingsExtraContent}
          onClose={onCloseSettings}
          onChange={(patch) => {
            onUpdateCard({ ...cardRef.current, ...patch });
          }}
        />
      )}
      {orbit && editingBackground && (
        <WallpaperEditor
          background={orbitBackground}
          onClose={() => setEditingBackground(false)}
          onApply={(nextBackground) => {
            updateOrganizer({ orbitBackground: nextBackground });
            setEditingBackground(false);
          }}
        />
      )}
      {recommending && (
        <OrganizerRecommendations
          layout={layout}
          items={shortcuts}
          width={Math.max(MIN_WIDTH, (container.current?.clientWidth ?? MIN_WIDTH) - 10)}
          tileHeight={activeMetrics.height}
          onClose={() => setRecommending(false)}
          onApply={(organizerLayout) => {
            setBoardEditing(false);
            updateOrganizer({ organizerMode: orbit ? "orbit" : "custom", organizerLayout });
            setRecommending(false);
          }}
        />
      )}
      {!custom && !orbit && (
        <div
          data-td-chrome={!compactVariant && isIconOnly ? "action" : undefined}
          className="flex items-center gap-1 shrink-0"
        >
        {!lockedKind ? (
          (
            [
              { id: "all", label: "全部" },
              { id: "app", label: "应用" },
              { id: "url", label: "网页" },
              { id: "folder", label: "目录" },
              { id: "file", label: "文件" },
            ] as const
          ).map((tab) => {
            const count = kindCounts[tab.id];
            if (compactVariant && tab.id === "file" && count === 0) return null;
            return (
              <button
                key={tab.id}
                type="button"
                data-active={effectiveKind === tab.id ? "true" : "false"}
                onClick={() => {
                  setActiveKind(tab.id);
                  setIconPage(0);
                }}
                className="td-metro-pivot-tab flex-1 py-1 px-1 text-[0.625rem] inline-flex items-center justify-center gap-1"
              >
                <span>{tab.label}</span>
                {count > 0 && (
                  <span className="text-[0.5625rem] font-mono opacity-75">{count}</span>
                )}
              </button>
            );
          })
        ) : (
          <div className="flex items-center gap-1.5 text-[0.6875rem] font-semibold text-[var(--td-text-secondary)]">
            <span className="px-2 py-0.5 rounded-full td-surface-item border td-border-soft">
              {filtered.length} 项
            </span>
          </div>
        )}
        {compactVariant && (
          <div className="ml-auto flex items-center gap-1 shrink-0">
            <button
              type="button"
              data-testid="organizer-compact-new-button"
              title="新建文件夹或文件"
              aria-label="新建文件夹或文件"
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                void openCreateContextMenu(rect.left, rect.bottom + 4, "button");
              }}
              className="inline-flex items-center justify-center w-6 h-6 rounded-lg td-surface-item border td-border-soft text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] shrink-0 cursor-pointer"
            >
              <Plus size={12} />
            </button>
            <button
              type="button"
              data-testid="organizer-compact-refresh"
              title={loading ? "正在扫描桌面文件..." : "刷新桌面文件"}
              aria-label={loading ? "扫描中" : "刷新"}
              onClick={() => void loadShortcuts()}
              disabled={loading}
              className="inline-flex items-center justify-center w-6 h-6 rounded-lg td-surface-item border td-border-soft text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] disabled:opacity-60 shrink-0 cursor-pointer"
            >
              <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            </button>
          </div>
        )}
        </div>
      )}

      {externalDragOver && (
        <div
          data-testid="organizer-drop-copy-hint"
          className="pointer-events-none absolute inset-x-2 bottom-2 z-20 flex items-center justify-center rounded-xl border td-border-soft td-modal-surface px-3 py-1.5 text-[0.6875rem] font-semibold text-[var(--td-accent)] shadow-lg"
        >
          松开以复制到桌面
        </div>
      )}

      {noticeMsg && (
        <div
          role="status"
          data-testid="organizer-copy-notice"
          className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-xl td-surface-item border td-border-soft text-[var(--td-text-primary)] text-[0.625rem] shrink-0"
        >
          <span className="truncate">{noticeMsg}</span>
          <button
            type="button"
            onClick={() => setNoticeMsg(null)}
            className="px-1 leading-none text-[var(--td-text-muted)]"
            aria-label="关闭提示"
          >
            ×
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-700 text-[0.625rem] shrink-0">
          <span role="alert" title={errorMsg} className="truncate">{errorMsg}</span>
          {!shortcuts.length && <button type="button" onClick={() => { setErrorMsg(null); void loadShortcuts(); }}>重试</button>}
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="px-1 leading-none"
            aria-label="关闭错误提示"
          >
            ×
          </button>
        </div>
      )}

      {orbit ? (
        <OrganizerOrbit style={orbitStyle} layout={orbitLayout} items={shortcuts} gridStyle={tileGridStyle}
          renderTile={(item) => renderTile(item, item.kind as OrganizerGroupKind)} />
      ) : custom ? (
        <OrganizerBoard
          value={cfg.organizerLayout}
          items={shortcuts}
          gridStyle={tileGridStyle}
          tileHeight={activeMetrics.height}
          tileWidth={activeMetrics.minWidth}
          sizeRange={sizeRange}
          renderTile={(item, size) => renderTile(item, item.kind as OrganizerGroupKind, size)}
          onSave={(organizerLayout) => updateOrganizer({ organizerLayout })}
          editing={boardEditing}
          onEditingChange={setBoardEditing}
        />
      ) : isIconOnly ? (
      <div
        ref={iconGridBoxRef}
        className="flex-1 min-h-0 flex flex-col justify-start gap-2 overflow-hidden"
        onWheel={(e) => {
          if (iconPageCount <= 1 || Math.abs(e.deltaY) < 6) return;
          setIconPage((prev) =>
            e.deltaY > 0
              ? (prev + 1) % iconPageCount
              : (prev - 1 + iconPageCount) % iconPageCount,
          );
        }}
      >
        {filtered.length === 0 ? (
          <div className="h-full min-h-[100px] flex items-center justify-center text-[0.6875rem] text-[var(--td-text-muted)]">
            当前分类下暂无桌面项目
          </div>
        ) : (
          <div style={tileGridStyle} className="grid content-start min-h-0 overflow-y-auto">
            {iconPageItems.map((item) =>
              renderTile(
                item,
                (effectiveKind === "all" ? item.kind : effectiveKind) as OrganizerGroupKind,
              ),
            )}
          </div>
        )}
        {iconPageCount > 1 && (
          <div
            data-testid="organizer-icon-pagination"
            className="flex items-center justify-center gap-2 pt-0.5 shrink-0"
          >
            <button
              type="button"
              aria-label="上一页快捷方式"
              onClick={() =>
                setIconPage((prev) => (prev - 1 + iconPageCount) % iconPageCount)
              }
              className="px-1.5 py-0.5 rounded-full text-[0.6875rem] text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] hover:td-surface-hover cursor-pointer"
            >
              ‹
            </button>
            <div className="flex items-center gap-1.5">
              {Array.from({ length: iconPageCount }).map((_, idx) => (
                <button
                  key={idx}
                  type="button"
                  aria-label={`快捷方式第 ${idx + 1} 页`}
                  aria-current={idx === safeIconPage ? "page" : undefined}
                  onClick={() => setIconPage(idx)}
                  className={`h-1.5 rounded-full transition-[width,background-color] duration-150 cursor-pointer ${
                    idx === safeIconPage
                      ? "w-3.5 bg-[var(--td-accent)]"
                      : "w-1.5 bg-[var(--td-text-muted)] opacity-45 hover:opacity-80"
                  }`}
                />
              ))}
            </div>
            <button
              type="button"
              aria-label="下一页快捷方式"
              onClick={() => setIconPage((prev) => (prev + 1) % iconPageCount)}
              className="px-1.5 py-0.5 rounded-full text-[0.6875rem] text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] hover:td-surface-hover cursor-pointer"
            >
              ›
            </button>
          </div>
        )}
      </div>
      ) : (
      <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 space-y-2">
        {filtered.length === 0 ? (
          <div className="h-full min-h-[100px] flex items-center justify-center text-[0.6875rem] text-[var(--td-text-muted)]">
            当前分类下暂无桌面项目
          </div>
        ) : effectiveKind !== "all" ? (
          <div style={tileGridStyle} className="grid">
            {filtered.map((item) => renderTile(item, effectiveKind))}
          </div>
        ) : (
          order.map((kind) => {
            const groupItems = grouped[kind];
            if (groupItems.length === 0) {
              return null;
            }
            const groupMeta = ORGANIZER_GROUP_META[kind];
            return (
              <div key={kind}>
                <div className="flex items-center gap-1.5 text-[0.625rem] font-bold tracking-wide text-[var(--td-text-muted)] mb-1">
                  <span
                    className="td-metro-group-dot"
                    style={{ "--tile-rgb": groupMeta.rgb } as CSSProperties}
                  />
                  <span>{groupMeta.title}</span>
                  <span className="font-mono opacity-75">
                    ({groupItems.length})
                  </span>
                </div>
                <div style={tileGridStyle} className="grid">
                  {groupItems.map((item) => renderTile(item, kind))}
                </div>
              </div>
            );
          })
        )}
      </div>
      )}
    </div>
  );
}

const TODO_PRIORITIES: Array<"high" | "medium" | "low"> = [
  "high",
  "medium",
  "low",
];

/** 待办卡顶层筛选：只有「未完成 / 全部」两个（「全部」= 已完成灰化追加在尾部） */
type TodoFilter = "active" | "all";
const TODO_PRIORITY_DOT: Record<"high" | "medium" | "low", string> = {
  high: "bg-red-500",
  medium: "bg-amber-500",
  low: "bg-blue-500",
};
const TODO_PRIORITY_LABEL: Record<"high" | "medium" | "low", string> = {
  high: "高优先级",
  medium: "中优先级",
  low: "低优先级",
};
const TODO_PRIORITY_RGB: Record<"high" | "medium" | "low", string> = {
  high: METRO_TONE_RGB["file-pdf"],
  medium: METRO_TONE_RGB.folder,
  low: METRO_TONE_RGB.app,
};

/** 本地日期戳 YYYY-MM-DD，用于周期条目的「今天已完成」判断 */
function todayStamp(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}


/** 本地当天零点的毫秒时间戳 */

/**
 * 原生快捷待办清单卡片（与 cards.json 实时双态双向同步）
 */
function TodoListNativeCard({
  card,
  onUpdateCard,
  compactVariant = false,
  initialTabOverride,
}: {
  card: CardInstance;
  onUpdateCard: (next: CardInstance) => void;
  compactVariant?: boolean;
  initialTabOverride?: "once" | "recurring" | "calendar";
}) {
  const cfg = card.pluginConfig ?? {};
  const todos: TodoEntry[] = Array.isArray(cfg.todos)
    ? (cfg.todos as TodoEntry[])
    : [];
  const defaultPriority =
    typeof cfg.defaultPriority === "string" &&
    TODO_PRIORITIES.includes(cfg.defaultPriority as TodoEntry["priority"])
      ? (cfg.defaultPriority as TodoEntry["priority"])
      : "medium";

  // 卡级设置：默认 Tab / 默认筛选取卡片配置，设置项变化时通过下方 effect 同步到当前卡片；
  const defaultTab: "once" | "recurring" | "calendar" =
    initialTabOverride ??
    (cfg.defaultTab === "recurring"
      ? "recurring"
      : cfg.defaultTab === "calendar"
        ? "calendar"
        : "once");
  // 新主题（卡栈缩略/hover 放大预览）同样遵循用户的「默认筛选」设置：
  // 未设置为 active 时隐藏已完成条目，设置为 all 时才展示全部（不再强制预览显示全部）。
  const defaultFilter: TodoFilter = cfg.defaultFilter === "all" ? "all" : "active";

  const [filter, setFilter] = useState<TodoFilter>(defaultFilter);
  const [tab, setTab] = useState<"once" | "recurring" | "calendar">(defaultTab);

  useCardBusHandler({
    cardId: card.id,
    typeId: "todo-list",
    title: card.title,
    handlers: {
      "todo.focus_tab": (params) => {
        const nextTab = params.tab;
        if (nextTab === "once" || nextTab === "recurring" || nextTab === "calendar") {
          setTab(nextTab);
          return { tab: nextTab };
        }
        throw new Error("tab 仅支持 once / recurring / calendar");
      },
    },
  });
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<{ id: string; recurrence: Recurrence } | null>(null);
  const [draftPriority, setDraftPriority] =
    useState<TodoEntry["priority"]>(defaultPriority);
  const [draftText, setDraftText] = useState("");
  // 周期条目的「下次触发」由后端按规则算：按条目缓存，供「完成本次」的提示文案用
  const [nextFire, setNextFire] = useState<Record<string, string>>({});

  useEffect(() => {
    setDraftPriority(defaultPriority);
  }, [defaultPriority]);

  // 默认 Tab / 默认筛选是“设置项即改即生效”的默认值：仅在配置里的默认值真的变化时同步到当前卡片，
  // 用户手动切换 Tab / 筛选后，其他设置（或待办数据）变化不会把视图重置回默认值。
  useEffect(() => {
    setTab(defaultTab);
  }, [defaultTab]);

  useEffect(() => {
    setFilter(defaultFilter);
  }, [defaultFilter]);

  const updateTodos = (nextTodos: TodoEntry[]) => {
    onUpdateCard({
      ...card,
      pluginConfig: {
        ...(card.pluginConfig ?? {}),
        todos: nextTodos,
      },
    });
  };

  // 每分钟重渲染一次：跨零点后「今天已完成」能自动恢复
  const [dayTick, setDayTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setDayTick((n) => n + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const today = useMemo(() => todayStamp(), [dayTick]);

  // 列表顺序统一交给 sortTodos：新建只往数组末尾 push，显示顺序不在写入时插队
  const { active: activeOnce, done: doneOnce } = useMemo(
    () => sortTodos(todos),
    [todos],
  );
  const recurringItems = useMemo(
    () => todos.filter((item) => item.kind === "recurring"),
    [todos],
  );
  // 默认筛选只显示未完成；切到「全部」时说明完成项灰化追加在尾部（不折叠、不分段）
  const visibleOnce: TodoEntry[] =
    filter === "all" ? [...activeOnce, ...doneOnce] : activeOnce;

  const pendingCount =
    tab === "recurring"
      ? recurringItems.filter((item) => item.lastDoneDate !== today).length
      : activeOnce.length;

  const emptyHint =
    tab === "recurring"
      ? "暂无周期提醒，点下方按钮新建"
      : filter === "all"
        ? "暂无待办事项，输入后回车添加"
        : "暂无未完成待办，输入后回车添加";

  /** 一次性条目：done 翻转时同步写 / 清 completedAt（灰化与排序都依赖它） */
  const toggleOnce = (todo: TodoEntry) => {
    updateTodos(
      todos.map((t) => {
        if (t.id !== todo.id) return t;
        if (t.done) {
          return { ...t, done: false, completedAt: undefined };
        }
        return { ...t, done: true, completedAt: new Date().toISOString() };
      }),
    );
  };

  /** 一次性条目删除：连带清掉提醒表里的记录，避免删了还弹 */
  const deleteOnce = (todo: TodoEntry) => {
    void reminderDeleteBySource(card.id, todo.id).catch(() => {
      // 提醒表未就绪时忽略：本地条目照删
    });
    updateTodos(todos.filter((t) => t.id !== todo.id));
  };

  /**
   * 周期条目动作：本地状态先落地，再按 producerEntryId 找到 reminder 行，用它的真实
   * nextFireAt 作为 occurrenceAt，后端才能把 done / skip 精确落到这一次触发上。
   */
  const actRecurring = async (
    todo: TodoEntry,
    action: "done" | "skip" | "pause",
  ) => {
    try {
      const rows = await reminderQuery({ producerCardId: card.id });
      const row = rows.find((item) => item.producerEntryId === todo.id);
      if (row) {
        await reminderAct({
          id: row.id,
          occurrenceAt: actionOccurrenceAt(row),
          action,
        });
      }
    } catch {
      // 提醒表未就绪时不打扰用户：本地状态照旧生效
    }
    if (action === "pause") {
      // 暂停落在提醒表的 state=paused，卡片侧不再冗余一个本地字段
      return;
    }
    updateTodos(
      todos.map((t) => {
        if (t.id !== todo.id) return t;
        if (action === "done") {
          // 完成本次：只标今天完成，明天照常复活，不进「已完成」段
          return { ...t, lastDoneDate: today };
        }
        // 跳过本次：把今天压过去，但不计数（不写 lastDoneDate）
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        tomorrow.setHours(0, 0, 0, 0);
        return { ...t, snoozedUntil: tomorrow.toISOString() };
      }),
    );
  };

  /** 删除周期条目：连带清理提醒表记录 */
  const deleteRecurring = (todo: TodoEntry) => {
    void reminderDeleteBySource(card.id, todo.id).catch(() => {
      // 同上：提醒表失败不影响本地删除
    });
    updateTodos(todos.filter((t) => t.id !== todo.id));
  };

  // 「下次触发」问后端要：只有规则签名变了才重算，避免每次渲染都打 IPC
  const recurringKey = recurringItems
    .map(
      (item) =>
        `${item.id}|${item.recurrence?.mode ?? ""}|${item.recurrence?.cron ?? item.recurrence?.everyN?.n ?? ""}|${item.recurrence?.time ?? ""}`,
    )
    .join(";");
  useEffect(() => {
    const targets = recurringItems.filter((item) => item.recurrence);
    if (targets.length === 0) {
      return;
    }
    let mounted = true;
    void Promise.all(
      targets.map(async (item) => {
        const iso = await reminderPreview(item.recurrence as Recurrence).catch(
          () => null,
        );
        return [item.id, iso] as const;
      }),
    ).then((entries) => {
      if (!mounted) {
        return;
      }
      const next: Record<string, string> = {};
      entries.forEach(([id, iso]) => {
        if (iso) {
          next[id] = iso;
        }
      });
      setNextFire(next);
    });
    return () => {
      mounted = false;
    };
    // 只依赖「规则签名」：todos 数组每次渲染都是新引用
  }, [recurringKey]);

  // 提醒提前量：卡片级显式设置优先（"none" = 跟随全局），否则用全局 defaultLeadMinutes
  const cardLeadRaw =
    typeof cfg.defaultReminderLead === "string" ? cfg.defaultReminderLead : "none";
  const [globalLeadMinutes, setGlobalLeadMinutes] = useState(0);
  useEffect(() => {
    void (async () => {
      try {
        const next = await loadSettings();
        setGlobalLeadMinutes(next.reminders?.defaultLeadMinutes ?? 0);
      } catch {
        setGlobalLeadMinutes(0);
      }
    })();
  }, []);
  const reminderLeadMinutes =
    cardLeadRaw === "none" ? globalLeadMinutes : Number.parseInt(cardLeadRaw, 10) || 0;

  /** 每条待办「已经写进提醒服务」的签名：没变就不再 put，避免把日历改期冲回旧时间 */
  const reminderSyncRef = useRef<Map<string, string>>(new Map());
  const reminderSeededRef = useRef(false);
  const todosRef = useRef(todos);
  const updateTodosRef = useRef(updateTodos);
  useEffect(() => {
    todosRef.current = todos;
    updateTodosRef.current = updateTodos;
  });

  const reminderSignature = todos
    .map(
      (t) =>
        `${t.id}|${t.done ? "1" : "0"}|${t.remindAt ?? ""}|${t.recurrence ? JSON.stringify(t.recurrence) : ""}|${t.text}`,
    )
    .join(";");

  /** 提醒服务里应存的触发时刻（已扣掉提前量） */
  const desiredFireAt = (todo: TodoEntry) =>
    todo.recurrence
      ? undefined
      : todo.remindAt
        ? new Date(
            Date.parse(todo.remindAt) - reminderLeadMinutes * 60_000,
          ).toISOString()
        : undefined;

  const syncSignature = (todo: TodoEntry) =>
    `${todo.remindAt ?? ""}|${todo.recurrence ? JSON.stringify(todo.recurrence) : ""}|${reminderLeadMinutes}|${todo.text}`;

  // 把带提醒的条目同步进提醒服务：首次以库里为准（只补缺失），之后只在用户改动该条时 upsert
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let rows: ReminderView[] = [];
      try {
        rows = await reminderQuery({ producerCardId: card.id });
      } catch {
        rows = [];
      }
      const existing = new Set(rows.map((row) => row.producerEntryId));
      for (const todo of todos) {
        if (cancelled) {
          return;
        }
        const hasReminder = Boolean(todo.remindAt ?? todo.recurrence);
        if (!hasReminder || (todo.done && !todo.recurrence)) {
          if (existing.has(todo.id)) {
            await reminderDeleteBySource(card.id, todo.id).catch(() => {});
            existing.delete(todo.id);
          }
          reminderSyncRef.current.set(todo.id, "none");
          continue;
        }
        const signature = syncSignature(todo);
        if (reminderSeededRef.current && existing.has(todo.id)) {
          // 用户没改这条 → 保持库里的时间（日历可能已经改过）
          if (reminderSyncRef.current.get(todo.id) === signature) {
            continue;
          }
        }
        if (!reminderSeededRef.current && existing.has(todo.id)) {
          reminderSyncRef.current.set(todo.id, signature);
          continue;
        }
        try {
          await reminderPut({
            producerCardId: card.id,
            entryId: todo.id,
            title: todo.text || "待办提醒",
            kind: todo.recurrence ? "recurring" : "once",
            fireAt: desiredFireAt(todo),
            recurrence: todo.recurrence as unknown as Record<string, unknown> | undefined,
            payload: {
              onAct: "mark-done",
              reveal: { cardId: card.id, entryId: todo.id },
            },
          });
          reminderSyncRef.current.set(todo.id, signature);
          existing.add(todo.id);
        } catch {
          // 提醒服务不可用时不影响本地待办
        }
      }
      reminderSeededRef.current = true;
    })();
    return () => {
      cancelled = true;
    };
    // 只看「提醒相关字段」的签名，避免每次输入都打 IPC
  }, [reminderSignature, reminderLeadMinutes, card.id]);

  // 日历改期写在 reminders 表里：把外部改期回写到 todo.remindAt，列表与日历不再互相打架
  useEffect(() => {
    const unlisten = listenRemindersUpdated(() => {
      void (async () => {
        let rows: ReminderView[] = [];
        try {
          rows = await reminderQuery({ producerCardId: card.id });
        } catch {
          return;
        }
        const byEntry = new Map(rows.map((row) => [row.producerEntryId, row]));
        let changed = false;
        const nextTodos = todosRef.current.map((todo) => {
          const row = byEntry.get(todo.id);
          if (!row || todo.recurrence || !row.nextFireAt) {
            return todo;
          }
          const fireAt = Date.parse(row.nextFireAt);
          if (!Number.isFinite(fireAt)) {
            return todo;
          }
          const expected = fireAt + reminderLeadMinutes * 60_000;
          const current = todo.remindAt ? Date.parse(todo.remindAt) : Number.NaN;
          if (Number.isFinite(current) && Math.abs(current - expected) < 1000) {
            return todo;
          }
          changed = true;
          const nextRemindAt = new Date(expected).toISOString();
          // 记下新签名，避免正向同步立刻把它改回去
          reminderSyncRef.current.set(todo.id, `${nextRemindAt}|${todo.recurrence ? JSON.stringify(todo.recurrence) : ""}|${reminderLeadMinutes}|${todo.text}`);
          return { ...todo, remindAt: nextRemindAt };
        });
        if (changed) {
          updateTodosRef.current(nextTodos);
        }
      })();
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [card.id, reminderLeadMinutes]);

  if (compactVariant) {
    return (
      <CompactTodoSticker
        activeTodos={activeOnce}
        pendingCount={pendingCount}
        draftText={draftText}
        onDraftTextChange={setDraftText}
        onQuickAdd={() => {
          const text = draftText.trim();
          if (!text) return;
          setDraftText("");
          updateTodos([
            ...todos,
            {
              id: `todo-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              text,
              priority: draftPriority,
              done: false,
            },
          ]);
        }}
        onToggleTodo={toggleOnce}
        renderExpandedPanel={(expandedTab) => (
          <TodoListNativeCard
            card={card}
            onUpdateCard={onUpdateCard}
            compactVariant={false}
            initialTabOverride={expandedTab}
          />
        )}
      />
    );
  }

  return (
    <div className="h-full flex flex-col gap-1.5 min-h-0">
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="flex gap-1">
          {(
            [
              { id: "once", label: "待办" },
              { id: "recurring", label: "周期" },
              { id: "calendar", label: "日历" },
            ] as const
          ).map((option) => (
            <button
              key={option.id}
              type="button"
              data-testid={`todo-tab-${option.id}`}
              data-active={tab === option.id ? "true" : "false"}
              onClick={() => setTab(option.id)}
              className="td-surface-tab px-2.5 py-0.5 rounded-lg text-[0.625rem]"
            >
              {option.label}
            </button>
          ))}
        </div>
        <span className="px-2 py-0.5 rounded-full bg-[var(--td-accent)] text-white text-[0.625rem] font-semibold">
          {pendingCount} {tab === "recurring" ? "待提醒" : "待办"}
        </span>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {(
          [
            { id: "active", label: "未完成" },
            { id: "all", label: "全部" },
          ] as const
        ).map((option) => (
          <button
            key={option.id}
            type="button"
            data-testid={`todo-filter-${option.id}`}
            data-active={filter === option.id ? "true" : "false"}
            onClick={() => setFilter(option.id)}
            className="td-surface-tab px-2 py-0.5 rounded-md text-[0.6875rem]"
          >
            {option.label}
          </button>
        ))}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          title={`优先级：${TODO_PRIORITY_LABEL[draftPriority]}（点击切换）`}
          onClick={() => {
            const idx = TODO_PRIORITIES.indexOf(draftPriority);
            setDraftPriority(TODO_PRIORITIES[(idx + 1) % TODO_PRIORITIES.length]);
          }}
          className="w-6 h-6 rounded-lg border td-border-soft td-surface-item flex items-center justify-center shrink-0"
        >
          <span
            className={`w-2.5 h-2.5 rounded-full ${TODO_PRIORITY_DOT[draftPriority]}`}
          />
        </button>
        <input
          type="text"
          value={draftText}
          onChange={(e) => setDraftText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            const text = draftText.trim();
            if (!text) return;
            if (tab === "recurring") {
              // 周期条目先起名，再进编辑器确认规则；未点确认不写卡片数据
              setEditorOpen(true);
              return;
            }
            setDraftText("");
            // 新建只 push 到末尾：显示顺序由 sortTodos 决定，写入时不再插队到最前
            updateTodos([
              ...todos,
              {
                id: `todo-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                text,
                priority: draftPriority,
                done: false,
              },
            ]);
          }}
          placeholder="输入待办后按 Enter 添加..."
          className="flex-1 min-w-0 px-2.5 py-1 rounded-lg border td-border-soft td-surface-item text-[0.6875rem] text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none focus:border-[var(--td-accent)]"
        />
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto space-y-1 pr-0.5">
        {tab === "calendar" ? (
          <TodoCalendar weekStartsOn={cfg.weekStartsOn === "sunday" ? "sunday" : "monday"} />
        ) : tab === "recurring" ? (
          recurringItems.length === 0 ? (
            <div className="h-full min-h-[80px] flex items-center justify-center text-[0.6875rem] text-[var(--td-text-muted)]">
              {emptyHint}
            </div>
          ) : (
            recurringItems.map((item) => {
              const doneToday = item.lastDoneDate === today;
              const skipped =
                !doneToday &&
                Boolean(item.snoozedUntil) &&
                new Date(item.snoozedUntil as string).getTime() > Date.now();
              const nextIso = nextFire[item.id];
              const metaTail = doneToday
                ? "本次已完成"
                : skipped
                  ? "已跳过本次"
                  : nextIso
                    ? `下次 ${formatRemindLabel(nextIso)}`
                    : "下次触发待计算";
              return (
                <div
                  key={item.id}
                  style={{ "--tile-rgb": METRO_TONE_RGB.app } as CSSProperties}
                  className={`flex items-center gap-2 px-2 py-1.5 rounded-lg td-surface-row ${
                    doneToday ? "td-surface-row-subtle" : ""
                  }`}
                >
                  {/* 周期条目没有「永久完成」：行首是「完成本次」，跳过 / 暂停 / 编辑 / 删除收进 ⋯ */}
                  <ReminderActions
                    variant="row"
                    nextFireLabel={
                      nextIso ? formatRemindLabel(nextIso) : undefined
                    }
                    onDone={() => actRecurring(item, "done")}
                    onSkip={() => actRecurring(item, "skip")}
                    onPause={() => actRecurring(item, "pause")}
                    onEdit={() =>
                      setEditing({
                        id: item.id,
                        recurrence: item.recurrence as Recurrence,
                      })
                    }
                    onDelete={() => deleteRecurring(item)}
                  >
                    <div
                      style={
                        doneToday
                          ? {
                              textDecorationLine: "line-through",
                              textDecorationThickness: "1.6px",
                              textDecorationColor: "currentColor",
                            }
                          : undefined
                      }
                      className={`text-[0.6875rem] break-words ${
                        doneToday
                          ? "line-through opacity-65 text-[var(--td-text-muted)]"
                          : "text-[var(--td-text-primary)]"
                      }`}
                    >
                      {item.text}
                    </div>
                    <button
                      type="button"
                      data-testid={`todo-edit-recurring-${item.id}`}
                      title="点击修改周期规则"
                      onClick={() =>
                        setEditing({
                          id: item.id,
                          recurrence: item.recurrence as Recurrence,
                        })
                      }
                      className="mt-0.5 block max-w-full truncate rounded-md px-1 text-left text-[0.5625rem] td-surface-hover text-[var(--td-text-muted)]"
                    >
                      {item.recurrence?.human ?? "周期"} · {metaTail} ✎
                    </button>
                  </ReminderActions>
                </div>
              );
            })
          )
        ) : visibleOnce.length === 0 ? (
          <div className="h-full min-h-[80px] flex items-center justify-center text-[0.6875rem] text-[var(--td-text-muted)]">
            {emptyHint}
          </div>
        ) : (
          visibleOnce.map((item) => {
            const p: TodoEntry["priority"] = TODO_PRIORITIES.includes(
              item.priority,
            )
              ? item.priority
              : "medium";
            const finished = Boolean(item.done);
            const rowRgb = finished
              ? METRO_TONE_RGB["file-default"]
              : TODO_PRIORITY_RGB[p];
            return (
              <div
                key={item.id}
                style={{ "--tile-rgb": rowRgb } as CSSProperties}
                className={`flex items-center gap-2 px-2 py-1.5 rounded-lg td-surface-row ${
                  finished ? "td-surface-row-subtle" : ""
                }`}
              >
                <input
                  type="checkbox"
                  checked={finished}
                  aria-label={finished ? "标记为未完成" : "标记为已完成"}
                  onChange={() => toggleOnce(item)}
                  className="td-checkbox"
                />
                <button
                  type="button"
                  title="点击切换优先级"
                  onClick={() => {
                    const idx = TODO_PRIORITIES.indexOf(p);
                    const nextP =
                      TODO_PRIORITIES[(idx + 1) % TODO_PRIORITIES.length];
                    updateTodos(
                      todos.map((t) =>
                        t.id === item.id ? { ...t, priority: nextP } : t,
                      ),
                    );
                  }}
                  className={`w-2.5 h-2.5 rounded-full shrink-0 ${TODO_PRIORITY_DOT[p]}`}
                />
                <span
                  style={
                    finished
                      ? {
                          textDecorationLine: "line-through",
                          textDecorationThickness: "1.6px",
                          textDecorationColor: "currentColor",
                        }
                      : undefined
                  }
                  className={`flex-1 min-w-0 text-[0.6875rem] break-words ${
                    finished
                      ? "line-through opacity-65 text-[var(--td-text-muted)]"
                      : "text-[var(--td-text-primary)]"
                  }`}
                >
                  {item.text}
                </span>
                {!finished && (
                  <>
                    <ReminderTimeField
                      value={item.remindAt}
                      onChange={(iso) =>
                        updateTodos(
                          todos.map((t) =>
                            t.id === item.id ? { ...t, remindAt: iso } : t,
                          ),
                        )
                      }
                    />
                    {item.snoozedUntil &&
                      new Date(item.snoozedUntil).getTime() > Date.now() && (
                        <span className="shrink-0 text-[0.5625rem] text-[var(--td-text-muted)]">
                          已稍后{" "}
                          {new Date(item.snoozedUntil).toLocaleTimeString(
                            "zh-CN",
                            { hour: "2-digit", minute: "2-digit" },
                          )}
                        </span>
                      )}
                  </>
                )}
                <button
                  type="button"
                  title="删除"
                  onClick={() => deleteOnce(item)}
                  className="text-xs text-[var(--td-text-muted)] hover:text-rose-500 px-1 leading-none"
                >
                  ×
                </button>
              </div>
            );
          })
        )}
      </div>

      {tab === "recurring" && (editorOpen || editing ? (
        <div className="shrink-0">
          <RecurrenceEditor
            initial={editing?.recurrence}
            onCancel={() => {
              setEditing(null);
              setEditorOpen(false);
            }}
            onCommit={(recurrence) => {
              if (editing) {
                updateTodos(
                  todos.map((t) => (t.id === editing.id ? { ...t, recurrence } : t)),
                );
                setEditing(null);
                return;
              }
              updateTodos([
                ...todos,
                {
                  id: `todo-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                  text: draftText.trim() || "新周期提醒",
                  done: false,
                  priority: draftPriority,
                  kind: "recurring",
                  recurrence,
                },
              ]);
              setDraftText("");
              setEditorOpen(false);
            }}
          />
        </div>
      ) : (
        <button
          type="button"
          data-testid="todo-add-recurring"
          onClick={() => setEditorOpen(true)}
          className="text-[0.6875rem] px-2 py-1 rounded-lg td-surface-hover self-start shrink-0"
        >
          + 新建周期提醒
        </button>
      ))}
    </div>
  );
}

/**
 * 原生提醒卡：只保留管理面板（完整列表、暂停、删除、查看来源）
 * 到点提醒由胶囊或系统通知承担；本卡默认隐藏，入口在胶囊齿轮与设置窗
 */
function ReminderBoardNativeCard({
  card,
}: {
  card: CardInstance;
}) {
  return (
    <ReminderManagerPanel
          onOpenCapsule={() => {
            void capsuleShow().catch(() => {});
          }}
      card={card}
      onOpenSettings={() => void openSettingsWindow("reminders")}
    />
  );
}
/** 透明图片棋盘格背景（柔和低对比，浅色/深色主题下皆可辨识透明通道） */
const CLIPBOARD_IMAGE_CHECKER_STYLE: CSSProperties = {
  backgroundImage:
    "linear-gradient(45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.14) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.14) 75%)",
  backgroundSize: "10px 10px",
  backgroundPosition: "0 0, 0 5px, 5px -5px, -5px 0px",
};

export function ClipboardHistoryNativeCard({
  onModalOpenChange,
}: {
  onModalOpenChange?: (open: boolean) => void;
} = {}) {
  const [activeKind, setActiveKind] = useState<"all" | "text" | "image" | "link">(
    "all",
  );
  const [keyword, setKeyword] = useState("");
  const [items, setItems] = useState<ClipboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [copyingId, setCopyingId] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [previewEntry, setPreviewEntry] = useState<ClipboardEntry | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [loadedImages, setLoadedImages] = useState<Record<string, boolean>>({});
  const filterRef = useRef({ activeKind, keyword });
  filterRef.current = { activeKind, keyword };
  const toastTimerRef = useRef<number | null>(null);
  const lastSelectedIdRef = useRef<string | null>(null);
  const refreshSeqRef = useRef(0);
  const didInitialSyncRef = useRef(false);
  const prevKeywordRef = useRef(keyword);
  const onModalOpenChangeRef = useRef(onModalOpenChange);
  onModalOpenChangeRef.current = onModalOpenChange;

  const previewSrc = previewEntry
    ? resolveClipboardImageSrc(previewEntry.imagePath)
    : undefined;
  const isPreviewModalOpen = Boolean(previewEntry && previewSrc);

  useEffect(() => {
    onModalOpenChangeRef.current?.(isPreviewModalOpen);
  }, [isPreviewModalOpen]);

  useEffect(() => {
    return () => {
      onModalOpenChangeRef.current?.(false);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!previewEntry && !selectionMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (previewEntry) {
        setPreviewEntry(null);
      } else if (selectionMode) {
        setSelectionMode(false);
        setSelectedIds([]);
        lastSelectedIdRef.current = null;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewEntry, selectionMode]);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastMsg(msg);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastMsg(null);
    }, 1400);
  }, []);

  const refresh = useCallback(
    async (syncFirst: boolean, kindOverride?: string, kwOverride?: string) => {
      const seq = ++refreshSeqRef.current;
      setLoading(true);
      try {
        if (syncFirst) {
          await syncSystemClipboard().catch(() => false);
        }
        const kind = kindOverride ?? filterRef.current.activeKind;
        const kw = kwOverride ?? filterRef.current.keyword;
        const list = await queryClipboardHistory(kind, kw);
        if (seq !== refreshSeqRef.current) return;
        const safeList = Array.isArray(list) ? list : [];
        setItems(safeList);
        // 列表刷新时同步裁剪已不存在的选中 ID 与图片加载状态缓存，避免长期驻留内存增长
        const validIds = new Set(safeList.map((item) => item.id));
        setSelectedIds((prev) =>
          prev.length === 0 ? prev : prev.filter((id) => validIds.has(id)),
        );
        const pruneRecord = (prev: Record<string, boolean>) => {
          const keys = Object.keys(prev);
          if (keys.length === 0 || keys.every((id) => validIds.has(id))) {
            return prev;
          }
          const next: Record<string, boolean> = {};
          for (const id of keys) {
            if (validIds.has(id)) {
              next[id] = prev[id];
            }
          }
          return next;
        };
        setBrokenImages(pruneRecord);
        setLoadedImages(pruneRecord);
        // 同步更新预览中的条目状态（如星标切换或被删除）
        setPreviewEntry((prev) => {
          if (!prev) return null;
          return safeList.find((item) => item.id === prev.id) ?? null;
        });
      } catch {
        if (seq !== refreshSeqRef.current) return;
        setItems([]);
      } finally {
        if (seq === refreshSeqRef.current) {
          setLoading(false);
          setHasLoaded(true);
        }
      }
    },
    [],
  );

  useEffect(() => {
    // 仅首次挂载时主动同步一次系统剪贴板；后续切换分类或输入搜索词直接查询本地 SQLite，避免高频抢占剪贴板锁与重压缩大图
    if (!didInitialSyncRef.current) {
      didInitialSyncRef.current = true;
      prevKeywordRef.current = keyword;
      void refresh(true, activeKind, keyword);
      return;
    }
    const keywordChanged = prevKeywordRef.current !== keyword;
    prevKeywordRef.current = keyword;
    if (keywordChanged) {
      const timer = window.setTimeout(() => {
        void refresh(false, activeKind, keyword);
      }, 140);
      return () => window.clearTimeout(timer);
    }
    void refresh(false, activeKind, keyword);
  }, [activeKind, keyword, refresh]);

  useEffect(() => {
    setConfirmClearOpen(false);
    setSelectedIds([]);
    lastSelectedIdRef.current = null;
  }, [activeKind]);

  useEffect(() => {
    const cleanups: Array<() => void> = [];
    const onVisible = () => {
      if (!document.hidden) {
        void refresh(true);
      }
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    safeSubscribe(
      () =>
        listenEvent("state:clipboard-updated", () => {
          void refresh(false);
        }),
      cleanups,
    );
    safeSubscribe(
      () =>
        listenEvent("drawer:shown", () => {
          void refresh(true);
        }),
      cleanups,
    );
    return () => {
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      cleanups.forEach((fn) => fn());
    };
  }, [refresh]);

  const kindLabel = (kind: string) => {
    if (kind === "image") return "图片";
    if (kind === "link") return "链接";
    return "文本";
  };

  const handleCopyEntry = useCallback(
    async (entry: ClipboardEntry) => {
      setCopyingId(entry.id);
      try {
        if (entry.kind === "image") {
          if (!entry.imagePath) {
            showToast("图片数据不可用");
            return;
          }
          await writeSystemClipboardImage(entry.imagePath);
          showToast("已复制图片到剪贴板");
          return;
        }
        await writeSystemClipboard(entry.content);
        showToast("已复制到剪贴板");
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : typeof err === "string"
              ? err
              : "";
        showToast(msg || (entry.kind === "image" ? "复制图片失败" : "复制失败"));
      } finally {
        setCopyingId((prev) => (prev === entry.id ? null : prev));
      }
    },
    [showToast],
  );

  const handleDeleteEntry = useCallback(
    async (entry: ClipboardEntry) => {
      try {
        const deleted = await deleteClipboardEntry(entry.id);
        if (deleted) {
          setItems((prev) => prev.filter((item) => item.id !== entry.id));
          setPreviewEntry((prev) => (prev?.id === entry.id ? null : prev));
          showToast("已删除记录");
          void refresh(false);
        } else {
          showToast("记录不存在");
          void refresh(false);
        }
      } catch {
        showToast("删除失败");
      }
    },
    [refresh, showToast],
  );

  const handleClearHistory = useCallback(
    async (keepPinned: boolean) => {
      if (clearing) return;
      setClearing(true);
      try {
        const deleted = await clearClipboardHistory({
          keepPinned,
          kindFilter: activeKind,
        });
        setConfirmClearOpen(false);
        if (deleted > 0) {
          showToast(`已清空 ${deleted} 条记录`);
        } else {
          showToast("没有可清空的记录");
        }
        void refresh(false);
      } catch {
        showToast("清空失败");
      } finally {
        setClearing(false);
      }
    },
    [activeKind, clearing, refresh, showToast],
  );

  const unpinnedCount = useMemo(
    () => items.filter((item) => !item.pinned).length,
    [items],
  );
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allVisibleSelected =
    items.length > 0 && selectedIds.length === items.length;

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds([]);
    lastSelectedIdRef.current = null;
  }, []);

  const enterSelectionMode = useCallback((initialId?: string) => {
    clearTileSelection();
    setConfirmClearOpen(false);
    setSelectionMode(true);
    if (initialId) {
      setSelectedIds((prev) =>
        prev.includes(initialId) ? prev : [...prev, initialId],
      );
      lastSelectedIdRef.current = initialId;
    }
  }, []);

  const toggleSelectEntry = useCallback(
    (entryId: string, shiftKey = false) => {
      const anchorId = lastSelectedIdRef.current;
      lastSelectedIdRef.current = entryId;
      setSelectedIds((prev) => {
        if (shiftKey && anchorId) {
          const anchorIdx = items.findIndex((item) => item.id === anchorId);
          const targetIdx = items.findIndex((item) => item.id === entryId);
          if (anchorIdx >= 0 && targetIdx >= 0) {
            const [start, end] =
              anchorIdx <= targetIdx
                ? [anchorIdx, targetIdx]
                : [targetIdx, anchorIdx];
            const next = new Set(prev);
            for (let i = start; i <= end; i += 1) {
              next.add(items[i].id);
            }
            return Array.from(next);
          }
        }
        return prev.includes(entryId)
          ? prev.filter((id) => id !== entryId)
          : [...prev, entryId];
      });
    },
    [items],
  );

  const handleToggleSelectAll = useCallback(() => {
    if (allVisibleSelected) {
      setSelectedIds([]);
      lastSelectedIdRef.current = null;
    } else {
      setSelectedIds(items.map((item) => item.id));
    }
  }, [allVisibleSelected, items]);

  const handleBatchDeleteSelected = useCallback(async () => {
    if (batchDeleting || selectedIds.length === 0) return;
    const targets = [...selectedIds];
    setBatchDeleting(true);
    try {
      const deleted = await deleteClipboardEntries(targets);
      const targetSet = new Set(targets);
      setItems((prev) => prev.filter((item) => !targetSet.has(item.id)));
      setPreviewEntry((prev) => (prev && targetSet.has(prev.id) ? null : prev));
      exitSelectionMode();
      showToast(deleted > 0 ? `已删除 ${deleted} 条记录` : "没有可删除的记录");
      void refresh(false);
    } catch {
      showToast("批量删除失败");
    } finally {
      setBatchDeleting(false);
    }
  }, [batchDeleting, exitSelectionMode, refresh, selectedIds, showToast]);

  const clearScopeLabel =
    activeKind === "all" ? "历史" : `${kindLabel(activeKind)}历史`;
  const hasKeywordFilter = keyword.trim().length > 0;

  const handleTogglePinEntry = useCallback(
    async (entry: ClipboardEntry) => {
      try {
        const nextPinned = await toggleClipboardPin(entry.id);
        showToast(nextPinned ? "已星标置顶" : "已取消星标");
        void refresh(false);
      } catch {
        showToast("置顶失败");
      }
    },
    [refresh, showToast],
  );

  /** 单条剪贴板历史右键菜单 */
  const handleEntryContextMenu = useCallback(
    (
      event: React.MouseEvent,
      entry: ClipboardEntry,
      imgSrc: string | undefined,
      canShowImage: boolean,
    ) => {
      event.preventDefault();
      event.stopPropagation();

      const isImage = entry.kind === "image";
      const isLink = entry.kind === "link";
      const rawTitle = (
        entry.content ||
        (isImage ? "剪贴板图片" : entry.imagePath || "剪贴板记录")
      )
        .replace(/\s+/g, " ")
        .trim();
      const title =
        rawTitle.length > 36 ? `${rawTitle.slice(0, 36)}…` : rawTitle;

      const actions: CustomContextMenuAction[] = [
        {
          id: "clip-copy",
          label: isImage ? "复制图片" : "复制内容",
          icon: "copy",
          primary: true,
          onSelect: () => handleCopyEntry(entry),
        },
      ];

      if (isImage && canShowImage) {
        actions.push({
          id: "clip-preview",
          label: "查看大图",
          icon: "eye",
          onSelect: () => {
            setPreviewEntry(entry);
          },
        });
      }

      if (isLink && entry.content.trim()) {
        actions.push({
          id: "clip-open-link",
          label: "在浏览器中打开",
          icon: "open",
          onSelect: async () => {
            try {
              await launchTool({ path: entry.content.trim() });
            } catch {
              showToast("打开链接失败");
            }
          },
        });
      }

      actions.push(
        {
          id: "clip-pin",
          label: entry.pinned ? "取消星标置顶" : "星标置顶",
          icon: "star",
          onSelect: () => handleTogglePinEntry(entry),
        },
        {
          id: "clip-select-toggle",
          label: selectionMode
            ? selectedIdSet.has(entry.id)
              ? "取消勾选此项"
              : "勾选此项"
            : "多选此项",
          icon: "check-square",
          onSelect: () => {
            if (selectionMode) {
              toggleSelectEntry(entry.id);
            } else {
              enterSelectionMode(entry.id);
            }
          },
        },
        {
          id: "clip-delete",
          label: "删除此记录",
          icon: "trash",
          danger: true,
          onSelect: () => handleDeleteEntry(entry),
        },
      );

      if (selectionMode && selectedIds.length > 0) {
        actions.push({
          id: "clip-delete-selected",
          label: `删除已选 ${selectedIds.length} 条记录`,
          icon: "trash",
          danger: true,
          onSelect: () => handleBatchDeleteSelected(),
        });
      }

      openDeckContextMenu({
        kind: "custom",
        title,
        subtitle: entry.pinned
          ? "已星标置顶（自动豁免配额淘汰）"
          : isImage && !canShowImage
            ? "图片文件不可用"
            : "点击或右键快捷操作",
        badge: kindLabel(entry.kind),
        iconKind: isImage ? "image" : isLink ? "url" : "clipboard",
        previewImageSrc: isImage && canShowImage ? imgSrc : undefined,
        x: event.clientX,
        y: event.clientY,
        actions,
      });
    },
    [
      enterSelectionMode,
      handleBatchDeleteSelected,
      handleCopyEntry,
      handleDeleteEntry,
      handleTogglePinEntry,
      selectedIdSet,
      selectedIds.length,
      selectionMode,
      showToast,
      toggleSelectEntry,
    ],
  );

  /** 列表空白区右键菜单 */
  const handleBlankContextMenu = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();

      const actions: CustomContextMenuAction[] = [
        {
          id: "clip-sync",
          label: "同步系统剪贴板",
          icon: "refresh",
          primary: true,
          onSelect: async () => {
            await refresh(true);
            showToast("已同步系统剪贴板");
          },
        },
      ];

      if (items.length > 0) {
        if (selectionMode) {
          actions.push(
            {
              id: "clip-select-all",
              label: allVisibleSelected ? "取消全选" : "全选当前列表",
              icon: "check-square",
              onSelect: () => handleToggleSelectAll(),
            },
            {
              id: "clip-exit-select",
              label: "退出多选模式",
              icon: "remove",
              onSelect: () => exitSelectionMode(),
            },
          );
        } else {
          actions.push({
            id: "clip-enter-select",
            label: "多选批量删除",
            icon: "check-square",
            onSelect: () => enterSelectionMode(),
          });
        }
      }

      if (keyword.trim()) {
        actions.push({
          id: "clip-clear-keyword",
          label: "清除搜索关键词",
          icon: "remove",
          onSelect: () => {
            setKeyword("");
          },
        });
      }

      if (selectionMode && selectedIds.length > 0) {
        actions.push({
          id: "clip-delete-selected",
          label: `删除已选 ${selectedIds.length} 条记录`,
          icon: "trash",
          danger: true,
          onSelect: () => handleBatchDeleteSelected(),
        });
      }

      if (unpinnedCount > 0 || hasKeywordFilter) {
        actions.push({
          id: "clip-clear-unpinned",
          label: hasKeywordFilter
            ? `清空全部未星标${clearScopeLabel}`
            : `清空未星标${clearScopeLabel}`,
          icon: "trash",
          danger: true,
          onSelect: () => handleClearHistory(true),
        });
      }

      if (items.length > 0 || hasKeywordFilter) {
        actions.push({
          id: "clip-clear-all-confirm",
          label: hasKeywordFilter
            ? `清空全部${clearScopeLabel}（含未匹配项）…`
            : `清空全部${clearScopeLabel}…`,
          icon: "trash",
          danger: true,
          onSelect: () => {
            exitSelectionMode();
            setConfirmClearOpen(true);
          },
        });
      }

      openDeckContextMenu({
        kind: "custom",
        title: "剪贴板历史",
        subtitle: selectionMode
          ? `多选模式：已选 ${selectedIds.length} / ${items.length} 条`
          : `当前共 ${items.length} 条记录`,
        badge: activeKind === "all" ? "全部" : kindLabel(activeKind),
        iconKind: "clipboard",
        x: event.clientX,
        y: event.clientY,
        actions,
      });
    },
    [
      activeKind,
      allVisibleSelected,
      clearScopeLabel,
      enterSelectionMode,
      exitSelectionMode,
      handleBatchDeleteSelected,
      handleClearHistory,
      handleToggleSelectAll,
      hasKeywordFilter,
      items.length,
      keyword,
      refresh,
      selectedIds.length,
      selectionMode,
      showToast,
      unpinnedCount,
    ],
  );

  return (
    <div className="relative h-full flex flex-col gap-1.5 min-h-0">
      <div className="flex items-center gap-1 shrink-0">
        <div className="relative flex-1 min-w-0">
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索剪贴板历史..."
            className="w-full px-2 py-1 pr-6 rounded-lg border td-border-soft td-surface-item text-[0.6875rem] text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none focus:border-[var(--td-accent)]"
          />
          {loading && hasLoaded && (
            <span
              role="status"
              aria-label="正在刷新剪贴板历史"
              title="正在刷新剪贴板历史…"
              className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--td-accent)]"
            >
              <RefreshCw size={11} className="animate-spin" />
            </span>
          )}
        </div>
        <button
          type="button"
          title={selectionMode ? "退出多选模式" : "多选批量删除"}
          aria-label={selectionMode ? "退出多选模式" : "进入多选模式"}
          aria-pressed={selectionMode}
          disabled={items.length === 0 && !selectionMode}
          data-active={selectionMode ? "true" : "false"}
          onClick={() => {
            if (selectionMode) {
              exitSelectionMode();
            } else {
              enterSelectionMode();
            }
          }}
          className="td-surface-tab px-1.5 py-1 rounded-lg text-[0.6875rem] shrink-0 inline-flex items-center gap-0.5 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <CheckSquare size={12} />
          <span>多选</span>
        </button>
        <button
          type="button"
          title={`清空${clearScopeLabel}`}
          aria-label="清空剪贴板历史"
          disabled={items.length === 0}
          onClick={() => {
            exitSelectionMode();
            setConfirmClearOpen((prev) => !prev);
          }}
          className="td-surface-tab px-1.5 py-1 rounded-lg text-[0.6875rem] shrink-0 inline-flex items-center gap-0.5 disabled:opacity-40 disabled:cursor-not-allowed hover:text-rose-500"
        >
          <Trash2 size={12} />
          <span>清空</span>
        </button>
      </div>

      {selectionMode && (
        <div
          role="region"
          aria-label="多选批量操作栏"
          className="flex items-center justify-between gap-1.5 px-2 py-1 rounded-lg border border-[var(--td-accent)]/35 bg-[var(--td-accent)]/10 text-[0.625rem] shrink-0"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              disabled={items.length === 0}
              onClick={handleToggleSelectAll}
              className="px-1.5 py-0.5 rounded td-surface-item text-[var(--td-text-primary)] hover:border-[var(--td-accent)] disabled:opacity-40"
            >
              {allVisibleSelected ? "取消全选" : "全选"}
            </button>
            <span className="text-[var(--td-text-muted)] truncate">
              已选 {selectedIds.length}/{items.length}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              disabled={selectedIds.length === 0 || batchDeleting}
              onClick={() => void handleBatchDeleteSelected()}
              className="px-1.5 py-0.5 rounded bg-rose-500 text-white hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              删除选中 ({selectedIds.length})
            </button>
            <button
              type="button"
              disabled={batchDeleting}
              onClick={exitSelectionMode}
              className="px-1.5 py-0.5 rounded td-surface-item text-[var(--td-text-muted)]"
            >
              完成
            </button>
          </div>
        </div>
      )}

      {confirmClearOpen && (
        <div
          role="region"
          aria-label="清空剪贴板确认"
          className="flex items-center justify-between gap-1.5 px-2 py-1 rounded-lg border border-rose-500/30 bg-rose-500/10 text-[0.625rem] shrink-0"
        >
          <span className="text-[var(--td-text-primary)] truncate">
            {hasKeywordFilter
              ? `清空全部${clearScopeLabel}（不受搜索词限制）？`
              : `清空${clearScopeLabel}？`}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            {(unpinnedCount > 0 || hasKeywordFilter) && (
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleClearHistory(true)}
                className="px-1.5 py-0.5 rounded bg-rose-500 text-white hover:brightness-110 disabled:opacity-50"
              >
                仅未星标
              </button>
            )}
            <button
              type="button"
              disabled={clearing}
              onClick={() => void handleClearHistory(false)}
              className="px-1.5 py-0.5 rounded border border-rose-500/40 text-rose-500 hover:bg-rose-500/15 disabled:opacity-50"
            >
              全部清空
            </button>
            <button
              type="button"
              disabled={clearing}
              onClick={() => setConfirmClearOpen(false)}
              className="px-1.5 py-0.5 rounded td-surface-item text-[var(--td-text-muted)]"
            >
              取消
            </button>
          </div>
        </div>
      )}

      <div className="flex gap-1 shrink-0">
        {(
          [
            { id: "all", label: "全部" },
            { id: "text", label: "文本" },
            { id: "image", label: "图片" },
            { id: "link", label: "链接" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            data-active={activeKind === tab.id ? "true" : "false"}
            onClick={() => setActiveKind(tab.id)}
            className="td-metro-pivot-tab flex-1 py-1 px-1.5 text-[0.625rem] inline-flex items-center justify-center gap-1"
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div
        onContextMenu={handleBlankContextMenu}
        className="flex-1 min-h-0 overflow-y-auto space-y-1 pr-0.5"
      >
        {!hasLoaded && loading ? (
          <div
            role="status"
            aria-label="正在加载剪贴板历史"
            className="space-y-1.5 py-0.5"
          >
            <div className="flex items-center justify-center gap-1.5 py-1 text-[0.625rem] text-[var(--td-text-muted)]">
              <RefreshCw size={11} className="animate-spin text-[var(--td-accent)]" />
              <span>正在加载剪贴板历史…</span>
            </div>
            {[
              METRO_TONE_RGB["file-doc"],
              METRO_TONE_RGB["file-media"],
              METRO_TONE_RGB.url,
            ].map((rgb, idx) => (
              <div
                key={idx}
                style={{ "--tile-rgb": rgb } as CSSProperties}
                className="td-metro-entry td-card-item flex items-center gap-2 px-2 py-2 animate-pulse"
              >
                <span className="w-7 h-7 rounded-lg td-metro-entry-icon shrink-0 opacity-70" />
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="h-2.5 w-3/4 rounded td-surface-hover" />
                  <div className="h-2 w-1/3 rounded td-surface-hover opacity-70" />
                </div>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="h-full min-h-[80px] flex items-center justify-center text-center text-[0.6875rem] text-[var(--td-text-muted)] px-3">
            暂无匹配的剪贴板记录（支持文本、链接与图片，自动跳过保险箱敏感凭据）
          </div>
        ) : (
          items.map((entry) => {
            const isImage = entry.kind === "image";
            const imgSrc = isImage
              ? resolveClipboardImageSrc(entry.imagePath)
              : undefined;
            const imgBroken = Boolean(brokenImages[entry.id]);
            const imgLoaded = Boolean(loadedImages[entry.id]);
            const canShowImage = Boolean(imgSrc && !imgBroken);
            const isMultiSelected = selectionMode && selectedIdSet.has(entry.id);
            const entryRgb = isImage
              ? METRO_TONE_RGB["file-media"]
              : entry.kind === "link"
                ? METRO_TONE_RGB.url
                : METRO_TONE_RGB["file-doc"];
            return (
              <div
                key={entry.id}
                style={{ "--tile-rgb": entryRgb } as CSSProperties}
                data-selectable-tile={selectionMode ? undefined : "true"}
                data-selected={
                  selectionMode
                    ? isMultiSelected
                      ? "true"
                      : "false"
                    : undefined
                }
                data-launching={copyingId === entry.id ? "true" : undefined}
                onClick={(e) => {
                  if (selectionMode) {
                    toggleSelectEntry(entry.id, e.shiftKey);
                    return;
                  }
                  selectTileElement(e.currentTarget);
                  void handleCopyEntry(entry);
                }}
                onContextMenu={(e) => {
                  if (!selectionMode) {
                    selectTileElement(e.currentTarget);
                  }
                  handleEntryContextMenu(e, entry, imgSrc, canShowImage);
                }}
                className="group td-metro-entry td-card-item flex items-center gap-2 px-2 py-1.5 cursor-pointer select-none"
              >
                {selectionMode && (
                  <span
                    role="checkbox"
                    aria-checked={isMultiSelected}
                    aria-label={`选择记录 ${entry.content || entry.id}`}
                    style={
                      isMultiSelected
                        ? {
                            backgroundColor: `rgb(${entryRgb})`,
                            borderColor: `rgb(${entryRgb})`,
                          }
                        : undefined
                    }
                    className={`w-3.5 h-3.5 rounded flex items-center justify-center shrink-0 border transition-colors ${
                      isMultiSelected
                        ? "text-white shadow-sm"
                        : "border-[var(--td-text-muted)]/45 bg-transparent"
                    }`}
                  >
                    {isMultiSelected && <Check size={10} strokeWidth={3} />}
                  </span>
                )}
                {isImage ? (
                  <button
                    type="button"
                    title={canShowImage ? "点击查看大图" : "图片文件不可用"}
                    aria-label="预览图片"
                    disabled={!canShowImage}
                    style={CLIPBOARD_IMAGE_CHECKER_STYLE}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (canShowImage) {
                        setPreviewEntry(entry);
                      }
                    }}
                    className={`w-11 h-9 rounded-lg overflow-hidden shrink-0 border td-border-soft td-surface-item flex items-center justify-center hover:border-[var(--td-accent)] disabled:cursor-default ${
                      canShowImage && !imgLoaded ? "animate-pulse" : ""
                    }`}
                  >
                    {canShowImage ? (
                      <img
                        src={imgSrc}
                        alt={entry.content || "剪贴板图片"}
                        loading="lazy"
                        onLoad={() =>
                          setLoadedImages((prev) =>
                            prev[entry.id] ? prev : { ...prev, [entry.id]: true },
                          )
                        }
                        onError={() =>
                          setBrokenImages((prev) => ({
                            ...prev,
                            [entry.id]: true,
                          }))
                        }
                        className={`w-full h-full object-cover transition-opacity duration-200 ${
                          imgLoaded ? "opacity-100" : "opacity-0"
                        }`}
                      />
                    ) : (
                      <ImageIcon
                        size={14}
                        className="text-[var(--td-text-muted)]"
                      />
                    )}
                  </button>
                ) : (
                  <span className="w-7 h-7 td-metro-entry-icon flex items-center justify-center shrink-0">
                    <MetroTileIcon
                      kind={entry.kind === "link" ? "url" : "file-doc"}
                      size={14}
                    />
                  </span>
                )}

                <div className="flex-1 min-w-0">
                  <div className="text-[0.6875rem] leading-snug break-all line-clamp-2 text-[var(--td-text-primary)]">
                    {entry.content ||
                      (isImage ? "剪贴板图片" : entry.imagePath || "")}
                  </div>
                  <div className="mt-1 flex items-center gap-1.5">
                    <span className="px-1.5 py-[1px] text-[0.5625rem] font-medium leading-none td-metro-entry-badge">
                      {isImage && !canShowImage
                        ? "图片 · 文件不可用"
                        : kindLabel(entry.kind)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  {isImage && canShowImage && (
                    <button
                      type="button"
                      title="查看大图"
                      aria-label="查看大图"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPreviewEntry(entry);
                      }}
                      className="p-1 rounded text-[var(--td-text-muted)] hover:text-[var(--td-accent)]"
                    >
                      <Eye size={12} />
                    </button>
                  )}
                  {!selectionMode && (
                    <>
                      <button
                        type="button"
                        title={entry.pinned ? "取消星标" : "星标置顶"}
                        aria-label={entry.pinned ? "取消星标" : "星标置顶"}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleTogglePinEntry(entry);
                        }}
                        className={`text-xs px-1 leading-none ${
                          entry.pinned
                            ? "text-amber-500"
                            : "text-[var(--td-text-muted)] hover:text-amber-500"
                        }`}
                      >
                        {entry.pinned ? "★" : "☆"}
                      </button>
                      <button
                        type="button"
                        title="删除记录"
                        aria-label="删除记录"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteEntry(entry);
                        }}
                        className="p-1 rounded text-[var(--td-text-muted)] hover:text-rose-500"
                      >
                        <Trash2 size={12} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {toastMsg && (
        <div className="absolute right-1 bottom-1 px-2.5 py-0.5 rounded-full bg-[var(--td-accent)] text-white text-[0.625rem] shadow pointer-events-none">
          {toastMsg}
        </div>
      )}

      {isPreviewModalOpen && previewEntry && previewSrc && (
        <ModalPortal>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="剪贴板图片预览"
            data-hit-region="modal"
            onClick={() => setPreviewEntry(null)}
            className="fixed inset-0 z-[9999] flex items-center justify-center td-backdrop p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="max-w-[86vw] max-h-[84vh] flex flex-col gap-2.5 rounded-2xl border td-border-soft td-modal-surface text-[var(--td-text-primary)] p-3 shadow-2xl"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="text-xs font-medium truncate">
                  {previewEntry.content || "剪贴板图片"}
                </div>
                <button
                  type="button"
                  title="关闭预览"
                  aria-label="关闭预览"
                  onClick={() => setPreviewEntry(null)}
                  className="p-1 rounded-lg text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)]"
                >
                  <X size={14} />
                </button>
              </div>

              <div
                style={CLIPBOARD_IMAGE_CHECKER_STYLE}
                className="flex items-center justify-center rounded-xl border td-border-soft overflow-hidden td-surface-item p-1"
              >
                <img
                  src={previewSrc}
                  alt={previewEntry.content || "剪贴板图片预览"}
                  className="max-w-[80vw] max-h-[66vh] object-contain rounded-lg"
                />
              </div>

              <div className="flex items-center justify-end gap-1.5">
                {toastMsg && (
                  <span
                    role="status"
                    className="mr-auto px-2 py-0.5 rounded-full bg-[var(--td-accent)] text-white text-[0.6875rem] shadow-sm"
                  >
                    {toastMsg}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopyEntry(previewEntry)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--td-accent)] text-white text-xs hover:brightness-110"
                >
                  <Copy size={12} />
                  <span>复制图片</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleTogglePinEntry(previewEntry)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border td-border-soft td-surface-item text-xs"
                >
                  <span>{previewEntry.pinned ? "★ 已星标" : "☆ 星标"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteEntry(previewEntry)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-500/40 text-rose-500 hover:bg-rose-500/10 text-xs"
                >
                  <Trash2 size={12} />
                  <span>删除</span>
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
}

interface QuickCommandItem {
  id: string;
  label: string;
  command: string;
  workingDir?: string;
  /** 命令级终端覆盖；缺省时跟随卡片默认终端 */
  shell?: QuickCommandShell;
}

const DEFAULT_COMMANDS: QuickCommandItem[] = [
  { id: "c-ip", label: "网络信息", command: "ipconfig" },
  { id: "c-git", label: "Git 状态", command: "git status -s" },
  { id: "c-node", label: "Node 版本", command: "node -v" },
  { id: "c-cargo", label: "Cargo 版本", command: "cargo --version" },
];

/** 快捷命令台可选的执行终端，默认 Windows PowerShell */
const QUICK_SHELL_OPTIONS: { value: QuickCommandShell; label: string }[] = [
  { value: "powershell", label: "PowerShell" },
  { value: "pwsh", label: "PowerShell 7" },
  { value: "cmd", label: "CMD" },
];

/** 读取卡片配置中的执行终端，非法值回落到 PowerShell */
function resolveQuickShell(raw: unknown): QuickCommandShell {
  return raw === "pwsh" || raw === "cmd" ? raw : "powershell";
}

/** 命令级终端优先，没有覆盖时跟随卡片默认 */
function effectiveQuickShell(
  item: QuickCommandItem,
  cardShell: QuickCommandShell,
): QuickCommandShell {
  const own = item.shell;
  return own === "powershell" || own === "pwsh" || own === "cmd"
    ? own
    : cardShell;
}

/** 命令行上的终端角标 */
const QUICK_SHELL_BADGE: Record<QuickCommandShell, string> = {
  powershell: "PS",
  pwsh: "PS7",
  cmd: "CMD",
};

/**
 * 原生快捷命令台卡片
 */
function QuickCommandsNativeCard({
  card,
  onUpdateCard,
  compactVariant = false,
}: {
  card: CardInstance;
  onUpdateCard: (next: CardInstance) => void;
  compactVariant?: boolean;
}) {
  const cfg = card.pluginConfig ?? {};
  const commands: QuickCommandItem[] = Array.isArray(cfg.commands)
    ? (cfg.commands as QuickCommandItem[])
    : DEFAULT_COMMANDS;
  const defaultWorkDir =
    typeof cfg.defaultWorkDir === "string" ? cfg.defaultWorkDir : "";
  const shell = resolveQuickShell(cfg.shell);

  const [cmdInput, setCmdInput] = useState("");
  const [runningId, setRunningId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [draftCommand, setDraftCommand] = useState("");
  const [draftShell, setDraftShell] = useState<QuickCommandShell | "">("");
  const [output, setOutput] = useState<{
    title: string;
    exitCode: number;
    text: string;
  } | null>(null);
  const [lastResult, setLastResult] = useState<{
    id: string;
    exitCode: number;
  } | null>(null);

  const saveCommands = (nextCmds: QuickCommandItem[]) => {
    onUpdateCard({
      ...card,
      pluginConfig: {
        ...(card.pluginConfig ?? {}),
        commands: nextCmds,
      },
    });
  };

  const saveShell = (next: QuickCommandShell) => {
    onUpdateCard({
      ...card,
      pluginConfig: {
        ...(card.pluginConfig ?? {}),
        shell: next,
      },
    });
  };

  const startEdit = (item: QuickCommandItem) => {
    setEditingId(item.id);
    setDraftLabel(item.label);
    setDraftCommand(item.command);
    setDraftShell(item.shell ?? "");
  };

  const cancelEdit = () => {
    setEditingId(null);
  };

  const saveEdit = (id: string) => {
    const command = draftCommand.trim();
    if (!command) return;
    const label =
      draftLabel.trim() || command.split(/\s+/)[0] || "命令";
    setEditingId(null);
    saveCommands(
      commands.map((item) =>
        item.id === id
          ? {
              ...item,
              label,
              command,
              shell: draftShell === "" ? undefined : draftShell,
            }
          : item,
      ),
    );
  };

  const addCommand = () => {
    const raw = cmdInput.trim();
    if (!raw) return;
    setCmdInput("");
    saveCommands([
      {
        id: `cmd-${Date.now()}`,
        label: raw.split(/\s+/)[0] || "命令",
        command: raw,
      },
      ...commands,
    ]);
  };

  const runItem = async (item: QuickCommandItem, silent = false) => {
    if (silent) {
      setRunningId(item.id);
    }
    try {
      const res: QuickCommandResult = await runQuickCommand(
        item.command,
        item.workingDir || defaultWorkDir || null,
        silent,
        effectiveQuickShell(item, shell),
      );
      if (silent) {
        const merged = [res.stdout, res.stderr].filter(Boolean).join("\n");
        const code = res.exitCode ?? 0;
        setLastResult({ id: item.id, exitCode: code });
        setOutput({
          title: `${item.label} · 末尾 20 行`,
          exitCode: code,
          text: merged || "(无输出)",
        });
      } else {
        setLastResult({ id: item.id, exitCode: 0 });
      }
    } catch (err) {
      setLastResult({ id: item.id, exitCode: -1 });
      setOutput({
        title: `${item.label} · ${silent ? "失败" : "打开终端失败"}`,
        exitCode: -1,
        text: err instanceof Error ? err.message : "未知错误",
      });
    } finally {
      if (silent) {
        setRunningId(null);
      }
    }
  };

  if (compactVariant) {
    return (
      <CompactCommandsStrip
        commands={commands.map((item) => ({
          id: item.id,
          label: item.label,
          command: item.command,
          shellBadge: QUICK_SHELL_BADGE[effectiveQuickShell(item, shell)],
        }))}
        runningId={runningId}
        lastResult={lastResult}
        onRunItem={(item, silent) => {
          const full = commands.find((c) => c.id === item.id);
          if (full) {
            void runItem(full, silent);
          }
        }}
        renderFullPanel={() => (
          <QuickCommandsNativeCard
            card={card}
            onUpdateCard={onUpdateCard}
            compactVariant={false}
          />
        )}
      />
    );
  }

  return (
    <div className="h-full flex flex-col gap-1.5 min-h-0">
      <div className="flex gap-1 shrink-0">
        <select
          value={shell}
          onChange={(e) => saveShell(resolveQuickShell(e.target.value))}
          title="执行终端"
          aria-label="执行终端"
          className="shrink-0 px-1.5 py-1 rounded-lg border td-border-soft td-surface-item text-[0.6875rem] font-medium text-[var(--td-text-primary)] outline-none cursor-pointer"
        >
          {QUICK_SHELL_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <input
          type="text"
          value={cmdInput}
          onChange={(e) => setCmdInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") addCommand();
          }}
          placeholder="输入新命令（如 git status -s）..."
          className="flex-1 min-w-0 px-2 py-1 rounded-lg border td-border-soft td-surface-item text-xs font-mono text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none focus:border-[var(--td-accent)]"
        />
        <button
          type="button"
          onClick={addCommand}
          className="px-2.5 py-1 rounded-lg bg-[var(--td-accent)] text-white text-[0.6875rem] font-medium shrink-0 hover:brightness-110 active:scale-[0.98] transition"
        >
          添加
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto space-y-1 pr-0.5">
        {commands.map((item) =>
          editingId === item.id ? (
            <div
              key={item.id}
              className="px-2 py-1.5 rounded-lg td-surface-row space-y-1"
            >
              <input
                autoFocus
                value={draftLabel}
                onChange={(e) => setDraftLabel(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") saveEdit(item.id);
                  if (e.key === "Escape") cancelEdit();
                }}
                placeholder="显示名称"
                aria-label="显示名称"
                className="w-full px-1.5 py-0.5 rounded border td-border-soft bg-transparent text-xs font-semibold text-[var(--td-text-primary)] outline-none focus:border-[var(--td-accent)]"
              />
              <input
                value={draftCommand}
                onChange={(e) => setDraftCommand(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") saveEdit(item.id);
                  if (e.key === "Escape") cancelEdit();
                }}
                placeholder="要执行的命令"
                aria-label="命令"
                className="w-full px-1.5 py-0.5 rounded border td-border-soft bg-transparent font-mono text-[0.6875rem] text-[var(--td-text-primary)] outline-none focus:border-[var(--td-accent)]"
              />
              <div className="flex items-center gap-1">
                <select
                  value={draftShell}
                  onChange={(e) =>
                    setDraftShell(e.target.value as QuickCommandShell | "")
                  }
                  aria-label="命令终端"
                  className="flex-1 min-w-0 px-1.5 py-0.5 rounded border td-border-soft td-surface-item text-[0.6875rem] text-[var(--td-text-primary)] outline-none"
                >
                  <option value="">
                    跟随卡片（{QUICK_SHELL_BADGE[shell]}）
                  </option>
                  {QUICK_SHELL_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => saveEdit(item.id)}
                  className="px-2 py-0.5 rounded-md bg-[var(--td-accent)] text-white text-[0.6875rem] font-medium hover:brightness-110 active:scale-[0.98] transition"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={cancelEdit}
                  className="px-2 py-0.5 rounded-md border td-border-soft td-surface-item text-[0.6875rem] font-medium"
                >
                  取消
                </button>
              </div>
            </div>
          ) : (
            <div
              key={item.id}
              style={{ "--tile-rgb": METRO_TONE_RGB.script } as CSSProperties}
              className="flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg td-surface-row"
            >
              <button
                type="button"
                title="点击编辑名称、命令与终端"
                onClick={() => startEdit(item)}
                className="flex-1 min-w-0 text-left"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-xs font-semibold truncate">
                    {item.label || item.command}
                  </span>
                  <span
                    title={`终端：${effectiveQuickShell(item, shell)}`}
                    className="shrink-0 px-1.5 py-0.5 rounded td-surface-hover text-[0.625rem] leading-none font-medium text-[var(--td-text-secondary)]"
                  >
                    {QUICK_SHELL_BADGE[effectiveQuickShell(item, shell)]}
                  </span>
                </div>
                <div className="text-[0.6875rem] font-mono text-[var(--td-text-secondary)] truncate">
                  {item.command}
                </div>
              </button>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  title="在交互终端中打开运行（默认）"
                  onClick={() => void runItem(item, false)}
                  className="px-2 py-0.5 rounded-md bg-[var(--td-accent)] text-white text-[0.6875rem] font-medium hover:brightness-110 active:scale-[0.98] transition"
                >
                  终端运行
                </button>
                <button
                  type="button"
                  title="无黑框静默执行并截取末尾 20 行输出"
                  disabled={runningId === item.id}
                  onClick={() => void runItem(item, true)}
                  className="px-2 py-0.5 rounded-md border td-border-soft td-surface-item text-[0.6875rem] font-medium disabled:opacity-60"
                >
                  {runningId === item.id ? "执行中" : "静默运行"}
                </button>
                <button
                  type="button"
                  title="移除"
                  onClick={() =>
                    saveCommands(commands.filter((c) => c.id !== item.id))
                  }
                  className="px-1.5 py-0.5 rounded-md border td-border-soft td-surface-item text-[0.6875rem] font-medium hover:text-rose-500"
                >
                  ×
                </button>
              </div>
            </div>
          ),
        )}
      </div>

      {output && (
        <div className="max-h-24 overflow-y-auto px-2 py-1.5 rounded-lg bg-slate-900/90 text-slate-200 font-mono text-[0.6875rem] leading-snug whitespace-pre-wrap break-all shrink-0">
          <div className="flex justify-between text-slate-400 mb-0.5">
            <span>{output.title}</span>
            <span>exit: {output.exitCode}</span>
          </div>
          <div>{output.text}</div>
        </div>
      )}
    </div>
  );
}

/**
 * 原生系统资源监控卡片（仅在窗口可见且未折叠时按需采样，隐藏态零轮询）
 */
function SystemMonitorNativeCard({ card }: { card: CardInstance }) {
  const cfg = card.pluginConfig ?? {};
  const refreshSec =
    typeof cfg.refreshSec === "number"
      ? Math.max(1, Math.min(60, cfg.refreshSec))
      : 2;

  const [cpu, setCpu] = useState(0);
  const [memPct, setMemPct] = useState(0);
  const [usedMb, setUsedMb] = useState(0);
  const [totalMb, setTotalMb] = useState(0);
  const [status, setStatus] = useState("等待采样...");

  useEffect(() => {
    if (card.collapsed) {
      return;
    }
    let timerId: number | null = null;
    let active = true;

    const sampleOnce = async () => {
      if (!active || document.hidden) return;
      try {
        const stats = await getSystemStats();
        if (!active) return;
        setCpu(Math.max(0, Math.min(100, Number(stats.cpuPercent || 0))));
        setMemPct(
          Math.max(0, Math.min(100, Number(stats.memoryPercent || 0))),
        );
        setUsedMb(Number(stats.usedMemoryMb || 0));
        setTotalMb(Number(stats.totalMemoryMb || 0));
        setStatus("运行中 · 仅可见时采样");
      } catch {
        if (active) setStatus("采样异常");
      }
    };

    const start = () => {
      if (timerId !== null) window.clearInterval(timerId);
      if (document.hidden) {
        setStatus("已暂停（窗口隐藏）");
        return;
      }
      void sampleOnce();
      timerId = window.setInterval(() => void sampleOnce(), refreshSec * 1000);
    };

    const onVis = () => {
      if (document.hidden) {
        if (timerId !== null) {
          window.clearInterval(timerId);
          timerId = null;
        }
        setStatus("已暂停（窗口隐藏）");
      } else {
        start();
      }
    };

    start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVis);
      if (timerId !== null) window.clearInterval(timerId);
    };
  }, [card.collapsed, refreshSec]);

  return (
    <div className="h-full flex flex-col justify-between gap-2">
      <div className="p-2.5 rounded-xl td-surface-item border td-border-soft space-y-1.5">
        <div className="flex items-baseline justify-between">
          <span className="text-[0.6875rem] font-semibold">CPU 占用率</span>
          <span className="text-sm font-bold font-mono text-[var(--td-accent)]">
            {cpu.toFixed(1)}%
          </span>
        </div>
        <div className="h-1.5 rounded-full bg-slate-500/20 overflow-hidden">
          <div
            style={{ width: `${cpu.toFixed(1)}%` }}
            className="h-full rounded-full bg-[var(--td-accent)] transition-[width] duration-200 ease-out"
          />
        </div>
        <div className="text-[0.625rem] text-[var(--td-text-muted)]">
          按需采样 · 隐藏态 0% 后台轮询
        </div>
      </div>

      <div className="p-2.5 rounded-xl td-surface-item border td-border-soft space-y-1.5">
        <div className="flex items-baseline justify-between">
          <span className="text-[0.6875rem] font-semibold">内存使用</span>
          <span className="text-sm font-bold font-mono text-[var(--td-accent)]">
            {memPct.toFixed(1)}%
          </span>
        </div>
        <div className="h-1.5 rounded-full bg-slate-500/20 overflow-hidden">
          <div
            style={{ width: `${memPct.toFixed(1)}%` }}
            className="h-full rounded-full bg-[var(--td-accent)] transition-[width] duration-200 ease-out"
          />
        </div>
        <div className="text-[0.625rem] text-[var(--td-text-muted)]">
          {usedMb} MB / {totalMb} MB
        </div>
      </div>

      <div className="flex items-center justify-between text-[0.625rem] text-[var(--td-text-muted)]">
        <span>{status}</span>
        <span>间隔 {refreshSec}s</span>
      </div>
    </div>
  );
}

/**
 * 原生番茄专注时钟卡片
 */
function PomodoroTimerNativeCard({
  card,
  onUpdateCard,
}: {
  card: CardInstance;
  onUpdateCard: (next: CardInstance) => void;
}) {
  const cfg = card.pluginConfig ?? {};
  const focusSec =
    typeof cfg.focusMinutes === "number" && cfg.focusMinutes > 0
      ? Math.round(cfg.focusMinutes) * 60
      : 25 * 60;
  const breakSec =
    typeof cfg.breakMinutes === "number" && cfg.breakMinutes > 0
      ? Math.round(cfg.breakMinutes) * 60
      : 5 * 60;
  const completedCount =
    typeof cfg.completedCount === "number" ? cfg.completedCount : 0;

  const [phase, setPhase] = useState<"focus" | "break">("focus");
  const [remainingSec, setRemainingSec] = useState(focusSec);
  const [running, setRunning] = useState(false);

  const cardRef = useRef(card);
  cardRef.current = card;
  const onUpdateCardRef = useRef(onUpdateCard);
  onUpdateCardRef.current = onUpdateCard;

  useEffect(() => {
    if (!running && phase === "focus") {
      setRemainingSec(focusSec);
    }
  }, [focusSec, phase, running]);

  useEffect(() => {
    if (!running && phase === "break") {
      setRemainingSec(breakSec);
    }
  }, [breakSec, phase, running]);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      setRemainingSec((prev) => {
        if (prev > 1) return prev - 1;
        setRunning(false);
        if (phase === "focus") {
          const latest = cardRef.current;
          const prevDone =
            typeof latest.pluginConfig?.completedCount === "number"
              ? latest.pluginConfig.completedCount
              : 0;
          onUpdateCardRef.current({
            ...latest,
            pluginConfig: {
              ...(latest.pluginConfig ?? {}),
              completedCount: prevDone + 1,
            },
          });
          try {
            void busPublish({
              topic: "pomodoro.finished",
              source: { kind: "card", id: latest.id, name: latest.title },
              payload: { cardId: latest.id, phase: "focus", completedCount: prevDone + 1 },
            });
          } catch {
            // 兼容未 mock 总线的测试环境
          }
          setPhase("break");
          return breakSec;
        }
        setPhase("focus");
        return focusSec;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [breakSec, focusSec, phase, running]);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const remainingRef = useRef(remainingSec);
  remainingRef.current = remainingSec;
  const runningRef = useRef(running);
  runningRef.current = running;

  useCardBusHandler({
    cardId: card.id,
    typeId: "pomodoro-timer",
    title: card.title,
    handlers: {
      "pomodoro.status": () => ({
        cardId: card.id,
        phase: phaseRef.current,
        running: runningRef.current,
        remainingSec: remainingRef.current,
        completedCount,
      }),
      "pomodoro.start": (params) => {
        const nextPhase =
          params.phase === "focus" || params.phase === "break"
            ? params.phase
            : phaseRef.current;
        if (nextPhase !== phaseRef.current) {
          setPhase(nextPhase);
          setRemainingSec(nextPhase === "focus" ? focusSec : breakSec);
        }
        if (typeof params.minutes === "number" && Number.isFinite(params.minutes) && params.minutes > 0) {
          setRemainingSec(Math.round(params.minutes) * 60);
        }
        setRunning(true);
        return { phase: nextPhase, running: true };
      },
      "pomodoro.pause": () => {
        setRunning(false);
        return { phase: phaseRef.current, running: false, remainingSec: remainingRef.current };
      },
      "pomodoro.reset": () => {
        setRunning(false);
        const nextSec = phaseRef.current === "focus" ? focusSec : breakSec;
        setRemainingSec(nextSec);
        return { phase: phaseRef.current, running: false, remainingSec: nextSec };
      },
      "pomodoro.switch_mode": (params) => {
        const targetPhase =
          params.phase === "focus" || params.phase === "break"
            ? params.phase
            : phaseRef.current === "focus"
              ? "break"
              : "focus";
        setRunning(false);
        setPhase(targetPhase);
        const nextSec = targetPhase === "focus" ? focusSec : breakSec;
        setRemainingSec(nextSec);
        return { phase: targetPhase, running: false, remainingSec: nextSec };
      },
    },
  });

  const total = phase === "focus" ? focusSec : breakSec;
  const circumference = 2 * Math.PI * 52;
  const ratio = total > 0 ? remainingSec / total : 0;
  const m = String(Math.floor(remainingSec / 60)).padStart(2, "0");
  const s = String(remainingSec % 60).padStart(2, "0");

  const switchPhase = (nextPhase: "focus" | "break") => {
    setRunning(false);
    setPhase(nextPhase);
    setRemainingSec(nextPhase === "focus" ? focusSec : breakSec);
  };

  return (
    <div className="h-full flex flex-col items-center justify-between py-1">
      <div className="flex gap-1">
        <button
          type="button"
          data-active={phase === "focus" ? "true" : "false"}
          onClick={() => switchPhase("focus")}
          className="td-surface-tab px-2.5 py-0.5 rounded-full text-[0.625rem]"
        >
          专注 {Math.round(focusSec / 60)}m
        </button>
        <button
          type="button"
          data-active={phase === "break" ? "true" : "false"}
          onClick={() => switchPhase("break")}
          className="td-surface-tab px-2.5 py-0.5 rounded-full text-[0.625rem]"
        >
          休息 {Math.round(breakSec / 60)}m
        </button>
      </div>

      <div className="relative w-28 h-28 flex items-center justify-center">
        <svg className="absolute inset-0 -rotate-90" viewBox="0 0 120 120">
          <circle
            cx="60"
            cy="60"
            r="52"
            fill="none"
            stroke="rgba(128,128,128,0.2)"
            strokeWidth="7"
          />
          <circle
            cx="60"
            cy="60"
            r="52"
            fill="none"
            stroke="var(--td-accent)"
            strokeWidth="7"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - ratio)}
            className="transition-[stroke-dashoffset] duration-300"
          />
        </svg>
        <div className="text-center z-10">
          <div className="text-xl font-bold font-mono leading-tight">
            {m}:{s}
          </div>
          <div className="text-[0.625rem] text-[var(--td-text-muted)] mt-0.5">
            {running
              ? phase === "focus"
                ? "专注中"
                : "休息中"
              : phase === "focus"
                ? "准备专注"
                : "准备休息"}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setRunning((prev) => !prev)}
          className="px-3 py-1 rounded-full bg-[var(--td-accent)] text-white text-[0.6875rem] font-semibold hover:brightness-110 active:scale-[0.98] transition"
        >
          {running ? "暂停" : "开始"}
        </button>
        <button
          type="button"
          onClick={() => switchPhase(phase)}
          className="px-3 py-1 rounded-full border td-border-soft td-surface-item text-[0.6875rem]"
        >
          重置
        </button>
      </div>

      <div className="text-[0.625rem] text-[var(--td-text-muted)]">
        已完成 {completedCount} 个番茄
      </div>
    </div>
  );
}

/**
 * 官方内置插件原生 React 外壳组件（含 CardShell 与统一设置弹窗）
 */
export function BuiltinPluginCard({
  card,
  plugin,
  layoutLocked,
  singleClickOpen = false,
  variant = "desktop",
  drawerAxis = "vertical",
  onMoveInDrawer,
  onModalOpenChange,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
}: BuiltinCardProps) {
  const [configOpen, setConfigOpen] = useState(false);
  const [organizerCreateModalOpen, setOrganizerCreateModalOpen] = useState(false);
  const [clipboardPreviewOpen, setClipboardPreviewOpen] = useState(false);
  const [organizerCreateMenuReq, setOrganizerCreateMenuReq] = useState<{
    seq: number;
    x: number;
    y: number;
  } | null>(null);
  const [organizerRefreshSeq, setOrganizerRefreshSeq] = useState(0);

  const cardType = plugin.manifest.contributes.cardTypes?.find(
    (ct) => ct.typeId === card.pluginTypeId,
  );
  const hasSchema = Boolean(
    cardType?.configSchema && Object.keys(cardType.configSchema).length > 0,
  );
  // 磁贴类卡片即使没有 configSchema，也要提供设置入口来调磁贴尺寸
  const supportsTileSize = card.pluginTypeId === "desktop-organizer";
  const hasSettings = hasSchema || supportsTileSize;

  useEffect(() => {
    onModalOpenChange?.(
      configOpen || organizerCreateModalOpen || clipboardPreviewOpen,
    );
  }, [configOpen, organizerCreateModalOpen, clipboardPreviewOpen, onModalOpenChange]);

  const themeAppearance = useThemeAppearance();
  const presentation = resolveCardPresentation(card, themeAppearance, variant, cardType);
  const isCompact = presentation.variant === "compact";
  const organizerBackground =
    supportsTileSize && card.pluginConfig?.organizerMode === "orbit"
      ? readWallpaper(card.pluginConfig.orbitBackground, true)
      : undefined;

  const renderBody = () => {
    switch (card.pluginTypeId) {
      case "desktop-organizer":
        return (
          <DesktopOrganizerNativeCard
            card={card}
            singleClickOpen={singleClickOpen}
            onUpdateCard={onUpdateCard}
            compactVariant={isCompact}
            settingsOpen={configOpen}
            onCloseSettings={() => setConfigOpen(false)}
            settingsSchema={hasSchema ? cardType?.configSchema : undefined}
            createMenuRequest={organizerCreateMenuReq}
            refreshSeq={organizerRefreshSeq}
            onModalOpenChange={setOrganizerCreateModalOpen}
          />
        );
      case "todo-list":
        return (
          <TodoListNativeCard
            card={card}
            onUpdateCard={onUpdateCard}
            compactVariant={isCompact}
          />
        );
      case "reminder-board":
        return <ReminderBoardNativeCard card={card} />;
      case "clipboard-history":
        return (
          <ClipboardHistoryNativeCard
            onModalOpenChange={setClipboardPreviewOpen}
          />
        );
      case "quick-commands":
        return (
          <QuickCommandsNativeCard
            card={card}
            onUpdateCard={onUpdateCard}
            compactVariant={isCompact}
          />
        );
      case "system-monitor":
        return <SystemMonitorNativeCard card={card} />;
      case "pomodoro-timer":
        return (
          <PomodoroTimerNativeCard card={card} onUpdateCard={onUpdateCard} />
        );
      case "ai-assistant":
        return (
          <AiChatCard
            onOpenSettings={() => void openSettingsWindow("ai")}
          />
        );
      default:
        return null;
    }
  };

  return (
    <>
      <CardShell
        card={card}
        layoutLocked={layoutLocked}
        variant={variant}
        drawerAxis={drawerAxis}
        shell={presentation.shell}
        hitShape={presentation.hitShape}
        dragMode={presentation.dragMode}
        resizable={presentation.resizable}
        onMoveInDrawer={onMoveInDrawer}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
        background={
          organizerBackground && <OrbitBackground wallpaper={organizerBackground} />
        }
        extraMenuActions={
          supportsTileSize
            ? (closeMenu) => {
                const locked =
                  typeof card.pluginConfig?.categoryFilter === "string" &&
                  card.pluginConfig.categoryFilter.length > 0;
                return (
                  <>
                    <div className="my-1 border-t td-border-subtle" />
                    {locked && (
                      <button
                        type="button"
                        onClick={() => {
                          closeMenu();
                          onUpdateCard({
                            ...card,
                            pluginConfig: {
                              ...(card.pluginConfig ?? {}),
                              categoryFilter: undefined,
                            },
                          });
                        }}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg hover:td-surface-hover flex items-center gap-1.5"
                      >
                        <Layers size={13} />
                        <span>恢复显示全部分类</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        closeMenu();
                        setOrganizerRefreshSeq((prev) => prev + 1);
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg hover:td-surface-hover flex items-center gap-1.5"
                    >
                      <RefreshCw size={13} />
                      <span>刷新桌面项目</span>
                    </button>
                  </>
                );
              }
            : undefined
        }
        extraHeaderActions={
          supportsTileSize || hasSettings ? (
            <div className="flex items-center gap-1">
              {supportsTileSize && (
                <button
                  type="button"
                  data-testid="organizer-new-button"
                  title="新建文件夹或文件"
                  aria-label="新建文件夹或文件"
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    setOrganizerCreateMenuReq((prev) => ({
                      seq: (prev?.seq ?? 0) + 1,
                      x: rect.left,
                      y: rect.bottom + 4,
                    }));
                  }}
                  className="w-6 h-6 rounded-lg flex items-center justify-center text-xs td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
                >
                  <Plus size={13} />
                </button>
              )}
              {hasSettings && (
                <button
                  type="button"
                  title="卡片设置"
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfigOpen(true);
                  }}
                  className="w-6 h-6 rounded-lg flex items-center justify-center text-xs td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)] cursor-pointer"
                >
                  <Settings size={13} strokeWidth={2} aria-hidden="true" />
                </button>
              )}
            </div>
          ) : null
        }
      >
        <div
          className={
            presentation.shell === "shaped"
              ? "h-full"
              : supportsTileSize && card.pluginConfig?.organizerMode === "orbit" && variant === "drawer" && drawerAxis !== "horizontal"
                ? "h-[280px]"
                : "h-full min-h-[120px]"
          }
        >
          {renderBody()}
        </div>
      </CardShell>

      {configOpen && hasSettings && card.pluginTypeId !== "desktop-organizer" && (
        <CardSettingsModal
          card={card}
          schema={hasSchema ? cardType?.configSchema : undefined}
          withTileSize={supportsTileSize}
          onClose={() => setConfigOpen(false)}
          onChange={(patch) => onUpdateCard({ ...card, ...patch })}
        />
      )}
    </>
  );
}
