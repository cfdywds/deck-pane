# 提醒服务与胶囊设计（Reminder Service & Capsule）

- 日期：2026-12-09
- 状态：设计定稿，待用户 review 后拆实施计划
- 关联记录：`docs/handoffs/reminder-todo-fusion.md`
- 取代关系：本文取代此前「提醒卡作为待办数据视图」的形态（`docs/superpowers/specs/2026-12-03-reminder-and-pagination-design.md` 仅保留其调度与周期解析部分）

## 1. 问题与目标

现状三处硬伤：

1. 提醒卡只是 `card.pluginConfig.todos` 的第二份列表，与待办卡 100% 信息重复；周期条目被固定塞进「今天」组，今天不该触发也显示。
2. 周期条目的「勾选」语义不明：写 `lastDoneDate=今天`，而「跳过」写 `snoozedUntil=次日 0 点`，两者互不知道，也没有完成历史。
3. 提醒数据被绑在来源卡片的 `pluginConfig` 里，其它卡片无法提交提醒，删卡即丢。

目标：把提醒从「卡片视图」升级为「服务 + 呈现」——提醒数据独立存储、任何卡片可提交、到点由胶囊或系统通知送达，并与待办卡的任务状态双向一致。

## 2. 已拍板决策

| 项 | 决策 | 含义 |
| :-- | :-- | :-- |
| 数据存储 | 新表 `reminders` | 唯一事实源；删卡不丢数据；沙箱插件经宿主走命令 |
| 状态模型 | 规则 + 事件流水 | `reminders` 存规则，`reminder_events` 追加 `fired/done/skip/snooze` |
| 胶囊定位 | 提醒卡的延伸呈现，不是新卡片 | 不新增 cardType；不进画廊/画布/抽屉 |
| 卡片本体 | 保留实例 + 默认隐藏 | `hidden=true`，桌面不渲染；管理入口在胶囊与设置窗 |
| 胶囊生命周期 | 事件驱动 | 到点弹开展开态 → 15 秒收起 → 处理完消隐 |
| 设置入口 | 两处都有 | 胶囊展开面板齿轮（临时改）+ 设置窗「提醒」分区（全局） |
| 删卡 / 删条目 | 删整卡级联归档；删单条物理删 | 整卡删除保留历史（`archived`，停提醒）；单条删除把行与事件一起清掉 |
| `onAct` 默认 | `mark-done` | 胶囊点完成 → 生产者标完成；可声明 `noop` |
| 旧数据 | 一次性迁移 + 备份 `cards.json` | 迁完旧字段不再写入，不做双写 |
| 日历拖拽 | 手柄拖 | 条目左侧 `⋮⋮` 起拖；周期只读；跨月需先翻页 |

## 3. 交付边界（一次性做完，不分期）

本 spec 内的全部能力一次交付：提醒服务与存储、调度与通道、胶囊窗、提醒卡管理面板、待办卡的排序 / 四态 / 卡级设置 / 日历（含拖拽改期）。没有「一期 / 二期」的拆分。

明确不做的是产品决定，不是分期：

- 不做常驻折叠胶囊；多条提醒时展开态是列表，不并排成卡片。
- 不做提醒的云同步、不做跨设备。
- 不做胶囊的声音/振动；只有视觉与系统通知。
- 不把提醒迁到独立进程；仍是同一 Tauri 应用的第四个 WebView。
- 周期条目在日历上只读（标「预期」）：规则化提醒「拖一天」没有确定语义，不是能力缺口。

## 4. 数据模型

数据库：SQLite 单文件 `deck-pane.db`（`storage/paths.rs` 的 `DB_FILE_NAME`），连接参数沿用 `journal_mode=WAL`、`synchronous=NORMAL`、`busy_timeout=5000`。新增模块 `src-tauri/src/reminders/store.rs`，表结构用 `CREATE TABLE IF NOT EXISTS` 初始化，与现有一致（不引入版本框架）。

