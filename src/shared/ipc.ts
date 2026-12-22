// 类型安全的 Tauri IPC 命令调用与事件监听封装（含浏览器预览降级保护）
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { DEFAULT_DOCK_SETTINGS } from "./themeEngine";
import type {
  AppUpdateProgress,
  AppUpdateSnapshot,
  BusCallRequest,
  BusCallResult,
  BusEventRecord,
  BusIncomingCall,
  BusSource,
  BusTraceEntry,
  CardCapabilityDetail,
  CardCapabilitySummary,
  CardInstance,
  IngressStatus,
  OnlineCardInstance,
  PrivacyDomain,
  PrivacySettings,
  PrivacySnapshot,
  ThemeWorkspaceLayoutRef,
} from "./types";
import type { DockEdge } from "./types";
import type { DockMode } from "./types";
import type { DockSettings } from "./types";
import type { LayoutHistoryEntry } from "./types";
import type { PluginManifest } from "./types";
import type { OrbSkinAssets } from "./orbSkin";
import type { Recurrence } from "./reminderTypes";

export type ThemeSurfaceMode = "card" | "minimal" | "frameless";
export type ThemeItemSurface = "pill" | "bare";
export type ThemeTileStyle = "badge" | "icon-only";
export type ThemeChromeVisibility = "always" | "hover";
export type ThemeChromeKind = "orb" | "bottom-dock";

export interface ThemeSurfaceSpec {
  mode?: ThemeSurfaceMode;
  itemSurface?: ThemeItemSurface;
  tileStyle?: ThemeTileStyle;
  chromeVisibility?: ThemeChromeVisibility;
}

export interface ThemeChromeSpec {
  kind?: ThemeChromeKind;
  orbId?: string;
}

export interface ThemeAmbientSpec {
  clock?: boolean;
  clockStyle?: "thin" | "regular";
  scrim?: boolean;
}

export interface ThemeLayoutPresetSpec {
  kind: "classic-bento" | "compact-bento" | "minimal-symmetric" | string;
}

export type ThemeSplitMode = "organizer-left" | "none";

export interface ThemeWorkspaceSpec {
  splitMode?: ThemeSplitMode;
  layout?: ThemeWorkspaceLayoutRef;
}

export type ThemePlacementStrategy = "flow-top-left" | "perimeter-spine";

export interface ThemePlacementSpec {
  strategy?: ThemePlacementStrategy;
  spineWidth?: number;
}

export interface ThemeCardAppearanceSpec {
  variant?: "standard" | "compact";
  shell?: import("./types").CardShellMode;
  hitShape?: import("./types").CardHitShape;
  dragMode?: import("./types").CardDragMode;
  resizable?: boolean;
  /** 主题推荐默认尺寸（逻辑 px，建议对齐 32px 节距栅格：n*32 - 16） */
  defaultSize?: { width: number; height: number };
  /** 主题下该卡片类型默认是否隐藏（未配置时按主题与用户自身状态保留） */
  hidden?: boolean;
}

/** 已加载的主题插件资产（兼容 v1 配色包与 v2/v3 Theme Pack 套件） */
export interface LoadedTheme {
  id: string;
  name: string;
  tokens: Record<string, string>;
  css: string;
  surface?: ThemeSurfaceSpec;
  chrome?: ThemeChromeSpec;
  ambient?: ThemeAmbientSpec;
  layoutPreset?: ThemeLayoutPresetSpec;
  workspace?: ThemeWorkspaceSpec;
  placement?: ThemePlacementSpec;
  cardPresets?: Record<string, ThemeCardAppearanceSpec>;
}

/** 后端扫描并校验通过的已加载插件 */
export interface LoadedPlugin {
  manifest: PluginManifest;
  pluginDir: string;
  themes: LoadedTheme[];
  /** 来源：builtin=随应用安装目录分发（不可卸载）；user=市场装进数据目录（可卸载）；dev=本地调试目录只读挂载（不可卸载） */
  source?: "builtin" | "user" | "dev";
  /** 悬浮球皮肤：模板 HTML + 清洗后的 CSS + 令牌（插件未贡献时为 undefined） */
  orb?: OrbSkinAssets;
}

/** 随笔元数据摘要 */
export interface NoteMeta {
  id: string;
  title: string;
  tags: string[];
  preview: string;
  fileName: string;
}

/** 随笔完整内容详情 */
export interface NoteDetail {
  id: string;
  title: string;
  tags: string[];
  body: string;
}

/** 保险箱脱敏展示条目 */
export interface VaultMaskedEntry {
  id: string;
  label: string;
  host: string;
  username: string;
  maskedSecret: string;
  /** 条目来源：`manual` 用户手填 / `mail` 邮箱卡片联动写入 */
  source?: string | null;
}

/** 保险箱写入条目（仅用于前端提交新增或修改） */
export interface VaultPlainEntry {
  id: string;
  label: string;
  host: string;
  username: string;
  /** 留空表示沿用原密钥（编辑场景） */
  secret: string;
  source?: string | null;
}

/** 网页链接元数据 */
export interface UrlMetadata {
  url: string;
  title: string | null;
  iconUrl: string | null;
}

/** 桌面层窗口可交互命中矩形 */
export interface HitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 结构化几何命中区域（用于异形卡片透明边角穿透） */
export type HitShape =
  | { kind: "rect"; x: number; y: number; width: number; height: number }
  | {
      kind: "roundedRect";
      x: number;
      y: number;
      width: number;
      height: number;
      radius: number;
    }
  | { kind: "ellipse"; cx: number; cy: number; rx: number; ry: number }
  | { kind: "polygon"; points: Array<[number, number]> };

/** 系统壁纸路径信息 */
export interface WallpaperInfo {
  path: string | null;
}

/** 启动自研工具或脚本的入参 */
export interface LaunchToolParams {
  path: string;
  args?: string | null;
  workingDir?: string | null;
  silent?: boolean;
}

/** 剪贴板历史条目 */
export interface ClipboardEntry {
  id: string;
  kind: string;
  content: string;
  imagePath: string | null;
  pinned: boolean;
}

const CLIPBOARD_IMAGE_KEY_RE = /^[0-9a-f]{16,64}\.png$/;
// 兼容桌面端 tdclip://[localhost/]<hash>.png 与 Windows WebView2 Tauri v2 的 http(s)://tdclip.localhost/<hash>.png
const CLIPBOARD_IMAGE_PROTOCOL_RE =
  /^(?:tdclip:\/\/(?:localhost\/)?|https?:\/\/tdclip\.localhost\/)[0-9a-f]{16,64}\.png$/;
const SAFE_CLIPBOARD_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i;

/**
 * 解析剪贴板历史图片的可渲染 URL
 *
 * 托管图片文件名 `<hash>.png` 通过只读 `tdclip://` 自定义协议按需加载，避免把大体积 base64 塞进 IPC；
 * 仅额外放行本地 `tdclip://[localhost/]<16~64位小写hex>.png`、`http(s)://tdclip.localhost/<16~64位小写hex>.png` 与常见位图 base64 Data URL，拒绝远程 `http(s)://` 外联与 SVG Data URL。
 */
