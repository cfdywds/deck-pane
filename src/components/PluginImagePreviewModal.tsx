// 沙箱插件通用全屏图片预览灯箱弹窗（经宿主 ModalPortal 渲染，突破卡片容器并接管桌面命中区）
import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";
import { Copy, ExternalLink, Star, Trash2, X } from "lucide-react";
import { ModalPortal } from "./ModalPortal";

export interface PluginPreviewAction {
  id: string;
  label: string;
  icon?: "copy" | "star" | "trash" | "open";
  primary?: boolean;
  danger?: boolean;
}

export interface PluginImagePreviewState {
  imageSrc: string;
  title: string;
  actions: PluginPreviewAction[];
  toast?: string | null;
}

const IMAGE_CHECKER_STYLE: CSSProperties = {
  backgroundImage:
    "linear-gradient(45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(-45deg, rgba(128,128,128,0.14) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.14) 75%), linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.14) 75%)",
  backgroundSize: "10px 10px",
  backgroundPosition: "0 0, 0 5px, 5px -5px, -5px 0px",
};

function renderActionIcon(icon?: PluginPreviewAction["icon"]) {
  switch (icon) {
    case "copy":
      return <Copy size={12} />;
    case "star":
      return <Star size={12} />;
    case "trash":
      return <Trash2 size={12} />;
    case "open":
      return <ExternalLink size={12} />;
    default:
      return null;
  }
}

interface Props {
  preview: PluginImagePreviewState;
  onAction: (actionId: string) => void;
  onClose: () => void;
}

/**
 * 宿主统一承载沙箱插件请求的图片灯箱弹窗（严格使用主题令牌并声明 data-hit-region="modal"）
 */
export function PluginImagePreviewModal({ preview, onAction, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // 弹窗打开时主动接管键盘焦点，避免焦点仍留在沙箱 iframe 内导致按 Esc 无响应
    dialogRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  return (
    <ModalPortal>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={preview.title || "图片预览"}
        data-hit-region="modal"
        onClick={onClose}
        className="fixed inset-0 z-[9999] flex items-center justify-center td-backdrop p-4 outline-none"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="max-w-[86vw] max-h-[84vh] flex flex-col gap-2.5 rounded-2xl border td-border-soft td-modal-surface text-[var(--td-text-primary)] p-3 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs font-medium truncate">
              {preview.title || "图片预览"}
            </div>
            <button
              type="button"
              title="关闭预览"
              aria-label="关闭预览"
              onClick={onClose}
              className="p-1 rounded-lg text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)]"
            >
              <X size={14} />
            </button>
          </div>

          <div
            style={IMAGE_CHECKER_STYLE}
            className="flex items-center justify-center rounded-xl border td-border-soft overflow-hidden td-surface-item p-1"
          >
            <img
              src={preview.imageSrc}
              alt={preview.title || "图片预览"}
              className="max-w-[80vw] max-h-[66vh] object-contain rounded-lg"
            />
          </div>

          {(preview.actions.length > 0 || preview.toast) && (
            <div className="flex items-center justify-end gap-1.5">
              {preview.toast && (
                <span
                  role="status"
                  className="mr-auto px-2 py-0.5 rounded-full bg-[var(--td-accent)] text-white text-[0.6875rem] shadow-sm"
                >
                  {preview.toast}
                </span>
              )}
              {preview.actions.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  onClick={() => onAction(action.id)}
                  className={
                    action.primary
                      ? "inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--td-accent)] text-white text-xs hover:brightness-110"
                      : action.danger
                        ? "inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-500/40 text-rose-500 hover:bg-rose-500/10 text-xs"
                        : "inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border td-border-soft td-surface-item text-xs"
                  }
                >
                  {renderActionIcon(action.icon)}
                  <span>{action.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </ModalPortal>
  );
}