```sql
CREATE TABLE IF NOT EXISTS reminders (
  id                 TEXT PRIMARY KEY,
  producer_card_id   TEXT NOT NULL,
  producer_plugin_id TEXT,
  source_entry_id    TEXT NOT NULL,
  title              TEXT NOT NULL,
  body               TEXT,
  kind               TEXT NOT NULL CHECK (kind IN ('once','recurring')),
  fire_at            TEXT,                -- RFC3339，kind=once
  recurrence         TEXT,                -- JSON，kind=recurring，形状见 §4.1
  state              TEXT NOT NULL DEFAULT 'active'
                     CHECK (state IN ('active','paused','archived')),
  paused_at          TEXT,
  archived_at        TEXT,
  payload            TEXT,                -- JSON：跳转信息 + onAct + 自定义动作
  delivery           TEXT,                -- NULL=跟随来源卡片设置
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  UNIQUE (producer_card_id, source_entry_id)
);

CREATE INDEX IF NOT EXISTS idx_reminders_state_fire
  ON reminders(state, fire_at);

CREATE TABLE IF NOT EXISTS reminder_events (
  id            TEXT PRIMARY KEY,
  reminder_id   TEXT NOT NULL,
  occurrence_at TEXT NOT NULL,   -- 计划触发时刻（RFC3339，带本地时区偏移）
  action        TEXT NOT NULL CHECK (action IN ('fired','done','skip','snooze')),
  at            TEXT NOT NULL,   -- 实际动作时刻
  note          TEXT,            -- snooze 的目标时刻等
  UNIQUE (reminder_id, occurrence_at, action)
);

CREATE INDEX IF NOT EXISTS idx_reminder_events_occ
  ON reminder_events(reminder_id, occurrence_at);
```

约定：

- 不启用 SQLite 外键（各模块独立开连接，PRAGMA 需逐连接设置）；删除 `reminders` 时在同一事务里先删 `reminder_events`。
- `occurrence_at` 一律写「计划触发时刻」，不是「实际动作时刻」；实际动作时刻写 `at`。这是 done / skip 能精确到「那一次」的关键。
- `UNIQUE (reminder_id, occurrence_at, action)` 保证同一 occurrence 不会被重复 `fired`，重启后去重天然成立，可删掉现有内存 `FIRED` 集合。

保留策略：`archived` 行与「一次性且已完成」的行保留 90 天，应用启动时清理（物理删 `reminders` 与其 `reminder_events`）；周期规则行只要状态为 `active` 就一直保留。

### 4.1 recurrence 形状（与前端契约一致）

沿用 `src/shared/reminderTypes.ts` 的 `Recurrence`：

```json
{ "mode": "cron", "cron": "0 9 * * *", "time": "09:00", "human": "每天 09:00" }
{ "mode": "everyN", "everyN": { "n": 3, "anchor": "2026-12-01" }, "time": "20:00", "human": "每 3 天 20:00" }
```

Rust `reminders::model::Recurrence` 不改形状；解析失败按「规则无效」处理并在 `reminder_query` 里带 `error` 字段，不写库。

### 4.2 payload 形状

```json
{
  "onAct": "mark-done",
  "reveal": { "cardId": "card-todo", "entryId": "todo-1733..." },
  "actions": ["done", "snooze", "skip", "open"]
}
```

- `onAct`：`mark-done`（默认）| `noop`；第三方插件可通过自定义字符串扩展，宿主遇到未知值按 `noop`。
- `reveal`：胶囊里「打开来源」用；缺失时该动作置灰。
- `actions`：该条允许的动作集合，缺省为四态全开。

## 5. 契约

命令注册在 `commands.rs` 的 `invoke_handler!`，实现放 `reminders/store.rs`。