export function resolveClipboardImageSrc(
  imagePath?: string | null,
): string | undefined {
  const trimmed = imagePath?.trim();
  if (!trimmed) {
    return undefined;
  }
  if (
    CLIPBOARD_IMAGE_PROTOCOL_RE.test(trimmed) ||
    SAFE_CLIPBOARD_DATA_IMAGE_RE.test(trimmed)
  ) {
    return trimmed;
  }
  if (CLIPBOARD_IMAGE_KEY_RE.test(trimmed)) {
    try {
      return convertFileSrc(trimmed, "tdclip");
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** 系统实时资源统计 */
export interface SystemStats {
  cpuPercent: number;
  usedMemoryMb: number;
  totalMemoryMb: number;
  memoryPercent: number;
}

/** 桌面快捷方式与项目只读元数据 */
export interface DesktopShortcut {
  name: string;
  path: string;
  kind: string;
  scope: string;
  /** 旧版内联图标（base64 Data URL）：仅兼容旧数据与单测，正常扫描为空 */
  iconDataUrl?: string | null;
  /** 本地图标缓存文件名 `<hash>.png`，经 `tdicon` 协议按需加载 */
  iconCacheKey?: string | null;
  /** 最后修改时间（Unix 毫秒时间戳；系统虚拟应用为空） */
  modifiedAtMs?: number | null;
  /** 文件大小（字节；目录与系统虚拟应用为空） */
  sizeBytes?: number | null;
}

/**
 * 解析快捷方式图标的最终 URL
 *
 * 优先把 `iconCacheKey` 转成 `tdicon://` 自定义协议地址，让 WebView 自己按需解码并走 HTTP 缓存；
 * 只有在没有缓存键（旧数据 / 单测 / 浏览器环境）时才回退到内联 `iconDataUrl`。
 */
export function resolveShortcutIconSrc(item: {
  iconCacheKey?: string | null;
  iconDataUrl?: string | null;
}): string | undefined {
  const cacheKey = item.iconCacheKey?.trim();
  if (cacheKey) {
    try {
      return convertFileSrc(cacheKey, "tdicon");
    } catch {
      // 非 Tauri 运行环境（如 jsdom 单测）拿不到协议实现，退回内联图标
    }
  }
  const dataUrl = item.iconDataUrl?.trim();
  return dataUrl ? dataUrl : undefined;
}

/** 桌面外部重命名记录（供桌面整理卡自动迁移自定义分区路径键） */
export interface DesktopPathRename {
  oldPath: string;
  newPath: string;
}

/** 桌面目录自发现变更推送载荷（由后端原生目录监听防抖合并后广播） */
export interface DesktopShortcutsChangedPayload {
  shortcuts: DesktopShortcut[];
  renames: DesktopPathRename[];
}

/** 桌面「新建」菜单模板项（对齐 Windows 原生右键 ShellNew 能力） */
export interface DesktopNewTemplate {
  id: string;
  label: string;
  extension: string;
  defaultName: string;
  isDir: boolean;
  iconKind: string;
}

/** 桌面新建文件夹/文件的落盘结果 */
export interface CreatedDesktopItem {
  path: string;
  name: string;
  isDir: boolean;
}

/** 外部拖入桌面卡片批量复制到桌面的执行结果 */
export interface CopyItemsToDesktopResult {
  copied: CreatedDesktopItem[];
  skipped: string[];
  failed: string[];
}

/** 桌面卡片向外部应用原生拖出复制的结果 */
export interface DesktopFileDragResult {
  dropped: boolean;
  cancelled: boolean;
}

/** 纯浏览器/测试环境默认兜底的桌面新建模板列表 */
export const DEFAULT_DESKTOP_NEW_TEMPLATES: DesktopNewTemplate[] = [
  {
    id: "folder",
    label: "文件夹",
    extension: "",
    defaultName: "新建文件夹",
    isDir: true,
    iconKind: "folder",
  },
  {
    id: "txt",
    label: "文本文档",
    extension: ".txt",
    defaultName: "新建文本文档.txt",
    isDir: false,
    iconKind: "text",
  },
  {
    id: "md",
    label: "Markdown 文档",
    extension: ".md",
    defaultName: "新建文档.md",
    isDir: false,
    iconKind: "text",
  },
  {
    id: "zip",
    label: "压缩 (zipped) 文件夹",
    extension: ".zip",
    defaultName: "新建压缩文件夹.zip",
    isDir: false,
    iconKind: "zip",
  },
];

/** 外部拖入路径分类元数据 */
export interface DroppedPathItem {
  path: string;
  name: string;
  isDir: boolean;
  kind: "folder" | "tool" | "file";
  subtype?: string | null;
}

/** 快捷命令执行结果 */
export interface QuickCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  launchedInTerminal: boolean;
}

/** 快捷命令执行终端：Windows PowerShell / PowerShell 7 / CMD */
export type QuickCommandShell = "powershell" | "pwsh" | "cmd";

/** 邮箱服务商标识（第 1 期内置四类预设） */
export type MailProviderId = "qq" | "163" | "enterprise" | "gmail";

/** 邮箱协议类型（标准 IMAP/SMTP 或企业 Exchange EWS） */
export type MailAccountProtocol = "imap" | "exchange";

/** 邮箱 IMAP / Exchange 加密方式（`ssl_no_host` 表示 HTTPS 保留 CA 校验但忽略内网别名域名不匹配） */
export type MailTlsMode = "ssl" | "starttls" | "ssl_no_host";

/** 邮箱登录方式（应用专用密码 / OAuth2 / Exchange NTLM / HTTPS Basic） */
export type MailAuthType = "password" | "oauth2" | "ntlm" | "basic";

/**
 * 脱敏邮箱账号摘要：仅含非敏感元数据，严禁携带密码、授权码或 Token 明文
 */
export interface MailAccountSummary {
  id: string;
  provider: MailProviderId;
  protocol?: MailAccountProtocol;
  label: string;
  email: string;
  username: string;
  imapHost: string;
  imapPort: number;
  tlsMode: MailTlsMode;
  authType: MailAuthType;
  webmailUrl: string;
  colorHex: string;
  enabled: boolean;
  unreadCount: number;
  lastSyncAt: number | null;
  lastError: string | null;
}

/** 邮箱文件夹类型（收件箱 / 已发送） */
export type MailFolder = "inbox" | "sent";

/** 邮件头元数据（不含正文，正文按需懒加载） */
export interface MailMessageHeader {
  accountId: string;
  folder?: MailFolder;
  uid: number;
  subject: string;
  sender: string;
  recipients: string;
  /** 抄送人（兼容旧缓存可为空） */
  cc?: string;
  snippet: string;
  dateTs: number;
  dateDisplay: string;
  seen: boolean;
}

/** 邮箱总览快照（全部账号 + 最新邮件头 + 未读聚合） */
export interface MailOverview {
  accounts: MailAccountSummary[];
  messages: MailMessageHeader[];
  totalUnread: number;
  locked: boolean;
  lockedReason: string | null;
}

/** 邮件附件元数据（详情预览与转发检测用） */
export interface MailAttachmentMeta {
  id: string;
  name: string;
  mime: string;
  size: number;
}

/** 邮件附件完整载荷（按需从后端拉取，供转发自动带入或下载保存） */
export interface MailAttachmentData {
  name: string;
  mime: string;
  size: number;
  dataBase64: string;
  tooLarge: boolean;
}

/** 邮件附件落盘下载结果（由后端直接写入指定目录） */
export interface MailAttachmentDownloadResult {
  savedPath: string;
  fileName: string;
  size: number;
}

/** 邮件正文详情（正文仅在后端缓存命中或按需拉取后返回） */
export interface MailMessageDetail {
  accountId: string;
  uid: number;
  subject: string;
  sender: string;
  recipients: string;
  /** 抄送人（兼容旧缓存可为空） */
  cc?: string;
  dateDisplay: string;
  seen: boolean;
  bodyText: string | null;
  bodyHtml: string | null;
  attachments?: MailAttachmentMeta[];
}

/** 邮箱账号新增/修改入参（secret 仅单向上行，绝不回传前端） */
export interface MailAccountInput {
  id?: string | null;
  provider: string;
  protocol?: MailAccountProtocol;
  label: string;
  email: string;
  username?: string | null;
  imapHost?: string | null;
  imapPort?: number | null;
  tlsMode?: string | null;
  authType: string;
  webmailUrl?: string | null;
  color?: string | null;
  enabled?: boolean | null;
  secret?: string | null;
  oauthClientId?: string | null;
  oauthClientSecret?: string | null;
}

/** Gmail OAuth2 授权结果（仅返回已授权邮箱地址，不返回任何 Token） */
export interface GmailOAuthResult {
  email: string;
  authorized: boolean;
}

/** 未保存账号的连接测试入参（授权码仅用于本次测试，不落盘、不回传） */
export interface MailConnectionDraft {
  provider: string;
  protocol?: MailAccountProtocol;
  email: string;
  username?: string | null;
  imapHost?: string | null;
  imapPort?: number | null;
  tlsMode?: string | null;
  authType: string;
  secret?: string | null;
}

/** 邮箱卡片默认每账号拉取条数 */
export const DEFAULT_MAIL_FETCH_LIMIT = 25;

/** 邮箱卡片每账号拉取条数下限 */
export const MIN_MAIL_FETCH_LIMIT = 10;

/** 邮箱卡片每账号拉取条数上限 */
export const MAX_MAIL_FETCH_LIMIT = 50;

/** 空邮箱总览降级快照 */
export function emptyMailOverview(): MailOverview {
  return {
    accounts: [],
    messages: [],
    totalUnread: 0,
    locked: false,
    lockedReason: null,
  };
}

/** 将每账号拉取条数规范化到 10~50 区间（默认 25） */
export function normalizeMailFetchLimit(limit: number | null | undefined): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    return DEFAULT_MAIL_FETCH_LIMIT;
  }
  return Math.min(
    MAX_MAIL_FETCH_LIMIT,
    Math.max(MIN_MAIL_FETCH_LIMIT, Math.round(limit)),
  );
}

/** Tauri 全局广播事件与载荷类型映射 */
export interface CardPatchedPayload {
  card: CardInstance;
  rev: number;
}

export interface IpcEventMap {
  /** 卡片全量同步事件 */
  "state:cards-updated": CardInstance[];
  /** 单卡增量同步事件 */
  "state:card-patched": CardPatchedPayload;
  "state:layout-history-updated": LayoutHistoryEntry[];
  "state:settings-updated": DockSettings;
  "state:plugins-updated": LoadedPlugin[];
  /** 安装进度（阶段 + 字节 + 百分比） */
  "plugin:install-progress": {
    name: string;
    stage: string;
    received: number;
    total: number | null;
    percent: number;
  };
  /** 插件集合发生变化（安装/卸载/启停），所有窗口都要刷新 */
  "plugin:plugins-changed": {
    reason: "installed" | "uninstalled" | "enabled" | "disabled";
    pluginId: string;
  };
  "state:notes-updated": void;
  "state:vault-updated": void;
  "state:clipboard-updated": void;
  "state:mail-updated": void;
  "state:privacy-updated": PrivacySnapshot;
  "reminder:due": ReminderDuePayload;
  "state:reminders-updated": void;
  "reminder:acted": ReminderActedPayload;
  /** 裸露空白桌面或卡片缝隙的底层鼠标滚轮事件（供右栏翻页） */
  "desktop:blank-wheel": {
    delta: number;
    screenX: number;
    screenY: number;
  };
  /** 桌面穿透区或其他上层应用窗口内的底层鼠标按下事件（用于弹出菜单自动收起） */
  "desktop:outside-click": {
    screenX: number;
    screenY: number;
    occluded: boolean;
  };
  /** 桌面新增、删除或重命名快捷方式/文件夹/文件时的实时推送快照 */
  "desktop:shortcuts-changed": DesktopShortcutsChangedPayload;
  "card:reveal": { cardId: string };
  "state:contacts-updated": void;
  "dock:mode-changed": DockMode;
  "hotkey:new-card": void;
  "hotkey:quick-note": void;
  "hotkey:global-search": void;
  "dual-mode:foreground-changed": boolean;
  "dual-mode:edge-triggered": void;
  "drawer:shown": boolean;
  "settings:navigate-tab": string;
  "ui:open-backup": void;
  /** 应用在线更新状态变化快照 */
  "app:update-state": AppUpdateSnapshot;
  /** 应用在线更新下载进度 */
  "app:update-progress": AppUpdateProgress;
  /** 外部/内部通用事件总线推送 */
  "bus:event": BusEventRecord;
  /** 宿主派发给 frontend 卡片处理器的 command / query 调用 */
  "bus:call": BusIncomingCall;
}

