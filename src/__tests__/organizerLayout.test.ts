import { describe, expect, it } from "vitest";
import {
  alignOrganizerRect,
  classifyShortcuts,
  changeRect,
  intersects,
  moveShortcut,
  projectShortcuts,
  readOrganizerLayout,
  MIN_HEIGHT,
  MIN_WIDTH,
} from "../shared/organizerLayout";

import { suggestCategory, suggestGroups, applySuggestions } from "../shared/organizerSuggestions";

const rect = { x: 10, y: 20, width: 150, height: 130 };
const bounds = { width: 400, height: 300 };
const area = { ...rect, id: "work", name: "工作", paths: ["D:/A", "d:/b"] };
const layout = readOrganizerLayout({
  areas: [area, { ...area, x: 180, id: "play", name: "休闲", paths: [] }],
  loose: ["d:/c"],
});
const items = ["d:/a", "D:/B", "D:/C", "D:/D"].map((path) => ({
  name: "同名项",
  kind: "app",
  scope: "user",
  path,
}));

describe("推荐与自定义尺寸", () => {
  it("以现有桌面元信息按用途推荐，未知应用回退", () => {
    const category = (name: string, kind = "app") =>
      suggestCategory({ ...items[0], name, path: "D:/" + name, kind });
    expect(category("Visual Studio Code")).toBe("开发工具");
    expect(category("微信")).toBe("办公协作");
    expect(category("Figma")).toBe("设计创作");
    expect(category("Spotify")).toBe("影音娱乐");
    expect(category("Everything")).toBe("系统工具");
    expect(category("报表.xlsx", "file")).toBe("办公文档");
    expect(category("新程序")).toBe("其他应用");
  });
  it("只采纳选中的建议，保留已有分区、失联项目、折叠与图标尺寸", () => {
    const source = readOrganizerLayout({
      areas: [
        { ...area, paths: ["d:/a"], wallpaper: { id: "a".repeat(64), opacity: 35 } },
        { ...area, x: 180, id: "default-app", seeded: true, paths: ["d:/b", "d:/missing"] },
      ],
      loose: ["d:/c", "d:/d"],
      looseCollapsed: true,
      sizes: { "D:/B": "large", "D:/D": "invalid" },
    });
    const scan = items.map((item, i) => ({
      ...item,
      name: ["VS Code", "Docker", "开发工具", "Word"][i],
    }));
    expect(suggestGroups(source, scan, false).flatMap((g) => g.items)).toEqual(scan.slice(2));
    const groups = suggestGroups(source, scan, true);
    const next = applySuggestions(source, [groups[0]], 400, 58);
    expect(next.areas[0]).toEqual(source.areas[0]);
    expect(next.areas[1].paths).toEqual(["d:/missing"]);
    expect(next.areas[2].paths).toEqual(["d:/b", "d:/c"]);
    expect(next.areas[2].y).toBeGreaterThan(150);
    expect(next.loose).toEqual(["d:/d"]);
    expect(next.looseCollapsed).toBe(true);
    expect(next.sizes).toEqual({ "d:/b": "large" });
    expect(readOrganizerLayout(next)).toEqual(next);
    expect(suggestGroups(next, scan, true).map((g) => g.name)).toEqual(["办公协作"]);
  });
  it("重排后默认区退出自动推荐，未编辑的默认区可自动替换", () => {
    const source = classifyShortcuts(items, 400, 58);
    const manual = moveShortcut(source, [], "d:/b", { area: "default-app", anchor: "d:/a" });
    expect(manual.areas[0].seeded).toBeUndefined();
    const picked = suggestGroups(source, items, true);
    const next = applySuggestions(source, picked, 400, 58);
    expect(next.areas).toHaveLength(1);
    expect(next.areas[0].id).not.toBe("default-app");
    expect(next.areas[0].paths).toEqual(source.areas[0].paths);
  });
});

