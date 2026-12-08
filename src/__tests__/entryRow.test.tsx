// EntryRow 异构条目样式、CardGalleryModal、PluginCardHost 沙箱与 FloatingOrb 单元测试
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CardGalleryModal } from "../components/CardGalleryModal";
import { EntryRow } from "../components/EntryRow";
import { FloatingOrb } from "../components/FloatingOrb";
import { PluginCardHost } from "../components/PluginCardHost";
import type { LoadedPlugin } from "../shared/ipc";
import type { CardInstance } from "../shared/types";
import type { CardItem } from "../shared/types";

const base = {
  id: "1",
  createdAt: "",
  updatedAt: "",
};

const samplePlugin: LoadedPlugin = {
  manifest: {
    apiVersion: "1.0",
    id: "demo.weather",
    name: "天气插件",
    version: "1.0.0",
    permissions: ["net.fetch"],
    contributes: {
      cardTypes: [
        {
          typeId: "demo.weather.card",
          title: "天气卡片",
          description: "实时展示城市天气",
          entry: "index.html",
          defaultSize: {
            width: 304,
            height: 224,
          },
          configSchema: {
            city: {
              type: "string",
              title: "城市",
              default: "Shanghai",
            },
          },
        },
      ],
    },
  },
  pluginDir: "D:\\Plugins\\demo.weather",
  themes: [],
};

describe("EntryRow heterogeneous styles", () => {
  it("renders tool badge, folder terminal shortcut, and masked vault secret", () => {
    const tool: CardItem = {
      ...base,
      type: "tool",
      title: "Postman.exe",
      toolConfig: {
        path: "D:\\Tools\\Postman.exe",
        subtype: "exe",
      },
    };
    const folder: CardItem = {
      ...base,
      id: "2",
      type: "folder",
      title: "deck-pane",
      targetPath: "D:\\Projects\\deck-pane",
    };
    const vault: CardItem = {
      ...base,
      id: "3",
      type: "vault",
      title: "Prod-HK-01",
      subtitle: "192.168.1.108",
      vaultId: "v1",
    };

    render(
      <div>
        <EntryRow
          item={tool}
          onLaunch={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
        />
        <EntryRow
          item={folder}
          onLaunch={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
        />
        <EntryRow
          item={vault}
          onLaunch={vi.fn()}
          onOpenTerminal={vi.fn()}
          onCopyVault={vi.fn()}
        />
      </div>,
    );

    expect(screen.getByText("EXE")).toBeInTheDocument();
    expect(screen.getByTitle("在终端打开")).toBeInTheDocument();
    expect(screen.getByText(/••••••••/)).toBeInTheDocument();
  });

  it("defaults to double-click open and supports singleClickOpen mode without button bubble", () => {
    const onLaunch = vi.fn();
    const onOpenTerminal = vi.fn();
    const onCopyVault = vi.fn();
    const onRemove = vi.fn();

    const folder: CardItem = {
      ...base,
      id: "folder-1",
      type: "folder",
      title: "deck-pane",
      targetPath: "D:\\Projects\\deck-pane",
    };

    const { rerender } = render(
      <EntryRow
        item={folder}
        onLaunch={onLaunch}
        onOpenTerminal={onOpenTerminal}
        onCopyVault={onCopyVault}
        onRemove={onRemove}
      />,
    );

    const row = screen.getByText("deck-pane");
    fireEvent.click(row);
    expect(onLaunch).not.toHaveBeenCalled();

    fireEvent.doubleClick(row);
    expect(onLaunch).toHaveBeenCalledTimes(1);

    const termBtn = screen.getByTitle("在终端打开");
    fireEvent.doubleClick(termBtn);
    fireEvent.click(termBtn);
    expect(onOpenTerminal).toHaveBeenCalledWith("D:\\Projects\\deck-pane");
    expect(onLaunch).toHaveBeenCalledTimes(1);

    const removeBtn = screen.getByTitle("移除条目");
    fireEvent.doubleClick(removeBtn);
    expect(onLaunch).toHaveBeenCalledTimes(1);

    rerender(
      <EntryRow
        item={folder}
        singleClickOpen={true}
        onLaunch={onLaunch}
        onOpenTerminal={onOpenTerminal}
        onCopyVault={onCopyVault}
        onRemove={onRemove}
      />,
    );

    fireEvent.click(screen.getByText("deck-pane"));
    expect(onLaunch).toHaveBeenCalledTimes(2);
  });
});

describe("CardGalleryModal", () => {
  it("renders built-in and plugin card templates and triggers creation", () => {
    const onCreateCard = vi.fn();
    const onClose = vi.fn();

    render(
      <CardGalleryModal
        open={true}
        plugins={[samplePlugin]}
        enabledPluginIds={["demo.weather"]}
        onCreateCard={onCreateCard}
        onClose={onClose}
      />,
    );

    const modal = screen.getByTestId("card-gallery-modal");
    expect(modal).toHaveAttribute("data-hit-region", "modal");
    expect(screen.getByText("通用容器")).toBeInTheDocument();
    expect(screen.getByText("天气卡片")).toBeInTheDocument();

    fireEvent.click(screen.getByText("天气卡片"));
    expect(onCreateCard).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "plugin",
        pluginTypeId: "demo.weather.card",
      }),
    );
  });
});