/** 判断当前是否处于 Tauri WebView 运行时环境中 */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** 统一安全调用 Tauri invoke，在纯浏览器预览或测试环境返回降级结果 */
async function safeInvoke<T>(
  command: string,
  args: Record<string, unknown> | undefined,
  fallback: () => T,
): Promise<T> {
  if (!isTauriRuntime()) {
    return fallback();
  }
  if (args === undefined) {
    return invoke<T>(command);
  }
  return invoke<T>(command, args);
}

/** 订阅后端广播事件，在非 Tauri 环境下返回空注销函数 */
export async function listenEvent<K extends keyof IpcEventMap>(
  event: K,
  handler: (payload: IpcEventMap[K]) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<IpcEventMap[K]>(event, (evt) => {
    handler(evt.payload);
  });
}

/** 加载全部卡片配置 */
export function loadCards(): Promise<CardInstance[]> {
  return safeInvoke("load_cards", undefined, () => []);
}

let cardSaveQueue: Promise<void> = Promise.resolve();

/** 保存全部卡片配置并广播同步；单窗口写入按调用顺序提交。 */
export function saveCards(cards: CardInstance[], options?: { preserveDesktop?: boolean; geometryOnly?: boolean }): Promise<void> {
  const pending = cardSaveQueue.catch(() => undefined).then(() => safeInvoke("save_cards", { cards, ...(options?.preserveDesktop ? { preserveDesktop: true } : {}), ...(options?.geometryOnly ? { geometryOnly: true } : {}) }, () => undefined));
  cardSaveQueue = pending;
  return pending;
}

/** 单卡增量持久化与局部广播（沿用统一串行队列防止覆盖整表写盘） */
export function patchCard(
  card: CardInstance,
  options?: { preserveDesktop?: boolean },
): Promise<number> {
  let revResult = 0;
  const pending = cardSaveQueue
    .catch(() => undefined)
    .then(async () => {
      revResult = await safeInvoke(
        "patch_card",
        {
          card,
          ...(options?.preserveDesktop ? { preserveDesktop: true } : {}),
        },
        () => 0,
      );
    });
  cardSaveQueue = pending;
  return pending.then(() => revResult);
}

/**
 * 预览周期规则的下次触发时间（RFC3339 字符串；命令缺席或规则非法时返回 null）
 *
 * 线格式说明：前端持久化字段是 `cron` / `everyN: { n, anchor }`，
 * 后端 `Recurrence` 结构使用 `expr` / 扁平 `n`、`anchor`。
 * 这里同时带上两套字段，后端 serde 忽略未知字段，任一侧改名都不会静默失效。
 */
export function reminderPreview(recurrence: Recurrence): Promise<string | null> {
  const wire =
    recurrence.mode === "cron"
      ? {
          mode: "cron",
          cron: recurrence.cron ?? "",
          expr: recurrence.cron ?? "",
          time: recurrence.time,
        }
      : {
          mode: "everyN",
          everyN: recurrence.everyN,
          n: recurrence.everyN?.n ?? 1,
          anchor: recurrence.everyN?.anchor ?? "",
          time: recurrence.time,
        };
  return safeInvoke("reminder_preview", { recurrence: wire }, () => null);
}

/** 加载桌面布局历史记录 */
export function loadLayoutHistory(): Promise<LayoutHistoryEntry[]> {
  return safeInvoke("load_layout_history", undefined, () => []);
}

/** 保存桌面布局历史记录并广播同步 */
export function saveLayoutHistory(
  history: LayoutHistoryEntry[],
): Promise<void> {
  return safeInvoke("save_layout_history", { history }, () => undefined);
}

/** 加载应用全局设置 */
export function loadSettings(): Promise<DockSettings> {
  return safeInvoke("load_settings", undefined, () => ({
    ...DEFAULT_DOCK_SETTINGS,
    orbPosition: { ...DEFAULT_DOCK_SETTINGS.orbPosition },
    hotkeys: { ...DEFAULT_DOCK_SETTINGS.hotkeys },
    enabledPlugins: [...DEFAULT_DOCK_SETTINGS.enabledPlugins],
  }));
}

/** 读取实际注册结果，区分已保存的设置与系统可用的热键。 */
export function loadHotkeyFailures(): Promise<string[]> {
  return safeInvoke("hotkey_failures", undefined, () => []);
}

/** 保存应用全局设置并同步运行时状态 */
export function saveSettings(settings: DockSettings): Promise<void> {
  return safeInvoke("save_settings", { settings }, () => undefined);
}

/**
 * 枚举本机已安装字体家族名（仅返回字体名，不加载也不分发任何字体文件）
 *
 * 浏览器预览或测试环境没有系统字体接口，退化为一份常见安全字体清单，
 * 至少保证设置页的选择器不会是空的。
 */
export function listSystemFonts(): Promise<string[]> {
  return safeInvoke("list_system_fonts", undefined, () => [
    "Arial",
    "Consolas",
    "Courier New",
    "Microsoft YaHei UI",
    "Segoe UI",
    "SimSun",
  ]);
}

/** 列出当前已加载的本地插件 */
export function listPlugins(): Promise<LoadedPlugin[]> {
  return safeInvoke("list_plugins", undefined, () => []);
}

/** 重新扫描本地插件目录 */
export function reloadPlugins(): Promise<LoadedPlugin[]> {
  return safeInvoke("reload_plugins", undefined, () => []);
}

/** 保存独立 Markdown 随笔并更新 FTS5 索引 */
export function saveNote(
  id: string,
  title: string,
  tags: string[],
  body: string,
): Promise<NoteMeta> {
  return safeInvoke(
    "save_note",
    { id, title, tags, body },
    () => ({
      id,
      title,
      tags: [...tags],
      preview: body.slice(0, 120),
      fileName: `${id}.md`,
    }),
  );
}

/** 列出全部随笔元数据摘要 */
export function listNotes(): Promise<NoteMeta[]> {
  return safeInvoke("list_notes", undefined, () => []);
}

/** 读取单条随笔完整内容详情 */
export function readNote(id: string): Promise<NoteDetail> {
  return safeInvoke("read_note", { id }, () => ({
    id,
    title: "",
    tags: [],
    body: "",
  }));
}

/** 基于 SQLite FTS5 搜索随笔 */
export function searchNotes(query: string): Promise<NoteMeta[]> {
  return safeInvoke("search_notes", { query }, () => []);
}

/** 解锁本地密钥保险箱 */
export function unlockVault(masterPassword?: string | null): Promise<void> {
  return safeInvoke(
    "unlock_vault",
    { masterPassword: masterPassword ?? null },
    () => undefined,
  );
}

/** 列出脱敏后的保险箱条目 */
export function listVaultEntries(): Promise<VaultMaskedEntry[]> {
  return safeInvoke("list_vault_entries", undefined, () => []);
}

/** 新增或更新保险箱条目并加密落盘 */
export function upsertVaultEntry(entry: VaultPlainEntry): Promise<void> {
  return safeInvoke("upsert_vault_entry", { entry }, () => undefined);
}

/** 删除指定保险箱条目（锁定状态下会被后端拒绝） */
export function deleteVaultEntry(id: string): Promise<boolean> {
  return safeInvoke("delete_vault_entry", { id }, () => false);
}

/** 复制指定保险箱条目密文到隔离剪贴板 */
export function copyVaultSecret(id: string): Promise<void> {
  return safeInvoke("copy_vault_secret", { id }, () => undefined);
}

/** 复制保险箱条目密文并安排 30 秒后自动清空剪贴板 */
export function copyVaultSecretAndScheduleClear(id: string): Promise<void> {
  return safeInvoke(
    "copy_vault_secret_and_schedule_clear",
    { id },
    () => undefined,
  );
}

/** 启动本地工具或脚本 */
export async function launchTool(params: LaunchToolParams): Promise<void> {
  await safeInvoke(
    "launch_tool",
    {
      path: params.path,
      args: params.args ?? null,
      workingDir: params.workingDir ?? null,
      silent: params.silent ?? false,
    },
    () => undefined,
  );
  // 只通知本窗口，避免从桌面启动时误收起抽屉。
  window.dispatchEvent(new Event("deck:launch-succeeded"));
}

/** 安全使用系统默认浏览器打开外部 http/https 链接（后端强制校验协议与主机名并直走 ShellExecuteW，不经过 launch_tool） */
export async function openHttpUrl(url: string): Promise<void> {
  await safeInvoke("open_http_url", { url }, () => undefined);
}

/** 把配置备份 JSON 写入数据目录下的 backups/，返回完整路径 */
export function exportBackupJson(content: string): Promise<string> {
  return safeInvoke(
    "export_backup_json",
    { content },
    () => "",
  );
}

/** 打开数据根目录，返回实际路径 */
export function openDataDir(): Promise<string> {
  return safeInvoke("open_data_dir", {}, () => "");
}

/** 弹出 Windows 原生文件夹选择对话框（用户取消或非 Tauri 环境返回 null） */
export function pickDirectory(options?: {
  title?: string;
  initialDir?: string;
}): Promise<string | null> {
  const args: Record<string, unknown> = {};
  if (options?.title?.trim()) {
    args.title = options.title.trim();
  }
  if (options?.initialDir?.trim()) {
    args.initialDir = options.initialDir.trim();
  }
  return safeInvoke("pick_directory", args, () => null);
}

/** 打开目标文件夹或终端 */
export async function openFolderOrTerminal(
  path: string,
  openTerminal: boolean,
): Promise<void> {
  await safeInvoke(
    "open_folder_or_terminal",
    { path, openTerminal },
    () => undefined,
  );
  window.dispatchEvent(new Event("deck:launch-succeeded"));
}

