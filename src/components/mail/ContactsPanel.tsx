// 通讯录与发件通道面板（邮箱卡片设置弹窗的「通讯录」页签）。
//
// 承担三件事：发件 SMTP 参数、地址簿 LDAP 参数、以及同步与诊断入口。
// 所有密码都复用账号已保存的保险箱条目，这里的表单不接收密码。
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, Send, Users } from "lucide-react";
import type { MailAccountSummary, MailChannelSettings, MailContact } from "../../shared/ipc";
import {
  getMailChannelSettings,
  listenContactsUpdated,
  queryContacts,
  resolveExchangeContacts,
  saveMailChannelSettings,
  syncContacts,
  testLdapConnection,
  testSmtpChannel,
} from "../../shared/ipc";
import { AccountProtocolBadge } from "./AccountProtocolBadge";
import { ContactAvatar } from "./Avatar";

interface Props {
  /** 全部邮箱账号 */
  accounts: MailAccountSummary[];
  /** 默认选中的账号 */
  defaultAccountId: string | null;
}

const FIELD_CLASS =
  "w-full rounded-lg border td-border-soft td-input-surface px-2 py-1 text-[11.5px] text-[var(--td-text-primary)] outline-none focus:border-[var(--td-accent)]";
const LABEL_CLASS = "block space-y-0.5 text-[10px] text-[var(--td-text-muted)]";
const BUTTON_CLASS =
  "inline-flex h-7 items-center gap-1 rounded-lg border td-border-soft px-2 text-[11px] text-[var(--td-text-primary)] hover:td-surface-hover disabled:opacity-50";

type Tone = "success" | "danger" | "muted";

/** 提取命令错误消息文本 */
function readErrorText(error: unknown): string {
  if (typeof error === "string" && error.trim()) {
    return error;
  }
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) {
      return message;
    }
  }
  return error instanceof Error && error.message ? error.message : String(error);
}

