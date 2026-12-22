// AI 二期前端组件单元测试：记忆增删改、指令模板 CRUD、自动化 vault.* 拦截与 @卡片 选择器
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiAutomationsSection } from "../components/AiAutomationsSection";
import { AiMemorySection } from "../components/AiMemorySection";
import { AiMentionPicker } from "../components/AiMentionPicker";
import { AiPresetsSection } from "../components/AiPresetsSection";
import type {
  AiAutomation,
  AiMemory,
  AiMentionCardOption,
  AiPreset,
} from "../shared/aiExtrasIpc";

const mocks = vi.hoisted(() => ({
  aiListMemories: vi.fn(),
  aiUpsertMemory: vi.fn(),
  aiDeleteMemory: vi.fn(),
  aiListPresets: vi.fn(),
  aiUpsertPreset: vi.fn(),
  aiDeletePreset: vi.fn(),
  aiListAutomations: vi.fn(),
  aiUpsertAutomation: vi.fn(),
  aiDeleteAutomation: vi.fn(),
  busListCapabilities: vi.fn(),
  busDescribeCard: vi.fn(),
}));

vi.mock("../shared/ipc", () => ({
  busListCapabilities: mocks.busListCapabilities,
  busDescribeCard: mocks.busDescribeCard,
}));

vi.mock("../shared/aiExtrasIpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/aiExtrasIpc")>();
  return {
    ...actual,
    aiListMemories: mocks.aiListMemories,
    aiUpsertMemory: mocks.aiUpsertMemory,
    aiDeleteMemory: mocks.aiDeleteMemory,
    aiListPresets: mocks.aiListPresets,
    aiUpsertPreset: mocks.aiUpsertPreset,
    aiDeletePreset: mocks.aiDeletePreset,
    aiListAutomations: mocks.aiListAutomations,
    aiUpsertAutomation: mocks.aiUpsertAutomation,
    aiDeleteAutomation: mocks.aiDeleteAutomation,
  };
});

