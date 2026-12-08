# 分辨率自适应、显式分页架构与智能补空设计

- **日期**：2026-12-07
- **状态**：设计待用户评审（评审通过后进入实施计划与编码）
- **关联**：`docs/superpowers/specs/2026-12-01-deck-pane-design.md`、`docs/superpowers/specs/2026-12-03-reminder-and-pagination-design.md`

> **2026-12-07 设计修订：待评审。** 用户已确认小屏空间不足时不增加页码，采用页内纵向滚动；新增卡片先补空，必要时延伸当前页。卡片宽高允许分别缩小，并受最小尺寸和默认尺寸 70% 双重约束。本文原第 3～8 节保留为历史草案，其中与文末「第 9 节修订方案」不一致的内容已作废，不得作为实施依据。第 9 节尚需整体评审。

---

## 1. 背景与核心痛点

当前 `Deck Pane` 在实际使用中暴露出两个相互耦合的桌面布局结构性缺陷：

1. **分辨率 / DPI 切换导致布局崩溃**
   - `DesktopRect` 同时混用工作区百分比（`xPct` / `yPct`）和固定像素尺寸（`width` / `height`）。当切换屏幕分辨率、调整 Windows 缩放（DPI）或外接显示器变化时，卡片像素宽高与比例坐标失配，导致严重重叠或超出工作区边界。
   - 多页逻辑将“页码”硬编码进 `xPct > 1.0` 中，而左侧整理栏宽度 `td_desktop_left_width` 又以固定像素保存在 `localStorage`。分辨率一变，单页有效宽度 `pageWidthPx` 改变，`xPct` 跨越分页临界线，原本属于第 2 页的卡片被截断或漂移到第 1/3 页。
   - Rust Win32 宿主层仅在启动与切换停靠边时计算屏幕几何，尚未监听 `WM_DISPLAYCHANGE`、`WM_DPICHANGED` 与任务栏工作区变更（`WM_SETTINGCHANGE / SPI_SETWORKAREA`），导致分辨率变更后桌面底层窗口、4px 边缘触发条（`EdgeHandleWindow`）及抽屉窗口（`drawer`）位置和大小失效。

2. **新增卡片无法智能补空，“满页”缺乏明确判断与跨页流转**
   - `findEmptyDesktopSlot` 目前仅用 `32px` 步长做线性扫描且只尝试模板固定宽高；扫描无果后直接回退到左上角 `(minX, 24)`，把新卡片直接叠盖到现有卡片之上。
   - 未区分“按标准尺寸可放入”“适度缩放可舒适放入”和“版面已真正放满”，既无法利用碎片空档，也缺少满页自动跨页 / 自动扩页 / 极限提醒机制。

---

## 2. 范围划分

### 本期交付
1. **显式分页模型（`DesktopRect.page`）**：把分页从 `xPct > 1.0` 彻底解耦为页索引 `page` + 页内归一化坐标 `xPct / yPct ∈ [0, 1)`，并提供历史 `cards.json` 与 `layout_history.json` 的无损自动迁移。
2. **多分辨率独立几何档案（`desktopLayoutsByViewport`）**：卡片内容数据全局共享，桌面几何布局按逻辑工作区尺寸 `WxH` 分别记忆；回到旧分辨率原样还原，切入新分辨率自动按比例推导并做微网格对齐与防重叠消解。
3. **Win32 原生显示事件响应闭环**：在 `desktop_subclass_proc` 捕获 `WM_DISPLAYCHANGE` / `WM_DPICHANGED` / `WM_SETTINGCHANGE(SPI_SETWORKAREA)`，防抖重对齐桌面窗口、`EdgeHandleWindow` 与抽屉窗口，并向前端推送 `display:metrics-changed` 与 `get_display_metrics` IPC。
4. **二维最大空矩形（MaxRects）智能补空引擎**：重构 `findEmptyDesktopSlot`，支持标准尺寸优先（Tier 1）、安全区间自适应缩小补空（Tier 2）、基于最小可读底线的严格“满页”判定，以及 `当前页 -> 已有分页顺延 -> 自动新建页（上限 4 页） -> 极限满屏提醒` 的完整加卡交互。

### 本期不做
- 多显示器独立桌面壁纸画布（桌面画布仍挂载主显示器可用工作区；多屏环境下继续严格跟随主显示器 `work_area` 并同步重定位 `EdgeHandleWindow`）。
- 卡片内部子组件在极限极小尺寸下的全新响应式重排版（由 `MIN_CARD_WIDTH = 224`、`MIN_CARD_HEIGHT = 176` 与 `0.7` 倍缩放底线保证已有卡片组件可读）。
- 云端跨设备配置同步协议。

---

## 3. 数据模型与向后兼容迁移

### 3.1 显式分页与多分辨率几何档案

更新 `src/shared/types.ts` 中 `DesktopRect` 与 `CardInstance`：

