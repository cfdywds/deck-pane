// 全局主题化功能提示浮层宿主：拦截原生 WebView2 白色 title 框，统一呈现适配当前主题（浅色/深色/雪镜）的克制微玻璃提示条
import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface TooltipAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface ActiveTooltipState {
  text: string;
  anchorRect: TooltipAnchorRect;
}

const TOOLTIP_OPEN_DELAY_MS = 220;
const TOOLTIP_WARM_WINDOW_MS = 160;
const TOOLTIP_WARM_DELAY_MS = 40;
const TOOLTIP_MARGIN_PX = 8;

const STASHED_TITLE_ATTR = "data-td-native-title";

function findTitledOwner(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) {
    return null;
  }
  const el = target.closest(
    `[title]:not(svg):not(title):not(iframe), [${STASHED_TITLE_ATTR}]`,
  );
  if (!(el instanceof HTMLElement)) {
    return null;
  }
  const text = (
    el.getAttribute(STASHED_TITLE_ATTR) ??
    el.getAttribute("title") ??
    ""
  ).trim();
  return text ? el : null;
}

function stashTitle(owner: HTMLElement): string {
  const native = owner.getAttribute("title");
  if (native !== null) {
    owner.setAttribute(STASHED_TITLE_ATTR, native);
    owner.removeAttribute("title");
    return native.trim();
  }
  return (owner.getAttribute(STASHED_TITLE_ATTR) ?? "").trim();
}

function restoreTitle(owner: HTMLElement | null) {
  if (!owner) {
    return;
  }
  const stashed = owner.getAttribute(STASHED_TITLE_ATTR);
  if (stashed !== null) {
    owner.setAttribute("title", stashed);
    owner.removeAttribute(STASHED_TITLE_ATTR);
  }
}

function formatTooltipParts(text: string): { label: string; detail: string } | null {
  const match = text.match(/^([^：\n]{2,12})：(.+)$/);
  if (!match) {
    return null;
  }
  return { label: match[1], detail: match[2] };
}

/**
 * 桌面与抽屉全局功能提示宿主页：在保留 DOM 初始 `title` 可访问性的同时，
 * 悬停瞬间接管为随当前主题自适应的高质感浮层胶囊，不再弹出系统原生白色矩形框。
 */