/** 抓取网页标题与图标元数据 */
export function fetchUrlMetadata(url: string): Promise<UrlMetadata> {
  return safeInvoke("fetch_url_metadata", { url }, () => ({
    url,
    title: null,
    iconUrl: null,
  }));
}

/** 设置系统桌面图标显隐状态 */
export function setDesktopIconsHidden(hidden: boolean): Promise<void> {
  return safeInvoke("set_desktop_icons_hidden", { hidden }, () => undefined);
}

/** 检查并恢复异常退出遗留的桌面图标隐藏状态 */
export function restoreDesktopIconsIfDirty(): Promise<boolean> {
  return safeInvoke("restore_desktop_icons_if_dirty", undefined, () => false);
}

/** 上报桌面态画布的可点击命中矩形集合 */
export function updateDesktopHitRects(rects: HitRect[]): Promise<void> {
  return safeInvoke("update_desktop_hit_rects", { rects }, () => undefined);
}

/** 上报桌面态画布的结构化几何命中区集合（兼容降级到包围矩形列表） */
export function updateDesktopHitShapes(shapes: HitShape[]): Promise<void> {
  return safeInvoke("update_desktop_hit_shapes", { shapes }, () => undefined);
}

/** 切换桌面弹出层外部点击监听开关（存在展开的弹出菜单时启用，关闭后恢复零开销） */
export function setDesktopOutsideClickWatch(armed: boolean): Promise<void> {
  return safeInvoke("set_desktop_outside_click_watch", { armed }, () => undefined);
}

/** 切换边缘抽屉窗口显隐状态 */
export function toggleDrawer(): Promise<boolean> {
  return safeInvoke("toggle_drawer", undefined, () => false);
}

/** 隐藏并挂起边缘抽屉窗口 */
export function hideDrawer(): Promise<void> {
  return safeInvoke("hide_drawer", undefined, () => undefined);
}

/** 查询主显示器四个方向上是否存在相邻显示器 */
export function getAdjacentEdges(): Promise<DockEdge[]> {
  return safeInvoke("get_adjacent_edges", undefined, () => []);
}

/** 显示并聚焦设置与插件中心窗口 */
export function openSettingsWindow(tab?: string): Promise<void> {
  return safeInvoke("open_settings_window", tab ? { tab } : undefined, () => undefined);
}

/** 读取当前系统壁纸路径 */
export function readWallpaperInfo(): Promise<WallpaperInfo> {
  return safeInvoke("read_wallpaper_info", undefined, () => ({ path: null }));
}

/** 壁纸只接受前端压缩好的静态图片，布局里只存内容摘要。 */
export function saveOrganizerWallpaper(data: string): Promise<string> {
  return invoke<string>("save_organizer_wallpaper", { data });
}

export function loadOrganizerWallpaper(id: string): Promise<string> {
  return invoke<string>("load_organizer_wallpaper", { id });
}

/** 查询剪贴板历史记录 */
export function queryClipboardHistory(
  kindFilter = "all",
  keyword = "",
): Promise<ClipboardEntry[]> {
  return safeInvoke(
    "query_clipboard_history",
    { kindFilter, keyword },
    () => [],
  );
}

/** 切换剪贴板记录星标置顶状态 */
export function toggleClipboardPin(id: string): Promise<boolean> {
  return safeInvoke("toggle_clipboard_pin", { id }, () => false);
}

/** 写入剪贴板历史记录（受后端防监听标记保护） */
export function insertClipboardEntry(params: {
  id: string;
  kind: string;
  content: string;
  imagePath?: string | null;
  pinned?: boolean;
  fromClipboard?: boolean;
}): Promise<boolean> {
  return safeInvoke(
    "insert_clipboard_entry",
    {
      id: params.id,
      kind: params.kind,
      content: params.content,
      imagePath: params.imagePath ?? null,
      pinned: params.pinned ?? false,
      fromClipboard: params.fromClipboard ?? true,
    },
    () => false,
  );
}

/** 删除单条剪贴板历史记录（同步清理不再被引用的本地图片文件） */
export function deleteClipboardEntry(id: string): Promise<boolean> {
  return safeInvoke("delete_clipboard_entry", { id }, () => false);
}

/** 批量删除多条剪贴板历史记录（同步清理不再被引用的本地图片文件） */
export function deleteClipboardEntries(ids: string[]): Promise<number> {
  if (!ids.length) {
    return Promise.resolve(0);
  }
  return safeInvoke("delete_clipboard_entries", { ids }, () => 0);
}

/** 清空剪贴板历史记录（默认保留星标置顶条目，可按分类筛选） */
export function clearClipboardHistory(params?: {
  keepPinned?: boolean;
  kindFilter?: string;
}): Promise<number> {
  return safeInvoke(
    "clear_clipboard_history",
    {
      keepPinned: params?.keepPinned ?? true,
      kindFilter: params?.kindFilter ?? "all",
    },
    () => 0,
  );
}

/** 更新剪贴板历史文本与图片保留上限，立即裁剪超出配额的未星标记录 */
export function setClipboardLimits(params: {
  maxText?: number;
  maxImages?: number;
}): Promise<void> {
  return safeInvoke(
    "set_clipboard_limits",
    {
      maxText: params.maxText ?? null,
      maxImages: params.maxImages ?? null,
    },
    () => undefined,
  );
}

/** 按需同步一次系统剪贴板（支持文本、链接与图片）至历史库 */
export function syncSystemClipboard(): Promise<boolean> {
  return safeInvoke("sync_system_clipboard", undefined, () => false);
}

/** 将普通文本写回系统剪贴板 */
export function writeSystemClipboard(text: string): Promise<void> {
  return safeInvoke("write_system_clipboard", { text }, () => undefined);
}

/** 将托管的剪贴板历史图片写回系统剪贴板（同时写入 CF_DIB 与 PNG 格式） */
export function writeSystemClipboardImage(imagePath: string): Promise<void> {
  return safeInvoke("write_system_clipboard_image", { imagePath }, () => undefined);
}

/** 按需采样系统 CPU 与内存实时状态 */
export function getSystemStats(): Promise<SystemStats> {
  return safeInvoke("get_system_stats", undefined, () => ({
    cpuPercent: 0,
    usedMemoryMb: 0,
    totalMemoryMb: 0,
    memoryPercent: 0,
  }));
}

/** 扫描当前用户桌面与公共桌面快捷方式元数据 */
export function listDesktopShortcuts(): Promise<DesktopShortcut[]> {
  return safeInvoke("list_desktop_shortcuts", undefined, () => []);
}

/** 列出当前系统支持在桌面新建的文件夹与文件模板（含 Windows ShellNew 探测项） */
export function listDesktopNewTemplates(): Promise<DesktopNewTemplate[]> {
  return safeInvoke("list_desktop_new_templates", undefined, () => [
    ...DEFAULT_DESKTOP_NEW_TEMPLATES,
  ]);
}

/** 在用户真实桌面目录原子新建文件夹或文件（默认自动防重名，支持 ShellNew 真实模板与自定义扩展名） */
export function createDesktopItem(params: {
  templateId: string;
  name?: string;
}): Promise<CreatedDesktopItem | null> {
  const args: Record<string, unknown> = { templateId: params.templateId };
  if (params.name?.trim()) {
    args.name = params.name.trim();
  }
  return safeInvoke("create_desktop_item", args, () => null);
}

/** 在系统资源管理器中打开当前用户真实桌面目录 */
export function openUserDesktopFolder(): Promise<void> {
  return safeInvoke("open_user_desktop_folder", undefined, () => undefined);
}

/** 将外部拖入桌面卡片的文件/文件夹批量安全复制到用户真实桌面 */
export function copyItemsToDesktop(
  paths: string[],
): Promise<CopyItemsToDesktopResult | null> {
  return safeInvoke("copy_items_to_desktop", { paths }, () => null);
}

/** 发起 Windows 原生 OLE 文件/目录拖动复制，可拖放到资源管理器、微信、浏览器等外部窗口 */
export function startDesktopFileDrag(
  path: string,
): Promise<DesktopFileDragResult | null> {
  return safeInvoke("start_desktop_file_drag", { path }, () => null);
}

/** 执行快捷命令（默认在交互终端运行；silent=true 时无黑框静默执行并截取末尾 20 行） */
export function runQuickCommand(
  command: string,
  workingDir?: string | null,
  silent = false,
  shell: QuickCommandShell = "powershell",
): Promise<QuickCommandResult> {
  return safeInvoke(
    "run_quick_command",
    {
      command,
      workingDir: workingDir ?? null,
      silent,
      shell,
    },
    () => ({
      exitCode: 0,
      stdout: "",
      stderr: "",
      launchedInTerminal: !silent,
    }),
  );
}

/** 读取已加载插件的入口 HTML 内容（供沙箱 srcDoc 渲染） */
export function readPluginEntry(
  pluginId: string,
  entry: string,
): Promise<string> {
  return safeInvoke("read_plugin_entry", { pluginId, entry }, () => "");
}

/** 分类外部拖入的本地文件或目录路径 */
export function classifyDroppedPaths(
  paths: string[],
): Promise<DroppedPathItem[]> {
  return safeInvoke("classify_dropped_paths", { paths }, () =>
    paths.map((p) => {
      const name = p.split(/[\\/]/).filter(Boolean).pop() ?? p;
      const isScript = /\.(bat|cmd|ps1|sh)$/i.test(p);
      const isExe = /\.exe$/i.test(p);
      return {
        path: p,
        name,
        isDir: false,
        kind: isScript || isExe ? "tool" : "file",
        subtype: isScript ? "script" : isExe ? "exe" : null,
      };
    }),
  );
}

/** 列出全部已绑定邮箱账号（脱敏摘要，不含任何凭据） */
export function listMailAccounts(): Promise<MailAccountSummary[]> {
  return safeInvoke("list_mail_accounts", undefined, () => []);
}

