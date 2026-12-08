// LayoutHistoryPanel 组件单元测试：左侧历史记录列表、右侧比例微缩图预览、收藏/删除/恢复/清空交互
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LayoutHistoryPanel } from "../components/LayoutHistoryPanel";
import type { CardInstance, LayoutHistoryEntry } from "../shared/types";

const SAMPLE_CARDS: CardInstance[] = [
  {
    id: "card-1",
    kind: "container",
    title: "开发工具",
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 280 },
    drawerOrder: 0,
  },
];

const SAMPLE_HISTORY: LayoutHistoryEntry[] = [
  {
    id: "lh-1",
    createdAt: "2026-12-03T06:00:00.000Z",
    updatedAt: "2026-12-03T06:00:00.000Z",
    reason: "compact_bento",
    label: "重排紧凑布局前",
    viewport: { width: 1920, height: 1080 },
    cards: [
      {
        cardId: "card-1",
        title: "开发工具",
        kind: "container",
        hidden: false,
        collapsed: false,
        drawerOrder: 0,
        desktopLayout: { xPct: 0.05, yPct: 0.08, width: 480, height: 416 },
      },
    ],
  },
  {
    id: "lh-2",
    createdAt: "2026-12-03T05:50:00.000Z",
    updatedAt: "2026-12-03T05:50:00.000Z",
    reason: "manual_drag",
    label: "手动拖拽前",
    pinned: true,
    viewport: { width: 1920, height: 1080 },
    cards: [
      {
        cardId: "card-1",
        title: "开发工具",
        kind: "container",
        hidden: false,
        collapsed: true,
        drawerOrder: 0,
        desktopLayout: { xPct: 0.4, yPct: 0.25, width: 320, height: 280 },
      },
      {
        cardId: "card-deleted",
        title: "已删旧卡",
        kind: "notes",
        hidden: false,
        drawerOrder: 1,
        desktopLayout: { xPct: 0.7, yPct: 0.3, width: 300, height: 240 },
      },
    ],
  },
];

describe("LayoutHistoryPanel", () => {
  afterEach(() => {
    cleanup();
  });

  it("缩略图按显式页码显示卡片", () => {
    const entry = { ...SAMPLE_HISTORY[0], pageCount: 2, cards: [{ ...SAMPLE_HISTORY[0].cards[0], desktopLayout: { ...SAMPLE_HISTORY[0].cards[0].desktopLayout, page: 1, xPct: 0.4 } }] };
    render(<LayoutHistoryPanel history={[entry]} cards={SAMPLE_CARDS} onRestoreSnapshot={vi.fn()} onSaveManualSnapshot={vi.fn()} onDeleteSnapshot={vi.fn()} onTogglePinSnapshot={vi.fn()} onClearUnpinned={vi.fn()} />);
    expect(screen.getByTestId("layout-history-minimap")).not.toHaveTextContent("开发工具");
    fireEvent.click(screen.getByTestId("layout-history-dot-1"));
    expect(screen.getByTestId("layout-history-minimap")).toHaveTextContent("开发工具");
  });

  it("支持左侧选择历史记录并在右侧按比例微缩图预览，支持恢复、删除、收藏与保存", () => {
    const onRestoreSnapshot = vi.fn();
    const onSaveManualSnapshot = vi.fn();
    const onDeleteSnapshot = vi.fn();
    const onTogglePinSnapshot = vi.fn();
    const onClearUnpinned = vi.fn();

    render(
      <LayoutHistoryPanel
        history={SAMPLE_HISTORY}
        cards={SAMPLE_CARDS}
        onRestoreSnapshot={onRestoreSnapshot}
        onSaveManualSnapshot={onSaveManualSnapshot}
        onDeleteSnapshot={onDeleteSnapshot}
        onTogglePinSnapshot={onTogglePinSnapshot}
        onClearUnpinned={onClearUnpinned}
      />,
    );

    const preview = screen.getByTestId("layout-history-preview");
    const minimap = screen.getByTestId("layout-history-minimap");
    expect(preview).toHaveTextContent("重排紧凑布局前");
    expect(minimap).toHaveTextContent("开发工具");
    expect(minimap).not.toHaveTextContent("已删旧卡");

    // 点击左侧第二条记录，右侧微缩图切换为该布局
    fireEvent.click(screen.getByTestId("layout-history-item-lh-2"));
    expect(preview).toHaveTextContent("手动拖拽前");
    expect(minimap).toHaveTextContent("已删旧卡");
    expect(minimap).toHaveTextContent("已折叠");

    fireEvent.click(screen.getByRole("button", { name: "恢复此布局" }));
    expect(onRestoreSnapshot).toHaveBeenCalledWith(SAMPLE_HISTORY[1]);

    fireEvent.click(screen.getByRole("button", { name: "删除此记录" }));
    expect(onDeleteSnapshot).toHaveBeenCalledWith("lh-2");

    fireEvent.click(screen.getByRole("button", { name: "保存当前布局" }));
    expect(onSaveManualSnapshot).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "清空未收藏" }));
    expect(onClearUnpinned).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "取消收藏记录" }));
    expect(onTogglePinSnapshot).toHaveBeenCalledWith("lh-2");
  });

  it("无记录时展示空状态文案且清空按钮禁用", () => {
    render(
      <LayoutHistoryPanel
        history={[]}
        cards={SAMPLE_CARDS}
        onRestoreSnapshot={vi.fn()}
        onSaveManualSnapshot={vi.fn()}
        onDeleteSnapshot={vi.fn()}
        onTogglePinSnapshot={vi.fn()}
        onClearUnpinned={vi.fn()}
      />,
    );

    expect(screen.getByText(/暂无布局记录/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "清空未收藏" })).toBeDisabled();
  });
});
