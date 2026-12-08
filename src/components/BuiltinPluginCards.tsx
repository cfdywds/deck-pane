// 官方内置插件原生 React 卡片组件：免除沙箱 iframe 站点隔离多进程开销，与插件协议及主题变量保持 100% 一致
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { LayoutGrid, Rows3 } from "lucide-react";
import {
  DEFAULT_ORGANIZER_TILE_SIZE,
  METRO_TONE_RGB,
  ORGANIZER_FLOW_PRESETS,
  ORGANIZER_FLOW_SIZE_RANGE,
  ORGANIZER_GRID_PRESETS,
  ORGANIZER_GRID_SIZE_RANGE,
  clampOrganizerTileSize,
  resolveFlowTileMetrics,
  resolveGridTileMetrics,
  resolveShortcutTileVisual,
} from "../shared/metroTileStyle";
import { MetroTileIcon } from "./MetroTileIcon";
import { getSystemStats } from "../shared/ipc";
import { launchTool } from "../shared/ipc";
import { listDesktopShortcuts } from "../shared/ipc";
import { listenEvent } from "../shared/ipc";
import { openFolderOrTerminal } from "../shared/ipc";
import { openDeckContextMenu } from "../shared/nativeContextMenu";
import { selectTileElement } from "../shared/tileSelection";
import { queryClipboardHistory } from "../shared/ipc";
import { runQuickCommand } from "../shared/ipc";
import { setDesktopIconsHidden } from "../shared/ipc";
import { syncSystemClipboard } from "../shared/ipc";
import { toggleClipboardPin } from "../shared/ipc";
import { writeSystemClipboard } from "../shared/ipc";
import type { ClipboardEntry } from "../shared/ipc";
import type { DesktopShortcut } from "../shared/ipc";
import type { LoadedPlugin } from "../shared/ipc";
import type { QuickCommandResult } from "../shared/ipc";
import type { QuickCommandShell } from "../shared/ipc";
import { SchemaForm } from "../shared/schemaForm";
import { useTodoSources } from "../shared/todoSources";
import type { CardInstance, OrganizerTileSize } from "../shared/types";
import type { DesktopRect } from "../shared/types";
import type { TodoEntry } from "../shared/types";
import { CardShell } from "./CardShell";
import type { Recurrence } from "../shared/reminderTypes";
import { ThemeSelect } from "./ThemeSelect";
import { RecurrenceEditor, ReminderTimeField } from "./TodoCardParts";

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
  organizerTileSize?: OrganizerTileSize;
  onUpdateOrganizerTileSize?: (next: OrganizerTileSize) => void;
  variant?: "desktop" | "drawer";
  drawerAxis?: "vertical" | "horizontal";
  onMoveInDrawer?: (direction: -1 | 1) => void;
  onModalOpenChange?: (open: boolean) => void;
  onUpdateCard: (next: CardInstance) => void;
  /** 跨卡片写回：提醒卡编辑其它卡片里的待办时交回上层（未接线则来源卡片只读） */
  onPatchCard?: (cardId: string, todos: TodoEntry[]) => void;
  onUpdateLayout: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard: (cardId: string) => void;
}