/** 新增或更新邮箱账号，密码/授权码由后端写入加密保险箱 */
export function upsertMailAccount(
  input: MailAccountInput,
): Promise<MailAccountSummary> {
  return safeInvoke("upsert_mail_account", { input }, () => ({
    id: input.id ?? `mail-${Date.now()}`,
    provider: input.provider as MailProviderId,
    protocol: input.protocol ?? "imap",
    label: input.label,
    email: input.email,
    username: input.username ?? input.email,
    imapHost: input.imapHost ?? "",
    imapPort: input.imapPort ?? 993,
    tlsMode: (input.tlsMode as MailTlsMode) ?? "ssl",
    authType: (input.authType as MailAuthType) ?? "password",
    webmailUrl: input.webmailUrl ?? "",
    colorHex: input.color ?? "#2563eb",
    enabled: input.enabled ?? true,
    unreadCount: 0,
    lastSyncAt: null,
    lastError: null,
  }));
}

/** 删除邮箱账号及其本地缓存与加密凭据 */
export function deleteMailAccount(accountId: string): Promise<void> {
  return safeInvoke("delete_mail_account", { accountId }, () => undefined);
}

/** 测试邮箱账号连接；未保存的草稿可直接用表单中的授权码测试且不落盘 */
export function testMailConnection(
  accountId?: string | null,
  draft?: MailConnectionDraft | null,
): Promise<string> {
  return safeInvoke(
    "test_mail_connection",
    { accountId: accountId ?? null, draft: draft ?? null },
    () => "",
  );
}

/** 拉起系统浏览器完成 Gmail OAuth2（Loopback + PKCE）授权 */
export function startGmailOAuth(
  accountId: string,
  clientId: string,
  clientSecret?: string | null,
): Promise<GmailOAuthResult> {
  return safeInvoke(
    "start_gmail_oauth",
    { accountId, clientId, clientSecret: clientSecret ?? null },
    () => ({ email: "", authorized: false }),
  );
}

/** 同步指定账号（或全部账号）邮件并返回最新总览快照 */
export function syncMailAccounts(
  accountId?: string | null,
  limit: number = DEFAULT_MAIL_FETCH_LIMIT,
  folder?: MailFolder,
): Promise<MailOverview> {
  return safeInvoke(
    "sync_mail_accounts",
    folder
      ? { accountId: accountId ?? null, limit, folder }
      : { accountId: accountId ?? null, limit },
    () => emptyMailOverview(),
  );
}

/**
 * IPC 不可用（浏览器预览 / 命令失败）时的兜底快照
 *
 * 这里返回「未锁定」而不是锁定：真正的门禁在 Rust 侧（邮箱命令 fail-closed 拒绝），
 * 前端遮罩只是表现层；把兜底设成锁定会让预览与测试环境整卡不可用。
 */
export function emptyPrivacySnapshot(): PrivacySnapshot {
  const open = {
    enabled: true,
    unlockedUntil: 9_999_999_999,
    timeoutMinutes: 5,
    lastActivity: 0,
  };
  return {
    "core:vault": { ...open },
    "plugin:mail": { ...open },
  };
}

/** 私密门禁：读取当前锁定状态 */
export function privacyStatus(): Promise<PrivacySnapshot> {
  return safeInvoke("privacy_status", undefined, () => emptyPrivacySnapshot());
}

/** 私密门禁：记录活动并顺延授权 */
export function privacyTouch(domain: PrivacyDomain): Promise<PrivacySnapshot> {
  return safeInvoke("privacy_touch", { domain }, () => emptyPrivacySnapshot());
}

/** 私密门禁：立即锁定 */
export function privacyLock(domain: PrivacyDomain): Promise<PrivacySnapshot> {
  return safeInvoke("privacy_lock", { domain }, () => emptyPrivacySnapshot());
}

/** 私密门禁：通过 Windows Hello 解锁（失败时返回 hello_* 前缀错误） */
export function privacyUnlockWithHello(
  domain: PrivacyDomain,
): Promise<PrivacySnapshot> {
  return safeInvoke("privacy_unlock_with_hello", { domain }, () => {
    throw new Error("hello_unavailable:preview");
  });
}

/** 私密门禁：立即锁定全部领域 */
export function privacyLockAll(): Promise<PrivacySnapshot> {
  return safeInvoke("privacy_lock_all", undefined, () => emptyPrivacySnapshot());
}

/** 私密门禁：用主密码解锁（复用保险箱校验） */
export function privacyUnlockWithMasterPassword(
  domain: PrivacyDomain,
  password: string,
): Promise<PrivacySnapshot> {
  return safeInvoke("privacy_unlock_with_master_password", { domain, password }, () => {
    throw new Error("master_password_invalid:预览环境不可用");
  });
}

/** 私密门禁：保存失焦即锁与 Hello 开关 */
export function privacySetOptions(
  lockOnBlur: boolean,
  helloEnabled: boolean,
): Promise<PrivacySettings> {
  return safeInvoke("privacy_set_options", { lockOnBlur, helloEnabled }, () => ({
    autoLockMinutes: 5,
    lockOnBlur,
    helloEnabled,
  }));
}

/** 私密门禁：设置自动锁超时（分钟，0 表示不自动锁） */
export function privacySetTimeout(
  domain: PrivacyDomain,
  minutes: number,
): Promise<PrivacySnapshot> {
  return safeInvoke("privacy_set_timeout", { domain, minutes }, () =>
    emptyPrivacySnapshot(),
  );
}

/** 私密门禁：开启/关闭某个领域的隐私锁（开启会立即锁定；关闭需该领域已解锁） */
export function privacySetProtection(
  domain: PrivacyDomain,
  enabled: boolean,
): Promise<PrivacySnapshot> {
  return safeInvoke("privacy_set_protection", { domain, enabled }, () => {
    const snapshot = emptyPrivacySnapshot();
    snapshot[domain] = {
      ...(snapshot[domain] ?? {
        enabled: true,
        unlockedUntil: 9_999_999_999,
        timeoutMinutes: 5,
        lastActivity: 0,
      }),
      enabled,
      unlockedUntil: enabled ? null : 9_999_999_999,
    };
    return snapshot;
  });
}

/** 监听私密门禁状态变更 */
export function listenPrivacyUpdated(
  handler: (snapshot: PrivacySnapshot) => void,
): Promise<UnlistenFn> {
  return listenEvent("state:privacy-updated", handler);
}

/** 提醒到点事件载荷（Toast 之外的必达通道） */
export interface ReminderDuePayload {
  id?: string;
  cardId: string;
  entryId: string;
  sourceKind?: "card" | "plugin" | "external";
  sourceName?: string | null;
  openTarget?: string | null;
  title: string;
  occurrenceAt?: string;
  delivery?: "capsule" | "system";
  firedAt?: string;
}

/** 订阅提醒到点事件 */
export function listenReminderDue(
  handler: (payload: ReminderDuePayload) => void,
): Promise<UnlistenFn> {
  return listenEvent("reminder:due", handler);
}

/** 提醒动作回传给生产者的载荷 */
export interface ReminderActedPayload {
  id: string;
  producerCardId: string;
  producerEntryId: string;
  occurrenceAt: string;
  action: string;
}

/** 提醒条目视图（与 Rust 侧 ReminderView 对齐） */
export interface ReminderView {
  id: string;
  producerCardId: string;
  producerEntryId: string;
  sourceKind?: "card" | "plugin" | "external";
  sourceName?: string | null;
  openTarget?: string | null;
  title: string;
  body?: string | null;
  kind: "once" | "recurring";
  fireAt?: string | null;
  recurrence?: Record<string, unknown> | null;
  state: "active" | "paused" | "archived";
  delivery?: "auto" | "capsule" | "system" | null;
  nextFireAt: string | null;
  occurrences: Array<{
    at: string;
    state: "pending" | "fired" | "done" | "skipped" | "snoozed";
    snoozeUntil?: string | null;
  }>;
  error?: string | null;
}

/** 日历展开出来的触发点 */
export interface ExpandedOccurrence {
  reminderId: string;
  producerCardId: string;
  producerEntryId: string;
  title: string;
  at: string;
  state: "pending" | "fired" | "done" | "skipped" | "snoozed";
  recurring: boolean;
}

/** 提交或更新一条提醒（幂等键 producerCardId + entryId） */
export function reminderPut(payload: {
  producerCardId: string;
  entryId: string;
  title: string;
  body?: string;
  kind: "once" | "recurring";
  fireAt?: string;
  recurrence?: Record<string, unknown>;
  payload?: Record<string, unknown>;
  delivery?: "auto" | "capsule" | "system";
}): Promise<{ id: string; nextFireAt: string | null }> {
  return invoke("reminder_put", {
    payload: {
      producerCardId: payload.producerCardId,
      producerPluginId: null,
      sourceEntryId: payload.entryId,
      title: payload.title,
      body: payload.body ?? null,
      kind: payload.kind,
      fireAt: payload.fireAt ?? null,
      recurrence: payload.recurrence ?? null,
      payload: payload.payload ?? null,
      delivery: payload.delivery ?? null,
    },
  });
}

/** 局部修改（日历拖拽改期只改 fireAt） */
export function reminderPatch(
  id: string,
  patch: {
    title?: string;
    body?: string;
    fireAt?: string;
    recurrence?: Record<string, unknown>;
    payload?: Record<string, unknown>;
    delivery?: "auto" | "capsule" | "system";
  },
): Promise<ReminderView> {
  return invoke("reminder_patch", { id, patch });
}

/** 查询提醒（卡片面板与胶囊共用） */
export function reminderQuery(query: {
  from?: string;
  to?: string;
  producerCardId?: string;
  includeArchived?: boolean;
} = {}): Promise<ReminderView[]> {
  return invoke("reminder_query", { query });
}

/** 展开区间内的触发点（日历用） */
export function reminderExpand(from: string, to: string): Promise<ExpandedOccurrence[]> {
  return invoke("reminder_expand", { from, to });
}