describe("PluginCardHost", () => {
  it("renders sandboxed iframe with allow-scripts only and catches ErrorBoundary errors", () => {
    const pluginCard: CardInstance = {
      id: "card-plugin-1",
      kind: "plugin",
      title: "天气卡片",
      pluginTypeId: "demo.weather.card",
      pluginConfig: { city: "Beijing" },
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: {
        xPct: 0.5,
        yPct: 0.2,
        width: 304,
        height: 224,
      },
      drawerOrder: 0,
    };

    render(
      <PluginCardHost
        card={pluginCard}
        plugin={samplePlugin}
        dockEdge="right"
        themeTokens={{ "--td-card-bg": "#fff" }}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    const iframe = screen.getByTitle("插件卡片-天气卡片");
    expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
  });

  it("renders ErrorBoundary fallback when plugin body throws", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const brokenCard: CardInstance = {
      id: "card-plugin-err",
      kind: "plugin",
      title: "异常插件",
      pluginTypeId: "demo.weather.card",
      items: [],
      hidden: false,
      pinnedInDrawer: false,
      desktopLayout: {
        xPct: 0.5,
        yPct: 0.2,
        width: 304,
        height: 224,
      },
      drawerOrder: 0,
    };

    render(
      <PluginCardHost
        card={brokenCard}
        plugin={samplePlugin}
        dockEdge="right"
        themeTokens={{}}
        layoutLocked={false}
        forceThrowForTest={true}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    expect(screen.getByText(/插件卡片渲染异常/)).toBeInTheDocument();
    spy.mockRestore();
  });
});

describe("FloatingOrb", () => {
  it("shows 4 radial action buttons on hover with data-hit-region=orb", () => {
    render(
      <FloatingOrb
        xPct={0.9}
        yPct={0.8}
        onMove={vi.fn()}
        onMoveEnd={vi.fn()}
        onNewCard={vi.fn()}
        onCycleTheme={vi.fn()}
        onAlignDesktop={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    const orb = screen.getByTestId("floating-orb");
    expect(orb).toHaveAttribute("data-hit-region", "orb");

    fireEvent.mouseEnter(orb);
    expect(screen.getByTestId("floating-orb-tooltip")).toBeInTheDocument();
    expect(screen.getByTestId("orb-action-new-card")).toHaveAttribute(
      "aria-label",
      "新建卡片",
    );
    expect(screen.getByTestId("orb-action-cycle-theme")).toHaveAttribute(
      "aria-label",
      "切换主题外观",
    );
    expect(screen.getByTestId("orb-action-align-desktop")).toHaveAttribute(
      "aria-label",
      "重排紧凑布局",
    );
    expect(screen.getByTestId("orb-action-toggle-hide-all")).toHaveAttribute(
      "aria-label",
      "隐藏卡片显示桌面",
    );
    expect(screen.getByTestId("orb-action-open-settings")).toHaveAttribute(
      "aria-label",
      "设置与插件中心",
    );
  });
});
