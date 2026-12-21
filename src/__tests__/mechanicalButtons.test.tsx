import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MechanicalReelStage } from "../components/MechanicalReelStage";
import type { LoadedPlugin } from "../shared/ipc";
import type { CardInstance } from "../shared/types";

function makeCard(
  id: string,
  title: string,
  pluginTypeId: string,
  extra: Partial<CardInstance> = {},
): CardInstance {
  const builtinKind =
    pluginTypeId === "container"
      ? "container"
      : pluginTypeId === "vault"
        ? "vault"
        : pluginTypeId === "notes"
          ? "notes"
          : pluginTypeId === "mail"
            ? "mail"
            : null;
  return {
    id,
    kind: builtinKind ?? "plugin",
    title,
    pluginTypeId: builtinKind ? undefined : pluginTypeId,
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0, yPct: 0, width: 160, height: 120 },
    drawerOrder: 0,
    ...extra,
  };
}

function makePlugin(id: string, typeId: string, title: string): LoadedPlugin {
  return {
    manifest: {
      apiVersion: "1.0",
      id,
      name: title,
      version: "1.0.0",
      permissions: [],
      contributes: {
        cardTypes: [{ typeId, title, entry: "", defaultSize: { width: 420, height: 320 } }],
      },
    },
    pluginDir: "",
    themes: [],
    source: "builtin",
  };
}

const PLUGINS: LoadedPlugin[] = [
  makePlugin("builtin.desktop-organizer", "desktop-organizer", "桌面快捷整理"),
  makePlugin("builtin.todo", "todo-list", "Todo 待办"),
  makePlugin("builtin.commands", "quick-commands", "快捷命令台"),
];

const BASE_CARDS: CardInstance[] = [
  makeCard("organizer", "桌面快捷整理", "desktop-organizer"),
  makeCard("todo", "Todo 待办", "todo-list"),
  makeCard("commands", "快捷命令台", "quick-commands"),
  makeCard("notes", "随笔速记", "notes"),
  makeCard("mail", "邮箱聚合", "mail"),
];

function renderStage(overrides: Partial<Parameters<typeof MechanicalReelStage>[0]> = {}) {
  const props = {
    cards: BASE_CARDS,
    viewportWidth: 1376,
    viewportHeight: 768,
    plugins: PLUGINS,
    onOpenSettings: vi.fn(),
    onCycleTheme: vi.fn(),
    onOpenGallery: vi.fn(),
    onUpdateCard: vi.fn(),
    onDeleteCard: vi.fn(),
    newCardDialogOpen: false,
    ...overrides,
  };
  const utils = render(<MechanicalReelStage {...props} />);
  return { ...utils, props };
}

function trayIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>(".mr-tray-text-card")].map(
    (el) => el.dataset.cardId ?? "",
  );
}

function stackIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>(".mr-slot-card")].map(
    (el) => el.dataset.cardId ?? "",
  );
}

function focusId(container: HTMLElement): string | null {
  return (
    container.querySelector<HTMLElement>(".mr-slot-card.focus")?.dataset.cardId ?? null
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.useRealTimers();
});

