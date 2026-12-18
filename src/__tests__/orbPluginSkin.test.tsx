import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OrbPluginSkin } from "../components/orb/OrbPluginSkin";
import {
  AUTO_ORB_SKIN_ID,
  BUILTIN_ORB_SKIN_ID,
  formatPadded,
  resolveOrbSkinId,
  resolvePageAttr,
  skinRootClass,
  type OrbSkinAssets,
  type OrbSkinData,
} from "../shared/orbSkin";
import { pageThumbnails } from "../shared/pageThumbs";

const pages = pageThumbnails(
  [
    [{ x: 0, y: 0, width: 200, height: 120 }],
    [{ x: 0, y: 0, width: 120, height: 120 }],
  ],
  { width: 100, height: 62 },
);

const data: OrbSkinData = {
  pages: [
    { index: 0, name: "开发工作区", cardCount: 3, thumb: pages[0] },
    { index: 1, name: "临时工作区", cardCount: 1, thumb: pages[1] },
  ],
  currentPage: 0,
  explicitPages: 2,
  allCardsHidden: false,
};

const skin: OrbSkinAssets = {
  id: "demo.orb",
  name: "演示皮肤",
  html: `
    <div class="demo">
      <button data-orb="drag" class="ball"></button>
      <div data-orb="panel">
        <div data-orb="actions">
          <button data-action="new-card"></button>
        </div>
        <div data-orb="pager">
          <button data-pager="next"></button>
          <button data-pager="add"></button>
        </div>
        <div data-orb="stage">
          <template data-orb-repeat="pages">
            <div data-orb="page-card">
              <span data-orb-value="page-index" data-format="padded"></span>
              <div data-orb-value="thumbnail"></div>
              <span data-orb-value="page-name"></span>
            </div>
          </template>
        </div>
        <div data-orb-value="dots"></div>
        <span data-orb-value="page-badge"></span>
      </div>
    </div>
  `,
  css: ".td-orb-skin-demo-orb .ball { width: 56px; height: 56px; }",
  tokens: {},
};

function renderSkin(overrides: Partial<Parameters<typeof OrbPluginSkin>[0]> = {}) {
  return render(
    <OrbPluginSkin
      skin={skin}
      xPct={0.8}
      yPct={0.8}
      data={data}
      onMove={() => {}}
      onMoveEnd={() => {}}
      onPageChange={() => {}}
      onAddPage={() => {}}
      onRemovePage={() => {}}
      onAction={() => {}}
      {...overrides}
    />,
  );
}

describe("悬浮球皮肤契约工具", () => {
  it("skinRootClass 把插件 id 转成安全的 CSS 前缀", () => {
    expect(skinRootClass("deckpane.orb-radial")).toBe("td-orb-skin-deckpane-orb-radial");
    expect(skinRootClass("Demo Orb")).toBe("td-orb-skin-demo-orb");
  });

  it("formatPadded 补零", () => {
    expect(formatPadded(1)).toBe("01");
    expect(formatPadded(12)).toBe("12");
  });

  it("resolvePageAttr 支持 current/next/数字并夹取范围", () => {
    expect(resolvePageAttr(null, 1, 3)).toBe(1);
    expect(resolvePageAttr("next", 0, 3)).toBe(1);
    expect(resolvePageAttr("next", 2, 3)).toBe(2);
    expect(resolvePageAttr("0", 2, 3)).toBe(0);
    expect(resolvePageAttr("9", 0, 3)).toBe(2);
  });

  it("resolveOrbSkinId 处理跟随主题、旧值与未安装插件", () => {
    expect(resolveOrbSkinId(AUTO_ORB_SKIN_ID, [])).toBe(AUTO_ORB_SKIN_ID);
    expect(resolveOrbSkinId(undefined, [])).toBe(BUILTIN_ORB_SKIN_ID);
    expect(resolveOrbSkinId("stack", [])).toBe(BUILTIN_ORB_SKIN_ID);
    // radial-stack 映射到市场插件 id，未安装则回退内置
    expect(resolveOrbSkinId("radial-stack", [])).toBe(BUILTIN_ORB_SKIN_ID);
    expect(resolveOrbSkinId("radial-stack", ["deckpane.orb-radial"])).toBe("deckpane.orb-radial");
    expect(resolveOrbSkinId("demo.orb", ["demo.orb"])).toBe("demo.orb");
  });
});

