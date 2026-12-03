// 桌面卡片层级栈上下文：点击重叠卡片任意区域时将该卡置顶，保持在悬浮球与弹窗之下
import { createContext, useContext } from "react";

interface CardLayerContextValue {
  /** 获取指定卡片当前 z-index；未提供时回退默认层级 */
  getCardZIndex: (cardId: string) => number | undefined;
  /** 将指定卡片提升至所有桌面卡片最上层 */
  bringToFront: (cardId: string) => void;
}

const DEFAULT_CONTEXT: CardLayerContextValue = {
  getCardZIndex: () => undefined,
  bringToFront: () => {},
};

const CardLayerContext = createContext<CardLayerContextValue>(DEFAULT_CONTEXT);

export const CardLayerProvider = CardLayerContext.Provider;

/**
 * 读取当前卡片对应的层级与置顶回调
 */
export function useCardLayer(cardId: string) {
  const ctx = useContext(CardLayerContext);
  return {
    zIndex: ctx.getCardZIndex(cardId),
    bringToFront: () => ctx.bringToFront(cardId),
  };
}
