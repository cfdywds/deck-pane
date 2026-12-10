# Deck Pane 扩展开发规范

本文件是插件作者与后续维护者的契约来源。它描述 **什么能做、什么必须做、什么绝对不许做**；架构层面的原因见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 1. 两种扩展形态

| 形态 | 贡献点 | 运行方式 | 能力 |
| :--- | :--- | :--- | :--- |
| 主题插件 | `contributes.themes[]` | 纯 CSS 变量注入 | 覆盖配色、圆角、字体等 `--td-*` 令牌 |
| 卡片插件 | `contributes.cardTypes[]` | 受控沙箱 `iframe` + Host Bridge | 新增卡片类型及其交互 |

宿主自带的「核心卡片」（容器 / 文件夹镜像 / 随笔 / 保险箱）不走插件目录；**所有扩展卡都以插件形式交付**（含官方的邮箱聚合 `plugins/builtin.mail`），因此扩展卡契约就是唯一契约。

> **政策**：新增卡片一律以插件形式接入，不再往 `CardKind` 里加类型。需要宿主原生渲染时使用 `rendering: "native"`（见 §4.2）。

## 2. 目录与加载

```text
plugins/
└── my.plugin/
    ├── manifest.json      # 唯一必需的入口
    ├── index.html         # 卡片入口（沙箱 iframe 加载）
    ├── style.css
    └── assets/
```

- 插件目录由宿主扫描，目录名需与 `manifest.id` 一致。
- 未在 `permissions` 声明的能力一律拒绝。
- 插件被禁用时，其卡片不再出现在新建画廊；已存在的卡片显示为不可用而不是静默删除。

## 3. manifest 契约

```json
{
  "apiVersion": "1.0",
  "id": "my.plugin",
  "name": "我的插件",
  "version": "1.0.0",
  "author": "you",
  "permissions": ["clipboard.read"],
  "contributes": {
    "cardTypes": [
      {
        "typeId": "my-card",
        "title": "我的卡片",
        "description": "一句话说明它解决什么问题",
        "entry": "index.html",
        "defaultSize": { "width": 304, "height": 288 },
        "unique": true,
        "configSchema": {
          "intervalMinutes": {
            "type": "number",
            "title": "刷新间隔（分钟）",
            "default": 5
          }
        }
      }
    ]
  }
}
```

宿主会校验：`apiVersion` 合法、`id` 与目录一致、`typeId` 全局唯一、`entry` 不得越出插件目录、`defaultSize` 在允许区间内。

## 4. `contributes.cardTypes[]` 字段

| 字段 | 必填 | 说明 |
| :--- | :--- | :--- |
| `typeId` | 是 | 全局唯一标识，建议 `kebab-case` |
| `title` | 是 | 画廊与卡片标题的默认值 |
| `description` | 否 | 画廊副标题 |
| `entry` | 是 | 相对插件目录的 HTML 入口 |
| `defaultSize` | 是 | 首次创建尺寸，宿主会按 16px 网格吸附 |
| `configSchema` | 否 | 配置表单描述，宿主据此自动生成表单并写入 `card.pluginConfig` |
| `unique` | 否 | **唯一卡片**，见下节 |
| `rendering` | 否 | `sandbox`（默认）或 `native`（宿主原生组件渲染），见 §4.2 |

### 4.1 唯一卡片（`unique: true`）

> 一个 `typeId` 在整台机器上只允许存在一张卡片实例。

适用于「全局只有一份状态」的卡片，例如桌面整理收纳、待办清单、剪贴板历史、系统监控、密钥保险箱、邮箱聚合。

宿主的三层保障：

1. **画廊置灰**：已添加时按钮 `disabled`，并显示「已添加」徽标与说明文案；
2. **隐藏也算已添加**：卡片被隐藏（`hidden: true`）仍计数，用户应从画廊的「已隐藏卡片」区恢复，而不是再建一张；
3. **创建守卫**：即使绕过画廊（脚本调用、批量导入），创建入口仍会拒绝第二张同类卡片。

