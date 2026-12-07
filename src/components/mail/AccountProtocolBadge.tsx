// 账号协议图标：让用户一眼区分 Exchange (EWS)、Gmail OAuth2 与标准 IMAP/SMTP
import { Building2, Mail, ShieldCheck } from "lucide-react";
import type { MailAccountSummary } from "../../shared/ipc";

interface Props {
  account: Pick<MailAccountSummary, "protocol" | "authType">;
  /** 是否同时展示协议文字标签（账号管理列表 / 写信页签可开，顶部窄页签只留图标） */
  showLabel?: boolean;
}

/** 识别账号对应的协议展示元信息 */
export function describeAccountProtocol(
  account: Pick<MailAccountSummary, "protocol" | "authType">,
): {
  kind: "exchange" | "oauth2" | "imap";
  shortLabel: string;
  title: string;
} {
  if (account.protocol === "exchange") {
    return {
      kind: "exchange",
      shortLabel: "Exchange",
      title: "Exchange (EWS HTTPS)",
    };
  }
  if (account.authType === "oauth2") {
    return {
      kind: "oauth2",
      shortLabel: "OAuth2",
      title: "IMAP + OAuth2",
    };
  }
  return {
    kind: "imap",
    shortLabel: "IMAP",
    title: "标准 IMAP / SMTP",
  };
}

/** 协议区分图标（全部颜色从主题变量获取，不硬编码色值） */
export function AccountProtocolBadge({ account, showLabel = false }: Props) {
  const info = describeAccountProtocol(account);
  const Icon =
    info.kind === "exchange"
      ? Building2
      : info.kind === "oauth2"
        ? ShieldCheck
        : Mail;
  const colorVar =
    info.kind === "exchange"
      ? "var(--td-accent)"
      : info.kind === "oauth2"
        ? "var(--td-success)"
        : "var(--td-text-muted)";

  if (showLabel) {
    return (
      <span
        data-testid={`mail-protocol-badge-${info.kind}`}
        title={info.title}
        className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium td-surface-hover border td-border-subtle"
        style={{ color: colorVar }}
      >
        <Icon size={10} strokeWidth={2} aria-hidden="true" />
        <span>{info.shortLabel}</span>
      </span>
    );
  }

  return (
    <span
      data-testid={`mail-protocol-icon-${info.kind}`}
      title={info.title}
      className="inline-flex shrink-0 items-center"
      style={{ color: colorVar }}
    >
      <Icon size={10} strokeWidth={2} aria-hidden="true" />
    </span>
  );
}
