# 插件市场与宿主插件管理 · 设计

- 日期：2026-12-10
- 状态：设计已定稿，待实现（宿主端实现中）
- 相关：`docs/EXTENSION-GUIDE.md`（插件契约）、插件仓库 `deck-pane-plugins`（索引与收录）

## 1. 目标

给 Deck Pane 增加一个插件市场：用户能发现、安装、更新、卸载第三方插件（主题与卡片）；作者能一次投稿、后续版本自动上架；全程不依赖自建服务器。

## 2. 已定决策

| 决策 | 结论 |
| :--- | :--- |
| 分发路线 | npm 公共仓承载包 + 我们自己维护的静态 `index.json`（GitHub Pages），不建服务器 |
| 包与仓库 | 单仓库多包（npm workspaces），发布与安装的单位是包，不是仓库 |
| 依赖策略 | 客户端不解析 npm `dependencies`，发布物必须自包含 |
| 索引职责 | 只存审核决定；版本号、`integrity`、`pluginId`、`capabilities`、`hostRequires` 由 CI 生成，禁止手改 |
| 收录 | 首次收录走 PR + CI + 人审；后续版本由每日 Action 按 `updatePolicy` 自动追加，`approvedFrom` 为首发豁免 24 小时门槛 |
| 安装目标 | `<dataRoot>/plugins`（可写），内置插件仍在程序目录（只读）；扫描顺序「内置 → 用户」，后者覆盖同 `manifest.id` |
| 客户端取包 | packument → 版本档 → tarball，sha512 校验；只装索引里钉死的版本，永不跟随 `dist-tags.latest` |
| 反馈渠道 | **不做应用内投诉/举报**。问题通过插件仓库 Issue 反馈，维护者用索引 `yanked` 下架 |

## 3. 三个维度：能力 / 标签 / 关键词

| 维度 | 字段 | 谁定 | 作用 |
| :--- | :--- | :--- | :--- |
| 能力 | `capabilities[]`（`theme` / `card`） | 宿主从 `contributes` 推导，作者不可填 | 决定装完去哪、是否进沙箱 iframe、卸载影响面 |
| 标签 | `tags[]`（1~5 个，受控词表优先） | 作者填写，维护者可改 | 搜索与筛选 |
| 关键词 | `keywords[]` | 作者填写 | 只参与搜索加权，不展示 |

- 能力**不能**用标签替代：作者可以把纯主题包标成 `card`，市场让它进卡片 Tab，用户装完却找不到卡片。
- 标签约束：≤5 个、不重复、词表外词触发人工确认；标签不参与任何路由判断。

## 3.1 内置 / 可选 / 市场分档

| 档位 | 包含 | 卸载 | 说明 |
| :--- | :--- | :--- | :--- |
| Core · 结构卡 | 容器 / 文件夹镜像 / 随笔 / 保险箱 | 不可 | 不是插件，走核心卡片体系 |
| Core · 服务 | `builtin.themes`（至少 1 套兜底）、`builtin.mail`、`builtin.todo` + `reminder-board`、**`builtin.desktop-organizer`** | 不可（只能禁用） | 前两个依赖宿主私有能力（主题令牌、邮件协议栈）；todo 是提醒引擎唯一 UI；**桌面整理收纳卡维护左栏几何（`paneLeftPct`），维持内置原样** |
| Optional · 官方 | `builtin.commands`、`builtin.clipboard`、`builtin.monitor-pomodoro` | 可 | 随包附带、默认开启，同时上架市场 |
| Market · 第三方 | 其余一切 | 可 | 只从市场安装 |

判定标准：① 卸载后应用是否仍然完整；② 是否依赖 bridge 给不了的能力；③ 数据是否不可再生；④ 是否被其它功能反向依赖（提醒服务依赖 todo 卡，左栏几何依赖桌面整理卡）。

### 3.2 卡片落位（本版只实现「右栏」，其余值为预留）

