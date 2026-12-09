// Windows Phone Metro 磁贴样式映射、密度切换与快捷整理渲染测试
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardContent } from "../components/CardContent";
import type { LoadedPlugin } from "../shared/ipc";
import {
  clearTileSelection,
  installTileSelectionGuard,
} from "../shared/tileSelection";
import {
  DEFAULT_ORGANIZER_TILE_SIZE,
  clampOrganizerTileSize,
  classifyFileByExtension,
  extractExtension,
  extractUrlHost,
  resolveCardItemTileVisual,
  resolveFlowTileMetrics,
  resolveGridTileMetrics,
  resolveShortcutTileVisual,
} from "../shared/metroTileStyle";
import type { CardInstance } from "../shared/types";

const ipcMocks = vi.hoisted(() => ({
  listDesktopShortcuts: vi.fn(),
  launchTool: vi.fn(),
  openFolderOrTerminal: vi.fn(),
  setDesktopIconsHidden: vi.fn(),
}));

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return {
    ...actual,
    listDesktopShortcuts: ipcMocks.listDesktopShortcuts,
    launchTool: ipcMocks.launchTool,
    openFolderOrTerminal: ipcMocks.openFolderOrTerminal,
    setDesktopIconsHidden: ipcMocks.setDesktopIconsHidden,
  };
});

const organizerPlugin: LoadedPlugin = {
  manifest: {
    apiVersion: "1.0",
    id: "builtin.desktop-organizer",
    name: "桌面整理",
    version: "1.0.0",
    permissions: ["fs.read", "shell.launch"],
    contributes: {
      cardTypes: [
        {
          typeId: "desktop-organizer",
          title: "桌面快捷整理",
          entry: "index.html",
          defaultSize: { width: 420, height: 480 },
        },
      ],
    },
  },
  pluginDir: "builtin",
  themes: [],
};

const baseOrganizerCard: CardInstance = {
  id: "starter-organizer",
  kind: "plugin",
  pluginTypeId: "desktop-organizer",
  title: "桌面快捷整理",
  pluginConfig: { hideSystemIcons: true },
  items: [],
  hidden: false,
  pinnedInDrawer: false,
  desktopLayout: { xPct: 0.02, yPct: 0.04, width: 420, height: 480 },
  drawerOrder: 0,
};

