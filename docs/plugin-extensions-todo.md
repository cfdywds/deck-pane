# 插件扩展能力待办（磁贴插件方向）

- 状态：待排期，暂不实现
- 最后更新：2026-12-09
- 背景：磁贴尺寸已下放到卡片实例（`CardInstance.tileSize`）。后续希望把「磁贴样式」乃至更多视觉/布局能力做成插件，对标 DSH 的扩展思路。

## 结论

当前插件系统只对外开了两个贡献点（主题、卡片），磁贴插件不是「再写一个插件」就能接进来的，
需要先补三层底座：**声明式贡献点、运行时分级、渲染契约**。

磁贴插件应定位为**声明式样式包**（JSON 描述指标、预设、CSS），由宿主统一渲染；
不建议让插件直接执行 JS 画磁贴。

## 现状缺口

| 维度 | 现状 | 目标 |
|---|---|---|
| 贡献点 | `PluginContributes { themes, card_types }` 固定两字段（`src-tauri/src/plugins/manifest.rs`） | 按 kind 注册，新增贡献点不改核心类型 |
| 渲染通道 | sandbox iframe，或 `BuiltinPluginCard` 的 native switch | 声明式由宿主渲染，代码型才进沙箱 |
| 能力边界 | 全局权限字符串白名单 + RPC method 校验 | 贡献点自带 runtime 与所需能力，按点授权 |
| 配置 schema | 仅 string / number / boolean / select 平铺字段 | 支持数组与嵌套（预设列表、指标对象） |
| 组合优先级 | 全局设置一份值 | 默认 < 插件默认 < 卡片实例覆盖 |
| 失败降级 | 插件禁用时显示占位卡 | 贡献缺失/加载失败回退默认实现 |

另有硬编码约束：

- `BuiltinPluginCard` 用 `switch (card.pluginTypeId)` 渲染原生卡，外部插件无法进入。
- `CardKind` 是固定 union（container / folder_mirror / notes / vault / mail），外部卡只能是 `kind: "plugin"`。

## 分阶段计划

### 阶段 1 · 声明式磁贴包（预估 1 天）

- manifest 新增 `contributes.tileStyles: [{ id, name, metrics: { flow, grid, presets }, css? }]`。
- 宿主抽 `TileStyleProvider` 接口，默认 provider 沿用 `metroTileStyle`。
- 卡片按 `card.tileStyleId` 解析 provider，缺失回退默认。
- `TileSizeEditor` 改为消费 provider 的预设与范围。
- 验收：一个纯 JSON 插件包可被启用、选中、渲染，禁用后自动回退。

### 阶段 2 · 贡献点注册表（预估 2-3 天）

- `contributes` 改为 `kind → validator` 注册表；Rust 只做 schema、路径、权限校验。
- 前端 `collectExtensions(plugins, enabledIds)` 统一产出并过滤贡献。
- `configSchema` 支持数组与嵌套类型。
- 验收：新增一种贡献点只需注册 handler，不改核心类型。

### 阶段 3 · 代码型渲染插槽（按需）

- bridge 从卡级协议扩展到 slot 级：宿主注入 items、主题 token、尺寸、回调。
- 性能约束：整卡一个沙箱，不做「每磁贴一个 iframe」。
- 仅在「磁贴需要自定义 DOM 结构」时启动。

## 设计原则

1. 贡献的是数据，不是执行权：能声明就不跑代码。
2. 能力跟着贡献点走：权限按贡献点声明与校验，而非全局字符串。
3. 失败必须降级：插件禁用、加载失败、字段非法都回退默认实现。
4. 版本化契约：`apiVersion` 管到贡献点级别，破坏性变更走新版本。

## 非目标

- 不把磁贴做成 plugin card：会受卡片边界限制，跨卡（容器/文件夹镜像）失效。
- 不在阶段 1 引入插件代码执行。

## 开放问题

- `tileStyleId` 存在卡片还是作品牌级偏好？倾向卡片级，与 `tileSize` 同层。
- 插件 CSS 的注入面如何限制（复用 `sanitize_theme_css` 还是白名单选择器）？
- 多个插件声明同名 `tileStyles.id` 时的冲突策略（命名空间 `pluginId/styleId`）。