```ts
export interface DesktopRect {
  /** 所属分页（0-based，上限 MAX_DESKTOP_PAGES - 1）；新格式必填，兼容读取缺失时按旧规则迁移 */
  page?: number;
  /** 相对当前工作区宽度的页内归一化起点 [0, 1) */
  xPct: number;
  /** 相对当前工作区高度的归一化起点 [0, 1) */
  yPct: number;
  /** 像素宽度（逻辑 CSS px，16px 微网格对齐） */
  width: number;
  /** 像素高度（逻辑 CSS px，16px 微网格对齐） */
  height: number;
}

export interface ViewportMeta {
  /** 左栏（桌面整理卡）占工作区宽度比例；0 表示无左栏 */
  leftPanePct: number;
  /** 该分辨率下用户显式保留的分页总数（1..MAX_DESKTOP_PAGES） */
  explicitPages: number;
  /** 最近一次活跃时间戳（ISO） */
  updatedAt: string;
}

export interface CardInstance {
  // ...既有业务字段（id, kind, title, pluginTypeId, pluginConfig, items, hidden, collapsed, ...）保持不变
  /** 当前生效分辨率下的桌面几何布局 */
  desktopLayout: DesktopRect;
  /** 按逻辑工作区尺寸 ("<W>x<H>") 分别记忆的几何档案；卡片内容不在此冗余 */
  desktopLayoutsByViewport?: Record<string, DesktopRect>;
}
```

#### 视口键（`ViewportKey`）规则
- 键格式：`${Math.round(workAreaWidth)}x${Math.round(workAreaHeight)}`，单位为**逻辑 CSS 像素**（即 `physicalSize / scaleFactor`）。
- 示例：`1920x1040`（1920x1080 分辨率、100% 缩放、底部 40px 任务栏）、`1536x824`（1920x1080 @ 125% 缩放）。
- 选择逻辑 CSS 像素而非物理像素的原因：WebView2 渲染坐标系（`window.innerWidth`、`CardShell` 像素宽高、`16px` 网格、`224x176` 最小可读卡片尺寸）均运行在逻辑 CSS 像素域；无论是切换显示器分辨率、修改 Windows 缩放比例（DPI），还是拖动任务栏高度，都会准确映射到不同的 `ViewportKey`，不会互相污染布局记忆。

#### 视口级元信息持久化
- 新增 `localStorage` 键 `td_viewport_meta_v1` 存储 `Record<string, ViewportMeta>`；同时继续同步写入既有键 `td_desktop_pages`、`td_desktop_left_width`、`td_desktop_page`，确保老测试与独立 Webview（如设置窗口的布局历史面板）无缝读取当前活跃视口元数据。
- 记录当前活跃视口键 `td_active_viewport_key`（格式 `WxH`），便于冷启动跨分辨率时准确识别“上一次是从哪个分辨率切过来的”。
- 若单张卡片是用户在 A 分辨率下新创建的（因此 B 分辨率档案中暂无该卡记录），切回 B 分辨率时，系统会自动将该卡从 A 几何档案等比派生到 B 档案并消解重叠，绝不会丢失卡片。

### 3.2 历史数据（`cards.json` / `layout_history.json`）无损迁移

1. **卡片加载迁移（`migrateLegacyCardsLayout` / 接入 `normalizeLegacyCards`）**：
   - 若 `card.desktopLayout.page !== undefined`，说明已是新格式，仅保证 `xPct` / `yPct` 在合法范围并补齐当前视口缓存（若尚未建立）。
   - 若 `card.desktopLayout.page === undefined`（历史格式，`xPct` 可能 `> 1.0`）：
     - 结合当前活跃（或历史记录的）`paneLeftPx` 与 `vpWidth`、`pageWidthPx = Math.max(320, vpWidth - paneLeftPx)` 计算 `globalLeft = xPct * vpWidth`。
     - 若是 `desktop-organizer` 卡片或完全处于左栏范围内（`globalLeft + width <= paneLeftPx + 8`），迁移为 `page: 0` 且保留原 `xPct`。
     - 否则 `page = clamp(Math.floor(Math.max(0, globalLeft - paneLeftPx + 0.5) / pageWidthPx), 0, MAX_DESKTOP_PAGES - 1)`，将全局坐标折叠回页内屏幕坐标 `inPageScreenX = paneLeftPx + (globalLeft - paneLeftPx - page * pageWidthPx)`，重算 `xPct = clamp(inPageScreenX / vpWidth, 0, 0.98)`。
     - 将迁移结果写入 `desktopLayout` 与 `desktopLayoutsByViewport[initialViewportKey]`。
2. **布局历史（`layoutHistory.ts`）兼容**：
   - `buildLayoutSignature` 与 `buildSnapshotSignature` 将 `desktopLayout.page ?? 0` 纳入指纹比较，避免不同页同名坐标被误判为无变化。
   - `isLayoutMeaningfullyDifferent` 跨页移动时直接视为实质性变化。
   - `restoreCardsFromLayoutSnapshot` 还原旧版快照时若缺少 `page`，先经统一页码转换函数转为显式 `page` + 页内 `xPct` 后再还原并同步更新当前分辨率档案。

---

## 4. Win32 原生窗口与显示事件闭环（Rust）

### 4.1 `DisplayMetrics` 数据结构与命令

在 `src-tauri/src/lib.rs` 中定义统一结构：

```rust
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DisplayMetrics {
    pub work_area_width: f64,   // 主显示器可用工作区逻辑宽度（CSS px）
    pub work_area_height: f64,  // 主显示器可用工作区逻辑高度（CSS px）
    pub physical_width: u32,    // 工作区物理像素宽
    pub physical_height: u32,   // 工作区物理像素高
    pub origin_x: i32,          // 工作区左上角物理 X
    pub origin_y: i32,          // 工作区左上角物理 Y
    pub scale_factor: f64,      // 主显示器 DPI 缩放倍率（1.0, 1.25, 1.5...）
    pub viewport_key: String,   // "<round(work_area_width)>x<round(work_area_height)>"
}
```

