// 沙箱插件跨 iframe 宿主浮层（右键菜单、大图灯箱）参数白名单校验与坐标换算
import { resolveClipboardImageSrc } from "./ipc";
import type {
  CustomContextMenuAction,
  DeckContextMenuRequest,
} from "./nativeContextMenu";
import type {
  PluginImagePreviewState,
  PluginPreviewAction,
} from "../components/PluginImagePreviewModal";

const ALLOWED_MENU_ICONS = new Set<NonNullable<CustomContextMenuAction["icon"]>>([
  "open",
  "copy",
  "link",
  "remove",
  "shield",
  "terminal",
  "folder-plus",
  "file-plus",
  "file-text",
  "archive",
  "refresh",
  "folder-open",
  "sort",
  "eye",
  "star",
  "trash",
  "check-square",
]);

const ALLOWED_MENU_ICON_KINDS = new Set<
  NonNullable<Extract<DeckContextMenuRequest, { kind: "custom" }>["iconKind"]>
>(["url", "vault", "note", "folder", "image", "clipboard"]);

const ALLOWED_PREVIEW_ICONS = new Set<NonNullable<PluginPreviewAction["icon"]>>([
  "copy",
  "star",
  "trash",
  "open",
]);

/** 限制插件文本字段长度，避免超长字符串撑爆宿主浮层 */
function trimBoundedText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return undefined;
  }
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
}

/** 仅允许经宿主白名单校验的托管图片协议（tdclip://）或安全位图 Data URL */
function resolveSafePluginImageSrc(params: Record<string, unknown>): string | undefined {
  const raw =
    typeof params.previewImagePath === "string"
      ? params.previewImagePath
      : typeof params.imagePath === "string"
        ? params.imagePath
        : typeof params.previewImageSrc === "string"
          ? params.previewImageSrc
          : typeof params.imageSrc === "string"
            ? params.imageSrc
            : undefined;
  return resolveClipboardImageSrc(raw);
}

/**
 * 校验并构建沙箱插件请求的宿主自定义右键菜单描述符
 */
export function buildPluginContextMenuRequest(
  params: Record<string, unknown>,
  iframeRect: Pick<DOMRect, "left" | "top"> | null,
  onSelectAction: (actionId: string) => void,
  onDismiss: () => void,
): Extract<DeckContextMenuRequest, { kind: "custom" }> {
  const rawActions = Array.isArray(params.actions) ? params.actions : [];
  const actions: CustomContextMenuAction[] = [];
  for (const item of rawActions.slice(0, 24)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const obj = item as Record<string, unknown>;
    const id = trimBoundedText(obj.id, 64);
    const label = trimBoundedText(obj.label, 80);
    if (!id || !label) {
      continue;
    }
    const rawIcon = typeof obj.icon === "string" ? obj.icon : undefined;
    const icon =
      rawIcon &&
      ALLOWED_MENU_ICONS.has(rawIcon as NonNullable<CustomContextMenuAction["icon"]>)
        ? (rawIcon as NonNullable<CustomContextMenuAction["icon"]>)
        : undefined;
    actions.push({
      id,
      label,
      icon,
      primary: Boolean(obj.primary),
      danger: Boolean(obj.danger),
      onSelect: () => onSelectAction(id),
    });
  }
  if (actions.length === 0) {
    throw new Error("右键菜单至少需要一个有效操作项");
  }

  const localX = typeof params.x === "number" && Number.isFinite(params.x) ? params.x : 0;
  const localY = typeof params.y === "number" && Number.isFinite(params.y) ? params.y : 0;
  const x = (iframeRect?.left ?? 0) + localX;
  const y = (iframeRect?.top ?? 0) + localY;

  const rawIconKind = typeof params.iconKind === "string" ? params.iconKind : undefined;
  const iconKind =
    rawIconKind &&
    ALLOWED_MENU_ICON_KINDS.has(
      rawIconKind as NonNullable<
        Extract<DeckContextMenuRequest, { kind: "custom" }>["iconKind"]
      >,
    )
      ? (rawIconKind as NonNullable<
          Extract<DeckContextMenuRequest, { kind: "custom" }>["iconKind"]
        >)
      : undefined;

  return {
    kind: "custom",
    title: trimBoundedText(params.title, 80) ?? "菜单",
    subtitle: trimBoundedText(params.subtitle, 100),
    badge: trimBoundedText(params.badge, 24),
    iconKind,
    previewImageSrc: resolveSafePluginImageSrc(params),
    x,
    y,
    actions,
    onDismiss,
  };
}

/** 解析插件灯箱操作按钮白名单 */
function parsePreviewActions(raw: unknown): PluginPreviewAction[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const actions: PluginPreviewAction[] = [];
  for (const item of raw.slice(0, 8)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const obj = item as Record<string, unknown>;
    const id = trimBoundedText(obj.id, 64);
    const label = trimBoundedText(obj.label, 40);
    if (!id || !label) {
      continue;
    }
    const rawIcon = typeof obj.icon === "string" ? obj.icon : undefined;
    const icon =
      rawIcon &&
      ALLOWED_PREVIEW_ICONS.has(rawIcon as NonNullable<PluginPreviewAction["icon"]>)
        ? (rawIcon as NonNullable<PluginPreviewAction["icon"]>)
        : undefined;
    actions.push({
      id,
      label,
      icon,
      primary: Boolean(obj.primary),
      danger: Boolean(obj.danger),
    });
  }
  return actions;
}

/**
 * 校验并应用沙箱插件发起的全屏图片预览灯箱状态更新（open / update / close）
 */
export function resolvePluginPreviewImageUpdate(
  params: Record<string, unknown>,
  prev: PluginImagePreviewState | null,
): PluginImagePreviewState | null {
  const action = typeof params.action === "string" ? params.action : "open";
  if (action === "close") {
    return null;
  }
  if (action === "update") {
    if (!prev) {
      return null;
    }
    const nextSrc = resolveSafePluginImageSrc(params) ?? prev.imageSrc;
    return {
      imageSrc: nextSrc,
      title: trimBoundedText(params.title, 120) ?? prev.title,
      actions:
        params.actions !== undefined ? parsePreviewActions(params.actions) : prev.actions,
      toast:
        params.toast === null
          ? null
          : params.toast !== undefined
            ? trimBoundedText(params.toast, 80) ?? null
            : prev.toast,
    };
  }
  const imageSrc = resolveSafePluginImageSrc(params);
  if (!imageSrc) {
    throw new Error("无效的图片预览地址（仅允许宿主托管图片或安全位图 Data URL）");
  }
  return {
    imageSrc,
    title: trimBoundedText(params.title, 120) ?? "图片预览",
    actions: parsePreviewActions(params.actions),
    toast: trimBoundedText(params.toast, 80) ?? null,
  };
}
