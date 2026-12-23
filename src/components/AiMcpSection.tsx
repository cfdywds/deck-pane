// AI 设置页：内置轻量 MCP Server 开关、脱敏预览与一键复制完整配置（直写剪贴板，令牌不经前端）
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Plug, RefreshCw } from "lucide-react";
import { aiCopyMcpConfig, aiGetMcpConfigSnippet } from "../shared/aiPhase3Ipc";
import type { McpConfigSnippet } from "../shared/aiPhase3Ipc";

const SECTION_CLS = "rounded-2xl td-surface p-5 border td-border-soft space-y-4";
const ROW_CLS = "rounded-xl td-surface-item border td-border-soft px-3.5 py-2.5";
const BTN_CLS =
  "inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs td-surface-hover border td-border-soft text-[var(--td-text-primary)] cursor-pointer disabled:opacity-50";
const BTN_PRIMARY_CLS =
  "inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium bg-[var(--td-accent)] text-white cursor-pointer hover:opacity-90 disabled:opacity-50";
const LABEL_CLS = "text-[0.6875rem] text-[var(--td-text-muted)]";

export interface AiMcpSectionProps {
  mcpEnabled: boolean;
  onToggleEnabled: (next: boolean) => void;
  onStatus: (msg: string) => void;
  onError: (msg: string) => void;
}

export function AiMcpSection({
  mcpEnabled,
  onToggleEnabled,
  onStatus,
  onError,
}: AiMcpSectionProps) {
  const [snippet, setSnippet] = useState<McpConfigSnippet | null>(null);
  const [loading, setLoading] = useState(true);
  const [copiedFull, setCopiedFull] = useState(false);
  const [copiedTemplate, setCopiedTemplate] = useState(false);
  const [localNotice, setLocalNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const onStatusRef = useRef(onStatus);
  const onErrorRef = useRef(onError);
  onStatusRef.current = onStatus;
  onErrorRef.current = onError;

  const loadSnippet = useCallback(async () => {
    try {
      setLoading(true);
      const data = await aiGetMcpConfigSnippet();
      setSnippet(data);
    } catch (err) {
      const msg = err instanceof Error ? `读取 MCP 配置失败：${err.message}` : "读取 MCP 配置失败";
      setLocalNotice({ kind: "error", text: msg });
      onErrorRef.current(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnippet();
  }, [loadSnippet, mcpEnabled]);

  const handleCopyFullConfig = async () => {
    try {
      await aiCopyMcpConfig();
      const msg = "已复制完整 MCP 配置（含真实端口与令牌），可直接粘贴到客户端";
      setCopiedFull(true);
      setLocalNotice({ kind: "ok", text: msg });
      onStatusRef.current(msg);
      window.setTimeout(() => setCopiedFull(false), 1800);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "复制完整 MCP 配置失败";
      setLocalNotice({ kind: "error", text: msg });
      onErrorRef.current(msg);
    }
  };

  const handleCopyTemplate = async () => {
    if (!snippet) {
      return;
    }
    try {
      await navigator.clipboard.writeText(snippet.configJson);
      const msg = "已复制脱敏配置模板（含 <YOUR_INGRESS_TOKEN> 占位符）";
      setCopiedTemplate(true);
      setLocalNotice({ kind: "ok", text: msg });
      onStatusRef.current(msg);
      window.setTimeout(() => setCopiedTemplate(false), 1800);
    } catch {
      const msg = "复制模板失败，请手动选中文本复制";
      setLocalNotice({ kind: "error", text: msg });
      onErrorRef.current(msg);
    }
  };

  return (
    <section className={SECTION_CLS} data-testid="ai-mcp-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--td-text-primary)]">
            <Plug className="h-4 w-4 text-[var(--td-accent)]" />
            内置轻量 MCP Server
          </h3>
          <p className={LABEL_CLS}>
            复用本地回环网关（<code className="font-mono">/v1/mcp</code>）与 Bearer Token，供 Claude Desktop / Cursor / Codex 接入
          </p>
        </div>
        <button
          type="button"
          className={BTN_CLS}
          disabled={loading}
          onClick={() => void loadSnippet()}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          刷新
        </button>
      </div>

      <div className={`${ROW_CLS} flex items-center justify-between gap-3`}>
        <div>
          <div className="text-xs font-medium text-[var(--td-text-primary)]">
            允许外部 MCP 客户端接入
          </div>
          <div className={LABEL_CLS}>
            当前状态：
            {!mcpEnabled
              ? "已关闭"
              : snippet?.running
                ? "网关运行中，可连接"
                : "等待本地网关启动"}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={mcpEnabled}
          data-testid="ai-mcp-toggle"
          onClick={() => onToggleEnabled(!mcpEnabled)}
          className={`relative h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors ${
            mcpEnabled ? "bg-[var(--td-accent)]" : "td-surface-hover border td-border-soft"
          }`}
        >
          <span
            className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
              mcpEnabled ? "left-[18px]" : "left-0.5"
            }`}
          />
        </button>
      </div>

      {snippet && (
        <div className="space-y-2">
          <div className={`${ROW_CLS} flex flex-wrap items-center justify-between gap-2`}>
            <div className="min-w-0">
              <div className={LABEL_CLS}>MCP 端点（仅监听 127.0.0.1）</div>
              <div className="truncate font-mono text-xs text-[var(--td-text-primary)]">
                {snippet.endpoint}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="ai-mcp-copy-full-btn"
                onClick={() => void handleCopyFullConfig()}
                className={BTN_PRIMARY_CLS}
              >
                {copiedFull ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedFull ? "已复制完整配置" : "复制完整配置"}
              </button>
              <button
                type="button"
                data-testid="ai-mcp-copy-btn"
                onClick={() => void handleCopyTemplate()}
                className={BTN_CLS}
              >
                {copiedTemplate ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedTemplate ? "模板已复制" : "复制脱敏模板"}
              </button>
            </div>
          </div>
          {localNotice && (
            <div
              role={localNotice.kind === "error" ? "alert" : "status"}
              data-testid="ai-mcp-notice"
              className={`rounded-xl border td-border-soft px-3 py-2 text-xs ${
                localNotice.kind === "error"
                  ? "td-error-surface"
                  : "td-surface-item text-[var(--td-accent)]"
              }`}
            >
              {localNotice.text}
            </div>
          )}
          <pre className="td-input-surface td-border-soft overflow-x-auto rounded-xl border p-3 font-mono text-[11px] leading-relaxed text-[var(--td-text-primary)]">
            {snippet.configJson}
          </pre>
          <p className={`${LABEL_CLS} leading-relaxed`}>
            页面预览默认隐藏令牌；点击「复制完整配置」将由宿主直接把含真实端口与令牌的 JSON 写入剪贴板（令牌不回传前端，粘贴即用）。端口、全量路由与重置令牌请前往「网关与总线」页签。
          </p>
        </div>
      )}
    </section>
  );
}
