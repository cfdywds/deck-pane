// 收件人输入：芯片 + 通讯录补全（键盘 ↑↓ 选择、回车确认、退格删除）
import { useEffect, useMemo, useState } from "react";
import type { KeyboardEvent } from "react";
import type { IndexedContact } from "../../shared/mailContacts";
import { isEmailAddress, normalizeRecipientInput, searchContacts } from "../../shared/mailContacts";
import { ContactAvatar } from "./Avatar";

interface Props {
  /** 行标签（收件人 / 抄送 / 密送） */
  label: string;
  /** 已选地址 */
  value: string[];
  /** 变更回调 */
  onChange: (next: string[]) => void;
  /** 通讯录索引 */
  contacts: IndexedContact[];
  /** 占位文案 */
  placeholder?: string;
  /** 只读态 */
  disabled?: boolean;
  /** 测试标识 */
  testId?: string;
  /** 可选远程联想回调（Exchange EWS GAL 实时查询，输入 ≥2 字符时防抖触发） */
  onRemoteQuery?: (query: string) => void;
  /** 远程查询进行中 */
  remoteBusy?: boolean;
}

/** 按显示名反查联系人（用于芯片展示） */
function findContact(contacts: IndexedContact[], address: string): IndexedContact | undefined {
  const lowered = address.toLowerCase();
  return contacts.find((contact) => contact.email.toLowerCase() === lowered);
}

/** 收件人输入行 */
export function RecipientField({
  label,
  value,
  onChange,
  contacts,
  placeholder = "添加收件人",
  disabled = false,
  testId,
  onRemoteQuery,
  remoteBusy = false,
}: Props) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    const trimmed = query.trim();
    if (!onRemoteQuery || trimmed.length < 2 || disabled) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      onRemoteQuery(trimmed);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [query, onRemoteQuery, disabled]);

  const suggestions = useMemo(
    () => (query.trim() ? searchContacts(contacts, query, 6) : []),
    [contacts, query],
  );

  const commit = (address: string) => {
    const trimmed = address.trim();
    if (!trimmed) {
      return;
    }
    if (!value.some((item) => item.toLowerCase() === trimmed.toLowerCase())) {
      onChange([...value, trimmed]);
    }
    setQuery("");
    setActiveIndex(0);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && suggestions.length > 0) {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % suggestions.length);
      return;
    }
    if (event.key === "ArrowUp" && suggestions.length > 0) {
      event.preventDefault();
      setActiveIndex((index) => (index - 1 + suggestions.length) % suggestions.length);
      return;
    }
    if (event.key === "Enter" || event.key === "Tab" || event.key === ",") {
      if (suggestions.length > 0 && query.trim()) {
        event.preventDefault();
        commit(suggestions[Math.min(activeIndex, suggestions.length - 1)].email);
        return;
      }
      if (isEmailAddress(query)) {
        event.preventDefault();
        commit(query);
        return;
      }
      const parsed = normalizeRecipientInput(query);
      if (parsed.length > 0) {
        event.preventDefault();
        parsed.forEach(commit);
      }
      return;
    }
    if (event.key === "Backspace" && !query && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  return (
    <div className="flex items-start gap-2 border-b td-border-soft py-2" data-testid={testId}>
      <span className="w-11 shrink-0 pt-1 text-[11px] text-[var(--td-text-muted)]">{label}</span>
      <div className="relative min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {value.map((address) => {
            const contact = findContact(contacts, address);
            const name = contact?.displayName || address;
            return (
              <span
                key={address}
                className="inline-flex h-6 items-center gap-1.5 rounded-full pr-2 pl-1 text-[11px] text-[var(--td-text-primary)]"
                style={{ backgroundColor: "var(--td-item-bg)" }}
                title={address}
              >
                <ContactAvatar name={name} email={address} size={18} />
                <span className="max-w-[180px] truncate">{name}</span>
                {!disabled && (
                  <button
                    type="button"
                    aria-label={`移除 ${address}`}
                    className="text-[var(--td-text-muted)] hover:text-[var(--td-danger)]"
                    onClick={() => onChange(value.filter((item) => item !== address))}
                  >
                    ×
                  </button>
                )}
              </span>
            );
          })}
          <input
            type="text"
            value={query}
            disabled={disabled}
            placeholder={value.length === 0 ? placeholder : ""}
            className="h-6 min-w-[110px] flex-1 border-0 bg-transparent text-[12px] text-[var(--td-text-primary)] outline-none placeholder:text-[var(--td-text-muted)]"
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleKeyDown}
            onBlur={() => {
              // 失焦时把已输入的合法地址落成芯片，避免用户以为已经添加
              if (isEmailAddress(query)) {
                commit(query);
              }
            }}
          />
        </div>

        {(suggestions.length > 0 || remoteBusy) && (
          <div
            className="absolute top-full left-0 z-10 mt-1 w-full rounded-xl border td-border-soft td-modal-surface p-1 space-y-1 shadow-xl"
            data-hit-region="modal"
          >
            {remoteBusy && (
              <div className="px-2 py-1 text-[10px] text-[var(--td-text-muted)] border-b td-border-soft">
                正在检索 Exchange 企业通讯录…
              </div>
            )}
            {suggestions.map((contact, index) => (
              <button
                key={contact.id}
                type="button"
                data-active={index === activeIndex ? "true" : "false"}
                className="td-surface-menu-item flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => commit(contact.email)}
              >
                <ContactAvatar
                  name={contact.displayName || contact.email}
                  email={contact.email}
                  index={contact.avatarIndex}
                  size={22}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] text-[var(--td-text-primary)]">
                    {contact.displayName || contact.email}
                  </span>
                  <span className="block truncate text-[10px] text-[var(--td-text-muted)]">
                    {[contact.department, contact.email].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
