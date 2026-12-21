// 桌面悬浮卡片通用外壳：毛玻璃样式、节距栅格拖拽/缩放吸附（32px 节距 / 16px 间距）、悬停显隐操作栏、更多菜单
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { useCardLayer } from "../shared/cardLayer";
import { resolveCardBusTypeId } from "../shared/cardBus";
import { busDescribeCard } from "../shared/ipc";
import { useCardPreview } from "../shared/cardPreview";
import { CardApiModal } from "./CardApiModal";
import { useDesktopOutsideDismiss } from "../shared/useDesktopOutsideDismiss";
import {
  computeGridFrame,
  GAP,
  isCardShownInDrawer,
  MIN_COMPACT_SIZE,
  MIN_STANDARD_CARD_HEIGHT,
  MIN_STANDARD_CARD_WIDTH,
  PAGE_BAR_RESERVE_PX,
  PITCH,
  pxToSpan,
  snapPxToGridCoord,
  snapSize,
  spanToPx,
} from "../shared/layoutTokens";
import { resolveRightPaneMinCol } from "../shared/gridReflow";
import { MAX_DESKTOP_PAGES } from "../shared/pagination";
import { createRafThrottle } from "../shared/rafScheduler";
import {
  recommendedSizeForCardVariant,
  supportsCompactCardVariant,
} from "../shared/themeEngine";
import { useThemeAppearance } from "../shared/useThemeFontScale";
import type {
  CardAppearanceVariant,
  CardDragMode,
  CardHitShape,
  CardInstance,
  CardShellMode,
  DesktopRect,
} from "../shared/types";

interface Props {
  card: CardInstance;
  layoutLocked: boolean;
  variant?: "desktop" | "drawer";
  drawerAxis?: "vertical" | "horizontal";
  /** 单卡级壳体模式覆写（桌面态生效，抽屉内自动回退 standard） */
  shell?: CardShellMode;
  /** 单卡级命中轮廓（rect / circle / ellipse / custom） */
  hitShape?: CardHitShape;
  /** 单卡级拖拽触发方式（header / body / handle） */
  dragMode?: CardDragMode;
  /** 是否允许右下角拖拽缩放（默认 true） */
  resizable?: boolean;
  onMoveInDrawer?: (direction: -1 | 1) => void;
  onUpdateCard: (next: CardInstance) => void;
  onUpdateLayout: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard: (cardId: string) => void;
  onOpenAddEntry?: () => void;
  extraHeaderActions?: ReactNode;
  /** 注入卡片「⋯」下拉菜单的卡片专属操作项（接收 closeMenu 回调） */
  extraMenuActions?: (closeMenu: () => void) => ReactNode;
  background?: ReactNode;
  children: ReactNode;
}

const MIN_CARD_WIDTH = MIN_STANDARD_CARD_WIDTH;
const MIN_CARD_HEIGHT = MIN_STANDARD_CARD_HEIGHT;
/** 拖拽卡片靠近左右边缘触发跨页引导与停留自动翻页的像素热区 */
const DRAG_EDGE_ZONE_PX = 28;
/** 光标在边缘停留后自动翻页的延迟（ms） */
const DRAG_EDGE_HOLD_MS = 450;

/**
 * 桌面悬浮卡片容器外壳：日常隐藏编辑按钮，悬停标题栏淡入 + 与 ⋯ 控制按钮
 */
