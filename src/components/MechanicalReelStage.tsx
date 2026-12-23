// 风格 E · 机械轮转舞台：宿主原生布局（真实卡片数据 → 左侧踏板 + 横轴 + 前后轮缘夹层槽位）
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DragEvent as ReactDragEvent, KeyboardEvent as ReactKeyboardEvent } from "react";

import type { LoadedPlugin } from "../shared/ipc";
import type { CardInstance, DesktopRect, DockEdge } from "../shared/types";
import waterwheelBack from "../assets/mechanical-reel/waterwheel-back.webp";
import waterwheelFront from "../assets/mechanical-reel/waterwheel-front.webp";
import trayClean from "../assets/mechanical-reel/tray-clean.webp";
import ferrisPlate from "../assets/mechanical-reel/ferris-plate.webp";
import filmPlate from "../assets/mechanical-reel/film-plate.webp";
import cardstackPlate from "../assets/mechanical-reel/cardstack-plate.webp";
import cardstackTray from "../assets/mechanical-reel/cardstack-tray.webp";
import cardstackMechanism from "../assets/mechanical-reel/cardstack-mechanism.webp";
import "./MechanicalReelStage.css";
import { CardStackRealCard } from "./CardStackRealCard";
import { isCardApiModalOpen } from "./CardApiModal";

/** 判断桌面端是否存在任意已打开的模态弹窗（统一防止悬停离开舞台时误关弹窗） */
function isAnyDesktopModalOpen(): boolean {
  if (isCardApiModalOpen()) {
    return true;
  }
  return (
    typeof document !== "undefined" &&
    Boolean(document.querySelector('[data-hit-region="modal"]'))
  );
}
import { MechanicalCardPanel } from "./MechanicalCardPanel";
import type { MechanicalPanelKind } from "./MechanicalCardPanel";

export type MechanicalReelVariant = "waterwheel" | "ferris" | "film" | "cardstack";

const VARIANT_STORAGE_KEY = "td_mechanical_reel_variant";
const FOCUS_STORAGE_KEY = "td_mechanical_reel_focus";
const LAYOUT_STORAGE_KEY = "td_mechanical_reel_layout_v1";

// 水车/摩天轮/胶片卷暂时封存隐藏，只暴露卡栈；资产与渲染分支保留，后续可恢复。
const VARIANTS: Array<{ id: MechanicalReelVariant; label: string }> = [
  { id: "cardstack", label: "卡栈" },
];
const DEFAULT_VARIANT: MechanicalReelVariant = "cardstack";

// 水车使用拆分后的前/后轮缘层 + 独立托架；其余三种样式暂时沿用 Stitch 隔离的整板机械材质。
const VARIANT_PLATES: Partial<Record<MechanicalReelVariant, string>> = {
  ferris: ferrisPlate,
  film: filmPlate,
  cardstack: cardstackPlate,
};

interface VariantGeometry {
  /** 轮盘前轮缘中心（设计坐标） */
  cx: number;
  cy: number;
  /** 轮缘卡片弧位半径 */
  rx: number;
  ry: number;
  /** 焦点卡中心相对轮盘中心偏移 */
  focusDx: number;
  focusDy: number;
  /** 邻卡/远卡缩放 */
  neighborScale: number;
  farScale: number;
  /** 随轮周倾斜系数与 3D rotateY 幅度 */
  rotateZFactor: number;
  rotateYFactor: number;
  /** 相邻/远端槽位角度 */
  angles: [number, number];
}

const VARIANT_GEOMETRY: Record<MechanicalReelVariant, VariantGeometry> = {
  // 水车：非焦点卡聚在轮盘右前弧（夹在前后轮缘之间），焦点卡从右前槽位抽出放大
  waterwheel: {
    cx: 920,
    cy: 360,
    rx: 165,
    ry: 190,
    focusDx: 290,
    focusDy: 14,
    neighborScale: 1.28,
    farScale: 1.12,
    rotateZFactor: 0.28,
    rotateYFactor: 18,
    angles: [30, 58],
  },
  ferris: {
    cx: 1030,
    cy: 360,
    rx: 170,
    ry: 240,
    focusDx: 165,
    focusDy: 0,
    neighborScale: 0.95,
    farScale: 0.84,
    rotateZFactor: 0,
    rotateYFactor: 0,
    angles: [30, 60],
  },
  film: {
    cx: 1040,
    cy: 360,
    rx: 190,
    ry: 245,
    focusDx: 170,
    focusDy: 0,
    neighborScale: 0.95,
    farScale: 0.84,
    rotateZFactor: 0.32,
    rotateYFactor: 12,
    angles: [30, 60],
  },
  cardstack: {
    // 按 UI 定稿 stitch3d-cardstack-v1.png 逐像素量取：焦点卡 252×222 居中 (1160, 385)
    cx: 1160,
    cy: 385,
    rx: 0,
    ry: 0,
    focusDx: 0,
    focusDy: 0,
    neighborScale: 0.84,
    farScale: 0.69,
    rotateZFactor: 0,
    rotateYFactor: 0,
    angles: [90, 90],
  },
};

// 左区预设卡：桌面整理 / 待办 / 快捷命令优先进入踏板（UI 稿为 3 槽）。
const TRAY_CAPACITY = 3;
const TRAY_PRIORITY = ["desktop-organizer", "todo-list", "quick-commands"];

// 左区卡槽：与隔离托架资产中三张空白磨砂卡壳一一对齐（设计坐标，围绕卡壳中心旋转 -7°）。
const TRAY_SLOT_GEOM = [
  { left: 122, top: 122, width: 300, height: 200 },
  { left: 151, top: 258, width: 318, height: 200 },
  { left: 190, top: 410, width: 335, height: 205 },
];
const TRAY_TITLE_MAX_WIDTH = [256, 274, 290];
// 卡栈三张左卡卡面位置/尺寸（按 UI 定稿量取，与 cardstack-plate.png 中烘焙卡壳对齐）。
const CARDSTACK_SLOT_GEOM = [
  { left: 140, top: 86, width: 272, height: 222 },
  { left: 140, top: 266, width: 286, height: 220 },
  { left: 170, top: 437, width: 288, height: 223 },
];
const CARDSTACK_TITLE_MAX_WIDTH = [220, 226, 236];
  /** 卡栈槽位统一倾斜角：与 MechanicalReelStage.css
   * `[data-mechanical-reel="cardstack"] .mr-free-slot { transform: rotate(3deg) }` 保持一致 */
  const CARDSTACK_SLOT_TILT_DEG = 3;

  /**
   * 第二张卡实测下一层（第三张卡）烘焙金色外沿顶边（世界坐标两端点，预留约 2px 余量）。
   * 因第三张卡烘焙顶边略向右上翘（约 -0.7°），仅用水平 inset 会在右侧压盖金边；
   * 保持槽位尺寸与 rotate(3deg) 不变，改用局部 polygon 贴边裁切。
   */
  const CARDSTACK_SLOT1_NEXT_GOLD_TOP: [[number, number], [number, number]] = [
    [140, 434],
    [460, 430],
  ];

  function cardstackTrayClipPath(slotIndex: number): string | null {
    if (slotIndex >= CARDSTACK_SLOT_GEOM.length - 1) return null;
    const current = CARDSTACK_SLOT_GEOM[slotIndex];
    const currentCenterX = current.left + current.width / 2;
    const currentCenterY = current.top + current.height / 2;
    const theta = (CARDSTACK_SLOT_TILT_DEG * Math.PI) / 180;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);

    if (slotIndex === 1) {
      const toWorld = (lx: number, ly: number): [number, number] => {
        const sx = lx - current.width / 2;
        const sy = ly - current.height / 2;
        return [currentCenterX + sx * cos - sy * sin, currentCenterY + sx * sin + sy * cos];
      };
      const toLocalY = (wx: number, wy: number): number => {
        const dx = wx - currentCenterX;
        const dy = wy - currentCenterY;
        return -dx * sin + dy * cos + current.height / 2;
      };
      const intersect = (
        p1: [number, number],
        p2: [number, number],
        p3: [number, number],
        p4: [number, number],
      ): [number, number] => {
        const [x1, y1] = p1;
        const [x2, y2] = p2;
        const [x3, y3] = p3;
        const [x4, y4] = p4;
        const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
        const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / denom;
        return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
      };
      const tl = toWorld(0, 0);
      const tr = toWorld(current.width, 0);
      const bl = toWorld(0, current.height);
      const br = toWorld(current.width, current.height);
      const [lineA, lineB] = CARDSTACK_SLOT1_NEXT_GOLD_TOP;
      const cutL = Math.max(0, Math.min(current.height, toLocalY(...intersect(tl, bl, lineA, lineB))));
      const cutR = Math.max(0, Math.min(current.height, toLocalY(...intersect(tr, br, lineA, lineB))));
      return `polygon(0px 0px, ${current.width}px 0px, ${current.width}px ${cutR.toFixed(1)}px, 0px ${cutL.toFixed(1)}px)`;
    }

    const next = CARDSTACK_SLOT_GEOM[slotIndex + 1];
    const nextCenterX = next.left + next.width / 2;
    const nextCenterY = next.top + next.height / 2;
    // 下一张卡顶边中点 (0, -h/2) 经 CSS rotate(θ) 后的世界坐标相对当前槽位中心的偏移
    const dx = nextCenterX + (next.height / 2) * sin - currentCenterX;
    const dy = nextCenterY - (next.height / 2) * cos - currentCenterY;
    // 反向旋转 -θ 换算到当前槽位局部 Y
    const localY = -dx * sin + dy * cos;
    const lineFromTop = current.height / 2 + localY;
    const clipBottom = Math.max(0, Math.min(current.height, current.height - lineFromTop));
    return `inset(0 0 ${clipBottom.toFixed(1)}px 0)`;
  }

const WHEEL_ZONE_START = 690;
const FOCUS_SCALE = 1.65;
const WHEEL_THROTTLE_MS = 110;
/** 离开卡片后保留 hover 预览的宽限时间，允许鼠标跨过间隙移入放大预览 */
const HOVER_CLOSE_DELAY_MS = 320;
/** 源卡 ↔ 放大预览 命中走廊的额外外扩（设计像素），保证跨间隙时 Tauri 窗口不切回鼠标穿透 */
const CORRIDOR_HIT_PAD = 44;
const STAGE_WIDTH = 1376;
const STAGE_HEIGHT = 768;
const STAGE_CENTER_X = STAGE_WIDTH / 2;
const STAGE_CENTER_Y = STAGE_HEIGHT / 2;

/** 放大预览内右键操作弹出的桌面右键菜单（DeckContextMenuHost）是否打开 */
function isDeckContextMenuOpen(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector(
      '[data-testid="deck-context-menu"], [data-testid="deck-context-menu-backdrop"]',
    ),
  );
}

