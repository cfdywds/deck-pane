// 插件卡片沙箱宿主组件：ErrorBoundary 崩溃隔离 + sandbox="allow-scripts" iframe + RPC 通信桥 + SchemaForm 配置编辑
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Settings } from "lucide-react";
import {
  busPublish,
  busQueryEvents,
  busRegisterInstance,
  busReply,
  busUnregisterInstance,
  clearClipboardHistory,
  deleteClipboardEntries,
  deleteClipboardEntry,
  getSystemStats,
  listenBusCall,
  listenBusEvent,
  listenEvent,
  resolveClipboardImageSrc,
  setClipboardLimits,
} from "../shared/ipc";
import { useCardPreview } from "../shared/cardPreview";
import { openDeckContextMenu } from "../shared/nativeContextMenu";
import {
  buildPluginContextMenuRequest,
  resolvePluginPreviewImageUpdate,
} from "../shared/pluginUiBridge";
import {
  PluginImagePreviewModal,
  type PluginImagePreviewState,
} from "./PluginImagePreviewModal";
import { insertClipboardEntry } from "../shared/ipc";
import { isTauriRuntime } from "../shared/ipc";
import { launchTool } from "../shared/ipc";
import { listDesktopShortcuts } from "../shared/ipc";
import { openFolderOrTerminal } from "../shared/ipc";
import { openHttpUrl } from "../shared/ipc";
import { queryClipboardHistory } from "../shared/ipc";
import { readPluginEntry } from "../shared/ipc";
import { runQuickCommand } from "../shared/ipc";
import { setDesktopIconsHidden } from "../shared/ipc";
import { syncSystemClipboard } from "../shared/ipc";
import { toggleClipboardPin } from "../shared/ipc";
import { writeSystemClipboard } from "../shared/ipc";
import { writeSystemClipboardImage } from "../shared/ipc";
import type { LoadedPlugin } from "../shared/ipc";
import { useCardLayer } from "../shared/cardLayer";
import {
  relativeShapesEqual,
  type RelativeHitShape,
} from "../shared/hitShapes";
import { buildPluginContextPayload } from "../shared/pluginBridge";
import { resolveCardPresentation } from "../shared/themeEngine";
import { useThemeAppearance } from "../shared/useThemeFontScale";
import {
  PluginBridgeHost,
  isSafeHttpUrl,
  sanitizeRelativeHitShapes,
} from "../shared/pluginBridge";
import type { CardInstance } from "../shared/types";
import type { DesktopRect } from "../shared/types";
import type { DockEdge } from "../shared/types";
import { CardShell } from "./CardShell";
import { CardSettingsModal } from "./CardSettingsModal";
import { DeclarativeCardHost } from "./DeclarativeCardHost";
import { PluginErrorBoundary } from "./PluginErrorBoundary";

interface SandboxFrameProps {
  card: CardInstance;
  plugin?: LoadedPlugin;
  dockEdge: DockEdge;
  mode: "desktop" | "drawer";
  layoutLocked: boolean;
  themeTokens: Record<string, string>;
  forceThrowForTest?: boolean;
  onUpdateCard: (next: CardInstance) => void;
  onUpdateLayout: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onPreviewOpenChange?: (open: boolean) => void;
}

/**
 * 内部沙箱 iframe 渲染与 postMessage 桥接单元
 */
