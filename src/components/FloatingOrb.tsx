// 桌面可拖拽悬浮球与五向扇形快捷菜单组件（56px 大号控制球 + 不遮挡主题化气泡提示 + 纯净桌面开关）
import { useRef, useState } from "react";
import type { ReactNode } from "react";

interface Props {
  xPct: number;
  yPct: number;
  allCardsHidden?: boolean;
  onMove: (xPct: number, yPct: number) => void;
  onMoveEnd: (xPct: number, yPct: number) => void;
  onNewCard: () => void;
  onCycleTheme: () => void;
  onAlignDesktop: () => void;
  onToggleHideAllCards?: () => void;
  onOpenSettings: () => void;
}

interface RadialActionItem {
  id: string;
  label: string;
  left: string;
  top: string;
  onClick: () => void;
  icon: ReactNode;
  active?: boolean;
}

/**
 * 56px 桌面自由悬浮球：悬停扇出 5 个快捷功能按钮与不遮挡主题气泡，拖拽释放后持久化坐标
 */
export function FloatingOrb({
  xPct,
  yPct,
  allCardsHidden = false,
  onMove,
  onMoveEnd,
  onNewCard,
  onCycleTheme,
  onAlignDesktop,
  onToggleHideAllCards,
  onOpenSettings,
}: Props) {
  const [hovered, setHovered] = useState(false);
  const [tooltipText, setTooltipText] = useState<string | null>(null);
  const latestPosRef = useRef({ xPct, yPct });
  const isNearLeftEdge = xPct < 0.25;

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const vpW = Math.max(window.innerWidth, 320);
    const vpH = Math.max(window.innerHeight, 240);
    const baseLeft = xPct * vpW;
    const baseTop = yPct * vpH;
    latestPosRef.current = { xPct, yPct };
    let dragged = false;

    const onMouseMove = (mv: MouseEvent) => {
      const dx = mv.clientX - startX;
      const dy = mv.clientY - startY;
      if (!dragged && Math.hypot(dx, dy) <= 3) {
        return;
      }
      dragged = true;
      const nextX = Math.max(20, Math.min(vpW - 76, baseLeft + dx));
      const nextY = Math.max(20, Math.min(vpH - 76, baseTop + dy));
      const nextXPct = Number((nextX / vpW).toFixed(4));
      const nextYPct = Number((nextY / vpH).toFixed(4));
      latestPosRef.current = { xPct: nextXPct, yPct: nextYPct };
      onMove(nextXPct, nextYPct);
    };

    const onMouseUp = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      if (dragged) {
        onMoveEnd(latestPosRef.current.xPct, latestPosRef.current.yPct);
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  // 以 56px 控制球中心为圆心，R = 88px 顺畅扇出 5 枚 36px 按钮
  const actions: RadialActionItem[] = isNearLeftEdge
    ? [
        {
          id: "new-card",
          label: "新建卡片",
          left: "130px",
          top: "122px",
          onClick: onNewCard,
          icon: (
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
          ),
        },
        {
          id: "cycle-theme",
          label: "切换主题外观",
          left: "118px",
          top: "81px",
          onClick: onCycleTheme,
          icon: (
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="13.5" cy="6.5" r="0.8" fill="currentColor" />
              <circle cx="17.5" cy="10.5" r="0.8" fill="currentColor" />
              <circle cx="8.5" cy="7.5" r="0.8" fill="currentColor" />
              <circle cx="6.5" cy="12.5" r="0.8" fill="currentColor" />
              <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.6-.7 1.6-1.6 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16c3.3 0 6-2.7 6-6 0-4.9-4.5-8.6-10-8.6z" />
            </svg>
          ),
        },
        {
          id: "align-desktop",
          label: "重排紧凑布局",
          left: "88px",
          top: "49px",
          onClick: onAlignDesktop,
          icon: (
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="7" height="7" rx="1.5" />
              <rect x="14" y="3" width="7" height="7" rx="1.5" />
              <rect x="14" y="14" width="7" height="7" rx="1.5" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" />
            </svg>
          ),
        },
        {
          id: "toggle-hide-all",
          label: allCardsHidden ? "显示全部卡片" : "隐藏卡片显示桌面",
          left: "48px",
          top: "34px",
          onClick: () => onToggleHideAllCards?.(),
          active: allCardsHidden,
          icon: allCardsHidden ? (
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
              <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
              <path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
              <line x1="2" y1="2" x2="22" y2="22" />
            </svg>
          ),
        },
        {
          id: "open-settings",
          label: "设置与插件中心",
          left: "6px",
          top: "40px",
          onClick: onOpenSettings,
          icon: (
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="5" cy="12" r="1.5" fill="currentColor" />
              <circle cx="12" cy="12" r="1.5" fill="currentColor" />
              <circle cx="19" cy="12" r="1.5" fill="currentColor" />
            </svg>
          ),
        },
      ]
    : [
        {
          id: "new-card",
          label: "新建卡片",
          left: "34px",
          top: "122px",
          onClick: onNewCard,
          icon: (
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
          ),
        },
        {
          id: "cycle-theme",
          label: "切换主题外观",
          left: "44px",
          top: "81px",
          onClick: onCycleTheme,
          icon: (
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="13.5" cy="6.5" r="0.8" fill="currentColor" />
              <circle cx="17.5" cy="10.5" r="0.8" fill="currentColor" />
              <circle cx="8.5" cy="7.5" r="0.8" fill="currentColor" />
              <circle cx="6.5" cy="12.5" r="0.8" fill="currentColor" />
              <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.6-.7 1.6-1.6 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16c3.3 0 6-2.7 6-6 0-4.9-4.5-8.6-10-8.6z" />
            </svg>
          ),
        },
        {
          id: "align-desktop",
          label: "重排紧凑布局",
          left: "73px",
          top: "49px",
          onClick: onAlignDesktop,
          icon: (
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="7" height="7" rx="1.5" />
              <rect x="14" y="3" width="7" height="7" rx="1.5" />
              <rect x="14" y="14" width="7" height="7" rx="1.5" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" />
            </svg>
          ),
        },
        {
          id: "toggle-hide-all",
          label: allCardsHidden ? "显示全部卡片" : "隐藏卡片显示桌面",
          left: "113px",
          top: "34px",
          onClick: () => onToggleHideAllCards?.(),
          active: allCardsHidden,
          icon: allCardsHidden ? (
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
              <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
              <path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
              <line x1="2" y1="2" x2="22" y2="22" />
            </svg>
          ),
        },
        {
          id: "open-settings",
          label: "设置与插件中心",
          left: "155px",
          top: "40px",
          onClick: onOpenSettings,
          icon: (
            <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="5" cy="12" r="1.5" fill="currentColor" />
              <circle cx="12" cy="12" r="1.5" fill="currentColor" />
              <circle cx="19" cy="12" r="1.5" fill="currentColor" />
            </svg>
          ),
        },
      ];

  const tooltipPlacementStyle = isNearLeftEdge
    ? { left: hovered ? "calc(100% + 92px)" : "calc(100% + 14px)" }
    : { right: hovered ? "calc(100% + 92px)" : "calc(100% + 14px)" };

  return (
    <div
      data-testid="floating-orb"
      data-hit-region="orb"
      onMouseEnter={() => {
        setHovered(true);
        setTooltipText((prev) => prev ?? "Deck Pane 控制球（拖拽可移动）");
      }}
      onMouseLeave={() => {
        setHovered(false);
        setTooltipText(null);
      }}
      style={{
        left: `${xPct * 100}%`,
        top: `${yPct * 100}%`,
      }}
      className="fixed z-[70] w-14 h-14"
    >
      {/* 主题化毛玻璃悬浮提示胶囊：位于整圈放射按钮外侧 14px，确保绝不与 + 按钮互相遮挡 */}
      {tooltipText && (
        <div
          data-testid="floating-orb-tooltip"
          style={{
            ...tooltipPlacementStyle,
            backgroundColor: "var(--td-card-bg)",
            borderColor: "var(--td-card-border)",
            color: "var(--td-text-primary)",
          }}
          className="pointer-events-none absolute top-1/2 -translate-y-1/2 z-[75] px-3 py-1.5 rounded-xl border shadow-lg text-[11px] font-medium whitespace-nowrap"
        >
          {tooltipText}
        </div>
      )}

      {hovered && (
        <div
          data-hit-region="orb"
          style={{
            left: isNearLeftEdge ? "-24px" : "-112px",
            top: "-112px",
            width: "192px",
            height: "176px",
          }}
          className="absolute pointer-events-auto"
        >
          {actions.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={`orb-action-${item.id}`}
              data-hit-region="orb"
              aria-label={item.label}
              onClick={item.onClick}
              onMouseEnter={() => setTooltipText(item.label)}
              onMouseLeave={() => setTooltipText("Deck Pane 控制球（拖拽可移动）")}
              style={{
                left: item.left,
                top: item.top,
                backgroundColor: item.active
                  ? "var(--td-accent)"
                  : "var(--td-card-bg)",
                borderColor: "var(--td-card-border)",
                color: item.active ? "#ffffff" : "var(--td-text-primary)",
              }}
              className="absolute w-9 h-9 rounded-full border shadow-lg flex items-center justify-center hover:scale-105 transition cursor-pointer"
            >
              {item.icon}
            </button>
          ))}
        </div>
      )}

      <div
        data-testid="floating-orb-handle"
        aria-label="Deck Pane 悬浮控制球（拖拽可移动）"
        onMouseDown={handleMouseDown}
        onMouseEnter={() => setTooltipText("Deck Pane 控制球（拖拽可移动）")}
        style={{
          backgroundColor: "var(--td-card-bg)",
          borderColor: "var(--td-card-border)",
          color: "var(--td-text-primary)",
        }}
        className="relative w-14 h-14 rounded-full flex items-center justify-center border shadow-xl cursor-grab active:cursor-grabbing select-none transition-transform hover:scale-105"
      >
        <svg viewBox="0 0 24 24" className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4" y="4" width="6.5" height="16" rx="2" />
          <rect x="13" y="4" width="7" height="7" rx="2" />
          <circle cx="16.5" cy="16.5" r="3.2" fill="var(--td-accent)" stroke="currentColor" strokeWidth="1.4" />
        </svg>
        {allCardsHidden && (
          <span
            style={{ backgroundColor: "var(--td-accent)" }}
            className="absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full ring-2 ring-white"
          />
        )}
      </div>
    </div>
  );
}
