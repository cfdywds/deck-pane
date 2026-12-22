// AI 助手前后端 IPC 类型契约、命令调用与事件监听封装（含浏览器预览降级保护）
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { isTauriRuntime } from "./ipc";

/** 默认自动压缩上下文阈值（百分比，0 表示关闭，有效范围 60..=90 或 0） */
export const DEFAULT_AI_AUTO_COMPACT_THRESHOLD_PCT = 75;

/** 默认空闲后新建会话的分钟数 */
export const DEFAULT_AI_IDLE_NEW_SESSION_MINUTES = 120;

/** AI 后端推送事件名常量 */
export const AI_EVENT_STREAM = "ai:stream";
export const AI_EVENT_CONFIRM_REQUIRED = "ai:confirm-required";
export const AI_EVENT_OPEN_SESSION = "ai:open-session";

/** AI 模型服务商协议类型 */
export type AiProviderKind =
  | "openai-compatible"
  | "anthropic"
  | "gemini"
  | "ollama";

/** 敏感卡片数据访问策略 */
export type SensitiveAccessPolicy = "deny" | "confirm" | "allow";

/** AI 全局设置（镜像 Rust `AiSettings`） */
export interface AiSettings {
  /** 默认对话模型服务商 ID */
  defaultProviderId: string | null;
  /** 摘要压缩专用模型服务商 ID（为空时回退至默认服务商） */
  summaryProviderId: string | null;
  /** 写操作工具调用前是否要求用户确认 */
  confirmWrite: boolean;
  /** 自动压缩上下文阈值（百分比，0 表示关闭，有效范围 60..=90 或 0） */
  autoCompactThresholdPct: number;
  /** 空闲多少分钟后自动开启新会话 */
  idleNewSessionMinutes: number;
  /** 是否启用内置轻量 MCP Server（复用回环网关 `/v1/mcp`） */
  mcpEnabled?: boolean;
  /** 按卡片 typeId 配置的敏感访问策略（如 "mail" / "clipboard-history"） */
  sensitiveAccessPolicies: Record<string, SensitiveAccessPolicy>;
}

/** 模型元信息（镜像 Rust `AiModelInfo`） */
export interface AiModelInfo {
  id: string;
  label: string | null;
  contextWindow: number | null;
  isChat: boolean;
}

