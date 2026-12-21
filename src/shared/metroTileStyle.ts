// Windows Phone (Metro) 磁贴样式与元信息解析纯函数模块
import type { DesktopShortcut } from "./ipc";
import type { CardItem, OrganizerTileSize } from "./types";
import { clampTileFontScale } from "./themeEngine";

/** 磁贴流（flow）宽度范围与新默认尺寸 */
export const ORGANIZER_FLOW_SIZE_RANGE = {
  min: 120,
  max: 240,
  step: 4,
  default: 176,
} as const;

/** 方格墙（grid）宽度范围与新默认尺寸 */
export const ORGANIZER_GRID_SIZE_RANGE = {
  min: 76,
  max: 160,
  step: 4,
  default: 108,
} as const;

/** 桌面快捷整理磁贴默认尺寸（整体调大以完整呈现标题与图标） */
export const DEFAULT_ORGANIZER_TILE_SIZE: OrganizerTileSize = {
  flow: ORGANIZER_FLOW_SIZE_RANGE.default,
  grid: ORGANIZER_GRID_SIZE_RANGE.default,
};

export interface OrganizerTileSizePreset {
  label: string;
  value: number;
}

/** 磁贴流预设档位 */
export const ORGANIZER_FLOW_PRESETS: OrganizerTileSizePreset[] = [
  { label: "紧凑", value: 136 },
  { label: "默认", value: 176 },
  { label: "宽大", value: 208 },
  { label: "超大", value: 240 },
];

/** 方格墙预设档位 */
export const ORGANIZER_GRID_PRESETS: OrganizerTileSizePreset[] = [
  { label: "紧凑", value: 84 },
  { label: "默认", value: 108 },
  { label: "宽大", value: 128 },
  { label: "超大", value: 152 },
];

export interface FlowTileMetrics {
  minWidth: number;
  height: number;
  gap: number;
  padX: number;
  padY: number;
  innerGap: number;
  iconBox: number;
  iconImg: number;
  iconGlyph: number;
  titleSize: number;
  metaSize: number;
  badgeSize: number;
}

export interface GridTileMetrics {
  minWidth: number;
  height: number;
  gap: number;
  pad: number;
  iconBox: number;
  iconImg: number;
  iconGlyph: number;
  titleSize: number;
  badgeSize: number;
}

function clampInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(num)));
}

/**
 * 校验并归一磁贴流与方格墙尺寸，缺省或非法字段自动回退调大后的默认值
 */
export function clampOrganizerTileSize(
  raw?: Partial<OrganizerTileSize> | null,
): OrganizerTileSize {
  return {
    flow: clampInt(
      raw?.flow,
      ORGANIZER_FLOW_SIZE_RANGE.min,
      ORGANIZER_FLOW_SIZE_RANGE.max,
      ORGANIZER_FLOW_SIZE_RANGE.default,
    ),
    grid: clampInt(
      raw?.grid,
      ORGANIZER_GRID_SIZE_RANGE.min,
      ORGANIZER_GRID_SIZE_RANGE.max,
      ORGANIZER_GRID_SIZE_RANGE.default,
    ),
  };
}

/**
 * 根据磁贴流基准宽度按比例计算容器网格与内部元素几何尺寸
 *
 * 几何部分（宽高、内边距、图标框）始终按像素算，保证磁贴格子与 tileSize 严格对应；
 * 只有 `titleSize` / `metaSize` / `badgeSize` 会叠加全局字号缩放，
 * 并封顶在 0.92 ~ 1.12 之间——再大就会把单行标题截断成省略号。
 */
