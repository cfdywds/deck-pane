// 设置中心「存储与缓存管理」页签：三档占用盘点、安全缓存一键清理、历史数据确认清理与数据库空间回收
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Database,
  FolderOpen,
  HardDrive,
  Info,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  formatBytes,
  storageCleanItems,
  storageOpenDir,
  storageScanUsage,
  storageVacuumDbs,
} from "../shared/storageIpc";
import type { StorageItemUsage, StorageUsageReport } from "../shared/storageIpc";

const SECTION_CLS = "rounded-2xl td-surface p-5 border td-border-soft space-y-4";
const ROW_CLS = "rounded-xl td-surface-item border td-border-soft px-3.5 py-2.5";
const BTN_CLS = "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs td-surface-hover border td-border-soft text-[var(--td-text-primary)] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
const BTN_PRIMARY_CLS = "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium bg-[var(--td-accent)] text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
const BTN_DANGER_CLS = "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs td-error-surface border td-border-soft cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
const INPUT_NUM_CLS = "w-16 rounded-lg px-2 py-1 text-xs td-input-surface border td-border-soft text-[var(--td-text-primary)] outline-none";
const LABEL_CLS = "text-[0.6875rem] text-[var(--td-text-muted)]";

const DEFAULT_KEEP_SNAPSHOTS = 5;
const MAX_KEEP_SNAPSHOTS = 100;

function errorText(prefix: string, err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  return `${prefix}：${detail}`;
}

function normalizeKeepSnapshots(raw: string): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_KEEP_SNAPSHOTS;
  }
  return Math.max(0, Math.min(MAX_KEEP_SNAPSHOTS, parsed));
}

function isItemEmpty(item: StorageItemUsage): boolean {
  return item.bytes <= 0 && item.count <= 0;
}

function SummaryTile({
  testId,
  title,
  subtitle,
  bytes,
  accentClass = "text-[var(--td-text-primary)]",
}: {
  testId: string;
  title: string;
  subtitle: string;
  bytes: number;
  accentClass?: string;
}) {
  return (
    <div data-testid={testId} className="rounded-xl td-surface-item border td-border-soft p-3.5 space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[var(--td-text-primary)]">{title}</span>
        <span className={`text-sm font-semibold tabular-nums ${accentClass}`}>{formatBytes(bytes)}</span>
      </div>
      <div className={LABEL_CLS}>{subtitle}</div>
    </div>
  );
}

/**
 * 存储与缓存管理面板：严格区分无损缓存、需确认历史冗余与受保护核心数据三档策略
 */
