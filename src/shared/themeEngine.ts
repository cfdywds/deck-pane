// 主题引擎：CSS 安全净化、--td-* 样式变量注入、内置主题兜底与插件主题合并
import type { LoadedPlugin } from "./ipc";
import type { LoadedTheme } from "./ipc";
import type { DockSettings } from "./types";

/** 内置 3 套高颜主题兜底定义 */
export const BUILTIN_FALLBACK_THEMES: LoadedTheme[] = [
  {
    id: "light-frosted",
    name: "风格 A · 清爽浅色磨砂",
    tokens: {
      "--td-card-bg": "rgba(255, 255, 255, 0.66)",
      "--td-card-border": "rgba(255, 255, 255, 0.78)",
      "--td-card-radius": "14px",
      "--td-text-primary": "#0f172a",
      "--td-text-muted": "#475569",
      "--td-text-secondary": "#1e293b",
      "--td-warning": "#b45309",
      "--td-on-accent": "#ffffff",
      "--td-item-bg": "rgba(255, 255, 255, 0.56)",
      "--td-scrim-rgb": "15 23 42",
      "--td-scrim-base-alpha": "0.1",
      "--td-accent": "#2563eb",
      "--td-avatar-1": "#4f7cf0",
      "--td-avatar-2": "#d98a3d",
      "--td-avatar-3": "#2f8d83",
      "--td-avatar-4": "#8b5cf6",
      "--td-avatar-5": "#db2777",
      "--td-avatar-6": "#64748b",
      "--td-danger": "#e11d48",
      "--td-success": "#0f766e",
    },
    css: "",
  },
  {
    id: "adaptive-clear",
    name: "风格 B · 自适应通透玻璃",
    tokens: {
      "--td-card-bg": "rgba(255, 255, 255, 0.34)",
      "--td-card-border": "rgba(255, 255, 255, 0.52)",
      "--td-card-radius": "14px",
      "--td-text-primary": "#0f172a",
      "--td-text-muted": "#334155",
      "--td-text-secondary": "#1e293b",
      "--td-warning": "#b45309",
      "--td-on-accent": "#ffffff",
      "--td-item-bg": "rgba(255, 255, 255, 0.34)",
      "--td-scrim-rgb": "15 23 42",
      "--td-scrim-base-alpha": "0.1",
      "--td-accent": "#2563eb",
      "--td-avatar-1": "#4f7cf0",
      "--td-avatar-2": "#d98a3d",
      "--td-avatar-3": "#2f8d83",
      "--td-avatar-4": "#8b5cf6",
      "--td-avatar-5": "#db2777",
      "--td-avatar-6": "#64748b",
      "--td-danger": "#e11d48",
      "--td-success": "#0f766e",
    },
    css: "",
  },
  {
    id: "soft-mica",
    name: "风格 C · 温和深灰云母",
    tokens: {
      "--td-card-bg": "rgba(34, 40, 52, 0.72)",
      "--td-card-border": "rgba(255, 255, 255, 0.14)",
      "--td-card-radius": "14px",
      "--td-text-primary": "#f1f5f9",
      "--td-text-muted": "#94a3b8",
      "--td-text-secondary": "#cbd5e1",
      "--td-warning": "#fbbf24",
      "--td-on-accent": "#0b1220",
      "--td-item-bg": "rgba(255, 255, 255, 0.06)",
      "--td-scrim-rgb": "255 255 255",
      "--td-scrim-base-alpha": "0.12",
      "--td-accent": "#38bdf8",
      "--td-avatar-1": "#7aa2ff",
      "--td-avatar-2": "#ffb27a",
      "--td-avatar-3": "#6fd3c7",
      "--td-avatar-4": "#c4b5fd",
      "--td-avatar-5": "#f9a8d4",
      "--td-avatar-6": "#94a3b8",
      "--td-danger": "#fb7185",
      "--td-success": "#2dd4bf",
    },
    css: "",
  },
];

