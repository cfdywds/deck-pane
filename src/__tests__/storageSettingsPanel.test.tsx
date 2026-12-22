// StorageSettingsPanel 单元测试：三档盘点渲染、安全缓存直清、历史二次确认、VACUUM 与受保护目录只读
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StorageSettingsPanel } from "../components/StorageSettingsPanel";
import type { StorageUsageReport } from "../shared/storageIpc";

const {
  mockScanUsage,
  mockCleanItems,
  mockVacuumDbs,
  mockOpenDir,
} = vi.hoisted(() => ({
  mockScanUsage: vi.fn(),
  mockCleanItems: vi.fn(),
  mockVacuumDbs: vi.fn(),
  mockOpenDir: vi.fn(),
}));

vi.mock("../shared/storageIpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/storageIpc")>();
  return {
    ...actual,
    storageScanUsage: mockScanUsage,
    storageCleanItems: mockCleanItems,
    storageVacuumDbs: mockVacuumDbs,
    storageOpenDir: mockOpenDir,
  };
});

function makeReport(): StorageUsageReport {
  return {
    dataRoot: "C:\\Users\\demo\\AppData\\Roaming\\DeckPane",
    totalSafeCacheBytes: 3 * 1024 * 1024,
    totalHistoryBytes: 12 * 1024 * 1024,
    totalProtectedBytes: 5 * 1024 * 1024,
    items: [
      {
        id: "icon-cache",
        tier: "safe-cache",
        label: "图标与缩略图缓存",
        description: "桌面快捷方式与文件图标缓存，可无损重建",
        bytes: 2 * 1024 * 1024,
        count: 42,
        path: "C:\\Users\\demo\\AppData\\Roaming\\DeckPane\\cache\\icons",
        canOpenDir: true,
      },
      {
        id: "temp-downloads",
        tier: "safe-cache",
        label: "临时更新与下载缓存",
        description: "已完成的安装包与临时解包残留",
        bytes: 1024 * 1024,
        count: 3,
        path: "C:\\Users\\demo\\AppData\\Roaming\\DeckPane\\cache\\tmp",
        canOpenDir: true,
      },
      {
        id: "clipboard-unpinned",
        tier: "history",
        label: "未置顶剪贴板历史",
        description: "删除未置顶的文本与图片剪贴板记录",
        bytes: 4 * 1024 * 1024,
        count: 120,
        path: "C:\\Users\\demo\\AppData\\Roaming\\DeckPane\\clipboard.db",
        canOpenDir: true,
      },
      {
        id: "config-snapshots",
        tier: "history",
        label: "旧配置快照备份",
        description: "保留最近 N 份自动快照，清理更早版本",
        bytes: 6 * 1024 * 1024,
        count: 18,
        path: "C:\\Users\\demo\\AppData\\Roaming\\DeckPane\\snapshots",
        canOpenDir: true,
      },
      {
        id: "ai-ephemeral",
        tier: "history",
        label: "AI 临时会话",
        description: "Command Bar 产生的临时对话记录",
        bytes: 2 * 1024 * 1024,
        count: 9,
        path: "C:\\Users\\demo\\AppData\\Roaming\\DeckPane\\ai.db",
        canOpenDir: false,
      },
      {
        id: "vault",
        tier: "protected",
        label: "密钥保险箱",
        description: "加密存储的凭据数据，永久受保护",
        bytes: 4 * 1024 * 1024,
        count: 1,
        path: "C:\\Users\\demo\\AppData\\Roaming\\DeckPane\\vault.enc",
        canOpenDir: true,
      },
      {
        id: "ai-secrets",
        tier: "protected",
        label: "AI 加密密钥库",
        description: "DPAPI 加密保存的服务商密钥，绝不自动清理",
        bytes: 1024 * 1024,
        count: 1,
        path: "C:\\Users\\demo\\AppData\\Roaming\\DeckPane\\ai_secrets.enc",
        canOpenDir: true,
      },
    ],
    databases: [
      {
        id: "clipboard",
        label: "剪贴板数据库",
        bytes: 8 * 1024 * 1024,
        walBytes: 512 * 1024,
        freelistBytes: 1024 * 1024,
      },
      {
        id: "mail",
        label: "邮件索引数据库",
        bytes: 3 * 1024 * 1024,
        walBytes: 0,
        freelistBytes: 256 * 1024,
      },
    ],
  };
}

