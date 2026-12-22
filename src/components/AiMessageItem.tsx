// AI 对话单条消息渲染与工具步骤归并工具：用户气泡、助手 Markdown（含流式光标）与可折叠工具胶囊
import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { AiImageAttachment, AiMessage, AiToolCallRecord } from "../shared/aiIpc";

const SAFE_ATTACHMENT_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

function parseUserImages(attachmentsJson?: string | null): AiImageAttachment[] {
  if (!attachmentsJson) {
    return [];
  }
  try {
    const parsed = JSON.parse(attachmentsJson) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((item): item is AiImageAttachment => {
      if (!item || typeof item !== "object") {
        return false;
      }
      const img = item as Partial<AiImageAttachment>;
      return (
        typeof img.mimeType === "string" &&
        SAFE_ATTACHMENT_MIMES.has(img.mimeType.toLowerCase()) &&
        typeof img.dataBase64 === "string" &&
        img.dataBase64.length > 0
      );
    });
  } catch {
    return [];
  }
}
import { AiMarkdown } from "./AiMarkdown";

/** 单个工具调用步骤展示模型 */
export interface ToolStepItem {
  /** 调用唯一标识 */
  callId: string;
  /** 目标卡片类型 ID */
  typeId: string;
  /** 调用动作名 */
  action: string;
  /** 执行结果（undefined 表示执行中） */
  ok?: boolean;
  /** 结果摘要文本 */
  summary?: string;
}

/** 单条消息展示条目（合并 tool 消息到对应 assistant 消息后） */
export interface DisplayEntry {
  message: AiMessage;
  toolSteps?: ToolStepItem[];
}

export interface AiMessageItemProps {
  /** 消息数据对象 */
  message: AiMessage;
  /** 是否处于流式生成中（仅对 assistant 生效） */
  streaming?: boolean;
  /** 合并挂载到本条 assistant 消息下的工具调用步骤 */
  toolSteps?: ToolStepItem[];
}

/** 格式化工具动作显示名（如 todo.create），避免重复前缀 */
function formatToolLabel(typeId: string, action: string): string {
  const cleanType = typeId.trim();
  const cleanAction = action.trim();
  if (!cleanType) {
    return cleanAction || "tool";
  }
  if (!cleanAction) {
    return cleanType;
  }
  return cleanAction.startsWith(`${cleanType}.`)
    ? cleanAction
    : `${cleanType}.${cleanAction}`;
}

/** 解析 tool 消息的 JSON 或纯文本结果 */
export function parseToolResultContent(content: string): {
  ok?: boolean;
  summary: string;
} {
  const trimmed = content.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const ok =
        typeof parsed.ok === "boolean"
          ? parsed.ok
          : typeof parsed.error === "string"
            ? false
            : undefined;
      const summary =
        typeof parsed.summary === "string"
          ? parsed.summary
          : typeof parsed.error === "string"
            ? parsed.error
            : content;
      return { ok, summary };
    } catch {
      // 非 JSON 内容回退纯文本摘要
    }
  }
  return { ok: undefined, summary: content };
}

/** 将历史消息中的 tool 消息合并到对应 assistant 消息下，避免重复渲染 */
export function buildDisplayEntries(
  messages: AiMessage[],
  localToolStepsByMessageId: Record<string, ToolStepItem[]>,
): DisplayEntry[] {
  const toolMessageByCallId = new Map<string, AiMessage>();
  for (const msg of messages) {
    if (msg.role === "tool" && msg.toolCallId) {
      toolMessageByCallId.set(msg.toolCallId, msg);
    }
  }

  const mergedToolMessageIds = new Set<string>();
  const entries: DisplayEntry[] = [];

  for (const msg of messages) {
    if (msg.role === "tool") {
      continue;
    }

    let steps: ToolStepItem[] | undefined = localToolStepsByMessageId[msg.id];
    if (msg.role === "assistant" && msg.toolCallsJson) {
      try {
        const parsed = JSON.parse(msg.toolCallsJson) as AiToolCallRecord[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          steps = parsed.map((call) => {
            const toolMsg = toolMessageByCallId.get(call.callId);
            if (!toolMsg) {
              return {
                callId: call.callId,
                typeId: call.typeId || "tool",
                action: call.action || call.toolName,
              };
            }
            mergedToolMessageIds.add(toolMsg.id);
            const result = parseToolResultContent(toolMsg.content);
            return {
              callId: call.callId,
              typeId: call.typeId || "tool",
              action: call.action || call.toolName,
              ok: result.ok,
              summary: result.summary,
            };
          });
        }
      } catch {
        // 工具调用记录 JSON 无效时保持原状
      }
    }

    entries.push({ message: msg, toolSteps: steps });
  }

  // 仅保留未被任何 assistant 消息合并的独立 tool 消息
  for (const msg of messages) {
    if (msg.role === "tool" && !mergedToolMessageIds.has(msg.id)) {
      entries.push({ message: msg });
    }
  }

  entries.sort(
    (a, b) => a.message.seq - b.message.seq || a.message.createdAt - b.message.createdAt,
  );
  return entries;
}