function PluginSandboxFrame({
  card,
  plugin,
  dockEdge,
  mode,
  layoutLocked,
  themeTokens,
  forceThrowForTest,
  onUpdateCard,
  onUpdateLayout,
  onPreviewOpenChange,
}: SandboxFrameProps) {
  if (forceThrowForTest) {
    throw new Error("模拟插件运行时渲染异常");
  }

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const cardRef = useRef<CardInstance>(card);
  cardRef.current = card;
  const layoutLockedRef = useRef(layoutLocked);
  layoutLockedRef.current = layoutLocked;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const onUpdateCardRef = useRef(onUpdateCard);
  onUpdateCardRef.current = onUpdateCard;
  const onUpdateLayoutRef = useRef(onUpdateLayout);
  onUpdateLayoutRef.current = onUpdateLayout;

  const { bringToFront, onShapedHitChange } = useCardLayer(card.id);
  const { isReadOnlyPreview } = useCardPreview();
  const isReadOnlyPreviewRef = useRef(isReadOnlyPreview);
  isReadOnlyPreviewRef.current = isReadOnlyPreview;
  const bringToFrontRef = useRef(bringToFront);
  bringToFrontRef.current = bringToFront;
  const onShapedHitChangeRef = useRef(onShapedHitChange);
  onShapedHitChangeRef.current = onShapedHitChange;

  const lastShapesRef = useRef<RelativeHitShape[] | undefined>(undefined);
  const throttleTimerRef = useRef<number | null>(null);
  const lastReportTsRef = useRef(0);
  const pendingShapesRef = useRef<RelativeHitShape[] | null>(null);

  useEffect(() => {
    return () => {
      if (throttleTimerRef.current !== null) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      onShapedHitChangeRef.current?.([]);
    };
  }, []);

  const [entryHtml, setEntryHtml] = useState<string | null>(null);
  const [entryError, setEntryError] = useState<string | null>(null);
  const [previewModal, setPreviewModal] = useState<PluginImagePreviewState | null>(null);
  const previewModalRef = useRef<PluginImagePreviewState | null>(null);
  previewModalRef.current = previewModal;
  const onPreviewOpenChangeRef = useRef(onPreviewOpenChange);
  onPreviewOpenChangeRef.current = onPreviewOpenChange;

  useEffect(() => {
    onPreviewOpenChangeRef.current?.(Boolean(previewModal));
  }, [previewModal]);

  useEffect(() => {
    return () => {
      onPreviewOpenChangeRef.current?.(false);
    };
  }, []);

  const cardType = useMemo(() => {
    return plugin?.manifest.contributes.cardTypes?.find(
      (ct) => ct.typeId === card.pluginTypeId,
    );
  }, [plugin, card.pluginTypeId]);

  useEffect(() => {
    if (!isTauriRuntime() || !plugin || !cardType) {
      setEntryHtml(null);
      setEntryError(null);
      return;
    }

    let active = true;
    setEntryError(null);
    void readPluginEntry(plugin.manifest.id, cardType.entry)
      .then((html) => {
        if (active) {
          setEntryHtml(html);
        }
      })
      .catch((err) => {
        if (active) {
          setEntryError(err instanceof Error ? err.message : "加载插件页面失败");
        }
      });

    return () => {
      active = false;
    };
  }, [plugin, cardType]);

  const subscribedPrefixesRef = useRef<string[] | null>(null);
  const bridgeHost = useMemo(() => {
    if (!plugin) {
      return null;
    }
    subscribedPrefixesRef.current = null;
    return new PluginBridgeHost(
      plugin.manifest.id,
      plugin.manifest.permissions,
      {
        shellLaunch: async (params) => {
          const workingDir =
            typeof params.workingDir === "string" ? params.workingDir : null;
          if (typeof params.command === "string") {
            return runQuickCommand(
              params.command,
              workingDir,
              Boolean(params.silent),
            );
          }
          const target = typeof params.path === "string" ? params.path : "";
          if (!target) {
            throw new Error("缺少启动路径或命令");
          }
          if (params.openFolder) {
            await openFolderOrTerminal(target, Boolean(params.openTerminal));
            return { ok: true };
          }
          await launchTool({
            path: target,
            args: typeof params.args === "string" ? params.args : null,
            workingDir,
            silent: Boolean(params.silent),
          });
          return { ok: true };
        },
        urlOpen: async (params) => {
          if (isReadOnlyPreviewRef.current) {
            throw new Error("预览态不支持执行此操作");
          }
          const url = typeof params.url === "string" ? params.url.trim() : "";
          if (!isSafeHttpUrl(url)) {
            throw new Error("仅允许打开 http:// 或 https:// 链接");
          }
          await openHttpUrl(url);
          return { ok: true };
        },
        clipboardRead: async (params) => {
          if (params.sync !== false) {
            await syncSystemClipboard().catch(() => false);
          }
          const kindFilter =
            typeof params.kindFilter === "string" ? params.kindFilter : "all";
          const keyword =
            typeof params.keyword === "string" ? params.keyword : "";
          const entries = await queryClipboardHistory(kindFilter, keyword);
          return Array.isArray(entries)
            ? entries.map((entry) => {
                const imageSrc = resolveClipboardImageSrc(entry.imagePath);
                return imageSrc ? { ...entry, imageSrc } : entry;
              })
            : [];
        },
        clipboardWrite: async (params) => {
          if (isReadOnlyPreviewRef.current) {
            throw new Error("预览态不支持执行此操作");
          }
          const action = typeof params.action === "string" ? params.action : "";
          if (action) {
            switch (action) {
              case "pin": {
                if (typeof params.id !== "string" || !params.id.trim()) {
                  throw new Error("缺少要置顶的剪贴板记录 ID");
                }
                const pinned = await toggleClipboardPin(params.id);
                return { pinned };
              }
              case "delete": {
                if (typeof params.id !== "string" || !params.id.trim()) {
                  throw new Error("缺少要删除的剪贴板记录 ID");
                }
                const deleted = await deleteClipboardEntry(params.id);
                return { deleted };
              }
              case "deleteBatch": {
                if (!Array.isArray(params.ids)) {
                  throw new Error("批量删除缺少有效的记录 ID 列表");
                }
                const ids = params.ids.filter(
                  (item): item is string => typeof item === "string",
                );
                const deleted = await deleteClipboardEntries(ids);
                return { deleted };
              }
              case "clear": {
                const deleted = await clearClipboardHistory({
                  keepPinned:
                    params.keepPinned === undefined
                      ? true
                      : Boolean(params.keepPinned),
                  kindFilter:
                    typeof params.kindFilter === "string"
                      ? params.kindFilter
                      : "all",
                });
                return { deleted };
              }
              case "copyImage": {
                if (
                  typeof params.imagePath !== "string" ||
                  !params.imagePath.trim()
                ) {
                  throw new Error("缺少要复制的剪贴板图片路径");
                }
                await writeSystemClipboardImage(params.imagePath);
                return { ok: true };
              }
              case "setLimits": {
                const maxText =
                  typeof params.maxText === "number" && Number.isFinite(params.maxText)
                    ? Math.round(params.maxText)
                    : undefined;
                const maxImages =
                  typeof params.maxImages === "number" && Number.isFinite(params.maxImages)
                    ? Math.round(params.maxImages)
                    : undefined;
                await setClipboardLimits({ maxText, maxImages });
                return { ok: true };
              }
              case "insert": {
                if (typeof params.content !== "string") {
                  throw new Error("缺少要写入的剪贴板历史内容");
                }
                const inserted = await insertClipboardEntry({
                  id:
                    typeof params.id === "string"
                      ? params.id
                      : `clip-${Date.now()}`,
                  kind: typeof params.kind === "string" ? params.kind : "text",
                  content: params.content,
                  imagePath:
                    typeof params.imagePath === "string"
                      ? params.imagePath
                      : null,
                  pinned: Boolean(params.pinned),
                  fromClipboard:
                    params.fromClipboard === undefined
                      ? false
                      : Boolean(params.fromClipboard),
                });
                return { inserted };
              }
              default:
                throw new Error(`不支持的剪贴板操作: ${action}`);
            }
          }
          const text =
            typeof params.text === "string"
              ? params.text
              : typeof params.content === "string"
                ? params.content
                : "";
          if (!text) {
            throw new Error("缺少写入剪贴板的内容");
          }
          await writeSystemClipboard(text);
          return { ok: true };
        },
        systemStats: async () => {
          return getSystemStats();
        },
        desktopIcons: async (params) => {
          await setDesktopIconsHidden(Boolean(params.hidden));
          return { hidden: Boolean(params.hidden) };
        },
        fsRead: async (params) => {
          const target =
            typeof params.target === "string" ? params.target : "desktop.shortcuts";
          if (target === "desktop.shortcuts") {
            return listDesktopShortcuts();
          }
          throw new Error(`不允许的 fs.read 目标: ${target}`);
        },
        storageGet: async (params) => {
          const config = cardRef.current.pluginConfig ?? {};
          if (typeof params.key === "string" && params.key.length > 0) {
            return config[params.key] ?? null;
          }
          return { ...config };
        },
        storageSet: async (params) => {
          const latestCard = cardRef.current;
          const prevConfig = latestCard.pluginConfig ?? {};
          let nextConfig: Record<string, unknown>;
          if (typeof params.key === "string" && params.key.length > 0) {
            nextConfig = {
              ...prevConfig,
              [params.key]: params.value,
            };
          } else if (
            params.data &&
            typeof params.data === "object" &&
            !Array.isArray(params.data)
          ) {
            nextConfig = {
              ...prevConfig,
              ...(params.data as Record<string, unknown>),
            };
          } else {
            throw new Error("storage.set 需要提供 key 或 data 参数");
          }
          onUpdateCardRef.current({
            ...latestCard,
            pluginConfig: nextConfig,
          });
          return { ok: true };
        },
        hitRegionSetShapes: async (params) => {
          const latest = cardRef.current;
          const sanitized = sanitizeRelativeHitShapes(
            params.shapes,
            latest.desktopLayout.width,
            latest.desktopLayout.height,
          );
          if (relativeShapesEqual(lastShapesRef.current, sanitized)) {
            return { ok: true, count: sanitized.length };
          }
          lastShapesRef.current = sanitized;
          const now = Date.now();
          const flush = (nextShapes: RelativeHitShape[]) => {
            lastReportTsRef.current = Date.now();
            onShapedHitChangeRef.current?.(nextShapes);
          };
          const elapsed = now - lastReportTsRef.current;
          if (elapsed >= 100) {
            if (throttleTimerRef.current !== null) {
              window.clearTimeout(throttleTimerRef.current);
              throttleTimerRef.current = null;
            }
            pendingShapesRef.current = null;
            flush(sanitized);
          } else {
            pendingShapesRef.current = sanitized;
            if (throttleTimerRef.current === null) {
              throttleTimerRef.current = window.setTimeout(() => {
                throttleTimerRef.current = null;
                if (pendingShapesRef.current) {
                  const target = pendingShapesRef.current;
                  pendingShapesRef.current = null;
                  flush(target);
                }
              }, 100 - elapsed);
            }
          }
          return { ok: true, count: sanitized.length };
        },
        cardRequestDrag: async (params) => {
          if (layoutLockedRef.current || modeRef.current !== "desktop") {
            return { moved: false };
          }
          const latest = cardRef.current;
          const vpW = Math.max(window.innerWidth || 1280, 320);
          const vpH = Math.max(window.innerHeight || 720, 240);
          const dx = typeof params.dx === "number" && Number.isFinite(params.dx) ? params.dx : 0;
          const dy = typeof params.dy === "number" && Number.isFinite(params.dy) ? params.dy : 0;
          const rawX =
            typeof params.xPct === "number" && Number.isFinite(params.xPct)
              ? params.xPct * vpW
              : latest.desktopLayout.xPct * vpW + dx;
          const rawY =
            typeof params.yPct === "number" && Number.isFinite(params.yPct)
              ? params.yPct * vpH
              : (latest.desktopLayout.canvasY ?? latest.desktopLayout.yPct * vpH) + dy;
          const snappedX = Math.max(
            0,
            Math.min(vpW - latest.desktopLayout.width - 8, Math.round(rawX / 16) * 16),
          );
          const snappedY = Math.max(
            8,
            Math.min(vpH - 40, Math.round(rawY / 16) * 16),
          );
          const persist = params.persist === undefined ? true : Boolean(params.persist);
          bringToFrontRef.current();
          onUpdateLayoutRef.current(
            latest.id,
            {
              ...latest.desktopLayout,
              xPct: Number((snappedX / vpW).toFixed(4)),
              yPct: Number((snappedY / vpH).toFixed(4)),
              canvasY: snappedY,
            },
            persist,
          );
          return { moved: true };
        },
        uiContextMenu: async (params) => {
          if (isReadOnlyPreviewRef.current) {
            return { actionId: null };
          }
          return new Promise<{ actionId: string | null }>((resolve) => {
            let settled = false;
            const finish = (actionId: string | null) => {
              if (settled) return;
              settled = true;
              resolve({ actionId });
            };
            const rect = iframeRef.current?.getBoundingClientRect() ?? null;
            const request = buildPluginContextMenuRequest(
              params,
              rect,
              (actionId) => finish(actionId),
              () => finish(null),
            );
            openDeckContextMenu(request);
          });
        },
        uiPreviewImage: async (params) => {
          if (isReadOnlyPreviewRef.current) {
            return { open: false };
          }
          const next = resolvePluginPreviewImageUpdate(params, previewModalRef.current);
          setPreviewModal(next);
          return { open: Boolean(next) };
        },
        busQuery: async (params) => {
          return busQueryEvents({
            topicPrefix:
              typeof params.topicPrefix === "string" ? params.topicPrefix : undefined,
            afterSeq:
              typeof params.afterSeq === "number" && Number.isFinite(params.afterSeq)
                ? params.afterSeq
                : undefined,
            limit:
              typeof params.limit === "number" && Number.isFinite(params.limit)
                ? Math.min(Math.max(1, Math.floor(params.limit)), 50)
                : 50,
          });
        },
        busPublish: async (params) => {
          const topic = typeof params.topic === "string" ? params.topic.trim() : "";
          if (!topic) {
            throw new Error("缺少有效的 topic");
          }
          return busPublish({
            topic,
            idempotencyKey:
              typeof params.idempotencyKey === "string" ? params.idempotencyKey : undefined,
            // 强制覆写插件身份，防止沙箱插件伪造 sourceKind / sourceId 提权
            source: {
              kind: "plugin",
              id: plugin.manifest.id,
              name: plugin.manifest.name,
            },
            payload: params.payload ?? {},
            openTarget: typeof params.openTarget === "string" ? params.openTarget : undefined,
          });
        },
        busSubscribe: async (params) => {
          const raw = Array.isArray(params.topicPrefixes)
            ? params.topicPrefixes
            : typeof params.topicPrefix === "string"
              ? [params.topicPrefix]
              : [];
          const normalized = raw
            .filter((item): item is string => typeof item === "string")
            .map((item) => item.trim())
            .filter(Boolean);
          subscribedPrefixesRef.current = normalized.length > 0 ? normalized : null;
          return { subscribed: normalized };
        },
        busReply: async (params) => {
          const id = typeof params.id === "string" ? params.id.trim() : "";
          if (!id) {
            throw new Error("缺少有效的回执 id");
          }
          const ok = Boolean(params.ok);
          const errorRaw =
            params.error && typeof params.error === "object" && !Array.isArray(params.error)
              ? (params.error as Record<string, unknown>)
              : undefined;
          return busReply({
            id,
            ok,
            data: params.data,
            error: errorRaw
              ? {
                  code: typeof errorRaw.code === "string" ? errorRaw.code : "handler_error",
                  message:
                    typeof errorRaw.message === "string" ? errorRaw.message : "插件处理器返回失败",
                  details: errorRaw.details,
                }
              : undefined,
          });
        },
      },
      "null",
    );
  }, [plugin]);

  // 声明了 busContract 的沙箱插件自动向 BusRuntime 登记在线实例，并把 bus:call 透传进 iframe
  useEffect(() => {
    if (isReadOnlyPreview || !cardType || !("busContract" in cardType) || !cardType.busContract) {
      return;
    }
    const windowLabel = mode === "drawer" ? "drawer" : "desktop";
    const typeId = cardType.typeId;
    const register = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        void busRegisterInstance({
          cardId: card.id,
          typeId,
          title: card.title,
          windowLabel,
        });
      } catch {
        // 兼容未 mock 总线命令的既有单测
      }
    };
    const unregister = () => {
      try {
        void busUnregisterInstance(card.id, windowLabel);
      } catch {
        // 兼容未 mock 总线命令的既有单测
      }
    };
    register();
    const onVisibility = () => {
      if (document.hidden) unregister();
      else register();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }

    let active = true;
    let unlisten: (() => void) | undefined;
    try {
      const promise = listenBusCall((call) => {
        if (!active || call.targetCardId !== card.id) return;
        const win = iframeRef.current?.contentWindow;
        if (win) {
          win.postMessage({ type: "td-bus-call", call }, "*");
        }
      });
      if (promise && typeof promise.then === "function") {
        void promise.then((fn) => {
          if (active) unlisten = fn;
          else fn();
        });
      }
    } catch {
      // 忽略测试降级环境事件绑定异常
    }

    return () => {
      active = false;
      unlisten?.();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      unregister();
    };
  }, [isReadOnlyPreview, cardType, card.id, card.title, mode]);

  useEffect(() => {
    if (!plugin?.manifest.permissions.includes("bus.subscribe")) {
      return;
    }
    let active = true;
    const matchesPrefix = (topic: string, pattern: string): boolean => {
      if (pattern === "*" || pattern === topic) return true;
      if (pattern.endsWith(".*")) {
        return topic.startsWith(pattern.slice(0, -1));
      }
      if (pattern.endsWith("*")) {
        return topic.startsWith(pattern.slice(0, -1));
      }
      return topic.startsWith(pattern);
    };
    const unlistenPromise = listenBusEvent((event) => {
      if (!active) return;
      const prefixes = subscribedPrefixesRef.current;
      if (prefixes && prefixes.length > 0) {
        if (!prefixes.some((p) => matchesPrefix(event.topic, p))) {
          return;
        }
      }
      const win = iframeRef.current?.contentWindow;
      if (win) {
        win.postMessage({ type: "td-bus-event", event }, "*");
      }
    });
    return () => {
      active = false;
      void unlistenPromise.then((fn) => fn());
    };
  }, [plugin]);

  // 宿主生命周期与已授权域实时事件透传（如 drawer.shown / window.focus / clipboard.updated）
  useEffect(() => {
    const postHostEvent = (event: string, payload?: Record<string, unknown>) => {
      const win = iframeRef.current?.contentWindow;
      if (win) {
        win.postMessage({ type: "td-host-event", event, payload }, "*");
      }
    };
    let active = true;
    const cleanups: Array<() => void> = [];
    const onVisible = () => {
      if (typeof document === "undefined" || !document.hidden) {
        postHostEvent("window.focus");
      }
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);

    const safeSub = (fn: () => Promise<(() => void) | void> | undefined) => {
      try {
        const p = fn();
        if (p && typeof p.then === "function") {
          void p.then(
            (unsub) => {
              if (typeof unsub === "function") {
                if (active) {
                  cleanups.push(unsub);
                } else {
                  unsub();
                }
              }
            },
            () => {
              // 忽略单测降级环境（部分 mock __TAURI_INTERNALS__）的事件订阅拒绝
            },
          );
        }
      } catch {
        // 忽略单测降级环境事件绑定异常
      }
    };

    safeSub(() => listenEvent("drawer:shown", () => postHostEvent("drawer.shown")));
    if (plugin?.manifest.permissions.includes("clipboard.read")) {
      safeSub(() =>
        listenEvent("state:clipboard-updated", () => postHostEvent("clipboard.updated")),
      );
    }

    return () => {
      active = false;
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      cleanups.forEach((fn) => fn());
    };
  }, [plugin]);

  useEffect(() => {
    if (!bridgeHost) {
      return;
    }
    const onMessage = (event: MessageEvent) => {
      const targetWindow = iframeRef.current?.contentWindow;
      if (!targetWindow) {
        return;
      }
      void bridgeHost.handleMessageEvent(event, targetWindow);
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, [bridgeHost]);

  const postContextToIframe = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) {
      return;
    }
    const payload = buildPluginContextPayload(
      mode,
      dockEdge,
      {
        width: card.desktopLayout.width,
        height: card.desktopLayout.height,
      },
      themeTokens,
      card.pluginConfig ?? {},
    );
    win.postMessage(payload, "*");
  }, [
    mode,
    dockEdge,
    card.desktopLayout.width,
    card.desktopLayout.height,
    themeTokens,
    card.pluginConfig,
  ]);

  useEffect(() => {
    postContextToIframe();
  }, [postContextToIframe]);

  if (!plugin || !cardType) {
    return (
      <div className="h-full flex items-center justify-center text-center p-3 text-[0.6875rem] text-[var(--td-text-muted)]">
        未找到插件卡片类型：{card.pluginTypeId ?? "未知"}
      </div>
    );
  }

  if (entryError) {
    return (
      <div className="h-full flex items-center justify-center text-center p-3 text-[0.6875rem] text-rose-600">
        加载插件入口失败：{entryError}
      </div>
    );
  }

  const fallbackDoc = `<!doctype html><html><body style="margin:0;padding:8px;font-family:sans-serif;font-size:12px;color:#334155;">${cardType.title}（预览模式）</body></html>`;
  const frameDoc = isTauriRuntime() ? entryHtml : fallbackDoc;

  if (frameDoc === null) {
    return (
      <div className="h-full flex items-center justify-center text-[0.6875rem] text-[var(--td-text-muted)]">
        正在加载插件...
      </div>
    );
  }

  return (
    <>
      <iframe
        ref={iframeRef}
        title={`插件卡片-${card.title}`}
        sandbox="allow-scripts"
        srcDoc={frameDoc}
        onLoad={postContextToIframe}
        className="w-full h-full border-0 rounded-xl bg-transparent"
      />
      {previewModal && (
        <PluginImagePreviewModal
          preview={previewModal}
          onAction={(actionId) => {
            iframeRef.current?.contentWindow?.postMessage(
              {
                type: "td-host-event",
                event: "previewImage.action",
                payload: { actionId },
              },
              "*",
            );
          }}
          onClose={() => {
            setPreviewModal(null);
            iframeRef.current?.contentWindow?.postMessage(
              { type: "td-host-event", event: "previewImage.closed" },
              "*",
            );
          }}
        />
      )}
    </>
  );
}

