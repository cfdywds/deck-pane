// 卡片画廊分类（核心 / 扩展）与唯一卡片约束
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CardGalleryModal } from "../components/CardGalleryModal";
import { isDuplicateUniqueCard, uniqueCardKey } from "../shared/cardTemplates";
import type { LoadedPlugin } from "../shared/ipc";
import type { CardInstance } from "../shared/types";

function buildCard(overrides: Partial<CardInstance>): CardInstance {
  return {
    id: "card-1",
    kind: "container",
    title: "卡片",
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 304, height: 320 },
    drawerOrder: 0,
    ...overrides,
  };
}

function buildPlugin(
  id: string,
  name: string,
  cardTypes: Array<{
    typeId: string;
    title: string;
    description?: string;
    unique?: boolean;
  }>,
): LoadedPlugin {
  return {
    manifest: {
      apiVersion: "1.0",
      id,
      name,
      version: "1.0.0",
      permissions: [],
      contributes: {
        cardTypes: cardTypes.map((ct) => ({
          typeId: ct.typeId,
          title: ct.title,
          description: ct.description,
          entry: "index.html",
          defaultSize: { width: 304, height: 288 },
          unique: ct.unique,
        })),
      },
    },
    pluginDir: `/plugins/${id}`,
    themes: [],
  };
}

afterEach(() => {
  cleanup();
});

describe("卡片画廊分类", () => {
  it("邮箱聚合归入扩展卡片，核心卡片区不再出现", () => {
    render(
      <CardGalleryModal
        open
        plugins={[]}
        enabledPluginIds={[]}
        onCreateCard={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const mailTemplate = screen.getByTestId("gallery-extension-mail");
    expect(mailTemplate).toHaveTextContent("邮箱聚合");
    expect(mailTemplate).toHaveTextContent("内置扩展");
    expect(screen.queryByTestId("gallery-core-mail")).not.toBeInTheDocument();
    // 核心卡片仍在
    expect(screen.getByTestId("gallery-core-container")).toBeInTheDocument();
    expect(screen.getByTestId("gallery-core-vault")).toBeInTheDocument();
  });
});

describe("唯一卡片约束", () => {
  it("唯一卡片已存在（含隐藏）时置灰并显示已添加", () => {
    render(
      <CardGalleryModal
        open
        plugins={[]}
        enabledPluginIds={[]}
        cards={[
          buildCard({ id: "card-vault", kind: "vault", hidden: true }),
          buildCard({ id: "card-mail", kind: "mail" }),
        ]}
        onCreateCard={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const vault = screen.getByTestId("gallery-core-vault");
    expect(vault).toBeDisabled();
    expect(vault).toHaveTextContent("已添加");

    const mail = screen.getByTestId("gallery-extension-mail");
    expect(mail).toBeDisabled();
    expect(mail).toHaveTextContent("已添加");

    // 可多实例的核心卡片不受影响
    expect(screen.getByTestId("gallery-core-container")).toBeEnabled();
  });

  it("未声明 unique 的卡片可重复添加", () => {
    render(
      <CardGalleryModal
        open
        plugins={[buildPlugin("builtin.monitor-pomodoro", "监控与番茄", [
          { typeId: "pomodoro-timer", title: "番茄专注时钟" },
        ])]}
        enabledPluginIds={["builtin.monitor-pomodoro"]}
        cards={[buildCard({ id: "card-pomo", kind: "plugin", pluginTypeId: "pomodoro-timer" })]}
        onCreateCard={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId("gallery-plugin-pomodoro-timer")).toBeEnabled();
  });

  it("插件声明的唯一卡片已存在时置灰", () => {
    render(
      <CardGalleryModal
        open
        plugins={[
          buildPlugin("builtin.todo", "待办", [
            { typeId: "todo-list", title: "待办清单", unique: true },
          ]),
        ]}
        enabledPluginIds={["builtin.todo"]}
        cards={[buildCard({ id: "card-todo", kind: "plugin", pluginTypeId: "todo-list" })]}
        onCreateCard={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const todo = screen.getByTestId("gallery-plugin-todo-list");
    expect(todo).toBeDisabled();
    expect(todo).toHaveTextContent("已添加");
  });
});

describe("唯一卡片判定纯函数", () => {
  it("按 kind / pluginTypeId 区分身份键", () => {
    expect(uniqueCardKey({ kind: "mail" })).toBe("kind:mail");
    expect(uniqueCardKey({ kind: "plugin", pluginTypeId: "todo-list" })).toBe(
      "plugin:todo-list",
    );
  });

  it("只有声明 unique 的草稿才会被判重", () => {
    const cards = [buildCard({ kind: "mail" })];
    expect(isDuplicateUniqueCard(cards, { kind: "mail" })).toBe(false);
    expect(isDuplicateUniqueCard(cards, { kind: "mail", unique: true })).toBe(true);
    expect(
      isDuplicateUniqueCard(cards, { kind: "container", unique: true }),
    ).toBe(false);
  });

  it("插件卡按 typeId 判重，不同类型互不影响", () => {
    const cards = [buildCard({ kind: "plugin", pluginTypeId: "todo-list" })];
    expect(
      isDuplicateUniqueCard(cards, {
        kind: "plugin",
        pluginTypeId: "todo-list",
        unique: true,
      }),
    ).toBe(true);
    expect(
      isDuplicateUniqueCard(cards, {
        kind: "plugin",
        pluginTypeId: "clipboard-history",
        unique: true,
      }),
    ).toBe(false);
  });
});
