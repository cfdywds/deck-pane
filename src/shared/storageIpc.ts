// 存储与缓存管理前后端 IPC 类型契约、命令调用与格式化工具（含浏览器预览降级保护）
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./ipc";

/** 存储条目安全分级：无损安全缓存 / 可确认清理的历史冗余 / 核心受保护只读数据 */
export type StorageTier = "safe-cache" | "history" | "protected";

/** 单项存储目录或数据类别的占用盘点信息 */
export interface StorageItemUsage {
  id: string;
  tier: StorageTier;
  label: string;
  description: string;
  bytes: number;
  count: number;
  path: string;
  canOpenDir: boolean;
}

/** SQLite 数据库文件与可回收空闲页信息 */
export interface StorageDatabaseInfo {
  id: string;
  label: string;
  bytes: number;
  walBytes: number;
  freelistBytes: number;
}

/** 存储盘点总报告（镜像 Rust `StorageUsageReport`） */
export interface StorageUsageReport {
  dataRoot: string;
  items: StorageItemUsage[];
  databases: StorageDatabaseInfo[];
  totalSafeCacheBytes: number;
  totalHistoryBytes: number;
  totalProtectedBytes: number;
}

/** 清理请求参数（镜像 Rust `StorageCleanRequest`） */
export interface StorageCleanRequest {
  ids: string[];
  keepSnapshots?: number;
}

/** 单个条目的清理执行结果 */
export interface StorageCleanItemResult {
  id: string;
  removedCount: number;
  freedBytes: number;
}

/** 批量清理总结果（镜像 Rust `StorageCleanResult`） */
export interface StorageCleanResult {
  results: StorageCleanItemResult[];
  totalRemovedCount: number;
  totalFreedBytes: number;
  skippedProtected: string[];
}

/** 数据库 VACUUM 空间回收结果（镜像 Rust `StorageVacuumResult`） */
export interface StorageVacuumResult {
  reclaimedBytes: number;
  databases: StorageDatabaseInfo[];
}

/** 默认空盘点报告（用于浏览器预览降级） */
export function emptyStorageUsageReport(): StorageUsageReport {
  return {
    dataRoot: "",
    items: [],
    databases: [],
    totalSafeCacheBytes: 0,
    totalHistoryBytes: 0,
    totalProtectedBytes: 0,
  };
}

/** 统一安全调用 Tauri invoke，在非 Tauri 预览环境返回降级结果 */
async function safeStorageInvoke<T>(
  command: string,
  args: Record<string, unknown> | undefined,
  fallback: () => T,
): Promise<T> {
  if (!isTauriRuntime()) {
    return fallback();
  }
  if (args === undefined) {
    return invoke<T>(command);
  }
  return invoke<T>(command, args);
}

/** 扫描并盘点应用数据目录与各数据库占用 */
export function storageScanUsage(): Promise<StorageUsageReport> {
  return safeStorageInvoke(
    "storage_scan_usage",
    undefined,
    emptyStorageUsageReport,
  );
}

/** 按条目 ID 清理安全缓存或用户已确认的历史冗余数据 */
export function storageCleanItems(
  req: StorageCleanRequest,
): Promise<StorageCleanResult> {
  return safeStorageInvoke("storage_clean_items", { req }, () => ({
    results: [],
    totalRemovedCount: 0,
    totalFreedBytes: 0,
    skippedProtected: [],
  }));
}

/** 对应用内 SQLite 数据库执行 VACUUM 以回收空闲页空间 */
export function storageVacuumDbs(): Promise<StorageVacuumResult> {
  return safeStorageInvoke("storage_vacuum_dbs", undefined, () => ({
    reclaimedBytes: 0,
    databases: [],
  }));
}

/** 在系统文件管理器中打开指定存储条目所在目录 */
export function storageOpenDir(id: string): Promise<void> {
  return safeStorageInvoke("storage_open_dir", { id }, () => undefined);
}

/** 将字节数格式化为易读的容量文本（0 B / KB / MB / GB） */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const kb = 1024;
  const mb = kb * 1024;
  const gb = mb * 1024;
  if (bytes < kb) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < mb) {
    return `${(bytes / kb).toFixed(1)} KB`;
  }
  if (bytes < gb) {
    return `${(bytes / mb).toFixed(1)} MB`;
  }
  return `${(bytes / gb).toFixed(1)} GB`;
}