- 新增 Tauri Command：`get_display_metrics(app: AppHandle) -> DisplayMetrics`，供前端挂载时直接获取精确系统工作区指标，避免 WebView2 初始化瞬间的 `window.innerWidth` 竞态误差。
- 新增 `default_starter_cards_for_viewport` 输出同步：所有引导模板 `desktopLayout` 默认显式写入 `"page": 0`。

### 4.2 Win32 显示与 DPI 消息监听

在 `src-tauri/src/win32/desktop_layer.rs` 的 `desktop_subclass_proc` 中新增监听：
- `WM_DISPLAYCHANGE`（`0x007E`）：主/副显示器分辨率、屏幕数量或排列变化。
- `WM_DPICHANGED`（`0x02E0`）：系统 DPI 缩放倍率更改或拖动导致的 DPI 变更。
- `WM_SETTINGCHANGE`（`0x001A`，仅当 `wParam.0 == SPI_SETWORKAREA as usize` 即 `0x002F`）：任务栏位置移动、高度调整、自动隐藏切换导致系统可用工作区（`rcWork`）变化。

**防抖与安全执行流程**（严禁在 `WndProc` 同步锁内重入 Webview 调用）：
1. 上述消息到达 `desktop_subclass_proc` 时，记录原子时间戳并通过轻量化通知通道唤醒后台防抖工作器（`120ms` 合并窗口，合并连续切换多屏或缩放时的风暴消息）。
2. 防抖触发后在安全线程/主线程执行 `sync_windows_to_display_metrics(app)`:
   1. 查询主显示器当前 `work_area` 与 `scale_factor`，计算 `DisplayMetrics`（去重：若物理矩形与 `scale_factor` 与上次同步完全一致且 `desktop` 窗口几何吻合则跳过冗余通知）。
   2. 调用 `position_desktop_to_work_area(&desktop_win, app)`，将桌面壁纸层窗口严格对齐新主屏可用工作区。
   3. Re-assert `ensure_desktop_above_shell` 与点击穿透区域刷新（若存在有效点击区域缓存则按最新工作区比例/事件驱动重绘）。
   4. 在 `RuntimeHandles` 锁下，获取当前最新 `primary_rect`（全屏像素矩形），调用 `edge_win.update_position(primary_rect, settings.dock_edge)`，确保 4px 边缘触发条紧贴新分辨率边缘。
   5. 若 `drawer` 窗口已创建且可见，调用 `commands::position_drawer_window(app, settings.dock_edge)` 实时重对齐抽屉大小与停靠边；隐藏态则在下次 `show_drawer_window` 时天然按最新 `work_area` 定位。
   6. 若主屏变更导致物理屏幕列表发生变化或需要刷新，通知前端事件 `app.emit("display:metrics-changed", &metrics)`。

---

## 5. 分辨率切换前端自适应算法

前端在 `DesktopApp` + `useCardWorkspace` 中建立统一入口 `handleViewportChanged(nextMetrics: { width: number; height: number; key: string })`（由启动 `get_display_metrics`、`listen("display:metrics-changed")` 与浏览器 `resize` 事件防抖 `80ms` 共同驱动，忽略宽高 `< 320x240` 的异常/最小化瞬间）。

### 5.1 已知分辨率还原（Hit `desktopLayoutsByViewport[targetKey]`）

当卡片群在目标分辨率下已有已保存档案（判定条件：至少有一张非新增卡片在 `desktopLayoutsByViewport[targetKey]` 中存在记录）：
1. 从 `td_viewport_meta_v1[targetKey]` 读取该分辨率专属 `leftPanePct` 与 `explicitPages`（若缺省则按卡片实际页码最大值推算）。
2. **已有记录的卡片**：直接从 `card.desktopLayoutsByViewport[targetKey]` 还原其精确 `desktopLayout`，完整保留用户曾在该分辨率下手动调好的位置与大小。
3. **跨分辨率期间新增的卡片**（即 `card.desktopLayoutsByViewport[targetKey]` 缺失）：
   - 取该卡在其它分辨率档案中最近一次有效几何（或当前 `card.desktopLayout`）与其源分辨率尺寸 `sourceVp`，调用第 5.2 节的单卡比例派生规则算得目标候选尺寸与页码。
   - 若候选位置在目标分辨率下与已还原的可见卡片碰撞，则调用第 6 节的跨页智能补空算法安置到不重叠空位，并写回 `desktopLayoutsByViewport[targetKey]`。
4. 统一执行一次轻量化边界夹取 `clampCardToPageBounds`，确保因微小任务栏高度波动等极端情况仍绝不越界。

### 5.2 未知分辨率比例派生（Miss `desktopLayoutsByViewport[targetKey]`）

当首次进入某个全新分辨率（或首次缩放 DPI）时，从当前活跃布局 `sourceVp` 自动派生：

