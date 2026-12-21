// 设置中心「关于」页签：版本与环境信息、GitHub 仓库链接与在线更新面板
import { useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import type { AppUpdateProgress, AppUpdateSnapshot, DockSettings } from "../shared/types";

export const DECK_PANE_REPO_URL = "https://github.com/lylyuanliang/deck-pane";
export const DECK_PANE_RELEASES_URL =
  "https://github.com/lylyuanliang/deck-pane/releases";
export const DECK_PANE_ISSUES_URL =
  "https://github.com/lylyuanliang/deck-pane/issues";
export const DECK_PANE_PLUGINS_REPO_URL =
  "https://github.com/lylyuanliang/deck-pane-plugins";

const REPO_LINKS = [
  {
    id: "deck-pane",
    title: "Deck Pane 主仓库",
    desc: "桌面双模工作台源码、架构文档与使用说明",
    url: DECK_PANE_REPO_URL,
  },
  {
    id: "plugins",
    title: "Deck Pane 插件仓库",
    desc: "官方与社区插件市场索引、模板与扩展规范",
    url: DECK_PANE_PLUGINS_REPO_URL,
  },
  {
    id: "releases",
    title: "版本发布（Releases）",
    desc: "查看更新日志与下载历史安装包/便携包",
    url: DECK_PANE_RELEASES_URL,
  },
  {
    id: "issues",
    title: "问题反馈（Issues）",
    desc: "提交 Bug 报告、功能建议或查看已知问题",
    url: DECK_PANE_ISSUES_URL,
  },
] as const;

interface AboutSettingsPanelProps {
  settings: DockSettings;
  appUpdateSnapshot: AppUpdateSnapshot | null;
  appUpdateProgress: AppUpdateProgress | null;
  checkingAppUpdate: boolean;
  installingAppUpdate: boolean;
  onUpdateSettings: (next: DockSettings) => Promise<void>;
  onCheckAppUpdate: () => Promise<void>;
  onDownloadAndInstallAppUpdate: () => Promise<void>;
  onSkipAppVersion: () => Promise<void>;
  onOpenExternalUrl: (url: string) => Promise<unknown>;
}

export function AboutSettingsPanel({
  settings,
  appUpdateSnapshot,
  appUpdateProgress,
  checkingAppUpdate,
  installingAppUpdate,
  onUpdateSettings,
  onCheckAppUpdate,
  onDownloadAndInstallAppUpdate,
  onSkipAppVersion,
  onOpenExternalUrl,
}: AboutSettingsPanelProps) {
  const [copiedEnv, setCopiedEnv] = useState(false);

  const installModeLabel =
    appUpdateSnapshot?.installMode === "installed" ? "NSIS 安装版" : "绿色便携版";
  const versionText = appUpdateSnapshot?.currentVersion
    ? `v${appUpdateSnapshot.currentVersion}`
    : "...";

  const handleCopyEnvInfo = () => {
    const lines = [
      `Deck Pane: ${versionText} (${installModeLabel})`,
      `Platform: ${typeof navigator !== "undefined" ? navigator.userAgent : "unknown"}`,
      `Theme: ${settings.themeId}`,
      `Repo: ${DECK_PANE_REPO_URL}`,
    ];
    void navigator.clipboard?.writeText(lines.join("\n")).then(() => {
      setCopiedEnv(true);
      window.setTimeout(() => setCopiedEnv(false), 1800);
    });
  };

  return (
    <div data-testid="about-settings-panel" className="space-y-5">
      <section className="rounded-2xl td-surface p-5 border td-border-soft space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">Deck Pane 工具坞</h2>
            <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
              轻量级 Windows 桌面双态效率工作台（桌面壁纸层 Bento 卡片 + 边缘滑出抽屉）
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span
              data-testid="about-current-version"
              className="rounded-full px-2.5 py-0.5 text-[0.6875rem] font-medium td-surface-item text-[var(--td-text-primary)] border td-border-soft"
            >
              当前 {versionText}
            </span>
            <span
              data-testid="app-install-mode-badge"
              className="rounded-full px-2.5 py-0.5 text-[0.6875rem] font-medium td-surface-item text-[var(--td-text-secondary)] border td-border-soft"
            >
              {installModeLabel}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t td-border-soft">
          <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
            开源协议：MIT License
          </div>
          <button
            type="button"
            data-testid="copy-env-info-btn"
            onClick={handleCopyEnvInfo}
            className="inline-flex items-center gap-1.5 rounded-xl border td-border-soft td-surface-item px-3 py-1.5 text-[0.75rem] font-medium hover:border-[var(--td-accent)] transition"
          >
            {copiedEnv ? <Check size={13} /> : <Copy size={13} />}
            {copiedEnv ? "已复制环境信息" : "复制版本与环境信息"}
          </button>
        </div>
      </section>

      <section
        data-testid="app-updater-section"
        className="rounded-2xl td-surface p-5 border td-border-soft space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">版本与在线更新</h2>
            <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
              仅从 GitHub Releases 拉取正式版本与签名校验包，支持低频静默检查与开关控制
            </p>
          </div>
        </div>

        <div className="divide-y td-border-soft">
          <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <div className="font-medium">启动后静默检查新版本</div>
              <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
                启动约 10 秒后低频检查一次（24 小时冷却，发现新版仅在侧栏展示小红点，不弹窗打扰）
              </div>
            </div>
            <input
              type="checkbox"
              data-testid="auto-check-updates-toggle"
              checked={settings.autoCheckUpdates ?? true}
              onChange={(e) =>
                void onUpdateSettings({
                  ...settings,
                  autoCheckUpdates: e.target.checked,
                })
              }
              className="td-switch"
            />
          </label>

          <div className="py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
              {appUpdateSnapshot?.checkedAt
                ? `上次检查：${new Date(appUpdateSnapshot.checkedAt * 1000).toLocaleString("zh-CN", {
                    month: "2-digit",
                    day: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}`
                : "尚未执行版本检查"}
            </div>
            <button
              type="button"
              data-testid="check-app-update-btn"
              disabled={
                checkingAppUpdate ||
                installingAppUpdate ||
                appUpdateSnapshot?.status === "downloading" ||
                appUpdateSnapshot?.status === "installing"
              }
              onClick={() => void onCheckAppUpdate()}
              className="px-3.5 py-1.5 rounded-xl border td-border-soft td-surface-item font-medium hover:border-[var(--td-accent)] disabled:opacity-50 transition"
            >
              {checkingAppUpdate ? "正在检查..." : "检查更新"}
            </button>
          </div>
        </div>

        {appUpdateSnapshot?.status === "up_to_date" && (
          <div
            data-testid="app-update-uptodate"
            className="rounded-xl px-3.5 py-2.5 text-[0.75rem] border border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
          >
            当前已是最新版本。
          </div>
        )}

        {(appUpdateSnapshot?.status === "available" ||
          appUpdateSnapshot?.status === "downloading" ||
          appUpdateSnapshot?.status === "installing") &&
          appUpdateSnapshot.latestVersion && (
            <div
              data-testid="app-update-available-box"
              className="rounded-xl p-4 border td-border-soft td-surface-item space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-[0.8125rem] text-[var(--td-text-primary)]">
                  发现新版本 v{appUpdateSnapshot.latestVersion}
                </div>
                {settings.ignoredAppVersion === appUpdateSnapshot.latestVersion && (
                  <span className="rounded-full px-2 py-0.5 text-[0.625rem] td-surface text-[var(--td-text-muted)] border td-border-soft">
                    已忽略红点提醒
                  </span>
                )}
              </div>

              {appUpdateSnapshot.notes && (
                <pre className="whitespace-pre-wrap font-sans text-[0.75rem] leading-relaxed text-[var(--td-text-secondary)] max-h-40 overflow-y-auto rounded-lg td-surface p-3 border td-border-soft">
                  {appUpdateSnapshot.notes}
                </pre>
              )}

              {appUpdateSnapshot.installMode === "installed" ? (
                appUpdateSnapshot.status === "downloading" ||
                appUpdateSnapshot.status === "installing" ||
                installingAppUpdate ? (
                  <div
                    data-testid="app-update-progress-bar"
                    className="space-y-1.5"
                  >
                    <div className="flex items-center justify-between text-[0.6875rem] text-[var(--td-text-secondary)]">
                      <span>
                        {appUpdateSnapshot.status === "installing"
                          ? "签名校验通过，正在启动安装程序并退出应用..."
                          : "正在下载签名安装包..."}
                      </span>
                      <span>
                        {appUpdateProgress?.percent !== null &&
                        appUpdateProgress?.percent !== undefined
                          ? `${appUpdateProgress.percent}%`
                          : "下载中"}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full overflow-hidden td-surface border td-border-soft">
                      <div
                        className="h-full bg-[var(--td-accent)] transition-all duration-150"
                        style={{
                          width: `${appUpdateProgress?.percent ?? 15}%`,
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="install-app-update-btn"
                      onClick={() => void onDownloadAndInstallAppUpdate()}
                      className="px-3.5 py-1.5 rounded-xl bg-[var(--td-accent)] text-[var(--td-on-accent)] font-medium hover:opacity-90 transition"
                    >
                      立即更新并重启
                    </button>
                    <button
                      type="button"
                      data-testid="skip-app-update-btn"
                      onClick={() => void onSkipAppVersion()}
                      className="px-3 py-1.5 rounded-xl border td-border-soft td-surface text-[var(--td-text-secondary)] hover:border-[var(--td-accent)] transition"
                    >
                      跳过此版本
                    </button>
                    <button
                      type="button"
                      data-testid="open-app-release-url-btn"
                      onClick={() => void onOpenExternalUrl(appUpdateSnapshot.releaseUrl)}
                      className="px-3 py-1.5 rounded-xl text-[var(--td-text-secondary)] hover:text-[var(--td-text-primary)] underline-offset-2 hover:underline"
                    >
                      查看 Release
                    </button>
                  </div>
                )
              ) : (
                <div className="space-y-2.5">
                  <div
                    data-testid="portable-update-disabled-notice"
                    className="rounded-lg px-3 py-2 text-[0.75rem] border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                  >
                    当前为绿色便携版，不支持原地在线更新，请前往 GitHub Releases 下载最新压缩包覆盖升级。
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="open-app-release-url-btn"
                      onClick={() => void onOpenExternalUrl(appUpdateSnapshot.releaseUrl)}
                      className="px-3.5 py-1.5 rounded-xl bg-[var(--td-accent)] text-[var(--td-on-accent)] font-medium hover:opacity-90 transition"
                    >
                      前往下载页
                    </button>
                    <button
                      type="button"
                      data-testid="skip-app-update-btn"
                      onClick={() => void onSkipAppVersion()}
                      className="px-3 py-1.5 rounded-xl border td-border-soft td-surface text-[var(--td-text-secondary)] hover:border-[var(--td-accent)] transition"
                    >
                      跳过此版本
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

        {appUpdateSnapshot?.status === "error" && appUpdateSnapshot.error && (
          <div
            data-testid="app-update-error"
            className="rounded-xl px-3.5 py-2.5 text-[0.75rem] border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          >
            {appUpdateSnapshot.error}
          </div>
        )}
      </section>

      <section className="rounded-2xl td-surface p-5 border td-border-soft space-y-3">
        <div>
          <h2 className="text-sm font-semibold">GitHub 仓库与资源</h2>
          <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
            点击在系统默认浏览器中打开对应仓库页面
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {REPO_LINKS.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={`about-repo-link-${item.id}`}
              onClick={() => void onOpenExternalUrl(item.url)}
              className="text-left rounded-xl border td-border-soft td-surface-item p-3 hover:border-[var(--td-accent)] transition flex items-start justify-between gap-2"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-medium text-[var(--td-text-primary)]">
                  {item.title}
                </div>
                <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
                  {item.desc}
                </div>
                <div className="text-[0.625rem] font-mono text-[var(--td-text-muted)] truncate">
                  {item.url}
                </div>
              </div>
              <ExternalLink
                size={13}
                className="shrink-0 mt-0.5 text-[var(--td-text-muted)]"
                aria-hidden="true"
              />
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
