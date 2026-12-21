// Windows Phone Metro 磁贴样式映射、密度切换与快捷整理渲染测试
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardContent } from "../components/CardContent";
import { DeckContextMenuHost } from "../components/DeckContextMenuHost";
import { DesktopOrganizerNativeCard } from "../components/BuiltinPluginCards";
import type { LoadedPlugin } from "../shared/ipc";
import {
  clearTileSelection,
  installTileSelectionGuard,
} from "../shared/tileSelection";
import { isNativeContextMenuOpen } from "../shared/nativeContextMenu";
import {
  NATIVE_DRAG_HOVER_EVENT,
  NATIVE_FILE_DROP_EVENT,
} from "../shared/useNativeFileDrop";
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
  listenDesktopShortcutsChanged: vi.fn(),
  listDesktopNewTemplates: vi.fn(),
  createDesktopItem: vi.fn(),
  openUserDesktopFolder: vi.fn(),
  copyItemsToDesktop: vi.fn(),
  startDesktopFileDrag: vi.fn(),
  renameLocalPath: vi.fn(),
  launchTool: vi.fn(),
  openFolderOrTerminal: vi.fn(),
  setDesktopIconsHidden: vi.fn(),
}));

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return {
    ...actual,
    listDesktopShortcuts: ipcMocks.listDesktopShortcuts,
    listenDesktopShortcutsChanged: ipcMocks.listenDesktopShortcutsChanged,
    listDesktopNewTemplates: ipcMocks.listDesktopNewTemplates,
    createDesktopItem: ipcMocks.createDesktopItem,
    openUserDesktopFolder: ipcMocks.openUserDesktopFolder,
    copyItemsToDesktop: ipcMocks.copyItemsToDesktop,
    startDesktopFileDrag: ipcMocks.startDesktopFileDrag,
    renameLocalPath: ipcMocks.renameLocalPath,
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

function openOrganizerSettings() {
  if (!screen.queryByTestId("card-settings-modal")) {
    const trigger = screen.queryByTitle("卡片设置");
    if (trigger) {
      fireEvent.click(trigger);
    }
  }
}

function selectOrganizerMode(modeLabel: "分类列表" | "自由分区" | "3D 轮播") {
  openOrganizerSettings();
  const dialog = within(screen.getByTestId("card-settings-modal"));
  fireEvent.click(dialog.getByRole("button", { name: modeLabel }));
}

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

    const recycleVisual = resolveShortcutTileVisual({
      name: "回收站",
      path: "shell:::{645FF040-5081-101B-9F08-00AA002F954E}",
      kind: "app",
      scope: "system",
    });
    expect(recycleVisual.tone).toBe("system");
    expect(recycleVisual.badge).toBe("SYS");
    expect(recycleVisual.metaText).toBe("系统应用");
    expect(recycleVisual.iconKind).toBe("recycle-bin");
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

  it("磁贴字号跟随全局缩放但封顶在 0.92 ~ 1.12，几何尺寸不受影响", () => {
    const base = resolveFlowTileMetrics(176);
    const baseGrid = resolveGridTileMetrics(108);

    // 100% 缩放：字号与几何和旧版完全一致（零回归）
    expect(resolveFlowTileMetrics(176, 1)).toEqual(base);
    expect(resolveGridTileMetrics(108, 1)).toEqual(baseGrid);

    // 放大到 130%：标题/角标按 1.12 封顶，几何一个像素都不动
    const zoomed = resolveFlowTileMetrics(176, 1.3);
    expect(zoomed.titleSize).toBe(Number((base.titleSize * 1.12).toFixed(1)));
    expect(zoomed.badgeSize).toBe(Number((base.badgeSize * 1.12).toFixed(1)));
    expect(zoomed.height).toBe(base.height);
    expect(zoomed.padX).toBe(base.padX);
    expect(zoomed.iconBox).toBe(base.iconBox);

    // 缩小到 85%：字号按 0.92 打底，格子尺寸同样保持原样
    const shrunk = resolveGridTileMetrics(108, 0.85);
    expect(shrunk.titleSize).toBe(Number((baseGrid.titleSize * 0.92).toFixed(1)));
    expect(shrunk.height).toBe(baseGrid.height);
    expect(shrunk.pad).toBe(baseGrid.pad);
  });
});

