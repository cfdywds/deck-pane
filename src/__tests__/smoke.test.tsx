// 测试 React 与 jsdom 渲染环境的基础冒烟测试
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

function SmokePlaceholder() {
  return <div data-testid="smoke-root">Tool-Dock Ready</div>;
}

describe("Tool-Dock 前端测试环境冒烟检查", () => {
  it("能够正常在 jsdom 中渲染 React 组件", () => {
    render(<SmokePlaceholder />);
    const element = screen.getByTestId("smoke-root");
    expect(element).toBeInTheDocument();
    expect(element).toHaveTextContent("Tool-Dock Ready");
  });
});
