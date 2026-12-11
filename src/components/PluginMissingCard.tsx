// 插件缺失灰卡：卡片所属插件被卸载（或目录被删）时顶上来的占位界面
//
// 单独成组件的原因有两个：
// 1. 它属于"市场新增界面"，必须和发现页一样吃主题令牌 —— 拆出来后能被
//    `themeTokens.test.ts` 的守卫扫到（写在 CardContent 里就扫不到）；
// 2. 预览脚手架可以单独渲染它，方便看三种主题下的观感。
import { openSettingsWindow } from "../shared/ipc";
import type { CardInstance } from "../shared/types";

export interface PluginMissingCardProps {
  card: CardInstance;
  onDeleteCard: (cardId: string) => void;
}

export function PluginMissingCard({ card, onDeleteCard }: PluginMissingCardProps) {
  return (
    <div
      data-testid={`plugin-missing-${card.id}`}
      className="h-full min-h-[120px] flex flex-col items-center justify-center gap-2 p-3 text-center rounded-xl td-surface-hover border td-border-soft opacity-90"
    >
      <div className="text-xs font-semibold text-[var(--td-text-primary)]">
        插件已卸载
      </div>
      <p className="text-[11px] text-[var(--td-text-secondary)] leading-relaxed">
        这张卡片依赖插件「{card.pluginTypeId}」，当前未安装。卡片配置已保留，
        重新安装后会自动恢复。
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid={`plugin-missing-market-${card.id}`}
          onClick={() => void openSettingsWindow("plugins")}
          className="px-2.5 py-1 rounded-lg border td-border-soft text-[11px] text-[var(--td-accent)]"
        >
          去市场
        </button>
        <button
          type="button"
          data-testid={`plugin-missing-delete-${card.id}`}
          onClick={() => onDeleteCard(card.id)}
          className="px-2.5 py-1 rounded-lg border td-border-soft text-[11px] text-[var(--td-text-secondary)]"
        >
          删除卡片
        </button>
      </div>
    </div>
  );
}
