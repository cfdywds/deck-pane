// AI 设置页长期偏好记忆管理子组件：新增、启停与删除（提醒用户勿存放凭据）
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Plus, ShieldAlert, Trash2 } from "lucide-react";
import {
  aiDeleteMemory,
  aiListMemories,
  aiUpsertMemory,
} from "../shared/aiExtrasIpc";
import type { AiMemory } from "../shared/aiExtrasIpc";

const SECTION_CLS = "rounded-2xl td-surface p-5 border td-border-soft space-y-4";
const ROW_CLS = "rounded-xl td-surface-item border td-border-soft px-3.5 py-2.5";
const INPUT_CLS =
  "flex-1 min-w-0 rounded-lg px-3 py-1.5 text-xs td-input-surface border td-border-soft text-[var(--td-text-primary)] outline-none";
const BTN_PRIMARY_CLS =
  "inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium bg-[var(--td-accent)] text-white cursor-pointer disabled:opacity-50 shrink-0";
const LABEL_CLS = "text-[0.6875rem] text-[var(--td-text-muted)]";

function errorText(prefix: string, err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  return `${prefix}：${detail}`;
}

export interface AiMemorySectionProps {
  onStatus?: (message: string) => void;
  onError?: (message: string) => void;
}

/**
 * 长期偏好记忆区：用于保存跨会话生效的个人习惯与回答风格偏好
 */
export function AiMemorySection({ onStatus, onError }: AiMemorySectionProps) {
  const [memories, setMemories] = useState<AiMemory[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const loadMemories = useCallback(async () => {
    setLoading(true);
    try {
      const list = await aiListMemories();
      setMemories(Array.isArray(list) ? list : []);
    } catch (err) {
      onErrorRef.current?.(errorText("加载偏好记忆失败", err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMemories();
  }, [loadMemories]);

  const handleAdd = async () => {
    const content = draft.trim();
    if (!content) {
      onError?.("请输入偏好记忆内容");
      return;
    }
    setSaving(true);
    try {
      const saved = await aiUpsertMemory({ content, enabled: true });
      setMemories((prev) => {
        const exists = prev.some((item) => item.id === saved.id);
        return exists
          ? prev.map((item) => (item.id === saved.id ? saved : item))
          : [saved, ...prev];
      });
      setDraft("");
      onStatus?.("已添加偏好记忆");
    } catch (err) {
      onError?.(errorText("添加偏好记忆失败", err));
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (memory: AiMemory, enabled: boolean) => {
    setBusyId(memory.id);
    try {
      const updated = await aiUpsertMemory({
        id: memory.id,
        content: memory.content,
        enabled,
      });
      setMemories((prev) =>
        prev.map((item) => (item.id === memory.id ? updated : item)),
      );
      onStatus?.(enabled ? "已启用该偏好记忆" : "已停用该偏好记忆");
    } catch (err) {
      onError?.(errorText("更新偏好记忆失败", err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (memory: AiMemory) => {
    setBusyId(memory.id);
    try {
      await aiDeleteMemory(memory.id);
      setMemories((prev) => prev.filter((item) => item.id !== memory.id));
      onStatus?.("已删除偏好记忆");
    } catch (err) {
      onError?.(errorText("删除偏好记忆失败", err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className={SECTION_CLS} data-testid="ai-memory-section">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold text-[var(--td-text-primary)]">
          长期偏好记忆
        </h2>
        <p className={LABEL_CLS}>
          启用的记忆会作为上下文偏好注入对话，例如「日报使用要点列表」「默认简洁中文回答」
        </p>
      </div>

      <div
        role="note"
        data-testid="ai-memory-security-tip"
        className="flex items-start gap-2 rounded-xl td-surface-item border td-border-soft px-3 py-2 text-[0.6875rem] text-[var(--td-text-muted)]"
      >
        <ShieldAlert className="w-3.5 h-3.5 mt-0.5 text-[var(--td-accent)] shrink-0" />
        <span>安全提示：请勿存放密码或 API Key 等敏感凭据。</span>
      </div>

      <div className="flex items-center gap-2">
        <input
          type="text"
          data-testid="ai-memory-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              void handleAdd();
            }
          }}
          placeholder="输入一条长期偏好，按回车或点击添加…"
          disabled={saving}
          className={INPUT_CLS}
        />
        <button
          type="button"
          data-testid="ai-memory-add-btn"
          onClick={() => void handleAdd()}
          disabled={saving || !draft.trim()}
          className={BTN_PRIMARY_CLS}
        >
          {saving ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Plus className="w-3.5 h-3.5" />
          )}
          <span>添加</span>
        </button>
      </div>

      {loading && memories.length === 0 ? (
        <div
          className={`${ROW_CLS} flex items-center gap-2 text-xs text-[var(--td-text-muted)]`}
        >
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>正在加载偏好记忆…</span>
        </div>
      ) : memories.length === 0 ? (
        <div
          data-testid="ai-memory-empty"
          className={`${ROW_CLS} text-xs text-[var(--td-text-muted)]`}
        >
          暂无偏好记忆
        </div>
      ) : (
        <div
          data-testid="ai-memory-list"
          className="max-h-56 overflow-y-auto space-y-1.5 pr-1"
        >
          {memories.map((item) => {
            const busy = busyId === item.id;
            return (
              <div
                key={item.id}
                data-testid={`ai-memory-row-${item.id}`}
                className={`${ROW_CLS} flex items-center justify-between gap-3`}
              >
                <span
                  className={`min-w-0 flex-1 text-xs break-words ${
                    item.enabled
                      ? "text-[var(--td-text-primary)]"
                      : "text-[var(--td-text-muted)] line-through"
                  }`}
                >
                  {item.content}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    type="checkbox"
                    aria-label={`启用记忆 ${item.content}`}
                    data-testid={`ai-memory-toggle-${item.id}`}
                    className="td-switch shrink-0"
                    checked={item.enabled}
                    disabled={busy}
                    onChange={(e) => void handleToggle(item, e.target.checked)}
                  />
                  <button
                    type="button"
                    aria-label={`删除记忆 ${item.content}`}
                    data-testid={`ai-memory-delete-${item.id}`}
                    disabled={busy}
                    onClick={() => void handleDelete(item)}
                    className="rounded-lg p-1.5 text-[var(--td-text-muted)] hover:text-[var(--td-danger)] td-surface-hover cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
