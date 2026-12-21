// 发现页：筛选、搜索、安装、错误态与权限升级确认
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginMarketPanel } from "../components/PluginMarketPanel";

const marketMocks = vi.hoisted(() => ({
  pluginMarketIndex: vi.fn(),
  installPlugin: vi.fn(),
  cancelPluginInstall: vi.fn(async () => true),
  checkPluginUpdates: vi.fn(async (): Promise<unknown[]> => []),
  pluginMarketDetail: vi.fn(async () => ""),
  appVersion: vi.fn(async () => "1.0.0"),
  listenPluginInstallProgress: vi.fn(async () => () => {}),
  listenPluginsChanged: vi.fn(async () => () => {}),
}));

vi.mock("../shared/ipc", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../shared/ipc");
  return {
    ...actual,
    pluginMarketIndex: marketMocks.pluginMarketIndex,
    installPlugin: marketMocks.installPlugin,
    cancelPluginInstall: marketMocks.cancelPluginInstall,
    checkPluginUpdates: marketMocks.checkPluginUpdates,
    listenPluginInstallProgress: marketMocks.listenPluginInstallProgress,
    listenPluginsChanged: marketMocks.listenPluginsChanged,
    appVersion: marketMocks.appVersion,
    pluginMarketDetail: marketMocks.pluginMarketDetail,
  };
});

function payload(plugins: unknown[]) {
  return {
    schemaVersion: 1,
    format: 1,
    source: "network" as const,
    fetchedAt: "2026-12-10T08:00:00.000Z",
    stale: false,
    index: {
      format: 1,
      generatedAt: "2026-12-10T08:00:00.000Z",
      tags: [
        { id: "theme", title: { zh: "主题与外观", en: "Themes" } },
        { id: "tools", title: { zh: "工具", en: "Tools" } },
      ],
      plugins,
    },
  };
}

const themePlugin = {
  name: "@deckpane/themes-atelier",
  pluginId: "custom.atelier-themes",
  title: { zh: "质感美学主题集", en: "Atelier Themes" },
  description: { zh: "四套质感主题", en: "Four themes" },
  capabilities: ["theme"],
  tags: ["theme", "dark"],
  defaultVersion: "1.0.0",
  versions: [
    {
      version: "1.0.0",
      integrity: "sha512-abc",
      tarball: "https://example.com/a.tgz",
      permissions: [],
    },
  ],
};

const cardPlugin = {
  name: "@deckpane/plugin-commands",
  pluginId: "builtin.commands",
  title: { zh: "快捷命令台", en: "Quick Commands" },
  description: { zh: "一键执行预设命令", en: "Run commands" },
  capabilities: ["card"],
  tags: ["tools"],
  defaultVersion: "1.0.0",
  versions: [
    {
      version: "1.0.0",
      integrity: "sha512-def",
      tarball: "https://example.com/b.tgz",
      permissions: ["shell.launch"],
    },
  ],
};

function renderPanel(overrides: Partial<Parameters<typeof PluginMarketPanel>[0]> = {}) {
  const onPluginsChanged = vi.fn(async () => {});
  render(
    <PluginMarketPanel
      installedIds={[]}
      installedVersions={{}}
      onPluginsChanged={onPluginsChanged}
      {...overrides}
    />,
  );
  return { onPluginsChanged };
}

