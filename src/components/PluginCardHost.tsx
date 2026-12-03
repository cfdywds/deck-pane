// 插件卡片沙箱宿主组件：ErrorBoundary 崩溃隔离 + sandbox="allow-scripts" iframe + RPC 通信桥 + SchemaForm 配置编辑
import { Component, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ErrorInfo } from "react";
import type { ReactNode } from "react";
import { getSystemStats } from "../shared/ipc";
import { insertClipboardEntry } from "../shared/ipc";
import { isTauriRuntime } from "../shared/ipc";
import { launchTool } from "../shared/ipc";
import { listDesktopShortcuts } from "../shared/ipc";
import { openFolderOrTerminal } from "../shared/ipc";
import { queryClipboardHistory } from "../shared/ipc";
import { readPluginEntry } from "../shared/ipc";
import { runQuickCommand } from "../shared/ipc";
import { setDesktopIconsHidden } from "../shared/ipc";
import { syncSystemClipboard } from "../shared/ipc";
import { toggleClipboardPin } from "../shared/ipc";
import { writeSystemClipboard } from "../shared/ipc";
import type { LoadedPlugin } from "../shared/ipc";
import { buildPluginContextPayload } from "../shared/pluginBridge";
import { PluginBridgeHost } from "../shared/pluginBridge";
import { SchemaForm } from "../shared/schemaForm";
import type { CardInstance } from "../shared/types";
import type { DesktopRect } from "../shared/types";
import type { DockEdge } from "../shared/types";
import { CardShell } from "./CardShell";

interface ErrorBoundaryProps {
  onReset?: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * 插件沙箱视图错误边界，防止单个插件异常导致整个桌面画布白屏
 */
class PluginErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: "",
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || "未知渲染错误",
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // 异常已被边界捕获并转为界面降级提示
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-full flex flex-col items-center justify-center gap-2 p-3 text-center rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs">
          <div className="font-semibold text-rose-700">插件卡片渲染异常</div>
          <div className="text-[10px] text-[var(--td-text-muted)] break-all">
            {this.state.errorMessage}
          </div>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false, errorMessage: "" });
              this.props.onReset?.();
            }}
            className="px-2.5 py-1 rounded-md bg-rose-600 text-white text-[10px]"
          >
            重试加载
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

interface SandboxFrameProps {
  card: CardInstance;
  plugin?: LoadedPlugin;
  dockEdge: DockEdge;
  mode: "desktop" | "drawer";
  themeTokens: Record<string, string>;
  forceThrowForTest?: boolean;
  onUpdateCard: (next: CardInstance) => void;
}

/**
 * 内部沙箱 iframe 渲染与 postMessage 桥接单元
 */