/** 可折叠工具调用步骤胶囊 */
function ToolStepPill({ step }: { step: ToolStepItem }) {
  const [expanded, setExpanded] = useState(false);
  const label = formatToolLabel(step.typeId, step.action);
  const hasSummary = Boolean(step.summary && step.summary.trim());

  let dotClass = "h-2 w-2 shrink-0 rounded-full animate-pulse bg-[var(--td-accent)]";
  let statusText = "执行中";
  if (step.ok === true) {
    dotClass = "h-2 w-2 shrink-0 rounded-full bg-[var(--td-success)]";
    statusText = "成功";
  } else if (step.ok === false) {
    dotClass = "h-2 w-2 shrink-0 rounded-full bg-[var(--td-danger)]";
    statusText = "失败";
  }

  return (
    <div className="max-w-full">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="td-surface-item td-border-subtle hover:td-surface-hover inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] text-[var(--td-text-primary)] transition-colors"
      >
        <span className={dotClass} title={statusText} aria-label={statusText} />
        <span className="truncate font-mono">{label}</span>
        {expanded ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-[var(--td-text-muted)]" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-[var(--td-text-muted)]" />
        )}
      </button>

      {expanded && (
        <div className="td-surface-item td-border-subtle mt-1 max-h-32 overflow-auto rounded-lg border px-2.5 py-1.5 text-[11px] leading-relaxed whitespace-pre-wrap break-words text-[var(--td-text-muted)]">
          {hasSummary
            ? step.summary
            : step.ok === undefined
              ? "正在调用工具..."
              : "无详细摘要"}
        </div>
      )}
    </div>
  );
}

/** 单条 AI 对话消息组件 */
export function AiMessageItem({
  message,
  streaming = false,
  toolSteps,
}: AiMessageItemProps) {
  if (message.role === "user") {
    const images = parseUserImages(message.attachmentsJson);
    return (
      <div className="flex justify-end">
        <div className="td-surface-item td-border-soft max-w-[85%] rounded-2xl rounded-tr-sm border px-3 py-2 text-[13px] leading-relaxed whitespace-pre-wrap break-words text-[var(--td-text-primary)] space-y-2">
          {images.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {images.map((img, idx) => (
                <img
                  key={`${message.id}-img-${idx}`}
                  src={`data:${img.mimeType};base64,${img.dataBase64}`}
                  alt={img.name || `附件图片 ${idx + 1}`}
                  className="max-h-36 max-w-[220px] rounded-lg border td-border-subtle object-cover"
                />
              ))}
            </div>
          )}
          {message.content && <div>{message.content}</div>}
        </div>
      </div>
    );
  }

  if (message.role === "tool") {
    const parsed = parseToolResultContent(message.content);
    return (
      <div className="flex justify-start">
        <ToolStepPill
          step={{
            callId: message.toolCallId || message.id,
            typeId: "tool",
            action: message.toolCallId || "result",
            ok: parsed.ok,
            summary: parsed.summary,
          }}
        />
      </div>
    );
  }

  const hasSteps = Boolean(toolSteps && toolSteps.length > 0);
  const hasContent = message.content.length > 0;

  return (
    <div className="flex flex-col items-start gap-1.5">
      {hasSteps && (
        <div className="flex max-w-full flex-wrap items-start gap-1.5">
          {toolSteps?.map((step) => (
            <ToolStepPill key={step.callId} step={step} />
          ))}
        </div>
      )}

      {(hasContent || streaming) && (
        <div className="min-w-0 max-w-full text-[var(--td-text-primary)]">
          {hasContent && <AiMarkdown content={message.content} />}
          {streaming && (
            <span
              data-testid="ai-streaming-cursor"
              aria-label="正在生成"
              className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-xs bg-[var(--td-accent)] align-middle"
            />
          )}
        </div>
      )}
    </div>
  );
}
