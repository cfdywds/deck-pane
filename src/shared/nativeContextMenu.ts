// Windows 原生鼠标右键菜单前端桥接、主题化右键菜单总线与非输入区默认菜单抑制守卫
import { showNativeContextMenu } from "./ipc";
import type {
  ContextMenuAction,
  NativeContextMenuResult,
  RenameLocalPathResult,
} from "./ipc";
import type { CardItem } from "./types";

/** 允许放行原生文本编辑右键菜单的 input 类型黑名单（非文本输入控件不放行） */
const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** 支持「以管理员身份运行」的可执行/脚本扩展名（与后端保持一致） */
const RUN_AS_ADMIN_EXTS = new Set(["exe", "bat", "cmd", "ps1", "msi", "lnk"]);

export interface CustomContextMenuAction {
  id: string;
  label: string;
  shortcut?: string;
  icon?:
    | "open"
    | "copy"
    | "link"
    | "remove"
    | "shield"
    | "terminal"
    | "folder-plus"
    | "file-plus"
    | "file-text"
    | "archive"
    | "refresh"
    | "folder-open"
    | "sort"
    | "eye"
    | "star"
    | "trash"
    | "check-square";
  danger?: boolean;
  primary?: boolean;
  onSelect: () => void | Promise<void>;
  feedbackText?: string;
}

export type DeckContextMenuRequest =
  | {
      kind: "local-path";
      path: string;
      x: number;
      y: number;
      isDir: boolean;
      title?: string;
      iconDataUrl?: string | null;
      /** 本地图标缓存文件名，经 `tdicon` 协议按需加载（优先于 iconDataUrl） */
      iconCacheKey?: string | null;
      /** 最后修改时间（Unix 毫秒时间戳，供菜单头部展示修改日期） */
      modifiedAtMs?: number | null;
      /** 文件大小（字节，供菜单头部展示大小） */
      sizeBytes?: number | null;
      shiftKey?: boolean;
      onRemove?: () => void;
      onRenamed?: (result: RenameLocalPathResult) => void;
      onExecuted?: (action?: ContextMenuAction | "moreOptions" | "rename") => void;
      onError?: (err: unknown) => void;
    }
  | {
      kind: "custom";
      title: string;
      subtitle?: string;
      badge?: string;
      iconKind?: "url" | "vault" | "note" | "folder" | "image" | "clipboard";
      /** 自定义菜单头部可选预览缩略图地址（如剪贴板图片） */
      previewImageSrc?: string;
      x: number;
      y: number;
      actions: CustomContextMenuAction[];
      /** 菜单被关闭或被新菜单替换时触发（用于沙箱右键菜单 RPC 清理） */
      onDismiss?: () => void;
    };

type ContextMenuHostListener = (req: DeckContextMenuRequest | null) => void;

let openMenuDepth = 0;
let deckMenuOpen = false;
let nativeDragOutActive = false;
let lastNativeDragOutEndedAt = 0;
const hostListeners = new Set<ContextMenuHostListener>();

function syncMenuOpenAttr() {
  if (!document.documentElement) {
    return;
  }
  if (openMenuDepth > 0 || deckMenuOpen || nativeDragOutActive) {
    document.documentElement.dataset.nativeContextMenuOpen = "true";
  } else {
    delete document.documentElement.dataset.nativeContextMenuOpen;
  }
}

/**
 * 同步当前主题化右键菜单是否处于打开状态（供抽屉防失焦自动隐藏检查）
 */
export function setDeckContextMenuOpenState(open: boolean): void {
  deckMenuOpen = open;
  syncMenuOpenAttr();
}

/**
 * 同步当前是否正处于原生文件拖出复制会话（防止拖出期间侧边抽屉因失焦立即收起，并跨多张桌面卡片共享状态）
 */
export function setNativeDragOutActive(active: boolean): void {
  if (nativeDragOutActive && !active) {
    lastNativeDragOutEndedAt = Date.now();
  }
  nativeDragOutActive = active;
  syncMenuOpenAttr();
}

/**
 * 查询当前是否正处于原生文件拖出复制会话（跨多卡片实例共享）
 */
export function isNativeDragOutActive(): boolean {
  return nativeDragOutActive;
}

/**
 * 获取最近一次原生文件拖出复制结束的时间戳（Unix ms），用于多卡片共享自落回冷却窗
 */
export function getLastNativeDragOutEndedAt(): number {
  return lastNativeDragOutEndedAt;
}