// 卡栈缩略画布：与宿主桌面卡片同构的固定渲染尺寸，再整体 CSS scale 进槽位；
// hover 时用完整尺寸的真实卡片浮层预览，保证内容可读。
const THUMB_CANVAS_WIDTH = 380;
const THUMB_CANVAS_HEIGHT = 320;
const STACK_THUMB_WIDTH = 240;
const STACK_THUMB_HEIGHT = 206;
const EMPTY_PLUGINS: LoadedPlugin[] = [];
const EMPTY_THEME_TOKENS: Record<string, string> = {};

/** 悬停完整卡浮层的设计像素尺寸（按卡片类型选，保证内容可读且不超出 1376×768 舞台） */
function hoverPreviewSize(card: CardInstance): { width: number; height: number } {
  switch (kindKey(card)) {
    case "desktop-organizer":
      return { width: 500, height: 420 };
    case "todo-list":
      return { width: 460, height: 400 };
    case "quick-commands":
      return { width: 460, height: 380 };
    case "container":
      return { width: 460, height: 360 };
    case "mail":
      return { width: 500, height: 420 };
    case "notes":
    case "vault":
      return { width: 400, height: 380 };
    case "pixel-buddy":
      return { width: 440, height: 400 };
    default:
      return { width: 440, height: 380 };
  }
}

interface RealCardRenderContext {
  cards: CardInstance[];
  plugins: LoadedPlugin[];
  enabledPluginIds?: string[];
  dockEdge: DockEdge;
  themeTokens: Record<string, string>;
  layoutLocked: boolean;
  singleClickOpen?: boolean;
}

/** 固定画布渲染真实卡片后整体缩放为槽位缩略图（pointer-events:none / inert 只读视觉层） */
function ScaledCardThumb({
  card,
  ctx,
  width,
  height,
}: {
  card: CardInstance;
  ctx: RealCardRenderContext;
  width: number;
  height: number;
}) {
  const scale = Math.min(width / THUMB_CANVAS_WIDTH, height / THUMB_CANVAS_HEIGHT);
  const scaledWidth = THUMB_CANVAS_WIDTH * scale;
  const scaledHeight = THUMB_CANVAS_HEIGHT * scale;
  return (
    <div
      className="mr-thumb-clip"
      style={{ width: `${scaledWidth.toFixed(2)}px`, height: `${scaledHeight.toFixed(2)}px` }}
      aria-hidden="true"
    >
      <div
        className="mr-thumb-scale"
        style={{
          width: `${THUMB_CANVAS_WIDTH}px`,
          height: `${THUMB_CANVAS_HEIGHT}px`,
          transform: `scale(${scale.toFixed(4)})`,
        }}
      >
        <CardStackRealCard
          card={card}
          cards={ctx.cards}
          plugins={ctx.plugins}
          enabledPluginIds={ctx.enabledPluginIds}
          dockEdge={ctx.dockEdge}
          themeTokens={ctx.themeTokens}
          layoutLocked={ctx.layoutLocked}
          singleClickOpen={ctx.singleClickOpen}
          width={THUMB_CANVAS_WIDTH}
          height={THUMB_CANVAS_HEIGHT}
        />
      </div>
    </div>
  );
}

interface QueueEntry {
  key: string;
  card: CardInstance;
}

interface LiteCard {
  card: CardInstance;
  title: string;
  badge: string;
  lines: LiteLine[];
  checkable: boolean;
}

interface LiteLine {
  text: string;
  done?: boolean;
}

interface StoredLayout {
  tray: string[];
  queue: string[];
}

interface DragState {
  cardId: string;
  from: "tray" | "wheel";
}

interface SearchMatch {
  id: string;
  where: "tray" | "wheel";
  lite: LiteCard;
  summary: string;
}

function kindKey(card: CardInstance): string {
  return card.pluginTypeId ?? card.kind;
}

function kindBadge(card: CardInstance): string {
  const count = card.items.length;
  if (count > 0) {
    return `${count} 项`;
  }
  const key = kindKey(card);
  if (key === "mail") return "邮箱";
  if (key === "notes") return "便签";
  if (key === "desktop-organizer") return "整理";
  return "卡片";
}

function asRecordList(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is Record<string, unknown> =>
      Boolean(entry) && typeof entry === "object" && !Array.isArray(entry),
  );
}

function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 从真实 CardInstance 提取只读摘要行：优先卡片自身 pluginConfig（待办/快捷命令/像素搭子等
 * 内置插件的真实数据），没有配置摘要时回退到 items；都没有时留空显示诚实空态，不伪造内容。
 */
function buildLiteCard(card: CardInstance): LiteCard {
  const key = kindKey(card);
  const config = (card.pluginConfig ?? {}) as Record<string, unknown>;
  let lines: LiteLine[] = [];

  if (key === "todo-list") {
    lines = asRecordList(config.todos)
      .map((entry) => ({ text: readText(entry.text), done: Boolean(entry.done) }))
      .filter((entry) => entry.text.length > 0);
  } else if (key === "quick-commands") {
    lines = asRecordList(config.commands)
      .map((entry) => ({ text: readText(entry.label) || readText(entry.command) }))
      .filter((entry) => entry.text.length > 0);
  } else if (key === "pixel-buddy") {
    const petName = readText(config.petName);
    const petXp = typeof config.petXp === "number" ? config.petXp : null;
    const waterCount = typeof config.petWaterCount === "number" ? config.petWaterCount : null;
    const waterGoal = typeof config.waterGoal === "number" ? config.waterGoal : null;
    if (petName) lines.push({ text: `宠物 · ${petName}` });
    if (petXp !== null) lines.push({ text: `经验值 ${petXp}` });
    if (waterCount !== null && waterGoal !== null) {
      lines.push({ text: `今日喝水 ${waterCount}/${waterGoal}` });
    }
  }

  // 内置插件配置没有摘要时，沿用容器卡/旧数据里的 items（最多 24 条）
  if (lines.length === 0) {
    lines = card.items
      .slice(0, 24)
      .map((item) => ({ text: readText(item.title) }))
      .filter((entry) => entry.text.length > 0);
  }

  return {
    card,
    title: card.title || "未命名卡片",
    badge: kindBadge(card),
    lines,
    checkable: key === "todo-list" || key === "quick-commands" || key === "mail",
  };
}

function liteSearchText(lite: LiteCard): string {
  return [lite.title, lite.badge, ...lite.lines.map((line) => line.text)].join(" ").toLowerCase();
}

function liteEmptyHint(card: CardInstance): string {
  const key = kindKey(card);
  if (key === "notes") return "暂无随笔预览";
  if (key === "mail") return "暂无邮件预览";
  if (key === "vault") return "私密内容已隐藏";
  if (key === "desktop-organizer") return "暂无整理摘要";
  return "暂无内容";
}

/**
 * 卡栈标题字号：按标题估算宽度自适应缩放，避免真实长标题（如「开发工具 & 入口」）
 * 以 36px 折成两行占满卡片、把正文挤出可视区；最短仍允许换行截断兜底。
 */
const CARDSTACK_SLOT_TITLE_WIDTH = 204;
function cardstackTitleSize(title: string): number {
  const units = Array.from(title).reduce((total, ch) => {
    if (ch === " ") return total + 0.3;
    return total + (ch.charCodeAt(0) > 255 ? 1 : 0.56);
  }, 0);
  return Math.max(20, Math.min(32, Math.floor(CARDSTACK_SLOT_TITLE_WIDTH / Math.max(units, 1))));
}

function readStoredLayout(): StoredLayout | null {
  try {
    const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredLayout> | null;
    if (!parsed || !Array.isArray(parsed.tray) || !Array.isArray(parsed.queue)) return null;
    return {
      tray: parsed.tray.filter((id): id is string => typeof id === "string"),
      queue: parsed.queue.filter((id): id is string => typeof id === "string"),
    };
  } catch {
    return null;
  }
}

function readStoredFocusKey(): string | null {
  try {
    return window.localStorage.getItem(FOCUS_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** 解析卡片目录与持久化分区/顺序：保留已存顺序，新卡按预设优先级补位，其余进队尾。 */
function resolveLayout(
  cards: CardInstance[],
  stored: StoredLayout | null,
): {
  trayIds: string[];
  queueIds: string[];
  trayCards: CardInstance[];
  queue: QueueEntry[];
  byId: Map<string, CardInstance>;
} {
  const visible = cards.filter((card) => !card.hidden);
  const byId = new Map(visible.map((card) => [card.id, card]));
  const trayIds: string[] = [];
  const queueIds: string[] = [];
  const placed = new Set<string>();

  if (stored) {
    for (const id of stored.tray) {
      if (byId.has(id) && !placed.has(id) && trayIds.length < TRAY_CAPACITY) {
        trayIds.push(id);
        placed.add(id);
      }
    }
    for (const id of stored.queue) {
      if (byId.has(id) && !placed.has(id)) {
        queueIds.push(id);
        placed.add(id);
      }
    }
  }

  // 预设优先卡补入尚有空位的踏板
  for (const key of TRAY_PRIORITY) {
    if (trayIds.length >= TRAY_CAPACITY) break;
    const found = visible.find((card) => !placed.has(card.id) && kindKey(card) === key);
    if (found) {
      trayIds.push(found.id);
      placed.add(found.id);
    }
  }

  // 首次进入且没有任何预设卡时，先取前几张卡片填满踏板（保持 UI 稿 3 卡构图）
  if (!stored || trayIds.length === 0) {
    for (const card of visible) {
      if (trayIds.length >= TRAY_CAPACITY) break;
      if (!placed.has(card.id)) {
        trayIds.push(card.id);
        placed.add(card.id);
      }
    }
  }

  for (const card of visible) {
    if (!placed.has(card.id)) {
      queueIds.push(card.id);
      placed.add(card.id);
    }
  }

  return {
    trayIds,
    queueIds,
    trayCards: trayIds.map((id) => byId.get(id)!),
    queue: queueIds.map((id) => ({ key: id, card: byId.get(id)! })),
    byId,
  };
}

/** 真实卡片标题可能远长于 UI 稿示例；按字符宽度估算并缩放到卡槽可用宽度，禁止 nowrap 溢出。 */
function TrayTitle({
  title,
  maxWidth,
  maxSize = 48,
}: {
  title: string;
  maxWidth: number;
  maxSize?: number;
}) {
  const units = Array.from(title).reduce((total, ch) => {
    if (ch === " ") return total + 0.3;
    return total + (ch.charCodeAt(0) > 255 ? 1 : 0.56);
  }, 0);
  const size = Math.min(maxSize, Math.max(20, Math.floor(maxWidth / Math.max(units, 1))));
  return <h2 style={{ fontSize: `${size}px` }}>{title}</h2>;
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </svg>
  );
}

function ThemeGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M19.1 4.9l-1.8 1.8M6.7 17.3l-1.8 1.8" />
    </svg>
  );
}

function GearGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3.1" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

function PlusGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function MinusGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M5 12h14" />
    </svg>
  );
}

