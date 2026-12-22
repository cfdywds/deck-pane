// 主题化安全 Markdown 渲染器（基于 react-markdown + remark-gfm，禁用 raw HTML 与危险协议）
import { isValidElement, useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";

/** 仅允许安全跳转的链接协议白名单 */
const ALLOWED_URL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** 复制成功反馈持续时间（毫秒） */
const COPY_FEEDBACK_MS = 1500;

/** 校验链接地址是否采用安全协议，拦截 javascript: / data: 等危险协议 */
export function isSafeUrl(href?: string): boolean {
  if (!href) {
    return false;
  }
  const trimmed = href.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_URL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

/** 从 ReactNode 子树中提取纯文本，用于代码块复制与展示 */
function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

/** 从代码块 className（如 language-ts）中提取语言标识 */
function extractLanguage(className?: string): string {
  if (!className) {
    return "";
  }
  const match = /\blanguage-([\w#+-]+)/.exec(className);
  return match ? match[1] : "";
}

interface AiCodeBlockProps {
  code: string;
  language: string;
}

/** 主题化代码块组件，带右上角「复制」按钮与 1.5 秒成功提示 */
function AiCodeBlock({ code, language }: AiCodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      // 剪贴板 API 不可用时静默降级，避免中断消息交互
      return;
    }
    setCopied(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, COPY_FEEDBACK_MS);
  }, [code]);

  return (
    <div className="td-surface-item td-border-soft my-2 overflow-hidden rounded-lg border">
      <div className="td-border-subtle flex items-center justify-between border-b px-2.5 py-1 text-[11px] text-[var(--td-text-muted)]">
        <span className="truncate font-mono uppercase">
          {language || "code"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "已复制" : "复制代码"}
          className="hover:td-surface-hover inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--td-text-muted)] transition-colors hover:text-[var(--td-text-primary)]"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3" />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-2 font-mono text-[12px] leading-relaxed text-[var(--td-text-primary)]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** Markdown 节点映射：全部使用 --td-* 与 td-surface* 主题令牌，严禁 HTML 注入 */
const MARKDOWN_COMPONENTS: Components = {
  a({ href, children }) {
    if (!isSafeUrl(href)) {
      return (
        <span className="text-[var(--td-text-muted)] underline decoration-dotted">
          {children}
        </span>
      );
    }
    return (
      <a
        href={href?.trim()}
        target="_blank"
        rel="noopener noreferrer"
        className="text-[var(--td-accent)] underline underline-offset-2 hover:opacity-80"
      >
        {children}
      </a>
    );
  },
  pre({ children }) {
    let language = "";
    if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
      language = extractLanguage(children.props.className);
    }
    // 去掉 Markdown fenced code 末尾自动附带的单个换行符，便于复制整段代码
    const rawCode = extractText(children).replace(/\n$/, "");
    return <AiCodeBlock code={rawCode} language={language} />;
  },
  code({ children, className }) {
    const cls = [
      "td-surface-item td-border-subtle rounded border px-1 py-0.5 font-mono text-[0.9em] text-[var(--td-text-primary)]",
      className,
    ]
      .filter(Boolean)
      .join(" ");
    return <code className={cls}>{children}</code>;
  },
  p({ children }) {
    return (
      <p className="my-1.5 break-words leading-relaxed first:mt-0 last:mb-0">
        {children}
      </p>
    );
  },
  h1({ children }) {
    return (
      <h1 className="mt-3 mb-1.5 text-base font-semibold text-[var(--td-text-primary)] first:mt-0">
        {children}
      </h1>
    );
  },
  h2({ children }) {
    return (
      <h2 className="mt-2.5 mb-1.5 text-[15px] font-semibold text-[var(--td-text-primary)] first:mt-0">
        {children}
      </h2>
    );
  },
  h3({ children }) {
    return (
      <h3 className="mt-2 mb-1 text-sm font-semibold text-[var(--td-text-primary)] first:mt-0">
        {children}
      </h3>
    );
  },
  h4({ children }) {
    return (
      <h4 className="mt-2 mb-1 text-[13px] font-semibold text-[var(--td-text-primary)] first:mt-0">
        {children}
      </h4>
    );
  },
  ul({ children }) {
    return (
      <ul className="my-1.5 list-disc space-y-0.5 pl-5 text-[var(--td-text-primary)]">
        {children}
      </ul>
    );
  },
  ol({ children }) {
    return (
      <ol className="my-1.5 list-decimal space-y-0.5 pl-5 text-[var(--td-text-primary)]">
        {children}
      </ol>
    );
  },
  li({ children }) {
    return <li className="leading-relaxed">{children}</li>;
  },
  blockquote({ children }) {
    return (
      <blockquote className="td-surface-item my-2 rounded-r border-l-2 border-[var(--td-accent)] px-3 py-1.5 text-[var(--td-text-muted)]">
        {children}
      </blockquote>
    );
  },
  hr() {
    return <hr className="td-border-soft my-3 border-t" />;
  },
  table({ children }) {
    return (
      <div className="td-border-soft my-2 overflow-x-auto rounded-lg border">
        <table className="w-full border-collapse text-left text-[12px]">
          {children}
        </table>
      </div>
    );
  },
  thead({ children }) {
    return (
      <thead className="td-surface-item text-[var(--td-text-primary)]">
        {children}
      </thead>
    );
  },
  tr({ children }) {
    return <tr className="td-border-subtle border-b last:border-b-0">{children}</tr>;
  },
  th({ children }) {
    return (
      <th className="td-border-subtle border-r px-2.5 py-1.5 font-semibold whitespace-nowrap last:border-r-0">
        {children}
      </th>
    );
  },
  td({ children }) {
    return (
      <td className="td-border-subtle border-r px-2.5 py-1.5 text-[var(--td-text-primary)] last:border-r-0">
        {children}
      </td>
    );
  },
};

export interface AiMarkdownProps {
  /** 待渲染的 Markdown 文本 */
  content: string;
  /** 可选附加样式类名 */
  className?: string;
}

/** 安全渲染 AI 回复中的 Markdown 内容（支持 GFM 表格与代码块复制） */
export function AiMarkdown({ content, className }: AiMarkdownProps) {
  const rootClassName = [
    "text-[13px] text-[var(--td-text-primary)] break-words",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={rootClassName}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={MARKDOWN_COMPONENTS}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
