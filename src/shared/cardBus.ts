// 卡片消息总线公共 Hook 与类型键解析工具
import { useEffect, useRef, useState } from "react";
import {
  busListCapabilities,
  busRegisterInstance,
  busReply,
  busUnregisterInstance,
  listenBusCall,
} from "./ipc";
import type { LoadedPlugin } from "./ipc";
import type { CardBusContract, CardInstance } from "./types";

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

/** 判定单个总线契约是否处于可用状态（排除策略禁用或无有效 API） */
export function isActiveBusContract(
  contract: CardBusContract | null | undefined,
): boolean {
  if (!contract || contract.disabledByPolicy) {
    return false;
  }
  return Array.isArray(contract.apis) && contract.apis.length > 0;
}

/** 判定某个已加载插件是否至少包含一张接入消息总线的卡片 */
export function pluginHasBusContract(plugin: LoadedPlugin): boolean {
  return (plugin.manifest.contributes.cardTypes ?? []).some((ct) =>
    isActiveBusContract(ct.busContract),
  );
}

/** 判定卡片实例是否属于已接入消息总线的卡片类型 */
export function isBusSupportedCard(
  card: Pick<CardInstance, "kind" | "pluginTypeId">,
  busTypeIds: ReadonlySet<string>,
): boolean {
  return busTypeIds.has(resolveCardBusTypeId(card));
}

/** 从已加载插件列表同步提取声明了有效 busContract 的卡片 typeId */
export function collectPluginBusTypeIds(
  plugins: readonly LoadedPlugin[],
): Set<string> {
  const ids = new Set<string>();
  for (const plugin of plugins) {
    for (const ct of plugin.manifest.contributes.cardTypes ?? []) {
      if (isActiveBusContract(ct.busContract)) {
        ids.add(ct.typeId);
      }
    }
  }
  return ids;
}

/**
 * 订阅并返回当前所有可用总线能力对应的卡片 `typeId` 集合：
 * - 单一数据源：`busListCapabilities(true)`（过滤掉 `disabledByPolicy` 如 `vault` 以及无有效 API 的项）；
 * - 可选传入 `plugins` 作为同步兜底，首帧无闪烁并兼容局部 mock 单测。
 */
export function useBusTypeIds(
  enabled = true,
  plugins?: readonly LoadedPlugin[],
): Set<string> {
  const [backendIds, setBackendIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!enabled) {
      return;
    }
    let active = true;
    try {
      const promise = busListCapabilities(true);
      if (promise && typeof promise.then === "function") {
        void promise
          .then((list) => {
            if (!active || !Array.isArray(list)) {
              return;
            }
            const next = new Set<string>();
            for (const item of list) {
              const total =
                (item.commandCount ?? 0) +
                (item.queryCount ?? 0) +
                (item.emitCount ?? 0);
              if (!item.disabledByPolicy && total > 0) {
                next.add(item.typeId);
              }
            }
            setBackendIds(next);
          })
          .catch(() => {
            // 预览环境或后端不可达时静默降级
          });
      }
    } catch {
      // 兼容未 mock 总线命令的既有单测环境
    }
    return () => {
      active = false;
    };
  }, [enabled]);

  if (!plugins || plugins.length === 0) {
    return backendIds;
  }
  const merged = new Set(backendIds);
  for (const id of collectPluginBusTypeIds(plugins)) {
    merged.add(id);
  }
  return merged;
}
