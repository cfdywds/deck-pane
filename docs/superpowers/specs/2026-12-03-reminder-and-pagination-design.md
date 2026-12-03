# 提醒卡片与桌面翻页设计

- 日期：2026-12-03
- 状态：已与用户确认，待实施
- 关联：`docs/superpowers/specs/2026-12-01-deck-pane-design.md`、`docs/superpowers/specs/2026-12-03-privacy-lock-design.md`

## 1. 背景与目标

当前「待办清单」卡片只能记一次性事项，没有时间概念；桌面一屏被「桌面快捷整理」卡占去大半，其余卡片挤在右侧，屏幕利用率低。

本期交付两件事：

1. **提醒能力**：待办条目支持「到点提醒」，同时支持一次性任务与周期计划（每天打卡这类），到点走系统 Toast，失败降级为应用内提示；新增一张「提醒」卡片作为时间视图。
2. **桌面翻页**：存在「桌面快捷整理」卡时，其占据的区域固定为左栏，右侧按视口分页，支持页码点、边缘箭头与滚轮翻页。

## 2. 范围

**本期做**

- `TodoEntry` 扩展 `kind` / `remindAt` / `recurrence` / `lastDoneDate` / `snoozedUntil`（旧数据零迁移）
- Rust 侧提醒调度器、Toast 通知、应用内降级、错过补发
- 待办卡改造：双 Tab、提醒设置、周期规则（快捷 / 每 N 天 / cron / 自然语言四种输入）
- 自然语言解析（前端）与「识别结果确认条」、风险提示
- 新卡片类型 `reminder-board`（同一插件、同一数据源）
- 桌面视口分页（左栏固定 + 页码点 + 边缘箭头 + 滚轮/键盘）

**本期不做**

- 多设备同步、提醒模板共享
- 重复提醒的「每季度 / 每年」规则（cron 可表达，但界面不提供入口）
- 翻页后的独立布局画布（卡片坐标仍是全屏百分比）
- 通知声音自定义

## 3. 数据模型

数据仍存放在 `card.pluginConfig.todos`（`TodoEntry[]`），不新增数据库表。

| 字段 | 类型 | 缺省 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | string | 必填 | 既有字段 |
| `text` | string | 必填 | 既有字段（条目文案） |
| `path` | string | — | 既有字段（条目备注/路径，保持原样） |
| `done` | boolean | false | 一次性条目的完成态 |
| `priority` | `high` / `medium` / `low` | `medium` | 既有字段 |
| `kind` | `once` / `recurring` | `once` | 缺失即按一次性处理 |
| `remindAt` | ISO 本地时间 | — | 仅 `once`：提醒时刻 |
| `recurrence` | `{ mode: "cron" \| "everyN"; cron?: string; everyN?: { n: number; anchor: "YYYY-MM-DD" }; timezone: string; human: string }` | — | 仅 `recurring`；`cron` 为 5 字段表达式（分 时 日 月 周），`everyN` 表示从 `anchor` 起每 `n` 天 |
| `lastDoneDate` | `YYYY-MM-DD` | — | 仅 `recurring`：当天完成标记 |
| `snoozedUntil` | ISO 本地时间 | — | 稍后提醒的临时推迟 |

**兼容**：所有新字段可选；旧 `todos` 数组原样可用，读取时 `kind ?? "once"`，不写迁移脚本。

**cron 约定**：分 时 日 月 周，周字段 0/7 均为周日；时区固定取本机时区并在 `timezone` 中记录，跨时区修改设置时按新的本机时区重算。

**周期条目完成语义**：勾选只写 `lastDoneDate = 今天`，次日 0 点后若 `lastDoneDate != 今天` 则视为未完成；不产生历史实例记录。

## 4. 调度与通知（Rust）

新增 `src-tauri/src/reminders/`：

```text
reminders/
├── mod.rs        // 对外接口：rebuild(items)、start(app)、next_fire_times()
├── model.rs      // ReminderItem { card_id, entry_id, title, fire_at, recurrence?, kind }
└── scheduler.rs  // 30s 扫描、去重、补发、触发通知
```

**计划来源**：`save_cards` 成功后调用 `reminders::rebuild(&cards)`，从 `pluginConfig.todos` 派生计划；启动时（`setup`）也重建一次。前端无需新增 IPC。