describe("机械卡栈机械按钮", () => {
  it("横杆默认只显示搜索/切换主题/设置三个机械按钮，点击搜索展开输入并可收起", () => {
    const { container, props } = renderStage();
    expect(
      container.querySelector(".mr-search-wrap")?.classList.contains("is-open"),
    ).toBe(false);
    const controls = container.querySelector(".mr-beam-controls")!;
    const buttons = [...controls.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons).toHaveLength(3);
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "搜索卡片或内容",
      "切换主题外观",
      "设置与插件中心",
    ]);
    expect(buttons.every((b) => b.getAttribute("data-hit-region") === "orb")).toBe(true);

    // 切换主题 / 设置直接触发回调
    fireEvent.click(buttons[1]);
    expect(props.onCycleTheme).toHaveBeenCalledTimes(1);
    fireEvent.click(buttons[2]);
    expect(props.onOpenSettings).toHaveBeenCalledTimes(1);

    // 搜索按钮展开输入框并聚焦
    fireEvent.click(buttons[0]);
    const input = container.querySelector<HTMLInputElement>(".mr-search input")!;
    expect(input).toBeTruthy();
    expect(
      container.querySelector(".mr-beam-controls")?.classList.contains("is-hidden"),
    ).toBe(true);
    expect(document.activeElement).toBe(input);

    // Esc 收起并恢复横杆三按钮
    fireEvent.keyDown(input, { key: "Escape" });
    expect(
      container.querySelector(".mr-search-wrap")?.classList.contains("is-open"),
    ).toBe(false);
    expect(
      container.querySelector(".mr-beam-controls")?.classList.contains("is-hidden"),
    ).toBe(false);
    expect(container.querySelectorAll(".mr-beam-controls button")).toHaveLength(3);

    // 再次展开，点外部收起
    fireEvent.click(
      container.querySelector<HTMLButtonElement>('[aria-label="搜索卡片或内容"]')!,
    );
    expect(container.querySelector(".mr-search input")).toBeTruthy();
    act(() => {
      document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expect(
      container.querySelector(".mr-search-wrap")?.classList.contains("is-open"),
    ).toBe(false);
  });

  it("四处机械按钮按路径/加卡减卡区分，并可开关对应管理浮层", async () => {
    const { container } = renderStage();
    const leftAdd = container.querySelector<HTMLButtonElement>(
      '[aria-label="向左侧托架加卡"]',
    )!;
    const leftRemove = container.querySelector<HTMLButtonElement>(
      '[aria-label="从左侧托架减卡"]',
    )!;
    const rightAdd = container.querySelector<HTMLButtonElement>(
      '[aria-label="向右侧卡栈加卡"]',
    )!;
    const rightRemove = container.querySelector<HTMLButtonElement>(
      '[aria-label="从右侧卡栈减卡"]',
    )!;
    for (const btn of [leftAdd, leftRemove, rightAdd, rightRemove]) {
      expect(btn).toBeTruthy();
      expect(btn.getAttribute("data-hit-region")).toBe("orb");
      expect(btn.getAttribute("data-panel-trigger")).toBeTruthy();
    }
    expect(leftAdd.className).toContain("mr-mech-btn--side");
    expect(leftRemove.className).toContain("mr-mech-btn--side");
    expect(rightAdd.className).toContain("mr-mech-btn--rail");
    expect(rightRemove.className).toContain("mr-mech-btn--rail");
    expect(leftAdd.className).toContain("mr-mech-btn--add");
    expect(leftRemove.className).toContain("mr-mech-btn--remove");
    expect(rightAdd.className).toContain("mr-mech-btn--add");
    expect(rightRemove.className).toContain("mr-mech-btn--remove");

    fireEvent.click(leftAdd);
    let panel = container.querySelector<HTMLElement>(".mr-card-panel")!;
    expect(panel).toBeTruthy();
    expect(panel.getAttribute("data-kind")).toBe("add-left");
    expect(panel.getAttribute("data-hit-region")).toBe("modal");
    expect(panel.textContent).toContain("向左侧托架加卡");

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(container.querySelector(".mr-card-panel")).toBeNull());

    fireEvent.click(rightRemove);
    expect(container.querySelector(".mr-card-panel")?.getAttribute("data-kind")).toBe(
      "remove-right",
    );
    // 点浮层外关闭
    act(() => {
      document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    await waitFor(() => expect(container.querySelector(".mr-card-panel")).toBeNull());

    // 再次点击同一按钮切换关闭
    fireEvent.click(leftAdd);
    expect(container.querySelector(".mr-card-panel")).toBeTruthy();
    fireEvent.click(leftAdd);
    await waitFor(() => expect(container.querySelector(".mr-card-panel")).toBeNull());
  });

  it("左侧加卡浮层：可从右侧加入、满 3 槽选槽位替换、被替换卡移到右侧队尾", async () => {
    const { container } = renderStage();
    expect(trayIds(container)).toEqual(["organizer", "todo", "commands"]);
    expect(stackIds(container)).toEqual(["notes", "mail"]);

    fireEvent.click(container.querySelector('[aria-label="向左侧托架加卡"]')!);
    const panel = container.querySelector<HTMLElement>(".mr-card-panel")!;
    expect(panel.textContent).toContain("从右侧卡栈移入");
    expect(panel.textContent).toContain("随笔速记");
    expect(panel.textContent).toContain("已隐藏卡片");
    // 满 3 槽时出现槽位选择，默认选中下
    const slotRow = panel.querySelector(".mr-panel-slots")!;
    expect(slotRow).toBeTruthy();
    expect(slotRow.querySelector(".is-selected")?.textContent).toContain("下");

    // 选择“中”槽位，加入“随笔速记”
    fireEvent.click(within(panel).getByRole("button", { name: "中" }));
    const notesRow = within(panel)
      .getByText("随笔速记")
      .closest(".mr-panel-row") as HTMLElement;
    fireEvent.click(within(notesRow).getByRole("button", { name: "＋ 加入左侧" }));
    expect(trayIds(container)).toEqual(["organizer", "notes", "commands"]);
    expect(stackIds(container)).toEqual(["mail", "todo"]);
    await waitFor(() => expect(container.querySelector(".mr-card-panel")).toBeNull());
  });

  it("右侧加卡浮层：把左侧卡片移到右侧队尾并成为焦点", () => {
    const { container } = renderStage();
    fireEvent.click(container.querySelector('[aria-label="向右侧卡栈加卡"]')!);
    const panel = container.querySelector<HTMLElement>(".mr-card-panel")!;
    expect(panel.textContent).toContain("从左侧托架移入");
    const organizerRow = within(panel)
      .getByText("桌面快捷整理")
      .closest(".mr-panel-row") as HTMLElement;
    fireEvent.click(within(organizerRow).getByRole("button", { name: "＋ 加入右侧" }));
    expect(trayIds(container)).toEqual(["todo", "commands"]);
    expect(stackIds(container)).toContain("organizer");
    expect(focusId(container)).toBe("organizer");
  });

  it("左侧减卡：行内移到右侧、隐藏与删除均需行内二次确认", async () => {
    const { container, props } = renderStage();
    fireEvent.click(container.querySelector('[aria-label="从左侧托架减卡"]')!);
    let panel = container.querySelector<HTMLElement>(".mr-card-panel")!;
    expect(panel.textContent).toContain("从左侧托架减卡");
    const todoRow = within(panel).getByText("Todo 待办").closest(".mr-panel-row")!;
    fireEvent.click(within(todoRow as HTMLElement).getByRole("button", { name: "移到右侧" }));
    expect(trayIds(container)).toEqual(["organizer", "commands"]);
    expect(stackIds(container)).toContain("todo");
    await waitFor(() => expect(container.querySelector(".mr-card-panel")).toBeNull());

    // 隐藏二次确认
    fireEvent.click(container.querySelector('[aria-label="从左侧托架减卡"]')!);
    panel = container.querySelector<HTMLElement>(".mr-card-panel")!;
    const orgRow = within(panel).getByText("桌面快捷整理").closest(".mr-panel-row") as HTMLElement;
    fireEvent.click(within(orgRow).getByRole("button", { name: "隐藏" }));
    expect(props.onUpdateCard).not.toHaveBeenCalled();
    fireEvent.click(within(orgRow).getByRole("button", { name: "确认隐藏" }));
    await waitFor(() => expect(props.onUpdateCard).toHaveBeenCalledTimes(1));
    expect((props.onUpdateCard as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({
      id: "organizer",
      hidden: true,
    });
    await waitFor(() => expect(container.querySelector(".mr-card-panel")).toBeNull());

    // 删除二次确认
    fireEvent.click(container.querySelector('[aria-label="从左侧托架减卡"]')!);
    panel = container.querySelector<HTMLElement>(".mr-card-panel")!;
    const cmdRow = within(panel).getByText("快捷命令台").closest(".mr-panel-row") as HTMLElement;
    fireEvent.click(within(cmdRow).getByRole("button", { name: "删除" }));
    expect(props.onDeleteCard).not.toHaveBeenCalled();
    fireEvent.click(within(cmdRow).getByRole("button", { name: "取消" }));
    expect(within(cmdRow).queryByRole("button", { name: "确认删除" })).toBeNull();
    fireEvent.click(within(cmdRow).getByRole("button", { name: "删除" }));
    fireEvent.click(within(cmdRow).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(props.onDeleteCard).toHaveBeenCalledWith("commands"));
  });

  it("右侧减卡：左托架满位时先选替换槽位再移入，空栈时按钮禁用", async () => {
    const cards = BASE_CARDS.filter(
      (c) => c.id !== "notes" && c.id !== "mail",
    );
    const { container, rerender, props } = renderStage({ cards });
    expect(container.querySelector('[aria-label="从右侧卡栈减卡"]')).toBeDisabled();

    rerender(
      <MechanicalReelStage
        cards={BASE_CARDS}
        viewportWidth={1376}
        viewportHeight={768}
        plugins={PLUGINS}
        onOpenSettings={props.onOpenSettings}
        onCycleTheme={props.onCycleTheme}
        onOpenGallery={props.onOpenGallery}
        onUpdateCard={props.onUpdateCard}
        onDeleteCard={props.onDeleteCard}
        newCardDialogOpen={false}
      />,
    );
    fireEvent.click(container.querySelector('[aria-label="从右侧卡栈减卡"]')!);
    const panel = container.querySelector<HTMLElement>(".mr-card-panel")!;
    const notesRow = within(panel).getByText("随笔速记").closest(".mr-panel-row") as HTMLElement;
    fireEvent.click(within(notesRow).getByRole("button", { name: "移到左侧" }));
    expect(panel.querySelector(".mr-panel-slot-prompt")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "中" }));
    expect(trayIds(container)).toEqual(["organizer", "notes", "commands"]);
    expect(stackIds(container)).toContain("todo");
    expect(stackIds(container)).toContain("mail");
    await waitFor(() => expect(container.querySelector(".mr-card-panel")).toBeNull());
  });

  it("隐藏卡片在加卡浮层底部列出并可恢复到对应区域", () => {
    const hidden = makeCard("hidden-note", "旧版便签", "notes", { hidden: true });
    const hidden2 = makeCard("hidden-todo", "旧待办", "todo-list", { hidden: true });
    const { container, rerender, props } = renderStage({
      cards: [...BASE_CARDS, hidden, hidden2],
    });
    expect(trayIds(container)).toEqual(["organizer", "todo", "commands"]);

    fireEvent.click(container.querySelector('[aria-label="向左侧托架加卡"]')!);
    const panel = container.querySelector<HTMLElement>(".mr-card-panel")!;
    expect(panel.textContent).toContain("旧版便签");
    expect(panel.textContent).toContain("旧待办");
    const row = within(panel).getByText("旧版便签").closest(".mr-panel-row") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "恢复到左侧" }));
    expect(props.onUpdateCard).toHaveBeenCalledWith(
      expect.objectContaining({ id: "hidden-note", hidden: false }),
    );
    rerender(
      <MechanicalReelStage
        cards={[BASE_CARDS[0], BASE_CARDS[1], BASE_CARDS[2], BASE_CARDS[3], BASE_CARDS[4], { ...hidden, hidden: false }, hidden2]}
        viewportWidth={1376}
        viewportHeight={768}
        plugins={PLUGINS}
        onOpenSettings={props.onOpenSettings}
        onCycleTheme={props.onCycleTheme}
        onOpenGallery={props.onOpenGallery}
        onUpdateCard={props.onUpdateCard}
        onDeleteCard={props.onDeleteCard}
        newCardDialogOpen={false}
      />,
    );
    // 满位恢复：替换当前选择的默认下槽位（commands 被挤到右侧队尾）
    expect(trayIds(container)).toEqual(["organizer", "todo", "hidden-note"]);
    expect(stackIds(container)).toContain("commands");
  });

  it("新建卡片：浮层入口打开卡片库，新建成功后自动落入目标区域（右侧聚焦）", async () => {
    const { container, rerender, props } = renderStage();
    fireEvent.click(container.querySelector('[aria-label="向右侧卡栈加卡"]')!);
    const panel = container.querySelector<HTMLElement>(".mr-card-panel")!;
    fireEvent.click(within(panel).getByRole("button", { name: /新建卡片/ }));
    expect(props.onOpenGallery).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(container.querySelector(".mr-card-panel")).toBeNull());

    const created = makeCard("new-card", "新卡片", "notes");
    const nextCards = [...BASE_CARDS, created];
    rerender(
      <MechanicalReelStage
        cards={BASE_CARDS}
        viewportWidth={1376}
        viewportHeight={768}
        plugins={PLUGINS}
        onOpenSettings={props.onOpenSettings}
        onCycleTheme={props.onCycleTheme}
        onOpenGallery={props.onOpenGallery}
        onUpdateCard={props.onUpdateCard}
        onDeleteCard={props.onDeleteCard}
        newCardDialogOpen
      />,
    );
    rerender(
      <MechanicalReelStage
        cards={nextCards}
        viewportWidth={1376}
        viewportHeight={768}
        plugins={PLUGINS}
        onOpenSettings={props.onOpenSettings}
        onCycleTheme={props.onCycleTheme}
        onOpenGallery={props.onOpenGallery}
        onUpdateCard={props.onUpdateCard}
        onDeleteCard={props.onDeleteCard}
        newCardDialogOpen={false}
      />,
    );
    expect(stackIds(container)).toContain("new-card");
    expect(focusId(container)).toBe("new-card");
  });

  it("浮层搜索框过滤候选卡片与隐藏卡片", () => {
    const hidden = makeCard("hidden-note", "旧版便签", "notes", { hidden: true });
    const { container } = renderStage({ cards: [...BASE_CARDS, hidden] });
    fireEvent.click(container.querySelector('[aria-label="向左侧托架加卡"]')!);
    const panel = container.querySelector<HTMLElement>(".mr-card-panel")!;
    const searchInput = panel.querySelector<HTMLInputElement>(".mr-panel-search input")!;
    fireEvent.change(searchInput, { target: { value: "随笔" } });
    expect(within(panel).getByText("随笔速记")).toBeTruthy();
    expect(within(panel).queryByText("邮箱聚合")).toBeNull();
    expect(within(panel).queryByText("旧版便签")).toBeNull();
  });

  it("浮层打开期间不触发卡片 hover 预览，也不响应滚轮轮转", () => {
    const { container } = renderStage();
    fireEvent.click(container.querySelector('[aria-label="向左侧托架加卡"]')!);
    expect(container.querySelector(".mr-card-panel")).toBeTruthy();
    const focusBefore = focusId(container);
    const card = container.querySelector<HTMLElement>(".mr-slot-card.focus")!;
    fireEvent.pointerEnter(card);
    expect(container.querySelector(".mr-hover-preview:not(.is-closing)")).toBeNull();
    fireEvent.wheel(window, { deltaY: 120, clientX: 1000 });
    expect(focusId(container)).toBe(focusBefore);
  });

  it("左侧机械按钮位于托架运动层，卡叠按下一张卡顶边裁切内容", () => {
    const { container } = renderStage();
    const leftAdd = container.querySelector<HTMLButtonElement>(
      '[aria-label="向左侧托架加卡"]',
    )!;
    const leftRemove = container.querySelector<HTMLButtonElement>(
      '[aria-label="从左侧托架减卡"]',
    )!;
    expect(leftAdd.closest(".mr-pedal")).toBeTruthy();
    expect(leftAdd.closest(".mr-tray-text-layer")).toBeTruthy();
    expect(leftRemove.closest(".mr-pedal")).toBeTruthy();
    expect(container.querySelector('[aria-label="向右侧卡栈加卡"]')!.closest(".mr-pedal")).toBeNull();

    const slot0 = container.querySelector<HTMLElement>('.mr-free-slot[data-slot="0"]')!;
    const slot1 = container.querySelector<HTMLElement>('.mr-free-slot[data-slot="1"]')!;
    const slot2 = container.querySelector<HTMLElement>('.mr-free-slot[data-slot="2"]')!;
    // slot 0 沿用既有 inset 裁切；slot 1 按第三张卡实测金色外沿顶边生成 polygon 裁切，避免右侧压盖金边
    expect(slot0.style.clipPath).toMatch(/^inset\(0(?:px)? 0(?:px)? 42\.6px 0(?:px)?\)$/);
    expect(slot1.style.clipPath).toBe("polygon(0px 0px, 286px 0px, 286px 157.0px, 0px 175.6px)");
    expect(slot2.style.clipPath).toBe("");
  });

  it("悬停左侧机械按钮不抬起托架、不触发卡片预览，点击一次即可打开加卡浮层", async () => {
    const { container } = renderStage();
    const pedal = container.querySelector<HTMLElement>(".mr-pedal")!;
    const trayCard = container.querySelector<HTMLElement>(".mr-tray-text-card")!;
    const leftAdd = container.querySelector<HTMLButtonElement>(
      '[aria-label="向左侧托架加卡"]',
    )!;
    expect(leftAdd.closest(".mr-tray-text-layer")).toBeTruthy();
    expect(leftAdd.querySelector(".mr-mech-btn-face")).toBeTruthy();

    // 悬停“+”：托架不抬起、不出预览
    fireEvent.pointerEnter(leftAdd);
    expect(pedal.className).not.toContain("is-raised");
    expect(container.querySelector(".mr-hover-preview:not(.is-closing)")).toBeNull();
    // 单击“+”直接打开加卡浮层
    fireEvent.click(leftAdd);
    expect(container.querySelector(".mr-card-panel")?.textContent).toContain("向左侧托架加卡");
    fireEvent.click(leftAdd);
    fireEvent.pointerLeave(leftAdd);
    await waitFor(() => expect(container.querySelector(".mr-card-panel")).toBeNull());

    // 悬停托架卡片仍抬起 + 出预览；从卡片移到按钮时保持抬起（按钮不随回落下移）
    fireEvent.pointerEnter(trayCard);
    expect(pedal.className).toContain("is-raised");
    expect(container.querySelector(".mr-hover-preview:not(.is-closing)")).toBeTruthy();
    fireEvent.pointerEnter(leftAdd);
    expect(container.querySelector(".mr-hover-preview:not(.is-closing)")).toBeNull();
    expect(pedal.className).toContain("is-raised");
    // 离开托架区域才回落
    fireEvent.pointerLeave(pedal);
    expect(pedal.className).not.toContain("is-raised");
  });

  it("hover 放大预览期间机械按钮保留命中区与可点击性，鼠标进入按钮即收起预览", () => {
    vi.useFakeTimers();
    const { container } = renderStage();
    const focusCard = container.querySelector<HTMLElement>(".mr-slot-card.focus")!;
    const leftAdd = container.querySelector<HTMLButtonElement>(
      '[aria-label="向左侧托架加卡"]',
    )!;
    const rightAdd = container.querySelector<HTMLButtonElement>(
      '[aria-label="向右侧卡栈加卡"]',
    )!;
    const beamSearch = container.querySelector<HTMLButtonElement>(
      '[aria-label="搜索卡片或内容"]',
    )!;
    expect(leftAdd.getAttribute("data-hit-region")).toBe("orb");

    fireEvent.pointerEnter(focusCard);
    expect(container.querySelector(".mr-hover-preview:not(.is-closing)")).toBeTruthy();
    // 预览态下按钮仍保留命中区、不设 tabIndex=-1（可随时点击）
    expect(leftAdd.getAttribute("data-hit-region")).toBe("orb");
    expect(rightAdd.getAttribute("data-hit-region")).toBe("orb");
    expect(beamSearch.getAttribute("data-hit-region")).toBe("orb");
    expect(leftAdd.getAttribute("tabindex")).toBeNull();
    expect(rightAdd.getAttribute("tabindex")).toBeNull();

    // 鼠标进入机械按钮：立即收起预览，按钮可直接点击
    fireEvent.pointerEnter(leftAdd);
    expect(container.querySelector(".mr-hover-preview:not(.is-closing)")).toBeNull();
    fireEvent.click(leftAdd);
    expect(container.querySelector(".mr-card-panel")?.textContent).toContain("向左侧托架加卡");
    fireEvent.click(leftAdd);
    fireEvent.pointerLeave(leftAdd);
    act(() => {
      vi.advanceTimersByTime(200);
    });

    // 重新悬停卡片仍可打开预览，离开后延迟关闭
    fireEvent.pointerEnter(focusCard);
    expect(container.querySelector(".mr-hover-preview:not(.is-closing)")).toBeTruthy();
    fireEvent.pointerLeave(focusCard);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(container.querySelector(".mr-hover-preview:not(.is-closing)")).toBeNull();
    expect(leftAdd.getAttribute("data-hit-region")).toBe("orb");
    expect(rightAdd.getAttribute("data-hit-region")).toBe("orb");
    expect(beamSearch.getAttribute("data-hit-region")).toBe("orb");
  });

  it("托架抬起动画结束后触发一次命中区重报，供窗口校准左侧按钮点击区域", () => {
    vi.useFakeTimers();
    const { container } = renderStage();
    const onResync = vi.fn();
    window.addEventListener("td:resync-hit-regions", onResync);
    const trayCard = container.querySelector<HTMLElement>(".mr-tray-text-card")!;
    try {
      fireEvent.pointerEnter(trayCard);
      expect(container.querySelector(".mr-pedal")?.className).toContain("is-raised");
      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(onResync).toHaveBeenCalled();
      const before = onResync.mock.calls.length;
      fireEvent.transitionEnd(container.querySelector(".mr-tray-text-layer")!, {
        propertyName: "transform",
      });
      expect(onResync.mock.calls.length).toBeGreaterThan(before);
    } finally {
      window.removeEventListener("td:resync-hit-regions", onResync);
    }
  });

  it("浮层关闭先播放退出态：立即移除命中区，延时后卸载", async () => {
    const { container } = renderStage();
    fireEvent.click(container.querySelector('[aria-label="向左侧托架加卡"]')!);
    expect(container.querySelector(".mr-card-panel")?.getAttribute("data-hit-region")).toBe("modal");
    fireEvent.keyDown(window, { key: "Escape" });
    const closing = container.querySelector<HTMLElement>(".mr-card-panel");
    expect(closing).toBeTruthy();
    expect(closing!.classList.contains("is-closing")).toBe(true);
    expect(closing!.getAttribute("data-hit-region")).toBeNull();
    expect(closing!.querySelector("[data-hit-region]")).toBeNull();
    await waitFor(() => expect(container.querySelector(".mr-card-panel")).toBeNull());
  });
});