export function StorageSettingsPanel() {
  const [report, setReport] = useState<StorageUsageReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [cleaningId, setCleaningId] = useState<string | null>(null);
  const [vacuuming, setVacuuming] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [selectedHistoryIds, setSelectedHistoryIds] = useState<string[]>([]);
  const [keepSnapshotsDraft, setKeepSnapshotsDraft] = useState(String(DEFAULT_KEEP_SNAPSHOTS));
  const [confirmHistoryOpen, setConfirmHistoryOpen] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  const loadReport = useCallback(async (clearStatus = false) => {
    setLoading(true);
    setErrorNotice(null);
    if (clearStatus) {
      setStatusNotice(null);
    }
    try {
      const next = await storageScanUsage();
      setReport(next);
      // 剔除已不存在的历史条目 ID，防止陈旧选择参与清理
      const validHistory = new Set(next.items.filter((i) => i.tier === "history").map((i) => i.id));
      setSelectedHistoryIds((prev) => prev.filter((id) => validHistory.has(id)));
    } catch (err) {
      setErrorNotice(errorText("扫描存储占用失败", err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReport(false);
  }, [loadReport]);

  const safeCacheItems = useMemo(() => report?.items.filter((i) => i.tier === "safe-cache") ?? [], [report]);
  const historyItems = useMemo(() => report?.items.filter((i) => i.tier === "history") ?? [], [report]);
  const protectedItems = useMemo(() => report?.items.filter((i) => i.tier === "protected") ?? [], [report]);
  const databases = report?.databases ?? [];

  const busy = cleaningId !== null || vacuuming;
  const safeCacheEmpty = safeCacheItems.length === 0 || safeCacheItems.every(isItemEmpty);
  const hasSnapshotSelected = selectedHistoryIds.includes("config-snapshots");
  const keepSnapshotsValue = normalizeKeepSnapshots(keepSnapshotsDraft);
  const selectedLabels = historyItems.filter((i) => selectedHistoryIds.includes(i.id)).map((i) => i.label);

  const formatSkipTip = (skipped: string[]) =>
    skipped.length > 0 ? `（已跳过受保护项：${skipped.join("、")}）` : "";

  const handleCleanSafeCache = async (targetIds: string[], scopeLabel: string) => {
    if (targetIds.length === 0) {
      return;
    }
    setCleaningId(targetIds.length === 1 ? targetIds[0] : "safe-cache-all");
    setErrorNotice(null);
    setStatusNotice(null);
    try {
      const res = await storageCleanItems({ ids: targetIds });
      setStatusNotice(
        `已清理${scopeLabel}：共移除 ${res.totalRemovedCount} 项，释放 ${formatBytes(res.totalFreedBytes)}${formatSkipTip(res.skippedProtected)}`,
      );
      await loadReport(false);
    } catch (err) {
      setErrorNotice(errorText("清理安全缓存失败", err));
    } finally {
      setCleaningId(null);
    }
  };

  const toggleHistorySelection = (id: string) => {
    setConfirmHistoryOpen(false);
    setSelectedHistoryIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const handleConfirmCleanHistory = async () => {
    if (selectedHistoryIds.length === 0) {
      setConfirmHistoryOpen(false);
      return;
    }
    const normalizedKeep = normalizeKeepSnapshots(keepSnapshotsDraft);
    setKeepSnapshotsDraft(String(normalizedKeep));
    setCleaningId("history-batch");
    setErrorNotice(null);
    setStatusNotice(null);
    try {
      const req = hasSnapshotSelected
        ? { ids: selectedHistoryIds, keepSnapshots: normalizedKeep }
        : { ids: selectedHistoryIds };
      const res = await storageCleanItems(req);
      setConfirmHistoryOpen(false);
      setSelectedHistoryIds([]);
      setStatusNotice(
        `已清理所选历史数据：共移除 ${res.totalRemovedCount} 项，释放 ${formatBytes(res.totalFreedBytes)}${formatSkipTip(res.skippedProtected)}`,
      );
      await loadReport(false);
    } catch (err) {
      setErrorNotice(errorText("清理历史数据失败", err));
    } finally {
      setCleaningId(null);
    }
  };

  const handleVacuum = async () => {
    setVacuuming(true);
    setErrorNotice(null);
    setStatusNotice(null);
    try {
      const res = await storageVacuumDbs();
      setStatusNotice(`数据库空间回收完成：共回收 ${formatBytes(res.reclaimedBytes)}`);
      await loadReport(false);
    } catch (err) {
      setErrorNotice(errorText("执行 VACUUM 失败", err));
    } finally {
      setVacuuming(false);
    }
  };

  const handleOpenDir = async (item: StorageItemUsage) => {
    setOpeningId(item.id);
    setErrorNotice(null);
    try {
      await storageOpenDir(item.id);
    } catch (err) {
      setErrorNotice(errorText(`打开「${item.label}」目录失败`, err));
    } finally {
      setOpeningId(null);
    }
  };

  return (
    <div data-testid="storage-settings-panel" className="space-y-5">
      {/* 顶部总览卡 */}
      <section className={SECTION_CLS}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-[var(--td-accent)]" />
              <h2 className="text-sm font-semibold text-[var(--td-text-primary)]">存储与缓存管理</h2>
            </div>
            <p className={LABEL_CLS}>
              按风险分级展示本地占用：安全缓存可无损重建，历史冗余需二次确认，核心数据永久只读
            </p>
            {report?.dataRoot && (
              <div
                data-testid="storage-data-root"
                className="text-[0.625rem] font-mono text-[var(--td-text-muted)] truncate pt-0.5"
                title={report.dataRoot}
              >
                数据根目录：{report.dataRoot}
              </div>
            )}
          </div>
          <button
            type="button"
            data-testid="storage-refresh-btn"
            onClick={() => void loadReport(true)}
            disabled={loading || busy}
            className={BTN_CLS}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>刷新盘点</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <SummaryTile
            testId="storage-summary-safe-cache"
            title="安全缓存"
            subtitle="无损可重建"
            bytes={report?.totalSafeCacheBytes ?? 0}
            accentClass="text-[var(--td-accent)]"
          />
          <SummaryTile
            testId="storage-summary-history"
            title="历史与冗余"
            subtitle="需确认后清理"
            bytes={report?.totalHistoryBytes ?? 0}
          />
          <SummaryTile
            testId="storage-summary-protected"
            title="核心受保护"
            subtitle="只读展示，禁止清理"
            bytes={report?.totalProtectedBytes ?? 0}
          />
        </div>

        {statusNotice && (
          <div data-testid="storage-status-notice" className="rounded-xl td-success-surface border td-border-soft px-3.5 py-2 text-xs">
            {statusNotice}
          </div>
        )}
        {errorNotice && (
          <div data-testid="storage-error-notice" className="rounded-xl td-error-surface border td-border-soft px-3.5 py-2 text-xs">
            {errorNotice}
          </div>
        )}
      </section>

      {loading && !report ? (
        <div className={`${SECTION_CLS} flex items-center gap-2 text-xs text-[var(--td-text-muted)]`}>
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>正在盘点本地存储与缓存占用…</span>
        </div>
      ) : (
        <>
          {/* A. 安全缓存（无损可重建） */}
          <section data-testid="storage-section-safe-cache" className={SECTION_CLS}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--td-accent)]" />
                  <h3 className="text-sm font-semibold text-[var(--td-text-primary)]">A. 安全缓存（无损可重建）</h3>
                </div>
                <p className={LABEL_CLS}>
                  清理后仅会在下次访问时自动重建，无需二次确认。运行中的{" "}
                  <code className="font-mono">cache/ingress.json</code> 网关发现文件受白名单保护，不会被清理。
                </p>
              </div>
              <button
                type="button"
                data-testid="storage-clean-safe-all-btn"
                onClick={() => void handleCleanSafeCache(safeCacheItems.map((i) => i.id), "全部安全缓存")}
                disabled={busy || safeCacheEmpty}
                className={BTN_PRIMARY_CLS}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{cleaningId === "safe-cache-all" ? "清理中…" : "一键清理安全缓存"}</span>
              </button>
            </div>

            {safeCacheItems.length === 0 ? (
              <div className={`${ROW_CLS} text-xs text-[var(--td-text-muted)]`}>暂无可清理的安全缓存条目</div>
            ) : (
              <div className="space-y-2">
                {safeCacheItems.map((item) => (
                  <div
                    key={item.id}
                    data-testid={`storage-item-${item.id}`}
                    className={`${ROW_CLS} flex flex-wrap items-center justify-between gap-3`}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-medium text-[var(--td-text-primary)]">{item.label}</span>
                        <span className="text-[0.6875rem] tabular-nums text-[var(--td-text-muted)]">
                          {item.count} 项 · {formatBytes(item.bytes)}
                        </span>
                      </div>
                      <div className={LABEL_CLS}>{item.description}</div>
                    </div>
                    <button
                      type="button"
                      data-testid={`storage-clean-item-${item.id}`}
                      onClick={() => void handleCleanSafeCache([item.id], `「${item.label}」`)}
                      disabled={busy || isItemEmpty(item)}
                      className={BTN_CLS}
                    >
                      {cleaningId === item.id ? "清理中…" : "清理"}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* B. 历史与冗余数据（需确认） */}
          <section data-testid="storage-section-history" className={SECTION_CLS}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-[var(--td-text-primary)]" />
                  <h3 className="text-sm font-semibold text-[var(--td-text-primary)]">B. 历史与冗余数据（需确认）</h3>
                </div>
                <p className={LABEL_CLS}>请勾选需要清理的历史记录或快照备份；执行前会要求页内二次确认</p>
              </div>
              <label className="flex items-center gap-2 text-xs text-[var(--td-text-primary)]">
                <span className={LABEL_CLS}>保留最近快照数</span>
                <input
                  type="number"
                  min={0}
                  max={MAX_KEEP_SNAPSHOTS}
                  data-testid="storage-keep-snapshots-input"
                  value={keepSnapshotsDraft}
                  onChange={(e) => {
                    setConfirmHistoryOpen(false);
                    setKeepSnapshotsDraft(e.target.value);
                  }}
                  onBlur={() => setKeepSnapshotsDraft(String(normalizeKeepSnapshots(keepSnapshotsDraft)))}
                  disabled={busy}
                  className={INPUT_NUM_CLS}
                />
              </label>
            </div>

            {historyItems.length === 0 ? (
              <div className={`${ROW_CLS} text-xs text-[var(--td-text-muted)]`}>暂无历史与冗余条目</div>
            ) : (
              <div className="space-y-2">
                {historyItems.map((item) => (
                  <label
                    key={item.id}
                    data-testid={`storage-item-${item.id}`}
                    className={`${ROW_CLS} flex items-start gap-3 cursor-pointer`}
                  >
                    <input
                      type="checkbox"
                      data-testid={`storage-checkbox-${item.id}`}
                      checked={selectedHistoryIds.includes(item.id)}
                      disabled={busy}
                      onChange={() => toggleHistorySelection(item.id)}
                      className="td-checkbox mt-0.5 shrink-0"
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-[var(--td-text-primary)]">{item.label}</span>
                        <span className="text-[0.6875rem] tabular-nums text-[var(--td-text-muted)]">
                          {item.count} 项 · {formatBytes(item.bytes)}
                        </span>
                      </div>
                      <div className={LABEL_CLS}>{item.description}</div>
                    </div>
                  </label>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-1 border-t td-border-subtle">
              {!confirmHistoryOpen ? (
                <button
                  type="button"
                  data-testid="storage-clean-history-btn"
                  onClick={() => setConfirmHistoryOpen(true)}
                  disabled={busy || selectedHistoryIds.length === 0}
                  className={BTN_DANGER_CLS}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>清理所选项{selectedHistoryIds.length > 0 ? `（${selectedHistoryIds.length}）` : ""}</span>
                </button>
              ) : (
                <div
                  data-testid="storage-history-confirm"
                  className="flex flex-wrap items-center gap-2.5 rounded-xl td-surface-item border td-border-soft px-3.5 py-2"
                >
                  <span className="text-[0.6875rem] text-[var(--td-text-primary)]">
                    确定清理「{selectedLabels.join("、")}」？
                    {hasSnapshotSelected ? `（配置快照将保留最近 ${keepSnapshotsValue} 份）` : ""}
                  </span>
                  <button
                    type="button"
                    data-testid="storage-history-confirm-btn"
                    onClick={() => void handleConfirmCleanHistory()}
                    disabled={busy}
                    className={`${BTN_DANGER_CLS} py-1 text-[0.6875rem] font-medium`}
                  >
                    {cleaningId === "history-batch" ? "清理中…" : "确认清理"}
                  </button>
                  <button
                    type="button"
                    data-testid="storage-history-cancel-btn"
                    onClick={() => setConfirmHistoryOpen(false)}
                    disabled={busy}
                    className={`${BTN_CLS} py-1 text-[0.6875rem]`}
                  >
                    取消
                  </button>
                </div>
              )}
            </div>

            {/* 数据库空间回收子区 */}
            <div data-testid="storage-section-databases" className="pt-3 border-t td-border-subtle space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5 text-[var(--td-accent)]" />
                    <h4 className="text-xs font-semibold text-[var(--td-text-primary)]">数据库空间回收（SQLite VACUUM）</h4>
                  </div>
                  <p className={LABEL_CLS}>整理数据库空闲页并压缩 WAL 文件，不会删除业务记录</p>
                </div>
                <button
                  type="button"
                  data-testid="storage-vacuum-btn"
                  onClick={() => void handleVacuum()}
                  disabled={busy || databases.length === 0}
                  className={BTN_CLS}
                >
                  {vacuuming ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Database className="w-3.5 h-3.5" />}
                  <span>{vacuuming ? "回收中…" : "执行 VACUUM 回收空间"}</span>
                </button>
              </div>

              {databases.length === 0 ? (
                <div className={`${ROW_CLS} text-xs text-[var(--td-text-muted)]`}>暂未检测到可回收的数据库文件</div>
              ) : (
                <div className="space-y-1.5">
                  {databases.map((db) => (
                    <div
                      key={db.id}
                      data-testid={`storage-db-${db.id}`}
                      className={`${ROW_CLS} flex flex-wrap items-center justify-between gap-2`}
                    >
                      <span className="text-xs font-medium text-[var(--td-text-primary)]">{db.label}</span>
                      <div className="flex flex-wrap items-center gap-3 text-[0.6875rem] tabular-nums text-[var(--td-text-muted)]">
                        <span>主库 {formatBytes(db.bytes)}</span>
                        <span>WAL {formatBytes(db.walBytes)}</span>
                        <span>空闲页 {formatBytes(db.freelistBytes)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* C. 核心受保护数据（只读，绝不清理） */}
          <section data-testid="storage-section-protected" className={SECTION_CLS}>
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--td-accent)]" />
                <h3 className="text-sm font-semibold text-[var(--td-text-primary)]">C. 核心受保护数据（只读，绝不清理）</h3>
              </div>
              <p className={LABEL_CLS}>
                密钥保险箱、AI 密钥、笔记与核心配置仅做占用盘点与目录定位，不提供任何清理操作
              </p>
            </div>

            {protectedItems.length === 0 ? (
              <div className={`${ROW_CLS} text-xs text-[var(--td-text-muted)]`}>暂无受保护数据条目</div>
            ) : (
              <div className="space-y-2">
                {protectedItems.map((item) => (
                  <div
                    key={item.id}
                    data-testid={`storage-item-${item.id}`}
                    className={`${ROW_CLS} flex flex-wrap items-center justify-between gap-3`}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-medium text-[var(--td-text-primary)]">{item.label}</span>
                        <span className="text-[0.6875rem] tabular-nums text-[var(--td-text-muted)]">{formatBytes(item.bytes)}</span>
                      </div>
                      <div className={LABEL_CLS}>{item.description}</div>
                      {item.path && (
                        <div className="text-[0.625rem] font-mono text-[var(--td-text-muted)] truncate" title={item.path}>
                          {item.path}
                        </div>
                      )}
                    </div>
                    {item.canOpenDir && (
                      <button
                        type="button"
                        data-testid={`storage-open-dir-${item.id}`}
                        onClick={() => void handleOpenDir(item)}
                        disabled={openingId === item.id}
                        className={BTN_CLS}
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        <span>{openingId === item.id ? "打开中…" : "打开目录"}</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {/* 底部轻量说明 */}
      <div className="flex items-center gap-1.5 px-1 text-[0.6875rem] text-[var(--td-text-muted)]">
        <Info className="w-3.5 h-3.5 shrink-0" />
        <span>WebView2 浏览器缓存被系统进程锁定，暂不支持热删。</span>
      </div>
    </div>
  );
}
