# Deck Pane 卡片消息总线公共规范与能力契约设计规格书（Card Bus Contract）

- 日期：2026-12-21
- 状态：Implemented（Phase 1–3 已完成并通过全量验证；Phase 4 AI 卡片待独立规格书）
- 前置设计：[2026-12-16-bus-optimization-and-ingress-design.md](2026-12-16-bus-optimization-and-ingress-design.md)
- 关联交接：[card-bus-contract.md](../../handoffs/card-bus-contract.md)

---

## 1. 背景与设计目标

在 [2026-12-16-bus-optimization-and-ingress-design.md](2026-12-16-bus-optimization-and-ingress-design.md) 中，Deck Pane 已经落地了消息总线底座（`ingress_events` 环形表、`bus:event` 实时广播、`bus_query_events` 离线回放与 `127.0.0.1` HTTP 接入网关），但距离「卡片彻底解耦、AI 卡片可自动控制任意合规卡片、用户可快捷查看每张卡片 API」仍有关键缺口：

1. **内部生产端缺失**：没有 `bus_publish` 入口，内置卡片发消息仍走专用命令（如 `reminder_put`）；
2. **缺少请求-回执与查询语义**：只有单向 `emit` 广播，缺少 AI 卡片必需的 `command`（带执行回执）与 `query`（只读查状态）；
3. **缺少统一的能力契约与自描述注册表**：既没有供 AI 卡片直接读取的 JSON Schema 接口，也没有供用户查看卡片 API 的快捷视图；
4. **插件实时订阅缺少宿主侧 `topicPrefix` 过滤**：`PluginCardHost.tsx` 当前无差别转发全部 `bus:event`。

### 本期设计目标

1. 抽象一套**可选、声明式、零侵入**的「卡片消息总线公共规范（Card Bus Contract）」；
2. 统一支持三类原语（`emit` / `command` / `query`）与双执行端（`backend` / `frontend`）；
3. 提供**同一数据源的双通道消费**：
   - 面向 **AI 卡片 / 外部 App**：结构化 JSON 能力发现与调用接口；
   - 面向 **用户**：卡片级快捷「API 说明」面板与全局「能力总览」目录；
4. **第一批覆盖仓库内全部内置卡片**（4 张核心卡 + 4 张随应用打包的 `bundled-plugins/` 卡片）；插件市场的卡片（含已拆分出去但宿主仍保留原生分支的 4 张卡）留待后续批次处理。

---

## 2. 已确认的关键决策

| 决策项 | 结论 |
| :--- | :--- |
| 消息原语范围 | 一期同时支持 `emit`（广播）、`command`（指令+回执）、`query`（只读查询+回执） |
| 执行端模型 | 一期即支持 `handler: "backend" \| "frontend"` |
| 契约声明方式 | 以 `manifest.json`（扩展卡）+ 同构静态注册表（核心卡）静态声明为主；前端只按 `id` 绑定 handler |
| 是否强制实现 | **不强制**；未声明契约的卡片一切行为不变，也不显示 API 按钮 |
| 前端卡片离线行为 | 目标 `frontend` 卡片未挂载/已挂起/已隐藏时，直接返回结构化错误 `card_offline`，告知用户，不做离线队列 |
| 授权策略 | **默认可见、默认可调用**，不做逐卡手动开关限制；仅保留三条系统级底线（`vault.*` 禁上总线、`privacy: true` 锁定时返回 `locked`、沙箱插件防伪造身份与 `hop` 防死循环） |
| 接入范围 | 本期覆盖全部内置卡片（见第 6 节）；插件市场插件后续处理 |

---

## 3. 核心规范：三类原语与契约 Schema

### 3.1 三类消息原语

| 原语 (`kind`) | 方向 | 是否落 `ingress_events` | 是否需要回执 | 用途 |
| :--- | :--- | :--- | :--- | :--- |
| `emit` | 卡片/外部 App → 总线 | 是（上限 500 条环形表） | 否 | 状态变化广播，多订阅者消费 |
| `command` | AI/卡片/外部 App → 总线 → 目标 | 否（可记轻量 Trace 内存环） | **是** | 要求目标卡片执行动作并返回结果 |
| `query` | AI/卡片/外部 App → 总线 → 目标 | 否 | **是** | 只读查询目标卡片当前状态/数据 |

