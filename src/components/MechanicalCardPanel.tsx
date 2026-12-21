// 机械卡栈管理浮层：加卡 / 减卡 / 隐藏恢复 / 新建卡片入口（纯展示 + 本地 UI 状态）
import { useMemo, useState } from "react";
import type { CardInstance } from "../shared/types";
import { isBusSupportedCard, useBusTypeIds } from "../shared/cardBus";
import { BusBadge } from "./BusBadge";

export type MechanicalPanelKind = "add-left" | "add-right" | "remove-left" | "remove-right";

export interface MechanicalCardPanelProps {
  kind: MechanicalPanelKind;
  /** 正在播放关闭淡出：移除命中区/交互，仅保留视觉 */
  closing?: boolean;
  /** 左侧托架卡片（按槽位 上/中/下 顺序） */
  trayCards: CardInstance[];
  /** 右侧卡栈卡片（队列顺序） */
  queueCards: CardInstance[];
  /** 隐藏卡片 */
  hiddenCards: CardInstance[];
  /** 左托架满位时选中的替换槽位 0/1/2 */
  replacementSlot: number;
  onReplacementSlotChange: (slot: number) => void;
  onAddToLeft: (cardId: string, slotIndex?: number) => void;
  onAddToRight: (cardId: string) => void;
  onRemoveToRight: (cardId: string) => void;
  onRemoveToLeft: (cardId: string, slotIndex?: number) => void;
  onRestoreHiddenToLeft: (cardId: string, slotIndex?: number) => void;
  onRestoreHiddenToRight: (cardId: string) => void;
  onHideCard: (cardId: string) => void;
  onDeleteCard: (cardId: string) => void;
  onRequestNewCard: (destination: "left" | "right", slotIndex?: number) => void;
  onClose: () => void;
}

const SLOT_NAMES = ["上", "中", "下"];

function typeLabel(card: CardInstance): string {
  if (card.kind === "container") return "容器卡";
  if (card.kind === "notes") return "便签";
  if (card.kind === "vault") return "保险箱";
  if (card.kind === "mail") return "邮箱卡";
  if (card.kind === "folder_mirror") return "文件夹镜像";
  switch (card.pluginTypeId) {
    case "desktop-organizer":
      return "桌面整理卡";
    case "todo-list":
      return "待办卡";
    case "quick-commands":
      return "快捷命令卡";
    case "pixel-buddy":
      return "插件卡";
    default:
      return card.pluginTypeId ? "插件卡" : "卡片";
  }
}

function typeKey(card: CardInstance): string {
  return card.pluginTypeId ?? card.kind;
}

function CardGlyph({ card }: { card: CardInstance }) {
  const key = typeKey(card);
  if (key === "desktop-organizer") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="8" height="7" rx="1.5" />
        <rect x="13" y="4" width="8" height="7" rx="1.5" />
        <rect x="3" y="13" width="8" height="7" rx="1.5" />
        <rect x="13" y="13" width="8" height="7" rx="1.5" />
      </svg>
    );
  }
  if (key === "todo-list") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="m7 9 2 2 3-3M7 15h8" />
      </svg>
    );
  }
  if (key === "quick-commands") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="m7 9 3 3-3 3M12 15h5" />
      </svg>
    );
  }
  if (key === "mail") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="m4 7 8 6 8-6" />
      </svg>
    );
  }
  if (key === "vault") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="5" y="10" width="14" height="10" rx="2" />
        <path d="M8 10V7a4 4 0 0 1 8 0v3" />
      </svg>
    );
  }
  if (key === "notes") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 4h10l4 4v12H5z" />
        <path d="M15 4v4h4M8 12h8M8 16h5" />
      </svg>
    );
  }
  if (key === "container") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="4" y="4" width="7" height="7" rx="1.5" />
        <rect x="13" y="4" width="7" height="7" rx="1.5" />
        <rect x="4" y="13" width="7" height="7" rx="1.5" />
        <path d="M16.5 13v7M13 16.5h7" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M8 12h8" />
    </svg>
  );
}

