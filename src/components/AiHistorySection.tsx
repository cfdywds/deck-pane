// AI 设置页的历史会话管理子组件：展示全部正式与临时会话列表，支持单条删除与批量清理
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Loader2, Pencil, RefreshCw, Search, Trash2, X } from "lucide-react";
import {
  aiClearAllSessions,
  aiClearEphemeralSessions,
  aiDeleteSession,
  aiListSessions,
} from "../shared/aiIpc";
import { aiRenameSession, aiSearchSessions } from "../shared/aiExtrasIpc";
import type { AiSession } from "../shared/aiIpc";

const SECTION_CLS = "rounded-2xl td-surface p-5 border td-border-soft space-y-4";
const ROW_CLS = "rounded-xl td-surface-item border td-border-soft px-3 py-2";
const BTN_CLS =
  "inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs td-surface-hover border td-border-soft text-[var(--td-text-primary)] cursor-pointer disabled:opacity-50";
const BTN_DANGER_CLS =
  "inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs td-error-surface border td-border-soft cursor-pointer disabled:opacity-50";
const LABEL_CLS = "text-[0.6875rem] text-[var(--td-text-muted)]";

function formatSessionTime(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return "";
  }
  return new Date(timestampMs).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function errorText(prefix: string, err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  return `${prefix}：${detail}`;
}

export interface AiHistorySectionProps {
  onStatus?: (message: string) => void;
  onError?: (message: string) => void;
}

/**
 * AI 历史列表与清理区：同时展示正式对话与 Command Bar 临时会话，支持单条删除与批量清理
 */