1. **前置约束与左栏计算**
   - 常量：`MARGIN = 20`、`CARD_GAP = 14`、`GRID_STEP = 16`、`MIN_CARD_WIDTH = 224`、`MIN_CARD_HEIGHT = 176`。
   - **重要保护**：不再把 `vp.width` 人为抬高成至少 `960px` 来做右边界裁剪（仅在极端无效值下兜底），保证如 `1024x768`、`1280x720` 等小屏下的真实有效宽度不被虚增。
   - 若存在可见的 `desktop-organizer` 左栏卡片：
     - 目标左栏宽度按比例缩并留足右侧卡片可读空间：
       `maxLeftW = snapDown16(Math.max(224, targetW - MARGIN * 2 - CARD_GAP - MIN_CARD_WIDTH))`
       `targetLeftW = snap16(clamp(targetW * srcLeftPct, 288, Math.min(maxLeftW, Math.round(targetW * 0.48))))`
     - 目标左栏高度：`targetLeftH = snap16(clamp(srcOrganizerH * (targetH / sourceH), 320, targetH - MARGIN * 2))`
     - `paneLeftPx = MARGIN + targetLeftW`。
   - 若无左栏卡片：`paneLeftPx = 0`。

2. **单卡区域映射公式（严格保持 `page` 不漂移）**
   - 源页右栏有效区（无左栏时为整页工作区）：
     - `srcUsableLeft = paneLeftSrc > 0 ? paneLeftSrc + CARD_GAP : MARGIN`
     - `srcUsableWidth = Math.max(240, sourceW - MARGIN - srcUsableLeft)`
     - `srcUsableHeight = Math.max(200, sourceH - MARGIN * 2)`
   - 目标页有效区：
     - `dstUsableLeft = paneLeftDst > 0 ? paneLeftDst + CARD_GAP : MARGIN`
     - `dstUsableWidth = Math.max(MIN_CARD_WIDTH, targetW - MARGIN - dstUsableLeft)`
     - `dstUsableHeight = Math.max(MIN_CARD_HEIGHT, targetH - MARGIN * 2)`
   - 对每张非左栏卡片（包含折叠卡片；使用其展开后完整 `desktopLayout.height` 计算防重叠）：
     - 保持 `page = clamp(card.desktopLayout.page ?? 0, 0, MAX_DESKTOP_PAGES - 1)` 不变。
     - 位置比例延续：`relX = clamp((srcLeft - srcUsableLeft) / srcUsableWidth, 0, 1)`，`relY = clamp((srcTop - MARGIN) / srcUsableHeight, 0, 1)`。
     - 宽高同步缩放并夹取：
       `w = snap16(clamp(srcW * (dstUsableWidth / srcUsableWidth), MIN_CARD_WIDTH, dstUsableWidth))`
       `h = snap16(clamp(srcH * (dstUsableHeight / srcUsableHeight), MIN_CARD_HEIGHT, dstUsableHeight))`
     - 目标像素起点：
       `left = snap16(clamp(dstUsableLeft + relX * dstUsableWidth, dstUsableLeft, targetW - MARGIN - w))`
       `top = snap16(clamp(MARGIN + relY * srcUsableToDst(relY, dstUsableHeight), MARGIN, targetH - MARGIN - h))`
     - 输出该分辨率下的 `xPct = Number((left / targetW).toFixed(4))`、`yPct = Number((top / targetH).toFixed(4))`。

3. **小屏降尺度后的碰撞消解**
   - 因每个卡片存在 `MIN_CARD_WIDTH = 224` / `MIN_CARD_HEIGHT = 176` 下限，从大屏（如 `2560x1440`）切到小屏（如 `1280x720`）时，两张紧邻卡片在到达底线后可能无法继续同比例缩小从而产生局部挤压交叠。
   - **消解策略**（分两段保持原有视觉顺序，且不覆盖用户原有旧分辨率档案）：
     - 按页遍历可见卡片，排序规则：**引导/大尺寸核心卡优先，其次按 `top` 升序、`left` 升序**；依次将卡片放入“已安放列表 `placedOnPage`”。
     - 若当前派生矩形与 `placedOnPage` 间隔 `>= CARD_GAP (14px)` 且不重叠，直接保留原地。
     - 若发生碰撞或越界，则调用第 6 节算法在本页中寻找最接近原期望尺寸的空位（先本页标准/安全缩放补空）；若本页已满，顺延至后续页或新建页（不超过 4 页），仅在用户顺延了页数时在桌面展示一次性轻量提示（如：`“当前分辨率空间较紧凑，X 张卡片已自动整理防重叠”`），同时保留原有分辨率在 `desktopLayoutsByViewport` 中的未动档案。
   - **不污染手动撤销历史**：纯显示切换导致的派生落盘不记入 `layout_history` 的“手动调整”历史记录，避免挤占用户的 20 条手动设计快照。

---

## 6. 二维最大空矩形（MaxRects）智能补空与“满页”判定

彻底替代 `findEmptyDesktopSlot` 的 32px 盲扫与暴力重叠回退逻辑。

### 6.1 单页可用放置区域与障碍物建模

对于任意页 `pageIndex` 与目标视口 `vp`：
1. **页内可投放边界 `canvasRect`（逻辑 CSS px）**：
   - `left = hasVisibleOrganizer ? paneLeftPx + CARD_GAP : MARGIN`
   - `right = vp.width - MARGIN`
   - `top = MARGIN`
   - `bottom = vp.height - MARGIN`
   - 保护底部居中的分页指示条胶囊：将页面底部居中条带（例如居中宽度 `280px`、距底边 `52px`、当多页控制条可见时）或保持标准底边距，避免新卡片正好盖住底部分页点；统一抽象为 `uiObstacles`（使角落区域依然能利用完整垂直高度，仅避免底栏中轴正下方遮挡）。
