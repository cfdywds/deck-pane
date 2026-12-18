// 私密门禁前端钩子：共享隐私 store + Hello/主密码解锁与活动顺延
import { useCallback, useEffect, useState } from "react";
import {
  privacyLock,
  privacyTouch,
  privacyUnlockWithHello,
  privacyUnlockWithMasterPassword,
} from "./ipc";
import { normalizePrivacyDomain } from "./cardPrivacy";
import {
  getPrivacyDomainState,
  setPrivacySnapshot,
  usePrivacySnapshot,
} from "./privacyStore";
import type { PrivacyDomain, PrivacySnapshot } from "./types";

/** 判定某领域当前是否锁定（快照缺失按锁定处理，fail-closed） */
export function isDomainLocked(
  snapshot: PrivacySnapshot | null,
  domain: PrivacyDomain,
): boolean {
  const state = getPrivacyDomainState(snapshot, domain);
  if (!state) {
    return true;
  }
  if (state.enabled === false) {
    return false;
  }
  if (state.unlockedUntil === null) {
    return true;
  }
  return Date.now() / 1000 >= state.unlockedUntil;
}

/** 把宿主返回的错误码翻译成用户能看懂的提示 */
export function describeHelloError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  if (text.includes("hello_unavailable")) {
    return "此设备未启用 Windows Hello，请用主密码解锁";
  }
  if (text.includes("hello_denied:Canceled")) {
    return "已取消验证";
  }
  if (text.includes("hello_denied:RetriesExhausted")) {
    return "验证失败次数过多，请稍后再试";
  }
  if (text.includes("hello_denied:NotConfiguredForUser")) {
    return "此账户未配置 Windows Hello，请用主密码解锁";
  }
  if (text.includes("hello_denied:DisabledByPolicy")) {
    return "Windows Hello 已被策略禁用，请用主密码解锁";
  }
  if (text.includes("hello_denied")) {
    return "Windows Hello 验证未通过";
  }
  if (text.includes("master_password_invalid")) {
    return "主密码错误";
  }
  return text;
}

/** 该错误是否意味着「Hello 不可用，应转主密码」 */
export function shouldFallbackToPassword(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return text.includes("hello_unavailable") || text.includes("hello_denied");
}

/**
 * 私密卡片公共逻辑
 *
 * - 状态来自窗口级共享 privacy store（一次拉取、一个广播监听、一个到期定时器）；
 * - 每个卡片只保留自己的 busy/error/needPassword 交互态；
 * - 解锁优先走 Windows Hello，失败时切换到主密码输入。
 */
export function usePrivacyLock(domain: PrivacyDomain) {
  const normalizedDomain = normalizePrivacyDomain(domain);
  const snapshot = usePrivacySnapshot();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needPassword, setNeedPassword] = useState(false);

  useEffect(() => {
    setBusy(false);
    setError(null);
    setNeedPassword(false);
  }, [normalizedDomain]);

  const locked = isDomainLocked(snapshot, normalizedDomain);

  const unlock = useCallback(
    async (password?: string): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        const next = password
          ? await privacyUnlockWithMasterPassword(normalizedDomain, password)
          : await privacyUnlockWithHello(normalizedDomain);
        setPrivacySnapshot(next);
        if (isDomainLocked(next, normalizedDomain)) {
          setError("解锁未生效，请重试");
          return false;
        }
        setNeedPassword(false);
        return true;
      } catch (err) {
        if (!password && shouldFallbackToPassword(err)) {
          setNeedPassword(true);
        }
        setError(describeHelloError(err));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [domain, normalizedDomain],
  );

  const lock = useCallback(async () => {
    const next = await privacyLock(normalizedDomain);
    setPrivacySnapshot(next);
  }, [normalizedDomain]);

  const touch = useCallback(() => {
    void privacyTouch(normalizedDomain)
      .then(setPrivacySnapshot)
      .catch(() => undefined);
  }, [normalizedDomain]);

  return { locked, snapshot, busy, error, needPassword, unlock, lock, touch };
}
