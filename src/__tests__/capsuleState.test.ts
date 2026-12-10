import { describe, expect, it } from "vitest";
import { capsuleReducer, initialCapsuleState } from "../components/CapsuleCard";

describe("capture 胶囊状态机", () => {
  it("到点先展开并累计未读", () => {
    const state = capsuleReducer(initialCapsuleState, { type: "due", id: "r1" });
    expect(state.visible).toBe(true);
    expect(state.expanded).toBe(true);
    expect(state.unread).toBe(1);
    expect(state.activeId).toBe("r1");
  });

  it("收起后保留未读角标", () => {
    let state = capsuleReducer(initialCapsuleState, { type: "due", id: "r1" });
    state = capsuleReducer(state, { type: "collapse" });
    expect(state.expanded).toBe(false);
    expect(state.visible).toBe(true);
    expect(state.unread).toBe(1);
  });

  it("处理完最后一条就消隐", () => {
    let state = capsuleReducer(initialCapsuleState, { type: "due", id: "r1" });
    state = capsuleReducer(state, { type: "resolved", id: "r1" });
    expect(state.unread).toBe(0);
    expect(state.visible).toBe(false);
    expect(state.expanded).toBe(false);
  });

  it("多条未读不会互相清零", () => {
    let state = capsuleReducer(initialCapsuleState, { type: "due", id: "r1" });
    state = capsuleReducer(state, { type: "due", id: "r2" });
    state = capsuleReducer(state, { type: "resolved", id: "r1" });
    expect(state.unread).toBe(1);
    expect(state.visible).toBe(true);
  });

  it("sync 同步真实未读数量", () => {
    let state = capsuleReducer(initialCapsuleState, { type: "expand" });
    state = capsuleReducer(state, { type: "sync", unread: 3 });
    expect(state.unread).toBe(3);
    expect(state.visible).toBe(true);
    state = capsuleReducer(state, { type: "sync", unread: 0 });
    expect(state.visible).toBe(false);
  });
});
