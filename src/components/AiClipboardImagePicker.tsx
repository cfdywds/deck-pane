// 剪贴板图片（tdclip）多模态快选弹层：支持一键附加、识图提取文字与识图转待办
import { useEffect, useState } from "react";
import { ClipboardList, FileText, Image as ImageIcon, Loader2, Pin, Plus, X } from "lucide-react";
import type { AiImageAttachment } from "../shared/aiIpc";
import {
  aiListClipboardImages,
  aiLoadClipboardImageAttachment,
  buildClipboardThumbUrl,
} from "../shared/aiPhase3Ipc";
import type { ClipboardImageItem } from "../shared/aiPhase3Ipc";

export interface AiClipboardImagePickerProps {
  providerId?: string | null;
  onAttach: (attachment: AiImageAttachment, suggestedPrompt?: string) => void;
  onClose: () => void;
}

const OCR_PROMPT = "请准确提取这张图片中的全部文字，按原有结构整理输出。";
const OCR_TO_TODO_PROMPT =
  "请识别这张图片里的任务、截止时间或待办事项，整理后调用 todo-list 工具帮我创建对应待办（若有歧义请先向我确认）。";

export function AiClipboardImagePicker({
  providerId,
  onAttach,
  onClose,
}: AiClipboardImagePickerProps) {
  const [items, setItems] = useState<ClipboardImageItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    void (async () => {
      try {
        setLoading(true);
        setError(null);
        const list = await aiListClipboardImages(12, providerId);
        if (!disposed) {
          setItems(list);
        }
      } catch (err) {
        if (!disposed) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!disposed) {
          setLoading(false);
        }
      }
    })();
    return () => {
      disposed = true;
    };
  }, [providerId]);

  const handlePick = async (entryId: string, suggestedPrompt?: string) => {
    try {
      setBusyId(entryId);
      setError(null);
      const attachment = await aiLoadClipboardImageAttachment(entryId, providerId);
      onAttach(attachment, suggestedPrompt);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      data-testid="ai-clipboard-image-picker"
      role="dialog"
      aria-label="从剪贴板图片选择"
      className="td-modal-surface td-border-soft absolute bottom-full left-0 z-40 mb-1.5 w-[min(360px,92vw)] overflow-hidden rounded-xl border p-2.5 shadow-xl"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--td-text-primary)]">
          <ImageIcon className="h-3.5 w-3.5 text-[var(--td-accent)]" />
          <span>最近剪贴板截图（tdclip）</span>
        </div>
        <button
          type="button"
          aria-label="关闭剪贴板图片列表"
          onClick={onClose}
          className="td-surface-hover inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--td-text-muted)]"
        >
          <X className="h-3 w-3" />
        </button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-1.5 py-5 text-[11px] text-[var(--td-text-muted)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>正在加载剪贴板图片…</span>
        </div>
      ) : error ? (
        <div
          role="alert"
          className="td-error-surface td-border-soft rounded-lg border px-2.5 py-2 text-[11px] leading-relaxed"
        >
          {error}
        </div>
      ) : items.length === 0 ? (
        <div className="py-5 text-center text-[11px] text-[var(--td-text-muted)]">
          暂无可用的剪贴板截图记录
        </div>
      ) : (
        <div className="flex max-h-60 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {items.map((item) => {
            const thumbUrl = buildClipboardThumbUrl(item.imageName);
            const busy = busyId === item.id;
            return (
              <div
                key={item.id}
                className="td-surface-item td-border-soft flex items-center gap-2 rounded-lg border p-1.5"
              >
                {thumbUrl ? (
                  <img
                    src={thumbUrl}
                    alt={item.summary}
                    className="h-11 w-11 shrink-0 rounded-md border td-border-soft object-cover"
                  />
                ) : (
                  <div className="td-surface flex h-11 w-11 shrink-0 items-center justify-center rounded-md border td-border-soft text-[var(--td-text-muted)]">
                    <ImageIcon className="h-4 w-4" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 truncate text-[11px] text-[var(--td-text-primary)]">
                    {item.pinned && <Pin className="h-2.5 w-2.5 shrink-0 text-[var(--td-accent)]" />}
                    <span className="truncate">{item.summary || "剪贴板图片"}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePick(item.id)}
                      className="td-surface-hover td-border-soft inline-flex cursor-pointer items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px] text-[var(--td-text-primary)] disabled:opacity-40"
                    >
                      <Plus className="h-2.5 w-2.5" />
                      <span>附加</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePick(item.id, OCR_PROMPT)}
                      className="td-surface-hover td-border-soft inline-flex cursor-pointer items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px] text-[var(--td-text-primary)] disabled:opacity-40"
                    >
                      <FileText className="h-2.5 w-2.5" />
                      <span>识图提取文字</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePick(item.id, OCR_TO_TODO_PROMPT)}
                      className="inline-flex cursor-pointer items-center gap-0.5 rounded bg-[var(--td-accent)] px-1.5 py-0.5 text-[10px] text-white disabled:opacity-40"
                    >
                      <ClipboardList className="h-2.5 w-2.5" />
                      <span>转待办</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
