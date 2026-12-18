// 统一私密门控：核心卡片与插件卡片锁定时都不挂载业务组件
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardContent } from "../components/CardContent";
import type { LoadedPlugin } from "../shared/ipc";
import type { CardInstance, PrivacySnapshot } from "../shared/types";

const ipcMocks = vi.hoisted(() => ({
  privacyStatus: vi.fn(),
  listenPrivacyUpdated: vi.fn(),
  privacyUnlockWithHello: vi.fn(),
  privacyUnlockWithMasterPassword: vi.fn(),
  privacyLock: vi.fn(),
  privacyTouch: vi.fn(),
  listVaultEntries: vi.fn(),
  listenEvent: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn((path: string) => `asset://localhost/${path}`),
}));

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return { ...actual, ...ipcMocks };
});

function snapshot(options: {
  vaultLocked?: boolean;
  secretLocked?: boolean;
}): PrivacySnapshot {
  const state = (locked: boolean) => ({
    enabled: true,
    unlockedUntil: locked ? null : 9_999_999_999,
    timeoutMinutes: 5,
    lastActivity: 0,
  });
  return {
    "core:vault": state(options.vaultLocked ?? false),
    "plugin:mail": state(false),
    "plugin:demo-secret": state(options.secretLocked ?? true),
  };
}

function buildCard(overrides?: Partial<CardInstance>): CardInstance {
  return {
    id: "card-private",
    kind: "vault",
    title: "密码保险箱",
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.2, yPct: 0.2, width: 320, height: 280 },
    drawerOrder: 0,
    ...overrides,
  };
}

const secretPlugin: LoadedPlugin = {
  manifest: {
    apiVersion: "1.0",
    id: "demo.secret",
    name: "演示隐私插件",
    version: "1.0.0",
    permissions: [],
    contributes: {
      cardTypes: [
        {
          typeId: "demo-secret",
          title: "绝密笔记",
          entry: "index.html",
          rendering: "sandbox",
          privacy: true,
          defaultSize: { width: 280, height: 240 },
        },
      ],
    },
  },
  pluginDir: "D:\\plugins\\demo.secret",
  themes: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    if (command === "read_plugin_entry") {
      return "<!doctype html><html><body><div>CONTENT_SHOULD_NOT_LEAK</div></body></html>";
    }
    return undefined;
  });
  ipcMocks.privacyStatus.mockResolvedValue(snapshot({ vaultLocked: true }));
  ipcMocks.listenPrivacyUpdated.mockResolvedValue(() => {});
  ipcMocks.privacyUnlockWithHello.mockResolvedValue(snapshot({ vaultLocked: false }));
  ipcMocks.privacyUnlockWithMasterPassword.mockResolvedValue(snapshot({ vaultLocked: false }));
  ipcMocks.privacyLock.mockResolvedValue(snapshot({ vaultLocked: true }));
  ipcMocks.privacyTouch.mockResolvedValue(snapshot({ vaultLocked: false }));
  ipcMocks.listVaultEntries.mockResolvedValue([]);
  ipcMocks.listenEvent.mockResolvedValue(() => {});
});

afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  vi.clearAllMocks();
});

describe("CardContent 统一私密门控", () => {
  it("密钥保险箱锁定时不挂载 VaultCard、不读取条目，解锁后恢复", async () => {
    render(
      <CardContent
        card={buildCard()}
        plugins={[]}
        enabledPluginIds={[]}
        dockEdge="right"
        themeTokens={{}}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    expect(await screen.findByTestId("privacy-lock-overlay")).toBeInTheDocument();
    expect(screen.getByText("密钥保险箱已锁定")).toBeInTheDocument();
    expect(ipcMocks.listVaultEntries).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("privacy-unlock-button"));
    await waitFor(() => {
      expect(ipcMocks.privacyUnlockWithHello).toHaveBeenCalledWith("core:vault");
    });
    await waitFor(() => {
      expect(ipcMocks.listVaultEntries).toHaveBeenCalled();
    });
    expect(screen.queryByTestId("privacy-lock-overlay")).not.toBeInTheDocument();
  });

  it("声明 privacy 的插件卡锁定时不读入口、不挂载 iframe，解锁后才运行", async () => {
    ipcMocks.privacyStatus.mockResolvedValue(snapshot({ secretLocked: true }));
    ipcMocks.privacyUnlockWithHello.mockResolvedValue(snapshot({ secretLocked: false }));

    render(
      <CardContent
        card={buildCard({
          id: "card-secret",
          kind: "plugin",
          pluginTypeId: "demo-secret",
          title: "绝密笔记",
        })}
        plugins={[secretPlugin]}
        enabledPluginIds={["demo.secret"]}
        dockEdge="right"
        themeTokens={{}}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    expect(await screen.findByTestId("privacy-lock-overlay")).toBeInTheDocument();
    expect(screen.getByText("绝密笔记已锁定")).toBeInTheDocument();
    expect(screen.queryByTitle("插件卡片-绝密笔记")).not.toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalledWith(
      "read_plugin_entry",
      expect.anything(),
    );

    fireEvent.click(screen.getByTestId("privacy-unlock-button"));
    await waitFor(() => {
      expect(ipcMocks.privacyUnlockWithHello).toHaveBeenCalledWith(
        "plugin:demo-secret",
      );
    });
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("read_plugin_entry", {
        pluginId: "demo.secret",
        entry: "index.html",
      });
    });
    expect(await screen.findByTitle("插件卡片-绝密笔记")).toBeInTheDocument();
  });
});
