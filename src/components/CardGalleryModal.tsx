// 新建卡片画廊弹窗：内置卡片类型与已启用插件卡片类型选择
import { useState } from "react";
import type { LoadedPlugin } from "../shared/ipc";
import type { CardInstance } from "../shared/types";
import type { CardKind } from "../shared/types";
import type { DefaultCardSize } from "../shared/types";

export interface CardTemplateDraft {
  kind: CardKind;
  title: string;
  pluginTypeId?: string;
  pluginConfig?: Record<string, unknown>;
  defaultSize: DefaultCardSize;
}

interface Props {
  open: boolean;
  plugins: LoadedPlugin[];
  enabledPluginIds: string[];
  hiddenCards?: CardInstance[];
  onRestoreCard?: (cardId: string) => void;
  onAddStarterCards?: () => void;
  onApplyRecommendedLayout?: () => void;
  onCreateCard: (draft: CardTemplateDraft) => void;
  onClose: () => void;
}

const BUILTIN_TEMPLATES: Array<{
  kind: CardKind;
  title: string;
  desc: string;
  icon: string;
  defaultSize: DefaultCardSize;
}> = [
  {
    kind: "container",
    title: "通用容器",
    desc: "聚合工具、文件夹、网页链接与快捷条目",
    icon: "🧰",
    defaultSize: { width: 304, height: 320 },
  },
  {
    kind: "folder_mirror",
    title: "文件夹镜像",
    desc: "绑定本地目录并一键打开资源管理器或终端",
    icon: "📁",
    defaultSize: { width: 288, height: 224 },
  },
  {
    kind: "notes",
    title: "Markdown 随笔",
    desc: "支持回车快速记录、FTS5 检索与弹窗编辑",
    icon: "📝",
    defaultSize: { width: 320, height: 320 },
  },
  {
    kind: "vault",
    title: "密钥保险箱",
    desc: "本地加密存储凭据，点击脱敏复制并在 30 秒清空",
    icon: "🛡️",
    defaultSize: { width: 304, height: 288 },
  },
  {
    kind: "mail",
    title: "邮箱聚合",
    desc: "绑定 QQ / 163 / 企业邮箱 / Gmail，聚合未读并按账号分段或按时间混排，网页端快捷回复",
    icon: "✉️",
    defaultSize: { width: 352, height: 384 },
  },
];

/**
 * 桌面卡片画廊弹窗：列出内置卡片模板与插件扩展卡片
 */
