// 密钥保险箱卡片：仅展示脱敏掩码条目，支持锁定解锁、点击安全复制与 30 秒倒计时提示
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { copyVaultSecretAndScheduleClear } from "../shared/ipc";
import { deleteVaultEntry } from "../shared/ipc";
import { listVaultEntries } from "../shared/ipc";
import { listenEvent } from "../shared/ipc";
import { unlockVault } from "../shared/ipc";
import { upsertVaultEntry } from "../shared/ipc";
import type { VaultMaskedEntry } from "../shared/ipc";
import { METRO_TONE_RGB } from "../shared/metroTileStyle";
import { resolveCardPresentation } from "../shared/themeEngine";
import type { CardInstance } from "../shared/types";
import type { DesktopRect } from "../shared/types";
import { useThemeAppearance } from "../shared/useThemeFontScale";
import { CardShell } from "./CardShell";
import { ModalPortal } from "./ModalPortal";

/** 条目悬停操作图标：编辑（铅笔） */
const EDIT_ICON = (
  <svg
    viewBox="0 0 16 16"
    width="12"
    height="12"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.4}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M11.2 2.6a1.3 1.3 0 0 1 1.8 1.8L5.4 12 3 12.6l.6-2.4 7.6-7.6Z" />
  </svg>
);

/** 联动条目提示图标：只读托管（链环）
 */
const MANAGED_ICON = (
  <svg
    viewBox="0 0 16 16"
    width="12"
    height="12"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.4}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M6.5 9.5a2.5 2.5 0 0 0 3.6 0l2-2a2.5 2.5 0 0 0-3.6-3.6l-.9.9" />
    <path d="M9.5 6.5a2.5 2.5 0 0 0-3.6 0l-2 2a2.5 2.5 0 0 0 3.6 3.6l.9-.9" />
  </svg>
);

/** 条目悬停操作图标：删除（垃圾桶） */
const DELETE_ICON = (
  <svg
    viewBox="0 0 16 16"
    width="12"
    height="12"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.4}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 4.4h10M6.4 4.4V2.9h3.2v1.5M4.7 4.4l.5 8.1h5.6l.5-8.1M6.6 6.8v3.6M9.4 6.8v3.6" />
  </svg>
);
interface Props {
  card: CardInstance;
  layoutLocked: boolean;
  variant?: "desktop" | "drawer";
  drawerAxis?: "vertical" | "horizontal";
  onMoveInDrawer?: (direction: -1 | 1) => void;
  onUpdateCard: (next: CardInstance) => void;
  /** 抽屉态编辑/删除确认期间阻止失焦自动收起 */
  onModalOpenChange?: (open: boolean) => void;
  onUpdateLayout: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard: (cardId: string) => void;
}

/**
 * 密钥保险箱卡片：严禁渲染或输出任何凭据明文，仅展示脱敏掩码
 */
