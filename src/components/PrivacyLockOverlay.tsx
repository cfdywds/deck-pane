// 私密卡片锁定态：正文不挂载，只保留标题与解锁入口（Hello 主，主密码兜底）
import { useEffect, useRef, useState } from "react";
import { Lock } from "lucide-react";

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
  /**
   * 紧凑胶囊形态（雪镜等主题的 compact shaped 卡片，如 368×48 邮箱胶囊）：
   * 画成与 CompactMailPill 同款的圆角胶囊表面并横向排布，避免竖排大面板溢出卡片。
   */
  compact?: boolean;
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
  compact = false,
}: PrivacyLockOverlayProps) {
  const [password, setPassword] = useState("");
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  // 点击解锁回退到主密码输入（或弹窗以密码态打开）时自动聚焦输入框
  useEffect(() => {
    if (!needPassword) {
      return;
    }
    passwordInputRef.current?.focus();
    const rafId = window.requestAnimationFrame(() => {
      passwordInputRef.current?.focus();
    });
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [needPassword]);

  const submitPassword = async () => {
    if (!onUnlockWithPassword || password.trim().length === 0) {
      return;
    }
    const ok = await onUnlockWithPassword(password);
    if (ok) {
      setPassword("");
    } else {
      passwordInputRef.current?.focus();
      passwordInputRef.current?.select();
    }
  };

  if (compact) {
    const hintText = hint ?? "为保护隐私，内容已隐藏；解锁后可继续查看。";
    return (
      <div
        data-testid="privacy-lock-overlay"
        data-compact="true"
        className="h-full w-full flex items-center justify-center"
      >
        <div
          data-testid="privacy-lock-pill"
          title={error ?? hintText}
          className="w-full h-full max-h-[56px] rounded-full flex items-center gap-2 px-3.5 select-none"
          style={{
            background: "var(--td-card-bg, rgba(246, 250, 255, 0.84))",
            border: "1px solid var(--td-card-border, rgba(255, 255, 255, 0.92))",
            boxShadow: "var(--td-card-shadow, 0 14px 34px rgba(14, 32, 58, 0.14))",
            color: "var(--td-text-primary, #0f172a)",
          }}
        >
          <span
            className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-[var(--td-accent)]"
            style={{ backgroundColor: "rgb(var(--td-accent-rgb, 2 132 199) / 0.14)" }}
            aria-hidden
          >
            <Lock size={13} />
          </span>
          <span className="text-xs font-semibold truncate shrink-0 max-w-[45%] text-[var(--td-text-primary)]">
            {title}已锁定
          </span>
          {needPassword ? (
            <div className="flex items-center gap-1.5 flex-1 min-w-0">
              <input
                ref={passwordInputRef}
                autoFocus
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    void submitPassword();
                  }
                }}
                placeholder={error ?? "输入主密码"}
                aria-label="输入主密码"
                data-testid="privacy-password-input"
                className={`flex-1 min-w-0 rounded-full px-2.5 py-1 text-[0.625rem] border td-border-soft td-input-surface text-[var(--td-text-primary)] outline-none ${
                  error ? "placeholder:text-[var(--td-danger)]" : ""
                }`}
              />
              <button
                type="button"
                onClick={() => void submitPassword()}
                disabled={busy || password.trim().length === 0}
                data-testid="privacy-password-submit"
                className="px-2.5 py-1 rounded-full bg-[var(--td-accent)] text-[var(--td-on-accent)] text-[0.6875rem] font-medium disabled:opacity-60 disabled:cursor-not-allowed shrink-0"
              >
                {busy ? "验证中…" : "确认"}
              </button>
            </div>
          ) : (
            <>
              <span
                className={`min-w-0 flex-1 truncate text-[0.625rem] leading-relaxed ${
                  error ? "text-[var(--td-danger)]" : "text-[var(--td-text-muted)]"
                }`}
              >
                {error ?? hintText}
              </span>
              <button
                type="button"
                onClick={onUnlock}
                disabled={busy}
                data-testid="privacy-unlock-button"
                className="px-3 py-1 rounded-full bg-[var(--td-accent)] text-[var(--td-on-accent)] text-[0.6875rem] font-medium hover:brightness-110 disabled:opacity-60 disabled:cursor-not-allowed shrink-0"
              >
                {busy ? "验证中…" : "解锁"}
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="privacy-lock-overlay"
      className="h-full min-h-[96px] flex flex-col items-center justify-center gap-1.5 p-2 text-center"
    >
      <div className="text-lg leading-none" aria-hidden>
        🔒
      </div>
      <div className="text-xs font-semibold text-[var(--td-text-primary)]">
        {title}已锁定
      </div>
      <p className="text-[0.625rem] leading-relaxed text-[var(--td-text-muted)]">
        {hint ?? "为保护隐私，内容已隐藏；解锁后可继续查看。"}
      </p>

      {needPassword ? (
        <div className="w-full max-w-[220px] flex items-center gap-1.5">
          <input
            ref={passwordInputRef}
            autoFocus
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
            className="flex-1 min-w-0 rounded-lg px-2 py-1.5 text-[0.6875rem] border td-border-soft td-input-surface text-[var(--td-text-primary)]"
          />
          <button
            type="button"
            onClick={() => void submitPassword()}
            disabled={busy || password.trim().length === 0}
            data-testid="privacy-password-submit"
            className="px-2.5 py-1.5 rounded-lg bg-[var(--td-accent)] text-white text-[0.6875rem] font-medium disabled:opacity-60 disabled:cursor-not-allowed shrink-0"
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
          className="px-3 py-1.5 rounded-lg bg-[var(--td-accent)] text-white text-[0.6875rem] font-medium hover:brightness-110 disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {busy ? "验证中…" : "解锁"}
        </button>
      )}

      {error && (
        <p className="text-[0.625rem] text-red-500 leading-relaxed">{error}</p>
      )}
    </div>
  );
}
