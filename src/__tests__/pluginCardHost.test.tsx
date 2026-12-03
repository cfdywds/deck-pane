// PluginCardHost readPluginEntry -> srcDoc 加载与 storage.set 持久化单元测试
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PluginCardHost } from "../components/PluginCardHost";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn((p: string) => `asset://localhost/${p}`),
}));

describe("PluginCardHost 宿主加载与持久化桥接", () => {
  afterEach(() => {
    cleanup();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    vi.clearAllMocks();
  });

  it("在 Tauri 运行时通过 readPluginEntry 将插件 HTML 注入 srcDoc（不含 allow-same-origin）并支持 storage.set", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockResolvedValue("<!doctype html><html><body>Todo Plugin</body></html>");
    const onUpdateCard = vi.fn();

    render(
      <PluginCardHost
        card={{
          id: "c-todo",
          kind: "plugin",
          title: "待办清单",
          pluginTypeId: "todo-list",
          pluginConfig: { existing: 1 },
          items: [],
          hidden: false,
          pinnedInDrawer: false,
          desktopLayout: { xPct: 0.1, yPct: 0.1, width: 280, height: 280 },
          drawerOrder: 0,
        }}
        plugin={{
          manifest: {
            apiVersion: "1.0",
            id: "builtin.todo",
            name: "快捷待办清单",
            version: "1.0.0",
            permissions: [],
            contributes: {
              cardTypes: [
                {
                  typeId: "todo-list",
                  title: "待办清单",
                  entry: "dist/index.html",
                  defaultSize: { width: 280, height: 280 },
                },
              ],
            },
          },
          pluginDir: "D:\\plugins\\builtin.todo",
          themes: [],
        }}
        dockEdge="right"
        themeTokens={{ "--td-accent": "#2563eb" }}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("read_plugin_entry", {
        pluginId: "builtin.todo",
        entry: "dist/index.html",
      });
    });

    const iframe = (await screen.findByTitle("插件卡片-待办清单")) as HTMLIFrameElement;
    expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    expect(iframe.getAttribute("sandbox")).not.toContain("allow-same-origin");
    expect(iframe).toHaveAttribute(
      "srcdoc",
      "<!doctype html><html><body>Todo Plugin</body></html>",
    );

    // 模拟沙箱 iframe 发来 storage.set RPC 请求
    fireEvent(
      window,
      new MessageEvent("message", {
        origin: "null",
        source: iframe.contentWindow,
        data: {
          type: "td-rpc-request",
          pluginId: "builtin.todo",
          reqId: "req-store-1",
          method: "storage.set",
          params: {
            key: "todos",
            value: [{ id: "t1", text: "完成 Task 11", done: false }],
          },
        },
      }),
    );

    await waitFor(() => {
      expect(onUpdateCard).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "c-todo",
          pluginConfig: {
            existing: 1,
            todos: [{ id: "t1", text: "完成 Task 11", done: false }],
          },
        }),
      );
    });
  });

  it("当 iframe 尚未挂载（targetWindow 缺失）或消息 origin 非 null 时忽略 RPC 消息", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    const mockInvoke = vi.mocked(invoke);
    let resolveEntry!: (html: string) => void;
    mockInvoke.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveEntry = resolve;
        }),
    );
    const onUpdateCard = vi.fn();

    render(
      <PluginCardHost
        card={{
          id: "c-todo",
          kind: "plugin",
          title: "待办清单",
          pluginTypeId: "todo-list",
          pluginConfig: { existing: 1 },
          items: [],
          hidden: false,
          pinnedInDrawer: false,
          desktopLayout: { xPct: 0.1, yPct: 0.1, width: 280, height: 280 },
          drawerOrder: 0,
        }}
        plugin={{
          manifest: {
            apiVersion: "1.0",
            id: "builtin.todo",
            name: "快捷待办清单",
            version: "1.0.0",
            permissions: [],
            contributes: {
              cardTypes: [
                {
                  typeId: "todo-list",
                  title: "待办清单",
                  entry: "dist/index.html",
                  defaultSize: { width: 280, height: 280 },
                },
              ],
            },
          },
          pluginDir: "D:\\plugins\\builtin.todo",
          themes: [],
        }}
        dockEdge="right"
        themeTokens={{ "--td-accent": "#2563eb" }}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    // 1. iframe 尚处于加载中（targetWindow 为 undefined），此时收到伪造消息必须直接忽略
    fireEvent(
      window,
      new MessageEvent("message", {
        origin: "null",
        source: window,
        data: {
          type: "td-rpc-request",
          pluginId: "builtin.todo",
          reqId: "req-early-1",
          method: "storage.set",
          params: { key: "hacked", value: true },
        },
      }),
    );
    expect(onUpdateCard).not.toHaveBeenCalled();

    // 2. 加载完成后，来自非 "null" origin 的消息必须被 expectedOrigin="null" 拒绝
    resolveEntry("<!doctype html><html><body>Todo Plugin</body></html>");
    const iframe = (await screen.findByTitle("插件卡片-待办清单")) as HTMLIFrameElement;

    fireEvent(
      window,
      new MessageEvent("message", {
        origin: "https://evil.example",
        source: iframe.contentWindow,
        data: {
          type: "td-rpc-request",
          pluginId: "builtin.todo",
          reqId: "req-bad-origin",
          method: "storage.set",
          params: { key: "hacked", value: true },
        },
      }),
    );
    expect(onUpdateCard).not.toHaveBeenCalled();
  });
});