| 命令 | 入参 | 返回 | 约束 |
| :-- | :-- | :-- | :-- |
| `reminder_put` | `{ producerCardId, producerPluginId?, entryId, title, body?, kind, fireAt?, recurrence?, payload?, delivery? }` | `{ id, nextFireAt }` | 按 `(producerCardId, entryId)` 幂等 upsert；标题 ≤200 字符，payload ≤4KB |
| `reminder_patch` | `{ id, patch }` | 同 `reminder_query` 单项 | 只改 title/body/fireAt/recurrence/payload/delivery/state |
| `reminder_delete` | `{ id }` | `()` | 物理删，同事务先删 events |
| `reminder_delete_by_source` | `{ producerCardId, entryId? }` | 影响条数 | 带 `entryId` = 物理删该条；不带 = 整卡来源归档（见 §2） |
| `reminder_query` | `{ due? , from?, to?, producerCardId? , includeArchived? }` | `ReminderView[]` | 日历与胶囊共用；`from/to` 返回区间内 occurrences 及其状态 |
| `reminder_act` | `{ id, occurrenceAt, action, note? }` | `ReminderView` | `action ∈ done/skip/snooze/pause/resume`；done/skip/snooze 写 `reminder_events` 并广播 `reminder:acted`，pause/resume 只改 `state`/`paused_at`、不写事件 |
| `reminder_preview` | `{ recurrence }` | `nextAt \| null` | 保留现有命令 |

`ReminderView` 字段：`id, producerCardId, producerEntryId, title, body, kind, fireAt, recurrence, state, delivery, nextFireAt, occurrences: [{ at, state: "pending|fired|done|skipped|snoozed", snoozeUntil? }], error?`。

事件：

| 事件 | 载荷 | 消费方 |
| :-- | :-- | :-- |
| `state:reminders-updated` | 无 | 所有窗口刷新（同 `state:mail-updated` 模式） |
| `reminder:due` | `{ id, title, occurrenceAt, delivery }` | 胶囊窗（nudge，不携带完整数据；胶囊挂载后自行 `reminder_query`） |
| `reminder:acted` | `{ id, producerCardId, producerEntryId, occurrenceAt, action, payload }` | 生产者卡片（todo 写 `completedAt`） |
| `card:reveal` | `{ cardId, entryId? }` | `DesktopApp` 置顶并翻页到来源卡 |

权限与配额：

- `plugins/manifest` 的 `ALLOWED_PERMISSIONS` 增加 `reminders.read`、`reminders.write`；`PluginBridgeHost` 增加 `reminders.put / patch / delete / query / act` 五个方法，宿主注入 `producerPluginId`。
- 后端按 `producer_plugin_id` 校验：插件只能改/删自己提交的条目；内置卡（`producer_plugin_id = null`）由宿主保证来源。
- 配额：单插件活跃提醒 ≤200 条；单次调用 title ≤200 字符、payload ≤4KB；同一插件写入速率 ≤30 次/分钟，超限返回错误而不是静默丢弃。
- 提醒数据不含凭据；若生产者把敏感内容放进 `title/body`，由生产者自负，本文不额外加密（与卡片 `pluginConfig` 同级）。

## 6. 调度与通道

调度器改为表驱动（`reminders/scheduler.rs`）：

1. 每 30 秒 tick：`SELECT` 所有 `state='active'` 的提醒。
2. 对每条计算 `due_at`（复用 `model::due_at`），并叠加三条过滤：`paused_at` 非空跳过；该 `occurrence_at` 已有 `done`/`skip` 事件跳过；已有 `fired` 事件跳过（替代内存 `FIRED`）。
3. 命中则写入 `fired` 事件（同一事务内先 `INSERT OR IGNORE` 再判断 `rows_affected`，保证多线程/重启不重复）。
4. 通道求值 `resolve_delivery`：
   - 优先级：`reminders.delivery` > 来源卡 `pluginConfig.reminderDelivery` > 全局 `settings.reminders.defaultDelivery`（默认 `auto`）。
   - `auto` = 提醒卡实例存在 && 插件启用 && 胶囊窗可创建 → `capsule`，否则 `system`。
   - 全屏应用或勿扰时段：无论求值结果，强制 `system`（胶囊不弹，未读保留，退出全屏/勿扰后胶囊角标显示）。
