import type { DesktopShortcut } from "./ipc";

export interface AreaRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OrganizerArea extends AreaRect {
  id: string;
  name: string;
  paths: string[];
  wallpaper?: AreaWallpaper;
  /** 初始分类一旦被编辑就不再自动参与推荐。 */
  seeded?: boolean;
}

export interface AreaWallpaper {
  id: string;
  opacity: number;
}

export const ORBIT_STYLES = {
  ring: "3D 环",
  gallery: "3D 卡廊",
  fan: "3D 扇面",
};
export type OrbitStyle = keyof typeof ORBIT_STYLES;
export const ORBIT_SCENES = { stars: "星空", meadow: "草原", ocean: "大海" };

export function readOrbitStyle(value: unknown): OrbitStyle {
  return value === "gallery" || value === "fan" ? value : "ring";
}

export function isOrbitScene(
  value: string,
): value is keyof typeof ORBIT_SCENES {
  return Object.prototype.hasOwnProperty.call(ORBIT_SCENES, value);
}

// 快照和导入数据只允许内置风景名和本地图片摘要。
export function readWallpaper(
  value: unknown,
  allowScene = false,
): AreaWallpaper | undefined {
  const wall = value as Partial<AreaWallpaper> | null;
  if (!wall || typeof wall.id !== "string") return;
  if (!/^[a-f0-9]{64}$/.test(wall.id) && !(allowScene && isOrbitScene(wall.id)))
    return;
  return {
    id: wall.id,
    opacity:
      typeof wall.opacity === "number" && Number.isFinite(wall.opacity)
        ? Math.max(0, Math.min(100, Math.round(wall.opacity)))
        : allowScene
          ? 85
          : 40,
  };
}

export type ShortcutSize = "small" | "large";
export interface OrganizerLayout {
  sizes?: Record<string, ShortcutSize>;
  areas: OrganizerArea[];
  loose: string[];
  looseCollapsed?: boolean;
}

export const MIN_WIDTH = 128;
export const MIN_HEIGHT = 110;

// 和 Windows 扫描端的 to_ascii_lowercase 保持一致，公共和个人桌面同名项仍按完整路径区分。
export function shortcutKey(path: string) {
  return path.replace(/[A-Z]/g, (char) => char.toLowerCase());
}

/** 桌面文件/目录重命名后，同步迁移自定义分区与单图标尺寸表中的路径键，并清理跨分区冲突键避免跳区 */
export function renameOrganizerLayoutPath(
  layout: OrganizerLayout,
  oldPath: string,
  newPath: string,
): OrganizerLayout | null {
  const oldKey = shortcutKey(oldPath);
  const newKey = shortcutKey(newPath);
  if (!oldKey || !newKey || oldKey === newKey) {
    return null;
  }

  const hasInAreas = layout.areas.some((area) =>
    area.paths.some((p) => shortcutKey(p) === oldKey),
  );
  const hasInLoose = layout.loose.some((p) => shortcutKey(p) === oldKey);
  const matchedSizeEntries = layout.sizes
    ? Object.entries(layout.sizes).filter(([k]) => shortcutKey(k) === oldKey)
    : [];

  if (!hasInAreas && !hasInLoose && matchedSizeEntries.length === 0) {
    return null;
  }

  // 若旧键存在于分区或未分区列表，替换前先清除其他列表里残留的同名离线 newKey 并全局去重
  const migratePathList = (list: string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const p of list) {
      const k = shortcutKey(p);
      if (k === oldKey) {
        if (!seen.has(newKey)) {
          seen.add(newKey);
          out.push(newKey);
        }
        continue;
      }
      if ((hasInAreas || hasInLoose) && k === newKey) {
        // 清理冲突的旧离线键，防止投影时被其他分区抢占导致快捷方式跳区
        continue;
      }
      if (!seen.has(k)) {
        seen.add(k);
        out.push(p);
      }
    }
    return out;
  };

  const nextAreas =
    hasInAreas || hasInLoose
      ? layout.areas.map((area) => ({
          ...area,
          paths: migratePathList(area.paths),
        }))
      : layout.areas;
  const nextLoose = hasInAreas || hasInLoose ? migratePathList(layout.loose) : layout.loose;

  let nextSizes = layout.sizes;
  if (layout.sizes && matchedSizeEntries.length > 0) {
    const copy: Record<string, ShortcutSize> = {};
    for (const [k, v] of Object.entries(layout.sizes)) {
      const normalizedKey = shortcutKey(k);
      if (normalizedKey === oldKey || normalizedKey === newKey) {
        continue;
      }
      copy[k] = v;
    }
    copy[newKey] = matchedSizeEntries[matchedSizeEntries.length - 1][1];
    nextSizes = copy;
  }

  return {
    ...layout,
    areas: nextAreas,
    loose: nextLoose,
    ...(nextSizes ? { sizes: nextSizes } : {}),
  };
}

