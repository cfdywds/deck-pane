// 私密卡片锁定态：正文不挂载，只保留标题与解锁入口（Hello 主，主密码兜底）
import { useState } from "react";

interface PrivacyLockOverlayProps {
  /** 卡片名称，用于「XX 已锁定」文案 */
  title: string;
  hint?: string;
  busy?: boolean;
  error?: string | null;
  /** Hello 不可用时切换为主密码输入 */
  needPassword?: boolean;
  onUnlock: () => void;
  onUnlockWithPassword?: (password: string) => Promise<boolean>;
}

/**
 * 卡片锁定遮罩
 *
 * 刻意做成实心面板而不是半透明盖层：正文组件在锁定时**不挂载**，
 * 这样即使有残留 DOM 也拿不到内容，同时避免 blur 带来的显存开销。
 */
export function PrivacyLockOverlay({
  title,
  hint,
  busy = false,
  error,
  needPassword = false,
  onUnlock,
  onUnlockWithPassword,
}: PrivacyLockOverlayProps) {
  const [password, setPassword] = useState("");

  const submitPassword = async () => {
    if (!onUnlockWithPassword || password.trim().length === 0) {
      return;
    }
    const ok = await onUnlockWithPassword(password);
    if (ok) {
      setPassword("");
    }
  };

  return (
    <div
      data-testid="privacy-lock-overlay"
      className="h-full min-h-[120px] flex flex-col items-center justify-center gap-2 p-3 text-center"
    >
      <div className="text-lg leading-none" aria-hidden>
        🔒
      </div>
      <div className="text-xs font-semibold text-[var(--td-text-primary)]">
        {title}已锁定
      </div>
      <p className="text-[10px] leading-relaxed text-[var(--td-text-muted)]">
        {hint ?? "为保护隐私，内容已隐藏；解锁后可继续查看。"}
      </p>

      {needPassword ? (
        <div className="w-full max-w-[220px] flex items-center gap-1.5">
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                void submitPassword();
              }
            }}
            placeholder="输入主密码"
            data-testid="privacy-password-input"
            className="flex-1 min-w-0 rounded-lg px-2 py-1.5 text-[11px] border td-border-soft td-input-surface text-[var(--td-text-primary)]"
          />
          <button
            type="button"
            onClick={() => void submitPassword()}
            disabled={busy || password.trim().length === 0}
            data-testid="privacy-password-submit"
            className="px-2.5 py-1.5 rounded-lg bg-[var(--td-accent)] text-white text-[11px] font-medium disabled:opacity-60 disabled:cursor-not-allowed shrink-0"
          >
            {busy ? "验证中…" : "确认"}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={onUnlock}
          disabled={busy}
          data-testid="privacy-unlock-button"
          className="px-3 py-1.5 rounded-lg bg-[var(--td-accent)] text-white text-[11px] font-medium hover:brightness-110 disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {busy ? "验证中…" : "解锁"}
        </button>
      )}

      {error && (
        <p className="text-[10px] text-red-500 leading-relaxed">{error}</p>
      )}
    </div>
  );
}
