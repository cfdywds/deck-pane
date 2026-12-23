import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { satisfiesVersion } from "../shared/version";
import { describeMarketErrorCode } from "../shared/marketErrors";
import { PluginIcon } from "./PluginIcon";
import { BusBadge } from "./BusBadge";
import { ModalPortal } from "./ModalPortal";
import { parseMarkdownLite } from "../shared/markdownLite";
import { pluginAssetUrls } from "../shared/pluginAssets";
import {
  appVersion,
  pluginMarketDetail,
  cancelPluginInstall,
  checkPluginUpdates,
  describeMarketError,
  installPlugin,
  listenPluginInstallProgress,
  listenPluginsChanged,
  pluginMarketIndex,
  type MarketIndexPayload,
  type MarketPlugin,
  type PluginUpdateInfo,
} from "../shared/ipc";

const CAPABILITY_TABS: Array<{ id: string; label: string }> = [
  { id: "all", label: "全部" },
  { id: "theme", label: "主题" },
  { id: "card", label: "卡片" },
  { id: "orb", label: "悬浮球" },
];

/** 未知能力值一律忽略，避免索引里出现新类型时整页报错 */
function capabilityLabel(capability: string): string {
  if (capability === "theme") return "主题";
  if (capability === "card") return "卡片";
  if (capability === "orb") return "悬浮球";
  return "不支持";
}

/** 展示用版本号：defaultVersion → 最新版本；都没有就不显示，别写个光秃秃的「v-」 */
function displayVersion(plugin: MarketPlugin): string {
  if (plugin.defaultVersion) return plugin.defaultVersion;
  const versions = Array.isArray(plugin.versions) ? plugin.versions : [];
  return versions.length > 0 ? versions[versions.length - 1].version : "";
}

/** 截图的候选地址：主 CDN + 镜像，最多取前 3 张 */
function screenshotEntries(plugin: MarketPlugin): Array<{
  url: string;
  fallbacks: string[];
}> {
  const version = displayVersion(plugin);
  const list = Array.isArray(plugin.screenshots) ? plugin.screenshots : [];
  return list
    .slice(0, 3)
    .map((path) => {
      const urls = pluginAssetUrls(plugin.name, version, path);
      return urls.length > 0
        ? { url: urls[0], fallbacks: urls.slice(1) }
        : { url: "", fallbacks: [] };
    })
    .filter((item) => item.url !== "");
}

function localized(
  text: { zh?: string | null; en?: string | null } | undefined,
  fallback: string,
): string {
  return text?.zh || text?.en || fallback;
}

interface InstallState {
  stage: string;
  percent: number;
}

export interface PluginMarketPanelProps {
  /** 已装插件 id 列表，用于显示"已安装"而不是"安装" */
  installedIds: string[];
  /** 本机已装版本：pluginId → version */
  installedVersions: Record<string, string>;
  /** 安装/卸载完成后通知外部刷新插件列表 */
  onPluginsChanged: () => void | Promise<void>;
}