export function resolveFlowTileMetrics(
  sizePx: number,
  fontScale = 1,
): FlowTileMetrics {
  const minWidth = clampInt(
    sizePx,
    ORGANIZER_FLOW_SIZE_RANGE.min,
    ORGANIZER_FLOW_SIZE_RANGE.max,
    ORGANIZER_FLOW_SIZE_RANGE.default,
  );
  const scale = minWidth / ORGANIZER_FLOW_SIZE_RANGE.default;
  const fontK = clampTileFontScale(fontScale);
  const withFont = (px: number) => Number((px * fontK).toFixed(1));
  return {
    minWidth,
    height: Math.round(58 * scale),
    gap: Math.max(5, Math.round(8 * scale)),
    padX: Math.max(7, Math.round(10 * scale)),
    padY: Math.max(4, Math.round(6 * scale)),
    innerGap: Math.max(6, Math.round(10 * scale)),
    iconBox: Math.max(26, Math.round(36 * scale)),
    iconImg: Math.max(18, Math.round(24 * scale)),
    iconGlyph: Math.max(14, Math.round(19 * scale)),
    titleSize: withFont(Math.max(11, Math.min(16, 13 * scale))),
    metaSize: withFont(Math.max(9, Math.min(12.5, 10.5 * scale))),
    badgeSize: withFont(Math.max(8.5, Math.min(11, 9.5 * scale))),
  };
}

/**
 * 根据方格墙基准宽度按比例计算容器网格与内部元素几何尺寸
 *
 * 与磁贴流一致：几何固定按像素，仅字号随全局缩放并在 0.92 ~ 1.12 内封顶。
 */
export function resolveGridTileMetrics(
  sizePx: number,
  fontScale = 1,
): GridTileMetrics {
  const minWidth = clampInt(
    sizePx,
    ORGANIZER_GRID_SIZE_RANGE.min,
    ORGANIZER_GRID_SIZE_RANGE.max,
    ORGANIZER_GRID_SIZE_RANGE.default,
  );
  const scale = minWidth / ORGANIZER_GRID_SIZE_RANGE.default;
  const fontK = clampTileFontScale(fontScale);
  const withFont = (px: number) => Number((px * fontK).toFixed(1));
  return {
    minWidth,
    height: Math.round(98 * scale),
    gap: Math.max(5, Math.round(8 * scale)),
    pad: Math.max(6, Math.round(9 * scale)),
    iconBox: Math.max(24, Math.round(36 * scale)),
    iconImg: Math.max(18, Math.round(26 * scale)),
    iconGlyph: Math.max(14, Math.round(20 * scale)),
    titleSize: withFont(Math.max(10, Math.min(15, 12 * scale))),
    badgeSize: withFont(Math.max(8.5, Math.min(11, 9.5 * scale))),
  };
}

export type MetroTileTone =
  | "app"
  | "system"
  | "script"
  | "folder"
  | "url"
  | "file-pdf"
  | "file-doc"
  | "file-sheet"
  | "file-slide"
  | "file-code"
  | "file-archive"
  | "file-media"
  | "file-default"
  | "note"
  | "vault";

export type MetroIconKind = MetroTileTone | "recycle-bin";

export type MetroTileShape = "tile" | "folder" | "file";

export interface MetroTileVisual {
  tone: MetroTileTone;
  rgb: string;
  badge: string;
  categoryLabel: string;
  metaText: string;
  iconKind: MetroIconKind;
  shape: MetroTileShape;
}

/** 现代柔和语义色板（RGB 三元组，用于淡微光底色、图标框与胶囊徽标） */
export const METRO_TONE_RGB: Record<MetroTileTone, string> = {
  app: "59 130 246",
  system: "14 165 233",
  script: "99 102 241",
  folder: "217 119 6",
  url: "14 165 233",
  "file-pdf": "225 29 72",
  "file-doc": "37 99 235",
  "file-sheet": "16 185 129",
  "file-slide": "234 88 12",
  "file-code": "13 148 136",
  "file-archive": "139 92 246",
  "file-media": "219 39 119",
  "file-default": "100 116 139",
  note: "124 58 237",
  vault: "180 83 9",
};