export function MechanicalCardPanel({
  kind,
  closing = false,
  trayCards,
  queueCards,
  hiddenCards,
  replacementSlot,
  onReplacementSlotChange,
  onAddToLeft,
  onAddToRight,
  onRemoveToRight,
  onRemoveToLeft,
  onRestoreHiddenToLeft,
  onRestoreHiddenToRight,
  onHideCard,
  onDeleteCard,
  onRequestNewCard,
  onClose,
}: MechanicalCardPanelProps) {
  const hitRegion = closing ? undefined : "orb";
  const isAdd = kind === "add-left" || kind === "add-right";
  const isLeft = kind === "add-left" || kind === "remove-left";
  const [query, setQuery] = useState("");
  const [confirming, setConfirming] = useState<{
    cardId: string;
    action: "hide" | "delete";
  } | null>(null);
  const [pendingLeftCardId, setPendingLeftCardId] = useState<string | null>(null);
  const busTypeIds = useBusTypeIds(true);

  const normalized = query.trim().toLowerCase();
  const trayFull = trayCards.length >= 3;

  const matches = (card: CardInstance) => {
    if (!normalized) return true;
    const haystack = `${card.title} ${typeLabel(card)} ${card.pluginTypeId ?? ""} ${card.kind}`.toLowerCase();
    return haystack.includes(normalized);
  };

  const candidates = useMemo(() => {
    const source = kind === "add-left" ? queueCards : isAdd ? trayCards : [];
    return source.filter(matches);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, queueCards, trayCards, isAdd, normalized]);

  const filteredHidden = hiddenCards.filter(matches);
  const removeCards = kind === "remove-left" ? trayCards : kind === "remove-right" ? queueCards : [];

  const title =
    kind === "add-left"
      ? "向左侧托架加卡"
      : kind === "add-right"
        ? "向右侧卡栈加卡"
        : kind === "remove-left"
          ? "从左侧托架减卡"
          : "从右侧卡栈减卡";
  const subtitle =
    kind === "add-left"
      ? "左托架固定 3 槽；满位时选择槽位替换，被替换卡片移到右侧卡栈尾部，不删除卡片。"
      : kind === "add-right"
        ? "右侧卡栈不限数量；选中卡片加入右侧卡栈末尾并成为焦点卡。"
        : kind === "remove-left"
          ? "点每行右侧按钮直接操作：默认移到右侧卡栈；隐藏/删除需二次确认；点外部 / Esc 关闭。"
          : "点每行右侧按钮直接操作：移到左侧托架（已满时再选替换槽位）；隐藏/删除需二次确认；点外部 / Esc 关闭。";

  const panelLeft = isLeft ? 472 : 630;

  const renderActionButtons = (card: CardInstance) => {
    if (confirming && confirming.cardId === card.id) {
      return (
        <div className="mr-panel-row-actions">
          <button
            type="button"
            className={`mr-panel-btn mr-panel-btn--${confirming.action === "delete" ? "danger" : "gold"}`}
            data-hit-region={hitRegion}
            onClick={() => {
              const action = confirming.action;
              setConfirming(null);
              if (action === "hide") onHideCard(card.id);
              else onDeleteCard(card.id);
            }}
          >
            {confirming.action === "hide" ? "确认隐藏" : "确认删除"}
          </button>
          <button
            type="button"
            className="mr-panel-btn mr-panel-btn--ghost"
            data-hit-region={hitRegion}
            onClick={() => setConfirming(null)}
          >
            取消
          </button>
        </div>
      );
    }
    return (
      <div className="mr-panel-row-actions">
        <button
          type="button"
          className="mr-panel-btn mr-panel-btn--gold"
          data-hit-region={hitRegion}
          onClick={() => {
            if (kind === "remove-left") {
              onRemoveToRight(card.id);
            } else if (trayFull) {
              setPendingLeftCardId(card.id);
            } else {
              onRemoveToLeft(card.id);
            }
          }}
        >
          {isLeft ? "移到右侧" : "移到左侧"}
        </button>
        <button
          type="button"
          className="mr-panel-btn mr-panel-btn--ghost"
          data-hit-region={hitRegion}
          onClick={() => setConfirming({ cardId: card.id, action: "hide" })}
        >
          隐藏
        </button>
        <button
          type="button"
          className="mr-panel-btn mr-panel-btn--danger"
          data-hit-region={hitRegion}
          onClick={() => setConfirming({ cardId: card.id, action: "delete" })}
        >
          删除
        </button>
      </div>
    );
  };

  return (
    <section
      className={`mr-card-panel${closing ? " is-closing" : ""}`}
      data-kind={kind}
      data-hit-region={closing ? undefined : "modal"}
      role="dialog"
      aria-label={title}
      aria-hidden={closing ? true : undefined}
      style={{ left: `${panelLeft}px` }}
      onWheel={(event) => event.stopPropagation()}
    >
      <header className="mr-panel-head">
        <div className="mr-panel-head-text">
          <h3 className="mr-panel-title">{title}</h3>
          <p className="mr-panel-sub">{subtitle}</p>
        </div>
        <button
          type="button"
          className="mr-panel-close"
          aria-label="关闭"
          title="关闭"
          data-hit-region={hitRegion}
          onClick={onClose}
        >
          ×
        </button>
      </header>

      {isAdd && (
        <>
          <button
            type="button"
            className="mr-panel-new"
            data-hit-region={hitRegion}
            onClick={() =>
              onRequestNewCard(
                isLeft ? "left" : "right",
                isLeft && trayFull ? replacementSlot : undefined,
              )
            }
          >
            <span className="mr-panel-new-label">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
              新建卡片
            </span>
            <span className="mr-panel-new-hint">
              打开卡片库新建，新建后自动放入{isLeft ? "左侧托架" : "右侧卡栈"}
            </span>
          </button>

          <label className="mr-panel-search" data-hit-region={hitRegion}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" />
              <path d="m16 16 4.5 4.5" />
            </svg>
            <input
              type="text"
              value={query}
              placeholder="搜索卡片或标题..."
              autoComplete="off"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>

          <div className="mr-panel-section-title">
            {isLeft ? "从右侧卡栈移入" : "从左侧托架移入"}
          </div>
          <div className="mr-panel-list">
            {candidates.length === 0 ? (
              <div className="mr-panel-empty">没有可加入的卡片</div>
            ) : (
              candidates.map((card) => (
                <div key={card.id} className="mr-panel-row" data-card-id={card.id}>
                  <span className="mr-panel-icon" aria-hidden="true">
                    <CardGlyph card={card} />
                  </span>
                  <span className="mr-panel-meta">
                    <span className="mr-panel-row-title inline-flex items-center gap-1.5">
                      <span>{card.title}</span>
                      {isBusSupportedCard(card, busTypeIds) && <BusBadge size="sm" />}
                    </span>
                    <span className="mr-panel-row-sub">
                      {typeLabel(card)} · {isLeft ? "右侧卡栈" : "左侧托架"}
                    </span>
                  </span>
                  <div className="mr-panel-row-actions">
                    <button
                      type="button"
                      className="mr-panel-btn mr-panel-btn--gold"
                      data-hit-region={hitRegion}
                      onClick={() =>
                        isLeft
                          ? onAddToLeft(card.id, trayFull ? replacementSlot : undefined)
                          : onAddToRight(card.id)
                      }
                    >
                      {isLeft ? "＋ 加入左侧" : "＋ 加入右侧"}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {isLeft && trayFull && (
            <div className="mr-panel-slots">
              <span>替换槽位：</span>
              {SLOT_NAMES.map((name, index) => (
                <button
                  key={name}
                  type="button"
                  className={`mr-panel-slot${replacementSlot === index ? " is-selected" : ""}`}
                  data-hit-region={hitRegion}
                  aria-pressed={replacementSlot === index}
                  onClick={() => onReplacementSlotChange(index)}
                >
                  {index === 2 ? "下（默认）" : name}
                </button>
              ))}
            </div>
          )}

          <div className="mr-panel-hidden">
            <div className="mr-panel-section-title">
              {`已隐藏卡片（可随时恢复到${isLeft ? "左侧" : "右侧"}）`}
            </div>
            {filteredHidden.length === 0 ? (
              <div className="mr-panel-empty">暂无隐藏卡片</div>
            ) : (
              <div className="mr-panel-list">
                {filteredHidden.map((card) => (
                  <div key={card.id} className="mr-panel-row" data-card-id={card.id}>
                    <span className="mr-panel-icon" aria-hidden="true">
                      <CardGlyph card={card} />
                    </span>
                    <span className="mr-panel-meta">
                      <span className="mr-panel-row-title inline-flex items-center gap-1.5">
                        <span>{card.title}</span>
                        {isBusSupportedCard(card, busTypeIds) && <BusBadge size="sm" />}
                      </span>
                      <span className="mr-panel-row-sub">{typeLabel(card)} · 已隐藏</span>
                    </span>
                    <div className="mr-panel-row-actions">
                      <button
                        type="button"
                        className="mr-panel-btn mr-panel-btn--gold"
                        data-hit-region={hitRegion}
                        onClick={() =>
                          isLeft
                            ? onRestoreHiddenToLeft(
                                card.id,
                                trayFull ? replacementSlot : undefined,
                              )
                            : onRestoreHiddenToRight(card.id)
                        }
                      >
                        {isLeft ? "恢复到左侧" : "恢复到右侧"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="mr-panel-foot">
            选择后立即生效 · 点外部 / Esc 关闭；卡片库的“已隐藏卡片”区也可恢复
          </div>
        </>
      )}

      {!isAdd && (
        <>
          {kind === "remove-right" && pendingLeftCardId && (
            <div className="mr-panel-slot-prompt">
              <span>左托架已满，选择要替换的槽位：</span>
              {SLOT_NAMES.map((name, index) => (
                <button
                  key={name}
                  type="button"
                  className="mr-panel-slot"
                  data-hit-region={hitRegion}
                  onClick={() => {
                    const cardId = pendingLeftCardId;
                    setPendingLeftCardId(null);
                    onRemoveToLeft(cardId, index);
                  }}
                >
                  {name}
                </button>
              ))}
              <button
                type="button"
                className="mr-panel-btn mr-panel-btn--ghost"
                data-hit-region={hitRegion}
                onClick={() => setPendingLeftCardId(null)}
              >
                取消
              </button>
            </div>
          )}
          <div className="mr-panel-list">
            {removeCards.length === 0 ? (
              <div className="mr-panel-empty">
                {isLeft ? "左侧托架暂无卡片" : "右侧卡栈暂无卡片"}
              </div>
            ) : (
              removeCards.map((card, index) => (
                <div key={card.id} className="mr-panel-row" data-card-id={card.id}>
                  <span className="mr-panel-icon" aria-hidden="true">
                    <CardGlyph card={card} />
                  </span>
                  <span className="mr-panel-meta">
                    <span className="mr-panel-row-title inline-flex items-center gap-1.5">
                      <span>{card.title}</span>
                      {isBusSupportedCard(card, busTypeIds) && <BusBadge size="sm" />}
                    </span>
                    <span className="mr-panel-row-sub">
                      {typeLabel(card)} ·{" "}
                      {isLeft ? `左槽：${SLOT_NAMES[index] ?? index + 1}` : "右侧卡栈"}
                    </span>
                  </span>
                  {renderActionButtons(card)}
                </div>
              ))
            )}
          </div>
        </>
      )}
    </section>
  );
}