describe("桌面快捷整理自定义分区", () => {
  it("仅用非空分类建立默认分区，窄卡片单列、宽卡片双列", () => {
    const batch = [...items, { ...items[0], kind: "file", path: "D:/E" }];
    const wide = classifyShortcuts(batch, 400, 58);
    expect(wide.areas.map((a) => a.paths)).toEqual([["d:/a", "d:/b", "d:/c", "d:/d"], ["d:/e"]]);
    expect(wide.areas[1].x).toBeGreaterThan(wide.areas[0].width);
    const narrow = classifyShortcuts(batch, 250, 58);
    expect(narrow.areas[1].y).toBeGreaterThan(narrow.areas[0].height);
    expect(readOrganizerLayout(narrow)).toEqual(narrow);
  });

  it("按最近边和中心吸附，超出 6 像素时自由移动", () => {
    const snap = (x: number, y: number) =>
      alignOrganizerRect({ ...rect, x, y }, "move", rect, [rect], bounds);
    expect(snap(166, 16)).toEqual({ rect: { ...rect, x: 160 }, guides: { x: 160, y: 20 } });
    expect(snap(167, 27).guides).toEqual({});
    expect(alignOrganizerRect({ ...rect, x: 121 }, "move", rect, [], bounds).guides.x).toBe(200);
    expect(snap(158, 18).rect.x).toBe(160);
  });

  it("缩放和反向画框只吸附活动边，遵守最小尺寸", () => {
    const neighbor = { ...rect, x: 190 };
    const resized = alignOrganizerRect(
      { ...rect, width: 176, height: 135 },
      "resize",
      rect,
      [neighbor],
      bounds,
    );
    expect(resized.rect).toEqual({ ...rect, width: 180 });
    expect(resized.guides).toEqual({ x: 190, y: 150 });
    const reverse = alignOrganizerRect(
      { ...rect, x: 165, y: 22 },
      "draw",
      { ...rect, x: 315, y: 152 },
      [rect],
      bounds,
    );
    expect(reverse.rect).toEqual({ x: 160, y: 20, width: 155, height: 130 });
    const forward = alignOrganizerRect(
      { ...rect, x: 163, y: 24 },
      "draw",
      { ...rect, x: 163, y: 24 },
      [rect],
      bounds,
    );
    expect(forward.rect).toEqual({ x: 160, y: 20, width: 153, height: 130 });
    expect(
      alignOrganizerRect({ ...rect, width: 128 }, "resize", rect, [{ ...rect, x: 135 }], bounds)
        .rect.width,
    ).toBe(128);
  });

  it("换区保留独立的壁纸和折叠状态，并过滤异常的图片引用", () => {
    const id = "a".repeat(64);
    const source = readOrganizerLayout({
      ...layout,
      looseCollapsed: true,
      areas: layout.areas.map((a, i) => ({
        ...a,
        wallpaper: { id: i ? "../错误" : id, opacity: 120 },
      })),
    });
    const next = moveShortcut(source, items, "d:/a", { area: "play" });
    expect(next.areas[0].wallpaper).toEqual({ id, opacity: 100 });
    expect(next.areas[1].wallpaper).toBeUndefined();
    expect(next.looseCollapsed).toBe(true);
  });
  it("允许反向拉框、贴边，限制最小尺寸和移动范围", () => {
    expect(changeRect("draw", { ...rect, x: 200, y: 200 }, -150, -120, bounds)).toEqual({
      x: 50,
      y: 80,
      width: 150,
      height: 120,
    });
    expect(changeRect("move", rect, -100, 500, bounds)).toEqual({ ...rect, x: 0, y: 170 });
    expect(changeRect("resize", rect, -500, -500, bounds)).toEqual({
      ...rect,
      width: MIN_WIDTH,
      height: MIN_HEIGHT,
    });
    expect(changeRect("resize", rect, 500, 500, bounds)).toEqual({
      ...rect,
      width: 390,
      height: 280,
    });
    expect(intersects(rect, { ...rect, x: 160 })).toBe(false);
    expect(intersects(rect, { ...rect, x: 159 })).toBe(true);
  });

  it("兼容旧配置，忽略无效和重叠区域，路径按扫描端规则去重", () => {
    expect(readOrganizerLayout(undefined)).toEqual({ areas: [], loose: [] });
    const parsed = readOrganizerLayout({
      areas: [null, { ...area, x: -10 }, area, { ...area, id: "overlap" }],
      loose: ["d:/a", "D:/C", "d:/c", null],
    });
    expect(parsed.areas).toHaveLength(1);
    expect(parsed.loose).toEqual(["d:/c"]);
  });

  it("不同桌面同名项按路径分配，扫描暂时失败或漏项不抹掉配置", () => {
    expect(projectShortcuts(layout, []).get("work")).toEqual([]);
    expect(projectShortcuts(layout, items.slice(1)).get("work")).toEqual([items[1]]);
    const groups = projectShortcuts(layout, [...items].reverse());
    expect(groups.get("work")).toEqual(items.slice(0, 2));
    expect(groups.get("")).toEqual(items.slice(2));
  });

  it("同区前插、后插、跨区转移及拖回未分区均保留唯一归属", () => {
    const loose = items.slice(2);
    const first = moveShortcut(layout, loose, "d:/b", { area: "work", anchor: "d:/a" });
    expect(first.areas[0].paths).toEqual(["d:/b", "d:/a"]);
    const second = moveShortcut(first, loose, "d:/b", {
      area: "work",
      anchor: "d:/a",
      after: true,
    });
    expect(second).toEqual(layout);
    const third = moveShortcut(second, loose, "d:/b", { area: "play" });
    expect(third.areas.map((a) => a.paths)).toEqual([["d:/a"], ["d:/b"]]);
    const fourth = moveShortcut(third, loose, "d:/b", { area: "", anchor: "d:/d" });
    expect(fourth.loose).toEqual(["d:/c", "d:/b", "d:/d"]);
    expect(fourth.areas[1].paths).toEqual([]);
    expect(moveShortcut(fourth, loose, "d:/b", { area: "missing" })).toBe(fourth);
  });

  it("未分区可独立排序，新扫描的项保留且不写入图标数据", () => {
    const next = moveShortcut(layout, items.slice(2), "d:/d", { area: "", anchor: "d:/c" });
    expect(next.loose).toEqual(["d:/d", "d:/c"]);
    const extra = { ...items[0], path: "D:/E", iconDataUrl: "data:image/png;base64,test" };
    expect(projectShortcuts(next, [extra, ...items]).get("")).toEqual([items[3], items[2], extra]);
    expect(layout.loose).toEqual(["d:/c"]);
  });

  it("新增项自动归入对应类型的默认分区，显式拖入未分区的项保留在未分区且支持区内置换排序", () => {
    const initialItems = [
      { name: "报告.docx", kind: "file", scope: "user", path: "D:/report.docx" },
      { name: "项目", kind: "folder", scope: "user", path: "D:/proj" },
    ];
    const seeded = classifyShortcuts(initialItems, 400, 58);
    const newFile = { name: "新建文档.txt", kind: "file", scope: "user", path: "D:/new.txt" };
    const newFolder = { name: "资料夹", kind: "folder", scope: "user", path: "D:/docs" };
    const newUrl = { name: "官网", kind: "url", scope: "user", path: "D:/site.url" };

    const projected = projectShortcuts(seeded, [...initialItems, newFile, newFolder, newUrl]);
    expect(projected.get("default-file")).toEqual([initialItems[0], newFile]);
    expect(projected.get("default-folder")).toEqual([initialItems[1], newFolder]);
    // 不存在 default-url 时仍归入未分区
    expect(projected.get("")).toEqual([newUrl]);

    // 在默认分区内把旧项拖到自动归入的新项之后，顺序应能准确固定
    const reordered = moveShortcut(
      seeded,
      projected.get("")!,
      "d:/report.docx",
      { area: "default-file", anchor: "d:/new.txt", after: true },
      projected.get("default-file"),
    );
    expect(reordered.areas.find((a) => a.id === "default-file")?.paths).toEqual([
      "d:/new.txt",
      "d:/report.docx",
    ]);

    // 用户显式把自动归入的新文件拖入未分区后，不再被拉回默认分区
    const movedToLoose = moveShortcut(
      seeded,
      projected.get("")!,
      "d:/new.txt",
      { area: "" },
    );
    const afterLoose = projectShortcuts(movedToLoose, [...initialItems, newFile, newFolder, newUrl]);
    expect(afterLoose.get("default-file")).toEqual([initialItems[0]]);
    expect(afterLoose.get("")).toEqual([newUrl, newFile]);
  });
});