export function intersects(a: AreaRect, b: AreaRect) {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

// 导入的旧配置可能缺少字段。无效区域的实际文件仍会从扫描结果进入未分区。
export function readOrganizerLayout(value: unknown): OrganizerLayout {
  const raw = value as Partial<OrganizerLayout> | null;
  const areas: OrganizerArea[] = [];
  const seen = new Set<string>();
  function paths(list: unknown) {
    if (!Array.isArray(list)) return [];
    const result: string[] = [];
    for (const path of list) {
      if (typeof path !== "string" || !path) continue;
      const key = shortcutKey(path);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(key);
    }
    return result;
  }
  if (Array.isArray(raw?.areas)) {
    for (const a of raw.areas) {
      if (
        !a ||
        typeof a.id !== "string" ||
        !a.id ||
        typeof a.name !== "string" ||
        ![a.x, a.y, a.width, a.height].every(Number.isSafeInteger) ||
        a.x < 0 ||
        a.y < 0 ||
        a.width < MIN_WIDTH ||
        a.height < MIN_HEIGHT ||
        areas.some((b) => b.id === a.id || intersects(a, b))
      )
        continue;
      const { id, name, x, y, width, height } = a;
      const area: OrganizerArea = {
        id,
        name,
        x,
        y,
        width,
        height,
        paths: paths(a.paths),
      };
      if (a.seeded === true && id.startsWith("default-")) area.seeded = true;
      const wall = readWallpaper(a.wallpaper);
      if (wall) area.wallpaper = wall;
      areas.push(area);
    }
  }
  const sizes = Object.fromEntries(
    Object.entries(raw?.sizes ?? {})
      .filter(([path, size]) => path && (size === "small" || size === "large"))
      .map(([path, size]) => [shortcutKey(path), size]),
  );
  return {
    areas,
    ...(Object.keys(sizes).length ? { sizes } : {}),
    loose: paths(raw?.loose),
    ...(raw?.looseCollapsed === true ? { looseCollapsed: true } : {}),
  };
}

// 只投影本次扫描可见的条目，扫描失败或磁盘暂时不可用时不抹掉原来的顺序。
// 未登记且未被显式放入未分区的新增项，若存在对应类型的默认分区（default-<kind>），自动归入其中。
export function projectShortcuts(
  layout: OrganizerLayout,
  items: DesktopShortcut[],
) {
  const remaining = new Map(
    items.map((item) => [shortcutKey(item.path), item]),
  );
  const take = (keys: string[]) =>
    keys.flatMap((key) => {
      const item = remaining.get(key);
      remaining.delete(key);
      return item ? [item] : [];
    });
  const groups = new Map(
    layout.areas.map((area) => [area.id, take(area.paths)]),
  );
  const loose = take(layout.loose);
  for (const item of remaining.values()) {
    const defaultBucket = groups.get("default-" + item.kind);
    if (defaultBucket) {
      defaultBucket.push(item);
    } else {
      loose.push(item);
    }
  }
  groups.set("", loose);
  return groups;
}

export interface DropTarget {
  area: string;
  anchor?: string;
  after?: boolean;
}

export function moveShortcut(
  layout: OrganizerLayout,
  looseItems: DesktopShortcut[],
  key: string,
  target: DropTarget,
  targetAreaItems?: DesktopShortcut[],
): OrganizerLayout {
  if (
    key === target.anchor ||
    (target.area && !layout.areas.some((a) => a.id === target.area))
  ) {
    return layout;
  }
  const reorder = (id: string, paths: string[]) => {
    const next = paths.filter((path) => path !== key);
    if (id !== target.area) return next;
    const index = target.anchor ? next.indexOf(target.anchor) : -1;
    next.splice(
      index < 0 ? next.length : index + Number(!!target.after),
      0,
      key,
    );
    return next;
  };
  // 只有用户手动排列未分区时才固定扫描顺序，后续新增项自然追加。
  const loose = target.area
    ? layout.loose
    : [
        ...new Set([
          ...layout.loose,
          ...looseItems.map((item) => shortcutKey(item.path)),
        ]),
      ];
  return {
    ...layout,
    areas: layout.areas.map((area) => {
      const isTarget = area.id === target.area;
      if (!isTarget && !area.paths.includes(key)) return area;
      // 用户在分区内手动重排时，同步固定自动归入该区的当前可见项顺序
      const basePaths =
        isTarget && targetAreaItems?.length
          ? [
              ...new Set([
                ...area.paths,
                ...targetAreaItems.map((item) => shortcutKey(item.path)),
              ]),
            ]
          : area.paths;
      const next = { ...area, paths: reorder(area.id, basePaths) };
      delete next.seeded;
      return next;
    }),
    loose: reorder("", loose),
  };
}

export type GeometryAction = "draw" | "move" | "resize";

/** 仅为从未设置过布局的卡片生成首版。手动清空后的空数组也是有效布局。 */
export function classifyShortcuts(
  items: DesktopShortcut[],
  width: number,
  tileHeight: number,
): OrganizerLayout {
  const categories = [
    ["app", "应用与快捷方式"],
    ["url", "网页捷径"],
    ["folder", "桌面文件夹"],
    ["file", "桌面文件"],
  ]
    .map(([kind, name]) => ({
      id: "default-" + kind,
      seeded: true,
      name,
      paths: items
        .filter((item) => item.kind === kind)
        .map((item) => shortcutKey(item.path)),
    }))
    .filter((group) => group.paths.length);
  return { areas: placeGroups(categories, width, tileHeight), loose: [] };
}

export function placeGroups(
  categories: Omit<OrganizerArea, keyof AreaRect>[],
  width: number,
  tileHeight: number,
  top = 0,
) {
  const gap = 8;
  const cols = width >= 376 && categories.length > 1 ? 2 : 1;
  const w = Math.max(MIN_WIDTH, Math.floor((width - gap * (cols - 1)) / cols));
  const areas: OrganizerArea[] = [];
  let y = top;
  for (let i = 0; i < categories.length; i += cols) {
    const row = categories.slice(i, i + cols);
    const count = Math.min(
      2,
      Math.max(...row.map((group) => group.paths.length)),
    );
    const height = Math.max(
      MIN_HEIGHT,
      44 + count * tileHeight + (count - 1) * gap,
    );
    row.forEach((group, index) => {
      areas.push({
        ...group,
        x: index * (w + gap),
        y,
        width: row.length === 1 ? Math.max(w, width) : w,
        height,
      });
    });
    y += height + gap;
  }
  return areas;
}

export interface AlignmentGuides {
  x?: number;
  y?: number;
}

const SNAP_DISTANCE = 6;

/** 拖画可同时对齐起点和终点，缩放固定左上角，移动保持尺寸。 */
export function alignOrganizerRect(
  raw: AreaRect,
  action: GeometryAction,
  origin: AreaRect,
  others: AreaRect[],
  bounds: { width: number; height: number },
) {
  const guides: AlignmentGuides = {};
  const rect = { ...raw };
  for (const axis of ["x", "y"] as const) {
    const size = axis === "x" ? "width" : "height";
    const limit = bounds[size];
    const minimum = axis === "x" ? MIN_WIDTH : MIN_HEIGHT;
    const start = raw[axis];
    const end = start + raw[size];
    const reverse = action === "draw" && start < origin[axis];
    const edges = action === "move" ? [start, end] : [reverse ? start : end];
    let best = SNAP_DISTANCE + 1;
    const tryLine = (edge: number, line: number) => {
      const delta = line - edge;
      if (Math.abs(delta) >= Math.abs(best)) return;
      const pos = start + (action === "move" || reverse ? delta : 0);
      const length =
        raw[size] + (action === "move" ? 0 : reverse ? -delta : delta);
      if (pos < 0 || pos + length > limit || length < minimum) return;
      best = delta;
      guides[axis] = line;
      rect[axis] = pos;
      rect[size] = length;
    };
    for (const other of others) {
      for (const edge of edges) {
        tryLine(edge, other[axis]);
        tryLine(edge, other[axis] + other[size]);
      }
      if (action === "move") {
        tryLine(
          Math.round((start + end) / 2),
          other[axis] + Math.round(other[size] / 2),
        );
      }
    }
    for (const edge of edges) {
      tryLine(edge, 0);
      tryLine(edge, limit);
    }
    if (action === "move" && axis === "x") {
      tryLine(Math.round((start + end) / 2), Math.round(limit / 2));
    }
    if (action === "draw") {
      // 起点单独吸附，优先显示跟随指针的辅助线。按住 Alt 时两端都恢复自由绘制。
      const fixed = reverse ? end : start;
      const lines = [
        0,
        limit,
        ...others.flatMap((a) => [a[axis], a[axis] + a[size]]),
      ];
      const nearest = lines.reduce((a, b) =>
        Math.abs(a - fixed) <= Math.abs(b - fixed) ? a : b,
      );
      const delta = nearest - fixed;
      const length = rect[size] + (reverse ? delta : -delta);
      if (Math.abs(delta) <= SNAP_DISTANCE && length >= minimum) {
        if (!reverse) rect[axis] = nearest;
        rect[size] = length;
        guides[axis] ??= nearest;
      }
    }
  }
  // 吸附不能把原本可用的位置挤入另一个分区。
  if (
    others.some((a) => intersects(a, rect)) &&
    !others.some((a) => intersects(a, raw))
  ) {
    return { rect: raw, guides: {} as AlignmentGuides };
  }
  return { rect, guides };
}

export function changeRect(
  action: GeometryAction,
  rect: AreaRect,
  dx: number,
  dy: number,
  bounds: { width: number; height: number },
): AreaRect {
  const clamp = (n: number, min: number, max: number) =>
    Math.max(min, Math.min(max, n));
  const { x, y, width, height } = rect;
  if (action === "move") {
    return {
      x: clamp(x + dx, 0, bounds.width - width),
      y: clamp(y + dy, 0, bounds.height - height),
      width,
      height,
    };
  }
  if (action === "resize") {
    return {
      x,
      y,
      width: clamp(width + dx, MIN_WIDTH, bounds.width - x),
      height: clamp(height + dy, MIN_HEIGHT, bounds.height - y),
    };
  }
  const w = clamp(Math.abs(dx), MIN_WIDTH, bounds.width);
  const h = clamp(Math.abs(dy), MIN_HEIGHT, bounds.height);
  return {
    x: clamp(dx < 0 ? x - w : x, 0, bounds.width - w),
    y: clamp(dy < 0 ? y - h : y, 0, bounds.height - h),
    width: w,
    height: h,
  };
}