export interface MechanicalReelStageProps {
  cards: CardInstance[];
  viewportWidth: number;
  viewportHeight: number;
  initialVariant?: MechanicalReelVariant;
  onVariantChange?: (variant: MechanicalReelVariant) => void;
  /** 宿主真实卡片渲染上下文（缩略层 / hover 完整卡复用 CardContent 所需） */
  plugins?: LoadedPlugin[];
  enabledPluginIds?: string[];
  dockEdge?: DockEdge;
  themeTokens?: Record<string, string>;
  layoutLocked?: boolean;
  singleClickOpen?: boolean;
  /** 打开设置与插件中心（搜索条右端齿轮入口） */
  onOpenSettings?: () => void;
  /** 横杆“切换主题外观”按钮 */
  onCycleTheme?: () => void;
  /** 浮层“新建卡片”入口：打开宿主卡片库 */
  onOpenGallery?: () => void;
  /** 宿主卡片库当前是否打开（用于清理未创建即取消的新卡落位） */
  newCardDialogOpen?: boolean;
  /** hover 放大预览中的真实交互回调（与桌面卡片一致，使放大卡内容可点击/编辑） */
  onUpdateCard?: (next: CardInstance) => void;
  onUpdateLayout?: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard?: (cardId: string) => void;
}