/** 返回前端的服务商脱敏摘要（绝不包含明文 Key） */
export interface AiProviderSummary {
  id: string;
  name: string;
  kind: AiProviderKind;
  baseUrl: string;
  model: string;
  contextWindow: number;
  proxyUrl: string | null;
  hasKey: boolean;
  modelsCache: AiModelInfo[];
  modelsFetchedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

/** 新增或编辑服务商的入参（镜像 Rust `AiProviderUpsertInput`） */
export interface AiProviderUpsertInput {
  id?: string | null;
  name: string;
  kind: AiProviderKind;
  baseUrl: string;
  model: string;
  contextWindow: number;
  proxyUrl?: string | null;
  /** 可选 API Key（仅用于写入 DPAPI 密钥库，不落入普通配置） */
  apiKey?: string | null;
  /** 为 true 时清除已保存的 API Key */
  clearApiKey?: boolean;
}

/** 连通性探测与拉取模型的入参（支持已保存服务商 ID 或临时配置） */
export interface AiProviderProbeInput {
  providerId?: string | null;
  name?: string;
  kind?: AiProviderKind;
  baseUrl?: string;
  model?: string;
  contextWindow?: number;
  proxyUrl?: string | null;
  /** 仅用于本次请求临时测试，不写入日志或普通配置 */
  apiKey?: string | null;
}

/** AI 对话会话元数据（镜像 Rust `AiSession`） */
export interface AiSession {
  id: string;
  title: string;
  summary: string | null;
  summaryUptoSeq: number;
  ephemeral: boolean;
  createdAt: number;
  updatedAt: number;
}

/** AI 对话消息附带的图片附件（镜像 Rust `AiImageAttachment`） */
export interface AiImageAttachment {
  mimeType: string;
  dataBase64: string;
  name?: string | null;
}

/** AI 会话单条消息记录（镜像 Rust `AiMessage`） */
export interface AiMessage {
  id: string;
  sessionId: string;
  seq: number;
  /** 角色："user" / "assistant" / "tool" */
  role: string;
  content: string;
  toolCallsJson: string | null;
  attachmentsJson?: string | null;
  toolCallId: string | null;
  tokenEst: number;
  createdAt: number;
}

/** 单次工具调用记录（镜像 Rust `AiToolCallRecord`） */
export interface AiToolCallRecord {
  callId: string;
  toolName: string;
  typeId: string;
  action: string;
  argumentsJson: string;
}

/** 推送给前端的工具调用人工确认请求（镜像 Rust `AiConfirmRequest`） */
export interface AiConfirmRequest {
  confirmId: string;
  requestId: string;
  sessionId: string;
  typeId: string;
  action: string;
  risk: string;
  reason: string;
  paramsPreview: string;
  providerName: string;
  isLocalModel: boolean;
}

/** 流式对话推送事件（镜像 Rust `AiStreamEvent`，`type` 标签采用 camelCase） */
export type AiStreamEvent =
  | {
      type: "textDelta";
      requestId: string;
      sessionId: string;
      delta: string;
    }
  | {
      type: "toolStart";
      requestId: string;
      sessionId: string;
      callId: string;
      typeId: string;
      action: string;
      argumentsJson: string;
    }
  | {
      type: "toolResult";
      requestId: string;
      sessionId: string;
      callId: string;
      typeId: string;
      action: string;
      ok: boolean;
      summary: string;
    }
  | {
      type: "compacted";
      requestId: string;
      sessionId: string;
      summary: string;
    }
  | {
      type: "usage";
      requestId: string;
      sessionId: string;
      usedTokens: number;
      contextWindow: number;
      ratio: number;
    }
  | {
      type: "done";
      requestId: string;
      sessionId: string;
      messageId: string;
    }
  | {
      type: "error";
      requestId: string;
      sessionId: string;
      message: string;
    };

/** 服务商连通性探测结果（镜像 Rust `ProviderProbeResult`） */
export interface ProviderProbeResult {
  ok: boolean;
  latencyMs: number;
  models: AiModelInfo[];
  message: string;
}

/** 上下文窗口使用情况（镜像 Rust `ContextUsage`） */
export interface ContextUsage {
  usedTokens: number;
  contextWindow: number;
  ratio: number;
}

/** 发起流式对话的入参 */
export interface AiChatStreamInput {
  requestId: string;
  sessionId: string;
  userText: string;
  providerId?: string | null;
  images?: AiImageAttachment[];
}

/** Command Bar 快速执行指令的入参 */
export interface AiQuickRunInput {
  requestId: string;
  userText: string;
  providerId?: string | null;
  images?: AiImageAttachment[];
}

/** Command Bar 跳转主卡片打开会话事件载荷 */
export interface AiOpenSessionPayload {
  sessionId: string;
  /** 若桌面/抽屉暂无 AI 助手卡片，主窗口据此自动创建并打开会话 */
  autoCreate?: boolean;
}

/** 创建默认 AI 全局设置（用于 UI 初始态、浏览器预览降级与单测） */
export function defaultAiSettings(): AiSettings {
  return {
    defaultProviderId: null,
    summaryProviderId: null,
    confirmWrite: false,
    autoCompactThresholdPct: DEFAULT_AI_AUTO_COMPACT_THRESHOLD_PCT,
    idleNewSessionMinutes: DEFAULT_AI_IDLE_NEW_SESSION_MINUTES,
    mcpEnabled: true,
    sensitiveAccessPolicies: {},
  };
}

/** 统一安全调用 Tauri invoke，在纯浏览器预览或测试环境返回降级结果 */
async function safeAiInvoke<T>(
  command: string,
  args: Record<string, unknown> | undefined,
  fallback: () => T,
): Promise<T> {
  if (!isTauriRuntime()) {
    return fallback();
  }
  if (args === undefined) {
    return invoke<T>(command);
  }
  return invoke<T>(command, args);
}

/** 安全订阅 AI 后端事件，在非 Tauri 环境返回空取消函数 */
async function listenAiEvent<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<T>(event, (evt) => {
    handler(evt.payload);
  });
}

