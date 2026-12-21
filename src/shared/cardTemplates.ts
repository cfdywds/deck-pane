// 卡片模板注册表：核心卡片声明、唯一卡片判定与历史卡片迁移
import type { CardKind } from "./types";
import type { CardInstance } from "./types";
import type { DefaultCardSize } from "./types";

/** 内置核心卡片模板声明（扩展卡一律由插件 manifest 的 contributes.cardTypes 提供） */
export interface BuiltinCardTemplate {
  kind: CardKind;
  title: string;
  desc: string;
  icon: string;
  defaultSize: DefaultCardSize;
  /** 唯一卡片：同类只允许存在一张，已添加时画廊置灰 */
  unique?: boolean;
  /** 已废弃卡片：仅保留既有实例兼容，新增画廊中不再展示且拒绝新建 */
  deprecated?: boolean;
  /** 废弃提示文案 */
  deprecatedMessage?: string;
}

/**
 * 核心卡片：工作台骨架能力，随应用内置
 *
 * 容器/镜像/随笔允许多实例，保险箱全局只有一份，因此标记 unique。
 * 扩展卡（邮箱聚合等）不再出现在这里——它们在 `bundled-plugins/<id>/manifest.json`（内置）或用户插件目录中声明。
 */
export const CORE_CARD_TEMPLATES: BuiltinCardTemplate[] = [
  {
    kind: "container",
    title: "通用容器",
    desc: "聚合工具、文件夹、网页链接与快捷条目",
    icon: "🧰",
    defaultSize: { width: 304, height: 320 },
  },
  {
    kind: "folder_mirror",
    title: "文件夹镜像",
    desc: "已废弃，将在后续版本完全移除；请改用「通用容器」添加文件夹",
    icon: "📁",
    defaultSize: { width: 288, height: 224 },
    deprecated: true,
    deprecatedMessage: "此卡片已废弃，将在后续版本完全移除，请改用「通用容器」添加文件夹。",
  },
  {
    kind: "notes",
    title: "Markdown 随笔",
    desc: "支持回车快速记录、FTS5 检索与弹窗编辑",
    icon: "📝",
    defaultSize: { width: 320, height: 320 },
  },
  {
    kind: "vault",
    title: "密钥保险箱",
    desc: "本地加密存储凭据，点击脱敏复制并在 30 秒清空",
    icon: "🛡️",
    defaultSize: { width: 304, height: 288 },
    unique: true,
  },
];

/**
 * 唯一卡片的身份键：内置卡按 kind，插件卡按 pluginTypeId
 *
 * 历史 `kind: "mail"` 与迁移后的 `pluginTypeId: "mail"` 必须是同一个键，
 * 否则迁移窗口期内会重复建卡。
 */
export function uniqueCardKey(card: {
  kind: CardKind;
  pluginTypeId?: string;
}): string {
  if (card.pluginTypeId) {
    return `plugin:${card.pluginTypeId}`;
  }
  if (card.kind === "mail") {
    return "plugin:mail";
  }
  return `kind:${card.kind}`;
}

/**
 * 判断一份新建草稿是否与已有卡片冲突（仅当草稿声明 unique 时生效）
 *
 * 隐藏卡片同样计入「已添加」，用户可通过画廊的隐藏卡片区恢复，而不是再建一张。
 */
export function isDuplicateUniqueCard(
  cards: CardInstance[],
  draft: { kind: CardKind; pluginTypeId?: string; unique?: boolean },
): boolean {
  if (!draft.unique) {
    return false;
  }
  const key = uniqueCardKey(draft);
  return cards.some((card) => uniqueCardKey(card) === key);
}

/**
 * 迁移期兼容：历史 `kind: "mail"` 卡片统一归一为 `kind: "plugin"` + `pluginTypeId: "mail"`
 *
 * 邮箱卡片自 2026-12-03 起作为内置扩展插件（`bundled-plugins/builtin.mail`）发布，
 * 载入时归一可保证旧 `cards.json` 无需手工改数据。
 */
export function normalizeLegacyCards(cards: CardInstance[]): CardInstance[] {
  return cards.map((card) => {
    const migrated =
      card.kind === "mail"
        ? {
            ...card,
            kind: "plugin" as CardKind,
            pluginTypeId: card.pluginTypeId ?? "mail",
          }
        : card;
    // 提醒板由胶囊/设置窗承载，桌面上不该占位：老版本建出来的卡要补上 hidden
    if (migrated.pluginTypeId === "reminder-board" && !migrated.hidden) {
      return { ...migrated, hidden: true };
    }
    return migrated;
  });
}

/** 历史卡片依赖的插件：用于补全 `settings.enabledPlugins` */
export function requiredPluginsForCards(cards: CardInstance[]): string[] {
  const required = new Set<string>();
  for (const card of cards) {
    if (card.kind === "mail" || card.pluginTypeId === "mail") {
      required.add("builtin.mail");
    }
  }
  return [...required];
}
