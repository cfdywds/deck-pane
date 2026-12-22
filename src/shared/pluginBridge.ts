// 插件沙箱 iframe 通信桥接、权限校验与双模上下文注入工具
import { sanitizeRelativeHitShapes, type RelativeHitShape } from "./hitShapes";
import { DEFAULT_FONT_MONO_STACK, SYSTEM_DEFAULT_FONT_STACK } from "./themeEngine";
import type { DockEdge } from "./types";
import type { DockMode } from "./types";

export { sanitizeRelativeHitShapes, type RelativeHitShape };

/** 插件发起的 RPC 请求载荷 */
export interface RpcRequest {
  reqId: string;
  method: string;
  params?: Record<string, unknown>;
}

/** 宿主回传的 RPC 响应载荷 */
export interface RpcResponse {
  reqId: string;
  result?: unknown;
  error?: string;
}

/** 宿主注入到插件的能力处理器集合 */
export interface BridgeHandlers {
  shellLaunch?: (params: Record<string, unknown>) => Promise<unknown>;
  urlOpen?: (params: Record<string, unknown>) => Promise<unknown>;
  netFetch?: (params: Record<string, unknown>) => Promise<unknown>;
  clipboardRead?: (params: Record<string, unknown>) => Promise<unknown>;
  clipboardWrite?: (params: Record<string, unknown>) => Promise<unknown>;
  systemStats?: (params: Record<string, unknown>) => Promise<unknown>;
  desktopIcons?: (params: Record<string, unknown>) => Promise<unknown>;
  fsRead?: (params: Record<string, unknown>) => Promise<unknown>;
  storageGet?: (params: Record<string, unknown>) => Promise<unknown>;
  storageSet?: (params: Record<string, unknown>) => Promise<unknown>;
  hitRegionSetShapes?: (params: Record<string, unknown>) => Promise<unknown>;
  cardRequestDrag?: (params: Record<string, unknown>) => Promise<unknown>;
  uiContextMenu?: (params: Record<string, unknown>) => Promise<unknown>;
  uiPreviewImage?: (params: Record<string, unknown>) => Promise<unknown>;
  busQuery?: (params: Record<string, unknown>) => Promise<unknown>;
  busPublish?: (params: Record<string, unknown>) => Promise<unknown>;
  busSubscribe?: (params: Record<string, unknown>) => Promise<unknown>;
  busReply?: (params: Record<string, unknown>) => Promise<unknown>;
}

/** 卡片实例本地配置与安全命中/拖拽/宿主浮层能力（无需在 manifest 中额外声明系统权限） */
const CARD_SCOPED_METHODS = new Set([
  "storage.get",
  "storage.set",
  "hitRegion.setShapes",
  "card.requestDrag",
  "ui.contextMenu",
  "ui.previewImage",
  "bus.reply",
]);

/** 仅允许通过默认浏览器打开 http:// 与 https:// 链接 */
export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** 插件卡片容器当前像素尺寸 */
export interface PluginContextSize {
  width: number;
  height: number;
}

/** 宿主同步给沙箱插件的双模上下文与主题变量载荷 */
export interface PluginContextPayload {
  type: "td-plugin-context";
  mode: DockMode;
  dockEdge: DockEdge;
  size: PluginContextSize;
  themeTokens: Record<string, string>;
  config: Record<string, unknown>;
}

interface IncomingRpcMessage {
  type?: unknown;
  pluginId?: unknown;
  reqId?: unknown;
  method?: unknown;
  params?: unknown;
}

/** 筛选 --td-* 主题变量并构建注入沙箱 iframe 的双模上下文载荷 */
export function buildPluginContextPayload(
  mode: DockMode,
  dockEdge: DockEdge,
  size: PluginContextSize,
  themeTokens: Record<string, string>,
  config: Record<string, unknown>,
): PluginContextPayload {
  const safeTokens: Record<string, string> = {};
  for (const [key, value] of Object.entries(themeTokens)) {
    if (key.startsWith("--td-")) {
      safeTokens[key] = value;
    }
  }
  // 字体令牌必须始终下发：沙箱 iframe 拿不到宿主 :root，
  // 宿主没给就回退默认字体栈与 100% 缩放，否则第三方插件排版会塌成浏览器默认字体
  safeTokens["--td-font-family"] ??= SYSTEM_DEFAULT_FONT_STACK;
  safeTokens["--td-font-scale"] ??= "1";
  safeTokens["--td-font-mono"] ??= DEFAULT_FONT_MONO_STACK;

  return {
    type: "td-plugin-context",
    mode,
    dockEdge,
    size: {
      width: size.width,
      height: size.height,
    },
    themeTokens: safeTokens,
    config: { ...config },
  };
}

/**
 * 沙箱 iframe 插件通信宿主：
 * 1. 校验来源 origin 与 pluginId
 * 2. 强制拦截任何 vault.* 保险箱访问
 * 3. 按 manifest 声明权限白名单分发异步 RPC
 */
export class PluginBridgeHost {
  public readonly pluginId: string;
  private readonly permissions: string[];
  private readonly handlers: BridgeHandlers;
  private readonly expectedOrigin?: string;

  constructor(
    pluginId: string,
    permissions: string[],
    handlers: BridgeHandlers,
    expectedOrigin?: string,
  ) {
    this.pluginId = pluginId;
    this.permissions = permissions;
    this.handlers = handlers;
    this.expectedOrigin = expectedOrigin;
  }