5. `capsule` 分支：`ensure_capsule_window`（异步线程，复用 `window_create_lock` 模式）→ `emit("reminder:due")`；创建失败降级 `system`。
6. `system` 分支：`notify::send_toast`；发送失败只记日志，不重试（避免刷屏）。
7. 宽限：保留现有 10 分钟补发，用于应用刚启动、睡眠唤醒的短窗口；超过宽限不补。

`GRACE_MINUTES`（现有常量）、tick 间隔、胶囊超时（15 秒）、空闲销毁（5 分钟）集中到 `settings.reminders`，只在设置里给默认值，不做单独的调参界面。

## 7. 胶囊窗口

- 新窗口 label `capsule`，URL `capsule.html`（新增 Vite 第四入口），配置：`transparent`、`decorations:false`、`resizable:false`、`skip_taskbar:true`、`always_on_top:true`、`visible:false`；不主动调用 `set_focus`，首帧用 `focused(false)`，若 `show()` 仍抢走焦点则用 Win32 `WS_EX_NOACTIVATE` 兜底。
- 必改：`capabilities/default.json` 的 `windows` 增加 `capsule`；`permissions` 沿用 `core:default` 与 `notification:default`。
- 生命周期：`ensure_capsule_window` 懒创建 → 淡入 → 15 秒无操作收起 → 未读清零后淡出 → 空闲 5 分钟 `close()` 销毁。首次创建用 80ms 尺寸动画遮 WebView2 白屏。
- 尺寸与位置：折叠态 220×44，展开态 380×(56 + 行数×44，上限 320)；默认主屏顶部居中、距顶 8px；可拖拽并记忆（按显示器 id 存相对偏移，显示器不存在时回落主屏）。
- 交互：折叠态显示最近一条摘要 + 未读角标，点击展开；展开态列表每行「完成 / 稍后 / 跳过 / 打开来源」；右键胶囊 = 暂停全部 / 打开设置。
- 全屏检测：`win32` 新增 `is_fullscreen_foreground()`，用 `SHQueryUserNotificationState` 判断 `QUNS_BUSY`、`QUNS_RUNNING_D3D_FULL_SCREEN`、`QUNS_PRESENTATION_MODE`。
- 勿扰：`settings.reminders.quietHours { enabled, start, end }`，支持跨零点；命中时只走系统通知。
### 7.1 主题注入（独立窗口必须自己做）

胶囊是独立 WebView，主题不会自动流过去。它必须像 desktop / drawer 一样，在挂载时与设置变更时调用：

```ts
applyThemeTokens(document, activeTheme.tokens, activeTheme.css, {
  alpha: settings.cardOpacity,
});
```

规则：

- **颜色全部来自 `--td-*` 令牌**，`capsule.html` 内禁止硬编码颜色、圆角、阴影色；系统通知由 Windows 渲染，不属于应用控件，不跟主题。
- **透明度完全跟随**（用户 2026-12-09 拍板，否决了 85% 托底）：不新增常量，胶囊与其它卡片一样吃 `settings.cardOpacity`，背景直接用 `--td-card-bg`；低透明度下的可读性由 `applyThemeTokens` 已有的 `data-td-alpha-contrast` 文字阴影兜底，不另做补偿。
- **明暗推断**：`applyThemeTokens` 已通过 `schemeFromTokens` 写 `data-td-scheme`，原生控件（滚动条、日期/时间选择器）自动跟随；不另写一套深浅判断。
- **第三方主题 CSS**：仍经 `sanitizeThemeCss` 注入同一个 `<style id="td-theme-plugin-css">`；插件新增的 token 只要以 `--td-` 开头会自动写入，胶囊无需逐条适配。
- **重算时机**：订阅 `state:settings-updated`、`state:plugins-updated`、`focus`、`visibilitychange`，与现有卡片一致（`useCardWorkspace` 同一套）。
- **低透明度兜底**：`applyThemeTokens` 已设置 `data-td-alpha-contrast`，胶囊内的标题/正文复用同一条 CSS 规则（文字阴影），不单独实现。

预览验证：`docs/design/previews/reminder-capsule-preview.html` 已按这套逻辑实现（三套内置主题 + 透明度滑杆，胶囊完全跟随），可作为实现的对照物。

