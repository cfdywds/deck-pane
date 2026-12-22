// 主题引擎：CSS 安全净化、--td-* 样式变量注入、内置主题兜底与插件主题合并
import type {
  LoadedPlugin,
  LoadedTheme,
  ThemeAmbientSpec,
  ThemeCardAppearanceSpec,
  ThemeChromeKind,
  ThemeChromeVisibility,
  ThemeItemSurface,
  ThemeLayoutPresetSpec,
  ThemePlacementStrategy,
  ThemeSplitMode,
  ThemeSurfaceMode,
  ThemeSurfaceSpec,
  ThemeTileStyle,
} from "./ipc";
import type {
  AmbientClockMode,
  CardDragMode,
  CardHitShape,
  CardInstance,
  CardShellMode,
  CardTypeContribution,
  DesktopChromeMode,
  DockSettings,
  ThemeWorkspaceLayoutRef,
} from "./types";

/** 归一化后的主题包完整外观规格（所有字段均已兜底到默认值） */
export interface ResolvedThemeAppearance {
  surface: Required<ThemeSurfaceSpec>;
  chrome: {
    kind: ThemeChromeKind;
    orbId?: string;
  };
  ambient: Required<ThemeAmbientSpec>;
  layoutPreset?: ThemeLayoutPresetSpec;
  workspace: {
    splitMode: ThemeSplitMode;
    layout?: ThemeWorkspaceLayoutRef;
  };
  placement: {
    strategy: ThemePlacementStrategy;
    spineWidth?: number;
  };
  cardPresets?: Record<string, ThemeCardAppearanceSpec>;
}

/** 单张卡片解析后的桌面/抽屉渲染形态 */
export interface ResolvedCardPresentation {
  variant: "standard" | "compact";
  shell: CardShellMode;
  hitShape: CardHitShape;
  dragMode: CardDragMode;
  resizable: boolean;
}

/** 方向 3「小智分区 + 异形微件贴纸」内置卡片默认形态映射（严格对齐 32px 节距栅格：n*32 - 16） */
export const MINIMAL_FRAMELESS_CARD_PRESETS: Record<string, ThemeCardAppearanceSpec> = {
  "desktop-clock": {
    variant: "compact",
    shell: "shaped",
    hitShape: "circle",
    dragMode: "body",
    resizable: false,
    hidden: false,
    defaultSize: { width: 176, height: 176 },
  },
  mail: {
    variant: "compact",
    shell: "shaped",
    hitShape: "rect",
    dragMode: "body",
    resizable: false,
    defaultSize: { width: 368, height: 48 },
  },
  "quick-commands": {
    variant: "compact",
    shell: "shaped",
    hitShape: "rect",
    dragMode: "body",
    resizable: false,
    defaultSize: { width: 368, height: 48 },
  },
  "todo-list": {
    variant: "standard",
    shell: "standard",
    hitShape: "rect",
    dragMode: "header",
    resizable: true,
    defaultSize: { width: 368, height: 208 },
  },
  vault: {
    variant: "compact",
    shell: "standard",
    hitShape: "rect",
    dragMode: "header",
    resizable: true,
    defaultSize: { width: 176, height: 176 },
  },
  "desktop-organizer": {
    variant: "compact",
    shell: "standard",
    hitShape: "rect",
    dragMode: "header",
    resizable: true,
    defaultSize: { width: 432, height: 400 },
  },
};

