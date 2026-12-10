// 老版本建出来的提醒板要补 hidden，避免升级后桌面上还挂着一张提醒卡
import { describe, expect, it } from "vitest";
import { normalizeLegacyCards } from "../shared/cardTemplates";
import type { CardInstance } from "../shared/types";

function card(overrides: Partial<CardInstance>): CardInstance {
  return {
    id: "c1",
    kind: "plugin",
    title: "提醒",
    pluginTypeId: "reminder-board",
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 240 },
    drawerOrder: 0,
    ...overrides,
  } as CardInstance;
}

describe("normalizeLegacyCards", () => {
  it("提醒板被强制隐藏，其它卡片不动", () => {
    const result = normalizeLegacyCards([
      card({}),
      card({ id: "c2", pluginTypeId: "todo-list", title: "待办" }),
    ]);
    expect(result[0].hidden).toBe(true);
    expect(result[1].hidden).toBe(false);
  });

  it("已经隐藏的提醒板保持原样", () => {
    const result = normalizeLegacyCards([card({ hidden: true })]);
    expect(result[0].hidden).toBe(true);
  });
});
