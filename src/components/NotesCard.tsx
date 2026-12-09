// Markdown 随笔卡片：支持列表展示、回车快速记录、关键词搜索、双态实时同步与完整正文弹窗编辑
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { listNotes } from "../shared/ipc";
import { listenEvent } from "../shared/ipc";
import type { NoteMeta } from "../shared/ipc";
import { readNote } from "../shared/ipc";
import { saveNote } from "../shared/ipc";
import { searchNotes } from "../shared/ipc";
import { METRO_TONE_RGB } from "../shared/metroTileStyle";
import type { CardInstance } from "../shared/types";
import type { DesktopRect } from "../shared/types";
import { CardShell } from "./CardShell";

interface Props {
  card: CardInstance;
  layoutLocked: boolean;
  variant?: "desktop" | "drawer";
  drawerAxis?: "vertical" | "horizontal";
  onMoveInDrawer?: (direction: -1 | 1) => void;
  onModalOpenChange?: (open: boolean) => void;
  onUpdateCard: (next: CardInstance) => void;
  onUpdateLayout: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard: (cardId: string) => void;
}

/**
 * Markdown 随笔卡片组件
 */
export function NotesCard({
  card,
  layoutLocked,
  variant = "desktop",
  drawerAxis = "vertical",
  onMoveInDrawer,
  onModalOpenChange,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
}: Props) {
  const [notes, setNotes] = useState<NoteMeta[]>([]);
  const [quickText, setQuickText] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loadingNoteId, setLoadingNoteId] = useState<string | null>(null);
  const [editingNote, setEditingNote] = useState<{
    id: string;
    title: string;
    tagsText: string;
    body: string;
  } | null>(null);
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;

  const refreshNotes = useCallback(async (query: string) => {
    try {
      const trimmed = query.trim();
      const result = trimmed ? await searchNotes(trimmed) : await listNotes();
      setNotes(result);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "加载随笔列表失败");
    }
  }, []);

  useEffect(() => {
    void refreshNotes(searchQuery);
  }, [refreshNotes, searchQuery]);

  // 订阅跨窗口随笔更新、抽屉唤醒与焦点切回事件，确保桌面态与滑入态数据始终一致
  useEffect(() => {
    let active = true;
    const syncLatest = () => {
      if (active) {
        void refreshNotes(searchQueryRef.current);
      }
    };
    const handleVisibility = () => {
      if (active && !document.hidden) {
        void refreshNotes(searchQueryRef.current);
      }
    };
    window.addEventListener("focus", syncLatest);
    document.addEventListener("visibilitychange", handleVisibility);

    const cleanups: Array<() => void> = [];
    const bind = (
      fn: () => Promise<(() => void) | void> | undefined,
    ) => {
      try {
        const res = fn();
        if (res && typeof res.then === "function") {
          void res.then((unsub) => {
            if (typeof unsub === "function") {
              if (active) {
                cleanups.push(unsub);
              } else {
                unsub();
              }
            }
          });
        }
      } catch {
        // 忽略非 Tauri 测试环境监听降级异常
      }
    };

    bind(() => listenEvent("state:notes-updated", syncLatest));
    bind(() => listenEvent("drawer:shown", syncLatest));
    bind(() => listenEvent("dual-mode:foreground-changed", syncLatest));

    return () => {
      active = false;
      window.removeEventListener("focus", syncLatest);
      document.removeEventListener("visibilitychange", handleVisibility);
      cleanups.forEach((unsub) => unsub());
    };
  }, [refreshNotes]);

  useEffect(() => {
    onModalOpenChange?.(editingNote !== null);
  }, [editingNote, onModalOpenChange]);

  const handleQuickCreate = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") {
      return;
    }
    const text = quickText.trim();
    if (!text) {
      return;
    }
    setErrorMsg(null);
    const id = `note-${Date.now()}`;
    const firstLine = text.slice(0, 28);
    try {
      await saveNote(id, firstLine, [], text);
      setQuickText("");
      await refreshNotes(searchQuery);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "保存随笔失败");
    }
  };

  const handleOpenNote = async (note: NoteMeta) => {
    setErrorMsg(null);
    setLoadingNoteId(note.id);
    try {
      const detail = await readNote(note.id);
      setEditingNote({
        id: detail.id || note.id,
        title: detail.title || note.title,
        tagsText: detail.tags.join(", "),
        body: detail.body,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "读取随笔完整内容失败");
    } finally {
      setLoadingNoteId(null);
    }
  };

  const handleSaveModalNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingNote) {
      return;
    }
    setErrorMsg(null);
    const tags = editingNote.tagsText
      .split(/[,，\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    try {
      await saveNote(
        editingNote.id,
        editingNote.title.trim() || "未命名随笔",
        tags,
        editingNote.body,
      );
      setEditingNote(null);
      await refreshNotes(searchQuery);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "保存随笔失败");
    }
  };

  return (
    <>
      <CardShell
        card={card}
        layoutLocked={layoutLocked}
        variant={variant}
        drawerAxis={drawerAxis}
        onMoveInDrawer={onMoveInDrawer}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
        extraHeaderActions={
          <button
            type="button"
            title="新建长篇随笔"
            onClick={(e) => {
              e.stopPropagation();
              setErrorMsg(null);
              setEditingNote({
                id: `note-${Date.now()}`,
                title: "",
                tagsText: "",
                body: "",
              });
            }}
            className="w-6 h-6 rounded-lg flex items-center justify-center text-xs td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
          >
            ✎
          </button>
        }
      >
        <div className="space-y-2">
          {errorMsg && (
            <div className="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-700 text-[10px]">
              {errorMsg}
            </div>
          )}

          <input
            type="text"
            value={quickText}
            onChange={(e) => setQuickText(e.target.value)}
            onKeyDown={handleQuickCreate}
            placeholder="快速记一条，按 Enter 保存..."
            className="w-full rounded-xl px-2.5 py-1.5 text-xs border td-border-soft td-input-surface text-slate-900 placeholder:text-slate-500 outline-none focus:ring-1 focus:ring-[var(--td-accent)]"
          />

          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索随笔..."
            className="w-full rounded-lg px-2 py-1 text-[11px] border td-border-soft td-surface-item text-slate-900 placeholder:text-slate-500 outline-none"
          />

          {notes.length === 0 ? (
            <div className="py-6 text-center text-[11px] text-[var(--td-text-muted)]">
              暂无匹配随笔
            </div>
          ) : (
            <div className="space-y-1.5">
              {notes.map((note) => (
                <button
                  key={note.id}
                  type="button"
                  disabled={loadingNoteId === note.id}
                  onClick={() => void handleOpenNote(note)}
                  style={{ "--tile-rgb": METRO_TONE_RGB.note } as CSSProperties}
                  className="w-full text-left flex items-start gap-2 rounded-xl px-2.5 py-2 td-surface-row td-row-pressable disabled:opacity-60"
                >
                  <span className="w-1 h-6 rounded-full bg-violet-500 shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate text-[var(--td-text-primary)]">
                      {note.title}
                    </div>
                    <div className="text-[10px] truncate text-[var(--td-text-muted)]">
                      {note.preview || "（空内容）"}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </CardShell>

      {editingNote && (
        <div
          data-hit-region="modal"
          onClick={() => setEditingNote(null)}
          className="fixed inset-0 z-50 flex items-center justify-center td-backdrop p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveModalNote}
            className="w-full max-w-md rounded-2xl border td-border-soft td-surface shadow-2xl p-4 space-y-3 text-xs text-[var(--td-text-primary)]"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">编辑 Markdown 随笔</h3>
              <button
                type="button"
                onClick={() => setEditingNote(null)}
                className="w-6 h-6 rounded-lg hover:td-surface-hover"
              >
                ×
              </button>
            </div>

            {errorMsg && (
              <div className="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-700 text-[10px]">
                {errorMsg}
              </div>
            )}

            <input
              type="text"
              value={editingNote.title}
              onChange={(e) =>
                setEditingNote({ ...editingNote, title: e.target.value })
              }
              placeholder="随笔标题"
              className="w-full rounded-lg px-2.5 py-1.5 border td-border-soft td-input-surface text-slate-900"
            />

            <input
              type="text"
              value={editingNote.tagsText}
              onChange={(e) =>
                setEditingNote({ ...editingNote, tagsText: e.target.value })
              }
              placeholder="标签（逗号分隔，例如：运维, 备忘）"
              className="w-full rounded-lg px-2.5 py-1.5 border td-border-soft td-input-surface text-slate-900"
            />

            <textarea
              rows={7}
              value={editingNote.body}
              onChange={(e) =>
                setEditingNote({ ...editingNote, body: e.target.value })
              }
              placeholder="支持 Markdown 正文..."
              className="w-full rounded-lg px-2.5 py-1.5 border td-border-soft td-input-surface text-slate-900 font-mono text-[11px]"
            />

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingNote(null)}
                className="px-3 py-1.5 rounded-lg td-surface-hover"
              >
                取消
              </button>
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-[var(--td-accent)] text-white font-medium hover:brightness-110 active:scale-[0.98] transition"
              >
                保存随笔
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
