// 卡片模板注册表：核心卡片 / 内置扩展卡的统一声明，以及唯一卡片判定
import type { CardKind } from "./types";
import type { CardInstance } from "./types";
import type { DefaultCardSize } from "./types";

/** 内置卡片模板声明（扩展卡由插件 manifest 通过 contributes.cardTypes 提供） */
export interface BuiltinCardTemplate {
  kind: CardKind;
  title: string;
  desc: string;
  icon: string;
  defaultSize: DefaultCardSize;
  /** 唯一卡片：同类只允许存在一张，已添加时画廊置灰 */
  unique?: boolean;
}

/**
 * 核心卡片：工作台骨架能力，随应用内置且多实例（容器/镜像）或唯一（保险箱）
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
    desc: "绑定本地目录并一键打开资源管理器或终端",
    icon: "📁",
    defaultSize: { width: 288, height: 224 },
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
 * 内置扩展卡：按扩展卡契约注册的原生卡片，能力可插拔，与第三方插件同处「扩展卡片」区
 */
export const EXTENSION_CARD_TEMPLATES: BuiltinCardTemplate[] = [
  {
    kind: "mail",
    title: "邮箱聚合",
    desc: "绑定 QQ / 163 / 企业邮箱 / Gmail，聚合未读并按账号分段或按时间混排，网页端快捷回复",
    icon: "✉️",
    defaultSize: { width: 352, height: 384 },
    unique: true,
  },
];

/** 唯一卡片的身份键：内置卡按 kind，插件卡按 pluginTypeId */
export function uniqueCardKey(card: {
  kind: CardKind;
  pluginTypeId?: string;
}): string {
  return card.pluginTypeId ? `plugin:${card.pluginTypeId}` : `kind:${card.kind}`;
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
