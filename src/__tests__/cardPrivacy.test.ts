// 统一卡片私密属性注册表与 domain 兼容迁移
import { describe, expect, it } from "vitest";
import {
  getPrivacyProtection,
  listPrivateCardTypes,
  normalizePrivacyDomain,
  resolveCardPrivacy,
  withPrivacyProtection,
  MAIL_DOMAIN,
  VAULT_DOMAIN,
} from "../shared/cardPrivacy";
import type { LoadedPlugin } from "../shared/ipc";

const plugins: LoadedPlugin[] = [
  {
    manifest: {
      apiVersion: "1.0",
      id: "builtin.mail",
      name: "邮箱聚合",
      version: "1.0.0",
      permissions: [],
      contributes: {
        cardTypes: [
          {
            typeId: "mail",
            title: "邮箱聚合",
            entry: "",
            rendering: "native",
            privacy: true,
            defaultSize: { width: 352, height: 384 },
          },
        ],
      },
    },
    pluginDir: "",
    themes: [],
  },
  {
    manifest: {
      apiVersion: "1.0",
      id: "demo.secret",
      name: "演示隐私插件",
      version: "1.0.0",
      permissions: [],
      contributes: {
        cardTypes: [
          {
            typeId: "demo-secret",
            title: "绝密笔记",
            entry: "index.html",
            privacy: true,
            defaultSize: { width: 280, height: 240 },
          },
          {
            typeId: "demo-public",
            title: "普通卡片",
            entry: "public.html",
            defaultSize: { width: 280, height: 240 },
          },
        ],
      },
    },
    pluginDir: "",
    themes: [],
  },
];

describe("cardPrivacy 注册表", () => {
  it("旧 mail / vault domain 归一为统一 key", () => {
    expect(normalizePrivacyDomain("mail")).toBe(MAIL_DOMAIN);
    expect(normalizePrivacyDomain("vault")).toBe(VAULT_DOMAIN);
    expect(normalizePrivacyDomain("plugin:demo-secret")).toBe(
      "plugin:demo-secret",
    );
  });

  it("解析插件与核心私密卡片：未声明 privacy 的卡片不接入", () => {
    expect(
      resolveCardPrivacy({ kind: "vault", title: "密码保险箱" }, plugins),
    ).toMatchObject({ domain: "core:vault", title: "密钥保险箱", source: "core" });
    expect(
      resolveCardPrivacy(
        { kind: "plugin", title: "绝密笔记", pluginTypeId: "demo-secret" },
        plugins,
      ),
    ).toMatchObject({
      domain: "plugin:demo-secret",
      title: "绝密笔记",
      pluginName: "演示隐私插件",
    });
    expect(
      resolveCardPrivacy(
        { kind: "plugin", title: "普通卡片", pluginTypeId: "demo-public" },
        plugins,
      ),
    ).toBeNull();
    expect(resolveCardPrivacy({ kind: "container", title: "容器" }, plugins)).toBeNull();
  });

  it("设置页列表包含核心 + 插件私密卡片，并排重", () => {
    const list = listPrivateCardTypes(plugins);
    expect(list.map((item) => item.domain)).toEqual([
      "core:vault",
      "plugin:mail",
      "plugin:demo-secret",
    ]);
    expect(list.find((item) => item.domain === "plugin:mail")).toMatchObject({
      title: "邮箱聚合",
      pluginName: "邮箱聚合",
    });
  });

  it("protection map 兼容旧 key 并写入权威 key", () => {
    expect(
      getPrivacyProtection({ mail: false, vault: true } as Record<string, boolean>, MAIL_DOMAIN),
    ).toBe(false);
    expect(
      getPrivacyProtection({ mail: false, vault: true } as Record<string, boolean>, VAULT_DOMAIN),
    ).toBe(true);
    const next = withPrivacyProtection(
      { mail: false, vault: true } as Record<string, boolean>,
      MAIL_DOMAIN,
      true,
    );
    expect(next["plugin:mail"]).toBe(true);
    expect(next.mail).toBeUndefined();
    expect(next.vault).toBe(true);
  });
});
