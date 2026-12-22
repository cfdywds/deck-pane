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
  /** 栅格列起点（0-based，像素 X = originX + col * PITCH） */
  col?: number;
  /** 栅格行起点（0-based，像素 Y = originY + row * PITCH） */
  row?: number;
  /** 栅格列跨度（像素宽 = colSpan * PITCH - GAP） */
  colSpan?: number;
  /** 栅格行跨度（像素高 = rowSpan * PITCH - GAP） */
  rowSpan?: number;
  /** 相对工作区宽度的比例 0..1 */
  xPct: number;
  /** 相对工作区高度的比例 0..1 */
  yPct: number;
  /** 像素宽度，按节距栅格 n * PITCH - GAP 对齐 */
  width: number;
  /** 像素高度，按节距栅格 n * PITCH - GAP 对齐 */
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
  /** 多目录镜像路径列表（第 0 项与 mirrorFolderPath 保持同步） */
  mirrorFolderPaths?: string[];
  items: CardItem[];
  hidden: boolean;
  /** 是否将卡片折叠为仅保留标题栏的紧凑状态 */
  collapsed?: boolean;
  /** 仅控制是否在边缘滑出抽屉中隐藏（如桌面整理菜单卡默认仅在桌面态显示） */
  hiddenInDrawer?: boolean;
  /** 历史兼容字段：与 !hiddenInDrawer 保持同步，表示是否在边缘抽屉中显示 */
  pinnedInDrawer: boolean;
  desktopLayout: DesktopRect;
  /** 各逻辑工作区对应的独立桌面布局 */
  desktopLayoutsByViewport?: Record<string, DesktopRect>;
  /** 卡片级磁贴尺寸（仅磁贴类卡片使用，缺省回退默认值） */
  tileSize?: OrganizerTileSize;
  /** 单卡级外观形态覆写：undefined/'auto' 跟随主题；'standard' 强制完整卡；'compact' 强制紧凑贴纸 */
  appearanceVariant?: CardAppearanceVariant;
  drawerOrder: number;
}