2. **卡片障碍物展开**：
   - 筛选当前页全部可见卡片（`!card.hidden && cardPage === pageIndex`，且若左栏已有 `desktop-organizer`，则排除左栏自身）。
   - **折叠态卡片按展开完整高度（`card.desktopLayout.height`）占位**，保证未来展开时不与邻近新卡重叠。
   - 每个可见卡片占据区域向外扩展 `CARD_GAP = 14px` 作为安全间距围栏：`{ left: r.left - 14, top: r.top - 14, right: r.right + 14, bottom: r.bottom + 14 }`（与 `canvasRect` 求交）。

### 6.2 最大空矩形（MaxRects）切分与网格内对齐

1. 初始化空闲矩形集合 `freeRects = [canvasRect]`。
2. 逐个引入障碍物 `obs`：
   - 对所有与 `obs` 严格相交的自由矩形 `f`，按 MaxRects 经典四向切割生成不与 `obs` 相交的最多 4 个子矩形（`f.left..obs.left`、`obs.right..f.right`、`f.top..obs.top`、`obs.bottom..f.bottom`）。
   - 过滤无效宽高（`<= 0`）并执行**支配剪枝**（移除被另一自由矩形完全包含的子矩形）。
3. **16px 微网格向内收敛**：
   - 每个极大全空矩形的左上角向上取整对齐 `16px` 网格（`ceil16(x)`、`ceil16(y)`），右下角向下取整对齐 `16px` 网格（`floor16(right)`、`floor16(bottom)`）。
   - 任何从内对齐后的空矩形中截出的卡片框，**在数学上保证 100% 对齐 `16px` 网格且与所有既有卡片相距 `>= 14px`**。

### 6.3 分层放卡与严格的“满页”标准

给定模板默认/期望尺寸 `(desiredW, desiredH)`：

1. **极限画布预夹取**（处理极端小分辨率空白页）：
   - `targetW = Math.min(snapDown16(desiredW), snapDown16(canvasRect.width))`
   - `targetH = Math.min(snapDown16(desiredH), snapDown16(canvasRect.height))`
   - 只要空页自身容得下 `MIN_CARD_WIDTH x MIN_CARD_HEIGHT (224x176)`，绝不会把空白页误判为满页。
2. **计算安全底线（最小可读与防变形约束）**：
   - `minW = Math.min(targetW, Math.max(MIN_CARD_WIDTH, snap16(targetW * 0.7)))`
   - `minH = Math.min(targetH, Math.max(MIN_CARD_HEIGHT, snap16(targetH * 0.7)))`
   - 例：标准容器模板 `304x320` -> `minW = 224`、`minH = 224`；镜像卡 `288x224` -> `minW = 224`、`minH = 176`；随笔/自定义宽卡 `480x360` -> `minW = 336`、`minH = 256`（防止大卡片被压扁变形）。
3. **Tier 1：标准尺寸优先放置**
   - 筛出满足 `r.width >= targetW && r.height >= targetH` 的最大空矩形。
   - 若存在，按 **(1) `top` 更小（靠上优先） -> (2) `left` 更小（靠左优先） -> (3) 矩形剩余浪费面积更小（紧致贴合不浪费碎片）** 选出最佳空矩形，产出 `(r.x, r.y, targetW, targetH)`。
4. **Tier 2：安全比例自适应补空（仅当 Tier 1 无解时触发）**
   - 筛出同时满足 `r.width >= minW && r.height >= minH` 的最大空矩形。
   - 对每个候选空矩形，取能放下的最大网格尺寸：`fitW = Math.min(targetW, r.width)`、`fitH = Math.min(targetH, r.height)`。
   - 评分策略：**可用容纳面积 `fitW * fitH` 最大优先 -> 宽高比畸变最小 -> `top` / `left` 靠前**，产出 `(r.x, r.y, fitW, fitH)`。
5. **严格“满页”判定标准**
   - 当且仅当某页经过 MaxRects 计算后，**所有极大全空矩形均不满足 `r.width >= minW && r.height >= minH`**（即 Tier 1 与 Tier 2 同时为空集），判定**该页对于当前新卡处于“已满（Full）”状态**。
   - 即使页面视觉上还有几个散落的 `80px` / `160px` 狭长缝隙，也因为不足以舒适承载新卡而被精确认定为“满”，**杜绝任何强行塞入导致变形或叠压已有卡片的情况**。

### 6.4 多页探测与“满页新增”交互闭环

用户从卡片画廊（或快捷键新建等入口）添加新卡片时，前端执行 `placeNewCardSmartly(draft, currentPage, pageCount, cards, vp, paneLeftPx)`：

1. **搜索顺序**：先探测 `[currentPage]`，若当前页已满，按升序探测 `[0, 1, ..., pageCount - 1]` 中其余现有页。
2. **场景 A — 当前页有空位（Tier 1 或 Tier 2 命中）**：
   - 原页直接安放，零打扰。
