// AI 设置页自定义快捷指令模板 CRUD 子组件
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import { aiDeletePreset, aiListPresets, aiUpsertPreset } from "../shared/aiExtrasIpc";
import type { AiPreset } from "../shared/aiExtrasIpc";

const SECTION_CLS = "rounded-2xl td-surface p-5 border td-border-soft space-y-4";
const ROW_CLS = "rounded-xl td-surface-item border td-border-soft px-3.5 py-2.5";
const INPUT_CLS = "w-full rounded-lg px-3 py-1.5 text-xs td-input-surface border td-border-soft text-[var(--td-text-primary)] outline-none";
const BTN_CLS = "inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs td-surface-hover border td-border-soft text-[var(--td-text-primary)] cursor-pointer disabled:opacity-50";
const BTN_PRIMARY_CLS = "inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium bg-[var(--td-accent)] text-white cursor-pointer disabled:opacity-50";
const ICON_BTN_CLS = "rounded-lg p-1.5 text-[var(--td-text-muted)] td-surface-hover cursor-pointer disabled:opacity-50";
const LABEL_CLS = "text-[0.6875rem] text-[var(--td-text-muted)]";

interface PresetFormState {
  id: string | null;
  title: string;
  prompt: string;
  sortOrder: number | null;
}

const emptyForm = (sortOrder: number): PresetFormState => ({ id: null, title: "", prompt: "", sortOrder });
const errorText = (prefix: string, err: unknown) => `${prefix}：${err instanceof Error ? err.message : String(err)}`;

export interface AiPresetsSectionProps {
  onStatus?: (message: string) => void;
  onError?: (message: string) => void;
}

/**
 * 自定义快捷指令模板区：支持新增、编辑与删除个人常用提示词模板
 */
export function AiPresetsSection({ onStatus, onError }: AiPresetsSectionProps) {
  const [presets, setPresets] = useState<AiPreset[]>([]);
  const [loading, setLoading] = useState(true);
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<PresetFormState>(() => emptyForm(0));
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const loadPresets = useCallback(async () => {
    setLoading(true);
    try {
      const list = await aiListPresets();
      setPresets(Array.isArray(list) ? list : []);
    } catch (err) {
      onErrorRef.current?.(errorText("加载快捷指令失败", err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPresets();
  }, [loadPresets]);

  const openCreate = () => {
    setForm(emptyForm(presets.length));
    setEditorOpen(true);
  };

  const openEdit = (preset: AiPreset) => {
    setForm({ id: preset.id, title: preset.title, prompt: preset.prompt, sortOrder: preset.sortOrder });
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    setForm(emptyForm(presets.length));
  };

  const handleSave = async () => {
    const title = form.title.trim();
    const prompt = form.prompt.trim();
    if (!title || !prompt) {
      onError?.("请完整填写指令标题与提示词内容");
      return;
    }
    setSaving(true);
    try {
      const saved = await aiUpsertPreset({ id: form.id, title, prompt, sortOrder: form.sortOrder });
      setPresets((prev) =>
        prev.some((item) => item.id === saved.id)
          ? prev.map((item) => (item.id === saved.id ? saved : item))
          : [...prev, saved],
      );
      setEditorOpen(false);
      onStatus?.(form.id ? `已更新指令「${saved.title}」` : `已新增指令「${saved.title}」`);
    } catch (err) {
      onError?.(errorText("保存快捷指令失败", err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (preset: AiPreset) => {
    setDeletingId(preset.id);
    try {
      await aiDeletePreset(preset.id);
      setPresets((prev) => prev.filter((item) => item.id !== preset.id));
      if (form.id === preset.id) closeEditor();
      onStatus?.(`已删除指令「${preset.title}」`);
    } catch (err) {
      onError?.(errorText("删除快捷指令失败", err));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className={SECTION_CLS} data-testid="ai-presets-section">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[var(--td-text-primary)]">自定义快捷指令</h2>
          <p className={`${LABEL_CLS} mt-0.5`}>管理常用提示词模板，可在对话输入时快速调用</p>
        </div>
        <button type="button" data-testid="ai-preset-new-btn" onClick={openCreate} className={BTN_CLS}>
          <Plus className="w-3.5 h-3.5" />
          <span>新增模板</span>
        </button>
      </div>

      {editorOpen ? (
        <div data-testid="ai-preset-editor" className="rounded-xl td-surface-item border td-border-soft p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--td-text-primary)]">{form.id ? "编辑快捷指令" : "新增快捷指令"}</span>
            <button type="button" aria-label="关闭模板编辑" onClick={closeEditor} className="rounded-lg p-1 text-[var(--td-text-muted)] td-surface-hover cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <label className="block space-y-1">
            <span className={LABEL_CLS}>标题</span>
            <input type="text" data-testid="ai-preset-title-input" value={form.title} onChange={(e) => setForm((p) => ({ ...p, title: e.target.value }))} placeholder="例如：代码评审清单" className={INPUT_CLS} />
          </label>
          <label className="block space-y-1">
            <span className={LABEL_CLS}>提示词内容</span>
            <textarea rows={3} data-testid="ai-preset-prompt-input" value={form.prompt} onChange={(e) => setForm((p) => ({ ...p, prompt: e.target.value }))} placeholder="输入点击该模板时要发送的提示词…" className={`${INPUT_CLS} resize-y`} />
          </label>
          <div className="flex items-center justify-end gap-2">
            <button type="button" data-testid="ai-preset-cancel-btn" onClick={closeEditor} className={BTN_CLS}>取消</button>
            <button type="button" data-testid="ai-preset-save-btn" onClick={() => void handleSave()} disabled={saving} className={BTN_PRIMARY_CLS}>
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </div>
      ) : null}

      {loading && presets.length === 0 ? (
        <div className={`${ROW_CLS} flex items-center gap-2 text-xs text-[var(--td-text-muted)]`}>
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>正在加载快捷指令…</span>
        </div>
      ) : presets.length === 0 ? (
        <div data-testid="ai-preset-empty" className={`${ROW_CLS} text-xs text-[var(--td-text-muted)]`}>
          暂无自定义快捷指令，点击右上角「新增模板」创建
        </div>
      ) : (
        <div data-testid="ai-preset-list" className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
          {presets.map((item) => (
            <div key={item.id} data-testid={`ai-preset-row-${item.id}`} className={`${ROW_CLS} flex items-start justify-between gap-3`}>
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="text-xs font-medium text-[var(--td-text-primary)] truncate">{item.title}</div>
                <div className={`${LABEL_CLS} line-clamp-2 break-words`}>{item.prompt}</div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button type="button" aria-label={`编辑指令 ${item.title}`} data-testid={`ai-preset-edit-${item.id}`} onClick={() => openEdit(item)} disabled={deletingId === item.id} className={ICON_BTN_CLS}>
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button type="button" aria-label={`删除指令 ${item.title}`} data-testid={`ai-preset-delete-${item.id}`} onClick={() => void handleDelete(item)} disabled={deletingId === item.id} className={`${ICON_BTN_CLS} hover:text-[var(--td-danger)]`}>
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
