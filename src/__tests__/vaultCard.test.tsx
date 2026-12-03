// 密钥保险箱回归测试：来源标签（手填 / 邮箱联动）、编辑保留原密钥、二次确认删除
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VaultCard } from "../components/VaultCard";
import type { VaultMaskedEntry } from "../shared/ipc";
import type { CardInstance } from "../shared/types";

const ipcMocks = vi.hoisted(() => ({
  listVaultEntries: vi.fn(),
  upsertVaultEntry: vi.fn(),
  deleteVaultEntry: vi.fn(),
  copyVaultSecretAndScheduleClear: vi.fn(),
  unlockVault: vi.fn(),
  listenEvent: vi.fn(),
}));

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return { ...actual, ...ipcMocks };
});

const MANUAL_ENTRY: VaultMaskedEntry = {
  id: "vault-1",
  label: "机器狗测试服务器",
  host: "192.168.1.225",
  username: "root",
  maskedSecret: "••••••••",
  source: "manual",
};

const MAIL_ENTRY: VaultMaskedEntry = {
  id: "mail:acc-ent",
  label: "运达",
  host: "mail.yunda-tec.com",
  username: "103955@yunda-tec.com",
  maskedSecret: "••••••••",
  source: "mail",
};

function buildCard(overrides?: Partial<CardInstance>): CardInstance {
  return {
    id: "card-vault-1",
    kind: "vault",
    title: "密码保险箱",
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.2, yPct: 0.2, width: 352, height: 288 },
    drawerOrder: 0,
    ...overrides,
  };
}

function renderVaultCard() {
  return render(
    <VaultCard
      card={buildCard()}
      layoutLocked={false}
      onUpdateCard={vi.fn()}
      onUpdateLayout={vi.fn()}
      onDeleteCard={vi.fn()}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  ipcMocks.listVaultEntries.mockResolvedValue([MANUAL_ENTRY, MAIL_ENTRY]);
  ipcMocks.upsertVaultEntry.mockResolvedValue(undefined);
  ipcMocks.deleteVaultEntry.mockResolvedValue(true);
  ipcMocks.copyVaultSecretAndScheduleClear.mockResolvedValue(undefined);
  ipcMocks.listenEvent.mockResolvedValue(() => {});
});

afterEach(() => {
  cleanup();
});

describe("密钥保险箱条目的来源与增删改", () => {
  it("邮箱联动条目显示来源标签，手填条目不显示", async () => {
    renderVaultCard();

    expect(await screen.findByTestId("vault-source-badge-mail:acc-ent")).toHaveTextContent(
      "邮箱联动",
    );
    expect(screen.queryByTestId("vault-source-badge-vault-1")).not.toBeInTheDocument();
  });

  it("邮箱联动条目不在保险箱内提供改删操作，改为托管提示", async () => {
    renderVaultCard();

    const managed = await screen.findByTestId("vault-managed-mail:acc-ent");
    expect(managed).toHaveAttribute(
      "title",
      expect.stringContaining("邮箱卡片的账号设置"),
    );
    expect(screen.queryByTestId("vault-edit-mail:acc-ent")).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("vault-delete-mail:acc-ent"),
    ).not.toBeInTheDocument();
    // 手填条目仍保留改删图标
    expect(screen.getByTestId("vault-edit-vault-1")).toBeInTheDocument();
    expect(screen.getByTestId("vault-delete-vault-1")).toBeInTheDocument();
  });

  it("编辑手填条目时密钥留空则提交空字符串，由后端保留原值", async () => {
    renderVaultCard();

    fireEvent.click(await screen.findByTestId("vault-edit-vault-1"));
    // 表单预填名称，密钥输入框为空
    const labelInput = document.querySelector<HTMLInputElement>(
      'input[placeholder="名称（例如：Prod-HK-01）"]',
    );
    expect(labelInput?.value).toBe("机器狗测试服务器");

    fireEvent.change(labelInput as HTMLInputElement, {
      target: { value: "机器狗测试服务器（改名）" },
    });
    fireEvent.click(screen.getByTestId("vault-form-submit"));

    await waitFor(() => {
      expect(ipcMocks.upsertVaultEntry).toHaveBeenCalledWith({
        id: "vault-1",
        label: "机器狗测试服务器（改名）",
        host: "192.168.1.225",
        username: "root",
        secret: "",
      });
    });
  });

  it("删除需要二次确认，确认后调用删除接口并刷新列表", async () => {
    renderVaultCard();

    fireEvent.click(await screen.findByTestId("vault-delete-vault-1"));
    expect(ipcMocks.deleteVaultEntry).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("vault-delete-confirm-vault-1"));
    await waitFor(() => {
      expect(ipcMocks.deleteVaultEntry).toHaveBeenCalledWith("vault-1");
    });
    // 初始加载 + 删除后刷新
    await waitFor(() => {
      expect(ipcMocks.listVaultEntries).toHaveBeenCalledTimes(2);
    });
  });

  it("新增条目默认走手填来源，且必须填写密钥", async () => {
    renderVaultCard();
    await screen.findByTestId("vault-copy-vault-1");

    fireEvent.click(screen.getByTitle("新增凭据"));
    const labelInput = document.querySelector<HTMLInputElement>(
      'input[placeholder="名称（例如：Prod-HK-01）"]',
    );
    const secretInput = document.querySelector<HTMLInputElement>(
      'input[placeholder="密钥 / 密码（加密落盘）"]',
    );
    fireEvent.change(labelInput as HTMLInputElement, {
      target: { value: "新主机" },
    });
    fireEvent.change(secretInput as HTMLInputElement, {
      target: { value: "s3cret" },
    });
    fireEvent.click(screen.getByTestId("vault-form-submit"));

    await waitFor(() => {
      expect(ipcMocks.upsertVaultEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          label: "新主机",
          secret: "s3cret",
        }),
      );
    });
    // 新建不携带 source，交由后端标记为 manual
    const call = ipcMocks.upsertVaultEntry.mock.calls[0][0];
    expect(call.source).toBeUndefined();
    expect(String(call.id)).toMatch(/^vault-\d+$/);
  });
});
