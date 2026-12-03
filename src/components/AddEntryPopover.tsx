// 容器卡片添加异构条目的轻量级弹出表单
import { useEffect, useState } from "react";
import { fetchUrlMetadata } from "../shared/ipc";
import { listVaultEntries } from "../shared/ipc";
import type { VaultMaskedEntry } from "../shared/ipc";
import type { CardItem } from "../shared/types";
import type { EntryType } from "../shared/types";

interface Props {
  open: boolean;
  onAddItem: (item: CardItem) => void;
  onClose: () => void;
}

const ENTRY_TYPE_OPTIONS: Array<{ value: EntryType; label: string }> = [
  { value: "tool", label: "工具" },
  { value: "folder", label: "文件夹" },
  { value: "file", label: "文件" },
  { value: "url", label: "网址" },
  { value: "note", label: "随笔" },
  { value: "vault", label: "凭据" },
];

/**
 * 弹出式新建条目面板，支持自动抓取网页标题与工具启动参数配置
 */
export function AddEntryPopover({ open, onAddItem, onClose }: Props) {
  const [entryType, setEntryType] = useState<EntryType>("tool");
  const [title, setTitle] = useState("");
  const [subtitle, setSubtitle] = useState("");
  const [targetPath, setTargetPath] = useState("");
  const [url, setUrl] = useState("");
  const [subtype, setSubtype] = useState<"exe" | "script" | "web">("exe");
  const [args, setArgs] = useState("");
  const [silent, setSilent] = useState(false);
  const [vaultId, setVaultId] = useState("");
  const [vaultEntries, setVaultEntries] = useState<VaultMaskedEntry[]>([]);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [fetchingMeta, setFetchingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || entryType !== "vault") {
      return;
    }
    let active = true;
    setVaultError(null);
    void listVaultEntries()
      .then((list) => {
        if (!active) {
          return;
        }
        setVaultEntries(list);
      })
      .catch((err) => {
        if (!active) {
          return;
        }
        setVaultEntries([]);
        setVaultError(
          err instanceof Error ? err.message : "保险箱已锁定或加载失败",
        );
      });
    return () => {
      active = false;
    };
  }, [open, entryType]);

  if (!open) {
    return null;
  }

  const handleSelectEntryType = (nextType: EntryType) => {
    if (nextType === entryType) {
      return;
    }
    setEntryType(nextType);
    setTargetPath("");
    setUrl("");
    setSubtype("exe");
    setArgs("");
    setSilent(false);
    setVaultId("");
    setMetaError(null);
    setVaultError(null);
  };

  const handleFetchUrlMeta = async () => {
    const trimmed = url.trim();
    if (!trimmed) {
      return;
    }
    setFetchingMeta(true);
    setMetaError(null);
    try {
      const meta = await fetchUrlMetadata(trimmed);
      if (meta.title && !title.trim()) {
        setTitle(meta.title);
      }
    } catch (err) {
      setMetaError(err instanceof Error ? err.message : "抓取网页标题失败");
    } finally {
      setFetchingMeta(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const now = new Date().toISOString();
    const id = `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const selectedVault = vaultEntries.find((entry) => entry.id === vaultId);
    const resolvedTitle =
      title.trim() ||
      selectedVault?.label ||
      url.trim() ||
      targetPath.split(/[\\/]/).filter(Boolean).pop() ||
      "未命名条目";

    const nextItem: CardItem = {
      id,
      type: entryType,
      title: resolvedTitle,
      subtitle: subtitle.trim() || undefined,
      createdAt: now,
      updatedAt: now,
    };

    if (entryType === "tool") {
      nextItem.toolConfig = {
        path: targetPath.trim(),
        args: args.trim() || undefined,
        silent,
        subtype,
      };
    } else if (entryType === "folder" || entryType === "file") {
      nextItem.targetPath = targetPath.trim();
    } else if (entryType === "url") {
      nextItem.url = url.trim();
    } else if (entryType === "note") {
      nextItem.noteFile = targetPath.trim() || `${id}.md`;
    } else if (entryType === "vault") {
      nextItem.vaultId = vaultId.trim() || id;
    }

    onAddItem(nextItem);
    setTitle("");
    setSubtitle("");
    setTargetPath("");
    setUrl("");
    setArgs("");
    setVaultId("");
    setMetaError(null);
    onClose();
  };

  return (
    <div
      data-testid="add-entry-backdrop"
      data-hit-region="modal"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center td-backdrop backdrop-blur-[2px]"
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="w-80 rounded-2xl border td-border-soft td-surface shadow-2xl p-4 space-y-3 text-xs text-[var(--td-text-primary)]"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">添加桌面条目</h3>
          <button
            type="button"
            onClick={onClose}
            className="w-6 h-6 rounded-lg hover:td-surface-hover text-xs"
          >
            ×
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1">
          {ENTRY_TYPE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => handleSelectEntryType(opt.value)}
              className={`py-1.5 rounded-lg text-[11px] font-medium transition ${
                entryType === opt.value
                  ? "bg-[var(--td-accent)] text-white"
                  : "td-surface-hover hover:td-surface-hover"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <label className="block space-y-1">
          <span className="text-[11px] text-[var(--td-text-muted)]">标题</span>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：Postman / 项目目录 / 内网文档"
            className="w-full rounded-lg px-2.5 py-1.5 border td-border-soft td-input-surface text-slate-900"
          />
        </label>

        {entryType === "tool" && (
          <>
            <label className="block space-y-1">
              <span className="text-[11px] text-[var(--td-text-muted)]">
                程序 / 脚本路径
              </span>
              <input
                type="text"
                required
                value={targetPath}
                onChange={(e) => setTargetPath(e.target.value)}
                placeholder="D:\Tools\app.exe 或 scripts\sync.ps1"
                className="w-full rounded-lg px-2.5 py-1.5 border td-border-soft td-input-surface text-slate-900"
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span className="text-[11px] text-[var(--td-text-muted)]">
                  子类型
                </span>
                <select
                  value={subtype}
                  onChange={(e) =>
                    setSubtype(e.target.value as "exe" | "script" | "web")
                  }
                  className="w-full rounded-lg px-2 py-1.5 border td-border-soft td-input-surface text-slate-900"
                >
                  <option value="exe">EXE</option>
                  <option value="script">SCRIPT</option>
                  <option value="web">WEB</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-[var(--td-text-muted)]">
                  启动参数
                </span>
                <input
                  type="text"
                  value={args}
                  onChange={(e) => setArgs(e.target.value)}
                  placeholder="--port 8080"
                  className="w-full rounded-lg px-2 py-1.5 border td-border-soft td-input-surface text-slate-900"
                />
              </label>
            </div>
            <label className="flex items-center gap-2 text-[11px] cursor-pointer">
              <input
                type="checkbox"
                checked={silent}
                onChange={(e) => setSilent(e.target.checked)}
                className="td-checkbox"
              />
              静默执行（隐藏控制台黑框）
            </label>
          </>
        )}

        {(entryType === "folder" || entryType === "file") && (
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--td-text-muted)]">
              目标路径
            </span>
            <input
              type="text"
              required
              value={targetPath}
              onChange={(e) => setTargetPath(e.target.value)}
              placeholder={
                entryType === "folder"
                  ? "D:\\Projects\\tool-dock"
                  : "D:\\Docs\\notes.pdf"
              }
              className="w-full rounded-lg px-2.5 py-1.5 border td-border-soft td-input-surface text-slate-900"
            />
          </label>
        )}

        {entryType === "url" && (
          <div className="space-y-1">
            <span className="text-[11px] text-[var(--td-text-muted)]">
              网页地址
            </span>
            <div className="flex gap-1.5">
              <input
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com"
                className="flex-1 rounded-lg px-2.5 py-1.5 border td-border-soft td-input-surface text-slate-900"
              />
              <button
                type="button"
                disabled={fetchingMeta}
                onClick={handleFetchUrlMeta}
                className="px-2.5 py-1.5 rounded-lg td-surface-hover hover:td-surface-hover text-[11px] shrink-0"
              >
                {fetchingMeta ? "抓取中..." : "抓标题"}
              </button>
            </div>
            {metaError && (
              <div className="text-[10px] text-rose-600">{metaError}</div>
            )}
          </div>
        )}

        {entryType === "vault" && (
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--td-text-muted)]">
              关联保险箱凭据
            </span>
            <select
              required
              value={vaultId}
              onChange={(e) => setVaultId(e.target.value)}
              className="w-full rounded-lg px-2.5 py-1.5 border td-border-soft td-input-surface text-slate-900"
            >
              <option value="">请选择已保存的保险箱条目</option>
              {vaultEntries.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {[entry.label, entry.host, entry.username]
                    .filter(Boolean)
                    .join(" · ")}
                </option>
              ))}
            </select>
            {vaultError && (
              <div className="text-[10px] text-rose-600">{vaultError}</div>
            )}
            {!vaultError && vaultEntries.length === 0 && (
              <div className="text-[10px] text-[var(--td-text-muted)]">
                暂无可选凭据，请先在保险箱卡片解锁并新增
              </div>
            )}
          </label>
        )}

        <label className="block space-y-1">
          <span className="text-[11px] text-[var(--td-text-muted)]">
            副标题 / 备注（可选）
          </span>
          <input
            type="text"
            value={subtitle}
            onChange={(e) => setSubtitle(e.target.value)}
            placeholder="例如：192.168.1.108 或常用说明"
            className="w-full rounded-lg px-2.5 py-1.5 border td-border-soft td-input-surface text-slate-900"
          />
        </label>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg td-surface-hover hover:td-surface-hover"
          >
            取消
          </button>
          <button
            type="submit"
            className="px-3 py-1.5 rounded-lg bg-[var(--td-accent)] text-white font-medium"
          >
            添加
          </button>
        </div>
      </form>
    </div>
  );
}
