// AiSettingsPanel 单元测试：Key 不回显、模型搜索与自定义输入、vault 锁定行与敏感授权保存
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiSettingsPanel } from "../components/AiSettingsPanel";
import type { AiProviderSummary, AiSettings } from "../shared/aiIpc";

const {
  mockAiGetSettings,
  mockAiSaveSettings,
  mockAiListProviders,
  mockAiUpsertProvider,
  mockAiDeleteProvider,
  mockAiTestProvider,
  mockAiFetchProviderModels,
  mockAiClearEphemeralSessions,
  mockAiClearAllSessions,
  mockAiListSessions,
  mockAiDeleteSession,
  mockBusListCapabilities,
} = vi.hoisted(() => ({
  mockAiGetSettings: vi.fn(),
  mockAiSaveSettings: vi.fn(),
  mockAiListProviders: vi.fn(),
  mockAiUpsertProvider: vi.fn(),
  mockAiDeleteProvider: vi.fn(),
  mockAiTestProvider: vi.fn(),
  mockAiFetchProviderModels: vi.fn(),
  mockAiClearEphemeralSessions: vi.fn(),
  mockAiClearAllSessions: vi.fn(),
  mockAiListSessions: vi.fn(),
  mockAiDeleteSession: vi.fn(),
  mockBusListCapabilities: vi.fn(),
}));

vi.mock("../shared/aiIpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/aiIpc")>();
  return {
    ...actual,
    aiGetSettings: mockAiGetSettings,
    aiSaveSettings: mockAiSaveSettings,
    aiListProviders: mockAiListProviders,
    aiUpsertProvider: mockAiUpsertProvider,
    aiDeleteProvider: mockAiDeleteProvider,
    aiTestProvider: mockAiTestProvider,
    aiFetchProviderModels: mockAiFetchProviderModels,
    aiClearEphemeralSessions: mockAiClearEphemeralSessions,
    aiClearAllSessions: mockAiClearAllSessions,
    aiListSessions: mockAiListSessions,
    aiDeleteSession: mockAiDeleteSession,
  };
});

vi.mock("../shared/ipc", () => ({
  busListCapabilities: mockBusListCapabilities,
}));

function makeSettings(overrides: Partial<AiSettings> = {}): AiSettings {
  return {
    defaultProviderId: "prov-1",
    summaryProviderId: null,
    confirmWrite: false,
    autoCompactThresholdPct: 75,
    idleNewSessionMinutes: 120,
    sensitiveAccessPolicies: {},
    ...overrides,
  };
}

