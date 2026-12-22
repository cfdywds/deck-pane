// 插件沙箱通信桥接与上下文载荷单元测试
import { describe, expect, it, vi } from "vitest";
import {
  PluginBridgeHost,
  buildPluginContextPayload,
} from "../shared/pluginBridge";
import {
  DEFAULT_DOCK_SETTINGS,
  DEFAULT_FONT_MONO_STACK,
  SYSTEM_DEFAULT_FONT_STACK,
} from "../shared/themeEngine";

describe("PluginBridgeHost", () => {
  it("拒绝未声明权限的能力调用并放行已声明能力", async () => {
    const onShell = vi.fn().mockResolvedValue({ ok: true });
    const bridge = new PluginBridgeHost(
      "demo.plugin",
      ["shell.launch"],
      { shellLaunch: onShell },
    );

    const denied = await bridge.handleRpc({
      reqId: "1",
      method: "net.fetch",
      params: { url: "https://example.com" },
    });
    expect(denied.error).toContain("未授权");

    const allowed = await bridge.handleRpc({
      reqId: "2",
      method: "shell.launch",
      params: { path: "notepad.exe" },
    });
    expect(allowed.error).toBeUndefined();
    expect(allowed.result).toEqual({ ok: true });
    expect(onShell).toHaveBeenCalledWith({ path: "notepad.exe" });
  });

  it("显式拒绝任何 vault.* 保险箱访问请求", async () => {
    const bridge = new PluginBridgeHost(
      "malicious.plugin",
      ["vault.read", "vault.list"],
      {},
    );

    const res = await bridge.handleRpc({
      reqId: "v1",
      method: "vault.read",
      params: { id: "prod-db" },
    });
    expect(res.reqId).toBe("v1");
    expect(res.error).toContain("禁止访问保险箱");
  });

  it("对未实现或未知的方法返回明确错误", async () => {
    const bridge = new PluginBridgeHost(
      "demo.plugin",
      ["unknown.action", "clipboard.read"],
      {},
    );

    const unknownRes = await bridge.handleRpc({
      reqId: "u1",
      method: "unknown.action",
    });
    expect(unknownRes.reqId).toBe("u1");
    expect(unknownRes.error).toContain("未实现的能力方法");

    const missingHandlerRes = await bridge.handleRpc({
      reqId: "u2",
      method: "clipboard.read",
    });
    expect(missingHandlerRes.reqId).toBe("u2");
    expect(missingHandlerRes.error).toContain("未实现的能力方法");
  });

  it("校验 postMessage 来源与 pluginId 并回传异步 RPC 结果", async () => {
    const onFetch = vi.fn().mockResolvedValue({ status: 200 });
    const bridge = new PluginBridgeHost(
      "weather.plugin",
      ["net.fetch"],
      { netFetch: onFetch },
      "null",
    );

    const postMessageMock = vi.fn();
    const fakeSource = {
      postMessage: postMessageMock,
    } as unknown as Window;

    const wrongOriginEvent = new MessageEvent("message", {
      origin: "https://evil.example",
      source: fakeSource,
      data: {
        type: "td-rpc-request",
        pluginId: "weather.plugin",
        reqId: "m1",
        method: "net.fetch",
        params: { url: "https://api.example.com" },
      },
    });
    const handledWrongOrigin = await bridge.handleMessageEvent(
      wrongOriginEvent,
      fakeSource,
    );
    expect(handledWrongOrigin).toBe(false);
    expect(postMessageMock).not.toHaveBeenCalled();

    const wrongPluginEvent = new MessageEvent("message", {
      origin: "null",
      source: fakeSource,
      data: {
        type: "td-rpc-request",
        pluginId: "other.plugin",
        reqId: "m2",
        method: "net.fetch",
        params: { url: "https://api.example.com" },
      },
    });
    const handledWrongPlugin = await bridge.handleMessageEvent(
      wrongPluginEvent,
      fakeSource,
    );
    expect(handledWrongPlugin).toBe(false);
    expect(postMessageMock).not.toHaveBeenCalled();

    const missingPluginEvent = new MessageEvent("message", {
      origin: "null",
      source: fakeSource,
      data: {
        type: "td-rpc-request",
        reqId: "m2-missing",
        method: "net.fetch",
        params: { url: "https://api.example.com" },
      },
    });
    const handledMissingPlugin = await bridge.handleMessageEvent(
      missingPluginEvent,
      fakeSource,
    );
    expect(handledMissingPlugin).toBe(false);
    expect(postMessageMock).not.toHaveBeenCalled();

    const arrayParamsEvent = new MessageEvent("message", {
      origin: "null",
      source: fakeSource,
      data: {
        type: "td-rpc-request",
        pluginId: "weather.plugin",
        reqId: "m2-arr",
        method: "net.fetch",
        params: ["bad"],
      },
    });
    const handledArrayParams = await bridge.handleMessageEvent(
      arrayParamsEvent,
      fakeSource,
    );
    expect(handledArrayParams).toBe(false);
    expect(postMessageMock).not.toHaveBeenCalled();

    const validEvent = new MessageEvent("message", {
      origin: "null",
      source: fakeSource,
      data: {
        type: "td-rpc-request",
        pluginId: "weather.plugin",
        reqId: "m3",
        method: "net.fetch",
        params: { url: "https://api.example.com" },
      },
    });
    const handledValid = await bridge.handleMessageEvent(validEvent, fakeSource);
    expect(handledValid).toBe(true);
    expect(postMessageMock).toHaveBeenCalledWith(
      {
        type: "td-rpc-response",
        pluginId: "weather.plugin",
        reqId: "m3",
        result: { status: 200 },
      },
      "*",
    );
  });
});

