// 日历颜色图例常驻显示，且颜色与格子圆点一致（红=已过期）
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return {
    ...actual,
    reminderExpand: vi.fn(async () => []),
    listenRemindersUpdated: vi.fn(async () => () => {}),
    reminderPatch: vi.fn(async () => ({})),
  };
});

import TodoCalendar from "../components/TodoCalendar";

afterEach(cleanup);

describe("日历图例", () => {
  it("展示三种颜色含义", async () => {
    render(<TodoCalendar />);
    const legend = await screen.findByTestId("calendar-legend");
    expect(legend).toHaveTextContent("待处理");
    expect(legend).toHaveTextContent("已过期");
    expect(legend).toHaveTextContent("已完成");
  });
});