function makeProvider(
  overrides: Partial<AiProviderSummary> = {},
): AiProviderSummary {
  return {
    id: "prov-1",
    name: "云端主模型",
    kind: "openai-compatible",
    baseUrl: "https://example.invalid/v1",
    model: "gpt-4o-mini",
    contextWindow: 128000,
    proxyUrl: null,
    hasKey: true,
    modelsCache: [],
    modelsFetchedAt: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("AiSettingsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAiGetSettings.mockResolvedValue(makeSettings());
    mockAiSaveSettings.mockImplementation(async (next: AiSettings) => next);
    mockAiListProviders.mockResolvedValue([makeProvider()]);
    mockAiFetchProviderModels.mockResolvedValue([]);
    mockAiTestProvider.mockResolvedValue({
      ok: true,
      latencyMs: 88,
      models: [],
      message: "连接成功",
    });
    mockAiClearEphemeralSessions.mockResolvedValue(2);
    mockAiClearAllSessions.mockResolvedValue(5);
    mockAiDeleteSession.mockResolvedValue(undefined);
    mockAiListSessions.mockResolvedValue([
      {
        id: "s-1",
        title: "整理今日待办",
        summary: "已完成",
        summaryUptoSeq: 6,
        ephemeral: false,
        createdAt: 1700000000000,
        updatedAt: 1700000001000,
      },
      {
        id: "s-2",
        title: "临时查系统状态",
        summary: null,
        summaryUptoSeq: 0,
        ephemeral: true,
        createdAt: 1700000002000,
        updatedAt: 1700000003000,
      },
    ]);
    mockBusListCapabilities.mockResolvedValue([
      {
        typeId: "vault",
        title: "密钥保险箱",
        origin: "core",
        summary: "",
        version: "1",
        multiInstance: false,
        privacy: true,
        privacyLocked: true,
        disabledByPolicy: true,
        commandCount: 0,
        queryCount: 0,
        emitCount: 0,
        onlineInstances: [],
      },
      {
        typeId: "mail",
        title: "邮箱聚合",
        origin: "builtin",
        summary: "",
        version: "1",
        multiInstance: false,
        privacy: true,
        privacyLocked: false,
        disabledByPolicy: false,
        commandCount: 4,
        queryCount: 4,
        emitCount: 2,
        onlineInstances: [],
      },
      {
        typeId: "clipboard-history",
        title: "剪贴板历史",
        origin: "plugin",
        summary: "",
        version: "2",
        multiInstance: false,
        privacy: false,
        privacyLocked: false,
        disabledByPolicy: false,
        commandCount: 4,
        queryCount: 2,
        emitCount: 1,
        onlineInstances: [],
      },
      {
        typeId: "custom-secret",
        title: "私人账本",
        origin: "plugin",
        summary: "",
        version: "1",
        multiInstance: false,
        privacy: true,
        privacyLocked: false,
        disabledByPolicy: false,
        commandCount: 1,
        queryCount: 1,
        emitCount: 0,
        onlineInstances: [],
      },
    ]);
  });

  afterEach(() => {
    cleanup();
  });

  it("已保存 Key 的 Provider 不在 DOM 或输入框中回显明文", async () => {
    const sentinelPlaintext = "sk-test-never-echo-9f8e7d";
    const providerWithLeakAttempt = {
      ...makeProvider(),
      apiKey: sentinelPlaintext,
    } as AiProviderSummary;
    mockAiListProviders.mockResolvedValue([providerWithLeakAttempt]);

    const { container } = render(<AiSettingsPanel />);
    await screen.findByTestId("ai-provider-row-prov-1");

    expect(container.textContent).not.toContain(sentinelPlaintext);

    fireEvent.click(screen.getByTestId("ai-provider-edit-prov-1"));
    const keyInput = screen.getByTestId(
      "ai-provider-apikey-input",
    ) as HTMLInputElement;
    expect(keyInput.value).toBe("");
    expect(screen.getByTestId("ai-provider-key-saved-badge")).toHaveTextContent(
      "已加密保存（DPAPI）",
    );
    expect(container.innerHTML).not.toContain(sentinelPlaintext);
  });

  it("拉取模型后可搜索筛选，默认折叠非对话模型，并支持手动输入自定义模型 ID", async () => {
    mockAiFetchProviderModels.mockResolvedValue([
      {
        id: "gpt-4o-mini",
        label: "GPT-4o Mini",
        contextWindow: 128000,
        isChat: true,
      },
      {
        id: "deepseek-chat",
        label: "DeepSeek Chat",
        contextWindow: 64000,
        isChat: true,
      },
      {
        id: "text-embedding-3-small",
        label: "Embedding 3 Small",
        contextWindow: 8192,
        isChat: false,
      },
    ]);

    render(<AiSettingsPanel />);
    await screen.findByTestId("ai-provider-row-prov-1");

    fireEvent.click(screen.getByTestId("ai-provider-edit-prov-1"));
    fireEvent.blur(screen.getByTestId("ai-provider-baseurl-input"));

    await waitFor(() => {
      expect(mockAiFetchProviderModels).toHaveBeenCalledTimes(1);
    });
    const list = await screen.findByTestId("ai-model-list");
    expect(list).toHaveTextContent("DeepSeek Chat");
    expect(list).not.toHaveTextContent("Embedding 3 Small");

    fireEvent.change(screen.getByTestId("ai-model-search-input"), {
      target: { value: "deepseek" },
    });
    expect(list).toHaveTextContent("DeepSeek Chat");
    expect(list).not.toHaveTextContent("GPT-4o Mini");

    fireEvent.click(within(list).getByText("DeepSeek Chat"));
    expect(
      (screen.getByTestId("ai-provider-model-input") as HTMLInputElement).value,
    ).toBe("deepseek-chat");
    expect(
      (screen.getByTestId("ai-provider-context-input") as HTMLInputElement)
        .value,
    ).toBe("64000");

    // 切换展开非对话模型
    fireEvent.change(screen.getByTestId("ai-model-search-input"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTestId("ai-toggle-nonchat-btn"));
    expect(list).toHaveTextContent("Embedding 3 Small");

    // 允许直接手动输入任意自定义模型 ID
    fireEvent.change(screen.getByTestId("ai-provider-model-input"), {
      target: { value: "my-proxy/custom-model-v9" },
    });
    expect(
      (screen.getByTestId("ai-provider-model-input") as HTMLInputElement).value,
    ).toBe("my-proxy/custom-model-v9");
  });

  it("动态展示敏感卡片授权列表且不展示 vault 或未注册的硬编码卡片", async () => {
    render(<AiSettingsPanel />);
    await screen.findByTestId("ai-policy-row-mail");

    expect(screen.queryByTestId("ai-policy-vault-row")).toBeNull();
    expect(screen.getByTestId("ai-policy-row-mail")).toBeInTheDocument();
    expect(
      screen.getByTestId("ai-policy-row-clipboard-history"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("ai-policy-row-custom-secret"),
    ).toBeInTheDocument();

    // 当能力列表不包含 mail / clipboard-history 时，也不应写死渲染
    cleanup();
    mockBusListCapabilities.mockResolvedValueOnce([]);
    render(<AiSettingsPanel />);
    expect(await screen.findByTestId("ai-policy-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("ai-policy-row-mail")).toBeNull();
    expect(screen.queryByTestId("ai-policy-row-clipboard-history")).toBeNull();
  });

  it("切换 mail 授权为 deny 后调用 aiSaveSettings 并写入 sensitiveAccessPolicies.mail", async () => {
    render(<AiSettingsPanel />);
    const mailSelect = await screen.findByTestId("ai-policy-select-mail");

    fireEvent.change(mailSelect, { target: { value: "deny" } });

    await waitFor(() => {
      expect(mockAiSaveSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          sensitiveAccessPolicies: expect.objectContaining({
            mail: "deny",
          }),
        }),
      );
    });
  });

  it("展示正式与临时历史会话列表，支持单条删除与二次确认清空全部", async () => {
    render(<AiSettingsPanel />);
    const historyList = await screen.findByTestId("ai-history-list");
    expect(historyList).toHaveTextContent("整理今日待办");
    expect(historyList).toHaveTextContent("临时查系统状态");
    expect(historyList).toHaveTextContent("已压缩");

    fireEvent.click(screen.getByTestId("ai-history-delete-s-2"));
    await waitFor(() => {
      expect(mockAiDeleteSession).toHaveBeenCalledWith("s-2");
    });

    fireEvent.click(screen.getByTestId("ai-clear-all-btn"));
    expect(mockAiClearAllSessions).not.toHaveBeenCalled();

    const confirmBox = screen.getByTestId("ai-clear-all-confirm");
    expect(confirmBox).toHaveTextContent("保留 Provider 与 Key");

    fireEvent.click(screen.getByTestId("ai-clear-all-confirm-btn"));
    await waitFor(() => {
      expect(mockAiClearAllSessions).toHaveBeenCalledTimes(1);
    });
  });
});