3. **场景 B — 当前页已满，但其它已有分页有空位**：
   - 将新卡安放在第一个命中的分页 `targetPage` 中，自动将桌面视图切换至 `targetPage`，顶部弹出温和自动消失提示（4 秒）：
     `当前第 {currentPage + 1} 页空间已满，已自动将新卡片放入第 {targetPage + 1} 页`（支持点击撤销/查看）。
4. **场景 C — 现有分页全部已满，且 `pageCount < MAX_DESKTOP_PAGES (4)`**：
   - 自动扩容总页数 `pageCount + 1`，在新建页 `newPage = pageCount` 的空白画布上按 Tier 1 优先放置卡片，自动切换到 `newPage` 并持久化 `explicitPages`，顶部弹出提示：
     `现有页面已放满，已自动新建第 {newPage + 1} 页并放入「{card.title}」`。
5. **场景 D — 全部 `MAX_DESKTOP_PAGES (4)` 个页面均严格判定已满**：
   - **严格阻止重叠创建**，不生成破损卡片。
   - 触发清晰提示条/确认反馈：
     `4 个桌面分页均已放满可用空间，继续添加会导致卡片重叠。建议隐藏/删减部分不常用卡片、适当缩小部分卡片尺寸，或将高频工具固定到边缘抽屉使用。`
   - 若用户通过画廊添加，保留画廊列表不清空状态，方便改选其它操作（如取消隐藏已有卡或管理抽屉卡片）。

### 6.5 与其他布局引擎的协同

- `applyCompactStarterBento`（首次引导与重启校准）：扩展卡片与左栏碰撞避让时改用新的智能补空引擎，避免把已有自定义卡片重压回左上角。
- `CardShell` 拖拽与越页交互：拖拽只更新页内 `xPct / yPct ∈ [0, 1)`，当拖拽超出右边界 `> 32px` 且 `currentPage + 1 < pageCount` 时，直接把 `desktopLayout.page` 更新为 `currentPage + 1` 并置于下一页左端 `dstUsableLeft`，彻底消除 `xPct > 1.0` 舍入退页 Bug。
- `layoutHistory.ts` (`restoreCardsFromLayoutSnapshot`)：快照外的新建卡片与快照内卡片碰撞时，改用新补空引擎按所在页优先 + 跨页避让安放。

---

## 7. 关键受影响文件清单

| 模块 | 文件 | 核心职责变更 |
| :--- | :--- | :--- |
| 类型定义 | `src/shared/types.ts` | `DesktopRect.page`、`ViewportMeta`、`CardInstance.desktopLayoutsByViewport` |
| 模板与迁移 | `src/shared/cardTemplates.ts` | `normalizeLegacyCards` 增加旧无 `page` 布局迁移入口 |
| 布局与补空算法 | `src/shared/layoutEngine.ts` | MaxRects 算法、Tier1/Tier2 补空、跨页探空、多分辨率比例派生与冲突消解、`clampCardToPageBounds` |
| 布局历史 | `src/shared/layoutHistory.ts` | 分页签名、跨分辨率元信息同步与快照兼容迁移 |
| 工作区 Hook | `src/shared/useCardWorkspace.ts` | `buildStarterTemplates` 加 `page: 0`、`applyCompactStarterBento` 升级、`handleCreateCard` 返回结构化放置结果、视口切换处理 |
| IPC 封装 | `src/shared/ipc.ts` | `getDisplayMetrics`、`listenDisplayMetricsChanged` |
| 桌面画布 | `src/windows/DesktopApp.tsx` | 显式 `page` 过滤、每分辨率 `td_viewport_meta_v1`、监听 `display:metrics-changed`、满页流转提示与拦截反馈 |
| 卡片外壳 | `src/components/CardShell.tsx` | 配合显式分页拖拽/跨页传递与页内范围夹取 |
| Win32 底层 | `src-tauri/src/win32/desktop_layer.rs` | `WM_DISPLAYCHANGE` / `WM_DPICHANGED` / `WM_SETTINGCHANGE(SPI_SETWORKAREA)` 捕获与通知 |
| 应用宿主管线 | `src-tauri/src/lib.rs` | `DisplayMetrics`、防抖重对齐（桌面/`EdgeHandleWindow`/抽屉）与事件推送 |
| 后端命令 | `src-tauri/src/commands.rs` | `get_display_metrics` 命令、`default_starter_cards_for_viewport` 显式写入 `page: 0` |

---

## 8. 验收与测试计划

### 8.1 单元测试（Vitest）
1. **显式分页与兼容迁移测试**：
   - 旧无 `page` 的单页及多页卡片（`xPct > 1.0`）准确迁移为显式 `page` 与页内 `[0, 1)` 坐标，往返幂等。
   - 隐藏 `desktop-organizer` 卡片前后，第 2/3 页卡片页码零漂移。
2. **多分辨率档案切换测试**：
   - `1920x1040` -> 未知 `1280x680`：保持所有卡片 `page` 不变，每张卡宽高 `>= 224x176`，无任何越界与两两重叠。
   - 再切回 `1920x1040`：所有卡片 100% 精准还原为最初位置与像素尺寸（连手动微调过的像素都不失真）。
   - 在 `1280x680` 新建卡片后再切回 `1920x1040`：老卡还原 + 新卡自动派生且不重叠。
