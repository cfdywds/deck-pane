// 剪贴板历史原生卡片单元测试：图片缩略图、图片回写、大图预览、单条删除、批量清空与右键菜单
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ClipboardHistoryNativeCard } from "../components/BuiltinPluginCards";
import { DeckContextMenuHost } from "../components/DeckContextMenuHost";
import type { ClipboardEntry } from "../shared/ipc";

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
const mockLaunchTool = vi.fn<(params: { path: string }) => Promise<void>>();

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return {
    ...actual,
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
    launchTool: (params: { path: string }) => mockLaunchTool(params),
    resolveClipboardImageSrc: (imagePath?: string | null) =>
      imagePath ? `tdclip://localhost/${imagePath}` : undefined,
    listenEvent: vi.fn(async () => () => {}),
  };
});

const SAMPLE_ENTRIES: ClipboardEntry[] = [
  {
    id: "img-1",
    kind: "image",
    content: "图片 1920×1080 · 245 KB",
    imagePath: "0123456789abcdef0123456789abcdef.png",
    pinned: true,
  },
  {
    id: "txt-1",
    kind: "text",
    content: "hello deck-pane",
    imagePath: null,
    pinned: false,
  },
  {
    id: "lnk-1",
    kind: "link",
    content: "https://tauri.app",
    imagePath: null,
    pinned: false,
  },
];

