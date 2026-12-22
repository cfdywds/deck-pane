// Tauri IPC 封装与浏览器预览安全降级单元测试
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  clearClipboardHistory,
  deleteClipboardEntries,
  deleteClipboardEntry,
  getAdjacentEdges,
  getSystemStats,
  hideDrawer,
  insertClipboardEntry,
  isTauriRuntime,
  launchTool,
  openFolderOrTerminal,
  listDesktopShortcuts,
  listenCardsUpdated,
  listenCardPatched,
  listenEvent,
  listenPluginsReloaded,
  listenPluginsUpdated,
  loadCards,
  loadSettings,
  patchCard,
  queryClipboardHistory,
  readNote,
  readPluginEntry,
  readWallpaperInfo,
  resolveClipboardImageSrc,
  runQuickCommand,
  saveCards,
  saveNote,
  toggleClipboardPin,
  writeSystemClipboardImage,
} from "../shared/ipc";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn(
    (path: string, protocol = "asset") => `${protocol}://localhost/${path}`,
  ),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

describe("ipc 浏览器预览降级与 Tauri 调用转发", () => {
  afterEach(() => {
    vi.clearAllMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("连续保存卡片时按调用顺序完成，避免旧布局覆盖新布局", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    let finishFirst!: () => void;
    const first = new Promise<void>((resolve) => { finishFirst = resolve; });
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockImplementationOnce(() => first).mockResolvedValueOnce(undefined);
    const save1 = saveCards([]);
    const save2 = saveCards([]);
    await vi.waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(1));
    finishFirst();
    await Promise.all([save1, save2]);
    expect(mockInvoke).toHaveBeenCalledTimes(2);
  });

  it("抽屉保存时请求保留后端最新桌面几何", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await saveCards([], { preserveDesktop: true });
    expect(invoke).toHaveBeenCalledWith("save_cards", { cards: [], preserveDesktop: true });
  });

  it("视口切换只提交几何数据以保留其他窗口的业务修改", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await saveCards([], { geometryOnly: true });
    expect(invoke).toHaveBeenCalledWith("save_cards", { cards: [], geometryOnly: true });
  });

  it("patchCard 提交单卡增量并排队串行，listenCardPatched 订阅 state:card-patched", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    const sampleCard = {
      id: "c1",
      kind: "container" as const,
      title: "单卡增量测试",
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      drawerOrder: 0,
      desktopLayout: { xPct: 0.1, yPct: 0.1, width: 300, height: 260 },
    };
    vi.mocked(invoke).mockResolvedValueOnce(42);
    const rev = await patchCard(sampleCard, { preserveDesktop: true });
    expect(rev).toBe(42);
    expect(invoke).toHaveBeenCalledWith("patch_card", {
      card: sampleCard,
      preserveDesktop: true,
    });

    vi.mocked(listen).mockResolvedValueOnce(() => {});
    const handler = vi.fn();
    await listenCardPatched(handler);
    expect(listen).toHaveBeenCalledWith("state:card-patched", expect.any(Function));
    expect(typeof listenCardsUpdated).toBe("function");
  });

  it("在未挂载 __TAURI_INTERNALS__ 时安全降级而不崩溃", async () => {
    expect(isTauriRuntime()).toBe(false);

    const cards = await loadCards();
    expect(cards).toEqual([]);

    const settings = await loadSettings();
    expect(settings.dockEdge).toBe("right");
    expect(settings.drawerTrigger).toBe("both");
    expect(settings.hotkeys).toEqual({
      toggleDrawer: "Shift+Space",
      newCard: "Ctrl+Alt+N",
      quickNote: "Ctrl+Alt+Q",
      globalSearch: "Ctrl+Alt+F",
      toggleCommandBar: "Ctrl+Alt+Space",
      toggleSelectionAi: "Ctrl+Alt+A",
    });

    const wallpaper = await readWallpaperInfo();
    expect(wallpaper).toEqual({ path: null });

    const adjacent = await getAdjacentEdges();
    expect(adjacent).toEqual([]);
    await hideDrawer();

    const unlisten = await listenEvent("state:cards-updated", vi.fn());
    expect(typeof unlisten).toBe("function");
    unlisten();

    expect(invoke).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });

  it("只有工具或文件夹成功打开才通知当前窗口", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    const success = vi.fn();
    window.addEventListener("deck:launch-succeeded", success);
    try {
      vi.mocked(invoke).mockRejectedValueOnce(new Error("失败"));
      await expect(launchTool({ path: "test" })).rejects.toThrow("失败");
      expect(success).not.toHaveBeenCalled();
      vi.mocked(invoke).mockResolvedValue(undefined);
      await launchTool({ path: "test" });
      await openFolderOrTerminal("folder", false);
      expect(success).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("deck:launch-succeeded", success);
    }
  });

  it("在 Tauri 运行时内按规范命令名与驼峰参数调用 invoke 与 listen", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    expect(isTauriRuntime()).toBe(true);

    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockResolvedValueOnce([]);
    await loadCards();
    expect(mockInvoke).toHaveBeenCalledWith("load_cards");

    mockInvoke.mockResolvedValueOnce(undefined);
    await launchTool({
      path: "cmd.exe",
      args: "/c echo ok",
      workingDir: "C:\\Work",
      silent: true,
    });
    expect(mockInvoke).toHaveBeenCalledWith("launch_tool", {
      path: "cmd.exe",
      args: "/c echo ok",
      workingDir: "C:\\Work",
      silent: true,
    });

    mockInvoke.mockResolvedValueOnce({
      id: "n1",
      title: "随笔",
      tags: ["dev"],
      preview: "内容",
      fileName: "n1.md",
    });
    await saveNote("n1", "随笔", ["dev"], "内容");
    expect(mockInvoke).toHaveBeenCalledWith("save_note", {
      id: "n1",
      title: "随笔",
      tags: ["dev"],
      body: "内容",
    });

    mockInvoke.mockResolvedValueOnce({
      id: "n1",
      title: "随笔",
      tags: ["dev"],
      body: "完整正文内容",
    });
    const detail = await readNote("n1");
    expect(mockInvoke).toHaveBeenCalledWith("read_note", { id: "n1" });
    expect(detail.body).toBe("完整正文内容");

    const unlistenMock = vi.fn();
    vi.mocked(listen).mockResolvedValueOnce(unlistenMock);
    const handler = vi.fn();
    const unlisten = await listenEvent("hotkey:quick-note", handler);
    expect(listen).toHaveBeenCalledWith(
      "hotkey:quick-note",
      expect.any(Function),
    );
    expect(unlisten).toBe(unlistenMock);

    vi.mocked(listen).mockResolvedValueOnce(unlistenMock);
    await listenPluginsReloaded(vi.fn());
    expect(listen).toHaveBeenCalledWith(
      "state:plugins-updated",
      expect.any(Function),
    );

    vi.mocked(listen).mockResolvedValueOnce(unlistenMock);
    await listenPluginsUpdated(vi.fn());
    expect(listen).toHaveBeenCalledWith(
      "state:plugins-updated",
      expect.any(Function),
    );

    mockInvoke.mockResolvedValueOnce(undefined);
    await hideDrawer();
    expect(mockInvoke).toHaveBeenCalledWith("hide_drawer");

    mockInvoke.mockResolvedValueOnce(["right", "top"]);
    const edges = await getAdjacentEdges();
    expect(mockInvoke).toHaveBeenCalledWith("get_adjacent_edges");
    expect(edges).toEqual(["right", "top"]);

    mockInvoke.mockResolvedValueOnce([]);
    await queryClipboardHistory("text", "foo");
    expect(mockInvoke).toHaveBeenCalledWith("query_clipboard_history", {
      kindFilter: "text",
      keyword: "foo",
    });

    mockInvoke.mockResolvedValueOnce(true);
    await toggleClipboardPin("clip-1");
    expect(mockInvoke).toHaveBeenCalledWith("toggle_clipboard_pin", {
      id: "clip-1",
    });

    mockInvoke.mockResolvedValueOnce(true);
    await insertClipboardEntry({
      id: "clip-2",
      kind: "text",
      content: "hello",
      pinned: false,
    });
    expect(mockInvoke).toHaveBeenCalledWith("insert_clipboard_entry", {
      id: "clip-2",
      kind: "text",
      content: "hello",
      imagePath: null,
      pinned: false,
      fromClipboard: true,
    });

    mockInvoke.mockResolvedValueOnce(true);
    expect(await deleteClipboardEntry("clip-2")).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith("delete_clipboard_entry", {
      id: "clip-2",
    });

    mockInvoke.mockResolvedValueOnce(2);
    expect(await deleteClipboardEntries(["clip-1", "clip-2"])).toBe(2);
    expect(mockInvoke).toHaveBeenCalledWith("delete_clipboard_entries", {
      ids: ["clip-1", "clip-2"],
    });
    expect(await deleteClipboardEntries([])).toBe(0);

    mockInvoke.mockResolvedValueOnce(5);
    expect(
      await clearClipboardHistory({ keepPinned: false, kindFilter: "image" }),
    ).toBe(5);
    expect(mockInvoke).toHaveBeenCalledWith("clear_clipboard_history", {
      keepPinned: false,
      kindFilter: "image",
    });

    mockInvoke.mockResolvedValueOnce(undefined);
    await writeSystemClipboardImage("0123456789abcdef0123456789abcdef.png");
    expect(mockInvoke).toHaveBeenCalledWith("write_system_clipboard_image", {
      imagePath: "0123456789abcdef0123456789abcdef.png",
    });

    expect(
      resolveClipboardImageSrc("0123456789abcdef0123456789abcdef.png"),
    ).toBe("tdclip://localhost/0123456789abcdef0123456789abcdef.png");
    expect(resolveClipboardImageSrc("../evil.png")).toBeUndefined();
    expect(resolveClipboardImageSrc("https://evil.example/a.png")).toBeUndefined();
    expect(
      resolveClipboardImageSrc("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="),
    ).toBeUndefined();
    expect(resolveClipboardImageSrc("data:image/png;base64,AAAA")).toBe(
      "data:image/png;base64,AAAA",
    );

    mockInvoke.mockResolvedValueOnce({
      cpuPercent: 10,
      usedMemoryMb: 2048,
      totalMemoryMb: 16384,
      memoryPercent: 12.5,
    });
    await getSystemStats();
    expect(mockInvoke).toHaveBeenCalledWith("get_system_stats");

    mockInvoke.mockResolvedValueOnce([]);
    await listDesktopShortcuts();
    expect(mockInvoke).toHaveBeenCalledWith("list_desktop_shortcuts");

    mockInvoke.mockResolvedValueOnce({
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      launchedInTerminal: false,
    });
    await runQuickCommand("echo ok", "C:\\Work", true);
    expect(mockInvoke).toHaveBeenCalledWith("run_quick_command", {
      command: "echo ok",
      workingDir: "C:\\Work",
      silent: true,
      shell: "powershell",
    });

    await runQuickCommand("dir", null, false, "cmd");
    expect(mockInvoke).toHaveBeenCalledWith("run_quick_command", {
      command: "dir",
      workingDir: null,
      silent: false,
      shell: "cmd",
    });

    mockInvoke.mockResolvedValueOnce("<html></html>");
    await readPluginEntry("builtin.clipboard", "dist/index.html");
    expect(mockInvoke).toHaveBeenCalledWith("read_plugin_entry", {
      pluginId: "builtin.clipboard",
      entry: "dist/index.html",
    });
  });

  it("resolveClipboardImageSrc 兼容 tdclip:// 与 WebView2 http(s)://tdclip.localhost/ 并拦截伪造与 SVG", () => {
    const validHash = "0123456789abcdef0123456789abcdef.png";
    expect(resolveClipboardImageSrc(`tdclip://${validHash}`)).toBe(
      `tdclip://${validHash}`,
    );
    expect(resolveClipboardImageSrc(`tdclip://localhost/${validHash}`)).toBe(
      `tdclip://localhost/${validHash}`,
    );
    expect(
      resolveClipboardImageSrc(`http://tdclip.localhost/${validHash}`),
    ).toBe(`http://tdclip.localhost/${validHash}`);
    expect(
      resolveClipboardImageSrc(`https://tdclip.localhost/${validHash}`),
    ).toBe(`https://tdclip.localhost/${validHash}`);
    expect(
      resolveClipboardImageSrc(
        `http://tdclip.localhost.evil.com/${validHash}`,
      ),
    ).toBeUndefined();
    expect(
      resolveClipboardImageSrc("http://tdclip.localhost/../secrets.png"),
    ).toBeUndefined();
    expect(
      resolveClipboardImageSrc(`https://example.com/${validHash}`),
    ).toBeUndefined();
    expect(
      resolveClipboardImageSrc("data:image/svg+xml;base64,PHN2Zz4="),
    ).toBeUndefined();
  });
});
