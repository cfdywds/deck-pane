// 插件悬浮球渲染器：把插件提供的 HTML 模板挂进宿主，并按 data-orb 绑定把行为接上去。
//
// 设计约束（见 docs/superpowers/specs/2026-12-11-orb-plugin-skin-design.md）：
// - 插件只提供 HTML + CSS，不执行 JS；宿主负责拖拽、展开、切页、动作分发
// - 命中区域跟随插件自己的 DOM：只给绑定节点打 data-hit-region，装饰节点不参与
// - 不做质量校验：节点缺失等于该功能不存在

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRafThrottle } from "../../shared/rafScheduler";
import { useDesktopOutsideDismiss } from "../../shared/useDesktopOutsideDismiss";
import {
  BUILTIN_ORB_SKIN_ID,
  formatPadded,
  isOrbActionId,
  isOrbBinding,
  isOrbValueName,
  resolvePageAttr,
  skinRootClass,
  type OrbActionId,
  type OrbSkinAssets,
  type OrbSkinData,
} from "../../shared/orbSkin";

interface Props {
  skin: OrbSkinAssets;
  xPct: number;
  yPct: number;
  data: OrbSkinData;
  onMove?: (xPct: number, yPct: number) => void;
  onMoveEnd: (xPct: number, yPct: number) => void;
  onDragStateChange?: (dragging: boolean) => void;
  onPageChange: (page: number) => void;
  onAddPage: () => void;
  onRemovePage: () => void;
  onAction: (action: OrbActionId) => void;
  onPageRename?: (page: number, name: string) => void;
  /** 布局变化后请求宿主重算命中矩形（CSS 改尺寸不会触发 MutationObserver） */
  onRequestHitRects?: () => void;
}

/** 拖拽阈值：小于该距离视为点击，不写回位置 */
const DRAG_THRESHOLD_PX = 3;
/** 悬停关闭延迟，避免从球移到面板时闪烁 */
const CLOSE_DELAY_MS = 180;
/** 缩略图坐标系，与 shared/pageThumbs 的默认输出对齐 */
const THUMB_VIEW_WIDTH = 100;
const THUMB_VIEW_HEIGHT = 62;

const ICON_PATHS: Record<string, string> = {
  plus: "M12 5v14M5 12h14",
  theme: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 0v18",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  eye: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Zm10 2.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  gear: "M12 8.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Zm8 3.5-2-.6.6-2-1.9-1.1-1.4 1.5-2-.8L12 4h-2l-.7 2.3-2 .8-1.4-1.5L4 6.7l.6 2L2.6 9.3v2l2 .6-.6 2 1.9 1.1 1.4-1.5 2 .8L10 17h2l.7-2.3 2-.8 1.4 1.5 1.9-1.1-.6-2 2-.6v-2Z",
  collapse: "M7 10l5-5 5 5M7 14l5 5 5-5",
  clock: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
};