### 3.2 契约声明位置（双源汇聚）

- **插件卡（含 `builtin.*` 与未来第三方插件）**：在 `manifest.json` 的 `contributes.cardTypes[]` 下新增可选字段 `busContract`（见 `src-tauri/src/plugins/manifest.rs`）；
- **核心卡（`container` / `folder_mirror` / `notes` / `vault`）**：在后端 `src-tauri/src/bus/registry.rs`（或 `CORE_CARD_CONTRACTS`）以完全相同的结构体静态声明；
- 启动时与插件热重载时，Rust 宿主将两者合并为内存中的 **Card Capability Registry**，作为唯一事实源（Single Source of Truth）。

### 3.3 `busContract` 结构定义

```ts
export interface CardBusContract {
  /** 契约版本，默认 "1" */
  version?: string;
  /** 给 AI 与能力目录看的卡片能力摘要（一句话说明这张卡能被用来做什么） */
  summary: string;
  /** 是否允许多实例寻址；缺省自动取 !unique */
  multiInstance?: boolean;
  /** 对外开放的能力条目（不强制三类齐全） */
  apis: CardBusApiSpec[];
}

export interface CardBusApiSpec {
  /** 全局唯一动作/事件名，推荐 `<typeId>.<action>`，如 "todo.create" */
  id: string;
  kind: "emit" | "command" | "query";
  /** 简短中文标题，用于 UI 视图与 AI 摘要 */
  title: string;
  /** 清晰语义说明，直接喂给 AI 做 Tool description */
  description: string;
  /** 执行端：emit 忽略或标记来源；command/query 必填 */
  handler?: "backend" | "frontend";
  /** 风险分级标签（仅作 UI 提示与 AI 决策元数据，宿主不做强制阻塞） */
  risk?: "read" | "write" | "destructive" | "sensitive";
  /** 入参 JSON Schema（command/query）或事件 payload Schema（emit） */
  inputSchema?: Record<string, unknown>;
  /** 出参 JSON Schema（command/query） */
  outputSchema?: Record<string, unknown>;
  /** 示例 JSON（用于人看面板展示、一键复制 curl 与试调） */
  example?: Record<string, unknown>;
}
```

> 说明：保持 `inputSchema` / `outputSchema` 为标准 JSON Schema 子集（`type`、`properties`、`required`、`enum`、`description`、`default`），可零转换直接映射为 OpenAI / Anthropic / Gemini 的 Function Calling / Tool Schema 或 MCP Tool 定义。

---

## 4. 运行时信封、路由与错误处理

### 4.1 统一请求与回执

```ts
export interface BusSource {
  kind: "card" | "plugin" | "ai" | "external" | "system";
  id: string;
  name?: string;
}

export interface BusTarget {
  typeId: string;
  /** 多实例卡片精确寻址；unique 卡或 broadcast=true 时可省略 */
  cardId?: string;
  /** 为 true 时分发给该类型所有在线实例（仅限 frontend 类） */
  broadcast?: boolean;
}

export interface BusCallRequest {
  /** 可选；缺省由宿主生成 UUID 作为 correlationId */
  id?: string;
  /** 可选；缺省由宿主生成，串联 AI 多步规划与跨卡联动 */
  traceId?: string;
  /** 跳数计数器；缺省 0，>= 4 时拒绝以防事件风暴 */
  hop?: number;
  /** 来源元数据；沙箱插件与外部网关调用时由宿主强制覆写 */
  source?: BusSource;
  target: BusTarget;
  /** 对应 CardBusApiSpec.id */
  action: string;
  kind: "command" | "query";
  params?: Record<string, unknown>;
  idempotencyKey?: string;
  /** 毫秒，缺省 5000，上限 30000 */
  timeoutMs?: number;
}

export type BusErrorCode =
  | "not_found"         // 无此卡片类型或 API
  | "ambiguous_target"  // 多实例卡未指定 cardId（details 返回 [{ cardId, title }]）
  | "card_offline"      // frontend API 且目标卡片未挂载/已挂起/已隐藏
  | "invalid_params"    // 入参未通过 inputSchema 基础校验
  | "locked"            // 隐私锁处于锁定状态
  | "forbidden"         // 触碰禁止域（如 vault.*）
  | "loop_detected"     // hop 超过阈值（默认 4）
  | "timeout"           // frontend 处理器未在 timeoutMs 内回执
  | "handler_error";    // 处理器内部业务异常

export interface BusCallResult<T = unknown> {
  id: string;
  traceId: string;
  ok: boolean;
  data?: T;
  error?: {
    code: BusErrorCode;
    message: string;
    details?: unknown;
  };
}
```