export function PluginMarketPanel({
  installedIds,
  installedVersions,
  onPluginsChanged,
}: PluginMarketPanelProps) {
  const [payload, setPayload] = useState<MarketIndexPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{
    code?: string;
    message: string;
    detail?: string;
    retryable: boolean;
  } | null>(null);
  const [query, setQuery] = useState("");
  const [capability, setCapability] = useState("all");
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [installs, setInstalls] = useState<Record<string, InstallState>>({});
  const [updates, setUpdates] = useState<PluginUpdateInfo[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  /** 当前宿主版本，用来判断索引里的 hostRequires 是否满足 */
  const [hostVersion, setHostVersion] = useState<string>("");
  /** 展开时按需拉取的 DETAIL.md（key = 包名@版本） */
  const [details, setDetails] = useState<
    Record<string, { loading: boolean; markdown?: string; error?: string }>
  >({});
  /** 权限升级待确认：记录插件名、展示名、目标版本与后端给出的新增权限说明 */
  const [pendingPermission, setPendingPermission] = useState<{
    name: string;
    displayName: string;
    version: string;
    detail: string;
  } | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    if (!pendingPermission) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPendingPermission(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pendingPermission]);

  const load = useCallback(async (force: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const next = await pluginMarketIndex(force);
      if (!mountedRef.current) return;
      setPayload(next);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(describeMarketError(err));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    // 打开「发现」就拉一次最新的：索引有 24 小时缓存，光看缓存会以为新插件不存在。
    // 断网时后端会回落到缓存并标记 stale，所以这里强制刷新是安全的。
    void load(true);
    void appVersion()
      .then((value) => {
        if (mountedRef.current) setHostVersion(value);
      })
      .catch(() => undefined);
    void checkPluginUpdates()
      .then((list) => {
        // 后端理论上返回数组；万一拿到 null/异常值也不能让整页崩（设计铁律：未知值降级）
        if (mountedRef.current) setUpdates(Array.isArray(list) ? list : []);
      })
      .catch(() => undefined);
    return () => {
      mountedRef.current = false;
    };
  }, [load]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    void listenPluginInstallProgress((event) => {
      if (disposed) return;
      setInstalls((prev) => ({
        ...prev,
        [event.name]: { stage: event.stage, percent: event.percent },
      }));
    }).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });
    void listenPluginsChanged(() => {
      if (disposed) return;
      void onPluginsChanged();
    }).then((fn) => {
      if (disposed) fn();
      else unlisteners.push(fn);
    });
    return () => {
      disposed = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [onPluginsChanged]);

  const plugins = payload?.index.plugins ?? [];

  const availableTags = useMemo(() => {
    const fromVocabulary = (payload?.index.tags ?? []).map((tag) => ({
      id: tag.id,
      label: localized(tag.title, tag.id),
    }));
    const known = new Set(fromVocabulary.map((tag) => tag.id));
    // 词表外的标签原样展示（设计铁律：未知值降级不崩）
    for (const plugin of plugins) {
      for (const tag of plugin.tags ?? []) {
        if (!known.has(tag)) {
          known.add(tag);
          fromVocabulary.push({ id: tag, label: tag });
        }
      }
    }
    return fromVocabulary;
  }, [payload, plugins]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return plugins.filter((plugin) => {
      if (capability !== "all") {
        const caps = plugin.capabilities ?? [];
        if (!caps.includes(capability)) return false;
      }
      if (activeTags.length > 0) {
        const tags = plugin.tags ?? [];
        if (!activeTags.every((tag) => tags.includes(tag))) return false;
      }
      if (!keyword) return true;
      const haystack = [
        plugin.name,
        localized(plugin.title, ""),
        localized(plugin.description, ""),
        plugin.author ?? "",
        ...(plugin.tags ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }, [plugins, capability, activeTags, query]);

  // 安装成功后立即在本地记住，避免"装完了按钮还写着安装"这种观感问题
  const [justInstalled, setJustInstalled] = useState<Record<string, string>>({});
  const isInstalled = useCallback(
    (pluginId: string) => Boolean(justInstalled[pluginId]) || installedIds.includes(pluginId),
    [justInstalled, installedIds],
  );
  const installedVersionOf = useCallback(
    (pluginId: string) => installedVersions[pluginId] ?? justInstalled[pluginId],
    [installedVersions, justInstalled],
  );

  const handleInstall = useCallback(
    async (plugin: MarketPlugin, acceptPermissions = false) => {
      setError(null);
      setPendingPermission(null);
      setInstalls((prev) => ({
        ...prev,
        [plugin.name]: { stage: "downloading", percent: 0 },
      }));
      try {
        await installPlugin(plugin.name, undefined, acceptPermissions);
        const installedId = plugin.pluginId ?? "";
        if (installedId && mountedRef.current) {
          setJustInstalled((prev) => ({
            ...prev,
            [installedId]: displayVersion(plugin) || prev[installedId] || "",
          }));
        }
        await onPluginsChanged();
        void checkPluginUpdates()
          .then(
          (list) =>
            mountedRef.current && setUpdates(Array.isArray(list) ? list : []),
        )
          .catch(() => undefined);
      } catch (err) {
        const described = describeMarketError(err);
        if (described.code === "E_PERMISSIONS") {
          // 权限升级必须先由用户确认，绝不静默提权
          if (mountedRef.current) {
            setPendingPermission({
              name: plugin.name,
              displayName: localized(plugin.title, plugin.name),
              version: displayVersion(plugin),
              detail: described.detail ?? described.message,
            });
          }
        } else if (mountedRef.current) {
          setError(described);
        }
      } finally {
        if (mountedRef.current) {
          setInstalls((prev) => {
            const next = { ...prev };
            delete next[plugin.name];
            return next;
          });
        }
      }
    },
    [onPluginsChanged],
  );

  const handleCancel = useCallback(async (name: string) => {
    await cancelPluginInstall(name).catch(() => undefined);
  }, []);

  const toggleTag = (tag: string) => {
    setActiveTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag],
    );
  };

  /** 展开时才拉说明，避免一进页面就发 N 个请求 */
  const loadDetail = (name: string, version: string | undefined) => {
    const key = `${name}@${version ?? ""}`;
    if (details[key] || !version) return;
    setDetails((prev) => ({ ...prev, [key]: { loading: true } }));
    void pluginMarketDetail(name, version)
      .then((markdown) => {
        if (!mountedRef.current) return;
        setDetails((prev) => ({ ...prev, [key]: { loading: false, markdown } }));
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return;
        const message =
          err && typeof err === "object" && "message" in err
            ? String((err as { message: unknown }).message)
            : "读取插件说明失败";
        setDetails((prev) => ({ ...prev, [key]: { loading: false, error: message } }));
      });
  };

  const errorHint = error
    ? describeMarketErrorCode(error.code, error.retryable)
    : null;

  return (
    <div className="space-y-3">
      {updates.length > 0 && (
        <div
          className="rounded-xl border px-3 py-2 text-[0.75rem]"
          style={{
            borderColor: "var(--td-accent)",
            background: "rgba(var(--td-card-rgb) / 0.5)",
            color: "var(--td-text-primary)",
          }}
        >
          有 {updates.length} 个更新可用（
          {updates.map((item) => `${item.name} ${item.current}→${item.latest}`).join("、")}
          ）· 不会自动安装
        </div>
      )}

      {error && (
        <div
          className="rounded-xl border px-3 py-2 text-[0.75rem]"
          style={{
            borderColor: "var(--td-danger)",
            color: "var(--td-danger)",
          }}
        >
          <div className="font-semibold">{errorHint?.title}</div>
          <div>{error.message}</div>
          <div className="opacity-80 mt-0.5">{errorHint?.advice}</div>
          {error.detail && (
            <div className="opacity-60 mt-0.5 break-all">{error.detail}</div>
          )}
          {errorHint?.canRetry && (
            <button
              type="button"
              onClick={() => void load(true)}
              className="mt-1 underline"
            >
              重试
            </button>
          )}
        </div>
      )}

      {pendingPermission && (
        <ModalPortal>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="权限升级确认"
            data-hit-region="modal"
            data-testid="plugin-permission-modal"
            onClick={() => setPendingPermission(null)}
            className="fixed inset-0 z-[9999] flex items-center justify-center td-backdrop p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="td-modal-surface td-border-soft w-[min(420px,92vw)] space-y-3 rounded-2xl border p-5 shadow-2xl"
              style={{ color: "var(--td-text-primary)" }}
            >
              <div className="space-y-1">
                <div className="text-sm font-semibold">该版本申请了额外权限</div>
                <div className="text-xs text-[var(--td-text-muted)]">
                  {pendingPermission.displayName}
                  {pendingPermission.version ? ` v${pendingPermission.version}` : ""}
                </div>
              </div>
              <div className="td-surface-item td-border-soft rounded-xl border px-3 py-2.5 text-xs leading-relaxed">
                {pendingPermission.detail}
              </div>
              <div className="text-[0.6875rem] text-[var(--td-text-muted)]">
                不确认则保留当前已安装版本，不会自动提权。
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPendingPermission(null)}
                  className="td-surface-item td-border-soft cursor-pointer rounded-lg border px-3 py-1.5 text-xs text-[var(--td-text-muted)] hover:border-[var(--td-accent)]"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="plugin-permission-accept"
                  onClick={() => {
                    const target = plugins.find(
                      (item) => item.name === pendingPermission.name,
                    );
                    if (target) void handleInstall(target, true);
                  }}
                  className="cursor-pointer rounded-lg bg-[var(--td-accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--td-on-accent)] transition-opacity hover:opacity-90"
                >
                  确认并安装
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      )}

      <div className="flex items-center gap-2 flex-wrap">
        <div className="flex items-center gap-1.5">
        {CAPABILITY_TABS.map((tab) => {
          const active = capability === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCapability(tab.id)}
              className="px-2.5 py-1 rounded-full text-[0.6875rem] border transition-colors"
              style={{
                borderColor: active
                  ? "var(--td-accent)"
                  : "var(--td-card-border)",
                color: active
                  ? "var(--td-accent)"
                  : "var(--td-text-secondary)",
                background: active
                  ? "rgba(var(--td-card-rgb) / 0.85)"
                  : "transparent",
                fontWeight: active ? 600 : 400,
              }}
            >
              {tab.label}
            </button>
          );
        })}
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索插件、作者或标签"
          className="flex-1 ml-1 px-2.5 py-1.5 rounded-xl border text-[0.75rem] bg-transparent"
          style={{
            borderColor: "var(--td-card-border)",
            color: "var(--td-text-primary)",
          }}
        />
        </div>
        <div className="ml-auto flex items-center gap-2 text-[0.6875rem]" style={{ color: "var(--td-text-secondary)" }} data-testid="plugin-index-status">
          <span className="whitespace-nowrap">
            {payload
              ? `索引${payload.source === "cache" ? "（缓存）" : ""}${payload.stale ? " · 离线数据" : ""} · ${
                  payload.fetchedAt ? new Date(payload.fetchedAt).toLocaleTimeString() : "-"
                }`
              : "尚未加载索引"}
          </span>
          <button
            type="button"
            data-testid="plugin-index-refresh"
            onClick={() => void load(true)}
            disabled={loading}
            className="px-2 py-0.5 rounded-lg border disabled:opacity-50 whitespace-nowrap"
            style={{
              borderColor: "var(--td-card-border)",
              color: "var(--td-accent)",
            }}
          >
            {loading ? "刷新中…" : "刷新"}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {availableTags.map((tag) => {
          const active = activeTags.includes(tag.id);
          return (
            <button
              key={tag.id}
              type="button"
              onClick={() => toggleTag(tag.id)}
              className="px-2 py-0.5 rounded-full text-[0.625rem] border"
              style={{
                borderColor: active
                  ? "var(--td-accent)"
                  : "var(--td-card-border)",
                color: active
                  ? "var(--td-accent)"
                  : "var(--td-text-secondary)",
                background: active
                  ? "rgba(var(--td-card-rgb) / 0.85)"
                  : "transparent",
              }}
            >
              {tag.label}
            </button>
          );
        })}
      </div>

      {loading && plugins.length === 0 ? (
        <div
          className="py-10 text-center text-[0.75rem] border border-dashed rounded-2xl"
          style={{
            borderColor: "var(--td-card-border)",
            color: "var(--td-text-muted)",
          }}
        >
          正在拉取插件索引…
        </div>
      ) : filtered.length === 0 ? (
        <div
          className="py-10 text-center text-[0.75rem] border border-dashed rounded-2xl"
          style={{
            borderColor: "var(--td-card-border)",
            color: "var(--td-text-muted)",
          }}
        >
          {plugins.length === 0
            ? "索引里还没有收录插件"
            : "没有符合条件的插件，试试清空筛选"}
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((plugin) => {
              const installed = isInstalled(plugin.pluginId ?? "");
            const installing = installs[plugin.name];
            const installedVersion = plugin.pluginId
              ? installedVersionOf(plugin.pluginId)
              : undefined;
            const newer =
              installed &&
              installedVersion &&
              displayVersion(plugin) &&
              displayVersion(plugin) !== installedVersion;
            const caps = plugin.capabilities ?? [];
            // 宿主要求不满足时灰显并禁止安装（索引里的 hostRequires 是 CI 从包内读出来的）
            const compatible =
              !hostVersion ||
              satisfiesVersion(hostVersion, plugin.hostRequires ?? undefined);
            return (
              <div
                key={plugin.name}
                className="rounded-2xl border p-3"
                style={{
                  borderColor: "var(--td-card-border)",
                  background: "rgba(var(--td-card-rgb) / 0.5)",
                }}
              >
                <div className="flex items-start gap-3">
                  <PluginIcon
                    name={plugin.name}
                    version={displayVersion(plugin)}
                    asset={plugin.icon}
                    fallbackText={localized(plugin.title, plugin.name)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          const next =
                            expanded === plugin.name ? null : plugin.name;
                          setExpanded(next);
                          if (next) loadDetail(plugin.name, displayVersion(plugin) || undefined);
                        }}
                        data-testid={`plugin-title-${plugin.name}`}
                        className="font-semibold text-[0.8125rem] text-left"
                        style={{ color: "var(--td-text-primary)" }}
                      >
                        {localized(plugin.title, plugin.name)}
                      </button>
                      {plugin.hasBusContract && <BusBadge size="md" />}
                      <span
                        className="text-[0.625rem] font-mono"
                        style={{ color: "var(--td-text-secondary)" }}
                      >
                        v{displayVersion(plugin)}
                      </span>
                      {caps.map((cap) => (
                        <span
                          key={cap}
                          className="text-[0.625rem] px-1.5 py-0.5 rounded"
                          style={{
                            background: "var(--td-item-bg)",
                            color: "var(--td-text-secondary)",
                          }}
                        >
                          {capabilityLabel(cap)}
                        </span>
                      ))}
                      {!compatible && (
                        <span
                          className="text-[0.625rem] px-1.5 py-0.5 rounded"
                          style={{ color: "var(--td-warning)" }}
                        >
                          需要 {plugin.hostRequires}
                        </span>
                      )}
                      {plugin.yanked && (
                        <span
                          className="text-[0.625rem] px-1.5 py-0.5 rounded"
                          style={{ color: "var(--td-danger)" }}
                        >
                          已下架
                        </span>
                      )}
                    </div>
                    <div
                      className="text-[0.71875rem] mt-0.5 line-clamp-2"
                      style={{ color: "var(--td-text-secondary)" }}
                    >
                      {localized(plugin.description, "")}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                      {(plugin.tags ?? []).map((tag) => (
                        <span
                          key={tag}
                          className="text-[0.625rem] px-1.5 py-0.5 rounded-full border"
                          style={{
                            borderColor: "var(--td-card-border)",
                            color: "var(--td-text-secondary)",
                          }}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    {installing ? (
                      <div className="w-24">
                        <div
                          className="text-[0.625rem] mb-1"
                          style={{ color: "var(--td-text-muted)" }}
                        >
                          {installing.stage} {installing.percent}%
                        </div>
                        <div
                          className="h-1.5 rounded-full overflow-hidden"
                          style={{ background: "var(--td-item-bg)" }}
                        >
                          <div
                            className="h-full transition-[width] duration-200 ease-out"
                            style={{
                              width: `${installing.percent}%`,
                              background: "var(--td-accent)",
                            }}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCancel(plugin.name)}
                          className="mt-1 text-[0.625rem] underline"
                          style={{ color: "var(--td-text-muted)" }}
                        >
                          取消
                        </button>
                      </div>
                    ) : plugin.yanked ? (
                      <span
                        className="text-[0.6875rem]"
                        style={{ color: "var(--td-text-muted)" }}
                      >
                        不可安装
                      </span>
                    ) : !compatible ? (
                      <span
                        className="text-[0.6875rem]"
                        style={{ color: "var(--td-text-muted)" }}
                      >
                        版本不兼容
                      </span>
                    ) : (
                      <button
                        type="button"
                        data-testid={`plugin-install-${plugin.name}`}
                        onClick={() => void handleInstall(plugin)}
                        className="px-3 py-1 rounded-lg text-[0.6875rem] font-medium border"
                        style={{
                          borderColor: "var(--td-accent)",
                          color: newer
                            ? "var(--td-on-accent)"
                            : installed
                              ? "var(--td-text-muted)"
                              : "var(--td-accent)",
                          background: newer
                            ? "var(--td-accent)"
                            : "transparent",
                        }}
                      >
                        {newer ? "更新" : installed ? "重新安装" : "安装"}
                      </button>
                    )}
                  </div>
                </div>

                {expanded === plugin.name && (
                  <div
                    className="mt-2.5 pt-2.5 border-t text-[0.6875rem] space-y-1"
                    style={{
                      borderColor: "var(--td-card-border)",
                      color: "var(--td-text-muted)",
                    }}
                  >
                    {screenshotEntries(plugin).length > 0 && (
                      <div
                        className="flex gap-2 overflow-x-auto pb-1"
                        data-testid={`plugin-shots-${plugin.name}`}
                      >
                        {screenshotEntries(plugin).map((shot) => (
                          <img
                            key={shot.url}
                            src={shot.url}
                            alt={`${localized(plugin.title, plugin.name)} 截图`}
                            loading="lazy"
                            className="rounded-lg border shrink-0 object-cover"
                            style={{
                              borderColor: "var(--td-card-border)",
                              height: 96,
                              width: "auto",
                            }}
                            onError={(event) => {
                              // 主 CDN 失败就换镜像；都失败则移除这张，不留破图
                              const img = event.currentTarget;
                              const fallbacks = shot.fallbacks;
                              if (fallbacks.length > 0) {
                                img.src = fallbacks[0];
                                shot.fallbacks = fallbacks.slice(1);
                                return;
                              }
                              img.style.display = "none";
                            }}
                          />
                        ))}
                      </div>
                    )}
                    <div>
                      作者：{plugin.author ?? "-"} · 宿主要求：
                      {plugin.hostRequires ?? "不限"}
                    </div>
                    <div>
                      权限：
                      {(plugin.versions?.find(
                        (item) => item.version === plugin.defaultVersion,
                      )?.permissions ?? []).length === 0
                        ? "无"
                        : (plugin.versions
                            ?.find((item) => item.version === plugin.defaultVersion)
                            ?.permissions ?? []
                          ).join("、")}
                    </div>
                    <div>
                      可装版本：
                      {(plugin.versions ?? []).map((item) => item.version).join("、") ||
                        "-"}
                    </div>
                    <div className="font-mono break-all">{plugin.name}</div>
                    {/* 作者写的说明：展开时才拉，按极简 Markdown 渲染（只出文本，不解析 HTML） */}
                    {(() => {
                      const key = `${plugin.name}@${plugin.defaultVersion ?? ""}`;
                      const entry = details[key];
                      if (!entry) return null;
                      if (entry.loading) {
                        return (
                          <div data-testid="plugin-detail-loading" className="pt-1">
                            正在读取作者说明…
                          </div>
                        );
                      }
                      if (entry.error) {
                        return (
                          <div
                            data-testid="plugin-detail-error"
                            className="pt-1"
                            style={{ color: "var(--td-text-muted)" }}
                          >
                            作者没有提供说明（{entry.error}）
                          </div>
                        );
                      }
                      const blocks = parseMarkdownLite(entry.markdown ?? "");
                      if (blocks.length === 0) return null;
                      return (
                        <div
                          data-testid="plugin-detail-body"
                          className="pt-1.5 space-y-1"
                          style={{ color: "var(--td-text-secondary)" }}
                        >
                          {blocks.map((block, index) => {
                            if (block.type === "heading") {
                              return (
                                <div
                                  key={index}
                                  className="font-semibold"
                                  style={{
                                    color: "var(--td-text-primary)",
                                    fontSize: 11 + Math.max(0, 4 - block.level),
                                  }}
                                >
                                  {block.text}
                                </div>
                              );
                            }
                            if (block.type === "bullets") {
                              return (
                                <ul key={index} className="list-disc pl-4 space-y-0.5">
                                  {block.items.map((item, itemIndex) => (
                                    <li key={itemIndex}>{item}</li>
                                  ))}
                                </ul>
                              );
                            }
                            if (block.type === "code") {
                              return (
                                <pre
                                  key={index}
                                  className="rounded p-1.5 overflow-x-auto text-[0.625rem] whitespace-pre-wrap break-all"
                                  style={{
                                    background:
                                      "var(--td-item-bg)",
                                  }}
                                >
                                  {block.text}
                                </pre>
                              );
                            }
                            return <div key={index}>{block.text}</div>;
                          })}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}


    </div>
  );
}