/** 移除可能截断 <style> 的闭合序列（HTML 已由 Rust 侧清洗，这里只兜底） */
function sanitizeStyleText(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

export function OrbPluginSkin({
  skin,
  xPct,
  yPct,
  data,
  onMoveEnd,
  onDragStateChange,
  onPageChange,
  onAddPage,
  onRemovePage,
  onAction,
  onPageRename,
  onRequestHitRects,
}: Props) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const pinnedOpenRef = useRef(false);
  pinnedOpenRef.current = pinnedOpen;
  const isDraggingRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const latestPosRef = useRef({ xPct, yPct });
  const dataRef = useRef(data);
  const handlersRef = useRef({ onMoveEnd, onDragStateChange, onPageChange, onAddPage, onRemovePage, onAction, onPageRename });
  const pendingCommitRef = useRef<{ fallbackRaf: number | null } | null>(null);

  if (!isDraggingRef.current) {
    latestPosRef.current = { xPct, yPct };
  }
  dataRef.current = data;
  handlersRef.current = { onMoveEnd, onDragStateChange, onPageChange, onAddPage, onRemovePage, onAction, onPageRename };

  const clearPendingDragTransform = useCallback(() => {
    const pending = pendingCommitRef.current;
    if (pending) {
      if (pending.fallbackRaf !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(pending.fallbackRaf);
      }
      pendingCommitRef.current = null;
    }
    const wrapper = wrapperRef.current;
    if (wrapper) {
      wrapper.style.transform = "";
      wrapper.style.willChange = "";
    }
  }, []);

  useLayoutEffect(() => {
    if (!isDraggingRef.current && pendingCommitRef.current) {
      clearPendingDragTransform();
    }
  }, [xPct, yPct, clearPendingDragTransform]);

  const rootClass = useMemo(() => skinRootClass(skin.id), [skin.id]);

  /** 结构搭建：注入 HTML，展开 repeat 模板 */
  const buildStructure = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    root.innerHTML = skin.html;

    // 插件 tokens 覆盖：写成行内 CSS 变量，供皮肤与自己定义的变量消费
    for (const [name, value] of Object.entries(skin.tokens ?? {})) {
      if (!name.startsWith("--")) continue;
      root.style.setProperty(name, value);
    }

    // 页卡重复模板：宿主按页克隆，追加到 stage
    const templates = Array.from(
      root.querySelectorAll<HTMLTemplateElement>('template[data-orb-repeat="pages"]'),
    );
    for (const template of templates) {
      const stage = template.closest('[data-orb="stage"]') ?? template.parentElement;
      if (!stage) continue;
      // 清理上一轮生成物
      stage.querySelectorAll("[data-orb-generated]").forEach((node) => node.remove());
      for (let page = 0; page < dataRef.current.pages.length; page += 1) {
        const fragment = template.content.cloneNode(true) as DocumentFragment;
        fragment.querySelectorAll<HTMLElement>("*").forEach((node) => {
          node.setAttribute("data-orb-generated", "true");
          // 页上下文写在每个节点上：页卡根节点也要带，值节点才能定位到自己那一页
          node.setAttribute("data-page", String(page));
        });
        stage.appendChild(fragment);
      }
    }
  }, [skin.html]);

  /** 打命中标记：只有绑定节点参与点击穿透判定 */
  const markHitRegions = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    root.querySelectorAll<HTMLElement>("[data-orb]").forEach((node) => {
      const binding = node.getAttribute("data-orb") ?? "";
      if (!isOrbBinding(binding)) return;
      node.setAttribute(
        "data-hit-region",
        binding === "panel" ? "modal" : binding === "page-card" ? "card" : "orb",
      );
    });
  }, []);

  /** 拖拽：拖动期间仅操作合成层 transform，松手后再以百分比写回，低于阈值不写 */
  const handleDragStart = useCallback((event: PointerEvent) => {
    const el = event.currentTarget as HTMLElement;
    if (event.button !== undefined && event.button !== 0) return;
    dragCleanupRef.current?.();
    clearPendingDragTransform();
    const startX = event.clientX;
    const startY = event.clientY;
    const base = { ...latestPosRef.current };
    const vpW = Math.max(window.innerWidth, 320);
    const vpH = Math.max(window.innerHeight, 240);
    const basePxX = Math.min(vpW - 24, Math.max(24, base.xPct * vpW));
    const basePxY = Math.min(vpH - 24, Math.max(24, base.yPct * vpH));
    const previousBodyCursor = document.body.style.cursor;
    let dragged = false;
    let finished = false;
    let latestTx = 0;
    let latestTy = 0;
    let latestPos = { ...base };
    el.setPointerCapture?.(event.pointerId);

    const applyTransform = (tx: number, ty: number) => {
      const wrapper = wrapperRef.current;
      if (wrapper) {
        wrapper.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
      }
    };

    const throttledTransform = createRafThrottle(applyTransform);

    const onMoveEvent = (move: PointerEvent) => {
      const dx = move.clientX - startX;
      const dy = move.clientY - startY;
      if (!dragged && Math.abs(dx) + Math.abs(dy) <= DRAG_THRESHOLD_PX) return;
      if (!dragged) {
        dragged = true;
        isDraggingRef.current = true;
        if (wrapperRef.current) {
          wrapperRef.current.style.willChange = "transform";
        }
        document.body.style.cursor = "grabbing";
        handlersRef.current.onDragStateChange?.(true);
        if (closeTimerRef.current !== null) {
          window.clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
        pinnedOpenRef.current = false;
        setPinnedOpen(false);
        setOpen(false);
      }
      const nextPxX = Math.min(vpW - 24, Math.max(24, basePxX + dx));
      const nextPxY = Math.min(vpH - 24, Math.max(24, basePxY + dy));
      latestTx = nextPxX - basePxX;
      latestTy = nextPxY - basePxY;
      latestPos = { xPct: nextPxX / vpW, yPct: nextPxY / vpH };
      latestPosRef.current = latestPos;
      throttledTransform.schedule(latestTx, latestTy);
    };

    const finishDrag = (commit: boolean, toggleIfClick: boolean) => {
      if (finished) return;
      finished = true;
      throttledTransform.cancel();
      window.removeEventListener("pointermove", onMoveEvent);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
      try {
        if (el.hasPointerCapture?.(event.pointerId)) {
          el.releasePointerCapture(event.pointerId);
        }
      } catch {
        // 忽略已失效 pointerId 的释放异常
      }
      if (dragCleanupRef.current === cleanupDrag) {
        dragCleanupRef.current = null;
      }

      if (dragged) {
        isDraggingRef.current = false;
        document.body.style.cursor = previousBodyCursor;
        if (!commit) {
          // 失焦/取消拖拽时视觉已回到原位置，同步复位内部位置缓存，避免下一次拖拽从取消点起跳
          latestPosRef.current = { ...base };
        }
        const posChanged =
          latestPos.xPct !== base.xPct || latestPos.yPct !== base.yPct;
        if (commit && posChanged) {
          applyTransform(latestTx, latestTy);
          const fallbackRaf =
            typeof window.requestAnimationFrame === "function"
              ? window.requestAnimationFrame(() => {
                  if (!isDraggingRef.current) {
                    clearPendingDragTransform();
                  }
                })
              : null;
          pendingCommitRef.current = { fallbackRaf };
          handlersRef.current.onMoveEnd(latestPos.xPct, latestPos.yPct);
        } else {
          clearPendingDragTransform();
          if (commit) {
            handlersRef.current.onMoveEnd(latestPos.xPct, latestPos.yPct);
          }
        }
        handlersRef.current.onDragStateChange?.(false);
      } else if (toggleIfClick) {
        const nextPinned = !pinnedOpenRef.current;
        pinnedOpenRef.current = nextPinned;
        setPinnedOpen(nextPinned);
        setOpen(nextPinned);
      }
    };

    const cleanupDrag = () => finishDrag(false, false);
    const onCancel = () => finishDrag(false, false);
    const onUp = () => finishDrag(true, true);

    dragCleanupRef.current = cleanupDrag;
    window.addEventListener("pointermove", onMoveEvent);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
  }, [clearPendingDragTransform]);

  /** 行为挂载：动作、翻页、页卡切页、拖拽 */
  const wireBehaviors = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;

    root.querySelectorAll<HTMLElement>("[data-orb]").forEach((node) => {
      const binding = node.getAttribute("data-orb") ?? "";
      if (!isOrbBinding(binding)) return;

      if (binding === "drag") {
        node.addEventListener("pointerdown", handleDragStart as EventListener);
      }

      if (binding === "collapse") {
        if (node.dataset.orbWired !== "1") {
          node.dataset.orbWired = "1";
          node.addEventListener("click", (event) => {
            event.stopPropagation();
            const rootEl = rootRef.current;
            if (!rootEl) return;
            const next = rootEl.getAttribute("data-orb-collapsed") !== "true";
            rootEl.setAttribute("data-orb-collapsed", next ? "true" : "false");
            pinnedOpenRef.current = false;
            setPinnedOpen(false);
            setOpen(false);
            onRequestHitRects?.();
          });
        }
      }

      if (binding === "actions") {
        node.querySelectorAll<HTMLElement>("[data-action]").forEach((button) => {
          const action = button.getAttribute("data-action") ?? "";
          if (button.dataset.orbWired === "1") return;
          button.dataset.orbWired = "1";
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            if (isOrbActionId(action)) handlersRef.current.onAction(action);
          });
        });
      }

      if (binding === "pager") {
        node.querySelectorAll<HTMLElement>("[data-pager]").forEach((button) => {
          if (button.dataset.orbWired === "1") return;
          button.dataset.orbWired = "1";
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            const kind = button.getAttribute("data-pager");
            if (kind === "add") handlersRef.current.onAddPage();
            else if (kind === "remove") handlersRef.current.onRemovePage();
            else if (kind === "prev") {
              const current = dataRef.current.currentPage;
              handlersRef.current.onPageChange(Math.max(0, current - 1));
            } else if (kind === "next") {
              const current = dataRef.current.currentPage;
              const total = dataRef.current.pages.length;
              handlersRef.current.onPageChange(Math.min(total - 1, current + 1));
            }
          });
        });
      }

      if (binding === "page-card") {
        const page = Number(node.getAttribute("data-page") ?? "0");
        node.addEventListener("click", (event) => {
          event.stopPropagation();
          handlersRef.current.onPageChange(Number.isFinite(page) ? page : 0);
        });
        node.addEventListener("dblclick", (event) => {
          event.stopPropagation();
          const nameNode = node.querySelector<HTMLElement>('[data-orb-value="page-name"]');
          if (!nameNode || !handlersRef.current.onPageRename) return;
          startInlineRename(nameNode, page, handlersRef.current.onPageRename);
        });
      }
    });
  }, [handleDragStart]);

  /** 值节点：只写数据，不挂行为（dots 例外，由宿主渲染可点击按钮） */
  const applyValues = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const { pages, currentPage, explicitPages } = dataRef.current;

    root.querySelectorAll<HTMLElement>("[data-orb-value]").forEach((node) => {
      const name = node.getAttribute("data-orb-value") ?? "";
      if (!isOrbValueName(name)) {
        node.textContent = "";
        return;
      }
      const ownPage = Number(node.getAttribute("data-page") ?? "NaN");
      const pageOf = (raw: string | null) =>
        Number.isFinite(ownPage) && !raw ? ownPage : resolvePageAttr(raw, currentPage, pages.length);

      switch (name) {
        case "page-badge": {
          node.textContent = `${currentPage + 1}/${pages.length}`;
          break;
        }
        case "current-page": {
          const padded = node.getAttribute("data-format") === "padded";
          node.textContent = padded ? formatPadded(currentPage + 1) : String(currentPage + 1);
          break;
        }
        case "page-count": {
          const padded = node.getAttribute("data-format") === "padded";
          node.textContent = padded ? formatPadded(pages.length) : String(pages.length);
          break;
        }
        case "page-index": {
          const index = Number.isFinite(ownPage) ? ownPage : currentPage;
          const padded = node.getAttribute("data-format") === "padded";
          node.textContent = padded ? formatPadded(index + 1) : String(index + 1);
          break;
        }
        case "page-name": {
          const page = pageOf(null);
          node.textContent = pages[page]?.name ?? "";
          break;
        }
        case "card-count": {
          const page = pageOf(node.getAttribute("data-page"));
          const prefix = node.getAttribute("data-prefix") ?? "";
          const suffix = node.getAttribute("data-suffix") ?? "";
          node.textContent = `${prefix}${pages[page]?.cardCount ?? 0}${suffix}`;
          break;
        }
        case "thumbnail": {
          const page = pageOf(node.getAttribute("data-page"));
          node.innerHTML = renderThumbSvg(pages[page]?.thumb);
          break;
        }
        case "dots": {
          node.textContent = "";
          pages.forEach((_page, index) => {
            const dot = document.createElement("button");
            dot.type = "button";
            dot.setAttribute("data-orb-dot", String(index));
            dot.setAttribute("data-hit-region", "orb");
            dot.setAttribute("aria-label", `第 ${index + 1} 页`);
            if (index === currentPage) dot.setAttribute("aria-current", "page");
            dot.addEventListener("click", (event) => {
              event.stopPropagation();
              handlersRef.current.onPageChange(index);
            });
            node.appendChild(dot);
          });
          break;
        }
        case "action-label": {
          const action = node.getAttribute("data-action") ?? "";
          node.textContent = ACTION_LABELS[action] ?? "";
          break;
        }
        case "icon": {
          const iconName = node.getAttribute("data-name") ?? "";
          node.innerHTML = renderIconSvg(iconName);
          break;
        }
        default:
          node.textContent = "";
      }
    });

    root.querySelectorAll<HTMLElement>("[data-orb]").forEach((node) => {
      const binding = node.getAttribute("data-orb");
      if (binding !== "page-card") return;
      const page = Number(node.getAttribute("data-page") ?? "0");
      const isCurrent = page === currentPage;
      const isAuto = page >= explicitPages;
      node.setAttribute("data-orb-state", isCurrent ? "current" : isAuto ? "auto" : "idle");
      const check = node.querySelector<HTMLElement>('[data-orb-value="page-check"]');
      if (check) check.style.display = isCurrent ? "" : "none";
    });
  }, []);

  /** 一次性：构建 + 挂行为 + 写值 + 上报命中 */
  useEffect(() => {
    buildStructure();
    markHitRegions();
    wireBehaviors();
    applyValues();
    onRequestHitRects?.();
    return () => {
      const root = rootRef.current;
      if (root) root.innerHTML = "";
    };
  }, [applyValues, buildStructure, markHitRegions, onRequestHitRects, skin.id, wireBehaviors]);

  /** 数据变化：只更新值，不重建结构 */
  useEffect(() => {
    applyValues();
    onRequestHitRects?.();
  }, [applyValues, data, onRequestHitRects]);

  /** 展开态：面板用 hidden 收起，插件仍可用 CSS 做过渡 */
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.setAttribute("data-orb-open", open ? "true" : "false");
    root.querySelectorAll<HTMLElement>('[data-orb="panel"]').forEach((panel) => {
      panel.hidden = !open;
      // hidden 只是 UA 样式，作者写的 display:flex 会盖掉它；这里用内联样式兜住
      panel.style.display = open ? "" : "none";
    });
    onRequestHitRects?.();
  }, [onRequestHitRects, open]);

  const scheduleClose = () => {
    if (pinnedOpenRef.current) return;
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      if (!pinnedOpenRef.current) setOpen(false);
    }, CLOSE_DELAY_MS);
  };

  const dismissPanel = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    pinnedOpenRef.current = false;
    setPinnedOpen(false);
    setOpen(false);
  }, []);

  useDesktopOutsideDismiss({
    active: open,
    containerRef: rootRef,
    onDismiss: dismissPanel,
  });

  const cancelClose = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  useEffect(
    () => () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      clearPendingDragTransform();
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    },
    [clearPendingDragTransform],
  );

  const quadrantX = xPct > 0.5 ? "right" : "left";
  const quadrantY = yPct > 0.5 ? "bottom" : "top";

  return (
    <div
      ref={wrapperRef}
      data-testid="orb-plugin-skin"
      data-orb-skin-id={skin.id}
      data-orb-quadrant-x={quadrantX}
      data-orb-quadrant-y={quadrantY}
      style={{
        left: `clamp(24px, ${xPct * 100}%, calc(100vw - 24px))`,
        top: `clamp(24px, ${yPct * 100}%, calc(100vh - 24px))`,
      }}
      className="fixed z-[70]"
      onMouseEnter={() => {
        if (isDraggingRef.current) return;
        cancelClose();
        setOpen(true);
      }}
      onMouseLeave={scheduleClose}
    >
      {skin.css.trim().length > 0 && (
        <style data-orb-skin-style={skin.id}>{sanitizeStyleText(skin.css)}</style>
      )}
      <div
        ref={rootRef}
        data-testid="orb-plugin-skin-root"
        className={rootClass}
        data-orb-open="false"
        data-orb-quadrant-x={quadrantX}
        data-orb-quadrant-y={quadrantY}
        data-hit-region="orb"
      />
    </div>
  );
}

