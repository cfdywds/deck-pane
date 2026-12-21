// 私密卡片锁定态：遮罩渲染、解锁交互与锁定判定
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrivacyLockOverlay } from "../components/PrivacyLockOverlay";
import { isDomainLocked, usePrivacyLock } from "../shared/usePrivacyLock";
import type { PrivacySnapshot } from "../shared/types";

const lockedSnapshot: PrivacySnapshot = {
  "core:vault": { unlockedUntil: null, timeoutMinutes: 5, lastActivity: 0 },
  "plugin:mail": { unlockedUntil: null, timeoutMinutes: 5, lastActivity: 0 },
};

const unlockedSnapshot: PrivacySnapshot = {
  "core:vault": { unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
  "plugin:mail": { unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
};

const ipcMocks = vi.hoisted(() => ({
  privacyStatus: vi.fn(),
  privacyUnlockWithHello: vi.fn(),
  privacyUnlockWithMasterPassword: vi.fn(),
  privacyLock: vi.fn(),
  privacyTouch: vi.fn(),
  listenPrivacyUpdated: vi.fn(),
}));

vi.mock("../shared/ipc", () => ipcMocks);

function Probe({ domain = "plugin:mail" }: { domain?: string }) {
  const privacy = usePrivacyLock(domain);
  return (
    <div>
      <span data-testid="locked-flag">{privacy.locked ? "locked" : "open"}</span>
      <PrivacyLockOverlay
        title="邮箱"
        busy={privacy.busy}
        error={privacy.error}
        needPassword={privacy.needPassword}
        onUnlock={() => void privacy.unlock()}
        onUnlockWithPassword={(pw) => privacy.unlock(pw)}
      />
    </div>
  );
}

beforeEach(() => {
  ipcMocks.privacyStatus.mockResolvedValue(lockedSnapshot);
  ipcMocks.privacyUnlockWithHello.mockResolvedValue(unlockedSnapshot);
  ipcMocks.privacyUnlockWithMasterPassword.mockResolvedValue(unlockedSnapshot);
  ipcMocks.privacyLock.mockResolvedValue(lockedSnapshot);
  ipcMocks.privacyTouch.mockResolvedValue(lockedSnapshot);
  ipcMocks.listenPrivacyUpdated.mockResolvedValue(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("isDomainLocked", () => {
  it("快照缺失或未授权一律按锁定处理", () => {
    expect(isDomainLocked(null, "mail")).toBe(true);
    expect(isDomainLocked(lockedSnapshot, "mail")).toBe(true);
    expect(isDomainLocked(lockedSnapshot, "vault")).toBe(true);
  });

  it("按授权截止时间判定，领域之间互相独立", () => {
    const mixed: PrivacySnapshot = {
      "core:vault": { unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
      "plugin:mail": { unlockedUntil: null, timeoutMinutes: 5, lastActivity: 0 },
    };
    expect(isDomainLocked(mixed, "vault")).toBe(false);
    expect(isDomainLocked(mixed, "mail")).toBe(true);
  });

  it("领域关闭隐私锁（enabled=false）时始终视为未锁定", () => {
    const disabled: PrivacySnapshot = {
      "core:vault": { enabled: true, unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
      "plugin:mail": { enabled: false, unlockedUntil: null, timeoutMinutes: 5, lastActivity: 0 },
    };
    expect(isDomainLocked(disabled, "mail")).toBe(false);
    expect(isDomainLocked(disabled, "vault")).toBe(false);
  });
});

describe("PrivacyLockOverlay", () => {
  it("显示锁定文案与解锁按钮，点击触发解锁", () => {
    const onUnlock = vi.fn();
    render(<PrivacyLockOverlay title="密钥保险箱" onUnlock={onUnlock} />);

    expect(screen.getByTestId("privacy-lock-overlay")).toBeInTheDocument();
    expect(screen.getByText("密钥保险箱已锁定")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("privacy-unlock-button"));
    expect(onUnlock).toHaveBeenCalledTimes(1);
  });

  it("验证中禁用按钮并显示进度文案", () => {
    render(<PrivacyLockOverlay title="邮箱" busy onUnlock={vi.fn()} />);
    const button = screen.getByTestId("privacy-unlock-button");
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent("验证中");
  });

  it("展示宿主返回的错误", () => {
    render(
      <PrivacyLockOverlay title="邮箱" error="主密码错误" onUnlock={vi.fn()} />,
    );
    expect(screen.getByText("主密码错误")).toBeInTheDocument();
  });

  it("compact 形态渲染胶囊表面与横向解锁按钮", () => {
    const onUnlock = vi.fn();
    render(<PrivacyLockOverlay title="邮箱聚合" compact onUnlock={onUnlock} />);

    expect(screen.getByTestId("privacy-lock-overlay")).toHaveAttribute(
      "data-compact",
      "true",
    );
    const pill = screen.getByTestId("privacy-lock-pill");
    expect(pill.className).toContain("rounded-full");
    expect(pill).toHaveTextContent("邮箱聚合已锁定");
    fireEvent.click(screen.getByTestId("privacy-unlock-button"));
    expect(onUnlock).toHaveBeenCalledTimes(1);
  });

  it("compact 形态需要主密码时在胶囊内提供输入与确认", async () => {
    const onUnlockWithPassword = vi.fn(async () => true);
    render(
      <PrivacyLockOverlay
        title="邮箱聚合"
        compact
        needPassword
        onUnlock={vi.fn()}
        onUnlockWithPassword={onUnlockWithPassword}
      />,
    );

    fireEvent.change(screen.getByTestId("privacy-password-input"), {
      target: { value: "master-pass" },
    });
    fireEvent.click(screen.getByTestId("privacy-password-submit"));
    await waitFor(() => {
      expect(onUnlockWithPassword).toHaveBeenCalledWith("master-pass");
    });
  });
});

describe("usePrivacyLock", () => {
  it("挂载后按后端快照判定锁定态，解锁成功后翻开", async () => {
    render(<Probe />);
    expect(await screen.findByTestId("locked-flag")).toHaveTextContent("locked");

    fireEvent.click(screen.getByTestId("privacy-unlock-button"));
    await vi.waitFor(() => {
      expect(screen.getByTestId("locked-flag")).toHaveTextContent("open");
    });
    expect(ipcMocks.privacyUnlockWithHello).toHaveBeenCalledWith("plugin:mail");
  });

  it("Hello 不可用时切换到主密码输入并可用主密码解锁", async () => {
    ipcMocks.privacyUnlockWithHello.mockRejectedValue(
      new Error("hello_unavailable:DeviceNotPresent"),
    );
    render(<Probe />);
    expect(await screen.findByTestId("locked-flag")).toHaveTextContent("locked");

    fireEvent.click(screen.getByTestId("privacy-unlock-button"));
    const input = await screen.findByTestId("privacy-password-input");
    fireEvent.change(input, { target: { value: "master-pass" } });
    fireEvent.click(screen.getByTestId("privacy-password-submit"));

    await vi.waitFor(() => {
      expect(ipcMocks.privacyUnlockWithMasterPassword).toHaveBeenCalledWith(
        "plugin:mail",
        "master-pass",
      );
    });
    await vi.waitFor(() => {
      expect(screen.getByTestId("locked-flag")).toHaveTextContent("open");
    });
  });

  it("订阅 state:privacy-updated 并清理监听", async () => {
    const unlisten = vi.fn();
    ipcMocks.listenPrivacyUpdated.mockResolvedValue(unlisten);
    const { unmount } = render(<Probe />);
    await vi.waitFor(() => {
      expect(ipcMocks.listenPrivacyUpdated).toHaveBeenCalled();
    });
    unmount();
    await vi.waitFor(() => {
      expect(unlisten).toHaveBeenCalled();
    });
  });

  it("同一窗口多个私密卡片共享一次状态拉取与一个广播监听", async () => {
    const unlisten = vi.fn();
    ipcMocks.listenPrivacyUpdated.mockResolvedValue(unlisten);
    const { unmount } = render(
      <>
        <Probe domain="plugin:mail" />
        <Probe domain="core:vault" />
        <Probe domain="plugin:mail" />
      </>,
    );
    expect(await screen.findAllByTestId("locked-flag")).toHaveLength(3);
    await vi.waitFor(() => {
      expect(ipcMocks.listenPrivacyUpdated).toHaveBeenCalledTimes(1);
    });
    expect(ipcMocks.privacyStatus).toHaveBeenCalledTimes(1);
    unmount();
    await vi.waitFor(() => {
      expect(unlisten).toHaveBeenCalledTimes(1);
    });
  });
});