export function VaultCard({
  card,
  layoutLocked,
  variant = "desktop",
  drawerAxis = "vertical",
  onMoveInDrawer,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
  onModalOpenChange,
}: Props) {
  const themeAppearance = useThemeAppearance();
  const isCompactSquare =
    variant !== "drawer" &&
    resolveCardPresentation(card, themeAppearance).variant === "compact";
  const [entries, setEntries] = useState<VaultMaskedEntry[]>([]);
  const [locked, setLocked] = useState(false);
  const [lockMessage, setLockMessage] = useState<string | null>(null);
  const [masterInput, setMasterInput] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [countdownSec, setCountdownSec] = useState(0);
  const [addingOpen, setAddingOpen] = useState(false);
  // 正在编辑的条目 ID（null 表示当前是新增表单）
  const [editingId, setEditingId] = useState<string | null>(null);
  // 待二次确认删除的条目 ID
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [draftHost, setDraftHost] = useState("");
  const [draftUser, setDraftUser] = useState("");
  const [draftSecret, setDraftSecret] = useState("");
  const [errorTip, setErrorTip] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearTimer();
    };
  }, [clearTimer]);

  // 抽屉失焦守卫：新增/编辑表单或删除确认展开期间不外收起（架构红线 §5.2）
  useEffect(() => {
    onModalOpenChange?.(
      addingOpen || editingId !== null || pendingDeleteId !== null,
    );
  }, [addingOpen, editingId, pendingDeleteId, onModalOpenChange]);

  const loadEntries = useCallback(async () => {
    try {
      const list = await listVaultEntries();
      setEntries(list);
      setLocked(false);
      setLockMessage(null);
    } catch (err) {
      setLocked(true);
      setLockMessage(err instanceof Error ? err.message : "保险箱已锁定，请先解锁");
    }
  }, []);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  // 订阅跨窗口保险箱更新与抽屉显示事件，确保桌面态与滑入态条目同步
  useEffect(() => {
    let active = true;
    const syncVault = () => {
      if (active) {
        void loadEntries();
      }
    };
    const handleVisibility = () => {
      if (active && !document.hidden) {
        void loadEntries();
      }
    };
    window.addEventListener("focus", syncVault);
    document.addEventListener("visibilitychange", handleVisibility);

    const cleanups: Array<() => void> = [];
    const bind = (
      fn: () => Promise<(() => void) | void> | undefined,
    ) => {
      try {
        const res = fn();
        if (res && typeof res.then === "function") {
          void res.then((unsub) => {
            if (typeof unsub === "function") {
              if (active) {
                cleanups.push(unsub);
              } else {
                unsub();
              }
            }
          });
        }
      } catch {
        // 忽略非 Tauri 测试环境监听降级异常
      }
    };
    bind(() => listenEvent("state:vault-updated", syncVault));
    bind(() => listenEvent("drawer:shown", syncVault));

    return () => {
      active = false;
      window.removeEventListener("focus", syncVault);
      document.removeEventListener("visibilitychange", handleVisibility);
      cleanups.forEach((unsub) => unsub());
    };
  }, [loadEntries]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = masterInput;
    setMasterInput("");
    try {
      await unlockVault(candidate || null);
      await loadEntries();
    } catch (err) {
      setLockMessage(err instanceof Error ? err.message : "解锁失败");
    }
  };

  const handleCopyEntry = async (entryId: string) => {
    setErrorTip(null);
    try {
      await copyVaultSecretAndScheduleClear(entryId);
      clearTimer();
      setCopiedId(entryId);
      setCountdownSec(30);
      timerRef.current = window.setInterval(() => {
        setCountdownSec((prev) => {
          if (prev <= 1) {
            clearTimer();
            setCopiedId(null);
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    } catch (err) {
      setErrorTip(err instanceof Error ? err.message : "复制凭据失败");
    }
  };

  const resetForm = () => {
    setDraftLabel("");
    setDraftHost("");
    setDraftUser("");
    setDraftSecret("");
    setEditingId(null);
    setAddingOpen(false);
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const secretToSave = draftSecret;
    setDraftSecret("");
    if (!draftLabel.trim()) {
      return;
    }
    // 新增必须有密钥；编辑允许留空以保留原密钥（由后端沿用旧值）
    if (!editingId && !secretToSave) {
      return;
    }
    try {
      await upsertVaultEntry({
        id: editingId ?? `vault-${Date.now()}`,
        label: draftLabel.trim(),
        host: draftHost.trim(),
        username: draftUser.trim(),
        secret: secretToSave,
      });
      resetForm();
      await loadEntries();
    } catch (err) {
      setErrorTip(err instanceof Error ? err.message : "保存凭据失败");
    }
  };

  const handleStartEdit = (entry: VaultMaskedEntry) => {
    if (entry.source === "mail") {
      return;
    }
    setErrorTip(null);
    setEditingId(entry.id);
    setDraftLabel(entry.label);
    setDraftHost(entry.host);
    setDraftUser(entry.username);
    setDraftSecret("");
    setAddingOpen(false);
    setPendingDeleteId(null);
  };

  const handleDeleteEntry = async (entryId: string) => {
    setErrorTip(null);
    try {
      await deleteVaultEntry(entryId);
      setPendingDeleteId(null);
      if (editingId === entryId) {
        resetForm();
      }
      await loadEntries();
    } catch (err) {
      setErrorTip(err instanceof Error ? err.message : "删除凭据失败");
    }
  };

  const formBlock = (
    <form
      onSubmit={handleAddSubmit}
      className="rounded-xl p-2.5 td-surface-item border td-border-soft space-y-1.5 text-xs"
    >
      <div className="text-[0.625rem] font-medium text-[var(--td-text-muted)]">
        {editingId ? "编辑凭据（密钥留空表示保持不变）" : "新增凭据"}
      </div>
      <input
        type="text"
        required
        value={draftLabel}
        onChange={(e) => setDraftLabel(e.target.value)}
        placeholder="名称（例如：Prod-HK-01）"
        className="w-full rounded-lg px-2 py-1 border td-border-soft td-input-surface text-slate-900"
      />
      <input
        type="text"
        value={draftHost}
        onChange={(e) => setDraftHost(e.target.value)}
        placeholder="主机 / 地址（可选）"
        className="w-full rounded-lg px-2 py-1 border td-border-soft td-input-surface text-slate-900"
      />
      <input
        type="text"
        value={draftUser}
        onChange={(e) => setDraftUser(e.target.value)}
        placeholder="用户名（可选）"
        className="w-full rounded-lg px-2 py-1 border td-border-soft td-input-surface text-slate-900"
      />
      <input
        type="password"
        required={!editingId}
        value={draftSecret}
        onChange={(e) => setDraftSecret(e.target.value)}
        placeholder={
          editingId
            ? "留空保留原密钥，填写则覆盖"
            : "密钥 / 密码（加密落盘）"
        }
        className="w-full rounded-lg px-2 py-1 border td-border-soft td-input-surface text-slate-900"
      />
      <div className="flex justify-end gap-1.5 pt-0.5">
        <button
          type="button"
          data-testid="vault-form-cancel"
          onClick={resetForm}
          className="px-2 py-1 rounded-md td-surface-hover text-[0.625rem]"
        >
          取消
        </button>
        <button
          type="submit"
          data-testid="vault-form-submit"
          className="px-2.5 py-1 rounded-md bg-[var(--td-accent)] text-white text-[0.625rem] hover:brightness-110 active:scale-[0.98] transition"
        >
          {editingId ? "保存修改" : "加密保存"}
        </button>
      </div>
    </form>
  );

  return (
    <CardShell
      card={card}
      layoutLocked={layoutLocked}
      variant={variant}
      drawerAxis={drawerAxis}
      onMoveInDrawer={onMoveInDrawer}
      onUpdateCard={onUpdateCard}
      onUpdateLayout={onUpdateLayout}
      onDeleteCard={onDeleteCard}
      extraHeaderActions={
        !locked ? (
          <button
            type="button"
            title="新增凭据"
            onClick={(e) => {
              e.stopPropagation();
              setEditingId(null);
              setDraftSecret("");
              setAddingOpen((prev) => !prev);
            }}
            className="w-6 h-6 rounded-lg flex items-center justify-center text-xs font-bold td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
          >
            +
          </button>
        ) : null
      }
    >
      <div className={isCompactSquare ? "space-y-1.5 h-full" : "space-y-2"}>
        {errorTip && (
          <div className="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-700 text-[0.625rem]">
            {errorTip}
          </div>
        )}

        {locked ? (
          <form
            onSubmit={handleUnlock}
            className={`rounded-xl td-surface-item border td-border-soft ${
              isCompactSquare ? "p-2 space-y-1.5" : "p-3 space-y-2"
            }`}
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <span>🔒</span>
              <span>保险箱已锁定</span>
            </div>
            {lockMessage && !isCompactSquare && (
              <p className="text-[0.625rem] text-[var(--td-text-muted)]">
                {lockMessage}
              </p>
            )}
            <input
              type="password"
              value={masterInput}
              onChange={(e) => setMasterInput(e.target.value)}
              placeholder={
                isCompactSquare
                  ? "主密码（空则直解）"
                  : "输入主密码（未设置可留空直接解锁）"
              }
              className="w-full rounded-lg px-2 py-1 text-xs border td-border-soft td-input-surface text-slate-900"
            />
            <button
              type="submit"
              className="w-full py-1.5 rounded-lg bg-[var(--td-accent)] text-white text-xs font-medium hover:brightness-110 active:scale-[0.98] transition"
            >
              解锁保险箱
            </button>
          </form>
        ) : (
          <>
            {(addingOpen || editingId !== null) &&
              (isCompactSquare ? (
                <ModalPortal>
                  <div
                    data-testid="vault-compact-modal"
                    data-hit-region="modal"
                    onClick={resetForm}
                    className="fixed inset-0 z-[80] flex items-center justify-center td-backdrop p-4"
                  >
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="w-[320px] max-w-[92vw] rounded-2xl border td-border-soft td-modal-surface p-3 shadow-2xl"
                    >
                      {formBlock}
                    </div>
                  </div>
                </ModalPortal>
              ) : (
                formBlock
              ))}

            {entries.length === 0 ? (
              <div
                className={`${
                  isCompactSquare ? "py-4 text-[0.625rem]" : "py-8 text-[0.6875rem]"
                } text-center text-[var(--td-text-muted)]`}
              >
                {isCompactSquare ? "暂无凭据，点 + 新增" : "暂无保险箱凭据，悬停标题栏点击 + 新增"}
              </div>
            ) : (
              entries.map((entry) => {
                const isCopied = copiedId === entry.id && countdownSec > 0;
                const isMailEntry = entry.source === "mail";
                const isConfirming = pendingDeleteId === entry.id;
                return (
                  <div
                    key={entry.id}
                    style={
                      {
                        "--tile-rgb": isMailEntry
                          ? METRO_TONE_RGB.url
                          : METRO_TONE_RGB.vault,
                      } as CSSProperties
                    }
                    className="group relative rounded-xl td-surface-row td-card-item overflow-hidden"
                  >
                    <div className="flex items-center">
                      <button
                        type="button"
                        data-testid={`vault-copy-${entry.id}`}
                        onClick={() => void handleCopyEntry(entry.id)}
                        title="复制为可读文本（名称 / 主机 / 账号 / 密码）"
                        className="flex-1 min-w-0 text-left flex items-center gap-2 px-2.5 py-2 pr-9"
                      >
                        <span className="text-amber-600 shrink-0">🛡️</span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-xs font-medium truncate text-[var(--td-text-primary)]">
                              {entry.label}
                            </span>
                            {isMailEntry && (
                              <span
                                data-testid={`vault-source-badge-${entry.id}`}
                                title="由邮箱卡片自动创建并同步"
                                className="px-1 py-px rounded bg-sky-500/15 text-sky-700 text-[0.5625rem] shrink-0"
                              >
                                邮箱联动
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 min-w-0 text-[0.625rem] text-[var(--td-text-muted)]">
                            <span className="truncate">
                              {[entry.host, entry.username, entry.maskedSecret || "••••••••"]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                            {isCopied && (
                              <span className="px-1 py-px rounded bg-emerald-600 text-white text-[0.5625rem] font-medium shrink-0">
                                已复制 {countdownSec}s
                              </span>
                            )}
                          </div>
                        </div>
                      </button>

                      {/* 悬停或键盘聚焦时才浮出，平时不挤占条目文字空间 */}
                      <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5 opacity-0 pointer-events-none transition-opacity duration-150 group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto">
                        {isMailEntry ? (
                          <span
                            data-testid={`vault-managed-${entry.id}`}
                            title="由邮箱卡片自动创建并同步，请在邮箱卡片的账号设置中修改或删除"
                            className="w-6 h-6 grid place-items-center rounded-md text-sky-700/70"
                          >
                            {MANAGED_ICON}
                          </span>
                        ) : (
                          <>
                            <button
                              type="button"
                              data-testid={`vault-edit-${entry.id}`}
                              aria-label="编辑凭据"
                              title="编辑凭据"
                              onClick={() => handleStartEdit(entry)}
                              className="w-6 h-6 grid place-items-center rounded-md text-[var(--td-text-muted)] hover:td-surface-hover hover:text-[var(--td-text-primary)]"
                            >
                              {EDIT_ICON}
                            </button>
                            <button
                              type="button"
                              data-testid={`vault-delete-${entry.id}`}
                              aria-label="删除凭据"
                              title="删除凭据"
                              onClick={() => {
                                setErrorTip(null);
                                setPendingDeleteId((prev) =>
                                  prev === entry.id ? null : entry.id,
                                );
                              }}
                              className="w-6 h-6 grid place-items-center rounded-md text-[var(--td-text-muted)] hover:bg-rose-500/15 hover:text-rose-600"
                            >
                              {DELETE_ICON}
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {isConfirming && (
                      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-rose-500/10 border-t border-rose-500/20 text-[0.625rem]">
                        <span className="truncate">确认删除「{entry.label}」？</span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => setPendingDeleteId(null)}
                            className="px-1.5 py-0.5 rounded-md td-surface-hover"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            data-testid={`vault-delete-confirm-${entry.id}`}
                            onClick={() => void handleDeleteEntry(entry.id)}
                            className="px-1.5 py-0.5 rounded-md bg-rose-600 text-white"
                          >
                            确认删除
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </>
        )}
      </div>
    </CardShell>
  );
}