/** 读取 AI 全局设置 */
export function aiGetSettings(): Promise<AiSettings> {
  return safeAiInvoke("ai_get_settings", undefined, defaultAiSettings);
}

/** 保存 AI 全局设置 */
export function aiSaveSettings(settings: AiSettings): Promise<AiSettings> {
  return safeAiInvoke("ai_save_settings", { settings }, () => settings);
}

/** 获取全部已配置模型服务商（脱敏摘要，不含 API Key 明文） */
export function aiListProviders(): Promise<AiProviderSummary[]> {
  return safeAiInvoke("ai_list_providers", undefined, () => []);
}

/** 新增或更新模型服务商 */
export function aiUpsertProvider(
  input: AiProviderUpsertInput,
): Promise<AiProviderSummary> {
  return safeAiInvoke("ai_upsert_provider", { input }, () => {
    const now = Date.now();
    return {
      id: input.id ?? `preview-${now}`,
      name: input.name,
      kind: input.kind,
      baseUrl: input.baseUrl,
      model: input.model,
      contextWindow: input.contextWindow,
      proxyUrl: input.proxyUrl ?? null,
      hasKey: Boolean(input.apiKey) && !input.clearApiKey,
      modelsCache: [],
      modelsFetchedAt: null,
      createdAt: now,
      updatedAt: now,
    };
  });
}

/** 删除模型服务商 */
export function aiDeleteProvider(id: string): Promise<void> {
  return safeAiInvoke("ai_delete_provider", { id }, () => undefined);
}

/** 测试模型服务商连通性（支持传入 providerId 或临时配置） */
export function aiTestProvider(
  input: AiProviderProbeInput,
): Promise<ProviderProbeResult> {
  return safeAiInvoke("ai_test_provider", { input }, () => ({
    ok: false,
    latencyMs: 0,
    models: [],
    message: "当前处于浏览器预览环境，无法连接真实模型服务商",
  }));
}

/** 拉取模型服务商可用模型列表（支持传入 providerId 或临时配置） */
export function aiFetchProviderModels(
  input: AiProviderProbeInput,
): Promise<AiModelInfo[]> {
  return safeAiInvoke("ai_fetch_provider_models", { input }, () => []);
}

/** 列出 AI 会话列表（默认排除临时会话） */
export function aiListSessions(includeEphemeral = false): Promise<AiSession[]> {
  return safeAiInvoke("ai_list_sessions", { includeEphemeral }, () => []);
}

/** 创建新的 AI 正式会话 */
export function aiCreateSession(title?: string): Promise<AiSession> {
  return safeAiInvoke("ai_create_session", { title: title ?? null }, () => {
    const now = Date.now();
    return {
      id: `preview-session-${now}`,
      title: title?.trim() || "新对话",
      summary: null,
      summaryUptoSeq: 0,
      ephemeral: false,
      createdAt: now,
      updatedAt: now,
    };
  });
}

/** 获取指定会话的全部历史消息 */
export function aiGetSessionMessages(sessionId: string): Promise<AiMessage[]> {
  return safeAiInvoke("ai_get_session_messages", { sessionId }, () => []);
}

/** 删除指定会话及其消息 */
export function aiDeleteSession(sessionId: string): Promise<void> {
  return safeAiInvoke("ai_delete_session", { sessionId }, () => undefined);
}

/** 清理过期的临时会话（返回实际删除数量） */
export function aiClearEphemeralSessions(): Promise<number> {
  return safeAiInvoke("ai_clear_ephemeral_sessions", undefined, () => 0);
}

/** 清空全部 AI 会话与消息（保留服务商配置与密钥，返回删除数量） */
export function aiClearAllSessions(): Promise<number> {
  return safeAiInvoke("ai_clear_all_sessions", undefined, () => 0);
}

