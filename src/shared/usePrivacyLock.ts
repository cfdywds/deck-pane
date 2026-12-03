// 私密门禁前端钩子：状态订阅、解锁、活动顺延与可见性回读
import { useCallback, useEffect, useState } from "react";
import {
  listenPrivacyUpdated,
  privacyLock,
  privacyStatus,
  privacyTouch,
  privacyUnlockWithHello,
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

/** 把宿主返回的 hello_* 错误码翻译成用户能看懂的提示 */
export function describeHelloError(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  if (text.includes("hello_unavailable")) {
    return "此设备未启用 Windows Hello，请等主密码兜底接入后解锁";
  }
  if (text.includes("hello_denied:Canceled")) {
    return "已取消验证";
  }
  if (text.includes("hello_denied:RetriesExhausted")) {
    return "验证失败次数过多，请稍后再试";
  }
  if (text.includes("hello_denied")) {
    return "Windows Hello 验证未通过";
  }
  return text;
}

/**
 * 私密卡片公共逻辑
 *
 * - 挂载时拉取一次状态并订阅 state:privacy-updated；
 * - 窗口重新可见时回读一次，让后端的惰性过期结果落到界面；
 * - 解锁本身由宿主命令完成（Hello/主密码），这里只做状态编排。
 */
export function usePrivacyLock(domain: PrivacyDomain) {
  const [snapshot, setSnapshot] = useState<PrivacySnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void privacyStatus().then((next) => {
      if (active) {
        setSnapshot(next);
      }
    });
    const unlisten = listenPrivacyUpdated((next) => {
      if (active) {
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

  const locked = isDomainLocked(snapshot, domain);

  const unlock = useCallback(async (): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const next = await privacyUnlockWithHello(domain);
      setSnapshot(next);
      const stillLocked = isDomainLocked(next, domain);
      if (stillLocked) {
        setError("解锁未生效，请重试");
      }
      return !stillLocked;
    } catch (err) {
      setError(describeHelloError(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, [domain]);

  const lock = useCallback(async () => {
    const next = await privacyLock(domain);
    setSnapshot(next);
  }, [domain]);

  const touch = useCallback(() => {
    void privacyTouch(domain)
      .then(setSnapshot)
      .catch(() => undefined);
  }, [domain]);

  return { locked, snapshot, busy, error, unlock, lock, touch };
}