/** 内置 2 套核心主题兜底定义（风格 B · 经典通透，风格 D · 极简无框雪镜） */
export const BUILTIN_FALLBACK_THEMES: LoadedTheme[] = [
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
    surface: {
      mode: "card",
      itemSurface: "pill",
      tileStyle: "badge",
      chromeVisibility: "always",
    },
    chrome: { kind: "orb" },
    ambient: { clock: false, clockStyle: "regular", scrim: false },
    layoutPreset: { kind: "classic-bento" },
    workspace: { splitMode: "organizer-left" },
    placement: { strategy: "flow-top-left" },
    cardPresets: {
      "desktop-clock": { hidden: true },
    },
  },
  {
    id: "minimal-frameless",
    name: "风格 D · 极简无框雪镜",
    tokens: {
      "--td-card-bg": "rgba(246, 250, 255, 0.84)",
      "--td-card-border": "rgba(255, 255, 255, 0.92)",
      "--td-card-radius": "20px",
      "--td-card-shadow": "0 14px 34px rgba(15, 32, 58, 0.14)",
      "--td-hover-card-bg": "rgba(255, 255, 255, 0.92)",
      "--td-hover-card-border": "rgba(2, 132, 199, 0.45)",
      "--td-text-shadow": "none",
      "--td-text-primary": "#0f172a",
      "--td-text-secondary": "#334155",
      "--td-text-muted": "#64748b",
      "--td-item-bg": "rgba(255, 255, 255, 0.68)",
      "--td-item-border": "rgba(15, 23, 42, 0.08)",
      "--td-item-radius": "12px",
      "--td-scrim-rgb": "15 23 42",
      "--td-scrim-base-alpha": "0.08",
      "--td-accent": "#0284c7",
      "--td-warning": "#b45309",
      "--td-on-accent": "#ffffff",
      "--td-avatar-1": "#0284c7",
      "--td-avatar-2": "#c2410c",
      "--td-avatar-3": "#0f766e",
      "--td-avatar-4": "#7c3aed",
      "--td-avatar-5": "#be185d",
      "--td-avatar-6": "#475569",
      "--td-danger": "#e11d48",
      "--td-success": "#0f766e",
    },
    css: "",
    surface: {
      mode: "minimal",
      itemSurface: "bare",
      tileStyle: "icon-only",
      chromeVisibility: "hover",
    },
    chrome: {
      kind: "orb",
      orbId: "builtin.orb-halo",
    },
    ambient: {
      clock: false,
      clockStyle: "regular",
      scrim: false,
    },
    layoutPreset: {
      kind: "minimal-symmetric",
    },
    workspace: {
      splitMode: "none",
    },
    placement: {
      strategy: "perimeter-spine",
      spineWidth: 368,
    },
    cardPresets: MINIMAL_FRAMELESS_CARD_PRESETS,
  },
];

/** 全局设置默认对象（供桌面、抽屉与设置窗口统一复用） */
export const DEFAULT_DOCK_SETTINGS: DockSettings = {
  themeId: "adaptive-clear",
  dockEdge: "right",
  drawerTrigger: "both",
  hoverDebounceMs: 120,
  hideDelayMs: 300,
  fullscreenQuiet: true,
  layoutLocked: false,
  autostart: false,
  singleClickOpen: false,
  cardOpacity: 0.34,
  privacy: {
    autoLockMinutes: 5,
    lockOnBlur: false,
    helloEnabled: true,
    protection: { "plugin:mail": true, "core:vault": true },
  },
  orbPosition: {
    xPct: 0.94,
    yPct: 0.85,
  },
  orbStyle: "auto",
  desktopChromeMode: "auto",
  ambientClock: "auto",
  hotkeys: {
    toggleDrawer: "Shift+Space",
    newCard: "Ctrl+Alt+N",
    quickNote: "Ctrl+Alt+Q",
    globalSearch: "Ctrl+Alt+F",
    toggleCommandBar: "Ctrl+Alt+Space",
    toggleSelectionAi: "Ctrl+Alt+A",
  },
  reminders: {
    migratedAt: null,
    defaultDelivery: "auto",
    quietHours: null,
    capsuleEnabled: true,
    capsulePinned: false,
  },
  ignoredPluginVersions: {},
  fontFamily: "",
  fontScale: 1,
  autoCheckUpdates: true,
  ignoredAppVersion: null,
  ingressEnabled: false,
  ingressPort: null,
  enabledPlugins: [
    "builtin.themes",
    "builtin.clipboard",
    "builtin.todo",
    "builtin.commands",
    "builtin.monitor-pomodoro",
    "builtin.desktop-organizer",
    "builtin.ai",
  ],
};

// ---------- 全局字体与字号缩放 ----------

