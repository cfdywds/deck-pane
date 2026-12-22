// AI 工具调用人工确认条：展示操作目标、风险等级、模型来源、原因与可折叠参数预览
import { useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Cpu,
  Globe,
  ShieldAlert,
} from "lucide-react";
import type { AiConfirmRequest } from "../shared/aiIpc";

export interface AiConfirmBarProps {
  /** 待确认的工具调用请求载荷 */
  request: AiConfirmRequest;
  /** 是否正在提交确认决定 */
  busy?: boolean;
  /** 预览态或外部禁用态 */
  disabled?: boolean;
  /** 用户点击「拒绝」或「允许执行」后的回调 */
  onResolve: (confirmId: string, approved: boolean) => void;
}

/** 风险等级映射为中文标签与警示状态 */
function resolveRiskMeta(risk: string): {
  label: string;
  isHighRisk: boolean;
} {
  const normalized = risk.trim().toLowerCase();
  if (normalized === "destructive") {
    return { label: "高危操作", isHighRisk: true };
  }
  if (normalized === "sensitive") {
    return { label: "敏感操作", isHighRisk: true };
  }
  if (normalized === "write") {
    return { label: "写入操作", isHighRisk: false };
  }
  return { label: risk || "需确认", isHighRisk: false };
}

/** AI 工具调用人工确认栏（内嵌于对话流底部） */
export function AiConfirmBar({
  request,
  busy = false,
  disabled = false,
  onResolve,
}: AiConfirmBarProps) {
  const [paramsExpanded, setParamsExpanded] = useState(true);
  const riskMeta = resolveRiskMeta(request.risk);
  const actionsDisabled = busy || disabled;

  return (
    <div
      role="alertdialog"
      aria-label="操作确认"
      data-testid="ai-confirm-bar"
      className={
        riskMeta.isHighRisk
          ? "td-surface-item rounded-xl border border-[var(--td-danger)] p-3 text-[12px] shadow-sm"
          : "td-surface-item td-border-soft rounded-xl border p-3 text-[12px] shadow-sm"
      }
    >
      {/* 标题行：操作确认 + 目标 + 风险标签 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {riskMeta.isHighRisk ? (
            <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--td-danger)]" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--td-accent)]" />
          )}
          <span className="shrink-0 font-semibold text-[var(--td-text-primary)]">
            操作确认
          </span>
          <span className="truncate font-mono text-[11px] text-[var(--td-text-muted)]">
            {request.typeId} · {request.action}
          </span>
        </div>

        <span
          className={
            riskMeta.isHighRisk
              ? "shrink-0 rounded-full border border-[var(--td-danger)] px-2 py-0.5 text-[10px] font-semibold text-[var(--td-danger)]"
              : "td-border-subtle shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium text-[var(--td-text-primary)]"
          }
          style={
            riskMeta.isHighRisk
              ? { backgroundColor: "rgb(var(--td-danger-rgb) / 0.12)" }
              : undefined
          }
        >
          {riskMeta.label}
        </span>
      </div>

      {/* 模型来源标签：服务商名称 + 本地/云端 */}
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="td-surface td-border-subtle inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[var(--td-text-muted)]">
          {request.isLocalModel ? (
            <Cpu className="h-3 w-3 shrink-0" />
          ) : (
            <Globe className="h-3 w-3 shrink-0" />
          )}
          <span className="truncate">{request.providerName}</span>
          <span className="opacity-60">·</span>
          <span className="font-medium text-[var(--td-text-primary)]">
            {request.isLocalModel ? "本地" : "云端"}
          </span>
        </span>
      </div>

      {/* 原因说明 */}
      {request.reason && (
        <p className="mt-2 leading-relaxed text-[var(--td-text-primary)]">
          {request.reason}
        </p>
      )}

      {/* 可折叠、限高参数预览 */}
      {request.paramsPreview && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setParamsExpanded((prev) => !prev)}
            aria-expanded={paramsExpanded}
            className="hover:td-surface-hover inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--td-text-muted)] transition-colors hover:text-[var(--td-text-primary)]"
          >
            {paramsExpanded ? (
              <ChevronDown className="h-3 w-3 shrink-0" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0" />
            )}
            <span>{paramsExpanded ? "收起参数预览" : "展开参数预览"}</span>
          </button>

          {paramsExpanded && (
            <pre className="td-surface td-border-subtle mt-1 max-h-28 overflow-auto rounded-lg border px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-[var(--td-text-primary)]">
              {request.paramsPreview}
            </pre>
          )}
        </div>
      )}

      {/* 操作按钮 */}
      <div className="mt-2.5 flex items-center justify-end gap-2">
        <button
          type="button"
          disabled={actionsDisabled}
          onClick={() => onResolve(request.confirmId, false)}
          className="td-surface td-border-soft hover:td-surface-hover cursor-pointer rounded-lg border px-3 py-1 text-[12px] font-medium text-[var(--td-text-primary)] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
        >
          拒绝
        </button>
        <button
          type="button"
          disabled={actionsDisabled}
          onClick={() => onResolve(request.confirmId, true)}
          className={
            riskMeta.isHighRisk
              ? "cursor-pointer rounded-lg bg-[var(--td-danger)] px-3 py-1 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              : "cursor-pointer rounded-lg bg-[var(--td-accent)] px-3 py-1 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          }
        >
          {busy ? "处理中..." : "允许执行"}
        </button>
      </div>
    </div>
  );
}