/**
 * 注册主题化右键菜单宿主监听（DesktopApp / DrawerApp 各自挂载后生效）
 */
export function registerContextMenuHost(
  listener: ContextMenuHostListener,
): () => void {
  hostListeners.add(listener);
  return () => {
    hostListeners.delete(listener);
    if (hostListeners.size === 0) {
      setDeckContextMenuOpenState(false);
    }
  };
}

/**
 * 主动关闭当前已打开的主题化右键菜单
 */
export function closeDeckContextMenu(): void {
  setDeckContextMenuOpenState(false);
  for (const listener of hostListeners) {
    listener(null);
  }
}

/**
 * 判断本地路径是否支持「以管理员身份运行」菜单项
 */
export function supportsRunAsAdminPath(path: string, isDir: boolean): boolean {
  if (isDir) {
    return false;
  }
  const clean = path.trim().replace(/[\\/]+$/, "");
  const dotIdx = clean.lastIndexOf(".");
  const sepIdx = Math.max(clean.lastIndexOf("\\"), clean.lastIndexOf("/"));
  if (dotIdx <= sepIdx || dotIdx < 0) {
    return false;
  }
  const ext = clean.slice(dotIdx + 1).toLowerCase();
  return RUN_AS_ADMIN_EXTS.has(ext);
}

/**
 * 解析路径的文件名、父级目录和扩展名信息用于右键菜单头部展示
 */
export function parseContextPathMeta(path: string): {
  fileName: string;
  parentDir: string;
  extension: string;
} {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  if (!trimmed) {
    return { fileName: path, parentDir: "", extension: "" };
  }
  // 盘符根目录（如 C:）保留反斜杠
  if (/^[a-zA-Z]:$/.test(trimmed)) {
    return { fileName: `${trimmed}\\`, parentDir: "本地磁盘", extension: "" };
  }
  const lastSep = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  const fileName = lastSep >= 0 ? trimmed.slice(lastSep + 1) : trimmed;
  const parentRaw = lastSep >= 0 ? trimmed.slice(0, lastSep) : "";
  const parentDir = /^[a-zA-Z]:$/.test(parentRaw) ? `${parentRaw}\\` : parentRaw;
  const dotIdx = fileName.lastIndexOf(".");
  const extension = dotIdx > 0 ? fileName.slice(dotIdx + 1).toUpperCase() : "";
  return { fileName, parentDir, extension };
}

/** Windows 保留设备名集合（不区分大小写） */
const WINDOWS_RESERVED_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

/**
 * 校验单级 Windows 文件/文件夹名称；合法返回 null，不合法返回面向用户的中文提示
 */
export function validateLocalFileName(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "名称不能为空";
  }
  if (trimmed === "." || trimmed === "..") {
    return "名称不能为 . 或 ..";
  }
  // Windows 文件名不允许以点号或空格结尾（按 raw 校验尾空格，避免被 trim 吞掉）
  if (raw.endsWith(" ") || trimmed.endsWith(".")) {
    return "名称末尾不能包含点号或空格";
  }
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(trimmed)) {
    return '名称不能包含 \\ / : * ? " < > | 等非法字符';
  }
  // 主干去除尾空格再校验设备名，防止 "CON .txt" 绕过 Windows 保留名规则
  const stem = trimmed.split(".")[0].trimEnd().toUpperCase();
  if (WINDOWS_RESERVED_NAMES.has(stem)) {
    return `「${trimmed}」属于系统保留名称`;
  }
  return null;
}

/**
 * 拆分重命名输入框的初始编辑文本、隐藏保护扩展名（如 .lnk/.url）与默认预选结束位置
 */
export function splitEditableFileName(
  fileName: string,
  isDir: boolean,
): {
  editableName: string;
  hiddenExt: string;
  selectionEnd: number;
} {
  if (isDir) {
    return {
      editableName: fileName,
      hiddenExt: "",
      selectionEnd: fileName.length,
    };
  }
  const lower = fileName.toLowerCase();
  if (
    (lower.endsWith(".lnk") || lower.endsWith(".url")) &&
    fileName.length > 4
  ) {
    const editableName = fileName.slice(0, -4);
    return {
      editableName,
      hiddenExt: fileName.slice(-4),
      selectionEnd: editableName.length,
    };
  }
  const dotIdx = fileName.lastIndexOf(".");
  if (dotIdx > 0 && dotIdx < fileName.length - 1) {
    return {
      editableName: fileName,
      hiddenExt: "",
      selectionEnd: dotIdx,
    };
  }
  return {
    editableName: fileName,
    hiddenExt: "",
    selectionEnd: fileName.length,
  };
}