## 8. 提醒卡

- `plugins/builtin.todo/manifest.json`：保留 `reminder-board` typeId，标题改「提醒」，描述改「接收其它卡片的提醒，以桌面胶囊呈现」，`unique: true`、`rendering: "native"` 不变。
- 新建实例默认 `hidden=true`；画廊显示「已添加（隐藏中）」并给出「显示到桌面」。
- 卡片本体（若用户显示它）= 提醒管理面板：列表（来源卡片、下次触发、状态）+ 单条操作 + 「打开设置」+ 「看胶囊预览」。
- 卡片设置（`CardSettingsModal`）：`reminderDelivery`（auto / capsule / system）。因卡片隐藏时不挂载，设置入口必须在胶囊展开面板齿轮与设置窗「提醒」分区各有一份，两处写同一份 `pluginConfig`。

## 9. 待办卡改造

### 9.1 数据字段

`TodoEntryExt` 增加 `completedAt?: string`（RFC3339）。生成规则：`done` 由 false 变 true 时写当前时刻；撤销时清空。周期条目不写 `done`，改由事件的 `occurrence_at` 表达。

迁移后 todo 侧保留字段：`id / text / priority / done / completedAt / createdAt`。`kind / remindAt / recurrence / lastDoneDate / snoozedUntil` 迁入 `reminders` 后不再写入；读取时若发现旧字段且表里没有对应提醒，视为「未迁移」并补一次 `reminder_put`。

### 9.2 四态（② 与 ④ 的共同实现）

新增 `src/components/ReminderActions.tsx`，导出：

```ts
export interface ReminderActionHandlers {
  onDone(): void;
  onSkip(): void;
  onSnooze(minutes: number): void;
  onPause?(): void;
  onOpen?(): void;
}
export function ReminderActions(props: {
  variant: "row" | "compact";
  disabled?: boolean;
  handlers: ReminderActionHandlers;
}): JSX.Element;
```

- 一次性条目：`done` → 调 `reminder_act(done)` 并设任务 `completedAt`；没有提醒的纯待办不调 `reminder_act`，只写 `completedAt`。
- 周期条目：取消行首 checkbox，改成「完成本次」圆形按钮（带 next fire 提示，如「完成 · 下次 12/10 09:00」）；「跳过本次」「暂停此周期」「编辑规则」收进行尾 `⋯` 菜单。
- 待办卡周期 Tab 与提醒管理面板共用该组件，不允许各写一套。

### 9.3 排序（② 已完成排最后）

新增纯函数 `src/shared/todoSort.ts`：

- 未完成：有 `remindAt` 的按时间升序在前，无时间的按插入序在后。
- 已完成：按 `completedAt` 倒序，灰化，置底，**不折叠、不分段**。
- 默认筛选 = 「未完成」；切到「全部」时才在尾部看到已完成；「已完成」是独立筛选。
- 周期条目不进已完成区（每次都是新的一次），与 §9.2 一致。

（用户 2026-12-09 拍板：不做折叠分组，默认只展示未完成。）

待办卡列表与提醒管理面板共用同一函数；周期条目在「已完成」段不出现（它们是每天的新一次）。

### 9.4 卡片设置（⑤）

`todo-list` 的 `configSchema` 增加 5 项：`defaultTab`（once/recurring/calendar，默认 once）、`defaultFilter`（active/all，默认 active）、`defaultReminderLead`（none/0/5/10/30 分钟，默认 none）、`weekStartsOn`（monday/sunday，默认 monday）、`reminderDelivery`（auto/capsule/system，默认 auto）。

- 不设 `sortMode`：手动排序需要卡内拖拽，会与卡片整体拖动抢手势（与日历拖拽同一个坑），固定自动排序。
- 不设 `showCompleted`：默认筛选已经表达「默认只展示未完成」，不再叠加一个折叠开关。

`defaultReminderLead` 与现有 `ReminderTimeField` 的关系：选具体时间时按所选时间；周期提醒新建时，时间 = 默认时刻（沿用 09:00），不叠加 lead。