/** 完成 / 跳过 / 稍后 / 暂停 / 恢复 */
export function reminderAct(args: {
  id: string;
  occurrenceAt: string;
  action: "done" | "skip" | "snooze" | "pause" | "resume";
  note?: string;
}): Promise<ReminderView> {
  return invoke("reminder_act", { act: args });
}

/** 删除单条提醒 */
export function reminderDelete(id: string): Promise<void> {
  return invoke("reminder_delete", { id });
}

/** 按来源清理：带 entryId 删单条，不带则整卡归档 */
export function reminderDeleteBySource(producerCardId: string, entryId?: string): Promise<number> {
  return invoke("reminder_delete_by_source", { producerCardId, entryId: entryId ?? null });
}

/** 订阅提醒数据变动 */
export function listenRemindersUpdated(handler: () => void): Promise<UnlistenFn> {
  return listenEvent("state:reminders-updated", () => handler());
}

/** 订阅提醒动作回传 */
export function listenReminderActed(
  handler: (payload: ReminderActedPayload) => void,
): Promise<UnlistenFn> {
  return listenEvent("reminder:acted", handler);
}

/** 显示 / 隐藏胶囊窗口（capsule 前端自己调用） */
export function capsuleShow(width?: number, height?: number): Promise<void> {
  return invoke("capsule_show", { width: width ?? null, height: height ?? null });
}

export function capsuleHide(): Promise<void> {
  return invoke("capsule_hide", {});
}

/** 从本地 SQLite 快速读取邮箱总览（未读聚合与最新邮件头） */
export function queryMailOverview(
  limitPerAccount: number = DEFAULT_MAIL_FETCH_LIMIT,
  folder?: MailFolder,
): Promise<MailOverview> {
  return safeInvoke(
    "query_mail_overview",
    folder ? { limitPerAccount, folder } : { limitPerAccount },
    () => emptyMailOverview(),
  );
}

/** 读取邮件正文详情（缓存命中直接返回，未命中按需连 IMAP / EWS 抓取） */
export function readMailDetail(
  accountId: string,
  uid: number,
  folder?: MailFolder,
): Promise<MailMessageDetail> {
  return safeInvoke(
    "read_mail_detail",
    folder ? { accountId, uid, folder } : { accountId, uid },
    () => ({
      accountId,
      uid,
      subject: "",
      sender: "",
      recipients: "",
      dateDisplay: "",
      seen: false,
      bodyText: null,
      bodyHtml: null,
      attachments: [],
    }),
  );
}

/** 按需从 IMAP / Exchange 拉取单封邮件的独立附件完整载荷 */
export function fetchMailAttachments(
  accountId: string,
  uid: number,
  folder?: MailFolder,
): Promise<MailAttachmentData[]> {
  return safeInvoke(
    "fetch_mail_attachments",
    folder ? { accountId, uid, folder } : { accountId, uid },
    () => [],
  );
}

/** 直接从后端拉取单个邮件附件并落盘到目标目录（原子防重名，返回最终保存路径） */
export function downloadMailAttachment(params: {
  accountId: string;
  uid: number;
  folder?: MailFolder;
  attachmentId?: string;
  attachmentName: string;
  attachmentSize?: number;
  targetDir: string;
}): Promise<MailAttachmentDownloadResult | null> {
  const args: Record<string, unknown> = {
    accountId: params.accountId,
    uid: params.uid,
    attachmentName: params.attachmentName,
    targetDir: params.targetDir,
  };
  if (params.folder) {
    args.folder = params.folder;
  }
  if (params.attachmentId) {
    args.attachmentId = params.attachmentId;
  }
  if (typeof params.attachmentSize === "number") {
    args.attachmentSize = params.attachmentSize;
  }
  return safeInvoke("download_mail_attachment", args, () => null);
}

/** 标已读 / 标未读（双向同步 IMAP \Seen / EWS 与本地缓存） */
export function setMailSeen(
  accountId: string,
  uid: number,
  seen: boolean,
  folder?: MailFolder,
): Promise<void> {
  return safeInvoke(
    "set_mail_seen",
    folder ? { accountId, uid, seen, folder } : { accountId, uid, seen },
    () => undefined,
  );
}

/** 使用系统默认浏览器打开外部 http/https 链接 */
export function openExternalUrl(url: string): Promise<void> {
  return safeInvoke("open_external_url", { url }, () => undefined);
}

/** 监听邮箱同步与已读状态变更事件 */
export function listenMailUpdated(handler: () => void): Promise<UnlistenFn> {
  return listenEvent("state:mail-updated", () => handler());
}

/** 监听卡片列表更新事件 */
export function listenCardsUpdated(
  handler: (cards: CardInstance[]) => void,
): Promise<UnlistenFn> {
  return listenEvent("state:cards-updated", handler);
}

/** 监听单卡增量同步事件 */
export function listenCardPatched(
  handler: (payload: CardPatchedPayload) => void,
): Promise<UnlistenFn> {
  return listenEvent("state:card-patched", handler);
}

/** 监听全局设置更新事件 */
export function listenSettingsUpdated(
  handler: (settings: DockSettings) => void,
): Promise<UnlistenFn> {
  return listenEvent("state:settings-updated", handler);
}

/** 监听双模切换事件 */
export function listenDockModeChanged(
  handler: (mode: DockMode) => void,
): Promise<UnlistenFn> {
  return listenEvent("dock:mode-changed", handler);
}

/** 监听插件列表更新事件（对应后端 state:plugins-updated） */
export function listenPluginsUpdated(
  handler: (plugins: LoadedPlugin[]) => void,
): Promise<UnlistenFn> {
  return listenEvent("state:plugins-updated", handler);
}

/** 监听插件重载事件（兼容旧命名，订阅 state:plugins-updated） */
export function listenPluginsReloaded(
  handler: (plugins: LoadedPlugin[]) => void,
): Promise<UnlistenFn> {
  return listenEvent("state:plugins-updated", handler);
}

/** 监听新建卡片热键事件 */
export function listenHotkeyNewCard(handler: () => void): Promise<UnlistenFn> {
  return listenEvent("hotkey:new-card", () => handler());
}

/** 监听快速随笔热键事件 */
export function listenHotkeyQuickNote(
  handler: () => void,
): Promise<UnlistenFn> {
  return listenEvent("hotkey:quick-note", () => handler());
}

/** 监听全局搜索热键事件 */
export function listenHotkeyGlobalSearch(
  handler: () => void,
): Promise<UnlistenFn> {
  return listenEvent("hotkey:global-search", () => handler());
}

/** 监听抽屉唤醒显示事件（用于 TrySuspend 恢复后强制拉取最新工作区状态） */
export function listenDrawerShown(handler: (centered: boolean) => void): Promise<UnlistenFn> {
  return listenEvent("drawer:shown", handler);
}

/** 首次创建 WebView 时，显示事件可能早于前端监听。 */
export function isDrawerCentered(): Promise<boolean> {
  return safeInvoke("drawer_centered", undefined, () => false);
}

/** 监听桌面布局历史记录更新事件 */
export function listenLayoutHistoryUpdated(
  handler: (history: LayoutHistoryEntry[]) => void,
): Promise<UnlistenFn> {
  return listenEvent("state:layout-history-updated", handler);
}

/** 监听设置窗口跳转页签事件 */
export function listenSettingsNavigateTab(
  handler: (tab: string) => void,
): Promise<UnlistenFn> {
  return listenEvent("settings:navigate-tab", handler);
}

/* ==================== 发件 / 地址簿（第 2 期） ==================== */

/** 发件、地址簿与图文签名通道设置 */
export interface MailChannelSettings {
  accountId: string;
  smtpHost: string;
  smtpPort: number;
  smtpTlsMode: MailTlsMode;
  smtpAuth: "plain" | "ntlm";
  smtpLogin: string;
  ldapHost: string;
  ldapPort: number;
  ldapBaseDn: string;
  ldapBindName: string;
  ldapLastSyncAt: number | null;
  ldapLastError: string | null;
  signatureEnabled: boolean;
  signatureHtml: string;
  signatureOnReply: boolean;
}

/** 待发送附件（前端以 base64 上行） */
export interface SendAttachmentInput {
  name: string;
  mime: string;
  dataBase64: string;
}

/** 正文内嵌图片输入（`cid:` 引用） */
export interface SendInlineImageInput {
  contentId: string;
  mime: string;
  dataBase64: string;
}

/** 发件请求 */
export interface SendMailRequest {
  accountId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  bodyHtml?: string;
  bodyText?: string;
  attachments?: SendAttachmentInput[];
  /** 正文内嵌图片（粘贴/插入到正文） */
  inlineImages?: SendInlineImageInput[];
  /** 重试时复用同一 Message-ID，避免重复投递 */
  messageId?: string | null;
  draftId?: string | null;
}

/** 发件结果 */
export interface SendMailOutcome {
  messageId: string;
  accepted: string[];
  rejected: Array<[string, string]>;
  savedToSent: boolean;
  sentFolder: string | null;
  warning: string | null;
}

/** 发件/地址簿命令错误 */
export interface MailCommandError {
  kind:
    | "locked"
    | "config"
    | "auth"
    | "network"
    | "tls"
    | "protocol"
    | "recipientRejected"
    | "tooLarge"
    | "serverTemp"
    | "serverPermanent";
  message: string;
  retryable: boolean;
  serverReply: string | null;
}

/** 发件通道诊断结果 */
export interface SmtpProbeReport {
  tls: string;
  greeting: string;
  capabilities: string[];
  authMechanism: string;
}

/** 通讯录条目 */
export interface MailContact {
  id: string;
  accountId: string;
  email: string;
  displayName: string;
  department: string;
  title: string;
  phone: string;
  mobile: string;
  office: string;
  source: "ldap" | "history" | "manual" | "ews" | "ews_gal";
}

