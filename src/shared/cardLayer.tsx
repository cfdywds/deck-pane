// 桌面卡片层级栈与分页上下文：置顶层级、右栏分页坐标基准与跨页移动回调
import { createContext, useContext } from "react";

export interface CardLayerContextValue {
  /** 获取指定卡片当前 z-index；未提供时回退默认层级 */
  getCardZIndex: (cardId: string) => number | undefined;
  /** 将指定卡片提升至所有桌面卡片最上层 */
  bringToFront: (cardId: string) => void;
  /** 右栏分页视口左边界（px），供绝对定位卡片换算页内偏移 */
  paneLeftPx?: number;
  /** 当前总页数（桌面分页态提供） */
  pageCount?: number;
  /** 允许的最大页数上限 */
  maxPages?: number;
  /** 当前所在页码（0-based） */
  currentPage?: number;
  /** 判断卡片是否属于左侧固定区（固定卡不显示「移动到页面」菜单） */
  isFixedCard?: (cardId: string) => boolean;
  /** 将卡片移动到指定页（可超过当前 pageCount - 1 以自动新建页，至多 maxPages - 1） */
  onMoveCardToPage?: (cardId: string, targetPage: number) => void;
  /** 拖拽卡片靠近左右边缘时的视觉提示回调 */
  onDragEdgeHint?: (edge: "prev" | "next" | null) => void;
  /** 拖拽卡片靠近边缘停留达到阈值后触发的自动翻页回调，返回是否成功切页 */
  onDragEdgeFlip?: (direction: -1 | 1) => boolean;
}

const DEFAULT_CONTEXT: CardLayerContextValue = {
  getCardZIndex: () => undefined,
  bringToFront: () => {},
};

const CardLayerContext = createContext<CardLayerContextValue>(DEFAULT_CONTEXT);

export const CardLayerProvider = CardLayerContext.Provider;

/**
 * 读取当前卡片对应的层级、置顶及桌面分页能力
 */
export function useCardLayer(cardId: string) {
  const ctx = useContext(CardLayerContext);
  const isFixed = ctx.isFixedCard ? ctx.isFixedCard(cardId) : false;
  return {
    zIndex: ctx.getCardZIndex(cardId),
    bringToFront: () => ctx.bringToFront(cardId),
    paneLeftPx: ctx.paneLeftPx ?? 0,
    isFixed,
    pageCount: ctx.pageCount ?? 1,
    maxPages: ctx.maxPages ?? 4,
    currentPage: ctx.currentPage ?? 0,
    onMoveCardToPage:
      !isFixed && ctx.onMoveCardToPage
        ? (targetPage: number) => ctx.onMoveCardToPage!(cardId, targetPage)
        : undefined,
    onDragEdgeHint: !isFixed ? ctx.onDragEdgeHint : undefined,
    onDragEdgeFlip: !isFixed ? ctx.onDragEdgeFlip : undefined,
  };
}