describe("metroTileStyle 纯函数映射", () => {
  it("准确提取扩展名与 URL 主机名", () => {
    expect(extractExtension("D:\\Docs\\report.pdf")).toBe("PDF");
    expect(extractExtension(".gitignore")).toBe("");
    expect(extractExtension("README")).toBe("");
    expect(extractUrlHost("https://www.github.com/tauri-apps/tauri")).toBe(
      "github.com",
    );
    expect(extractUrlHost("not-a-url")).toBe("");
  });

  it("按扩展名将文件映射到高辨识度 Metro 语义色调与分类", () => {
    expect(classifyFileByExtension("PDF")).toEqual({
      tone: "file-pdf",
      iconKind: "file-pdf",
      categoryLabel: "PDF",
    });
    expect(classifyFileByExtension("XLSX")).toEqual({
      tone: "file-sheet",
      iconKind: "file-sheet",
      categoryLabel: "表格",
    });
    expect(classifyFileByExtension("DOCX")).toEqual({
      tone: "file-doc",
      iconKind: "file-doc",
      categoryLabel: "文档",
    });
    expect(classifyFileByExtension("TS")).toEqual({
      tone: "file-code",
      iconKind: "file-code",
      categoryLabel: "代码",
    });
    expect(classifyFileByExtension("ZIP")).toEqual({
      tone: "file-archive",
      iconKind: "file-archive",
      categoryLabel: "归档",
    });
    expect(classifyFileByExtension("PNG")).toEqual({
      tone: "file-media",
      iconKind: "file-media",
      categoryLabel: "媒体",
    });
    expect(classifyFileByExtension("UNKNOWN")).toEqual({
      tone: "file-default",
      iconKind: "file-default",
      categoryLabel: "文件",
    });
  });

  it("解析桌面快捷方式视觉特征（应用/脚本/目录/网页/文件）", () => {
    const appVisual = resolveShortcutTileVisual({
      name: "VS Code",
      path: "C:\\Users\\Public\\Desktop\\VS Code.lnk",
      kind: "app",
      scope: "public",
    });
    expect(appVisual.tone).toBe("app");
    expect(appVisual.badge).toBe("LNK");
    expect(appVisual.metaText).toBe("应用 · 公共");

    const scriptVisual = resolveShortcutTileVisual({
      name: "deploy.ps1",
      path: "C:\\Users\\Me\\Desktop\\deploy.ps1",
      kind: "app",
      scope: "user",
    });
    expect(scriptVisual.tone).toBe("script");
    expect(scriptVisual.badge).toBe("PS1");

    const folderVisual = resolveShortcutTileVisual({
      name: "Projects",
      path: "C:\\Users\\Me\\Desktop\\Projects",
      kind: "folder",
      scope: "user",
    });
    expect(folderVisual.tone).toBe("folder");
    expect(folderVisual.shape).toBe("folder");
    expect(folderVisual.badge).toBe("DIR");

    const fileVisual = resolveShortcutTileVisual({
      name: "季度总结",
      path: "C:\\Users\\Me\\Desktop\\季度总结",
      kind: "file",
      scope: "user",
    });
    expect(fileVisual.tone).toBe("file-default");
    expect(fileVisual.shape).toBe("file");
    expect(fileVisual.badge).toBe("FILE");
  });

  it("解析容器卡片内条目视觉特征（tool/folder/file/url/note/vault）", () => {
    const base = { id: "1", createdAt: "", updatedAt: "" };
    expect(
      resolveCardItemTileVisual({
        ...base,
        type: "tool",
        title: "Git",
        toolConfig: { path: "C:\\Program Files\\Git\\git-bash.exe", subtype: "exe" },
      }),
    ).toMatchObject({ tone: "app", badge: "EXE", shape: "tile" });

    expect(
      resolveCardItemTileVisual({
        ...base,
        type: "url",
        title: "Tauri Docs",
        url: "https://v2.tauri.app/start/",
      }),
    ).toMatchObject({ tone: "url", badge: "WEB", metaText: "v2.tauri.app" });

    expect(
      resolveCardItemTileVisual({
        ...base,
        type: "file",
        title: "budget.xlsx",
        targetPath: "D:\\Docs\\budget.xlsx",
      }),
    ).toMatchObject({ tone: "file-sheet", badge: "XLSX", shape: "file" });

    expect(
      resolveCardItemTileVisual({
        ...base,
        type: "vault",
        title: "Prod-DB",
        subtitle: "10.0.0.1",
        vaultId: "v-1",
      }),
    ).toMatchObject({ tone: "vault", badge: "KEY" });
  });

  it("按默认大尺寸与自定义尺寸计算磁贴流/方格墙等比几何参数并夹取越界输入", () => {
    expect(DEFAULT_ORGANIZER_TILE_SIZE).toEqual({ flow: 176, grid: 108 });
    expect(clampOrganizerTileSize(undefined)).toEqual({ flow: 176, grid: 108 });
    expect(clampOrganizerTileSize({ flow: 999, grid: 20 })).toEqual({
      flow: 240,
      grid: 76,
    });

    const defaultFlow = resolveFlowTileMetrics(176);
    const largeFlow = resolveFlowTileMetrics(224);
    expect(defaultFlow).toMatchObject({ minWidth: 176, height: 58 });
    expect(largeFlow.height).toBeGreaterThan(defaultFlow.height);
    expect(largeFlow.iconBox).toBeGreaterThan(defaultFlow.iconBox);

    const defaultGrid = resolveGridTileMetrics(108);
    const largeGrid = resolveGridTileMetrics(144);
    expect(defaultGrid).toMatchObject({ minWidth: 108, height: 98 });
    expect(largeGrid.height).toBeGreaterThan(defaultGrid.height);
    expect(largeGrid.iconImg).toBeGreaterThan(defaultGrid.iconImg);
  });
});