不声明 `unique`（默认 `false`）表示允许多实例，例如容器、文件夹镜像、番茄钟。

### 4.2 原生渲染（`rendering: "native"`）

宿主内置的原生卡片（如邮箱聚合）通过插件清单声明，但由宿主原生 React 组件渲染，不加载 iframe：

```json
{
  "typeId": "mail",
  "title": "邮箱聚合",
  "entry": "",
  "rendering": "native",
  "defaultSize": { "width": 352, "height": 384 },
  "unique": true
}
```

- `rendering: "native"` 时 `entry` 可以留空，宿主按 `typeId` 映射到内置组件；`rendering: "sandbox"`（默认）时 `entry` 必填且必须指向插件目录内的文件；
- 原生卡片的 `permissions` 仅作展示与审计用途（它不经过沙箱 Bridge，权限不构成实际边界）；
- 第三方插件**不应**声明 `native`——宿主只对官方 `builtin.*` 插件提供原生映射，声明后会被拒绝渲染并提示。

唯一卡片仍可删除后重新创建；删除是"释放名额"的唯一途径。

## 5. `configSchema` 与自动表单

支持的字段类型：`string` / `number` / `boolean` / `select`。

```json
{
  "mode": {
    "type": "select",
    "title": "展示模式",
    "default": "compact",
    "options": [
      { "label": "紧凑", "value": "compact" },
      { "label": "宽松", "value": "relaxed" }
    ]
  }
}
```

- `default` 会在创建卡片时写入 `card.pluginConfig`；
- 用户修改后宿主调用 `onUpdateCard` 落盘并广播 `state:cards-updated`，桌面态与抽屉态同步；
- 插件读取配置请从 Bridge 的 `getConfig()` 获取，**不要**自行读写宿主存储。

## 6. 沙箱与 Host Bridge

卡片运行在 `sandbox` 化的 iframe 中，不具备 DOM 同源能力。通信协议：

```js
// 插件侧
const bridge = window.tdHostBridge;

await bridge.ready();                       // 等待宿主注入上下文
const ctx = await bridge.getContext();      // { mode, dockEdge, cardSize, themeTokens, config }
await bridge.updateConfig({ mode: "compact" });
await bridge.copyText("...");               // 需 clipboard.write 权限
await bridge.openExternal("https://...");   // 需 shell.openExternal 权限，仅 http(s)
```

- 宿主注入的 `mode` 为 `desktop | drawer`，插件应据此调整密度，而不是假设只有一种形态；
- `themeTokens` 是当前主题的 `--td-*` 变量快照，切换主题会重新推送；
- 卡片尺寸变化通过 `onResize` 推送，插件应做成响应式而不是固定像素。

## 6.1 插件提交提醒（reminders）

插件不直接写数据库，统一通过宿主命令提交；宿主负责去重、补发与通道选择。

| 命令 | 入参 | 说明 |
| :--- | :--- | :--- |
| `reminder_put` | `{ payload: { producerCardId, sourceEntryId, title, kind, fireAt?, recurrence?, delivery?, payload? } }` | 提交或更新；幂等键 `producerCardId + sourceEntryId`，返回 `{ id, nextFireAt }` |
| `reminder_patch` | `{ id, patch }` | 局部改期/改标题；日历拖拽只改 `fireAt` |
| `reminder_query` | `{ query: { from?, to?, producerCardId?, includeArchived? } }` | 读列表，含 `occurrences` 与 `nextFireAt` |
| `reminder_expand` | `{ from, to }` | 展开区间内触发点，日历月视图用 |
| `reminder_act` | `{ act: { id, occurrenceAt, action, note? } }` | `done` / `skip` / `snooze` / `pause` / `resume` |
| `reminder_delete` | `{ id }` | 物理删单条 |
| `reminder_delete_by_source` | `{ producerCardId, entryId? }` | 带 `entryId` 删该条；不带则整卡归档 |

要点：