现状（已核实代码）：桌面几何是「左栏 `paneLeft`」+「右侧画布横向分页 `page`」。左栏宽度由桌面整理收纳卡的 `paneLeftPct` 决定，没有收纳卡时为 0，`pagination.ts` 据此算页数。新建卡片目前一律落在右侧画布当前页（`useCardWorkspace` 调 `placeWithVerticalExpansion({ width: vp.width - left, ... })`），普通卡片落不进左栏。

**本版范围：只把属性定下来并实现 `right`，不改布局引擎。**

- 字段：`manifest.contributes.cardTypes[].placement`，取值域 `"right"` | `"left"` | `"auto"`，缺省 `"auto"`。
- 本版实现：
  - `"right"`：落在右侧画布第 1 页（= 现有行为）。
  - `"auto"`：宿主决定，当前等同 `"right"`。
  - `"left"`：**本版不实现**。校验给出警告（「当前版本仅支持 right，left 待桌面布局引擎支持后生效」），运行时按 `"right"` 处理，不报错、不阻断安装。
- 只影响**新建时的初始落位**。卡片建好后用户拖到哪一屏都行，宿主不会"纠正"回声明的位置。
- 索引侧：`index.json` 的插件条目带 `placements[]`（该插件所有卡片的落位集合）。本版恒为 `["right"]`；市场详情页按它显示落位说明，装前可知。
- 与 `unique` / 多实例无关：`placement` 只决定落点，不影响唯一性约束。

**留到以后再扩的三件事**（都不在本版动）：① 左栏容纳收纳卡之外的卡片，需要重算 `paneWidthPx` 与左栏内容高度，会让 `pagination.ts` / `layoutEngine.ts` 一起改；② 左栏内容溢出策略（先压到最小高度、再溢出到右栏，不做左栏分页）；③ `auto` 的智能选栏（按尺寸/标签）。

测试要点（本版）：缺省值落到右栏；声明 `"right"` 落到右栏；声明 `"left"` 按右栏处理并产生一条警告；索引里 `placements` 为 `["right"]`。

## 4. 四项行为约定

1. **卸载**：只删插件目录。卡片实例与其配置都在 `cards.json` 的 `card.pluginConfig` 里（`storage.get/set` 读写的就是它），因此**卸载不动用户数据**；卡片渲染为灰卡（标注"插件已卸载"，可去市场重装或删除卡片）。**本版不引入 `<dataRoot>/plugins-data/<id>`**：现有数据要么卡片级、要么全局 DB 级，凭空加全局目录只会制造"卸载要不要删数据"的风险。
2. **安装回滚**：旧目录改名 `.bak-<时间戳>` → 新目录 rename 到位 → 成功才删 bak；任一步失败 rename 回来并清理 staging，绝不留下半装目录。
3. **兼容性**：`manifest.json` 新增可选 `minAppVersion` / `maxAppVersion`；索引 `hostRequires` 由 CI 读包内字段写死，不手填；不满足时列表灰显、已装则禁用并提示。
4. **进度与取消**：安装是异步命令，通过 `plugin:install-progress` 事件上报阶段（`resolving` / `downloading` / `verifying` / `extracting` / `installing`）；可取消；连接超时 30s、整体 60s，失败重试 2 次指数退避。

## 5. 宿主端组件

```text
数据目录（<dataRoot>，默认 %APPDATA%/deck-pane 或便携 data/）
├─ plugins/                用户插件（市场安装、更新都落这里）
└─ cache/plugin-market/    索引缓存（TTL 24h）
   cache/downloads/        tarball 下载缓存
   cache/staging/<uuid>/   解包暂存区（失败清理）
```

新增/改动的 Rust 侧：

| 位置 | 内容 |
| :--- | :--- |
| `storage/paths.rs` | `user_plugins_dir`（已完成） |
| `plugins/loader.rs` | `scan_plugin_dirs`，后者覆盖前者（已完成） |
| `plugins/market.rs`（新增） | 拉索引、校验、缓存、读 `capabilities`/`hostRequires`、算安装状态 |
| `plugins/installer.rs`（新增） | 下载、校验、解包、原子替换、回滚、取消 |
| `commands.rs` | `plugin_market_index` / `install_plugin` / `uninstall_plugin` / `check_plugin_updates` / `cancel_plugin_install` |

