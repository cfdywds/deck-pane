// 私密卡片锁定态：正文不挂载，只保留标题与解锁入口
interface PrivacyLockOverlayProps {
  /** 卡片名称，用于「XX 已锁定」文案 */
  title: string;
  hint?: string;
  busy?: boolean;
  error?: string | null;
  onUnlock: () => void;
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
  onUnlock,
}: PrivacyLockOverlayProps) {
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
      <button
        type="button"
        onClick={onUnlock}
        disabled={busy}
        data-testid="privacy-unlock-button"
        className="px-3 py-1.5 rounded-lg bg-[var(--td-accent)] text-white text-[11px] font-medium hover:brightness-110 disabled:opacity-60 disabled:cursor-not-allowed"
      >
        {busy ? "验证中…" : "解锁"}
      </button>
      {error && (
        <p className="text-[10px] text-red-500 leading-relaxed">{error}</p>
      )}
    </div>
  );
}
