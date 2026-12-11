// 发现页的浏览器预览（仅开发自测用，不参与生产构建）
//
// 目的：不启动 Tauri 窗口也能看到「发现页」在三套内置主题下的真实渲染，
// 用于检查"主题下控件看不清"这类问题。做法是给 @tauri-apps/api 的 invoke 打桩，
// 让真实组件走真实渲染路径，只有数据是假的。

import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../src/index.css";
import { PluginMarketPanel } from "../src/components/PluginMarketPanel";
import { PluginMissingCard } from "../src/components/PluginMissingCard";
import { BUILTIN_FALLBACK_THEMES, applyThemeTokens } from "../src/shared/themeEngine";

const sampleIndex = {
  schemaVersion: 1,
  format: 1,
  source: "network",
  fetchedAt: new Date().toISOString(),
  stale: false,
  index: {
    format: 1,
    generatedAt: new Date().toISOString(),
    tags: [
      { id: "theme", title: { zh: "主题与外观", en: "Themes" } },
      { id: "tools", title: { zh: "工具", en: "Tools" } },
      { id: "dev", title: { zh: "开发", en: "Dev" } },
    ],
    plugins: [
      {
        name: "@deckpane/themes-atelier",
        pluginId: "custom.atelier-themes",
        title: { zh: "质感美学主题集", en: "Atelier Themes" },
        description: { zh: "四套质感主题：晨雾、暮色、苔原、墨玉", en: "Four themes" },
        author: "Deck Pane",
        capabilities: ["theme"],
        tags: ["theme", "dark"],
        hostRequires: ">=1.0.0",
        icon: "icon.png",
        defaultVersion: "1.0.0",
        versions: [
          { version: "1.0.0", integrity: "sha512-x", tarball: "https://example.com/a.tgz", permissions: [] },
        ],
      },
      {
        name: "@deckpane/plugin-commands",
        pluginId: "builtin.commands",
        title: { zh: "快捷命令台", en: "Quick Commands" },
        description: { zh: "常用命令静默预览末尾 20 行输出，或一键在终端打开", en: "Run saved commands" },
        author: "Deck Pane",
        capabilities: ["card"],
        tags: ["tools", "dev"],
        hostRequires: ">=1.0.0",
        icon: "icon.png",
        defaultVersion: "1.0.0",
        versions: [
          { version: "1.0.0", integrity: "sha512-y", tarball: "https://example.com/b.tgz", permissions: ["shell.launch"] },
        ],
      },
      {
        name: "@deckpane/plugin-clipboard",
        pluginId: "builtin.clipboard",
        title: { zh: "剪贴板历史", en: "Clipboard History" },
        description: { zh: "文本与图片历史、搜索、星标与自动配额清理", en: "Clipboard history" },
        author: "Deck Pane",
        capabilities: ["card"],
        tags: ["tools"],
        hostRequires: ">=1.0.0",
        icon: "icon.png",
        defaultVersion: "1.0.0",
        versions: [
          { version: "1.0.0", integrity: "sha512-z", tarball: "https://example.com/c.tgz", permissions: ["clipboard.read"] },
        ],
      },
      {
        name: "@deckpane/plugin-future",
        pluginId: "custom.future",
        title: { zh: "需要更新的宿主", en: "Needs newer host" },
        description: { zh: "用于检查版本不兼容时的灰显样式", en: "Incompatible sample" },
        author: "third-party",
        capabilities: ["card", "widget"],
        tags: ["tools"],
        hostRequires: ">=9.0.0",
        icon: "icon.png",
        defaultVersion: "1.0.0",
        versions: [
          { version: "1.0.0", integrity: "sha512-w", tarball: "https://example.com/d.tgz", permissions: [] },
        ],
      },
      {
        name: "@deckpane/plugin-yanked",
        pluginId: "custom.yanked",
        title: { zh: "已下架示例", en: "Yanked sample" },
        description: { zh: "用于检查下架态", en: "Yanked sample" },
        author: "third-party",
        capabilities: ["card"],
        tags: ["tools"],
        yanked: true,
        yankedReason: "存在安全问题",
        icon: "icon.png",
        defaultVersion: "1.0.0",
        versions: [
          { version: "1.0.0", integrity: "sha512-v", tarball: "https://example.com/e.tgz", permissions: [] },
        ],
      },
    ],
  },
};

// 把 Tauri 的 IPC 打桩：只有数据是假的，组件与样式都是真的
let callbackId = 1;
const callbacks = new Map<number, unknown>();