/** 立即压缩指定会话的历史上下文为三段摘要 */
export function aiCompactSession(sessionId: string): Promise<AiSession> {
  return safeAiInvoke("ai_compact_session", { sessionId }, () => {
    const now = Date.now();
    return {
      id: sessionId,
      title: "新对话",
      summary: null,
      summaryUptoSeq: 0,
      ephemeral: false,
      createdAt: now,
      updatedAt: now,
    };
  });
}

/** 压缩当前会话并将摘要交接至新建的正式会话 */
export function aiHandoffNewSession(sessionId: string): Promise<AiSession> {
  return safeAiInvoke("ai_handoff_new_session", { sessionId }, () => {
    const now = Date.now();
    return {
      id: `preview-handoff-${now}`,
      title: "交接会话",
      summary: null,
      summaryUptoSeq: 0,
      ephemeral: false,
      createdAt: now,
      updatedAt: now,
    };
  });
}

/** 将临时会话晋升为正式会话（用于 Command Bar 一键续聊） */
export function aiPromoteSession(sessionId: string): Promise<AiSession> {
  return safeAiInvoke("ai_promote_session", { sessionId }, () => {
    const now = Date.now();
    return {
      id: sessionId,
      title: "新对话",
      summary: null,
      summaryUptoSeq: 0,
      ephemeral: false,
      createdAt: now,
      updatedAt: now,
    };
  });
}

/** 启动一轮流式对话（响应内容通过 ai:stream 事件推送） */
export function aiChatStream(input: AiChatStreamInput): Promise<void> {
  return safeAiInvoke("ai_chat_stream", { input }, () => undefined);
}

/** 取消指定 requestId 的活跃流式对话 */
export function aiCancelStream(requestId: string): Promise<boolean> {
  return safeAiInvoke("ai_cancel_stream", { requestId }, () => false);
}

/** 提交工具调用的人工确认决定 */
export function aiResolveConfirm(
  confirmId: string,
  approved: boolean,
): Promise<boolean> {
  return safeAiInvoke(
    "ai_resolve_confirm",
    { confirmId, approved },
    () => false,
  );
}

/** 在 Command Bar 中发起一次性临时会话并流式执行 */
export function aiQuickRun(
  input: AiQuickRunInput,
): Promise<{ sessionId: string }> {
  return safeAiInvoke("ai_quick_run", { input }, () => ({
    sessionId: `preview-quick-${Date.now()}`,
  }));
}

/** 唤起或聚焦全局悬浮 Command Bar 窗口 */
export function commandBarShow(): Promise<void> {
  return safeAiInvoke("command_bar_show", undefined, () => undefined);
}

/** 隐藏全局悬浮 Command Bar 窗口 */
export function commandBarHide(): Promise<void> {
  return safeAiInvoke("command_bar_hide", undefined, () => undefined);
}

/** 订阅 AI 流式输出与工具调用事件 */
export function listenAiStream(
  handler: (event: AiStreamEvent) => void,
): Promise<UnlistenFn> {
  return listenAiEvent<AiStreamEvent>(AI_EVENT_STREAM, handler);
}

/** 订阅高危或敏感工具调用的人工确认请求事件 */
export function listenAiConfirmRequired(
  handler: (request: AiConfirmRequest) => void,
): Promise<UnlistenFn> {
  return listenAiEvent<AiConfirmRequest>(AI_EVENT_CONFIRM_REQUIRED, handler);
}

/** 订阅在主 AI 卡片中打开指定会话的事件 */
/** 跨窗口新建 AI 卡片续聊时的待打开会话暂存（避免组件挂载前漏接事件） */
let pendingOpenSessionId: string | null = null;

export function setPendingAiSessionId(sessionId: string | null): void {
  pendingOpenSessionId = sessionId;
}

export function consumePendingAiSessionId(): string | null {
  const next = pendingOpenSessionId;
  pendingOpenSessionId = null;
  return next;
}

export function listenAiOpenSession(
  handler: (payload: AiOpenSessionPayload) => void,
): Promise<UnlistenFn> {
  return listenAiEvent<AiOpenSessionPayload>(AI_EVENT_OPEN_SESSION, handler);
}
