// AI 三期前端组件单元测试：MCP 配置区、剪贴板图片快选、划词快捷动作条与语音输入按钮
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiClipboardImagePicker } from "../components/AiClipboardImagePicker";
import { AiMcpSection } from "../components/AiMcpSection";
import { AiVoiceButton } from "../components/AiVoiceButton";
import { CommandBarSelectionBar } from "../components/CommandBarSelectionBar";
import { buildClipboardThumbUrl } from "../shared/aiPhase3Ipc";

const mockInvoke = vi.hoisted(() => vi.fn());

vi.mock("../shared/aiPhase3Ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/aiPhase3Ipc")>();
  return {
    ...actual,
    aiGetMcpConfigSnippet: vi.fn().mockResolvedValue({
      running: true,
      mcpEnabled: true,
      endpoint: "http://127.0.0.1:19876/v1/mcp",
      tokenPath: "C:/demo/ingress_token.txt",
      configJson: JSON.stringify(
        {
          mcpServers: {
            "deck-pane": {
              url: "http://127.0.0.1:19876/v1/mcp",
              headers: { Authorization: "Bearer <YOUR_INGRESS_TOKEN>" },
            },
          },
        },
        null,
        2,
      ),
    }),
    aiCopyMcpConfig: vi.fn().mockResolvedValue(undefined),
    aiListClipboardImages: vi.fn().mockResolvedValue([
      {
        id: "clip-1",
        imageName: "0123456789abcdef0123456789abcdef.png",
        summary: "图片 320×240 · 12 KB",
        pinned: true,
      },
    ]),
    aiLoadClipboardImageAttachment: vi.fn().mockResolvedValue({
      mimeType: "image/png",
      dataBase64: "AAAA",
      name: "0123456789abcdef0123456789abcdef.png",
    }),
  };
});

describe("AI 三期前端组件", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it("buildClipboardThumbUrl 仅放行安全 hex PNG 文件名", () => {
    expect(buildClipboardThumbUrl("0123456789abcdef0123456789abcdef.png")).toBe(
      "http://tdclip.localhost/0123456789abcdef0123456789abcdef.png",
    );
    expect(buildClipboardThumbUrl("../secret.png")).toBe("");
    expect(buildClipboardThumbUrl("evil.svg")).toBe("");
  });

  it("AiMcpSection 展示脱敏占位符并支持切换开关", async () => {
    const onToggle = vi.fn();
    render(
      <AiMcpSection
        mcpEnabled={true}
        onToggleEnabled={onToggle}
        onStatus={vi.fn()}
        onError={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("http://127.0.0.1:19876/v1/mcp")).toBeTruthy();
    });
    expect(screen.getAllByText(/<YOUR_INGRESS_TOKEN>/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId("ai-mcp-copy-full-btn"));
    await waitFor(() => {
      expect(screen.getByText("已复制完整配置")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("ai-mcp-toggle"));
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it("AiClipboardImagePicker 支持一键识图转待办", async () => {
    const onAttach = vi.fn();
    const onClose = vi.fn();
    render(
      <AiClipboardImagePicker
        providerId="prov-1"
        onAttach={onAttach}
        onClose={onClose}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("图片 320×240 · 12 KB")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "转待办" }));
    await waitFor(() => {
      expect(onAttach).toHaveBeenCalledTimes(1);
    });
    const [att, prompt] = onAttach.mock.calls[0];
    expect(att.mimeType).toBe("image/png");
    expect(String(prompt)).toContain("todo-list");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("CommandBarSelectionBar 点击快捷动作生成包裹选中文本的指令", () => {
    const onAction = vi.fn();
    const onClear = vi.fn();
    render(
      <CommandBarSelectionBar
        selection={{ text: "Release v2.2.0 tomorrow", truncated: false }}
        onAction={onAction}
        onClear={onClear}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "翻译" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(String(onAction.mock.calls[0][0])).toContain("Release v2.2.0 tomorrow");
    fireEvent.click(screen.getByRole("button", { name: "清除选中文本" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("AiVoiceButton 在不支持环境禁用并提示原因", () => {
    const onToggle = vi.fn();
    render(
      <AiVoiceButton
        supported={false}
        listening={false}
        onToggle={onToggle}
      />,
    );
    const btn = screen.getByTestId("ai-voice-btn") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute("title")).toBe("当前运行环境不支持语音识别");
  });
});
