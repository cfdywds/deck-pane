# Deck Pane 扩展开发规范

本文件是插件作者与后续维护者的契约来源。它描述 **什么能做、什么必须做、什么绝对不许做**；架构层面的原因见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 1. 三种扩展形态

| 形态 | 贡献点 | 运行方式 | 能力 |
| :--- | :--- | :--- | :--- |
| 主题插件 | `contributes.themes[]` | `--td-*` 令牌 + v2 外观规格 + 作用域 CSS | 配色、圆角、无框卡片/纯图标形态、控制岛/环境时钟推荐（v2 见 §4.4） |
| 卡片插件 | `contributes.cardTypes[]` | 沙箱 `iframe` / 声明式 HTML+CSS 直渲 | 新增业务卡片、异形卡片/贴纸及其交互（见 §4 & §4.5） |
| 悬浮球皮肤 | `contributes.orb`（对象） | 宿主挂载 HTML 模板 + CSS，行为由宿主绑定 | 替换桌面悬浮球的外观、排布与页卡形态（不支持 JS，见 §4.3） |

宿主自带的「核心卡片」（容器 / 文件夹镜像 / 随笔 / 保险箱）不走插件目录；**所有扩展卡都以插件形式交付**（含官方的邮箱聚合 `bundled-plugins/builtin.mail`），因此扩展卡契约就是唯一契约。

> **政策**：新增卡片一律以插件形式接入，不再往 `CardKind` 里加类型。需要宿主原生渲染时使用 `rendering: "native"`（见 §4.2）。

## 2. 目录与加载

先分清三处，名字近似但含义不同：

| 位置 | 是什么 | 谁写 |
| :--- | :--- | :--- |
| `<repo>/bundled-plugins/` | 源码树里的内置插件源（构建时映射成 `<安装目录>\bundled\`） | 开发者提交 |
| `<安装目录>\bundled\` | 随应用分发的内置插件（安装包每次覆盖） | 安装包 |
| `<安装目录>\plugins\` | 用户插件：市场安装、npm 拷包、手动解压 | 用户 / 市场 |

```text
<exeDir>/bundled/            # 随应用分发（安装包每次覆盖，宿主管线只读）
└── builtin.todo/
<exeDir>/plugins/            # 用户插件：市场安装 / npm / 手动解压，三种方式都落这里
└── my.plugin/
    ├── manifest.json      # 唯一必需的入口
    ├── index.html         # 卡片入口（沙箱 iframe 加载；纯皮肤插件可只有 orb.html）
    ├── style.css
    └── assets/