const SCRIPT_EXTENSIONS = new Set(["BAT", "CMD", "PS1", "SH"]);
const DOC_EXTENSIONS = new Set(["DOC", "DOCX", "RTF", "WPS", "ODT"]);
const SHEET_EXTENSIONS = new Set(["XLS", "XLSX", "CSV", "ODS"]);
const SLIDE_EXTENSIONS = new Set(["PPT", "PPTX", "KEY", "ODP"]);
const TEXT_EXTENSIONS = new Set(["MD", "TXT", "LOG", "INI", "CFG", "ENV"]);
const CODE_EXTENSIONS = new Set([
  "TS",
  "TSX",
  "JS",
  "JSX",
  "PY",
  "RS",
  "GO",
  "JAVA",
  "C",
  "CPP",
  "H",
  "CS",
  "HTML",
  "CSS",
  "SCSS",
  "JSON",
  "YAML",
  "YML",
  "TOML",
  "XML",
  "SQL",
]);
const ARCHIVE_EXTENSIONS = new Set([
  "ZIP",
  "7Z",
  "RAR",
  "TAR",
  "GZ",
  "BZ2",
  "XZ",
  "ISO",
]);
const MEDIA_EXTENSIONS = new Set([
  "PNG",
  "JPG",
  "JPEG",
  "GIF",
  "WEBP",
  "SVG",
  "ICO",
  "BMP",
  "MP4",
  "MKV",
  "MOV",
  "AVI",
  "MP3",
  "WAV",
  "FLAC",
]);

/**
 * 提取文件名或路径末尾的大写扩展名；以点开头的隐藏文件（如 .gitignore）或无扩展名返回空串
 */
export function extractExtension(nameOrPath: string): string {
  const normalized = (nameOrPath ?? "").trim();
  if (!normalized) {
    return "";
  }
  const baseName = normalized.split(/[\\/]/).pop() ?? "";
  const dotIdx = baseName.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === baseName.length - 1) {
    return "";
  }
  return baseName.slice(dotIdx + 1).toUpperCase();
}

/**
 * 安全提取网页链接的主机名（移除前缀 www.），解析失败返回空串
 */
