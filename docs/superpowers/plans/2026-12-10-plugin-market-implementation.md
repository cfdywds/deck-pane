# 插件市场 · 实施计划

- 日期：2026-12-10
- 配套设计：`docs/superpowers/specs/2026-12-10-plugin-market-design.md`
- 交接记录：`docs/handoffs/plugin-market.md`
- 原则：**先立闭环，再铺广度**。每一个阶段都必须单独可验收、可回滚，验收不通过不进下一阶段。

## 0. 为什么是这个顺序

最容易走弯路的两条路：

1. 一上来就做"发现页 UI + 全部插件迁移"——UI 做得漂亮，但下载/校验/回滚没验证过，一旦装坏插件，用户得手动清目录。
2. 一上来就迁卡片插件——卡片插件牵扯 iframe、权限、卡片实例、灰卡、历史数据，问题面最大。

所以顺序是：**先只读（能看），再安装（能装），再卸载（能退），最后才是卡片与广度**。第一个真实用例只用 `@deckpane/themes-atelier`：它是纯数据插件（只有主题 CSS，没有 iframe、不申一个权限），能把"拉索引 → 下载 → 校验 → 解包 → 落地 → 生效"整条链路跑通，且装坏了也不影响任何数据。

## 1. 阶段总览

| 阶段 | 目标 | 交付物 | 出口验收（必须可执行） |
| :--- | :--- | :--- | :--- |
| **M0** 地基 ✅ | 插件能落在用户目录并被扫描 | `user_plugins_dir`、`scan_plugin_dirs` | `cargo test --lib plugins::` 全绿；手放一个插件包到 `<dataRoot>/plugins` 能加载 |
| **M1** 索引只读 ✅ | 能拿到并解析索引 | `plugins/market.rs`、`plugin_market_index` 命令、索引缓存 | 断网 + 有缓存 ⇒ 列表正常；清缓存 + 断网 ⇒ 明确错误态；`format` 不认识 ⇒ 提示升级 |
| **M2** 安装闭环（仅主题） ✅ | 一条真实链路跑通 | `plugins/installer.rs`、`install_plugin`、进度事件 | 卸载 atelier-themes → 从市场装回 → 主题出现在外观选择器 → 重启后仍在 |
| **M3** 卸载 / 禁用 / 回滚 ✅ | 装错能退 | `uninstall_plugin`、`set_plugin_enabled`、`install_plugin(version)` | 卸掉主题 ⇒ 回退内置主题且不崩；重装后主题选择自动恢复 |
| **M4** 卡片类插件 ✅ | 沙箱卡片可装可卸 | 灰卡、权限升级确认、typeId 唯一校验 | 卸掉卡片插件 ⇒ 灰卡可点"重新安装"；装回 ⇒ 卡片恢复，配置不丢 |
| **M5** 官方插件迁市场 ⏳ | Optional 三件套搬分发 | 三个包的源码与 entries 进插件库；打包清单摘除 | 干净安装的构建里没有它们；从市场装能正常用 |
| **M6** 发现页打磨 ✅ | 搜索 / 筛选 / 详情 / 更新提醒 | 设置窗「插件管理」页内两个 Tab | 更新提醒只提醒不自动装；跳过此版本生效 |
| **M7** 收尾修 bug 🔧 | 提醒胶囊四个动作按钮点不动 | 见下方 M7 | 四按钮都可用，且点击不再展开胶囊 |

依赖：M2 依赖 M1；M3 依赖 M2；M4 依赖 M3；M5 依赖 M4；M6 可与 M3 并行但必须在 M5 前完成，避免迁完插件没地方管理。

## 1.1 跨阶段 DoD（每个阶段都要满足，不单独算阶段）

取自设计文档 §11「可扩展性与主题一致性」：

1. **样式**：新增 UI 不出现硬编码颜色（`grep` 不到 `#` 开头色值与 `white/black`）、圆角用 `--td-card-radius`、位图必须套图标容器。
2. **主题**：设置窗订阅主题变更，切换主题后发现页即时生效（无需刷新）。
3. **三套主题截图**：深色 / 浅色 / 高对比各一张，路径写进交接记录。
4. **契约降级**：未知 `capabilities` / `placement` / 错误码 / 标签都不崩。
5. **交接**：更新 `plugin-market.md` 的四个固定小节（见 §4）。

## 2. 每阶段的细节与退出条件

### M0 地基（已部分完成）

- 已完成：`user_plugins_dir`、`scan_one_dir` / `scan_plugin_dirs`（后者覆盖前者）、启动与热重载扫双目录、单测。
- 剩余：无。
- 出口验收：`cargo test --lib plugins::` 8 passed；手动把 `custom.atelier-themes` 复制到 `<dataRoot>/plugins/` 后能被加载。