<dataRoot>/plugins/          # 旧位置（1.0.0 及以前），只读扫描 + 一次性迁移来源
```

- 插件目录由宿主扫描，目录名需与 `manifest.id` 一致。
- 扫描顺序是「内置（`bundled/`）→ 旧数据目录 → 用户目录（`plugins/`）」，**同 `manifest.id` 时后面的覆盖前面的**：这样从市场装的新版本可以顶替内置版本，卸载后自动回退。
- 用户插件统一放 `<exeDir>/plugins/`。程序目录不可写时（例如装在只读位置），宿主会自动回落到 `<dataRoot>/plugins/`，功能不受影响。
- 老版本的插件在 `<dataRoot>/plugins/`：**启动时会自动搬**到 `<exeDir>/plugins/`（幂等，目标已有同名插件则跳过；程序目录不可写时保持原样）。设置页的「迁移旧插件」按钮是手动重试入口。
- 升级应用不会动 `<exeDir>/plugins/`：安装包只往 `bundled/` 写内置插件，`plugins/` 不在安装清单里（`tauri.conf.json` 的 resources 映射可核对）。
- `npm run tauri dev` 下，`<repo>/bundled-plugins/` 会被当作内置目录扫描；用户目录仍是 `target/debug/plugins/`，所以市场安装不会污染源码树。
- 安装暂存目录放在**目标卷**的 `<exeDir>/plugins/.staging/`（同卷 rename 原子落地）；只有目标卷不可写时才退回数据目录的 cache。扫描会忽略以 `.` 开头的目录，所以 `.staging` 与 `.bak-*` 备份不会被当成插件。
- 未在 `permissions` 声明的能力一律拒绝。
- 插件被禁用时，其卡片不再出现在新建画廊；已存在的卡片显示为不可用而不是静默删除。
- 插件被卸载时**只删插件目录**：卡片实例与卡片配置保存在 `cards.json` 的 `card.pluginConfig` 里，卸载后会显示「插件已卸载」灰卡，重装即恢复。

## 2.1 分发：插件市场

官方插件通过 npm 公共包 + 自建静态索引分发，仓库见 `deck-pane-plugins`。客户端只看索引里钉死的版本，不跟随 npm 的 `dist-tags.latest`，下载后按 `integrity` 校验完整性。

对插件作者的三条硬要求：

1. **不允许 `dependencies`**：宿主不解析依赖树，发布物必须自包含（共享代码在构建时打包进 `dist/`）。
2. **`files` 必须写全**：`manifest.json`、`icon.png`、`DETAIL.md` 与入口 html 都要列，否则它们不会进 npm 包。
3. **`package.json` 的 `version` 必须等于 manifest 的 `version`**，且 `manifest.id` 发布后永不更改。

## 3. manifest 契约

```json
{
  "apiVersion": "1.0",
  "id": "my.plugin",
  "name": "我的插件",
  "version": "1.0.0",
  "author": "you",
  "minAppVersion": "1.0.0",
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
        "placement": "right",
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

宿主会校验：`apiVersion` 合法、`id` 与目录一致、`typeId` 全局唯一、`entry` 不得越出插件目录、`defaultSize` 在允许区间内、`permissions` 在允许白名单内。

三个可选字段（不写不影响加载）：

| 字段 | 取值 | 作用 |
| :--- | :--- | :--- |
| `minAppVersion` | SemVer，如 `1.0.0` | 低于该版本的宿主会灰显/禁用这个插件，避免装上去就崩 |
| `maxAppVersion` | SemVer | 预留给"只能配旧宿主"的插件 |
| `contributes.cardTypes[].placement` | `right`（当前唯一实现）/ `left`（预留）/ `auto`（默认） | 新建卡片时的初始落位。**只影响创建那一刻**；本版只实现右栏，写 `left` 会退化为右栏并给出警告 |

权限升级：新版本若比已装版本多要权限，宿主会中止安装并要求用户确认，**不会静默提权**。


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
| `rendering` | 否 | `sandbox`（默认）/ `native` / `declarative`（无 JS 声明式微件，见 §4.5） |
| `shell` | 否 | 壳体形态：`standard`（默认）/ `frameless`（无框融合）/ `shaped`（隐藏静态边框与标题栏，悬停浮现工具条） |
| `hitShape` | 否 | 桌面穿透轮廓：`rect`（默认）/ `circle` / `ellipse` / `custom`（Bridge `hitRegion.setShapes` 上报子形状） |
| `dragMode` | 否 | 拖拽方式：`header`（默认）/ `body` / `handle` |
| `drawerBehavior` | 否 | 边缘抽屉表现：`card`（默认转规整矩形卡）/ `compact` / `desktopOnly`（仅桌面显示） |
| `resizable` | 否 | 是否显示右下角拖拽缩放柄，默认 `true` |
| `privacy` | 否 | 私密卡片：宿主自动接入统一隐私锁，domain 为 `plugin:<typeId>`（见 §4.6） |
| `busContract` | 否 | 消息总线能力契约（非强制）：声明 `emit` / `command` / `query` 供 AI 发现、外部网关调用与卡片快捷「API 接口说明」面板（见 §4.7） |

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

## 4.3 悬浮球皮肤（`contributes.orb`）

插件可以替换桌面悬浮球的外观与排布。一个插件最多贡献一套皮肤，值为对象而不是数组。

```json
"contributes": {
  "orb": {
    "id": "vendor.orb-name",
    "name": "市场与设置里显示的名字",
    "entry": "orb.html",
    "css": "orb.css",
    "tokens": "orb.tokens.json"
  }
}
```

| 字段 | 必填 | 说明 |
| :--- | :--- | :--- |
| `id` | 是 | 必须带厂商前缀（含 `.`），`[a-z0-9._-]`，全局唯一；就是 `settings.orbStyle` 存的字符串 |
| `name` | 是 | 设置页与市场显示名，≤40 字 |
| `entry` | 是 | 模板 HTML，相对插件目录，不允许 `..` 或绝对路径 |
| `css` | 否 | 皮肤样式，走与主题相同的清洗（剥 `@import`、外链 `url(http…)`、`expression()`） |
| `tokens` | 否 | 覆盖 `--td-*` 令牌的 JSON |

### 硬性限制（务必先读）

| 限制 | 说明 |
| :--- | :--- |
| **不支持 JavaScript** | 模板里不能写 `<script>`、`on*` 事件属性、`javascript:`；宿主会剥离。想要动效只能用 CSS（`transition` / `@keyframes` / `:has()`） |
| **不支持 iframe** | `<iframe>`、`<object>`、`<embed>` 会被移除；带外框的沙箱会让桌面出现点击死区 |
| **不能新增交互** | 行为只能挂在下面列出的 `data-orb` 绑定名上，宿主没有对应的交互做不了 |
| **不能引用包外资源** | 图片、字体必须放在插件目录内 |

### 行为绑定 `data-orb`

宿主在模板里按名字找节点并挂行为；绑定节点会自动成为命中区域，装饰节点不会（所以装饰画多大都不挡桌面点击）。

| 绑定 | 宿主行为 | 缺失时 |
| :--- | :--- | :--- |
| `drag` | 拖拽、写回 `settings.orbPosition`、悬停展开 | 球照常显示但不跟手 |
| `panel` | 展开/收起、四象限自动防越界、面板内滚轮翻页 | 面板不展开 |
| `collapse` | 一键折叠/收起悬浮面板（写入 `data-orb-collapsed`） | 仅靠鼠标移出收起 |
| `dock-bar` | 预留扩展控制栏容器绑定 | 无 |
| `actions` + 子节点 `data-action` | 点击执行宿主动作 | 该动作无入口 |
| `pager` + 子节点 `data-pager` | `prev` / `next` / `add` / `remove` | 该按钮无入口 |
| `dots` | 可点击页码点 | 无 |
| `stage` | 承载页卡 | 无页面区 |
| `page-card` | 切页、双击重命名、当前页态 | 无切页能力 |

动作白名单（`data-action` 只能取这些值）：`new-card`、`cycle-theme`、`align-desktop`、`toggle-hide-all`、`toggle-collapse-all`、`toggle-ambient`、`open-settings`。

（图标节点 `[data-orb-value="icon"]` 支持 `data-name="plus|theme|grid|eye|gear|collapse|clock"`。）

### 页卡重复模板

页数是运行期数据（1~4 页），页卡用 `<template data-orb-repeat="pages">` 声明，宿主按页克隆并写入 `data-page`：

```html
<div data-orb="stage">
  <template data-orb-repeat="pages">
    <div data-orb="page-card">
      <span data-orb-value="page-index" data-format="padded"></span>
      <div data-orb-value="thumbnail"></div>
      <span data-orb-value="page-name"></span>
    </div>
  </template>
</div>
```

### 只读值节点 `data-orb-value`

| 值 | 可用属性 | 输出 |
| :--- | :--- | :--- |
| `page-badge` | — | `1/3` |
| `current-page` / `page-count` | `data-format="padded"` | `1` / `03` |
| `page-index` | `data-format="padded"`（只在 repeat 内） | `01` |
| `page-name` | — | 页名 |
| `card-count` | `data-page="current\|next\|0..3"`、`data-prefix`、`data-suffix` | `4` |
| `thumbnail` | `data-page`、`data-variant="layout\|density"` | 布局缩略图 SVG |
| `dots` | — | 可点击页码点 |
| `action-label` | `data-action="<id>"` | 动作中文名 |
| `icon` | `data-name="plus\|theme\|grid\|eye\|gear"` | 宿主图标 |

未知值名渲染为空且不报错，宿主升级后新增值名不会让旧插件报错。

### 样式作用域

模板根节点会被宿主挂上 `td-orb-skin-<id>` 类名（`. ` 与非法字符替换成 `-`）。**所有选择器都必须以该前缀开头**，否则可能污染其它界面：

```css
.td-orb-skin-deckpane-orb-radial .ball { width: 56px; height: 56px; }
```

### 兜底与调试

皮肤加载失败、模板被清洗成空、插件被禁用或卸载时，宿主回退到内置「卡片堆叠面板」并静默改写 `settings.orbStyle`。宿主不做节点完整性校验——绑定缺失等于该功能不存在，装饰写坏了用户会自己换皮肤。

调试：在设置 → 插件管理启用插件后，回到桌面悬停悬浮球即可看到效果；改完文件用托盘「重载本地插件」。

## 4.4 主题扩展包 Theme Pack v2 规范

`contributes.themes[]` 除 v1 的 `id` / `name` / `tokens` / `css` 外，支持声明桌面形态组合：

```json
{
  "id": "minimal-frameless",
  "name": "极简无框",
  "tokens": "themes/minimal.json",
  "css": "themes/minimal.css",
  "surface": {
    "mode": "frameless",
    "itemSurface": "bare",
    "tileStyle": "icon-only",
    "chromeVisibility": "hover"
  },
  "chrome": {
    "kind": "bottom-dock",
    "orbId": "vendor.orb-halo"
  },
  "ambient": {
    "clock": true,
    "clockStyle": "thin",
    "scrim": false
  },
  "layoutPreset": {
    "kind": "minimal-symmetric"
  }
}
```

- **窗口角色隔离**：`surface` 与 `ambient` 仅作用于 `[data-window="desktop"]`；抽屉、设置页与提醒胶囊始终沿用 `tokens` 中的 `--td-card-bg`、`--td-text-*`、`--td-accent` 保持高可读实底，因此即使做无框主题也必须写全可读配色。
- **CSS 稳定原语**：自定义主题 CSS 请加 `[data-window="desktop"]` 前缀，可匹配 `[data-td-card]`、`[data-td-chrome="title|action"]`、`.td-card-item`、`[data-td-tile-badge]`、`[data-td-tile-subtitle]`；**严禁 `backdrop-filter`**（加载器与运行时都会自动剥离）。
- **用户覆写权**：用户可在设置页随时覆写控制岛形态（`orb` / `bottom-dock`）与居中时钟开关；切换带 `layoutPreset` 的主题时宿主仅弹出可选推荐提示并自动备份旧布局，绝不强行打乱卡片坐标。

## 4.5 异形卡片（Shaped Cards）与纯声明式微件

针对圆形时钟、桌宠挂件、异形捷径等扩展，有两种接入方式（完整设计见 [2026-12-15-shaped-cards-design.md](superpowers/specs/2026-12-15-shaped-cards-design.md)）：

1. **沙箱 `iframe` 异形卡**：在 `contributes.cardTypes[]` 中设 `"shell": "shaped"` 并配合：
   - `"hitShape": "circle" | "ellipse"`：零额外代码，宿主直接按椭圆几何公式让四角透明区域点击穿透；
   - `"hitShape": "custom"`：在卡片 JS 里调用免权限 Bridge 方法：
     ```js
     await window.tdHostBridge.call("hitRegion.setShapes", {
       shapes: [
         { kind: "ellipse", cx: 112, cy: 90, rx: 64, ry: 64 },
         { kind: "polygon", points: [[60, 150], [164, 150], [140, 210], [84, 210]] }
       ]
     });
     ```
     坐标以卡片左上角为原点、严格裁剪在 `[0..width, 0..height]` 内（最多 16 个图形、多边形 ≤ 32 顶点、≥ 100ms 节流）；未上报前宿主自动保留左上角 32×32 安全抓手并在悬停时显示浮动工具条，防止成为失联卡片。
2. **纯声明式无 JS 微件（`rendering: "declarative"`）**：无需写 `iframe`/JS，提供 HTML 模板（自动剥离 `<script>` / `on*` / `backdrop-filter`），用 `data-widget-hit="circle|ellipse"` 或 `data-hit-region="card"` 标记可交互局部，用 `data-widget-value="time|date|card-title"` 绑定实时数据。

### 4.6 私密卡片（`privacy: true`）

卡片只要声明私密属性，就由宿主自动接入统一隐私锁，不需要自己写锁界面、Hello 验证或加密逻辑：

```json
{
  "typeId": "my-secret-card",
  "title": "我的私密卡片",
  "entry": "index.html",
  "privacy": true,
  "defaultSize": { "width": 304, "height": 288 }
}
```

- **统一 domain**：插件卡片类型使用 `plugin:<typeId>`；同一 `typeId` 的多个实例共享一把锁（一个解锁/保护开关）。
- **宿主保证**：锁定时由宿主 `CardContent` 门控解挂整个卡片业务组件——`iframe` / 声明式 DOM 完全不挂载，插件拿不到交互；解锁入口、Windows Hello / 主密码回退、自动锁超时、失焦即锁、隐私锁保护范围开关全部由宿主统一提供；保留卡片原有 `shell` / `hitShape` / `dragMode` / 紧凑形态。
- **设置页**：卡片会自动出现在「设置 → 隐私与安全 → 隐私锁保护范围」，与邮箱、保险箱使用同一套开关和关闭前身份验证流程。
- **宿主不保证**：插件自行保存的数据（`card.pluginConfig`、插件目录文件、网络请求等）不会因此被宿主自动加密；`privacy: true` 只负责运行时门禁与 UI 自动加锁。需要落盘加密的插件应等待宿主受控加密存储 API，不要把敏感数据塞进明文 `pluginConfig`。
- **权限说明**：`privacy` 不是权限项，不改变插件已有 `permissions` 边界；锁定时宿主不运行插件卡片代码。
- **兼容性**：旧插件不声明 `privacy` 时行为完全不变；内置 `mail` 已声明 `privacy: true`，核心 `vault` 由宿主核心卡片模板声明 `core:vault`。
- **发布前自测**：锁定态不出现 iframe/卡片内容；解锁后恢复正常；切主题后锁定外壳与原卡片 presentation 一致。

### 4.7 消息总线能力契约（`busContract`，可选）

卡片如果想被未来 **AI 卡片**、其他卡片或外部程序通过消息总线控制/感知，可以在 `contributes.cardTypes[]` 中声明可选字段 `busContract`（完整规格见 [2026-12-21-card-bus-contract-design.md](superpowers/specs/2026-12-21-card-bus-contract-design.md)）：

- **非强制原则**：纯展示卡片（如 `desktop-clock`）或独立小卡片可以不声明，行为零变化，卡片「⋯」菜单也不会显示「API 接口说明」按钮；
- **声明即得三项能力**：
  1. **AI / 程序结构化发现**：`bus_list_capabilities`（一级摘要，省 Token）+ `bus_describe_card`（二级完整 Schema），外部 HTTP 对应 `GET /v1/capabilities[?typeId=]`；
  2. **用户快捷 API 视图**：声明了契约的卡片在「⋯」菜单自动出现 **「API 接口说明」**（支持参数表、示例 JSON、复制 `<TOKEN>` 占位 curl 与一键试调），并在「设置 → 提醒 → 卡片总线能力目录」汇总展示；
  3. **宿主校验与统一路由**：`bus_call` / `POST /v1/call` 会按契约校验入参并记录调用追踪（Trace，最近 100 条）。

```json
"busContract": {
  "version": "1",
  "summary": "一句话说明这张卡片能被用来做什么",
  "multiInstance": false,
  "apis": [
    {
      "id": "todo.create",
      "kind": "command",
      "title": "新建待办",
      "description": "向待办清单添加一条任务",
      "handler": "backend",
      "risk": "write",
      "inputSchema": {
        "type": "object",
        "required": ["text"],
        "properties": {
          "text": { "type": "string" },
          "priority": { "type": "string", "enum": ["high", "medium", "low"] }
        }
      },
      "example": { "text": "明天上午整理周报", "priority": "high" }
    }
  ]
}
```

**字段与规范约束：**

| 字段 / 规则 | 说明 |
| :--- | :--- |
| `apis[].id` | 全局唯一，推荐 `<typeId>.<action>`（仅允许 `[A-Za-z0-9._-]`），**禁止声明 `vault` / `vault.*`** |
| `apis[].kind` | 三类原语：`emit`（广播事件，落 `ingress_events` 环形表）/ `command`（指令，需回执）/ `query`（只读查询，需回执） |
| `apis[].handler` | `command` / `query` 必填：`backend`（Rust 服务接管，卡片未打开也能执行）或 `frontend`（在线卡片实例通过 `useCardBusHandler` 执行） |
| `apis[].risk` | 可选标签：`read` / `write` / `destructive` / `sensitive`（仅作 UI 提示与 AI 决策元数据，宿主不做逐卡开关阻塞） |
| `apis[].inputSchema` | 标准 JSON Schema 子集（`type` / `required` / `properties` / `enum`），宿主执行基础校验，失败返回 `invalid_params` |
| **离线行为** | `frontend` 类 API 目标卡片未挂载/已挂起/已隐藏时，宿主直接返回 `card_offline` 告知用户，不做离线队列 |
| **多实例寻址** | 多实例卡片未传 `target.cardId` 且存在多个候选时，返回 `ambiguous_target` 及 `[{ cardId, title }]` 候选列表 |
| **三条系统底线** | ① `vault.*` 永久禁入总线；② `privacy: true` 卡片锁定时统一返回 `locked`；③ `hop >= 4` 强制拦截返回 `loop_detected` |
| **授权策略** | 声明了 `busContract` 的卡片默认对 AI 与已启用的外部网关可见可调用，无需逐卡手动授权 |

原生 React 卡片接入 `frontend` 处理函数时，直接复用 `src/shared/cardBus.ts` 提供的 `useCardBusHandler`（自动完成实例注册、标题更新、隐藏/卸载注销与 `bus_reply` 回执）。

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
- 卡片尺寸变化通过 `onResize` 推送，插件应做成响应式而不是固定像素；
- 宿主已开放的通用免权限浮层能力（`CARD_SCOPED_METHODS`）：
  - `ui.contextMenu`：将 iframe 局部坐标换算为宿主视口坐标，在顶层弹出主题化右键菜单，返回 `{ actionId }`（取消返回 `null`）；
  - `ui.previewImage`：通过宿主 `ModalPortal`（含 `data-hit-region="modal"`）弹出全屏图片灯箱，支持 `open` / `update` / `close`，灯箱操作通过 `td-host-event`（`previewImage.action` / `previewImage.closed`）回传；
- 最小权限链接打开能力：`url.open`（仅允许 `http://` / `https://` URL）；
- 宿主实时事件通道 `{ type: "td-host-event", event, payload }`：向沙箱推送 `drawer.shown`、`window.focus`，以及对声明 `clipboard.read` 权限的插件推送 `clipboard.updated`。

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

## 6.2 沙箱插件接入消息总线（`bus.subscribe` / `bus.publish`）

`manifest.json` 权限白名单已开放两个可选总线权限（遵循最小权限原则）：

| 权限 | 可调用的 Bridge RPC | 说明 |
| :--- | :--- | :--- |
| `bus.subscribe` | `bus.query`、`bus.subscribe` | 通过 `bus.query({ topicPrefix?, afterSeq?, limit? })` 回放 `ingress_events` 历史（`limit ≤ 50`）；调用 `bus.subscribe({ topicPrefixes: ["ci.*", "agent.*"] })` 后，宿主仅把匹配前缀的 `bus:event` 通过 `postMessage({ type: "td-bus-event", event })` 推入沙箱 iframe |
| `bus.publish` | `bus.publish` | 向总线投递 `emit` 事件 `{ topic, payload, idempotencyKey?, openTarget? }`；宿主会**强制覆写** `source.kind = "plugin"` 与 `source.id = manifest.id`，防止插件伪造身份，并拒绝 `vault.*` 主题 |

要点：
- 沙箱插件无需了解外部 HTTP 端口或 Bearer Token，也无法读取网关令牌或 `vault.*`；
- 宿主默认不转发无关主题给未匹配 `topicPrefixes` 的插件，建议插件初始化后尽早调用 `bus.subscribe` 声明兴趣前缀。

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

1. **方式一（推荐，双仓独立调试）**：在独立插件仓库（如 `D:\navy_code\deck-pane-plugins\plugins`）直接开发；宿主 `npm run tauri dev` 会优先读取环境变量 `DECK_PANE_DEV_PLUGINS_DIR`（支持 `;` / `,` 分隔多目录，设 `none` 可关闭），未设置时在 debug 构建下会自动探测同级 `../deck-pane-plugins/plugins` 目录，以最高优先级只读挂载（标记为 `source: "dev"`，在插件管理页显示「本地调试」且禁止误卸载）；
2. **方式二（手动放置）**：将插件目录放到 `<exeDir>/plugins/<id>/`（程序目录下的 `plugins`，与市场安装同一个位置），`manifest.json` 的 `id` 与目录名一致；
3. 启动 `npm run tauri dev`，宿主会扫描并加载；修改 `entry` 内容后重新打开卡片或点「热重载插件」即可看到变化（清单/主题结构改动点热重载或重启宿主生效）；
4. 宿主会把校验错误写入控制台与设置窗的插件列表，先修清单再排查渲染；
5. 新增卡片在桌面态与抽屉态都要自测一遍。

## 10. 发布前检查清单

- [ ] `manifest.json` 通过宿主校验，`id` / `typeId` 无冲突
- [ ] 没有写入任何凭据、Token、内网域名或真实用户数据
- [ ] 声明了最小必要的 `permissions`
- [ ] 如需对接消息总线 / AI 卡片控制，已按 §4.7 声明合法的 `busContract`（未触碰 `vault.*`、`inputSchema` 与 `example` 匹配），且未擅自伪造调用来源
- [ ] 唯一卡片已声明 `unique: true`（如适用）
- [ ] 隐藏态不轮询、不采集
- [ ] 未使用 `backdrop-blur-xl/2xl` 与写死颜色
- [ ] 桌面态 / 抽屉态、深色 / 浅色主题都已自测
- [ ] 提供了图标与一句话描述

### 10.1 上架到插件市场

1. 把包放进 `deck-pane-plugins` 仓库的 `plugins/<目录>`，`package.json` 的 `version` 与 manifest 保持一致；
2. 在 `entries/` 新增一个条目（文件名是包名把 `/` 换成 `__`，例如 `@deckpane__plugin-commands.json`），填 `tags`（1~5 个，词表内优先）与 `keywords`；
3. 本地跑 `npm run check` 与 `npm run check -- --network` 确认包已发布、清单可读；
4. 提 PR：CI 自动校验，维护者人工看三个方面——源码可读、权限最小、描述真实；
5. 合入后每日 Action 自动把新版本写进索引，客户端最迟 24 小时看到；
6. 后续发版不需要再提 PR：`npm run publish:changed` 会按 `updatePolicy` 自动收录补丁版本。

## 11. 内置扩展卡（参考实现）

| 卡片 | `kind` | 唯一 | 实现位置 |
| :--- | :--- | :--- | :--- |
| 邮箱聚合 | `mail` | 是 | `src/components/MailCard.tsx`，模板声明在 `src/shared/cardTemplates.ts` 的 `EXTENSION_CARD_TEMPLATES` |
| 密钥保险箱 | `vault` | 是 | `src/components/VaultCard.tsx`，声明在 `CORE_CARD_TEMPLATES` |

内置扩展卡与第三方插件遵循同一套「唯一性 / 配置 / 双态 / 低内存」规则，差别只在实现形态（原生 React 组件 vs 沙箱 iframe）。