前端入口：设置窗「插件」页分两个 Tab（已安装 / 发现）；发现页顶部按 `capabilities` 分「主题」「卡片」，标签做多选筛选；新建画廊底部加「获取更多插件」。

## 6. 错误码

| 码 | 含义 | 用户可见文案要点 |
| :--- | :--- | :--- |
| `E_NETWORK` | 网络不可达/超时（含镜像失败） | 提示检查网络，可重试 |
| `E_NOT_FOUND` | 索引里没有该版本，或 registry 上没有 | 提示刷新索引 |
| `E_INTEGRITY` | sha512 不匹配 | 中止并要求重试，不提示"忽略" |
| `E_MANIFEST` | manifest 校验失败（含权限越界） | 展示具体字段错误 |
| `E_LOCKED` | 已有安装任务在跑 | 提示等待 |
| `E_IO` | 磁盘/权限问题 | 展示原文 |
| `E_FORMAT` | 索引 `format` 高于客户端支持 | 提示升级客户端，不半解析 |
| `E_PERMISSIONS` | 新版本申请了额外权限 | 列出新增权限，用户确认后带 `acceptPermissions` 重试 |
| `E_VERSION` | 不满足 `minAppVersion` / `hostRequires` | 提示升级应用或换版本 |
| `E_CANCELLED` | 用户中途取消 | 静默收尾，不报错弹窗 |

## 7. 权限升级

新版本 `permissions` ⊄ 已装版本的权限集合时：安装流程在 `verifying` 阶段停下，弹出确认框列出新增权限及含义；拒绝则中止安装并保持旧版本可用。索引里每个版本都带 `permissions` 快照，判断依据来自索引而非现场读包。

## 8. 测试计划

- Rust：多目录覆盖、路径穿越、zip/tar 解包越界、integrity 不匹配、回滚后目录状态、权限升级判定、版本比较（含预发布）。
- 前端：发现页搜索与标签筛选、安装进度与取消、灰卡展示、更新提示。
- 端到端：用 `@deckpane/themes-atelier` 真实包跑一次装→禁→更→卸。

## 9. 暂不实现

签名与 `provenance`、下载量与评分、标签词表细分、插件内 CHANGELOG 展示、多语言扩展、应用内投诉入口。

## 10. 历史数据兼容

结论：**插件迁移不会动用户数据**。插件目录里只有代码与清单，用户数据全在别处：

| 数据 | 位置 | 装卸影响 |
| :--- | :--- | :--- |
| 卡片实例与配置 | `<dataRoot>/cards.json` 的 `card.pluginConfig` | 不受影响；插件缺失渲染灰卡，重装即恢复 |
| 待办条目 | 同上（`pluginConfig.todos`） | 不受影响 |
| 剪贴板 / 邮件缓存 / 账户 | `<dataRoot>/deck-pane.db`（+ 保险箱） | 不受影响（插件只是 UI） |
| 主题选择 | `settings.json` 的主题 id | 主题插件卸载时回退内置主题，**不清空**该 id，重装自动恢复 |
| 插件代码与清单 | 程序目录 / `<dataRoot>/plugins` | 唯一会被删除的东西 |

推论：`builtin.mail` 的"迁移后重装会丢邮件吗"——不会，邮件在 `deck-pane.db` 与保险箱里，与插件是否安装无关。详见实施计划 `docs/superpowers/plans/2026-12-10-plugin-market-implementation.md` §3。

## 11. 可扩展性与主题一致性（铁律）

本次新增的所有界面（发现页、详情页、已安装页、权限弹窗、灰卡、进度条、空态）都是宿主 React 代码，**必须像现有卡片一样吃主题令牌**，否则用户一切主题就露馅。宿主现成令牌共 27 个（`themeEngine.ts`）：`--td-card-bg` / `--td-card-border` / `--td-card-radius` / `--td-item-bg` / `--td-text-primary` / `--td-text-muted` / `--td-accent` / `--td-accent-rgb` / `--td-success` / `--td-danger` / `--td-danger-rgb` / `--td-*alpha` 系列等。

### 11.1 样式

