// AI 二期扩展能力前后端 IPC 类型契约、命令调用封装与内置智能指令模板
import { invoke } from "@tauri-apps/api/core";
import type { AiSession } from "./aiIpc";
import { isTauriRuntime } from "./ipc";

/** 长期偏好记忆条目（镜像 Rust `AiMemory`） */
export interface AiMemory {
  id: string;
  content: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}
/** 新增或更新长期偏好记忆的入参 */
export interface AiMemoryUpsertInput {
  id?: string | null;
  content: string;
  enabled: boolean;
}
/** 自定义快捷指令模板（镜像 Rust `AiPreset`） */
export interface AiPreset {
  id: string;
  title: string;
  prompt: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}
/** 新增或更新自定义快捷指令模板的入参 */
export interface AiPresetUpsertInput {
  id?: string | null;
  title: string;
  prompt: string;
  sortOrder?: number | null;
}
/** 事件驱动自动化动作类型 */
export type AiAutomationActionKind = "capsule-notify" | "ai-summary";
/** 事件驱动自动化规则（镜像 Rust `AiAutomation`） */
export interface AiAutomation {
  id: string;
  name: string;
  topic: string;
  actionKind: AiAutomationActionKind;
  promptTemplate: string;
  enabled: boolean;
  cooldownSecs: number;
  lastTriggeredAt?: number | null;
  createdAt: number;
  updatedAt: number;
}
/** 新增或更新事件驱动自动化规则的入参 */
export interface AiAutomationUpsertInput {
  id?: string | null;
  name: string;
  topic: string;
  actionKind: AiAutomationActionKind;
  promptTemplate: string;
  enabled: boolean;
  cooldownSecs?: number | null;
}
/** `@卡片` 引用浮层可选项（镜像 Rust `AiMentionCardOption`） */
export interface AiMentionCardOption {
  typeId: string;
  title: string;
  summary: string;
  privacy: boolean;
  readAction?: string | null;
}
/** 内置高价值智能指令模板 */
export interface BuiltinSmartPreset {
  id: string;
  title: string;
  prompt: string;
}

/** 4 个内置高价值快捷指令模板 */
export const BUILTIN_SMART_PRESETS: ReadonlyArray<BuiltinSmartPreset> = [
  {
    id: "builtin-daily-report",
    title: "生成今日日报",
    prompt: "基于今日已完成待办与最近随笔整理简洁日报并询问是否保存为新随笔",
  },
  {
    id: "builtin-weekly-report",
    title: "生成本周周报",
    prompt: "汇总本周待办、提醒与随笔记录生成结构化周报",
  },
  {
    id: "builtin-desktop-tidy",
    title: "桌面归类建议",
    prompt: "扫描桌面快捷方式并给出分组归类建议（不自动移动/删除）",
  },
  {
    id: "builtin-extract-todos",
    title: "提炼待办清单",
    prompt: "从最近剪贴板与随笔中提取可执行的待办事项候选（先展示清单等我确认）",
  },
];

/** 判断主题是否指向密钥保险箱（vault / vault.* / core:vault） */
export function isForbiddenVaultTopic(topic: string): boolean {
  const n = topic.trim().toLowerCase();
  return n === "vault" || n.startsWith("vault.") || n === "core:vault" || n.startsWith("core:vault.");
}

async function safeInvoke<T>(
  command: string,
  args: Record<string, unknown> | undefined,
  fallback: () => T,
): Promise<T> {
  if (!isTauriRuntime()) return fallback();
  return args === undefined ? invoke<T>(command) : invoke<T>(command, args);
}

/** 重命名指定 AI 会话 */
export function aiRenameSession(sessionId: string, title: string): Promise<AiSession> {
  return safeInvoke("ai_rename_session", { sessionId, title }, () => {
    const now = Date.now();
    return { id: sessionId, title: title.trim() || "未命名会话", summary: null, summaryUptoSeq: 0, ephemeral: false, createdAt: now, updatedAt: now };
  });
}

/** 搜索 AI 会话（支持按关键词匹配正式及可选临时会话） */
export function aiSearchSessions(query: string, includeEphemeral = true): Promise<AiSession[]> {
  return safeInvoke("ai_search_sessions", { query, includeEphemeral }, () => []);
}

/** 获取全部长期偏好记忆 */
export function aiListMemories(): Promise<AiMemory[]> {
  return safeInvoke("ai_list_memories", undefined, () => []);
}

/** 新增或更新长期偏好记忆 */
export function aiUpsertMemory(input: AiMemoryUpsertInput): Promise<AiMemory> {
  return safeInvoke("ai_upsert_memory", { input }, () => {
    const now = Date.now();
    return { id: input.id ?? `preview-memory-${now}`, content: input.content.trim(), enabled: input.enabled, createdAt: now, updatedAt: now };
  });
}

/** 删除指定长期偏好记忆 */
export function aiDeleteMemory(id: string): Promise<void> {
  return safeInvoke("ai_delete_memory", { id }, () => undefined);
}

/** 获取全部自定义快捷指令模板 */
export function aiListPresets(): Promise<AiPreset[]> {
  return safeInvoke("ai_list_presets", undefined, () => []);
}

/** 新增或更新自定义快捷指令模板 */
export function aiUpsertPreset(input: AiPresetUpsertInput): Promise<AiPreset> {
  return safeInvoke("ai_upsert_preset", { input }, () => {
    const now = Date.now();
    return { id: input.id ?? `preview-preset-${now}`, title: input.title.trim(), prompt: input.prompt.trim(), sortOrder: input.sortOrder ?? 0, createdAt: now, updatedAt: now };
  });
}

/** 删除指定自定义快捷指令模板 */
export function aiDeletePreset(id: string): Promise<void> {
  return safeInvoke("ai_delete_preset", { id }, () => undefined);
}

/** 获取全部事件驱动自动化规则 */
export function aiListAutomations(): Promise<AiAutomation[]> {
  return safeInvoke("ai_list_automations", undefined, () => []);
}

/** 新增或更新事件驱动自动化规则 */
export function aiUpsertAutomation(input: AiAutomationUpsertInput): Promise<AiAutomation> {
  return safeInvoke("ai_upsert_automation", { input }, () => {
    const now = Date.now();
    return { id: input.id ?? `preview-auto-${now}`, name: input.name.trim(), topic: input.topic.trim(), actionKind: input.actionKind, promptTemplate: input.promptTemplate.trim(), enabled: input.enabled, cooldownSecs: input.cooldownSecs ?? 60, lastTriggeredAt: null, createdAt: now, updatedAt: now };
  });
}

/** 删除指定事件驱动自动化规则 */
export function aiDeleteAutomation(id: string): Promise<void> {
  return safeInvoke("ai_delete_automation", { id }, () => undefined);
}

/** 获取可用于 `@卡片` 引用的卡片列表 */
export function aiListMentionCards(): Promise<AiMentionCardOption[]> {
  return safeInvoke("ai_list_mention_cards", undefined, () => []);
}
