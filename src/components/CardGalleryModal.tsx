// 新建卡片画廊弹窗：核心卡片与扩展卡片（内置扩展 + 插件扩展）选择
import { useState } from "react";
import { CORE_CARD_TEMPLATES, isDuplicateUniqueCard } from "../shared/cardTemplates";
import { isActiveBusContract, isBusSupportedCard, useBusTypeIds } from "../shared/cardBus";
import { BusBadge } from "./BusBadge";
import type { BuiltinCardTemplate } from "../shared/cardTemplates";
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
  /** 唯一卡片：由模板或插件 manifest 声明，添加过一次后不可重复添加 */
  unique?: boolean;
}

interface Props {
  open: boolean;
  plugins: LoadedPlugin[];
  enabledPluginIds: string[];
  /** 现有卡片（含隐藏），用于判定唯一卡片是否已添加 */
  cards?: CardInstance[];
  hiddenCards?: CardInstance[];
  onRestoreCard?: (cardId: string) => void;
  onAddStarterCards?: () => void;
  onCreateCard: (draft: CardTemplateDraft) => void | boolean;
  onClose: () => void;
}
/**
 * 桌面卡片画廊弹窗：列出内置卡片模板与插件扩展卡片
 */
export function CardGalleryModal({
  open,
  plugins,
  enabledPluginIds,
  cards = [],
  hiddenCards = [],
  onRestoreCard,
  onAddStarterCards,
  onCreateCard,
  onClose,
}: Props) {
  const [customTitle, setCustomTitle] = useState("");
  const [creationError, setCreationError] = useState(false);
  const busTypeIds = useBusTypeIds(open, plugins);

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

  // 唯一卡片：已存在（含隐藏）则置灰，避免重复添加
  const isAdded = (draft: {
    kind: CardKind;
    pluginTypeId?: string;
    unique?: boolean;
  }) => isDuplicateUniqueCard(cards, draft);

  const handleSelectBuiltin = (tpl: BuiltinCardTemplate) => {
    const created = onCreateCard({
      kind: tpl.kind,
      title: customTitle.trim() || tpl.title,
      defaultSize: tpl.defaultSize,
      unique: tpl.unique,
    });
    if (created === false) { setCreationError(true); return; }
    setCreationError(false);
    setCustomTitle("");
    onClose();
  };

  return (
    <div
      data-testid="card-gallery-modal"
      data-hit-region="modal"
      onClick={onClose}
      className="fixed inset-0 z-[80] flex items-center justify-center td-backdrop p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl border td-border-soft td-surface shadow-2xl p-5 space-y-4 text-[var(--td-text-primary)]"
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold">新建 Deck Pane 卡片</h2>
            <p className="text-[0.6875rem] text-[var(--td-text-muted)]">
              选择卡片类型，将自动寻找桌面右侧不重叠空位放置
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg hover:td-surface-hover text-xs"
          >
            ×
          </button>
        </div>

        <input
          type="text"
          value={customTitle}
          onChange={(e) => setCustomTitle(e.target.value)}
          placeholder="可选：自定义卡片标题（留空则使用默认名称）"
          className="w-full rounded-xl px-3 py-2 text-xs border td-border-soft td-input-surface text-slate-900"
        />
        {creationError && <p role="alert" className="text-xs text-[var(--td-danger)]">无法添加卡片，当前屏幕空间不足或卡片已存在。</p>}

        {onAddStarterCards && (
          <div className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 border border-[var(--td-accent)]/30 td-surface-item">
            <div className="min-w-0">
              <div className="text-xs font-semibold">推荐初始卡片组</div>
              <div className="text-[0.625rem] text-[var(--td-text-muted)]">
                开发工具、桌面整理、随笔速记、Todo 与剪贴板（14px 非等高紧凑排布）
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onAddStarterCards}
                className="px-2.5 py-1 rounded-lg bg-[var(--td-accent)] text-white text-[0.6875rem] font-medium hover:brightness-110 shrink-0 active:scale-[0.98] transition"
              >
                一键补齐
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2">
          <div className="text-[0.6875rem] font-semibold text-[var(--td-text-muted)]">
            核心卡片
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {CORE_CARD_TEMPLATES.filter((tpl) => !tpl.deprecated).map((tpl) => {
              const added = isAdded({ kind: tpl.kind, unique: tpl.unique });
              return (
                <button
                  key={tpl.kind}
                  type="button"
                  data-testid={`gallery-core-${tpl.kind}`}
                  disabled={added}
                  title={added ? "唯一卡片：已添加过一次，无需重复创建" : undefined}
                  onClick={() => handleSelectBuiltin(tpl)}
                  className="td-surface-row relative text-left rounded-xl p-3 space-y-1 disabled:opacity-55 disabled:cursor-not-allowed"
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <span>{tpl.icon}</span>
                    <span>{tpl.title}</span>
                    {busTypeIds.has(tpl.kind) && <BusBadge size="sm" />}
                    {added && (
                      <span className="ml-auto text-[0.5625rem] px-1 py-px rounded td-surface-hover text-[var(--td-text-muted)] shrink-0">
                        已添加
                      </span>
                    )}
                  </div>
                  <p className="text-[0.625rem] text-[var(--td-text-muted)] leading-relaxed">
                    {tpl.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-[0.6875rem] font-semibold text-[var(--td-text-muted)]">
            扩展卡片
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            {pluginCards.map(({ pluginName, cardType }) => {
              const added = isAdded({
                kind: "plugin",
                pluginTypeId: cardType.typeId,
                unique: cardType.unique,
              });
              const defaultConfig: Record<string, unknown> = {};
              if (cardType.configSchema) {
                for (const [key, field] of Object.entries(cardType.configSchema)) {
                  if (field.default !== undefined) {
                    defaultConfig[key] = field.default;
                  }
                }
              }
              return (
                <button
                  key={cardType.typeId}
                  type="button"
                  data-testid={`gallery-plugin-${cardType.typeId}`}
                  disabled={added}
                  title={added ? "唯一卡片：已添加过一次，无需重复创建" : undefined}
                  onClick={() => {
                    const created = onCreateCard({
                      kind: "plugin",
                      title: customTitle.trim() || cardType.title,
                      pluginTypeId: cardType.typeId,
                      pluginConfig: defaultConfig,
                      defaultSize: cardType.defaultSize,
                      unique: cardType.unique,
                    });
                    if (created === false) { setCreationError(true); return; }
                    setCreationError(false);
                    setCustomTitle("");
                    onClose();
                  }}
                  className="td-surface-row relative text-left rounded-xl p-3 space-y-1 disabled:opacity-55 disabled:cursor-not-allowed"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <span className="text-xs font-semibold truncate">{cardType.title}</span>
                      {(busTypeIds.has(cardType.typeId) ||
                        isActiveBusContract(cardType.busContract)) && (
                        <BusBadge size="sm" />
                      )}
                    </span>
                    <span className="text-[0.625rem] px-1.5 py-0.5 rounded td-surface-hover shrink-0">
                      {added
                        ? "已添加"
                        : cardType.rendering === "native"
                          ? "内置扩展"
                          : pluginName}
                    </span>
                  </div>
                  <p className="text-[0.625rem] text-[var(--td-text-muted)]">
                    {cardType.description ?? "沙箱插件卡片"}
                    {cardType.rendering === "native" ? " · 宿主原生渲染" : ""}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {hiddenCards.length > 0 && (
          <div className="space-y-2 pt-2 border-t td-border-soft">
            <div className="text-[0.6875rem] font-semibold text-[var(--td-text-muted)]">
              已隐藏卡片（可随时恢复）
            </div>
            <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
              {hiddenCards.map((card) => (
                <div
                  key={card.id}
                  className="flex items-center justify-between gap-2 rounded-xl px-3 py-2 border td-border-soft td-surface-item"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="text-xs font-medium truncate">
                      {card.title}
                    </span>
                    {isBusSupportedCard(card, busTypeIds) && <BusBadge size="sm" />}
                    <span className="text-[0.625rem] px-1.5 py-0.5 rounded td-surface-hover text-[var(--td-text-muted)] shrink-0">
                      {card.kind}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onRestoreCard?.(card.id)}
                    className="px-2.5 py-1 rounded-lg bg-[var(--td-accent)] text-white text-[0.6875rem] font-medium shrink-0 hover:brightness-110 active:scale-[0.98] transition"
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
