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

## 4. 四项行为约定

1. **卸载**：卡片实例保留为灰卡（标注"插件已卸载"，可删、可去市场重装）；插件自有数据固定在 `<dataRoot>/plugins-data/<id>`；卸载弹三选（保留数据默认 / 连同删除 / 取消）。
2. **安装回滚**：旧目录改名 `.bak-<时间戳>` → 新目录 rename 到位 → 成功才删 bak；任一步失败 rename 回来并清理 staging，绝不留下半装目录。
3. **兼容性**：`manifest.json` 新增可选 `minAppVersion` / `maxAppVersion`；索引 `hostRequires` 由 CI 读包内字段写死，不手填；不满足时列表灰显、已装则禁用并提示。
4. **进度与取消**：安装是异步命令，通过 `plugin:install-progress` 事件上报阶段（`resolving` / `downloading` / `verifying` / `extracting` / `installing`）；可取消；连接超时 30s、整体 60s，失败重试 2 次指数退避。

## 5. 宿主端组件

```text
数据目录（<dataRoot>，默认 %APPDATA%/deck-pane 或便携 data/）
├─ plugins/                用户插件（市场安装、更新都落这里）
├─ plugins-data/<id>/      插件自有数据（卸载默认保留）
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
| `E_VERSION` | 宿主版本不满足 `hostRequires` | 提示升级应用或换版本 |
| `E_LOCKED` | 已有安装任务在跑 | 提示等待 |
| `E_IO` | 磁盘/权限问题 | 展示原文 |

## 7. 权限升级

新版本 `permissions` ⊄ 已装版本的权限集合时：安装流程在 `verifying` 阶段停下，弹出确认框列出新增权限及含义；拒绝则中止安装并保持旧版本可用。索引里每个版本都带 `permissions` 快照，判断依据来自索引而非现场读包。

## 8. 测试计划

- Rust：多目录覆盖、路径穿越、zip/tar 解包越界、integrity 不匹配、回滚后目录状态、权限升级判定、版本比较（含预发布）。
- 前端：发现页搜索与标签筛选、安装进度与取消、灰卡展示、更新提示。
- 端到端：用 `@deckpane/themes-atelier` 真实包跑一次装→禁→更→卸。

## 9. 暂不实现

签名与 `provenance`、下载量与评分、标签词表细分、插件内 CHANGELOG 展示、多语言扩展、应用内投诉入口。