interface Props {
  card: CardInstance;
  plugin?: LoadedPlugin;
  dockEdge: DockEdge;
  themeTokens: Record<string, string>;
  layoutLocked: boolean;
  variant?: "desktop" | "drawer";
  drawerAxis?: "vertical" | "horizontal";
  onMoveInDrawer?: (direction: -1 | 1) => void;
  onModalOpenChange?: (open: boolean) => void;
  forceThrowForTest?: boolean;
  onUpdateCard: (next: CardInstance) => void;
  onUpdateLayout: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard: (cardId: string) => void;
}

/**
 * 插件卡片宿主：集成 CardShell、ErrorBoundary、sandbox iframe 与 SchemaForm 配置弹窗
 */
export function PluginCardHost({
  card,
  plugin,
  dockEdge,
  themeTokens,
  layoutLocked,
  variant = "desktop",
  drawerAxis = "vertical",
  onMoveInDrawer,
  onModalOpenChange,
  forceThrowForTest,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
}: Props) {
  const [configOpen, setConfigOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const cardType = plugin?.manifest.contributes.cardTypes?.find(
    (ct) => ct.typeId === card.pluginTypeId,
  );
  const hasSchema = Boolean(
    cardType?.configSchema && Object.keys(cardType.configSchema).length > 0,
  );

  useEffect(() => {
    onModalOpenChange?.(configOpen || previewOpen);
  }, [configOpen, previewOpen, onModalOpenChange]);

  const themeAppearance = useThemeAppearance();
  const resolvedPresentation = resolveCardPresentation(
    card,
    themeAppearance,
    variant,
    cardType,
  );
  const shellMode = resolvedPresentation.shell;
  const hitShapeMode = resolvedPresentation.hitShape;
  const dragMode = resolvedPresentation.dragMode;
  const resizable = resolvedPresentation.resizable;

  return (
    <>
      <CardShell
        card={card}
        layoutLocked={layoutLocked}
        variant={variant}
        drawerAxis={drawerAxis}
        shell={shellMode}
        hitShape={hitShapeMode}
        dragMode={dragMode}
        resizable={resizable}
        onMoveInDrawer={onMoveInDrawer}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
        extraHeaderActions={
          hasSchema ? (
            <button
              type="button"
              title="插件配置"
              onClick={(e) => {
                e.stopPropagation();
                setConfigOpen(true);
              }}
              className="w-6 h-6 rounded-lg flex items-center justify-center text-xs td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
            >
              <Settings size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null
        }
      >
        <div className={shellMode === "shaped" ? "h-full" : "h-full min-h-[120px]"}>
          <PluginErrorBoundary>
            {plugin && cardType?.rendering === "declarative" ? (
              <DeclarativeCardHost
                card={card}
                plugin={plugin}
                cardType={cardType}
                themeTokens={themeTokens}
              />
            ) : (
              <PluginSandboxFrame
                card={card}
                plugin={plugin}
                dockEdge={dockEdge}
                mode={variant}
                layoutLocked={layoutLocked}
                themeTokens={themeTokens}
                forceThrowForTest={forceThrowForTest}
                onUpdateCard={onUpdateCard}
                onUpdateLayout={onUpdateLayout}
                onPreviewOpenChange={setPreviewOpen}
              />
            )}
          </PluginErrorBoundary>
        </div>
      </CardShell>

      {configOpen && cardType?.configSchema && (
        <CardSettingsModal
          card={card}
          schema={cardType.configSchema}
          onClose={() => setConfigOpen(false)}
          onChange={(patch) =>
            onUpdateCard({
              ...card,
              ...patch,
            })
          }
        />
      )}
    </>
  );
}