describe("DesktopOrganizerNativeCard Metro 磁贴渲染与视图切换", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.setDesktopIconsHidden.mockResolvedValue(undefined);
    ipcMocks.listDesktopShortcuts.mockResolvedValue([
      {
        name: "VSCode",
        path: "C:\\Users\\Public\\Desktop\\VSCode.lnk",
        kind: "app",
        scope: "public",
        iconDataUrl: "data:image/png;base64,AAAA",
      },
      {
        name: "项目目录",
        path: "C:\\Users\\Me\\Desktop\\项目目录",
        kind: "folder",
        scope: "user",
      },
      {
        name: "产品需求.pdf",
        path: "C:\\Users\\Me\\Desktop\\产品需求.pdf",
        kind: "file",
        scope: "user",
      },
      {
        name: "Antigravity Docs",
        path: "C:\\Users\\Me\\Desktop\\docs.url",
        kind: "url",
        scope: "user",
      },
    ]);
  });

  afterEach(() => {
    clearTileSelection();
    cleanup();
  });

  it("按分类渲染高辨识度 Metro 磁贴并支持 flow/grid 双密度切换持久化", async () => {
    const onUpdateCard = vi.fn();

    const { rerender } = render(
      <CardContent
        card={baseOrganizerCard}
        plugins={[organizerPlugin]}
        enabledPluginIds={["builtin.desktop-organizer"]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const appTile = (await screen.findByText("VSCode")).closest("button")!;
    const folderTile = screen.getByText("项目目录").closest("button")!;
    const fileTile = screen.getByText("产品需求.pdf").closest("button")!;
    const urlTile = screen.getByText("Antigravity Docs").closest("button")!;

    expect(appTile).toHaveAttribute("data-metro-tone", "app");
    expect(appTile).toHaveAttribute("data-metro-view", "flow");
    expect(appTile.querySelector("img")).toHaveAttribute(
      "src",
      "data:image/png;base64,AAAA",
    );

    expect(folderTile).toHaveAttribute("data-metro-tone", "folder");
    expect(folderTile.className).toContain("td-metro-tile-folder");
    expect(folderTile.querySelector("svg")).not.toBeNull();

    expect(fileTile).toHaveAttribute("data-metro-tone", "file-pdf");
    expect(fileTile.className).toContain("td-metro-tile-file");

    expect(urlTile).toHaveAttribute("data-metro-tone", "url");

    // 点击切换为方格墙视图
    const viewToggleBtn = screen.getByTestId("organizer-view-toggle");
    expect(viewToggleBtn).toHaveTextContent("方格墙");
    fireEvent.click(viewToggleBtn);

    expect(onUpdateCard).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginConfig: expect.objectContaining({
          tileView: "grid",
        }),
      }),
    );

    rerender(
      <CardContent
        card={{
          ...baseOrganizerCard,
          pluginConfig: { hideSystemIcons: true, tileView: "grid" },
        }}
        plugins={[organizerPlugin]}
        enabledPluginIds={["builtin.desktop-organizer"]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    expect(screen.getByTestId("organizer-view-toggle")).toHaveTextContent(
      "磁贴流",
    );
    expect(screen.getByText("VSCode").closest("button")).toHaveAttribute(
      "data-metro-view",
      "grid",
    );
  });

  it("默认采用调大尺寸渲染磁贴流与方格墙，按卡片尺寸配置渲染并可在标题栏弹层调节", async () => {
    const onUpdateCard = vi.fn();
    const pluginWithSchema: LoadedPlugin = {
      ...organizerPlugin,
      manifest: {
        ...organizerPlugin.manifest,
        contributes: {
          cardTypes: [
            {
              ...organizerPlugin.manifest.contributes.cardTypes![0],
              configSchema: {
                hideSystemIcons: {
                  type: "boolean",
                  title: "隐藏系统桌面图标",
                  default: true,
                },
              },
            },
          ],
        },
      },
    };

    const { rerender } = render(
      <CardContent
        card={baseOrganizerCard}
        plugins={[pluginWithSchema]}
        enabledPluginIds={["builtin.desktop-organizer"]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const flowTileDefault = (await screen.findByText("VSCode")).closest("button")!;
    expect(flowTileDefault).toHaveAttribute("data-metro-size", "176");
    expect(flowTileDefault.style.height).toBe("58px");

    rerender(
      <CardContent
        card={{
          ...baseOrganizerCard,
          tileSize: { flow: 208, grid: 136 },
          pluginConfig: { hideSystemIcons: true, tileView: "grid" },
        }}
        plugins={[pluginWithSchema]}
        enabledPluginIds={["builtin.desktop-organizer"]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const gridTileCustom = screen.getByText("VSCode").closest("button")!;
    expect(gridTileCustom).toHaveAttribute("data-metro-size", "136");
    expect(gridTileCustom.style.height).toBe("123px");

    fireEvent.click(screen.getByTitle("卡片设置"));
    const cardFlowSlider = (await screen.findByTestId(
      "tile-flow-slider",
    )) as HTMLInputElement;
    // 设置弹窗必须挂载 td-modal-surface，确保通透主题下依然清晰可读
    expect(cardFlowSlider.closest(".td-modal-surface")).not.toBeNull();
    expect(cardFlowSlider.value).toBe("208");
    fireEvent.change(cardFlowSlider, { target: { value: "224" } });
    await waitFor(() => expect(onUpdateCard).toHaveBeenCalled());
    const patched = onUpdateCard.mock.calls.at(-1)?.[0] as CardInstance;
    expect(patched.tileSize).toEqual({ flow: 224, grid: 136 });
  });

  it("支持零重排 O(1) 单击选中与右键高亮切换，且不修改 class/style 触发桌面 MutationObserver", async () => {
    const cleanupGuard = installTileSelectionGuard();
    try {
      render(
        <div>
          <div data-testid="outside-blank">空白区</div>
          <CardContent
            card={baseOrganizerCard}
            plugins={[organizerPlugin]}
            enabledPluginIds={["builtin.desktop-organizer"]}
            dockEdge="right"
            themeTokens={{ "--td-card-bg": "#fff" }}
            layoutLocked={false}
            singleClickOpen={false}
            onUpdateCard={vi.fn()}
            onUpdateLayout={vi.fn()}
            onDeleteCard={vi.fn()}
          />
        </div>,
      );

      const tileA = (await screen.findByText("VSCode")).closest("button")!;
      const tileB = screen.getByText("项目目录").closest("button")!;
      const observedAttrChanges: string[] = [];
      const observer = new MutationObserver((records) => {
        for (const rec of records) {
          if (rec.attributeName) {
            observedAttrChanges.push(rec.attributeName);
          }
        }
      });
      observer.observe(tileA, {
        attributes: true,
        attributeFilter: ["style", "class", "data-hit-region"],
      });
      observer.observe(tileB, {
        attributes: true,
        attributeFilter: ["style", "class", "data-hit-region"],
      });

      // 双击模式下单击仅选中，不打开
      fireEvent.click(tileA);
      expect(tileA).toHaveAttribute("data-selected", "true");
      expect(tileB).not.toHaveAttribute("data-selected");
      expect(ipcMocks.launchTool).not.toHaveBeenCalled();

      // 切换选中第二个磁贴，互斥取消前一项
      fireEvent.click(tileB);
      expect(tileB).toHaveAttribute("data-selected", "true");
      expect(tileA).not.toHaveAttribute("data-selected");

      // 右键同步选中目标磁贴
      fireEvent.contextMenu(tileA);
      expect(tileA).toHaveAttribute("data-selected", "true");
      expect(tileB).not.toHaveAttribute("data-selected");

      // 点击空白处与 Escape 均清空选中
      fireEvent.mouseDown(screen.getByTestId("outside-blank"));
      expect(tileA).not.toHaveAttribute("data-selected");

      fireEvent.click(tileB);
      expect(tileB).toHaveAttribute("data-selected", "true");
      fireEvent.keyDown(document, { key: "Escape" });
      expect(tileB).not.toHaveAttribute("data-selected");

      // 整个选中切换期间绝不触发 class / style / data-hit-region 变更
      await Promise.resolve();
      expect(observedAttrChanges).toEqual([]);
      observer.disconnect();
    } finally {
      cleanupGuard();
    }
  });

  it("通用容器卡条目网格随卡片 tileSize.flow 联动调整最小列宽", () => {
    const containerCard: CardInstance = {
      id: "card-container-size",
      kind: "container",
      title: "常用入口",
      items: [
        {
          id: "entry-1",
          type: "url",
          title: "内网导航",
          url: "https://example.com",
          createdAt: "2026-12-08T00:00:00Z",
          updatedAt: "2026-12-08T00:00:00Z",
        },
      ],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: { page: 0, xPct: 0.5, yPct: 0.1, width: 320, height: 240 },
      drawerOrder: 1,
    };

    const { rerender } = render(
      <CardContent
        card={{ ...containerCard, tileSize: { flow: 216, grid: 108 } }}
        plugins={[]}
        enabledPluginIds={[]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const gridEl = screen.getByText("内网导航").closest(".grid") as HTMLElement;
    expect(gridEl.style.gridTemplateColumns).toContain("minmax(min(216px, 100%), 1fr)");

    rerender(
      <CardContent
        card={{ ...containerCard, tileSize: { flow: 144, grid: 108 } }}
        plugins={[]}
        enabledPluginIds={[]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );
    expect(gridEl.style.gridTemplateColumns).toContain("minmax(min(144px, 100%), 1fr)");
  });

  it("容器卡支持磁贴流/方格墙切换，条目尺寸随卡片 tileSize 缩放", () => {
    const onUpdateCard = vi.fn();
    const containerCard: CardInstance = {
      id: "card-container-view",
      kind: "container",
      title: "常用入口",
      items: [
        {
          id: "entry-1",
          type: "url",
          title: "内网导航",
          url: "https://example.com",
          createdAt: "2026-12-08T00:00:00Z",
          updatedAt: "2026-12-08T00:00:00Z",
        },
      ],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: { page: 0, xPct: 0.5, yPct: 0.1, width: 320, height: 240 },
      drawerOrder: 3,
    };

    const { rerender } = render(
      <CardContent
        card={containerCard}
        plugins={[]}
        enabledPluginIds={[]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const flowTile = screen.getByText("内网导航").closest(
      "[data-metro-view]",
    ) as HTMLElement;
    expect(flowTile).toHaveAttribute("data-metro-view", "flow");
    expect(flowTile.style.height).toBe("58px");

    fireEvent.click(screen.getByTestId("tile-view-toggle"));
    expect(onUpdateCard).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginConfig: expect.objectContaining({ tileView: "grid" }),
      }),
    );

    rerender(
      <CardContent
        card={{
          ...containerCard,
          pluginConfig: { tileView: "grid" },
          tileSize: { flow: 216, grid: 108 },
        }}
        plugins={[]}
        enabledPluginIds={[]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const gridTile = screen.getByText("内网导航").closest(
      "[data-metro-view]",
    ) as HTMLElement;
    expect(gridTile).toHaveAttribute("data-metro-view", "grid");
    expect(gridTile.style.height).toBe("98px");
  });

  it("容器卡新增条目入口位于视图切换左侧，点击打开添加面板", () => {
    const containerCard: CardInstance = {
      id: "card-container-add",
      kind: "container",
      title: "常用入口",
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: { page: 0, xPct: 0.5, yPct: 0.1, width: 320, height: 240 },
      drawerOrder: 4,
    };

    render(
      <CardContent
        card={containerCard}
        plugins={[]}
        enabledPluginIds={[]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const addButton = screen.getByTestId("container-add-entry");
    const toggle = screen.getByTestId("tile-view-toggle");
    // 两个按钮同处一行，且添加条目排在切换按钮左侧
    expect(addButton.parentElement).toBe(toggle.parentElement);
    expect(
      addButton.compareDocumentPosition(toggle) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // 标题栏不再出现添加按钮，入口只保留在条目区
    expect(screen.queryByTitle("添加条目")).toBeNull();

    fireEvent.click(addButton);
    expect(screen.getByTestId("add-entry-backdrop")).toBeInTheDocument();
  });

  it("容器卡通过卡片设置弹窗调整磁贴尺寸并即时写回", async () => {
    const onUpdateCard = vi.fn();
    const containerCard: CardInstance = {
      id: "card-container-settings",
      kind: "container",
      title: "常用入口",
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: { page: 0, xPct: 0.5, yPct: 0.1, width: 320, height: 240 },
      drawerOrder: 2,
    };

    render(
      <CardContent
        card={containerCard}
        plugins={[]}
        enabledPluginIds={[]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTitle("卡片设置"));
    const flowSlider = (await screen.findByTestId(
      "tile-flow-slider",
    )) as HTMLInputElement;
    expect(flowSlider.value).toBe("176");
    expect(screen.getByTestId("tile-size-preview-flow")).toBeInTheDocument();
    expect(screen.getByTestId("tile-size-preview-grid")).toBeInTheDocument();
    fireEvent.change(flowSlider, { target: { value: "200" } });
    await waitFor(() => expect(onUpdateCard).toHaveBeenCalledTimes(1));
    const patched = onUpdateCard.mock.calls[0][0] as CardInstance;
    expect(patched.tileSize).toEqual({ flow: 200, grid: 108 });
  });
});