**计算**：对每个条目求「下一次触发时间」——`once` 取 `remindAt`（已过且未完成则只补发一次，见宽限）；`recurring` 按 `mode` 分支：`cron` 用表达式求下一次，`everyN` 按 `anchor + k×n`（本地日期）求下一次，跨月自动顺延。

**扫描**：tokio 定时任务每 30 秒检查一次，只比较内存中的计划表，不读盘、不轮询数据库。

**去重**：以 `entry_id + 触发分钟` 为键记录已发集合，同一条目同一分钟只发一次，集合保留最近 24 小时。

**错过与补发**：进程启动或从睡眠恢复时，若触发点已过且在 **10 分钟**宽限内，补发一次；超过 10 分钟不补，避免开机弹一堆。补发同样去重。

**通知**：优先 `tauri-plugin-notification` 发系统 Toast（标题为条目文案，正文为「点开查看这条提醒」）；**无论 Toast 是否成功都同时** `app.emit("reminder:due", payload)`，桌面卡脉冲高亮 + 抽屉滑出。Toast 只是额外通道，不作为唯一入口。

**定位高亮**：`reminder:due` 携带 `{ cardId, entryId }`，对应窗口据此定位并高亮该条目 3 秒。Toast 的点击回调由系统通知中心托管，插件层不保证可用，因此不承担定位职责。

**稍后提醒**：写 `snoozedUntil`，调度器取 `max(原触发点, snoozedUntil)`；用户点「今天跳过」时对周期条目写 `lastDoneDate = 今天` 且不记完成。

## 5. 待办卡改造

- Tab 改为「待办 / 周期」，两个 Tab 内保留「全部 / 未完成 / 已完成」筛选；
- 一次性条目行内新增「⏰」按钮展开时间选择（日期 + 时间，可清空）；
- 周期条目行内显示「每天 09:00」「周一、三、五 18:30」等摘要，点击进入编辑；
- 周期编辑面板包含四种输入方式，**统一编译为 cron**：
  1. 快捷：每天 / 每周几（多选）/ 每月几号 / 工作日，附时间；
  2. 每 N 天：起始日 + N（N ≥ 1），保存为 `mode: "everyN"`（cron 无法表达任意 N 天间隔，不做「折算」这种失真处理），界面显示「从 X 月 X 日起每 N 天 · 下次 Y」；
  3. cron 表达式：直接输入，实时校验并显示「下次触发」；
  4. 自然语言：见 §6。
- 面板底部常驻「识别结果 / 下次触发 / 确认」三段式；**未确认不入库**；
- 自然语言输入框下方常驻风险提示：「自然语言可能有歧义，请核对识别结果再保存」。

## 6. 自然语言解析（前端）

位置：`src/shared/nlSchedule.ts`（纯函数，便于单测）。

**覆盖句式**（首期目标，均为中文短语）：

- 频率：每天、每日、每周、每周一/周三、工作日、每个工作日、每 N 天、每月 N 号
- 时刻：早上/上午/中午/下午/晚上 + N 点（半）、N 点（半）、N:MM
- 组合：「每天早上九点」「每周一三五下午三点半」「每月 15 号上午 10 点」「每 3 天晚上 8 点」

**输出**：`{ ok: true, mode: "cron" | "everyN", cron?, everyN?, human, nextFireAt } | { ok: false, reason, suggestions, partial? }`；`reason` 与 `suggestions` 直接展示给用户（例如「没听出频率，试试『每天』『每周一』」），`partial` 用于回显已识别部分（如「时间识别为 09:00，但频率没听懂」）。

**失败降级**：解析失败不阻断录入——保留原话，提示改用快捷模式或 cron，并给出当前输入被识别到的部分（如「时间识别为 09:00，但频率没听懂」）。

## 7. 提醒卡（`reminder-board`）

- 在 `plugins/builtin.todo/manifest.json` 的 `contributes.cardTypes` 增加 `reminder-board`（`unique: true`）；
- **数据聚合**：提醒卡通过 `TodoSourcesContext`（`src/shared/todoSources.tsx`）拿到全部启用卡片的 `todos`，按来源卡片聚合展示；未提供 provider 时回退到自身 `pluginConfig.todos`。勾选/稍后/跳过写回**来源卡片**（`onPatchCard(cardId, todos)`），来源不是本卡且没有该回调时只读展示，禁止静默改错卡；
- 卡片每 60 秒重渲染一次（仅本地 tick），保证跨零点后 `lastDoneDate` 分组与勾选态自动刷新；
- 分组：今天 / 明天 / 未来 7 天 / 已过期；
- 周期条目只显示当天这一次；已完成显示为灰色勾选；
- 每行操作：完成、稍后 10 分钟、今天跳过（周期条目）；
- 空态文案：「今天没有需要提醒的事」。