### M1 索引只读

- 命令：`plugin_market_index({ force_refresh?: bool })` → 返回结构化的索引 + `fetchedAt` + `source`（network / cache）。
- 缓存：`<dataRoot>/cache/plugin-market/index.json` + 旁挂 `index.meta.json`（ETag / Last-Modified / fetchedAt）。
- 策略：24h 内直接用缓存；过期先发条件请求（ETag），304 则续期；网络失败一律退回旧缓存并把 `stale: true` 交给前端显示。
- 出口验收：
  1. 首次联网拉到索引，`plugins.length === 1`。
  2. 断开网络重启，列表仍可显示，且带"离线（数据 12-10 缓存）"标记。
  3. 手工把 `format` 改成 `2`，客户端拒绝解析并提示升级，不崩。
- 回滚：删掉该阶段新增模块即可，不影响既有功能。

### M2 安装闭环（只支持主题）

- 流程：解析索引 → 取版本档（不用 `dist-tags.latest`）→ 下载 tarball → 校验 sha512 → 解包到 `cache/staging/<uuid>` → 校验 manifest + 体积 + 文件白名单 → 原子 rename 到 `<dataRoot>/plugins/<manifest.id>` → `reload_plugins`。
- 事件：`plugin:install-progress` 上报 `resolving / downloading / verifying / extracting / installing`，带百分比与已传字节。
- **只做主题**：`capabilities` 含 `card` 的插件在本阶段直接拒绝安装并给出"暂不支持"——避免把卡片问题混进来。
- 出口验收（唯一对象 `@deckpane/themes-atelier@1.0.0`）：
  1. 删除 `<dataRoot>/plugins/custom.atelier-themes` → 主题选择器里 4 套主题消失。
  2. 从市场装回 → 4 套主题重新出现，可切换，重启后仍在。
  3. 故意把 integrity 改错 → 安装失败、`plugins/` 下不出现任何新目录。
  4. 断网 → 报 `E_NETWORK`，重试按钮可用。
- 回滚：删掉用户目录里的插件包；命令层可整体下线。

### M3 卸载 / 禁用 / 回滚

- 动作：`uninstall_plugin({ id, removeData?: bool })`、`set_plugin_enabled`、`install_plugin({ id, version })`。
- 禁用 = 宿主记录状态（settings），不移动目录；卸载 = 删除目录。
- 出口验收：
  1. 卸载主题插件后，若当前选中的正是它的主题，自动回退到内置主题且不弹错。
  2. 重装后，之前选中的主题 id 仍在 settings 里 ⇒ 自动生效。
  3. 装旧版本（`1.0.0`）覆盖时，走 `.bak` 并存 + 回滚逻辑。
- 回滚：同上。

### M4 卡片类插件

- 前置：`typeId` 全局唯一校验（索引层 + 安装时二次校验，冲突则拒绝安装并说明与哪个插件冲突）。
- 灰卡：卡片 `pluginTypeId` 找不到对应插件时渲染占位（灰显 + "插件已卸载" + 两个按钮：去市场 / 删除卡片）。
- 权限升级：新增权限集合 ⊄ 已装版本时，安装流程停在 `verifying`，确认后才继续。
- 出口验收：
  1. 卸掉一个卡片插件 ⇒ 原有卡片变灰卡，配置仍在 `cards.json` 里。
  2. 从市场装回 ⇒ 卡片自动可用，配置原样恢复。
  3. 删掉灰卡 ⇒ 对应 `cards.json` 条目被清，不留孤儿。

### M5 官方插件迁市场

- 范围：`builtin.commands`、`builtin.clipboard`、`builtin.monitor-pomodoro`。
- 迁移方式：**只搬分发，不搬 UI**。包（manifest + dist 占位 + icon）进插件库并上架；从 `tauri.conf.json` 的 resources 与 `scripts/package_windows.py` 的复制清单里摘除。宿主里的原生组件保留——因此这三张卡的 UI 升级仍跟随宿主版本，这点必须在"已安装"页写明。
- 不迁：`builtin.desktop-organizer`（左栏几何）、`builtin.mail`（协议栈）、`builtin.todo`（提醒引擎 UI）、`builtin.themes` 的 1 套兜底主题。
- 出口验收：干净构建里 `plugins/` 下没有这三个包；从市场装上后卡片可用；卸载后灰卡。
- 回滚：把三个包加回打包清单即可（源码没动过，回滚成本极低）。

### M6 发现页打磨