export function extractUrlHost(rawUrl?: string): string {
  const text = (rawUrl ?? "").trim();
  if (!text) {
    return "";
  }
  try {
    const parsed = new URL(text);
    return parsed.hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

/**
 * 按扩展名映射文件的 Metro 语义色调、矢量图标类型与中文分类标签
 */
export function classifyFileByExtension(ext: string): {
  tone: MetroTileTone;
  iconKind: MetroIconKind;
  categoryLabel: string;
} {
  const upper = ext.toUpperCase();
  if (upper === "PDF") {
    return { tone: "file-pdf", iconKind: "file-pdf", categoryLabel: "PDF" };
  }
  if (DOC_EXTENSIONS.has(upper)) {
    return { tone: "file-doc", iconKind: "file-doc", categoryLabel: "文档" };
  }
  if (SHEET_EXTENSIONS.has(upper)) {
    return {
      tone: "file-sheet",
      iconKind: "file-sheet",
      categoryLabel: "表格",
    };
  }
  if (SLIDE_EXTENSIONS.has(upper)) {
    return {
      tone: "file-slide",
      iconKind: "file-slide",
      categoryLabel: "演示",
    };
  }
  if (TEXT_EXTENSIONS.has(upper)) {
    return { tone: "file-code", iconKind: "file-code", categoryLabel: "文本" };
  }
  if (CODE_EXTENSIONS.has(upper)) {
    return { tone: "file-code", iconKind: "file-code", categoryLabel: "代码" };
  }
  if (ARCHIVE_EXTENSIONS.has(upper)) {
    return {
      tone: "file-archive",
      iconKind: "file-archive",
      categoryLabel: "归档",
    };
  }
  if (MEDIA_EXTENSIONS.has(upper)) {
    return {
      tone: "file-media",
      iconKind: "file-media",
      categoryLabel: "媒体",
    };
  }
  return {
    tone: "file-default",
    iconKind: "file-default",
    categoryLabel: "文件",
  };
}

/** Windows 回收站 CLSID */
export const RECYCLE_BIN_CLSID = "{645FF040-5081-101B-9F08-00AA002F954E}";

/** 判断路径是否为 Windows Shell 系统虚拟命名空间路径（如 `shell:::{645FF040-...}`） */
export function isShellNamespacePath(path?: string | null): boolean {
  const trimmed = (path ?? "").trim();
  return /^(?:shell:::|::)\{[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\}$/.test(
    trimmed,
  );
}

/** 判断快捷方式项是否为系统回收站 */
export function isRecycleBinShortcut(item: Pick<DesktopShortcut, "path">): boolean {
  return (item.path ?? "").toUpperCase().includes(RECYCLE_BIN_CLSID);
}

/**
 * 解析桌面快捷整理磁贴（应用、系统应用、网页、文件夹、文件）的 Metro 视觉参数
 */
export function resolveShortcutTileVisual(
  item: DesktopShortcut,
): MetroTileVisual {
  const ext = extractExtension(item.path || item.name);

  if (item.kind === "app") {
    if (item.scope === "system" || isShellNamespacePath(item.path)) {
      const iconKind: MetroIconKind = isRecycleBinShortcut(item)
        ? "recycle-bin"
        : "system";
      return {
        tone: "system",
        rgb: METRO_TONE_RGB.system,
        badge: "SYS",
        categoryLabel: "系统",
        metaText: "系统应用",
        iconKind,
        shape: "tile",
      };
    }
    const isScript = SCRIPT_EXTENSIONS.has(ext);
    const tone: MetroTileTone = isScript ? "script" : "app";
    const categoryLabel = isScript ? "脚本" : "应用";
    const badge = ext ? ext.slice(0, 4) : "APP";
    return {
      tone,
      rgb: METRO_TONE_RGB[tone],
      badge,
      categoryLabel,
      metaText: item.scope === "public" ? `${categoryLabel} · 公共` : categoryLabel,
      iconKind: tone,
      shape: "tile",
    };
  }

  if (item.kind === "folder") {
    return {
      tone: "folder",
      rgb: METRO_TONE_RGB.folder,
      badge: "DIR",
      categoryLabel: "文件夹",
      metaText: item.scope === "public" ? "公共目录" : "桌面目录",
      iconKind: "folder",
      shape: "folder",
    };
  }

  if (item.kind === "url") {
    return {
      tone: "url",
      rgb: METRO_TONE_RGB.url,
      badge: "WEB",
      categoryLabel: "网页",
      metaText: "网页捷径",
      iconKind: "url",
      shape: "tile",
    };
  }

  const classified = classifyFileByExtension(ext);
  const badge = ext ? ext.slice(0, 4) : "FILE";
  return {
    tone: classified.tone,
    rgb: METRO_TONE_RGB[classified.tone],
    badge,
    categoryLabel: classified.categoryLabel,
    metaText: ext ? `${badge} · ${classified.categoryLabel}` : "桌面文件",
    iconKind: classified.iconKind,
    shape: "file",
  };
}

/**
 * 解析容器与文件夹镜像内条目的 Metro 宽磁贴视觉参数
 */
export function resolveCardItemTileVisual(item: CardItem): MetroTileVisual {
  if (item.type === "tool") {
    const subtype = (item.toolConfig?.subtype ?? "exe").toUpperCase();
    const tone: MetroTileTone =
      subtype === "SCRIPT" ? "script" : subtype === "WEB" ? "url" : "app";
    const categoryLabel =
      subtype === "SCRIPT" ? "脚本" : subtype === "WEB" ? "网页" : "应用";
    return {
      tone,
      rgb: METRO_TONE_RGB[tone],
      badge: subtype,
      categoryLabel,
      metaText: item.subtitle ?? item.toolConfig?.path ?? categoryLabel,
      iconKind: tone,
      shape: "tile",
    };
  }

  if (item.type === "folder") {
    return {
      tone: "folder",
      rgb: METRO_TONE_RGB.folder,
      badge: "DIR",
      categoryLabel: "文件夹",
      metaText: item.subtitle ?? item.targetPath ?? "本地目录",
      iconKind: "folder",
      shape: "folder",
    };
  }

  if (item.type === "url") {
    const host = extractUrlHost(item.url);
    return {
      tone: "url",
      rgb: METRO_TONE_RGB.url,
      badge: "WEB",
      categoryLabel: "网页",
      metaText: item.subtitle ?? (host || item.url || "网页链接"),
      iconKind: "url",
      shape: "tile",
    };
  }

  if (item.type === "note") {
    return {
      tone: "note",
      rgb: METRO_TONE_RGB.note,
      badge: "NOTE",
      categoryLabel: "随笔",
      metaText: item.subtitle ?? item.noteFile ?? "Markdown 随笔",
      iconKind: "note",
      shape: "tile",
    };
  }

  if (item.type === "vault") {
    return {
      tone: "vault",
      rgb: METRO_TONE_RGB.vault,
      badge: "KEY",
      categoryLabel: "凭据",
      metaText: `${item.subtitle ?? ""} · ••••••••`,
      iconKind: "vault",
      shape: "tile",
    };
  }

  const ext = extractExtension(item.targetPath || item.title);
  const classified = classifyFileByExtension(ext);
  const badge = ext ? ext.slice(0, 4) : "FILE";
  return {
    tone: classified.tone,
    rgb: METRO_TONE_RGB[classified.tone],
    badge,
    categoryLabel: classified.categoryLabel,
    metaText: item.subtitle ?? item.targetPath ?? classified.categoryLabel,
    iconKind: classified.iconKind,
    shape: "file",
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * 格式化 Windows 原生风格的完整修改日期（YYYY/MM/DD HH:mm）
 */
export function formatDesktopModifiedFull(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) {
    return "";
  }
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * 格式化磁贴流副标题使用的紧凑修改时间（今天 / 昨天 / 今年内 / 跨年）
 */
export function formatDesktopModifiedCompact(
  ms: number | null | undefined,
  nowMs = Date.now(),
): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) {
    return "";
  }
  const date = new Date(ms);
  const now = new Date(nowMs);
  if (Number.isNaN(date.getTime()) || Number.isNaN(now.getTime())) {
    return "";
  }
  const hhmm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const startOfDay = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (dayDiff === 0) {
    return `今天 ${hhmm}`;
  }
  if (dayDiff === 1) {
    return `昨天 ${hhmm}`;
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())} ${hhmm}`;
  }
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
}

/**
 * 格式化 Windows 风格的人类可读文件大小（B / KB / MB / GB）
 */
export function formatDesktopFileSize(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return "";
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${Number(value.toFixed(decimals))} ${units[unitIdx]}`;
}

/**
 * 构造仿 Windows 原生桌面 InfoTip 的多行悬停属性提示（项目类型 / 修改日期 / 大小 / 位置 / 操作方式）
 */
export function buildDesktopShortcutTooltip(
  item: DesktopShortcut,
  visual: Pick<MetroTileVisual, "categoryLabel" | "metaText">,
  singleClickOpen: boolean,
): string {
  const openHint = singleClickOpen ? "单击打开" : "双击打开";
  const isSystemApp = item.scope === "system" || isShellNamespacePath(item.path);
  if (isSystemApp) {
    return [`项目类型：系统应用`, `名称：${item.name}`, openHint].join("\n");
  }

  const lines: string[] = [];
  const typeLabel =
    item.kind === "folder"
      ? item.scope === "public"
        ? "公共文件夹"
        : "文件夹"
      : item.kind === "url"
        ? "网页捷径"
        : visual.metaText;
  lines.push(`项目类型：${typeLabel}`);

  const modifiedText = formatDesktopModifiedFull(item.modifiedAtMs);
  if (modifiedText) {
    lines.push(`修改日期：${modifiedText}`);
  }

  if (item.kind !== "folder") {
    const sizeText = formatDesktopFileSize(item.sizeBytes);
    if (sizeText) {
      lines.push(`大小：${sizeText}`);
    }
  }

  lines.push(`位置：${item.path}`);
  lines.push(`${openHint} · 拖动可复制到其他位置`);
  return lines.join("\n");
}