1. **禁止硬编码颜色**：不写 `#fff` / `white` / `rgba(0,0,0,.2)`。需要新语义色时，先扩令牌表（`themeEngine.ts` + 3 套内置主题 + 主题 CSS 白名单），再写组件。
2. **禁止硬编码圆角与字体**：圆角一律 `var(--td-card-radius)`（或既有派生值），字体沿用全局继承，不在组件里设 `font-family`。
3. **位图不当按钮用**：插件 `icon` / 截图来源不可控（可能白底、可能不透明）⇒ 统一放进「图标容器」：`var(--td-item-bg)` 底 + `var(--td-card-radius)` 圆角 + `var(--td-item-base-alpha)` 蒙层，禁止裸图直接当可点区域。
4. **半透明叠加用 rgb 令牌**：选中态、悬停态用 `rgba(var(--td-accent-rgb), .12)` 这类写法，不要写死某个蓝。
5. **复用既有壳**：按钮、输入框、开关、弹窗、Tab 一律用宿主已有组件与设置窗控件，不新造一套"市场专用"控件。
6. **主题切换要即时生效**：设置窗必须和主窗一样订阅主题变更事件，切换主题后发现页无需刷新即变。

### 11.2 文案与资源

7. 文案集中管理，组件内不内联中文字符串；插件元数据取 `zh` / `en`，缺失回退 `zh`，都缺失回退包名。
8. 截图加载失败要有占位（令牌底色 + 静默降级），不出现裂图图标。

### 11.3 契约的向后兼容

9. **未知枚举值一律降级不崩**：未知 `capabilities` 忽略并标注「当前版本不支持该能力」；未知 `placement` 按 `auto`；未知错误码显示通用文案并附原文；词表外标签原样展示。
10. **索引 `format`**：只认 `1`；遇到更大值拒绝解析并提示升级客户端，不半解析。
11. **IPC 返回带 `schemaVersion`**：以后加字段不破坏旧前端。
12. **沙箱插件的主题上下文**（`td-plugin-context`）只增不减：新增令牌可以，删除/改名不行。
13. 新插件类型（例如未来的"托盘小组件"）出现时，客户端应能列出但标为不支持，而不是整页报错。

### 11.4 验收（每个阶段都要做）

- 三套内置主题（深色 / 浅色 / 高对比）下各截一张发现页，不允许出现"主题下看不清"的控件。
- 代码审查红线：新增组件里 `grep` 不到十六进制颜色与 `white/black` 关键字。

## 12. IPC 契约

所有命令返回 `Result<T, MarketError>`，错误结构统一：

```json
{ "code": "E_INTEGRITY", "message": "校验失败，已中止安装", "detail": "sha512 不匹配…", "retryable": true }
```

| 命令 | 入参 | 返回 | 说明 |
| :--- | :--- | :--- | :--- |
| `plugin_market_index` | `{ force?: boolean }` | `{ schemaVersion, format, source, fetchedAt, stale, index }` | `force` 跳过 TTL |
| `install_plugin` | `{ name: string, version?: string }` | `{ pluginId, version, path }` | 不传 version 用索引默认版本，不跟随 dist-tags |
| `cancel_plugin_install` | `{ name: string }` | `{ cancelled: boolean }` | 幂等 |
| `uninstall_plugin` | `{ pluginId: string }` | `{ removed: boolean }` | 只删插件目录，不动卡片数据 |
| `set_plugin_enabled` | `{ pluginId: string, enabled: boolean }` | `{ pluginId, enabled }` | 禁用写 settings，不移动目录 |
| `check_plugin_updates` | `{}` | `{ updates: [{ pluginId, name, current, latest }] }` | 只查询不安装 |

事件：

| 事件 | 载荷 |
| :--- | :--- |
| `plugin:install-progress` | `{ name, stage, received, total, percent }`，stage ∈ `resolving / downloading / verifying / extracting / installing` |
| `plugin:plugins-changed` | `{ reason: "installed" \| "uninstalled" \| "enabled" \| "disabled", pluginId }`，所有窗口监听并刷新 |

约定：命令名与事件名发布后只增不改；新增字段一律可选。

## 13. 网络与缓存

