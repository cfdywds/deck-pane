// 剪贴板插件沙箱宿主契约单元测试：验证 builtin.clipboard 走 PluginCardHost 沙箱、图片协议注入、右键菜单、大图灯箱、配额与事件推送
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CardContent } from "../components/CardContent";
import { isBuiltinOfficialCard } from "../components/BuiltinPluginCards";
import { DeckContextMenuHost } from "../components/DeckContextMenuHost";
import { CardPreviewProvider } from "../shared/cardPreview";
import type { ClipboardEntry, LoadedPlugin } from "../shared/ipc";
import type { CardInstance } from "../shared/types";

const mockQueryClipboardHistory = vi.fn<
  (kindFilter?: string, keyword?: string) => Promise<ClipboardEntry[]>
>();
const mockSyncSystemClipboard = vi.fn<() => Promise<boolean>>();
const mockToggleClipboardPin = vi.fn<(id: string) => Promise<boolean>>();
const mockWriteSystemClipboard = vi.fn<(text: string) => Promise<void>>();
const mockWriteSystemClipboardImage = vi.fn<(imagePath: string) => Promise<void>>();
const mockDeleteClipboardEntry = vi.fn<(id: string) => Promise<boolean>>();
const mockDeleteClipboardEntries = vi.fn<(ids: string[]) => Promise<number>>();
const mockClearClipboardHistory = vi.fn<
  (params?: { keepPinned?: boolean; kindFilter?: string }) => Promise<number>
>();
const mockSetClipboardLimits = vi.fn<
  (params: { maxText?: number; maxImages?: number }) => Promise<void>
>();
const mockLaunchTool = vi.fn<(params: { path: string }) => Promise<void>>();
const mockOpenHttpUrl = vi.fn<(url: string) => Promise<void>>();

const eventCallbacks = new Map<string, () => void>();

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return {
    ...actual,
    isTauriRuntime: () => false,
    queryClipboardHistory: (...args: [string?, string?]) =>
      mockQueryClipboardHistory(...args),
    syncSystemClipboard: () => mockSyncSystemClipboard(),
    toggleClipboardPin: (id: string) => mockToggleClipboardPin(id),
    writeSystemClipboard: (text: string) => mockWriteSystemClipboard(text),
    writeSystemClipboardImage: (imagePath: string) =>
      mockWriteSystemClipboardImage(imagePath),
    deleteClipboardEntry: (id: string) => mockDeleteClipboardEntry(id),
    deleteClipboardEntries: (ids: string[]) => mockDeleteClipboardEntries(ids),
    clearClipboardHistory: (params?: {
      keepPinned?: boolean;
      kindFilter?: string;
    }) => mockClearClipboardHistory(params),
    setClipboardLimits: (params: { maxText?: number; maxImages?: number }) =>
      mockSetClipboardLimits(params),
    launchTool: (params: { path: string }) => mockLaunchTool(params),
    openHttpUrl: (url: string) => mockOpenHttpUrl(url),
    resolveClipboardImageSrc: (imagePath?: string | null) =>
      imagePath && /^[0-9a-f]{16,64}\.png$/.test(imagePath)
        ? `tdclip://localhost/${imagePath}`
        : undefined,
    listenEvent: vi.fn(async (eventName: string, handler: () => void) => {
      eventCallbacks.set(eventName, handler);
      return () => {
        eventCallbacks.delete(eventName);
      };
    }),
  };
});

const CLIPBOARD_PLUGIN: LoadedPlugin = {
  manifest: {
    apiVersion: "1.0",
    id: "builtin.clipboard",
    name: "剪贴板历史速览卡",
    version: "2.0.0",
    permissions: ["clipboard.read", "clipboard.write", "url.open"],
    contributes: {
      themes: [],
      cardTypes: [
        {
          typeId: "clipboard-history",
          unique: true,
          title: "剪贴板历史",
          description: "文本与图片历史管理",
          entry: "dist/index.html",
          defaultSize: { width: 280, height: 260 },
        },
      ],
    },
  },
  pluginDir: "D:/navy_code/deck-pane-plugins/plugins/clipboard",
  themes: [],
  source: "dev",
};

const CLIPBOARD_CARD: CardInstance = {
  id: "card-clip-1",
  kind: "plugin",
  title: "剪贴板历史",
  pluginTypeId: "clipboard-history",
  collapsed: false,
  hidden: false,
  pinnedInDrawer: false,
  desktopLayout: { xPct: 0.1, yPct: 0.1, width: 280, height: 260 },
  drawerOrder: 0,
  items: [],
  pluginConfig: { maxText: 150, maxImages: 20 },
};

const SAMPLE_ENTRIES: ClipboardEntry[] = [
  {
    id: "img-1",
    kind: "image",
    content: "图片 1920×1080 · 245 KB",
    imagePath: "0123456789abcdef0123456789abcdef.png",
    pinned: true,
  },
  {
    id: "lnk-1",
    kind: "link",
    content: "https://tauri.app",
    imagePath: null,
    pinned: false,
  },
];