/** 通讯录同步结果 */
export interface ContactSyncSummary {
  total: number;
  fetched: number;
  incremental: boolean;
  lastSyncAt: number | null;
}

/** 本地草稿 */
export interface MailDraft {
  id: string;
  accountId: string;
  toAddrs: string[];
  ccAddrs: string[];
  bccAddrs: string[];
  subject: string;
  bodyHtml: string;
  bodyText: string;
  createdAt: number;
  updatedAt: number;
}

/** 草稿写入参数 */
export interface MailDraftInput {
  id?: string | null;
  accountId: string;
  toAddrs: string[];
  ccAddrs: string[];
  bccAddrs: string[];
  subject: string;
  bodyHtml: string;
  bodyText: string;
}

/** 读取账号的发件 / 地址簿设置 */
export function getMailChannelSettings(
  accountId: string,
): Promise<MailChannelSettings> {
  return safeInvoke("get_mail_channel_settings", { accountId }, () => ({
    accountId,
    smtpHost: "",
    smtpPort: 0,
    smtpTlsMode: "starttls",
    smtpAuth: "plain",
    smtpLogin: "",
    ldapHost: "",
    ldapPort: 389,
    ldapBaseDn: "",
    ldapBindName: "",
    ldapLastSyncAt: null,
    ldapLastError: null,
    signatureEnabled: false,
    signatureHtml: "",
    signatureOnReply: true,
  }));
}

/** 保存账号的发件 / 地址簿设置 */
export function saveMailChannelSettings(
  settings: MailChannelSettings,
): Promise<MailChannelSettings> {
  return safeInvoke("save_mail_channel_settings", { settings }, () => settings);
}

/** 诊断发件通道（只做连接与认证，不投递） */
export function testSmtpChannel(accountId: string): Promise<SmtpProbeReport> {
  return safeInvoke(
    "test_smtp_channel",
    { accountId },
    () => ({ tls: "tls", greeting: "", capabilities: [], authMechanism: "" }),
  ) as Promise<SmtpProbeReport>;
}

/** 发送邮件 */
export function sendMail(request: SendMailRequest): Promise<SendMailOutcome> {
  return safeInvoke(
    "send_mail",
    { request },
    () =>
      ({
        messageId: "",
        accepted: [],
        rejected: [],
        savedToSent: false,
        sentFolder: null,
        warning: null,
      }) as SendMailOutcome,
  ) as Promise<SendMailOutcome>;
}

/** 列出草稿 */
export function listMailDrafts(accountId?: string | null): Promise<MailDraft[]> {
  return safeInvoke("list_mail_drafts", { accountId: accountId ?? null }, () => []);
}

/** 保存草稿 */
export function saveMailDraft(draft: MailDraftInput): Promise<MailDraft> {
  return safeInvoke("save_mail_draft", { draft }, () => ({
    id: draft.id ?? "",
    accountId: draft.accountId,
    toAddrs: draft.toAddrs,
    ccAddrs: draft.ccAddrs,
    bccAddrs: draft.bccAddrs,
    subject: draft.subject,
    bodyHtml: draft.bodyHtml,
    bodyText: draft.bodyText,
    createdAt: 0,
    updatedAt: 0,
  }));
}

/** 删除草稿 */
export function deleteMailDraft(id: string): Promise<boolean> {
  return safeInvoke("delete_mail_draft", { id }, () => false);
}

/** 诊断 LDAP 通讯录通道 */
export function testLdapConnection(accountId: string): Promise<string> {
  return safeInvoke("test_ldap_connection", { accountId }, () => "");
}

/** 同步通讯录（首次全量、之后增量） */
export function syncContacts(accountId: string): Promise<ContactSyncSummary> {
  return safeInvoke("sync_contacts", { accountId }, () => ({
    total: 0,
    fetched: 0,
    incremental: false,
    lastSyncAt: null,
  })) as Promise<ContactSyncSummary>;
}

/** 读取通讯录（前端做拼音检索） */
export function queryContacts(accountId: string): Promise<MailContact[]> {
  return safeInvoke("query_contacts", { accountId }, () => []);
}

/** 按关键词实时查询 Exchange GAL 全局地址簿并缓存进本地通讯录 */
export function resolveExchangeContacts(
  accountId: string,
  query: string,
): Promise<MailContact[]> {
  return safeInvoke("resolve_exchange_contacts", { accountId, query }, () => []);
}

/** 监听通讯录同步事件 */
export function listenContactsUpdated(handler: () => void): Promise<UnlistenFn> {
  return listenEvent("state:contacts-updated", () => handler());
}

/** Windows 原生 Shell 右键菜单执行结果 */
export interface NativeContextMenuResult {
  invoked: boolean;
}

/** 本地文件/目录重命名结果 */
export interface RenameLocalPathResult {
  oldPath: string;
  newPath: string;
  newName: string;
}

/** 主题化极速右键菜单支持的系统原生动作 */
export type ContextMenuAction =
  | "open"
  | "openWith"
  | "runAsAdmin"
  | "openTerminal"
  | "revealInExplorer"
  | "cut"
  | "copy"
  | "copyPath"
  | "copyName"
  | "duplicate"
  | "compressZip"
  | "delete"
  | "properties";

/** 在当前光标位置弹出指定本地文件或目录的 Windows 原生右键菜单 */
export function showNativeContextMenu(
  path: string,
  extended = false,
): Promise<NativeContextMenuResult> {
  return safeInvoke(
    "show_native_context_menu",
    { path, extended },
    () => ({ invoked: false }),
  );
}

/** 执行主题化右键菜单选中的原生系统级文件/目录动作 */
export function executeContextMenuAction(
  path: string,
  action: ContextMenuAction,
): Promise<NativeContextMenuResult> {
  return safeInvoke(
    "execute_context_menu_action",
    { path, action },
    () => ({ invoked: false }),
  );
}

/** 安全重命名本地文件或目录 */
export function renameLocalPath(
  path: string,
  newName: string,
): Promise<RenameLocalPathResult> {
  return safeInvoke(
    "rename_local_path",
    { path, newName },
    () => {
      const trimmed = path.replace(/[\\/]+$/, "");
      const sepIdx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
      const sep = sepIdx >= 0 ? trimmed[sepIdx] : "\\";
      const parentDir = sepIdx >= 0 ? trimmed.slice(0, sepIdx) : "";
      const newPath = parentDir ? `${parentDir}${sep}${newName}` : newName;
      return { oldPath: path, newPath, newName };
    },
  );
}
/** 从胶囊打开来源卡片 */
export function revealCard(cardId: string): Promise<void> {
  return invoke("reveal_card", { cardId });
}

/** 订阅「打开来源卡片」事件（桌面窗消费） */
export function listenCardReveal(
  handler: (payload: { cardId: string }) => void,
): Promise<UnlistenFn> {
  return listenEvent("card:reveal", handler);
}
/** 设置页「发送测试提醒」：后端写入一条 15 秒后的提醒 */
export function reminderCreateTest(): Promise<string> {
  return invoke("reminder_create_test", {});
}


// ---------------------------------------------------------------------------
// 插件市场（索引 / 安装 / 卸载 / 更新检查）
// 设计见 docs/superpowers/specs/2026-12-10-plugin-market-design.md §12
// ---------------------------------------------------------------------------

/** 市场里的可安装版本 */
export interface MarketVersion {
  version: string;
  publishedAt?: string | null;
  integrity: string;
  tarball: string;
  deprecated?: boolean;
  permissions?: string[];
}

/** 市场里的插件条目 */
export interface MarketPlugin {
  name: string;
  pluginId?: string | null;
  title?: { zh?: string | null; en?: string | null };
  description?: { zh?: string | null; en?: string | null };
  author?: string | null;
  /** 能力由宿主推导：theme / card。未知值必须忽略 */
  capabilities?: string[];
  tags?: string[];
  /** 落位集合：right / left / auto（本版只实现 right） */
  placements?: string[];
  /** 包内相对路径，通常是 icon.png */
  icon?: string | null;
  /** 包内截图相对路径（作者提供，宿主最多展示前 3 张） */
  screenshots?: string[];
  hostRequires?: string | null;
  defaultVersion?: string | null;
  versions?: MarketVersion[];
  yanked?: boolean;
  yankedReason?: string | null;
  /** 索引摘要：是否至少包含一张声明了有效 busContract 的卡片 */
  hasBusContract?: boolean;
}

/** 市场标签词表项 */
export interface MarketTag {
  id: string;
  title?: { zh?: string | null; en?: string | null };
}

export interface MarketIndex {
  format: number;
  generatedAt?: string | null;
  tags?: MarketTag[];
  plugins: MarketPlugin[];
}

/** 索引载荷：source 区分网络与缓存，stale 表示"网络失败退回旧缓存" */
export interface MarketIndexPayload {
  schemaVersion: number;
  format: number;
  source: "network" | "cache";
  fetchedAt?: string | null;
  stale: boolean;
  index: MarketIndex;
}

/** 结构化市场错误（后端 MarketError 的镜像） */
export interface MarketErrorPayload {
  code: string;
  message: string;
  detail?: string | null;
  retryable: boolean;
}

export interface InstallOutcome {
  pluginId: string;
  version: string;
  path: string;
}

export interface PluginUpdateInfo {
  name: string;
  pluginId: string;
  current: string;
  latest: string;
}

/** 把后端抛出的结构化错误归一成可展示文本 */
export function describeMarketError(error: unknown): {
  code?: string;
  message: string;
  detail?: string;
  retryable: boolean;
} {
  if (error && typeof error === "object") {
    const payload = error as Partial<MarketErrorPayload>;
    if (typeof payload.message === "string") {
      return {
        code: typeof payload.code === "string" ? payload.code : undefined,
        message: payload.message,
        detail:
          typeof payload.detail === "string" && payload.detail
            ? payload.detail
            : undefined,
        retryable: payload.retryable === true,
      };
    }
  }
  if (error instanceof Error) {
    return { message: error.message, retryable: true };
  }
  return { message: String(error), retryable: true };
}