export function MechanicalReelStage({
  cards,
  viewportWidth,
  viewportHeight,
  initialVariant,
  onVariantChange,
  plugins = EMPTY_PLUGINS,
  enabledPluginIds,
  dockEdge = "right",
  themeTokens = EMPTY_THEME_TOKENS,
  layoutLocked = true,
  singleClickOpen = false,
  onOpenSettings,
  onCycleTheme,
  onOpenGallery,
  newCardDialogOpen = false,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
}: MechanicalReelStageProps) {
  const [variant, setVariant] = useState<MechanicalReelVariant>(() => {
    if (initialVariant === DEFAULT_VARIANT) return DEFAULT_VARIANT;
    try {
      const stored = window.localStorage.getItem(VARIANT_STORAGE_KEY);
      if (stored === DEFAULT_VARIANT) {
        return stored;
      }
    } catch {
      // localStorage 不可用时使用默认水车。
    }
    return DEFAULT_VARIANT;
  });
  const [storedLayout, setStoredLayout] = useState<StoredLayout | null>(() => readStoredLayout());
  const [focusKey, setFocusKey] = useState<string | null>(() => readStoredFocusKey());
  const [query, setQuery] = useState("");
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [cardPanel, setCardPanel] = useState<MechanicalPanelKind | null>(null);
  const [panelClosing, setPanelClosing] = useState(false);
  const [panelSlot, setPanelSlot] = useState(2);
  const [pendingNewCard, setPendingNewCard] = useState<{
    destination: "left" | "right";
    slotIndex?: number;
  } | null>(null);
  const [highlightKey, setHighlightKey] = useState<string | null>(null);
  const [wheelHover, setWheelHover] = useState(false);
  const [pedalHover, setPedalHover] = useState(false);
  const [pedalFocus, setPedalFocus] = useState(false);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [hoverPreview, setHoverPreview] = useState<{
    cardId: string;
    source: "stack" | "tray";
  } | null>(null);
  // 关闭中的预览保留短暂用于淡出动画；逻辑上的预览状态仍以 hoverPreview=null 为准
  const [closingPreview, setClosingPreview] = useState<{
    cardId: string;
    source: "stack" | "tray";
  } | null>(null);
  // 隐藏/删除卡片的退出动画：先在原区域淡出，延迟后再提交布局/数据
  const [leavingCardIds, setLeavingCardIds] = useState<string[]>([]);
  // 预览打开期间覆盖“源卡 ↔ 放大预览”包围盒的临时命中走廊（仅供 Tauri 命中区上报，不接收事件）
  const [hoverCorridorRect, setHoverCorridorRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchOpenRef = useRef(false);
  searchOpenRef.current = searchOpen;
  const cardPanelRef = useRef<MechanicalPanelKind | null>(null);
  cardPanelRef.current = cardPanel;
  const panelClosingRef = useRef(false);
  panelClosingRef.current = panelClosing;
  const pendingNewCardRef = useRef<typeof pendingNewCard>(null);
  pendingNewCardRef.current = pendingNewCard;
  const previousCardIdsRef = useRef<Set<string>>(new Set(cards.map((card) => card.id)));
  const newCardGalleryOpenedRef = useRef(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const wheelLockRef = useRef(0);
  const highlightTimerRef = useRef<number | null>(null);
  const dropHandledRef = useRef(false);
  const suppressHoverUntilRef = useRef(0);
  const dragStateRef = useRef(false);
  dragStateRef.current = Boolean(dragState);
  const closePreviewTimerRef = useRef<number | null>(null);
  const panelCloseTimerRef = useRef<number | null>(null);
  const previewExitTimerRef = useRef<number | null>(null);
  const leavingTimersRef = useRef<Map<string, number>>(new Map());
  const hoverPreviewRef = useRef(hoverPreview);
  hoverPreviewRef.current = hoverPreview;
  // 预览内卡片弹窗（笔记编辑/保险箱/邮箱等）打开时保持预览不被自动关闭
  const previewModalOpenRef = useRef(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  // 滚轮/方向键切焦点后抑制“卡片滑到静止指针下方”触发的自动 hover，等真实鼠标移动再允许放大
  const suppressHoverUntilPointerMoveRef = useRef(false);
  // 指针位于机械按钮上时抑制卡片 hover 预览（按钮不触发托架抬起，也不被预览禁用）
  const mechButtonHoverRef = useRef(false);

  const cancelClosePreview = useCallback(() => {
    if (closePreviewTimerRef.current !== null) {
      window.clearTimeout(closePreviewTimerRef.current);
      closePreviewTimerRef.current = null;
    }
  }, []);

  const clearHoverPreview = useCallback((force = false) => {
    // 放大预览内打开二级弹窗（含 Portal 出去的 API 面板）或右键菜单时保持预览，直到用户关闭它们
    if (
      !force &&
      (previewModalOpenRef.current || isDeckContextMenuOpen() || isAnyDesktopModalOpen())
    ) {
      return;
    }
    cancelClosePreview();
    previewModalOpenRef.current = false;
    const current = hoverPreviewRef.current;
    if (current) {
      // 保留一个短暂的不可交互副本播放退出淡出；逻辑状态立即清空，避免延长走廊/命中区/预览交互
      setClosingPreview(current);
      if (previewExitTimerRef.current !== null) {
        window.clearTimeout(previewExitTimerRef.current);
      }
      previewExitTimerRef.current = window.setTimeout(() => {
        previewExitTimerRef.current = null;
        setClosingPreview(null);
      }, 150);
    }
    setHoverPreview(null);
  }, [cancelClosePreview]);

  // 新预览打开时立刻清掉仍在淡出的旧预览副本，避免叠影
  useEffect(() => {
    if (!hoverPreview) return;
    if (previewExitTimerRef.current !== null) {
      window.clearTimeout(previewExitTimerRef.current);
      previewExitTimerRef.current = null;
    }
    setClosingPreview(null);
  }, [hoverPreview]);

  // 机械按钮：进入时立即收起 hover 放大预览并抑制重开，确保按钮从预览态可直接点击
  const handleMechButtonPointerEnter = useCallback(() => {
    mechButtonHoverRef.current = true;
    clearHoverPreview();
  }, [clearHoverPreview]);

  const handleMechButtonPointerLeave = useCallback(() => {
    mechButtonHoverRef.current = false;
  }, []);

  const closeCardPanel = useCallback(() => {
    if (!cardPanelRef.current) return;
    if (panelCloseTimerRef.current !== null) return;
    setPanelClosing(true);
    panelCloseTimerRef.current = window.setTimeout(() => {
      panelCloseTimerRef.current = null;
      setCardPanel(null);
      setPanelClosing(false);
    }, 150);
  }, []);

  const openCardPanel = useCallback(
    (kind: MechanicalPanelKind) => {
      clearHoverPreview();
      if (cardPanelRef.current === kind && !panelClosingRef.current) {
        closeCardPanel();
        return;
      }
      if (panelCloseTimerRef.current !== null) {
        window.clearTimeout(panelCloseTimerRef.current);
        panelCloseTimerRef.current = null;
      }
      setPanelClosing(false);
      setSearchOpen(false);
      setQuery("");
      setActiveSearchIndex(0);
      setPanelSlot(2);
      setCardPanel(kind);
    },
    [clearHoverPreview, closeCardPanel],
  );

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setQuery("");
    setActiveSearchIndex(0);
    searchRef.current?.blur();
  }, []);

  const openSearch = useCallback(() => {
    if (panelCloseTimerRef.current !== null) {
      window.clearTimeout(panelCloseTimerRef.current);
      panelCloseTimerRef.current = null;
    }
    setCardPanel(null);
    setPanelClosing(false);
    setSearchOpen(true);
  }, []);

  // 搜索展开后自动聚焦输入框
  useEffect(() => {
    if (searchOpen) {
      searchRef.current?.focus();
    }
  }, [searchOpen]);

  // 浮层/搜索：点击外部或窗口失焦关闭；浮层与搜索互斥
  useEffect(() => {
    if (!cardPanel) return undefined;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(".mr-card-panel")) return;
      if (target?.closest?.("[data-panel-trigger]")) return;
      closeCardPanel();
    };
    const onBlur = () => closeCardPanel();
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [cardPanel, closeCardPanel]);

  useEffect(() => {
    if (!searchOpen) return undefined;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.(".mr-search-wrap")) return;
      if (target?.closest?.("[data-search-trigger]")) return;
      closeSearch();
    };
    const onBlur = () => closeSearch();
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [searchOpen, closeSearch]);

  // hover-intent：离开卡片后保留短暂关闭延迟，让鼠标能跨过间隙移入放大预览；已有计时不重复重置
  const scheduleClosePreview = useCallback(
    (delay = HOVER_CLOSE_DELAY_MS) => {
      if (closePreviewTimerRef.current !== null) return;
      closePreviewTimerRef.current = window.setTimeout(() => {
        closePreviewTimerRef.current = null;
        if (previewModalOpenRef.current || isDeckContextMenuOpen()) return;
        clearHoverPreview();
      }, delay);
    },
    [clearHoverPreview],
  );

  // hover 完整卡预览：焦点切换/开始拖拽/卸载时立即收起并清理定时器，避免浮层残留或遮挡轮转
  useEffect(() => {
    clearHoverPreview();
  }, [focusKey, clearHoverPreview]);
  useEffect(() => {
    if (dragState) clearHoverPreview();
  }, [dragState, clearHoverPreview]);
  useEffect(
    () => () => {
      if (closePreviewTimerRef.current !== null) {
        window.clearTimeout(closePreviewTimerRef.current);
        closePreviewTimerRef.current = null;
      }
      if (previewExitTimerRef.current !== null) {
        window.clearTimeout(previewExitTimerRef.current);
        previewExitTimerRef.current = null;
      }
      if (panelCloseTimerRef.current !== null) {
        window.clearTimeout(panelCloseTimerRef.current);
        panelCloseTimerRef.current = null;
      }
      leavingTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      leavingTimersRef.current.clear();
    },
    [],
  );

  // hover 浮层状态唯一真相兜底：任意时刻只允许一个浮层；
  // 预览自身可进入（pointer-events:auto）：跨间隙进入预览取消关闭；离开舞台/窗口/失焦/Esc/拖拽立即清除。
  useEffect(() => {
    if (variant !== "cardstack") return undefined;
    // 指针是否位于“源卡 ↔ 放大预览”连线包围盒内（与临时命中走廊同源，供 pointermove / 合成 mouseout 共用）
    const isPointInPreviewCorridor = (clientX: number, clientY: number): boolean => {
      const currentPreview = hoverPreviewRef.current;
      if (!currentPreview) return false;
      const previewEl = document.querySelector<HTMLElement>(".mr-hover-preview");
      const sourceSelector =
        currentPreview.source === "tray" ? ".mr-tray-text-card" : ".mr-slot-card";
      const sourceEl =
        Array.from(document.querySelectorAll<HTMLElement>(sourceSelector)).find(
          (node) => node.dataset.cardId === currentPreview.cardId,
        ) ?? null;
      if (!previewEl || !sourceEl) return false;
      const sourceRect = sourceEl.getBoundingClientRect();
      const previewRect = previewEl.getBoundingClientRect();
      if (
        sourceRect.width <= 0 ||
        sourceRect.height <= 0 ||
        previewRect.width <= 0 ||
        previewRect.height <= 0
      ) {
        return false;
      }
      const corridorPad = 36;
      const left = Math.min(sourceRect.left, previewRect.left) - corridorPad;
      const right = Math.max(sourceRect.right, previewRect.right) + corridorPad;
      const top = Math.min(sourceRect.top, previewRect.top) - corridorPad;
      const bottom = Math.max(sourceRect.bottom, previewRect.bottom) + corridorPad;
      return clientX >= left && clientX <= right && clientY >= top && clientY <= bottom;
    };
    const onPointerMove = (event: PointerEvent) => {
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      if (dragStateRef.current) {
        clearHoverPreview();
        return;
      }
      if (cardPanelRef.current || searchOpenRef.current) {
        cancelClosePreview();
        return;
      }
      if (previewModalOpenRef.current) {
        cancelClosePreview();
        return;
      }
      // 放大卡内右键菜单（fixed 遮罩接管指针）或 API 面板打开期间保持预览，不把遮罩当成指针离开
      if (isDeckContextMenuOpen() || isAnyDesktopModalOpen()) {
        cancelClosePreview();
        return;
      }
      const target = event.target as HTMLElement | null;
      // 指针在机械按钮上：不保留/不恢复 hover 放大预览，保证按钮可直接点击
      if (target?.closest?.(".mr-mech-btn")) {
        clearHoverPreview();
        return;
      }
      suppressHoverUntilPointerMoveRef.current = false;
      if (target?.closest?.(".mr-hover-preview")) {
        cancelClosePreview();
        return;
      }
      const candidateEl = target?.closest?.(
        ".mr-slot-card, .mr-tray-text-card",
      ) as HTMLElement | null;
      // 右侧卡栈只允许焦点（中间）卡触发放大预览；相邻/远端模糊卡只参与点击换焦点
      const cardEl =
        candidateEl?.classList.contains("mr-slot-card") &&
        !candidateEl.classList.contains("focus")
          ? null
          : candidateEl;
      const cardId = cardEl?.dataset?.cardId;
      if (cardEl && cardId && cardEl.closest(".mr-stage")) {
        cancelClosePreview();
        const source: "stack" | "tray" = cardEl.classList.contains("mr-tray-text-card")
          ? "tray"
          : "stack";
        setHoverPreview((current) =>
          current && current.cardId === cardId && current.source === source
            ? current
            : { cardId, source },
        );
        return;
      }
      // 指针位于舞台内但不在卡片/预览上：给 hover-intent 宽限（可能正跨向放大预览）；离开舞台立即清除
      // 注意空白区下层容器已 pointer-events:none，事件 target 会落到舞台外层的 main/body，必须按舞台矩形判断是否仍在舞台内
      const stageRect = stageRef.current?.getBoundingClientRect();
      const hasStageRect = Boolean(stageRect && stageRect.width > 0 && stageRect.height > 0);
      const insideStage = hasStageRect
        ? event.clientX >= stageRect!.left &&
          event.clientX <= stageRect!.right &&
          event.clientY >= stageRect!.top &&
          event.clientY <= stageRect!.bottom
        : Boolean(target?.closest?.(".mechanical-reel"));
      if (!insideStage) {
        clearHoverPreview();
        return;
      }
      // 跨向居中放大预览的路径宽限：指针位于“源卡 ↔ 放大预览”的连线包围盒内时一直保持预览，
      // 即使从右卡栈慢速移向舞台中央/从左托架跨间隙移入预览也不会中途提前消失。
      if (isPointInPreviewCorridor(event.clientX, event.clientY)) {
        cancelClosePreview();
        return;
      }
      scheduleClosePreview();
    };
    const onDocumentPointerLeave = (event: PointerEvent) => {
      // 只有真正离开文档/舞台根节点时才全局清除；卡片自身的 pointerleave 走各自 handler
      if (
        event.target === document ||
        event.target === document.documentElement ||
        event.target === document.body
      ) {
        clearHoverPreview();
      }
    };
    const onMouseOut = (event: MouseEvent) => {
      // 指针直接移出窗口（无 relatedTarget）时兜底清除；
      // 但窗口因空白区穿透切换会产生 relatedTarget=null 的合成 mouseout，指针仍在走廊内时不能误清预览
      if (cardPanelRef.current || searchOpenRef.current) return;
      if (previewModalOpenRef.current || isDeckContextMenuOpen() || isAnyDesktopModalOpen()) return;
      if (!event.relatedTarget && !isPointInPreviewCorridor(event.clientX, event.clientY)) {
        clearHoverPreview();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (cardPanelRef.current) {
        if (event.key === "Escape") closeCardPanel();
        return;
      }
      if (searchOpenRef.current) return;
      if (previewModalOpenRef.current || isDeckContextMenuOpen() || isAnyDesktopModalOpen()) return;
      if (event.key === "Escape") {
        clearHoverPreview();
      }
    };
    const onWindowBlur = () => {
      if (cardPanelRef.current || searchOpenRef.current) return;
      if (previewModalOpenRef.current || isDeckContextMenuOpen() || isAnyDesktopModalOpen()) return;
      // 点击放大卡内的插件 iframe 时焦点会从父文档切换到 iframe，WebView 会派发 window blur；
      // 此时指针仍停在放大卡/走廊内，不能把 preview 当成“窗口失焦”清掉。
      const pointer = lastPointerRef.current;
      if (
        hoverPreviewRef.current &&
        pointer &&
        isPointInPreviewCorridor(pointer.x, pointer.y)
      ) {
        return;
      }
      clearHoverPreview();
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onWindowBlur);
    document.addEventListener("pointerleave", onDocumentPointerLeave);
    document.addEventListener("mouseout", onMouseOut);
    const onVisibilityChange = () => clearHoverPreview();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("pointerleave", onDocumentPointerLeave);
      document.removeEventListener("mouseout", onMouseOut);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [
    variant,
    cancelClosePreview,
    clearHoverPreview,
    scheduleClosePreview,
    closeCardPanel,
  ]);

  const layout = useMemo(() => resolveLayout(cards, storedLayout), [cards, storedLayout]);
  const queue = layout.queue;

  // 焦点卡必须落在轮转队列内；队列为空时保持为空。
  useEffect(() => {
    if (!focusKey || !queue.some((entry) => entry.key === focusKey)) {
      setFocusKey(queue[0]?.key ?? null);
    }
  }, [queue, focusKey]);

  useEffect(() => {
    if (!focusKey) return;
    try {
      window.localStorage.setItem(FOCUS_STORAGE_KEY, focusKey);
    } catch {
      // 忽略持久化失败。
    }
  }, [focusKey]);

  // 分区/顺序持久化
  useEffect(() => {
    try {
      const payload: StoredLayout = { tray: layout.trayIds, queue: layout.queueIds };
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // 忽略持久化失败。
    }
  }, [layout.trayIds, layout.queueIds]);

  // 设置窗口恢复机械卡栈布局快照后，桌面窗口实时重读托盘/队列与焦点
  useEffect(() => {
    const reload = () => {
      setStoredLayout(readStoredLayout());
      setFocusKey(readStoredFocusKey());
    };
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === null ||
        event.key === LAYOUT_STORAGE_KEY ||
        event.key === FOCUS_STORAGE_KEY
      ) {
        reload();
      }
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("td-mechanical-reel-layout-restored", reload);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("td-mechanical-reel-layout-restored", reload);
    };
  }, []);

  useEffect(
    () => () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    },
    [],
  );

  const flashHighlight = useCallback((id: string) => {
    setHighlightKey(id);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightKey((current) => (current === id ? null : current));
      highlightTimerRef.current = null;
    }, 1800);
  }, []);

  const showHoverPreview = useCallback(
    (cardId: string, source: "stack" | "tray") => {
      if (dragStateRef.current) return;
      if (cardPanelRef.current || searchOpenRef.current) return;
      if (suppressHoverUntilPointerMoveRef.current) return;
      if (mechButtonHoverRef.current) return;
      cancelClosePreview();
      setHoverPreview((current) =>
        current && current.cardId === cardId && current.source === source
          ? current
          : { cardId, source },
      );
    },
    [cancelClosePreview],
  );

  // 卡片自身 pointerleave 才调度关闭：若当前浮层已被另一张卡替换（跨区快速切换/迟到事件），不误清
  const scheduleCloseForCard = (cardId: string, source: "stack" | "tray") => {
    const current = hoverPreviewRef.current;
    if (current && current.cardId === cardId && current.source === source) {
      scheduleClosePreview();
    }
  };

  const selectVariant = (next: MechanicalReelVariant) => {
    if (next !== DEFAULT_VARIANT) return;
    setVariant(next);
    try {
      window.localStorage.setItem(VARIANT_STORAGE_KEY, next);
    } catch {
      // 忽略持久化失败。
    }
    onVariantChange?.(next);
  };

  const rotateFocus = useCallback(
    (direction: 1 | -1) => {
      if (queue.length < 2) return;
      const current = queue.findIndex((entry) => entry.key === focusKey);
      const base = current >= 0 ? current : 0;
      const next = queue[(base + direction + queue.length) % queue.length];
      suppressHoverUntilPointerMoveRef.current = true;
      clearHoverPreview();
      setFocusKey(next.key);
    },
    [queue, focusKey, clearHoverPreview],
  );

  // 搜索：覆盖踏板与轮转队列，返回标题/摘要；选中后聚焦卡片并短暂高亮。
  const normalizedQuery = query.trim().toLowerCase();
  const searchMatches = useMemo<SearchMatch[]>(() => {
    if (!normalizedQuery) return [];
    const all: Array<{ card: CardInstance; where: "tray" | "wheel" }> = [
      ...layout.trayCards.map((card) => ({ card, where: "tray" as const })),
      ...layout.queue.map((entry) => ({ card: entry.card, where: "wheel" as const })),
    ];
    const hits: SearchMatch[] = [];
    for (const { card, where } of all) {
      const lite = buildLiteCard(card);
      const haystack = liteSearchText(lite);
      if (!haystack.includes(normalizedQuery)) continue;
      hits.push({
        id: card.id,
        where,
        lite,
        summary: lite.lines
          .slice(0, 2)
          .map((line) => line.text)
          .join(" · "),
      });
    }
    return hits;
  }, [normalizedQuery, layout.trayCards, layout.queue]);

  useEffect(() => {
    setActiveSearchIndex(0);
  }, [normalizedQuery]);

  const selectSearchMatch = useCallback(
    (match: SearchMatch) => {
      if (match.where === "wheel") {
        setFocusKey(match.id);
      }
      flashHighlight(match.id);
      closeSearch();
    },
    [flashHighlight, closeSearch],
  );

  // 键盘：方向键轮转（首尾循环）、/ 聚焦搜索；输入态不劫持。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (cardPanelRef.current || searchOpenRef.current) {
        return;
      }
      if (previewModalOpenRef.current || isDeckContextMenuOpen()) {
        return;
      }
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "/") {
        event.preventDefault();
        openSearch();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowRight") {
        event.preventDefault();
        rotateFocus(1);
      } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
        event.preventDefault();
        rotateFocus(-1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rotateFocus, openSearch]);

  // 滚轮智能分流：焦点卡内容可滚时先滚内容，到边界才轮转卡片；右侧轮转区滚轮首尾循环。
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      const stage = stageRef.current;
      if (!stage) return;
      const target = event.target as HTMLElement | null;
      const closest = (selector: string) => target?.closest?.(selector) ?? null;
      if (closest(".mr-pedal")) return;
      if (closest(".mr-search-wrap") || closest(".mr-style-switch")) return;
      if (cardPanelRef.current) return;
      if (searchOpenRef.current) return;
      // 放大预览内滚轮只作用于卡片自身内容，不轮转右侧卡栈、不关闭预览
      if (closest(".mr-hover-preview")) return;
      if (previewModalOpenRef.current) return;
      if (isDeckContextMenuOpen()) return;
      const rect = stage.getBoundingClientRect();
      const designX =
        rect.width > 0
          ? ((event.clientX - rect.left) / rect.width) * 1376
          : event.clientX;
      const overCard = Boolean(closest(".mr-slot-card"));
      if (designX < WHEEL_ZONE_START && !overCard) return;

      // 卡栈当前优先保证「滚轮就是轮转卡栈」：不再先滚焦点卡内文字，
      // 否则用户会看到只有字在变、卡片本体不动。
      if (variant !== "cardstack") {
        const scrollable = closest(".mr-slot-card.focus .mr-slot-body") as HTMLElement | null;
        if (scrollable && event.deltaY !== 0) {
          const atTop = scrollable.scrollTop <= 0;
          const atBottom =
            scrollable.scrollTop + scrollable.clientHeight >= scrollable.scrollHeight - 1;
          if (event.deltaY > 0 && !atBottom) return; // 卡内继续向下滚
          if (event.deltaY < 0 && !atTop) return; // 卡内继续向上滚
        }
      }
      event.preventDefault();
      if (variant === "cardstack") clearHoverPreview();
      if (queue.length < 2) return;
      const now = performance.now();
      if (now - wheelLockRef.current < WHEEL_THROTTLE_MS) return;
      wheelLockRef.current = now;
      rotateFocus(event.deltaY >= 0 ? 1 : -1);
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, [rotateFocus, queue.length, variant, clearHoverPreview]);

  // 焦点 ±2 实时窗口（最多 5 张）；队列不足 5 张时按环绕计算相对位置。
  // 必须按队列顺序稳定渲染：若按 |rel| 排序，切焦点时 React 会重排 DOM（insertBefore），
  // 被移动节点（往往正是进入焦点的卡）的 CSS transform 过渡会被打断、直接跳到终值，
  // 表现为“滚轮时只有文字变、卡片框不动”。层叠顺序统一交给 CSS z-index。
  const visibleEntries = useMemo(() => {
    if (!queue.length) return [] as Array<{ entry: QueueEntry; rel: number }>;
    const focusIndex = queue.findIndex((entry) => entry.key === focusKey);
    const activeIndex = focusIndex >= 0 ? focusIndex : 0;
    const rels = queue.length <= 5 ? Array.from({ length: queue.length }, (_, i) => {
      let rel = i - activeIndex;
      if (rel > queue.length / 2) rel -= queue.length;
      if (rel < -queue.length / 2) rel += queue.length;
      return rel;
    }) : [-2, -1, 0, 1, 2];
    return rels
      .map((rel) => {
        const index = (activeIndex + rel + queue.length) % queue.length;
        return { index, entry: queue[index], rel };
      })
      .sort((a, b) => a.index - b.index)
      .map(({ entry, rel }) => ({ entry, rel }));
  }, [queue, focusKey]);

  const geometry = VARIANT_GEOMETRY[variant];
  const scale =
    viewportWidth > 0 && viewportHeight > 0
      ? Math.min(viewportWidth / 1376, viewportHeight / 768)
      : 1;
  const plate = VARIANT_PLATES[variant];
  const isPlateVariant = Boolean(plate);
  const trayAsset = variant === "cardstack" ? cardstackTray : plate ?? trayClean;
  const mechanismAsset = variant === "cardstack" ? cardstackMechanism : plate;
  const draggingTray = dragState?.from === "tray";
  const pedalRaised =
    pedalHover ||
    pedalFocus ||
    (dragState !== null && (dragState.from === "tray" || Boolean(dropTarget?.startsWith("tray"))));

  // 托架抬起/回落动画（0.32s）结束后补报一次窗口命中矩形，避免左侧机械按钮与卡片命中区停留在动画起点
  useEffect(() => {
    const timer = window.setTimeout(() => {
      window.dispatchEvent(new Event("td:resync-hit-regions"));
    }, 380);
    return () => window.clearTimeout(timer);
  }, [pedalRaised, dragState]);

  const commitLayout = (tray: string[], queueNext: string[]) => {
    setStoredLayout({ tray, queue: queueNext });
  };

  const handleTrayDragStart = (cardId: string, event: ReactDragEvent<HTMLElement>) => {
    dropHandledRef.current = false;
    clearHoverPreview();
    setDragState({ cardId, from: "tray" });
    try {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", cardId);
    } catch {
      // 某些环境下 dataTransfer 不可写，忽略即可。
    }
  };

  const handleWheelDragStart = (
    cardId: string,
    event: ReactDragEvent<HTMLElement>,
    isFocus: boolean,
  ) => {
    if (isFocus) {
      event.preventDefault();
      return;
    }
    dropHandledRef.current = false;
    clearHoverPreview();
    setDragState({ cardId, from: "wheel" });
    try {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", cardId);
    } catch {
      // 忽略。
    }
  };

  const endDrag = () => {
    clearHoverPreview();
    // 未触发 drop（拖拽取消）时清掉悬停态，避免 HTML5 拖拽期间 pointerenter/leave 被抑制后残留
    if (!dropHandledRef.current) {
      setPedalHover(false);
      setWheelHover(false);
    }
    setDragState(null);
    setDropTarget(null);
    // 拖拽结束或承载卡片的节点被移出踏板后，避免焦点状态残留导致踏板一直立起
    setPedalFocus(false);
    // Chromium 在拖拽结束后会在原拖拽点补发 pointerover/pointerenter（坐标是旧的），短时忽略
    suppressHoverUntilRef.current = performance.now() + 260;
  };

  const moveCardToTraySlot = (cardId: string, slotIndex: number) => {
    if (!layout.byId.has(cardId)) return;
    const tray = layout.trayIds.filter((id) => id !== cardId);
    const wheel = layout.queueIds.filter((id) => id !== cardId);
    const targetIndex = Math.max(0, Math.min(slotIndex, tray.length));
    tray.splice(targetIndex, 0, cardId);
    if (tray.length > TRAY_CAPACITY) {
      const overflow = tray.pop()!;
      wheel.unshift(overflow);
    }
    commitLayout(tray, wheel);
    setFocusKey((current) => {
      if (current && wheel.includes(current)) return current;
      return wheel[0] ?? null;
    });
  };

  const moveCardToWheel = (cardId: string, beforeCardId?: string) => {
    if (!layout.byId.has(cardId)) return;
    const tray = layout.trayIds.filter((id) => id !== cardId);
    const wheel = layout.queueIds.filter((id) => id !== cardId);
    if (beforeCardId && wheel.includes(beforeCardId)) {
      const idx = wheel.indexOf(beforeCardId);
      wheel.splice(idx, 0, cardId);
    } else {
      wheel.push(cardId);
    }
    commitLayout(tray, wheel);
    setFocusKey((current) => {
      if (current && wheel.includes(current)) return current;
      return wheel[0] ?? null;
    });
  };

  // —— 机械按钮管理浮层操作 ——
  // 放入左侧托架：未满直接插入；满 3 槽时替换所选槽位，被替换卡移到右侧队列尾部（不丢失）。
  const placeCardInTray = (cardId: string, slotIndex?: number) => {
    const tray = layout.trayIds.filter((id) => id !== cardId);
    const wheel = layout.queueIds.filter((id) => id !== cardId);
    if (tray.length < TRAY_CAPACITY) {
      const index =
        slotIndex === undefined
          ? tray.length
          : Math.max(0, Math.min(slotIndex, tray.length));
      tray.splice(index, 0, cardId);
    } else {
      const index = Math.max(
        0,
        Math.min(slotIndex ?? tray.length - 1, tray.length - 1),
      );
      const evicted = tray[index];
      tray[index] = cardId;
      if (evicted && evicted !== cardId) {
        wheel.push(evicted);
      }
    }
    commitLayout(tray, wheel);
  };

  // 放入右侧卡栈：追加到队列尾部；默认成为焦点卡。
  const placeCardInQueue = (cardId: string, focus = true) => {
    const tray = layout.trayIds.filter((id) => id !== cardId);
    const wheel = layout.queueIds.filter((id) => id !== cardId);
    wheel.push(cardId);
    commitLayout(tray, wheel);
    if (focus) {
      setFocusKey(cardId);
    }
  };

  const handleAddToLeft = (cardId: string, slotIndex?: number) => {
    placeCardInTray(cardId, slotIndex);
    closeCardPanel();
  };

  const handleAddToRight = (cardId: string) => {
    placeCardInQueue(cardId, true);
    closeCardPanel();
  };

  const handleRemoveToRight = (cardId: string) => {
    placeCardInQueue(cardId, true);
    closeCardPanel();
  };

  const handleRemoveToLeft = (cardId: string, slotIndex?: number) => {
    placeCardInTray(cardId, slotIndex);
    closeCardPanel();
  };

  const handleRestoreHiddenToLeft = (cardId: string, slotIndex?: number) => {
    const card = cards.find((item) => item.id === cardId);
    if (!card) return;
    onUpdateCard?.({ ...card, hidden: false });
    placeCardInTray(cardId, slotIndex);
    closeCardPanel();
  };

  const handleRestoreHiddenToRight = (cardId: string) => {
    const card = cards.find((item) => item.id === cardId);
    if (!card) return;
    onUpdateCard?.({ ...card, hidden: false });
    placeCardInQueue(cardId, true);
    closeCardPanel();
  };

  // 隐藏/删除先播放 150ms 退出淡出，再提交布局/卡片数据
  const leaveCardThen = (cardId: string, done: () => void) => {
    setLeavingCardIds((prev) => (prev.includes(cardId) ? prev : [...prev, cardId]));
    const existing = leavingTimersRef.current.get(cardId);
    if (existing !== undefined) {
      window.clearTimeout(existing);
    }
    const timer = window.setTimeout(() => {
      leavingTimersRef.current.delete(cardId);
      setLeavingCardIds((prev) => prev.filter((id) => id !== cardId));
      done();
    }, 150);
    leavingTimersRef.current.set(cardId, timer);
  };

  const handleHideCard = (cardId: string) => {
    const card = cards.find((item) => item.id === cardId);
    if (!card) return;
    leaveCardThen(cardId, () => {
      commitLayout(
        layout.trayIds.filter((id) => id !== cardId),
        layout.queueIds.filter((id) => id !== cardId),
      );
      onUpdateCard?.({ ...card, hidden: true });
    });
    closeCardPanel();
  };

  const handleDeleteCard = (cardId: string) => {
    leaveCardThen(cardId, () => {
      commitLayout(
        layout.trayIds.filter((id) => id !== cardId),
        layout.queueIds.filter((id) => id !== cardId),
      );
      onDeleteCard?.(cardId);
    });
    closeCardPanel();
  };

  const handleRequestNewCard = (
    destination: "left" | "right",
    slotIndex?: number,
  ) => {
    setPendingNewCard({ destination, slotIndex });
    closeCardPanel();
    onOpenGallery?.();
  };

  // 卡片库新建完成：把新出现的卡片放入请求区域；卡片库取消未创建则清空待放置状态。
  useEffect(() => {
    const previous = previousCardIdsRef.current;
    const currentIds = new Set(cards.map((card) => card.id));
    previousCardIdsRef.current = currentIds;
    const pending = pendingNewCardRef.current;
    if (!pending) return;
    const created = cards.find((card) => !previous.has(card.id));
    if (created) {
      newCardGalleryOpenedRef.current = false;
      if (created.hidden) {
        onUpdateCard?.({ ...created, hidden: false });
      }
      if (pending.destination === "left") {
        placeCardInTray(created.id, pending.slotIndex);
      } else {
        placeCardInQueue(created.id, true);
      }
      setPendingNewCard(null);
    } else if (newCardDialogOpen) {
      newCardGalleryOpenedRef.current = true;
    } else if (newCardGalleryOpenedRef.current) {
      // 卡片库确实打开过又关闭且没有新建卡片 → 用户取消，清理待放置状态
      newCardGalleryOpenedRef.current = false;
      setPendingNewCard(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cards, newCardDialogOpen, pendingNewCard, layout]);

  const handleTraySlotDrop = (slotIndex: number, event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    dropHandledRef.current = true;
    suppressHoverUntilRef.current = performance.now() + 260;
    setPedalHover(true);
    setWheelHover(false);
    const cardId = dragState?.cardId || event.dataTransfer?.getData?.("text/plain");
    if (cardId) moveCardToTraySlot(cardId, slotIndex);
    endDrag();
  };

  const handleWheelDrop = (event: ReactDragEvent<HTMLElement>, beforeCardId?: string) => {
    event.preventDefault();
    event.stopPropagation();
    dropHandledRef.current = true;
    suppressHoverUntilRef.current = performance.now() + 260;
    setWheelHover(true);
    setPedalHover(false);
    const cardId = dragState?.cardId || event.dataTransfer?.getData?.("text/plain");
    if (cardId) moveCardToWheel(cardId, beforeCardId);
    endDrag();
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeSearch();
      return;
    }
    if (event.key === "Enter") {
      if (searchMatches.length > 0) {
        event.preventDefault();
        const match = searchMatches[Math.min(activeSearchIndex, searchMatches.length - 1)];
        selectSearchMatch(match);
      }
      return;
    }
    if (event.key === "ArrowDown" && searchMatches.length > 0) {
      event.preventDefault();
      setActiveSearchIndex((index) => (index + 1) % searchMatches.length);
    } else if (event.key === "ArrowUp" && searchMatches.length > 0) {
      event.preventDefault();
      setActiveSearchIndex(
        (index) => (index - 1 + searchMatches.length) % searchMatches.length,
      );
    }
  };

  const wheelGeom = geometry;
  const traySlotGeom = variant === "cardstack" ? CARDSTACK_SLOT_GEOM : TRAY_SLOT_GEOM;
  const trayTitleMaxWidth =
    variant === "cardstack" ? CARDSTACK_TITLE_MAX_WIDTH : TRAY_TITLE_MAX_WIDTH;

  const realCardContext = useMemo<RealCardRenderContext>(
    () => ({
      cards,
      plugins,
      enabledPluginIds,
      dockEdge,
      themeTokens,
      layoutLocked,
      singleClickOpen,
    }),
    [cards, plugins, enabledPluginIds, dockEdge, themeTokens, layoutLocked, singleClickOpen],
  );

  // hover 完整卡浮层：用宿主真实卡片组件按卡片类型尺寸渲染在金边瓷卡框中
  const buildHoverPreviewModel = useCallback(
    (preview: { cardId: string; source: "stack" | "tray" } | null) => {
    if (variant !== "cardstack" || !preview) return null;
    const card = layout.byId.get(preview.cardId);
    if (!card) return null;
    let centerX = STAGE_CENTER_X;
    let centerY = STAGE_CENTER_Y;
    if (preview.source === "stack") {
      if (!visibleEntries.some(({ entry }) => entry.card.id === preview.cardId)) return null;
      // 右卡栈任意卡片的放大预览统一显示在舞台正中央（同一中心点，不随原槽位偏移）
      centerX = STAGE_CENTER_X;
      centerY = STAGE_CENTER_Y;
    } else {
      const slotIndex = layout.trayCards.findIndex((item) => item.id === preview.cardId);
      if (slotIndex < 0) return null;
      const slot = traySlotGeom[slotIndex] ?? CARDSTACK_SLOT_GEOM[0];
      centerX = slot.left + slot.width / 2;
      centerY = slot.top + slot.height / 2;
    }
    const { width, height } = hoverPreviewSize(card);
    // 托架卡预览靠近左侧（托架右缘）显示；右卡栈卡预览统一在舞台中央
    let left = preview.source === "tray" ? 520 : centerX - width / 2;
    let top = centerY - height / 2;
    left = Math.max(10, Math.min(STAGE_WIDTH - 10 - width, left));
    top = Math.max(10, Math.min(STAGE_HEIGHT - 10 - height, top));
    return { card, width, height, left, top };
    },
    [variant, layout, visibleEntries, traySlotGeom],
  );
  const hoverPreviewModel = useMemo(
    () => (dragState ? null : buildHoverPreviewModel(hoverPreview)),
    [buildHoverPreviewModel, hoverPreview, dragState],
  );
  // 关闭中的预览副本：不参与命中区/交互，只用于淡出动画
  const closingPreviewModel = useMemo(
    () => (hoverPreviewModel ? null : buildHoverPreviewModel(closingPreview)),
    [buildHoverPreviewModel, closingPreview, hoverPreviewModel],
  );

  // 预览打开时计算“源卡 ↔ 放大预览”包围盒（设计坐标），交给临时命中走廊上报给桌面层，
  // 让真实鼠标跨过右卡栈与居中预览之间的空白间隙时窗口不切换为穿透、WebView 能持续收到 pointermove。
  useLayoutEffect(() => {
    if (!hoverPreview || !hoverPreviewModel) {
      setHoverCorridorRect(null);
      return;
    }
    const stage = stageRef.current;
    const stageRect = stage?.getBoundingClientRect();
    const hasStageRect = Boolean(stageRect && stageRect.width > 0 && stageRect.height > 0);
    const scaleX = hasStageRect ? stageRect!.width / STAGE_WIDTH : 1;
    const scaleY = hasStageRect ? stageRect!.height / STAGE_HEIGHT : 1;
    let left = hoverPreviewModel.left;
    let top = hoverPreviewModel.top;
    let right = hoverPreviewModel.left + hoverPreviewModel.width;
    let bottom = hoverPreviewModel.top + hoverPreviewModel.height;
    if (stage && stageRect && hasStageRect) {
      const selector = hoverPreview.source === "tray" ? ".mr-tray-text-card" : ".mr-slot-card";
      const sourceEl = Array.from(stage.querySelectorAll<HTMLElement>(selector)).find(
        (node) => node.dataset.cardId === hoverPreview.cardId,
      );
      if (sourceEl) {
        const sourceRect = sourceEl.getBoundingClientRect();
        if (sourceRect.width > 0 && sourceRect.height > 0) {
          const sourceLeft = (sourceRect.left - stageRect.left) / scaleX;
          const sourceTop = (sourceRect.top - stageRect.top) / scaleY;
          left = Math.min(left, sourceLeft);
          top = Math.min(top, sourceTop);
          right = Math.max(right, sourceLeft + sourceRect.width / scaleX);
          bottom = Math.max(bottom, sourceTop + sourceRect.height / scaleY);
        }
      }
    }
    const next = {
      left: Math.max(0, Math.floor(left - CORRIDOR_HIT_PAD)),
      top: Math.max(0, Math.floor(top - CORRIDOR_HIT_PAD)),
      width: 0,
      height: 0,
    };
    const rightEdge = Math.min(STAGE_WIDTH, Math.ceil(right + CORRIDOR_HIT_PAD));
    const bottomEdge = Math.min(STAGE_HEIGHT, Math.ceil(bottom + CORRIDOR_HIT_PAD));
    next.width = Math.max(0, rightEdge - next.left);
    next.height = Math.max(0, bottomEdge - next.top);
    setHoverCorridorRect((prev) =>
      prev &&
      prev.left === next.left &&
      prev.top === next.top &&
      prev.width === next.width &&
      prev.height === next.height
        ? prev
        : next,
    );
  }, [hoverPreview, hoverPreviewModel]);

  return (
    <div
      className="mechanical-reel"
      data-mechanical-reel={variant}
      data-theme-layout="builtin.mechanical-reel"
      data-plate={isPlateVariant ? "true" : "false"}
        data-dragging={dragState ? "true" : "false"}
        style={{ zIndex: 10 }}
      >
      <div
        className="mr-stage"
        ref={stageRef}
        data-hover-preview={hoverPreviewModel ? "true" : "false"}
        data-wheel-hover={wheelHover ? "true" : "false"}
        data-pedal-raised={pedalRaised ? "true" : "false"}
        data-pedal-hover={pedalHover ? "true" : "false"}
        data-pedal-focus={pedalFocus ? "true" : "false"}
        data-drag-active={dragState ? dragState.from : "none"}
        data-drop-target={dropTarget ?? "none"}
        style={{ transform: `translate(-50%, -50%) scale(${scale})` }}
      >
        <div
          className="mr-wheel-zone"
          onPointerEnter={() => setWheelHover(true)}
          onPointerLeave={() => setWheelHover(false)}
          onDragOver={(event) => {
            event.preventDefault();
            setDropTarget((current) => (current === "wheel" ? current : "wheel"));
          }}
          onDrop={(event) => handleWheelDrop(event)}
        >
          <div
            className="mr-wheel-catcher"
            data-hit-region={dragState ? "card" : undefined}
            aria-hidden="true"
          />

          {!isPlateVariant && (
            <img
              className="mr-wheel mr-wheel-back"
              src={waterwheelBack}
              alt=""
              draggable={false}
            />
          )}
          {isPlateVariant && (
            <img
              className={`mr-plate-mechanism${variant === "cardstack" ? " mr-cardstack-mechanism" : ""}`}
              src={mechanismAsset}
              alt=""
              draggable={false}
            />
          )}

          <div className="mr-slot-layer" aria-label="轮缘卡片">
            {visibleEntries.map(({ entry, rel }) => {
              const lite = buildLiteCard(entry.card);
              const titleSize =
                variant === "cardstack" ? cardstackTitleSize(lite.title) : undefined;
              const isFocus = rel === 0;
              const abs = Math.abs(rel);
              const angle = isFocus
                ? 0
                : Math.sign(rel) * wheelGeom.angles[abs >= 2 ? 1 : 0];
              const rad = (angle * Math.PI) / 180;
              let dx = isFocus ? wheelGeom.focusDx : wheelGeom.rx * Math.cos(rad);
              let dy = isFocus ? wheelGeom.focusDy : wheelGeom.ry * Math.sin(rad);
              if (!isFocus && variant === "cardstack") {
                // 卡栈不是环形轮盘：上下卡沿竖向轨道对称堆叠，±1 与 ±2 使用不同纵向槽距（UI 稿实测 92 / 172）。
                dx = 0;
                dy = Math.sign(rel) * (abs >= 2 ? 172 : 92);
              }
              const focusScale = variant === "cardstack" ? 1 : FOCUS_SCALE;
              const cardScale = isFocus
                ? variant === "cardstack"
                  ? focusScale
                  : wheelHover
                    ? focusScale + 0.02
                    : focusScale
                : abs === 1
                  ? wheelGeom.neighborScale
                  : wheelGeom.farScale;
              const rotZ = isFocus ? 0 : angle * wheelGeom.rotateZFactor;
              const rotYBase = isFocus ? 0 : -Math.sin(rad) * wheelGeom.rotateYFactor;
              const rotY = wheelHover ? rotYBase * 1.45 : rotYBase;
              const liftY = isFocus && wheelHover && variant !== "cardstack" ? -3 : 0;
              const cls = isFocus ? "focus" : abs === 1 ? "neighbor" : "far";
              const isMatch =
                normalizedQuery.length > 0 && liteSearchText(lite).includes(normalizedQuery);
              const transform = `translate(calc(-50% + ${(wheelGeom.cx + dx).toFixed(1)}px), calc(-50% + ${(wheelGeom.cy + dy + liftY).toFixed(1)}px)) perspective(1000px) rotateY(${rotY.toFixed(1)}deg) rotateZ(${rotZ.toFixed(1)}deg) scale(${cardScale.toFixed(3)})`;
              return (
                <article
                  key={entry.key}
                  className={`mr-slot-card ${cls}${isMatch ? " is-search-match" : ""}${highlightKey === entry.key ? " is-highlight" : ""}${dragState?.cardId === entry.key ? " is-dragging" : ""}${dropTarget === entry.key ? " is-drop-target" : ""}${leavingCardIds.includes(entry.card.id) ? " is-leaving" : ""}`}
                  data-card-id={entry.card.id}
                  data-rel={rel}
                  data-hit-region="card"
                  role="button"
                  tabIndex={0}
                  draggable={!isFocus}
                  aria-label={lite.title}
                  style={{ transform }}
                  onPointerEnter={() => {
                    if (variant === "cardstack" && isFocus) {
                      showHoverPreview(entry.card.id, "stack");
                    }
                  }}
                  onPointerLeave={() => {
                    if (variant === "cardstack" && isFocus) {
                      scheduleCloseForCard(entry.card.id, "stack");
                    }
                  }}
                  onDragStart={(event) => handleWheelDragStart(entry.key, event, isFocus)}
                  onDragEnd={endDrag}
                  onDragOver={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setDropTarget(entry.key);
                  }}
                  onDrop={(event) => handleWheelDrop(event, rel >= 0 ? entry.key : undefined)}
                  onClick={() => {
                    setFocusKey(entry.key);
                    flashHighlight(entry.key);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setFocusKey(entry.key);
                    }
                  }}
                >
                  {variant === "cardstack" ? (
                    <div className="mr-slot-thumb" aria-hidden="true">
                      <ScaledCardThumb
                        card={entry.card}
                        ctx={realCardContext}
                        width={STACK_THUMB_WIDTH}
                        height={STACK_THUMB_HEIGHT}
                      />
                    </div>
                  ) : (
                    <>
                      <div className="mr-slot-title">
                        <h3 style={titleSize ? { fontSize: `${titleSize}px` } : undefined}>
                          {lite.title}
                        </h3>
                        <span className="mr-badge">{lite.badge}</span>
                      </div>
                      <div className="mr-slot-body">
                        {lite.lines.length === 0 ? (
                          <div className="mr-slot-line">
                            <span className="mr-slot-text mr-slot-empty-text">
                              {liteEmptyHint(entry.card)}
                            </span>
                          </div>
                        ) : (
                          lite.lines.map((line, lineIndex) => (
                            <div className="mr-slot-line" key={`${entry.key}:${lineIndex}`}>
                              {lite.checkable && (
                                <span
                                  className={`mr-slot-check${line.done ? " is-checked" : ""}`}
                                  aria-hidden="true"
                                />
                              )}
                              <span className="mr-slot-text">{line.text}</span>
                            </div>
                          ))
                        )}
                      </div>
                    </>
                  )}
                </article>
              );
            })}
          </div>

          {!isPlateVariant && (
            <img
              className="mr-wheel mr-wheel-front"
              src={waterwheelFront}
              alt=""
              draggable={false}
            />
          )}
        </div>

        {!isPlateVariant && <div className="mr-beam" aria-hidden="true" />}
        {!isPlateVariant && <div className="mr-hinge" aria-hidden="true" />}

        <section
          className={`mr-pedal${isPlateVariant ? " mr-pedal--plate" : ""}${pedalRaised ? " is-raised" : ""}`}
          aria-label="左侧踏板卡片区"
          onPointerEnter={(event) => {
            if (performance.now() < suppressHoverUntilRef.current) return;
            // 机械按钮不属于托架抬起触发源：悬停“+”/“−”时托架保持静止，避免按钮随抬起动画移出指针
            const enterTarget = event.target as Element | null;
            if (enterTarget?.closest?.(".mr-mech-btn")) return;
            // HTML5 拖拽结束可能补发源元素上的 pointerenter，按真实指针坐标校验避免踏板误保持立起
            const rect = event.currentTarget.getBoundingClientRect();
            const hasLayout = rect.width > 0 && rect.height > 0;
            const inside =
              !hasLayout ||
              (event.clientX >= rect.left &&
                event.clientX <= rect.right &&
                event.clientY >= rect.top &&
                event.clientY <= rect.bottom);
            if (inside) {
              setPedalHover(true);
            }
          }}
          onPointerLeave={() => {
            mechButtonHoverRef.current = false;
            setPedalHover(false);
          }}
          onTransitionEnd={(event) => {
            // 托架抬起/回落 transform 动画结束：补报一次窗口命中区，缩短按钮/卡片命中区滞后
            const target = event.target as Element | null;
            if (
              target?.classList?.contains("mr-tray-asset") ||
              target?.classList?.contains("mr-tray-text-layer")
            ) {
              window.dispatchEvent(new Event("td:resync-hit-regions"));
            }
          }}
          onFocus={(event) => {
            const target = event.target as HTMLElement;
            if (
              target.tagName === "INPUT" ||
              target.tagName === "TEXTAREA" ||
              target.isContentEditable
            ) {
              setPedalFocus(true);
            }
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              setPedalFocus(false);
            }
          }}
          onDragOver={(event) => {
            if (draggingTray) {
              event.preventDefault();
            }
          }}
        >
          <img
            className={`mr-tray-asset${isPlateVariant && variant !== "cardstack" ? " mr-plate-tray" : ""}`}
            src={trayAsset}
            alt=""
            draggable={false}
          />
          <div className="mr-tray-text-layer">
            {traySlotGeom.map((slotGeom, slot) => {
              const card = layout.trayCards[slot];
              const clipPath =
                variant === "cardstack" ? cardstackTrayClipPath(slot) : null;
              const slotStyle = {
                left: `${slotGeom.left}px`,
                top: `${slotGeom.top}px`,
                width: `${slotGeom.width}px`,
                height: `${slotGeom.height}px`,
                ...(clipPath ? { clipPath } : {}),
              };
              if (!card) {
                return (
                  <div
                    key={`empty-${slot}`}
                    className={`mr-free-slot mr-free-slot--empty${dropTarget === `tray-${slot}` ? " is-drop-target" : ""}`}
                    data-slot={slot}
                    style={slotStyle}
                    aria-hidden="true"
                    onDragOver={(event) => {
                      if (!draggingTray) return;
                      event.preventDefault();
                      setDropTarget(`tray-${slot}`);
                    }}
                    onDrop={(event) => handleTraySlotDrop(slot, event)}
                  />
                );
              }
              const lite = buildLiteCard(card);
              const trayMatch =
                normalizedQuery.length > 0 && liteSearchText(lite).includes(normalizedQuery);
              return (
                <div
                  key={card.id}
                  className={`mr-free-slot${dropTarget === `tray-${slot}` ? " is-drop-target" : ""}`}
                  data-slot={slot}
                  style={slotStyle}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDropTarget(`tray-${slot}`);
                  }}
                  onDrop={(event) => handleTraySlotDrop(slot, event)}
                >
                  <article
                    className={`mr-tray-text-card${trayMatch ? " is-search-match" : ""}${highlightKey === card.id ? " is-highlight" : ""}${dragState?.cardId === card.id ? " is-dragging" : ""}${leavingCardIds.includes(card.id) ? " is-leaving" : ""}`}
                    data-card-id={card.id}
                    data-hit-region="card"
                    role="button"
                    tabIndex={0}
                    draggable
                    aria-label={lite.title}
                    onPointerEnter={() => {
                      if (performance.now() >= suppressHoverUntilRef.current) {
                        setPedalHover(true);
                      }
                      if (variant === "cardstack") showHoverPreview(card.id, "tray");
                    }}
                    onPointerLeave={() => {
                      if (variant === "cardstack") scheduleCloseForCard(card.id, "tray");
                    }}
                    onDragStart={(event) => handleTrayDragStart(card.id, event)}
                    onDragEnd={endDrag}
                    onClick={() => flashHighlight(card.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        flashHighlight(card.id);
                      }
                    }}
                  >
                    {variant === "cardstack" ? (
                      <div className="mr-tray-thumb" aria-hidden="true">
                        <ScaledCardThumb
                          card={card}
                          ctx={realCardContext}
                          width={Math.max(0, slotGeom.width - 16)}
                          height={Math.max(0, slotGeom.height - 16)}
                        />
                      </div>
                    ) : (
                      <TrayTitle
                        title={lite.title}
                        maxWidth={trayTitleMaxWidth[slot] ?? 256}
                        maxSize={48}
                      />
                    )}
                  </article>
                </div>
              );
            })}

            {/* 左侧机械按钮放入托架运动层：随托架抬起动画同步倾斜；悬停按钮本身不触发抬起，预览态下仍可直接点击 */}
            <button
              type="button"
              className="mr-mech-btn mr-mech-btn--corner mr-mech-btn--side mr-mech-btn--add"
              style={{ left: "84px", top: "220px" }}
              data-hit-region="orb"
              data-panel-trigger="add-left"
              aria-label="向左侧托架加卡"
              title="向左侧托架加卡"
              onPointerEnter={handleMechButtonPointerEnter}
              onPointerLeave={handleMechButtonPointerLeave}
              onClick={() => openCardPanel("add-left")}
            >
              <span className="mr-mech-btn-face">
                <PlusGlyph />
              </span>
            </button>
            <button
              type="button"
              className="mr-mech-btn mr-mech-btn--corner mr-mech-btn--side mr-mech-btn--remove"
              style={{ left: "153px", top: "615px" }}
              data-hit-region="orb"
              data-panel-trigger="remove-left"
              aria-label="从左侧托架减卡"
              title="从左侧托架减卡"
              disabled={layout.trayCards.length === 0}
              onPointerEnter={handleMechButtonPointerEnter}
              onPointerLeave={handleMechButtonPointerLeave}
              onClick={() => openCardPanel("remove-left")}
            >
              <span className="mr-mech-btn-face">
                <MinusGlyph />
              </span>
            </button>
          </div>
        </section>

        <div
          className={`mr-beam-controls${searchOpen ? " is-hidden" : ""}`}
          aria-label="横杆机械按钮"
          aria-hidden={searchOpen ? true : undefined}
        >
            <button
              type="button"
              className="mr-mech-btn mr-mech-btn--beam"
              data-search-trigger="true"
              data-hit-region={searchOpen ? undefined : "orb"}
              tabIndex={searchOpen ? -1 : undefined}
              aria-label="搜索卡片或内容"
              title="搜索卡片或内容"
              onPointerEnter={handleMechButtonPointerEnter}
              onPointerLeave={handleMechButtonPointerLeave}
              onClick={openSearch}
            >
              <SearchGlyph />
            </button>
            <button
              type="button"
              className="mr-mech-btn mr-mech-btn--beam"
              data-hit-region={searchOpen ? undefined : "orb"}
              tabIndex={searchOpen ? -1 : undefined}
              aria-label="切换主题外观"
              title="切换主题外观"
              disabled={!onCycleTheme}
              onPointerEnter={handleMechButtonPointerEnter}
              onPointerLeave={handleMechButtonPointerLeave}
              onClick={() => onCycleTheme?.()}
            >
              <ThemeGlyph />
            </button>
            <button
              type="button"
              className="mr-mech-btn mr-mech-btn--beam"
              data-hit-region={searchOpen ? undefined : "orb"}
              tabIndex={searchOpen ? -1 : undefined}
              aria-label="设置与插件中心"
              title="设置与插件中心"
              disabled={!onOpenSettings}
              onPointerEnter={handleMechButtonPointerEnter}
              onPointerLeave={handleMechButtonPointerLeave}
              onClick={() => onOpenSettings?.()}
            >
              <GearGlyph />
            </button>
          </div>

        <button
          type="button"
          className="mr-mech-btn mr-mech-btn--corner mr-mech-btn--rail mr-mech-btn--add"
          style={{ left: "1150px", top: "95px" }}
          data-hit-region="orb"
          data-panel-trigger="add-right"
          aria-label="向右侧卡栈加卡"
          title="向右侧卡栈加卡"
          onPointerEnter={handleMechButtonPointerEnter}
          onPointerLeave={handleMechButtonPointerLeave}
          onClick={() => openCardPanel("add-right")}
        >
          <PlusGlyph />
        </button>
        <button
          type="button"
          className="mr-mech-btn mr-mech-btn--corner mr-mech-btn--rail mr-mech-btn--remove"
          style={{ left: "1150px", top: "667px" }}
          data-hit-region="orb"
          data-panel-trigger="remove-right"
          aria-label="从右侧卡栈减卡"
          title="从右侧卡栈减卡"
          disabled={layout.queue.length === 0}
          onPointerEnter={handleMechButtonPointerEnter}
          onPointerLeave={handleMechButtonPointerLeave}
          onClick={() => openCardPanel("remove-right")}
        >
          <MinusGlyph />
        </button>

        {cardPanel && (
          <MechanicalCardPanel
            kind={cardPanel}
            closing={panelClosing}
            trayCards={layout.trayCards}
            queueCards={layout.queue.map((entry) => entry.card)}
            hiddenCards={cards.filter((card) => card.hidden)}
            replacementSlot={panelSlot}
            onReplacementSlotChange={setPanelSlot}
            onAddToLeft={handleAddToLeft}
            onAddToRight={handleAddToRight}
            onRemoveToRight={handleRemoveToRight}
            onRemoveToLeft={handleRemoveToLeft}
            onRestoreHiddenToLeft={handleRestoreHiddenToLeft}
            onRestoreHiddenToRight={handleRestoreHiddenToRight}
            onHideCard={handleHideCard}
            onDeleteCard={handleDeleteCard}
            onRequestNewCard={handleRequestNewCard}
            onClose={closeCardPanel}
          />
        )}

        <div
          className={`mr-search-wrap${searchOpen ? " is-open" : ""}`}
          aria-hidden={searchOpen ? undefined : true}
        >
          <label
            className="mr-search"
            aria-label="搜索卡片或内容"
            data-hit-region={searchOpen ? "orb" : undefined}
          >
            <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5" />
              <path d="m16 16 4.5 4.5" />
            </svg>
            <input
              ref={searchRef}
              type="text"
              placeholder="搜索卡片或内容"
              autoComplete="off"
              value={query}
              tabIndex={searchOpen ? undefined : -1}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleSearchKeyDown}
            />
          </label>
          {normalizedQuery.length > 0 && (
            <div
              className="mr-search-results"
              role="listbox"
              aria-label="搜索结果"
              data-hit-region={searchOpen ? "orb" : undefined}
            >
              {searchMatches.length === 0 ? (
                <div className="mr-search-empty">没有匹配的卡片</div>
              ) : (
                searchMatches.slice(0, 8).map((match, index) => (
                  <button
                    key={match.id}
                    type="button"
                    role="option"
                    aria-selected={index === activeSearchIndex}
                    className={`mr-search-result${index === activeSearchIndex ? " active" : ""}`}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      selectSearchMatch(match);
                    }}
                  >
                    <span className="mr-search-result-head">
                      <span className="mr-search-result-title">{match.lite.title}</span>
                      <span className="mr-search-result-meta">
                        {match.where === "tray" ? "踏板" : "轮盘"} · {match.lite.badge}
                      </span>
                    </span>
                    {match.summary && (
                      <span className="mr-search-result-summary">{match.summary}</span>
                    )}
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {hoverCorridorRect && (
          <div
            className="mr-hover-corridor"
            data-hit-region="card"
            aria-hidden="true"
            style={{
              left: `${hoverCorridorRect.left}px`,
              top: `${hoverCorridorRect.top}px`,
              width: `${hoverCorridorRect.width}px`,
              height: `${hoverCorridorRect.height}px`,
            }}
          />
        )}

        {hoverPreviewModel && (
          <div
            key={hoverPreviewModel.card.id}
            className="mr-hover-preview"
            data-preview-card-id={hoverPreviewModel.card.id}
            data-hit-region="card"
            aria-hidden="true"
            onPointerEnter={(event) => {
              event.stopPropagation();
              cancelClosePreview();
            }}
            onPointerLeave={(event) => {
              event.stopPropagation();
              if (
                previewModalOpenRef.current ||
                isDeckContextMenuOpen() ||
                isAnyDesktopModalOpen()
              ) {
                return;
              }
              scheduleClosePreview(160);
            }}
            onWheel={(event) => {
              // 滚轮留在放大预览内部滚动，不冒泡到舞台/桌面翻页与卡栈轮转
              event.stopPropagation();
            }}
            style={{
              left: `${hoverPreviewModel.left}px`,
              top: `${hoverPreviewModel.top}px`,
              width: `${hoverPreviewModel.width}px`,
              height: `${hoverPreviewModel.height}px`,
            }}
          >
            <CardStackRealCard
              card={hoverPreviewModel.card}
              cards={cards}
              plugins={plugins}
              enabledPluginIds={enabledPluginIds}
              dockEdge={dockEdge}
              themeTokens={themeTokens}
              layoutLocked={layoutLocked}
              singleClickOpen={singleClickOpen}
              interactive
              onUpdateCard={onUpdateCard}
              onUpdateLayout={onUpdateLayout}
              onDeleteCard={onDeleteCard}
              onModalOpenChange={(open) => {
                previewModalOpenRef.current = open;
              }}
              width={hoverPreviewModel.width - 12}
              height={hoverPreviewModel.height - 12}
            />
          </div>
        )}

        {closingPreviewModel && (
          <div
            key={`closing-${closingPreviewModel.card.id}`}
            className="mr-hover-preview is-closing"
            aria-hidden="true"
            style={{
              left: `${closingPreviewModel.left}px`,
              top: `${closingPreviewModel.top}px`,
              width: `${closingPreviewModel.width}px`,
              height: `${closingPreviewModel.height}px`,
            }}
          >
            <CardStackRealCard
              card={closingPreviewModel.card}
              cards={cards}
              plugins={plugins}
              enabledPluginIds={enabledPluginIds}
              dockEdge={dockEdge}
              themeTokens={themeTokens}
              layoutLocked={layoutLocked}
              singleClickOpen={singleClickOpen}
              width={closingPreviewModel.width - 12}
              height={closingPreviewModel.height - 12}
            />
          </div>
        )}

        {VARIANTS.length > 1 && (
          <div className="mr-style-switch" role="tablist" aria-label="轮转样式">
            {VARIANTS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={variant === item.id ? "active" : undefined}
                data-style={item.id}
                data-hit-region="orb"
                role="tab"
                aria-selected={variant === item.id}
                onClick={() => selectVariant(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}

        {visibleEntries.length === 0 && queue.length === 0 && (
          <div className="mr-empty" data-hit-region="orb">
            没有可轮转的卡片
          </div>
        )}
      </div>
    </div>
  );
}