### 4.2 双执行端路由流程

```text
  调用方（AI 卡片 / 内部卡片 / 沙箱插件 / 外部 HTTP /v1/call）
        │
        ▼
  [Rust BusRouter]
    1. 规范化 source（防伪造）+ 校验 hop < 4
    2. 校验 forbidden 域（vault.*）
    3. 查 CapabilityRegistry 校验 typeId / action / kind 存在
    4. 校验隐私锁：若卡片声明 privacy: true 且当前锁定 → 返回 locked
    5. 校验 params（type / required / enum 等轻量 JSON Schema 校验）→ 失败返回 invalid_params
    6. 按 handler 分流：
       ├── handler == "backend" ──► 调用 Rust 注册表里的原生处理器（卡片未打开也能执行）
       └── handler == "frontend" ─►
             a. 查在线实例心跳表（由前端挂载/卸载时上报）
             b. 多实例且未传 cardId → 返回 ambiguous_target + 候选列表
             c. 目标未在线 → 直接返回 card_offline（告知用户）
             d. 通过 Tauri 事件 `bus:call` 派发给目标卡片，挂起 oneshot 等待 `bus_reply`
             e. 超时未回执 → 返回 timeout
    7. 记录轻量内存 Trace（最近 100 条：traceId/source/target/action/status/durationMs/error）
```

> **多窗体并发保护**：桌面态（`desktop`）与抽屉态（`drawer`）可能同时挂载同一张 `cardId`。在线实例注册表按 `(cardId, windowLabel)` 记录，优先派发给 `desktop`（常驻主工作区）；若仅 `drawer` 在线且未挂起，则派发给 `drawer`。

### 4.3 补齐既有总线的 3 处缺口