export function CardShell({
  card,
  layoutLocked,
  variant = "desktop",
  drawerAxis = "vertical",
  shell = "standard",
  hitShape = "rect",
  dragMode = "header",
  resizable = true,
  onMoveInDrawer,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
  onOpenAddEntry,
  extraHeaderActions,
  extraMenuActions,
  background,
  children,
}: Props) {
  const themeAppearance = useThemeAppearance();
  const {
    embedded: isEmbedded,
    interactive: isInteractivePreview = false,
    isReadOnlyPreview,
    canInteract,
    canFreePosition,
  } = useCardPreview();
  const isDrawer = variant === "drawer";
  const isCollapsed = Boolean(card.collapsed);
  const shownInDrawer = isCardShownInDrawer(card);
  const canSwitchVariant =
    !isDrawer && supportsCompactCardVariant(card, themeAppearance);
  const effectiveShell: CardShellMode = isEmbedded || isDrawer ? "standard" : shell;
  const effectiveHitShape: CardHitShape = isDrawer ? "rect" : hitShape;
  const effectiveDragMode: CardDragMode = isDrawer ? "header" : dragMode;
  const isShaped = effectiveShell === "shaped";
  const [shapedHover, setShapedHover] = useState(false);
  const {
    zIndex: desktopZIndex,
    bringToFront,
    paneLeftPx,
    safeInsets,
    draggingCardId,
    isDragInvalid,
    isFixed,
    pageCount,
    maxPages,
    currentPage,
    onMoveCardToPage,
    onDragEdgeHint,
    onDragEdgeFlip,
    resolveResizeBounds,
  } = useCardLayer(card.id);
  const inPagedSlot = !isDrawer && !isFixed && onMoveCardToPage !== undefined;
  const [menuOpen, setMenuOpen] = useState(false);
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [hasBusApi, setHasBusApi] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState(card.title);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const interactionCleanupRef = useRef<(() => void) | null>(null);
  const onUpdateLayoutRef = useRef(onUpdateLayout);
  onUpdateLayoutRef.current = onUpdateLayout;
  const onDragEdgeHintRef = useRef(onDragEdgeHint);
  onDragEdgeHintRef.current = onDragEdgeHint;
  const onDragEdgeFlipRef = useRef(onDragEdgeFlip);
  onDragEdgeFlipRef.current = onDragEdgeFlip;
  const resolveResizeBoundsRef = useRef(resolveResizeBounds);
  resolveResizeBoundsRef.current = resolveResizeBounds;

  useEffect(
    () => () => {
      interactionCleanupRef.current?.();
      interactionCleanupRef.current = null;
    },
    [],
  );

  useEffect(() => {
    setTitleDraft(card.title);
  }, [card.title]);

  const closeCardMenu = useCallback(() => {
    setMenuOpen(false);
    setConfirmDelete(false);
  }, []);

  useDesktopOutsideDismiss({
    active: !isDrawer && menuOpen,
    containerRef: menuRef,
    onDismiss: closeCardMenu,
  });

  useEffect(() => {
    // 统一使用 isReadOnlyPreview 门禁：仅跳过不可交互的只读缩略层，确保所有主题的可交互卡片行为一致
    if (!menuOpen || isReadOnlyPreview) {
      return;
    }
    let active = true;
    const typeId = resolveCardBusTypeId(card);
    try {
      void busDescribeCard(typeId)
        .then((detail) => {
          if (active) {
            setHasBusApi(Boolean(detail && !detail.disabledByPolicy && detail.apis.length > 0));
          }
        })
        .catch(() => {
          if (active) {
            setHasBusApi(false);
          }
        });
    } catch {
      setHasBusApi(false);
    }
    return () => {
      active = false;
    };
  }, [menuOpen, isReadOnlyPreview, card]);

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (layoutLocked || isDrawer) {
      return;
    }
    if ((e.target as HTMLElement).closest("button, input, textarea, select")) {
      return;
    }
    e.preventDefault();
    interactionCleanupRef.current?.();

    const vpW = Math.max(window.innerWidth, 320);
    const vpH = Math.max(window.innerHeight, 240);
    const startX = e.clientX;
    const startY = e.clientY;
    const baseX = Math.round(card.desktopLayout.xPct * vpW);
    const baseY = card.desktopLayout.canvasY ?? Math.round(card.desktopLayout.yPct * vpH);
    let activePage = currentPage;
    let edgeHint: "prev" | "next" | null = null;
    let edgeTimer: number | null = null;
    // 停留自动翻页后锁定边缘，避免松手瞬间再次触发跨页导致一次操作连翻两页
    let flippedByHold = false;
    let latestLayout = card.desktopLayout;

    const clearEdgeTimer = () => {
      if (edgeTimer !== null) {
        window.clearTimeout(edgeTimer);
        edgeTimer = null;
      }
    };

    const updateEdgeHint = (next: "prev" | "next" | null) => {
      if (edgeHint === next) return;
      edgeHint = next;
      onDragEdgeHintRef.current?.(next);
      clearEdgeTimer();
      if (next && onDragEdgeFlipRef.current) {
        const direction: -1 | 1 = next === "prev" ? -1 : 1;
        edgeTimer = window.setTimeout(() => {
          edgeTimer = null;
          if (onDragEdgeFlipRef.current?.(direction)) {
            activePage = Math.max(0, Math.min(maxPages - 1, activePage + direction));
            flippedByHold = true;
            edgeHint = null;
            onDragEdgeHintRef.current?.(null);
            // 翻入新页后将卡片坐标钳回页内合法栅格区间，避免松手时因仍处于边缘越界坐标触发二次跨页
            const frame = computeGridFrame({ width: vpW, height: vpH }, safeInsets);
            const minCol = !isFixed && paneLeftPx > 0 ? resolveRightPaneMinCol(frame, paneLeftPx) : 0;
            const safeMinX = frame.originX + minCol * PITCH;
            const safeMaxX = Math.max(safeMinX, frame.originX + frame.contentWidth - latestLayout.width);
            const landedX = direction > 0 ? safeMinX : safeMaxX;
            latestLayout = {
              ...latestLayout,
              page: activePage,
              xPct: Number((landedX / vpW).toFixed(6)),
            };
            onUpdateLayoutRef.current(card.id, latestLayout, false);
          }
        }, DRAG_EDGE_HOLD_MS);
      }
    };

    const computeSnappedLayout = (clientX: number, clientY: number): DesktopRect => {
      const frame = computeGridFrame({ width: vpW, height: vpH }, safeInsets);
      const colSpan = card.desktopLayout.colSpan ?? pxToSpan(card.desktopLayout.width);
      const rowSpan = card.desktopLayout.rowSpan ?? pxToSpan(card.desktopLayout.height);
      const rawX = baseX + (clientX - startX);
      const rawY = baseY + (clientY - startY);
      const minCol = !isFixed && paneLeftPx > 0 ? resolveRightPaneMinCol(frame, paneLeftPx) : 0;
      const maxCol =
        card.desktopLayout.page !== undefined || paneLeftPx > 0
          ? Math.max(minCol, frame.cols - colSpan)
          : Math.max(minCol, Math.floor((vpW * MAX_DESKTOP_PAGES - frame.originX - card.desktopLayout.width) / PITCH));
      const maxRow = Math.max(0, frame.rows - rowSpan);
      const col = Math.max(minCol, snapPxToGridCoord(rawX, frame.originX, maxCol));
      const row = snapPxToGridCoord(rawY, frame.originY, maxRow);
      const clampedX = frame.originX + col * PITCH;
      const clampedY = frame.originY + row * PITCH;
      return {
        ...card.desktopLayout,
        ...(card.desktopLayout.page !== undefined ? { page: activePage } : {}),
        col,
        row,
        colSpan,
        rowSpan,
        xPct: Number((clampedX / vpW).toFixed(6)),
        yPct: Number((clampedY / vpH).toFixed(6)),
        canvasY: clampedY,
      };
    };

    let lastClientX = startX;
    let movedHorizontally = false;
    let pointerMoved = false;
    let lastCommittedLayout = card.desktopLayout;
    const layoutSame = (a: DesktopRect, b: DesktopRect) =>
      a.xPct === b.xPct &&
      a.yPct === b.yPct &&
      a.canvasY === b.canvasY &&
      a.page === b.page &&
      a.width === b.width &&
      a.height === b.height;
    const throttledCommit = createRafThrottle((nextLayout: DesktopRect) => {
      if (layoutSame(nextLayout, lastCommittedLayout)) return;
      lastCommittedLayout = nextLayout;
      onUpdateLayoutRef.current(card.id, nextLayout, false);
    });

    const onMouseMove = (mv: MouseEvent) => {
      pointerMoved = true;
      lastClientX = mv.clientX;
      if (Math.abs(mv.clientX - startX) > 12) {
        movedHorizontally = true;
      }
      latestLayout = computeSnappedLayout(mv.clientX, mv.clientY);
      throttledCommit.schedule(latestLayout);
      if (inPagedSlot) {
        const inPrevEdge = activePage > 0 && mv.clientX <= paneLeftPx + DRAG_EDGE_ZONE_PX;
        const inNextEdge = activePage + 1 < maxPages && mv.clientX >= vpW - DRAG_EDGE_ZONE_PX;
        if (!inPrevEdge && !inNextEdge) {
          flippedByHold = false;
          updateEdgeHint(null);
        } else if (!flippedByHold) {
          updateEdgeHint(inPrevEdge ? "prev" : "next");
        }
      }
    };

    const cleanupDrag = () => {
      clearEdgeTimer();
      throttledCommit.cancel();
      edgeHint = null;
      onDragEdgeHintRef.current?.(null);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("blur", onMouseUp);
      if (interactionCleanupRef.current === cleanupOnUnmount) {
        interactionCleanupRef.current = null;
      }
    };

    const cleanupOnUnmount = () => {
      // 停留边缘自动翻页会将卡片从旧页槽位迁入新页槽位触发旧实例卸载，
      // 此时用户尚未松手，保留 window 监听交由 mouseup/blur 正常收尾提交并自清理
      if (flippedByHold) {
        return;
      }
      cleanupDrag();
    };

    const onMouseUp = () => {
      const releaseEdge = edgeHint;
      cleanupDrag();
      // 仅点击标题栏未发生拖动时，不触发冗余避让或写盘
      if (!pointerMoved && !flippedByHold) {
        return;
      }
      // 仅对显式分页卡片，在真正拖动到边缘热区松手且未由停留自动翻页时触发跨页信号
      let finalLayout = latestLayout;
      if (inPagedSlot && flippedByHold && card.desktopLayout.page !== undefined) {
        const frame = computeGridFrame({ width: vpW, height: vpH }, safeInsets);
        const minCol = !isFixed && paneLeftPx > 0 ? resolveRightPaneMinCol(frame, paneLeftPx) : 0;
        const safeMinX = frame.originX + minCol * PITCH;
        const safeMaxX = Math.max(safeMinX, frame.originX + frame.contentWidth - latestLayout.width);
        const clampedScreenX = Math.max(
          safeMinX,
          Math.min(safeMaxX, latestLayout.xPct * vpW),
        );
        finalLayout = {
          ...latestLayout,
          page: activePage,
          xPct: Number((clampedScreenX / vpW).toFixed(6)),
        };
      } else if (
        inPagedSlot &&
        !flippedByHold &&
        movedHorizontally &&
        card.desktopLayout.page !== undefined &&
        releaseEdge === "prev" &&
        activePage > 0 &&
        lastClientX <= paneLeftPx + DRAG_EDGE_ZONE_PX
      ) {
        finalLayout = {
          ...latestLayout,
          xPct: Number(((paneLeftPx - 48) / vpW).toFixed(6)),
        };
      } else if (
        inPagedSlot &&
        !flippedByHold &&
        movedHorizontally &&
        releaseEdge === "next" &&
        activePage + 1 < maxPages &&
        lastClientX >= vpW - DRAG_EDGE_ZONE_PX
      ) {
        finalLayout = {
          ...latestLayout,
          xPct: Number(((vpW - latestLayout.width + 48) / vpW).toFixed(6)),
        };
      }
      onUpdateLayoutRef.current(card.id, finalLayout, true);
    };

    interactionCleanupRef.current = cleanupOnUnmount;
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("blur", onMouseUp);
  };

  const handleResizeMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (layoutLocked) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    interactionCleanupRef.current?.();

    const vpW = Math.max(window.innerWidth, 320);
    const vpH = Math.max(window.innerHeight, 240);
    const startX = e.clientX;
    const startY = e.clientY;
    const baseW = card.desktopLayout.width;
    const baseH = card.desktopLayout.height;
    const frame = computeGridFrame({ width: vpW, height: vpH }, safeInsets);
    const leftPx = Math.round(card.desktopLayout.xPct * vpW);
    const topPx = card.desktopLayout.canvasY ?? Math.round(card.desktopLayout.yPct * vpH);
    const minResizeW =
      baseW >= MIN_COMPACT_SIZE && baseW < MIN_CARD_WIDTH ? snapSize(baseW) : MIN_CARD_WIDTH;
    const minResizeH =
      baseH >= MIN_COMPACT_SIZE && baseH < MIN_CARD_HEIGHT ? snapSize(baseH) : MIN_CARD_HEIGHT;
    const maxW = Math.max(minResizeW, frame.originX + frame.contentWidth - leftPx);
    const maxH = Math.max(minResizeH, frame.originY + frame.contentHeight - topPx);
    let latestLayout = card.desktopLayout;
    let previewChanged = false;
    let lastValidSpan = {
      colSpan: card.desktopLayout.colSpan ?? pxToSpan(baseW, 1),
      rowSpan: card.desktopLayout.rowSpan ?? pxToSpan(baseH, 1),
    };

    const computeResizedLayout = (clientX: number, clientY: number): DesktopRect => {
      const minColSpan = pxToSpan(minResizeW, 1);
      const minRowSpan = pxToSpan(minResizeH, 1);
      // 向下取整确保缩放最大尺寸绝不突破安全区边界
      const maxColSpan = Math.max(minColSpan, Math.floor((maxW + GAP) / PITCH));
      const maxRowSpan = Math.max(minRowSpan, Math.floor((maxH + GAP) / PITCH));
      const desiredColSpan = Math.max(
        minColSpan,
        Math.min(maxColSpan, pxToSpan(baseW + (clientX - startX), minColSpan)),
      );
      const desiredRowSpan = Math.max(
        minRowSpan,
        Math.min(maxRowSpan, pxToSpan(baseH + (clientY - startY), minRowSpan)),
      );
      // 右下角缩放碰到同页邻居时执行硬阻挡：碰撞轴精准卡停，另一无障碍轴仍可自由延伸
      const bounded = resolveResizeBoundsRef.current
        ? resolveResizeBoundsRef.current(
            lastValidSpan,
            { colSpan: desiredColSpan, rowSpan: desiredRowSpan },
            {
              minSpan: { colSpan: minColSpan, rowSpan: minRowSpan },
              maxSpan: { colSpan: maxColSpan, rowSpan: maxRowSpan },
            },
          )
        : { colSpan: desiredColSpan, rowSpan: desiredRowSpan };
      lastValidSpan = bounded;
      return {
        ...card.desktopLayout,
        colSpan: bounded.colSpan,
        rowSpan: bounded.rowSpan,
        width: spanToPx(bounded.colSpan),
        height: spanToPx(bounded.rowSpan),
      };
    };

    let lastCommittedResize = card.desktopLayout;
    const throttledResize = createRafThrottle((nextLayout: DesktopRect) => {
      if (
        nextLayout.width === lastCommittedResize.width &&
        nextLayout.height === lastCommittedResize.height
      ) {
        return;
      }
      previewChanged = true;
      lastCommittedResize = nextLayout;
      onUpdateLayoutRef.current(card.id, nextLayout, false);
    });

    const onMouseMove = (mv: MouseEvent) => {
      latestLayout = computeResizedLayout(mv.clientX, mv.clientY);
      throttledResize.schedule(latestLayout);
    };

    const cleanupResize = () => {
      throttledResize.cancel();
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      if (interactionCleanupRef.current === cleanupResize) {
        interactionCleanupRef.current = null;
      }
    };

    const onMouseUp = () => {
      cleanupResize();
      // 未发生任何尺寸变化且从未推送过缩放预览时直接返回，避免误入拖拽碰撞避让分支
      if (!previewChanged && latestLayout.width === baseW && latestLayout.height === baseH) {
        return;
      }
      onUpdateLayoutRef.current(card.id, latestLayout, true);
    };

    interactionCleanupRef.current = cleanupResize;
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  const commitRename = () => {
    const trimmed = titleDraft.trim();
    if (trimmed && trimmed !== card.title) {
      onUpdateCard({
        ...card,
        title: trimmed,
      });
    } else {
      setTitleDraft(card.title);
    }
    setRenaming(false);
    setMenuOpen(false);
  };

  const vpW = Math.max(window.innerWidth, 320);
  const vpH = Math.max(window.innerHeight, 240);
  const resolvedTopPx =
    card.desktopLayout.canvasY !== undefined
      ? Math.max(
          8,
          Math.min(
            card.desktopLayout.canvasY,
            Math.max(8, vpH - PAGE_BAR_RESERVE_PX - Math.min(80, card.desktopLayout.height || 80)),
          ),
        )
      : undefined;

  const isCompactRectCapsule =
    isShaped && effectiveHitShape === "rect" && canSwitchVariant;
  const renderedWidthPx = isCompactRectCapsule
    ? Math.max(280, Math.min(420, card.desktopLayout.width || 396))
    : card.desktopLayout.width;
  const renderedHeightPx =
    isCollapsed
      ? 44
      : isCompactRectCapsule
        ? card.desktopLayout.height || 48
        : card.desktopLayout.height;

  const framelessShapedDesktop = !isEmbedded && !isDrawer && isShaped && !isCollapsed;
  const cardLeftPx = inPagedSlot
    ? Math.max(0, Math.round(card.desktopLayout.xPct * vpW - paneLeftPx))
    : Math.round(card.desktopLayout.xPct * vpW);
  const cardTopPx = resolvedTopPx ?? Math.round(card.desktopLayout.yPct * vpH);
  // 异形卡悬停工具条统一悬浮到卡片外侧（靠上边缘时自动翻转到下方），避免遮挡胶囊/圆钟内部交互按钮；
  // pb-1.5 / pt-1.5 与卡片本体 0px 贴合，防止鼠标上移进入工具条时穿过桌面空白导致穿透失焦。
  const shapedVerticalAnchor =
    cardTopPx < 48 ? "top-full pt-1.5" : "bottom-full pb-1.5";
  const shapedHorizontalAnchor =
    cardLeftPx < 56
      ? "left-0"
      : cardLeftPx + renderedWidthPx > vpW - 56
        ? "right-0"
        : "left-1/2 -translate-x-1/2";

  const shapedToolbarInteractive =
    !isShaped || shapedHover || menuOpen || renaming || isCollapsed;
  const isPeerReflowing =
    !isDrawer && draggingCardId !== null && draggingCardId !== card.id;
  // 异形卡悬停交互、卡片「⋯」菜单展开或当前卡片正在拖动/处于无效落点时，抬升层级避免被邻卡遮挡
  const elevatedOverlayZIndex =
    !isDrawer &&
    ((isShaped && (shapedHover || menuOpen || renaming)) ||
      menuOpen ||
      draggingCardId === card.id)
      ? Math.max(desktopZIndex ?? 20, 68)
      : desktopZIndex;

  const sectionStyle = isEmbedded
    ? {
        width: "100%",
        height: "100%",
        boxSizing: "border-box" as const,
        backgroundColor: "transparent",
        borderColor: "transparent",
        borderRadius: 0,
        color: "var(--td-text-primary)",
        boxShadow: "none",
      }
    : isDrawer
    ? {
        backgroundColor: "var(--td-card-bg)",
        borderColor: "var(--td-card-border)",
        borderRadius: "var(--td-card-radius)",
        color: "var(--td-text-primary)",
      }
    : {
        left: `${cardLeftPx}px`,
        top: `${cardTopPx}px`,
        width: `${renderedWidthPx}px`,
        height: `${renderedHeightPx}px`,
        zIndex: elevatedOverlayZIndex,
        boxSizing: "border-box" as const,
        backgroundColor: framelessShapedDesktop ? "transparent" : "var(--td-card-bg)",
        borderColor: framelessShapedDesktop ? "transparent" : "var(--td-card-border)",
        borderRadius: "var(--td-card-radius)",
        color: "var(--td-text-primary)",
        boxShadow: framelessShapedDesktop ? "none" : "var(--td-card-shadow)",
      };

  const sectionClassName = isEmbedded
    ? `relative flex flex-col w-full h-full overflow-hidden ${background ? "isolate" : ""}`
    : isDrawer
    ? `group/card relative flex flex-col border shadow-sm transition-shadow ${
        drawerAxis === "horizontal"
          ? "w-[360px] shrink-0 h-full min-h-0"
          : isCollapsed
            ? "w-full shrink-0"
            : "w-full shrink-0 min-h-[168px] max-h-[400px]"
      }`
    : `group/card ${inPagedSlot ? "absolute" : "fixed"} z-20 flex flex-col ${
        framelessShapedDesktop
          ? isPeerReflowing
            ? "transition-[left,top] duration-200 ease-out motion-reduce:transition-none"
            : ""
          : isPeerReflowing
            ? "border transition-[left,top,box-shadow] duration-200 ease-out motion-reduce:transition-none"
            : "border transition-shadow"
      }${isDragInvalid ? " ring-2 ring-[var(--td-danger)]" : ""}`;

  const shapedHitAttr =
    isShaped && effectiveHitShape !== "rect" ? "shaped-card" : "card";

  const headerInner = (
    <>
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        {renaming ? (
          <input
            type="text"
            value={titleDraft}
            autoFocus
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                commitRename();
              } else if (e.key === "Escape") {
                setTitleDraft(card.title);
                setRenaming(false);
              }
            }}
            className="w-full rounded-md px-1.5 py-0.5 text-xs font-semibold td-input-surface text-slate-900 border td-border-soft outline-none"
          />
        ) : (
          <h2
            data-td-chrome="title"
            className="text-xs font-semibold truncate tracking-tight text-[var(--td-text-primary)]"
          >
            {card.title}
          </h2>
        )}
      </div>

      {canInteract && (
      <div
        data-testid="card-header-actions"
        data-td-chrome="action"
        className={`flex items-center gap-1 transition-opacity shrink-0 ${
          menuOpen || isCollapsed || framelessShapedDesktop || isInteractivePreview
            ? "opacity-100"
            : isDrawer
              ? "opacity-80 group-hover/card:opacity-100 focus-within:opacity-100"
              : "opacity-0 group-hover/card:opacity-100 focus-within:opacity-100"
        }`}
      >
        <button
          type="button"
          data-testid={`card-collapse-toggle-${card.id}`}
          title={isCollapsed ? "展开卡片" : "折叠卡片"}
          aria-label={isCollapsed ? "展开卡片" : "折叠卡片"}
          onClick={(e) => {
            e.stopPropagation();
            onUpdateCard({
              ...card,
              collapsed: !isCollapsed,
            });
          }}
          className="w-6 h-6 rounded-lg flex items-center justify-center td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
        >
          <svg
            viewBox="0 0 24 24"
            className={`w-3.5 h-3.5 transition-transform ${
              isCollapsed ? "-rotate-90" : "rotate-0"
            }`}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
        {isDrawer && onMoveInDrawer && (
          <>
            <button
              type="button"
              title="抽屉中上移"
              onClick={(e) => {
                e.stopPropagation();
                onMoveInDrawer(-1);
              }}
              className="w-6 h-6 rounded-lg flex items-center justify-center text-[0.6875rem] td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
            >
              {drawerAxis === "horizontal" ? "←" : "↑"}
            </button>
            <button
              type="button"
              title="抽屉中下移"
              onClick={(e) => {
                e.stopPropagation();
                onMoveInDrawer(1);
              }}
              className="w-6 h-6 rounded-lg flex items-center justify-center text-[0.6875rem] td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
            >
              {drawerAxis === "horizontal" ? "→" : "↓"}
            </button>
          </>
        )}

        {extraHeaderActions}

        {onOpenAddEntry && (
          <button
            type="button"
            title="添加条目"
            onClick={(e) => {
              e.stopPropagation();
              onOpenAddEntry();
            }}
            className="w-6 h-6 rounded-lg flex items-center justify-center text-xs font-bold td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)]"
          >
            +
          </button>
        )}

        <div ref={menuRef} className="relative">
          <button
            type="button"
            title="卡片选项"
            onClick={(e) => {
              e.stopPropagation();
              setConfirmDelete(false);
              setMenuOpen((prev) => !prev);
            }}
            className="w-6 h-6 rounded-lg flex items-center justify-center text-xs td-surface-hover hover:td-surface-hover text-[var(--td-text-primary)] cursor-pointer"
          >
            <MoreHorizontal size={14} strokeWidth={2.1} aria-hidden="true" />
          </button>

          {menuOpen && (
            <div
              data-hit-region="modal"
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-7 z-50 w-44 rounded-xl border td-border-soft td-modal-surface shadow-xl p-1.5 text-xs space-y-1 text-[var(--td-text-primary)]"
            >
              <button
                type="button"
                onClick={() => {
                  setRenaming(true);
                  setMenuOpen(false);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:td-surface-hover"
              >
                重命名
              </button>

              <button
                type="button"
                onClick={() => {
                  onUpdateCard({
                    ...card,
                    collapsed: !isCollapsed,
                  });
                  setMenuOpen(false);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:td-surface-hover"
              >
                {isCollapsed ? "展开卡片内容" : "折叠卡片"}
              </button>

              <button
                type="button"
                title={
                  shownInDrawer
                    ? "从边缘抽屉中隐藏此卡片"
                    : "将此卡片显示在边缘抽屉中"
                }
                onClick={() => {
                  const nextShown = !shownInDrawer;
                  onUpdateCard({
                    ...card,
                    hiddenInDrawer: !nextShown,
                    pinnedInDrawer: nextShown,
                  });
                  setMenuOpen(false);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:td-surface-hover"
              >
                {shownInDrawer ? "取消在抽屉显示" : "在抽屉中显示"}
              </button>

              {extraMenuActions?.(closeCardMenu)}

              {hasBusApi && (
                <button
                  type="button"
                  data-testid={`card-open-api-${card.id}`}
                  onClick={() => {
                    setMenuOpen(false);
                    setApiModalOpen(true);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg hover:td-surface-hover"
                >
                  API 接口说明
                </button>
              )}

              {onMoveCardToPage && (
                <div className="px-2 py-1.5 rounded-lg border td-border-subtle space-y-1">
                  <div className="text-[0.625rem] text-[var(--td-text-muted)]">
                    移动到页面
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {Array.from({ length: pageCount }, (_, pIdx) => {
                      const isCurrent = pIdx === currentPage;
                      return (
                        <button
                          key={pIdx}
                          type="button"
                          disabled={isCurrent}
                          data-testid={`card-move-page-${pIdx}`}
                          onClick={() => {
                            setMenuOpen(false);
                            onMoveCardToPage(pIdx);
                          }}
                          className={`px-2 py-0.5 rounded-md text-[0.6875rem] font-medium transition-colors ${
                            isCurrent
                              ? "bg-[var(--td-accent)] text-white cursor-default"
                              : "td-surface-hover text-[var(--td-text-primary)] hover:brightness-95"
                          }`}
                        >
                          {pIdx + 1}
                        </button>
                      );
                    })}
                    {pageCount < maxPages && (
                      <button
                        type="button"
                        data-testid="card-move-page-new"
                        title="新建空白页并将卡片移入"
                        onClick={() => {
                          setMenuOpen(false);
                          onMoveCardToPage(pageCount);
                        }}
                        className="px-2 py-0.5 rounded-md text-[0.6875rem] font-medium td-surface-hover text-[var(--td-accent)] hover:brightness-95"
                      >
                        + 新页
                      </button>
                    )}
                  </div>
                </div>
              )}

              {canSwitchVariant && (
                <div className="px-2 py-1.5 rounded-lg border td-border-subtle space-y-1">
                  <div className="text-[0.625rem] text-[var(--td-text-muted)]">
                    桌面外观形态
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        ["auto", "随主题"],
                        ["compact", "贴纸"],
                        ["standard", "完整"],
                      ] as Array<[CardAppearanceVariant, string]>
                    ).map(([mode, label]) => {
                      const activeMode: CardAppearanceVariant =
                        card.appearanceVariant ?? "auto";
                      const isActive = activeMode === mode;
                      const resolvedTarget: "standard" | "compact" =
                        mode === "auto"
                          ? themeAppearance.cardPresets?.[
                              card.pluginTypeId ?? card.kind
                            ]?.variant === "compact"
                            ? "compact"
                            : "standard"
                          : mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          data-testid={`card-appearance-${mode}-${card.id}`}
                          onClick={() => {
                            setMenuOpen(false);
                            const presetSize =
                              mode === "auto"
                                ? themeAppearance.cardPresets?.[
                                    card.pluginTypeId ?? card.kind
                                  ]?.defaultSize
                                : undefined;
                            const nextSize =
                              presetSize ??
                              recommendedSizeForCardVariant(
                                card,
                                resolvedTarget,
                                themeAppearance,
                              );
                            onUpdateCard({
                              ...card,
                              appearanceVariant: mode,
                              desktopLayout: nextSize
                                ? {
                                    ...card.desktopLayout,
                                    ...nextSize,
                                    colSpan: pxToSpan(nextSize.width),
                                    rowSpan: pxToSpan(nextSize.height),
                                  }
                                : card.desktopLayout,
                            });
                          }}
                          className={`px-1.5 py-1 rounded-md text-[0.625rem] font-medium transition-colors ${
                            isActive
                              ? "bg-[var(--td-accent)] text-[var(--td-on-accent)]"
                              : "td-surface-hover text-[var(--td-text-primary)]"
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  onUpdateCard({
                    ...card,
                    hidden: true,
                  });
                  setMenuOpen(false);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:td-surface-hover"
              >
                隐藏卡片
              </button>

              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg text-rose-600 hover:bg-rose-500/15"
                >
                  删除卡片
                </button>
              ) : (
                <div className="flex items-center gap-1 px-1 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      onDeleteCard(card.id);
                    }}
                    className="flex-1 px-2 py-1 rounded-md bg-rose-600 text-white text-[0.625rem] font-semibold"
                  >
                    确认删除
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="px-2 py-1 rounded-md td-surface-hover text-[0.625rem]"
                  >
                    取消
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      )}
    </>
  );

  return (
    <section
      data-hit-region={shapedHitAttr}
      data-card-id={card.id}
      data-td-card={card.pluginTypeId ?? card.kind}
      data-td-card-shell={effectiveShell}
      data-td-hit-shape={effectiveHitShape}
      data-td-locked={layoutLocked ? "true" : "false"}
      data-collapsed={isCollapsed ? "true" : "false"}
      data-drag-invalid={isDragInvalid ? "true" : undefined}
      data-td-preview={isEmbedded ? "true" : undefined}
      onMouseEnter={isShaped ? () => setShapedHover(true) : undefined}
      onMouseLeave={isShaped ? () => setShapedHover(false) : undefined}
      onMouseDownCapture={!isDrawer && !isEmbedded ? bringToFront : undefined}
      style={sectionStyle}
      className={background ? `${sectionClassName} isolate` : sectionClassName}
    >
      {background}
      {framelessShapedDesktop ? (
        <header
          data-testid="shaped-hover-toolbar"
          data-hit-region={shapedToolbarInteractive ? "card" : undefined}
          onMouseDown={handleHeaderMouseDown}
          className={`absolute z-30 w-max max-w-[min(320px,92vw)] transition-opacity ${shapedVerticalAnchor} ${shapedHorizontalAnchor} ${
            shapedToolbarInteractive
              ? "opacity-100 pointer-events-auto"
              : "opacity-0 pointer-events-none"
          } ${layoutLocked ? "cursor-default" : "cursor-grab active:cursor-grabbing"}`}
        >
          <div className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-full border td-border-soft td-modal-surface shadow-lg">
            {headerInner}
          </div>
        </header>
      ) : (
        <header
          data-testid={isShaped ? "shaped-hover-toolbar" : undefined}
          data-hit-region={isShaped && shapedToolbarInteractive ? "card" : undefined}
          onMouseDown={isEmbedded ? undefined : handleHeaderMouseDown}
          className={`flex items-center justify-between gap-2 shrink-0 ${
            isEmbedded ? "px-2.5 pt-2 pb-1" : "px-3.5"
          } ${
            isCollapsed ? "py-2.5" : isEmbedded ? "" : "pt-3 pb-2"
          } ${
            layoutLocked || isDrawer || isEmbedded
              ? "cursor-default"
              : "cursor-grab active:cursor-grabbing"
          }`}
        >
          {headerInner}
        </header>
      )}

      {!isCollapsed && (
        <div
          onMouseDown={
            !isEmbedded && effectiveDragMode === "body" ? handleHeaderMouseDown : undefined
          }
          className={`${isEmbedded ? "mr-preview-card-body " : ""}flex-1 min-h-0 ${
            isShaped ? "p-0 overflow-visible" : "px-3 pb-3 overflow-y-auto"
          }`}
        >
          {children}
        </div>
      )}

      {!isCollapsed && !layoutLocked && !isDrawer && canFreePosition && resizable && (
        <div
          role="separator"
          title="拖拽调整卡片尺寸"
          aria-label="调整卡片尺寸"
          onMouseDown={handleResizeMouseDown}
          className="absolute right-1 bottom-1 z-10 w-5 h-5 flex items-center justify-center text-[0.6875rem] text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)] opacity-0 group-hover/card:opacity-100 cursor-nwse-resize select-none"
        >
          ↘
        </div>
      )}

      {apiModalOpen && (
        <CardApiModal card={card} onClose={() => setApiModalOpen(false)} />
      )}
    </section>
  );
}