/**
 * 判断当前是否正有原生 Shell 右键菜单或主题化右键菜单处于打开状态（供抽屉防失焦自动隐藏检查）
 */
export function isNativeContextMenuOpen(): boolean {
  return (
    openMenuDepth > 0 ||
    deckMenuOpen ||
    nativeDragOutActive ||
    document.documentElement?.dataset.nativeContextMenuOpen === "true"
  );
}

/**
 * 判断右键触发目标是否位于文本可编辑控件内或存在选中文本（此类场景保留系统原生文本编辑菜单）
 */
export function isEditableOrSelectedContext(target: EventTarget | null): boolean {
  if (target instanceof HTMLElement) {
    const editableAncestor = target.closest(
      'textarea, input, [contenteditable=""], [contenteditable="true"]',
    );
    if (editableAncestor instanceof HTMLTextAreaElement) {
      return true;
    }
    if (editableAncestor instanceof HTMLInputElement) {
      const inputType = (editableAncestor.type || "text").toLowerCase();
      if (!NON_TEXT_INPUT_TYPES.has(inputType)) {
        return true;
      }
    }
    if (
      editableAncestor instanceof HTMLElement &&
      editableAncestor.isContentEditable
    ) {
      return true;
    }
  }

  const selection = window.getSelection?.();
  return Boolean(selection && selection.toString().trim().length > 0);
}

/**
 * 提取卡片条目对应的本地文件或目录路径（网址/随笔/保险箱条目返回 null）
 */
export function resolveCardItemLocalPath(item: CardItem): string | null {
  if (item.type === "tool") {
    const path = item.toolConfig?.path ?? item.targetPath ?? "";
    return path.trim() ? path.trim() : null;
  }
  if (item.type === "folder" || item.type === "file") {
    const path = item.targetPath ?? "";
    return path.trim() ? path.trim() : null;
  }
  return null;
}

/**
 * 在当前光标位置弹出指定本地文件/目录的 Windows 原生 Shell 右键菜单，并维护抽屉防隐藏标记
 */
export async function openNativeShellContextMenu(
  path: string,
  options?: { extended?: boolean },
): Promise<NativeContextMenuResult> {
  const trimmed = path.trim();
  if (!trimmed) {
    return { invoked: false };
  }

  openMenuDepth += 1;
  syncMenuOpenAttr();
  try {
    return await showNativeContextMenu(trimmed, options?.extended ?? false);
  } finally {
    openMenuDepth = Math.max(0, openMenuDepth - 1);
    syncMenuOpenAttr();
  }
}

/**
 * 打开 Deck Pane 主题化右键菜单；Shift+右键或未挂载宿主时自动回退至 Windows 原生 Shell 菜单
 */
export function openDeckContextMenu(req: DeckContextMenuRequest): void {
  if (req.kind === "local-path" && req.shiftKey) {
    closeDeckContextMenu();
    void openNativeShellContextMenu(req.path, { extended: true })
      .then((res) => {
        if (res.invoked) {
          req.onExecuted?.("moreOptions");
        }
      })
      .catch((err) => {
        req.onError?.(err);
      });
    return;
  }

  const listeners = Array.from(hostListeners);
  if (listeners.length > 0) {
    setDeckContextMenuOpenState(true);
    const activeListener = listeners[listeners.length - 1];
    activeListener(req);
    return;
  }

  if (req.kind === "local-path") {
    void openNativeShellContextMenu(req.path, { extended: false })
      .then((res) => {
        if (res.invoked) {
          req.onExecuted?.("open");
        }
      })
      .catch((err) => {
        req.onError?.(err);
      });
  }
}

/**
 * 注册全局右键守卫：放行输入框与选中文本的原生编辑菜单，抑制其余区域的 WebView2 网页默认菜单
 */
export function installNativeContextMenuGuard(): () => void {
  const handleContextMenu = (event: MouseEvent) => {
    if (event.defaultPrevented) {
      return;
    }
    if (isEditableOrSelectedContext(event.target)) {
      return;
    }
    event.preventDefault();
  };

  window.addEventListener("contextmenu", handleContextMenu);
  return () => {
    window.removeEventListener("contextmenu", handleContextMenu);
  };
}
