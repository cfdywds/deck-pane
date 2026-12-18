// 邮箱聚合卡紧凑胶囊贴纸视图：与全局雪镜玻璃材质一致的横向胶囊条 + 点击展开完整邮箱浮层
import { Mail, PenSquare } from "lucide-react";

interface CompactMailPillProps {
  totalUnread: number;
  onToggle: () => void;
  onCompose: () => void;
}

export function CompactMailPill({
  totalUnread,
  onToggle,
  onCompose,
}: CompactMailPillProps) {
  return (
    <div className="w-full h-full flex items-center justify-center">
      <div
        data-testid="mail-compact-pill"
        data-hit-region="shaped-card"
        className="w-full h-full max-h-[56px] rounded-full flex items-center gap-2 px-3.5 select-none cursor-grab active:cursor-grabbing"
        style={{
          background: "var(--td-card-bg, rgba(246, 250, 255, 0.84))",
          border: "1px solid var(--td-card-border, rgba(255, 255, 255, 0.92))",
          boxShadow: "var(--td-card-shadow, 0 14px 34px rgba(15, 32, 58, 0.14))",
          color: "var(--td-text-primary, #0f172a)",
        }}
      >
        <button
          type="button"
          data-testid="mail-compact-toggle"
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
          className="inline-flex items-center gap-2 min-w-0 max-w-[68%] shrink-0 text-left cursor-pointer rounded-full pr-1.5 py-0.5 hover:td-surface-hover transition-colors"
          title="点击打开完整邮箱"
        >
          <span
            className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-[var(--td-accent)]"
            style={{ backgroundColor: "rgb(var(--td-accent-rgb, 2 132 199) / 0.14)" }}
          >
            <Mail size={13} />
          </span>
          <span className="text-xs font-semibold truncate text-[var(--td-text-primary)]">
            邮箱聚合
          </span>
          <span
            data-testid="mail-compact-unread"
            className="px-2 py-0.5 rounded-full text-[0.625rem] font-bold tabular-nums shrink-0"
            style={{
              backgroundColor:
                totalUnread > 0 ? "var(--td-accent)" : "rgb(var(--td-scrim-rgb, 15 23 42) / 0.08)",
              color: totalUnread > 0 ? "var(--td-on-accent)" : "var(--td-text-secondary)",
            }}
          >
            {totalUnread > 0 ? `${totalUnread} 未读` : "已读清"}
          </span>
        </button>

        {/* 中段留白区域显式承载胶囊拖拽手柄，避免被左侧按钮 flex-1 吞掉全部鼠标按下事件 */}
        <div
          data-testid="mail-compact-drag-spacer"
          title="按住空白处拖拽移动胶囊"
          className="flex-1 h-full min-w-[24px] cursor-grab active:cursor-grabbing"
        />

        <button
          type="button"
          data-testid="mail-compact-compose"
          onClick={(e) => {
            e.stopPropagation();
            onCompose();
          }}
          className="px-3 py-1 rounded-full text-[0.6875rem] font-medium text-[var(--td-text-primary)] inline-flex items-center gap-1 shrink-0 transition-opacity hover:opacity-90 cursor-pointer"
          style={{ backgroundColor: "rgb(var(--td-scrim-rgb, 15 23 42) / 0.08)" }}
          title="写新邮件"
        >
          <PenSquare size={11} />
          写邮件
        </button>
      </div>
    </div>
  );
}
