// JSON Schema 自动配置表单组件单元测试
import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SchemaForm } from "../shared/schemaForm";

describe("SchemaForm", () => {
  it("根据 configSchema 渲染 string 与 number 字段并触发更新", () => {
    const onChange = vi.fn();
    render(
      <SchemaForm
        schema={{
          endpoint: { type: "string", title: "探测地址", required: true },
          intervalSec: { type: "number", title: "刷新间隔", default: 30 },
        }}
        value={{ endpoint: "http://localhost:8080", intervalSec: 30 }}
        onChange={onChange}
      />,
    );

    const endpointInput = screen.getByLabelText("探测地址") as HTMLInputElement;
    expect(endpointInput.value).toBe("http://localhost:8080");

    fireEvent.change(endpointInput, { target: { value: "http://localhost:9000" } });
    expect(onChange).toHaveBeenCalledWith({
      endpoint: "http://localhost:9000",
      intervalSec: 30,
    });

    const intervalInput = screen.getByLabelText("刷新间隔") as HTMLInputElement;
    expect(intervalInput.value).toBe("30");

    fireEvent.change(intervalInput, { target: { value: "60" } });
    expect(onChange).toHaveBeenCalledWith({
      endpoint: "http://localhost:8080",
      intervalSec: 60,
    });

    fireEvent.change(intervalInput, { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith({
      endpoint: "http://localhost:8080",
      intervalSec: 0,
    });
  });

  it("支持 boolean 开关与 select 下拉选项字段及首项回退", () => {
    const onChange = vi.fn();
    render(
      <SchemaForm
        schema={{
          autoRefresh: { type: "boolean", title: "自动刷新", default: false },
          unit: {
            type: "select",
            title: "展示单位",
            options: [
              { label: "摄氏度", value: "celsius" },
              { label: "华氏度", value: "fahrenheit" },
            ],
          },
        }}
        value={{ autoRefresh: false }}
        onChange={onChange}
      />,
    );

    const checkbox = screen.getByLabelText("自动刷新") as HTMLInputElement;
    expect(checkbox.type).toBe("checkbox");
    expect(checkbox.checked).toBe(false);

    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith({
      autoRefresh: true,
    });

    const select = screen.getByLabelText("展示单位") as HTMLButtonElement;
    expect(select.tagName).toBe("BUTTON");
    expect(select.textContent).toContain("摄氏度");

    fireEvent.click(select);
    expect(screen.getByRole("listbox", { name: "展示单位" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: "华氏度" }));
    expect(onChange).toHaveBeenCalledWith({
      autoRefresh: false,
      unit: "fahrenheit",
    });
    expect(screen.queryByRole("listbox", { name: "展示单位" })).toBeNull();
  });
});
