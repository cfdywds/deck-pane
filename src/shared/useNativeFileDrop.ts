// 窗口级 Tauri 原生外部文件/目录拖拽分发 Hook（解决 WebView2 拦截系统拖放导致 DOM onDrop 拿不到路径与文件夹的问题）
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect } from "react";
import { classifyDroppedPaths } from "./ipc";
import type { DroppedPathItem } from "./ipc";
import { isTauriRuntime } from "./ipc";

export const NATIVE_DRAG_HOVER_EVENT = "td:native-drag-hover";
export const NATIVE_FILE_DROP_EVENT = "td:native-file-drop";

export interface NativeDragHoverDetail {
  cardId: string | null;
}

export interface NativeFileDropDetail {
  cardId: string;
  items: DroppedPathItem[];
}

/**
 * 将 Tauri 原生拖放物理坐标映射到命中的卡片 ID
 */
function resolveCardIdAtPhysicalPos(pos: { x: number; y: number }): string | null {
  const dpr = window.devicePixelRatio || 1;
  const lx = pos.x / dpr;
  const ly = pos.y / dpr;
  const el = document.elementFromPoint(lx, ly);
  const cardEl = el?.closest<HTMLElement>("[data-card-id]");
  return cardEl?.dataset.cardId ?? null;
}

/**
 * 在 DesktopApp / DrawerApp 挂载：接管系统文件/目录拖放并按坐标派发到对应卡片
 */
export function useNativeFileDrop(): void {
  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }

    let active = true;
    const win = getCurrentWindow();

    const dispatchHover = (cardId: string | null) => {
      window.dispatchEvent(
        new CustomEvent<NativeDragHoverDetail>(NATIVE_DRAG_HOVER_EVENT, {
          detail: { cardId },
        }),
      );
    };

    const unlistenPromise = win.onDragDropEvent((event) => {
      if (!active) {
        return;
      }
      const payload = event.payload;
      if (payload.type === "enter" || payload.type === "over") {
        dispatchHover(resolveCardIdAtPhysicalPos(payload.position));
        return;
      }
      if (payload.type === "leave") {
        dispatchHover(null);
        return;
      }
      if (payload.type === "drop") {
        const cardId = resolveCardIdAtPhysicalPos(payload.position);
        dispatchHover(null);
        if (!cardId || !payload.paths || payload.paths.length === 0) {
          return;
        }
        void classifyDroppedPaths(payload.paths).then((items) => {
          if (!active || items.length === 0) {
            return;
          }
          window.dispatchEvent(
            new CustomEvent<NativeFileDropDetail>(NATIVE_FILE_DROP_EVENT, {
              detail: { cardId, items },
            }),
          );
        });
      }
    });

    return () => {
      active = false;
      dispatchHover(null);
      void unlistenPromise.then((unsub) => unsub());
    };
  }, []);
}