describe("插件悬浮球渲染", () => {
  it("展开后按 repeat 模板为每页渲染一张卡，并写入页名与缩略图", async () => {
    renderSkin();
    fireEvent.mouseEnter(screen.getByTestId("orb-plugin-skin"));

    const root = screen.getByTestId("orb-plugin-skin-root");
    await waitFor(() => expect(root.querySelectorAll('[data-orb="page-card"]')).toHaveLength(2));
    expect(root.textContent).toContain("开发工作区");
    expect(root.textContent).toContain("临时工作区");
    expect(root.textContent).toContain("01");
    expect(root.querySelectorAll('[data-orb-value="thumbnail"] svg')).toHaveLength(2);
  });

  it("点击页卡切换页面，点击动作与翻页按钮回调宿主", async () => {
    const onPageChange = vi.fn();
    const onAddPage = vi.fn();
    const onAction = vi.fn();
    renderSkin({ onPageChange, onAddPage, onAction });
    fireEvent.mouseEnter(screen.getByTestId("orb-plugin-skin"));
    const root = screen.getByTestId("orb-plugin-skin-root");

    await waitFor(() => expect(root.querySelectorAll('[data-orb="page-card"]')).toHaveLength(2));
    fireEvent.click(root.querySelectorAll('[data-orb="page-card"]')[1]);
    expect(onPageChange).toHaveBeenCalledWith(1);

    fireEvent.click(root.querySelector('[data-action="new-card"]')!);
    expect(onAction).toHaveBeenCalledWith("new-card");

    fireEvent.click(root.querySelector('[data-pager="add"]')!);
    expect(onAddPage).toHaveBeenCalled();
  });

  it("值节点写入当前页/总页数，dots 渲染可点击页码", async () => {
    const onPageChange = vi.fn();
    renderSkin({ onPageChange });
    fireEvent.mouseEnter(screen.getByTestId("orb-plugin-skin"));

    const root = screen.getByTestId("orb-plugin-skin-root");
    await waitFor(() => expect(root.textContent).toContain("1/2"));
    const dots = root.querySelectorAll("[data-orb-dot]");
    expect(dots).toHaveLength(2);
    fireEvent.click(dots[1]);
    expect(onPageChange).toHaveBeenCalledWith(1);
  });

  it("沙箱节点带 hit-region，装饰节点不带", async () => {
    renderSkin();
    fireEvent.mouseEnter(screen.getByTestId("orb-plugin-skin"));
    const root = screen.getByTestId("orb-plugin-skin-root");

    expect(root.querySelector('[data-orb="drag"]')!.getAttribute("data-hit-region")).toBe("orb");
    expect(root.querySelector('[data-orb="panel"]')!.getAttribute("data-hit-region")).toBe("modal");
    expect(root.querySelector('.demo')!.getAttribute("data-hit-region")).toBeNull();
  });

  it("没有模板时渲染空根节点，不抛错", () => {
    renderSkin({ skin: { ...skin, html: "" } });
    const root = screen.getByTestId("orb-plugin-skin-root");
    expect(root.innerHTML).toBe("");
  });

  it("已删除的 align-desktop 动作不再被宿主触发或纠偏", () => {
    const onAction = vi.fn();
    renderSkin({
      onAction,
      skin: {
        ...skin,
        html: `
          <div data-orb="panel">
            <div data-orb="actions">
              <button data-action="align-desktop" title="重排紧凑布局"></button>
            </div>
          </div>
        `,
      },
    });
    const root = screen.getByTestId("orb-plugin-skin-root");
    const alignBtn = root.querySelector('[data-action="align-desktop"]');
    expect(alignBtn?.getAttribute("title")).toBe("重排紧凑布局");
    fireEvent.click(alignBtn!);
    expect(onAction).not.toHaveBeenCalled();
  });

  it("拖拽中窗口失焦会取消本次位置，下一次拖拽仍从原位置起算", () => {
    const onMoveEnd = vi.fn();
    const onDragStateChange = vi.fn();
    renderSkin({ onMoveEnd, onDragStateChange });
    const root = screen.getByTestId("orb-plugin-skin");
    const handle = root.querySelector('[data-orb="drag"]') as HTMLElement;
    const pointerEvent = (
      type: string,
      clientX: number,
      clientY: number,
    ) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { clientX, clientY, button: 0, pointerId: 1 });
      return event;
    };

    // 第一次拖拽：移动后窗口失焦，取消并回到原位置
    fireEvent(handle, pointerEvent("pointerdown", 100, 100));
    fireEvent(window, pointerEvent("pointermove", 160, 140));
    fireEvent(window, new Event("blur"));
    expect(onDragStateChange).toHaveBeenLastCalledWith(false);
    expect(onMoveEnd).not.toHaveBeenCalled();

    // 第二次拖拽：应基于原 xPct/yPct，而不是上一次被取消的拖拽位置
    const width = Math.max(window.innerWidth, 320);
    const height = Math.max(window.innerHeight, 240);
    fireEvent(handle, pointerEvent("pointerdown", 300, 300));
    fireEvent(window, pointerEvent("pointermove", 310, 306));
    fireEvent(window, pointerEvent("pointerup", 310, 306));

    expect(onMoveEnd).toHaveBeenCalledTimes(1);
    const [xPct, yPct] = onMoveEnd.mock.calls[0];
    expect(xPct).toBeCloseTo((Math.min(width - 24, Math.max(24, 0.8 * width)) + 10) / width, 3);
    expect(yPct).toBeCloseTo((Math.min(height - 24, Math.max(24, 0.8 * height)) + 6) / height, 3);
  });
});
