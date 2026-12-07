// 写信弹窗：收件人芯片 + 通讯录补全 + 富文本正文 + 附件 + 本地草稿。
//
// 编辑器按需懒加载（TipTap 体积不小，只在打开写信时才载入）；
// 正文发送前经 mailHtml 清洗并内联样式，附件以 base64 上行（后端解码后组 MIME）。
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Loader2,
  Maximize2,
  Minimize2,
  Paperclip,
  Save,
  Send,
  X,
} from "lucide-react";
import type {
  MailAccountSummary,
  MailCommandError,
  MailDraft,
  SendMailOutcome,
} from "../../shared/ipc";
import {
  deleteMailDraft,
  resolveExchangeContacts,
  saveMailDraft,
  sendMail,
} from "../../shared/ipc";
import { indexContacts } from "../../shared/mailContacts";
import type { IndexedContact } from "../../shared/mailContacts";
import { htmlToPlainText, extractInlineImages, toEmailHtml } from "../../shared/mailHtml";
import { AccountProtocolBadge } from "./AccountProtocolBadge";
import { RecipientField } from "./RecipientField";

// 编辑器懒加载：TipTap 只在写信时载入，平时不占内存
const RichTextEditor = lazy(() =>
  import("./RichTextEditor").then((module) => ({ default: module.RichTextEditor })),
);

/** 单封附件上限（与后端 mime::MAX_ATTACHMENT_BYTES 保持一致） */
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

interface ComposeAttachment {
  name: string;
  mime: string;
  dataBase64: string;
  size: number;
}

interface Props {
  /** 可发件账号 */
  accounts: MailAccountSummary[];
  /** 默认发件账号 */
  defaultAccountId: string | null;
  /** 通讯录索引 */
  contacts: IndexedContact[];
  /** 从草稿打开 */
  initialDraft?: MailDraft | null;
  /** 关闭弹窗 */
  onClose: () => void;
  /** 发送成功（父级负责刷新与提示） */
  onSent: (outcome: SendMailOutcome) => void;
}

/** 把 Tauri 抛出的错误规范化为命令错误 */
function toCommandError(error: unknown): MailCommandError {
  if (error && typeof error === "object" && "kind" in error && "message" in error) {
    const candidate = error as Partial<MailCommandError>;
    return {
      kind: (candidate.kind ?? "config") as MailCommandError["kind"],
      message: String(candidate.message ?? "发送失败"),
      retryable: Boolean(candidate.retryable),
      serverReply: candidate.serverReply ?? null,
    };
  }
  return {
    kind: "config",
    message: error instanceof Error ? error.message : String(error ?? "发送失败"),
    retryable: false,
    serverReply: null,
  };
}

/** 把命令错误翻成用户能判断下一步的中文文案（按 kind 加前缀） */
function describeMailError(error: MailCommandError): string {
  const prefix: Partial<Record<MailCommandError["kind"], string>> = {
    locked: "邮件已锁定：",
    auth: "认证失败：",
    tls: "加密连接失败：",
    network: "网络不可达：",
    tooLarge: "附件超出服务器上限：",
    recipientRejected: "收件人被拒绝：",
    serverTemp: "服务器暂时不可用：",
    protocol: "服务器拒绝：",
  };
  return `${prefix[error.kind] ?? ""}${error.message}`;
}

/** 读取文件为 base64（去掉 data: 前缀） */
function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : "");
    };
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

