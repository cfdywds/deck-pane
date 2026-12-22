// 设置中心：本地回环网关（127.0.0.1）状态、端口、Bearer 令牌与全量路由示例
import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  copyIngressToken,
  getIngressStatus,
  rotateIngressToken,
} from "../shared/ipc";
import type { DockSettings, IngressStatus } from "../shared/types";

const ROUTES: ReadonlyArray<{ method: string; path: string; desc: string }> = [
  { method: "GET", path: "/v1/health", desc: "健康检查（免鉴权）" },
  { method: "GET", path: "/v1/capabilities", desc: "卡片总线能力目录（可选 ?typeId=...）" },
  { method: "POST", path: "/v1/call", desc: "调用卡片总线动作（强制 external 身份）" },
  { method: "POST", path: "/v1/events", desc: "投递标准 Topic 事件到总线" },
  { method: "POST", path: "/v1/mcp", desc: "内置轻量 MCP Server（JSON-RPC 2.0）" },
];

export interface IngressGatewaySectionProps {
  settings: DockSettings;
  onSaveSettings: (next: DockSettings) => Promise<void>;
}

export function IngressGatewaySection({
  settings,
  onSaveSettings,
}: IngressGatewaySectionProps) {
  const [status, setStatus] = useState<IngressStatus | null>(null);
  const [portDraft, setPortDraft] = useState(() =>
    settings.ingressPort ? String(settings.ingressPort) : "",
  );
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setPortDraft(settings.ingressPort ? String(settings.ingressPort) : "");
  }, [settings.ingressPort]);

  const refreshStatus = useCallback(async () => {
    if (typeof getIngressStatus !== "function") {
      return;
    }
    setRefreshing(true);
    try {
      const next = await getIngressStatus();
      setStatus(next);
    } catch {
      // 浏览器预览或受限环境静默忽略
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const baseUrl = status?.port
    ? `http://127.0.0.1:${status.port}`
    : "http://127.0.0.1:<PORT>";

  const handleApplyPort = () => {
    const trimmed = portDraft.trim();
    if (!trimmed) {
      setNotice(null);
      void onSaveSettings({ ...settings, ingressPort: null }).then(() =>
        refreshStatus(),
      );
      return;
    }
    const portNum = Number(trimmed);
    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
      setNotice("端口号必须为 1024~65535 之间的整数");
      return;
    }
    setNotice(null);
    void onSaveSettings({ ...settings, ingressPort: portNum }).then(() =>
      refreshStatus(),
    );
  };

  return (
    <section
      data-testid="ingress-gateway-section"
      className="rounded-2xl td-surface p-5 border td-border-soft space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[var(--td-text-primary)]">
            本地回环网关（HTTP / MCP）
          </h2>
          <p className="mt-0.5 text-[0.6875rem] text-[var(--td-text-muted)]">
            仅监听 127.0.0.1，统一承载外部事件投递、总线能力调用与内置 MCP Server；除 <code className="font-mono">/v1/health</code> 外均需 Bearer 令牌校验。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            data-testid="ingress-runtime-badge"
            className="rounded-full px-2.5 py-0.5 text-[0.6875rem] font-medium border td-border-soft td-surface-item text-[var(--td-text-primary)]"
          >
            {status?.running && status.port
              ? `运行中 · 127.0.0.1:${status.port}`
              : "未运行（等待就绪）"}
          </span>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void refreshStatus()}
            className="inline-flex items-center gap-1 rounded-lg border td-border-soft td-surface-item px-2.5 py-1 text-[0.6875rem] hover:border-[var(--td-accent)] disabled:opacity-50"
          >
            <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} />
            刷新
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t td-border-soft pt-3">
        <label className="text-[0.6875rem] text-[var(--td-text-muted)]">
          固定端口（可选 1024-65535，留空自动）：
        </label>
        <input
          type="text"
          inputMode="numeric"
          placeholder="自动分配"
          value={portDraft}
          onChange={(e) => setPortDraft(e.target.value)}
          data-testid="ingress-port-input"
          className="w-28 rounded-lg border td-border-soft td-input-surface px-2.5 py-1 text-[0.75rem] text-[var(--td-text-primary)] outline-none"
        />
        <button
          type="button"
          data-testid="ingress-port-save-btn"
          onClick={handleApplyPort}
          className="rounded-lg border td-border-soft td-surface-item px-3 py-1 text-[0.6875rem] font-medium hover:border-[var(--td-accent)]"
        >
          应用端口
        </button>
      </div>

      <div className="rounded-xl border td-border-soft td-surface-item p-3 space-y-3 text-[0.6875rem]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[var(--td-text-primary)]">
            基础地址：<code className="font-mono">{baseUrl}</code>
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="copy-ingress-token-btn"
              onClick={() => {
                void copyIngressToken()
                  .then(() => setNotice("已将本地 Bearer 令牌复制到剪贴板"))
                  .catch((err: unknown) =>
                    setNotice(err instanceof Error ? err.message : "复制令牌失败"),
                  );
              }}
              className="rounded-lg border td-border-soft td-surface px-2.5 py-1 hover:border-[var(--td-accent)]"
            >
              复制本地令牌
            </button>
            <button
              type="button"
              data-testid="rotate-ingress-token-btn"
              onClick={() => {
                void rotateIngressToken()
                  .then((next) => {
                    setStatus(next);
                    setNotice("已生成新令牌并使旧令牌立即失效");
                  })
                  .catch((err: unknown) =>
                    setNotice(err instanceof Error ? err.message : "重置令牌失败"),
                  );
              }}
              className="rounded-lg border td-border-soft td-surface px-2.5 py-1 hover:border-[var(--td-accent)]"
            >
              重置令牌
            </button>
          </div>
        </div>

        {status?.discoveryPath && (
          <div className="text-[0.625rem] text-[var(--td-text-muted)] break-all">
            发现文件：{status.discoveryPath}
          </div>
        )}

        <div className="space-y-1">
          {ROUTES.map((route) => (
            <div
              key={`${route.method}-${route.path}`}
              className="flex flex-wrap items-center gap-2 rounded-lg border td-border-soft td-surface px-2.5 py-1.5 text-[0.65rem]"
            >
              <span className="font-mono font-semibold text-[var(--td-accent)] w-10 shrink-0">
                {route.method}
              </span>
              <code className="font-mono text-[var(--td-text-primary)]">
                {route.path}
              </code>
              <span className="text-[var(--td-text-muted)]">{route.desc}</span>
            </div>
          ))}
        </div>

        <pre className="whitespace-pre-wrap rounded-lg td-input-surface p-2.5 border td-border-soft font-mono text-[0.625rem] text-[var(--td-text-primary)]">
          {`POST ${baseUrl}/v1/events\nAuthorization: Bearer <YOUR_INGRESS_TOKEN>\n{"topic":"reminder.notify","idempotencyKey":"job-1","source":{"id":"agent","name":"My Agent"},"payload":{"title":"任务已完成"}}`}
        </pre>

        {notice && (
          <div data-testid="ingress-notice" className="text-[var(--td-accent)] font-medium">
            {notice}
          </div>
        )}
      </div>
    </section>
  );
}