/** 全局设置默认对象（供桌面、抽屉与设置窗口统一复用） */
export const DEFAULT_DOCK_SETTINGS: DockSettings = {
  themeId: "light-frosted",
  dockEdge: "right",
  hoverDebounceMs: 120,
  hideDelayMs: 300,
  fullscreenQuiet: true,
  layoutLocked: false,
  autostart: false,
  singleClickOpen: false,
  cardOpacity: 0.66,
  privacy: { autoLockMinutes: 5, lockOnBlur: false, helloEnabled: true },
  orbPosition: {
    xPct: 0.94,
    yPct: 0.85,
  },
  orbStyle: "stack",
  hotkeys: {
    toggleDrawer: "Alt+\\",
    newCard: "Ctrl+Alt+N",
    quickNote: "Ctrl+Alt+Q",
    globalSearch: "Ctrl+Alt+F",
  },
  reminders: {
    migratedAt: null,
    defaultDelivery: "auto",
    quietHours: null,
    capsuleEnabled: true,
    capsulePinned: false,
  },
  ignoredPluginVersions: {},
  enabledPlugins: [
    "builtin.themes",
    "builtin.clipboard",
    "builtin.todo",
    "builtin.commands",
    "builtin.monitor-pomodoro",
    "builtin.desktop-organizer",
  ],
};

/** 合并内置主题与已启用插件提供的主题（严格过滤未启用插件） */
export function resolveAvailableThemes(
  plugins: LoadedPlugin[],
  enabledPluginIds: string[],
): LoadedTheme[] {
  const merged = new Map<string, LoadedTheme>();
  for (const theme of BUILTIN_FALLBACK_THEMES) {
    merged.set(theme.id, theme);
  }
  const enabledSet = new Set(enabledPluginIds);
  for (const plugin of plugins) {
    if (!enabledSet.has(plugin.manifest.id)) {
      continue;
    }
    for (const theme of plugin.themes ?? []) {
      merged.set(theme.id, theme);
    }
  }
  return Array.from(merged.values());
}

/** 按当前设置 themeId 选出激活主题，缺失时回退首个可用主题 */
export function resolveActiveTheme(
  availableThemes: LoadedTheme[],
  themeId: string,
): LoadedTheme {
  return (
    availableThemes.find((t) => t.id === themeId) ??
    availableThemes[0] ??
    BUILTIN_FALLBACK_THEMES[0]
  );
}

/** 卡片透明度可调区间与对比度阈值 */
export const MIN_CARD_OPACITY = 0.3;
export const MAX_CARD_OPACITY = 1;
export const ALPHA_CONTRAST_THRESHOLD = 0.55;

/** 归一全局透明度：非法值回退默认主题基准 0.66，越界夹到 0.30 ~ 1.0 */
export function clampCardOpacity(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) {
    return 0.66;
  }
  return Math.min(
    MAX_CARD_OPACITY,
    Math.max(MIN_CARD_OPACITY, Number(numeric.toFixed(2))),
  );
}

/** 提取指定主题预设的默认卡片透明度（例如 light-frosted = 0.66、adaptive-clear = 0.34、soft-mica = 0.72） */
export function resolveThemeDefaultOpacity(theme: LoadedTheme): number {
  const explicit = theme.tokens["--td-card-base-alpha"];
  if (explicit !== undefined) {
    return clampCardOpacity(Number(explicit));
  }
  const rawBg = theme.tokens["--td-card-bg"];
  if (rawBg) {
    const parsed = Number(splitColorToken(rawBg).alpha);
    if (Number.isFinite(parsed)) {
      return clampCardOpacity(parsed);
    }
  }
  return 0.66;
}

/**
 * 把颜色令牌拆成「RGB 三元组 + alpha」，供 CSS 用 calc 与全局系数相乘
 *
 * 支持 `rgba(r,g,b,a)`、`rgb(r g b / a)`、`rgb(r,g,b)`、`#rgb`、`#rrggbb`、`#rrggbbaa`；
 * 无法识别时回退为不透明白色，保证渲染可用（不会把卡片画成透明）。
 */