describe("ClipboardHistoryNativeCard 图片与删除历史功能", () => {
  beforeEach(() => {
    let entries = [...SAMPLE_ENTRIES];
    mockSyncSystemClipboard.mockResolvedValue(false);
    mockQueryClipboardHistory.mockImplementation(async (kind = "all") => {
      if (kind === "all") return [...entries];
      return entries.filter((item) => item.kind === kind);
    });
    mockWriteSystemClipboard.mockResolvedValue(undefined);
    mockWriteSystemClipboardImage.mockResolvedValue(undefined);
    mockToggleClipboardPin.mockResolvedValue(true);
    mockLaunchTool.mockResolvedValue(undefined);
    mockDeleteClipboardEntry.mockImplementation(async (id) => {
      const before = entries.length;
      entries = entries.filter((item) => item.id !== id);
      return entries.length < before;
    });
    mockDeleteClipboardEntries.mockImplementation(async (ids) => {
      const targetSet = new Set(ids);
      const before = entries.length;
      entries = entries.filter((item) => !targetSet.has(item.id));
      return before - entries.length;
    });
    mockClearClipboardHistory.mockImplementation(async (params) => {
      const keepPinned = params?.keepPinned ?? true;
      const kind = params?.kindFilter ?? "all";
      const before = entries.length;
      entries = entries.filter((item) => {
        const matchKind = kind === "all" || item.kind === kind;
        if (!matchKind) return true;
        return keepPinned && item.pinned;
      });
      return before - entries.length;
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("渲染图片缩略图并按类型分别回写图片或文本到系统剪贴板", async () => {
    render(<ClipboardHistoryNativeCard />);

    const img = await screen.findByAltText("图片 1920×1080 · 245 KB");
    expect(img.getAttribute("src")).toBe(
      "tdclip://localhost/0123456789abcdef0123456789abcdef.png",
    );

    fireEvent.click(screen.getByText("图片 1920×1080 · 245 KB"));
    await waitFor(() => {
      expect(mockWriteSystemClipboardImage).toHaveBeenCalledWith(
        "0123456789abcdef0123456789abcdef.png",
      );
    });
    expect(mockWriteSystemClipboard).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("hello deck-pane"));
    await waitFor(() => {
      expect(mockWriteSystemClipboard).toHaveBeenCalledWith("hello deck-pane");
    });
  });

  it("支持打开与关闭图片大图预览并同步模态状态", async () => {
    const onModalOpenChange = vi.fn();
    render(<ClipboardHistoryNativeCard onModalOpenChange={onModalOpenChange} />);

    const previewBtn = await screen.findByRole("button", { name: "预览图片" });
    fireEvent.click(previewBtn);

    const dialog = await screen.findByRole("dialog", { name: "剪贴板图片预览" });
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute("data-hit-region")).toBe("modal");
    expect(onModalOpenChange).toHaveBeenLastCalledWith(true);

    // 点击预览弹窗内的复制图片，且提示文案在弹窗内可见
    fireEvent.click(screen.getByRole("button", { name: "复制图片" }));
    await waitFor(() => {
      expect(mockWriteSystemClipboardImage).toHaveBeenCalledWith(
        "0123456789abcdef0123456789abcdef.png",
      );
    });
    expect(dialog.textContent).toContain("已复制图片到剪贴板");

    // 按 Escape 关闭预览
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "剪贴板图片预览" }),
      ).toBeNull();
    });
    expect(onModalOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("支持删除单条历史记录且不触发复制", async () => {
    render(<ClipboardHistoryNativeCard />);

    await screen.findByText("hello deck-pane");
    const deleteBtns = screen.getAllByRole("button", { name: "删除记录" });
    fireEvent.click(deleteBtns[1]);

    await waitFor(() => {
      expect(mockDeleteClipboardEntry).toHaveBeenCalledWith("txt-1");
    });
    expect(mockWriteSystemClipboard).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByText("hello deck-pane")).toBeNull();
    });
  });

  it("支持二次确认批量清空（仅未星标与全部清空）", async () => {
    render(<ClipboardHistoryNativeCard />);

    await screen.findByText("hello deck-pane");
    fireEvent.click(screen.getByRole("button", { name: "清空剪贴板历史" }));

    expect(
      screen.getByRole("region", { name: "清空剪贴板确认" }),
    ).toBeTruthy();

    // 1. 仅清空未星标（保留星标图片）
    fireEvent.click(screen.getByRole("button", { name: "仅未星标" }));
    await waitFor(() => {
      expect(mockClearClipboardHistory).toHaveBeenCalledWith({
        keepPinned: true,
        kindFilter: "all",
      });
    });
    await waitFor(() => {
      expect(screen.queryByText("hello deck-pane")).toBeNull();
      expect(screen.getByText("图片 1920×1080 · 245 KB")).toBeTruthy();
    });

    // 2. 再次点击清空 -> 全部清空（连星标一并清空）
    fireEvent.click(screen.getByRole("button", { name: "清空剪贴板历史" }));
    fireEvent.click(screen.getByRole("button", { name: "全部清空" }));
    await waitFor(() => {
      expect(mockClearClipboardHistory).toHaveBeenCalledWith({
        keepPinned: false,
        kindFilter: "all",
      });
    });
    await waitFor(() => {
      expect(screen.queryByText("图片 1920×1080 · 245 KB")).toBeNull();
    });
  });

  it("支持右键单条历史（图片预览/复制/打开链接/星标/删除）与空白区右键操作", async () => {
    render(
      <>
        <ClipboardHistoryNativeCard />
        <DeckContextMenuHost />
      </>,
    );

    // 1. 右键图片条目 -> 弹出菜单含「复制图片」「查看大图」「取消星标置顶」「删除此记录」
    const imgRowText = await screen.findByText("图片 1920×1080 · 245 KB");
    fireEvent.contextMenu(imgRowText, { clientX: 120, clientY: 160 });

    const menu = await screen.findByRole("menu");
    expect(menu.textContent).toContain("复制图片");
    expect(menu.textContent).toContain("查看大图");
    expect(menu.textContent).toContain("取消星标置顶");
    expect(menu.textContent).toContain("删除此记录");

    fireEvent.click(screen.getByRole("menuitem", { name: /查看大图/ }));
    expect(
      await screen.findByRole("dialog", { name: "剪贴板图片预览" }),
    ).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });

    // 2. 右键链接条目 -> 弹出菜单含「在浏览器中打开」并可调用 launchTool
    const linkRowText = screen.getByText("https://tauri.app");
    fireEvent.contextMenu(linkRowText, { clientX: 140, clientY: 200 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /在浏览器中打开/ }),
    );
    await waitFor(() => {
      expect(mockLaunchTool).toHaveBeenCalledWith({ path: "https://tauri.app" });
    });

    // 3. 右键文本条目 -> 点击「删除此记录」直接删除
    const textRow = screen.getByText("hello deck-pane");
    fireEvent.contextMenu(textRow, { clientX: 140, clientY: 220 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /删除此记录/ }),
    );
    await waitFor(() => {
      expect(mockDeleteClipboardEntry).toHaveBeenCalledWith("txt-1");
    });

    // 4. 右键列表空白处 -> 点击「清空未星标历史」
    const listBox = screen.getByText("https://tauri.app").closest(".overflow-y-auto")!;
    fireEvent.contextMenu(listBox, { clientX: 80, clientY: 260 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /清空未星标历史/ }),
    );
    await waitFor(() => {
      expect(mockClearClipboardHistory).toHaveBeenCalledWith({
        keepPinned: true,
        kindFilter: "all",
      });
    });
  });

  it("支持多选模式、Shift 连选、右键多选此项与批量删除选中记录", async () => {
    render(
      <>
        <ClipboardHistoryNativeCard />
        <DeckContextMenuHost />
      </>,
    );

    // 1. 通过右键菜单「多选此项」直接进入多选模式并勾选 img-1
    const imgText = await screen.findByText("图片 1920×1080 · 245 KB");
    fireEvent.contextMenu(imgText, { clientX: 120, clientY: 160 });
    fireEvent.click(await screen.findByRole("menuitem", { name: /多选此项/ }));

    expect(screen.getByRole("region", { name: "多选批量操作栏" })).toBeTruthy();
    expect(screen.getByText("已选 1/3")).toBeTruthy();

    // 2. Shift + 点击第三项（lnk-1）实现范围连选（img-1, txt-1, lnk-1 全选）
    fireEvent.click(screen.getByText("https://tauri.app"), { shiftKey: true });
    expect(screen.getByText("已选 3/3")).toBeTruthy();
    expect(mockWriteSystemClipboard).not.toHaveBeenCalled();

    // 3. 取消勾选第一项（img-1），保留后两项后执行批量删除
    fireEvent.click(screen.getByText("图片 1920×1080 · 245 KB"));
    expect(screen.getByText("已选 2/3")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "删除选中 (2)" }));
    await waitFor(() => {
      expect(mockDeleteClipboardEntries).toHaveBeenCalledWith(["txt-1", "lnk-1"]);
    });

    // 删除后自动退出多选模式，且仅剩 img-1
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "多选批量操作栏" })).toBeNull();
      expect(screen.queryByText("hello deck-pane")).toBeNull();
      expect(screen.queryByText("https://tauri.app")).toBeNull();
      expect(screen.getByText("图片 1920×1080 · 245 KB")).toBeTruthy();
    });
  });

  it("首次加载展示骨架微光，加载完成后点击/右键条目触发桌面整理同款 data-selected 选中态", async () => {
    let resolveQuery: ((list: ClipboardEntry[]) => void) | null = null;
    mockQueryClipboardHistory.mockImplementationOnce(
      () =>
        new Promise<ClipboardEntry[]>((resolve) => {
          resolveQuery = resolve;
        }),
    );

    render(<ClipboardHistoryNativeCard />);

    // 首次加载中：显示骨架状态，不闪烁空态文案
    expect(
      await screen.findByRole("status", { name: "正在加载剪贴板历史" }),
    ).toBeTruthy();
    expect(screen.queryByText(/暂无匹配的剪贴板记录/)).toBeNull();

    // 数据返回后渲染 Metro 条目并支持点击单选 data-selected="true"
    resolveQuery!([...SAMPLE_ENTRIES]);
    const textLabel = await screen.findByText("hello deck-pane");
    const row = textLabel.closest(".td-metro-entry") as HTMLElement;
    expect(row).toBeTruthy();
    expect(row.getAttribute("data-selectable-tile")).toBe("true");

    fireEvent.click(row);
    expect(row.getAttribute("data-selected")).toBe("true");
  });

  it("切换分类与输入搜索词不重复触发系统剪贴板同步，且搜索态清空给出明确范围提示", async () => {
    render(<ClipboardHistoryNativeCard />);
    await screen.findByText("hello deck-pane");
    expect(mockSyncSystemClipboard).toHaveBeenCalledTimes(1);

    // 切换分类 Tab 仅查本地库，不触发 syncSystemClipboard
    fireEvent.click(screen.getByRole("button", { name: "文本" }));
    await waitFor(() => {
      expect(mockQueryClipboardHistory).toHaveBeenCalledWith("text", "");
    });
    expect(mockSyncSystemClipboard).toHaveBeenCalledTimes(1);

    // 输入搜索词经过防抖查询本地库，且同样不触发 syncSystemClipboard
    const searchInput = screen.getByPlaceholderText("搜索剪贴板历史...");
    fireEvent.change(searchInput, { target: { value: "hello" } });
    await waitFor(() => {
      expect(mockQueryClipboardHistory).toHaveBeenCalledWith("text", "hello");
    });
    expect(mockSyncSystemClipboard).toHaveBeenCalledTimes(1);

    // 搜索态下点击清空，确认条明确提示不受搜索词限制
    fireEvent.click(screen.getByRole("button", { name: "清空剪贴板历史" }));
    const confirmBar = screen.getByRole("region", { name: "清空剪贴板确认" });
    expect(confirmBar.textContent).toContain("不受搜索词限制");
  });
});