async function sendRpcFromIframe(
  iframe: HTMLIFrameElement,
  reqId: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const posted: Array<Record<string, unknown>> = [];
  const fakeWindow = {
    postMessage: (msg: Record<string, unknown>) => {
      posted.push(msg);
    },
  } as unknown as Window;
  Object.defineProperty(iframe, "contentWindow", {
    configurable: true,
    value: fakeWindow,
  });

  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "null",
        source: fakeWindow,
        data: {
          type: "td-rpc-request",
          pluginId: "builtin.clipboard",
          reqId,
          method,
          params,
        },
      }),
    );
    await Promise.resolve();
  });

  const resp = posted.find(
    (msg) => msg.type === "td-rpc-response" && msg.reqId === reqId,
  );
  return resp ?? {};
}

describe("剪贴板插件沙箱宿主链路", () => {
  beforeEach(() => {
    eventCallbacks.clear();
    mockSyncSystemClipboard.mockResolvedValue(false);
    mockQueryClipboardHistory.mockResolvedValue([...SAMPLE_ENTRIES]);
    mockWriteSystemClipboard.mockResolvedValue(undefined);
    mockWriteSystemClipboardImage.mockResolvedValue(undefined);
    mockToggleClipboardPin.mockResolvedValue(true);
    mockDeleteClipboardEntry.mockResolvedValue(true);
    mockDeleteClipboardEntries.mockResolvedValue(2);
    mockClearClipboardHistory.mockResolvedValue(3);
    mockSetClipboardLimits.mockResolvedValue(undefined);
    mockLaunchTool.mockResolvedValue(undefined);
    mockOpenHttpUrl.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("builtin.clipboard 不再走原生直通拦截，而是经由 PluginCardHost 沙箱 iframe 渲染", () => {
    expect(isBuiltinOfficialCard(CLIPBOARD_PLUGIN, "clipboard-history")).toBe(false);

    render(
      <CardContent
        card={CLIPBOARD_CARD}
        plugins={[CLIPBOARD_PLUGIN]}
        enabledPluginIds={["builtin.clipboard"]}
        dockEdge="right"
        themeTokens={{ "--td-accent": "#2563eb" }}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const iframe = screen.getByTitle("插件卡片-剪贴板历史");
    expect(iframe.tagName).toBe("IFRAME");
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
  });

  it("clipboard.read 自动附带安全 imageSrc，clipboard.write 支持配额更新，url.open 校验协议白名单", async () => {
    render(
      <CardContent
        card={CLIPBOARD_CARD}
        plugins={[CLIPBOARD_PLUGIN]}
        enabledPluginIds={["builtin.clipboard"]}
        dockEdge="right"
        themeTokens={{}}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const iframe = screen.getByTitle("插件卡片-剪贴板历史") as HTMLIFrameElement;

    const readResp = await sendRpcFromIframe(iframe, "r1", "clipboard.read", {
      sync: false,
      kindFilter: "all",
    });
    expect(readResp.error).toBeUndefined();
    const list = readResp.result as Array<ClipboardEntry & { imageSrc?: string }>;
    expect(list).toHaveLength(2);
    expect(list[0].imageSrc).toBe(
      "tdclip://localhost/0123456789abcdef0123456789abcdef.png",
    );
    expect(list[1].imageSrc).toBeUndefined();

    const limitsResp = await sendRpcFromIframe(iframe, "r2", "clipboard.write", {
      action: "setLimits",
      maxText: 150,
      maxImages: 20,
    });
    expect(limitsResp.error).toBeUndefined();
    expect(mockSetClipboardLimits).toHaveBeenCalledWith({
      maxText: 150,
      maxImages: 20,
    });

    const openOk = await sendRpcFromIframe(iframe, "r3", "url.open", {
      url: "https://tauri.app",
    });
    expect(openOk.error).toBeUndefined();
    expect(mockOpenHttpUrl).toHaveBeenCalledWith("https://tauri.app");
    expect(mockLaunchTool).not.toHaveBeenCalled();

    const openBlocked = await sendRpcFromIframe(iframe, "r4", "url.open", {
      url: "file:///C:/Windows/win.ini",
    });
    expect(openBlocked.error).toContain("仅允许打开");
  });

  it("支持跨 iframe 宿主右键菜单与全屏图片预览灯箱，并推送剪贴板实时更新事件", async () => {
    const onModalOpenChange = vi.fn();
    render(
      <>
        <CardContent
          card={CLIPBOARD_CARD}
          plugins={[CLIPBOARD_PLUGIN]}
          enabledPluginIds={["builtin.clipboard"]}
          dockEdge="right"
          themeTokens={{}}
          layoutLocked={false}
          onModalOpenChange={onModalOpenChange}
          onUpdateCard={vi.fn()}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
        <DeckContextMenuHost />
      </>,
    );

    const iframe = screen.getByTitle("插件卡片-剪贴板历史") as HTMLIFrameElement;
    const posted: Array<Record<string, unknown>> = [];
    const fakeWindow = {
      postMessage: (msg: Record<string, unknown>) => {
        posted.push(msg);
      },
    } as unknown as Window;
    Object.defineProperty(iframe, "contentWindow", {
      configurable: true,
      value: fakeWindow,
    });

    // 1. 打开宿主全屏图片预览灯箱并验证命中区门控
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: fakeWindow,
          data: {
            type: "td-rpc-request",
            pluginId: "builtin.clipboard",
            reqId: "p1",
            method: "ui.previewImage",
            params: {
              action: "open",
              imagePath: "0123456789abcdef0123456789abcdef.png",
              title: "图片 1920×1080",
              actions: [{ id: "copy", label: "复制图片", icon: "copy", primary: true }],
            },
          },
        }),
      );
      await Promise.resolve();
    });

    const dialog = await screen.findByRole("dialog", { name: "图片 1920×1080" });
    expect(dialog.getAttribute("data-hit-region")).toBe("modal");
    expect(onModalOpenChange).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByRole("button", { name: "复制图片" }));
    expect(
      posted.some(
        (m) =>
          m.type === "td-host-event" &&
          m.event === "previewImage.action" &&
          (m.payload as { actionId?: string })?.actionId === "copy",
      ),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "关闭预览" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(onModalOpenChange).toHaveBeenCalledWith(false);

    // 2. 跨 iframe 宿主右键菜单
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: fakeWindow,
          data: {
            type: "td-rpc-request",
            pluginId: "builtin.clipboard",
            reqId: "m1",
            method: "ui.contextMenu",
            params: {
              x: 16,
              y: 24,
              title: "剪贴板条目",
              iconKind: "clipboard",
              actions: [{ id: "delete", label: "删除此记录", icon: "trash", danger: true }],
            },
          },
        }),
      );
      await Promise.resolve();
    });

    fireEvent.click(await screen.findByText("删除此记录"));
    await waitFor(() => {
      expect(
        posted.some(
          (m) =>
            m.type === "td-rpc-response" &&
            m.reqId === "m1" &&
            (m.result as { actionId?: string })?.actionId === "delete",
        ),
      ).toBe(true);
    });

    // 2.1 取消菜单（点击遮罩空白区）应安全返回 actionId: null
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: "null",
          source: fakeWindow,
          data: {
            type: "td-rpc-request",
            pluginId: "builtin.clipboard",
            reqId: "m2",
            method: "ui.contextMenu",
            params: {
              x: 20,
              y: 20,
              title: "剪贴板历史",
              actions: [{ id: "sync", label: "同步系统剪贴板" }],
            },
          },
        }),
      );
      await Promise.resolve();
    });
    await screen.findByText("同步系统剪贴板");
    fireEvent.mouseDown(screen.getByTestId("deck-context-menu-backdrop"));
    await waitFor(() => {
      expect(
        posted.some(
          (m) =>
            m.type === "td-rpc-response" &&
            m.reqId === "m2" &&
            (m.result as { actionId?: string | null })?.actionId === null,
        ),
      ).toBe(true);
    });

    // 3. 宿主广播 state:clipboard-updated 推送 td-host-event
    const clipHandler = eventCallbacks.get("state:clipboard-updated");
    expect(clipHandler).toBeDefined();
    act(() => {
      clipHandler?.();
    });
    expect(
      posted.some(
        (m) => m.type === "td-host-event" && m.event === "clipboard.updated",
      ),
    ).toBe(true);
  });

  it("只读预览态拒绝 url.open / clipboard.write 并静默拦截 ui.contextMenu / ui.previewImage", async () => {
    render(
      <CardPreviewProvider value={{ embedded: true, interactive: false }}>
        <CardContent
          card={CLIPBOARD_CARD}
          plugins={[CLIPBOARD_PLUGIN]}
          enabledPluginIds={["builtin.clipboard"]}
          dockEdge="right"
          themeTokens={{}}
          layoutLocked={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
        <DeckContextMenuHost />
      </CardPreviewProvider>,
    );

    const iframe = screen.getByTitle("插件卡片-剪贴板历史") as HTMLIFrameElement;

    const urlResp = await sendRpcFromIframe(iframe, "ro-url", "url.open", {
      url: "https://tauri.app",
    });
    expect(urlResp.error).toContain("预览态");
    expect(mockOpenHttpUrl).not.toHaveBeenCalled();

    const writeResp = await sendRpcFromIframe(iframe, "ro-write", "clipboard.write", {
      text: "should-not-write",
    });
    expect(writeResp.error).toContain("预览态");
    expect(mockWriteSystemClipboard).not.toHaveBeenCalled();

    const menuResp = await sendRpcFromIframe(iframe, "ro-menu", "ui.contextMenu", {
      x: 10,
      y: 10,
      title: "只读测试",
      actions: [{ id: "delete", label: "删除" }],
    });
    expect(menuResp.error).toBeUndefined();
    expect(menuResp.result).toEqual({ actionId: null });
    expect(screen.queryByText("删除")).toBeNull();

    const previewResp = await sendRpcFromIframe(iframe, "ro-preview", "ui.previewImage", {
      action: "open",
      imagePath: "0123456789abcdef0123456789abcdef.png",
      title: "只读大图",
    });
    expect(previewResp.error).toBeUndefined();
    expect(previewResp.result).toEqual({ open: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