type OrganizerGroupKind = "app" | "url" | "folder" | "file";
type OrganizerTileView = "flow" | "grid";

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
function DesktopOrganizerNativeCard({
  card,
  singleClickOpen = false,
  organizerTileSize,
  onUpdateCard,
}: {
  card: CardInstance;
  singleClickOpen?: boolean;
  organizerTileSize?: OrganizerTileSize;
  onUpdateCard: (next: CardInstance) => void;
}) {
  const cfg = card.pluginConfig ?? {};
  const hideSystemIcons =
    typeof cfg.hideSystemIcons === "boolean"
      ? cfg.hideSystemIcons
      : typeof cfg.hideSystemDesktopIcons === "boolean"
        ? cfg.hideSystemDesktopIcons
        : true;
  const tileView: OrganizerTileView = cfg.tileView === "grid" ? "grid" : "flow";

  const [shortcuts, setShortcuts] = useState<DesktopShortcut[]>([]);
  const [activeKind, setActiveKind] = useState<"all" | OrganizerGroupKind>(
    "all",
  );
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const cardRef = useRef(card);
  cardRef.current = card;
  const syncedMissingPrefRef = useRef(false);

  const loadShortcuts = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listDesktopShortcuts();
      setShortcuts(Array.isArray(list) ? list : []);
    } catch {
      setShortcuts([]);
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
      onUpdateCard({
        ...cardRef.current,
        pluginConfig: {
          ...(cardRef.current.pluginConfig ?? {}),
          hideSystemIcons: true,
        },
      });
    }
  }, [loadShortcuts]);

  const handleToggleIcons = async (checked: boolean) => {
    setErrorMsg(null);
    onUpdateCard({
      ...card,
      pluginConfig: {
        ...(card.pluginConfig ?? {}),
        hideSystemIcons: checked,
      },
    });
    try {
      await setDesktopIconsHidden(checked);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "切换桌面图标显示状态失败",
      );
    }
  };

  const handleToggleTileView = () => {
    const nextView: OrganizerTileView = tileView === "flow" ? "grid" : "flow";
    onUpdateCard({
      ...card,
      pluginConfig: {
        ...(card.pluginConfig ?? {}),
        tileView: nextView,
      },
    });
  };

  const handleOpenShortcut = (
    item: DesktopShortcut,
    kind: OrganizerGroupKind,
  ) => {
    setErrorMsg(null);
    const action =
      kind === "folder"
        ? openFolderOrTerminal(item.path, false)
        : launchTool({ path: item.path });
    void action.catch((err) => {
      setErrorMsg(
        `打开「${item.name}」失败：${
          err instanceof Error ? err.message : "未知错误"
        }`,
      );
    });
  };

  const { kindCounts, grouped, filtered } = useMemo(() => {
    const counts: Record<"all" | OrganizerGroupKind, number> = {
      all: shortcuts.length,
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
    for (const item of shortcuts) {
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
      filtered: activeKind === "all" ? shortcuts : buckets[activeKind],
    };
  }, [shortcuts, activeKind]);

  const order: OrganizerGroupKind[] = ["app", "url", "folder", "file"];
  const resolvedTileSize = clampOrganizerTileSize(organizerTileSize);
  const flowMetrics = resolveFlowTileMetrics(resolvedTileSize.flow);
  const gridMetrics = resolveGridTileMetrics(resolvedTileSize.grid);
  const activeMetrics = tileView === "grid" ? gridMetrics : flowMetrics;
  const tileGridStyle: CSSProperties = {
    gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${activeMetrics.minWidth}px), 1fr))`,
    gap: `${activeMetrics.gap}px`,
  };

  const renderTile = (item: DesktopShortcut, kind: OrganizerGroupKind) => {
    const visual = resolveShortcutTileVisual(item);
    const shapeClass =
      visual.shape === "folder"
        ? "td-metro-tile-folder"
        : visual.shape === "file"
          ? "td-metro-tile-file"
          : "";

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

    return (
      <button
        key={`${kind}-${item.path}`}
        type="button"
        data-selectable-tile="true"
        data-metro-kind={kind}
        data-metro-tone={visual.tone}
        data-metro-view={tileView}
        data-metro-size={String(activeMetrics.minWidth)}
        style={tileStyle}
        title={`${item.path}（${singleClickOpen ? "单击打开" : "双击打开"}）`}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          selectTileElement(e.currentTarget);
          setErrorMsg(null);
          openDeckContextMenu({
            kind: "local-path",
            path: item.path,
            x: e.clientX,
            y: e.clientY,
            isDir: kind === "folder",
            title: item.name,
            iconDataUrl: item.iconDataUrl,
            shiftKey: e.shiftKey,
            onExecuted: () => {
              window.setTimeout(() => {
                void loadShortcuts();
              }, 300);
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
        className={`td-metro-tile ${shapeClass} text-left min-w-0 ${
          tileView === "grid"
            ? "flex flex-col justify-between"
            : "flex items-center"
        }`}
      >
        {tileView === "grid" ? (
          <>
            <div className="flex items-start justify-between gap-1 w-full">
              {item.iconDataUrl ? (
                <span
                  style={{
                    width: `${gridMetrics.iconBox}px`,
                    height: `${gridMetrics.iconBox}px`,
                  }}
                  className="td-metro-icon-plate inline-flex items-center justify-center shrink-0"
                >
                  <img
                    src={item.iconDataUrl}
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
            {item.iconDataUrl ? (
              <span
                style={{
                  width: `${flowMetrics.iconBox}px`,
                  height: `${flowMetrics.iconBox}px`,
                }}
                className="td-metro-icon-plate inline-flex items-center justify-center shrink-0"
              >
                <img
                  src={item.iconDataUrl}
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
              <div className="flex items-center justify-between gap-1 leading-none">
                <span
                  style={{ fontSize: `${flowMetrics.metaSize}px` }}
                  className="truncate td-metro-meta"
                >
                  {visual.metaText}
                </span>
                <span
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

  return (
    <div className="h-full flex flex-col gap-1.5 min-h-0">
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl td-surface-item border td-border-soft shrink-0">
        <label className="flex items-center gap-2 text-[11px] font-semibold cursor-pointer select-none">
          <input
            type="checkbox"
            checked={hideSystemIcons}
            onChange={(e) => void handleToggleIcons(e.target.checked)}
            className="td-switch"
          />
          <span>隐藏系统桌面图标</span>
        </label>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="organizer-view-toggle"
            title={
              tileView === "flow"
                ? "切换为 WP 方格磁贴墙"
                : "切换为高密度磁贴流"
            }
            onClick={handleToggleTileView}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border td-border-soft td-surface-item text-[10px] hover:brightness-105"
          >
            {tileView === "flow" ? (
              <>
                <LayoutGrid size={11} aria-hidden="true" />
                <span>方格墙</span>
              </>
            ) : (
              <>
                <Rows3 size={11} aria-hidden="true" />
                <span>磁贴流</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => void loadShortcuts()}
            disabled={loading}
            className="px-2 py-1 rounded-lg border td-border-soft td-surface-item text-[10px] hover:brightness-105 disabled:opacity-60"
          >
            {loading ? "扫描中" : "刷新"}
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {(
          [
            { id: "all", label: "全部" },
            { id: "app", label: "应用" },
            { id: "url", label: "网页" },
            { id: "folder", label: "目录" },
            { id: "file", label: "文件" },
          ] as const
        ).map((tab) => {
          const count = kindCounts[tab.id];
          return (
            <button
              key={tab.id}
              type="button"
              data-active={activeKind === tab.id ? "true" : "false"}
              onClick={() => setActiveKind(tab.id)}
              className="td-metro-pivot-tab flex-1 py-1 px-1 text-[10px] inline-flex items-center justify-center gap-1"
            >
              <span>{tab.label}</span>
              {count > 0 && (
                <span className="text-[9px] font-mono opacity-75">{count}</span>
              )}
            </button>
          );
        })}
      </div>

      {errorMsg && (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-700 text-[10px] shrink-0">
          <span className="truncate">{errorMsg}</span>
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

      <div className="flex-1 min-h-0 overflow-y-auto pr-0.5 space-y-2">
        {filtered.length === 0 ? (
          <div className="h-full min-h-[100px] flex items-center justify-center text-[11px] text-[var(--td-text-muted)]">
            当前分类下暂无桌面项目
          </div>
        ) : activeKind !== "all" ? (
          <div style={tileGridStyle} className="grid">
            {filtered.map((item) => renderTile(item, activeKind))}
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
                <div className="flex items-center gap-1.5 text-[10px] font-bold tracking-wide text-[var(--td-text-muted)] mb-1">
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
    </div>
  );
}

const TODO_PRIORITIES: Array<"high" | "medium" | "low"> = [
  "high",
  "medium",
  "low",
];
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
const REMINDER_GROUP_RGB: Record<string, string> = {
  overdue: METRO_TONE_RGB["file-pdf"],
  today: METRO_TONE_RGB.folder,
  tomorrow: METRO_TONE_RGB.app,
  week: METRO_TONE_RGB.app,
};

/** 本地日期戳 YYYY-MM-DD，用于周期条目的「今天已完成」判断 */
function todayStamp(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}


/** 本地当天零点的毫秒时间戳 */
function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

const DAY_MS = 86_400_000;

/**
 * 原生快捷待办清单卡片（与 cards.json 实时双态双向同步）
 */
function TodoListNativeCard({
  card,
  onUpdateCard,
}: {
  card: CardInstance;
  onUpdateCard: (next: CardInstance) => void;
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

  const [filter, setFilter] = useState<"all" | "active" | "done">("all");
  const [tab, setTab] = useState<"once" | "recurring">("once");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<{ id: string; recurrence: Recurrence } | null>(null);
  const [draftPriority, setDraftPriority] =
    useState<TodoEntry["priority"]>(defaultPriority);
  const [draftText, setDraftText] = useState("");

  useEffect(() => {
    setDraftPriority(defaultPriority);
  }, [defaultPriority]);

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
  const onceItems = todos.filter((t) => (t.kind ?? "once") === "once");
  const recurringItems = todos.filter((t) => t.kind === "recurring");
  const scoped = tab === "once" ? onceItems : recurringItems;
  // 周期条目没有 done 概念，勾选只写 lastDoneDate == 今天，次日自动复活
  const isFinished = (todo: TodoEntry) =>
    tab === "recurring"
      ? todo.lastDoneDate === today
      : Boolean(todo.done);

  const pendingCount = scoped.filter((t) => !isFinished(t)).length;
  const visible = scoped.filter((t) => {
    if (filter === "active") return !isFinished(t);
    if (filter === "done") return isFinished(t);
    return true;
  });

  /** 周期条目勾选只影响当天；一次性条目按 done 翻转 */
  const toggle = (todo: TodoEntry) => {
    updateTodos(
      todos.map((t) => {
        if (t.id !== todo.id) return t;
        if (t.kind === "recurring") {
          return {
            ...t,
            lastDoneDate: t.lastDoneDate === today ? undefined : today,
          };
        }
        return { ...t, done: !t.done };
      }),
    );
  };

  const emptyHint =
    tab === "recurring"
      ? "暂无周期提醒，点下方按钮新建"
      : "暂无待办事项，输入后回车添加";

  return (
    <div className="h-full flex flex-col gap-1.5 min-h-0">
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="flex gap-1">
          {(
            [
              { id: "once", label: "待办" },
              { id: "recurring", label: "周期" },
            ] as const
          ).map((option) => (
            <button
              key={option.id}
              type="button"
              data-testid={`todo-tab-${option.id}`}
              data-active={tab === option.id ? "true" : "false"}
              onClick={() => setTab(option.id)}
              className="td-surface-tab px-2.5 py-0.5 rounded-lg text-[10px]"
            >
              {option.label}
            </button>
          ))}
        </div>
        <span className="px-2 py-0.5 rounded-full bg-[var(--td-accent)] text-white text-[10px] font-semibold">
          {pendingCount} {tab === "recurring" ? "待提醒" : "待办"}
        </span>
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {(
          [
            { id: "all", label: "全部" },
            { id: "active", label: "未完成" },
            { id: "done", label: "已完成" },
          ] as const
        ).map((option) => (
          <button
            key={option.id}
            type="button"
            data-active={filter === option.id ? "true" : "false"}
            onClick={() => setFilter(option.id)}
            className="td-surface-tab px-2 py-0.5 rounded-md text-[11px]"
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
            updateTodos([
              {
                id: `todo-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                text,
                priority: draftPriority,
                done: false,
              },
              ...todos,
            ]);
          }}
          placeholder="输入待办后按 Enter 添加..."
          className="flex-1 min-w-0 px-2.5 py-1 rounded-lg border td-border-soft td-surface-item text-[11px] text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none focus:border-[var(--td-accent)]"
        />
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto space-y-1 pr-0.5">
        {visible.length === 0 ? (
          <div className="h-full min-h-[80px] flex items-center justify-center text-[11px] text-[var(--td-text-muted)]">
            {emptyHint}
          </div>
        ) : (
          visible.map((item) => {
            const p: TodoEntry["priority"] = TODO_PRIORITIES.includes(
              item.priority,
            )
              ? item.priority
              : "medium";
            const finished = isFinished(item);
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
                  onChange={() => toggle(item)}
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
                  className={`flex-1 min-w-0 text-[11px] break-words ${
                    finished
                      ? "line-through opacity-65 text-[var(--td-text-muted)]"
                      : "text-[var(--td-text-primary)]"
                  }`}
                >
                  {item.text}
                </span>
                {item.kind === "recurring" ? (
                    <button
                      type="button"
                      data-testid={`todo-edit-recurring-${item.id}`}
                      title="点击修改周期"
                      onClick={() => setEditing({ id: item.id, recurrence: item.recurrence as Recurrence })}
                      className="shrink-0 max-w-[45%] truncate rounded-md px-1 py-0.5 text-right text-[9px] td-surface-hover text-[var(--td-text-muted)]"
                    >
                      {item.recurrence?.human ?? "周期"} ✎
                    </button>
                  ) : (
                    <>
                  <ReminderTimeField
                    value={item.remindAt}
                    onChange={(iso) =>
                      updateTodos(
                        todos.map((t) => (t.id === item.id ? { ...t, remindAt: iso } : t)),
                      )
                    }
                  />
                  {item.snoozedUntil && new Date(item.snoozedUntil).getTime() > Date.now() && (
                    <span className="shrink-0 text-[9px] text-[var(--td-text-muted)]">
                      已稍后 {new Date(item.snoozedUntil).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  )}
                    </>
                )}
                <button
                  type="button"
                  title="删除"
                  onClick={() =>
                    updateTodos(todos.filter((t) => t.id !== item.id))
                  }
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
          className="text-[11px] px-2 py-1 rounded-lg td-surface-hover self-start shrink-0"
        >
          + 新建周期提醒
        </button>
      ))}
    </div>
  );
}

