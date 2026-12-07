// 高性能 O(1) 磁贴与条目单选协调器：仅切换两个节点的 data-selected 属性，零 React 重渲染、零 MutationObserver 误触发
let activeSelectedEl: HTMLElement | null = null;

/**
 * 获取当前处于选中态的磁贴或条目元素（已断开连接时自动清理引用）
 */
export function getSelectedTileElement(): HTMLElement | null {
  if (activeSelectedEl && !activeSelectedEl.isConnected) {
    activeSelectedEl = null;
  }
  return activeSelectedEl;
}

/**
 * 以 O(1) 复杂度切换单个元素的 data-selected="true" 选中态
 */
export function selectTileElement(el: HTMLElement | null): void {
  if (activeSelectedEl && !activeSelectedEl.isConnected) {
    activeSelectedEl = null;
  }
  if (activeSelectedEl === el) {
    return;
  }
  if (activeSelectedEl) {
    activeSelectedEl.removeAttribute("data-selected");
  }
  activeSelectedEl = el;
  if (el) {
    el.setAttribute("data-selected", "true");
  }
}

/**
 * 清除当前磁贴/条目选中态
 */
export function clearTileSelection(): void {
  selectTileElement(null);
}

/**
 * 安装全局取消选中守卫：点击非磁贴区域或按 Escape 键时立即清除选中态（空闲态零开销）
 */
export function installTileSelectionGuard(): () => void {
  const handleMouseDown = (event: MouseEvent) => {
    if (!activeSelectedEl) {
      return;
    }
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest(
        '[data-selectable-tile="true"], [data-testid="deck-context-menu"]',
      )
    ) {
      return;
    }
    clearTileSelection();
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && activeSelectedEl) {
      clearTileSelection();
    }
  };

  document.addEventListener("mousedown", handleMouseDown);
  document.addEventListener("keydown", handleKeyDown);
  return () => {
    document.removeEventListener("mousedown", handleMouseDown);
    document.removeEventListener("keydown", handleKeyDown);
    clearTileSelection();
  };
}
