// 独立悬浮 AI 指令栏窗口：轻量单次问答、流式 Markdown、工具步骤折叠、内嵌人工确认与一键续聊
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { emit } from "@tauri-apps/api/event";
import { ArrowUp, ChevronDown, ChevronRight, ExternalLink, Loader2, Settings, Sparkles, Square, Wrench } from "lucide-react";
import { AI_EVENT_OPEN_SESSION, aiCancelStream, aiListProviders, aiPromoteSession, aiQuickRun, aiResolveConfirm, commandBarHide, listenAiConfirmRequired, listenAiStream } from "../shared/aiIpc";
import type { AiConfirmRequest, AiProviderSummary, AiStreamEvent } from "../shared/aiIpc";
import { isTauriRuntime, listPlugins, listenSettingsUpdated, loadSettings, openSettingsWindow } from "../shared/ipc";
import type { LoadedPlugin } from "../shared/ipc";
import { BUILTIN_FALLBACK_THEMES, applyThemeTokens, resolveActiveTheme, resolveAvailableThemes, resolveThemeAppearance } from "../shared/themeEngine";
import type { DockSettings } from "../shared/types";
import { AiConfirmBar } from "../components/AiConfirmBar";
import { AiMarkdown } from "../components/AiMarkdown";
import { AiVoiceButton } from "../components/AiVoiceButton";
import { CommandBarSelectionBar } from "../components/CommandBarSelectionBar";
import type { ToolStepItem } from "../components/AiMessageItem";
import { listenAiSelectionCaptured } from "../shared/aiPhase3Ipc";
import type { CapturedSelection } from "../shared/aiPhase3Ipc";
import { useVoiceInput } from "../shared/useVoiceInput";

