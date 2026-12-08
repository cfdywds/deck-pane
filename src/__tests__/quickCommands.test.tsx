// 快捷命令台：终端选择、命令编辑与命令级终端覆盖的交互测试
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuiltinPluginCard } from "../components/BuiltinPluginCards";
import { runQuickCommand } from "../shared/ipc";

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return {
    ...actual,
    runQuickCommand: vi.fn(async () => ({
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      launchedInTerminal: false,
    })),
  };
});

const plugin = {
  manifest: {
    apiVersion: "1.0" as const,
    id: "builtin.commands",
    name: "快捷 CLI 命令台",
    version: "1.0.0",
    permissions: ["shell.launch"],
    contributes: {
      cardTypes: [
        {
          typeId: "quick-commands",
          title: "快捷命令台",
          entry: "dist/index.html",
          defaultSize: { width: 304, height: 280 },
          unique: true,
        },
      ],
    },
  },
  pluginDir: "/plugins/builtin.commands",
  themes: [],
};

function makeCard(pluginConfig: Record<string, unknown>) {
  return {
    id: "card-commands",
    kind: "plugin" as const,
    title: "快捷命令台",
    pluginTypeId: "quick-commands",
    pluginConfig,
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 304, height: 280 },
    drawerOrder: 0,
  };
}

function renderCard(
  pluginConfig: Record<string, unknown>,
  onUpdateCard = vi.fn(),
) {
  render(
    <BuiltinPluginCard
      card={makeCard(pluginConfig)}
      plugin={plugin}
      layoutLocked={false}
      onUpdateCard={onUpdateCard}
      onUpdateLayout={vi.fn()}
      onDeleteCard={vi.fn()}
    />,
  );
  return onUpdateCard;
}

afterEach(cleanup);

describe("快捷命令台", () => {
  it("默认执行终端是 PowerShell，切换卡片终端后写回配置", () => {
    const onUpdateCard = renderCard({
      commands: [{ id: "c-ip", label: "网络信息", command: "ipconfig" }],
    });

    const select = screen.getByLabelText("执行终端") as HTMLSelectElement;
    expect(select.value).toBe("powershell");
    expect(screen.getByTitle("终端：powershell")).toHaveTextContent("PS");

    fireEvent.change(select, { target: { value: "cmd" } });
    expect(onUpdateCard).toHaveBeenCalledTimes(1);
    const next = onUpdateCard.mock.calls[0][0];
    expect(next.pluginConfig.shell).toBe("cmd");
    expect(next.pluginConfig.commands).toHaveLength(1);
  });

  it("点击命令可同时编辑名称、命令与终端", () => {
    const onUpdateCard = renderCard({
      commands: [{ id: "c-ip", label: "网络信息", command: "ipconfig" }],
    });

    fireEvent.click(screen.getByText("网络信息"));
    fireEvent.change(screen.getByLabelText("显示名称"), {
      target: { value: "查 IP" },
    });
    fireEvent.change(screen.getByLabelText("命令"), {
      target: { value: "ipconfig /all" },
    });
    fireEvent.change(screen.getByLabelText("命令终端"), {
      target: { value: "cmd" },
    });
    fireEvent.click(screen.getByText("保存"));

    expect(onUpdateCard).toHaveBeenCalled();
    const next = onUpdateCard.mock.calls.at(-1)?.[0];
    expect(next.pluginConfig.commands[0]).toMatchObject({
      label: "查 IP",
      command: "ipconfig /all",
      shell: "cmd",
    });
  });

  it("命令级终端优先生效并传给后端", async () => {
    renderCard({
      shell: "powershell",
      commands: [
        { id: "c-ip", label: "网络信息", command: "ipconfig", shell: "cmd" },
      ],
    });

    expect(screen.getByTitle("终端：cmd")).toHaveTextContent("CMD");

    fireEvent.click(screen.getByText("静默运行"));

    await waitFor(() => {
      expect(vi.mocked(runQuickCommand)).toHaveBeenCalledWith(
        "ipconfig",
        null,
        true,
        "cmd",
      );
    });
  });

  it("取消编辑不会写回配置", () => {
    const onUpdateCard = renderCard({
      commands: [{ id: "c-ip", label: "网络信息", command: "ipconfig" }],
    });

    fireEvent.click(screen.getByText("网络信息"));
    fireEvent.change(screen.getByLabelText("显示名称"), {
      target: { value: "改名了" },
    });
    fireEvent.click(screen.getByText("取消"));

    expect(onUpdateCard).not.toHaveBeenCalled();
    expect(screen.getByText("网络信息")).toBeInTheDocument();
  });
});
