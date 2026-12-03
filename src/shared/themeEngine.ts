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
      "--td-item-bg": "rgba(255, 255, 255, 0.56)",
      "--td-accent": "#2563eb",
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
      "--td-item-bg": "rgba(255, 255, 255, 0.34)",
      "--td-accent": "#2563eb",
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
      "--td-item-bg": "rgba(255, 255, 255, 0.06)",
      "--td-accent": "#38bdf8",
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
  orbPosition: {
    xPct: 0.94,
    yPct: 0.85,
  },
  hotkeys: {
    toggleDrawer: "Alt+\\",
    newCard: "Ctrl+Alt+N",
    quickNote: "Ctrl+Alt+Q",
    globalSearch: "Ctrl+Alt+F",
  },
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
export function applyThemeTokens(
  doc: Document,
  tokens: Record<string, string>,
  cssText: string,
): void {
  const rootStyle = doc.documentElement.style;
  for (const [key, value] of Object.entries(tokens)) {
    if (key.startsWith("--td-")) {
      rootStyle.setProperty(key, value);
    }
  }

  let styleEl = doc.getElementById("td-theme-plugin-css") as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement("style");
    styleEl.id = "td-theme-plugin-css";
    doc.head.appendChild(styleEl);
  }
  styleEl.textContent = sanitizeThemeCss(cssText);
}