/** 生成客户端唯一请求 ID */
function createRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `cb-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 格式化工具动作显示名（如 todo.create） */
function formatToolLabel(typeId: string, action: string): string {
  const cleanType = typeId.trim();
  const cleanAction = action.trim();
  if (!cleanType) {
    return cleanAction || "tool";
  }
  if (!cleanAction) {
    return cleanType;
  }
  return cleanAction.startsWith(`${cleanType}.`) ? cleanAction : `${cleanType}.${cleanAction}`;
}

/** 工具步骤状态圆点样式 */
function stepDotClass(ok: boolean | undefined): string {
  if (ok === true) {
    return "h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--td-success)]";
  }
  if (ok === false) {
    return "h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--td-danger)]";
  }
  return "h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--td-accent)]";
}

/** 格式化未知错误对象 */
function formatError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  if (typeof err === "string" && err.trim()) {
    return err;
  }
  return fallback;
}

/** 归并流式工具步骤（按 callId 幂等更新） */
function upsertToolStep(prev: ToolStepItem[], next: ToolStepItem): ToolStepItem[] {
  const exists = prev.some((item) => item.callId === next.callId);
  if (!exists) {
    return [...prev, next];
  }
  return prev.map((item) => (item.callId === next.callId ? { ...item, ...next } : item));
}

/** 独立悬浮 AI 指令栏主视图 */
export function CommandBarApp() {
  const [settings, setSettings] = useState<DockSettings | null>(null);
  const [plugins, setPlugins] = useState<LoadedPlugin[]>([]);
  const [providers, setProviders] = useState<AiProviderSummary[]>([]);
  const [providersLoaded, setProvidersLoaded] = useState(false);

  const [input, setInput] = useState("");
  const [submittedPrompt, setSubmittedPrompt] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [toolSteps, setToolSteps] = useState<ToolStepItem[]>([]);
  const [toolsExpanded, setToolsExpanded] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [pendingConfirms, setPendingConfirms] = useState<AiConfirmRequest[]>([]);
  const [resolvingConfirmId, setResolvingConfirmId] = useState<string | null>(null);
  const [promoting, setPromoting] = useState(false);
  const [selection, setSelection] = useState<CapturedSelection | null>(null);
  const voice = useVoiceInput({
    onFinalTranscript: (transcript) => {
      setInput((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
    },
  });

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const requestIdRef = useRef<string | null>(null);
  const pendingConfirmsRef = useRef<AiConfirmRequest[]>([]);

  sessionIdRef.current = sessionId;
  requestIdRef.current = requestId;
  pendingConfirmsRef.current = pendingConfirms;

  /** 拉取已配置的模型服务商列表 */
  const refreshProviders = useCallback(async () => {
    try {
      const list = await aiListProviders();
      setProviders(list);
    } catch {
      // 拉取失败时保持现有状态，避免阻塞窗口渲染
    } finally {
      setProvidersLoaded(true);
    }
  }, []);

  /** 计算当前生效主题 */
  const activeTheme = useMemo(() => {
    if (!settings) {
      return BUILTIN_FALLBACK_THEMES[0];
    }
    const available = resolveAvailableThemes(plugins, settings.enabledPlugins);
    return resolveActiveTheme(available, settings.themeId);
  }, [plugins, settings]);

  /** 应用全局主题令牌与透明度 */
  useEffect(() => {
    if (!settings) {
      return;
    }
    applyThemeTokens(document, activeTheme.tokens, activeTheme.css, {
      alpha: settings.cardOpacity,
      fontFamily: settings.fontFamily,
      fontScale: settings.fontScale,
      appearance: resolveThemeAppearance(activeTheme),
    });
  }, [activeTheme, settings]);

  /** 初始化：加载设置、插件与模型服务商，并订阅设置变更 */
  useEffect(() => {
    let disposed = false;
    void (async () => {
      try {
        const [nextSettings, nextPlugins] = await Promise.all([loadSettings(), listPlugins()]);
        if (disposed) {
          return;
        }
        setSettings(nextSettings);
        setPlugins(nextPlugins);
      } catch {
        // 受限或预览环境静默降级
      }
      if (!disposed) {
        await refreshProviders();
      }
    })();

    const unlistenPromise = listenSettingsUpdated((nextSettings) => {
      if (!disposed) {
        setSettings(nextSettings);
        void refreshProviders();
      }
    });

    return () => {
      disposed = true;
      void unlistenPromise.then((fn) => fn()).catch(() => {});
    };
  }, [refreshProviders]);

  /** 挂载后自动聚焦输入框 */
  useEffect(() => {
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, []);

  /** 窗口事件：Esc 收起、失焦自动隐藏（有待确认条挂起时不隐藏）、重获焦点刷新并聚焦 */
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        void commandBarHide();
      }
    };
    const handleBlur = () => {
      // 有挂起的人工确认条时禁止自动隐藏，避免用户误点外部丢失确认
      if (pendingConfirmsRef.current.length > 0) {
        return;
      }
      void commandBarHide();
    };
    const handleFocus = () => {
      void refreshProviders();
      if (pendingConfirmsRef.current.length === 0) {
        inputRef.current?.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("blur", handleBlur);
    window.addEventListener("focus", handleFocus);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("blur", handleBlur);
      window.removeEventListener("focus", handleFocus);
    };
  }, [refreshProviders]);

  /** 订阅 AI 流式输出与人工确认请求事件，严格过滤当前 requestId / sessionId */
  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const register = (promise: Promise<() => void>) => {
      promise
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlisteners.push(fn);
          }
        })
        .catch(() => {
          // 订阅失败时不阻塞界面渲染
        });
    };

    const matchesCurrent = (eventRequestId: string, eventSessionId: string): boolean => {
      const activeRequestId = requestIdRef.current;
      const activeSessionId = sessionIdRef.current;
      if (activeRequestId && eventRequestId === activeRequestId) {
        return true;
      }
      if (activeSessionId && eventSessionId === activeSessionId) {
        return !activeRequestId || eventRequestId === activeRequestId;
      }
      return false;
    };

    const syncSessionId = (nextSessionId: string) => {
      if (!sessionIdRef.current && nextSessionId) {
        sessionIdRef.current = nextSessionId;
        setSessionId(nextSessionId);
      }
    };

    const handleStreamEvent = (event: AiStreamEvent) => {
      if (!matchesCurrent(event.requestId, event.sessionId)) {
        return;
      }
      syncSessionId(event.sessionId);

      switch (event.type) {
        case "textDelta":
          setContent((prev) => prev + event.delta);
          break;
        case "toolStart":
          setToolSteps((prev) =>
            upsertToolStep(prev, {
              callId: event.callId,
              typeId: event.typeId,
              action: event.action,
            }),
          );
          break;
        case "toolResult":
          setToolSteps((prev) =>
            upsertToolStep(prev, {
              callId: event.callId,
              typeId: event.typeId,
              action: event.action,
              ok: event.ok,
              summary: event.summary,
            }),
          );
          break;
        case "done":
          setPendingConfirms((prev) => prev.filter((item) => item.requestId !== event.requestId));
          setIsStreaming(false);
          break;
        case "error":
          setPendingConfirms((prev) => prev.filter((item) => item.requestId !== event.requestId));
          setIsStreaming(false);
          setErrorText(event.message);
          break;
        case "usage":
        case "compacted":
          // 悬浮指令栏保持极简展示，忽略水位与压缩提示
          break;
      }
    };

    const handleConfirmRequired = (request: AiConfirmRequest) => {
      if (!matchesCurrent(request.requestId, request.sessionId)) {
        return;
      }
      syncSessionId(request.sessionId);
      setPendingConfirms((prev) =>
        prev.some((item) => item.confirmId === request.confirmId) ? prev : [...prev, request],
      );
    };

    register(listenAiStream(handleStreamEvent));
    register(listenAiConfirmRequired(handleConfirmRequired));
    register(
      listenAiSelectionCaptured((payload) => {
        if (payload?.text?.trim()) {
          setSelection(payload);
        }
      }),
    );

    return () => {
      disposed = true;
      for (const fn of unlisteners) {
        fn();
      }
    };
  }, []);

  /** 流式内容增长时自动滚动到底部 */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !isStreaming) {
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [content, toolSteps, isStreaming]);

  /** 发送单次快速指令（支持快捷动作直接传入覆盖文案） */
  const handleSend = useCallback(async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || isStreaming || (providersLoaded && providers.length === 0)) {
      return;
    }

    const nextRequestId = createRequestId();
    // 提前写入 ref，防止后端在 invoke 返回前先推送首帧事件被过滤
    requestIdRef.current = nextRequestId;
    sessionIdRef.current = null;

    setRequestId(nextRequestId);
    setSessionId(null);
    setSubmittedPrompt(text);
    setInput("");
    setContent("");
    setToolSteps([]);
    setToolsExpanded(false);
    setErrorText(null);
    setPendingConfirms([]);
    setIsStreaming(true);

    try {
      const result = await aiQuickRun({ requestId: nextRequestId, userText: text });
      if (requestIdRef.current === nextRequestId && result?.sessionId) {
        sessionIdRef.current = result.sessionId;
        setSessionId(result.sessionId);
      }
    } catch (err) {
      if (requestIdRef.current === nextRequestId) {
        setIsStreaming(false);
        setErrorText(formatError(err, "执行 AI 指令失败"));
        setInput(text);
      }
    }
  }, [input, isStreaming, providersLoaded, providers.length]);

  /** 输入框按键处理：Enter 发送，Shift+Enter 换行（Esc 由全局监听统一收起） */
  const handleInputKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        void handleSend();
      }
    },
    [handleSend],
  );

  /** 停止当前流式生成 */
  const handleStop = useCallback(async () => {
    const activeReq = requestIdRef.current;
    if (!activeReq) {
      setIsStreaming(false);
      return;
    }
    try {
      await aiCancelStream(activeReq);
    } catch {
      // 取消异常时仍切回空闲态，避免界面卡死在生成中
    } finally {
      setIsStreaming(false);
      setPendingConfirms((prev) => prev.filter((item) => item.requestId !== activeReq));
    }
  }, []);

  /** 处理工具调用人工确认决定 */
  const handleResolveConfirm = useCallback(async (confirmId: string, approved: boolean) => {
    setResolvingConfirmId(confirmId);
    try {
      await aiResolveConfirm(confirmId, approved);
      setPendingConfirms((prev) => prev.filter((item) => item.confirmId !== confirmId));
    } catch (err) {
      setErrorText(formatError(err, "提交确认结果失败"));
    } finally {
      setResolvingConfirmId((curr) => (curr === confirmId ? null : curr));
    }
  }, []);

  /** 晋升临时会话并在 AI 卡片中继续对话 */
  const handleContinueInCard = useCallback(async () => {
    const activeSession = sessionIdRef.current;
    if (!activeSession || promoting) {
      return;
    }
    setPromoting(true);
    try {
      await aiPromoteSession(activeSession);
      if (isTauriRuntime()) {
        await emit(AI_EVENT_OPEN_SESSION, { sessionId: activeSession, autoCreate: true });
      }
      await commandBarHide();
    } catch (err) {
      setErrorText(formatError(err, "转入 AI 卡片失败"));
    } finally {
      setPromoting(false);
    }
  }, [promoting]);

  /** 跳转设置窗配置 AI 模型 */
  const handleOpenSettings = useCallback(async () => {
    await openSettingsWindow("ai");
    await commandBarHide();
  }, []);

  const noProvider = providersLoaded && providers.length === 0;
  const hasOutput = content.length > 0 || toolSteps.length > 0 || Boolean(errorText);
  const canContinue = Boolean(sessionId) && !isStreaming;
  const activeConfirm = pendingConfirms[0] ?? null;
  const completedSteps = toolSteps.filter((s) => s.ok !== undefined).length;
  const summaryOk =
    completedSteps < toolSteps.length ? undefined : !toolSteps.some((s) => s.ok === false);

  return (
    <div
      data-hit-region="modal"
      data-testid="command-bar-root"
      className="td-surface td-border-soft flex h-full w-full flex-col overflow-hidden rounded-2xl border text-[var(--td-text-primary)] shadow-lg backdrop-blur-md"
    >
      {/* 顶部输入区 */}
      <div className="td-border-subtle flex items-start gap-2.5 border-b px-3.5 py-2.5">
        <Sparkles className="mt-1.5 h-4 w-4 shrink-0 text-[var(--td-accent)]" />
        <textarea
          ref={inputRef}
          rows={1}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={handleInputKeyDown}
          disabled={noProvider}
          placeholder={noProvider ? "请先在设置中配置 AI 模型…" : "输入指令或问题，Enter 发送…"}
          aria-label="AI 指令输入框"
          className="max-h-24 min-h-[28px] flex-1 resize-none bg-transparent py-1 text-[13px] leading-relaxed text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
        />
        <AiVoiceButton
          supported={voice.supported}
          listening={voice.listening}
          disabled={noProvider || isStreaming}
          onToggle={voice.toggle}
          testId="command-bar-voice-btn"
        />
        <button
          type="button"
          onClick={() => void handleSend()}
          disabled={noProvider || isStreaming || !input.trim()}
          aria-label="发送指令"
          title="发送（Enter）"
          className="mt-0.5 inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[var(--td-accent)] text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {isStreaming ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUp className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* 主体展示区 */}
      <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3.5 py-2.5">
        {selection && !noProvider && (
          <CommandBarSelectionBar
            selection={selection}
            disabled={isStreaming}
            onAction={(prompt) => {
              setSelection(null);
              void handleSend(prompt);
            }}
            onClear={() => setSelection(null)}
          />
        )}
        {(voice.interimText || voice.error) && (
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className={voice.error ? "text-[var(--td-danger)]" : "text-[var(--td-text-muted)]"}>
              {voice.error ? voice.error : `正在聆听：${voice.interimText}`}
            </span>
            {voice.error && (
              <button
                type="button"
                onClick={voice.clearError}
                className="cursor-pointer text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)]"
              >
                关闭
              </button>
            )}
          </div>
        )}
        {noProvider ? (
          <div className="td-surface-item td-border-subtle flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5">
            <div className="min-w-0 text-[12px] leading-relaxed text-[var(--td-text-muted)]">
              尚未配置 AI 模型服务商，配置后即可随时呼出指令栏执行问答与卡片操作。
            </div>
            <button
              type="button"
              onClick={() => void handleOpenSettings()}
              className="td-surface td-border-soft hover:td-surface-hover inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium text-[var(--td-text-primary)] transition-colors"
            >
              <Settings className="h-3.5 w-3.5" />
              <span>去设置配置 AI 模型</span>
            </button>
          </div>
        ) : !submittedPrompt && !hasOutput && !isStreaming ? (
          <div className="flex flex-1 items-center justify-center py-4 text-center text-[12px] text-[var(--td-text-muted)]">
            按 Enter 立即执行单次问答，Shift+Enter 换行；需要多轮协作时可一键转入 AI 卡片。
          </div>
        ) : (
          <>
            {submittedPrompt && (
              <div className="flex justify-end">
                <div className="td-surface-item td-border-subtle max-w-[85%] rounded-xl rounded-tr-sm border px-2.5 py-1.5 text-[12px] leading-relaxed whitespace-pre-wrap break-words text-[var(--td-text-primary)]">
                  {submittedPrompt}
                </div>
              </div>
            )}

            {/* 极简可折叠工具步骤摘要 */}
            {toolSteps.length > 0 && (
              <div className="max-w-full">
                <button
                  type="button"
                  aria-expanded={toolsExpanded}
                  onClick={() => setToolsExpanded((prev) => !prev)}
                  className="td-surface-item td-border-subtle hover:td-surface-hover inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] text-[var(--td-text-muted)] transition-colors hover:text-[var(--td-text-primary)]"
                >
                  <Wrench className="h-3 w-3 shrink-0" />
                  <span className={stepDotClass(summaryOk)} />
                  <span>
                    工具步骤 ({completedSteps}/{toolSteps.length})
                  </span>
                  {toolsExpanded ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
                </button>

                {toolsExpanded && (
                  <div className="td-surface-item td-border-subtle mt-1.5 flex max-h-32 flex-col gap-1 overflow-auto rounded-lg border p-2 text-[11px]">
                    {toolSteps.map((step) => (
                      <div key={step.callId} className="flex flex-col gap-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className={stepDotClass(step.ok)} />
                          <span className="truncate font-mono text-[var(--td-text-primary)]">
                            {formatToolLabel(step.typeId, step.action)}
                          </span>
                        </div>
                        {step.summary && (
                          <div className="pl-3 whitespace-pre-wrap break-words text-[var(--td-text-muted)]">
                            {step.summary}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 流式 Markdown 回复 */}
            {(content.length > 0 || isStreaming) && (
              <div className="min-w-0 max-w-full text-[var(--td-text-primary)]">
                {content.length > 0 && <AiMarkdown content={content} />}
                {isStreaming && (
                  <span
                    data-testid="command-bar-streaming-cursor"
                    aria-label="正在生成"
                    className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-xs bg-[var(--td-accent)] align-middle"
                  />
                )}
              </div>
            )}

            {errorText && (
              <div
                role="alert"
                className="rounded-lg border border-[var(--td-danger)] px-2.5 py-1.5 text-[12px] leading-relaxed text-[var(--td-danger)]"
                style={{ backgroundColor: "rgb(var(--td-danger-rgb) / 0.1)" }}
              >
                {errorText}
              </div>
            )}
          </>
        )}
      </div>

      {/* 内嵌人工确认条（固定在底部操作栏上方，避免长文本滚动遮挡） */}
      {activeConfirm && (
        <div className="td-border-subtle border-t px-3.5 py-2">
          <AiConfirmBar
            request={activeConfirm}
            busy={resolvingConfirmId === activeConfirm.confirmId}
            onResolve={(confirmId, approved) => {
              void handleResolveConfirm(confirmId, approved);
            }}
          />
        </div>
      )}

      {/* 底部操作栏 */}
      <div className="td-border-subtle flex items-center justify-between gap-2 border-t px-3.5 py-2">
        <div className="flex items-center gap-2">
          {isStreaming && (
            <button
              type="button"
              onClick={() => void handleStop()}
              className="td-surface-item td-border-subtle hover:td-surface-hover inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium text-[var(--td-text-primary)] transition-colors"
            >
              <Square className="h-3 w-3 shrink-0" />
              <span>停止生成</span>
            </button>
          )}
          {canContinue && (
            <button
              type="button"
              disabled={promoting}
              onClick={() => void handleContinueInCard()}
              className="td-surface-item td-border-subtle hover:td-surface-hover inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium text-[var(--td-text-primary)] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ExternalLink className="h-3 w-3 shrink-0" />
              <span>{promoting ? "正在打开…" : "在 AI 卡片中继续"}</span>
            </button>
          )}
        </div>
        <span className="shrink-0 text-[11px] text-[var(--td-text-muted)]">Esc 收起 · Enter 执行</span>
      </div>
    </div>
  );
}