describe("AI 二期独立组件", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.aiListMemories.mockResolvedValue([]);
    mocks.aiListPresets.mockResolvedValue([]);
    mocks.aiListAutomations.mockResolvedValue([]);
    mocks.busListCapabilities.mockResolvedValue([
      {
        typeId: "pomodoro",
        title: "番茄钟",
        origin: "builtin",
        summary: "",
        version: "1",
        multiInstance: false,
        privacy: false,
        privacyLocked: false,
        disabledByPolicy: false,
        commandCount: 1,
        queryCount: 1,
        emitCount: 1,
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
        commandCount: 1,
        queryCount: 1,
        emitCount: 1,
        onlineInstances: [],
      },
      {
        typeId: "vault",
        title: "密钥保险箱",
        origin: "core",
        summary: "",
        version: "1",
        multiInstance: false,
        privacy: true,
        privacyLocked: true,
        disabledByPolicy: false,
        commandCount: 0,
        queryCount: 0,
        emitCount: 1,
        onlineInstances: [],
      },
      {
        typeId: "folder_mirror",
        title: "文件夹镜像",
        origin: "builtin",
        summary: "",
        version: "1",
        multiInstance: false,
        privacy: false,
        privacyLocked: false,
        disabledByPolicy: false,
        commandCount: 0,
        queryCount: 1,
        emitCount: 1,
        onlineInstances: [],
      },
      {
        typeId: "disabled-card",
        title: "已禁用卡片",
        origin: "plugin",
        summary: "",
        version: "1",
        multiInstance: false,
        privacy: false,
        privacyLocked: false,
        disabledByPolicy: true,
        commandCount: 0,
        queryCount: 0,
        emitCount: 1,
        onlineInstances: [],
      },
      {
        typeId: "notes",
        title: "随笔便签",
        origin: "builtin",
        summary: "",
        version: "1",
        multiInstance: false,
        privacy: false,
        privacyLocked: false,
        disabledByPolicy: false,
        commandCount: 1,
        queryCount: 1,
        emitCount: 0,
        onlineInstances: [],
      },
    ]);
    mocks.busDescribeCard.mockImplementation(async (typeId: string) => {
      if (typeId === "pomodoro") {
        return {
          typeId,
          title: "番茄钟",
          origin: "builtin",
          version: "1",
          summary: "",
          multiInstance: false,
          privacy: false,
          privacyLocked: false,
          disabledByPolicy: false,
          onlineInstances: [],
          apis: [
            { id: "pomodoro.finished", kind: "emit", title: "番茄钟完成", description: "" },
            { id: "pomodoro.start", kind: "command", title: "开始计时", description: "" },
          ],
        };
      }
      if (typeId === "mail") {
        return {
          typeId,
          title: "邮箱聚合",
          origin: "builtin",
          version: "1",
          summary: "",
          multiInstance: false,
          privacy: true,
          privacyLocked: false,
          disabledByPolicy: false,
          onlineInstances: [],
          apis: [
            { id: "mail.synced", kind: "emit", title: "邮件同步完成", description: "" },
            { id: "vault.leaked", kind: "emit", title: "不应出现", description: "" },
          ],
        };
      }
      throw new Error(`不应请求非候选卡片: ${typeId}`);
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("AiMemorySection 支持提示安全风险、新增记忆并切换启停", async () => {
    const created: AiMemory = {
      id: "mem-1",
      content: "回答保持简洁中文",
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.aiUpsertMemory
      .mockResolvedValueOnce(created)
      .mockResolvedValueOnce({ ...created, enabled: false, updatedAt: 2 });

    render(<AiMemorySection />);
    await waitFor(() => expect(mocks.aiListMemories).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("ai-memory-security-tip")).toHaveTextContent(
      "请勿存放密码或 API Key",
    );

    fireEvent.change(screen.getByTestId("ai-memory-input"), {
      target: { value: "回答保持简洁中文" },
    });
    fireEvent.click(screen.getByTestId("ai-memory-add-btn"));

    await waitFor(() =>
      expect(mocks.aiUpsertMemory).toHaveBeenCalledWith({
        content: "回答保持简洁中文",
        enabled: true,
      }),
    );
    expect(await screen.findByTestId("ai-memory-row-mem-1")).toHaveTextContent(
      "回答保持简洁中文",
    );

    const toggle = screen.getByTestId("ai-memory-toggle-mem-1") as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(mocks.aiUpsertMemory).toHaveBeenLastCalledWith({
        id: "mem-1",
        content: "回答保持简洁中文",
        enabled: false,
      }),
    );
  });

  it("AiPresetsSection 支持新增、编辑与删除自定义指令", async () => {
    const created: AiPreset = {
      id: "preset-1",
      title: "日报模板",
      prompt: "整理今日待办",
      sortOrder: 0,
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.aiUpsertPreset
      .mockResolvedValueOnce(created)
      .mockResolvedValueOnce({ ...created, title: "日报精简版", prompt: "只列要点" });
    mocks.aiDeletePreset.mockResolvedValueOnce(undefined);

    render(<AiPresetsSection />);
    await waitFor(() => expect(mocks.aiListPresets).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("ai-preset-new-btn"));
    fireEvent.change(screen.getByTestId("ai-preset-title-input"), {
      target: { value: "日报模板" },
    });
    fireEvent.change(screen.getByTestId("ai-preset-prompt-input"), {
      target: { value: "整理今日待办" },
    });
    fireEvent.click(screen.getByTestId("ai-preset-save-btn"));

    await waitFor(() =>
      expect(mocks.aiUpsertPreset).toHaveBeenCalledWith({
        id: null,
        title: "日报模板",
        prompt: "整理今日待办",
        sortOrder: 0,
      }),
    );
    expect(await screen.findByTestId("ai-preset-row-preset-1")).toHaveTextContent(
      "日报模板",
    );

    fireEvent.click(screen.getByTestId("ai-preset-edit-preset-1"));
    fireEvent.change(screen.getByTestId("ai-preset-title-input"), {
      target: { value: "日报精简版" },
    });
    fireEvent.change(screen.getByTestId("ai-preset-prompt-input"), {
      target: { value: "只列要点" },
    });
    fireEvent.click(screen.getByTestId("ai-preset-save-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("ai-preset-row-preset-1")).toHaveTextContent(
        "日报精简版",
      ),
    );

    fireEvent.click(screen.getByTestId("ai-preset-delete-preset-1"));
    await waitFor(() =>
      expect(mocks.aiDeletePreset).toHaveBeenCalledWith("preset-1"),
    );
    expect(screen.queryByTestId("ai-preset-row-preset-1")).toBeNull();
  });

  it("AiAutomationsSection 动态拉取 emit 主题、拦截 vault.* 并支持自定义下拉选择保存", async () => {
    const savedRule: AiAutomation = {
      id: "auto-1",
      name: "番茄钟完成提醒",
      topic: "pomodoro.finished",
      actionKind: "ai-summary",
      promptTemplate: "已完成 {{topic}}：{{payload}}",
      enabled: true,
      cooldownSecs: 90,
      lastTriggeredAt: null,
      createdAt: 1,
      updatedAt: 1,
    };
    mocks.aiUpsertAutomation.mockResolvedValueOnce(savedRule);
    const onError = vi.fn();

    render(<AiAutomationsSection onError={onError} />);
    await waitFor(() => expect(mocks.aiListAutomations).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.busDescribeCard).toHaveBeenCalledTimes(2));

    expect(mocks.busDescribeCard).toHaveBeenCalledWith("pomodoro");
    expect(mocks.busDescribeCard).toHaveBeenCalledWith("mail");
    expect(mocks.busDescribeCard).not.toHaveBeenCalledWith("vault");
    expect(mocks.busDescribeCard).not.toHaveBeenCalledWith("folder_mirror");
    expect(mocks.busDescribeCard).not.toHaveBeenCalledWith("disabled-card");
    expect(mocks.busDescribeCard).not.toHaveBeenCalledWith("notes");

    fireEvent.click(screen.getByTestId("ai-automation-new-btn"));

    // 展开事件主题自定义下拉，校验动态选项与过滤结果
    const topicTrigger = screen.getByTestId("ai-automation-topic-select");
    fireEvent.click(topicTrigger);
    expect(screen.getByTestId("ai-automation-topic-select-option-pomodoro.finished")).toHaveTextContent(
      "番茄钟完成（番茄钟）",
    );
    expect(screen.getByTestId("ai-automation-topic-select-option-mail.synced")).toHaveTextContent(
      "邮件同步完成（邮箱聚合）",
    );
    expect(screen.queryByTestId("ai-automation-topic-select-option-pomodoro.start")).toBeNull();
    expect(screen.queryByTestId("ai-automation-topic-select-option-vault.leaked")).toBeNull();
    expect(screen.getByTestId("ai-automation-topic-select-option-__custom__")).toHaveTextContent(
      "自定义事件主题…",
    );

    // 验证 Escape 收起菜单，点击外部也可收起菜单
    fireEvent.keyDown(topicTrigger, { key: "Escape" });
    expect(screen.queryByTestId("ai-automation-topic-select-menu")).toBeNull();
    fireEvent.click(topicTrigger);
    expect(screen.getByTestId("ai-automation-topic-select-menu")).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("ai-automation-topic-select-menu")).toBeNull();

    // 选择自定义主题并验证 vault.* 拦截
    fireEvent.click(topicTrigger);
    fireEvent.click(screen.getByTestId("ai-automation-topic-select-option-__custom__"));
    fireEvent.change(screen.getByTestId("ai-automation-name-input"), {
      target: { value: "非法规则" },
    });
    fireEvent.change(screen.getByTestId("ai-automation-topic-input"), {
      target: { value: "vault.unlocked" },
    });
    fireEvent.change(screen.getByTestId("ai-automation-template-input"), {
      target: { value: "通知 {{payload}}" },
    });
    fireEvent.click(screen.getByTestId("ai-automation-save-btn"));

    expect(screen.getByTestId("ai-automation-validation-error")).toHaveTextContent(
      "vault",
    );
    expect(mocks.aiUpsertAutomation).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalled();

    // 切换为动态 emit 事件，并通过键盘导航选择触发动作「只读 AI 摘要」
    fireEvent.click(topicTrigger);
    fireEvent.click(screen.getByTestId("ai-automation-topic-select-option-pomodoro.finished"));
    expect(screen.queryByTestId("ai-automation-topic-input")).toBeNull();

    const actionTrigger = screen.getByTestId("ai-automation-action-select");
    fireEvent.keyDown(actionTrigger, { key: "Enter" });
    fireEvent.keyDown(actionTrigger, { key: "ArrowDown" });
    fireEvent.keyDown(actionTrigger, { key: " " });

    fireEvent.change(screen.getByTestId("ai-automation-name-input"), {
      target: { value: "番茄钟完成提醒" },
    });
    fireEvent.change(screen.getByTestId("ai-automation-cooldown-input"), {
      target: { value: "90" },
    });
    fireEvent.change(screen.getByTestId("ai-automation-template-input"), {
      target: { value: "已完成 {{topic}}：{{payload}}" },
    });
    fireEvent.click(screen.getByTestId("ai-automation-save-btn"));

    await waitFor(() =>
      expect(mocks.aiUpsertAutomation).toHaveBeenCalledWith({
        id: null,
        name: "番茄钟完成提醒",
        topic: "pomodoro.finished",
        actionKind: "ai-summary",
        promptTemplate: "已完成 {{topic}}：{{payload}}",
        enabled: true,
        cooldownSecs: 90,
      }),
    );
    expect(await screen.findByTestId("ai-automation-row-auto-1")).toHaveTextContent(
      "pomodoro.finished",
    );
  });

  it("AiMentionPicker 支持关键词过滤、点击选中及键盘导航", () => {
    const options: AiMentionCardOption[] = [
      { typeId: "todo", title: "待办清单", summary: "今日任务", privacy: false },
      { typeId: "mail", title: "邮件摘要", summary: "未读收件", privacy: true },
      { typeId: "notes", title: "随笔便签", summary: "日常记录", privacy: false },
    ];
    const onSelect = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <AiMentionPicker
        options={options}
        query="邮"
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    expect(screen.getByTestId("ai-mention-option-mail")).toBeInTheDocument();
    expect(screen.queryByTestId("ai-mention-option-todo")).toBeNull();
    fireEvent.click(screen.getByTestId("ai-mention-option-mail"));
    expect(onSelect).toHaveBeenCalledWith("mail");

    rerender(
      <AiMentionPicker
        options={options}
        query=""
        onSelect={onSelect}
        onClose={onClose}
      />,
    );
    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onSelect).toHaveBeenLastCalledWith("mail");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