function PluginSandboxFrame({
  card,
  plugin,
  dockEdge,
  mode,
  themeTokens,
  forceThrowForTest,
  onUpdateCard,
}: SandboxFrameProps) {
  if (forceThrowForTest) {
    throw new Error("模拟插件运行时渲染异常");
  }

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const cardRef = useRef<CardInstance>(card);
  cardRef.current = card;
  const onUpdateCardRef = useRef(onUpdateCard);
  onUpdateCardRef.current = onUpdateCard;

  const [entryHtml, setEntryHtml] = useState<string | null>(null);
  const [entryError, setEntryError] = useState<string | null>(null);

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

  const bridgeHost = useMemo(() => {
    if (!plugin) {
      return null;
    }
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
              params.silent === undefined ? true : Boolean(params.silent),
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
        clipboardRead: async (params) => {
          if (params.sync !== false) {
            await syncSystemClipboard().catch(() => false);
          }
          const kindFilter =
            typeof params.kindFilter === "string" ? params.kindFilter : "all";
          const keyword =
            typeof params.keyword === "string" ? params.keyword : "";
          return queryClipboardHistory(kindFilter, keyword);
        },
        clipboardWrite: async (params) => {
          if (params.action === "pin" && typeof params.id === "string") {
            const pinned = await toggleClipboardPin(params.id);
            return { pinned };
          }
          if (
            params.action === "insert" &&
            typeof params.content === "string"
          ) {
            const inserted = await insertClipboardEntry({
              id:
                typeof params.id === "string"
                  ? params.id
                  : `clip-${Date.now()}`,
              kind: typeof params.kind === "string" ? params.kind : "text",
              content: params.content,
              imagePath:
                typeof params.imagePath === "string" ? params.imagePath : null,
              pinned: Boolean(params.pinned),
              fromClipboard:
                params.fromClipboard === undefined
                  ? false
                  : Boolean(params.fromClipboard),
            });
            return { inserted };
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
      },
      "null",
    );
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
      <div className="h-full flex items-center justify-center text-center p-3 text-[11px] text-[var(--td-text-muted)]">
        未找到插件卡片类型：{card.pluginTypeId ?? "未知"}
      </div>
    );
  }

  if (entryError) {
    return (
      <div className="h-full flex items-center justify-center text-center p-3 text-[11px] text-rose-600">
        加载插件入口失败：{entryError}
      </div>
    );
  }

  const fallbackDoc = `<!doctype html><html><body style="margin:0;padding:8px;font-family:sans-serif;font-size:12px;color:#334155;">${cardType.title}（预览模式）</body></html>`;
  const frameDoc = isTauriRuntime() ? entryHtml : fallbackDoc;

  if (frameDoc === null) {
    return (
      <div className="h-full flex items-center justify-center text-[11px] text-[var(--td-text-muted)]">
        正在加载插件...
      </div>
    );
  }

  return (
    <iframe
      ref={iframeRef}
      title={`插件卡片-${card.title}`}
      sandbox="allow-scripts"
      srcDoc={frameDoc}
      onLoad={postContextToIframe}
      className="w-full h-full border-0 rounded-xl bg-transparent"
    />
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
  const [configDraft, setConfigDraft] = useState<Record<string, unknown>>(
    card.pluginConfig ?? {},
  );

  const cardType = plugin?.manifest.contributes.cardTypes?.find(
    (ct) => ct.typeId === card.pluginTypeId,
  );
  const hasSchema = Boolean(
    cardType?.configSchema && Object.keys(cardType.configSchema).length > 0,
  );

  useEffect(() => {
    setConfigDraft(card.pluginConfig ?? {});
  }, [card.pluginConfig]);

  useEffect(() => {
    onModalOpenChange?.(configOpen);
  }, [configOpen, onModalOpenChange]);

  return (
    <>
      <CardShell
        card={card}
        layoutLocked={layoutLocked}
        variant={variant}
        drawerAxis={drawerAxis}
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
              className="w-6 h-6 rounded-lg flex items-center justify-center text-xs bg-black/5 hover:bg-black/10 text-[var(--td-text-primary)]"
            >
              ⚙
            </button>
          ) : null
        }
      >
        <div className="h-full min-h-[120px]">
          <PluginErrorBoundary>
            <PluginSandboxFrame
              card={card}
              plugin={plugin}
              dockEdge={dockEdge}
              mode={variant}
              themeTokens={themeTokens}
              forceThrowForTest={forceThrowForTest}
              onUpdateCard={onUpdateCard}
            />
          </PluginErrorBoundary>
        </div>
      </CardShell>

      {configOpen && cardType?.configSchema && (
        <div
          data-hit-region="modal"
          onClick={() => setConfigOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-80 rounded-2xl border border-[var(--td-card-border)] bg-[var(--td-card-bg)] shadow-2xl p-4 space-y-3 text-[var(--td-text-primary)]"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{card.title} · 配置</h3>
              <button
                type="button"
                onClick={() => setConfigOpen(false)}
                className="w-6 h-6 rounded-lg hover:bg-black/10 text-xs"
              >
                ×
              </button>
            </div>

            <SchemaForm
              schema={cardType.configSchema}
              value={configDraft}
              onChange={setConfigDraft}
            />

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfigOpen(false)}
                className="px-3 py-1.5 rounded-lg bg-black/10 text-xs"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  onUpdateCard({
                    ...card,
                    pluginConfig: configDraft,
                  });
                  setConfigOpen(false);
                }}
                className="px-3 py-1.5 rounded-lg bg-[var(--td-accent)] text-white text-xs font-medium"
              >
                保存配置
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
