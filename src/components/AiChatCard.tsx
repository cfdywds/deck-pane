// AI 对话卡片主组件：会话管理、上下文水位压缩、流式回复、工具步骤折叠、确认条与空态引导
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  ArrowUp,
  Clipboard,
  GitBranchPlus,
  ImagePlus,
  Maximize2,
  Minimize2,
  Plus,
  Settings,
  Shrink,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { ModalPortal } from "./ModalPortal";
import { AiMentionPicker } from "./AiMentionPicker";
import { AiClipboardImagePicker } from "./AiClipboardImagePicker";
import { AiVoiceButton } from "./AiVoiceButton";
import { useVoiceInput } from "../shared/useVoiceInput";
import {
  BUILTIN_SMART_PRESETS,
  aiListMentionCards,
  aiListPresets,
} from "../shared/aiExtrasIpc";
import type { AiMentionCardOption, AiPreset } from "../shared/aiExtrasIpc";
import {
  DEFAULT_AI_IDLE_NEW_SESSION_MINUTES,
  aiCancelStream,
  aiChatStream,
  aiCompactSession,
  aiCreateSession,
  aiDeleteSession,
  aiGetSessionMessages,
  aiGetSettings,
  aiHandoffNewSession,
  aiListProviders,
  aiListSessions,
  aiResolveConfirm,
  consumePendingAiSessionId,
  defaultAiSettings,
  listenAiConfirmRequired,
  listenAiOpenSession,
  listenAiStream,
} from "../shared/aiIpc";
import type {
  AiConfirmRequest,
  AiImageAttachment,
  AiMessage,
  AiProviderSummary,
  AiSession,
  AiSettings,
  AiStreamEvent,
  ContextUsage,
} from "../shared/aiIpc";
import { useCardPreview } from "../shared/cardPreview";
import { AiConfirmBar } from "./AiConfirmBar";
import { AiMessageItem, buildDisplayEntries } from "./AiMessageItem";
import type { ToolStepItem } from "./AiMessageItem";

/** 快捷预设指令文案 */
const QUICK_PRESETS = [
  "整理今日待办与提醒",
  "总结最近剪贴板",
  "汇总未读邮件",
  "看看电脑现在卡不卡",
  "开启 25 分钟专注",
] as const;

/** 顶部极简操作按钮复用样式 */
const TOOLBAR_BTN_CLS =
  "td-surface-item td-border-subtle hover:td-surface-hover inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium text-[var(--td-text-primary)] transition-colors disabled:cursor-not-allowed disabled:opacity-40";

interface StreamingState {
  requestId: string;
  sessionId: string;
  content: string;
  toolSteps: ToolStepItem[];
}

export interface AiChatCardProps {
  /** 打开 AI 设置面板回调（可选） */
  onOpenSettings?: () => void;
}

/** 生成客户端唯一请求 ID */
function createRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 判断最新会话是否超时空闲或跨本地自然日，需默认打开空白「新会话」 */
function shouldStartFreshSession(
  latest: AiSession | undefined,
  idleMinutes: number,
  nowMs: number,
): boolean {
  if (!latest) {
    return true;
  }
  const a = new Date(latest.updatedAt);
  const b = new Date(nowMs);
  const sameDay =
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (!sameDay) {
    return true;
  }
  const effectiveMinutes =
    idleMinutes > 0 ? idleMinutes : DEFAULT_AI_IDLE_NEW_SESSION_MINUTES;
  return nowMs - latest.updatedAt > effectiveMinutes * 60 * 1000;
}

/** 根据消息列表估算初始上下文占用 */
function estimateContextUsage(
  messages: AiMessage[],
  contextWindow: number,
): ContextUsage | null {
  if (contextWindow <= 0 || messages.length === 0) {
    return null;
  }
  const usedTokens = messages.reduce(
    (sum, msg) => sum + (msg.tokenEst > 0 ? msg.tokenEst : 0),
    0,
  );
  return usedTokens > 0
    ? { usedTokens, contextWindow, ratio: usedTokens / contextWindow }
    : null;
}

/** 构造助手消息对象 */
function makeAssistantMessage(id: string, sessionId: string, content: string): AiMessage {
  return {
    id,
    sessionId,
    seq: Date.now(),
    role: "assistant",
    content,
    toolCallsJson: null,
    toolCallId: null,
    tokenEst: Math.ceil(content.length / 2),
    createdAt: Date.now(),
  };
}