/** 拉取插件包内的 DETAIL.md（走后端 CDN 回退链） */
export async function pluginMarketDetail(
  name: string,
  version: string,
): Promise<string> {
  return safeInvoke("plugin_market_detail", { name, version }, () => "");
}
/** 当前应用版本（用于插件兼容性判断） */
export function appVersion(): Promise<string> {
  return safeInvoke("app_version", undefined, () => "0.0.0");
}
/** 拉取市场索引；force=true 跳过 24h 缓存 */
export function pluginMarketIndex(force = false): Promise<MarketIndexPayload> {
  return safeInvoke("plugin_market_index", { force }, () => ({
    schemaVersion: 1,
    format: 1,
    source: "cache" as const,
    fetchedAt: null,
    stale: false,
    index: { format: 1, generatedAt: null, tags: [], plugins: [] },
  }));
}

export function installPlugin(
  name: string,
  version?: string,
  acceptPermissions = false,
): Promise<InstallOutcome> {
  return safeInvoke(
    "install_plugin",
    { name, version, acceptPermissions },
    () => ({
    pluginId: "",
    version: "",
    path: "",
  }));
}

export function cancelPluginInstall(name: string): Promise<boolean> {
  return safeInvoke("cancel_plugin_install", { name }, () => false);
}

/** 卸载结果：removed=真的删了；bundled=在程序安装目录（随应用分发，含旧版残留）；core=内置核心 */
export interface UninstallOutcome {
  removed: boolean;
  kind: "removed" | "bundled" | "core";
  pluginId: string;
  /** bundled 时是实际目录，便于提示用户手动清理 */
  path?: string | null;
}

export function uninstallPlugin(pluginId: string): Promise<UninstallOutcome> {
  return safeInvoke<UninstallOutcome>("uninstall_plugin", { pluginId }, () => ({
    removed: false,
    kind: "core",
    pluginId,
    path: null,
  }));
}

/** 旧插件目录迁移结果：moved=搬成功，skipped=目标已存在或失败 */
export interface PluginMigrationReport {
  moved: string[];
  skipped: string[];
  /** 顺带清掉的旧内置插件残留（移到 plugin-backups，可手工恢复） */
  pruned: string[];
  targetDir: string;
}

/**
 * 把旧数据目录（%APPDATA%\deck-pane\plugins）里的插件搬到程序目录的 plugins。
 * 幂等：目标已存在则跳过。
 */
export function migrateLegacyPlugins(): Promise<PluginMigrationReport> {
  return safeInvoke<PluginMigrationReport>("migrate_legacy_plugins", undefined, () => ({
    moved: [],
    skipped: [],
    pruned: [],
    targetDir: "",
  }));
}
export function checkPluginUpdates(): Promise<PluginUpdateInfo[]> {
  return safeInvoke("check_plugin_updates", undefined, () => []);
}

export function listenPluginInstallProgress(
  handler: (payload: IpcEventMap["plugin:install-progress"]) => void,
): Promise<UnlistenFn> {
  return listenEvent("plugin:install-progress", handler);
}

export function listenPluginsChanged(
  handler: (payload: IpcEventMap["plugin:plugins-changed"]) => void,
): Promise<UnlistenFn> {
  return listenEvent("plugin:plugins-changed", handler);
}

const DEFAULT_APP_RELEASES_URL =
  "https://github.com/lylyuanliang/deck-pane/releases/latest";

function fallbackAppUpdateSnapshot(): AppUpdateSnapshot {
  return {
    currentVersion: "0.0.0",
    installMode: "portable",
    status: "idle",
    latestVersion: null,
    notes: null,
    pubDate: null,
    releaseUrl: DEFAULT_APP_RELEASES_URL,
    checkedAt: null,
    error: null,
  };
}

/** 读取当前应用更新状态快照（读取内存态或 24 小时磁盘缓存，不发网络请求） */
export function getAppUpdateSnapshot(): Promise<AppUpdateSnapshot> {
  return safeInvoke(
    "get_app_update_snapshot",
    undefined,
    fallbackAppUpdateSnapshot,
  );
}

/** 主动检查应用更新（force=true 时绕过 24 小时冷却直接请求 GitHub Releases） */
export function checkAppUpdate(force = true): Promise<AppUpdateSnapshot> {
  return safeInvoke("check_app_update", { force }, () => ({
    ...fallbackAppUpdateSnapshot(),
    status: "up_to_date",
  }));
}

/** 下载、验证签名并安装应用更新（仅 NSIS 安装版可用，完成后将退出当前进程） */
export function downloadAndInstallAppUpdate(): Promise<void> {
  return safeInvoke("download_and_install_app_update", undefined, () => undefined);
}

export function listenAppUpdateState(
  handler: (payload: IpcEventMap["app:update-state"]) => void,
): Promise<UnlistenFn> {
  return listenEvent("app:update-state", handler);
}

export function listenAppUpdateProgress(
  handler: (payload: IpcEventMap["app:update-progress"]) => void,
): Promise<UnlistenFn> {
  return listenEvent("app:update-progress", handler);
}

/** 查询通用事件收件箱历史消息（供原生卡片/沙箱插件消费或休眠补拉） */
export function busQueryEvents(query: {
  topicPrefix?: string;
  afterSeq?: number;
  limit?: number;
} = {}): Promise<BusEventRecord[]> {
  return safeInvoke("bus_query_events", { query }, () => []);
}

/** 实时订阅通用总线事件 */
export function listenBusEvent(
  handler: (event: BusEventRecord) => void,
): Promise<UnlistenFn> {
  return listenEvent("bus:event", handler);
}

/** 实时订阅宿主派发给前端卡片的 command / query 调用 */
export function listenBusCall(
  handler: (call: BusIncomingCall) => void,
): Promise<UnlistenFn> {
  return listenEvent("bus:call", handler);
}

/** 一级能力发现：获取声明了总线契约的卡片摘要列表 */
export function busListCapabilities(
  includeOffline = true,
): Promise<CardCapabilitySummary[]> {
  return safeInvoke("bus_list_capabilities", { includeOffline }, () => []);
}

/** 二级能力发现：获取指定卡片类型的完整总线契约与 JSON Schema */
export function busDescribeCard(typeId: string): Promise<CardCapabilityDetail> {
  return invoke("bus_describe_card", { typeId });
}

/** 统一 command / query 调用入口 */
export function busCall<T = unknown>(request: BusCallRequest): Promise<BusCallResult<T>> {
  return safeInvoke(
    "bus_call",
    { request },
    (): BusCallResult<T> => ({
      id: request.id ?? "preview",
      traceId: request.traceId ?? "preview",
      ok: false,
      error: {
        code: "card_offline",
        message: "当前处于纯浏览器预览环境，后端消息总线不可用",
      },
    }),
  );
}

/** 内部卡片/AI 发布 emit 事件到统一总线 */
export function busPublish(event: {
  topic: string;
  idempotencyKey?: string;
  source?: BusSource;
  payload?: unknown;
  openTarget?: string;
}): Promise<{ ok: boolean; seq: number; eventId: string }> {
  return safeInvoke(
    "bus_publish",
    { event: { ...event, payload: event.payload ?? {} } },
    () => ({ ok: true, seq: 0, eventId: "preview" }),
  );
}

/** 前端卡片执行完 bus:call 后回传结果 */
export function busReply(reply: {
  id: string;
  ok: boolean;
  data?: unknown;
  error?: { code: string; message: string; details?: unknown };
}): Promise<boolean> {
  return safeInvoke("bus_reply", { reply }, () => false);
}

/** 前端卡片挂载或标题变更时登记在线实例 */
export function busRegisterInstance(instance: OnlineCardInstance): Promise<void> {
  return safeInvoke("bus_register_instance", { instance }, () => undefined);
}

/** 前端卡片卸载或挂起时注销在线实例 */
export function busUnregisterInstance(cardId: string, windowLabel: string): Promise<void> {
  return safeInvoke("bus_unregister_instance", { cardId, windowLabel }, () => undefined);
}

/** 读取最近调用追踪记录 */
export function busListTrace(limit = 50): Promise<BusTraceEntry[]> {
  return safeInvoke("bus_list_trace", { limit }, () => []);
}

/** 读取外部接入网关脱敏状态（不含 Bearer Token 明文） */
export function getIngressStatus(): Promise<IngressStatus> {
  return safeInvoke(
    "get_ingress_status",
    undefined,
    (): IngressStatus => ({
      enabled: false,
      running: false,
      port: null,
      endpoint: null,
      discoveryPath: "",
      tokenPath: "",
      tokenConfigured: false,
    }),
  );
}

/** 轮换本地接入网关令牌并热重载运行中的监听端口 */
export function rotateIngressToken(): Promise<IngressStatus> {
  return safeInvoke(
    "rotate_ingress_token",
    undefined,
    (): IngressStatus => ({
      enabled: false,
      running: false,
      port: null,
      endpoint: null,
      discoveryPath: "",
      tokenPath: "",
      tokenConfigured: false,
    }),
  );
}

/** 将本地 Bearer 令牌安全写入系统剪贴板 */
export function copyIngressToken(): Promise<void> {
  return safeInvoke("copy_ingress_token", undefined, () => undefined);
}

/** 安全打开外部通知或提醒附带的目标地址/路径 */
export function openReminderTarget(target: string): Promise<void> {
  return safeInvoke("open_reminder_target", { target }, () => undefined);
}

/** 订阅后端桌面目录实时自发现变更事件（低占用事件驱动，含外部重命名映射） */
export function listenDesktopShortcutsChanged(
  handler: (payload: IpcEventMap["desktop:shortcuts-changed"]) => void,
): Promise<UnlistenFn> {
  return listenEvent("desktop:shortcuts-changed", handler);
}
