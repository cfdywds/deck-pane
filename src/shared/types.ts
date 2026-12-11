// 规范化数据模型类型定义
import type { TodoEntryExt } from "./reminderTypes";

export type DockEdge = "top" | "bottom" | "left" | "right";
export type DockMode = "desktop" | "drawer";
export type EntryType = "tool" | "file" | "folder" | "url" | "note" | "vault";

/** 待办条目优先级 */
export type TodoPriority = "high" | "medium" | "low";

/** 待办条目（含提醒扩展字段），持久化在 card.pluginConfig.todos 内 */
export interface TodoEntry extends TodoEntryExt {
  id: string;
  text: string;
  priority: TodoPriority;
  done: boolean;
}

export interface ToolLaunchConfig {
  path: string;
  args?: string;
  workingDir?: string;
  silent?: boolean;
  runAsAdmin?: boolean;
  subtype: "exe" | "script" | "web";
}

export interface CardItem {
  id: string;
  type: EntryType;
  title: string;
  subtitle?: string;
  tags?: string[];
  iconCacheKey?: string;
  toolConfig?: ToolLaunchConfig;
  targetPath?: string;
  url?: string;
  noteFile?: string;
  vaultId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DesktopRect {
  /** 显式分页；缺失表示旧版全局横向坐标 */
  page?: number;
  /** 页内画布纵坐标（逻辑像素），允许超出当前视口 */
  canvasY?: number;
  /** 相对工作区宽度的比例 0..1 */
  xPct: number;
  /** 相对工作区高度的比例 0..1 */
  yPct: number;
  /** 像素宽度，按微网格 16px 对齐 */
  width: number;
  /** 像素高度 */
  height: number;
}

export type CardKind =
  | "container"
  | "folder_mirror"
  | "notes"
  | "vault"
  | "mail"
  | "plugin";

export interface CardInstance {
  id: string;
  kind: CardKind;
  title: string;
  pluginTypeId?: string;
  pluginConfig?: Record<string, unknown>;
  mirrorFolderPath?: string;
  items: CardItem[];
  hidden: boolean;
  /** 是否将卡片折叠为仅保留标题栏的紧凑状态 */
  collapsed?: boolean;
  /** 仅控制是否在边缘滑出抽屉中隐藏（如桌面整理菜单卡默认仅在桌面态显示） */
  hiddenInDrawer?: boolean;
  pinnedInDrawer: boolean;
  desktopLayout: DesktopRect;
  /** 各逻辑工作区对应的独立桌面布局 */
  desktopLayoutsByViewport?: Record<string, DesktopRect>;
  /** 卡片级磁贴尺寸（仅磁贴类卡片使用，缺省回退默认值） */
  tileSize?: OrganizerTileSize;
  drawerOrder: number;
}

export interface HotkeyConfig {
  toggleDrawer: string;
  newCard: string;
  quickNote: string;
  globalSearch: string;
}

export interface OrbPosition {
  xPct: number;
  yPct: number;
}

/** 桌面快捷整理磁贴尺寸配置（分别控制磁贴流与方格墙的基准宽度像素） */
export interface OrganizerTileSize {
  /** 磁贴流（flow）单块最小宽度像素（120 ~ 240，默认 176） */
  flow: number;
  /** 方格墙（grid）单块最小宽度像素（76 ~ 160，默认 108） */
  grid: number;
}

/** 桌面悬浮控制球样式：stack = 卡片堆叠面板，radial-stack = 环形快捷菜单 + 堆叠页卡 */
export type OrbStyle = "stack" | "radial-stack";

export interface DockSettings {
  themeId: string;
  dockEdge: DockEdge;
  hoverDebounceMs: number;
  hideDelayMs: number;
  fullscreenQuiet: boolean;
  layoutLocked: boolean;
  autostart: boolean;
  /** 是否允许单击打开应用、文件与快捷方式（默认 false，即双击打开） */
  singleClickOpen: boolean;
  /** 卡片全局透明度（0.35 ~ 1，1 = 主题默认观感） */
  cardOpacity: number;
  /** 私密门禁设置（会话级，不落凭据） */
  privacy: PrivacySettings;
  customDataDir?: string;
  orbPosition: OrbPosition;
  /** 桌面悬浮球交互与视觉样式（默认 stack） */
  orbStyle?: OrbStyle;
  hotkeys: HotkeyConfig;
  enabledPlugins: string[];
  /** 已忽略的插件更新：插件 id → 被忽略的版本号 */
  ignoredPluginVersions: Record<string, string>;
  /** 提醒服务设置（默认通道与勿扰时段） */
  reminders: ReminderSettingsView;
}

/** 提醒设置的前端视图（与 Rust 侧 ReminderSettings 对齐） */
export interface ReminderSettingsView {
  migratedAt?: string | null;
  defaultDelivery?: "auto" | "capsule" | "system" | null;
  quietHours?: { enabled: boolean; start: string; end: string } | null;
  /** 新建提醒默认提前分钟数（0 = 不提前） */
  defaultLeadMinutes?: number | null;
  /** 是否启用胶囊（关掉后全部走系统通知） */
  capsuleEnabled?: boolean | null;
  /** 胶囊常驻：没有待提醒时也保持折叠态挂在屏幕顶部 */
  capsulePinned?: boolean | null;
}

export interface SchemaSelectOption {
  label: string;
  value: string;
}

export interface SchemaField {
  type: "string" | "number" | "boolean" | "select";
  title: string;
  default?: unknown;
  required?: boolean;
  options?: SchemaSelectOption[];
}

export interface DefaultCardSize {
  width: number;
  height: number;
}

export interface CardTypeContribution {
  /** 唯一卡片：同一 typeId 只允许存在一张，已添加时画廊置灰 */
  unique?: boolean;
  /** 渲染形态：sandbox（默认，iframe + Bridge）或 native（宿主原生组件） */
  rendering?: "sandbox" | "native";
  typeId: string;
  title: string;
  description?: string;
  entry: string;
  defaultSize: DefaultCardSize;
  configSchema?: Record<string, SchemaField>;
}

export interface ThemeContribution {
  id: string;
  name: string;
  tokens: string;
  css: string;
}

export interface PluginContributions {
  themes?: ThemeContribution[];
  cardTypes?: CardTypeContribution[];
}

export interface PluginManifest {
  apiVersion: "1.0";
  id: string;
  name: string;
  version: string;
  author?: string;
  permissions: string[];
  contributes: PluginContributions;
}

/** 受保护的私密领域 */
export type PrivacyDomain = "vault" | "mail";

/** 单个私密领域的授权状态（unlockedUntil 为 null 表示已锁定） */
export interface PrivacyDomainState {
  unlockedUntil: number | null;
  timeoutMinutes: number;
  lastActivity: number;
}

/** 私密门禁快照：由后端惰性过期后下发 */
export interface PrivacySnapshot {
  vault: PrivacyDomainState;
  mail: PrivacyDomainState;
}

/** 私密门禁设置 */
export interface PrivacySettings {
  autoLockMinutes: number;
  lockOnBlur: boolean;
  helloEnabled: boolean;
}

/** 桌面布局历史快照触发来源 */
export type LayoutHistoryReason =
  | "manual_drag"
  | "manual_resize"
  | "compact_bento"
  | "add_starter"
  | "card_change"
  | "before_restore"
  | "manual_save";

/** 单张卡片在布局历史中的纯几何快照（不包含条目/邮件/随笔等业务数据） */
export interface LayoutHistoryCardSnapshot {
  cardId: string;
  title: string;
  kind: CardKind;
  pluginTypeId?: string;
  hidden: boolean;
  collapsed?: boolean;
  drawerOrder: number;
  desktopLayout: DesktopRect;
}

/** 一条桌面布局历史记录 */
export interface LayoutHistoryEntry {
  id: string;
  createdAt: string;
  updatedAt: string;
  reason: LayoutHistoryReason;
  label: string;
  pinned?: boolean;
  viewport: {
    width: number;
    height: number;
  };
  /** 左栏宽度占比（0 表示无左栏）；旧快照缺省按 0 处理 */
  paneLeftPct?: number;
  /** 快照时刻的页数；旧快照缺省按 1 页处理 */
  pageCount?: number;
  cards: LayoutHistoryCardSnapshot[];
}
