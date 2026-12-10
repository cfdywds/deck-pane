// 提醒行动作组件交互测试：圆圈触发完成、⋯ 展开菜单且含「跳过本次」
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReminderActions } from "../components/ReminderActions";

afterEach(cleanup);

function handlers() {
  return {
    onDone: vi.fn(),
    onSkip: vi.fn(),
    onPause: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
  };
}

describe("ReminderActions", () => {
  it("点行首圆圈触发完成本次，并且提示里带下次触发时间", () => {
    const props = handlers();
    render(
      <ReminderActions variant="row" nextFireLabel="12/10 09:00" {...props} />,
    );

    const done = screen.getByTestId("reminder-action-done");
    expect(done).toHaveAttribute("title", "完成本次（下次 12/10 09:00）");
    expect(done).toHaveAttribute("aria-label", "完成本次（下次 12/10 09:00）");

    fireEvent.click(done);
    expect(props.onDone).toHaveBeenCalledTimes(1);
    expect(props.onSkip).not.toHaveBeenCalled();
  });

  it("点 ⋯ 后菜单可见且包含跳过本次，点击菜单项触发对应回调", () => {
    const props = handlers();
    render(<ReminderActions variant="row" {...props} />);

    // 初始不展开
    expect(screen.queryByTestId("reminder-action-menu")).toBeNull();

    fireEvent.click(screen.getByTestId("reminder-action-more"));
    const menu = screen.getByTestId("reminder-action-menu");
    expect(menu).toBeVisible();
    expect(menu).toHaveTextContent("跳过本次");
    expect(menu).toHaveTextContent("暂停此周期");
    expect(menu).toHaveTextContent("编辑规则");

    fireEvent.click(screen.getByTestId("reminder-menu-skip"));
    expect(props.onSkip).toHaveBeenCalledTimes(1);
    // 点完菜单自动收起
    expect(screen.queryByTestId("reminder-action-menu")).toBeNull();
  });

  it("disabled 时两个入口都不可点", () => {
    const props = handlers();
    render(<ReminderActions variant="compact" disabled {...props} />);

    expect(screen.getByTestId("reminder-action-done")).toBeDisabled();
    fireEvent.click(screen.getByTestId("reminder-action-more"));
    expect(screen.queryByTestId("reminder-action-menu")).toBeNull();
  });
});