/** 人类可读大小 */
function humanSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${bytes} B`;
}

/** 写信弹窗 */
export function ComposeModal({
  accounts,
  defaultAccountId,
  contacts,
  initialDraft = null,
  onClose,
  onSent,
}: Props) {
  const [accountId, setAccountId] = useState<string>(
    initialDraft?.accountId ?? defaultAccountId ?? accounts[0]?.id ?? "",
  );
  const [to, setTo] = useState<string[]>(initialDraft?.toAddrs ?? []);
  const [cc, setCc] = useState<string[]>(initialDraft?.ccAddrs ?? []);
  const [bcc, setBcc] = useState<string[]>(initialDraft?.bccAddrs ?? []);
  const [showCc, setShowCc] = useState(
    Boolean(initialDraft?.ccAddrs?.length || initialDraft?.bccAddrs?.length),
  );
  const [subject, setSubject] = useState(initialDraft?.subject ?? "");
  const [bodyHtml, setBodyHtml] = useState(initialDraft?.bodyHtml ?? "");
  const [bodyText, setBodyText] = useState(initialDraft?.bodyText ?? "");
  const [attachments, setAttachments] = useState<ComposeAttachment[]>([]);
  const [draftId, setDraftId] = useState<string | null>(
    initialDraft?.id?.trim() ? initialDraft.id : null,
  );
  const [fullscreen, setFullscreen] = useState(false);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<MailCommandError | null>(null);
  const [tip, setTip] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // 同一封邮件（含重试）复用同一 Message-ID，避免重复投递
  const messageIdRef = useRef<string>(
    `${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 10)}@deck-pane.local`,
  );
  const [dragging, setDragging] = useState(false);
  const [galContacts, setGalContacts] = useState<IndexedContact[]>([]);
  const [galBusy, setGalBusy] = useState(false);

  const activeAccount = useMemo(
    () => accounts.find((account) => account.id === accountId) ?? accounts[0] ?? null,
    [accounts, accountId],
  );

  // 合并本地通讯录与实时解析到的 Exchange GAL 联系人（按邮箱去重）
  const mergedContacts = useMemo(() => {
    if (galContacts.length === 0) {
      return contacts;
    }
    const existingEmails = new Set(contacts.map((c) => c.email.toLowerCase()));
    const extra = galContacts.filter((c) => !existingEmails.has(c.email.toLowerCase()));
    return extra.length > 0 ? [...contacts, ...extra] : contacts;
  }, [contacts, galContacts]);

  const handleExchangeGalLookup = useCallback(
    (keyword: string) => {
      if (!activeAccount || activeAccount.protocol !== "exchange") {
        return;
      }
      setGalBusy(true);
      void resolveExchangeContacts(activeAccount.id, keyword)
        .then((rows) => {
          if (rows && rows.length > 0) {
            const indexed = indexContacts(rows);
            setGalContacts((previous) => {
              const map = new Map(previous.map((item) => [item.email.toLowerCase(), item]));
              for (const item of indexed) {
                map.set(item.email.toLowerCase(), item);
              }
              return Array.from(map.values());
            });
          }
        })
        .catch(() => {
          // 网络查询失败不阻塞本地手动输入或本地拼音检索
        })
        .finally(() => setGalBusy(false));
    },
    [activeAccount],
  );

  const totalAttachmentBytes = useMemo(
    () => attachments.reduce((sum, item) => sum + item.size, 0),
    [attachments],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !sending) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, sending]);

  const addFiles = async (files: File[]) => {
    if (files.length === 0) {
      return;
    }
    let budget = MAX_ATTACHMENT_BYTES - totalAttachmentBytes;
    const added: ComposeAttachment[] = [];
    for (const file of files) {
      if (file.size > budget) {
        setError({
          kind: "tooLarge",
          message: `附件「${file.name}」超出剩余额度（单封上限 10 MB）`,
          retryable: false,
          serverReply: null,
        });
        continue;
      }
      try {
        const dataBase64 = await readAsBase64(file);
        added.push({
          name: file.name,
          mime: file.type || "application/octet-stream",
          dataBase64,
          size: file.size,
        });
        budget -= file.size;
      } catch (readError) {
        setError({
          kind: "config",
          message: readError instanceof Error ? readError.message : "读取附件失败",
          retryable: false,
          serverReply: null,
        });
      }
    }
    if (added.length > 0) {
      setAttachments((previous) => [...previous, ...added]);
      setError(null);
    }
  };

  const handleSend = async () => {
    if (sending) {
      return;
    }
    if (to.length === 0) {
      setError({
        kind: "config",
        message: "请至少填写一个收件人",
        retryable: false,
        serverReply: null,
      });
      return;
    }
    if (!accountId) {
      setError({
        kind: "config",
        message: "请选择发件账号",
        retryable: false,
        serverReply: null,
      });
      return;
    }
    setSending(true);
    setError(null);
    setTip(null);
    try {
      // 先内联样式化，再把 data URL 配图抽成 cid 引用（邮件客户端不认 data URL）
      const inlined = extractInlineImages(toEmailHtml(bodyHtml));
      const plain = bodyText || htmlToPlainText(inlined.html);
      const outcome = await sendMail({
        accountId,
        to,
        cc,
        bcc,
        subject,
        bodyHtml: inlined.html,
        bodyText: plain,
        attachments: attachments.map((item) => ({
          name: item.name,
          mime: item.mime,
          dataBase64: item.dataBase64,
        })),
        inlineImages: inlined.images,
        messageId: messageIdRef.current,
        draftId,
      });
      onSent(outcome);
    } catch (sendError) {
      setError(toCommandError(sendError));
    } finally {
      setSending(false);
    }
  };

  const handleSaveDraft = async () => {
    if (saving) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await saveMailDraft({
        id: draftId,
        accountId,
        toAddrs: to,
        ccAddrs: cc,
        bccAddrs: bcc,
        subject,
        bodyHtml,
        bodyText: bodyText || htmlToPlainText(bodyHtml),
      });
      setDraftId(saved.id);
      setTip("草稿已保存到本地");
    } catch (saveError) {
      setError(toCommandError(saveError));
    } finally {
      setSaving(false);
    }
  };

  const handleClose = async () => {
    // 有实质内容但未发送时，关闭前落一份草稿，避免误关丢字
    const hasContent = to.length > 0 || subject.trim() || bodyHtml.trim();
    if (hasContent && !sending) {
      try {
        const saved = await saveMailDraft({
          id: draftId,
          accountId,
          toAddrs: to,
          ccAddrs: cc,
          bccAddrs: bcc,
          subject,
          bodyHtml,
          bodyText: bodyText || htmlToPlainText(bodyHtml),
        });
        setDraftId(saved.id);
      } catch {
        // 草稿保存失败不阻塞关闭
      }
    }
    onClose();
  };

  const handleDiscardDraft = async () => {
    if (draftId) {
      try {
        await deleteMailDraft(draftId);
      } catch {
        // 忽略删除失败
      }
    }
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center td-backdrop p-4"
      data-hit-region="modal"
      data-testid="mail-compose"
      onClick={() => void handleClose()}
    >
      <div
        className={`flex max-h-[88vh] w-full flex-col overflow-hidden rounded-2xl border td-border-soft td-modal-surface shadow-2xl ${
          fullscreen ? "max-w-[min(960px,92vw)] h-[84vh]" : "max-w-[680px]"
        }`}
        onClick={(event) => event.stopPropagation()}
        onPaste={(event) => {
          const files = Array.from(event.clipboardData.files);
          if (files.length > 0) {
            event.preventDefault();
            void addFiles(files);
          }
        }}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) {
            event.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragging(false);
          }
        }}
        onDrop={(event) => {
          const files = Array.from(event.dataTransfer.files);
          setDragging(false);
          if (files.length > 0) {
            event.preventDefault();
            void addFiles(files);
          }
        }}
        style={
          dragging
            ? { outline: "2px dashed var(--td-accent)", outlineOffset: "-4px" }
            : undefined
        }
        data-dragging={dragging ? "true" : "false"}
      >
        <div className="flex items-center gap-2 border-b td-border-soft px-4 py-2.5">
          <span className="text-[13.5px] font-semibold text-[var(--td-text-primary)]">写邮件</span>
          <select
            value={accountId}
            disabled={sending}
            onChange={(event) => setAccountId(event.target.value)}
            className="rounded-lg border td-border-soft bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--td-text-muted)] outline-none"
            aria-label="发件账号"
            data-testid="mail-compose-account"
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label} · {account.email}
              </option>
            ))}
          </select>
          {activeAccount && <AccountProtocolBadge account={activeAccount} showLabel />}
          <span className="flex-1" />
          <button
            type="button"
            title={fullscreen ? "退出全屏" : "全屏编辑"}
            aria-label={fullscreen ? "退出全屏" : "全屏编辑"}
            onClick={() => setFullscreen((value) => !value)}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--td-text-muted)] hover:td-surface-hover"
          >
            {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button
            type="button"
            title="关闭"
            aria-label="关闭"
            onClick={() => void handleClose()}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--td-text-muted)] hover:td-surface-hover"
          >
            <X size={15} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">
          <RecipientField
            label="收件人"
            value={to}
            onChange={setTo}
            contacts={mergedContacts}
            disabled={sending}
            testId="mail-compose-to"
            onRemoteQuery={
              activeAccount?.protocol === "exchange" ? handleExchangeGalLookup : undefined
            }
            remoteBusy={galBusy}
          />
          {showCc ? (
            <>
              <RecipientField
                label="抄送"
                value={cc}
                onChange={setCc}
                contacts={mergedContacts}
                disabled={sending}
                testId="mail-compose-cc"
                onRemoteQuery={
                  activeAccount?.protocol === "exchange" ? handleExchangeGalLookup : undefined
                }
                remoteBusy={galBusy}
              />
              <RecipientField
                label="密送"
                value={bcc}
                onChange={setBcc}
                contacts={mergedContacts}
                disabled={sending}
                testId="mail-compose-bcc"
                onRemoteQuery={
                  activeAccount?.protocol === "exchange" ? handleExchangeGalLookup : undefined
                }
                remoteBusy={galBusy}
              />
            </>
          ) : (
            <button
              type="button"
              onClick={() => setShowCc(true)}
              className="py-1 text-[11px] text-[var(--td-text-muted)] hover:text-[var(--td-accent)]"
            >
              添加抄送 / 密送
            </button>
          )}

          <div className="flex items-center gap-2 border-b td-border-soft py-2">
            <span className="w-11 shrink-0 text-[11px] text-[var(--td-text-muted)]">主题</span>
            <input
              type="text"
              value={subject}
              disabled={sending}
              placeholder="邮件主题"
              onChange={(event) => setSubject(event.target.value)}
              className="min-w-0 flex-1 border-0 bg-transparent text-[13px] text-[var(--td-text-primary)] outline-none placeholder:text-[var(--td-text-muted)]"
              data-testid="mail-compose-subject"
            />
          </div>

          <div className={`py-2 ${fullscreen ? "flex flex-1 flex-col min-h-0" : ""}`}>
            <Suspense
              fallback={
                <div className="flex h-[240px] items-center justify-center text-[11px] text-[var(--td-text-muted)]">
                  正在加载编辑器…
                </div>
              }
            >
              <RichTextEditor
                initialHtml={initialDraft?.bodyHtml ?? ""}
                disabled={sending}
                fullscreen={fullscreen}
                onChange={(html, text) => {
                  setBodyHtml(html);
                  setBodyText(text);
                }}
              />
            </Suspense>
          </div>

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pb-2">
              {attachments.map((item, index) => (
                <span
                  key={`${item.name}-${index}`}
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11px] text-[var(--td-text-primary)]"
                  style={{ backgroundColor: "var(--td-item-bg)" }}
                >
                  <Paperclip size={12} className="text-[var(--td-text-muted)]" />
                  <span className="max-w-[180px] truncate">{item.name}</span>
                  <span className="text-[10px] text-[var(--td-text-muted)]">
                    {humanSize(item.size)}
                  </span>
                  <button
                    type="button"
                    aria-label={`移除附件 ${item.name}`}
                    onClick={() =>
                      setAttachments((previous) => previous.filter((_, index2) => index2 !== index))
                    }
                    className="text-[var(--td-text-muted)] hover:text-[var(--td-danger)]"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          {(error || tip) && (
            <div className="pb-2">
              {error && (
                <div
                  className="flex items-start gap-1.5 rounded-lg td-error-surface px-2 py-1.5 text-[11px]"
                  data-testid="mail-compose-error"
                >
                  <AlertCircle size={13} className="mt-0.5 shrink-0" />
                  <span className="min-w-0 break-words">
                    {describeMailError(error)}
                    {error.retryable && (
                      <button
                        type="button"
                        onClick={() => void handleSend()}
                        className="ml-2 underline"
                      >
                        重试
                      </button>
                    )}
                  </span>
                </div>
              )}
              {tip && (
                <div className="rounded-lg td-success-surface px-2 py-1.5 text-[11px]">
                  {tip}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 border-t td-border-soft px-4 py-2.5">
          <button
            type="button"
            disabled={sending}
            onClick={() => void handleSend()}
            className="inline-flex h-8 items-center gap-1.5 rounded-xl px-4 text-[12.5px] font-semibold text-white shadow-sm disabled:opacity-60"
            style={{ backgroundColor: "var(--td-accent)" }}
            data-testid="mail-compose-send"
          >
            {sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
            发送
          </button>
          <button
            type="button"
            disabled={saving || sending}
            onClick={() => void handleSaveDraft()}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] text-[var(--td-text-muted)] hover:td-surface-hover disabled:opacity-50"
            data-testid="mail-compose-draft"
          >
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
            存草稿
          </button>
          <button
            type="button"
            disabled={sending}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] text-[var(--td-text-muted)] hover:td-surface-hover"
          >
            <Paperclip size={13} />
            添加附件
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            data-testid="mail-compose-file"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              void addFiles(files);
            }}
          />
          {draftId && (
            <button
              type="button"
              onClick={() => void handleDiscardDraft()}
              className="text-[11px] text-[var(--td-text-muted)] hover:text-[var(--td-danger)]"
            >
              丢弃草稿
            </button>
          )}
          <span className="ml-auto text-right text-[10px] leading-[1.4] text-[var(--td-text-muted)]">
            {activeAccount ? `${activeAccount.label} 发件` : "未选择账号"} · 附件{" "}
            {humanSize(totalAttachmentBytes)} / 10 MB
            <br />
            机密内容请先确认收件人
          </span>
        </div>
      </div>
    </div>
  );
}
