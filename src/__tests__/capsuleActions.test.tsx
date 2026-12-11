// 胶囊展开态四个动作按钮：点击必须落到各自回调、且不会冒泡到容器
// （真机 bug：点按钮看起来"没反应"，胶囊反而缩回折叠态）
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CapsuleCard, capsuleReducer, initialCapsuleState } from "../components/CapsuleCard";
import type { ReminderView } from "../shared/ipc";

const item: ReminderView = {
  id: "rem-1",
  producerCardId: "card-todo",
  producerEntryId: "t1",
  title: "测试提醒",
  kind: "once",
  nextFireAt: "2026-12-10T09:00:00+08:00",
  occurrences: [],
} as unknown as ReminderView;

function renderExpanded(handlers: {
  onAct?: (item: ReminderView, action: string, minutes?: number) => void;
  onOpenSource?: (item: ReminderView) => void;
  onCollapse?: () => void;
  onContainerClick?: () => void;
}) {
  const onAct = vi.fn(handlers.onAct ?? (() => {}));
  const onOpenSource = vi.fn(handlers.onOpenSource ?? (() => {}));
  const onCollapse = vi.fn(handlers.onCollapse ?? (() => {}));
  const onContainerClick = vi.fn(handlers.onContainerClick ?? (() => {}));
  render(
    <div onClick={onContainerClick}>
      <CapsuleCard
        items={[item]}
        state={{ ...initialCapsuleState, visible: true, expanded: true, unread: 1 }}
        onExpand={() => {}}
        onCollapse={onCollapse}
        onAct={onAct}
        onOpenSource={onOpenSource}
        onOpenSettings={() => {}}
      />
    </div>,
  );
  return { onAct, onOpenSource, onCollapse, onContainerClick };
}

function clickByTitle(title: string) {
  const button = screen
    .getAllByRole("button")
    .find((node) => node.getAttribute("title") === title);
  if (!button) throw new Error(`找不到按钮：${title}`);
  fireEvent.click(button);
}

describe("胶囊展开态的动作按钮", () => {
  afterEach(() => cleanup());

  it("四个按钮分别触发完成 / 稍后 10 分钟 / 跳过 / 打开来源", () => {
    const { onAct, onOpenSource } = renderExpanded({});
    clickByTitle("完成");
    expect(onAct).toHaveBeenLastCalledWith(item, "done");
    clickByTitle("稍后 10 分钟");
    expect(onAct).toHaveBeenLastCalledWith(item, "snooze", 10);
    clickByTitle("跳过本次");
    expect(onAct).toHaveBeenLastCalledWith(item, "skip");
    clickByTitle("打开来源");
    expect(onOpenSource).toHaveBeenLastCalledWith(item);
  });

  it("点按钮不会触发外层容器的点击处理（不会顺带把胶囊收起）", () => {
    const { onContainerClick, onCollapse } = renderExpanded({});
    clickByTitle("完成");
    // 动作按钮已阻止冒泡：外层容器上的点击处理不应被触发
    expect(onContainerClick).not.toHaveBeenCalled();
    expect(onCollapse).not.toHaveBeenCalled();
  });
});

describe("胶囊状态机：动作后不该缩回折叠态", () => {
  it("稍后/跳过只同步未读数，胶囊保持展开", () => {
    let state = capsuleReducer(initialCapsuleState, { type: "due", id: "rem-1" });
    // 修复后的顺序：不 dispatch resolved，只用 refresh 的真实结果 sync
    state = capsuleReducer(state, { type: "sync", unread: 1 });
    expect(state.visible).toBe(true);
    expect(state.expanded).toBe(true);
  });

  it("完成且仍有其它提醒时同样保持展开", () => {
    let state = capsuleReducer(initialCapsuleState, { type: "due", id: "rem-1" });
    state = capsuleReducer(state, { type: "sync", unread: 2 });
    state = capsuleReducer(state, { type: "resolved", id: "rem-1" });
    state = capsuleReducer(state, { type: "sync", unread: 1 });
    expect(state.visible).toBe(true);
    expect(state.expanded).toBe(true);
  });

  it("旧实现（无条件 resolved 再 sync）会把展开态压掉——这就是真机 bug 的成因", () => {
    let state = capsuleReducer(initialCapsuleState, { type: "due", id: "rem-1" });
    // 只有一条提醒时恰好归零
    state = capsuleReducer(state, { type: "resolved", id: "rem-1" });
    expect(state.expanded).toBe(false);
    // 随后 refresh 把未读数同步回 1，但展开态不回来自动恢复
    state = capsuleReducer(state, { type: "sync", unread: 1 });
    expect(state.visible).toBe(true);
    expect(state.expanded).toBe(false);
  });
});