/** 通讯录与发件通道面板 */
export function ContactsPanel({ accounts, defaultAccountId }: Props) {
  const [accountId, setAccountId] = useState(defaultAccountId ?? accounts[0]?.id ?? "");
  const [settings, setSettings] = useState<MailChannelSettings | null>(null);
  const [contacts, setContacts] = useState<MailContact[]>([]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<"none" | "save" | "smtp" | "ldap" | "sync" | "gal">("none");
  const [message, setMessage] = useState<{ tone: Tone; text: string } | null>(null);

  const selectedAccount = useMemo(
    () => accounts.find((item) => item.id === accountId) ?? null,
    [accounts, accountId],
  );
  const isExchange = selectedAccount?.protocol === "exchange";

  const load = useCallback(async (id: string) => {
    if (!id) {
      return;
    }
    try {
      const [channel, list] = await Promise.all([getMailChannelSettings(id), queryContacts(id)]);
      setSettings(channel);
      setContacts(list);
    } catch (error) {
      setMessage({ tone: "danger", text: readErrorText(error) });
    }
  }, []);

  useEffect(() => {
    void load(accountId);
    let active = true;
    let unlisten: (() => void) | undefined;
    void listenContactsUpdated(() => {
      if (active) {
        void load(accountId);
      }
    })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unlisten?.();
    };
  }, [accountId, load]);

  const patch = (changes: Partial<MailChannelSettings>) => {
    setSettings((previous) => (previous ? { ...previous, ...changes } : previous));
  };

  const handleSave = async () => {
    if (!settings) {
      return;
    }
    setBusy("save");
    setMessage(null);
    try {
      const saved = await saveMailChannelSettings(settings);
      setSettings(saved);
      setMessage({ tone: "success", text: "发件与通讯录设置已保存" });
    } catch (error) {
      setMessage({ tone: "danger", text: readErrorText(error) });
    } finally {
      setBusy("none");
    }
  };

  const handleTestSmtp = async () => {
    setBusy("smtp");
    setMessage(null);
    try {
      const report = await testSmtpChannel(accountId);
      setMessage({
        tone: "success",
        text: isExchange
          ? `${report.greeting || "Exchange (EWS) 通道可用"} · ${report.authMechanism}`
          : `发件通道可用：${report.tls === "tls" ? "隐式 TLS" : "STARTTLS"} · ${
              report.authMechanism
            } 认证通过`,
      });
    } catch (error) {
      setMessage({ tone: "danger", text: readErrorText(error) });
    } finally {
      setBusy("none");
    }
  };

  const handleResolveGal = async () => {
    const trimmed = query.trim();
    if (!isExchange || !trimmed) {
      return;
    }
    setBusy("gal");
    setMessage(null);
    try {
      const resolved = await resolveExchangeContacts(accountId, trimmed);
      setMessage({
        tone: "success",
        text:
          resolved.length > 0
            ? `已从 Exchange 企业通讯录解析到 ${resolved.length} 位联系人并缓存到本地`
            : `Exchange 企业通讯录中未匹配到「${trimmed}」`,
      });
      await load(accountId);
    } catch (error) {
      setMessage({ tone: "danger", text: readErrorText(error) });
    } finally {
      setBusy("none");
    }
  };

  const handleTestLdap = async () => {
    setBusy("ldap");
    setMessage(null);
    try {
      const text = await testLdapConnection(accountId);
      setMessage({ tone: "success", text });
    } catch (error) {
      setMessage({ tone: "danger", text: readErrorText(error) });
    } finally {
      setBusy("none");
    }
  };

  const handleSync = async () => {
    setBusy("sync");
    setMessage(null);
    try {
      const summary = await syncContacts(accountId);
      setMessage({
        tone: "success",
        text: `${summary.incremental ? "增量" : "全量"}同步完成：本次 ${
          summary.fetched
        } 条，本地共 ${summary.total} 条`,
      });
      await load(accountId);
    } catch (error) {
      setMessage({ tone: "danger", text: readErrorText(error) });
    } finally {
      setBusy("none");
    }
  };

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) {
      return contacts.slice(0, 50);
    }
    return contacts
      .filter(
        (contact) =>
          contact.displayName.toLowerCase().includes(keyword) ||
          contact.email.toLowerCase().includes(keyword) ||
          contact.department.toLowerCase().includes(keyword),
      )
      .slice(0, 50);
  }, [contacts, query]);

  const lastSyncText = settings?.ldapLastSyncAt
    ? new Date(settings.ldapLastSyncAt * 1000).toLocaleString("zh-CN")
    : "尚未同步";

  return (
    <div className="space-y-2 text-[11px] text-[var(--td-text-primary)]" data-testid="mail-contacts-panel">
      <div className="flex items-center gap-1.5">
        <select
          value={accountId}
          onChange={(event) => setAccountId(event.target.value)}
          className={FIELD_CLASS}
          aria-label="通讯录账号"
          data-testid="mail-contacts-account"
        >
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.label} · {account.email}
            </option>
          ))}
        </select>
        {selectedAccount && <AccountProtocolBadge account={selectedAccount} showLabel />}
        <button
          type="button"
          className={BUTTON_CLASS}
          disabled={busy !== "none"}
          onClick={() => void handleSync()}
          data-testid="mail-contacts-sync"
        >
          {busy === "sync" ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <RefreshCw size={12} />
          )}
          {isExchange ? "同步个人联系人" : "同步通讯录"}
        </button>
      </div>

      {!settings ? (
        <div className="py-4 text-center text-[var(--td-text-muted)]">正在读取通道设置…</div>
      ) : isExchange ? (
        <>
          <section
            className="space-y-1.5 rounded-xl border td-border-soft p-2.5"
            data-testid="mail-exchange-channel-info"
          >
            <div className="flex items-center gap-1 text-[11px] font-semibold">
              <Send size={12} /> Exchange (EWS HTTPS) 统一通道
            </div>
            <p className="text-[10.5px] leading-relaxed text-[var(--td-text-muted)]">
              当前账号已启用通用 Exchange (EWS) 协议，收信、发件（自动保存「已发送」）与企业通讯录查询共用同一个账号配置，无需单独配置 SMTP 或明文 LDAP。
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className={BUTTON_CLASS}
                disabled={busy !== "none"}
                onClick={() => void handleTestSmtp()}
                data-testid="mail-smtp-test"
              >
                {busy === "smtp" ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Send size={12} />
                )}
                测试 EWS 通道
              </button>
              <span className="text-[10px] text-[var(--td-text-muted)]">
                本地已缓存 {contacts.length} 位联系人（上次同步：{lastSyncText}）
              </span>
            </div>
            {settings.ldapLastError && (
              <div className="break-words text-[10px]" style={{ color: "var(--td-danger)" }}>
                {settings.ldapLastError}
              </div>
            )}
          </section>

          {message && (
            <div
              className={`flex items-start gap-1 rounded-lg px-2 py-1 text-[10.5px] ${
                message.tone === "danger" ? "td-error-surface" : "td-success-surface"
              }`}
              data-testid="mail-contacts-message"
            >
              {message.tone === "danger" ? (
                <AlertCircle size={12} className="mt-0.5 shrink-0" />
              ) : (
                <CheckCircle2 size={12} className="mt-0.5 shrink-0" />
              )}
              <span className="min-w-0 break-words">{message.text}</span>
            </div>
          )}

          <ContactListSection
            contacts={filtered}
            query={query}
            placeholder="输入姓名 / 邮箱前缀，搜索本地或点击右侧查企业通讯录"
            emptyText="暂无本地联系人：可点「同步个人联系人」，或输入关键词点「查企业通讯录」即时拉取同事"
            onQueryChange={setQuery}
            onResolveGal={handleResolveGal}
            galBusy={busy === "gal"}
            disabled={busy !== "none"}
          />
        </>
      ) : (
        <>
          <section className="space-y-1.5 rounded-xl border td-border-soft p-2">
            <div className="flex items-center gap-1 text-[11px] font-semibold">
              <Send size={12} /> 发件（SMTP）
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <label className={`${LABEL_CLASS} col-span-2`}>
                服务器
                <input
                  className={FIELD_CLASS}
                  value={settings.smtpHost}
                  onChange={(event) => patch({ smtpHost: event.target.value })}
                  placeholder="mail.company.com"
                />
              </label>
              <label className={LABEL_CLASS}>
                端口
                <input
                  className={FIELD_CLASS}
                  type="number"
                  value={settings.smtpPort}
                  onChange={(event) =>
                    patch({ smtpPort: Number(event.target.value) || 0 })
                  }
                />
              </label>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <label className={LABEL_CLASS}>
                加密
                <select
                  className={FIELD_CLASS}
                  value={settings.smtpTlsMode}
                  onChange={(event) =>
                    patch({ smtpTlsMode: event.target.value as MailChannelSettings["smtpTlsMode"] })
                  }
                >
                  <option value="starttls">STARTTLS（587）</option>
                  <option value="ssl">隐式 TLS（465）</option>
                </select>
              </label>
              <label className={LABEL_CLASS}>
                认证
                <select
                  className={FIELD_CLASS}
                  value={settings.smtpAuth}
                  onChange={(event) =>
                    patch({ smtpAuth: event.target.value as MailChannelSettings["smtpAuth"] })
                  }
                >
                  <option value="plain">PLAIN（授权码）</option>
                  <option value="ntlm">NTLM（域账号）</option>
                </select>
              </label>
              <label className={LABEL_CLASS}>
                登录名
                <input
                  className={FIELD_CLASS}
                  value={settings.smtpLogin}
                  onChange={(event) => patch({ smtpLogin: event.target.value })}
                  placeholder="域\账号 或 UPN"
                />
              </label>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className={BUTTON_CLASS}
                disabled={busy !== "none"}
                onClick={() => void handleTestSmtp()}
                data-testid="mail-smtp-test"
              >
                {busy === "smtp" ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Send size={12} />
                )}
                测试发件通道
              </button>
              <span className="text-[10px] text-[var(--td-text-muted)]">
                只做连接与认证，不真正发信
              </span>
            </div>
          </section>

          <section className="space-y-1.5 rounded-xl border td-border-soft p-2">
            <div className="flex items-center gap-1 text-[11px] font-semibold">
              <Users size={12} /> 地址簿（LDAP）
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <label className={`${LABEL_CLASS} col-span-2`}>
                LDAP 主机
                <input
                  className={FIELD_CLASS}
                  value={settings.ldapHost}
                  onChange={(event) => patch({ ldapHost: event.target.value })}
                  placeholder="ldap.company.com"
                />
              </label>
              <label className={LABEL_CLASS}>
                端口
                <input
                  className={FIELD_CLASS}
                  type="number"
                  value={settings.ldapPort}
                  onChange={(event) =>
                    patch({ ldapPort: Number(event.target.value) || 389 })
                  }
                />
              </label>
            </div>
            <label className={LABEL_CLASS}>
              基准 DN
              <input
                className={FIELD_CLASS}
                value={settings.ldapBaseDn}
                onChange={(event) => patch({ ldapBaseDn: event.target.value })}
                placeholder="dc=company,dc=com"
              />
            </label>
            <label className={LABEL_CLASS}>
              绑定账号
              <input
                className={FIELD_CLASS}
                value={settings.ldapBindName}
                onChange={(event) => patch({ ldapBindName: event.target.value })}
                placeholder="域\账号 或 UPN"
              />
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className={BUTTON_CLASS}
                disabled={busy !== "none"}
                onClick={() => void handleTestLdap()}
                data-testid="mail-ldap-test"
              >
                {busy === "ldap" ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Users size={12} />
                )}
                测试 LDAP
              </button>
              <span className="text-[10px] text-[var(--td-text-muted)]">
                当前使用未加密 LDAP（389），仅限内网使用
              </span>
            </div>
            <div className="flex items-center justify-between text-[10px] text-[var(--td-text-muted)]">
              <span>上次同步：{lastSyncText}</span>
              <span>本地 {contacts.length} 人</span>
            </div>
            {settings.ldapLastError && (
              <div className="break-words text-[10px]" style={{ color: "var(--td-danger)" }}>
                {settings.ldapLastError}
              </div>
            )}
          </section>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className={BUTTON_CLASS}
              disabled={busy !== "none"}
              onClick={() => void handleSave()}
              data-testid="mail-channel-save"
            >
              {busy === "save" ? <Loader2 size={12} className="animate-spin" /> : null}
              保存设置
            </button>
            <span className="text-[10px] text-[var(--td-text-muted)]">
              密码沿用账号已保存的保险箱凭据
            </span>
          </div>

          {message && (
            <div
              className={`flex items-start gap-1 rounded-lg px-2 py-1 text-[10.5px] ${
                message.tone === "danger" ? "td-error-surface" : "td-success-surface"
              }`}
              data-testid="mail-contacts-message"
            >
              {message.tone === "danger" ? (
                <AlertCircle size={12} className="mt-0.5 shrink-0" />
              ) : (
                <CheckCircle2 size={12} className="mt-0.5 shrink-0" />
              )}
              <span className="min-w-0 break-words">{message.text}</span>
            </div>
          )}

          <ContactListSection
            contacts={filtered}
            query={query}
            placeholder="搜索姓名 / 邮箱 / 部门"
            emptyText="暂无联系人：填好 LDAP 参数后点「同步通讯录」"
            onQueryChange={setQuery}
          />
        </>
      )}
    </div>
  );
}