export function DeckTooltipHost() {
  const [active, setActive] = useState<ActiveTooltipState | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);

  const ownerRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const lastHideAtRef = useRef(0);
  const visibleRef = useRef(false);
  const tipRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    visibleRef.current = active !== null;
  }, [active]);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const dismiss = (preserveWarm = true) => {
      clearTimer();
      restoreTitle(ownerRef.current);
      ownerRef.current = null;
      if (visibleRef.current) {
        lastHideAtRef.current = preserveWarm ? Date.now() : 0;
      }
      setActive(null);
      setCoords(null);
    };

    const handleMouseOver = (evt: MouseEvent) => {
      const nextOwner = findTitledOwner(evt.target);
      if (nextOwner === ownerRef.current) {
        return;
      }

      clearTimer();
      restoreTitle(ownerRef.current);
      ownerRef.current = nextOwner;

      if (!nextOwner) {
        if (visibleRef.current) {
          lastHideAtRef.current = Date.now();
          setActive(null);
          setCoords(null);
        }
        return;
      }

      const text = stashTitle(nextOwner);
      if (!text) {
        dismiss(false);
        return;
      }

      const isWarm =
        visibleRef.current ||
        Date.now() - lastHideAtRef.current < TOOLTIP_WARM_WINDOW_MS;
      const delay = isWarm ? TOOLTIP_WARM_DELAY_MS : TOOLTIP_OPEN_DELAY_MS;

      const showNow = () => {
        if (ownerRef.current !== nextOwner || !nextOwner.isConnected) {
          return;
        }
        const rect = nextOwner.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return;
        }
        setActive({
          text,
          anchorRect: {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          },
        });
      };

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        showNow();
      }, delay);
    };

    const handleMouseOut = (evt: MouseEvent) => {
      const owner = ownerRef.current;
      if (!owner) {
        return;
      }
      const related = evt.relatedTarget;
      if (related instanceof Node && owner.contains(related)) {
        return;
      }
      dismiss(true);
    };

    const handleImmediateHide = () => {
      dismiss(false);
    };

    document.addEventListener("mouseover", handleMouseOver, true);
    document.addEventListener("mouseout", handleMouseOut, true);
    document.addEventListener("mousedown", handleImmediateHide, true);
    document.addEventListener("wheel", handleImmediateHide, true);
    document.addEventListener("keydown", handleImmediateHide, true);
    window.addEventListener("blur", handleImmediateHide);

    return () => {
      dismiss(false);
      document.removeEventListener("mouseover", handleMouseOver, true);
      document.removeEventListener("mouseout", handleMouseOut, true);
      document.removeEventListener("mousedown", handleImmediateHide, true);
      document.removeEventListener("wheel", handleImmediateHide, true);
      document.removeEventListener("keydown", handleImmediateHide, true);
      window.removeEventListener("blur", handleImmediateHide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!active || !tipRef.current) {
      return;
    }
    const vpW = Math.max(window.innerWidth, 240);
    const vpH = Math.max(window.innerHeight, 160);
    const tipBox = tipRef.current.getBoundingClientRect();
    const tipW = Math.max(tipBox.width || tipRef.current.offsetWidth || 120, 48);
    const tipH = Math.max(tipBox.height || tipRef.current.offsetHeight || 28, 24);

    const { anchorRect } = active;
    const rawLeft = anchorRect.left + anchorRect.width / 2 - tipW / 2;
    const clampedLeft = Math.round(
      Math.max(TOOLTIP_MARGIN_PX, Math.min(vpW - tipW - TOOLTIP_MARGIN_PX, rawLeft)),
    );

    const aboveTop = anchorRect.top - tipH - TOOLTIP_MARGIN_PX;
    const belowTop = anchorRect.bottom + TOOLTIP_MARGIN_PX;
    const chosenTop =
      aboveTop >= TOOLTIP_MARGIN_PX
        ? aboveTop
        : belowTop + tipH <= vpH - TOOLTIP_MARGIN_PX
          ? belowTop
          : Math.max(TOOLTIP_MARGIN_PX, vpH - tipH - TOOLTIP_MARGIN_PX);

    setCoords({ left: clampedLeft, top: Math.round(chosenTop) });
  }, [active]);

  if (!active) {
    return null;
  }

  const rawLines = active.text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const isMultiline = rawLines.length > 1;
  const singleParts = !isMultiline ? formatTooltipParts(active.text) : null;

  return (
    <div
      ref={tipRef}
      data-testid="deck-tooltip"
      role="tooltip"
      style={{
        left: `${coords?.left ?? 0}px`,
        top: `${coords?.top ?? 0}px`,
        opacity: coords ? 1 : 0,
      }}
      className={`pointer-events-none fixed z-[98] ${
        isMultiline ? "max-w-[320px] px-3 py-2" : "max-w-[280px] px-2.5 py-1.5"
      } rounded-xl border td-border-soft td-modal-surface text-[0.6875rem] font-medium leading-snug text-[var(--td-text-primary)] shadow-xl break-words transition-opacity duration-100`}
    >
      {isMultiline ? (
        <div className="space-y-1">
          {rawLines.map((line, index) => {
            const lineParts = formatTooltipParts(line);
            if (lineParts) {
              return (
                <div
                  key={`${index}-${lineParts.label}`}
                  className="flex items-baseline gap-2 leading-snug"
                >
                  <span className="text-[0.625rem] font-normal text-[var(--td-text-muted)] shrink-0">
                    {lineParts.label}
                  </span>
                  <span className="text-[var(--td-text-primary)] tabular-nums break-all">
                    {lineParts.detail}
                  </span>
                </div>
              );
            }
            const isFooterHint = index === rawLines.length - 1;
            return (
              <div
                key={`${index}-${line}`}
                className={
                  isFooterHint
                    ? "pt-1 mt-1 border-t td-border-subtle text-[0.625rem] font-normal text-[var(--td-text-muted)]"
                    : "text-[var(--td-text-primary)] break-all"
                }
              >
                {line}
              </div>
            );
          })}
        </div>
      ) : singleParts ? (
        <span className="inline-flex items-baseline gap-1.5 flex-wrap">
          <span className="text-[0.625rem] font-normal text-[var(--td-text-muted)] shrink-0">
            {singleParts.label}
          </span>
          <span className="text-[var(--td-text-primary)] break-all">
            {singleParts.detail}
          </span>
        </span>
      ) : (
        active.text
      )}
    </div>
  );
}
