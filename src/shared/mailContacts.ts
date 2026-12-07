// 通讯录检索：拼音全拼 / 首字母 / 邮箱前缀 / 中文子串的内存索引。
//
// 联系人量级 1~3k，前端一次建索引后每次输入只做线性扫描（<10ms），
// 避免为每次按键往返 Rust 或引入 SQLite FTS。

import { pinyin } from "pinyin-pro";
import type { MailContact } from "./ipc";

/** 带拼音索引的联系人 */
export interface IndexedContact extends MailContact {
  /** 全拼（小写，无空格） */
  pinyinFull: string;
  /** 首字母（小写） */
  pinyinInitials: string;
  /** 头像配色令牌索引（1~6） */
  avatarIndex: number;
}

/** 把中文名转成全拼与首字母 */
export function buildPinyin(name: string): { full: string; initials: string } {
  const trimmed = name.trim();
  if (!trimmed) {
    return { full: "", initials: "" };
  }
  // 非中文直接用小写原文参与匹配
  const full = pinyin(trimmed, { toneType: "none", type: "array" })
    .join("")
    .replace(/\s+/g, "")
    .toLowerCase();
  const hasCjk = /[\u3400-\u9fff]/.test(trimmed);
  // 非中文时 pinyin-pro 会把整词当首字母返回，这里收敛成首字符
  const initials = hasCjk
    ? pinyin(trimmed, {
        pattern: "first",
        toneType: "none",
        type: "array",
      })
        .join("")
        .replace(/\s+/g, "")
        .toLowerCase()
    : trimmed.slice(0, 1).toLowerCase();
  return { full, initials };
}

/** 稳定地把邮箱映射到 6 个头像色之一 */
export function avatarIndexFor(email: string): number {
  let hash = 0;
  const value = email.toLowerCase();
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return (hash % 6) + 1;
}

/** 建立索引（同一批数据只做一次） */
export function indexContacts(contacts: MailContact[]): IndexedContact[] {
  return contacts.map((contact) => {
    const name = contact.displayName || contact.email;
    const { full, initials } = buildPinyin(name);
    return {
      ...contact,
      pinyinFull: full,
      pinyinInitials: initials,
      avatarIndex: avatarIndexFor(contact.email),
    };
  });
}

/** 头像首个可见字符（中文取首字，英文取首字母大写） */
export function avatarLabel(name: string, email: string): string {
  const source = (name || email).trim();
  if (!source) {
    return "?";
  }
  const first = Array.from(source)[0] ?? "?";
  return /[a-z]/i.test(first) ? first.toUpperCase() : first;
}

/**
 * 检索联系人。
 *
 * 排序：邮箱前缀 > 姓名前缀 > 全拼前缀 > 首字母前缀 > 姓名子串 > 全拼子串
 * > 邮箱前缀（兜底）> 邮箱子串 > 部门子串；同分时最近联系人优先。
 */
export function searchContacts(
  contacts: IndexedContact[],
  query: string,
  limit = 8,
): IndexedContact[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) {
    return [];
  }
  const scored: Array<{ contact: IndexedContact; score: number; recent: boolean }> = [];
  for (const contact of contacts) {
    const email = contact.email.toLowerCase();
    const name = (contact.displayName ?? "").toLowerCase();
    const department = (contact.department ?? "").toLowerCase();
    let score = -1;
    if (keyword.includes("@")) {
      if (email.startsWith(keyword)) {
        score = 100;
      } else if (email.includes(keyword)) {
        score = 55;
      }
    } else if (name.startsWith(keyword)) {
      score = 90;
    } else if (contact.pinyinFull.startsWith(keyword)) {
      score = 80;
    } else if (contact.pinyinInitials.startsWith(keyword)) {
      score = 70;
    } else if (name.includes(keyword)) {
      score = 60;
    } else if (contact.pinyinFull.includes(keyword)) {
      score = 50;
    } else if (email.startsWith(keyword)) {
      score = 45;
    } else if (email.includes(keyword)) {
      score = 30;
    } else if (department.includes(keyword)) {
      score = 20;
    }
    if (score >= 0) {
      scored.push({ contact, score, recent: contact.source === "history" });
    }
  }
  scored.sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score;
    }
    if (left.recent !== right.recent) {
      return left.recent ? -1 : 1;
    }
    return (left.contact.displayName || left.contact.email).localeCompare(
      right.contact.displayName || right.contact.email,
      "zh-Hans-CN",
    );
  });
  return scored.slice(0, limit).map((item) => item.contact);
}

/** 校验并规范化收件人输入（支持逗号 / 分号分隔的多地址） */
export function normalizeRecipientInput(raw: string): string[] {
  return raw
    .split(/[,;，；\s]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.includes("@"));
}

/** 是否为可用的邮箱地址 */
export function isEmailAddress(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 320) {
    return false;
  }
  if (/\s/.test(trimmed)) {
    return false;
  }
  const at = trimmed.indexOf("@");
  if (at <= 0 || at === trimmed.length - 1) {
    return false;
  }
  const domain = trimmed.slice(at + 1);
  return domain.includes(".") && !domain.includes(" ");
}