export function CardGalleryModal({
  open,
  plugins,
  enabledPluginIds,
  hiddenCards = [],
  onRestoreCard,
  onAddStarterCards,
  onApplyRecommendedLayout,
  onCreateCard,
  onClose,
}: Props) {
  const [customTitle, setCustomTitle] = useState("");

  if (!open) {
    return null;
  }

  // 严格依据 enabledPluginIds 过滤可用插件卡片模板，空数组表示全部禁用
  const pluginCards = plugins
    .filter((plugin) => enabledPluginIds.includes(plugin.manifest.id))
    .flatMap((plugin) =>
      (plugin.manifest.contributes.cardTypes ?? []).map((ct) => ({
        pluginName: plugin.manifest.name,
        cardType: ct,
      })),
    );

  const handleSelectBuiltin = (tpl: (typeof BUILTIN_TEMPLATES)[number]) => {
    onCreateCard({
      kind: tpl.kind,
      title: customTitle.trim() || tpl.title,
      defaultSize: tpl.defaultSize,
    });
    setCustomTitle("");
    onClose();
  };

  return (
    <div
      data-testid="card-gallery-modal"
      data-hit-region="modal"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl border border-[var(--td-card-border)] bg-[var(--td-card-bg)] shadow-2xl p-5 space-y-4 text-[var(--td-text-primary)]"
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold">新建 Tool-Dock 卡片</h2>
            <p className="text-[11px] text-[var(--td-text-muted)]">
              选择卡片类型，将自动寻找桌面右侧不重叠空位放置
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg hover:bg-black/10 text-xs"
          >
            ×
          </button>
        </div>

        <input
          type="text"
          value={customTitle}
          onChange={(e) => setCustomTitle(e.target.value)}
          placeholder="可选：自定义卡片标题（留空则使用默认名称）"
          className="w-full rounded-xl px-3 py-2 text-xs border border-black/10 bg-white/75 text-slate-900"
        />

        {onAddStarterCards && (
          <div className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 border border-[var(--td-accent)]/30 bg-[var(--td-item-bg)]">
            <div className="min-w-0">
              <div className="text-xs font-semibold">推荐初始卡片组</div>
              <div className="text-[10px] text-[var(--td-text-muted)]">
                开发工具、桌面整理、随笔速记、Todo 与剪贴板（14px 非等高紧凑排布）
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {onApplyRecommendedLayout && (
                <button
                  type="button"
                  onClick={onApplyRecommendedLayout}
                  className="px-2.5 py-1 rounded-lg border border-[var(--td-card-border)] bg-[var(--td-card-bg)] text-[var(--td-text-primary)] text-[11px] font-medium hover:brightness-105 shrink-0"
                >
                  重排紧凑布局
                </button>
              )}
              <button
                type="button"
                onClick={onAddStarterCards}
                className="px-2.5 py-1 rounded-lg bg-[var(--td-accent)] text-white text-[11px] font-medium hover:brightness-110 shrink-0"
              >
                一键补齐
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2">
          <div className="text-[11px] font-semibold text-[var(--td-text-muted)]">
            内置核心卡片
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {BUILTIN_TEMPLATES.map((tpl) => (
              <button
                key={tpl.kind}
                type="button"
                onClick={() => handleSelectBuiltin(tpl)}
                className="text-left rounded-xl p-3 border border-white/30 bg-[var(--td-item-bg)] hover:brightness-105 transition space-y-1"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <span>{tpl.icon}</span>
                  <span>{tpl.title}</span>
                </div>
                <p className="text-[10px] text-[var(--td-text-muted)] leading-relaxed">
                  {tpl.desc}
                </p>
              </button>
            ))}
          </div>
        </div>

        {pluginCards.length > 0 && (
          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-[var(--td-text-muted)]">
              插件扩展卡片
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {pluginCards.map(({ pluginName, cardType }) => {
                const defaultConfig: Record<string, unknown> = {};
                if (cardType.configSchema) {
                  for (const [key, field] of Object.entries(
                    cardType.configSchema,
                  )) {
                    if (field.default !== undefined) {
                      defaultConfig[key] = field.default;
                    }
                  }
                }
                return (
                  <button
                    key={cardType.typeId}
                    type="button"
                    onClick={() => {
                      onCreateCard({
                        kind: "plugin",
                        title: customTitle.trim() || cardType.title,
                        pluginTypeId: cardType.typeId,
                        pluginConfig: defaultConfig,
                        defaultSize: cardType.defaultSize,
                      });
                      setCustomTitle("");
                      onClose();
                    }}
                    className="text-left rounded-xl p-3 border border-white/30 bg-[var(--td-item-bg)] hover:brightness-105 transition space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold">
                        {cardType.title}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/10">
                        {pluginName}
                      </span>
                    </div>
                    <p className="text-[10px] text-[var(--td-text-muted)]">
                      {cardType.description ?? "沙箱插件卡片"}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {hiddenCards.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-black/10">
            <div className="text-[11px] font-semibold text-[var(--td-text-muted)]">
              已隐藏卡片（可随时恢复）
            </div>
            <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
              {hiddenCards.map((card) => (
                <div
                  key={card.id}
                  className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 border border-white/30 bg-[var(--td-item-bg)]"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="text-xs font-medium truncate">
                      {card.title}
                    </span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/10 text-[var(--td-text-muted)] shrink-0">
                      {card.kind}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRestoreCard?.(card.id)}
                    className="px-2.5 py-1 rounded-lg bg-[var(--td-accent)] text-white text-[11px] font-medium shrink-0 hover:brightness-105"
                  >
                    恢复显示
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