- **索引地址可配置**：默认 `https://lylyuanliang.github.io/deck-pane-plugins/index.json`，存 `settings.market.indexUrl`，换域名不用发版。
- **刷新时机**：启动不拉；进入「发现」Tab 时缓存超过 24h 才拉；「刷新」按钮强制拉。
- **条件请求**：带 `If-None-Match` / `If-Modified-Since`，304 只更新 `fetchedAt`。
- **失败降级**：有缓存 ⇒ 用缓存并标注「离线数据（缓存于 X）」；无缓存 ⇒ 明确错误态 + 重试；已安装页始终可用，不因拉不到索引而整体不可用。
- **镜像回退**：官方 `registry.npmjs.org` 连接 30s / 整体 60s 超时后改用 `registry.npmmirror.com` 重试一次；两个源都必须通过 `integrity` 校验才落地，不通过即 `E_INTEGRITY`，不提供"忽略"。
- **图片**：`icon` / `screenshots` 按 `<CDN>/<name>@<version>/<path>` 取（jsDelivr → npmmirror → 令牌底色占位）。
- **并发**：全局只允许一个安装任务，第二个请求立即 `E_LOCKED`。
- **更新检查**：进入「已安装」Tab 时比较索引 `defaultVersion` 与本机 manifest `version`；只提醒不自动装；支持「跳过此版本」（记在 settings）。

## 14. 解包与安全

- **格式**：只接受 npm tarball（tar.gz），先校验 gzip 魔数。
- **路径穿越**：entry 规范化后必须仍在 staging 根内；拒绝绝对路径、`..`、盘符、UNC。
- **链接一律拒绝**：只接受普通文件与目录，符号链接 / 硬链接 / 设备文件判 `E_MANIFEST`。
- **上限**：解包总量 ≤ 20 MB、文件数 ≤ 500、单文件 ≤ 5 MB、路径深度 ≤ 8。
- **白名单**：只保留 `manifest.json`、`icon.png`、`DETAIL.md`、`LICENSE`、`themes/`、`dist/`，其余忽略不报错。
- **manifest 二次校验**：`apiVersion` 支持、`id` 与索引 `pluginId` 一致、`permissions ⊆ 白名单`、`capabilities` 与 `contributes` 一致、`defaultSize` 合法。
- **原子落地**：staging → `<dataRoot>/plugins/<id>`；已存在先改名 `.bak-<时间戳>`，成功删 bak，失败改回。
- **目录被占用**：先发 `plugin:plugins-changed` 让前端销毁 iframe，等最多 3 秒再 rename；仍失败报 `E_LOCKED` 并保留 .bak。
- **bridge 权限审计（M4 前必做）**：逐项确认未声明权限的调用被拒——`vault.*` 一律拒、`fs.read` 只允许 `desktop.shortcuts`、`storage.*` 仅限当前卡片作用域、未声明 `net.fetch` 不可出网。
- **iframe 属性**：`sandbox="allow-scripts"`（不加 `allow-same-origin`）、不开 popup，CSP 由宿主注入。

## 15. 界面线框（低保真）

三个页面都在设置窗「插件管理」页内，复用现有设置控件与令牌。

**发现页**：能力 Tab（全部 / 主题 / 卡片）→ 搜索框 → 标签筛选行 → 插件列表（图标容器 + 标题 + 一行简介 + 标签 + 右侧安装按钮/状态）→ 底部「索引更新于 X · 刷新」。

**详情页**（右侧抽屉）：标题与作者 → 截图区（失败占位）→ 简介 → 权限清单（每条一句人话）→ 版本历史（可选旧版）→ 宿主要求与体积 → 底部主按钮（安装 / 已安装 / 有更新）。

**已安装页**：顶部「有 N 个更新」横幅 → 列表（图标 + 名称 + 版本 + 启用开关 + 更多菜单：卸载 / 更换版本 / 查看市场条目）→ 底部「检查更新」。

**灰卡**：卡片位置显示占位（`--td-item-bg` 底 + `--td-text-muted` 字），内容「插件已卸载」+ 两个按钮（去市场 / 删除卡片）。