export interface HotkeyConfig {
  toggleDrawer: string;
  newCard: string;
  quickNote: string;
  globalSearch: string;
  /** 全局 AI 指令栏（Command Bar）热键，可选以兼容历史配置 */
  toggleCommandBar?: string;
  /** 全局划词唤起 AI 热键，可选以兼容历史配置 */
  toggleSelectionAi?: string;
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

/** 桌面悬浮控制球样式：内置兜底 builtin.orb-stack，其余为已装插件提供的皮肤 id */
export type OrbStyle = string;

export type DesktopChromeMode = "auto" | "orb" | "bottom-dock";
export type AmbientClockMode = "auto" | "on" | "off";

export interface DockSettings {
  themeId: string;
  dockEdge: DockEdge;
  drawerTrigger?: "edge" | "hotkey" | "both";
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
  /** 桌面控制岛呈现方式：跟随主题 / 悬浮球 / 底部胶囊 Dock */
  desktopChromeMode?: DesktopChromeMode;
  /** 桌面环境时钟开关：跟随主题 / 开启 / 关闭 */
  ambientClock?: AmbientClockMode;
  hotkeys: HotkeyConfig;
  enabledPlugins: string[];
  /** 已忽略的插件更新：插件 id → 被忽略的版本号 */
  ignoredPluginVersions: Record<string, string>;
  /** 提醒服务设置（默认通道与勿扰时段） */
  reminders: ReminderSettingsView;
  /** 全局字体样式（空串 = 跟随系统默认字体栈） */
  fontFamily?: string;
  /** 全局字号缩放（0.85 ~ 1.30，步进 0.05） */
  fontScale?: number;
  /** 启动后低频静默检查应用更新开关（默认 true，24 小时冷却） */
  autoCheckUpdates?: boolean;
  /** 用户点“跳过此版本”的应用版本号（隐藏设置小红点） */
  ignoredAppVersion?: string | null;
  /** 本地外部应用/Agent 网关开关（默认常开，仅绑 127.0.0.1 + Bearer Token 校验） */
  ingressEnabled?: boolean;
  /** 可选固定监听端口（>=1024；留空自动分配） */
  ingressPort?: number | null;
  /** 老用户一次性自动开启 builtin.ai 迁移标记 */
  aiBuiltinMigrated?: boolean;
}

/** 通用事件收件箱标准事件记录 */
export interface BusEventRecord {
  seq: number;
  id: string;
  topic: string;
  sourceKind: "card" | "plugin" | "external";
  sourceId: string;
  sourceName?: string | null;
  idempotencyKey?: string | null;
  payload: unknown;
  openTarget?: string | null;
  createdAt: string;
}

/** 本地接入网关脱敏状态快照（不含 Token 明文） */
export interface IngressStatus {
  enabled: boolean;
  running: boolean;
  port: number | null;
  endpoint: string | null;
  discoveryPath: string;
  tokenPath: string;
  tokenConfigured: boolean;
}

/** 单条卡片消息总线 API 声明 */
export interface CardBusApiSpec {
  id: string;
  kind: "emit" | "command" | "query";
  title: string;
  description: string;
  handler?: "backend" | "frontend";
  risk?: "read" | "write" | "destructive" | "sensitive";
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  example?: Record<string, unknown>;
}

/** 卡片声明的消息总线能力契约 */
export interface CardBusContract {
  version?: string;
  summary: string;
  multiInstance?: boolean;
  disabledByPolicy?: boolean;
  disabledReason?: string;
  apis: CardBusApiSpec[];
}

export interface OnlineCardInstance {
  cardId: string;
  typeId: string;
  title: string;
  windowLabel: string;
}

export interface CardCapabilitySummary {
  typeId: string;
  title: string;
  origin: "core" | "builtin" | "plugin" | string;
  summary: string;
  version: string;
  multiInstance: boolean;
  privacy: boolean;
  privacyLocked: boolean;
  disabledByPolicy: boolean;
  disabledReason?: string | null;
  commandCount: number;
  queryCount: number;
  emitCount: number;
  onlineInstances: OnlineCardInstance[];
}

export interface CardCapabilityDetail {
  typeId: string;
  title: string;
  origin: string;
  version: string;
  summary: string;
  multiInstance: boolean;
  privacy: boolean;
  privacyLocked: boolean;
  disabledByPolicy: boolean;
  disabledReason?: string | null;
  apis: CardBusApiSpec[];
  onlineInstances: OnlineCardInstance[];
}

export interface BusSource {
  kind: "card" | "plugin" | "ai" | "external" | "system";
  id: string;
  name?: string;
}

export interface BusCallRequest {
  id?: string;
  traceId?: string;
  hop?: number;
  source?: BusSource;
  target: {
    typeId: string;
    cardId?: string;
    broadcast?: boolean;
  };
  action: string;
  kind: "command" | "query";
  params?: Record<string, unknown>;
  idempotencyKey?: string;
  timeoutMs?: number;
}

export interface BusCallError {
  code:
    | "not_found"
    | "ambiguous_target"
    | "card_offline"
    | "invalid_params"
    | "locked"
    | "forbidden"
    | "loop_detected"
    | "timeout"
    | "handler_error";
  message: string;
  details?: unknown;
}

export interface BusCallResult<T = unknown> {
  id: string;
  traceId: string;
  ok: boolean;
  data?: T;
  error?: BusCallError;
}

export interface BusIncomingCall {
  id: string;
  traceId: string;
  hop: number;
  source: BusSource;
  targetCardId: string;
  targetTypeId: string;
  action: string;
  kind: "command" | "query";
  params: Record<string, unknown>;
}

export interface BusTraceEntry {
  id: string;
  traceId: string;
  at: string;
  kind: string;
  sourceKind: string;
  sourceId: string;
  targetTypeId: string;
  targetCardId?: string | null;
  action: string;
  ok: boolean;
  errorCode?: string | null;
  errorMessage?: string | null;
  durationMs: number;
}

/** 应用安装形态 */
export type AppInstallMode = "installed" | "portable";

/** 应用在线更新状态 */
export type AppUpdateStatus =
  | "idle"
  | "up_to_date"
  | "available"
  | "downloading"
  | "installing"
  | "error";

/** 应用更新状态快照 */
export interface AppUpdateSnapshot {
  currentVersion: string;
  installMode: AppInstallMode;
  status: AppUpdateStatus;
  latestVersion: string | null;
  notes: string | null;
  pubDate: string | null;
  releaseUrl: string;
  checkedAt: number | null;
  error: string | null;
}

/** 应用更新下载进度 */
export interface AppUpdateProgress {
  downloaded: number;
  total: number | null;
  percent: number | null;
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

export type CardShellMode = "standard" | "frameless" | "shaped";
export type CardHitShape = "rect" | "circle" | "ellipse" | "custom";
export type CardDragMode = "header" | "body" | "handle";
export type CardDrawerBehavior = "card" | "compact" | "desktopOnly";
export type CardAppearanceVariant = "auto" | "standard" | "compact";

export interface CardTypeContribution {
  /** 唯一卡片：同一 typeId 只允许存在一张，已添加时画廊置灰 */
  unique?: boolean;
  /** 渲染形态：sandbox（默认，iframe + Bridge）/ native（宿主原生）/ declarative（无 JS 声明式微件） */
  rendering?: "sandbox" | "native" | "declarative";
  /** 卡片壳体形态：standard（默认）/ frameless / shaped */
  shell?: CardShellMode;
  /** 异形命中轮廓：rect（默认）/ circle / ellipse / custom */
  hitShape?: CardHitShape;
  /** 拖拽触发方式：header（默认）/ body / handle */
  dragMode?: CardDragMode;
  /** 边缘抽屉表现：card（默认，转标准矩形）/ compact / desktopOnly */
  drawerBehavior?: CardDrawerBehavior;
  /** 是否允许右下角自由缩放（缺省 true） */
  resizable?: boolean;
  /** 私密卡片：宿主自动接入统一隐私锁（domain = plugin:<typeId>） */
  privacy?: boolean;
  /** 可选：卡片消息总线公共规范契约 */
  busContract?: CardBusContract;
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

/** 主题内引用的工作区布局插件（由宿主原生或 sandbox 布局实现） */
export interface ThemeWorkspaceLayoutRef {
  layoutId: string;
  defaultVariant?: string;
  config?: Record<string, unknown>;
}

export interface WorkspaceLayoutVariant {
  id: string;
  name: string;
  description?: string;
}

/** `contributes.workspaceLayouts[]`：工作区布局贡献项 */
export interface WorkspaceLayoutContribution {
  layoutId: string;
  name: string;
  description?: string;
  apiVersion: number;
  rendering: "native" | "sandbox";
  entry?: string;
  variants?: WorkspaceLayoutVariant[];
  defaultVariant?: string;
}

export interface PluginContributions {
  themes?: ThemeContribution[];
  cardTypes?: CardTypeContribution[];
  workspaceLayouts?: WorkspaceLayoutContribution[];
  /** 悬浮球皮肤贡献（一个插件只能带一套） */
  orb?: OrbContribution;
}

/** 悬浮球皮肤清单项：只有资源路径，实际 HTML/CSS 由后端加载并清洗后下发 */
export interface OrbContribution {
  id: string;
  name: string;
  entry: string;
  css?: string;
  tokens?: string;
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

/** 受保护的私密领域（统一 domain key：plugin:<typeId> / core:<kind>） */
export type PrivacyDomain = string;

/** 单个私密领域的授权状态（unlockedUntil 为 null 表示已锁定） */
export interface PrivacyDomainState {
  /** 是否启用隐私锁；false 表示该领域始终可直接查看 */
  enabled?: boolean;
  unlockedUntil: number | null;
  timeoutMinutes: number;
  lastActivity: number;
}

/** 私密门禁快照：由后端惰性过期后下发 */
export type PrivacySnapshot = Record<string, PrivacyDomainState>;

/** 私密门禁设置 */
export interface PrivacySettings {
  autoLockMinutes: number;
  lockOnBlur: boolean;
  helloEnabled: boolean;
  /** 隐私锁保护范围（按领域开关，缺省视为启用） */
  protection?: PrivacyProtection;
}

/** domain -> 是否启用隐私锁；旧 mail/vault key 兼容读取 */
export type PrivacyProtection = Record<string, boolean>;

/** 桌面布局历史快照触发来源 */
export type LayoutHistoryReason =
  | "manual_drag"
  | "manual_resize"
  | "compact_bento"
  | "theme_switch"
  | "add_starter"
  | "card_change"
  | "before_restore"
  | "manual_save";

/** 单张卡片的几何信息与快捷整理布局，不包含邮件、随笔等业务数据。 */
export interface LayoutHistoryCardSnapshot {
  cardId: string;
  title: string;
  kind: CardKind;
  pluginTypeId?: string;
  organizer?: {
    organizerMode: "custom" | "auto" | "orbit";
    organizerLayout?: import("./organizerLayout").OrganizerLayout;
    orbitStyle?: import("./organizerLayout").OrbitStyle;
    orbitBackground?: import("./organizerLayout").AreaWallpaper;
    tileView: "flow" | "grid";
    tileSize: OrganizerTileSize;
  };
  hidden: boolean;
  collapsed?: boolean;
  drawerOrder: number;
  desktopLayout: DesktopRect;
}

/** 机械卡栈主题快照：左托架槽位、右侧队列顺序与焦点卡（localStorage 持久化结构） */
export interface LayoutHistoryMechanicalReelSnapshot {
  variant: string;
  trayIds: string[];
  queueIds: string[];
  focusId?: string | null;
}

/** 一条桌面布局历史记录 */
export interface LayoutHistoryEntry {
  id: string;
  createdAt: string;
  updatedAt: string;
  reason: LayoutHistoryReason;
  label: string;
  pinned?: boolean;
  /** 记录该布局快照所属的主题 ID 与名称，供切回该主题时按同分辨率优先恢复 */
  themeId?: string;
  themeName?: string;
  /** 主题工作区布局 ID（如 builtin.mechanical-reel），用于预览/恢复选择正确的布局形态 */
  themeLayoutId?: string;
  /** 机械卡栈主题的左右分区/焦点快照；仅该主题快照写入 */
  mechanicalReel?: LayoutHistoryMechanicalReelSnapshot;
  viewport: {
    width: number;
    height: number;
  };
  /** 左栏宽度占比（0 表示无左栏）；旧快照缺省按 0 处理 */
  paneLeftPct?: number;
  /** 快照时刻的页数；旧快照缺省按 1 页处理 */
  pageCount?: number;
  /** 布局几何版本；经典 Bento 修正后版本 2，旧版本不参与主题切换自动恢复 */
  layoutVersion?: number;
  cards: LayoutHistoryCardSnapshot[];
}