export function splitColorToken(value: string): { rgb: string; alpha: string } {
  const text = (value ?? "").trim();
  if (!text) {
    return { rgb: "255 255 255", alpha: "1" };
  }

  const rgbaMatch = /^rgba?\(([^)]+)\)$/i.exec(text);
  if (rgbaMatch) {
    const parts = rgbaMatch[1]
      .split(/[,/\s]+/)
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length >= 3) {
      const [r, g, b] = parts;
      const alpha = parts.length >= 4 ? parts[3] : "1";
      const numericAlpha = Number(alpha.replace("%", ""));
      const resolved = Number.isFinite(numericAlpha)
        ? alpha.endsWith("%")
          ? String(numericAlpha / 100)
          : String(numericAlpha)
        : "1";
      return { rgb: `${r} ${g} ${b}`, alpha: resolved };
    }
    return { rgb: "255 255 255", alpha: "1" };
  }

  const hexMatch = /^#([0-9a-f]{3,8})$/i.exec(text);
  if (hexMatch) {
    let hex = hexMatch[1];
    if (hex.length === 3) {
      hex = hex
        .split("")
        .map((ch) => ch + ch)
        .join("");
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const alpha =
        hex.length === 8 ? Number((parseInt(hex.slice(6, 8), 16) / 255).toFixed(3)) : 1;
      return { rgb: `${r} ${g} ${b}`, alpha: String(alpha) };
    }
  }

  return { rgb: "255 255 255", alpha: "1" };
}

/** 表面令牌 → (rgb, base-alpha) 的映射；未知或已拆分的主题保持原样 */
const SURFACE_TOKEN_MAP: Array<[string, string, string]> = [
  ["--td-card-bg", "--td-card-rgb", "--td-card-base-alpha"],
  ["--td-item-bg", "--td-item-rgb", "--td-item-base-alpha"],
  ["--td-card-border", "--td-border-rgb", "--td-border-base-alpha"],
];

/** 强调色/语义色 → rgb 三元组映射，供方案 A 微光边框与投影使用 */
const COLOR_RGB_MAP: Array<[string, string]> = [
  ["--td-accent", "--td-accent-rgb"],
  ["--td-danger", "--td-danger-rgb"],
];

/**
 * 把主题的 rgba 表面令牌补出 RGB 与基础 alpha 变量
 *
 * 主题插件可以继续只写 `--td-card-bg: rgba(...)`，这里统一拆分；
 * 显式提供 `-rgb` / `-base-alpha` 的新式主题不会被覆盖。
 */
export function normalizeSurfaceTokens(
  tokens: Record<string, string>,
): Record<string, string> {
  const normalized: Record<string, string> = { ...tokens };
  for (const [source, rgbKey, alphaKey] of SURFACE_TOKEN_MAP) {
    const raw = tokens[source];
    if (!raw) {
      continue;
    }
    if (tokens[rgbKey] && tokens[alphaKey]) {
      continue;
    }
    const { rgb, alpha } = splitColorToken(raw);
    normalized[rgbKey] = normalized[rgbKey] ?? rgb;
    normalized[alphaKey] = normalized[alphaKey] ?? alpha;
  }
  for (const [source, rgbKey] of COLOR_RGB_MAP) {
    const raw = tokens[source];
    if (!raw || tokens[rgbKey]) {
      continue;
    }
    normalized[rgbKey] = splitColorToken(raw).rgb;
  }
  return normalized;
}
/**
 * 清理主题插件自定义 CSS 中的危险指令，防止外链加载与脚本执行
 */
