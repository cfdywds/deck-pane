// 私密门禁前端钩子：状态订阅、Hello/主密码解锁、活动顺延与到期回读
import { useCallback, useEffect, useState } from "react";
import {
  listenPrivacyUpdated,
  privacyLock,
  privacyStatus,
  privacyTouch,
  privacyUnlockWithHello,
  privacyUnlockWithMasterPassword,
} from "./ipc";
import type { PrivacyDomain, PrivacySnapshot } from "./types";

/** 判定某领域当前是否锁定（快照缺失按锁定处理，fail-closed） */
export function isDomainLocked(
  snapshot: PrivacySnapshot | null,
  domain: PrivacyDomain,
): boolean {
  if (!snapshot) {
    return true;
  }
  const state = snapshot[domain];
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
 * - 挂载时拉取一次状态并订阅 state:privacy-updated；
 * - 解锁优先走 Windows Hello，失败时切换到主密码输入；
 * - 授权到期时用一次定时器回读，不做轮询。
 */
export function usePrivacyLock(domain: PrivacyDomain) {
  const [snapshot, setSnapshot] = useState<PrivacySnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needPassword, setNeedPassword] = useState(false);

  useEffect(() => {
    let active = true;
    void privacyStatus().then((next) => {
      if (active) {
        setSnapshot(next);
      }
    });
    const unlisten = listenPrivacyUpdated((next) => {
      if (active && next) {
        setSnapshot(next);
      }
    });
    const onVisibility = () => {
      if (document.hidden) {
        return;
      }
      void privacyStatus().then((next) => {
        if (active) {
          setSnapshot(next);
        }
      });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisibility);
      void unlisten.then((fn) => fn());
    };
  }, []);

  // 授权到期只用一次定时器回读状态，避免常驻轮询
  useEffect(() => {
    if (!snapshot) {
      return;
    }
    const until = snapshot[domain].unlockedUntil;
    if (until === null) {
      return;
    }
    const delay = until * 1000 - Date.now();
    if (delay <= 0 || delay > 2_000_000_000) {
      return;
    }
    const timer = window.setTimeout(() => {
      void privacyStatus().then(setSnapshot);
    }, delay + 250);
    return () => window.clearTimeout(timer);
  }, [snapshot, domain]);

  const locked = isDomainLocked(snapshot, domain);

  const unlock = useCallback(
    async (password?: string): Promise<boolean> => {
      setBusy(true);
      setError(null);
      try {
        const next = password
          ? await privacyUnlockWithMasterPassword(domain, password)
          : await privacyUnlockWithHello(domain);
        setSnapshot(next);
        if (isDomainLocked(next, domain)) {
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
    [domain],
  );

  const lock = useCallback(async () => {
    const next = await privacyLock(domain);
    setSnapshot(next);
  }, [domain]);

  const touch = useCallback(() => {
    void privacyTouch(domain)
      .then(setSnapshot)
      .catch(() => undefined);
  }, [domain]);

  return { locked, snapshot, busy, error, needPassword, unlock, lock, touch };
}
