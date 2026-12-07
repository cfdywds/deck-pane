// 富文本编辑器：TipTap（ProseMirror）+ 受限标签集，输出语义 HTML 后由 mailHtml 内联样式。
//
// 只开邮件客户端普遍支持的格式（粗/斜/下划线/删除线、标题、列表、引用、链接），
// 不开表格、字体与颜色盘——这些在 Outlook 桌面版里最容易塌版。
import { useEffect, useReducer, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import Image from "@tiptap/extension-image";
import Placeholder from "@tiptap/extension-placeholder";
import {
  Bold,
  Heading2,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Strikethrough,
  Underline as UnderlineIcon,
} from "lucide-react";

/** 单张内嵌图片上限（正文内联图，与附件共同受 10 MB 约束） */
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;

/** 读取文件为 data URL（内嵌图片用） */
function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

interface Props {
  /** 初始 HTML（仅首次生效，编辑器自身维护状态） */
  initialHtml: string;
  /** 内容或纯文本变化 */
  onChange: (html: string, text: string) => void;
  /** 只读态 */
  disabled?: boolean;
  /** 占位文案 */
  placeholder?: string;
  /** 是否处于全屏编辑态（扩大正文最小高度） */
  fullscreen?: boolean;
  /** 测试标识 */
  testId?: string;
}

/** 工具条按钮 */
function ToolbarButton({
  active,
  disabled,
  label,
  onClick,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
        active
          ? "bg-[var(--td-accent)] text-white"
          : "text-[var(--td-text-muted)] hover:td-surface-hover hover:text-[var(--td-text-primary)]"
      } disabled:opacity-40`}
    >
      {children}
    </button>
  );
}

/** 富文本编辑器 */
export function RichTextEditor({
  initialHtml,
  onChange,
  disabled = false,
  placeholder = "写点什么…",
  fullscreen = false,
  testId,
}: Props) {
  // 选区变化不触发 React 重渲染，这里手动刷新工具条的激活态
  const [, refresh] = useReducer((value: number) => value + 1, 0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState("https://");
  const linkInputRef = useRef<HTMLInputElement | null>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        codeBlock: false,
        horizontalRule: false,
      }),
      Underline,
      Link.configure({ openOnClick: false, autolink: true }),
      Image.configure({ inline: false, allowBase64: true }),
      Placeholder.configure({ placeholder }),
    ],
    content: initialHtml,
    editable: !disabled,
    editorProps: {
      attributes: {
        class: `outline-none focus:outline-none ${fullscreen ? "min-h-[360px]" : "min-h-[220px]"}`,
      },
    },
    onUpdate: ({ editor: instance }) => {
      onChange(instance.getHTML(), instance.getText());
    },
    onSelectionUpdate: refresh,
    onTransaction: refresh,
  });

  useEffect(() => {
    if (editor) {
      editor.setEditable(!disabled);
    }
  }, [editor, disabled]);

  /** 把图片插入正文（走内嵌图片，不进附件列表） */
  const insertImages = async (files: File[]) => {
    if (!editor) {
      return;
    }
    for (const file of files) {
      if (!file.type.startsWith("image/") || file.size > MAX_INLINE_IMAGE_BYTES) {
        continue;
      }
      try {
        const src = await readAsDataUrl(file);
        editor.chain().focus().setImage({ src, alt: file.name }).run();
      } catch {
        // 单张读取失败不打断写信
      }
    }
  };

  const openLinkEditor = () => {
    if (!editor) {
      return;
    }
    const previous = editor.getAttributes("link").href as string | undefined;
    setLinkDraft(previous ?? "https://");
    setLinkOpen((open) => !open);
    window.setTimeout(() => linkInputRef.current?.focus(), 0);
  };

  const commitLink = () => {
    if (!editor) {
      return;
    }
    const trimmed = linkDraft.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      setLinkOpen(false);
      return;
    }
    if (!/^https?:\/\//i.test(trimmed)) {
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: trimmed }).run();
    setLinkOpen(false);
  };

  return (
    <div
      className="flex flex-1 flex-col rounded-xl border td-border-soft td-input-surface transition-colors focus-within:border-[var(--td-accent)]"
      data-testid={testId ?? "mail-compose-editor"}
      onPaste={(event) => {
        const files = Array.from(event.clipboardData.files).filter((file) =>
          file.type.startsWith("image/"),
        );
        if (files.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          void insertImages(files);
        }
      }}
      onDrop={(event) => {
        const files = Array.from(event.dataTransfer.files).filter((file) =>
          file.type.startsWith("image/"),
        );
        if (files.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          void insertImages(files);
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-0.5 border-b td-border-soft px-1.5 py-1">
        <ToolbarButton
          label="加粗"
          active={editor?.isActive("bold")}
          disabled={!editor || disabled}
          onClick={() => editor?.chain().focus().toggleBold().run()}
        >
          <Bold size={13} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label="斜体"
          active={editor?.isActive("italic")}
          disabled={!editor || disabled}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        >
          <Italic size={13} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label="下划线"
          active={editor?.isActive("underline")}
          disabled={!editor || disabled}
          onClick={() => editor?.chain().focus().toggleUnderline().run()}
        >
          <UnderlineIcon size={13} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label="删除线"
          active={editor?.isActive("strike")}
          disabled={!editor || disabled}
          onClick={() => editor?.chain().focus().toggleStrike().run()}
        >
          <Strikethrough size={13} strokeWidth={2} />
        </ToolbarButton>
        <span className="mx-1 h-4 w-px bg-[var(--td-card-border)]" />
        <ToolbarButton
          label="标题"
          active={editor?.isActive("heading", { level: 2 })}
          disabled={!editor || disabled}
          onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
        >
          <Heading2 size={13} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label="无序列表"
          active={editor?.isActive("bulletList")}
          disabled={!editor || disabled}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
        >
          <List size={13} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label="有序列表"
          active={editor?.isActive("orderedList")}
          disabled={!editor || disabled}
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered size={13} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label="引用"
          active={editor?.isActive("blockquote")}
          disabled={!editor || disabled}
          onClick={() => editor?.chain().focus().toggleBlockquote().run()}
        >
          <Quote size={13} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label="链接"
          active={Boolean(editor?.isActive("link") || linkOpen)}
          disabled={!editor || disabled}
          onClick={openLinkEditor}
        >
          <Link2 size={13} strokeWidth={2} />
        </ToolbarButton>
        <ToolbarButton
          label="插入图片"
          disabled={!editor || disabled}
          onClick={() => fileInputRef.current?.click()}
        >
          <ImagePlus size={13} strokeWidth={2} />
        </ToolbarButton>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          data-testid="mail-editor-image-input"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            void insertImages(files);
          }}
        />
      </div>

      {linkOpen && (
        <div
          className="flex items-center gap-1.5 border-b td-border-soft px-2 py-1"
          data-testid="mail-editor-link-popover"
        >
          <input
            ref={linkInputRef}
            type="url"
            value={linkDraft}
            placeholder="https://example.com"
            onChange={(event) => setLinkDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitLink();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setLinkOpen(false);
              }
            }}
            className="min-w-0 flex-1 rounded-md border td-border-soft bg-transparent px-1.5 py-0.5 text-[11px] text-[var(--td-text-primary)] outline-none focus:border-[var(--td-accent)]"
            aria-label="链接地址"
          />
          <button
            type="button"
            onClick={commitLink}
            className="rounded-md px-2 py-0.5 text-[11px] font-medium text-white"
            style={{ backgroundColor: "var(--td-accent)" }}
          >
            应用
          </button>
          <button
            type="button"
            onClick={() => {
              editor?.chain().focus().extendMarkRange("link").unsetLink().run();
              setLinkOpen(false);
            }}
            className="rounded-md px-1.5 py-0.5 text-[11px] text-[var(--td-text-muted)] hover:td-surface-hover"
          >
            移除
          </button>
        </div>
      )}

      <div
        className={`mail-editor flex-1 cursor-text px-3 py-2.5 text-[13px] leading-[1.7] text-[var(--td-text-primary)] ${
          fullscreen ? "mail-editor-fullscreen" : ""
        }`}
        onClick={() => {
          if (!disabled && editor && !editor.isFocused) {
            editor.commands.focus();
          }
        }}
      >
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
