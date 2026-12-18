// 卡片私密属性注册表：所有私密卡片（核心卡片 / 插件卡片）共用同一套 domain 解析
import type {
  CardInstance,
  CardTypeContribution,
  PrivacyProtection,
} from "./types";
import type { LoadedPlugin } from "./ipc";

/** 内置邮箱插件统一 domain */
export const MAIL_DOMAIN = "plugin:mail";
/** 核心保险箱卡片统一 domain */
export const VAULT_DOMAIN = "core:vault";

/** 核心卡片中声明私密属性的类型（domain 为 core:<kind>） */
export const CORE_PRIVACY_CARDS: Record<string, { title: string }> = {
  vault: { title: "密钥保险箱" },
};

export interface PrivateCardDescriptor {
  domain: string;
  title: string;
  source: "core" | "plugin";
  pluginId?: string;
  pluginName?: string;
  cardTypeId?: string;
}

/** 旧 mail / vault domain 别名迁移到统一 domain key */
export function normalizePrivacyDomain(domain: string): string {
  const trimmed = domain.trim();
  if (trimmed === "mail") return MAIL_DOMAIN;
  if (trimmed === "vault") return VAULT_DOMAIN;
  return trimmed;
}

/** 查某个插件卡片类型贡献 */
export function findCardTypeContribution(
  plugins: LoadedPlugin[],
  typeId: string | undefined,
): CardTypeContribution | undefined {
  if (!typeId) return undefined;
  for (const plugin of plugins) {
    const cardType = plugin.manifest.contributes.cardTypes?.find(
      (item) => item.typeId === typeId,
    );
    if (cardType) return cardType;
  }
  return undefined;
}

function descriptorForPluginCardType(
  plugin: LoadedPlugin,
  cardType: CardTypeContribution,
  fallbackTitle?: string,
): PrivateCardDescriptor | null {
  if (!cardType.privacy) return null;
  return {
    domain: `plugin:${cardType.typeId}`,
    title: cardType.title || fallbackTitle || cardType.typeId,
    source: "plugin",
    pluginId: plugin.manifest.id,
    pluginName: plugin.manifest.name,
    cardTypeId: cardType.typeId,
  };
}

/** 解析一张卡片的私密属性；非私密卡返回 null */
export function resolveCardPrivacy(
  card: Pick<CardInstance, "kind" | "title" | "pluginTypeId">,
  plugins: LoadedPlugin[],
): PrivateCardDescriptor | null {
  const typeId =
    card.pluginTypeId ?? (card.kind === "mail" ? "mail" : undefined);
  if (typeId) {
    for (const plugin of plugins) {
      const cardType = plugin.manifest.contributes.cardTypes?.find(
        (item) => item.typeId === typeId,
      );
      if (cardType) {
        return descriptorForPluginCardType(plugin, cardType, card.title);
      }
    }
    return null;
  }
  const core = CORE_PRIVACY_CARDS[card.kind];
  if (core) {
    return {
      domain: `core:${card.kind}`,
      title: core.title,
      source: "core",
    };
  }
  return null;
}

/** 设置页「隐私锁保护范围」列表：核心私密卡片 + 所有声明 privacy 的插件卡片类型 */
export function listPrivateCardTypes(
  plugins: LoadedPlugin[],
): PrivateCardDescriptor[] {
  const byDomain = new Map<string, PrivateCardDescriptor>();
  for (const [kind, core] of Object.entries(CORE_PRIVACY_CARDS)) {
    const domain = `core:${kind}`;
    byDomain.set(domain, {
      domain,
      title: core.title,
      source: "core",
    });
  }
  for (const plugin of plugins) {
    for (const cardType of plugin.manifest.contributes.cardTypes ?? []) {
      const descriptor = descriptorForPluginCardType(plugin, cardType);
      if (descriptor && !byDomain.has(descriptor.domain)) {
        byDomain.set(descriptor.domain, descriptor);
      }
    }
  }
  return [...byDomain.values()];
}

/** 读取 protection map：缺省/旧别名均按启用处理 */
export function getPrivacyProtection(
  protection: PrivacyProtection | undefined,
  domain: string,
): boolean {
  if (!protection) return true;
  if (domain in protection) return protection[domain] !== false;
  const normalized = normalizePrivacyDomain(domain);
  if (normalized in protection) return protection[normalized] !== false;
  const legacy =
    normalized === MAIL_DOMAIN
      ? "mail"
      : normalized === VAULT_DOMAIN
        ? "vault"
        : null;
  if (legacy && legacy in protection) return protection[legacy] !== false;
  return true;
}

/** 写入 protection map：统一写权威 key，并清掉对应的旧别名 key */
export function withPrivacyProtection(
  protection: PrivacyProtection | undefined,
  domain: string,
  enabled: boolean,
): PrivacyProtection {
  const normalized = normalizePrivacyDomain(domain);
  const next: PrivacyProtection = { ...(protection ?? {}) };
  if (normalized === MAIL_DOMAIN) delete next.mail;
  if (normalized === VAULT_DOMAIN) delete next.vault;
  next[normalized] = enabled;
  return next;
}
