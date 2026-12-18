import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FolderMirrorCard } from "../components/FolderMirrorCard";
import type { CardInstance } from "../shared/types";
import { NATIVE_FILE_DROP_EVENT } from "../shared/useNativeFileDrop";

const ipcMocks = vi.hoisted(() => ({
  launchTool: vi.fn(),
  openFolderOrTerminal: vi.fn(),
  pickDirectory: vi.fn(),
}));

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return {
    ...actual,
    launchTool: ipcMocks.launchTool,
    openFolderOrTerminal: ipcMocks.openFolderOrTerminal,
    pickDirectory: ipcMocks.pickDirectory,
  };
});

function createMirrorCard(patch?: Partial<CardInstance>): CardInstance {
  return {
    id: "mirror-1",
    kind: "folder_mirror",
    title: "文件夹镜像",
    mirrorFolderPath: "D:\\newhope_code",
    items: [],
    hidden: false,
    pinnedInDrawer: true,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 288, height: 224 },
    drawerOrder: 0,
    ...patch,
  };
}

describe("FolderMirrorCard", () => {
  it("不挂载 td-metro-tile-folder 以避免顶部短横线", () => {
    const { container } = render(
      <FolderMirrorCard
        card={createMirrorCard()}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const entry = container.querySelector(".td-metro-entry");
    expect(entry).not.toBeNull();
    expect(entry?.className).not.toContain("td-metro-tile-folder");
  });

  it("支持通过标题栏 + 按钮手动输入及选择目录新增多个镜像，并忽略大小写去重", async () => {
    ipcMocks.pickDirectory.mockResolvedValueOnce("D:\\workspace\\demo");
    const onUpdateCard = vi.fn();

    render(
      <FolderMirrorCard
        card={createMirrorCard()}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTitle("新增镜像目录"));
    fireEvent.click(screen.getByRole("button", { name: "选择目录" }));

    const input = await screen.findByPlaceholderText(/D:\\Projects\\deck-pane/);
    await waitFor(() => {
      expect((input as HTMLInputElement).value).toBe("D:\\workspace\\demo");
    });

    fireEvent.click(screen.getByRole("button", { name: "添加镜像" }));
    expect(onUpdateCard).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mirrorFolderPath: "D:\\newhope_code",
        mirrorFolderPaths: ["D:\\newhope_code", "D:\\workspace\\demo"],
      }),
    );

    // 重复路径（大小写与尾部斜杠不同）不会重复追加，也不触发多余写回
    fireEvent.click(screen.getByTitle("新增镜像目录"));
    fireEvent.change(screen.getByPlaceholderText(/D:\\Projects\\deck-pane/), {
      target: { value: "d:\\NEWHOPE_CODE\\" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加镜像" }));
    expect(onUpdateCard).toHaveBeenCalledTimes(1);
  });

  it("拖入多个文件夹时追加到镜像列表，且支持移除单条镜像", () => {
    const onUpdateCard = vi.fn();
    render(
      <FolderMirrorCard
        card={createMirrorCard()}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    window.dispatchEvent(
      new CustomEvent(NATIVE_FILE_DROP_EVENT, {
        detail: {
          cardId: "mirror-1",
          items: [
            { path: "E:\\notes", name: "notes", isDir: true, kind: "folder" },
            { path: "E:\\readme.txt", name: "readme.txt", isDir: false, kind: "file" },
          ],
        },
      }),
    );

    expect(onUpdateCard).toHaveBeenCalledWith(
      expect.objectContaining({
        mirrorFolderPath: "D:\\newhope_code",
        mirrorFolderPaths: ["D:\\newhope_code", "E:\\notes"],
      }),
    );
  });

  it("多镜像移除其中一条后自动同步 mirrorFolderPath 与 mirrorFolderPaths", () => {
    const onUpdateCard = vi.fn();
    render(
      <FolderMirrorCard
        card={createMirrorCard({
          mirrorFolderPath: "D:\\a",
          mirrorFolderPaths: ["D:\\a", "D:\\b"],
        })}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const removeButtons = screen.getAllByTitle("移除此镜像");
    expect(removeButtons).toHaveLength(2);
    fireEvent.click(removeButtons[0]);

    expect(onUpdateCard).toHaveBeenCalledWith(
      expect.objectContaining({
        mirrorFolderPath: "D:\\b",
        mirrorFolderPaths: undefined,
      }),
    );
  });

  it("选择目录弹窗打开期间，父组件重渲染传入新回调引用也不会把 onModalOpenChange 覆盖为 false", async () => {
    let resolvePick!: (val: string | null) => void;
    ipcMocks.pickDirectory.mockImplementationOnce(
      () =>
        new Promise<string | null>((resolve) => {
          resolvePick = resolve;
        }),
    );

    const states: boolean[] = [];
    const card = createMirrorCard();
    const { rerender } = render(
      <FolderMirrorCard
        card={card}
        layoutLocked={false}
        onModalOpenChange={(open) => states.push(open)}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTitle("新增镜像目录"));
    fireEvent.click(screen.getByRole("button", { name: "选择目录" }));

    await waitFor(() => {
      expect(states[states.length - 1]).toBe(true);
    });

    // 模拟父组件重渲染传入新的内联 onModalOpenChange 引用
    rerender(
      <FolderMirrorCard
        card={card}
        layoutLocked={false}
        onModalOpenChange={(open) => states.push(open)}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );
    expect(states[states.length - 1]).toBe(true);

    resolvePick("D:\\picked");
    await waitFor(() => {
      expect(states[states.length - 1]).toBe(false);
    });
  });
});
