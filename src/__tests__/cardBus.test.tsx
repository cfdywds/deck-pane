import "@testing-library/jest-dom/vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { BusIncomingCall, CardInstance } from "../shared/types";

let capturedCallHandler: ((call: BusIncomingCall) => void) | null = null;

const mocks = vi.hoisted(() => ({
  busRegisterInstance: vi.fn(async () => undefined),
  busUnregisterInstance: vi.fn(async () => undefined),
  busReply: vi.fn(async () => true),
  busListCapabilities: vi.fn(async () => [
    {
      typeId: "todo-list",
      title: "待办清单",
      origin: "builtin",
      summary: "管理待办事项",
      version: "1",
      multiInstance: false,
      privacy: false,
      privacyLocked: false,
      disabledByPolicy: false,
      commandCount: 1,
      queryCount: 1,
      emitCount: 0,
      onlineInstances: [
        { cardId: "card-1", typeId: "todo-list", title: "待办清单", windowLabel: "desktop" },
      ],
    },
    {
      typeId: "vault",
      title: "密钥保险箱",
      origin: "core",
      summary: "已禁用",
      version: "1",
      multiInstance: false,
      privacy: true,
      privacyLocked: false,
      disabledByPolicy: true,
      disabledReason: "安全底线：禁止接入总线",
      commandCount: 0,
      queryCount: 0,
      emitCount: 0,
      onlineInstances: [],
    },
  ]),
  busDescribeCard: vi.fn(async (typeId: string) => ({
    typeId,
    title: typeId === "vault" ? "密钥保险箱" : "待办清单",
    origin: "builtin",
    version: "1",
    summary: "管理待办事项",
    multiInstance: false,
    privacy: false,
    privacyLocked: false,
    disabledByPolicy: typeId === "vault",
    disabledReason: typeId === "vault" ? "安全底线：禁止接入总线" : null,
    apis:
      typeId === "vault"
        ? []
        : [
            {
              id: "todo.create",
              kind: "command" as const,
              title: "新建待办",
              description: "添加待办项",
              handler: "backend" as const,
              risk: "write" as const,
              inputSchema: {
                type: "object",
                required: ["text"],
                properties: { text: { type: "string" } },
              },
              example: { text: "写周报" },
            },
            {
              id: "todo.list",
              kind: "query" as const,
              title: "查询待办",
              description: "查询列表",
              handler: "backend" as const,
              risk: "read" as const,
              example: {},
            },
          ],
    onlineInstances: [],
  })),
  busCall: vi.fn(async () => ({
    id: "c1",
    traceId: "t1",
    ok: true,
    data: { created: true },
  })),
  busPublish: vi.fn(async () => ({ ok: true, seq: 1, eventId: "e1" })),
  busListTrace: vi.fn(async () => []),
  getIngressStatus: vi.fn(async () => ({
    enabled: true,
    running: true,
    port: 18765,
    endpoint: "http://127.0.0.1:18765/v1/events",
    discoveryPath: "",
    tokenPath: "",
    tokenConfigured: true,
  })),
}));

vi.mock("../shared/ipc", () => ({
  ...mocks,
  listenBusCall: vi.fn(async (handler: (call: BusIncomingCall) => void) => {
    capturedCallHandler = handler;
    return () => {
      capturedCallHandler = null;
    };
  }),
}));

import { useCardBusHandler } from "../shared/cardBus";
import { CardPreviewProvider } from "../shared/cardPreview";
import { CardApiModal } from "../components/CardApiModal";
import { CardShell } from "../components/CardShell";
import { BusCapabilityPanel } from "../components/BusCapabilityPanel";

function TestBusCard() {
  useCardBusHandler({
    cardId: "card-todo",
    typeId: "todo-list",
    title: "我的待办",
    windowLabel: "desktop",
    handlers: {
      "todo.focus_tab": (params) => ({ focused: params.tab }),
    },
  });
  return <div>card</div>;
}