### 9.5 日历（③）

- 待办卡第三 Tab「日历」，月网格视图（周一起始，可配置）；每格显示 1 条摘要 + `+N`，点击某天在下方显示当天明细。
- 数据来源：`reminder_query({ from, to })`，由后端展开 occurrences（cron / everyN 循环上限 400 条/月），前端不重复实现周期算法。
### 9.6 日历拖拽改期（用户 2026-12-09 拍板：手柄拖）

- 可拖范围：一次性条目（有 `fire_at`）；周期条目只读，标「预期」。
- 起拖点：条目最左侧 12×20px 的 `⋮⋮` 手柄。`pointerdown` + `setPointerCapture`，指针移动超过 4px 才进入拖拽态，避免把单击误判成拖拽。
- 拖拽中：`body` 加 `td-dragging`（禁止选中文本、`cursor: grabbing`），跟随指针的 ghost 显示「→ 12/15」，指针下的 `.day` 高亮。
- 落点：`pointerup` 落在合法日期格 → `reminder_patch({ id, fireAt })`，保留原时刻、只替换日期。
- 取消：落在格子外、`pointercancel`、或按 Esc → 不改期。
- 跨月：只接受本月格子；拖到前后月补位格不生效，需先翻月。补位格的落点语义容易误判。
- 撤销：改期后 5 秒内 toast 提供「撤销」，即反向 `reminder_patch`。
- 与卡片拖动的关系（**修正**）：核实 `CardShell` 的拖动只绑在标题栏 `handleHeaderMouseDown`，卡片体不在拖动区内，所以「抢手势」并不存在；手柄的价值是提供明确的可拖暗示，并把「拖」与「点勾选 / 选中文字 / 滚动」区分开。手柄 `pointerdown` 仍要 `stopPropagation()`，防止未来把整卡拖动扩展到卡片体时出现回归。
- 周期条目只读展示，标记「预期」；已 `done` 的显示勾，`skip` 的显示淡出。
- 卡片尺寸建议：月视图在 <320px 宽时降级为 agenda 列表（不横向滚动）。

## 10. 迁移与兼容

启动时执行一次 `migrate_legacy_reminders`：

1. 若 `settings.reminders.migratedAt` 已存在，跳过。
2. 备份 `config/cards.json` 到 `config/snapshots/`（复用 `atomic_json` 现有快照机制）。
3. 遍历全部卡片 `pluginConfig.todos`：`kind=recurring` 或 `remindAt` 非空 → `reminder_put`（source = 卡片 id + 条目 id）。
4. 写 `migratedAt`；失败则回滚事务并保留旧字段，下次启动重试。

兼容边界：

- 旧版应用读取新版数据：旧版看不到提醒（数据在表里），但 `cards.json` 未删字段，任务本身不丢。
- 新版读取旧数据但迁移失败：按 §9.1 的「读取时补写」兜底。
- 隐藏卡：`hidden=true` 的提醒卡不渲染，但 unique 计数与画廊可见性不变。

## 11. 测试与门禁

Rust 单测：

- `store`：upsert 幂等、事件唯一约束、`reminder_query` 的区间展开、级联归档、速率与长度上限。
- `scheduler`：paused/archived 跳过、已有 done/skip/fired 跳过、宽限窗口、重启后不重复。
- `delivery`：优先级求值、全屏强制降级、胶囊不可用时回落 system。
- `migrate`：旧字段导入、`migratedAt` 幂等、备份产物存在。

前端单测：

- `todoSort`：未完成/已完成排序与折叠阈值。
- `ReminderActions`：四态回调与禁用态。
- 日历网格：月边界、周一起始、>400 条截断提示。
- 日历拖拽：`resolveDropTarget`（命中判断、跨月拒绝、同一天不改期）与 `applyReschedule`（保留时刻、替换日期）纯函数单测；组件测试覆盖「只有手柄起拖」与「撤销恢复」。
- 胶囊 UI：展开/收起状态机（纯 reducer）。

门禁（六道，全部必须绿）：

