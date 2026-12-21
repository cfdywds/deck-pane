import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent, ReactNode } from "react";
import {
  Check,
  ChevronDown,
  GripVertical,
  Image as ImageIcon,
  Pencil,
  Scan,
  Trash2,
  X,
} from "lucide-react";
import type { DesktopShortcut } from "../shared/ipc";
import { AreaBackground, WallpaperEditor } from "./OrganizerWallpaper";
import {
  alignOrganizerRect,
  classifyShortcuts,
  changeRect,
  intersects,
  MIN_HEIGHT,
  MIN_WIDTH,
  moveShortcut,
  projectShortcuts,
  readOrganizerLayout,
  shortcutKey,
} from "../shared/organizerLayout";
import type {
  AlignmentGuides,
  AreaRect,
  DropTarget,
  GeometryAction,
  OrganizerArea,
  OrganizerLayout,
  ShortcutSize,
} from "../shared/organizerLayout";
import "./OrganizerBoard.css";

interface Props {
  value: unknown;
  items: DesktopShortcut[];
  tileHeight: number;
  tileWidth: number;
  sizeRange: { min: number; max: number };
  renderTile: (item: DesktopShortcut, size?: ShortcutSize) => ReactNode;
  gridStyle: CSSProperties;
  onSave: (layout: OrganizerLayout) => void;
  navigation?: ReactNode;
  editing?: boolean;
  onEditingChange?: (next: boolean) => void;
}

type Action =
  | { type: "tile"; key: string; name: string }
  | { type: GeometryAction; id: string; rect: AreaRect };
type Drag = { pointer: number; x: number; y: number; action: Action; left: number; top: number };
type TileTarget = DropTarget & { axis?: "x" | "y" };
type Preview =
  | { type: "tile"; key: string; target: TileTarget | null }
  | { type: "box"; id: string; rect: AreaRect; invalid: boolean; guides: AlignmentGuides };

function position(rect: AreaRect): CSSProperties {
  return { left: rect.x, top: rect.y, width: rect.width, height: rect.height };
}

// 仅在拖动期间靠近边缘时滚动。优先滚动分区内的列表，到底后再滚动画布。
function scrollAtEdge(root: HTMLElement, e: PointerEvent, tile: boolean) {
  const hit = document.elementFromPoint(e.clientX, e.clientY);
  if (!hit || !root.contains(hit)) return false;
  const list = tile && hit.closest<HTMLElement>(".organizer-list");
  const viewport = hit.closest<HTMLElement>(".organizer-viewport");
  for (const el of [list, viewport]) {
    if (!el) continue;
    const box = el.getBoundingClientRect();
    const step = (pos: number, low: number, high: number) =>
      pos < low + 14 ? -5 : pos > high - 14 ? 5 : 0;
    const before = el.scrollTop;
    const left = el.scrollLeft;
    el.scrollTop += step(e.clientY, box.top, box.bottom);
    if (el === viewport) el.scrollLeft += step(e.clientX, box.left, box.right);
    if (before !== el.scrollTop || left !== el.scrollLeft) return true;
  }
  return false;
}

function dropTarget(root: HTMLElement, x: number, y: number): TileTarget | null {
  const hit = document.elementFromPoint(x, y);
  const group = hit?.closest<HTMLElement>("[data-area]");
  if (!group || !root.contains(group)) return null;
  const area = group.dataset.area!;
  let tile = hit?.closest<HTMLElement>("[data-shortcut]");
  // 网格间隙也属于插入位置，只有最后一行末尾和分区空白才追加。
  if (!tile && hit?.matches(".organizer-list > [data-tiles]")) {
    const margin = (parseFloat(getComputedStyle(hit).gap) || 0) / 2;
    // 混合尺寸下不同排的列数不同，按真实边界判断间隙归属。
    tile = Array.from(hit.children).find((child) => {
      const box = child.getBoundingClientRect();
      return (
        x >= box.left - margin &&
        x <= box.right + margin &&
        y >= box.top - margin &&
        y <= box.bottom + margin
      );
    }) as HTMLElement | undefined;
  }
  if (!tile) return { area };
  const rect = tile.getBoundingClientRect();
  const adjacent = [tile.previousElementSibling, tile.nextElementSibling].some(
    (neighbor) => neighbor && Math.abs(neighbor.getBoundingClientRect().top - rect.top) < 1,
  );
  const axis = adjacent ? "x" : "y";
  const after = axis === "y" ? y >= rect.top + rect.height / 2 : x >= rect.left + rect.width / 2;
  return { area, anchor: tile.dataset.shortcut, after, axis };
}