3. **MaxRects 智能补空与满页判定测试**：
   - L 型残缺桌面、非规则拼图桌面中准确找到中间或边缘碎片空位，且距所有相邻卡片 `>= 14px`、对齐 `16px`。
   - 略窄于模板但满足 `>= max(224, 0.7 * W)` 的空间触发 Tier 2 自适应补空；仅余下 `160x300` 等狭缝时准确判“满”，绝不叠放。
   - 折叠卡片占据完整未折叠高度计算碰撞。
   - 满页时正确执行：`当前页满 -> 顺延已有空页 -> 自动新建第 2~4 页 -> 4 页全满返回 all_pages_full 拦截`。
4. **`layoutHistory` 回归**：现有与新增多页快照签名/还原测试全部通过。

### 8.2 Rust 测试（`cargo test`）
- `DisplayMetrics` 物理/逻辑换算、`viewport_key` 格式化与去重边界测试。
- `edge_handle` 与 `compute_drawer_bounds` 在不同工作区坐标（含任务栏停靠左/上/右/下导致的非零 `work_area.left/top` 与缩放切换）测试。
- `default_starter_cards_for_viewport` 显式输出 `page: 0` 校验。

### 8.3 构建与端到端门禁
- `npx tsc --noEmit` 0 错误、`npx vitest run` 全部通过。
- `cargo clippy --all-targets -- -D warnings` 与 `cargo test` 全部通过。
- 在桌面态验证分页创建、满页顺延、手动改分辨率/Windows 缩放时卡片、`EdgeHandleWindow` 与 `drawer` 的即时重对齐表现。

---

## 9. 修订方案：保留页码的纵向滚动画布（待评审）

本节替代第 3～8 节中与本节冲突的分页、坐标、补空和验收规则；第 4 节的显示变化响应目标仍适用，具体 Windows 消息投递方式须实机验证，不预设所有消息一定送达桌面窗口。

### 9.1 确认的行为与范围

- 分辨率、DPI 或工作区变化时，每张已有卡片保留原页码，自动适配和避碰均只在该页进行。不得因显示变化自动新增页或把卡片移至其他页。
- 当前页优先在已有画布中补空；无合适空位时，向下延伸当前页并放置新卡，不自动跳页或新增页。用户仍可通过现有页码操作主动建页或跨页移动；页数上限仍为 4。
- 一屏装不下不等于添加失败。纵向延伸后，卡片可通过滚动访问；原分辨率的布局档案不因切换而覆盖。
- 有整理卡时，整理卡与分页控件固定在视口，其余卡片位于该页滚动区域；无整理卡时使用整页可用宽度。每页独立记录滚动位置，切页后恢复并夹取至有效范围。
- 只提供纵向画布扩展；当工作区宽度不足以同时容纳整理栏、间距及一张最小宽度卡片时，暂时将整理卡纳入当前页滚动内容以释放横向空间，保留原有布局档案；若整页宽度仍不足卡片最低宽度，保持数据和原布局，给出可见提示，不以虚增视口宽度或裁剪数据伪装成功。该极端情况需实机验证。

### 9.2 数据、坐标与迁移

- 保留显式 `page` 和按逻辑工作区尺寸键控的布局档案。新增兼容的画布坐标版本：卡片横向坐标以可用区域为基准，纵向使用**画布逻辑像素**，不将超出一屏的纵坐标限制在 `[0, 1)`；滚动偏移只影响显示，不改变卡片画布坐标。具体字段名称在实施计划中与现有存储契约核对确定。
- 渲染时卡片的视口纵坐标为 `画布纵坐标 - 当前页滚动偏移`；拖拽、缩放、碰撞、外部拖放、命中矩形及插件尺寸均以正确坐标域换算。只上报与可见视口相交的命中区域并裁剪，滚动后重新上报，避免屏幕外卡片拦截鼠标。
- 每个视口档案保存各页画布范围及滚动偏移，范围至少覆盖卡片底边及安全边距；分页控件固定视口并避开其交互区域。不得依赖不同 WebView 的 localStorage 一定共享或与 JSON 写入天然原子；需明确权威数据源、版本、提交顺序和失败恢复。
- 迁移旧 `cards.json` 与布局快照前保留可恢复快照；旧多页坐标结合其已知的源视口与左栏参数转换。源参数缺失时不得声称无损，保留原数据并采用可重试、可恢复的迁移策略；中断后重复执行须幂等。迁移和保存失败不得清空或覆盖旧布局。
- 已有分辨率档案尽量原样恢复；跨分辨率新增卡片在目标档案中按所属页补空或延伸。切屏期间变更须串行化或版本校验，避免旧异步结果覆盖新布局。

### 9.3 布局与滚动交互

