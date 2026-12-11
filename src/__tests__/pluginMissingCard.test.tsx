// 灰卡：卡片依赖的插件未安装时，渲染"插件已卸载"占位并给出两个出口
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CardContent } from "../components/CardContent";
import type { CardInstance } from "../shared/types";

const openSettingsWindow = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn((p: string) => `asset://localhost/${p}`),
}));
vi.mock("../shared/ipc", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../shared/ipc");
  return { ...actual, openSettingsWindow: (tab?: string) => openSettingsWindow(tab) };
});

const card: CardInstance = {
  id: "c-clip",
  kind: "plugin",
  title: "剪贴板历史",
  pluginTypeId: "clipboard-history",
  pluginConfig: { pinned: true },
  items: [],
  hidden: false,
  pinnedInDrawer: false,
  desktopLayout: { xPct: 0.1, yPct: 0.1, width: 280, height: 280 },
  drawerOrder: 0,
};

function renderCard(overrides: Partial<Parameters<typeof CardContent>[0]> = {}) {
  const onDeleteCard = vi.fn();
  const utils = render(
    <CardContent
      card={card}
      plugins={[]}
      dockEdge="right"
      themeTokens={{}}
      layoutLocked
      onUpdateCard={vi.fn()}
      onUpdateLayout={vi.fn()}
      onDeleteCard={onDeleteCard}
      {...overrides}
    />,
  );
  return { ...utils, onDeleteCard };
}

describe("插件缺失时的灰卡", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("插件未安装时显示占位文案，而不是空白 iframe", () => {
    renderCard();
    expect(screen.getByText("插件已卸载")).toBeInTheDocument();
    expect(screen.getByText(/clipboard-history/)).toBeInTheDocument();
  });

  it("点“去市场”打开设置窗的插件管理页", () => {
    renderCard();
    fireEvent.click(screen.getByTestId("plugin-missing-market-c-clip"));
    expect(openSettingsWindow).toHaveBeenCalledWith("plugins");
  });

  it("点“删除卡片”把卡片 id 交给宿主删除", () => {
    const { onDeleteCard } = renderCard();
    fireEvent.click(screen.getByTestId("plugin-missing-delete-c-clip"));
    expect(onDeleteCard).toHaveBeenCalledWith("c-clip");
  });

  it("插件存在且启用时不显示灰卡", () => {
    renderCard({
      plugins: [
        {
          manifest: {
            apiVersion: "1.0",
            id: "builtin.clipboard",
            name: "剪贴板历史",
            version: "1.0.0",
            permissions: ["clipboard.read"],
            contributes: {
              cardTypes: [
                {
                  typeId: "clipboard-history",
                  title: "剪贴板历史",
                  entry: "dist/index.html",
                  defaultSize: { width: 300, height: 320 },
                },
              ],
            },
          },
          pluginDir: "/plugins/builtin.clipboard",
          themes: [],
        } as never,
      ],
      enabledPluginIds: ["builtin.clipboard"],
    });
    expect(screen.queryByText("插件已卸载")).toBeNull();
  });
});