/** 系统默认字体栈：用户未指定字体时的兜底，保证中英文、符号与 emoji 都能回退 */
export const SYSTEM_DEFAULT_FONT_STACK =
  '-apple-system, "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", ' +
  '"PingFang SC", "Noto Sans CJK SC", system-ui, sans-serif, ' +
  '"Apple Color Emoji", "Segoe UI Emoji"';

/** 等宽字体栈：命令输出、代码片段与倒计时数字固定列宽，只随字号缩放 */
export const DEFAULT_FONT_MONO_STACK =
  "'Cascadia Mono', Consolas, 'Courier New', var(--td-font-family)";

/** 全局字号缩放的合法区间与步进（与 Rust 侧 FONT_SCALE_MIN/MAX 保持一致） */
export const MIN_FONT_SCALE = 0.85;
export const MAX_FONT_SCALE = 1.3;
export const FONT_SCALE_STEP = 0.05;

/** 提醒胶囊字号封顶区间：折叠态 220×44 与展开态 380px 宽都不允许溢出 */
export const MIN_CAPSULE_FONT_SCALE = 0.95;
export const MAX_CAPSULE_FONT_SCALE = 1.08;

/** 磁贴格子字号封顶区间：格子几何由 tileSize 决定，文字只能微调避免标题截断 */
export const MIN_TILE_FONT_SCALE = 0.92;
export const MAX_TILE_FONT_SCALE = 1.12;

/**
 * 归一全局字号缩放：非法值回退 1，越界钳到 0.85 ~ 1.30，并按 0.05 步进取整
 *
 * 按步进取整是为了让滑杆、档位按钮与手改配置文件三条入口落到同一组值上，
 * 避免出现 1.0333 这种滑杆根本回不去的中间态。
 */
export function clampFontScale(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) {
    return 1;
  }
  const stepped = Math.round(numeric / FONT_SCALE_STEP) * FONT_SCALE_STEP;
  const bounded = Math.min(MAX_FONT_SCALE, Math.max(MIN_FONT_SCALE, stepped));
  return Number(bounded.toFixed(2));
}

/** 胶囊窗口字号缩放：先归一再封顶到 0.95 ~ 1.08 */
export function clampCapsuleFontScale(scale: unknown): number {
  const base = clampFontScale(scale);
  return Number(
    Math.min(MAX_CAPSULE_FONT_SCALE, Math.max(MIN_CAPSULE_FONT_SCALE, base)).toFixed(2),
  );
}

/** 磁贴格子字号缩放：先归一再封顶到 0.92 ~ 1.12 */
export function clampTileFontScale(scale: unknown): number {
  const base = clampFontScale(scale);
  return Number(
    Math.min(MAX_TILE_FONT_SCALE, Math.max(MIN_TILE_FONT_SCALE, base)).toFixed(2),
  );
}

/**
 * 清洗字体家族名：剔除能闭合声明或注入新规则的字符
 *
 * 字体名会被拼进 `cssText` 的 `font-family`，只要漏一个分号或花括号，
 * 主题插件那条链路就成了任意样式注入的入口，所以这里按字符白名单思路过滤。
 */