describe("StorageSettingsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockScanUsage.mockResolvedValue(makeReport());
    mockCleanItems.mockResolvedValue({
      results: [],
      totalRemovedCount: 45,
      totalFreedBytes: 3 * 1024 * 1024,
      skippedProtected: [],
    });
    mockVacuumDbs.mockResolvedValue({
      reclaimedBytes: 1024 * 1024,
      databases: makeReport().databases,
    });
    mockOpenDir.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it("渲染三档总览体积、安全提示与底部 WebView2 锁定说明", async () => {
    render(<StorageSettingsPanel />);
    await screen.findByTestId("storage-section-safe-cache");

    expect(screen.getByTestId("storage-summary-safe-cache")).toHaveTextContent(
      "3.0 MB",
    );
    expect(screen.getByTestId("storage-summary-history")).toHaveTextContent(
      "12.0 MB",
    );
    expect(screen.getByTestId("storage-summary-protected")).toHaveTextContent(
      "5.0 MB",
    );
    expect(screen.getByTestId("storage-section-safe-cache")).toHaveTextContent(
      "cache/ingress.json",
    );
    expect(
      screen.getByText("WebView2 浏览器缓存被系统进程锁定，暂不支持热删。"),
    ).toBeInTheDocument();
  });

  it("一键清理安全缓存免二次确认，且仅传递 safe-cache 的 ids", async () => {
    render(<StorageSettingsPanel />);
    const btn = await screen.findByTestId("storage-clean-safe-all-btn");

    fireEvent.click(btn);
    await waitFor(() => {
      expect(mockCleanItems).toHaveBeenCalledTimes(1);
    });
    expect(mockCleanItems).toHaveBeenCalledWith({
      ids: ["icon-cache", "temp-downloads"],
    });
    await screen.findByTestId("storage-status-notice");
  });

  it("清理历史勾选项需经页内二次确认后才调用 storageCleanItems（含 keepSnapshots）", async () => {
    render(<StorageSettingsPanel />);
    await screen.findByTestId("storage-section-history");

    fireEvent.click(screen.getByTestId("storage-checkbox-clipboard-unpinned"));
    fireEvent.click(screen.getByTestId("storage-checkbox-config-snapshots"));
    fireEvent.change(screen.getByTestId("storage-keep-snapshots-input"), {
      target: { value: "3" },
    });

    fireEvent.click(screen.getByTestId("storage-clean-history-btn"));
    expect(mockCleanItems).not.toHaveBeenCalled();

    const confirmBox = await screen.findByTestId("storage-history-confirm");
    expect(confirmBox).toHaveTextContent("保留最近 3 份");

    fireEvent.click(screen.getByTestId("storage-history-confirm-btn"));
    await waitFor(() => {
      expect(mockCleanItems).toHaveBeenCalledTimes(1);
    });
    expect(mockCleanItems).toHaveBeenCalledWith({
      ids: ["clipboard-unpinned", "config-snapshots"],
      keepSnapshots: 3,
    });
  });

  it("点击执行 VACUUM 回收空间调用 storageVacuumDbs 并刷新盘点", async () => {
    render(<StorageSettingsPanel />);
    const vacuumBtn = await screen.findByTestId("storage-vacuum-btn");

    fireEvent.click(vacuumBtn);
    await waitFor(() => {
      expect(mockVacuumDbs).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(mockScanUsage).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByTestId("storage-status-notice")).toHaveTextContent(
      "1.0 MB",
    );
  });

  it("受保护条目无删除/清理按钮，且支持打开目录调用 storageOpenDir", async () => {
    render(<StorageSettingsPanel />);
    await screen.findByTestId("storage-section-protected");

    const vaultRow = screen.getByTestId("storage-item-vault");
    const aiSecretsRow = screen.getByTestId("storage-item-ai-secrets");

    expect(
      within(vaultRow).queryByRole("button", { name: /清理|删除/ }),
    ).not.toBeInTheDocument();
    expect(
      within(aiSecretsRow).queryByRole("button", { name: /清理|删除/ }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("storage-open-dir-vault"));
    await waitFor(() => {
      expect(mockOpenDir).toHaveBeenCalledWith("vault");
    });

    fireEvent.click(screen.getByTestId("storage-open-dir-ai-secrets"));
    await waitFor(() => {
      expect(mockOpenDir).toHaveBeenCalledWith("ai-secrets");
    });
  });
});
