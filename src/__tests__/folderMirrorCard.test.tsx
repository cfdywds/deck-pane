import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FolderMirrorCard } from "../components/FolderMirrorCard";
import { CardGalleryModal } from "../components/CardGalleryModal";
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
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.openFolderOrTerminal.mockResolvedValue(undefined);
    ipcMocks.launchTool.mockResolvedValue(undefined);
  });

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

  it("高频连点同一打开按钮时同步防重入只派发一次 IPC，且不阻塞终端按钮与其他镜像项", async () => {
    let resolveFirst!: () => void;
    ipcMocks.openFolderOrTerminal
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValue(undefined);

    render(
      <FolderMirrorCard
        card={createMirrorCard({
          mirrorFolderPath: "D:\\projA",
          mirrorFolderPaths: ["D:\\projA", "D:\\projB"],
        })}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const openDirBtns = screen.getAllByRole("button", { name: "打开文件夹" });
    const openTermBtns = screen.getAllByRole("button", { name: />_ 在终端打开/ });

    // 连续高频点击第 1 个镜像的「打开文件夹」3 次，仅派发 1 次
    fireEvent.click(openDirBtns[0]);
    fireEvent.click(openDirBtns[0]);
    fireEvent.click(openDirBtns[0]);
    expect(ipcMocks.openFolderOrTerminal).toHaveBeenCalledTimes(1);
    expect(ipcMocks.openFolderOrTerminal).toHaveBeenLastCalledWith("D:\\projA", false);
    expect(openDirBtns[0].getAttribute("data-launching")).toBe("true");

    // 同一镜像的「在终端打开」与第 2 个镜像的「打开文件夹」互不阻塞
    fireEvent.click(openTermBtns[0]);
    fireEvent.click(openDirBtns[1]);
    expect(ipcMocks.openFolderOrTerminal).toHaveBeenCalledTimes(3);
    expect(ipcMocks.openFolderOrTerminal).toHaveBeenNthCalledWith(2, "D:\\projA", true);
    expect(ipcMocks.openFolderOrTerminal).toHaveBeenNthCalledWith(3, "D:\\projB", false);

    resolveFirst();
  });

  it("目标路径不存在打开报错时立即释放锁并就近展示可读错误提示", async () => {
    ipcMocks.openFolderOrTerminal.mockRejectedValueOnce("目标路径不存在: Z:\\missing");

    render(
      <FolderMirrorCard
        card={createMirrorCard({ mirrorFolderPath: "Z:\\missing" })}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const openDirBtn = screen.getByRole("button", { name: "打开文件夹" });
    fireEvent.click(openDirBtn);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("目标路径不存在: Z:\\missing");
    expect(openDirBtn.getAttribute("data-launching")).toBeNull();
  });

  it("底部附加条目在终端打开报错时，也在附加条目区块展示可读错误提示", async () => {
    ipcMocks.openFolderOrTerminal.mockRejectedValueOnce("目标路径不存在: D:\\extra-missing");

    render(
      <FolderMirrorCard
        card={createMirrorCard({
          mirrorFolderPath: "D:\\projA",
          items: [
            {
              id: "extra-folder-1",
              type: "folder",
              title: "失效子目录",
              targetPath: "D:\\extra-missing",
              createdAt: "2026-12-21T00:00:00.000Z",
              updatedAt: "2026-12-21T00:00:00.000Z",
            },
          ],
        })}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const extraTermBtn = screen.getByTitle("在终端打开");
    fireEvent.click(extraTermBtn);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("目标路径不存在: D:\\extra-missing");
  });

  it("既有实例展示废弃提示，且新增卡片画廊不再提供 folder_mirror 选项", () => {
    render(
      <FolderMirrorCard
        card={createMirrorCard({ mirrorFolderPath: "D:\\legacy" })}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );
    expect(screen.getByTestId("folder-mirror-deprecated-banner")).toHaveTextContent(
      "此卡片已废弃，将在后续版本完全移除",
    );

    render(
      <CardGalleryModal
        open
        plugins={[]}
        enabledPluginIds={[]}
        onCreateCard={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("gallery-core-folder_mirror")).toBeNull();
    expect(screen.getByTestId("gallery-core-container")).toBeInTheDocument();
  });
});
