// 卡片消息总线专属徽章图标：带淡色底的迷你胶囊（总线主干 + 三节点线性符号）
interface BusBadgeProps {
  /** 尺寸：sm 用于紧凑列表行，md 用于画廊与插件管理行 */
  size?: "sm" | "md";
  /** 可选自定义悬停提示文案 */
  title?: string;
  /** 可选附加样式类 */
  className?: string;
}

const DEFAULT_TITLE = "支持消息总线 · 可被 AI 与外部程序调用";

export function BusBadge({
  size = "sm",
  title = DEFAULT_TITLE,
  className = "",
}: BusBadgeProps) {
  const iconSize = size === "md" ? 12 : 11;
  const pillClass = size === "md" ? "h-[18px] px-1.5" : "h-4 px-1";

  return (
    <span
      data-testid="bus-badge"
      title={title}
      aria-label={title}
      className={`inline-flex items-center justify-center shrink-0 rounded-full ${pillClass} ${className}`}
      style={{
        backgroundColor: "color-mix(in srgb, var(--td-accent) 12%, transparent)",
        color: "var(--td-accent)",
      }}
    >
      <svg
        viewBox="0 0 16 16"
        width={iconSize}
        height={iconSize}
        fill="none"
        aria-hidden="true"
      >
        {/* 总线主干 */}
        <path
          d="M1.5 8h13"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        {/* 上支路与节点 */}
        <path
          d="M8 8V4.2"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <circle cx="8" cy="3" r="1.5" fill="currentColor" />
        {/* 下双支路与节点 */}
        <path
          d="M4.5 8v3.8M11.5 8v3.8"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <circle cx="4.5" cy="13" r="1.5" fill="currentColor" />
        <circle cx="11.5" cy="13" r="1.5" fill="currentColor" />
      </svg>
    </span>
  );
}
