// Windows 原生右键菜单前端桥接、主题化右键菜单宿主与卡片条目右键联动测试
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeckContextMenuHost } from "../components/DeckContextMenuHost";
import { EntryRow } from "../components/EntryRow";
import { FolderMirrorCard } from "../components/FolderMirrorCard";
import * as ipc from "../shared/ipc";
import {
  closeDeckContextMenu,
  installNativeContextMenuGuard,
  isNativeContextMenuOpen,
  openNativeShellContextMenu,
  resolveCardItemLocalPath,
} from "../shared/nativeContextMenu";
import type { CardInstance, CardItem } from "../shared/types";

describe("nativeContextMenu helpers & guard", () => {
  afterEach(() => {
    cleanup();
    closeDeckContextMenu();
    vi.restoreAllMocks();
    delete document.documentElement.dataset.nativeContextMenuOpen;
  });

  it("extracts local paths only for tool, folder, and file items", () => {
    const base = { id: "1", createdAt: "", updatedAt: "" };
    expect(
      resolveCardItemLocalPath({
        ...base,
        type: "tool",
        title: "Code",
        toolConfig: { path: " C:\\Tools\\Code.exe ", subtype: "exe" },
      }),
    ).toBe("C:\\Tools\\Code.exe");
    expect(
      resolveCardItemLocalPath({
        ...base,
        type: "folder",
        title: "Work",
        targetPath: "D:\\Work",
      }),
    ).toBe("D:\\Work");
    expect(
      resolveCardItemLocalPath({
        ...base,
        type: "file",
        title: "notes.txt",
        targetPath: "D:\\notes.txt",
      }),
    ).toBe("D:\\notes.txt");
    expect(
      resolveCardItemLocalPath({
        ...base,
        type: "url",
        title: "Docs",
        url: "https://example.com",
      }),
    ).toBeNull();
    expect(
      resolveCardItemLocalPath({
        ...base,
        type: "vault",
        title: "Secret",
        vaultId: "v1",
      }),
    ).toBeNull();
  });

  it("blocks default browser menu on non-editable elements and allows text inputs", () => {
    const cleanup = installNativeContextMenuGuard();
    try {
      render(
        <div>
          <div data-testid="plain-box">卡片空白区</div>
          <input data-testid="text-input" type="text" defaultValue="abc" />
          <input data-testid="check-input" type="checkbox" />
          <textarea data-testid="note-area" defaultValue="hello" />
        </div>,
      );

      const plainEvent = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      });
      screen.getByTestId("plain-box").dispatchEvent(plainEvent);
      expect(plainEvent.defaultPrevented).toBe(true);

      const checkboxEvent = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      });
      screen.getByTestId("check-input").dispatchEvent(checkboxEvent);
      expect(checkboxEvent.defaultPrevented).toBe(true);

      const textEvent = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      });
      screen.getByTestId("text-input").dispatchEvent(textEvent);
      expect(textEvent.defaultPrevented).toBe(false);

      const textareaEvent = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      });
      screen.getByTestId("note-area").dispatchEvent(textareaEvent);
      expect(textareaEvent.defaultPrevented).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("tracks open state while native shell menu is active to prevent drawer auto-hide", async () => {
    let resolveMenu!: (val: { invoked: boolean }) => void;
    const spy = vi.spyOn(ipc, "showNativeContextMenu").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveMenu = resolve;
        }),
    );

    expect(isNativeContextMenuOpen()).toBe(false);
    const pending = openNativeShellContextMenu("D:\\Projects", {
      extended: true,
    });
    expect(isNativeContextMenuOpen()).toBe(true);
    expect(spy).toHaveBeenCalledWith("D:\\Projects", true);

    resolveMenu({ invoked: true });
    const result = await pending;
    expect(result).toEqual({ invoked: true });
    expect(isNativeContextMenuOpen()).toBe(false);
  });

  it("opens themed context menu with hit-region=modal, executes native actions, and supports Shift+right-click bypass", async () => {
    const showSpy = vi
      .spyOn(ipc, "showNativeContextMenu")
      .mockResolvedValue({ invoked: true });
    const execSpy = vi
      .spyOn(ipc, "executeContextMenuAction")
      .mockResolvedValue({ invoked: true });
    const onExecuted = vi.fn();

    const exeItem: CardItem = {
      id: "item-exe",
      type: "tool",
      title: "VS Code",
      toolConfig: { path: "C:\\Tools\\Code.exe", subtype: "exe" },
      createdAt: "",
      updatedAt: "",
    };
    const fileItem: CardItem = {
      id: "item-file",
      type: "file",
      title: "notes.txt",
      targetPath: "D:\\Docs\\notes.txt",
      createdAt: "",
      updatedAt: "",
    };
    const mirrorCard: CardInstance = {
      id: "card-mirror",
      kind: "folder_mirror",
      title: "工作目录",
      mirrorFolderPath: "D:\\Workspace",
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 240 },
      drawerOrder: 0,
    };

    render(
      <div>
        <EntryRow
          item={exeItem}
          onLaunch={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
          onRemove={vi.fn()}
          onNativeContextMenuExecuted={onExecuted}
        />
        <EntryRow
          item={fileItem}
          onLaunch={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
        />
        <FolderMirrorCard
          card={mirrorCard}
          layoutLocked={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
        <DeckContextMenuHost />
      </div>,
    );

    // 右键可执行程序：弹出主题化菜单并展示「以管理员身份运行」与顶部快捷按钮
    fireEvent.contextMenu(screen.getByText("VS Code"), {
      clientX: 120,
      clientY: 160,
    });
    const menu = await screen.findByTestId("deck-context-menu");
    expect(menu).toHaveAttribute("data-hit-region", "modal");
    expect(isNativeContextMenuOpen()).toBe(true);
    expect(screen.getByTestId("ctx-item-runAsAdmin")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-revealInExplorer")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-removeFromCard")).toBeInTheDocument();

    // 点击顶部快捷操作「复制路径」调用原生执行通道并提示反馈
    fireEvent.click(screen.getByTestId("ctx-quick-copyPath"));
    await waitFor(() => {
      expect(execSpy).toHaveBeenCalledWith("C:\\Tools\\Code.exe", "copyPath");
      expect(onExecuted).toHaveBeenCalledWith(exeItem);
      expect(screen.getByTestId("deck-context-menu-toast")).toHaveTextContent(
        "已复制文件地址",
      );
    });
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();
    expect(isNativeContextMenuOpen()).toBe(false);

    // 右键普通文件：不应显示「以管理员身份运行」，点击「显示更多系统选项」直通经典菜单
    fireEvent.contextMenu(screen.getByText("notes.txt"), {
      clientX: 80,
      clientY: 90,
    });
    expect(await screen.findByTestId("deck-context-menu")).toBeInTheDocument();
    expect(screen.queryByTestId("ctx-item-runAsAdmin")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("ctx-item-moreOptions"));
    await waitFor(() => {
      expect(showSpy).toHaveBeenCalledWith("D:\\Docs\\notes.txt", true);
    });
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();

    // 右键文件夹镜像：展示「在终端中打开」，支持 Escape 取消关闭
    fireEvent.contextMenu(screen.getByText("D:\\Workspace"), {
      clientX: 200,
      clientY: 220,
    });
    expect(await screen.findByTestId("ctx-item-openTerminal")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();

    // Shift + 右键直接绕过主题化菜单唤起完整系统 Shell 菜单
    fireEvent.contextMenu(screen.getByText("VS Code"), { shiftKey: true });
    await waitFor(() => {
      expect(showSpy).toHaveBeenCalledWith("C:\\Tools\\Code.exe", true);
    });
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();
  });

  it("supports keyboard navigation and themed custom menu for URL entries", async () => {
    const showSpy = vi.spyOn(ipc, "showNativeContextMenu");
    const execSpy = vi
      .spyOn(ipc, "executeContextMenuAction")
      .mockResolvedValue({ invoked: true });
    const onLaunch = vi.fn();

    const urlItem: CardItem = {
      id: "item-url",
      type: "url",
      title: "GitHub",
      url: "https://github.com",
      createdAt: "",
      updatedAt: "",
    };
    const fileItem: CardItem = {
      id: "item-file",
      type: "file",
      title: "readme.md",
      targetPath: "D:\\readme.md",
      createdAt: "",
      updatedAt: "",
    };

    render(
      <div>
        <EntryRow
          item={urlItem}
          onLaunch={onLaunch}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
        />
        <EntryRow
          item={fileItem}
          onLaunch={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
        />
        <DeckContextMenuHost />
      </div>,
    );

    // URL 条目弹出自定义主题菜单，方向键 + Enter 可执行首项「打开网页」
    fireEvent.contextMenu(screen.getByText("GitHub"), {
      clientX: 60,
      clientY: 80,
    });
    expect(await screen.findByTestId("deck-context-menu")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-open-url")).toBeInTheDocument();
    expect(screen.getByTestId("ctx-item-copy-url")).toBeInTheDocument();
    expect(showSpy).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(screen.getByTestId("ctx-item-open-url")).toHaveAttribute(
      "data-active",
      "true",
    );
    fireEvent.keyDown(document, { key: "Enter" });
    await waitFor(() => {
      expect(onLaunch).toHaveBeenCalledWith(urlItem);
    });
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();

    // 键盘遍历本地文件菜单并点击遮罩关闭
    fireEvent.contextMenu(screen.getByText("readme.md"), {
      clientX: 100,
      clientY: 100,
    });
    expect(await screen.findByTestId("deck-context-menu")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(screen.getByTestId("ctx-quick-cut")).toHaveAttribute(
      "data-active",
      "true",
    );
    fireEvent.keyDown(document, { key: "Enter" });
    await waitFor(() => {
      expect(execSpy).toHaveBeenCalledWith("D:\\readme.md", "cut");
    });

    // 再次打开后点击遮罩关闭
    fireEvent.contextMenu(screen.getByText("readme.md"), {
      clientX: 100,
      clientY: 100,
    });
    fireEvent.mouseDown(await screen.findByTestId("deck-context-menu-backdrop"));
    expect(screen.queryByTestId("deck-context-menu")).not.toBeInTheDocument();
  });
});
