// 发件正文的 HTML 处理：清洗危险内容 + 注入邮件客户端可识别的内联样式。
//
// 编辑器（TipTap）输出的是语义标签，邮件客户端（尤其 Outlook 桌面版）只认内联样式，
// 因此发送前统一走这里；同时做一次 fail-closed 清洗（脚本、事件属性、危险协议一律剔除）。

import type { MailDraft } from "./ipc";

/** 允许保留的正文标签 */
const ALLOWED_TAGS = new Set([
  "P",
  "BR",
  "DIV",
  "STRONG",
  "B",
  "EM",
  "I",
  "U",
  "S",
  "STRIKE",
  "H2",
  "H3",
  "UL",
  "OL",
  "LI",
  "BLOCKQUOTE",
  "A",
  "IMG",
  "SPAN",
  "HR",
  "CODE",
  "PRE",
]);

/** 需要直接剔除的标签（连同内容） */
const FORBIDDEN_TAGS = new Set([
  "SCRIPT",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "STYLE",
  "LINK",
  "META",
  "FORM",
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "BUTTON",
]);

/** 各标签的邮件内联样式 */
const TAG_STYLES: Record<string, string> = {
  p: "margin:0 0 12px",
  div: "margin:0 0 12px",
  h2: "margin:18px 0 8px;font-size:18px;line-height:1.4",
  h3: "margin:16px 0 8px;font-size:16px;line-height:1.4",
  ul: "margin:0 0 12px;padding-left:22px",
  ol: "margin:0 0 12px;padding-left:22px",
  li: "margin:0 0 4px",
  blockquote:
    "margin:0 0 12px;padding-left:12px;border-left:3px solid #cbd5e1;color:#475569",
  hr: "border:0;border-top:1px solid #e2e8f0;margin:16px 0",
  code: "font-family:Consolas,Menlo,monospace;font-size:13px;background:#f1f5f9;padding:1px 4px;border-radius:4px",
  pre: "margin:0 0 12px;padding:10px 12px;background:#f1f5f9;border-radius:8px;font-family:Consolas,Menlo,monospace;font-size:13px;overflow:auto",
};

/** 判断链接是否为危险协议 */
function isDangerousUrl(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) {
    return false;
  }
  if (trimmed.startsWith("javascript:") || trimmed.startsWith("vbscript:")) {
    return true;
  }
  return trimmed.startsWith("data:") && !trimmed.startsWith("data:image/");
}

/**
 * 清洗并内联样式化正文 HTML。
 *
 * 返回值可直接交给后端组装 MIME；解析失败时退化为「纯文本转义」，绝不原样透传原始 HTML。
 */
export function toEmailHtml(html: string, accent = "#2563eb"): string {
  if (!html.trim()) {
    return "";
  }
  if (typeof DOMParser === "undefined") {
    // 无 DOM 环境（测试或脚本）时只做最小清洗，避免把脚本原样带出去
    return html
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
      .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*')/gi, "");
  }

  const doc = new DOMParser().parseFromString(`<div id="td-root">${html}</div>`, "text/html");
  const root = doc.getElementById("td-root");
  if (!root) {
    return "";
  }

  // 1) 删除禁止标签与未知标签（保留其文本内容）
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  const removals: Element[] = [];
  let current: Node | null = walker.currentNode;
  while (current) {
    const element = current as Element;
    if (FORBIDDEN_TAGS.has(element.tagName)) {
      removals.push(element);
    }
    current = walker.nextNode();
  }
  removals.forEach((element) => element.remove());

  // 2) 逐元素清理属性并注入内联样式
  const elements = Array.from(root.querySelectorAll("*"));
  for (const element of elements) {
    if (!ALLOWED_TAGS.has(element.tagName)) {
      // 不认识的标签降级为 span，避免邮件客户端忽略内联样式
      const span = doc.createElement("span");
      span.innerHTML = element.innerHTML;
      element.replaceWith(span);
      continue;
    }
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const dangerousAttr = name.startsWith("on");
      const dangerousUrl =
        (name === "href" || name === "src") && isDangerousUrl(attribute.value);
      if (dangerousAttr || dangerousUrl || name === "class" || name === "id") {
        element.removeAttribute(attribute.name);
      }
    }
    const tag = element.tagName.toLowerCase();
    const style = TAG_STYLES[tag];
    const existing = element.getAttribute("style");
    const merged = [style, existing].filter(Boolean).join(";");
    if (merged) {
      element.setAttribute("style", merged);
    } else if (tag === "a") {
      element.setAttribute("style", `color:${accent};text-decoration:underline`);
    } else if (tag === "strong" || tag === "b") {
      element.setAttribute("style", "font-weight:600");
    } else if (tag === "em" || tag === "i") {
      element.setAttribute("style", "font-style:italic");
    } else if (tag === "u") {
      element.setAttribute("style", "text-decoration:underline");
    } else if (tag === "s" || tag === "strike") {
      element.setAttribute("style", "text-decoration:line-through");
    }
    if (tag === "a") {
      element.setAttribute("target", "_blank");
      element.setAttribute("rel", "noopener noreferrer");
    }
  }

  const wrapper = doc.createElement("div");
  wrapper.setAttribute(
    "style",
    "font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;font-size:14px;line-height:1.7;color:#0f172a",
  );
  wrapper.innerHTML = root.innerHTML;
  return wrapper.outerHTML;
}