1. **内部事件发布命令**：新增 `bus_publish(event)`（IPC）与 `bus.publish`（插件权限可选），让内部卡片也能作为生产者写入 `ingress_events` 并广播 `bus:event`（与外部网关复用同一入口逻辑）。
2. **宿主侧 `topicPrefix` 过滤**：修复 [PluginCardHost.tsx](../../../src/components/PluginCardHost.tsx#L432-L437)，插件订阅时通过 `bus.subscribe` 声明前缀（或在 `manifest.json` 的 `busContract` / 订阅 RPC 中指定 `topicPrefixes`），宿主仅转发匹配的 `bus:event`。
3. **跨卡 `emit` 统一接入**：内置卡片产生核心领域事件时同步调用 `bus_publish`（例如 `reminder.*`、`notes.created`、`todo.completed`、`mail.received`），避免外部订阅者与 AI 卡片漏收内部事件。

### 4.4 三条系统级安全底线

虽然按决策「默认可见、默认可调用，不做逐卡开关限制」，仍保留以下零配置负担的底层护栏：

1. **`vault.*` 永久禁入总线**：不注册任何读写 API，拒绝外部/内部向 `vault.*` 投递事件或发起调用；
2. **隐私锁联动**：`privacy: true` 卡片（如 `mail`）在锁定时，所有 `command` / `query` 由 Rust `BusRouter` 统一拦截并返回 `locked`；
3. **身份防伪造与防风暴**：外部网关固定 `source.kind = "external"`，沙箱插件固定 `source.kind = "plugin"` 并覆写 `source.id`；`hop >= 4` 强制拦截并返回 `loop_detected`。

---

## 5. 双通道接口：AI 结构化发现 & 用户快捷 API 视图

### 5.1 AI / 程序接口（纯 JSON，无任何 UI 依赖）

**内部 IPC（Tauri Commands）**

| 命令 | 入参 | 返回 | 说明 |
| :--- | :--- | :--- | :--- |
| `bus_list_capabilities` | `{ includeOffline?: boolean }` | `CardCapabilitySummary[]` | **一级发现**（省 Token）：仅返回卡片 `typeId`、名称、`summary`、实例列表、API 数量与在线状态 |
| `bus_describe_card` | `{ typeId: string }` | `CardCapabilityDetail` | **二级发现**：按需拉取单卡完整 `busContract`（含 JSON Schema 与示例） |
| `bus_call` | `BusCallRequest` | `BusCallResult` | 发起 `command` / `query` 并等待回执 |
| `bus_publish` | `BusPublishInput` | `{ ok, seq, eventId }` | 内部卡片/AI 发布 `emit` 事件到总线 |
| `bus_reply` | `{ id, ok, data?, error? }` | `void` | `frontend` 卡片处理完 `bus:call` 后回传结果 |
| `bus_register_instance` | `{ cardId, typeId, title, windowLabel }` | `void` | 前端卡片挂载/标题变更时登记在线实例 |
| `bus_unregister_instance` | `{ cardId, windowLabel }` | `void` | 前端卡片卸载/挂起时注销在线实例 |
| `bus_list_trace` | `{ limit?: number }` | `BusTraceEntry[]` | 读取最近 100 条调用追踪记录（排查调试用） |

**外部 HTTP 网关扩展（复用现有 `src-tauri/src/ingress.rs` 鉴权与限流）**

| 端点 | 说明 |
| :--- | :--- |
| `GET /v1/capabilities` | 一级摘要列表；携带 `?typeId=<id>` 时返回该卡完整契约 |
| `POST /v1/call` | 接收 `BusCallRequest`，同步返回 `BusCallResult` |
| `POST /v1/events` | 保留兼容现有单向 `emit` 投递 |

> **AI 两级发现收益**：装了 20 张卡、100 个 API 时，AI 系统提示词只需放入轻量的 `bus_list_capabilities()` 摘要；需要操作某张卡时再调 `bus_describe_card(typeId)` 按需加载完整 Schema，大幅节省 Token 并提升参数准确率。

### 5.2 用户视图（快捷查看卡片 API）

1. **卡片级入口（渐进披露）**：
   - 仅当该卡片在注册表里存在 `busContract` 时，`CardShell` 的更多菜单 / 右键菜单 / 卡片设置弹层才展示 **「API」** 入口；未实现的卡片不显示。
   - 点击打开轻量化 **CardApiModal / Popover**（挂 `data-hit-region="modal"`，兼容桌面穿透与抽屉防自动隐藏）：
     - 顶部展示卡片 `typeId`、`summary`、实例 `cardId`（一键复制，方便多实例寻址）；
     - 分三组：`指令 (Commands)` / `查询 (Queries)` / `事件 (Emits)`；
     - 每条展示：标题、`id`（点击复制）、执行端徽章（`后端` / `前端`）、风险徽章（`只读` / `写入` / `破坏性` / `敏感`）、由 `inputSchema` 自动渲染的参数表、示例 JSON；
     - 动作按钮：**「复制 curl」**（自动使用占位符 `<TOKEN>` 与当前端口或发现地址提示，不回显真实令牌明文）+ **「试调」**（按示例或编辑后 JSON 直接调用 `bus_call` / `bus_publish` 并内联展示回执）。
2. **全局能力总览目录**：
   - 在设置中心「外部接入网关」区域旁新增 **「能力目录与追踪」** 子视图：左侧按卡片列出所有已开放契约与在线实例，右侧显示 API 详情，并附一个可展开的「最近调用追踪（Trace）」面板。

---

## 6. 内置卡片首批接入清单（全量覆盖）

经盘点当前仓库代码，内置卡片现状如下：

### 6.1 第一批必做：全部核心卡片（`CORE_CARD_TEMPLATES`）

| `typeId` | 多实例 | 隐私锁 | 执行端 | 首批建议 API（`emit` / `command` / `query`） |
| :--- | :--- | :--- | :--- | :--- |
| `container` | 是 | 否 | `backend` | `query`: `container.get_items`（读取容器条目）<br>`command`: `container.add_item`、`container.remove_item`、`container.launch_item`<br>`emit`: `container.item_added`、`container.item_launched` |
| `folder_mirror` | 是 | 否 | `backend` | `query`: `folder_mirror.list_paths`（列出绑定目录及文件）<br>`command`: `folder_mirror.set_paths`、`folder_mirror.open_explorer`、`folder_mirror.open_terminal`<br>`emit`: `folder_mirror.paths_changed` |
| `notes` | 是 | 否 | `backend` | `query`: `notes.list`、`notes.search`（复用 FTS5）、`notes.get`<br>`command`: `notes.create`、`notes.append`、`notes.update`、`notes.delete`（`destructive`）<br>`emit`: `notes.created`、`notes.updated` |
| `vault` | 否 | 是 | — | **显式排除（安全底线）**：不声明任何可执行 API，在能力目录中仅标注「因安全策略不开放总线接口」 |

> 注：`container` 与 `folder_mirror` 的数据保存在 `cards.json` 中，`backend` 处理器复用 `state.cards_write_lock` + `cards_rev` + `state:card-patched` 原子写盘并增量广播，确保桌面/抽屉态实时同步。

### 6.2 第一批必做：随应用分发的 `bundled-plugins/` 卡片

| 插件 ID | `typeId` | 多实例 | 隐私锁 | 执行端 | 首批建议 API（`emit` / `command` / `query`） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `builtin.todo` | `todo-list` | 否 | 否 | `backend` 读写 `cards.json`（优先，离线也可用）<br>*(UI 态切换等可选 `frontend`)* | `query`: `todo.list`（支持按 `done` / `priority` 筛选）<br>`command`: `todo.create`、`todo.toggle`、`todo.update`、`todo.delete`（`destructive`）<br>`emit`: `todo.created`、`todo.completed`、`todo.deleted` |
| `builtin.todo` | `reminder-board` | 否 | 否 | `backend`（复用 `ReminderStore` + `reminder_wakeup`） | `query`: `reminder.list`、`reminder.expand`<br>`command`: `reminder.notify`、`reminder.schedule`、`reminder.pause`、`reminder.complete`、`reminder.delete`（`destructive`）<br>`emit`: `reminder.fired`、`reminder.acted` |
| `builtin.mail` | `mail` | 否 | **是** | `backend`（复用 `MailDb` 与收发客户端，受隐私锁保护） | `query`: `mail.list_accounts`、`mail.list_messages`、`mail.get_message`、`mail.list_drafts`<br>`command`: `mail.sync`、`mail.mark_read`、`mail.save_draft`、`mail.send`（`sensitive`）<br>`emit`: `mail.synced`、`mail.sent` |
| `builtin.desktop-organizer` | `desktop-organizer` | 否 | 否 | `backend`（复用 Win32 图标与快捷方式命令） | `query`: `organizer.list_shortcuts`、`organizer.get_icons_visibility`<br>`command`: `organizer.set_icons_hidden`、`organizer.refresh`<br>`emit`: `organizer.icons_visibility_changed` |

> **关于 `todo-list` 选 `backend` 还是 `frontend`**：核心数据（`pluginConfig.todos`）存在 `cards.json` 里，建议把 CRUD 做到 `backend`（即使桌面翻页卸载也能响应 AI 指令）；同时保留一条 `frontend` 示范链路（如 `todo.focus_tab` 切换待办/周期/日历视图，或为后续卡片提供通用 `useBusCardHandler` React Hook），确保 `frontend` 路由、`card_offline`、`timeout` 与 `ambiguous_target` 都得到真实端到端验证。

### 6.3 第二批（暂缓，按用户决定后续处理）

以下 4 个 `typeId` 在 `src/components/BuiltinPluginCards.tsx` 的 `BUILTIN_NATIVE_TYPES` 中仍保留原生渲染分支，但已不在 `bundled-plugins/` 下（已迁往插件市场）：

- `clipboard-history`
- `quick-commands`
- `system-monitor`
- `pomodoro-timer`

本期不动这 4 张市场插件的 `manifest.json`，待后续统一处理插件市场时按本规范接入。

---

## 7. 前端公共 Hook 与最小接入示例

为降低未来内置卡与插件卡的接入成本，在 `src/shared/cardBus.ts` 提供统一封装：

```ts
// 卡片前端组件只需 1 个 hook 即可参与在线登记与 frontend command/query 处理
useCardBusHandler({
  cardId: card.id,
  typeId: "todo-list",
  title: card.title,
  windowLabel,
  handlers: {
    "todo.focus_tab": async (params) => {
      setActiveTab(params.tab);
      return { tab: params.tab };
    },
  },
});
```

- 挂载时自动调用 `bus_register_instance`；标题变化时自动更新；卸载或 `document.hidden` / 抽屉挂起时自动调用 `bus_unregister_instance`；
- 监听 `bus:call` 并按 `cardId` 过滤，执行完毕自动调用 `bus_reply`；捕获异常时包装为 `{ code: "handler_error", message }`。

---

## 8. 分阶段实施路线与验证策略

### Phase 1 · 总线规范底座（Rust 核心 + IPC）
- 扩展 `src-tauri/src/plugins/manifest.rs` 支持可选 `bus_contract`（向后兼容旧 manifest）；
- 新增 `src-tauri/src/bus/` 模块：`contract.rs`（结构体与 JSON Schema 轻量校验）、`registry.rs`（双源汇聚与核心卡静态契约）、`router.rs`（`backend` / `frontend` 双路由、在线实例表、超时 `oneshot`、防环、隐私锁联动、Trace 内存环）；
- 注册 `bus_list_capabilities` / `bus_describe_card` / `bus_call` / `bus_publish` / `bus_reply` / `bus_register_instance` / `bus_unregister_instance` / `bus_list_trace`；
- 扩展 `src-tauri/src/ingress.rs`：`GET /v1/capabilities` 与 `POST /v1/call`，保持 Bearer 校验、禁 CORS 与 `vault.*` 拦截；
- 补齐 `PluginCardHost.tsx` 宿主侧 `topicPrefix` 过滤。

### Phase 2 · 全部内置卡片接入（核心 3 张 + `bundled-plugins` 4 张）
- 实现 `backend` 处理器：`container`、`folder_mirror`、`notes`、`todo-list`、`reminder-board`、`mail`、`desktop-organizer`；
- 更新 `bundled-plugins/builtin.{todo,mail,desktop-organizer}/manifest.json` 补齐 `busContract`；
- 关键状态变更点同步发出 `bus_publish`（`emit`）；
- 实现 `src/shared/cardBus.ts` 的 `useCardBusHandler`，并接入至少 1 个真实 `frontend` 能力（如 `todo.focus_tab`）与 `card_offline` 验证用例。

### Phase 3 · 用户快捷 API 视图与全局能力目录
- 在 `CardShell.tsx` 仅对声明了 `busContract` 的卡片展示「API」按钮，弹出 `CardApiModal`（分组展示 + 参数表 + 示例 + 复制 curl + 在线试调）；
- 在设置中心「外部接入网关」旁增加「能力目录与追踪」视图。

### Phase 4 · AI 卡片（独立后续规格书）
- 本规范落地后，新增 AI 卡片时直接调用 `bus_list_capabilities` → `bus_describe_card` → `bus_call` 即可控制所有合规卡片，无需修改任何现有卡片代码。

### 验证标准
- **Rust**：`cargo clippy --all-targets -- -D warnings`、`cargo test`（覆盖契约解析兼容、Schema 校验、`backend`/`frontend` 路由、`card_offline`、`ambiguous_target`、`locked`、`forbidden`、`loop_detected`、`timeout`、HTTP `/v1/capabilities` & `/v1/call`、以及各内置卡 `backend` handler 单测）。
- **Frontend**：`npx tsc --noEmit`、`npm run build`、`npx vitest run`（覆盖 `useCardBusHandler` 注册/注销/回执、`CardApiModal` 渲染/按需显现/试调、设置中心能力目录、以及 `PluginCardHost` 的 `topicPrefix` 过滤）。
- **安全核查**：确保复制 curl 示例与 API 视图均不泄露真实 Bearer Token 明文（统一使用 `<TOKEN>` 占位符）。