function AreaTitle({
  area,
  editing,
  onWallpaper,
  onRename,
  onRemove,
  onMove,
}: {
  area: OrganizerArea;
  editing: boolean;
  onWallpaper: () => void;
  onRename: (name: string) => void;
  onRemove: () => void;
  onMove: (event: PointerEvent) => void;
}) {
  const [mode, setMode] = useState<"rename" | "delete" | null>(null);
  if (editing && mode === "rename") {
    return (
      <input
        autoFocus
        aria-label="分区名称"
        defaultValue={area.name}
        maxLength={32}
        className="td-input-surface w-full rounded-md px-1.5 h-6 text-[0.6875rem]"
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.currentTarget.value = area.name;
            event.currentTarget.blur();
          } else if (event.key === "Enter") event.currentTarget.blur();
        }}
        onBlur={(event) => {
          const name = event.currentTarget.value.trim();
          setMode(null);
          if (name && name !== area.name) onRename(name);
        }}
      />
    );
  }
  if (editing && mode === "delete") {
    return (
      <div className="flex items-center justify-between text-[0.6875rem] h-6">
        <button
          type="button"
          className="text-rose-500 font-semibold px-1"
          title="图标将回到未分区，不删除文件"
          onClick={onRemove}
        >
          确认移除
        </button>
        <button type="button" aria-label="取消移除" onClick={() => setMode(null)}>
          <X size={14} />
        </button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1 h-6">
      <div
        className={`flex items-center gap-1 min-w-0 flex-1 font-semibold text-[0.6875rem] h-full ${editing ? "cursor-move" : ""}`}
        title={editing ? "拖动标题移动分区" : area.name}
        onPointerDown={onMove}
      >
        {editing && <GripVertical size={13} className="shrink-0 opacity-60" />}
        <span className="truncate">{area.name}</span>
      </div>
      {editing && (
        <>
          <button
            type="button"
            className="td-surface-hover rounded p-1"
            title="设置分区壁纸"
            onClick={onWallpaper}
          >
            <ImageIcon size={12} />
          </button>
          <button
            type="button"
            className="td-surface-hover rounded p-1"
            title="重命名分区"
            onClick={() => setMode("rename")}
          >
            <Pencil size={12} />
          </button>
          <button
            type="button"
            className="td-surface-hover rounded p-1"
            title="移除分区，图标回到未分区"
            onClick={() => setMode("delete")}
          >
            <Trash2 size={12} />
          </button>
        </>
      )}
    </div>
  );
}

