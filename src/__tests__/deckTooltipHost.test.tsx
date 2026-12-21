// DeckTooltipHost 主题化功能提示宿主测试：拦截原生 title 避免丑陋白底方框、按主题呈现并在移出后无损还原 title
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DeckTooltipHost } from "../components/DeckTooltipHost";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("DeckTooltipHost 全局主题化提示浮层", () => {
  it("悬停带 title 按钮时暂存原生 title、展示主题化提示条并在移出后恢复 title", () => {
    vi.useFakeTimers();
    render(
      <div>
        <button type="button" title="点击执行：npm login">
          npm登录
        </button>
        <DeckTooltipHost />
      </div>,
    );

    const btn = screen.getByRole("button", { name: "npm登录" });
    btn.getBoundingClientRect = () =>
      ({ left: 100, top: 200, right: 200, bottom: 230, width: 100, height: 30 }) as DOMRect;

    fireEvent.mouseOver(btn);
    expect(btn).not.toHaveAttribute("title");

    act(() => {
      vi.advanceTimersByTime(240);
    });

    const tip = screen.getByTestId("deck-tooltip");
    expect(tip).toBeInTheDocument();
    expect(tip).toHaveTextContent("点击执行");
    expect(tip).toHaveTextContent("npm login");
    expect(tip.className).toContain("td-modal-surface");
    expect(tip.className).toContain("pointer-events-none");

    fireEvent.mouseOut(btn, { relatedTarget: document.body });
    expect(screen.queryByTestId("deck-tooltip")).not.toBeInTheDocument();
    expect(btn).toHaveAttribute("title", "点击执行：npm login");
  });

  it("忽略 svg 与 iframe 的 title，且点击按下时立即收起提示", () => {
    vi.useFakeTimers();
    render(
      <div>
        <button type="button" title="卡片选项">
          选项
        </button>
        <iframe title="内置插件卡片" />
        <DeckTooltipHost />
      </div>,
    );

    const iframe = screen.getByTitle("内置插件卡片");
    fireEvent.mouseOver(iframe);
    act(() => {
      vi.advanceTimersByTime(260);
    });
    expect(screen.queryByTestId("deck-tooltip")).not.toBeInTheDocument();
    expect(iframe).toHaveAttribute("title", "内置插件卡片");

    const btn = screen.getByRole("button", { name: "选项" });
    btn.getBoundingClientRect = () =>
      ({ left: 100, top: 20, right: 132, bottom: 44, width: 32, height: 24 }) as DOMRect;
    fireEvent.mouseOver(btn);
    act(() => {
      vi.advanceTimersByTime(240);
    });
    expect(screen.getByTestId("deck-tooltip")).toHaveTextContent("卡片选项");

    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("deck-tooltip")).not.toBeInTheDocument();
    expect(btn).toHaveAttribute("title", "卡片选项");
  });

  it("支持多行 Windows InfoTip 结构化键值展示（项目类型 / 修改日期 / 大小 / 操作提示）", () => {
    vi.useFakeTimers();
    const infoTip = [
      "项目类型：PDF · PDF",
      "修改日期：2026/12/21 10:35",
      "大小：12.5 KB",
      "位置：C:\\Users\\Me\\Desktop\\报告.pdf",
      "双击打开",
    ].join("\n");

    render(
      <div>
        <button type="button" title={infoTip}>
          报告.pdf
        </button>
        <DeckTooltipHost />
      </div>,
    );

    const btn = screen.getByRole("button", { name: "报告.pdf" });
    btn.getBoundingClientRect = () =>
      ({ left: 80, top: 180, right: 200, bottom: 230, width: 120, height: 50 }) as DOMRect;

    fireEvent.mouseOver(btn);
    act(() => {
      vi.advanceTimersByTime(240);
    });

    const tip = screen.getByTestId("deck-tooltip");
    expect(tip).toBeInTheDocument();
    expect(tip).toHaveTextContent("项目类型");
    expect(tip).toHaveTextContent("修改日期");
    expect(tip).toHaveTextContent("2026/12/21 10:35");
    expect(tip).toHaveTextContent("12.5 KB");
    expect(tip).toHaveTextContent("双击打开");
  });
});