const ACTION_LABELS: Record<string, string> = {
  "new-card": "新建卡片",
  "cycle-theme": "切换主题外观",
  "toggle-hide-all": "隐藏卡片显示桌面",
  "toggle-collapse-all": "一键折叠/展开全卡",
  "toggle-ambient": "切换桌面时钟",
  "open-settings": "设置与插件中心",
};

/**
 * 双击页名进入内联重命名：直接在插件模板的节点上换成 input，
 * 提交后写回宿主，节点还原成文本。
 */
function startInlineRename(
  node: HTMLElement,
  page: number,
  onRename: (page: number, name: string) => void,
) {
  if (node.dataset.orbRenaming === "1") return;
  node.dataset.orbRenaming = "1";
  const previous = node.textContent ?? "";
  const input = document.createElement("input");
  input.type = "text";
  input.value = previous;
  input.setAttribute("data-orb-rename-input", "true");
  input.style.width = "100%";
  node.textContent = "";
  node.appendChild(input);
  input.focus();
  input.select();

  let finished = false;
  const finish = (commit: boolean) => {
    if (finished) return;
    finished = true;
    const next = input.value.trim();
    node.dataset.orbRenaming = "0";
    node.textContent = commit && next ? next : previous;
    if (commit && next) onRename(page, next);
  };

  input.addEventListener("blur", () => finish(true));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  });
  input.addEventListener("click", (event) => event.stopPropagation());
}