- **当前仅对宿主与内置卡开放**：提醒命令走的是 Tauri IPC（`src/shared/ipc.ts`），沙箱 iframe 插件的 `postMessage` 通道里**还没有** `reminders.*` 权限；`src-tauri/src/plugins/manifest.rs` 的 `ALLOWED_PERMISSIONS` 与 `src/shared/pluginBridge.ts` 也都没有这两个权限名，manifest 里写它们是无效的（会被白名单忽略）。要开放给第三方，需要同时补白名单、`pluginBridge` 转发与权限测试。
- `title` 1~200 字符、`payload` ≤ 4KB；超过直接返回错误，不会入库。
- 周期规则只接受 5 字段 cron（分 时 日 月 周）或 `everyN` 两种形态，与 `src/shared/reminderTypes.ts` 的形状保持一致。
- 用户点击胶囊的「打开来源」会收到 `card:reveal` 事件，插件可用它把自己的卡片置顶并翻页。
- 插件卸载或卡片被删时，宿主自动调用归档，不会留下孤儿提醒。


## 7. 样式规范

- **只用设计令牌**：`--td-card-bg`、`--td-item-bg`、`--td-card-border`、`--td-text-primary`、`--td-text-muted`、`--td-accent`、`--td-card-radius`，以及头像/语义色 `--td-avatar-1`…`--td-avatar-6`、`--td-danger`、`--td-success`。禁止写死颜色。
- **禁止** `backdrop-blur-xl` / `backdrop-blur-2xl`：桌面透明画布与抽屉上的离屏模糊会显著抬高 GPU 内存。
- **禁止**大图铺底与无限滚动：卡片默认尺寸有限，超出应内部滚动。
- 开关与复选框复用宿主样式约定（`.td-switch` / `.td-checkbox` 的视觉语言），保持观感一致。

## 8. 生命周期与低内存

- 卡片隐藏、折叠、抽屉收起时，宿主会通知插件暂停；插件必须在 `document.hidden` 或收到暂停通知后**停止定时器与网络轮询**。
- 禁止秒级轮询；最小可靠间隔建议 ≥ 5 秒，且只在可见时运行。
- 禁止在隐藏态继续采集系统信息。

## 9. 本地开发与调试

1. 将插件目录放到 `plugins/<id>/`，`manifest.json` 的 `id` 与目录名一致；
2. 启动 `npm run tauri dev`，宿主会扫描并加载；修改 `entry` 内容后重新打开卡片即可看到变化（主题/清单改动需要重启宿主）；
3. 宿主会把校验错误写入控制台与设置窗的插件列表，先修清单再排查渲染；
4. 新增卡片在桌面态与抽屉态都要自测一遍。

## 10. 发布前检查清单

- [ ] `manifest.json` 通过宿主校验，`id` / `typeId` 无冲突
- [ ] 没有写入任何凭据、Token、内网域名或真实用户数据
- [ ] 声明了最小必要的 `permissions`
- [ ] 唯一卡片已声明 `unique: true`（如适用）
- [ ] 隐藏态不轮询、不采集
- [ ] 未使用 `backdrop-blur-xl/2xl` 与写死颜色
- [ ] 桌面态 / 抽屉态、深色 / 浅色主题都已自测
- [ ] 提供了图标与一句话描述

## 11. 内置扩展卡（参考实现）

| 卡片 | `kind` | 唯一 | 实现位置 |
| :--- | :--- | :--- | :--- |
| 邮箱聚合 | `mail` | 是 | `src/components/MailCard.tsx`，模板声明在 `src/shared/cardTemplates.ts` 的 `EXTENSION_CARD_TEMPLATES` |
| 密钥保险箱 | `vault` | 是 | `src/components/VaultCard.tsx`，声明在 `CORE_CARD_TEMPLATES` |

内置扩展卡与第三方插件遵循同一套「唯一性 / 配置 / 双态 / 低内存」规则，差别只在实现形态（原生 React 组件 vs 沙箱 iframe）。