export function AiHistorySection({ onStatus, onError }: AiHistorySectionProps) {
  const [sessions, setSessions] = useState<AiSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [clearingEphemeral, setClearingEphemeral] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);

  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const loadSessions = useCallback(async (keyword?: string) => {
    setLoading(true);
    try {
      const trimmed = (keyword ?? "").trim();
      const list = trimmed
        ? await aiSearchSessions(trimmed, true)
        : await aiListSessions(true);
      setSessions(Array.isArray(list) ? list : []);
    } catch (err) {
      onErrorRef.current?.(errorText("加载 AI 历史列表失败", err));
    } finally {
      setLoading(false);
    }
  }, []);

  const handleRenameSubmit = async (session: AiSession) => {
    const nextTitle = editingTitle.trim();
    if (!nextTitle) {
      setEditingId(null);
      return;
    }
    try {
      const updated = await aiRenameSession(session.id, nextTitle);
      setSessions((prev) =>
        prev.map((item) => (item.id === session.id ? updated : item)),
      );
      setEditingId(null);
      onStatusRef.current?.(`已重命名为「${updated.title}」`);
    } catch (err) {
      onErrorRef.current?.(errorText("重命名会话失败", err));
    }
  };

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleDeleteOne = async (session: AiSession) => {
    setDeletingId(session.id);
    try {
      await aiDeleteSession(session.id);
      setSessions((prev) => prev.filter((item) => item.id !== session.id));
      onStatus?.(`已删除会话「${session.title || "未命名会话"}」`);
    } catch (err) {
      onError?.(errorText("删除会话失败", err));
    } finally {
      setDeletingId(null);
    }
  };

  const runClearAction = async (kind: "ephemeral" | "all") => {
    const setBusy = kind === "all" ? setClearingAll : setClearingEphemeral;
    setBusy(true);
    try {
      if (kind === "all") {
        const removed = await aiClearAllSessions();
        setConfirmClearAll(false);
        setSessions([]);
        onStatus?.(`已清空全部 ${removed} 个 AI 会话（已保留服务商与密钥）`);
      } else {
        const removed = await aiClearEphemeralSessions();
        await loadSessions();
        onStatus?.(`已清理 ${removed} 个临时会话`);
      }
    } catch (err) {
      onError?.(
        errorText(kind === "all" ? "清空历史失败" : "清理临时会话失败", err),
      );
    } finally {
      setBusy(false);
    }
  };

  const ephemeralCount = sessions.filter((s) => s.ephemeral).length;
  const actionBusy = clearingEphemeral || clearingAll;

  return (
    <section className={SECTION_CLS} data-testid="ai-history-section">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[var(--td-text-primary)]">
            AI 历史清理
          </h2>
          <p className={`${LABEL_CLS} mt-0.5`}>
            共 {sessions.length} 条会话（含 {ephemeralCount} 条临时会话）；清理不会影响模型服务商与加密密钥
          </p>
        </div>
        <button
          type="button"
          data-testid="ai-history-refresh-btn"
          onClick={() => void loadSessions(searchQuery)}
          disabled={loading || actionBusy}
          className={`${BTN_CLS} py-1 text-[0.6875rem]`}
        >
          <RefreshCw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} />
          <span>刷新</span>
        </button>
      </div>

      <div className="flex items-center gap-2 rounded-lg td-input-surface border td-border-soft px-2.5 py-1.5">
        <Search className="w-3.5 h-3.5 shrink-0 text-[var(--td-text-muted)]" />
        <input
          type="text"
          data-testid="ai-history-search-input"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              void loadSessions(searchQuery);
            }
          }}
          placeholder="搜索历史标题或消息正文（回车搜索）"
          className="w-full bg-transparent text-xs text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => {
              setSearchQuery("");
              void loadSessions("");
            }}
            className="text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {loading && sessions.length === 0 ? (
        <div className={`${ROW_CLS} flex items-center gap-2 text-xs text-[var(--td-text-muted)]`}>
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>正在加载历史会话…</span>
        </div>
      ) : sessions.length === 0 ? (
        <div
          data-testid="ai-history-empty"
          className={`${ROW_CLS} text-xs text-[var(--td-text-muted)]`}
        >
          暂无 AI 对话历史
        </div>
      ) : (
        <div
          data-testid="ai-history-list"
          className="max-h-56 overflow-y-auto space-y-1.5 pr-1"
        >
          {sessions.map((session) => (
            <div
              key={session.id}
              data-testid={`ai-history-row-${session.id}`}
              className={`${ROW_CLS} flex items-center justify-between gap-2`}
            >
              <div className="min-w-0 flex-1">
                {editingId === session.id ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          void handleRenameSubmit(session);
                        } else if (e.key === "Escape") {
                          setEditingId(null);
                        }
                      }}
                      className="min-w-0 flex-1 rounded px-1.5 py-0.5 text-xs td-input-surface border td-border-soft text-[var(--td-text-primary)] outline-none"
                    />
                    <button
                      type="button"
                      aria-label="保存标题"
                      onClick={() => void handleRenameSubmit(session)}
                      className="p-1 text-[var(--td-accent)] cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="取消重命名"
                      onClick={() => setEditingId(null)}
                      className="p-1 text-[var(--td-text-muted)] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-medium text-[var(--td-text-primary)] truncate">
                      {session.title || "未命名会话"}
                    </span>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[0.625rem] border td-border-subtle ${
                        session.ephemeral
                          ? "text-[var(--td-text-muted)]"
                          : "text-[var(--td-accent)]"
                      }`}
                    >
                      {session.ephemeral ? "临时" : "对话"}
                    </span>
                    {session.summary && (
                      <span className="shrink-0 rounded px-1.5 py-0.5 text-[0.625rem] border td-border-subtle text-[var(--td-text-muted)]">
                        已压缩
                      </span>
                    )}
                  </div>
                )}
                <div className={`${LABEL_CLS} mt-0.5`}>
                  更新于 {formatSessionTime(session.updatedAt)}
                </div>
              </div>
              {editingId !== session.id && (
                <button
                  type="button"
                  aria-label={`重命名会话 ${session.title || session.id}`}
                  data-testid={`ai-history-rename-${session.id}`}
                  onClick={() => {
                    setEditingId(session.id);
                    setEditingTitle(session.title || "");
                  }}
                  disabled={actionBusy}
                  className="shrink-0 rounded-lg p-1.5 text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] td-surface-hover cursor-pointer disabled:opacity-50"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                aria-label={`删除会话 ${session.title || session.id}`}
                data-testid={`ai-history-delete-${session.id}`}
                onClick={() => void handleDeleteOne(session)}
                disabled={deletingId === session.id || actionBusy}
                className="shrink-0 rounded-lg p-1.5 text-[var(--td-text-muted)] hover:text-[var(--td-danger)] td-surface-hover cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5 pt-1 border-t td-border-subtle">
        <button
          type="button"
          data-testid="ai-clear-ephemeral-btn"
          onClick={() => void runClearAction("ephemeral")}
          disabled={actionBusy || ephemeralCount === 0}
          className={BTN_CLS}
        >
          {clearingEphemeral ? "清理中…" : "清理临时会话"}
        </button>
        {!confirmClearAll ? (
          <button
            type="button"
            data-testid="ai-clear-all-btn"
            onClick={() => setConfirmClearAll(true)}
            disabled={actionBusy || sessions.length === 0}
            className={BTN_DANGER_CLS}
          >
            清空全部 AI 历史
          </button>
        ) : (
          <div
            data-testid="ai-clear-all-confirm"
            className="flex flex-wrap items-center gap-2 rounded-lg td-surface-item border td-border-soft px-3 py-1.5"
          >
            <span className="text-[0.6875rem] text-[var(--td-text-primary)]">
              确定清空全部会话与消息？（保留 Provider 与 Key）
            </span>
            <button
              type="button"
              data-testid="ai-clear-all-confirm-btn"
              onClick={() => void runClearAction("all")}
              disabled={clearingAll}
              className={`${BTN_DANGER_CLS} py-1 text-[0.6875rem] font-medium`}
            >
              {clearingAll ? "清空中…" : "确认清空"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmClearAll(false)}
              disabled={clearingAll}
              className={`${BTN_CLS} py-1 text-[0.6875rem]`}
            >
              取消
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