## 8. 桌面翻页（视口分页）

**触发条件**：存在 `kind: "plugin"` + `pluginTypeId: "desktop-organizer"` 且未隐藏的卡片时，启用左栏固定模式。

**左栏**：取该卡当前 `desktopLayout`（x/宽）决定固定区边界；其余卡片的左边缘不得小于该边界（拖拽时被夹住）。

**右侧视口**：`pageWidth = 工作区宽度 - 左栏宽度`；`pageCount = ceil((内容最大右边界 - 左栏宽度) / pageWidth)`，至少为 1。

**分页规则**：

- 卡片坐标仍为全屏百分比，不写页号；
- 渲染时按当前页给出平移偏移 `offsetX = -(pageIndex * pageWidth)`，作用在右侧容器上（`transform: translateX`），不改变卡片自身位置；
- 骑缝吸附：卡片中心点若落在页缝 ±24px 内，吸附到最近一侧；新建卡片时不允许落在页缝上。

**翻页输入**：

- 底部页码点（当前页拉长，点击跳转，`aria-label` 带页号）；
- 左右半透明箭头，悬停显形，首/末页禁用；
- 滚轮/触控板横向滑动（阈值 40px，翻页后 400ms 冷却）；
- `PageUp` / `PageDown` 快捷键（焦点不落在输入框时）；
- 翻页动画 220ms 缓动，**不使用模糊与大面积阴影**。

**与既有能力的关系**：拖拽跨页仍受现有边界限制（不越出工作区）；布局历史记录的是几何坐标，翻页不产生历史条目。

## 9. 兼容与迁移

- 卡片数据：零迁移（新字段可选）；
- 新增卡片类型：`reminder-board` 默认不出现在已有卡片里，需用户从画廊添加；
- 通知依赖：新增 `tauri-plugin-notification`，需在 `capabilities/default.json` 增加 `notification:default`；
- 若系统通知权限被拒：不阻断功能，提醒走应用内降级，设置页提示「系统通知未开启」。

## 10. 测试计划

**Rust**

- cron 下次触发：每天、每周多选、工作日、每月 31 号跨 2 月、每 N 天；
- 去重：同分钟只发一次；跨分钟各发一次；
- 补发：宽限内补发一次、超宽限不补；
- 单次提醒：完成后不再触发；
- `rebuild` 从 cards 派生计划的字段映射。

**前端**

- `nlSchedule`：20+ 句式快照（成功与失败各若干）；
- 确认条：未确认不入库、确认后才写 `recurrence`；
- 周期条目勾选只写 `lastDoneDate`，次日回到未完成；
- 提醒卡分组与「今天跳过」；
- 分页：页数计算、骑缝吸附、页码点跳转、滚轮阈值与冷却。

**手工**

- 新建「每天 09:00」提醒，验证 Toast、应用内高亮、稍后 10 分钟；
- 关闭系统通知权限，验证降级为应用内提示；
- 拖一张卡到页缝附近，验证吸附；
- 150 机器上验证左栏固定 + 三页翻页。

## 11. 门禁

`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`、`npx tsc --noEmit`、`npx vitest run`、`npm run tauri build` 六项全绿后提交。

## 12. 决策记录

| 决策 | 结论 | 理由 |
| :--- | :--- | :--- |
| 提醒语义 | 到点主动提醒 | 用户明确要「明天要干的事情」到点提示 |
| 数据归属 | 一份数据（待办表 + `kind`），提醒卡是视图 | 避免两套数据不同步 |
| 周期规则 | 全部支持（快捷 / 每 N 天 / cron / 自然语言），不分期 | 用户要求一期做完 |
| 自然语言 | 前端解析 + 强制确认条 + 风险提示 | 解析有歧义，必须让用户核对 |
| 通知通道 | 系统 Toast + 始终并行应用内提示 | Win11 可留档；插件层的 Toast 点击回调不保证可用，定位由应用内事件承担 |
| 翻页形态 | 视口分页（A） | 保留自由布局，零数据迁移 |