describe("PluginMarketPanel 发现页", () => {
  beforeEach(() => {
    marketMocks.pluginMarketIndex.mockResolvedValue(
      payload([themePlugin, cardPlugin]),
    );
    marketMocks.installPlugin.mockResolvedValue({
      pluginId: "custom.atelier-themes",
      version: "1.0.0",
      path: "/plugins/custom.atelier-themes",
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("渲染索引里的插件并带上能力与标签", async () => {
    renderPanel();
    expect(await screen.findByText("质感美学主题集")).toBeInTheDocument();
    expect(screen.getByText("快捷命令台")).toBeInTheDocument();
    // 能力 Tab 与行内能力徽标都会出现「主题」，用 getAllByText 断言两边都在
    expect(screen.getAllByText("主题").length).toBeGreaterThan(1);
    expect(screen.getAllByText("卡片").length).toBeGreaterThan(0);
  });

  it("能力 Tab 只保留对应类型的插件", async () => {
    renderPanel();
    await screen.findByText("质感美学主题集");
    fireEvent.click(screen.getByRole("button", { name: "主题" }));
    expect(screen.getByText("质感美学主题集")).toBeInTheDocument();
    expect(screen.queryByText("快捷命令台")).toBeNull();
  });

  it("搜索按标题过滤", async () => {
    renderPanel();
    await screen.findByText("质感美学主题集");
    fireEvent.change(screen.getByPlaceholderText("搜索插件、作者或标签"), {
      target: { value: "命令" },
    });
    expect(screen.queryByText("质感美学主题集")).toBeNull();
    expect(screen.getByText("快捷命令台")).toBeInTheDocument();
  });

  it("点安装调用 install_plugin，并在完成后通知外部刷新", async () => {
    const { onPluginsChanged } = renderPanel();
    await screen.findByText("质感美学主题集");
    fireEvent.click(screen.getByTestId("plugin-install-@deckpane/themes-atelier"));
    await waitFor(() =>
      expect(marketMocks.installPlugin).toHaveBeenCalledWith(
        "@deckpane/themes-atelier",
        undefined,
        false,
      ),
    );
    await waitFor(() => expect(onPluginsChanged).toHaveBeenCalled());
    // 装完按钮立刻变「重新安装」：不能等外部刷新才更新，否则用户会以为没装上
    await waitFor(() =>
      expect(
        screen.getByTestId("plugin-install-@deckpane/themes-atelier"),
      ).toHaveTextContent("重新安装"),
    );
  });

  it("已安装且版本相同的插件显示“重新安装”，有新版显示“更新”", async () => {
    renderPanel({
      installedIds: ["custom.atelier-themes", "builtin.commands"],
      installedVersions: {
        "custom.atelier-themes": "1.0.0",
        "builtin.commands": "0.9.0",
      },
    });
    await screen.findByText("质感美学主题集");
    expect(screen.getByText("重新安装")).toBeInTheDocument();
    expect(screen.getByText("更新")).toBeInTheDocument();
  });

  it("索引缺少 defaultVersion 时用 versions 里的版本兜底，不显示光秃秃的 v-", async () => {
    marketMocks.pluginMarketIndex.mockResolvedValue(
      payload([
        {
          name: "@deckpane/plugin-commands",
          pluginId: "builtin.commands",
          title: { zh: "快捷命令台" },
          capabilities: ["card"],
          tags: [],
          versions: [
            {
              version: "1.2.3",
              integrity: "sha512-abc",
              tarball: "https://example.com/a.tgz",
            },
          ],
        },
      ]),
    );
    renderPanel();
    await screen.findByText("快捷命令台");
    expect(screen.getByText("v1.2.3")).toBeInTheDocument();
    expect(screen.queryByText("v-")).not.toBeInTheDocument();
  });
  it("权限升级错误会转成确认框，确认后带 acceptPermissions 重试", async () => {
    marketMocks.installPlugin
      .mockRejectedValueOnce({
        code: "E_PERMISSIONS",
        message: "新版本申请了额外权限，需要你确认后才会安装",
        detail: "新增权限：net.fetch",
        retryable: false,
      })
      .mockResolvedValueOnce({
        pluginId: "custom.atelier-themes",
        version: "1.0.0",
        path: "/plugins/x",
      });
    renderPanel();
    await screen.findByText("质感美学主题集");
    fireEvent.click(screen.getByTestId("plugin-install-@deckpane/themes-atelier"));
    expect(await screen.findByText("该版本申请了额外权限")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("plugin-permission-accept"));
    await waitFor(() =>
      expect(marketMocks.installPlugin).toHaveBeenLastCalledWith(
        "@deckpane/themes-atelier",
        undefined,
        true,
      ),
    );
  });

  it("打开发现页就强制拉取一次，并把刷新入口放在顶部", async () => {
    renderPanel();
    await screen.findByText("质感美学主题集");
    expect(marketMocks.pluginMarketIndex).toHaveBeenCalledWith(true);
    expect(screen.getByTestId("plugin-index-refresh")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("plugin-index-refresh"));
    await waitFor(() =>
      expect(marketMocks.pluginMarketIndex).toHaveBeenCalledTimes(2),
    );
  });
  it("索引拉取失败时给可重试的错误态", async () => {
    marketMocks.pluginMarketIndex.mockRejectedValueOnce({
      code: "E_NETWORK",
      message: "拉取插件索引失败，请检查网络",
      retryable: true,
    });
    renderPanel();
    expect(
      await screen.findByText("拉取插件索引失败，请检查网络"),
    ).toBeInTheDocument();
    expect(screen.getByText("重试")).toBeInTheDocument();
  });

  it("未知能力值降级为“不支持”而不是崩", async () => {
    marketMocks.pluginMarketIndex.mockResolvedValue(
      payload([{ ...themePlugin, capabilities: ["widget"] }]),
    );
    renderPanel();
    await screen.findByText("质感美学主题集");
    expect(screen.getByText("不支持")).toBeInTheDocument();
  });

  it("检查更新返回 null 时不能把整页炸掉（降级为空列表）", async () => {
    // 真实场景：命令被限制/桥接层异常时可能拿到 null 而不是 []
    // @ts-expect-error 故意模拟后端返回 null 的异常情况
    marketMocks.checkPluginUpdates.mockResolvedValueOnce(null);
    renderPanel();
    expect(await screen.findByText("质感美学主题集")).toBeInTheDocument();
    expect(screen.queryByTestId("plugin-updates-banner")).toBeNull();
  });

  it("展开时按需拉取作者说明并渲染标题与列表", async () => {
    marketMocks.pluginMarketDetail.mockResolvedValue(
      "# 质感美学\n\n- 四套主题\n- 支持高对比\n",
    );
    renderPanel();
    await screen.findByText("质感美学主题集");
    // 未展开前不该发请求
    expect(marketMocks.pluginMarketDetail).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("质感美学主题集"));
    const body = await screen.findByTestId("plugin-detail-body");
    expect(body).toHaveTextContent("质感美学");
    expect(body).toHaveTextContent("四套主题");
    expect(marketMocks.pluginMarketDetail).toHaveBeenCalledWith(
      "@deckpane/themes-atelier",
      "1.0.0",
    );
  });

  it("说明拉取失败时给出「作者没有提供说明」而不是空白", async () => {
    marketMocks.pluginMarketDetail.mockRejectedValue({
      code: "E_NOT_FOUND",
      message: "该插件没有提供说明文件",
    });
    renderPanel();
    await screen.findByText("质感美学主题集");
    fireEvent.click(screen.getByText("质感美学主题集"));
    const error = await screen.findByTestId("plugin-detail-error");
    expect(error).toHaveTextContent("该插件没有提供说明文件");
  });

  it("错误码会补上用户能看懂的标题与建议", async () => {
    marketMocks.pluginMarketIndex.mockRejectedValueOnce({
      code: "E_INTEGRITY",
      message: "插件包校验失败，已中止安装",
      retryable: true,
    });
    renderPanel();
    expect(await screen.findByText("安装包校验失败")).toBeInTheDocument();
    expect(screen.getByText(/未写入任何文件/)).toBeInTheDocument();
  });

  it("宿主要求不满足时灰显并禁止安装", async () => {
    marketMocks.appVersion.mockResolvedValue("0.9.0");
    marketMocks.pluginMarketIndex.mockResolvedValue(
      payload([{ ...themePlugin, hostRequires: ">=1.0.0" }]),
    );
    renderPanel();
    await screen.findByText("质感美学主题集");
    expect(screen.getByText("版本不兼容")).toBeInTheDocument();
    expect(screen.getByText("需要 >=1.0.0")).toBeInTheDocument();
    expect(
      screen.queryByTestId("plugin-install-@deckpane/themes-atelier"),
    ).toBeNull();
  });

  it("已下架的插件不可安装", async () => {
    marketMocks.pluginMarketIndex.mockResolvedValue(
      payload([{ ...themePlugin, yanked: true, yankedReason: "存在安全问题" }]),
    );
    renderPanel();
    await screen.findByText("质感美学主题集");
    expect(screen.getByText("已下架")).toBeInTheDocument();
    expect(screen.getByText("不可安装")).toBeInTheDocument();
  });

  it("仅在 hasBusContract 为 true 的插件上显示消息总线徽章", async () => {
    marketMocks.pluginMarketIndex.mockResolvedValue(
      payload([
        themePlugin,
        { ...cardPlugin, hasBusContract: true },
      ]),
    );
    renderPanel();
    await screen.findByText("快捷命令台");
    expect(screen.getAllByTestId("bus-badge")).toHaveLength(1);
  });
});