// AI 三期前后端 IPC 封装：MCP 配置导出、剪贴板图片（tdclip）多模态读取与划词事件监听
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { isTauriRuntime } from "./ipc";
import type { AiImageAttachment } from "./aiIpc";

/** 划词捕获事件名（与 Rust `lib.rs` 广播保持一致） */
export const AI_EVENT_SELECTION_CAPTURED = "ai:selection-captured";

/** MCP 接入配置脱敏返回载荷（不含真实 Token） */
export interface McpConfigSnippet {
  running: boolean;
  mcpEnabled: boolean;
  endpoint: string;
  tokenPath: string;
  configJson: string;
}

/** 剪贴板图片脱敏元数据 */
export interface ClipboardImageItem {
  id: string;
  imageName: string;
  summary: string;
  pinned: boolean;
}

/** 全局划词捕获事件载荷 */
export interface CapturedSelection {
  text: string;
  truncated: boolean;
}

/** 获取内置 MCP Server 状态与脱敏客户端配置片段 */
export async function aiGetMcpConfigSnippet(): Promise<McpConfigSnippet> {
  if (!isTauriRuntime()) {
    return {
      running: false,
      mcpEnabled: true,
      endpoint: "http://127.0.0.1:<PORT>/v1/mcp",
      tokenPath: "<data_dir>/config/ingress_token.txt",
      configJson: JSON.stringify(
        {
          mcpServers: {
            "deck-pane": {
              url: "http://127.0.0.1:<PORT>/v1/mcp",
              headers: {
                Authorization: "Bearer <YOUR_INGRESS_TOKEN>",
              },
            },
          },
        },
        null,
        2,
      ),
    };
  }
  return invoke<McpConfigSnippet>("ai_get_mcp_config_snippet");
}

/** 将包含真实端口与令牌的完整 MCP 配置直写系统剪贴板（令牌不回传前端） */
export async function aiCopyMcpConfig(): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error("当前预览环境无法读取本地网关令牌");
  }
  await invoke("ai_copy_mcp_config");
}

/** 列出最近剪贴板图片（tdclip） */
export async function aiListClipboardImages(
  limit?: number,
  providerId?: string | null,
): Promise<ClipboardImageItem[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<ClipboardImageItem[]>("ai_list_clipboard_images", {
    limit: limit ?? null,
    providerId: providerId ?? null,
  });
}

/** 安全加载指定剪贴板图片为 base64 AiImageAttachment */
export async function aiLoadClipboardImageAttachment(
  entryId: string,
  providerId?: string | null,
): Promise<AiImageAttachment> {
  if (!isTauriRuntime()) {
    throw new Error("当前预览环境不支持读取剪贴板图片");
  }
  return invoke<AiImageAttachment>("ai_load_clipboard_image_attachment", {
    entryId,
    providerId: providerId ?? null,
  });
}

/** 监听全局划词捕获事件 */
export async function listenAiSelectionCaptured(
  handler: (payload: CapturedSelection) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen<CapturedSelection>(AI_EVENT_SELECTION_CAPTURED, (event) => {
    handler(event.payload);
  });
}

/** 构造安全的 tdclip 缩略图 URL（仅接受标准 hex PNG 文件名） */
export function buildClipboardThumbUrl(imageName: string): string {
  const safe = imageName.trim();
  if (!/^[0-9a-f]{16,64}\.png$/i.test(safe)) {
    return "";
  }
  return `http://tdclip.localhost/${safe}`;
}