export function sanitizeThemeCss(cssText: string): string {
  return cssText
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<\/?script[^>]*>/gi, "")
    .replace(/@import[^;]*;/gi, "")
    .replace(/url\(\s*['"]?\s*https?:[^)]*\)/gi, "none")
    .replace(/expression\s*\((?:[^()]*|\([^()]*\))*\)/gi, "none");
}

/**
 * 将主题 token 映射与净化后的 CSS 注入目标文档
 */
/** 由 --td-text-primary 亮度推断明暗主题：浅色文字用于深色主题 */
export function schemeFromTokens(tokens: Record<string, string>): "light" | "dark" {
  const raw = (tokens["--td-text-primary"] ?? "#0f172a").trim().replace("#", "");
  if (raw.length < 6) {
    return "light";
  }
  const r = Number.parseInt(raw.slice(0, 2), 16);
  const g = Number.parseInt(raw.slice(2, 4), 16);
  const b = Number.parseInt(raw.slice(4, 6), 16);
  if ([r, g, b].some((value) => Number.isNaN(value))) {
    return "light";
  }
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance > 0.5 ? "dark" : "light";
}

/**
 * 主题基线：任何主题（内置、插件、第三方）都可以只声明自己关心的令牌，
 * 缺的部分由此补齐。
 *
 * 为什么必须有：组件里有 `color: var(--td-text-secondary)` 这类写法，
 * 一旦主题没给这个变量，声明就会「无效 → 继承」，最终可能继承到深色文字，
 * 在深色主题上就是「字看不见」。插件主题不可能跟得上宿主每次新增令牌，
 * 所以兜底必须放在宿主这一侧，而不是要求每个主题作者补全。
 */
const BASE_TOKENS_LIGHT: Record<string, string> = {
  "--td-text-primary": "#0f172a",
  "--td-text-secondary": "#475569",
  "--td-text-muted": "#64748b",
  "--td-warning": "#b45309",
  "--td-on-accent": "#ffffff",
  "--td-accent": "#2563eb",
  "--td-accent-rgb": "37 99 235",
  "--td-danger": "#e11d48",
  "--td-danger-rgb": "225 29 72",
  "--td-success": "#0f766e",
  "--td-card-bg": "rgb(255 255 255 / 0.66)",
  "--td-item-bg": "rgb(255 255 255 / 0.56)",
  "--td-card-border": "rgb(255 255 255 / 0.78)",
  "--td-card-radius": "14px",
  "--td-scrim-rgb": "15 23 42",
  "--td-avatar-1": "#4f7cf0",
  "--td-avatar-2": "#d98a3d",
  "--td-avatar-3": "#2f8d83",
  "--td-avatar-4": "#8b5cf6",
  "--td-avatar-5": "#db2777",
  "--td-avatar-6": "#64748b",
};

const BASE_TOKENS_DARK: Record<string, string> = {
  "--td-text-primary": "#f1f5f9",
  "--td-text-secondary": "#cbd5e1",
  "--td-text-muted": "#94a3b8",
  "--td-warning": "#fbbf24",
  "--td-on-accent": "#0b1220",
  "--td-accent": "#38bdf8",
  "--td-accent-rgb": "56 189 248",
  "--td-danger": "#fb7185",
  "--td-danger-rgb": "251 113 133",
  "--td-success": "#2dd4bf",
  "--td-card-bg": "rgb(34 40 52 / 0.72)",
  "--td-item-bg": "rgb(255 255 255 / 0.06)",
  "--td-card-border": "rgb(255 255 255 / 0.14)",
  "--td-card-radius": "14px",
  "--td-scrim-rgb": "255 255 255",
  "--td-avatar-1": "#7aa2ff",
  "--td-avatar-2": "#ffb27a",
  "--td-avatar-3": "#6fd3c7",
  "--td-avatar-4": "#c4b5fd",
  "--td-avatar-5": "#f9a8d4",
  "--td-avatar-6": "#94a3b8",
};

/** 某套明暗方案的完整基线令牌（测试会核对它覆盖了 UI 用到的每个令牌） */
export function baseTokensFor(scheme: "light" | "dark"): Record<string, string> {
  return scheme === "dark" ? { ...BASE_TOKENS_DARK } : { ...BASE_TOKENS_LIGHT };
}

export function applyThemeTokens(
  doc: Document,
  tokens: Record<string, string>,
  cssText: string,
  options?: { alpha?: number },
): void {
  const rootStyle = doc.documentElement.style;
  const normalized = normalizeSurfaceTokens(tokens);
  const scheme = schemeFromTokens(normalized);
  // 原生控件（日期/时间选择器）跟随主题明暗，避免深色卡片里冒出白色控件
  doc.documentElement.dataset.tdScheme = scheme;
  // 先铺基线再叠主题：主题缺哪个令牌都不会留下"未定义 → 继承"的坑
  const merged = { ...baseTokensFor(scheme), ...normalized };
  for (const [key, value] of Object.entries(merged)) {
    if (key.startsWith("--td-")) {
      rootStyle.setProperty(key, value);
    }
  }
  // 绝对不透明度（0.30 ~ 1.0）：100% 即真·完全不透明（alpha = 1），条目/边框按相对主题基准缩放保证浅深主题皆可读
  const alpha = clampCardOpacity(options?.alpha);
  const cardRgb = normalized["--td-card-rgb"] ?? "255 255 255";
  const cardBaseAlpha =
    Number(normalized["--td-card-base-alpha"] ?? "0.66") || 0.66;
  const itemRgb = normalized["--td-item-rgb"] ?? cardRgb;
  const itemBaseAlpha =
    Number(normalized["--td-item-base-alpha"] ?? "0.56") || 0.56;
  const borderRgb = normalized["--td-border-rgb"] ?? "255 255 255";
  const borderBaseAlpha =
    Number(normalized["--td-border-base-alpha"] ?? "0.78") || 0.78;

  const safeBase = Math.max(cardBaseAlpha, 0.2);
  const detailScale = Math.max(0.45, Math.min(1.5, alpha / safeBase));
  const itemAlpha = Number(
    Math.min(0.95, Math.max(0.04, itemBaseAlpha * detailScale)).toFixed(3),
  );
  const borderAlpha = Number(
    (alpha >= 0.99
      ? Math.max(borderBaseAlpha, 0.92)
      : Math.min(1, Math.max(0.12, borderBaseAlpha * detailScale))
    ).toFixed(3),
  );

  rootStyle.setProperty("--td-alpha", String(alpha));
  rootStyle.setProperty("--td-detail-scale", String(Number(detailScale.toFixed(3))));
  rootStyle.setProperty("--td-card-bg", `rgb(${cardRgb} / ${alpha})`);
  rootStyle.setProperty("--td-item-bg", `rgb(${itemRgb} / ${itemAlpha})`);
  rootStyle.setProperty("--td-card-border", `rgb(${borderRgb} / ${borderAlpha})`);
  // 低透明度下加文字阴影兜底（CSS 按 data 属性匹配，避免给每张卡片挂类）
  doc.documentElement.dataset.tdAlphaContrast =
    alpha < ALPHA_CONTRAST_THRESHOLD ? "1" : "0";

  let styleEl = doc.getElementById("td-theme-plugin-css") as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement("style");
    styleEl.id = "td-theme-plugin-css";
    doc.head.appendChild(styleEl);
  }
  styleEl.textContent = sanitizeThemeCss(cssText);
}

/**
 * 所有合法的 `--td-*` 令牌名：内置主题自带的 + 运行时派生的。
 *
 * 新增界面只允许引用这里的令牌（设计文档 §11.1.1）。写死颜色或引用不存在的令牌，
 * `themeTokens.test.ts` 会直接失败——这是"先扩令牌表再写组件"那条铁律的机制保障。
 */
export const THEME_TOKEN_NAMES: string[] = [
  ...new Set([
    ...BUILTIN_FALLBACK_THEMES.flatMap((theme) => Object.keys(theme.tokens)),
    ...SURFACE_TOKEN_MAP.flatMap(([source, rgbKey, alphaKey]) => [
      source,
      rgbKey,
      alphaKey,
    ]),
    ...COLOR_RGB_MAP.flatMap(([source, rgbKey]) => [source, rgbKey]),
    "--td-alpha",
    "--td-detail-scale",
  ]),
].sort();
