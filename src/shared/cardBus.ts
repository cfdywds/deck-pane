// 卡片消息总线公共 Hook 与类型键解析工具
import { useEffect, useRef } from "react";
import {
  busRegisterInstance,
  busReply,
  busUnregisterInstance,
  listenBusCall,
} from "./ipc";
import type { CardInstance } from "./types";

/** 推导卡片在能力注册表中的 typeId（核心卡取 kind，插件卡取 pluginTypeId） */
export function resolveCardBusTypeId(
  card: Pick<CardInstance, "kind" | "pluginTypeId">,
): string {
  if (card.kind === "plugin" && card.pluginTypeId) {
    return card.pluginTypeId;
  }
  if (card.kind === "mail") {
    return "mail";
  }
  return card.kind;
}

/** 识别当前窗体标签（desktop / drawer / settings / capsule） */
export function detectCurrentWindowLabel(): string {
  if (typeof window === "undefined") {
    return "desktop";
  }
  const path = window.location.pathname.toLowerCase();
  if (path.includes("drawer")) return "drawer";
  if (path.includes("settings")) return "settings";
  if (path.includes("capsule")) return "capsule";
  return "desktop";
}

export type CardBusActionHandler = (
  params: Record<string, unknown>,
) => Promise<unknown> | unknown;

export interface UseCardBusHandlerOptions {
  cardId: string;
  typeId: string;
  title: string;
  windowLabel?: string;
  handlers: Record<string, CardBusActionHandler>;
  /** 默认 true；为 false 时不登记在线实例（如预览态嵌入卡片） */
  enabled?: boolean;
}

/**
 * 公共前端卡片总线接入 Hook：
 * 1. 挂载/标题变更时自动向 Rust BusRuntime 登记在线实例；
 * 2. 卸载或页面隐藏时自动注销在线实例（保证离线时调用准确返回 `card_offline`）；
 * 3. 监听 `bus:call` 按 `targetCardId` 精准执行并回传 `bus_reply`。
 */
export function useCardBusHandler({
  cardId,
  typeId,
  title,
  windowLabel,
  handlers,
  enabled = true,
}: UseCardBusHandlerOptions) {
  const effectiveWindow = windowLabel ?? detectCurrentWindowLabel();
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    if (!enabled || !cardId || !typeId) {
      return;
    }
    const register = () => {
      if (typeof document !== "undefined" && document.hidden) {
        return;
      }
      try {
        void busRegisterInstance({
          cardId,
          typeId,
          title,
          windowLabel: effectiveWindow,
        });
      } catch {
        // 兼容未 mock 总线命令的既有单测环境
      }
    };
    const unregister = () => {
      try {
        void busUnregisterInstance(cardId, effectiveWindow);
      } catch {
        // 兼容未 mock 总线命令的既有单测环境
      }
    };

    register();
    const onVisibility = () => {
      if (document.hidden) {
        unregister();
      } else {
        register();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }

    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      unregister();
    };
  }, [enabled, cardId, typeId, title, effectiveWindow]);

  useEffect(() => {
    if (!enabled || !cardId) {
      return;
    }
    let active = true;
    let unlisten: (() => void) | undefined;
    try {
      const promise = listenBusCall(async (call) => {
        if (!active || call.targetCardId !== cardId) {
          return;
        }
        const fn = handlersRef.current[call.action];
        if (!fn) {
          await busReply({
            id: call.id,
            ok: false,
            error: {
              code: "not_found",
              message: `卡片 ${typeId} 未注册前端处理器: ${call.action}`,
            },
          });
          return;
        }
        try {
          const data = await fn(call.params ?? {});
          await busReply({
            id: call.id,
            ok: true,
            data,
          });
        } catch (err) {
          await busReply({
            id: call.id,
            ok: false,
            error: {
              code: "handler_error",
              message: err instanceof Error ? err.message : String(err),
            },
          });
        }
      });
      if (promise && typeof promise.then === "function") {
        void promise.then((fn) => {
          if (active) {
            unlisten = fn;
          } else {
            fn();
          }
        });
      }
    } catch {
      // 忽略测试环境事件降级异常
    }
    return () => {
      active = false;
      unlisten?.();
    };
  }, [enabled, cardId, typeId]);
}