/** 聚合后的一行：待办数据 + 来源卡片（编辑必须写回来源卡，不能写错卡） */
interface ReminderRow {
  todo: TodoEntry;
  sourceCardId: string;
  sourceCardTitle: string;
  isOwn: boolean;
}

/**
 * 原生提醒卡片：把待办与周期提醒按「已过期 / 今天 / 明天 / 未来 7 天」聚合
 * 数据优先取跨卡上下文（提醒来自待办卡，本卡通常为空），未提供时回退自身 pluginConfig；
 * 勾选只影响当天（周期条目写 lastDoneDate），并支持稍后 10 分钟与今天跳过
 */
function ReminderBoardNativeCard({
  card,
  onUpdateCard,
  onPatchCard,
}: {
  card: CardInstance;
  onUpdateCard: (next: CardInstance) => void;
  /** 写回非本卡的来源卡片；未提供时来源卡片只读展示 */
  onPatchCard?: (cardId: string, todos: TodoEntry[]) => void;
}) {
  const cfg = card.pluginConfig ?? {};
  const ownTodos: TodoEntry[] = Array.isArray(cfg.todos)
    ? (cfg.todos as TodoEntry[])
    : [];
  const sources = useTodoSources();

  // 跨零点后分组与「今天已完成」需要自行刷新：每 60 秒推进一次 tick
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((n) => n + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const today = useMemo(() => startOfDay(new Date()), [tick]);
  const todayStampValue = useMemo(() => todayStamp(), [tick]);

  const rows: ReminderRow[] = [];
  if (sources && sources.length > 0) {
    for (const source of sources) {
      for (const todo of source.todos) {
        rows.push({
          todo,
          sourceCardId: source.cardId,
          sourceCardTitle: source.cardTitle,
          isOwn: source.cardId === card.id,
        });
      }
    }
    // 上下文没覆盖本卡时补上自身数据，避免本卡配置里的待办被吞掉
    if (ownTodos.length > 0 && !sources.some((s) => s.cardId === card.id)) {
      for (const todo of ownTodos) {
        rows.push({
          todo,
          sourceCardId: card.id,
          sourceCardTitle: card.title,
          isOwn: true,
        });
      }
    }
  } else {
    for (const todo of ownTodos) {
      rows.push({
        todo,
        sourceCardId: card.id,
        sourceCardTitle: card.title,
        isOwn: true,
      });
    }
  }

  const buckets = {
    overdue: [] as ReminderRow[],
    today: [] as ReminderRow[],
    tomorrow: [] as ReminderRow[],
    week: [] as ReminderRow[],
  };
  for (const row of rows) {
    const todo = row.todo;
    if (todo.kind === "recurring") {
      // 周期条目每天都要提醒，固定归入「今天」
      buckets.today.push(row);
      continue;
    }
    if (!todo.remindAt) continue;
    const day = startOfDay(new Date(todo.remindAt));
    if (day < today) buckets.overdue.push(row);
    else if (day === today) buckets.today.push(row);
    else if (day === today + DAY_MS) buckets.tomorrow.push(row);
    else if (day <= today + 7 * DAY_MS) buckets.week.push(row);
  }

  /** 本卡永远可写；跨卡需要上层提供写回回调，否则只读 */
  const canEdit = (row: ReminderRow) => row.isOwn || Boolean(onPatchCard);

  /** 把变更写回来源卡片：本卡走 onUpdateCard，跨卡走 onPatchCard */
  const patchSource = (
    row: ReminderRow,
    map: (todos: TodoEntry[]) => TodoEntry[],
  ) => {
    if (!canEdit(row)) return;
    if (row.isOwn) {
      onUpdateCard({ ...card, pluginConfig: { ...cfg, todos: map(ownTodos) } });
      return;
    }
    const sourceTodos =
      sources?.find((source) => source.cardId === row.sourceCardId)?.todos ?? [];
    onPatchCard?.(row.sourceCardId, map(sourceTodos));
  };

  /** 周期条目勾选只影响当天；一次性条目按 done 翻转 */
  const toggle = (row: ReminderRow) => {
    patchSource(row, (list) =>
      list.map((t) => {
        if (t.id !== row.todo.id) return t;
        if (t.kind === "recurring") {
          return {
            ...t,
            lastDoneDate:
              t.lastDoneDate === todayStampValue ? undefined : todayStampValue,
          };
        }
        return { ...t, done: !t.done };
      }),
    );
  };

  /** 稍后提醒：写到 snoozedUntil，调度器取更晚的那个时间点 */
  const snooze = (row: ReminderRow, minutes: number) => {
    const until = new Date(Date.now() + minutes * 60_000).toISOString();
    patchSource(row, (list) =>
      list.map((t) =>
        t.id === row.todo.id ? { ...t, snoozedUntil: until } : t,
      ),
    );
  };

  /** 今天跳过：周期条目写 lastDoneDate，一次性条目顺延到次日同一时刻 */
  const skipToday = (row: ReminderRow) => {
    patchSource(row, (list) =>
      list.map((t) => {
        if (t.id !== row.todo.id) return t;
        if (t.kind === "recurring") {
            const tomorrow = new Date();
            tomorrow.setDate(tomorrow.getDate() + 1);
            tomorrow.setHours(0, 0, 0, 0);
            return { ...t, snoozedUntil: tomorrow.toISOString() };
        }
        const base = t.remindAt ? new Date(t.remindAt) : new Date();
        base.setDate(base.getDate() + 1);
        return { ...t, remindAt: base.toISOString() };
      }),
    );
  };

  const groups: Array<{ key: string; label: string; list: ReminderRow[] }> = [
    { key: "overdue", label: "已过期", list: buckets.overdue },
    { key: "today", label: "今天", list: buckets.today },
    { key: "tomorrow", label: "明天", list: buckets.tomorrow },
    { key: "week", label: "未来 7 天", list: buckets.week },
  ];
  const nonEmpty = groups.filter((group) => group.list.length > 0);

  return (
    <div className="h-full flex flex-col gap-1.5 min-h-0 overflow-y-auto pr-0.5">
      {nonEmpty.map((group) => (
        <div
          key={group.key}
          data-testid={`reminder-group-${group.key}`}
          className="space-y-0.5"
        >
          <div className="text-[10px] font-semibold text-[var(--td-text-muted)]">
            {group.label}
          </div>
          {group.list.map((row) => {
            const todo = row.todo;
            const finished =
              todo.kind === "recurring"
                ? todo.lastDoneDate === todayStampValue
                : Boolean(todo.done);
            const timeLabel = todo.remindAt
              ? new Date(todo.remindAt).toLocaleTimeString("zh-CN", {
                  hour: "2-digit",
                  minute: "2-digit",
                })
              : null;
            const editable = canEdit(row);
            const rowRgb = finished
              ? METRO_TONE_RGB["file-default"]
              : (REMINDER_GROUP_RGB[group.key] ?? METRO_TONE_RGB.app);
            return (
              <div
                key={`${row.sourceCardId}-${todo.id}`}
                style={{ "--tile-rgb": rowRgb } as CSSProperties}
                className={`flex items-center gap-1 px-2 py-1 rounded-lg td-surface-row ${
                  finished ? "td-surface-row-subtle" : ""
                }`}
              >
                <button
                  type="button"
                  disabled={!editable}
                  onClick={() => toggle(row)}
                  className="flex-1 min-w-0 text-left text-[11px] text-[var(--td-text-primary)] disabled:opacity-70"
                >
                  <span className={finished ? "line-through opacity-60" : ""}>
                    {todo.text}
                  </span>
                  {todo.recurrence && (
                    <span className="ml-1 text-[9px] text-[var(--td-text-muted)]">
                      {todo.recurrence.human}
                    </span>
                  )}
                  {timeLabel && (
                    <span className="ml-1 text-[9px] text-[var(--td-text-muted)]">
                      {timeLabel}
                    </span>
                  )}
                  {!row.isOwn && (
                    <span className="ml-1 text-[9px] text-[var(--td-text-muted)] opacity-80">
                      · {row.sourceCardTitle}
                    </span>
                  )}
                </button>
                <ThemeSelect
                label="稍后"
                testId={`reminder-snooze-${row.todo.id}`}
                title="稍后提醒"
                disabled={!editable}
                placement="up"
                items={[
                  { value: "5", label: "5 分钟" },
                  { value: "10", label: "10 分钟" },
                  { value: "30", label: "30 分钟" },
                  { value: "60", label: "1 小时" },
                ]}
                onSelect={(value) => snooze(row, Number(value))}
              />
                <button
                  type="button"
                  data-testid={`reminder-skip-${todo.id}`}
                  title={editable ? "今天跳过" : "未接线跨卡写回，暂不可改"}
                  disabled={!editable}
                  onClick={() => skipToday(row)}
                  className="text-[9px] px-1 py-0.5 rounded-md td-surface-hover shrink-0 disabled:opacity-40"
                >
                  跳过
                </button>
              </div>
            );
          })}
        </div>
      ))}
      {rows.length === 0 && (
        <div className="h-full min-h-[80px] flex items-center justify-center text-[11px] text-[var(--td-text-muted)]">
          今天没有需要提醒的事
        </div>
      )}
      {rows.length > 0 && nonEmpty.length === 0 && (
        <div className="h-full min-h-[80px] flex items-center justify-center text-[11px] text-[var(--td-text-muted)]">
          未来 7 天没有提醒
        </div>
      )}
    </div>
  );
}

/**
 * 原生剪贴板历史卡片（支持双态同步刷新、星标置顶与防保险箱泄密跳过）
 */
function ClipboardHistoryNativeCard() {
  const [activeKind, setActiveKind] = useState<"all" | "text" | "image" | "link">(
    "all",
  );
  const [keyword, setKeyword] = useState("");
  const [items, setItems] = useState<ClipboardEntry[]>([]);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const filterRef = useRef({ activeKind, keyword });
  filterRef.current = { activeKind, keyword };

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg(null), 1200);
  }, []);

  const refresh = useCallback(
    async (syncFirst: boolean, kindOverride?: string, kwOverride?: string) => {
      try {
        if (syncFirst) {
          await syncSystemClipboard().catch(() => false);
        }
        const kind = kindOverride ?? filterRef.current.activeKind;
        const kw = kwOverride ?? filterRef.current.keyword;
        const list = await queryClipboardHistory(kind, kw);
        setItems(Array.isArray(list) ? list : []);
      } catch {
        setItems([]);
      }
    },
    [],
  );

  useEffect(() => {
    void refresh(true, activeKind, keyword);
  }, [activeKind, keyword, refresh]);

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

  return (
    <div className="relative h-full flex flex-col gap-1.5 min-h-0">
      <div className="flex items-center gap-1 shrink-0">
        <input
          type="text"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="搜索剪贴板历史..."
          className="flex-1 min-w-0 px-2 py-1 rounded-lg border td-border-soft td-surface-item text-[11px] text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none focus:border-[var(--td-accent)]"
        />
        <button
          type="button"
          title="同步系统剪贴板"
          onClick={() => void refresh(true)}
          className="px-2 py-1 rounded-lg border td-border-soft td-surface-item text-[11px] hover:brightness-105 shrink-0"
        >
          同步
        </button>
      </div>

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
            className="td-surface-tab flex-1 py-1 px-1.5 rounded-lg text-[11px]"
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto space-y-1 pr-0.5">
        {items.length === 0 ? (
          <div className="h-full min-h-[80px] flex items-center justify-center text-center text-[11px] text-[var(--td-text-muted)] px-3">
            暂无匹配的剪贴板记录（自动跳过保险箱敏感凭据）
          </div>
        ) : (
          items.map((entry) => {
            const entryRgb =
              entry.kind === "image"
                ? METRO_TONE_RGB["file-media"]
                : entry.kind === "link"
                  ? METRO_TONE_RGB.url
                  : METRO_TONE_RGB["file-doc"];
            return (
              <div
                key={entry.id}
                style={{ "--tile-rgb": entryRgb } as CSSProperties}
                onClick={() => {
                  void writeSystemClipboard(entry.content)
                    .then(() => showToast("已复制到剪贴板"))
                    .catch(() => showToast("复制失败"));
                }}
                className="flex items-start gap-1.5 px-2 py-1.5 rounded-lg td-surface-row td-row-pressable cursor-pointer"
              >
                <div className="flex-1 min-w-0">
                  <div className="text-[11px] leading-snug break-all line-clamp-2">
                    {entry.content || entry.imagePath || ""}
                  </div>
                  <div className="mt-0.5 text-[10px] text-[var(--td-text-muted)]">
                    {kindLabel(entry.kind)}
                  </div>
                </div>
                <button
                  type="button"
                  title={entry.pinned ? "取消星标" : "星标置顶"}
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleClipboardPin(entry.id)
                      .then(() => refresh(false))
                      .catch(() => showToast("置顶失败"));
                  }}
                  className={`text-xs px-1 leading-none ${
                    entry.pinned
                      ? "text-amber-500"
                      : "text-[var(--td-text-muted)] hover:text-amber-500"
                  }`}
                >
                  {entry.pinned ? "★" : "☆"}
                </button>
              </div>
            );
          })
        )}
      </div>

      {toastMsg && (
        <div className="absolute right-1 bottom-1 px-2.5 py-0.5 rounded-full bg-[var(--td-accent)] text-white text-[10px] shadow pointer-events-none">
          {toastMsg}
        </div>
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
}: {
  card: CardInstance;
  onUpdateCard: (next: CardInstance) => void;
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

  const runItem = async (item: QuickCommandItem, silent: boolean) => {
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
        setOutput({
          title: `${item.label} · 末尾 20 行`,
          exitCode: res.exitCode ?? 0,
          text: merged || "(无输出)",
        });
      }
    } catch (err) {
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

  return (
    <div className="h-full flex flex-col gap-1.5 min-h-0">
      <div className="flex gap-1 shrink-0">
        <select
          value={shell}
          onChange={(e) => saveShell(resolveQuickShell(e.target.value))}
          title="执行终端"
          aria-label="执行终端"
          className="shrink-0 px-1 py-1 rounded-lg border td-border-soft td-surface-item text-[10px] text-[var(--td-text-primary)] outline-none cursor-pointer"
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
          className="flex-1 min-w-0 px-2 py-1 rounded-lg border td-border-soft td-surface-item text-[11px] font-mono text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none focus:border-[var(--td-accent)]"
        />
        <button
          type="button"
          onClick={addCommand}
          className="px-2.5 py-1 rounded-lg bg-[var(--td-accent)] text-white text-[10px] font-medium shrink-0"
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
                className="w-full px-1 py-0.5 rounded border td-border-soft bg-transparent text-[11px] font-semibold text-[var(--td-text-primary)] outline-none focus:border-[var(--td-accent)]"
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
                className="w-full px-1 py-0.5 rounded border td-border-soft bg-transparent font-mono text-[10px] text-[var(--td-text-primary)] outline-none focus:border-[var(--td-accent)]"
              />
              <div className="flex items-center gap-1">
                <select
                  value={draftShell}
                  onChange={(e) =>
                    setDraftShell(e.target.value as QuickCommandShell | "")
                  }
                  aria-label="命令终端"
                  className="flex-1 min-w-0 px-1 py-0.5 rounded border td-border-soft td-surface-item text-[10px] text-[var(--td-text-primary)] outline-none"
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
                  className="px-2 py-0.5 rounded-md bg-[var(--td-accent)] text-white text-[10px]"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={cancelEdit}
                  className="px-2 py-0.5 rounded-md border td-border-soft td-surface-item text-[10px]"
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
                <div className="flex items-center gap-1 min-w-0">
                  <span className="text-[11px] font-semibold truncate">
                    {item.label || item.command}
                  </span>
                  <span
                    title={`终端：${effectiveQuickShell(item, shell)}`}
                    className="shrink-0 px-1 rounded border td-border-soft text-[9px] leading-3 text-[var(--td-text-muted)]"
                  >
                    {QUICK_SHELL_BADGE[effectiveQuickShell(item, shell)]}
                  </span>
                </div>
                <div className="text-[10px] font-mono text-[var(--td-text-muted)] truncate">
                  {item.command}
                </div>
              </button>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={runningId === item.id}
                  onClick={() => void runItem(item, true)}
                  className="px-2 py-0.5 rounded-md bg-[var(--td-accent)] text-white text-[10px] disabled:opacity-60"
                >
                  {runningId === item.id ? "执行中" : "静默运行"}
                </button>
                <button
                  type="button"
                  title="在交互终端中打开运行"
                  onClick={() => void runItem(item, false)}
                  className="px-2 py-0.5 rounded-md border td-border-soft td-surface-item text-[10px]"
                >
                  终端
                </button>
                <button
                  type="button"
                  title="移除"
                  onClick={() =>
                    saveCommands(commands.filter((c) => c.id !== item.id))
                  }
                  className="px-1.5 py-0.5 rounded-md border td-border-soft td-surface-item text-[10px] hover:text-rose-500"
                >
                  ×
                </button>
              </div>
            </div>
          ),
        )}
      </div>

      {output && (
        <div className="max-h-24 overflow-y-auto px-2 py-1.5 rounded-lg bg-slate-900/90 text-slate-200 font-mono text-[10px] leading-snug whitespace-pre-wrap break-all shrink-0">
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
          <span className="text-[11px] font-semibold">CPU 占用率</span>
          <span className="text-sm font-bold font-mono text-[var(--td-accent)]">
            {cpu.toFixed(1)}%
          </span>
        </div>
        <div className="h-1.5 rounded-full bg-slate-500/20 overflow-hidden">
          <div
            style={{ width: `${cpu.toFixed(1)}%` }}
            className="h-full rounded-full bg-[var(--td-accent)] transition-all duration-300"
          />
        </div>
        <div className="text-[10px] text-[var(--td-text-muted)]">
          按需采样 · 隐藏态 0% 后台轮询
        </div>
      </div>

      <div className="p-2.5 rounded-xl td-surface-item border td-border-soft space-y-1.5">
        <div className="flex items-baseline justify-between">
          <span className="text-[11px] font-semibold">内存使用</span>
          <span className="text-sm font-bold font-mono text-[var(--td-accent)]">
            {memPct.toFixed(1)}%
          </span>
        </div>
        <div className="h-1.5 rounded-full bg-slate-500/20 overflow-hidden">
          <div
            style={{ width: `${memPct.toFixed(1)}%` }}
            className="h-full rounded-full bg-[var(--td-accent)] transition-all duration-300"
          />
        </div>
        <div className="text-[10px] text-[var(--td-text-muted)]">
          {usedMb} MB / {totalMb} MB
        </div>
      </div>

      <div className="flex items-center justify-between text-[10px] text-[var(--td-text-muted)]">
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
          setPhase("break");
          return breakSec;
        }
        setPhase("focus");
        return focusSec;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [breakSec, focusSec, phase, running]);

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
          className="td-surface-tab px-2.5 py-0.5 rounded-full text-[10px]"
        >
          专注 {Math.round(focusSec / 60)}m
        </button>
        <button
          type="button"
          data-active={phase === "break" ? "true" : "false"}
          onClick={() => switchPhase("break")}
          className="td-surface-tab px-2.5 py-0.5 rounded-full text-[10px]"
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
          <div className="text-[10px] text-[var(--td-text-muted)] mt-0.5">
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
          className="px-3 py-1 rounded-full bg-[var(--td-accent)] text-white text-[11px] font-semibold"
        >
          {running ? "暂停" : "开始"}
        </button>
        <button
          type="button"
          onClick={() => switchPhase(phase)}
          className="px-3 py-1 rounded-full border td-border-soft td-surface-item text-[11px]"
        >
          重置
        </button>
      </div>

      <div className="text-[10px] text-[var(--td-text-muted)]">
        已完成 {completedCount} 个番茄
      </div>
    </div>
  );
}