/** 归并流式工具步骤（幂等更新） */
function upsertStreamingStep(
  prev: StreamingState | null,
  requestId: string,
  sessionId: string,
  step: ToolStepItem,
): StreamingState {
  const base: StreamingState =
    prev && prev.requestId === requestId
      ? prev
      : { requestId, sessionId, content: "", toolSteps: [] };
  const exists = base.toolSteps.some((item) => item.callId === step.callId);
  const toolSteps = exists
    ? base.toolSteps.map((item) =>
        item.callId === step.callId ? { ...item, ...step } : item,
      )
    : [...base.toolSteps, step];
  return { ...base, toolSteps };
}

/** 格式化错误信息 */
function formatError(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

/** AI 对话卡片主视图 */
export function AiChatCard({ onOpenSettings }: AiChatCardProps) {
  const { isReadOnlyPreview, canInteract } = useCardPreview();

  const [settings, setSettings] = useState<AiSettings>(defaultAiSettings);
  const [providers, setProviders] = useState<AiProviderSummary[]>([]);
  const [sessions, setSessions] = useState<AiSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [localToolSteps, setLocalToolSteps] = useState<Record<string, ToolStepItem[]>>({});
  const [streaming, setStreaming] = useState<StreamingState | null>(null);
  const [pendingConfirms, setPendingConfirms] = useState<AiConfirmRequest[]>([]);
  const [resolvingConfirmId, setResolvingConfirmId] = useState<string | null>(null);
  const [usage, setUsage] = useState<ContextUsage | null>(null);
  const [inputText, setInputText] = useState("");
  const [pendingImages, setPendingImages] = useState<AiImageAttachment[]>([]);
  const [clipboardPickerOpen, setClipboardPickerOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const voice = useVoiceInput({
    onFinalTranscript: (transcript) => {
      setInputText((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
    },
  });
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [customPresets, setCustomPresets] = useState<AiPreset[]>([]);
  const [mentionOptions, setMentionOptions] = useState<AiMentionCardOption[]>([]);
  const [mentionDismissedAt, setMentionDismissedAt] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);

  const mentionMatch = useMemo(() => {
    const match = /(?:^|\s)@([^\s@]*)$/.exec(inputText);
    if (!match) {
      return null;
    }
    const start = inputText.length - match[1].length - 1;
    if (mentionDismissedAt === start) {
      return null;
    }
    return { start, query: match[1] };
  }, [inputText, mentionDismissedAt]);

  useEffect(() => {
    if (isReadOnlyPreview) {
      return;
    }
    let cancelled = false;
    Promise.all([
      aiListPresets().catch(() => []),
      aiListMentionCards().catch(() => []),
    ])
      .then(([presets, cards]) => {
        if (!cancelled) {
          setCustomPresets(Array.isArray(presets) ? presets : []);
          setMentionOptions(Array.isArray(cards) ? cards : []);
        }
      })
      .catch(() => {
        // 测试或离线降级态静默跳过
      });
    return () => {
      cancelled = true;
    };
  }, [isReadOnlyPreview]);

  useEffect(() => {
    if (!isExpanded) {
      return;
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setIsExpanded(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isExpanded]);

  const activeSessionIdRef = useRef<string | null>(null);
  const streamingRef = useRef<StreamingState | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
  }, [activeSessionId]);

  useEffect(() => {
    streamingRef.current = streaming;
  }, [streaming]);

  const activeProvider = useMemo(() => {
    if (providers.length === 0) {
      return null;
    }
    return (
      providers.find((item) => item.id === settings.defaultProviderId) ?? providers[0]
    );
  }, [providers, settings.defaultProviderId]);

  const resetActiveView = useCallback((sessionId: string | null) => {
    activeSessionIdRef.current = sessionId;
    setActiveSessionId(sessionId);
    setMessages([]);
    setLocalToolSteps({});
    setUsage(null);
    setStreaming(null);
  }, []);

  const refreshSessions = useCallback(async () => {
    const list = await aiListSessions(false);
    setSessions(list);
    return list;
  }, []);

  const loadSessionMessages = useCallback(async (sessionId: string) => {
    const history = await aiGetSessionMessages(sessionId);
    if (activeSessionIdRef.current === sessionId) {
      setMessages(history);
      setLocalToolSteps({});
      setUsage(null);
    }
  }, []);

  /** 初始化加载配置、服务商与会话列表（只读预览态同样展示真实内容，但不消费待打开会话标记） */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [loadedSettings, loadedProviders, loadedSessions] = await Promise.all([
          aiGetSettings(),
          aiListProviders(),
          aiListSessions(false),
        ]);
        if (cancelled) {
          return;
        }
        setSettings(loadedSettings);
        setProviders(loadedProviders);
        setSessions(loadedSessions);

        const pendingId = isReadOnlyPreview ? null : consumePendingAiSessionId();
        const latest = loadedSessions[0];
        if (pendingId) {
          activeSessionIdRef.current = pendingId;
          setActiveSessionId(pendingId);
          const history = await aiGetSessionMessages(pendingId);
          if (!cancelled) {
            setMessages(history);
          }
        } else if (
          latest &&
          !shouldStartFreshSession(
            latest,
            loadedSettings.idleNewSessionMinutes,
            Date.now(),
          )
        ) {
          activeSessionIdRef.current = latest.id;
          setActiveSessionId(latest.id);
          const history = await aiGetSessionMessages(latest.id);
          if (!cancelled) {
            setMessages(history);
          }
        } else {
          resetActiveView(null);
        }
      } catch (err) {
        if (!cancelled) {
          setNotice({ kind: "error", text: formatError(err, "加载 AI 数据失败") });
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isReadOnlyPreview, resetActiveView]);

  /** 订阅 AI 流式输出、人工确认与跨窗口打开会话事件 */
  useEffect(() => {
    if (isReadOnlyPreview) {
      return;
    }
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const register = (promise: Promise<() => void>) => {
      promise
        .then((unlisten) => {
          if (disposed) {
            unlisten();
          } else {
            unlisteners.push(unlisten);
          }
        })
        .catch(() => {
          // 事件订阅异常时不阻塞卡片渲染
        });
    };

    const handleStreamEvent = (event: AiStreamEvent) => {
      const currentSession = activeSessionIdRef.current;
      const currentStream = streamingRef.current;
      const matchesSession =
        (currentStream !== null && event.requestId === currentStream.requestId) ||
        (currentSession !== null && event.sessionId === currentSession);

      switch (event.type) {
        case "usage":
          if (matchesSession) {
            setUsage({
              usedTokens: event.usedTokens,
              contextWindow: event.contextWindow,
              ratio: event.ratio,
            });
          }
          break;
        case "compacted":
          setSessions((prev) =>
            prev.map((item) =>
              item.id === event.sessionId
                ? { ...item, summary: event.summary, updatedAt: Date.now() }
                : item,
            ),
          );
          if (event.sessionId === currentSession) {
            setNotice({ kind: "info", text: "上下文已压缩为摘要" });
          }
          break;
        case "textDelta":
          if (!matchesSession) {
            return;
          }
          setStreaming((prev) =>
            !prev || prev.requestId !== event.requestId
              ? {
                  requestId: event.requestId,
                  sessionId: event.sessionId,
                  content: event.delta,
                  toolSteps: [],
                }
              : { ...prev, content: prev.content + event.delta },
          );
          break;
        case "toolStart":
          if (matchesSession) {
            setStreaming((prev) =>
              upsertStreamingStep(prev, event.requestId, event.sessionId, {
                callId: event.callId,
                typeId: event.typeId,
                action: event.action,
              }),
            );
          }
          break;
        case "toolResult":
          if (matchesSession) {
            setStreaming((prev) =>
              upsertStreamingStep(prev, event.requestId, event.sessionId, {
                callId: event.callId,
                typeId: event.typeId,
                action: event.action,
                ok: event.ok,
                summary: event.summary,
              }),
            );
          }
          break;
        case "done": {
          const finished =
            currentStream?.requestId === event.requestId ? currentStream : null;
          setPendingConfirms((prev) =>
            prev.filter((item) => item.requestId !== event.requestId),
          );
          if (finished && matchesSession) {
            const finalMsg = makeAssistantMessage(
              event.messageId,
              event.sessionId,
              finished.content,
            );
            setMessages((prev) =>
              prev.some((m) => m.id === finalMsg.id) ? prev : [...prev, finalMsg],
            );
            if (finished.toolSteps.length > 0) {
              setLocalToolSteps((prev) => ({
                ...prev,
                [finalMsg.id]: finished.toolSteps,
              }));
            }
          }
          if (!currentStream || currentStream.requestId === event.requestId) {
            setStreaming(null);
          }
          void refreshSessions().catch(() => {});
          break;
        }
        case "error":
          setPendingConfirms((prev) =>
            prev.filter((item) => item.requestId !== event.requestId),
          );
          if (
            currentStream?.requestId === event.requestId &&
            currentStream.content.trim()
          ) {
            const partial = makeAssistantMessage(
              `partial-${event.requestId}`,
              event.sessionId,
              currentStream.content,
            );
            setMessages((prev) => [...prev, partial]);
          }
          if (!currentStream || currentStream.requestId === event.requestId) {
            setStreaming(null);
          }
          setNotice({ kind: "error", text: event.message });
          break;
      }
    };

    register(listenAiStream(handleStreamEvent));
    register(
      listenAiConfirmRequired((request) => {
        setPendingConfirms((prev) =>
          prev.some((item) => item.confirmId === request.confirmId)
            ? prev
            : [...prev, request],
        );
      }),
    );
    register(
      listenAiOpenSession(async ({ sessionId }) => {
        try {
          await refreshSessions();
          activeSessionIdRef.current = sessionId;
          setActiveSessionId(sessionId);
          setStreaming(null);
          await loadSessionMessages(sessionId);
          setNotice(null);
        } catch (err) {
          setNotice({ kind: "error", text: formatError(err, "切换会话失败") });
        }
      }),
    );

    return () => {
      disposed = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [isReadOnlyPreview, loadSessionMessages, refreshSessions]);

  /** 消息更新时滚动至底部 */
  useEffect(() => {
    const anchor = bottomAnchorRef.current;
    if (anchor && typeof anchor.scrollIntoView === "function") {
      anchor.scrollIntoView({ behavior: "auto", block: "end" });
    }
  }, [messages.length, streaming?.content, streaming?.toolSteps.length, pendingConfirms.length]);

  const runBusyAction = useCallback(
    async (task: () => Promise<void>, errorFallback: string) => {
      if (!canInteract || actionBusy) {
        return;
      }
      setActionBusy(true);
      setNotice(null);
      try {
        await task();
      } catch (err) {
        setNotice({ kind: "error", text: formatError(err, errorFallback) });
      } finally {
        setActionBusy(false);
      }
    },
    [actionBusy, canInteract],
  );

  const handleSelectSession = useCallback(
    async (sessionId: string) => {
      if (!canInteract) {
        return;
      }
      setNotice(null);
      setStreaming(null);
      if (!sessionId) {
        resetActiveView(null);
        return;
      }
      activeSessionIdRef.current = sessionId;
      setActiveSessionId(sessionId);
      try {
        await loadSessionMessages(sessionId);
      } catch (err) {
        setNotice({ kind: "error", text: formatError(err, "读取历史消息失败") });
      }
    },
    [canInteract, loadSessionMessages, resetActiveView],
  );

  const handleDeleteSession = useCallback(() => {
    if (!activeSessionId) {
      return;
    }
    void runBusyAction(async () => {
      await aiDeleteSession(activeSessionId);
      await refreshSessions();
      resetActiveView(null);
    }, "删除会话失败");
  }, [activeSessionId, refreshSessions, resetActiveView, runBusyAction]);

  const handleCompactSession = useCallback(() => {
    if (!activeSessionId) {
      return;
    }
    void runBusyAction(async () => {
      const updated = await aiCompactSession(activeSessionId);
      setSessions((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      await loadSessionMessages(activeSessionId);
      setNotice({ kind: "info", text: "已完成上下文压缩" });
    }, "压缩上下文失败");
  }, [activeSessionId, loadSessionMessages, runBusyAction]);

  const handleHandoffNewSession = useCallback(() => {
    if (!activeSessionId) {
      return;
    }
    void runBusyAction(async () => {
      const next = await aiHandoffNewSession(activeSessionId);
      await refreshSessions();
      resetActiveView(next.id);
      setNotice({ kind: "info", text: "已携带摘要开启新会话" });
    }, "带摘要新开失败");
  }, [activeSessionId, refreshSessions, resetActiveView, runBusyAction]);

  const handleSend = useCallback(
    async (overrideText?: string) => {
      if (!canInteract || streamingRef.current || providers.length === 0) {
        return;
      }
      const imagesToSend = overrideText === undefined ? pendingImages : [];
      const rawText = (overrideText ?? inputText).trim();
      if (!rawText && imagesToSend.length === 0) {
        return;
      }
      const text = rawText || "请分析这张图片";
      setNotice(null);
      if (overrideText === undefined) {
        setInputText("");
        setPendingImages([]);
      }

      try {
        let sessionId = activeSessionIdRef.current;
        if (!sessionId) {
          const cleaned = text.replace(/\s+/g, " ");
          const title = cleaned.length > 20 ? `${cleaned.slice(0, 20)}…` : cleaned;
          const created = await aiCreateSession(title || "新对话");
          sessionId = created.id;
          activeSessionIdRef.current = created.id;
          setActiveSessionId(created.id);
          setSessions((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
        }

        const now = Date.now();
        const attachmentsJson =
          imagesToSend.length > 0 ? JSON.stringify(imagesToSend) : null;
        setMessages((prev) => [
          ...prev,
          {
            id: `local-user-${now}`,
            sessionId,
            seq: now,
            role: "user",
            content: text,
            toolCallsJson: null,
            attachmentsJson,
            toolCallId: null,
            tokenEst: Math.ceil(text.length / 2) + imagesToSend.length * 1000,
            createdAt: now,
          },
        ]);

        const requestId = createRequestId();
        setStreaming({ requestId, sessionId, content: "", toolSteps: [] });
        await aiChatStream({
          requestId,
          sessionId,
          userText: text,
          providerId: settings.defaultProviderId ?? undefined,
          images: imagesToSend,
        });
      } catch (err) {
        setStreaming(null);
        setNotice({ kind: "error", text: formatError(err, "发送消息失败") });
      }
    },
    [canInteract, inputText, pendingImages, providers.length, settings.defaultProviderId],
  );

  const appendImageFiles = useCallback(async (files: File[]) => {
    const allowed = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
    const maxBytes = 4_500_000;
    const next: AiImageAttachment[] = [];
    for (const file of files) {
      const mime = file.type.toLowerCase();
      if (!allowed.has(mime)) {
        setNotice({ kind: "error", text: "仅支持 PNG / JPEG / WebP / GIF 图片" });
        continue;
      }
      if (file.size > maxBytes) {
        setNotice({ kind: "error", text: `图片「${file.name || "未命名"}」超过 4.5MB 上限` });
        continue;
      }
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = typeof reader.result === "string" ? reader.result : "";
          const comma = result.indexOf(",");
          resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(file);
      });
      if (dataBase64) {
        next.push({ mimeType: mime, dataBase64, name: file.name || null });
      }
    }
    if (next.length > 0) {
      setPendingImages((prev) => {
        const merged = [...prev, ...next];
        if (merged.length > 4) {
          setNotice({ kind: "info", text: "单条消息最多附加 4 张图片" });
        }
        return merged.slice(0, 4);
      });
    }
  }, []);

  const handleStopStream = useCallback(async () => {
    const current = streamingRef.current;
    if (!canInteract || !current) {
      return;
    }
    try {
      await aiCancelStream(current.requestId);
    } catch {
      // 取消异常时不阻塞界面状态
    }
  }, [canInteract]);

  const handleResolveConfirm = useCallback(
    async (confirmId: string, approved: boolean) => {
      if (!canInteract) {
        return;
      }
      setResolvingConfirmId(confirmId);
      try {
        await aiResolveConfirm(confirmId, approved);
        setPendingConfirms((prev) => prev.filter((item) => item.confirmId !== confirmId));
      } catch (err) {
        setNotice({ kind: "error", text: formatError(err, "提交确认结果失败") });
      } finally {
        setResolvingConfirmId(null);
      }
    },
    [canInteract],
  );

  const handleKeyDown = useCallback(
    (evt: KeyboardEvent<HTMLTextAreaElement>) => {
      if (mentionMatch && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(evt.key)) {
        return;
      }
      // 光标紧跟已选中的完整 @typeId（可带尾空格）时，按 Backspace 整块删除
      if (evt.key === "Backspace") {
        const target = evt.currentTarget;
        const start = target.selectionStart;
        const end = target.selectionEnd;
        if (start !== null && end !== null && start === end && start > 0) {
          const before = inputText.slice(0, start);
          const match = /(^|\s)(@([a-zA-Z0-9_-]+)\s?)$/.exec(before);
          if (match) {
            const typeId = match[3].toLowerCase();
            const isKnownMention = mentionOptions.some(
              (opt) => opt.typeId.toLowerCase() === typeId,
            );
            if (isKnownMention) {
              evt.preventDefault();
              const removeLen = match[2].length;
              const nextCursor = start - removeLen;
              const nextText =
                inputText.slice(0, nextCursor) + inputText.slice(end);
              setInputText(nextText);
              setMentionDismissedAt(null);
              requestAnimationFrame(() => {
                target.setSelectionRange(nextCursor, nextCursor);
              });
              return;
            }
          }
        }
      }
      if (evt.key === "Enter" && !evt.shiftKey && !evt.nativeEvent.isComposing) {
        evt.preventDefault();
        void handleSend();
      }
    },
    [handleSend, inputText, mentionMatch, mentionOptions],
  );

  const handleSelectMention = useCallback(
    (typeId: string) => {
      if (!mentionMatch) {
        return;
      }
      setInputText(
        `${inputText.slice(0, mentionMatch.start)}@${typeId} `,
      );
      setMentionDismissedAt(null);
    },
    [inputText, mentionMatch],
  );

  const displayEntries = useMemo(
    () => buildDisplayEntries(messages, localToolSteps),
    [messages, localToolSteps],
  );
  const effectiveUsage = useMemo(
    () => usage ?? estimateContextUsage(messages, activeProvider?.contextWindow ?? 0),
    [usage, messages, activeProvider?.contextWindow],
  );
  const usagePct = effectiveUsage
    ? Math.max(0, Math.min(100, Math.round(effectiveUsage.ratio * 100)))
    : 0;
  const shouldRecommendCompact =
    settings.autoCompactThresholdPct > 0 && usagePct >= settings.autoCompactThresholdPct;

  const visibleConfirms = useMemo(
    () =>
      pendingConfirms.filter(
        (item) =>
          (streaming !== null && item.requestId === streaming.requestId) ||
          (activeSessionId !== null && item.sessionId === activeSessionId),
      ),
    [pendingConfirms, activeSessionId, streaming],
  );

  const isStreaming = Boolean(streaming);
  const controlsDisabled = isReadOnlyPreview || actionBusy;
  const hasProviders = providers.length > 0;
  const showPresets = hasProviders && displayEntries.length === 0 && !isStreaming;

  const cardBody = (
    <div className="flex h-full min-h-0 flex-col gap-2 text-[var(--td-text-primary)]">
      {/* 顶部极简栏 */}
      <div className="td-border-subtle flex shrink-0 flex-wrap items-center gap-1.5 border-b pb-2">
        <select
          aria-label="切换会话"
          value={activeSessionId ?? ""}
          disabled={controlsDisabled || isStreaming}
          onChange={(evt) => void handleSelectSession(evt.target.value)}
          className="td-input-surface td-border-soft min-w-0 flex-1 cursor-pointer truncate rounded-lg border px-2 py-1 text-[12px] text-[var(--td-text-primary)] outline-none disabled:cursor-not-allowed disabled:opacity-50"
        >
          <option value="">新会话</option>
          {sessions.map((session) => (
            <option key={session.id} value={session.id}>
              {session.title}
            </option>
          ))}
        </select>

        <button
          type="button"
          title="删除当前会话"
          aria-label="删除当前会话"
          disabled={controlsDisabled || !activeSessionId || isStreaming}
          onClick={handleDeleteSession}
          className="td-surface-item td-border-subtle hover:td-surface-hover inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border text-[var(--td-text-muted)] transition-colors hover:text-[var(--td-danger)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>

        <span
          data-testid="ai-context-usage"
          title={
            effectiveUsage
              ? `上下文 ${effectiveUsage.usedTokens} / ${effectiveUsage.contextWindow} tokens`
              : "上下文占用估算"
          }
          className={
            shouldRecommendCompact
              ? "inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--td-danger)] px-2 py-0.5 text-[11px] font-medium text-[var(--td-danger)]"
              : "td-surface-item td-border-subtle inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] text-[var(--td-text-muted)]"
          }
          style={
            shouldRecommendCompact
              ? { backgroundColor: "rgb(var(--td-danger-rgb) / 0.12)" }
              : undefined
          }
        >
          <span>{usagePct}%</span>
          {shouldRecommendCompact && <span>建议压缩</span>}
        </span>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={controlsDisabled || isStreaming}
            onClick={() => canInteract && (setNotice(null), resetActiveView(null))}
            className={TOOLBAR_BTN_CLS}
          >
            <Plus className="h-3 w-3" />
            <span>新会话</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || !activeSessionId || isStreaming}
            onClick={handleHandoffNewSession}
            className={TOOLBAR_BTN_CLS}
          >
            <GitBranchPlus className="h-3 w-3" />
            <span>带摘要新开</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || !activeSessionId || isStreaming}
            onClick={handleCompactSession}
            className={TOOLBAR_BTN_CLS}
          >
            <Minimize2 className="h-3 w-3" />
            <span>压缩</span>
          </button>
          <button
            type="button"
            data-testid="ai-toggle-expand-btn"
            title={isExpanded ? "退出全屏（Esc）" : "全屏展开"}
            aria-label={isExpanded ? "退出全屏" : "全屏展开"}
            disabled={isReadOnlyPreview}
            onClick={() => canInteract && setIsExpanded((prev) => !prev)}
            className="td-surface-item td-border-subtle hover:td-surface-hover inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border text-[var(--td-text-muted)] transition-colors hover:text-[var(--td-text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isExpanded ? (
              <Shrink className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* 主消息流与空态 */}
      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        {loading ? (
          <div className="flex h-full items-center justify-center py-6 text-[12px] text-[var(--td-text-muted)]">
            正在加载 AI 会话…
          </div>
        ) : !hasProviders ? (
          <div className="td-surface-item td-border-soft mx-auto my-6 flex max-w-sm flex-col items-center gap-3 rounded-2xl border p-5 text-center">
            <div className="td-surface td-border-subtle flex h-10 w-10 items-center justify-center rounded-full border text-[var(--td-accent)]">
              <Sparkles className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <p className="text-[13px] font-semibold">尚未配置 AI 模型</p>
              <p className="text-[12px] leading-relaxed text-[var(--td-text-muted)]">
                添加一个云端或本地模型服务商后，即可开始对话并联动桌面卡片。
              </p>
            </div>
            <button
              type="button"
              disabled={isReadOnlyPreview || !onOpenSettings}
              onClick={onOpenSettings}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--td-accent)] px-3.5 py-1.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Settings className="h-3.5 w-3.5" />
              <span>前往 AI 设置</span>
            </button>
          </div>
        ) : showPresets ? (
          <div className="flex h-full flex-col justify-center gap-3 py-4">
            <div className="text-center">
              <p className="text-[13px] font-medium">想让我帮你处理什么？</p>
              <p className="mt-0.5 text-[11px] text-[var(--td-text-muted)]">
                点击快捷指令，或在下方输入你的需求
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {QUICK_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() => void handleSend(preset)}
                  className="td-surface-item td-border-soft hover:td-surface-hover cursor-pointer rounded-full border px-3 py-1.5 text-[12px] text-[var(--td-text-primary)] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {preset}
                </button>
              ))}
              {BUILTIN_SMART_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={controlsDisabled}
                  title={preset.prompt}
                  onClick={() => void handleSend(preset.prompt)}
                  className="td-surface-item td-border-soft hover:td-surface-hover cursor-pointer rounded-full border px-3 py-1.5 text-[12px] text-[var(--td-accent)] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {preset.title}
                </button>
              ))}
              {customPresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={controlsDisabled}
                  title={preset.prompt}
                  onClick={() => void handleSend(preset.prompt)}
                  className="td-surface-item td-border-soft hover:td-surface-hover cursor-pointer rounded-full border px-3 py-1.5 text-[12px] text-[var(--td-text-primary)] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {preset.title}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3 py-1">
            {displayEntries.map(({ message, toolSteps }) => (
              <AiMessageItem key={message.id} message={message} toolSteps={toolSteps} />
            ))}
            {streaming && (
              <AiMessageItem
                message={{
                  ...makeAssistantMessage(
                    `streaming-${streaming.requestId}`,
                    streaming.sessionId,
                    streaming.content,
                  ),
                  seq: Number.MAX_SAFE_INTEGER,
                }}
                streaming
                toolSteps={streaming.toolSteps}
              />
            )}
            <div ref={bottomAnchorRef} />
          </div>
        )}
      </div>

      {/* 内嵌人工确认条 */}
      {visibleConfirms.length > 0 && (
        <div className="flex shrink-0 flex-col gap-2">
          {visibleConfirms.map((req) => (
            <AiConfirmBar
              key={req.confirmId}
              request={req}
              busy={resolvingConfirmId === req.confirmId}
              disabled={isReadOnlyPreview}
              onResolve={(id, approved) => void handleResolveConfirm(id, approved)}
            />
          ))}
        </div>
      )}

      {/* 状态/错误提示条 */}
      {notice && (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={
            notice.kind === "error"
              ? "flex shrink-0 items-center justify-between gap-2 rounded-lg border border-[var(--td-danger)] px-2.5 py-1.5 text-[11px] text-[var(--td-danger)]"
              : "td-surface-item td-border-subtle flex shrink-0 items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] text-[var(--td-text-muted)]"
          }
          style={
            notice.kind === "error"
              ? { backgroundColor: "rgb(var(--td-danger-rgb) / 0.1)" }
              : undefined
          }
        >
          <span className="truncate">{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 cursor-pointer underline underline-offset-2 hover:opacity-80"
          >
            关闭
          </button>
        </div>
      )}

      {/* 底部输入区 */}
      <div
        className="relative shrink-0 space-y-1.5"
        onDragOver={(evt) => {
          if (evt.dataTransfer?.types?.includes("Files")) {
            evt.preventDefault();
          }
        }}
        onDrop={(evt) => {
          const files = Array.from(evt.dataTransfer?.files ?? []).filter((f) =>
            f.type.startsWith("image/"),
          );
          if (files.length > 0) {
            evt.preventDefault();
            if (canInteract) {
              void appendImageFiles(files);
            }
          }
        }}
      >
        {mentionMatch && !isReadOnlyPreview && (
          <AiMentionPicker
            options={mentionOptions}
            query={mentionMatch.query}
            onSelect={handleSelectMention}
            onClose={() => setMentionDismissedAt(mentionMatch.start)}
          />
        )}
        {clipboardPickerOpen && !isReadOnlyPreview && (
          <AiClipboardImagePicker
            providerId={settings.defaultProviderId}
            onAttach={(attachment, suggestedPrompt) => {
              setPendingImages((prev) =>
                prev.length >= 4 ? prev : [...prev, attachment],
              );
              if (suggestedPrompt) {
                setInputText((prev) => (prev.trim() ? prev : suggestedPrompt));
              }
            }}
            onClose={() => setClipboardPickerOpen(false)}
          />
        )}
        {(voice.interimText || voice.error) && (
          <div className="flex items-center justify-between gap-2 px-1 text-[11px]">
            <span
              className={
                voice.error
                  ? "text-[var(--td-danger)]"
                  : "truncate text-[var(--td-text-muted)]"
              }
            >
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
        {pendingImages.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-1" data-testid="ai-pending-images">
            {pendingImages.map((img, idx) => (
              <div key={`pending-${idx}`} className="relative">
                <img
                  src={`data:${img.mimeType};base64,${img.dataBase64}`}
                  alt={img.name || `待发送图片 ${idx + 1}`}
                  className="h-12 w-12 rounded-lg border td-border-soft object-cover"
                />
                <button
                  type="button"
                  aria-label={`移除图片 ${idx + 1}`}
                  onClick={() =>
                    setPendingImages((prev) => prev.filter((_, i) => i !== idx))
                  }
                  className="absolute -right-1 -top-1 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-full bg-[var(--td-danger)] text-white"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </div>
            ))}
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          data-testid="ai-image-file-input"
          onChange={(evt) => {
            const files = Array.from(evt.target.files ?? []);
            evt.target.value = "";
            if (files.length > 0 && canInteract) {
              void appendImageFiles(files);
            }
          }}
        />
        <div className="td-input-surface td-border-soft flex items-end gap-2 rounded-xl border px-2.5 py-1.5">
        <button
          type="button"
          title="添加图片（也支持粘贴截图或拖入）"
          aria-label="添加图片"
          data-testid="ai-add-image-btn"
          disabled={isReadOnlyPreview || (!hasProviders && !loading) || pendingImages.length >= 4}
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--td-text-muted)] transition-colors hover:text-[var(--td-text-primary)] td-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ImagePlus className="h-4 w-4" />
        </button>
        <button
          type="button"
          title="从剪贴板图片（tdclip）选择并识图"
          aria-label="从剪贴板图片选择"
          data-testid="ai-clip-image-btn"
          disabled={isReadOnlyPreview || (!hasProviders && !loading) || pendingImages.length >= 4}
          onClick={() => setClipboardPickerOpen((prev) => !prev)}
          className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--td-text-muted)] transition-colors hover:text-[var(--td-text-primary)] td-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Clipboard className="h-4 w-4" />
        </button>
        <AiVoiceButton
          supported={voice.supported}
          listening={voice.listening}
          disabled={isReadOnlyPreview || (!hasProviders && !loading)}
          onToggle={voice.toggle}
        />
        <textarea
          rows={1}
          value={inputText}
          disabled={isReadOnlyPreview || (!hasProviders && !loading)}
          onChange={(evt) => {
            setInputText(evt.target.value);
            if (mentionDismissedAt !== null && evt.target.value.length <= mentionDismissedAt) {
              setMentionDismissedAt(null);
            }
          }}
          onPaste={(evt) => {
            const items = Array.from(evt.clipboardData?.items ?? []);
            const files = items
              .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
              .map((item) => item.getAsFile())
              .filter((file): file is File => Boolean(file));
            if (files.length > 0 && canInteract) {
              evt.preventDefault();
              void appendImageFiles(files);
            }
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            hasProviders
              ? "输入消息（支持 @引用卡片 / 粘贴或拖入图片）"
              : "请先配置 AI 模型服务商"
          }
          className="max-h-24 min-h-[28px] flex-1 resize-none bg-transparent py-1 text-[13px] leading-relaxed text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none disabled:cursor-not-allowed disabled:opacity-50"
        />
        {isStreaming ? (
          <button
            type="button"
            disabled={isReadOnlyPreview}
            onClick={() => void handleStopStream()}
            aria-label="停止生成"
            className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[var(--td-danger)] px-2.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Square className="h-3 w-3 fill-current" />
            <span>停止生成</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={
              isReadOnlyPreview ||
              !hasProviders ||
              (!inputText.trim() && pendingImages.length === 0) ||
              actionBusy
            }
            onClick={() => void handleSend()}
            aria-label="发送"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[var(--td-accent)] text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        )}
        </div>
      </div>
    </div>
  );

  if (isExpanded) {
    return (
      <>
        <div
          data-testid="ai-expanded-placeholder"
          className="h-full"
        />
        <ModalPortal>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="AI 助手（全屏）"
            data-hit-region="modal"
            data-testid="ai-expanded-modal"
            onClick={() => setIsExpanded(false)}
            className="fixed inset-0 z-[9998] flex items-center justify-center td-backdrop p-6"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex h-[min(860px,90vh)] w-[min(1080px,92vw)] flex-col overflow-hidden rounded-2xl border td-border-soft td-modal-surface p-4 shadow-2xl"
            >
              {cardBody}
            </div>
          </div>
        </ModalPortal>
      </>
    );
  }

  return cardBody;
}