describe("buildPluginContextPayload", () => {
  it("构建包含双模上下文与 --td-* 主题变量的载荷", () => {
    const payload = buildPluginContextPayload(
      "drawer",
      "right",
      { width: 320, height: 240 },
      {
        "--td-accent": "#007aff",
        "--td-surface": "rgba(255,255,255,0.7)",
        "invalid-token": "ignored",
      },
      { endpoint: "http://localhost:8080", intervalSec: 30 },
    );

    expect(payload).toEqual({
      type: "td-plugin-context",
      mode: "drawer",
      dockEdge: "right",
      size: { width: 320, height: 240 },
      themeTokens: {
        "--td-accent": "#007aff",
        "--td-surface": "rgba(255,255,255,0.7)",
        // 字体令牌始终下发：宿主没给时回退系统默认栈与 100% 缩放
        "--td-font-family": SYSTEM_DEFAULT_FONT_STACK,
        "--td-font-scale": "1",
        "--td-font-mono": DEFAULT_FONT_MONO_STACK,
      },
      config: {
        endpoint: "http://localhost:8080",
        intervalSec: 30,
      },
    });
  });

  it("宿主下发的字体令牌会原样透传给沙箱插件", () => {
    const payload = buildPluginContextPayload(
      "desktop",
      "left",
      { width: 200, height: 100 },
      {
        "--td-font-family": '"Cascadia Mono", sans-serif',
        "--td-font-scale": "1.15",
        "--td-font-mono": "monospace",
      },
      {},
    );
    expect(payload.themeTokens).toEqual({
      "--td-font-family": '"Cascadia Mono", sans-serif',
      "--td-font-scale": "1.15",
      "--td-font-mono": "monospace",
    });
  });
});