- 当前页内优先使用 MaxRects 寻找满足默认尺寸的空位，其次寻找满足卡片适配约束的空位；折叠卡按展开后的完整高度占位，卡片间距和网格遵循现有设计。
- 已有画布范围没有合适空位时，在画布底部扩展足以容纳卡片的空间，保持页码与所有卡片数据；不依赖未定义的无限值。增加的高度可随删除或移动重新收缩，但不得导致任何卡片不可访问。
- 若一次添加使新卡位于当前视口外，平滑滚动至可见位置并用主题化提示说明；还原或切屏时尊重该视口/页上次滚动位置，并在超出范围时夹取。
- **画布滚动入口**：当页面存在屏外内容时，在右侧显示不遮挡卡片的主题化细滚动条；悬停、键盘聚焦或拖动时扩大视觉宽度与命中范围，支持拖动滑块、点击轨道、鼠标滚轮与已聚焦时的方向键 / Page Up / Page Down。遵循系统始终显示滚动条的辅助功能偏好；内容恰好一屏时不显示。首次产生屏外内容时短暂提示可滚动，不能仅靠自动消失提示提供入口。
- **滚轮归属**：鼠标在卡片标题栏、非滚动内容区或滚动条时滚动画布；在卡片内可滚动内容、输入框及插件内部时优先保留内容自身滚动，滚到底后默认不自动带动画布，避免桌面突然移动。用户可直接将鼠标移至标题栏或滚动条继续滚动画布；弹窗和抽屉滚动不传递到桌面。沙箱 iframe 内事件不可假设能被宿主截获或修改，插件无须新增权限即可继续使用宿主滚动条。
- **桌面穿透与手势**：空白壁纸仍穿透；滚动条和卡片命中区通过 `data-hit-region` 接收输入，不能假设穿透区域能接收滚轮。拖动卡片靠近可滚动视口上下边缘时按需平滑自动滚动，结束拖拽或离开边缘即停止。适配高精度触控板增量，不重复叠加平滑动画；尊重系统减少动态效果设置。具体滚轮与焦点行为须通过 Windows / WebView2 实机验证。
- **尺寸策略（已确认）**：优先采用模板默认尺寸；需要缩小时宽、高可分别调整，分别不得低于 `max(224px, 默认宽度 × 70%)` 和 `max(176px, 默认高度 × 70%)`。网格取整不得使结果低于下限，默认尺寸应取插件清单或核心模板原始声明值，不以预先裁剪后的尺寸计算 70%。对已有卡片的视口派生，以其源布局尺寸作为缩放参考；不覆盖源档案。
- **既有手动尺寸保护（已确认）**：用户先前手动设置的小尺寸不会因新卡的 70% 规则自动放大；保留该尺寸和原视口档案，适配时仅在确实必要且不破坏既有数据的前提下调整位置并启用页内滚动。手动缩放仍遵循原有宿主尺寸限制。
- 有效宽度或现有画布无法容纳符合上述下限的卡片时，不继续压缩：优先延伸当前页；若整页宽度仍不足则按 9.1 的极端情况保留数据并提示。`224×176` 是宿主底线，不能单凭该值保证插件内容可读，必须测试官方和第三方扩展在实际尺寸下的可用性。

### 9.4 插件、主题与现有架构约束

- 布局由宿主统一服务核心卡、官方原生扩展与第三方沙箱插件；创建仍读取清单的默认尺寸并保留唯一卡、禁用/隐藏、权限和配置语义，不新增专用 `CardKind`。
- 卡片实际尺寸变化要沿用 Bridge 的尺寸通知和主题上下文机制；滚动仅改变位置时不伪造尺寸变化。不能假设第三方插件已实现响应式，需验证宿主不损坏其状态。
- 新增控件、提示和滚动条复用 `--td-*` 主题令牌，覆盖浅色、深色和自定义主题；浮层满足命中区与抽屉失焦守卫。不得新增常驻 WebView 或高成本模糊效果。
- 桌面与抽屉仍共用卡片数据，桌面几何和滚动状态不得覆盖抽屉排序；状态变更沿用现有广播机制，保留隐藏时暂停及后台低内存约束。

### 9.5 验收与风险

1. 显示变化前后所有卡片页码不变、不重叠、可滚动到达；空间不足时不自动增页；大屏布局往返精确恢复。
2. 当前页补空、延伸、滚动定位、页间滚动位置恢复，拖动边缘自动滚动、卡片内滚动优先级和命中区裁剪均有测试；确认桌面空白处原有穿透行为。
3. 覆盖旧卡片和历史快照迁移、缺源元数据、迁移中断和恢复、反复迁移、快速切屏及保存竞态；保留旧数据。
4. 覆盖核心卡、官方原生扩展、第三方沙箱扩展的新增和尺寸通知，包含唯一卡、隐藏卡恢复、快捷键和批量添加；验证桌面/抽屉状态同步及主题适配。
5. 执行 TypeScript、Vitest、Rust 格式化、Clippy、Rust 测试和仓库构建门禁；Windows 实机验证分辨率、DPI、任务栏位置和桌面/抽屉重定位。当前只是设计，以上均尚未执行。
6. 横向极窄工作区、系统显示事件投递、插件实际最小可读尺寸及同步持久化仍需原型和测试验证；如果发现无法同时满足约束，应保留用户数据并明确提示，不静默重排或覆盖档案。

### 9.6 交互调研依据

- [Microsoft Scroll viewer controls](https://learn.microsoft.com/en-us/windows/uwp/controls-and-patterns/scroll-controls)：滚动区域支持滚轮、滑块与键盘等方式，覆盖式控件不能遮挡交互内容。
- [Microsoft Window Features](https://learn.microsoft.com/en-us/windows/win32/winmsg/window-features)：带相应透明扩展样式的分层窗口可将鼠标事件传给下层窗口，因此透明壁纸处不能依赖接收滚轮。
- [MDN overscroll-behavior](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/overscroll-behavior)：内层滚动到边界可能触发父容器滚动，且 iframe 本身不是其内部滚动容器；需要明确阻断意外滚动并验证插件隔离边界。