// 开关：让 install_plugin 以权限升级错误拒绝，用来截图"需要确认新权限"那一态
let permissionGate = false;
export function setPermissionGate(value: boolean) {
  permissionGate = value;
}

const internals = {
  // listen() 需要这两个钩子：拿回调 id、以及注销
  transformCallback: (callback: unknown) => {
    const id = callbackId++;
    callbacks.set(id, callback);
    return id;
  },
  unregisterCallback: (id: number) => {
    callbacks.delete(id);
  },
  unregisterListener: () => {},
  invoke: async (command: string) => {
    switch (command) {
      case "plugin_market_index":
        return sampleIndex;
      case "app_version":
        return "1.0.0";
      case "install_plugin":
        if (permissionGate) {
          return Promise.reject({
            code: "E_PERMISSIONS",
            message: "新版本申请了额外权限，需要你确认后才会安装",
            detail: "新增权限：net.fetch",
            retryable: false,
          });
        }
        return { pluginId: "custom.atelier-themes", version: "1.0.0", path: "/tmp" };
      case "check_plugin_updates":
        return [
          {
            name: "@deckpane/plugin-clipboard",
            pluginId: "builtin.clipboard",
            current: "1.0.0",
            latest: "1.1.0",
          },
        ];
      case "plugin_market_detail":
        return "# 质感美学主题集\n\n四套主题，均为令牌级定制：\n\n- 晨雾：低饱和冷灰\n- 暮色：暖棕\n- 苔原：青绿\n- 墨玉：高对比\n";
      case "plugin:event|listen":
        return 1;
      default:
        return null;
    }
  },
};
const globals = window as unknown as Record<string, unknown>;
globals.__TAURI_INTERNALS__ = internals;
// 新版 event API 还会用到这个内部对象来注销监听
globals.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener: () => {},
};

function Preview() {
  const [themeIndex, setThemeIndex] = useState(0);
  const theme = BUILTIN_FALLBACK_THEMES[themeIndex];
  // 每次渲染都重新注入令牌，等价于设置窗切主题后重跑 applyThemeTokens
  applyThemeTokens(document, theme.tokens, theme.css, { alpha: 0.9 });

  return (
    <div
      className="min-h-screen p-4"
      // 模拟桌面背景：卡片与边框在真实壁纸上才有对比，纯白背景会让浅色主题的白边框"消失"
      style={{
        background:
          "linear-gradient(135deg, #6b7f8c 0%, #8d9aa3 45%, #4c5a63 100%)",
        color: "var(--td-text-primary)",
        minHeight: "100vh",
      }}
    >
      <div className="mb-3 flex items-center gap-2 text-[12px]">
        <span data-testid="preview-theme">{theme.name}</span>
        <button
          type="button"
          data-testid="preview-permission-gate"
          onClick={() => setPermissionGate(true)}
          className="rounded-lg border px-2 py-1"
          style={{ borderColor: "var(--td-card-border)", color: "var(--td-text-secondary)" }}
        >
          演练权限升级
        </button>
        {BUILTIN_FALLBACK_THEMES.map((item, index) => (
          <button
            key={item.id}
            type="button"
            data-testid={`preview-theme-${item.id}`}
            onClick={() => setThemeIndex(index)}
            className="rounded-lg border px-2 py-1"
            style={{
              borderColor: "var(--td-card-border)",
              color: index === themeIndex ? "var(--td-accent)" : "var(--td-text-muted)",
            }}
          >
            {item.name}
          </button>
        ))}
      </div>
      <div
        className="rounded-xl border p-3"
        style={{ borderColor: "var(--td-card-border)", background: "var(--td-item-bg)" }}
      >
        <PluginMarketPanel
          installedIds={["custom.atelier-themes"]}
          installedVersions={{ "custom.atelier-themes": "0.9.0" }}
          onPluginsChanged={async () => {}}
        />
        {/* 插件卸载后的灰卡：同属"市场新增界面"，一起看看三种主题下的观感 */}
        {/* 灰卡在真机上位于 CardShell 里（有卡片底色），这里补上同样的底色再截图 */}
        <div
          className="mt-3 max-w-[320px] p-1.5"
          data-testid="preview-missing-card"
          style={{
            background: "var(--td-card-bg)",
            borderRadius: "var(--td-card-radius)",
          }}
        >
          <PluginMissingCard
            card={
              {
                id: "card-sample",
                kind: "plugin",
                title: "示例卡片",
                pluginTypeId: "builtin.commands",
                collapsed: false,
                hidden: false,
                pinnedInDrawer: false,
                items: [],
              } as never
            }
            onDeleteCard={() => {}}
          />
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