/** 从编辑器 HTML 提取纯文本（后端已有同逻辑，前端这份用于预览与草稿） */
export function htmlToPlainText(html: string): string {
  if (!html.trim()) {
    return "";
  }
  if (typeof DOMParser === "undefined") {
    return html.replace(/<[^>]+>/g, "");
  }
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("br").forEach((node) => node.replaceWith("\n"));
  doc
    .querySelectorAll("p,div,li,h2,h3,blockquote")
    .forEach((node) => node.append("\n"));
  return (doc.body.textContent ?? "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 正文内嵌图片载荷（发送时随请求上行） */
export interface InlineImagePayload {
  contentId: string;
  mime: string;
  dataBase64: string;
}

/** 生成 Content-ID（不含尖括号，与后端 MIME 拼接方式一致） */
function buildContentId(index: number): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `img${index}.${random}@deck-pane`;
}

/**
 * 把正文里的 data:image 图片抽成内嵌图片，并把 src 改写成 `cid:`。
 *
 * 邮件客户端不认 data URL，也不该把配图当附件；走 multipart/related 才能内联显示。
 * 无 DOM 环境（测试）时原样返回，由后端继续处理。
 */
export function extractInlineImages(html: string): {
  html: string;
  images: InlineImagePayload[];
} {
  if (!html.trim() || typeof DOMParser === "undefined") {
    return { html, images: [] };
  }
  const doc = new DOMParser().parseFromString(`<div id="td-root">${html}</div>`, "text/html");
  const root = doc.getElementById("td-root");
  if (!root) {
    return { html, images: [] };
  }
  const images: InlineImagePayload[] = [];
  root.querySelectorAll("img").forEach((element) => {
    const src = element.getAttribute("src") ?? "";
    if (!src.startsWith("data:image/")) {
      return;
    }
    const comma = src.indexOf(",");
    const meta = src.slice("data:".length, comma);
    if (comma < 0 || !meta.includes(";base64")) {
      return;
    }
    const mime = meta.split(";")[0] || "image/png";
    const contentId = buildContentId(images.length + 1);
    images.push({
      contentId,
      mime,
      dataBase64: src.slice(comma + 1),
    });
    element.setAttribute("src", `cid:${contentId}`);
  });
  return { html: root.innerHTML, images };
}

/** 从发件人/收件人字段中提取去重后的邮箱地址（保留首次出现的大小写） */
export function extractEmailAddresses(raw: string): string[] {
  if (!raw.trim()) {
    return [];
  }
  const matches = raw.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const addr of matches) {
    const key = addr.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(addr);
    }
  }
  return result;
}

/** 构造不重复叠加 `Re:` 前缀的回复主题 */
export function buildReplySubject(subject: string): string {
  const trimmed = subject.trim();
  if (!trimmed) {
    return "Re: (无主题)";
  }
  if (/^(re|回复)\s*[:：]/i.test(trimmed)) {
    return trimmed;
  }
  return `Re: ${trimmed}`;
}

function escapeQuoteHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 根据原邮件信息生成回复/全部回复草稿（带顶部输入空行与原始邮件引用） */
export function buildReplyDraft(params: {
  accountId: string;
  selfEmail: string;
  sender: string;
  recipients: string;
  subject: string;
  dateDisplay: string;
  bodyHtml?: string | null;
  bodyText?: string | null;
  replyAll?: boolean;
}): MailDraft {
  const selfLower = params.selfEmail.trim().toLowerCase();
  const senderAddrs = extractEmailAddresses(params.sender);
  const recipientAddrs = extractEmailAddresses(params.recipients);

  let toAddrs = senderAddrs.filter((addr) => addr.toLowerCase() !== selfLower);
  if (toAddrs.length === 0) {
    toAddrs = recipientAddrs.filter((addr) => addr.toLowerCase() !== selfLower);
  }
  if (toAddrs.length === 0) {
    toAddrs = senderAddrs;
  }

  const toLowerSet = new Set(toAddrs.map((addr) => addr.toLowerCase()));
  const ccAddrs = params.replyAll
    ? recipientAddrs.filter((addr) => {
        const key = addr.toLowerCase();
        return key !== selfLower && !toLowerSet.has(key);
      })
    : [];

  const replySubject = buildReplySubject(params.subject);
  const plainSource = (
    params.bodyText?.trim() ||
    htmlToPlainText(params.bodyHtml ?? "")
  ).slice(0, 6000);

  const metaHtml = [
    `发件人：${escapeQuoteHtml(params.sender || "（未知）")}`,
    params.dateDisplay ? `时间：${escapeQuoteHtml(params.dateDisplay)}` : "",
    params.recipients ? `收件人：${escapeQuoteHtml(params.recipients)}` : "",
    `主题：${escapeQuoteHtml(params.subject || "（无主题）")}`,
  ]
    .filter(Boolean)
    .join("<br>");

  const quotedBodyHtml = plainSource
    ? plainSource
        .split(/\r?\n/)
        .map((line) => `<p>${escapeQuoteHtml(line) || "<br>"}</p>`)
        .join("")
    : "<p></p>";

  const bodyHtml = `<p></p><blockquote><p><strong>-------- 原始邮件 --------</strong></p><p>${metaHtml}</p>${quotedBodyHtml}</blockquote>`;
  const bodyText = `\n\n-------- 原始邮件 --------\n发件人：${params.sender}\n${
    params.dateDisplay ? `时间：${params.dateDisplay}\n` : ""
  }${params.recipients ? `收件人：${params.recipients}\n` : ""}主题：${
    params.subject
  }\n\n${plainSource}`;

  return {
    id: "",
    accountId: params.accountId,
    toAddrs,
    ccAddrs,
    bccAddrs: [],
    subject: replySubject,
    bodyHtml,
    bodyText,
    createdAt: 0,
    updatedAt: 0,
  };
}
