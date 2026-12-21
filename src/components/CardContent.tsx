// 内置卡片（容器/文件夹镜像/随笔/保险箱/邮箱）与插件卡片统一分发渲染组件（供桌面态与抽屉态复用）
import { useEffect } from "react";
import type { LoadedPlugin } from "../shared/ipc";
import { resolveCardPresentation } from "../shared/themeEngine";
import { useThemeAppearance } from "../shared/useThemeFontScale";
import {
  resolveCardPrivacy,
  type PrivateCardDescriptor,
} from "../shared/cardPrivacy";
import { usePrivacyLock } from "../shared/usePrivacyLock";
import { PluginMissingCard } from "./PluginMissingCard";
import type { CardInstance } from "../shared/types";
import type { DesktopRect } from "../shared/types";
import type { DockEdge } from "../shared/types";
import { BuiltinPluginCard, isBuiltinOfficialCard } from "./BuiltinPluginCards";
import { CardShell } from "./CardShell";
import { ContainerCard } from "./ContainerCard";
import { FolderMirrorCard } from "./FolderMirrorCard";
import { MailCard } from "./MailCard";
import { NotesCard } from "./NotesCard";
import { PluginCardHost } from "./PluginCardHost";
import { PrivacyLockOverlay } from "./PrivacyLockOverlay";
import { VaultCard } from "./VaultCard";

interface CardContentProps {
  card: CardInstance;
  plugins: LoadedPlugin[];
  enabledPluginIds?: string[];
  dockEdge: DockEdge;
  themeTokens: Record<string, string>;
  layoutLocked: boolean;
  singleClickOpen?: boolean;
  variant?: "desktop" | "drawer";
  drawerAxis?: "vertical" | "horizontal";
  onMoveInDrawer?: (direction: -1 | 1) => void;
  onModalOpenChange?: (open: boolean) => void;
  onUpdateCard: (next: CardInstance) => void;
  onUpdateLayout: (
    cardId: string,
    layout: DesktopRect,
    persist: boolean,
  ) => void;
  onDeleteCard: (cardId: string) => void;
  /** 按用途分类将整理卡拆分为独立可折叠分区卡 */
}

/**
 * 按插件贡献的 cardTypes.typeId 匹配对应插件资产
 */
export function findPluginForCard(
  plugins: LoadedPlugin[],
  pluginTypeId?: string,
): LoadedPlugin | undefined {
  if (!pluginTypeId) {
    return undefined;
  }
  return plugins.find((p) =>
    p.manifest.contributes.cardTypes?.some((ct) => ct.typeId === pluginTypeId),
  );
}

/**
 * 统一渲染 container / folder_mirror / notes / vault / mail 五类内置卡片与 plugin 插件卡片
 */
export function CardContent(props: CardContentProps) {
  const privacy = resolveCardPrivacy(props.card, props.plugins);
  if (!privacy) {
    return <CardContentBody {...props} />;
  }
  return <PrivateCardGate {...props} privacy={privacy} />;
}

/**
 * 统一私密门控：锁定时不挂载任何卡片业务组件（避免邮箱同步、保险箱读取、插件 iframe 运行），
 * 只渲染与卡片 presentation 一致的 CardShell 外壳与统一锁态遮罩。
 */
function PrivateCardGate({
  privacy,
  ...props
}: CardContentProps & { privacy: PrivateCardDescriptor }) {
  const {
    card,
    plugins,
    layoutLocked,
    variant = "desktop",
    drawerAxis = "vertical",
    onMoveInDrawer,
    onModalOpenChange,
    onUpdateCard,
    onUpdateLayout,
    onDeleteCard,
  } = props;
  const lock = usePrivacyLock(privacy.domain);
  const themeAppearance = useThemeAppearance();
  const plugin = findPluginForCard(plugins, card.pluginTypeId);
  const cardType = plugin?.manifest.contributes.cardTypes?.find(
    (ct) => ct.typeId === card.pluginTypeId,
  );
  const presentation = resolveCardPresentation(
    card,
    themeAppearance,
    variant,
    cardType,
  );
  // compact + shaped（如雪镜主题的邮箱胶囊）：shaped 外壳本身不绘制卡面，
  // 锁定态需由锁定胶囊自绘胶囊表面，否则锁文案会浮在壁纸上并溢出 48px 胶囊。
  const compactLock =
    presentation.variant === "compact" && presentation.shell === "shaped";

  useEffect(() => {
    if (lock.locked) {
      onModalOpenChange?.(false);
    }
  }, [lock.locked, onModalOpenChange]);

  if (!lock.locked) {
    return <CardContentBody {...props} />;
  }

  return (
    <CardShell
      card={card}
      layoutLocked={layoutLocked}
      variant={variant}
      drawerAxis={drawerAxis}
      shell={presentation.shell}
      hitShape={presentation.hitShape}
      dragMode={presentation.dragMode}
      resizable={presentation.resizable}
      onMoveInDrawer={onMoveInDrawer}
      onUpdateCard={onUpdateCard}
      onUpdateLayout={onUpdateLayout}
      onDeleteCard={onDeleteCard}
    >
      <PrivacyLockOverlay
        title={privacy.title}
        busy={lock.busy}
        error={lock.error}
        needPassword={lock.needPassword}
        compact={compactLock}
        onUnlock={() => void lock.unlock()}
        onUnlockWithPassword={(password) => lock.unlock(password)}
      />
    </CardShell>
  );
}

