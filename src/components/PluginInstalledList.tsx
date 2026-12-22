// 已安装插件列表（设置窗「插件管理 → 已安装」）
//
// 抽出来的原因同灰卡：它属于市场新增界面，必须吃主题令牌，
// 而写在 2000 行的 SettingsApp 里 `themeTokens.test.ts` 扫不到。
import type { LoadedPlugin } from "../shared/ipc";
import { pluginHasBusContract } from "../shared/cardBus";
import { BusBadge } from "./BusBadge";

/**
 * 插件是否落在用户数据目录（市场安装的位置，可以删除）。
 *
 * 判据来自宿主扫描时打的 `source` 标记，不靠路径猜测：
 * `builtin` = 随应用安装目录分发（含老版本残留），删了还会被覆盖回来。
 */
function isUserInstalled(plugin: LoadedPlugin): boolean {
  return plugin.source !== "builtin" && plugin.source !== "dev";
}

export interface PluginInstalledListProps {
  plugins: LoadedPlugin[];
  enabledPlugins: string[];
  onToggle: (pluginId: string) => void;
  onUninstall: (pluginId: string, name: string) => void;
}

export function PluginInstalledList({
  plugins,
  enabledPlugins,
  onToggle,
  onUninstall,
}: PluginInstalledListProps) {
  if (plugins.length === 0) {
    return (
      <div
        className="py-10 text-center text-[0.75rem] rounded-2xl border border-dashed"
        style={{
          borderColor: "var(--td-card-border)",
          color: "var(--td-text-muted)",
        }}
      >
        还没有安装用户插件：点上方「发现」从市场安装，或把插件目录放到{" "}
        <code className="text-[var(--td-text-secondary)]">
          &lt;安装目录&gt;\plugins
        </code>
        {" "}后点「热重载插件」
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      {plugins.map((plugin) => {
        const enabled = enabledPlugins.includes(plugin.manifest.id);
        // 只有落在用户数据目录的插件才能真正删除；随应用分发的（含老版本残留）只能禁用
        const uninstallable = isUserInstalled(plugin);
        return (
          <div
            key={plugin.manifest.id}
            data-testid={`plugin-row-${plugin.manifest.id}`}
            className="flex items-center justify-between gap-4 p-3.5 rounded-2xl border"
            style={{
              borderColor: "var(--td-card-border)",
              background: "var(--td-item-bg)",
            }}
          >
            <div className="space-y-1.5 min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span
                  className="font-semibold"
                  style={{ color: "var(--td-text-primary)" }}
                >
                  {plugin.manifest.name}
                </span>
                {pluginHasBusContract(plugin) && <BusBadge size="md" />}
                <span
                  className="text-[0.6875rem] font-mono"
                  style={{ color: "var(--td-text-secondary)" }}
                >
                  v{plugin.manifest.version}
                </span>
                <span
                  className="text-[0.625rem] font-mono"
                  style={{ color: "var(--td-text-muted)" }}
                >
                  {plugin.manifest.id}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <span
                  className="text-[0.625rem] mr-1"
                  style={{ color: "var(--td-text-secondary)" }}
                >
                  权限:
                </span>
                {plugin.manifest.permissions.length === 0 ? (
                  <span
                    className="px-1.5 py-0.5 rounded text-[0.625rem]"
                    style={{
                      background: "var(--td-item-bg)",
                      color: "var(--td-text-secondary)",
                    }}
                  >
                    无权限
                  </span>
                ) : (
                  plugin.manifest.permissions.map((permission) => (
                    <span
                      key={permission}
                      className="px-1.5 py-0.5 rounded text-[0.625rem] font-mono"
                      style={{
                        background: "var(--td-item-bg)",
                        color: "var(--td-warning)",
                      }}
                    >
                      {permission}
                    </span>
                  ))
                )}
              </div>
            </div>

            <div className="flex items-center gap-4 shrink-0">
              <label className="flex items-center gap-2 cursor-pointer shrink-0">
                <span
                  className="text-[0.6875rem]"
                  style={{ color: "var(--td-text-secondary)" }}
                >
                  {enabled ? "已启用" : "已禁用"}
                </span>
                <input
                  type="checkbox"
                  data-testid={`plugin-toggle-${plugin.manifest.id}`}
                  checked={enabled}
                  onChange={() => onToggle(plugin.manifest.id)}
                  className="td-switch"
                />
              </label>
              {uninstallable ? (
                <button
                  type="button"
                  data-testid={`plugin-uninstall-${plugin.manifest.id}`}
                  onClick={() =>
                    onUninstall(plugin.manifest.id, plugin.manifest.name)
                  }
                  className="shrink-0 px-2.5 py-1 rounded-lg border text-[0.6875rem]"
                  style={{
                    borderColor: "var(--td-card-border)",
                    color: "var(--td-text-secondary)",
                  }}
                >
                  卸载
                </button>
              ) : (
                // 随应用分发或本地调试目录挂载的插件不能走 UI 卸载，避免覆盖回弹或误删源码
                <span
                  data-testid={
                    plugin.source === "dev"
                      ? `plugin-dev-${plugin.manifest.id}`
                      : `plugin-bundled-${plugin.manifest.id}`
                  }
                  title={
                    plugin.source === "dev"
                      ? `本地调试目录只读加载（${plugin.pluginDir}），仅支持禁用或热重载`
                      : "随应用安装目录分发，只能禁用；彻底移除需关掉应用后删除该目录"
                  }
                  className="shrink-0 px-2.5 py-1 rounded-lg border text-[0.6875rem] whitespace-nowrap"
                  style={{
                    borderColor:
                      plugin.source === "dev"
                        ? "var(--td-accent)"
                        : "var(--td-card-border)",
                    color:
                      plugin.source === "dev"
                        ? "var(--td-accent)"
                        : "var(--td-text-muted)",
                  }}
                >
                  {plugin.source === "dev" ? "本地调试" : "随应用分发"}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
