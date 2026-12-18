// 邮箱卡片（第 2 期）：多账号 IMAP 收件、SMTP 发件、本地草稿与通讯录补全
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Forward,
  Inbox,
  Loader2,
  Mail,
  MailOpen,
  Paperclip,
  PenLine,
  RefreshCw,
  Reply,
  ReplyAll,
  Search,
  Send,
  Settings,
  Trash2,
  Users,
} from "lucide-react";
import {
  deleteMailAccount,
  deleteMailDraft,
  downloadMailAttachment,
  emptyMailOverview,
  executeContextMenuAction,
  fetchMailAttachments,
  listenContactsUpdated,
  listenDrawerShown,
  listenMailUpdated,
  listMailDrafts,
  normalizeMailFetchLimit,
  openExternalUrl,
  openFolderOrTerminal,
  pickDirectory,
  queryContacts,
  queryMailOverview,
  readMailDetail,
  setMailSeen,
  startGmailOAuth,
  syncMailAccounts,
  testMailConnection,
  upsertMailAccount,
} from "../shared/ipc";
import type {
  MailAccountInput,
  MailAccountProtocol,
  MailAccountSummary,
  MailAttachmentDownloadResult,
  MailAttachmentMeta,
  MailAuthType,
  MailConnectionDraft,
  MailDraft,
  MailFolder,
  MailMessageDetail,
  MailMessageHeader,
  MailOverview,
  MailProviderId,
  MailTlsMode,
  SendMailOutcome,
} from "../shared/ipc";
import type { CardInstance, DesktopRect } from "../shared/types";
import { indexContacts, searchContacts } from "../shared/mailContacts";
import type { IndexedContact } from "../shared/mailContacts";
import { METRO_TONE_RGB } from "../shared/metroTileStyle";
import { clampFontScale, resolveCardPresentation, resolveFontFamilyStack, splitColorToken } from "../shared/themeEngine";
import { CardShell } from "./CardShell";
import { CompactMailPill } from "./CompactMailPill";
import { ModalPortal } from "./ModalPortal";
import { useCardPreview } from "../shared/cardPreview";
import { useThemeAppearance, useThemeFontSettings } from "../shared/useThemeFontScale";
import { AccountProtocolBadge } from "./mail/AccountProtocolBadge";
import { ContactAvatar } from "./mail/Avatar";
import { ComposeModal } from "./mail/ComposeModal";
import type { ComposeAttachment } from "./mail/ComposeModal";
import { ContactsPanel } from "./mail/ContactsPanel";
import { SignaturePanel } from "./mail/SignaturePanel";
import {
  buildForwardDraft,
  buildReplyDraft,
  extractEmailAddresses,
} from "../shared/mailHtml";

/** 将邮箱账户色（Hex/RGB）安全转为 `--tile-rgb` 所需的空格 RGB 三元组 */
function resolveMailRowRgb(colorHex?: string): string {
  const raw = colorHex?.trim();
  if (!raw || !/^(#[0-9a-f]{3,8}|rgba?\(.+\))$/i.test(raw)) {
    return METRO_TONE_RGB.app;
  }
  return splitColorToken(raw).rgb;
}

/* ========================= 常量与预设 ========================= */

/** 「全部账号」展示模式 */
type MailAccountsLayout = "grouped" | "mixed";

/** 卡片配置弹窗页签 */
type MailSettingsTab = "accounts" | "card" | "contacts" | "signature";

/** 账户新增/编辑独立弹窗状态（关闭或切换设置后强制复位为 null） */
type MailAccountFormMode = null | "create" | "edit";

/** 单封转发附件总额度（与后端 mime::MAX_ATTACHMENT_BYTES 保持一致） */
const MAX_FORWARD_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function formatAttachmentSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

/** 邮箱业务一级导航（方案 A：与卡片标题栏彻底分离） */
type MailNavSection = "inbox" | "sent" | "drafts" | "contacts";

/** 自动同步频率默认值（分钟，0 表示仅手动） */
const DEFAULT_AUTO_SYNC_MINUTES = 5;

/** 自动同步频率可选档位 */
const AUTO_SYNC_OPTIONS: readonly number[] = [0, 5, 15, 30];

/** 每账号拉取条数可选档位 */
const FETCH_LIMIT_OPTIONS: readonly number[] = [10, 15, 20, 25, 30, 40, 50];

/** 邮箱服务商固定顺序 */
const PROVIDER_IDS: readonly MailProviderId[] = ["qq", "163", "enterprise", "gmail"];

/** 服务商预设：切换服务商时自动回填 IMAP / SMTP 与 Webmail 参数 */
const PROVIDER_PRESETS: Record<
  MailProviderId,
  {
    label: string;
    host: string;
    port: number;
    tlsMode: MailTlsMode;
    smtpHost: string;
    smtpPort: number;
    webmailUrl: string;
    color: string;
  }
> = {
  qq: {
    label: "QQ 邮箱",
    host: "imap.qq.com",
    port: 993,
    tlsMode: "ssl",
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    webmailUrl: "https://mail.qq.com",
    color: "#12b7f5",
  },
  "163": {
    label: "163 邮箱",
    host: "imap.163.com",
    port: 993,
    tlsMode: "ssl",
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    webmailUrl: "https://mail.163.com",
    color: "#e60012",
  },
  enterprise: {
    label: "企业邮箱",
    host: "",
    port: 993,
    tlsMode: "ssl",
    smtpHost: "",
    smtpPort: 587,
    webmailUrl: "",
    color: "#2563eb",
  },
  gmail: {
    label: "Gmail",
    host: "imap.gmail.com",
    port: 993,
    tlsMode: "ssl",
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    webmailUrl: "https://mail.google.com",
    color: "#ea4335",
  },
};

/** 卡片配置（持久化在 card.pluginConfig） */
interface MailCardConfig {
  fetchLimit: number;
  allAccountsLayout: MailAccountsLayout;
  autoSyncMinutes: number;
  /** 邮箱附件默认下载目录（默认为空字符串，初次下载时弹框让用户选择） */
  attachmentDownloadDir: string;
}

/** 账户表单单据（secret 与 OAuth Client Secret 只做单向提交，绝不回显） */
interface MailFormDraft {
  editingId: string | null;
  provider: MailProviderId;
  protocol: MailAccountProtocol;
  label: string;
  email: string;
  username: string;
  imapHost: string;
  imapPort: number;
  tlsMode: MailTlsMode;
  authType: MailAuthType;
  webmailUrl: string;
  color: string;
  enabled: boolean;
  secret: string;
  oauthClientId: string;
  oauthClientSecret: string;
}

/** 邮件详情弹窗状态 */
interface MailDetailState {
  accountId: string;
  folder: MailFolder;
  uid: number;
  header: MailMessageHeader;
  loading: boolean;
  error: string | null;
  detail: MailMessageDetail | null;
  seen: boolean;
}

/** 输入框与按钮的统一样式（沿用既有主题变量，不引入毛玻璃重特效） */
const INPUT_CLASS =
  "w-full rounded-lg px-2 py-1 text-xs border td-border-soft td-input-surface text-[var(--td-text-primary)] outline-none";
const HEADER_BUTTON_CLASS =
  "h-6 min-w-6 px-1.5 rounded-lg flex items-center justify-center text-[0.625rem] td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)] disabled:opacity-60";
const SMALL_BUTTON_CLASS =
  "px-2 py-1 rounded-md td-surface-hover text-[0.625rem] font-medium text-[var(--td-text-primary)] hover:td-surface-hover disabled:opacity-60";
const PRIMARY_BUTTON_CLASS =
  "px-2 py-1 rounded-md bg-[var(--td-accent)] text-white text-[0.625rem] font-medium hover:brightness-110 disabled:opacity-60";

/* ========================= 纯函数工具 ========================= */

/** 危险标签：整段连同内部内容一起移除，杜绝脚本、样式与表单劫持 */
const FORBIDDEN_HTML_TAGS: readonly string[] = [
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "link",
  "meta",
  "form",
  "base",
];

/** 需要校验协议白名单的链接类属性 */
const URL_ATTRIBUTES: readonly string[] = [
  "href",
  "src",
  "action",
  "background",
  "xlink:href",
  "poster",
  "formaction",
];

/** 判断链接是否命中脚本协议或 data:text/html 伪装（含实体解码后的空白字符绕过） */
function isDangerousUrl(value: string): boolean {
  const compact = value
    .replace(/[\u0000-\u0020\u00a0]+/g, "")
    .toLowerCase();
  if (!compact) {
    return false;
  }
  return (
    compact.startsWith("javascript:") ||
    compact.startsWith("vbscript:") ||
    compact.startsWith("data:text/html") ||
    compact.includes("javascript:") ||
    compact.includes("vbscript:")
  );
}

/**
 * 无 DOMParser 环境下的降级清洗：正则移除危险标签、事件属性与脚本协议
 */
function sanitizeMailHtmlWithoutDom(source: string): string {
  let output = source;

  // 1. 成对危险标签连同内容整段移除
  output = output.replace(
    /<(script|style|iframe|object|embed|link|meta|form|base)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
    "",
  );
  // 2. 自闭合或未闭合的危险标签
  output = output.replace(
    /<\/?(script|style|iframe|object|embed|link|meta|base)\b[^>]*\/?>/gi,
    "",
  );
  output = output.replace(/<\/?form\b[^>]*>/gi, "");
  // 3. on* 事件属性与 srcdoc
  output = output.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  output = output.replace(/\ssrcdoc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // 4. 脚本协议链接（含实体编码后的冒号与空白绕过）
  output = output.replace(
    /\s(href|src|action|background|xlink:href|poster|formaction)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi,
    (match: string, _attr: string, raw: string) => {
      const value = raw.replace(/^["']|["']$/g, "");
      return isDangerousUrl(value) ? "" : match;
    },
  );
  return output;
}

/**
 * 邮件 HTML 正文安全清洗：
 * 移除危险标签及其内容、on* 事件属性、srcdoc 与脚本协议链接，
 * 保留 p/div/br/table/img(http(s))/a 等常规排版标签。
 */
export function sanitizeMailHtml(html: string): string {
  const source = typeof html === "string" ? html : "";
  if (!source.trim()) {
    return "";
  }
  if (typeof DOMParser === "undefined") {
    return sanitizeMailHtmlWithoutDom(source);
  }
  const doc = new DOMParser().parseFromString(source, "text/html");

  // 1. 移除危险标签（document 级查询可同时覆盖被解析进 head 的 meta/link/style）
  for (const tag of FORBIDDEN_HTML_TAGS) {
    doc.querySelectorAll(tag).forEach((node) => node.remove());
  }

  // 2. 清理剩余元素上的事件属性、危险协议与内联样式表达式
  const elements = Array.from(doc.body.querySelectorAll("*"));
  for (const element of elements) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value;
      if (name.startsWith("on") || name === "srcdoc") {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (URL_ATTRIBUTES.includes(name) && isDangerousUrl(value)) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === "style" && /expression\s*\(|javascript:|vbscript:/i.test(value)) {
        element.removeAttribute(attribute.name);
      }
    }
  }

  return doc.body.innerHTML;
}

/**
 * 邮件正文 iframe 的基础样式：等宽自适应图片与紧凑排版，避免宽图撑出横向滚动条
 *
 * iframe 是独立文档，拿不到宿主的 rem 基准与 `:root` 变量，
 * 因此字体族与阅读字号必须按当前全局设置算好后直接写进样式串。
 */
function buildMailFrameStyle(options?: {
  fontFamily?: string;
  fontScale?: number;
  textColor?: string;
  linkColor?: string;
}): string {
  const family = resolveFontFamilyStack(options?.fontFamily);
  const textColor =
    options?.textColor && !/[;{}<>]/.test(options.textColor)
      ? options.textColor
      : "#1f2937";
  const linkColor =
    options?.linkColor && !/[;{}<>]/.test(options.linkColor)
      ? options.linkColor
      : "#2563eb";
  // 13px 是原有阅读字号；缩放倍率直接乘算，1.0 时像素与旧版完全一致
  const baseSize = Number((13 * clampFontScale(options?.fontScale)).toFixed(2));
  return (
    "<style>html,body{margin:0;padding:8px;background:transparent}" +
    `body{font-family:${family};font-size:${baseSize}px;line-height:1.6;color:${textColor};word-break:break-word}` +
    "img,video{max-width:100%!important;height:auto!important}" +
    "table{max-width:100%!important}" +
    `a{color:${linkColor}}</style>`
  );
}

/**
 * 把清洗后的正文包装为完整 HTML 文档：注入基础样式（图片自适应 + 当前字体设置），
 * 保证在沙箱 iframe 中不出现横向滚动条并保持可读字号。
 */
export function buildMailFrameDocument(
  html: string,
  options?: {
    fontFamily?: string;
    fontScale?: number;
    textColor?: string;
    linkColor?: string;
  },
): string {
  const source = typeof html === "string" ? html : "";
  if (!source.trim()) {
    return "";
  }
  const frameStyle = buildMailFrameStyle(options);
  if (/<head[^>]*>/i.test(source)) {
    return source.replace(
      /<head[^>]*>/i,
      (match) => `${match}<meta charset="utf-8">${frameStyle}`,
    );
  }
  if (/<html[^>]*>/i.test(source)) {
    return source.replace(
      /<html[^>]*>/i,
      (match) => `${match}<head><meta charset="utf-8">${frameStyle}</head>`,
    );
  }
  return `<!doctype html><html><head><meta charset="utf-8">${frameStyle}</head><body>${source}</body></html>`;
}

/** 将后端返回值规范化为可安全渲染的总览快照 */
function normalizeOverview(value: MailOverview | null | undefined): MailOverview {
  if (!value || !Array.isArray(value.accounts)) {
    return emptyMailOverview();
  }
  return {
    accounts: value.accounts,
    messages: Array.isArray(value.messages) ? value.messages : [],
    totalUnread:
      typeof value.totalUnread === "number" && Number.isFinite(value.totalUnread)
        ? value.totalUnread
        : 0,
    locked: Boolean(value.locked),
    lockedReason:
      typeof value.lockedReason === "string" ? value.lockedReason : null,
  };
}

/** 将后端详情补全为完整结构（异常时回退到邮件头字段） */
function normalizeDetail(
  value: MailMessageDetail | null | undefined,
  header: MailMessageHeader,
): MailMessageDetail {
  return {
    accountId:
      value && typeof value.accountId === "string" && value.accountId
        ? value.accountId
        : header.accountId,
    uid: value && typeof value.uid === "number" ? value.uid : header.uid,
    subject: value?.subject ?? header.subject,
    sender: value?.sender ?? header.sender,
    recipients: value?.recipients ?? header.recipients,
    cc: value?.cc ?? header.cc ?? "",
    dateDisplay: value?.dateDisplay || header.dateDisplay,
    seen: typeof value?.seen === "boolean" ? value.seen : header.seen,
    bodyText: value?.bodyText ?? null,
    bodyHtml: value?.bodyHtml ?? null,
    attachments: Array.isArray(value?.attachments) ? value.attachments : [],
  };
}

/** 地址行折叠阈值：超过 2 个地址时默认折叠为单行 */
const ADDRESS_COLLAPSE_THRESHOLD = 2;

function CollapsibleAddressValue({
  value,
  expanded,
  onToggle,
  testId,
}: {
  value: string;
  expanded: boolean;
  onToggle: () => void;
  testId: string;
}) {
  if (!value) {
    return <span className="break-words">（未知）</span>;
  }
  const count = Math.max(1, extractEmailAddresses(value).length);
  if (count <= ADDRESS_COLLAPSE_THRESHOLD) {
    return <span className="break-words">{value}</span>;
  }
  if (expanded) {
    return (
      <div className="min-w-0 space-y-0.5">
        <span className="break-words">{value}</span>
        <button
          type="button"
          data-testid={testId}
          aria-expanded="true"
          onClick={onToggle}
          className="text-[0.625rem] text-[var(--td-accent)] hover:underline"
        >
          收起
        </button>
      </div>
    );
  }
  return (
    <div className="flex items-baseline gap-1.5 min-w-0">
      <span className="min-w-0 flex-1 truncate" title={value}>
        {value}
      </span>
      <button
        type="button"
        data-testid={testId}
        aria-expanded="false"
        onClick={onToggle}
        className="shrink-0 text-[0.625rem] text-[var(--td-accent)] hover:underline"
      >
        展开（{count} 人）
      </button>
    </div>
  );
}

/** 只提取后端 Error.message 文本，严禁打印到 console 或回显凭据 */
function errorText(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim()) {
    return err;
  }
  if (err && typeof err === "object" && "message" in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) {
      return message;
    }
  }
  return err instanceof Error && err.message ? err.message : fallback;
}

/** 拆解 `名字 <地址>` 形式的发件人，供头像与两行列表使用 */
function splitSender(raw: string): { name: string; email: string } {
  const trimmed = (raw ?? "").trim();
  const matched = trimmed.match(/^"?([^"<]*)"?\s*<([^>]+)>\s*$/);
  if (matched) {
    const name = matched[1].trim() || matched[2];
    return { name, email: matched[2].trim() };
  }
  if (trimmed.includes("@")) {
    return { name: trimmed, email: trimmed };
  }
  return { name: trimmed || "(未知发件人)", email: `${trimmed || "unknown"}@local` };
}