function CardContentBody({
  card,
  plugins,
  enabledPluginIds,
  dockEdge,
  themeTokens,
  layoutLocked,
  singleClickOpen = false,
  variant = "desktop",
  drawerAxis = "vertical",
  onMoveInDrawer,
  onModalOpenChange,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
}: CardContentProps) {
  if (card.kind === "container") {
    return (
      <ContainerCard
        card={card}
        layoutLocked={layoutLocked}
        singleClickOpen={singleClickOpen}
        variant={variant}
        drawerAxis={drawerAxis}
        onMoveInDrawer={onMoveInDrawer}
        onModalOpenChange={onModalOpenChange}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
      />
    );
  }

  if (card.kind === "folder_mirror") {
    return (
      <FolderMirrorCard
        card={card}
        layoutLocked={layoutLocked}
        singleClickOpen={singleClickOpen}
        variant={variant}
        drawerAxis={drawerAxis}
        onMoveInDrawer={onMoveInDrawer}
        onModalOpenChange={onModalOpenChange}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
      />
    );
  }

  if (card.kind === "notes") {
    return (
      <NotesCard
        card={card}
        layoutLocked={layoutLocked}
        variant={variant}
        drawerAxis={drawerAxis}
        onMoveInDrawer={onMoveInDrawer}
        onModalOpenChange={onModalOpenChange}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
      />
    );
  }

  if (card.kind === "vault") {
    return (
      <VaultCard
        card={card}
        layoutLocked={layoutLocked}
        variant={variant}
        drawerAxis={drawerAxis}
        onMoveInDrawer={onMoveInDrawer}
        onModalOpenChange={onModalOpenChange}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
      />
    );
  }

  if (card.kind === "mail") {
    return (
      <MailCard
        card={card}
        layoutLocked={layoutLocked}
        variant={variant}
        drawerAxis={drawerAxis}
        onMoveInDrawer={onMoveInDrawer}
        onModalOpenChange={onModalOpenChange}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
      />
    );
  }

  const plugin = findPluginForCard(plugins, card.pluginTypeId);
  const pluginEnabled =
    !plugin ||
    enabledPluginIds === undefined ||
    enabledPluginIds.includes(plugin.manifest.id);

  // 所属插件在设置中被禁用时阻止挂载沙箱 iframe，同时保留 CardShell 供拖拽/隐藏/删除
  if (!pluginEnabled && plugin) {
    return (
      <CardShell
        card={card}
        layoutLocked={layoutLocked}
        variant={variant}
        drawerAxis={drawerAxis}
        onMoveInDrawer={onMoveInDrawer}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
      >
        <div className="h-full min-h-[120px] flex flex-col items-center justify-center gap-1.5 p-3 text-center rounded-xl td-surface-hover border td-border-soft">
          <div className="text-xs font-semibold text-[var(--td-text-primary)]">
            插件已禁用
          </div>
          <p className="text-[0.6875rem] text-[var(--td-text-muted)] leading-relaxed">
            该卡片所属插件（{plugin.manifest.name}
            ）已在设置中禁用，重新启用后即可恢复运行。
          </p>
        </div>
      </CardShell>
    );
  }

  // 所属插件缺失（被卸载或目录被删）：渲染灰卡，卡片配置保留在 cards.json 里
  // 重装插件后自动恢复正常渲染，因此这里只提供"去市场 / 删除卡片"两个出口
  if (card.pluginTypeId && !plugin) {
    return (
      <CardShell
        card={card}
        layoutLocked={layoutLocked}
        variant={variant}
        drawerAxis={drawerAxis}
        onMoveInDrawer={onMoveInDrawer}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
      >
        <PluginMissingCard card={card} onDeleteCard={onDeleteCard} />
      </CardShell>
    );
  }

  // 原生渲染的扩展卡（rendering = native）：邮箱聚合保留自身 CardShell 与弹窗
  if (plugin && card.pluginTypeId === "mail") {
    return (
      <MailCard
        card={card}
        layoutLocked={layoutLocked}
        variant={variant}
        drawerAxis={drawerAxis}
        onMoveInDrawer={onMoveInDrawer}
        onModalOpenChange={onModalOpenChange}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
      />
    );
  }

  if (plugin && isBuiltinOfficialCard(plugin, card.pluginTypeId)) {
    return (
      <BuiltinPluginCard
        card={card}
        plugin={plugin}
        layoutLocked={layoutLocked}
        singleClickOpen={singleClickOpen}
        variant={variant}
        drawerAxis={drawerAxis}
        onMoveInDrawer={onMoveInDrawer}
        onModalOpenChange={onModalOpenChange}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
      />
    );
  }

  return (
    <PluginCardHost
      card={card}
      plugin={plugin}
      dockEdge={dockEdge}
      themeTokens={themeTokens}
      layoutLocked={layoutLocked}
      variant={variant}
      drawerAxis={drawerAxis}
      onMoveInDrawer={onMoveInDrawer}
      onModalOpenChange={onModalOpenChange}
      onUpdateCard={onUpdateCard}
      onUpdateLayout={onUpdateLayout}
      onDeleteCard={onDeleteCard}
    />
  );
}
