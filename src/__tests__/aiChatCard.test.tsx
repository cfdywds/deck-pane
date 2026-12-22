// AI 对话卡片单测：空态引导、流式 Markdown 安全渲染、人工确认栏与上下文水位压缩
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiChatCard } from "../components/AiChatCard";
import type {
  AiConfirmRequest,
  AiMessage,
  AiOpenSessionPayload,
  AiProviderSummary,
  AiSession,
  AiSettings,
  AiStreamEvent,
} from "../shared/aiIpc";

/* 记录事件监听器，方便在用例中模拟后端推送 */
const eventHandlers = vi.hoisted(() => ({
  stream: null as ((event: AiStreamEvent) => void) | null,
  confirm: null as ((req: AiConfirmRequest) => void) | null,
  openSession: null as ((payload: AiOpenSessionPayload) => void) | null,
}));

const aiIpcMocks = vi.hoisted(() => ({
  aiGetSettings: vi.fn<() => Promise<AiSettings>>(),
  aiListProviders: vi.fn<() => Promise<AiProviderSummary[]>>(),
  aiListSessions: vi.fn<(includeEphemeral?: boolean) => Promise<AiSession[]>>(),
  aiGetSessionMessages: vi.fn<(sessionId: string) => Promise<AiMessage[]>>(),
  aiCreateSession: vi.fn<(title?: string) => Promise<AiSession>>(),
  aiDeleteSession: vi.fn<(sessionId: string) => Promise<void>>(),
  aiCompactSession: vi.fn<(sessionId: string) => Promise<AiSession>>(),
  aiHandoffNewSession: vi.fn<(sessionId: string) => Promise<AiSession>>(),
  aiChatStream: vi.fn(),
  aiCancelStream: vi.fn<(requestId: string) => Promise<boolean>>(),
  aiResolveConfirm: vi.fn<
    (confirmId: string, approved: boolean) => Promise<boolean>
  >(),
  listenAiStream: vi.fn(async (handler: (event: AiStreamEvent) => void) => {
    eventHandlers.stream = handler;
    return () => {
      if (eventHandlers.stream === handler) {
        eventHandlers.stream = null;
      }
    };
  }),
  listenAiConfirmRequired: vi.fn(
    async (handler: (req: AiConfirmRequest) => void) => {
      eventHandlers.confirm = handler;
      return () => {
        if (eventHandlers.confirm === handler) {
          eventHandlers.confirm = null;
        }
      };
    },
  ),
  listenAiOpenSession: vi.fn(
    async (handler: (payload: AiOpenSessionPayload) => void) => {
      eventHandlers.openSession = handler;
      return () => {
        if (eventHandlers.openSession === handler) {
          eventHandlers.openSession = null;
        }
      };
    },
  ),
}));

const previewState = vi.hoisted(() => ({
  embedded: false,
  interactive: false,
  isReadOnlyPreview: false,
  canInteract: true,
  canFreePosition: true,
}));

vi.mock("../shared/aiIpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/aiIpc")>();
  return { ...actual, ...aiIpcMocks };
});

vi.mock("../shared/cardPreview", () => ({
  useCardPreview: () => previewState,
}));

/** 构造默认设置夹具 */
function makeSettings(overrides: Partial<AiSettings> = {}): AiSettings {
  return {
    defaultProviderId: "prov-1",
    summaryProviderId: null,
    confirmWrite: true,
    autoCompactThresholdPct: 75,
    idleNewSessionMinutes: 120,
    sensitiveAccessPolicies: {},
    ...overrides,
  };
}