export function OrganizerBoard({
  value,
  items,
  tileHeight,
  tileWidth,
  sizeRange,
  renderTile,
  gridStyle,
  onSave,
  navigation,
  editing: controlledEditing,
  onEditingChange,
}: Props) {
  const layout = useMemo(() => readOrganizerLayout(value), [value]);
  const groups = useMemo(() => projectShortcuts(layout, items), [layout, items]);
  const loose = groups.get("")!;
  const [internalEditing, setInternalEditing] = useState(
    () => !layout.areas.length && !layout.loose.length,
  );
  const editing = controlledEditing ?? internalEditing;
  const setEditing = (next: boolean) => {
    if (controlledEditing === undefined) {
      setInternalEditing(next);
    }
    onEditingChange?.(next);
  };
  const collapsed = layout.looseCollapsed ?? false;
  const [preview, setPreview] = useState<Preview | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const [wallpaperId, setWallpaperId] = useState<string>();
  const wallpaperArea = layout.areas.find((area) => area.id === wallpaperId);
  const initialized = useRef(false);
  useEffect(() => {
    if (value != null || initialized.current || !items.length || !canvas.current) return;
    const initial = classifyShortcuts(items, canvas.current.clientWidth || MIN_WIDTH, tileHeight);
    if (initial.areas.length) {
      initialized.current = true;
      onSave(initial);
    }
  }, [value, items, tileHeight, onSave]);
  const drag = useRef<Drag | null>(null);
  const scrollFrame = useRef(0);
  const scrollDelay = useRef(0);
  const label = useRef<HTMLSpanElement>(null);
  const rendered = useMemo(
    () =>
      new Map(
        items.map((item) => {
          const key = shortcutKey(item.path);
          return [key, renderTile(item, layout.sizes?.[key])];
        }),
      ),
    [items, renderTile, layout.sizes],
  );

  function cancel() {
    window.clearTimeout(scrollDelay.current);
    cancelAnimationFrame(scrollFrame.current);
    const pointer = drag.current?.pointer;
    drag.current = null;
    if (label.current) {
      label.current.hidden = true;
      label.current.textContent = "";
    }
    if (pointer !== undefined && root.current?.hasPointerCapture(pointer)) {
      root.current.releasePointerCapture(pointer);
    }
    setPreview(null);
  }

  useEffect(() => {
    if (!editing) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
    };
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", key);
    return () => {
      window.clearTimeout(scrollDelay.current);
      cancelAnimationFrame(scrollFrame.current);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", key);
    };
  }, [editing]);

  function start(e: PointerEvent, action: Action) {
    if (!editing || drag.current || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    root.current!.setPointerCapture(e.pointerId);
    const { left, top } = canvas.current!.getBoundingClientRect();
    drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, action, left, top };
  }

  // 指针捕获期间事件目标固定为编辑器，用实际坐标判断接收区。
  function locate(e: PointerEvent): Preview | null {
    const current = drag.current;
    if (!current || e.pointerId !== current.pointer) return null;
    const dx = e.clientX - current.x;
    const dy = e.clientY - current.y;
    if (Math.hypot(dx, dy) < 4) {
      if (label.current) label.current.hidden = true;
      return null;
    }
    const action = current.action;
    if (action.type === "tile") {
      const editor = root.current!;
      const target = dropTarget(editor, e.clientX, e.clientY);
      const tag = label.current!;
      const box = editor.getBoundingClientRect();
      tag.hidden = false;
      if (tag.textContent !== action.name) tag.textContent = action.name;
      tag.style.left =
        Math.max(0, Math.min(box.width - tag.offsetWidth, e.clientX - box.left + 10)) + "px";
      tag.style.top =
        Math.max(0, Math.min(box.height - tag.offsetHeight, e.clientY - box.top - 30)) + "px";
      return { type: "tile", key: action.key, target };
    }
    const board = canvas.current!;
    const { left, top } = board.getBoundingClientRect();
    const bounds = { width: board.clientWidth, height: board.clientHeight };
    const raw = changeRect(
      action.type,
      action.rect,
      Math.round(dx + current.left - left),
      Math.round(dy + current.top - top),
      bounds,
    );
    const others = layout.areas.filter((a) => a.id !== action.id);
    const { rect, guides } = e.altKey
      ? { rect: raw, guides: {} }
      : alignOrganizerRect(raw, action.type, action.rect, others, bounds);
    const invalid = others.some((a) => intersects(a, rect));
    return { type: "box", id: action.id, rect, invalid, guides };
  }

  function track(e: PointerEvent) {
    if (drag.current?.pointer !== e.pointerId) return;
    window.clearTimeout(scrollDelay.current);
    cancelAnimationFrame(scrollFrame.current);
    const tick = () => {
      if (!drag.current || !root.current) return;
      if (scrollAtEdge(root.current, e, drag.current.action.type === "tile")) {
        setPreview(locate(e));
        scrollFrame.current = requestAnimationFrame(tick);
      }
    };
    // 从未分区拖入画布一定会经过边缘，短暂停留后才滚动，避免目标突然移位。
    scrollFrame.current = requestAnimationFrame(() => {
      const next = locate(e);
      setPreview(next);
      if (next) scrollDelay.current = window.setTimeout(tick, 130);
    });
  }

  function finish(e: PointerEvent) {
    if (drag.current?.pointer !== e.pointerId) return;
    const result = locate(e);
    cancel();
    if (!result) return;
    if (result.type === "tile") {
      if (!result.target) return;
      const next = moveShortcut(
        layout,
        loose,
        result.key,
        result.target,
        result.target.area ? groups.get(result.target.area) : undefined,
      );
      if (next !== layout) onSave(next);
    } else if (!result.invalid) {
      if (result.id) {
        updateArea(result.id, result.rect);
      } else {
        const names = new Set(layout.areas.map((a) => a.name));
        let n = 1;
        while (names.has("分区 " + n)) n++;
        const area = { ...result.rect, id: crypto.randomUUID(), name: "分区 " + n, paths: [] };
        onSave({ ...layout, areas: [...layout.areas, area] });
      }
    }
  }

  function updateArea(id: string, patch: Partial<Omit<OrganizerArea, "paths" | "id">>) {
    onSave({
      ...layout,
      areas: layout.areas.map((a) => (a.id === id ? { ...a, ...patch, seeded: undefined } : a)),
    });
  }

  function setTileSize(key: string, value: string) {
    const sizes = { ...layout.sizes };
    if (value === "small" || value === "large") sizes[key] = value;
    else delete sizes[key];
    onSave({ ...layout, sizes });
  }

  const target = preview?.type === "tile" ? preview.target : null;
  function tiles(id: string) {
    const shortcuts = groups.get(id)!;
    if (!shortcuts.length) {
      return (
        <div className="m-auto text-[0.625rem] text-[var(--td-text-muted)]">
          {editing ? "拖入图标" : "暂无图标"}
        </div>
      );
    }
    const mixed = shortcuts.some((item) => layout.sizes?.[shortcutKey(item.path)]);
    return (
      <div
        data-tiles=""
        className={mixed ? "flex flex-wrap items-start content-start" : "grid content-start"}
        style={gridStyle}
      >
        {shortcuts.map((item) => {
          const key = shortcutKey(item.path);
          const size = layout.sizes?.[key];
          const width =
            size === "small" ? sizeRange.min : size === "large" ? sizeRange.max : tileWidth;
          return (
            <div
              key={key}
              data-shortcut={key}
              data-size={size}
              style={mixed ? { flex: "0 1 " + width + "px", maxWidth: "100%" } : undefined}
              data-dragging={(preview?.type === "tile" && preview.key === key) || undefined}
              data-insert={target?.anchor === key ? (target.after ? "after" : "before") : undefined}
              data-axis={target?.anchor === key ? target.axis : undefined}
              onPointerDown={(e) => start(e, { type: "tile", key, name: item.name })}
            >
              <div inert={editing}>{rendered.get(key)}</div>
              {editing && (
                <select
                  className="organizer-size"
                  aria-label={item.name + " 磁贴大小"}
                  title="调整磁贴大小"
                  onPointerDown={(e) => e.stopPropagation()}
                  value={size ?? "normal"}
                  onChange={(e) => setTileSize(key, e.currentTarget.value)}
                >
                  <option value="small">小</option>
                  <option value="normal">中</option>
                  <option value="large">大</option>
                </select>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  // 坐标采用卡内逻辑像素。抽屉或卡片变窄时提供滚动，不覆盖原布局。
  const right = Math.max(0, ...layout.areas.map((a) => a.x + a.width));
  const bottom = Math.max(0, ...layout.areas.map((a) => a.y + a.height));
  const showCanvas = editing || layout.areas.length > 0;
  return (
    <div
      ref={root}
      className="organizer-board relative flex flex-1 flex-col gap-1.5 select-none"
      data-editing={editing}
      onPointerMove={track}
      onPointerUp={finish}
      onPointerCancel={cancel}
      onLostPointerCapture={(e) => {
        if (e.target === root.current) cancel();
      }}
      onDragStart={(e) => e.preventDefault()}
    >
      {navigation && (
        <div className="organizer-tools td-surface-item border td-border-soft">
          {navigation}
          <button
            type="button"
            data-active={editing}
            className="td-surface-tab"
            onClick={() => {
              cancel();
              setEditing(!editing);
            }}
          >
            {editing ? <Check size={12} /> : <Pencil size={12} />}
            {editing ? "完成" : "编辑分区"}
          </button>
        </div>
      )}
      {editing && (
        <div
          className="organizer-hint flex items-center justify-between gap-2 text-[0.625rem] text-[var(--td-text-muted)]"
          role="status"
        >
          <span>
            {preview?.type === "box" && preview.invalid
              ? "分区不能重叠，请调整位置"
              : "拖画分区 · 拖动图标排序 · 右上角调大小 · Alt 暂停吸附"}
          </span>
          {!navigation && (
            <button
              type="button"
              data-active="true"
              className="td-surface-tab inline-flex items-center gap-1 px-2 py-0.5 rounded-lg shrink-0 cursor-pointer"
              onClick={() => {
                cancel();
                setEditing(false);
              }}
            >
              <Check size={12} />
              <span>完成</span>
            </button>
          )}
        </div>
      )}
      {showCanvas && (
        <div
          className="organizer-viewport flex-1 overflow-auto rounded-xl"
          onWheel={(event) => {
            // 横向浏览窄卡片里的分区时，不让桌面工作区同时翻页。
            const viewport = event.currentTarget;
            if ((event.deltaX || event.shiftKey) && viewport.scrollWidth > viewport.clientWidth) {
              event.stopPropagation();
            }
          }}
        >
          <div
            ref={canvas}
            className="organizer-canvas relative h-full"
            data-testid="organizer-canvas"
            style={{
              minWidth: Math.max(MIN_WIDTH, right),
              minHeight: bottom + (editing ? (bottom ? MIN_HEIGHT * 2 : MIN_HEIGHT) : 0),
            }}
            onPointerDown={(e) => {
              if (e.target !== e.currentTarget) return;
              const box = e.currentTarget.getBoundingClientRect();
              start(e, {
                type: "draw",
                id: "",
                rect: {
                  x: Math.round(e.clientX - box.left),
                  y: Math.round(e.clientY - box.top),
                  width: 0,
                  height: 0,
                },
              });
            }}
          >
            {!layout.areas.length && !preview && (
              <div className="absolute inset-0 flex flex-col gap-1 items-center justify-center pointer-events-none text-[var(--td-text-muted)]">
                <Scan size={22} strokeWidth={1.5} />
                <span className="text-[0.6875rem]">拖出第一个矩形分区</span>
              </div>
            )}
            {layout.areas.map((area) => (
              <section
                key={area.id}
                aria-label={area.name}
                data-area={area.id}
                data-over={target?.area === area.id}
                className="organizer-zone td-surface-item absolute rounded-xl flex flex-col p-1.5"
                style={position(area)}
              >
                {area.wallpaper && <AreaBackground wallpaper={area.wallpaper} />}
                <AreaTitle
                  key={String(editing)}
                  area={area}
                  editing={editing}
                  onWallpaper={() => setWallpaperId(area.id)}
                  onMove={(e) => start(e, { type: "move", id: area.id, rect: area })}
                  onRename={(name) => updateArea(area.id, { name })}
                  onRemove={() =>
                    onSave({
                      ...layout,
                      areas: layout.areas.filter((a) => a.id !== area.id),
                      loose: [...layout.loose, ...area.paths],
                    })
                  }
                />
                <div className="organizer-list flex-1 min-h-0 overflow-y-auto mt-1">
                  {tiles(area.id)}
                </div>
                {editing && (
                  <div
                    className="organizer-grip"
                    title="拖动调整分区大小"
                    onPointerDown={(e) => start(e, { type: "resize", id: area.id, rect: area })}
                  />
                )}
              </section>
            ))}
            {preview?.type === "box" && (
              <div
                className="organizer-preview rounded-xl absolute pointer-events-none"
                data-invalid={preview.invalid}
                style={position(preview.rect)}
              />
            )}
            {preview?.type === "box" && preview.guides.x != null && (
              <div
                className="organizer-guide"
                data-guide="x"
                style={{ left: "min(" + preview.guides.x + "px, 100% - 1px)" }}
              />
            )}
            {preview?.type === "box" && preview.guides.y != null && (
              <div
                className="organizer-guide"
                data-guide="y"
                style={{ top: "min(" + preview.guides.y + "px, 100% - 1px)" }}
              />
            )}
          </div>
        </div>
      )}
      {(editing || loose.length > 0 || !showCanvas) && (
        <section
          data-area=""
          data-folded={collapsed}
          aria-label="未分区"
          data-over={target?.area === ""}
          className="organizer-zone rounded-xl p-1.5 flex flex-col"
        >
          <button
            type="button"
            className="text-[0.6875rem] font-semibold flex items-center gap-1"
            aria-expanded={!collapsed}
            onClick={() => onSave({ ...layout, looseCollapsed: !collapsed })}
          >
            <ChevronDown size={13} className={collapsed ? "-rotate-90" : ""} />
            未分区 <span className="opacity-60">{loose.length}</span>
          </button>
          {!collapsed && (
            <div className="organizer-list mt-1 overflow-y-auto flex-1">{tiles("")}</div>
          )}
        </section>
      )}
      <span
        ref={label}
        hidden
        aria-hidden="true"
        className="organizer-drag-label truncate max-w-[65%]"
      />
      {wallpaperArea && (
        <WallpaperEditor
          key={wallpaperArea.id}
          area={wallpaperArea}
          onClose={() => setWallpaperId(undefined)}
          onApply={(wallpaper) => {
            updateArea(wallpaperArea.id, { wallpaper });
            setWallpaperId(undefined);
          }}
        />
      )}
    </div>
  );
}