const sampleCard: CardInstance = {
  id: "card-todo",
  kind: "plugin",
  pluginTypeId: "todo-list",
  title: "待办清单",
  items: [],
  hidden: false,
  pinnedInDrawer: true,
  desktopLayout: { xPct: 0.1, yPct: 0.1, width: 300, height: 280 },
  drawerOrder: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  capturedCallHandler = null;
});

describe("卡片消息总线公共规范前端能力", () => {
  it("useCardBusHandler 挂载登记在线实例，收到调用自动回执，卸载注销", async () => {
    const { unmount } = render(<TestBusCard />);
    expect(mocks.busRegisterInstance).toHaveBeenCalledWith({
      cardId: "card-todo",
      typeId: "todo-list",
      title: "我的待办",
      windowLabel: "desktop",
    });

    await waitFor(() => expect(capturedCallHandler).not.toBeNull());
    capturedCallHandler?.({
      id: "req-1",
      traceId: "trace-1",
      hop: 1,
      source: { kind: "ai", id: "assistant" },
      targetCardId: "card-todo",
      targetTypeId: "todo-list",
      action: "todo.focus_tab",
      kind: "command",
      params: { tab: "calendar" },
    });

    await waitFor(() => {
      expect(mocks.busReply).toHaveBeenCalledWith({
        id: "req-1",
        ok: true,
        data: { focused: "calendar" },
      });
    });

    unmount();
    expect(mocks.busUnregisterInstance).toHaveBeenCalledWith("card-todo", "desktop");
  });

  it("CardApiModal 展示契约详情并支持一键试调", async () => {
    render(<CardApiModal card={sampleCard} onClose={() => undefined} />);
    await screen.findByText("新建待办");
    expect(screen.getByText("todo.create")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /试调/ }));
    await waitFor(() => {
      expect(mocks.busCall).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "todo.create",
          kind: "command",
          target: { typeId: "todo-list" },
        }),
      );
    });
    await screen.findByTestId("card-api-output-todo.create");
  });

  it("BusCapabilityPanel 展示能力目录并标注安全禁用项", async () => {
    render(<BusCapabilityPanel />);
    await screen.findByTestId("bus-capability-panel");
    await screen.findByText("密钥保险箱");
    expect(screen.getByText("已禁用")).toBeInTheDocument();
  });

  it.each([
    { name: "desktop 自由桌面", variant: "desktop" as const, preview: { embedded: false, interactive: false }, expectVisible: true },
    { name: "drawer 边缘抽屉", variant: "drawer" as const, preview: { embedded: false, interactive: false }, expectVisible: true },
    { name: "embedded + interactive 机械轮转放大卡", variant: "desktop" as const, preview: { embedded: true, interactive: true }, expectVisible: true },
    { name: "embedded + readonly 机械轮转缩略层", variant: "desktop" as const, preview: { embedded: true, interactive: false }, expectVisible: false },
  ])("CardShell 全形态矩阵：$name", async ({ variant, preview, expectVisible }) => {
    render(
      <CardPreviewProvider value={preview}>
        <CardShell
          card={sampleCard}
          variant={variant}
          layoutLocked={false}
          onUpdateCard={() => undefined}
          onUpdateLayout={() => undefined}
          onDeleteCard={() => undefined}
        >
          <div>body</div>
        </CardShell>
      </CardPreviewProvider>,
    );
    if (!expectVisible) {
      expect(screen.queryByTitle("卡片选项")).toBeNull();
      expect(mocks.busDescribeCard).not.toHaveBeenCalled();
      return;
    }
    fireEvent.click(screen.getByTitle("卡片选项"));
    expect(await screen.findByTestId(`card-open-api-${sampleCard.id}`)).toHaveTextContent(
      "API 接口说明",
    );
    expect(mocks.busDescribeCard).toHaveBeenCalledWith("todo-list");
  });
});