- 位置：设置窗「插件管理」页内两个 Tab（已安装 / 发现），不新开窗口。
- 发现页：能力 Tab（全部 / 主题 / 卡片）+ 标签多选 + 搜索 + 详情（DETAIL.md、截图、权限、版本历史、宿主要求、体积）。
- 更新：**只提醒，不自动装**。已装页顶部出现"有 N 个更新"，逐个或批量手动装；支持"跳过此版本"。
- 出口验收：跳过某版本后不再提示该版本，但更高版本仍提示。

### M7 收尾：提醒胶囊动作按钮点不动（最后做）

- 现象：提醒卡右侧四个动作按钮（完成 / 稍后 / 跳过 / 打开）点不动；一点整个胶囊就变成展开态（用户提供两张截图：卡片态 → 胶囊展开态）。
- 性质：与本插件市场无关的既有小 bug，排在所有阶段之后修，避免打断主线。
- 待查方向（未开始）：ReminderActions.tsx 的按钮是否被上层透明层或拖拽区盖住；CapsuleApp.tsx 是否有全局 mousedown/click 把任何点击当成"展开胶囊"；卡片在胶囊窗口内的 pointer-events 继承。
- 验收：四个按钮各自可用（完成会消失、稍后改时间、跳过、打开链接），且点击不再触发胶囊展开。

## 3. 历史数据兼容（这是最容易出事的地方）

结论先给：**现有用户数据不会因为插件迁移而丢**，原因是插件目录里只有代码和清单，用户数据全在别处。但有三处必须显式处理。

| 数据 | 现在存在哪 | 装卸插件的影响 | 处理方式 |
| :--- | :--- | :--- | :--- |
| 卡片实例 + 卡片配置 | `<dataRoot>/cards.json`，配置在 `card.pluginConfig` 内（`storage.get/set` 就是读写它） | 不受影响 | 插件缺失时渲染灰卡；重装即恢复 |
| 待办条目 | 同上（`card.pluginConfig.todos`） | 不受影响 | 同上 |
| 剪贴板历史 / 邮件缓存 / 账户 | `<dataRoot>/deck-pane.db`（+ 保险箱凭据） | 完全不受影响（插件只是 UI） | 无需处理 |
| 主题选择 | `settings.json` 里的主题 id | 主题插件被卸载时该 id 失效 | 回退到内置主题，且**不清空**该 id，重装后自动恢复 |
| 插件代码与清单 | 程序目录 / `<dataRoot>/plugins` | 唯一会被删除的东西 | 见 M3 回滚逻辑 |

**关键决定：本版不引入 `<dataRoot>/plugins-data/<id>`。** 因为现有插件数据要么卡片级（跟卡片走）、要么全局 DB 级（跟数据库走），凭空加一个全局插件目录只会制造"卸载要不要删数据"的新风险。将来真有跨卡片数据的需求再单独立项。

**待办卡片的特殊说明**：`builtin.todo` 不迁市场，所以"迁移后待办数据丢失"这条风险不存在。但若将来要迁，前置条件是先把提醒服务与卡片 UI 解耦。

## 4. 进度交接要求

每完成一个阶段，必须更新 `docs/handoffs/plugin-market.md` 的固定四个小节，供上下文压缩后接续：

```
### <阶段号> <阶段名> · <状态：进行中/完成/阻塞>
- 已完成：<可验收的事实，带命令或路径>
- 未完成：<剩余项，逐条>
- 关键决策：<本阶段拍板且以后不该再改的内容>
- 恢复入口：<下一步第一个动作、相关文件、可用验证命令>
```

不允许只在聊天里口述进度。阶段内若中断，状态写"进行中"并写清"下一个动作"。

## 5. 明确不做（本计划范围外）

- 卡片 UI 下沉到沙箱（让 Optional 插件真独立发版）——长期项，单独立项。
- 左栏容纳收纳卡以外的卡片（`placement: left` 的真正实现）。
- 发布者签名、下载量、评分、应用内投诉入口。
- 自动更新插件（本计划定为只提醒）。

## 6. 版本与发布

- 目标版本：**v1.0.0**（用户 2026-12-10 决定：本次改动很大，值得从 0.1.x 直接进 1.0.0）。
- 版本号需同步三处：src-tauri/Cargo.toml、package.json、src-tauri/tauri.conf.json（当前均为  .1.6）。
- tag 命名：1.0.0（与既有 0.1.2…0.1.6 一致，带  前缀）。**只在用户明确要求推送时才 push tag**。
- 连带更新：插件市场索引里的 hostRequires 与后续插件 manifest 的 minAppVersion 从 >=0.1.6 提到 >=1.0.0；已发布的 @deckpane/themes-atelier@1.0.0 未写 minAppVersion，不受影响。
- 发布前检查：cargo test、
px tsc --noEmit、
px vitest run、cargo fmt --check、三套主题截图。