/** 读取卡片配置（缺省值：每账号 25 封、按账号分组、5 分钟自动同步、附件下载位置为空） */
function readMailCardConfig(card: CardInstance): MailCardConfig {
  const config = (card.pluginConfig ?? {}) as Record<string, unknown>;
  const rawAutoSync = config.autoSyncMinutes;
  const rawDownloadDir =
    typeof config.attachmentDownloadDir === "string"
      ? config.attachmentDownloadDir.trim()
      : "";
  return {
    fetchLimit: normalizeMailFetchLimit(
      typeof config.fetchLimit === "number" ? config.fetchLimit : null,
    ),
    allAccountsLayout: config.allAccountsLayout === "mixed" ? "mixed" : "grouped",
    autoSyncMinutes:
      typeof rawAutoSync === "number" && AUTO_SYNC_OPTIONS.includes(rawAutoSync)
        ? rawAutoSync
        : DEFAULT_AUTO_SYNC_MINUTES,
    attachmentDownloadDir: rawDownloadDir,
  };
}

function inferWebmailFromEmail(email: string): string {
  const match = /^[^@\s]+@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(email.trim());
  return match ? `https://mail.${match[1].toLowerCase()}` : "";
}

/** 新建账户表单默认值 */
function createMailFormDraft(
  provider: MailProviderId,
  protocol: MailAccountProtocol = "imap",
): MailFormDraft {
  const preset = PROVIDER_PRESETS[provider];
  const resolvedProtocol = provider === "enterprise" ? protocol : "imap";
  return {
    editingId: null,
    provider,
    protocol: resolvedProtocol,
    label: "",
    email: "",
    username: "",
    imapHost: preset.host,
    imapPort: resolvedProtocol === "exchange" ? 443 : preset.port,
    tlsMode: resolvedProtocol === "exchange" ? "ssl" : preset.tlsMode,
    authType: resolvedProtocol === "exchange" ? "ntlm" : "password",
    webmailUrl: preset.webmailUrl,
    color: preset.color,
    enabled: true,
    secret: "",
    oauthClientId: "",
    oauthClientSecret: "",
  };
}

/** 由已保存账号回填表单（后端不会返回任何凭据，敏感字段一律留空） */
function draftFromAccount(account: MailAccountSummary): MailFormDraft {
  const protocol: MailAccountProtocol =
    account.provider === "enterprise" && account.protocol === "exchange" ? "exchange" : "imap";
  return {
    editingId: account.id,
    provider: account.provider,
    protocol,
    label: account.label,
    email: account.email,
    username: account.username,
    imapHost: account.imapHost,
    imapPort: account.imapPort,
    tlsMode: account.tlsMode,
    authType: account.authType,
    webmailUrl: account.webmailUrl,
    color: account.colorHex,
    enabled: account.enabled,
    secret: "",
    oauthClientId: "",
    oauthClientSecret: "",
  };
}

/** 本地即时更新单条邮件的已读状态，并同步总未读与账号未读 */
function applySeenToOverview(
  previous: MailOverview,
  accountId: string,
  uid: number,
  seen: boolean,
): MailOverview {
  let delta = 0;
  const messages = previous.messages.map((message) => {
    if (message.accountId !== accountId || message.uid !== uid) {
      return message;
    }
    if (message.seen === seen) {
      return message;
    }
    delta += seen ? -1 : 1;
    return { ...message, seen };
  });
  if (delta === 0) {
    return { ...previous, messages };
  }
  return {
    ...previous,
    messages,
    totalUnread: Math.max(0, previous.totalUnread + delta),
    accounts: previous.accounts.map((account) =>
      account.id === accountId
        ? { ...account, unreadCount: Math.max(0, account.unreadCount + delta) }
        : account,
    ),
  };
}

/** 选中态标签属性（方案 A：统一语义微光 + 亮边外投影 + 实心当前态） */
function tabProps(active: boolean) {
  return {
    "data-active": active ? "true" : "false",
    className: "shrink-0 px-2 py-1 rounded-lg text-[0.625rem] font-medium td-surface-tab",
  } as const;
}

/* ========================= 组件 Props ========================= */

interface Props {
  card: CardInstance;
  layoutLocked: boolean;
  variant?: "desktop" | "drawer";
  drawerAxis?: "vertical" | "horizontal";
  onMoveInDrawer?: (direction: -1 | 1) => void;
  onModalOpenChange?: (open: boolean) => void;
  onUpdateCard: (next: CardInstance) => void;
  onUpdateLayout: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard: (cardId: string) => void;
}

/**
 * 邮箱卡片：原生 React 渲染，不挂载额外 WebView，凭据仅单向上行
 */