```powershell
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
npx tsc --noEmit
npx vitest run
npm run tauri build
```

真机验证（不可自动化）：通知中心送达、胶囊不夺焦、全屏时不弹、多显示器记忆、冷启动白屏遮盖。

## 12. 风险

| 风险 | 影响 | 缓解 |
| :-- | :-- | :-- |
| 胶囊冷启动白屏/夺焦 | 体验最差的一环 | 淡入 + 尺寸动画；`focusable:false`；真机验证不过就退回 system 通道 |
| 低透明度下胶囊文字可读性 | 全局透明度 30% 时浮层糊在浅色壁纸上 | 靠 data-td-alpha-contrast 文字阴影；真机验证不过再加托底（改动仅一个常量） |
| 第四个 WebView 常驻内存 | 违反低内存红线 | 懒创建 + 空闲 5 分钟销毁；不做预热 |
| `ensure_capsule_window` 与窗口创建锁 | 可能阻塞调度 | 只在异步线程调用，失败即降级，不重试 |
| 一次性迁移不可逆 | 旧版回退会丢提醒 | 迁移前备份 `cards.json`；表里保留 `archived` 不物理删 |
| 跨窗 `card:reveal` | 抽屉/桌面两份实现 | 统一由 `DesktopApp` 处理，抽屉复用同一事件 |
| 沙箱插件滥用提醒 | 刷屏 | 配额 + 速率限制 + 权限白名单 |

## 13. 实施顺序（一次交付，按依赖排序）

0. **UI 预览与视觉冻结（新插入，先于一切代码）**：出可点静态预览（复用 `--td-*` 主题令牌），覆盖胶囊折叠态 / 展开态 / 全屏降级、提醒管理面板、胶囊与待办卡的共用四态组件；用户逐处批注 → 改 → 冻结。预览放 `docs/design/previews/`，确认后的样式直接搬进 `capsule.html` 与组件，不做二次设计。**理由**：胶囊尺寸、折叠动画、展开列表行高直接决定窗口尺寸与 CSS 实现，先定图能省一轮返工。
1. 后端存储与迁移：`reminders/store.rs`、表、命令、事件、单测；不接 UI。
2. 调度器改造：表驱动、事件去重、通道求值；旧派生逻辑降级为迁移期兜底。
3. 胶囊窗口：`capsule.html`、Vite 入口、capabilities、窗口创建与定位、React UI（先只读）。
4. 胶囊动作：`reminder_act` 接线、`reminder:acted` 回传、todo 写 `completedAt`。
5. 提醒卡改造：默认隐藏、管理面板、两处设置入口。
6. 待办卡：四态组件、排序、卡级设置。
7. 日历 Tab：月网格、区间查询、拖拽改期。
8. 文档收尾：`docs/ARCHITECTURE.md` 卡片清单与硬约束、`docs/EXTENSION-GUIDE.md` 权限与 `reminders` 接口、画廊文案。

依赖关系：1 → 2 → 3 → 4；5 依赖 3 与 4；6 依赖 1（写库）但与 3/4 可并行；7 依赖 1 与 2。0 是 3、5、6 的前置。

## 14. 待办卡专题（独立讨论轮，属于 0 之后、6 之前）

待办卡的 ②③④⑤ 只依赖已冻结的数据契约（`completedAt`、`reminder_act`、`reminder_query`），不依赖胶囊实现，因此可以独立成一轮专题讨论，产出 `2026-12-1x-todo-card-design.md` 增补：

- ② 已完成区的分段渲染、折叠阈值、撤销交互；
- ④ 四态按钮在待办卡里的具体排布（行首圆形完成 / 行尾 `⋯` 菜单 / 周期行是否保留 checkbox 的过渡方案）；
- ⑤ 六项卡级设置的顺序与默认值、设置弹窗分组；
- ③ 日历月视图的格子密度、当天明细展开方式、拖拽改期的手感与撤销。

顺序建议：0（提醒卡视觉）→ 待办卡专题（可与 1/2 后端并行）→ 视觉冻结 → 1→7。