export function sanitizeFontFamilyName(raw: unknown): string {
  if (typeof raw !== "string") {
    return "";
  }
  const cleaned = raw
    .trim()
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[;{}"'\\<>()\]:!]/g, "")
    .trim();
  return cleaned.slice(0, 96).trim();
}

/**
 * 解析最终写入 `--td-font-family` 的字体栈
 *
 * 非空时把用户选择的字体放在最前面，后面仍接系统默认栈：
 * 缺字形（生僻字、繁体、emoji）时由后续字体自动回退，不会出现豆腐块。
 */
export function resolveFontFamilyStack(fontFamily?: string): string {
  const cleaned = sanitizeFontFamilyName(fontFamily);
  if (!cleaned) {
    return SYSTEM_DEFAULT_FONT_STACK;
  }
  return `"${cleaned}", ${SYSTEM_DEFAULT_FONT_STACK}`;
}

/** 最近一次注入到文档的字体设置：供磁贴、邮件预览等需要按 px 计算的场景同步 */
let appliedFontScale = 1;
let appliedFontFamily = SYSTEM_DEFAULT_FONT_STACK;
let appliedAppearance: ResolvedThemeAppearance = resolveThemeAppearance(undefined);
const fontScaleListeners = new Set<(scale: number) => void>();
const appearanceListeners = new Set<(appearance: ResolvedThemeAppearance) => void>();

/** 读取当前生效的字号缩放（未注入过时为 1） */
export function getAppliedFontScale(): number {
  return appliedFontScale;
}

/** 读取当前生效的字体族栈（未注入过时为系统默认栈） */
export function getAppliedFontFamily(): string {
  return appliedFontFamily;
}

/** 读取当前生效的 Theme Pack v2 外观解析结果 */
export function getAppliedAppearance(): ResolvedThemeAppearance {
  return appliedAppearance;
}

/** 订阅字体设置变化（applyThemeTokens 每次注入后广播），返回退订函数 */
export function subscribeAppliedFontScale(
  listener: (scale: number) => void,
): () => void {
  fontScaleListeners.add(listener);
  return () => {
    fontScaleListeners.delete(listener);
  };
}

/** 订阅 Theme Pack v2 外观变化，返回退订函数 */
export function subscribeAppliedAppearance(
  listener: (appearance: ResolvedThemeAppearance) => void,
): () => void {
  appearanceListeners.add(listener);
  return () => {
    appearanceListeners.delete(listener);
  };
}

/** 记录并广播新的字体设置与外观（内部使用，仅 applyThemeTokens 调用） */
function publishAppliedFont(
  scale: number,
  family: string,
  appearance: ResolvedThemeAppearance,
): void {
  appliedFontScale = scale;
  appliedFontFamily = family;
  appliedAppearance = appearance;
  for (const listener of fontScaleListeners) {
    listener(scale);
  }
  for (const listener of appearanceListeners) {
    listener(appearance);
  }
}

/**
 * 组装需要下发给沙箱插件的字体令牌
 *
 * 第三方插件在独立 iframe 里拿不到宿主 `:root` 的变量，
 * 只能靠 `td-plugin-context` 的 themeTokens 下发，因此这里单列一份。
 */
export function buildRuntimeFontTokens(
  fontFamily?: string,
  fontScale?: number,
): Record<string, string> {
  return {
    "--td-font-family": resolveFontFamilyStack(fontFamily),
    "--td-font-scale": String(clampFontScale(fontScale)),
    "--td-font-mono": DEFAULT_FONT_MONO_STACK,
  };
}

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

/** 提取指定主题预设的默认卡片透明度（例如 light-frosted = 0.66、adaptive-clear = 0.34、soft-mica = 0.72） */export function resolveThemeDefaultOpacity(theme: LoadedTheme): number {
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
 * 清理主题插件自定义 CSS 中的危险指令与禁用高开销 GPU 模糊属性，
 * 防止外链加载、脚本执行以及大面积 backdrop-filter 导致显存飙升。
 */
export function sanitizeThemeCss(cssText: string): string {
  return cssText
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<\/?script[^>]*>/gi, "")
    .replace(/@import[^;]*;/gi, "")
    .replace(/url\(\s*['"]?\s*https?:[^)]*\)/gi, "none")
    .replace(/expression\s*\((?:[^()]*|\([^()]*\))*\)/gi, "none")
    .replace(/(?:^|[;{\s])(?:-webkit-)?backdrop-filter\s*:[^;{}]*;?/gi, (m) =>
      m.startsWith("{") ? "{" : "",
    );
}

/** 归一化 Theme Pack v2 外观规格，缺省自动回退默认经典磨砂卡 + 悬浮球 */
export function resolveThemeAppearance(theme?: LoadedTheme | null): ResolvedThemeAppearance {
  const modeRaw = theme?.surface?.mode;
  const mode: ThemeSurfaceMode =
    modeRaw === "minimal" || modeRaw === "frameless" ? modeRaw : "card";
  const itemRaw = theme?.surface?.itemSurface;
  const itemSurface: ThemeItemSurface = itemRaw === "bare" ? "bare" : "pill";
  const tileRaw = theme?.surface?.tileStyle;
  const tileStyle: ThemeTileStyle = tileRaw === "icon-only" ? "icon-only" : "badge";
  const chromeVisRaw = theme?.surface?.chromeVisibility;
  const chromeVisibility: ThemeChromeVisibility =
    chromeVisRaw === "hover" ? "hover" : "always";
  const chromeKind: ThemeChromeKind =
    theme?.chrome?.kind === "bottom-dock" ? "bottom-dock" : "orb";

  return {
    surface: {
      mode,
      itemSurface,
      tileStyle,
      chromeVisibility,
    },
    chrome: {
      kind: chromeKind,
      orbId: theme?.chrome?.orbId,
    },
    ambient: {
      clock: Boolean(theme?.ambient?.clock),
      clockStyle: theme?.ambient?.clockStyle === "thin" ? "thin" : "regular",
      scrim: Boolean(theme?.ambient?.scrim),
    },
    layoutPreset: theme?.layoutPreset,
    workspace: {
      splitMode:
        theme?.workspace?.splitMode === "none" ? "none" : "organizer-left",
      layout: theme?.workspace?.layout?.layoutId
        ? {
            layoutId: theme.workspace.layout.layoutId,
            defaultVariant: theme.workspace.layout.defaultVariant,
            config: theme.workspace.layout.config,
          }
        : undefined,
    },
    placement: {
      strategy:
        theme?.placement?.strategy === "perimeter-spine"
          ? "perimeter-spine"
          : "flow-top-left",
      spineWidth: theme?.placement?.spineWidth,
    },
    cardPresets: theme?.cardPresets,
  };
}

/**
 * 结合当前主题包 `cardPresets` 与 `placement.spineWidth` 计算新建卡片在当前主题下的初始宽高。
 */
export function resolveNewCardSizeForTheme(
  draft: { kind: string; pluginTypeId?: string; defaultSize: { width: number; height: number } },
  appearance?: ResolvedThemeAppearance | null,
): { width: number; height: number } {
  const key = draft.pluginTypeId ?? draft.kind;
  const preset = appearance?.cardPresets?.[key];
  if (preset?.defaultSize) {
    return {
      width: preset.defaultSize.width,
      height: preset.defaultSize.height,
    };
  }
  if (preset?.variant === "compact") {
    const compactSize = recommendedSizeForCardVariant(
      {
        kind: draft.kind as CardInstance["kind"],
        pluginTypeId: draft.pluginTypeId,
        desktopLayout: { xPct: 0, yPct: 0, width: draft.defaultSize.width, height: draft.defaultSize.height },
      },
      "compact",
      appearance,
    );
    if (compactSize) {
      return compactSize;
    }
  }
  const spineW =
    appearance?.placement.strategy === "perimeter-spine"
      ? appearance.placement.spineWidth
      : undefined;
  if (spineW && key !== "desktop-organizer") {
    return {
      width: spineW,
      height: Math.min(draft.defaultSize.height, 208),
    };
  }
  return draft.defaultSize;
}

/** 是否支持「贴纸紧凑 / 完整卡片」单卡外观切换 */
export function supportsCompactCardVariant(
  card: Pick<CardInstance, "kind" | "pluginTypeId">,
  appearance?: ResolvedThemeAppearance | null,
): boolean {
  const key = card.pluginTypeId ?? card.kind;
  // 是否支持单卡紧凑覆写由当前主题是否声明该卡片的 cardPresets 决定；
  // 不能在经典主题里因为卡片来自雪镜主题的预设表而继续提供/保留紧凑外观。
  return Boolean(appearance?.cardPresets?.[key]);
}

/** 切换单卡「贴纸紧凑 / 完整卡片 / 随主题」时的推荐尺寸（严格对齐 32px 节距栅格：n*32 - 16） */
export function recommendedSizeForCardVariant(
  card: Pick<CardInstance, "kind" | "pluginTypeId" | "desktopLayout">,
  targetVariant: "standard" | "compact",
  appearance?: ResolvedThemeAppearance | null,
): { width: number; height: number } | null {
  const key = card.pluginTypeId ?? card.kind;
  const preset = appearance?.cardPresets?.[key];
  if (targetVariant === "compact") {
    if (preset?.defaultSize) {
      return {
        width: preset.defaultSize.width,
        height: preset.defaultSize.height,
      };
    }
    return null;
  }
  if (key === "mail") return { width: 336, height: 336 };
  if (key === "quick-commands") return { width: 304, height: 272 };
  if (key === "todo-list") return { width: 336, height: 368 };
  if (key === "vault") return { width: 304, height: 240 };
  if (preset?.variant !== "compact" && preset?.defaultSize) {
    return {
      width: preset.defaultSize.width,
      height: preset.defaultSize.height,
    };
  }
  return null;
}

/** 解析单卡当前实际生效的形态、壳体、命中轮廓与拖拽交互 */
export function resolveCardPresentation(
  card: Pick<CardInstance, "kind" | "pluginTypeId" | "appearanceVariant">,
  appearance?: ResolvedThemeAppearance | null,
  containerVariant: "desktop" | "drawer" = "desktop",
  cardType?: Pick<CardTypeContribution, "shell" | "hitShape" | "dragMode" | "resizable">,
): ResolvedCardPresentation {
  if (containerVariant === "drawer") {
    return {
      variant: "standard",
      shell: "standard",
      hitShape: "rect",
      dragMode: "header",
      resizable: true,
    };
  }

  const key = card.pluginTypeId ?? card.kind;
  const themePreset = appearance?.cardPresets?.[key];
  const compactFallback = MINIMAL_FRAMELESS_CARD_PRESETS[key];

  if (card.appearanceVariant === "standard") {
    return {
      variant: "standard",
      shell: cardType?.shell === "shaped" && !compactFallback ? "shaped" : "standard",
      hitShape: cardType?.shell === "shaped" && !compactFallback ? (cardType.hitShape ?? "rect") : "rect",
      dragMode: cardType?.shell === "shaped" && !compactFallback ? (cardType.dragMode ?? "header") : "header",
      resizable: cardType?.resizable ?? true,
    };
  }

  if (card.appearanceVariant === "compact") {
    // 当前主题没有声明该卡片 compact 形态时，忽略卡片上可能从旧主题残留的 compact 覆写。
    const spec = themePreset;
    return {
      variant: themePreset ? "compact" : "standard",
      shell: spec?.shell ?? cardType?.shell ?? "standard",
      hitShape: spec?.hitShape ?? cardType?.hitShape ?? "rect",
      dragMode: spec?.dragMode ?? cardType?.dragMode ?? "header",
      resizable: spec?.resizable ?? cardType?.resizable ?? true,
    };
  }

  // auto：跟随主题预设，缺省沿用卡片/插件自身声明
  if (themePreset) {
    return {
      variant: themePreset.variant === "compact" ? "compact" : "standard",
      shell: themePreset.shell ?? cardType?.shell ?? "standard",
      hitShape: themePreset.hitShape ?? cardType?.hitShape ?? "rect",
      dragMode: themePreset.dragMode ?? cardType?.dragMode ?? "header",
      resizable: themePreset.resizable ?? cardType?.resizable ?? true,
    };
  }

  return {
    variant: "standard",
    shell: cardType?.shell ?? "standard",
    hitShape: cardType?.hitShape ?? "rect",
    dragMode: cardType?.dragMode ?? "header",
    resizable: cardType?.resizable ?? true,
  };
}

/** 结合用户设置偏好与当前激活主题，解析桌面端实际使用的控制岛形态 */
export function resolveEffectiveDesktopChrome(
  chromeMode: DesktopChromeMode | undefined,
  theme?: LoadedTheme | null,
): ThemeChromeKind {
  if (chromeMode === "orb" || chromeMode === "bottom-dock") {
    return chromeMode;
  }
  return resolveThemeAppearance(theme).chrome.kind;
}

/** 结合用户设置偏好与当前激活主题，解析是否启用桌面居中数字时钟 */
export function resolveEffectiveAmbientClock(
  clockMode: AmbientClockMode | undefined,
  theme?: LoadedTheme | null,
): boolean {
  if (clockMode === "on") return true;
  if (clockMode === "off") return false;
  return resolveThemeAppearance(theme).ambient.clock;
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
  "--td-card-shadow": "0 4px 12px rgb(15 23 42 / 0.09)",
  "--td-hover-card-bg": "rgb(255 255 255 / 0.76)",
  "--td-hover-card-border": "rgb(255 255 255 / 0.88)",
  "--td-text-shadow": "none",
  "--td-item-border": "transparent",
  "--td-item-radius": "10px",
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
  "--td-card-shadow": "0 4px 12px rgb(15 23 42 / 0.24)",
  "--td-hover-card-bg": "rgb(15 23 42 / 0.44)",
  "--td-hover-card-border": "rgb(255 255 255 / 0.16)",
  "--td-text-shadow": "none",
  "--td-item-border": "transparent",
  "--td-item-radius": "10px",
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
  options?: {
    alpha?: number;
    fontFamily?: string;
    fontScale?: number;
    appearance?: ResolvedThemeAppearance;
  },
): void {
  const rootStyle = doc.documentElement.style;
  const normalized = normalizeSurfaceTokens(tokens);
  const scheme = schemeFromTokens(normalized);
  const appearance = options?.appearance ?? resolveThemeAppearance(undefined);
  // 原生控件（日期/时间选择器）跟随主题明暗，避免深色卡片里冒出白色控件
  doc.documentElement.dataset.tdScheme = scheme;
  // Theme Pack v2 语义挂钩（作用域通过 [data-window] 分流，桌面无框不误伤抽屉/设置）
  doc.documentElement.dataset.tdSurface = appearance.surface.mode;
  doc.documentElement.dataset.tdItemSurface = appearance.surface.itemSurface;
  doc.documentElement.dataset.tdTileStyle = appearance.surface.tileStyle;
  doc.documentElement.dataset.tdChromeVisibility = appearance.surface.chromeVisibility;
  // 先铺基线再叠主题：主题缺哪个令牌都不会留下"未定义 → 继承"的坑
  const merged = { ...baseTokensFor(scheme), ...normalized };
  if (appearance.surface.mode === "frameless") {
    merged["--td-card-shadow"] = normalized["--td-card-shadow"] ?? "none";
    merged["--td-text-shadow"] =
      normalized["--td-text-shadow"] ?? "0 2px 8px rgba(15, 23, 42, 0.62)";
  } else if (appearance.surface.mode === "minimal") {
    merged["--td-card-shadow"] = normalized["--td-card-shadow"] ?? "none";
  }
  for (const [key, value] of Object.entries(merged)) {
    if (key.startsWith("--td-")) {
      rootStyle.setProperty(key, value);
    }
  }
  // 全局字体族与字号：字号交给 html 的 font-size 基准（见 index.css），
  // 组件里的 text-[Nrem] 与 Tailwind 的 text-xs/sm 会自动跟着缩放
  const fontScale = clampFontScale(options?.fontScale);
  const fontFamily = resolveFontFamilyStack(options?.fontFamily);
  rootStyle.setProperty("--td-font-family", fontFamily);
  rootStyle.setProperty("--td-font-scale", String(fontScale));
  rootStyle.setProperty("--td-capsule-font-scale", String(clampCapsuleFontScale(fontScale)));
  rootStyle.setProperty("--td-font-mono", DEFAULT_FONT_MONO_STACK);
  publishAppliedFont(fontScale, fontFamily, appearance);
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
    ...Object.keys(BASE_TOKENS_LIGHT),
    ...Object.keys(BASE_TOKENS_DARK),
    ...BUILTIN_FALLBACK_THEMES.flatMap((theme) => Object.keys(theme.tokens)),
    ...SURFACE_TOKEN_MAP.flatMap(([source, rgbKey, alphaKey]) => [
      source,
      rgbKey,
      alphaKey,
    ]),
    ...COLOR_RGB_MAP.flatMap(([source, rgbKey]) => [source, rgbKey]),
    "--td-alpha",
    "--td-detail-scale",
    "--td-font-family",
    "--td-font-scale",
    "--td-capsule-font-scale",
    "--td-font-mono",
  ]),
].sort();