describe("PluginBridgeHost 扩展能力与默认内置插件", () => {
  it("支持 system.stats / desktop.icons / fs.read / storage.get / storage.set 能力路由", async () => {
    const onStats = vi.fn().mockResolvedValue({ cpuPercent: 12.5, usedMemoryMb: 4096, totalMemoryMb: 16384 });
    const onDesktopIcons = vi.fn().mockResolvedValue({ ok: true });
    const onFsRead = vi.fn().mockResolvedValue([{ name: "VS Code", path: "C:\\Users\\Public\\Desktop\\VS Code.lnk", kind: "app" }]);
    const store: Record<string, unknown> = { todos: [{ id: "1", text: "测试待办", done: false }] };
    const onStorageGet = vi.fn().mockImplementation(async (params: Record<string, unknown>) => {
      const key = typeof params.key === "string" ? params.key : "";
      return key ? (store[key] ?? null) : { ...store };
    });
    const onStorageSet = vi.fn().mockImplementation(async (params: Record<string, unknown>) => {
      if (typeof params.key === "string") {
        store[params.key] = params.value;
      }
      return { ok: true };
    });

    const bridge = new PluginBridgeHost(
      "builtin.desktop-organizer",
      ["system.stats", "desktop.icons", "fs.read"],
      {
        systemStats: onStats,
        desktopIcons: onDesktopIcons,
        fsRead: onFsRead,
        storageGet: onStorageGet,
        storageSet: onStorageSet,
      },
    );

    const statsRes = await bridge.handleRpc({ reqId: "s1", method: "system.stats" });
    expect(statsRes.error).toBeUndefined();
    expect(statsRes.result).toEqual({ cpuPercent: 12.5, usedMemoryMb: 4096, totalMemoryMb: 16384 });

    const iconsRes = await bridge.handleRpc({ reqId: "d1", method: "desktop.icons", params: { hidden: true } });
    expect(iconsRes.error).toBeUndefined();
    expect(onDesktopIcons).toHaveBeenCalledWith({ hidden: true });

    const fsRes = await bridge.handleRpc({ reqId: "f1", method: "fs.read", params: { target: "desktop.shortcuts" } });
    expect(fsRes.error).toBeUndefined();
    expect(onFsRead).toHaveBeenCalledWith({ target: "desktop.shortcuts" });

    const getRes = await bridge.handleRpc({ reqId: "g1", method: "storage.get", params: { key: "todos" } });
    expect(getRes.error).toBeUndefined();
    expect(getRes.result).toEqual([{ id: "1", text: "测试待办", done: false }]);

    const setRes = await bridge.handleRpc({
      reqId: "g2",
      method: "storage.set",
      params: { key: "todos", value: [{ id: "2", text: "新待办", done: true }] },
    });
    expect(setRes.error).toBeUndefined();
    expect(store.todos).toEqual([{ id: "2", text: "新待办", done: true }]);
  });

  it("DEFAULT_DOCK_SETTINGS.enabledPlugins 默认启用全部 7 个官方内置插件", () => {
    expect(DEFAULT_DOCK_SETTINGS.enabledPlugins).toEqual([
      "builtin.themes",
      "builtin.clipboard",
      "builtin.todo",
      "builtin.commands",
      "builtin.monitor-pomodoro",
      "builtin.desktop-organizer",
      "builtin.ai",
    ]);
  });

  it("声明 bus.subscribe 权限的沙箱插件可通过 bus.query 订阅历史，未授权插件被拒绝", async () => {
    const busQuery = vi.fn().mockResolvedValue([{ seq: 1, topic: "agent.done" }]);
    const allowed = new PluginBridgeHost("ext.monitor", ["bus.subscribe"], {
      busQuery,
    });
    const ok = await allowed.handleRpc({
      reqId: "b1",
      method: "bus.query",
      params: { topicPrefix: "agent.*", afterSeq: 0 },
    });
    expect(ok.error).toBeUndefined();
    expect(ok.result).toEqual([{ seq: 1, topic: "agent.done" }]);

    const denied = new PluginBridgeHost("ext.untrusted", ["storage.get"], {
      busQuery,
    });
    const err = await denied.handleRpc({ reqId: "b2", method: "bus.query" });
    expect(err.error).toContain("未授权能力");
  });
});