export function MailCard({
  card,
  layoutLocked,
  variant = "desktop",
  drawerAxis = "vertical",
  onMoveInDrawer,
  onModalOpenChange,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
}: Props) {
  const { embedded: isCardPreview } = useCardPreview();
  const themeAppearance = useThemeAppearance();
  const presentation = resolveCardPresentation(card, themeAppearance, variant);
  const isCompactPill = presentation.variant === "compact";
  const [compactMailboxOpen, setCompactMailboxOpen] = useState(false);
  // 阅读预览 iframe 是独立文档：字体族与基础阅读字号按当前全局设置算好再注入
  const fontSettings = useThemeFontSettings();
  /* ---------- 总览与导航状态 ---------- */
  const [overview, setOverview] = useState<MailOverview>(() => emptyMailOverview());
  const [activeNav, setActiveNav] = useState<MailNavSection>("inbox");
  const activeFolderRef = useRef<MailFolder>("inbox");
  activeFolderRef.current = activeNav === "sent" ? "sent" : "inbox";
  const sentSyncedOnceRef = useRef(false);
  const overviewSeqRef = useRef(0);
  const syncSeqRef = useRef(0);
  const missedAutoSyncRef = useRef(false);
  const [contactSearchQuery, setContactSearchQuery] = useState("");
  const [errorTip, setErrorTip] = useState<string | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  /* ---------- 详情弹窗状态 ---------- */
  const [detailState, setDetailState] = useState<MailDetailState | null>(null);
  // 详情弹窗全屏查看开关（仅会话内状态，关闭弹窗即复位）
  const [detailFullscreen, setDetailFullscreen] = useState(false);
  const [recipientsExpanded, setRecipientsExpanded] = useState(false);
  const [ccExpanded, setCcExpanded] = useState(false);
  const [seenBusy, setSeenBusy] = useState(false);

  /* ---------- 设置弹窗与账户表单状态 ---------- */
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<MailSettingsTab>("accounts");
  const [accountFormMode, setAccountFormMode] = useState<MailAccountFormMode>(null);
  const [draft, setDraft] = useState<MailFormDraft>(() => createMailFormDraft("qq"));
  const [formError, setFormError] = useState<string | null>(null);
  const [formTip, setFormTip] = useState<string | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  /* ---------- 写信与通讯录状态 ---------- */
  // 写信弹窗：草稿为空表示新建，非空表示从草稿继续编辑
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeDraft, setComposeDraft] = useState<MailDraft | null>(null);
  const [composeMode, setComposeMode] = useState<"new" | "reply" | "forward" | "draft">("new");
  const [composeAttachments, setComposeAttachments] = useState<ComposeAttachment[]>([]);
  const [composeWarning, setComposeWarning] = useState<string | null>(null);
  const [forwardBusyKey, setForwardBusyKey] = useState<string | null>(null);
  const [downloadingAttachmentIds, setDownloadingAttachmentIds] = useState<Set<string>>(
    () => new Set(),
  );
  const currentDetailKey = detailState
    ? `${detailState.accountId}:${detailState.folder}:${detailState.uid}`
    : null;
  const currentDetailKeyRef = useRef<string | null>(null);
  currentDetailKeyRef.current = currentDetailKey;
  // 初次下载或未配置默认下载位置时的目录选择弹窗状态
  const [attachmentPrompt, setAttachmentPrompt] = useState<{
    meta: MailAttachmentMeta;
    selectedDir: string;
    saveAsDefault: boolean;
    picking: boolean;
    error: string | null;
  } | null>(null);
  // 当前邮件详情内最近一次附件下载成功结果与错误提示
  const [attachmentDownloadFeedback, setAttachmentDownloadFeedback] =
    useState<MailAttachmentDownloadResult | null>(null);
  const [attachmentDownloadError, setAttachmentDownloadError] = useState<{
    meta: MailAttachmentMeta;
    message: string;
    canRepick: boolean;
  } | null>(null);
  // 设置页「附件下载位置」输入草稿与系统目录选择态
  const [downloadDirDraft, setDownloadDirDraft] = useState<string>(() =>
    readMailCardConfig(card).attachmentDownloadDir,
  );
  const [pickingSettingsDownloadDir, setPickingSettingsDownloadDir] = useState(false);
  // 通讯录索引（前端做拼音检索）
  const [contacts, setContacts] = useState<IndexedContact[]>([]);
  // 发件成功后的轻提示
  const [sendTip, setSendTip] = useState<string | null>(null);
  // 本地草稿列表（在设置弹窗里续写或丢弃）
  const [drafts, setDrafts] = useState<MailDraft[]>([]);

  // 本地配置镜像：连续修改配置时以最新镜像叠加，避免父级回写延迟导致后一次覆盖前一次
  const [localConfig, setLocalConfig] = useState<MailCardConfig>(() =>
    readMailCardConfig(card),
  );

  // 卡片配置被父级回写或跨窗口同步时重新对齐本地镜像
  useEffect(() => {
    const next = readMailCardConfig(card);
    setLocalConfig(next);
    setDownloadDirDraft(next.attachmentDownloadDir);
  }, [card.pluginConfig]);

  // 切换或关闭邮件详情时清理上一封邮件的附件下载状态与弹窗
  useEffect(() => {
    setAttachmentPrompt(null);
    setAttachmentDownloadFeedback(null);
    setAttachmentDownloadError(null);
    setRecipientsExpanded(false);
    setCcExpanded(false);
  }, [detailState?.accountId, detailState?.uid, detailState?.folder]);

  // 附件下载位置选择弹窗按 Esc 关闭（正在打开原生系统文件夹选择框时不误关）
  useEffect(() => {
    if (!attachmentPrompt) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !attachmentPrompt.picking) {
        event.preventDefault();
        event.stopPropagation();
        setAttachmentPrompt(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [attachmentPrompt]);

  // 主题 D 邮箱浮层按 Esc 关闭；详情/设置/写信弹窗打开时交给内层处理
  useEffect(() => {
    if (!isCompactPill || !compactMailboxOpen) {
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      if (
        detailState ||
        settingsOpen ||
        accountFormMode !== null ||
        composeOpen ||
        attachmentPrompt !== null
      ) {
        return;
      }
      setCompactMailboxOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isCompactPill,
    compactMailboxOpen,
    detailState,
    settingsOpen,
    accountFormMode,
    composeOpen,
    attachmentPrompt,
  ]);

  // 同步模态窗状态给边缘抽屉，确保在录入/编辑/写信/选择目录期间抽屉不因失焦收起
  useEffect(() => {
    onModalOpenChange?.(
      Boolean(
        settingsOpen ||
          accountFormMode !== null ||
          composeOpen ||
          detailState !== null ||
          attachmentPrompt !== null,
      ),
    );
  }, [
    accountFormMode,
    attachmentPrompt,
    composeOpen,
    detailState,
    onModalOpenChange,
    settingsOpen,
  ]);

  const mailConfig = localConfig;
  const fetchLimit = mailConfig.fetchLimit;
  const autoSyncMinutes = mailConfig.autoSyncMinutes;

  /* ---------- 总览拉取 ---------- */
  const reloadOverview = useCallback(async (limit: number, folder?: MailFolder) => {
    const seq = ++overviewSeqRef.current;
    try {
      const targetFolder = folder ?? activeFolderRef.current;
      const snapshot =
        targetFolder === "sent"
          ? await queryMailOverview(limit, "sent")
          : await queryMailOverview(limit);
      const normalized = normalizeOverview(snapshot);
      if (seq === overviewSeqRef.current) {
        setOverview(normalized);
        setErrorTip(null);
      }
    } catch (err) {
      if (seq === overviewSeqRef.current) {
        setErrorTip(errorText(err, "读取邮箱总览失败"));
      }
    }
  }, []);

  const refresh = useCallback(async () => {
    await reloadOverview(fetchLimit, activeFolderRef.current);
  }, [reloadOverview, fetchLimit]);

  // 事件回调始终使用最新一次 refresh（含最新 fetchLimit），避免重复订阅
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  // 挂载及 fetchLimit 变化时按新值重新查询
  useEffect(() => {
    void refresh();
  }, [refresh]);

  /* ---------- 手动 / 定时同步（隐私锁锁定期间仍可后台拉取收件箱未读计数） ---------- */
  const handleSync = useCallback(
    async (targetAccountId: string | null, folderOverride?: MailFolder) => {
      const syncSeq = ++syncSeqRef.current;
      missedAutoSyncRef.current = false;
      setSyncBusy(true);
      setErrorTip(null);
      const targetFolder: MailFolder =
        folderOverride ?? activeFolderRef.current;
      try {
        const snapshot =
          targetFolder === "sent"
            ? await syncMailAccounts(targetAccountId, fetchLimit, "sent")
            : await syncMailAccounts(targetAccountId, fetchLimit);
        if (snapshot && Array.isArray(snapshot.accounts)) {
          // 仅当本次同步仍为最新请求且目标文件夹与当前视图一致时才写回，避免慢同步切夹串数据；
          // 写回前推进 overviewSeqRef，使在途的旧 reloadOverview 缓存无法反向覆写新同步结果。
          if (syncSeq === syncSeqRef.current && targetFolder === activeFolderRef.current) {
            const normalized = normalizeOverview(snapshot);
            overviewSeqRef.current += 1;
            setOverview(normalized);
          }
        } else if (syncSeq === syncSeqRef.current) {
          await refreshRef.current();
        }
      } catch (err) {
        if (syncSeq === syncSeqRef.current) {
          setErrorTip(errorText(err, "同步邮件失败"));
        }
      } finally {
        if (syncSeq === syncSeqRef.current) {
          setSyncBusy(false);
        }
      }
    },
    [fetchLimit],
  );

  const handleSyncRef = useRef(handleSync);
  handleSyncRef.current = handleSync;
  const autoSyncMinutesRef = useRef(autoSyncMinutes);
  autoSyncMinutesRef.current = autoSyncMinutes;

  // 解锁瞬间自动拉取当前文件夹列表与草稿（无需等切屏或手动点刷新）
  // autoSyncMinutes > 0 时：启动约 3 秒先静默收件一次，再按配置间隔定期同步，卸载或配置为 0 时清理定时器。
  // 若启动或定时触发时窗口处于隐藏态（document.hidden），记录 missedAutoSyncRef，待恢复可见/打开抽屉时立即补拉一次。
  const initialAutoSyncDoneRef = useRef(false);
  useEffect(() => {
    // 卡栈缩略/hover 预览是只读视觉复用：禁止预览实例启动后台同步（避免重复 IMAP 连接与网络副作用）
    if (isCardPreview) {
      missedAutoSyncRef.current = false;
      return undefined;
    }
    if (autoSyncMinutes <= 0) {
      missedAutoSyncRef.current = false;
      return undefined;
    }
    let startupTimer: number | null = null;
    if (!initialAutoSyncDoneRef.current) {
      startupTimer = window.setTimeout(() => {
        if (document.hidden) {
          missedAutoSyncRef.current = true;
          return;
        }
        initialAutoSyncDoneRef.current = true;
        void handleSync(null);
      }, 3_000);
    }
    const timer = window.setInterval(() => {
      // 低内存红线：窗口不可见（最小化 / 被遮挡 / 抽屉已收起）时跳过后台拉取，
      // 避免无谓的 IMAP 连接、TLS 握手与保险箱解密开销；切回前台时再补一次同步。
      if (document.hidden) {
        missedAutoSyncRef.current = true;
        return;
      }
      initialAutoSyncDoneRef.current = true;
      void handleSync(null);
    }, autoSyncMinutes * 60_000);
    return () => {
      if (startupTimer !== null) {
        window.clearTimeout(startupTimer);
      }
      window.clearInterval(timer);
    };
  }, [autoSyncMinutes, handleSync, isCardPreview]);

  /* ---------- 桌面态 / 抽屉态事件同步 ---------- */
  useEffect(() => {
    let active = true;
    const syncLatest = () => {
      if (active) {
        void refreshRef.current();
      }
    };
    const triggerMissedSyncIfNeeded = () => {
      if (!active || document.hidden) {
        return;
      }
      if (autoSyncMinutesRef.current > 0 && missedAutoSyncRef.current) {
        missedAutoSyncRef.current = false;
        initialAutoSyncDoneRef.current = true;
        void handleSyncRef.current(null);
      }
    };
    const handleVisibility = () => {
      if (active && !document.hidden) {
        void refreshRef.current();
        triggerMissedSyncIfNeeded();
      }
    };
    const handleDrawerShown = () => {
      if (active) {
        void refreshRef.current();
        triggerMissedSyncIfNeeded();
      }
    };
    window.addEventListener("focus", syncLatest);
    document.addEventListener("visibilitychange", handleVisibility);

    const cleanups: Array<() => void> = [];
    const bind = (fn: () => Promise<(() => void) | void> | undefined) => {
      try {
        const result = fn();
        if (result && typeof result.then === "function") {
          void result
            .then((unlisten) => {
              if (typeof unlisten !== "function") {
                return;
              }
              if (active) {
                cleanups.push(unlisten);
              } else {
                unlisten();
              }
            })
            .catch(() => {
              // 忽略非 Tauri 测试环境的事件订阅降级异常
            });
        }
      } catch {
        // 忽略非 Tauri 测试环境的事件订阅降级异常
      }
    };
    bind(() => listenMailUpdated(syncLatest));
    bind(() => listenDrawerShown(handleDrawerShown));

    return () => {
      active = false;
      window.removeEventListener("focus", syncLatest);
      document.removeEventListener("visibilitychange", handleVisibility);
      cleanups.forEach((unlisten) => unlisten());
    };
  }, []);

  /* ---------- 通讯录：按当前账号拉取并订阅同步事件（锁定时不落入前端内存） ---------- */
  const contactsAccountId = selectedAccountId ?? overview.accounts[0]?.id ?? null;
  useEffect(() => {
    let active = true;
    if (!contactsAccountId) {
      setContacts([]);
      return undefined;
    }
    const loadContacts = async () => {
      if (!contactsAccountId) {
        setContacts([]);
        return;
      }
      try {
        const list = await queryContacts(contactsAccountId);
        if (active) {
          setContacts(indexContacts(list));
        }
      } catch {
        if (active) {
          setContacts([]);
        }
      }
    };
    void loadContacts();
    let unlisten: (() => void) | undefined;
    void listenContactsUpdated(() => void loadContacts())
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {
        // 非 Tauri 环境（测试 / 浏览器预览）忽略订阅失败
      });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [contactsAccountId]);

  /* ---------- 本地草稿（锁定时拒绝加载并清空内存，随 mail-updated 同步刷新） ---------- */
  const reloadDrafts = useCallback(async () => {
    try {
      setDrafts(await listMailDrafts(null));
    } catch {
      setDrafts([]);
    }
  }, []);

  const reloadDraftsRef = useRef(reloadDrafts);
  reloadDraftsRef.current = reloadDrafts;

  useEffect(() => {
    void reloadDrafts();
  }, [reloadDrafts]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listenMailUpdated(() => {
      if (active) {
        void reloadDraftsRef.current();
      }
    })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const handleSelectNav = useCallback(
    (next: MailNavSection) => {
      setActiveNav(next);
      setErrorTip(null);
      if (next === "inbox" || next === "sent") {
        activeFolderRef.current = next;
        void reloadOverview(fetchLimit, next);
        if (next === "sent" && !sentSyncedOnceRef.current) {
          sentSyncedOnceRef.current = true;
          void handleSync(null, "sent");
        }
      } else if (next === "drafts") {
        void reloadDraftsRef.current();
      }
    },
    [fetchLimit, handleSync, reloadOverview],
  );

  /* ---------- 发送成功后的收尾 ---------- */
  const handleSent = useCallback(
    (outcome: SendMailOutcome) => {
      setComposeOpen(false);
      setComposeDraft(null);
      setSendTip(
        outcome.warning
          ? `已发送给 ${outcome.accepted.length} 位收件人；${outcome.warning}`
          : `已发送给 ${outcome.accepted.length} 位收件人${
              outcome.savedToSent ? "，已存入已发送" : ""
            }`,
      );
      void refreshRef.current();
      void reloadDrafts();
    },
    [reloadDrafts],
  );

  /* ---------- 派生数据 ---------- */
  const accountsById = useMemo(() => {
    const map: Record<string, MailAccountSummary> = {};
    for (const account of overview.accounts) {
      map[account.id] = account;
    }
    return map;
  }, [overview.accounts]);

  const messagesByAccount = useMemo(() => {
    const map: Record<string, MailMessageHeader[]> = {};
    for (const message of overview.messages) {
      const list = map[message.accountId];
      if (list) {
        list.push(message);
      } else {
        map[message.accountId] = [message];
      }
    }
    for (const key of Object.keys(map)) {
      map[key].sort((left, right) => right.dateTs - left.dateTs);
    }
    return map;
  }, [overview.messages]);

  const mixedMessages = useMemo(
    () => [...overview.messages].sort((left, right) => right.dateTs - left.dateTs),
    [overview.messages],
  );

  const activeAccountId =
    selectedAccountId && accountsById[selectedAccountId] ? selectedAccountId : null;

  const fetchLimitOptions = useMemo(() => {
    if (FETCH_LIMIT_OPTIONS.includes(fetchLimit)) {
      return FETCH_LIMIT_OPTIONS;
    }
    return [...FETCH_LIMIT_OPTIONS, fetchLimit].sort((left, right) => left - right);
  }, [fetchLimit]);

  /* ---------- 详情正文 ---------- */
  const cleanedDetailHtml = useMemo(
    () => (detailState?.detail?.bodyHtml ? sanitizeMailHtml(detailState.detail.bodyHtml) : ""),
    [detailState?.detail?.bodyHtml],
  );

  const detailHeader = detailState?.header;
  const detailData = detailState?.detail;
  const detailAccount = detailState ? accountsById[detailState.accountId] : undefined;
  const detailSubject = detailData?.subject || detailHeader?.subject || "(无主题)";
  const detailSender = detailData?.sender || detailHeader?.sender || "(未知发件人)";
  const detailRecipients = detailData?.recipients || detailHeader?.recipients || "";
  const detailCc = detailData?.cc || detailHeader?.cc || "";
  const detailDate = detailData?.dateDisplay || detailHeader?.dateDisplay || "";
  const detailSeen = detailData?.seen ?? detailState?.seen ?? false;
  const detailFrameTheme = useMemo(() => {
    if (
      typeof window === "undefined" ||
      typeof window.getComputedStyle !== "function"
    ) {
      return { textColor: "#1f2937", linkColor: "#2563eb" };
    }
    const styles = window.getComputedStyle(document.documentElement);
    const read = (name: string, fallback: string) => {
      const raw = styles.getPropertyValue(name).trim();
      return raw && !/[;{}<>]/.test(raw) ? raw : fallback;
    };
    return {
      textColor: read("--td-text-primary", "#1f2937"),
      linkColor: read("--td-accent", "#2563eb"),
    };
  }, [fontSettings]);
  const detailFrameDoc = useMemo(
    () =>
      cleanedDetailHtml
        ? buildMailFrameDocument(cleanedDetailHtml, {
            ...fontSettings,
            ...detailFrameTheme,
          })
        : "",
    [cleanedDetailHtml, detailFrameTheme, fontSettings],
  );

  /* ---------- 详情弹窗关闭与全屏 ---------- */
  const closeDetail = useCallback(() => {
    setDetailState(null);
    setDetailFullscreen(false);
  }, []);

  // 全屏态下按 Esc 先退出全屏，再按一次才关闭弹窗
  useEffect(() => {
    if (!detailState || !detailFullscreen) {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setDetailFullscreen(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [detailState, detailFullscreen]);

  /* ---------- 交互回调 ---------- */
  const handleOpenDetail = useCallback(async (message: MailMessageHeader) => {
    const folder: MailFolder =
      message.folder ?? (activeFolderRef.current === "sent" ? "sent" : "inbox");
    setErrorTip(null);
    setDetailFullscreen(false);
    setDetailState({
      accountId: message.accountId,
      folder,
      uid: message.uid,
      header: message,
      loading: true,
      error: null,
      detail: null,
      seen: message.seen,
    });
    try {
      const loaded =
        folder === "sent"
          ? await readMailDetail(message.accountId, message.uid, "sent")
          : await readMailDetail(message.accountId, message.uid);
      const normalized = normalizeDetail(loaded, message);
      setDetailState((previous) =>
        previous &&
        previous.accountId === message.accountId &&
        previous.uid === message.uid
          ? {
              ...previous,
              loading: false,
              error: null,
              detail: normalized,
              seen: normalized.seen,
            }
          : previous,
      );
    } catch (err) {
      const failureText = errorText(err, "读取邮件正文失败");
      setDetailState((previous) =>
        previous &&
        previous.accountId === message.accountId &&
        previous.uid === message.uid
          ? { ...previous, loading: false, error: failureText }
          : previous,
      );
    }
  }, []);

  const handleToggleSeen = useCallback(async () => {
    if (!detailState || detailState.folder === "sent") {
      return;
    }
    const { accountId, uid } = detailState;
    const nextSeen = !(detailState.detail?.seen ?? detailState.seen);
    setSeenBusy(true);
    setErrorTip(null);
    try {
      await setMailSeen(accountId, uid, nextSeen);
      setDetailState((previous) =>
        previous && previous.accountId === accountId && previous.uid === uid
          ? {
              ...previous,
              seen: nextSeen,
              detail: previous.detail
                ? { ...previous.detail, seen: nextSeen }
                : previous.detail,
            }
          : previous,
      );
      setOverview((previous) => applySeenToOverview(previous, accountId, uid, nextSeen));
      await refreshRef.current();
    } catch (err) {
      setErrorTip(errorText(err, "更新邮件已读状态失败"));
    } finally {
      setSeenBusy(false);
    }
  }, [detailState]);

  // 列表行悬停「标已读」：直接切换服务端标记并本地即时更新，不打开详情
  const handleToggleSeenRow = useCallback(async (message: MailMessageHeader) => {
    const nextSeen = !message.seen;
    setErrorTip(null);
    try {
      await setMailSeen(message.accountId, message.uid, nextSeen);
      setOverview((previous) =>
        applySeenToOverview(previous, message.accountId, message.uid, nextSeen),
      );
      await refreshRef.current();
    } catch (err) {
      setErrorTip(errorText(err, "更新邮件已读状态失败"));
    }
  }, []);

  const handleOpenWebmail = useCallback(
    async (account: MailAccountSummary | undefined) => {
      const preset = account ? PROVIDER_PRESETS[account.provider] : undefined;
      const target = account?.webmailUrl?.trim() || preset?.webmailUrl || "";
      if (!target) {
        setErrorTip("该账号未配置网页邮箱地址");
        return;
      }
      setErrorTip(null);
      try {
        await openExternalUrl(target);
      } catch (err) {
        setErrorTip(errorText(err, "打开网页邮箱失败"));
      }
    },
    [],
  );

  const openComposeWindow = useCallback(
    (options: {
      draft?: MailDraft | null;
      mode: "new" | "reply" | "forward" | "draft";
      attachments?: ComposeAttachment[];
      warning?: string | null;
    }) => {
      setComposeDraft(options.draft ?? null);
      setComposeMode(options.mode);
      setComposeAttachments(options.attachments ?? []);
      setComposeWarning(options.warning ?? null);
      setSendTip(null);
      setComposeOpen(true);
    },
    [],
  );

  // 拉取原邮件独立附件并按 10 MB 总额度筛选后带入转发弹窗
  const prepareForwardedAttachments = useCallback(
    async (
      accountId: string,
      uid: number,
      folder: MailFolder,
      knownMetas?: MailAttachmentMeta[],
    ): Promise<{ attachments: ComposeAttachment[]; warning: string | null }> => {
      if (knownMetas && knownMetas.length === 0) {
        return { attachments: [], warning: null };
      }
      try {
        const fetched = await fetchMailAttachments(accountId, uid, folder);
        let budget = MAX_FORWARD_ATTACHMENT_BYTES;
        const attachments: ComposeAttachment[] = [];
        const skipped: string[] = [];
        for (const item of fetched) {
          if (item.tooLarge || !item.dataBase64 || item.size > budget) {
            skipped.push(item.name);
            continue;
          }
          attachments.push({
            name: item.name,
            mime: item.mime || "application/octet-stream",
            dataBase64: item.dataBase64,
            size: item.size,
          });
          budget -= item.size;
        }
        const warning =
          skipped.length > 0
            ? `以下附件超出 10 MB 总额度未自动带入：${skipped.join("、")}`
            : null;
        return { attachments, warning };
      } catch (err) {
        return {
          attachments: [],
          warning: `原邮件附件拉取失败（仅转发正文）：${errorText(err, "请检查网络连接")}`,
        };
      }
    },
    [],
  );

  // 详情弹窗内「回复 / 全部回复」：预填收件人、Re: 主题与原始邮件引用后打开写信窗口
  const handleReplyFromDetail = useCallback(
    (replyAll: boolean) => {
      if (!detailState) {
        return;
      }
      const account = accountsById[detailState.accountId];
      const draft = buildReplyDraft({
        accountId: detailState.accountId,
        selfEmail: account?.email ?? "",
        sender: detailSender,
        recipients: detailRecipients,
        cc: detailCc,
        subject: detailSubject,
        dateDisplay: detailDate,
        bodyHtml: detailData?.bodyHtml ?? null,
        bodyText: detailData?.bodyText ?? detailHeader?.snippet ?? null,
        replyAll,
      });
      closeDetail();
      openComposeWindow({ draft, mode: "reply" });
    },
    [
      accountsById,
      closeDetail,
      detailData,
      detailDate,
      detailHeader,
      detailCc,
      detailRecipients,
      detailSender,
      detailState,
      detailSubject,
      openComposeWindow,
    ],
  );

  // 详情弹窗内「转发」：拉取原邮件独立附件并生成 Fwd: 转发草稿
  const handleForwardFromDetail = useCallback(async () => {
    if (!detailState) {
      return;
    }
    const key = `detail:${detailState.accountId}:${detailState.uid}`;
    setForwardBusyKey(key);
    try {
      const { attachments, warning } = await prepareForwardedAttachments(
        detailState.accountId,
        detailState.uid,
        detailState.folder,
        detailData?.attachments,
      );
      const draft = buildForwardDraft({
        accountId: detailState.accountId,
        sender: detailSender,
        recipients: detailRecipients,
        cc: detailCc,
        subject: detailSubject,
        dateDisplay: detailDate,
        bodyHtml: detailData?.bodyHtml ?? null,
        bodyText: detailData?.bodyText ?? detailHeader?.snippet ?? null,
      });
      closeDetail();
      openComposeWindow({
        draft,
        mode: "forward",
        attachments,
        warning,
      });
    } finally {
      setForwardBusyKey(null);
    }
  }, [
    closeDetail,
    detailData,
    detailDate,
      detailHeader,
      detailCc,
      detailRecipients,
    detailSender,
    detailState,
    detailSubject,
    openComposeWindow,
    prepareForwardedAttachments,
  ]);

  // 执行单个附件后端直接落盘下载（原子防重名，返回实际保存路径）
  const executeAttachmentDownload = useCallback(
    async (meta: MailAttachmentMeta, targetDir: string) => {
      if (!detailState) {
        return;
      }
      const cleanDir = targetDir.trim();
      if (!cleanDir) {
        return;
      }
      const requestDetailKey = `${detailState.accountId}:${detailState.folder}:${detailState.uid}`;
      const downloadKey = `${requestDetailKey}::${meta.id}`;
      setDownloadingAttachmentIds((prev) => {
        const next = new Set(prev);
        next.add(downloadKey);
        return next;
      });
      setErrorTip(null);
      setAttachmentDownloadError(null);
      setAttachmentDownloadFeedback(null);
      try {
        const saved = await downloadMailAttachment({
          accountId: detailState.accountId,
          uid: detailState.uid,
          folder: detailState.folder,
          attachmentId: meta.id,
          attachmentName: meta.name,
          attachmentSize: meta.size,
          targetDir: cleanDir,
        });
        if (saved) {
          if (currentDetailKeyRef.current === requestDetailKey) {
            setAttachmentDownloadFeedback(saved);
          }
          return;
        }
        // 非 Tauri 纯浏览器预览环境的兼容回退
        const fetched = await fetchMailAttachments(
          detailState.accountId,
          detailState.uid,
          detailState.folder,
        );
        if (currentDetailKeyRef.current !== requestDetailKey) {
          return;
        }
        const target =
          fetched.find((item) => item.name === meta.name && item.size === meta.size) ??
          fetched.find((item) => item.name === meta.name);
        if (!target) {
          setAttachmentDownloadError({
            meta,
            message: `未找到附件「${meta.name}」`,
            canRepick: false,
          });
          return;
        }
        if (target.tooLarge || !target.dataBase64) {
          setAttachmentDownloadError({
            meta,
            message: `附件「${meta.name}」超出 10 MB 限制，建议在网页端下载`,
            canRepick: false,
          });
          return;
        }
        const binary = window.atob(target.dataBase64);
        const bytes = new Uint8Array(binary.length);
        for (let idx = 0; idx < binary.length; idx += 1) {
          bytes[idx] = binary.charCodeAt(idx);
        }
        const blob = new Blob([bytes], {
          type: target.mime || "application/octet-stream",
        });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = target.name || "attachment";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (err) {
        if (currentDetailKeyRef.current === requestDetailKey) {
          const message = errorText(err, `下载附件「${meta.name}」失败`);
          const canRepick =
            message.includes("目录不存在") ||
            message.includes("不可访问") ||
            message.includes("下载位置");
          setAttachmentDownloadError({ meta, message, canRepick });
        }
      } finally {
        setDownloadingAttachmentIds((prev) => {
          if (!prev.has(downloadKey)) {
            return prev;
          }
          const next = new Set(prev);
          next.delete(downloadKey);
          return next;
        });
      }
    },
    [detailState],
  );

  // 详情弹窗内点击附件：若尚未配置默认下载位置，则弹框让用户选择并可勾选设为默认
  const handleDownloadDetailAttachment = useCallback(
    async (meta: MailAttachmentMeta) => {
      if (!detailState) {
        return;
      }
      const configuredDir = localConfig.attachmentDownloadDir.trim();
      if (!configuredDir) {
        setAttachmentDownloadError(null);
        setAttachmentPrompt({
          meta,
          selectedDir: "",
          saveAsDefault: false,
          picking: false,
          error: null,
        });
        return;
      }
      await executeAttachmentDownload(meta, configuredDir);
    },
    [detailState, executeAttachmentDownload, localConfig.attachmentDownloadDir],
  );

  // 初次下载弹窗内点击「选择文件夹」调起系统原生目录选择器
  const handlePickPromptDownloadDir = useCallback(async () => {
    setAttachmentPrompt((prev) =>
      prev ? { ...prev, picking: true, error: null } : prev,
    );
    try {
      const picked = await pickDirectory({
        title: "选择邮箱附件下载位置",
        initialDir: attachmentPrompt?.selectedDir.trim() || undefined,
      });
      setAttachmentPrompt((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          picking: false,
          selectedDir: picked ? picked.trim() : prev.selectedDir,
          error: null,
        };
      });
    } catch (err) {
      setAttachmentPrompt((prev) =>
        prev
          ? {
              ...prev,
              picking: false,
              error: errorText(err, "打开文件夹选择框失败"),
            }
          : prev,
      );
    }
  }, [attachmentPrompt?.selectedDir]);

  // 列表悬停快捷「回复」：尽量拉取原文引用，失败时退回摘要并直接打开写信窗口
  const handleReplyFromRow = useCallback(
    async (message: MailMessageHeader) => {
      const account = accountsById[message.accountId];
      let sender = message.sender;
      let recipients = message.recipients;
      let subject = message.subject;
      let dateDisplay = message.dateDisplay;
      let bodyHtml: string | null = null;
      let bodyText: string | null = message.snippet || null;
      try {
        const loaded = await readMailDetail(message.accountId, message.uid);
        const normalized = normalizeDetail(loaded, message);
        sender = normalized.sender || sender;
        recipients = normalized.recipients || recipients;
        subject = normalized.subject || subject;
        dateDisplay = normalized.dateDisplay || dateDisplay;
        bodyHtml = normalized.bodyHtml;
        bodyText = normalized.bodyText ?? bodyText;
      } catch {
        // 离线或正文拉取失败时不阻断快速回复，沿用邮件头与摘要
      }
      const draft = buildReplyDraft({
        accountId: message.accountId,
        selfEmail: account?.email ?? "",
        sender,
        recipients,
        subject,
        dateDisplay,
        bodyHtml,
        bodyText,
        replyAll: false,
      });
      openComposeWindow({ draft, mode: "reply" });
    },
    [accountsById, openComposeWindow],
  );

  // 列表行悬停快捷「转发」：拉取原文与附件后打开写信窗口
  const handleForwardFromRow = useCallback(
    async (message: MailMessageHeader) => {
      const folder: MailFolder =
        message.folder ?? (activeFolderRef.current === "sent" ? "sent" : "inbox");
      const key = `row:${message.accountId}:${message.uid}`;
      setForwardBusyKey(key);
      let sender = message.sender;
      let recipients = message.recipients;
      let subject = message.subject;
      let dateDisplay = message.dateDisplay;
      let bodyHtml: string | null = null;
      let bodyText: string | null = message.snippet || null;
      let knownAttachments: MailAttachmentMeta[] | undefined;
      try {
        const loaded =
          folder === "sent"
            ? await readMailDetail(message.accountId, message.uid, "sent")
            : await readMailDetail(message.accountId, message.uid);
        const normalized = normalizeDetail(loaded, message);
        sender = normalized.sender || sender;
        recipients = normalized.recipients || recipients;
        subject = normalized.subject || subject;
        dateDisplay = normalized.dateDisplay || dateDisplay;
        bodyHtml = normalized.bodyHtml;
        bodyText = normalized.bodyText ?? bodyText;
        knownAttachments = normalized.attachments;
      } catch {
        // 正文拉取失败时不阻断转发，至少沿用邮件头与摘要
      }
      try {
        const { attachments, warning } = await prepareForwardedAttachments(
          message.accountId,
          message.uid,
          folder,
          knownAttachments,
        );
        const draft = buildForwardDraft({
          accountId: message.accountId,
          sender,
          recipients,
          subject,
          dateDisplay,
          bodyHtml,
          bodyText,
        });
        openComposeWindow({
          draft,
          mode: "forward",
          attachments,
          warning,
        });
      } finally {
        setForwardBusyKey(null);
      }
    },
    [openComposeWindow, prepareForwardedAttachments],
  );

  const toggleGroup = useCallback((accountId: string) => {
    setCollapsedGroups((previous) => ({
      ...previous,
      [accountId]: !previous[accountId],
    }));
  }, []);

  /* ---------- 卡片配置持久化 ---------- */
  const handleApplyConfig = useCallback(
    (patch: Partial<MailCardConfig>) => {
      const normalizedPatch: Partial<MailCardConfig> =
        patch.attachmentDownloadDir !== undefined
          ? {
              ...patch,
              attachmentDownloadDir: patch.attachmentDownloadDir.trim(),
            }
          : patch;
      const nextConfig: MailCardConfig = { ...localConfig, ...normalizedPatch };
      setLocalConfig(nextConfig);
      if (normalizedPatch.attachmentDownloadDir !== undefined) {
        setDownloadDirDraft(nextConfig.attachmentDownloadDir);
      }
      onUpdateCard({
        ...card,
        pluginConfig: {
          ...(card.pluginConfig ?? {}),
          fetchLimit: nextConfig.fetchLimit,
          allAccountsLayout: nextConfig.allAccountsLayout,
          autoSyncMinutes: nextConfig.autoSyncMinutes,
          attachmentDownloadDir: nextConfig.attachmentDownloadDir,
        },
      });
      // 拉取条数变化后由 refresh 副作用按新值重新查询；
      // 自动同步频率变化不参与查询参数，但也刷新一次总览，确保配置变更后界面立即对齐最新快照。
      if (patch.fetchLimit === undefined && patch.autoSyncMinutes !== undefined) {
        void reloadOverview(nextConfig.fetchLimit);
      }
    },
    [card, localConfig, onUpdateCard, reloadOverview],
  );

  // 确认初次下载弹窗：按用户勾选决定是否保存为默认下载位置，随后执行落盘下载
  const handleConfirmPromptDownload = useCallback(async () => {
    if (!attachmentPrompt) {
      return;
    }
    const chosenDir = attachmentPrompt.selectedDir.trim();
    if (!chosenDir) {
      setAttachmentPrompt((prev) =>
        prev ? { ...prev, error: "请先选择或输入附件下载位置" } : prev,
      );
      return;
    }
    const { meta, saveAsDefault } = attachmentPrompt;
    if (saveAsDefault) {
      handleApplyConfig({ attachmentDownloadDir: chosenDir });
    }
    setAttachmentPrompt(null);
    await executeAttachmentDownload(meta, chosenDir);
  }, [attachmentPrompt, executeAttachmentDownload, handleApplyConfig]);

  // 邮箱卡片设置页内点击「选择文件夹」变更默认附件下载位置
  const handlePickSettingsDownloadDir = useCallback(async () => {
    setPickingSettingsDownloadDir(true);
    try {
      const picked = await pickDirectory({
        title: "选择邮箱附件默认下载位置",
        initialDir: localConfig.attachmentDownloadDir.trim() || undefined,
      });
      if (picked && picked.trim()) {
        handleApplyConfig({ attachmentDownloadDir: picked.trim() });
      }
    } catch (err) {
      setErrorTip(errorText(err, "打开文件夹选择框失败"));
    } finally {
      setPickingSettingsDownloadDir(false);
    }
  }, [handleApplyConfig, localConfig.attachmentDownloadDir]);

  /* ---------- 账户表单提交 ---------- */
  const handleProviderChange = (provider: MailProviderId) => {
    const preset = PROVIDER_PRESETS[provider];
    setFormError(null);
    setFormTip(null);
    setPendingDeleteId(null);
    setDraft((previous) => {
      const nextProtocol: MailAccountProtocol =
        provider === "enterprise" ? previous.protocol : "imap";
      return {
        ...previous,
        provider,
        protocol: nextProtocol,
        authType:
          provider === "gmail"
            ? previous.authType
            : nextProtocol === "exchange"
              ? "ntlm"
              : "password",
        imapHost: preset.host,
        imapPort: nextProtocol === "exchange" ? 443 : preset.port,
        tlsMode: nextProtocol === "exchange" ? "ssl" : preset.tlsMode,
        webmailUrl: preset.webmailUrl,
        color: previous.editingId ? previous.color : preset.color,
        oauthClientId: provider === "gmail" ? previous.oauthClientId : "",
        oauthClientSecret: provider === "gmail" ? previous.oauthClientSecret : "",
      };
    });
  };

  const handleEnterpriseProtocolChange = (protocol: MailAccountProtocol) => {
    setFormError(null);
    setFormTip(null);
    setDraft((previous) => ({
      ...previous,
      protocol,
      imapPort: protocol === "exchange" ? 443 : 993,
      tlsMode: "ssl",
      authType: protocol === "exchange" ? "ntlm" : "password",
    }));
  };

  const resetAccountForm = useCallback(() => {
    setAccountFormMode(null);
    setDraft(createMailFormDraft("qq"));
    setFormError(null);
    setFormTip(null);
  }, []);

  const openSettings = useCallback((tab: MailSettingsTab = "accounts") => {
    setSettingsTab(tab);
    setAccountFormMode(null);
    setDraft(createMailFormDraft("qq"));
    setFormError(null);
    setFormTip(null);
    setPendingDeleteId(null);
    setSettingsOpen(true);
  }, []);

  const handleStartCreateAccount = useCallback(() => {
    setDraft(createMailFormDraft("qq"));
    setFormError(null);
    setFormTip(null);
    setPendingDeleteId(null);
    setSettingsTab("accounts");
    setAccountFormMode("create");
  }, []);

  const handleEditAccount = (account: MailAccountSummary) => {
    setDraft(draftFromAccount(account));
    setFormError(null);
    setFormTip(null);
    setPendingDeleteId(null);
    setSettingsTab("accounts");
    setAccountFormMode("edit");
  };

  const handleSubmitAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    const email = draft.email.trim();
    if (!email) {
      setFormError("请填写邮箱地址");
      return;
    }
    const preset = PROVIDER_PRESETS[draft.provider];
    const resolvedProtocol: MailAccountProtocol =
      draft.provider === "enterprise" ? draft.protocol : "imap";
    const resolvedHost = draft.imapHost.trim() || preset.host;
    if (!resolvedHost) {
      setFormTip(null);
      setFormError(
        resolvedProtocol === "exchange"
          ? "请填写 Exchange 服务器地址（如 mail.company.com）"
          : "请填写企业邮箱的 IMAP 主机地址（如 mail.company.com）",
      );
      return;
    }
    // 敏感字段先取快照再立即清空 state，绝不回显、绝不写入日志或提示文案
    const secretCandidate = draft.secret;
    const clientSecretCandidate = draft.oauthClientSecret;
    setDraft((previous) => ({ ...previous, secret: "", oauthClientSecret: "" }));
    setFormBusy(true);
    setFormError(null);
    setFormTip(null);
    try {
      const loginName = draft.username.trim() || email;
      const defaultPort = resolvedProtocol === "exchange" ? 443 : preset.port;
      const input: MailAccountInput = {
        id: draft.editingId,
        provider: draft.provider,
        protocol: resolvedProtocol,
        label: draft.label.trim() || email,
        email,
        username: loginName,
        imapHost: resolvedHost,
        imapPort:
          Number.isFinite(draft.imapPort) && draft.imapPort > 0
            ? Math.round(draft.imapPort)
            : defaultPort,
        tlsMode:
          resolvedProtocol === "exchange"
            ? draft.tlsMode === "ssl_no_host"
              ? "ssl_no_host"
              : "ssl"
            : draft.tlsMode,
        authType: draft.authType,
        webmailUrl: draft.webmailUrl.trim() || preset.webmailUrl || inferWebmailFromEmail(email),
        color: draft.color,
        enabled: draft.enabled,
        secret: secretCandidate ? secretCandidate : null,
        oauthClientId:
          draft.authType === "oauth2" && draft.oauthClientId.trim()
            ? draft.oauthClientId.trim()
            : null,
        oauthClientSecret:
          draft.authType === "oauth2" && clientSecretCandidate
            ? clientSecretCandidate
            : null,
      };
      const saved = await upsertMailAccount(input);
      if (!draft.editingId && draft.provider === "gmail" && draft.authType === "oauth2") {
        // 新建 Gmail OAuth2 账号后留在编辑弹窗，便于直接点击「Gmail 授权」
        setDraft((previous) => ({
          ...previous,
          editingId: saved?.id ?? previous.editingId,
        }));
        setAccountFormMode("edit");
        setFormTip("账号已保存，请点击下方「Gmail 授权」在浏览器中完成授权");
      } else {
        const wasEditing = Boolean(draft.editingId);
        setAccountFormMode(null);
        setDraft(createMailFormDraft(draft.provider, resolvedProtocol));
        setFormTip(wasEditing ? "账号已更新" : "账号已保存");
      }
      setPendingDeleteId(null);
      await refreshRef.current();
    } catch (err) {
      setFormError(errorText(err, "保存邮箱账号失败"));
    } finally {
      setFormBusy(false);
    }
  };

  const handleTestConnection = async () => {
    const secretCandidate = draft.secret.trim();
    // 未保存账号也可用表单里的授权码直接测试（不落库、不写保险箱）
    const testDraft = !draft.editingId;
    const resolvedProtocol: MailAccountProtocol =
      draft.provider === "enterprise" ? draft.protocol : "imap";
    if (testDraft && !secretCandidate) {
      setFormTip(null);
      setFormError("请先填写密码 / 授权码，或保存账号后再测试连接");
      return;
    }
    if (testDraft && !(draft.imapHost.trim() || PROVIDER_PRESETS[draft.provider].host)) {
      setFormTip(null);
      setFormError(
        resolvedProtocol === "exchange"
          ? "请先填写 Exchange 服务器地址再测试连接"
          : "请先填写企业邮箱的 IMAP 主机地址再测试连接",
      );
      return;
    }
    setTestBusy(true);
    setFormError(null);
    setFormTip(null);
    try {
      const draftPayload: MailConnectionDraft | null = {
        provider: draft.provider,
        protocol: resolvedProtocol,
        email: draft.email.trim(),
        username: draft.username.trim() || draft.email.trim(),
        imapHost: draft.imapHost.trim(),
        imapPort: Number(draft.imapPort) || null,
        tlsMode:
          resolvedProtocol === "exchange"
            ? draft.tlsMode === "ssl_no_host"
              ? "ssl_no_host"
              : "ssl"
            : draft.tlsMode,
        authType: draft.authType,
        secret: secretCandidate || null,
      };
      const result = await testMailConnection(
        draft.editingId ?? null,
        draftPayload,
      );
      setFormTip(result ? `连接正常：${result}` : "连接测试通过");
    } catch (err) {
      setFormError(errorText(err, "连接测试失败"));
    } finally {
      setTestBusy(false);
    }
  };

  const handleGmailAuthorize = async () => {
    if (!draft.editingId) {
      setFormError("请先保存 Gmail 账号后再授权");
      return;
    }
    const clientId = draft.oauthClientId.trim();
    const clientSecretCandidate = draft.oauthClientSecret;
    setDraft((previous) => ({ ...previous, oauthClientSecret: "" }));
    setOauthBusy(true);
    setFormError(null);
    setFormTip(null);
    try {
      const result = await startGmailOAuth(
        draft.editingId,
        clientId,
        clientSecretCandidate || null,
      );
      if (result && result.email) {
        setDraft((previous) => ({
          ...previous,
          email: result.email,
          label: previous.label || result.email,
        }));
      }
      await refreshRef.current();
      setFormTip(
        result && (result.authorized || result.email)
          ? "Gmail 授权已完成，可点「测试连接」验证收发信"
          : "授权未完成",
      );
    } catch (err) {
      setFormError(errorText(err, "Gmail 授权失败"));
    } finally {
      setOauthBusy(false);
    }
  };

  const handleDeleteAccount = async (accountId: string) => {
    setFormError(null);
    setFormTip(null);
    try {
      await deleteMailAccount(accountId);
      if (draft.editingId === accountId) {
        setDraft(createMailFormDraft("qq"));
      }
      setPendingDeleteId(null);
      setSelectedAccountId((previous) => (previous === accountId ? null : previous));
      await refreshRef.current();
    } catch (err) {
      setFormError(errorText(err, "删除邮箱账号失败"));
    }
  };

  /** 关闭设置弹窗时一并收起表单、彻底重置编辑草稿与敏感字段，避免下次误在旧账号上继续编辑 */
  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    setAccountFormMode(null);
    setDraft(createMailFormDraft("qq"));
    setFormError(null);
    setFormTip(null);
    setPendingDeleteId(null);
  }, []);

  /* ---------- 渲染片段 ---------- */

  const renderMessageItem = (message: MailMessageHeader, showAccountBadge: boolean) => {
    const account = accountsById[message.accountId];
    const isSentView = (message.folder ?? activeFolderRef.current) === "sent";
    const personRaw = isSentView
      ? message.recipients || "(未填收件人)"
      : message.sender;
    const person = splitSender(personRaw);
    const displayPerson = isSentView ? `收件人：${person.name}` : person.name;
    const showUnreadMark = !isSentView && !message.seen;
    const rowRgb = resolveMailRowRgb(account?.colorHex);
    return (
      <div
        key={`${message.accountId}-${message.folder ?? "inbox"}-${message.uid}`}
        data-testid={`mail-item-${message.accountId}-${message.uid}`}
        role="button"
        tabIndex={0}
        style={{ "--tile-rgb": rowRgb } as CSSProperties}
        onClick={() => void handleOpenDetail(message)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            void handleOpenDetail(message);
          }
        }}
        className="group relative w-full cursor-pointer rounded-xl px-2 py-2 text-left td-surface-row td-surface-row-subtle"
      >
        {showUnreadMark && (
          <span
            aria-hidden="true"
            className="absolute left-0 top-2 bottom-2 w-[2px] rounded-full"
            style={{ backgroundColor: "var(--td-accent)" }}
          />
        )}
        <div className="flex items-start gap-2 pl-1.5">
          <ContactAvatar name={person.name} email={person.email} size={26} />
          <div className={`min-w-0 flex-1 ${isSentView ? "pr-6 group-hover:pr-8" : "pr-10 group-hover:pr-12"}`}>
            <div className="flex items-baseline justify-between gap-2">
              <span
                className={`truncate text-[0.78125rem] ${
                  showUnreadMark ? "font-semibold" : "font-medium"
                } text-[var(--td-text-primary)]`}
              >
                {displayPerson}
              </span>
              <span className="shrink-0 text-[0.625rem] text-[var(--td-text-muted)]">
                {message.dateDisplay}
              </span>
            </div>
            <div
              className={`mt-0.5 truncate text-[0.75rem] ${
                showUnreadMark
                  ? "font-semibold text-[var(--td-text-primary)]"
                  : "text-[var(--td-text-muted)]"
              }`}
            >
              {message.subject || "(无主题)"}
            </div>
            {message.snippet && (
              <div className="mt-0.5 truncate text-[0.6875rem] text-[var(--td-text-muted)]">
                {message.snippet}
              </div>
            )}
            {showAccountBadge && account && (
              <span
                data-testid={`mail-account-badge-${account.id}`}
                className="mt-1 inline-flex items-center rounded-md px-1.5 py-0.5 text-[0.625rem] font-medium text-white"
                style={{ backgroundColor: account.colorHex }}
              >
                {account.label}
              </span>
            )}
          </div>
        </div>

        {/* 悬停操作：收件箱提供「标已读 / 回复 / 网页打开」，已发送提供「网页打开」；桌面态不占位，避免列表跳动 */}
        <div
          className="absolute right-1 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 rounded-lg px-0.5 py-0.5 group-hover:flex"
          style={{ backgroundColor: "var(--td-card-bg)" }}
        >
          {!isSentView && (
            <>
              <button
                type="button"
                data-testid={`mail-row-seen-${message.accountId}-${message.uid}`}
                title={message.seen ? "标为未读" : "标为已读"}
                aria-label={message.seen ? "标为未读" : "标为已读"}
                onClick={(event) => {
                  event.stopPropagation();
                  void handleToggleSeenRow(message);
                }}
                className="flex h-5 w-5 items-center justify-center rounded-md text-[var(--td-text-muted)] hover:td-surface-hover hover:text-[var(--td-text-primary)]"
              >
                {message.seen ? <Mail size={12} /> : <MailOpen size={12} />}
              </button>
              <button
                type="button"
                data-testid={`mail-row-reply-${message.accountId}-${message.uid}`}
                title="回复"
                aria-label="回复"
                onClick={(event) => {
                  event.stopPropagation();
                  void handleReplyFromRow(message);
                }}
                className="flex h-5 w-5 items-center justify-center rounded-md text-[var(--td-text-muted)] hover:td-surface-hover hover:text-[var(--td-text-primary)]"
              >
                <Reply size={12} />
              </button>
            </>
          )}
          <button
            type="button"
            data-testid={`mail-row-forward-${message.accountId}-${message.uid}`}
            title="转发"
            aria-label="转发"
            disabled={forwardBusyKey === `row:${message.accountId}:${message.uid}`}
            onClick={(event) => {
              event.stopPropagation();
              void handleForwardFromRow(message);
            }}
            className="flex h-5 w-5 items-center justify-center rounded-md text-[var(--td-text-muted)] hover:td-surface-hover hover:text-[var(--td-text-primary)] disabled:opacity-50"
          >
            <Forward size={12} />
          </button>
          <button
            type="button"
            data-testid={`mail-row-webmail-${message.accountId}-${message.uid}`}
            title="在网页端打开"
            aria-label="在网页端打开"
            onClick={(event) => {
              event.stopPropagation();
              void handleOpenWebmail(account);
            }}
            className="flex h-5 w-5 items-center justify-center rounded-md text-[var(--td-text-muted)] hover:td-surface-hover hover:text-[var(--td-text-primary)]"
          >
            <ExternalLink size={12} />
          </button>
        </div>
      </div>
    );
  };

  const renderAccountTabs = (showUnreadCount: boolean) => (
    <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
      <button
        type="button"
        data-testid="mail-account-tab-all"
        onClick={() => setSelectedAccountId(null)}
        {...tabProps(activeAccountId === null)}
      >
        全部账号
      </button>
      {overview.accounts.map((account) => {
        const accountActive = activeAccountId === account.id;
        return (
          <button
            key={account.id}
            type="button"
            data-testid={`mail-account-tab-${account.id}`}
            onClick={() => setSelectedAccountId(account.id)}
            {...tabProps(accountActive)}
            title={account.email}
          >
            <span className="inline-flex items-center gap-1">
              <span
                aria-hidden="true"
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ backgroundColor: account.colorHex }}
              />
              <span className="max-w-[72px] truncate align-middle">{account.label}</span>
              <AccountProtocolBadge account={account} />
              {showUnreadCount && account.unreadCount > 0 && (
                <span
                  data-testid={`mail-account-unread-${account.id}`}
                  className="text-[0.625rem] font-semibold"
                  style={{ color: accountActive ? "#ffffff" : "var(--td-accent)" }}
                >
                  {account.unreadCount}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );

  const renderGroupedList = () => (
    <div className="space-y-1.5">
      {overview.accounts.map((account) => {
        const collapsed = Boolean(collapsedGroups[account.id]);
        const accountMessages = messagesByAccount[account.id] ?? [];
        return (
          <div key={account.id} data-testid={`mail-group-${account.id}`}>
            <div className="flex items-center gap-1 px-0.5 py-0.5">
              <button
                type="button"
                onClick={() => toggleGroup(account.id)}
                aria-expanded={!collapsed}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                {collapsed ? (
                  <ChevronRight size={12} className="shrink-0 text-[var(--td-text-muted)]" />
                ) : (
                  <ChevronDown size={12} className="shrink-0 text-[var(--td-text-muted)]" />
                )}
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: account.colorHex }}
                />
                <span className="truncate text-[0.6875rem] font-semibold text-[var(--td-text-muted)]">
                  {account.label}
                </span>
                <span className="truncate text-[0.625rem] text-[var(--td-text-muted)]">
                  {PROVIDER_PRESETS[account.provider]?.label ?? account.provider}
                </span>
                <AccountProtocolBadge account={account} showLabel />
                {activeNav !== "sent" && account.unreadCount > 0 && (
                  <span
                    data-testid={`mail-group-unread-${account.id}`}
                    className="shrink-0 text-[0.625rem] font-semibold"
                    style={{ color: "var(--td-accent)" }}
                  >
                    {account.unreadCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                data-testid={`mail-group-webmail-${account.id}`}
                title="打开网页邮箱"
                aria-label="打开网页邮箱"
                onClick={(event) => {
                  event.stopPropagation();
                  void handleOpenWebmail(account);
                }}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[var(--td-text-muted)] hover:td-surface-hover hover:text-[var(--td-text-primary)]"
              >
                <ExternalLink size={11} />
              </button>
            </div>
            {!collapsed && (
              <div className="mt-1 space-y-1.5">
                {accountMessages.length === 0 ? (
                  <div className="py-2 text-center text-[0.625rem] text-[var(--td-text-muted)]">
                    该账号暂无缓存邮件
                  </div>
                ) : (
                  accountMessages.map((message) => renderMessageItem(message, false))
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  const renderMixedList = () => (
    <div className="space-y-1.5">
      {mixedMessages.map((message) => renderMessageItem(message, true))}
    </div>
  );

  const renderSingleAccountList = () => {
    if (!activeAccountId) {
      return null;
    }
    const accountMessages = messagesByAccount[activeAccountId] ?? [];
    if (accountMessages.length === 0) {
      return (
        <div className="py-4 text-center text-[0.6875rem] text-[var(--td-text-muted)]">
          该账号暂无缓存邮件
        </div>
      );
    }
    return (
      <div className="space-y-1.5">
        {accountMessages.map((message) => renderMessageItem(message, false))}
      </div>
    );
  };


  const filteredCardContacts = useMemo(
    () =>
      contactSearchQuery.trim()
        ? searchContacts(contacts, contactSearchQuery, 40)
        : [...contacts]
            .sort((left, right) => {
              const leftRecent = left.source === "history" ? 1 : 0;
              const rightRecent = right.source === "history" ? 1 : 0;
              if (rightRecent !== leftRecent) {
                return rightRecent - leftRecent;
              }
              return (left.displayName || left.email).localeCompare(
                right.displayName || right.email,
                "zh-Hans-CN",
              );
            })
            .slice(0, 40),
    [contacts, contactSearchQuery],
  );

  const renderBusinessNav = () => {
    const navItems: Array<{
      id: MailNavSection;
      label: string;
      icon: ReactNode;
      count?: number;
    }> = [
      {
        id: "inbox",
        label: "收件箱",
        icon: <Inbox size={11} />,
        count: overview.totalUnread > 0 ? overview.totalUnread : undefined,
      },
      {
        id: "sent",
        label: "已发送",
        icon: <Send size={11} />,
      },
      {
        id: "drafts",
        label: "草稿",
        icon: <FileText size={11} />,
        count: drafts.length > 0 ? drafts.length : undefined,
      },
      {
        id: "contacts",
        label: "通讯录",
        icon: <Users size={11} />,
      },
    ];

    return (
      <div
        data-testid="mail-business-nav"
        className="flex items-center justify-between gap-1.5"
      >
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            data-testid="mail-compose-open"
            title="写邮件"
            onClick={() => openComposeWindow({ mode: "new" })}
            className="inline-flex h-6 items-center gap-1 rounded-lg px-2 text-[0.6875rem] font-medium text-white shadow-sm shrink-0 hover:brightness-110 transition"
            style={{ backgroundColor: "var(--td-accent)" }}
          >
            <PenLine size={11} />
            <span>写邮件</span>
          </button>

          <button
            type="button"
            data-testid="mail-refresh"
            title={activeNav === "sent" ? "同步已发送" : "收件（同步最新邮件）"}
            aria-label={activeNav === "sent" ? "同步已发送" : "收件"}
            disabled={syncBusy}
            onClick={() => void handleSync(null)}
            className="td-surface-tab inline-flex h-6 items-center gap-1 rounded-lg px-2 text-[0.6875rem] font-medium shrink-0 disabled:opacity-60"
          >
            <RefreshCw size={11} className={syncBusy ? "animate-spin" : ""} />
            <span>{activeNav === "sent" ? "同步" : "收件"}</span>
          </button>
        </div>

        <div className="flex items-center gap-1 overflow-x-auto whitespace-nowrap">
          {navItems.map((item) => {
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`mail-nav-${item.id}`}
                data-active={active ? "true" : "false"}
                onClick={() => handleSelectNav(item.id)}
                className="td-surface-tab inline-flex h-6 items-center gap-1 rounded-md px-2 text-[0.6875rem] shrink-0"
              >
                {item.icon}
                <span>{item.label}</span>
                {item.count !== undefined && (
                  <span
                    className="td-tab-count rounded-full px-1 text-[0.625rem] font-semibold leading-tight"
                    style={
                      active
                        ? undefined
                        : {
                            backgroundColor:
                              "color-mix(in srgb, var(--td-accent) 14%, transparent)",
                            color: "var(--td-accent)",
                          }
                    }
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderDraftsView = () => {
    if (drafts.length === 0) {
      return (
        <div
          data-testid="mail-drafts-empty"
          className="rounded-xl px-3 py-6 border border-dashed td-border-soft td-surface-item text-center space-y-2"
        >
          <div className="text-[0.6875rem] text-[var(--td-text-muted)]">暂无本地草稿</div>
          <button
            type="button"
            onClick={() => openComposeWindow({ mode: "new" })}
            className={PRIMARY_BUTTON_CLASS}
          >
            新建邮件
          </button>
        </div>
      );
    }

    return (
      <div data-testid="mail-drafts-panel" className="space-y-1.5">
        {drafts.map((item) => {
          const account = accountsById[item.accountId];
          const recipientSummary = item.toAddrs.join(", ") || "未填收件人";
          const rowRgb = resolveMailRowRgb(account?.colorHex);
          return (
            <div
              key={item.id}
              data-testid={`mail-draft-open-${item.id}`}
              role="button"
              tabIndex={0}
              style={{ "--tile-rgb": rowRgb } as CSSProperties}
              onClick={() => openComposeWindow({ draft: item, mode: "draft" })}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  openComposeWindow({ draft: item, mode: "draft" });
                }
              }}
              className="group relative flex items-start justify-between gap-2 rounded-xl px-2.5 py-2 cursor-pointer td-surface-row td-card-item td-surface-row-subtle"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  {account && (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: account.colorHex }}
                    />
                  )}
                  <span className="truncate text-[0.75rem] font-semibold text-[var(--td-text-primary)]">
                    {item.subject || "(无主题)"}
                  </span>
                </div>
                <div className="truncate text-[0.6875rem] text-[var(--td-text-muted)]">
                  收件人：{recipientSummary}
                </div>
                {item.bodyText && (
                  <div className="truncate text-[0.625rem] text-[var(--td-text-muted)]">
                    {item.bodyText}
                  </div>
                )}
              </div>
              <button
                type="button"
                data-testid={`mail-draft-delete-${item.id}`}
                title="删除草稿"
                aria-label="删除草稿"
                onClick={(event) => {
                  event.stopPropagation();
                  void deleteMailDraft(item.id)
                    .then(() =>
                      setDrafts((previous) => previous.filter((draftItem) => draftItem.id !== item.id)),
                    )
                    .catch(() => undefined);
                }}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--td-text-muted)] hover:td-surface-hover hover:text-[var(--td-danger)]"
              >
                <Trash2 size={12} />
              </button>
            </div>
          );
        })}
      </div>
    );
  };

  const renderContactsView = () => {
    const targetAccountId = contactsAccountId ?? overview.accounts[0]?.id ?? "";
    return (
      <div data-testid="mail-contacts-view" className="space-y-1.5">
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1 min-w-0">
            <Search
              size={12}
              className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--td-text-muted)]"
            />
            <input
              type="text"
              data-testid="mail-contacts-search"
              value={contactSearchQuery}
              onChange={(event) => setContactSearchQuery(event.target.value)}
              placeholder="搜索姓名、邮箱或部门..."
              className={`${INPUT_CLASS} pl-6`}
            />
          </div>
          {overview.accounts.length > 1 && (
            <select
              aria-label="切换通讯录账号"
              value={targetAccountId}
              onChange={(event) => setSelectedAccountId(event.target.value)}
              className="rounded-lg px-2 py-1 text-[0.6875rem] border td-border-soft td-input-surface text-[var(--td-text-primary)] outline-none max-w-[110px]"
            >
              {overview.accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.label}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => openSettings("contacts")}
            className={`${SMALL_BUTTON_CLASS} shrink-0`}
          >
            同步配置
          </button>
        </div>

        {filteredCardContacts.length === 0 ? (
          <div className="rounded-xl px-3 py-5 border border-dashed td-border-soft td-surface-item text-center text-[0.6875rem] text-[var(--td-text-muted)]">
            {contacts.length === 0
              ? "暂无缓存联系人，可点击右侧「同步配置」拉取企业通讯录"
              : "未找到匹配的联系人"}
          </div>
        ) : (
          <div className="space-y-1">
            {filteredCardContacts.map((contact) => (
              <button
                key={contact.id}
                type="button"
                data-testid={`mail-contact-quick-compose-${contact.email}`}
                style={
                  {
                    "--tile-rgb": resolveMailRowRgb(
                      accountsById[targetAccountId]?.colorHex,
                    ),
                  } as CSSProperties
                }
                onClick={() =>
                  openComposeWindow({
                    mode: "new",
                    draft: {
                      id: "",
                      accountId: targetAccountId,
                      toAddrs: [contact.email],
                      ccAddrs: [],
                      bccAddrs: [],
                      subject: "",
                      bodyHtml: "",
                      bodyText: "",
                      createdAt: 0,
                      updatedAt: 0,
                    },
                  })
                }
                className="w-full flex items-center gap-2 rounded-xl px-2 py-1.5 text-left td-surface-row td-surface-row-subtle td-row-pressable"
              >
                <ContactAvatar
                  name={contact.displayName || contact.email}
                  email={contact.email}
                  size={24}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-[0.75rem] font-medium text-[var(--td-text-primary)]">
                      {contact.displayName || contact.email}
                    </span>
                    {contact.department && (
                      <span className="shrink-0 text-[0.625rem] text-[var(--td-text-muted)] truncate max-w-[100px]">
                        {contact.department}
                      </span>
                    )}
                  </div>
                  <div className="truncate text-[0.625rem] text-[var(--td-text-muted)]">
                    {contact.email}
                  </div>
                </div>
                <PenLine size={11} className="shrink-0 text-[var(--td-accent)]" />
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderAccountErrorBanners = () => {
    const scopeAccounts = activeAccountId
      ? overview.accounts.filter((account) => account.id === activeAccountId)
      : overview.accounts;
    const failedAccounts = scopeAccounts.filter(
      (account) => Boolean(account.lastError && account.lastError.trim()),
    );
    if (failedAccounts.length === 0) {
      return null;
    }
    return (
      <div data-testid="mail-account-error-banner" className="space-y-1">
        {failedAccounts.map((account) => (
          <div
            key={account.id}
            className="flex items-start justify-between gap-2 rounded-lg px-2 py-1.5 td-error-surface text-[0.625rem]"
          >
            <div className="min-w-0 flex-1 break-words leading-relaxed">
              <span className="font-semibold">{account.label} 同步失败：</span>
              <span>{account.lastError}</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                disabled={syncBusy}
                onClick={() => void handleSync(account.id)}
                className="px-1.5 py-0.5 rounded td-surface-hover text-[0.625rem] font-medium disabled:opacity-60"
              >
                重试
              </button>
              <button
                type="button"
                onClick={() => {
                  handleEditAccount(account);
                  setSettingsOpen(true);
                }}
                className="px-1.5 py-0.5 rounded td-surface-hover text-[0.625rem] font-medium"
              >
                设置
              </button>
            </div>
          </div>
        ))}
      </div>
    );
  };

  const renderContent = () => {
    if (overview.locked) {
      return (
        <div
          data-testid="mail-locked"
          className="rounded-xl px-2.5 py-3 border td-border-soft td-surface-item space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold">🔒 邮箱已锁定</div>
            <button
              type="button"
              data-testid="mail-refresh"
              title="重试收件同步"
              aria-label="重试收件同步"
              disabled={syncBusy}
              onClick={() => void handleSync(null)}
              className={`${SMALL_BUTTON_CLASS} inline-flex items-center gap-1`}
            >
              <RefreshCw size={11} className={syncBusy ? "animate-spin" : ""} />
              <span>重试收件</span>
            </button>
          </div>
          <p className="text-[0.625rem] leading-relaxed text-[var(--td-text-muted)]">
            {overview.lockedReason || "请先在保险箱解锁后再同步邮件"}
          </p>
        </div>
      );
    }

    if (overview.accounts.length === 0) {
      return (
        <button
          type="button"
          data-testid="mail-empty-bind"
          onClick={() => openSettings("accounts")}
          className="td-surface-row w-full rounded-xl px-3 py-6 text-center space-y-1"
        >
          <div className="text-xs font-semibold text-[var(--td-text-primary)]">
            尚未绑定邮箱
          </div>
          <p className="text-[0.625rem] leading-relaxed text-[var(--td-text-muted)]">
            点击绑定 QQ / 163 / 企业邮箱或 Gmail，统一聚合未读邮件
          </p>
        </button>
      );
    }

    return (
      <div className="space-y-1.5">
        {renderBusinessNav()}
        {activeNav === "drafts" ? (
          renderDraftsView()
        ) : activeNav === "contacts" ? (
          renderContactsView()
        ) : (
          <>
            {renderAccountTabs(activeNav === "inbox")}
            {renderAccountErrorBanners()}
            {overview.messages.length === 0 ? (
              <button
                type="button"
                data-testid="mail-empty-sync"
                onClick={() => void handleSync(null)}
                className="td-surface-row w-full rounded-xl px-3 py-5 text-[0.6875rem] text-[var(--td-text-muted)]"
              >
                {activeNav === "sent"
                  ? "暂无已发送邮件，点击同步服务端已发送"
                  : "暂无缓存邮件，点击刷新同步"}
              </button>
            ) : activeAccountId ? (
              renderSingleAccountList()
            ) : mailConfig.allAccountsLayout === "mixed" ? (
              renderMixedList()
            ) : (
              renderGroupedList()
            )}
          </>
        )}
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
        shell={presentation.shell}
        hitShape={presentation.hitShape}
        dragMode={presentation.dragMode}
        resizable={presentation.resizable}
        onMoveInDrawer={onMoveInDrawer}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
        extraHeaderActions={
          <>
            {overview.totalUnread > 0 && (
              <span
                data-testid="mail-unread-badge"
                title={`${overview.totalUnread} 封未读邮件`}
                className="h-[18px] min-w-[18px] px-1.5 inline-flex items-center justify-center rounded-full text-[0.625rem] font-semibold shrink-0"
                style={{
                  backgroundColor: "color-mix(in srgb, var(--td-accent) 12%, transparent)",
                  color: "var(--td-accent)",
                }}
              >
                {overview.totalUnread}
              </span>
            )}
            <button
              type="button"
              data-testid="mail-config"
              title="邮箱账户与卡片配置"
              aria-label="邮箱账户与卡片配置"
              onClick={(event) => {
                event.stopPropagation();
                openSettings("accounts");
              }}
              className={HEADER_BUTTON_CLASS}
            >
              <Settings size={13} />
            </button>
          </>
        }
      >
        {isCompactPill ? (
          <CompactMailPill
            totalUnread={overview.totalUnread}
            onToggle={() => {
              const next = !compactMailboxOpen;
              setCompactMailboxOpen(next);
              if (next && autoSyncMinutesRef.current > 0 && missedAutoSyncRef.current) {
                missedAutoSyncRef.current = false;
                initialAutoSyncDoneRef.current = true;
                void handleSyncRef.current(null);
              }
            }}
            onCompose={() =>
              openComposeWindow({
                draft: null,
                mode: "new",
              })
            }
          />
        ) : (
          <div className="space-y-2">
            {errorTip && (
              <div className="px-2 py-1 rounded-lg td-error-surface text-[0.625rem] break-words">
                {errorTip}
              </div>
            )}
            {sendTip && (
              <div
                className="px-2 py-1 rounded-lg td-success-surface text-[0.625rem] break-words"
                data-testid="mail-send-tip"
              >
                {sendTip}
              </div>
            )}
            {renderContent()}
          </div>
        )}
      </CardShell>

      {/* 主题 D 紧凑胶囊点击后展开的完整邮箱浮层：复用 renderContent，保证与标准卡功能一致 */}
      {isCompactPill && compactMailboxOpen && (
        <ModalPortal>
          <div
            data-testid="mail-compact-popover"
            data-hit-region="modal"
            onClick={() => setCompactMailboxOpen(false)}
            className="fixed inset-0 z-50 flex items-center justify-center td-backdrop p-4"
          >
            <div
              data-testid="mail-compact-mailbox"
              onClick={(event) => event.stopPropagation()}
              className="w-full max-w-lg max-h-[78vh] rounded-2xl border td-border-soft td-modal-surface shadow-2xl flex flex-col text-xs text-[var(--td-text-primary)]"
            >
              <div className="flex items-center justify-between gap-2 px-4 py-3 border-b td-border-soft shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-6 h-6 rounded-lg text-[var(--td-accent)] flex items-center justify-center shrink-0"
                    style={{ backgroundColor: "rgba(56, 189, 248, 0.16)" }}
                  >
                    <Mail size={14} />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold truncate">邮箱聚合</h3>
                    <p className="text-[0.625rem] text-[var(--td-text-muted)] truncate">
                      收件箱 · 已发送 · 草稿 · 通讯录
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    data-testid="mail-compact-config"
                    title="账户与签名设置"
                    aria-label="账户与签名设置"
                    onClick={() => openSettings("accounts")}
                    className="w-7 h-7 rounded-lg hover:td-surface-hover flex items-center justify-center"
                  >
                    <Settings size={13} />
                  </button>
                  <button
                    type="button"
                    aria-label="关闭"
                    title="关闭"
                    onClick={() => setCompactMailboxOpen(false)}
                    className="w-7 h-7 rounded-lg hover:td-surface-hover flex items-center justify-center text-sm"
                  >
                    ×
                  </button>
                </div>
              </div>
              <div className="p-4 space-y-2 overflow-y-auto min-h-0">
                {errorTip && (
                  <div className="px-2 py-1 rounded-lg td-error-surface text-[0.625rem] break-words">
                    {errorTip}
                  </div>
                )}
                {sendTip && (
                  <div
                    className="px-2 py-1 rounded-lg td-success-surface text-[0.625rem] break-words"
                    data-testid="mail-send-tip"
                  >
                    {sendTip}
                  </div>
                )}
                {renderContent()}
              </div>
            </div>
          </div>
        </ModalPortal>
      )}

      {settingsOpen && (
        <ModalPortal>
          <div
            data-testid="mail-account-manage"
            data-hit-region="modal"
            onClick={() => {
              if (accountFormMode === null) {
                closeSettings();
              }
            }}
            className="fixed inset-0 z-50 flex items-center justify-center td-backdrop p-4"
          >
          <div
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-xl max-h-[85vh] overflow-y-auto rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 space-y-3 text-xs text-[var(--td-text-primary)]"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold">邮箱卡片设置</h3>
                <p className="text-[0.625rem] text-[var(--td-text-muted)]">
                  账户凭据仅单向上行写入本地加密保险箱，界面与日志永不回显
                </p>
              </div>
              <button
                type="button"
                onClick={closeSettings}
                className="w-6 h-6 rounded-lg hover:td-surface-hover"
              >
                ×
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="mail-settings-tab-accounts"
                onClick={() => setSettingsTab("accounts")}
                {...tabProps(settingsTab === "accounts")}
              >
                账户管理
              </button>
              <button
                type="button"
                data-testid="mail-settings-tab-card"
                onClick={() => setSettingsTab("card")}
                {...tabProps(settingsTab === "card")}
              >
                卡片配置
              </button>
              <button
                type="button"
                data-testid="mail-settings-tab-contacts"
                onClick={() => setSettingsTab("contacts")}
                {...tabProps(settingsTab === "contacts")}
              >
                通讯录
              </button>
              <button
                type="button"
                data-testid="mail-settings-tab-signature"
                onClick={() => setSettingsTab("signature")}
                {...tabProps(settingsTab === "signature")}
              >
                签名
              </button>
            </div>

            {settingsTab === "signature" ? (
              <SignaturePanel
                accounts={overview.accounts}
                defaultAccountId={selectedAccountId ?? overview.accounts[0]?.id ?? null}
              />
            ) : settingsTab === "contacts" ? (
              <ContactsPanel
                accounts={overview.accounts}
                defaultAccountId={selectedAccountId ?? overview.accounts[0]?.id ?? null}
              />
            ) : settingsTab === "card" ? (
              <div className="space-y-3">
                <label className="block text-[0.6875rem] space-y-1">
                  <span className="text-[var(--td-text-muted)]">每账号拉取条数</span>
                  <select
                    data-testid="mail-fetch-limit"
                    value={String(fetchLimit)}
                    onChange={(event) =>
                      handleApplyConfig({ fetchLimit: Number(event.target.value) })
                    }
                    className={INPUT_CLASS}
                  >
                    {fetchLimitOptions.map((limit) => (
                      <option key={limit} value={String(limit)}>
                        {limit} 封
                      </option>
                    ))}
                  </select>
                </label>

                <div className="space-y-1">
                  <div className="text-[0.6875rem] text-[var(--td-text-muted)]">
                    「全部账号」展示模式
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="mail-layout-grouped"
                      onClick={() =>
                        handleApplyConfig({ allAccountsLayout: "grouped" })
                      }
                      {...tabProps(mailConfig.allAccountsLayout === "grouped")}
                    >
                      按账号分段
                    </button>
                    <button
                      type="button"
                      data-testid="mail-layout-mixed"
                      onClick={() => handleApplyConfig({ allAccountsLayout: "mixed" })}
                      {...tabProps(mailConfig.allAccountsLayout === "mixed")}
                    >
                      按时间混排
                    </button>
                  </div>
                </div>

                <label className="block text-[0.6875rem] space-y-1">
                  <span className="text-[var(--td-text-muted)]">自动同步频率</span>
                  <select
                    data-testid="mail-auto-sync"
                    value={String(autoSyncMinutes)}
                    onChange={(event) =>
                      handleApplyConfig({ autoSyncMinutes: Number(event.target.value) })
                    }
                    className={INPUT_CLASS}
                  >
                    <option value="0">仅手动同步</option>
                    <option value="5">每 5 分钟</option>
                    <option value="15">每 15 分钟</option>
                    <option value="30">每 30 分钟</option>
                  </select>
                </label>

                <div className="space-y-1">
                  <label
                    htmlFor="mail-attachment-download-dir-input"
                    className="block text-[0.6875rem] text-[var(--td-text-muted)]"
                  >
                    邮箱附件下载位置
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      id="mail-attachment-download-dir-input"
                      data-testid="mail-attachment-download-dir"
                      type="text"
                      value={downloadDirDraft}
                      placeholder="未设置（初次下载时弹框选择）"
                      onChange={(event) => setDownloadDirDraft(event.target.value)}
                      onBlur={() => {
                        const trimmed = downloadDirDraft.trim();
                        if (trimmed !== mailConfig.attachmentDownloadDir) {
                          handleApplyConfig({ attachmentDownloadDir: trimmed });
                        }
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          const trimmed = downloadDirDraft.trim();
                          if (trimmed !== mailConfig.attachmentDownloadDir) {
                            handleApplyConfig({ attachmentDownloadDir: trimmed });
                          }
                        }
                      }}
                      className={`${INPUT_CLASS} flex-1 min-w-0`}
                    />
                    <button
                      type="button"
                      data-testid="mail-pick-download-dir"
                      disabled={pickingSettingsDownloadDir}
                      onClick={() => void handlePickSettingsDownloadDir()}
                      className={`${SMALL_BUTTON_CLASS} shrink-0 inline-flex items-center gap-1`}
                    >
                      {pickingSettingsDownloadDir ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <FolderOpen size={11} />
                      )}
                      选择文件夹
                    </button>
                    {mailConfig.attachmentDownloadDir && (
                      <>
                        <button
                          type="button"
                          data-testid="mail-open-download-dir"
                          onClick={() =>
                            void openFolderOrTerminal(mailConfig.attachmentDownloadDir, false).catch(
                              (err) => setErrorTip(errorText(err, "打开附件下载目录失败")),
                            )
                          }
                          className={`${SMALL_BUTTON_CLASS} shrink-0`}
                        >
                          打开
                        </button>
                        <button
                          type="button"
                          data-testid="mail-clear-download-dir"
                          onClick={() => handleApplyConfig({ attachmentDownloadDir: "" })}
                          className={`${SMALL_BUTTON_CLASS} shrink-0`}
                        >
                          清除
                        </button>
                      </>
                    )}
                  </div>
                </div>

                <p className="text-[0.625rem] leading-relaxed text-[var(--td-text-muted)]">
                  留空时下载附件会弹窗询问保存位置；配置修改后自动保存。
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {accountFormMode === null && (formError || formTip) && (
                  <div className="space-y-1">
                    {formError && (
                      <div className="px-2 py-1 rounded-lg td-error-surface text-[0.625rem] break-words">
                        {formError}
                      </div>
                    )}
                    {formTip && (
                      <div className="px-2 py-1 rounded-lg td-success-surface text-[0.625rem] break-words">
                        {formTip}
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[0.6875rem] font-semibold text-[var(--td-text-muted)]">
                      已绑定账号（{overview.accounts.length}）
                    </div>
                    <button
                      type="button"
                      data-testid="mail-account-create"
                      onClick={handleStartCreateAccount}
                      className={PRIMARY_BUTTON_CLASS}
                    >
                      + 新增邮箱账号
                    </button>
                  </div>
                  {overview.accounts.length === 0 ? (
                    <div className="rounded-xl px-2.5 py-5 text-center text-[0.625rem] text-[var(--td-text-muted)] td-surface-item border td-border-soft">
                      还没有绑定任何邮箱账号，请点击右上角「+ 新增邮箱账号」绑定
                    </div>
                  ) : (
                    overview.accounts.map((account) => (
                      <div
                        key={account.id}
                        data-testid={`mail-manage-row-${account.id}`}
                        className="rounded-xl px-2.5 py-2 td-surface-item border td-border-soft space-y-1"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            aria-hidden="true"
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: account.colorHex }}
                          />
                          <span className="text-xs font-medium truncate">
                            {account.label}
                          </span>
                          <span className="text-[0.625rem] truncate text-[var(--td-text-muted)]">
                            {account.email}
                          </span>
                          <AccountProtocolBadge account={account} showLabel />
                          {!account.enabled && (
                            <span className="text-[0.625rem] px-1 rounded td-surface-hover text-[var(--td-text-muted)] shrink-0">
                              已停用
                            </span>
                          )}
                        </div>
                        <div className="text-[0.625rem] truncate text-[var(--td-text-muted)]">
                          {PROVIDER_PRESETS[account.provider]?.label ?? account.provider} ·{" "}
                          {account.provider === "gmail" && account.authType === "oauth2" ? (
                            <>Gmail API · HTTPS 443</>
                          ) : (
                            <>
                              {account.protocol === "exchange" ? "Exchange EWS" : "IMAP"} ·{" "}
                              {account.imapHost}:{account.imapPort} ·{" "}
                              {account.protocol === "exchange"
                                ? account.tlsMode === "ssl_no_host"
                                  ? "https (忽略证书域名)"
                                  : "https"
                                : account.tlsMode}
                            </>
                          )}
                        </div>
                        {account.lastError && (
                          <div className="text-[0.625rem] break-words text-[var(--td-danger)]">
                            {account.lastError}
                          </div>
                        )}
                        <div className="flex items-center gap-1.5 pt-0.5">
                          <button
                            type="button"
                            data-testid={`mail-account-edit-${account.id}`}
                            onClick={() => handleEditAccount(account)}
                            className={SMALL_BUTTON_CLASS}
                          >
                            编辑
                          </button>
                          {pendingDeleteId === account.id ? (
                            <>
                              <button
                                type="button"
                                data-testid={`mail-account-delete-confirm-${account.id}`}
                                onClick={() => void handleDeleteAccount(account.id)}
                                className="px-2 py-1 rounded-md td-danger-badge text-[0.625rem] font-medium"
                              >
                                确认删除
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingDeleteId(null)}
                                className={SMALL_BUTTON_CLASS}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              data-testid={`mail-account-delete-${account.id}`}
                              onClick={() => setPendingDeleteId(account.id)}
                              className="px-2 py-1 rounded-md td-error-surface text-[0.625rem] font-medium hover:brightness-110"
                            >
                              删除
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
        </ModalPortal>
      )}

      {settingsOpen && accountFormMode !== null && (
        <ModalPortal>
          <div
            data-testid="mail-account-editor-modal"
            data-hit-region="modal"
            className="fixed inset-0 z-[60] flex items-center justify-center td-backdrop p-4"
          >
            <div
              onClick={(event) => event.stopPropagation()}
              className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 space-y-3 text-xs text-[var(--td-text-primary)]"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold">
                    {draft.editingId ? "编辑邮箱账号" : "新增邮箱账号"}
                  </h4>
                  <p className="text-[0.625rem] text-[var(--td-text-muted)]">
                    凭据单向加密写入保险箱；填写期间点击外部不会关闭，请手动保存或取消
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="mail-account-editor-close"
                  aria-label="关闭账号编辑弹窗"
                  onClick={resetAccountForm}
                  className="w-6 h-6 rounded-lg hover:td-surface-hover"
                >
                  ×
                </button>
              </div>

              {(formError || formTip) && (
                <div className="space-y-1">
                  {formError && (
                    <div className="px-2 py-1 rounded-lg td-error-surface text-[0.625rem] break-words">
                      {formError}
                    </div>
                  )}
                  {formTip && (
                    <div className="px-2 py-1 rounded-lg td-success-surface text-[0.625rem] break-words">
                      {formTip}
                    </div>
                  )}
                </div>
              )}

              <form
                data-testid="mail-account-form"
                onSubmit={handleSubmitAccount}
                className="space-y-1.5"
              >

                  <label className="block text-[0.625rem] space-y-0.5">
                    <span className="text-[var(--td-text-muted)]">服务商</span>
                    <select
                      data-testid="mail-provider-select"
                      value={draft.provider}
                      onChange={(event) =>
                        handleProviderChange(event.target.value as MailProviderId)
                      }
                      className={INPUT_CLASS}
                    >
                      {PROVIDER_IDS.map((providerId) => (
                        <option key={providerId} value={providerId}>
                          {PROVIDER_PRESETS[providerId].label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="block text-[0.625rem] space-y-0.5">
                    <span className="text-[var(--td-text-muted)]">别名</span>
                    <input
                      type="text"
                      data-testid="mail-label-input"
                      value={draft.label}
                      onChange={(event) =>
                        setDraft((previous) => ({
                          ...previous,
                          label: event.target.value,
                        }))
                      }
                      placeholder="例如：公司邮箱"
                      className={INPUT_CLASS}
                    />
                  </label>

                  <label className="block text-[0.625rem] space-y-0.5">
                    <span className="text-[var(--td-text-muted)]">邮箱地址</span>
                    <input
                      type="email"
                      data-testid="mail-email-input"
                      value={draft.email}
                      onChange={(event) =>
                        setDraft((previous) => ({
                          ...previous,
                          email: event.target.value,
                        }))
                      }
                      placeholder="name@example.com"
                      autoComplete="off"
                      className={INPUT_CLASS}
                    />
                  </label>

                  {!(draft.provider === "gmail" && draft.authType === "oauth2") && (
                    <label className="block text-[0.625rem] space-y-0.5">
                      <span className="text-[var(--td-text-muted)]">
                        {draft.provider === "qq"
                          ? "16 位 IMAP/SMTP 授权码"
                          : draft.provider === "gmail"
                            ? "Google 应用专用密码"
                            : "密码 / IMAP 授权码"}
                      </span>
                      <input
                        type="password"
                        data-testid="mail-secret-input"
                        value={draft.secret}
                        onChange={(event) =>
                          setDraft((previous) => ({
                            ...previous,
                            secret: event.target.value,
                          }))
                        }
                        placeholder="写入本地加密保险箱，仅单向上行"
                        autoComplete="new-password"
                        className={INPUT_CLASS}
                      />
                      {/* 授权码获取方式与常见失败原因，避免用户误填登录密码 */}
                      <span className="block text-[0.5625rem] leading-relaxed text-[var(--td-text-muted)]">
                        {draft.provider === "qq"
                          ? "QQ 邮箱请先在网页端「设置 → 账号与安全 → 安全设置」开启 IMAP/SMTP 服务，并填入生成的 16 位授权码（不是 QQ 登录密码）。"
                          : draft.provider === "gmail"
                            ? "应用专用密码走 IMAP 993 / SMTP 465；若代理节点封禁 993 端口，请将下方登录方式切为「OAuth2（HTTPS 443）」。"
                            : draft.provider === "163"
                              ? "163 邮箱需先在网页端开启 IMAP/SMTP 服务，并填入生成的授权码（不是登录密码）。"
                              : "企业邮箱填登录密码或专用密码；若为 Exchange 内网可切换下方 EWS 协议。"}
                      </span>
                    </label>
                  )}

                  {draft.provider === "gmail" && (
                    <label className="block text-[0.625rem] space-y-0.5">
                      <span className="text-[var(--td-text-muted)]">登录方式</span>
                      <select
                        data-testid="mail-auth-type"
                        value={draft.authType}
                        onChange={(event) =>
                          setDraft((previous) => ({
                            ...previous,
                            authType: event.target.value as MailAuthType,
                          }))
                        }
                        className={INPUT_CLASS}
                      >
                        <option value="password">应用专用密码（IMAP 993 / SMTP 465）</option>
                        <option value="oauth2">OAuth2（推荐 · 走 HTTPS 443）</option>
                      </select>
                    </label>
                  )}
                  {draft.provider !== "gmail" && draft.provider !== "enterprise" && (
                    <label className="block text-[0.625rem] space-y-0.5">
                      <span className="text-[var(--td-text-muted)]">登录方式</span>
                      <select
                        data-testid="mail-auth-type"
                        value={draft.authType}
                        disabled
                        onChange={(event) =>
                          setDraft((previous) => ({
                            ...previous,
                            authType: event.target.value as MailAuthType,
                          }))
                        }
                        className={INPUT_CLASS}
                      >
                        <option value="password">应用专用密码（IMAP 993 / SMTP 465）</option>
                        <option value="oauth2">OAuth2（推荐 · 走 HTTPS 443）</option>
                      </select>
                    </label>
                  )}

                  {draft.provider === "gmail" && draft.authType === "oauth2" && (
                    <>
                      <label className="block text-[0.625rem] space-y-0.5">
                        <span className="text-[var(--td-text-muted)]">
                          OAuth Client ID
                        </span>
                        <input
                          type="text"
                          data-testid="mail-oauth-client-id"
                          value={draft.oauthClientId}
                          onChange={(event) =>
                            setDraft((previous) => ({
                              ...previous,
                              oauthClientId: event.target.value,
                            }))
                          }
                          placeholder={
                            draft.editingId
                              ? "留空复用已保存的 Client ID，或填入新的 ID"
                              : "例如 123456-xxx.apps.googleusercontent.com"
                          }
                          autoComplete="off"
                          className={INPUT_CLASS}
                        />
                      </label>
                      <label className="block text-[0.625rem] space-y-0.5">
                        <span className="text-[var(--td-text-muted)]">
                          OAuth Client Secret（Desktop 凭据建议填写）
                        </span>
                        <input
                          type="password"
                          data-testid="mail-oauth-client-secret"
                          value={draft.oauthClientSecret}
                          onChange={(event) =>
                            setDraft((previous) => ({
                              ...previous,
                              oauthClientSecret: event.target.value,
                            }))
                          }
                          placeholder={
                            draft.editingId
                              ? "留空保留已保存的 Client Secret"
                              : "写入本地加密保险箱，绝不回显"
                          }
                          autoComplete="new-password"
                          className={INPUT_CLASS}
                        />
                      </label>
                      <span className="block text-[0.5625rem] leading-relaxed text-[var(--td-text-muted)]">
                        在 Google Cloud Console 启用「Gmail API」并创建「桌面应用 (Desktop app)」OAuth 2.0 凭据，先点「保存账号」再点「Gmail 授权」；授权后收信、读正文与发件全部走 HTTPS 443，不受代理封禁 993/465 邮件端口影响。
                      </span>
                    </>
                  )}

                  {draft.provider === "enterprise" ? (
                    <div className="space-y-1.5">
                      <div className="space-y-1">
                        <span className="block text-[0.625rem] text-[var(--td-text-muted)]">
                          企业邮箱接入协议
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            data-testid="mail-protocol-imap"
                            onClick={() => handleEnterpriseProtocolChange("imap")}
                            {...tabProps(draft.protocol === "imap")}
                          >
                            IMAP / SMTP
                          </button>
                          <button
                            type="button"
                            data-testid="mail-protocol-exchange"
                            onClick={() => handleEnterpriseProtocolChange("exchange")}
                            {...tabProps(draft.protocol === "exchange")}
                          >
                            Exchange (EWS)
                          </button>
                        </div>
                      </div>

                      <label className="block text-[0.625rem] space-y-0.5">
                        <span className="text-[var(--td-text-muted)]">
                          {draft.protocol === "exchange"
                            ? "账号 / 登录名（参考 Foxmail：域\\账号 或 UPN）"
                            : "登录账号（可选，默认同邮箱）"}
                        </span>
                        <input
                          type="text"
                          data-testid="mail-username-input"
                          placeholder={
                            draft.protocol === "exchange"
                              ? "例如 corp\\103955 或 user@company.com（留空默认同邮箱）"
                              : "域账号填 域\\账号（如 corp\\103955），留空按邮箱登录"
                          }
                          value={draft.username}
                          onChange={(event) =>
                            setDraft((previous) => ({
                              ...previous,
                              username: event.target.value,
                            }))
                          }
                          className={INPUT_CLASS}
                        />
                      </label>

                      <label className="block text-[0.625rem] space-y-0.5">
                        <span className="text-[var(--td-text-muted)]">
                          {draft.protocol === "exchange" ? "Exchange 服务器" : "IMAP 主机"}
                        </span>
                        <input
                          type="text"
                          data-testid="mail-imap-host"
                          placeholder={
                            draft.protocol === "exchange"
                              ? "例如 mail.company.com（使用 HTTPS EWS 加密通讯）"
                              : "例如 imap.company.com 或 mail.company.com"
                          }
                          value={draft.imapHost}
                          onChange={(event) =>
                            setDraft((previous) => ({
                              ...previous,
                              imapHost: event.target.value,
                            }))
                          }
                          className={INPUT_CLASS}
                        />
                      </label>

                      {draft.protocol === "exchange" ? (
                        <div className="grid grid-cols-2 gap-1.5">
                          <label className="block text-[0.625rem] space-y-0.5">
                            <span className="text-[var(--td-text-muted)]">HTTPS 端口</span>
                            <input
                              type="number"
                              data-testid="mail-imap-port"
                              value={String(draft.imapPort)}
                              onChange={(event) =>
                                setDraft((previous) => ({
                                  ...previous,
                                  imapPort: Number(event.target.value),
                                }))
                              }
                              className={INPUT_CLASS}
                            />
                          </label>
                          <label className="block text-[0.625rem] space-y-0.5">
                            <span className="text-[var(--td-text-muted)]">登录网络安全性</span>
                            <select
                              data-testid="mail-auth-type"
                              value={draft.authType === "basic" ? "basic" : "ntlm"}
                              onChange={(event) =>
                                setDraft((previous) => ({
                                  ...previous,
                                  authType: event.target.value as MailAuthType,
                                }))
                              }
                              className={INPUT_CLASS}
                            >
                              <option value="ntlm">密码验证 (NTLM)</option>
                              <option value="basic">Basic 验证（仅 HTTPS）</option>
                            </select>
                          </label>
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 gap-1.5">
                          <label className="block text-[0.625rem] space-y-0.5">
                            <span className="text-[var(--td-text-muted)]">端口</span>
                            <input
                              type="number"
                              data-testid="mail-imap-port"
                              value={String(draft.imapPort)}
                              onChange={(event) =>
                                setDraft((previous) => ({
                                  ...previous,
                                  imapPort: Number(event.target.value),
                                }))
                              }
                              className={INPUT_CLASS}
                            />
                          </label>
                          <label className="block text-[0.625rem] space-y-0.5">
                            <span className="text-[var(--td-text-muted)]">加密方式</span>
                            <select
                              data-testid="mail-tls-mode"
                              value={draft.tlsMode}
                              onChange={(event) =>
                                setDraft((previous) => ({
                                  ...previous,
                                  tlsMode: event.target.value as MailTlsMode,
                                }))
                              }
                              className={INPUT_CLASS}
                            >
                              <option value="ssl">SSL/TLS</option>
                              <option value="starttls">STARTTLS</option>
                            </select>
                          </label>
                        </div>
                      )}
                      {draft.provider === "enterprise" && draft.protocol === "exchange" && (
                        <>
                          <label className="flex items-center gap-1.5 text-[0.625rem] text-[var(--td-text-muted)]">
                            <input
                              type="checkbox"
                              data-testid="mail-ews-ignore-hostname"
                              checked={draft.tlsMode === "ssl_no_host"}
                              onChange={(event) =>
                                setDraft((previous) => ({
                                  ...previous,
                                  tlsMode: event.target.checked ? "ssl_no_host" : "ssl",
                                }))
                              }
                            />
                            允许证书域名与服务器地址不一致（内网别名 / IP 常用，仍校验 CA 与有效期）
                          </label>
                          <p className="text-[0.625rem] leading-relaxed text-[var(--td-text-muted)]">
                            已启用 HTTPS 加密（EWS）：收信、发信与企业通讯录查询共用此配置，无需再配 SMTP 或 LDAP。
                          </p>
                        </>
                      )}
                      <label className="block text-[0.625rem] space-y-0.5">
                        <span className="text-[var(--td-text-muted)]">Webmail 地址</span>
                        <input
                          type="text"
                          data-testid="mail-webmail-url"
                          placeholder="可选，例如 https://mail.company.com（留空按域名推断）"
                          value={draft.webmailUrl}
                          onChange={(event) =>
                            setDraft((previous) => ({
                              ...previous,
                              webmailUrl: event.target.value,
                            }))
                          }
                          className={INPUT_CLASS}
                        />
                      </label>
                    </div>
                  ) : (
                    <p className="text-[0.625rem] leading-relaxed text-[var(--td-text-muted)]">
                      预设收件 {PROVIDER_PRESETS[draft.provider].host}:
                      {PROVIDER_PRESETS[draft.provider].port} · 发件{" "}
                      {PROVIDER_PRESETS[draft.provider].smtpHost}:
                      {PROVIDER_PRESETS[draft.provider].smtpPort} (
                      {PROVIDER_PRESETS[draft.provider].tlsMode.toUpperCase()})
                      {draft.provider === "gmail" ? " · 自动适配系统代理" : ""}
                    </p>
                  )}

                  <label className="flex items-center gap-1.5 text-[0.625rem] text-[var(--td-text-muted)]">
                    <input
                      type="checkbox"
                      data-testid="mail-enabled"
                      checked={draft.enabled}
                      onChange={(event) =>
                        setDraft((previous) => ({
                          ...previous,
                          enabled: event.target.checked,
                        }))
                      }
                    />
                    启用该账号（参与未读聚合与自动同步）
                  </label>

                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <button
                      type="submit"
                      data-testid="mail-account-submit"
                      disabled={formBusy}
                      className={PRIMARY_BUTTON_CLASS}
                    >
                      {formBusy ? "保存中" : "保存账号"}
                    </button>
                    <button
                      type="button"
                      data-testid="mail-test-connection"
                      title={
                        testBusy
                          ? "正在连接邮件服务器…"
                          : !draft.editingId && draft.authType === "oauth2"
                            ? "请先保存账号并完成 Gmail 授权后再测试连接"
                            : !draft.editingId && !draft.secret.trim()
                              ? "填写密码 / 授权码后即可先用表单参数测试，无需先保存"
                              : "使用当前填写的参数测试 IMAP 连接"
                      }
                      disabled={
                        testBusy ||
                        (!draft.editingId &&
                          (draft.authType === "oauth2" || !draft.secret.trim()))
                      }
                      onClick={() => void handleTestConnection()}
                      className={SMALL_BUTTON_CLASS}
                    >
                      {testBusy ? "测试中…" : "测试连接"}
                    </button>
                    {draft.provider === "gmail" && draft.authType === "oauth2" && (
                      <button
                        type="button"
                        data-testid="mail-gmail-oauth"
                        disabled={!draft.editingId || oauthBusy}
                        onClick={() => void handleGmailAuthorize()}
                        className={SMALL_BUTTON_CLASS}
                      >
                        {oauthBusy ? "授权中" : "Gmail 授权"}
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="mail-account-cancel"
                      onClick={resetAccountForm}
                      className={SMALL_BUTTON_CLASS}
                    >
                      取消
                    </button>
                  </div>
                </form>
            </div>
          </div>
        </ModalPortal>
      )}

      {detailState && (
        <ModalPortal>
          <div
            data-testid="mail-detail"
            data-hit-region="modal"
            onClick={closeDetail}
            className={`fixed inset-0 z-50 flex items-center justify-center td-backdrop ${
              detailFullscreen ? "p-2" : "p-4"
            }`}
          >
            <div
            data-testid="mail-detail-panel"
            data-fullscreen={detailFullscreen ? "true" : "false"}
            onClick={(event) => event.stopPropagation()}
            className={`w-full rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 text-xs text-[var(--td-text-primary)] ${
              detailFullscreen
                ? "max-w-none max-h-none h-full flex flex-col gap-3 overflow-hidden"
                : "max-w-2xl max-h-[85vh] overflow-y-auto space-y-3"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-sm font-semibold break-words">{detailSubject}</h3>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  data-testid="mail-detail-fullscreen"
                  aria-pressed={detailFullscreen}
                  aria-label={detailFullscreen ? "退出全屏" : "全屏查看"}
                  title={
                    detailFullscreen ? "退出全屏（Esc）" : "全屏查看大图正文"
                  }
                  onClick={() => setDetailFullscreen((previous) => !previous)}
                  className="h-6 px-1.5 rounded-lg hover:td-surface-hover text-[0.6875rem] font-medium"
                >
                  {detailFullscreen ? "⤡ 退出全屏" : "⤢ 全屏"}
                </button>
                <button
                  type="button"
                  data-testid="mail-detail-close"
                  aria-label="关闭"
                  onClick={closeDetail}
                  className="w-6 h-6 rounded-lg hover:td-surface-hover shrink-0"
                >
                  ×
                </button>
              </div>
            </div>

            <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[0.6875rem]">
              <span className="text-[var(--td-text-muted)]">发件人</span>
              <span className="break-words">{detailSender}</span>
              <span className="text-[var(--td-text-muted)]">收件人</span>
              <div className="min-w-0">
                <CollapsibleAddressValue
                  value={detailRecipients}
                  expanded={recipientsExpanded}
                  onToggle={() => setRecipientsExpanded((prev) => !prev)}
                  testId="mail-detail-recipients-toggle"
                />
              </div>
              {detailCc && (
                <>
                  <span className="text-[var(--td-text-muted)]">抄送</span>
                  <div className="min-w-0">
                    <CollapsibleAddressValue
                      value={detailCc}
                      expanded={ccExpanded}
                      onToggle={() => setCcExpanded((prev) => !prev)}
                      testId="mail-detail-cc-toggle"
                    />
                  </div>
                </>
              )}
              <span className="text-[var(--td-text-muted)]">时间</span>
              <span>{detailDate}</span>
              <span className="text-[var(--td-text-muted)]">所属账号</span>
              <span className="flex items-center gap-1.5 min-w-0">
                <span
                  aria-hidden="true"
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: detailAccount?.colorHex ?? "var(--td-accent)" }}
                />
                <span className="truncate">
                  {detailAccount?.label ?? detailState.accountId}
                </span>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {detailState.folder !== "sent" && (
                <>
                  <button
                    type="button"
                    data-testid="mail-reply"
                    onClick={() => handleReplyFromDetail(false)}
                    className={`${PRIMARY_BUTTON_CLASS} inline-flex items-center gap-1`}
                  >
                    <Reply size={12} />
                    回复
                  </button>
                  {(() => {
                    const selfLower = (detailAccount?.email ?? "").trim().toLowerCase();
                    const senderLowerSet = new Set(
                      extractEmailAddresses(detailSender).map((addr) => addr.toLowerCase()),
                    );
                    const extraCount = extractEmailAddresses(detailRecipients).filter((addr) => {
                      const key = addr.toLowerCase();
                      return key !== selfLower && !senderLowerSet.has(key);
                    }).length;
                    if (extraCount === 0) {
                      return null;
                    }
                    return (
                      <button
                        type="button"
                        data-testid="mail-reply-all"
                        onClick={() => handleReplyFromDetail(true)}
                        className={`${SMALL_BUTTON_CLASS} inline-flex items-center gap-1`}
                      >
                        <ReplyAll size={12} />
                        全部回复
                      </button>
                    );
                  })()}
                  <button
                    type="button"
                    data-testid="mail-seen-toggle"
                    disabled={seenBusy}
                    onClick={() => void handleToggleSeen()}
                    className={SMALL_BUTTON_CLASS}
                  >
                    {detailSeen ? "标未读" : "标已读"}
                  </button>
                </>
              )}
              <button
                type="button"
                data-testid="mail-forward"
                disabled={
                  forwardBusyKey === `detail:${detailState.accountId}:${detailState.uid}`
                }
                onClick={() => void handleForwardFromDetail()}
                className={`${SMALL_BUTTON_CLASS} inline-flex items-center gap-1`}
              >
                {forwardBusyKey === `detail:${detailState.accountId}:${detailState.uid}` ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Forward size={12} />
                )}
                转发
              </button>
              <button
                type="button"
                data-testid="mail-webmail-open"
                onClick={() => void handleOpenWebmail(detailAccount)}
                className={`${SMALL_BUTTON_CLASS} inline-flex items-center gap-1`}
              >
                <ExternalLink size={12} />
                在网页端打开
              </button>
            </div>

            {(detailData?.attachments?.length ?? 0) > 0 && (
              <div
                data-testid="mail-detail-attachments"
                className="flex flex-wrap items-center gap-1.5 rounded-xl border td-border-soft td-surface-item px-2.5 py-1.5"
              >
                <span className="inline-flex items-center gap-1 text-[0.625rem] text-[var(--td-text-muted)]">
                  <Paperclip size={11} />
                  附件（{detailData!.attachments!.length}）
                </span>
                {detailData!.attachments!.map((att) => {
                  const isDownloading = Boolean(
                    currentDetailKey && downloadingAttachmentIds.has(`${currentDetailKey}::${att.id}`),
                  );
                  return (
                  <button
                    key={att.id}
                    type="button"
                    data-testid={`mail-attachment-item-${att.id}`}
                    title={`点击下载 ${att.name}`}
                    disabled={isDownloading}
                    onClick={() => void handleDownloadDetailAttachment(att)}
                    className="inline-flex items-center gap-1 rounded-lg border td-border-soft px-2 py-0.5 text-[0.625rem] hover:td-surface-hover disabled:opacity-60"
                  >
                    {isDownloading ? (
                      <Loader2 size={10} className="animate-spin" />
                    ) : (
                      <Download size={10} />
                    )}
                    <span className="max-w-[160px] truncate">{att.name}</span>
                    <span className="text-[var(--td-text-muted)]">
                      {formatAttachmentSize(att.size)}
                    </span>
                  </button>
                  );
                })}
              </div>
            )}

            {attachmentDownloadFeedback && (
              <div
                data-testid="mail-attachment-download-feedback"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 td-success-surface text-[0.625rem]"
              >
                <span className="min-w-0 truncate" title={attachmentDownloadFeedback.savedPath}>
                  已保存「{attachmentDownloadFeedback.fileName}」至 {attachmentDownloadFeedback.savedPath}
                </span>
                <span className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-testid="mail-attachment-open-file"
                    onClick={() =>
                      void executeContextMenuAction(
                        attachmentDownloadFeedback.savedPath,
                        "open",
                      ).catch((err) =>
                        setAttachmentDownloadError({
                          meta: {
                            id: "open-file-error",
                            name: attachmentDownloadFeedback.fileName,
                            mime: "",
                            size: attachmentDownloadFeedback.size,
                          },
                          message: errorText(err, "打开附件文件失败"),
                          canRepick: false,
                        }),
                      )
                    }
                    className="underline hover:opacity-80"
                  >
                    打开文件
                  </button>
                  <button
                    type="button"
                    data-testid="mail-attachment-reveal-dir"
                    onClick={() =>
                      void executeContextMenuAction(
                        attachmentDownloadFeedback.savedPath,
                        "revealInExplorer",
                      ).catch((err) =>
                        setAttachmentDownloadError({
                          meta: {
                            id: "reveal-dir-error",
                            name: attachmentDownloadFeedback.fileName,
                            mime: "",
                            size: attachmentDownloadFeedback.size,
                          },
                          message: errorText(err, "打开附件所在目录失败"),
                          canRepick: false,
                        }),
                      )
                    }
                    className="underline hover:opacity-80"
                  >
                    打开所在目录
                  </button>
                </span>
              </div>
            )}

            {attachmentDownloadError && (
              <div
                data-testid="mail-attachment-download-error"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 td-error-surface text-[0.625rem]"
              >
                <span className="min-w-0 break-words">{attachmentDownloadError.message}</span>
                {attachmentDownloadError.canRepick && (
                  <button
                    type="button"
                    data-testid="mail-attachment-repick-dir"
                    onClick={() => {
                      const retryMeta = attachmentDownloadError.meta;
                      setAttachmentDownloadError(null);
                      setAttachmentPrompt({
                        meta: retryMeta,
                        selectedDir: "",
                        saveAsDefault: true,
                        picking: false,
                        error: null,
                      });
                    }}
                    className="underline shrink-0 hover:opacity-80"
                  >
                    重新选择位置
                  </button>
                )}
              </div>
            )}

            {detailState.loading ? (
              <div className="py-6 text-center text-[0.6875rem] text-[var(--td-text-muted)]">
                正文加载中…
              </div>
            ) : detailState.error ? (
              <div className="px-2 py-1 rounded-lg td-error-surface text-[0.625rem] break-words">
                {detailState.error}
              </div>
            ) : (
              // 全屏态下正文区域撑满剩余高度，普通态保持固定 320px 高度
              <div
                className={
                  detailFullscreen ? "flex-1 min-h-0 flex flex-col" : "block"
                }
              >
                {/* 同一封邮件若同时具备纯文本与 HTML 正文，只渲染其中一份（HTML 优先），
                    避免 multipart/alternative 邮件正文重复展示 */}
                {cleanedDetailHtml ? (
                  <iframe
                    data-testid="mail-detail-html-frame"
                    title="邮件正文"
                    sandbox=""
                    srcDoc={detailFrameDoc}
                    style={{ backgroundColor: "var(--td-item-bg)" }}
                    className={`w-full rounded-lg border td-border-soft ${
                      detailFullscreen ? "flex-1 min-h-[240px]" : "h-80"
                    }`}
                  />
                ) : detailData?.bodyText ? (
                  <div className="rounded-xl px-2.5 py-2 td-surface-item border td-border-soft whitespace-pre-wrap break-words text-[0.6875rem] leading-relaxed">
                    {detailData.bodyText}
                  </div>
                ) : (
                  <div className="py-6 text-center text-[0.6875rem] text-[var(--td-text-muted)]">
                    该邮件没有可展示的正文内容
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        </ModalPortal>
      )}

      {attachmentPrompt && (
        <ModalPortal>
          <div
            data-hit-region="modal"
            data-testid="mail-attachment-dir-modal"
            className="fixed inset-0 z-[60] flex items-center justify-center td-backdrop p-4"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <div className="w-full max-w-md rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 space-y-3 text-xs text-[var(--td-text-primary)]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-sm">选择附件下载位置</span>
                <button
                  type="button"
                  onClick={() => setAttachmentPrompt(null)}
                  className={SMALL_BUTTON_CLASS}
                >
                  取消
                </button>
              </div>

              <div className="rounded-xl border td-border-soft td-surface-item px-2.5 py-1.5 flex items-center justify-between gap-2 text-[0.6875rem]">
                <span className="min-w-0 truncate font-medium" title={attachmentPrompt.meta.name}>
                  {attachmentPrompt.meta.name}
                </span>
                <span className="shrink-0 text-[var(--td-text-muted)]">
                  {formatAttachmentSize(attachmentPrompt.meta.size)}
                </span>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="mail-attachment-prompt-dir-input"
                  className="block text-[0.6875rem] text-[var(--td-text-muted)]"
                >
                  保存目录
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    id="mail-attachment-prompt-dir-input"
                    data-testid="mail-attachment-prompt-dir"
                    type="text"
                    value={attachmentPrompt.selectedDir}
                    placeholder="请选择或输入保存目录路径"
                    onChange={(event) =>
                      setAttachmentPrompt((prev) =>
                        prev
                          ? { ...prev, selectedDir: event.target.value, error: null }
                          : prev,
                      )
                    }
                    className={`${INPUT_CLASS} flex-1 min-w-0`}
                  />
                  <button
                    type="button"
                    data-testid="mail-attachment-prompt-pick"
                    disabled={attachmentPrompt.picking}
                    onClick={() => void handlePickPromptDownloadDir()}
                    className={`${SMALL_BUTTON_CLASS} shrink-0 inline-flex items-center gap-1`}
                  >
                    {attachmentPrompt.picking ? (
                      <Loader2 size={11} className="animate-spin" />
                    ) : (
                      <FolderOpen size={11} />
                    )}
                    选择文件夹
                  </button>
                </div>
              </div>

              <label className="flex items-start gap-2 text-[0.6875rem] cursor-pointer select-none">
                <input
                  data-testid="mail-attachment-prompt-remember"
                  type="checkbox"
                  checked={attachmentPrompt.saveAsDefault}
                  onChange={(event) =>
                    setAttachmentPrompt((prev) =>
                      prev ? { ...prev, saveAsDefault: event.target.checked } : prev,
                    )
                  }
                  className="mt-0.5 accent-[var(--td-accent)]"
                />
                <span className="leading-relaxed text-[var(--td-text-secondary)]">
                  设为默认下载位置（后续下载将直接保存至此，可在「邮箱卡片设置 → 卡片配置」中随时修改）
                </span>
              </label>

              {attachmentPrompt.error && (
                <div className="px-2 py-1 rounded-lg td-error-surface text-[0.625rem] break-words">
                  {attachmentPrompt.error}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setAttachmentPrompt(null)}
                  className={SMALL_BUTTON_CLASS}
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="mail-attachment-prompt-confirm"
                  disabled={!attachmentPrompt.selectedDir.trim() || attachmentPrompt.picking}
                  onClick={() => void handleConfirmPromptDownload()}
                  className={`${PRIMARY_BUTTON_CLASS} inline-flex items-center gap-1`}
                >
                  <Download size={11} />
                  开始下载
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      )}

      {composeOpen && (
        <ComposeModal
          accounts={overview.accounts}
          defaultAccountId={selectedAccountId ?? overview.accounts[0]?.id ?? null}
          contacts={contacts}
          initialDraft={composeDraft}
          initialAttachments={composeAttachments}
          initialWarning={composeWarning}
          composeMode={composeMode}
          onClose={() => {
            setComposeOpen(false);
            setComposeDraft(null);
            setComposeAttachments([]);
            setComposeWarning(null);
            void reloadDrafts();
          }}
          onSent={handleSent}
        />
      )}
    </>
  );
}