/** 布局缩略图 SVG：与内置皮肤的 PageMiniature 保持同一套坐标 */
function renderThumbSvg(thumb: { rects: Array<{ x: number; y: number; width: number; height: number }>; empty: boolean } | undefined): string {
  if (!thumb || thumb.empty || thumb.rects.length === 0) {
    return `<svg viewBox="0 0 ${THUMB_VIEW_WIDTH} ${THUMB_VIEW_HEIGHT}" width="100%" height="100%" aria-hidden="true"></svg>`;
  }
  const rects = thumb.rects
    .map(
      (rect) =>
        `<rect x="${rect.x.toFixed(2)}" y="${rect.y.toFixed(2)}" width="${rect.width.toFixed(2)}" height="${rect.height.toFixed(2)}" rx="1.5" fill="var(--td-accent)" fill-opacity="0.2" stroke="var(--td-accent)" stroke-opacity="0.45" stroke-width="0.5" />`,
    )
    .join("");
  return `<svg viewBox="0 0 ${THUMB_VIEW_WIDTH} ${THUMB_VIEW_HEIGHT}" width="100%" height="100%" aria-hidden="true">${rects}</svg>`;
}

function renderIconSvg(name: string): string {
  const path = ICON_PATHS[name] ?? ICON_PATHS.plus;
  return `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}" /></svg>`;
}

/** 供 DesktopApp 判断：当前 id 是否是内置兜底 */
export function isBuiltinOrbSkin(id: string): boolean {
  return id === BUILTIN_ORB_SKIN_ID;
}