  /** 执行单个 RPC 调用的权限检查与方法分发 */
  async handleRpc(req: RpcRequest): Promise<RpcResponse> {
    if (req.method.startsWith("vault.")) {
      return {
        reqId: req.reqId,
        error: "安全限制：插件禁止访问保险箱",
      };
    }

    if (
      !CARD_SCOPED_METHODS.has(req.method) &&
      !this.permissions.includes(req.method) &&
      !(
        (req.method === "bus.query" || req.method === "bus.subscribe") &&
        this.permissions.includes("bus.subscribe")
      ) &&
      !(req.method === "bus.publish" && this.permissions.includes("bus.publish"))
    ) {
      return {
        reqId: req.reqId,
        error: `插件 ${this.pluginId} 未授权能力: ${req.method}`,
      };
    }

    try {
      const result = await this.dispatchMethod(req.method, req.params ?? {});
      if (result === UNIMPLEMENTED_METHOD) {
        return {
          reqId: req.reqId,
          error: `未实现的能力方法: ${req.method}`,
        };
      }
      return {
        reqId: req.reqId,
        result,
      };
    } catch (err) {
      return {
        reqId: req.reqId,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** 处理来自沙箱 iframe 的 window postMessage 事件并回传 RPC 结果 */
  async handleMessageEvent(
    event: MessageEvent,
    targetWindow?: Window | null,
  ): Promise<boolean> {
    if (targetWindow && event.source !== targetWindow) {
      return false;
    }

    if (
      this.expectedOrigin !== undefined &&
      event.origin !== this.expectedOrigin
    ) {
      return false;
    }

    const payload = event.data as IncomingRpcMessage | null;
    if (!payload || typeof payload !== "object") {
      return false;
    }

    if (payload.type !== "td-rpc-request") {
      return false;
    }

    if (payload.pluginId !== this.pluginId) {
      return false;
    }

    if (
      typeof payload.reqId !== "string" ||
      typeof payload.method !== "string"
    ) {
      return false;
    }

    if (
      payload.params !== undefined &&
      (payload.params === null ||
        typeof payload.params !== "object" ||
        Array.isArray(payload.params))
    ) {
      return false;
    }

    const params =
      payload.params &&
      typeof payload.params === "object" &&
      !Array.isArray(payload.params)
        ? (payload.params as Record<string, unknown>)
        : undefined;

    const response = await this.handleRpc({
      reqId: payload.reqId,
      method: payload.method,
      params,
    });

    const receiver = targetWindow ?? (event.source as Window | null);
    if (receiver && typeof receiver.postMessage === "function") {
      const targetOrigin =
        this.expectedOrigin && this.expectedOrigin !== "null"
          ? this.expectedOrigin
          : "*";
      receiver.postMessage(
        {
          type: "td-rpc-response",
          pluginId: this.pluginId,
          ...response,
        },
        targetOrigin,
      );
    }

    return true;
  }

  /** 按能力名称路由到宿主处理器 */
  private async dispatchMethod(
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (method === "shell.launch" && this.handlers.shellLaunch) {
      return this.handlers.shellLaunch(params);
    }
    if (method === "url.open" && this.handlers.urlOpen) {
      return this.handlers.urlOpen(params);
    }
    if (method === "net.fetch" && this.handlers.netFetch) {
      return this.handlers.netFetch(params);
    }
    if (method === "clipboard.read" && this.handlers.clipboardRead) {
      return this.handlers.clipboardRead(params);
    }
    if (method === "clipboard.write" && this.handlers.clipboardWrite) {
      return this.handlers.clipboardWrite(params);
    }
    if (method === "system.stats" && this.handlers.systemStats) {
      return this.handlers.systemStats(params);
    }
    if (method === "desktop.icons" && this.handlers.desktopIcons) {
      return this.handlers.desktopIcons(params);
    }
    if (method === "fs.read" && this.handlers.fsRead) {
      return this.handlers.fsRead(params);
    }
    if (method === "storage.get" && this.handlers.storageGet) {
      return this.handlers.storageGet(params);
    }
    if (method === "storage.set" && this.handlers.storageSet) {
      return this.handlers.storageSet(params);
    }
    if (method === "hitRegion.setShapes" && this.handlers.hitRegionSetShapes) {
      return this.handlers.hitRegionSetShapes(params);
    }
    if (method === "card.requestDrag" && this.handlers.cardRequestDrag) {
      return this.handlers.cardRequestDrag(params);
    }
    if (method === "ui.contextMenu" && this.handlers.uiContextMenu) {
      return this.handlers.uiContextMenu(params);
    }
    if (method === "ui.previewImage" && this.handlers.uiPreviewImage) {
      return this.handlers.uiPreviewImage(params);
    }
    if (method === "bus.query" && this.handlers.busQuery) {
      return this.handlers.busQuery(params);
    }
    if (method === "bus.publish" && this.handlers.busPublish) {
      return this.handlers.busPublish(params);
    }
    if (method === "bus.subscribe" && this.handlers.busSubscribe) {
      return this.handlers.busSubscribe(params);
    }
    if (method === "bus.reply" && this.handlers.busReply) {
      return this.handlers.busReply(params);
    }
    return UNIMPLEMENTED_METHOD;
  }
}

const UNIMPLEMENTED_METHOD = Symbol("UNIMPLEMENTED_METHOD");