/** 联系人检索与结果展示区（LDAP 与 Exchange GAL 共用，避免重复列表结构） */
function ContactListSection({
  contacts,
  query,
  placeholder,
  emptyText,
  onQueryChange,
  onResolveGal,
  galBusy = false,
  disabled = false,
}: {
  contacts: MailContact[];
  query: string;
  placeholder: string;
  emptyText: string;
  onQueryChange: (value: string) => void;
  onResolveGal?: () => void;
  galBusy?: boolean;
  disabled?: boolean;
}) {
  return (
    <section className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <input
          className={FIELD_CLASS}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && onResolveGal && query.trim()) {
              event.preventDefault();
              onResolveGal();
            }
          }}
          placeholder={placeholder}
          data-testid="mail-contacts-search"
        />
        {onResolveGal && (
          <button
            type="button"
            className={BUTTON_CLASS}
            disabled={disabled || !query.trim()}
            onClick={onResolveGal}
            data-testid="mail-exchange-gal-search"
          >
            {galBusy ? <Loader2 size={12} className="animate-spin" /> : <Users size={12} />}
            查企业通讯录
          </button>
        )}
      </div>
      <div className="max-h-[220px] space-y-0.5 overflow-y-auto">
        {contacts.length === 0 ? (
          <div className="py-4 text-center text-[10.5px] text-[var(--td-text-muted)]">
            {emptyText}
          </div>
        ) : (
          contacts.map((contact) => (
            <div
              key={contact.id}
              className="flex items-center gap-2 rounded-lg px-1.5 py-1 td-surface-hover"
            >
              <ContactAvatar name={contact.displayName} email={contact.email} size={22} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[11.5px]">
                  {contact.displayName || contact.email}
                </span>
                <span className="block truncate text-[10px] text-[var(--td-text-muted)]">
                  {[contact.department, contact.email].filter(Boolean).join(" · ")}
                </span>
              </span>
              {(contact.source === "history" || contact.source === "ews_gal") && (
                <span className="shrink-0 rounded px-1 text-[9px] text-[var(--td-text-muted)] td-surface-item">
                  {contact.source === "history" ? "最近" : "GAL"}
                </span>
              )}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