/**
 * 官方内置插件原生 React 外壳组件（含 CardShell、SchemaForm ⚙ 配置弹窗）
 */
export function BuiltinPluginCard({
  card,
  plugin,
  layoutLocked,
  singleClickOpen = false,
  organizerTileSize,
  onUpdateOrganizerTileSize,
  variant = "desktop",
  drawerAxis = "vertical",
  onMoveInDrawer,
  onModalOpenChange,
  onUpdateCard,
  onPatchCard,
  onUpdateLayout,
  onDeleteCard,
}: BuiltinCardProps) {
  const [configOpen, setConfigOpen] = useState(false);
  const [configDraft, setConfigDraft] = useState<Record<string, unknown>>(
    card.pluginConfig ?? {},
  );

  const cardType = plugin.manifest.contributes.cardTypes?.find(
    (ct) => ct.typeId === card.pluginTypeId,
  );
  const hasSchema = Boolean(
    cardType?.configSchema && Object.keys(cardType.configSchema).length > 0,
  );

  useEffect(() => {
    setConfigDraft(card.pluginConfig ?? {});
  }, [card.pluginConfig]);

  useEffect(() => {
    onModalOpenChange?.(configOpen);
  }, [configOpen, onModalOpenChange]);

  const renderBody = () => {
    switch (card.pluginTypeId) {
      case "desktop-organizer":
        return (
          <DesktopOrganizerNativeCard
            card={card}
            singleClickOpen={singleClickOpen}
            organizerTileSize={organizerTileSize}
            onUpdateCard={onUpdateCard}
          />
        );
      case "todo-list":
        return <TodoListNativeCard card={card} onUpdateCard={onUpdateCard} />;
      case "reminder-board":
        return (
          <ReminderBoardNativeCard
            card={card}
            onUpdateCard={onUpdateCard}
            onPatchCard={onPatchCard}
          />
        );
      case "clipboard-history":
        return <ClipboardHistoryNativeCard />;
      case "quick-commands":
        return (
          <QuickCommandsNativeCard card={card} onUpdateCard={onUpdateCard} />
        );
      case "system-monitor":
        return <SystemMonitorNativeCard card={card} />;
      case "pomodoro-timer":
        return (
          <PomodoroTimerNativeCard card={card} onUpdateCard={onUpdateCard} />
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
        onMoveInDrawer={onMoveInDrawer}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
        extraHeaderActions={
          hasSchema ? (
            <button
              type="button"
              title="插件配置"
              onClick={(e) => {
                e.stopPropagation();
                setConfigOpen(true);
              }}
              className="w-6 h-6 rounded-lg flex items-center justify-center text-xs td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
            >
              ⚙
            </button>
          ) : null
        }
      >
        <div className="h-full min-h-[120px]">{renderBody()}</div>
      </CardShell>

      {configOpen && cardType?.configSchema && (
        <div
          data-hit-region="modal"
          onClick={() => setConfigOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center td-backdrop p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-80 rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 space-y-3 text-[var(--td-text-primary)]"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{card.title} · 配置</h3>
              <button
                type="button"
                onClick={() => setConfigOpen(false)}
                className="w-6 h-6 rounded-lg hover:td-surface-hover text-xs"
              >
                ×
              </button>
            </div>

            <SchemaForm
              schema={cardType.configSchema}
              value={configDraft}
              onChange={setConfigDraft}
            />

            {card.pluginTypeId === "desktop-organizer" &&
              onUpdateOrganizerTileSize &&
              (() => {
                const currentSize = clampOrganizerTileSize(organizerTileSize);
                const flowPreview = resolveFlowTileMetrics(currentSize.flow);
                const gridPreview = resolveGridTileMetrics(currentSize.grid);
                const isDefault =
                  currentSize.flow === DEFAULT_ORGANIZER_TILE_SIZE.flow &&
                  currentSize.grid === DEFAULT_ORGANIZER_TILE_SIZE.grid;
                return (
                  <div className="rounded-xl border td-border-soft td-surface-item p-2.5 space-y-2.5 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--td-text-primary)]">
                        磁贴尺寸（即时同步设置）
                      </span>
                      <button
                        type="button"
                        disabled={isDefault}
                        data-testid="organizer-card-tile-size-reset"
                        onClick={() =>
                          onUpdateOrganizerTileSize({
                            ...DEFAULT_ORGANIZER_TILE_SIZE,
                          })
                        }
                        className="px-1.5 py-0.5 rounded-md border td-border-soft td-surface-hover text-[10px] disabled:opacity-45"
                      >
                        恢复默认
                      </button>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-[var(--td-text-muted)]">
                          磁贴流（横向）
                        </span>
                        <span className="font-mono text-[10px] text-[var(--td-text-primary)]">
                          {flowPreview.minWidth} × {flowPreview.height} px
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label="磁贴流大小"
                        data-testid="organizer-card-flow-slider"
                        min={ORGANIZER_FLOW_SIZE_RANGE.min}
                        max={ORGANIZER_FLOW_SIZE_RANGE.max}
                        step={ORGANIZER_FLOW_SIZE_RANGE.step}
                        value={currentSize.flow}
                        onChange={(e) =>
                          onUpdateOrganizerTileSize({
                            ...currentSize,
                            flow: Number(e.target.value),
                          })
                        }
                        className="w-full accent-[var(--td-accent)]"
                      />
                      <div className="flex items-center gap-1">
                        {ORGANIZER_FLOW_PRESETS.map((preset) => (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() =>
                              onUpdateOrganizerTileSize({
                                ...currentSize,
                                flow: preset.value,
                              })
                            }
                            className={`flex-1 py-0.5 rounded-md border td-border-soft text-[10px] ${
                              currentSize.flow === preset.value
                                ? "bg-[var(--td-accent)] text-white"
                                : "td-surface-hover text-[var(--td-text-primary)]"
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-[var(--td-text-muted)]">
                          方格墙（矩阵）
                        </span>
                        <span className="font-mono text-[10px] text-[var(--td-text-primary)]">
                          {gridPreview.minWidth} × {gridPreview.height} px
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label="方格墙大小"
                        data-testid="organizer-card-grid-slider"
                        min={ORGANIZER_GRID_SIZE_RANGE.min}
                        max={ORGANIZER_GRID_SIZE_RANGE.max}
                        step={ORGANIZER_GRID_SIZE_RANGE.step}
                        value={currentSize.grid}
                        onChange={(e) =>
                          onUpdateOrganizerTileSize({
                            ...currentSize,
                            grid: Number(e.target.value),
                          })
                        }
                        className="w-full accent-[var(--td-accent)]"
                      />
                      <div className="flex items-center gap-1">
                        {ORGANIZER_GRID_PRESETS.map((preset) => (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() =>
                              onUpdateOrganizerTileSize({
                                ...currentSize,
                                grid: preset.value,
                              })
                            }
                            className={`flex-1 py-0.5 rounded-md border td-border-soft text-[10px] ${
                              currentSize.grid === preset.value
                                ? "bg-[var(--td-accent)] text-white"
                                : "td-surface-hover text-[var(--td-text-primary)]"
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })()}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfigOpen(false)}
                className="px-3 py-1.5 rounded-lg td-surface-hover text-xs"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  onUpdateCard({
                    ...card,
                    pluginConfig: configDraft,
                  });
                  setConfigOpen(false);
                }}
                className="px-3 py-1.5 rounded-lg bg-[var(--td-accent)] text-white text-xs font-medium"
              >
                保存配置
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