/** 构造模型服务商摘要夹具 */
function makeProvider(
  overrides: Partial<AiProviderSummary> = {},
): AiProviderSummary {
  const now = Date.now();
  return {
    id: "prov-1",
    name: "测试模型",
    kind: "openai-compatible",
    baseUrl: "https://example.invalid/v1",
    model: "test-chat",
    contextWindow: 10000,
    proxyUrl: null,
    hasKey: true,
    modelsCache: [],
    modelsFetchedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/** 构造会话夹具 */
function makeSession(overrides: Partial<AiSession> = {}): AiSession {
  const now = Date.now();
  return {
    id: "sess-1",
    title: "今日规划",
    summary: null,
    summaryUptoSeq: 0,
    ephemeral: false,
    createdAt: now - 5 * 60 * 1000,
    updatedAt: now - 60 * 1000,
    ...overrides,
  };
}

describe("AiChatCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventHandlers.stream = null;
    eventHandlers.confirm = null;
    eventHandlers.openSession = null;

    previewState.embedded = false;
    previewState.interactive = false;
    previewState.isReadOnlyPreview = false;
    previewState.canInteract = true;
    previewState.canFreePosition = true;

    aiIpcMocks.aiGetSettings.mockResolvedValue(makeSettings());
    aiIpcMocks.aiListProviders.mockResolvedValue([makeProvider()]);
    aiIpcMocks.aiListSessions.mockResolvedValue([makeSession()]);
    aiIpcMocks.aiGetSessionMessages.mockResolvedValue([]);
    aiIpcMocks.aiCompactSession.mockImplementation(async (sessionId) =>
      makeSession({ id: sessionId, summary: "已压缩摘要" }),
    );
    aiIpcMocks.aiResolveConfirm.mockResolvedValue(true);
  });

  afterEach(() => {
    cleanup();
  });

  it("无 Provider 时渲染引导态而非报错", async () => {
    const onOpenSettings = vi.fn();
    aiIpcMocks.aiListProviders.mockResolvedValue([]);
    aiIpcMocks.aiListSessions.mockResolvedValue([]);

    render(<AiChatCard onOpenSettings={onOpenSettings} />);

    expect(await screen.findByText("尚未配置 AI 模型")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    const button = screen.getByRole("button", { name: "前往 AI 设置" });
    fireEvent.click(button);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("流式消息渲染 GFM 表格与代码块，且不渲染可执行 script 标签", async () => {
    const { container } = render(<AiChatCard />);

    await waitFor(() => {
      expect(eventHandlers.stream).not.toBeNull();
    });

    const markdownChunk = [
      "| 任务 | 状态 |",
      "| --- | --- |",
      "| 写周报 | 进行中 |",
      "",
      "```ts",
      "const ok = true;",
      "```",
      "",
      "<script>window.__xss = true;</script>",
    ].join("\n");

    act(() => {
      eventHandlers.stream?.({
        type: "textDelta",
        requestId: "req-1",
        sessionId: "sess-1",
        delta: markdownChunk,
      });
    });

    // 验证表格、代码块与流式光标均正常渲染
    expect(await screen.findByRole("table")).toBeInTheDocument();
    expect(screen.getByText("写周报")).toBeInTheDocument();
    expect(screen.getByText("const ok = true;")).toBeInTheDocument();
    expect(screen.getByTestId("ai-streaming-cursor")).toBeInTheDocument();

    // 验证不存在任何可执行的 script 标签
    expect(container.querySelector("script")).toBeNull();

    // 完成流式输出后光标消失且内容保留
    await act(async () => {
      eventHandlers.stream?.({
        type: "done",
        requestId: "req-1",
        sessionId: "sess-1",
        messageId: "msg-assistant-1",
      });
    });

    expect(screen.queryByTestId("ai-streaming-cursor")).not.toBeInTheDocument();
    expect(screen.getByText("写周报")).toBeInTheDocument();
  });

  it("触发 ai:confirm-required 显示 AiConfirmBar，点击允许执行调用 aiResolveConfirm", async () => {
    render(<AiChatCard />);

    await waitFor(() => {
      expect(eventHandlers.confirm).not.toBeNull();
    });

    act(() => {
      eventHandlers.confirm?.({
        confirmId: "cfm-42",
        requestId: "req-2",
        sessionId: "sess-1",
        typeId: "todo",
        action: "delete",
        risk: "destructive",
        reason: "即将永久删除已完成待办项",
        paramsPreview: '{"ids":["t-1","t-2"]}',
        providerName: "云端测试模型",
        isLocalModel: false,
      });
    });

    expect(await screen.findByTestId("ai-confirm-bar")).toBeInTheDocument();
    expect(screen.getByText("操作确认")).toBeInTheDocument();
    expect(screen.getByText("todo · delete")).toBeInTheDocument();
    expect(screen.getByText("高危操作")).toBeInTheDocument();
    expect(screen.getByText("云端测试模型")).toBeInTheDocument();
    expect(screen.getByText("云端")).toBeInTheDocument();
    expect(screen.getByText("即将永久删除已完成待办项")).toBeInTheDocument();
    expect(screen.getByText('{"ids":["t-1","t-2"]}')).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "允许执行" }));

    await waitFor(() => {
      expect(aiIpcMocks.aiResolveConfirm).toHaveBeenCalledWith("cfm-42", true);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("ai-confirm-bar")).not.toBeInTheDocument();
    });
  });

  it("水位达到或超过 75% 时显示压缩提示，点击压缩调用 aiCompactSession", async () => {
    render(<AiChatCard />);

    await waitFor(() => {
      expect(eventHandlers.stream).not.toBeNull();
    });

    act(() => {
      eventHandlers.stream?.({
        type: "usage",
        requestId: "req-3",
        sessionId: "sess-1",
        usedTokens: 7800,
        contextWindow: 10000,
        ratio: 0.78,
      });
    });

    const usagePill = await screen.findByTestId("ai-context-usage");
    expect(usagePill).toHaveTextContent("78%");
    expect(usagePill).toHaveTextContent("建议压缩");

    fireEvent.click(screen.getByRole("button", { name: "压缩" }));

    await waitFor(() => {
      expect(aiIpcMocks.aiCompactSession).toHaveBeenCalledWith("sess-1");
    });
  });
});
