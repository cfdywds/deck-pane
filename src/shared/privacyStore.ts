// 每个 WebView 窗口唯一的隐私状态 store：一次拉取、一个广播监听、一个可见性监听、一个到期定时器
import { useSyncExternalStore } from "react";
import { listenPrivacyUpdated, privacyStatus } from "./ipc";
import type { PrivacySnapshot } from "./types";
import { normalizePrivacyDomain } from "./cardPrivacy";

let snapshot: PrivacySnapshot | null = null;
const listeners = new Set<() => void>();
let generation = 0;
let unlisten: (() => void) | null = null;
let unlistenPromise: Promise<() => void> | null = null;
let expiryTimer: number | null = null;
let visibilityHandler: (() => void) | null = null;

/** 读取当前快照（稳定引用，供 useSyncExternalStore 使用） */
export function getPrivacySnapshot(): PrivacySnapshot | null {
  return snapshot;
}

function clearExpiryTimer() {
  if (expiryTimer !== null) {
    window.clearTimeout(expiryTimer);
    expiryTimer = null;
  }
}

/** 下一个授权到期时间：所有域共用一个定时器，不做轮询 */
function scheduleNextExpiry() {
  clearExpiryTimer();
  if (!snapshot) return;
  let nextDelay: number | null = null;
  for (const state of Object.values(snapshot)) {
    if (state.enabled === false) continue;
    const until = state.unlockedUntil;
    if (until === null) continue;
    const delay = until * 1000 - Date.now();
    if (delay <= 0 || delay > 2_000_000_000) continue;
    if (nextDelay === null || delay < nextDelay) {
      nextDelay = delay;
    }
  }
  if (nextDelay === null) return;
  // 到期时回读一次后端状态（后端做惰性过期）
  expiryTimer = window.setTimeout(() => {
    expiryTimer = null;
    void refreshPrivacy();
  }, nextDelay + 250);
}

function notify() {
  for (const listener of [...listeners]) {
    listener();
  }
}

/** 更新快照（IPC 命令返回或广播事件） */
export function setPrivacySnapshot(next: PrivacySnapshot) {
  snapshot = next;
  scheduleNextExpiry();
  notify();
}

async function refreshPrivacy() {
  const current = generation;
  try {
    const next = await privacyStatus();
    if (current === generation && next) {
      setPrivacySnapshot(next);
    }
  } catch {
    // 读取失败保持 fail-closed（snapshot 不变或为 null）
  }
}

function startStore() {
  const current = ++generation;
  void refreshPrivacy();
  unlistenPromise = listenPrivacyUpdated((next) => {
    if (current === generation && next) {
      setPrivacySnapshot(next);
    }
  });
  void unlistenPromise
    .then((fn) => {
      if (current === generation) {
        unlisten = fn;
      } else {
        fn();
      }
    })
    .catch(() => undefined);
  visibilityHandler = () => {
    if (!document.hidden) {
      void refreshPrivacy();
    }
  };
  document.addEventListener("visibilitychange", visibilityHandler);
}

function stopStore() {
  generation++;
  clearExpiryTimer();
  if (visibilityHandler) {
    document.removeEventListener("visibilitychange", visibilityHandler);
    visibilityHandler = null;
  }
  if (unlisten) {
    unlisten();
    unlisten = null;
  }
  const pending = unlistenPromise;
  unlistenPromise = null;
  if (pending) {
    void pending.then((fn) => fn()).catch(() => undefined);
  }
  snapshot = null;
}

/** 订阅隐私状态；引用计数为 0 时停止监听并清空快照，避免测试/窗口销毁后泄漏 */
export function subscribePrivacy(listener: () => void): () => void {
  const wasEmpty = listeners.size === 0;
  listeners.add(listener);
  if (wasEmpty) {
    startStore();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopStore();
    }
  };
}

/** 读取当前窗口的唯一隐私快照（响应式） */
export function usePrivacySnapshot(): PrivacySnapshot | null {
  return useSyncExternalStore(
    subscribePrivacy,
    getPrivacySnapshot,
    getPrivacySnapshot,
  );
}

/** 测试辅助：强制释放 store（正常组件卸载会自动释放） */
export function resetPrivacyStoreForTests() {
  listeners.clear();
  stopStore();
}

/** 按统一 domain 查状态，兼容旧 mail / vault key */
export function getPrivacyDomainState(
  snapshotValue: PrivacySnapshot | null,
  domain: string,
) {
  if (!snapshotValue) return undefined;
  const normalized = normalizePrivacyDomain(domain);
  return snapshotValue[normalized] ?? snapshotValue[domain];
}