describe("DesktopOrganizerNativeCard Metro 磁贴渲染与视图切换", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.setDesktopIconsHidden.mockResolvedValue(undefined);
    ipcMocks.listenDesktopShortcutsChanged.mockResolvedValue(() => {});
    ipcMocks.listDesktopNewTemplates.mockResolvedValue([
      {
        id: "folder",
        label: "文件夹",
        extension: "",
        defaultName: "新建文件夹",
        isDir: true,
        iconKind: "folder",
      },
      {
        id: "txt",
        label: "文本文档",
        extension: ".txt",
        defaultName: "新建文本文档.txt",
        isDir: false,
        iconKind: "text",
      },
      {
        id: "docx",
        label: "Word 文档",
        extension: ".docx",
        defaultName: "新建 Word 文档.docx",
        isDir: false,
        iconKind: "doc",
      },
    ]);
    ipcMocks.createDesktopItem.mockResolvedValue({
      path: "C:\\Users\\Me\\Desktop\\新建文件夹",
      name: "新建文件夹",
      isDir: true,
    });
    ipcMocks.openUserDesktopFolder.mockResolvedValue(undefined);
    ipcMocks.renameLocalPath.mockResolvedValue({
      oldPath: "C:\\Users\\Me\\Desktop\\新建文件夹",
      newPath: "C:\\Users\\Me\\Desktop\\项目资料",
      newName: "项目资料",
    });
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

  it("展示模式在设置面板内直接 3 选 1 即时切换，零二级弹窗且保留原有布局", async () => {
    const update = vi.fn();
    const config = {
      hideSystemIcons: false, tileView: "grid", organizerMode: "auto", orbitStyle: "gallery",
      organizerLayout: { areas: [], loose: ["docs"] }, orbitBackground: { id: "stars", opacity: 64 },
    };
    const renderCard = (card: CardInstance) => (
      <CardContent
        card={card}
        plugins={[organizerPlugin]}
        enabledPluginIds={["builtin.desktop-organizer"]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={update}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />
    );
    const { rerender } = render(renderCard({ ...baseOrganizerCard, pluginConfig: config }));
    await screen.findByText("VSCode");
    // 原常驻整理工具栏已收敛进卡片设置浮层，不再渲染「个性化」套娃按钮
    expect(document.querySelector(".organizer-tools")).toBeNull();
    expect(screen.queryByRole("button", { name: "个性化" })).toBeNull();

    openOrganizerSettings();
    const modal = within(screen.getByTestId("card-settings-modal"));
    expect(modal.getByRole("button", { name: "分类列表" })).toHaveAttribute("aria-pressed", "true");
    expect(modal.queryByRole("button", { name: "个性化" })).toBeNull();
    expect(modal.queryByRole("button", { name: "编辑分区" })).toBeNull();
    expect(modal.queryByText("3D 切换形态")).toBeNull();
    // 去掉假尺寸预览块与连续滑杆，改为当前视图（grid）的 4 档预设按钮
    expect(screen.queryByTestId("tile-size-preview-flow")).toBeNull();
    expect(screen.queryByTestId("tile-flow-slider")).toBeNull();
    expect(screen.queryByTestId("tile-grid-slider")).toBeNull();
    for (const value of [84, 108, 128, 152]) {
      expect(modal.getByTestId(`tile-grid-preset-${value}`)).toBeInTheDocument();
    }

    // 切换到「自由分区」后就地露出「编辑分区」与「智能分组」
    fireEvent.click(modal.getByRole("button", { name: "自由分区" }));
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        pluginConfig: { ...config, organizerMode: "custom" },
      }),
    );
    rerender(renderCard(update.mock.calls.at(-1)![0] as CardInstance));
    expect(modal.getByRole("button", { name: "编辑分区" })).toBeInTheDocument();
    expect(modal.getByRole("button", { name: "智能分组" })).toBeInTheDocument();

    // 切换到「3D 轮播」后就地露出「3D 切换形态」，不展示场景背景
    fireEvent.click(modal.getByRole("button", { name: "3D 轮播" }));
    rerender(renderCard(update.mock.calls.at(-1)![0] as CardInstance));
    expect(modal.getByText("3D 切换形态")).toBeInTheDocument();
    expect(modal.getByRole("button", { name: "3D 卡廊" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(modal.getByRole("button", { name: "3D 扇面" }));
    expect(update.mock.calls.at(-1)![0].pluginConfig).toEqual({
      ...config, organizerMode: "orbit", orbitStyle: "fan",
    });

    // Esc 关闭设置浮层
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("card-settings-modal")).toBeNull();
  });

  it("智能分组只在采纳后写入，单项尺寸仅在自由分区模式生效", async () => {
    const update = vi.fn();
    const view = (card: CardInstance) => (
      <CardContent
        card={card}
        plugins={[organizerPlugin]}
        enabledPluginIds={["builtin.desktop-organizer"]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={update}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />
    );
    const { rerender } = render(
      view({
        ...baseOrganizerCard,
        pluginConfig: {
          ...baseOrganizerCard.pluginConfig,
          organizerMode: "custom",
          organizerLayout: { areas: [], loose: [] },
        },
      }),
    );
    await screen.findByText("VSCode");
    openOrganizerSettings();
    fireEvent.click(screen.getByRole("button", { name: "智能分组" }));
    expect(screen.getByRole("dialog", { name: "智能分组" })).toBeInTheDocument();
    expect(screen.getByText("开发工具")).toBeInTheDocument();
    fireEvent.click(screen.getByText("取消"));
    expect(update).not.toHaveBeenCalled();

    openOrganizerSettings();
    fireEvent.click(screen.getByRole("button", { name: "智能分组" }));
    fireEvent.click(screen.getByText("生成分区"));
    const last = () => update.mock.calls.at(-1)![0] as CardInstance;
    expect(last().pluginConfig?.organizerMode).toBe("custom");
    rerender(view(last()));
    openOrganizerSettings();
    fireEvent.click(screen.getByRole("button", { name: "编辑分区" }));
    fireEvent.change(screen.getByLabelText("VSCode 磁贴大小"), { target: { value: "large" } });
    rerender(view(last()));
    const width = () => screen.getByText("VSCode").closest("button")?.getAttribute("data-metro-size");
    expect(width()).toBe("240");
    selectOrganizerMode("分类列表");
    rerender(view(last()));
    expect(width()).toBe("176");
    expect(screen.queryByLabelText("VSCode 磁贴大小")).toBeNull();
    selectOrganizerMode("自由分区");
    rerender(view(last()));
    expect(width()).toBe("240");
  });

  it("整理卡的 3D 环支持循环和键盘切换，不改变分区", async () => {
    const update = vi.fn();
    const card = { ...baseOrganizerCard, pluginConfig: { organizerMode: "orbit", hideSystemIcons: false } };
    render(<DesktopOrganizerNativeCard card={card} onUpdateCard={update} singleClickOpen />);
    const ring = await screen.findByLabelText("分区 3D 环");
    const current = () => ring.querySelector('[aria-live="polite"]')?.textContent;
    expect(current()).toContain("应用与快捷方式");
    fireEvent.click(screen.getByLabelText("上一个分区"));
    expect(current()).toContain("桌面文件");
    fireEvent.keyDown(ring, { key: "ArrowRight" });
    expect(current()).toContain("应用与快捷方式");
    expect(update).not.toHaveBeenCalled();
  });

  it("3D 样式切换保留当前分区，场景背景入口位于卡片设置内并可预览、取消、应用及清除", async () => {
    const update = vi.fn();
    const initial = { ...baseOrganizerCard, pluginConfig: { ...baseOrganizerCard.pluginConfig, organizerMode: "orbit" } };
    const show = (card: CardInstance) => (
      <CardContent
        card={card} plugins={[organizerPlugin]} enabledPluginIds={["builtin.desktop-organizer"]}
        dockEdge="right" themeTokens={{}} layoutLocked={false}
        onUpdateCard={update} onUpdateLayout={vi.fn()} onDeleteCard={vi.fn()}
      />
    );
    const { container, rerender } = render(show(initial));
    const last = () => update.mock.calls.at(-1)![0] as CardInstance;
    const shell = container.querySelector("[data-card-id]")!;
    const background = () => shell.querySelector(":scope > .orbit-background");
    fireEvent.change(await screen.findByLabelText("跳转到分区"), { target: { value: "1" } });

    openOrganizerSettings();
    const modal = within(screen.getByTestId("card-settings-modal"));
    for (const [value, name] of [["gallery", "3D 卡廊"], ["fan", "3D 扇面"], ["ring", "3D 环"]] as const) {
      fireEvent.click(modal.getByRole("button", { name }));
      expect(last().pluginConfig?.orbitStyle).toBe(value);
      rerender(show(last()));
      expect(screen.getByLabelText("分区 " + name)).toBeInTheDocument();
      expect(screen.getByLabelText("跳转到分区")).toHaveValue("1");
    }

    // 场景背景入口在「3D 切换形态」下方，仅 3D 轮播模式显示
    const latestModal = within(screen.getByTestId("card-settings-modal"));
    expect(latestModal.getByText("场景背景")).toBeInTheDocument();
    fireEvent.click(latestModal.getByTestId("organizer-background-open"));
    // 打开背景编辑后取消：不写回配置、不渲染背景
    expect(
      screen.getByRole("dialog", { name: "设置 3D 整卡背景" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText("草原"));
    fireEvent.click(screen.getByText("取消"));
    expect(background()).toBeNull();
    expect(update).toHaveBeenCalledTimes(3);

    openOrganizerSettings();
    fireEvent.click(
      within(screen.getByTestId("card-settings-modal")).getByTestId(
        "organizer-background-open",
      ),
    );
    fireEvent.click(screen.getByText("星空"));
    fireEvent.click(screen.getByText("大海"));
    fireEvent.change(screen.getByLabelText("壁纸不透明度"), {
      target: { value: "61" },
    });
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    expect(last().pluginConfig?.orbitBackground).toEqual({
      id: "ocean",
      opacity: 61,
    });
    expect(last().pluginConfig?.organizerLayout).toBeUndefined();
    rerender(show(last()));
    expect(background()).toHaveStyle({ opacity: "0.61" });

    // 非 3D 模式不渲染整卡背景
    rerender(
      show({
        ...last(),
        pluginConfig: { ...last().pluginConfig, organizerMode: "auto" },
      }),
    );
    expect(background()).toBeNull();

    rerender(show(last()));
    openOrganizerSettings();
    fireEvent.click(
      within(screen.getByTestId("card-settings-modal")).getByTestId(
        "organizer-background-open",
      ),
    );
    fireEvent.click(screen.getByText("清除背景"));
    rerender(show(last()));
    expect(background()).toBeNull();
  });

  it("启动进行中避免重复点击，失败时显示原因并允许重试", async () => {
    let fail!: (reason: string) => void;
    ipcMocks.launchTool.mockReturnValueOnce(new Promise<void>((_, reject) => { fail = reject; }));
    render(<DesktopOrganizerNativeCard card={baseOrganizerCard} onUpdateCard={vi.fn()} singleClickOpen />);
    const tile = await screen.findByText("VSCode");
    fireEvent.click(tile);
    fireEvent.click(tile);
    expect(ipcMocks.launchTool).toHaveBeenCalledTimes(1);
    fail("找不到文件");
    expect(await screen.findByRole("alert")).toHaveTextContent("找不到文件");
    fireEvent.click(tile);
    expect(ipcMocks.launchTool).toHaveBeenCalledTimes(2);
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
    expect(folderTile.className).not.toContain("td-metro-tile-folder");
    expect(folderTile.querySelector("svg")).not.toBeNull();

    expect(fileTile).toHaveAttribute("data-metro-tone", "file-pdf");
    expect(fileTile.className).toContain("td-metro-tile-file");

    expect(urlTile).toHaveAttribute("data-metro-tone", "url");

    // 打开卡片设置浮层，通过双态分段器切换为方格墙视图
    openOrganizerSettings();
    const gridViewBtn = screen.getByTestId("organizer-view-grid");
    const flowViewBtn = screen.getByTestId("organizer-view-flow");
    expect(flowViewBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(gridViewBtn);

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

    expect(screen.getByTestId("organizer-view-grid")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("VSCode").closest("button")).toHaveAttribute(
      "data-metro-view",
      "grid",
    );
  });

  it("自定义分区切换保留原有设置，可改名、回到自动分类和安全移除", async () => {
    const update = vi.fn();
    const view = (card: CardInstance) => (
      <CardContent
        card={card}
        plugins={[organizerPlugin]}
        enabledPluginIds={["builtin.desktop-organizer"]}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={update}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />
    );
    const { rerender } = render(view({
      ...baseOrganizerCard,
      pluginConfig: { ...baseOrganizerCard.pluginConfig, organizerLayout: { areas: [], loose: [] } },
    }));
    await screen.findByText("VSCode");
    selectOrganizerMode("自由分区");
    fireEvent.keyDown(window, { key: "Escape" });
    const last = () => update.mock.calls.at(-1)![0] as CardInstance;
    expect(last().pluginConfig).toMatchObject({ organizerMode: "custom", hideSystemIcons: true });
    rerender(view(last()));
    const canvas = screen.getByTestId("organizer-canvas");
    Object.defineProperties(canvas, {
      clientWidth: { value: 380 },
      clientHeight: { value: 250 },
    });
    const editor = canvas.closest<HTMLElement>(".organizer-board")!;
    const viewport = canvas.parentElement!;
    Object.defineProperties(viewport, {
      clientWidth: { value: 260 },
      scrollWidth: { value: 380 },
    });
    const flip = vi.fn();
    window.addEventListener("wheel", flip);
    try {
      fireEvent.wheel(canvas, { deltaX: 80 });
      fireEvent.wheel(canvas, { shiftKey: true, deltaY: 80 });
      expect(flip).not.toHaveBeenCalled();
      fireEvent.wheel(canvas, { deltaY: 80 });
      expect(flip).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("wheel", flip);
    }
    editor.setPointerCapture = vi.fn();
    editor.hasPointerCapture = () => false;
    const pointer = (target: HTMLElement, type: string, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
      Object.defineProperty(event, "pointerId", { value: 1 });
      fireEvent(target, event);
    };
    pointer(canvas, "pointerdown", 8, 8);
    fireEvent.keyDown(window, { key: "Escape" });
    pointer(editor, "pointerup", 240, 150);
    expect(update).toHaveBeenCalledTimes(1);
    pointer(canvas, "pointerdown", 8, 8);
    pointer(editor, "pointerup", 240, 150);
    rerender(view(last()));
    fireEvent.click(screen.getByTitle("重命名分区"));
    const input = screen.getByLabelText("分区名称");
    fireEvent.change(input, { target: { value: "开发" } });
    fireEvent.keyDown(input, { key: "Enter" });
    rerender(view(last()));
    const area = screen.getByRole("region", { name: "开发" });
    const shortcut = screen.getByText("VSCode").closest<HTMLElement>("[data-shortcut]")!;
    const hit = vi.fn().mockReturnValue(area);
    const previous = document.elementFromPoint;
    try {
      document.elementFromPoint = hit;
      // 前两块磁贴间隙也是合法落点，第三项应当插入它们之间。
      const grid = shortcut.parentElement!;
      Object.defineProperty(grid, "clientWidth", { value: 360 });
      const gap = parseFloat(grid.style.gap);
      const width = (360 - gap) / 2;
      [0, 1].forEach((index) => {
        const tile = grid.children[index];
        tile.getBoundingClientRect = () => new DOMRect(index * (width + gap), 200, width, 58);
      });
      hit.mockReturnValueOnce(grid);
      pointer(grid.children[2] as HTMLElement, "pointerdown", 40, 280);
      pointer(editor, "pointerup", 180, 224);
      rerender(view(last()));
      expect(grid.children[1]).toContainElement(screen.getByText("产品需求.pdf"));
      pointer(shortcut, "pointerdown", 40, 240);
      pointer(editor, "pointerup", 60, 50);
    } finally {
      document.elementFromPoint = previous;
    }
    rerender(view(last()));
    expect(area).toContainElement(screen.getByText("VSCode"));
    expect(ipcMocks.launchTool).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("完成"));
    selectOrganizerMode("分类列表");
    expect(last().pluginConfig).toMatchObject({ organizerMode: "auto", hideSystemIcons: true });
    rerender(view(last()));
    expect(screen.getByText("应用与快捷方式")).toBeInTheDocument();
    selectOrganizerMode("自由分区");
    fireEvent.keyDown(window, { key: "Escape" });
    rerender(view(last()));
    expect(screen.getByRole("region", { name: "开发" })).toContainElement(screen.getByText("VSCode"));
    openOrganizerSettings();
    fireEvent.click(screen.getByRole("button", { name: "编辑分区" }));
    fireEvent.click(screen.getByTitle("移除分区，图标回到未分区"));
    fireEvent.click(screen.getByText("确认移除"));
    rerender(view(last()));
    expect(screen.getByRole("region", { name: "未分区" })).toContainElement(screen.getByText("VSCode"));
    const fold = screen.getByRole("button", { name: /未分区/ });
    fireEvent.click(fold);
    rerender(view(last()));
    expect(fold).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("VSCode")).not.toBeInTheDocument();
    fireEvent.click(fold);
    rerender(view(last()));
    expect(screen.getByText("VSCode")).toBeInTheDocument();
    expect(ipcMocks.setDesktopIconsHidden).not.toHaveBeenCalled();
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
    const modal = within(await screen.findByTestId("card-settings-modal"));
    // 当前为方格墙视图：采用 4 档预设按钮，不再显示滑杆与假预览
    expect(screen.queryByTestId("tile-flow-slider")).toBeNull();
    expect(screen.queryByTestId("tile-grid-slider")).toBeNull();
    const preset152 = modal.getByTestId("tile-grid-preset-152");
    // 设置弹窗内「隐藏系统桌面图标」只应出现一次（已统一进第三区，不与 schema 重复），且切换时真实调用原生接口
    const hideSwitches = screen.getAllByLabelText("隐藏系统桌面图标");
    expect(hideSwitches).toHaveLength(1);
    // 设置弹窗必须挂载 td-modal-surface，确保通透主题下依然清晰可读
    expect(preset152.closest(".td-modal-surface")).not.toBeNull();
    fireEvent.click(preset152);
    expect(onUpdateCard).toHaveBeenCalled();
    const patched = onUpdateCard.mock.calls.at(-1)?.[0] as CardInstance;
    expect(patched.tileSize).toEqual({ flow: 208, grid: 152 });

    fireEvent.click(hideSwitches[0]);
    await waitFor(() =>
      expect(ipcMocks.setDesktopIconsHidden).toHaveBeenCalledWith(false),
    );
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

  it("桌面目录原生自发现推送新增项目与外部重命名时实时更新并迁移自定义分区键", async () => {
    let pushChanged:
      | ((payload: {
          shortcuts: Array<{
            name: string;
            path: string;
            kind: string;
            scope: string;
          }>;
          renames: Array<{ oldPath: string; newPath: string }>;
        }) => void)
      | null = null;
    ipcMocks.listDesktopShortcuts.mockResolvedValue([
      {
        name: "旧方案.docx",
        path: "C:\\Users\\Demo\\Desktop\\旧方案.docx",
        kind: "file",
        scope: "user",
      },
    ]);
    ipcMocks.listenDesktopShortcutsChanged.mockImplementation(async (handler) => {
      pushChanged = handler;
      return () => {
        pushChanged = null;
      };
    });

    const onUpdateCard = vi.fn();
    const card: CardInstance = {
      ...baseOrganizerCard,
      pluginConfig: {
        hideSystemIcons: true,
        organizerMode: "custom",
        organizerLayout: {
          areas: [
            {
              id: "area-work",
              name: "工作文档",
              x: 0,
              y: 0,
              width: 220,
              height: 180,
              paths: ["c:\\users\\demo\\desktop\\旧方案.docx"],
            },
          ],
          loose: [],
        },
      },
    };

    render(
      <DesktopOrganizerNativeCard card={card} onUpdateCard={onUpdateCard} />,
    );

    expect(await screen.findByText("旧方案.docx")).toBeInTheDocument();
    await waitFor(() => expect(pushChanged).toBeTypeOf("function"));

    // 模拟桌面外部新增快捷方式、文件夹，同时把旧文档重命名
    await act(async () => {
      pushChanged?.({
        shortcuts: [
          {
            name: "新方案.docx",
            path: "C:\\Users\\Demo\\Desktop\\新方案.docx",
            kind: "file",
            scope: "user",
          },
          {
            name: "项目合集",
            path: "C:\\Users\\Demo\\Desktop\\项目合集",
            kind: "folder",
            scope: "user",
          },
          {
            name: "Cursor",
            path: "C:\\Users\\Demo\\Desktop\\Cursor.lnk",
            kind: "app",
            scope: "user",
          },
        ],
        renames: [
          {
            oldPath: "C:\\Users\\Demo\\Desktop\\旧方案.docx",
            newPath: "C:\\Users\\Demo\\Desktop\\新方案.docx",
          },
        ],
      });
    });

    expect(await screen.findByText("新方案.docx")).toBeInTheDocument();
    expect(screen.getByText("项目合集")).toBeInTheDocument();
    expect(screen.getByText("Cursor")).toBeInTheDocument();
    expect(screen.queryByText("旧方案.docx")).not.toBeInTheDocument();
    // 确认未额外重复调用 listDesktopShortcuts（零重复扫描）
    expect(ipcMocks.listDesktopShortcuts).toHaveBeenCalledTimes(1);
    // 确认自定义分区路径键已自动迁移到新文件名
    await waitFor(() => expect(onUpdateCard).toHaveBeenCalled());
    const lastUpdated = onUpdateCard.mock.calls.at(-1)?.[0] as CardInstance;
    const migratedLayout = lastUpdated.pluginConfig?.organizerLayout as {
      areas: Array<{ paths: string[] }>;
    };
    expect(migratedLayout.areas[0].paths).toEqual([
      "c:\\users\\demo\\desktop\\新方案.docx",
    ]);
  });

  it("桌面卡片标题栏 + 按钮与空白区右键支持原生风格新建文件夹、ShellNew 模板及自定义文件", async () => {
    render(
      <>
        <DeckContextMenuHost />
        <CardContent
          card={baseOrganizerCard}
          plugins={[organizerPlugin]}
          enabledPluginIds={["builtin.desktop-organizer"]}
          dockEdge="right"
          themeTokens={{ "--td-card-bg": "#fff" }}
          layoutLocked={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
      </>,
    );

    await screen.findByText("VSCode");

    // 1. 点击标题栏「+ 新建」按钮弹出包含文件夹、文本文档、系统探测 Word 模板的菜单
    fireEvent.click(screen.getByTestId("organizer-new-button"));
    const menu = await screen.findByTestId("deck-context-menu");
    expect(within(menu).getByText("新建文件夹")).toBeInTheDocument();
    expect(within(menu).getByText("新建文本文档 (.txt)")).toBeInTheDocument();
    expect(within(menu).getByText("新建Word 文档 (.docx)")).toBeInTheDocument();

    // 2. 点击「新建文件夹」：落盘创建后自动弹出即时命名框，输入新名称回车调用 renameLocalPath
    fireEvent.click(within(menu).getByText("新建文件夹"));
    await waitFor(() => {
      expect(ipcMocks.createDesktopItem).toHaveBeenCalledWith({
        templateId: "folder",
      });
    });
    const renameModal = await screen.findByTestId("organizer-create-modal");
    const nameInput = within(renameModal).getByTestId(
      "organizer-create-name-input",
    ) as HTMLInputElement;
    expect(nameInput.value).toBe("新建文件夹");
    fireEvent.change(nameInput, { target: { value: "项目资料" } });
    fireEvent.click(within(renameModal).getByTestId("organizer-create-confirm"));
    await waitFor(() => {
      expect(ipcMocks.renameLocalPath).toHaveBeenCalledWith(
        "C:\\Users\\Me\\Desktop\\新建文件夹",
        "项目资料",
      );
    });

    // 3. 在桌面卡片空白处右键：显示新建菜单与「打开桌面文件夹」，并支持新建自定义扩展名文件
    ipcMocks.createDesktopItem.mockResolvedValueOnce({
      path: "C:\\Users\\Me\\Desktop\\notes.json",
      name: "notes.json",
      isDir: false,
    });
    const organizerRoot = screen.getByText("VSCode").closest("[data-organizer-custom]")!;
    fireEvent.contextMenu(organizerRoot, { clientX: 180, clientY: 220 });
    const blankMenu = await screen.findByTestId("deck-context-menu");
    expect(within(blankMenu).getByText("在资源管理器中打开桌面")).toBeInTheDocument();
    fireEvent.click(within(blankMenu).getByText("新建自定义文件…"));

    const customModal = await screen.findByTestId("organizer-create-modal");
    const customInput = within(customModal).getByTestId(
      "organizer-create-name-input",
    ) as HTMLInputElement;
    fireEvent.change(customInput, { target: { value: "notes.json" } });
    fireEvent.click(within(customModal).getByTestId("organizer-create-confirm"));
    await waitFor(() => {
      expect(ipcMocks.createDesktopItem).toHaveBeenCalledWith({
        templateId: "custom",
        name: "notes.json",
      });
    });
  });

  it("桌面卡片展示最后修改时间（悬停 InfoTip、磁贴流副标题、右键头部）并支持按修改日期排序", async () => {
    const olderMs = new Date(2026, 11, 20, 9, 15).getTime();
    const newerMs = new Date(2026, 11, 21, 10, 35).getTime();
    ipcMocks.listDesktopShortcuts.mockResolvedValue([
      {
        name: "A-旧方案.pdf",
        path: "C:\\Users\\Me\\Desktop\\A-旧方案.pdf",
        kind: "file",
        scope: "user",
        modifiedAtMs: olderMs,
        sizeBytes: 12800,
      },
      {
        name: "B-新笔记.txt",
        path: "C:\\Users\\Me\\Desktop\\B-新笔记.txt",
        kind: "file",
        scope: "user",
        modifiedAtMs: newerMs,
        sizeBytes: 512,
      },
      {
        name: "项目目录",
        path: "C:\\Users\\Me\\Desktop\\项目目录",
        kind: "folder",
        scope: "user",
        modifiedAtMs: newerMs,
      },
    ]);

    const onUpdateCard = vi.fn();
    const renderCard = (card: CardInstance) => (
      <>
        <CardContent
          card={card}
          plugins={[organizerPlugin]}
          enabledPluginIds={["builtin.desktop-organizer"]}
          dockEdge="right"
          themeTokens={{ "--td-card-bg": "#fff" }}
          layoutLocked={false}
          onUpdateCard={onUpdateCard}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
        <DeckContextMenuHost />
      </>
    );

    const { rerender } = render(renderCard(baseOrganizerCard));

    const olderTile = (await screen.findByText("A-旧方案.pdf")).closest("button")!;
    const newerTile = screen.getByText("B-新笔记.txt").closest("button")!;
    const folderTile = screen.getByText("项目目录").closest("button")!;

    // 1. 仿 Windows 原生 InfoTip：文件显示修改日期与大小，文件夹显示修改日期但不显示大小
    expect(olderTile.getAttribute("title")).toContain("修改日期：2026/12/20 09:15");
    expect(olderTile.getAttribute("title")).toContain("大小：12.5 KB");
    expect(folderTile.getAttribute("title")).toContain("修改日期：2026/12/21 10:35");
    expect(folderTile.getAttribute("title")).not.toContain("大小：");

    // 2. 磁贴流副标题直接包含紧凑修改时间
    expect(newerTile.textContent).toContain("10:35");

    // 3. 右键单项菜单头部展示修改时间与大小
    fireEvent.contextMenu(olderTile, { clientX: 120, clientY: 160 });
    const itemMenu = await screen.findByTestId("deck-context-menu");
    expect(within(itemMenu).getByTestId("deck-context-menu-meta")).toHaveTextContent(
      "修改于 2026/12/20 09:15 · 12.5 KB",
    );
    fireEvent.keyDown(document, { key: "Escape" });

    // 4. 空白右键切换「按修改日期排序」，最新修改文件排在前面
    const organizerRoot = olderTile.closest("[data-organizer-custom]")!;
    fireEvent.contextMenu(organizerRoot, { clientX: 180, clientY: 220 });
    const blankMenu = await screen.findByTestId("deck-context-menu");
    fireEvent.click(within(blankMenu).getByText("按修改日期排序"));

    await waitFor(() => {
      expect(onUpdateCard).toHaveBeenCalledWith(
        expect.objectContaining({
          pluginConfig: expect.objectContaining({
            sortBy: "modified",
          }),
        }),
      );
    });

    const updatedCard = onUpdateCard.mock.calls.at(-1)?.[0] as CardInstance;
    rerender(renderCard(updatedCard));

    const fileButtons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('button[data-metro-kind="file"]'),
    );
    expect(fileButtons.map((b) => b.textContent)).toEqual([
      expect.stringContaining("B-新笔记.txt"),
      expect.stringContaining("A-旧方案.pdf"),
    ]);
  });

  it("支持双向拖动复制：外部文件拖入卡片复制到桌面，卡片内文件可发起原生拖出且保护抽屉不失焦", async () => {
    ipcMocks.listDesktopShortcuts.mockResolvedValue([
      {
        name: "回收站",
        path: "shell:::{645FF040-5081-101B-9F08-00AA002F954E}",
        kind: "app",
        scope: "system",
      },
      {
        name: "方案.pdf",
        path: "C:\\Users\\Me\\Desktop\\方案.pdf",
        kind: "file",
        scope: "user",
      },
    ]);
    ipcMocks.copyItemsToDesktop.mockResolvedValue({
      copied: [
        {
          path: "C:\\Users\\Me\\Desktop\\合同.docx",
          name: "合同.docx",
          isDir: false,
        },
      ],
      skipped: [],
      failed: [],
    });

    let resolveDrag: ((val: { dropped: boolean; cancelled: boolean }) => void) | null = null;
    ipcMocks.startDesktopFileDrag.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDrag = resolve;
        }),
    );

    render(
      <DesktopOrganizerNativeCard
        card={baseOrganizerCard}
        onUpdateCard={vi.fn()}
      />,
    );

    const fileTile = (await screen.findByText("方案.pdf")).closest("button")!;
    const recycleTile = screen.getByText("回收站").closest("button")!;

    // 1. 普通文件可拖动复制，系统虚拟应用不可作为文件拖出
    expect(fileTile).toHaveAttribute("draggable", "true");
    expect(recycleTile).toHaveAttribute("draggable", "false");

    // 2. 发起原生拖出期间保护抽屉不失焦，结束后立即释放
    expect(isNativeContextMenuOpen()).toBe(false);
    fireEvent.dragStart(fileTile);
    await waitFor(() => {
      expect(ipcMocks.startDesktopFileDrag).toHaveBeenCalledWith(
        "C:\\Users\\Me\\Desktop\\方案.pdf",
      );
    });
    expect(isNativeContextMenuOpen()).toBe(true);
    await act(async () => {
      resolveDrag?.({ dropped: true, cancelled: false });
    });
    await waitFor(() => {
      expect(isNativeContextMenuOpen()).toBe(false);
    });

    // 3. 模拟外部文件拖到桌面卡片悬停与放下复制到桌面（避开自拖出冷却窗）
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    try {
      await act(async () => {
        window.dispatchEvent(
          new CustomEvent(NATIVE_DRAG_HOVER_EVENT, {
            detail: { cardId: baseOrganizerCard.id },
          }),
        );
      });
      expect(screen.getByTestId("organizer-drop-copy-hint")).toHaveTextContent(
        "松开以复制到桌面",
      );

      await act(async () => {
        window.dispatchEvent(
          new CustomEvent(NATIVE_FILE_DROP_EVENT, {
            detail: {
              cardId: baseOrganizerCard.id,
              items: [
                {
                  path: "D:\\work\\合同.docx",
                  name: "合同.docx",
                  isDir: false,
                  kind: "file",
                },
              ],
            },
          }),
        );
      });

      await waitFor(() => {
        expect(ipcMocks.copyItemsToDesktop).toHaveBeenCalledWith([
          "D:\\work\\合同.docx",
        ]);
      });
      expect(await screen.findByTestId("organizer-copy-notice")).toHaveTextContent(
        "已复制「合同.docx」到桌面",
      );
    } finally {
      vi.restoreAllMocks();
    }
  });
});
