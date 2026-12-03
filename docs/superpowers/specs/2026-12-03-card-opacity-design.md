# 卡片全局透明度设计（第 1 期）

- 日期：2026-12-03
- 状态：待用户 review
- 关联：`docs/ARCHITECTURE.md` §5.4（低内存）、§5.6（主题系统）；决策依据见本文件「已定稿决策」

## 1. 目标

1. 设置窗新增「卡片透明度」滑块，**桌面态与抽屉态**同时生效，改完立即重绘（不重渲染 React 树）。
2. 覆盖**所有现有卡片与未来新增卡片**：只要卡片遵循令牌/工具类约定，就自动获得透明度能力。
3. **改造完成后组件内不留硬编码表面色**：不再出现 `bg-white/xx`、`bg-black/xx`、`border-white/xx`、`bg-[var(--td-card-bg)]`、`bg-[var(--td-item-bg)]` 这类写法，全部收敛为语义工具类，并由守卫测试阻断回潮。

### 已定稿决策

- 方案取「令牌乘法」（下表方案 A），且必须做到零硬编码表面（用户 2026-12-03 拍板）。
- 弹窗、设置窗、邮件正文 iframe **不跟随**全局透明度（可读性优先）。

## 2. 现状盘点（改造前）

| 层 | 现状 | 结论 |
| :--- | :--- | :--- |
| 主题令牌 | `--td-card-bg` / `--td-item-bg` / `--td-card-border` 为 rgba，`themeEngine.applyThemeTokens` 写入 `documentElement` | 已具备 alpha，可直接乘系数 |
| 卡片外壳 | `bg-[var(--td-card-bg)]` 9 处 | 迁到 `.td-surface` |
| 卡内元素 | `bg-[var(--td-item-bg)]` 38 处；另有 `bg-white/xx` 27 处、`bg-black/xx` 56 处、`border-white/xx` 17 处 | 必须全量迁移，否则降透明度后局部仍不透明 |
| 主题插件 | 只提供 tokens，统一入口注入 | 注入层做归一化，插件零改动 |
| 设置窗 | 独立白色页面（`bg-white` + slate 文本），并非令牌驱动 | 不参与全局透明度 |

## 3. 设计

### 3.1 令牌拆分：颜色与透明度分离

每个表面令牌拆成「RGB 三元组 + 基础 alpha」两个变量，由 CSS 合成最终颜色：

```css
/* index.css */
:root {
  --td-alpha: 1;               /* 全局系数，设置窗写入，0.35 ~ 1 */
  --td-item-ratio: 0.86;       /* 卡内元素相对外壳的系数，保持层次 */
}

/* 语义工具类（唯一允许的表面写法） */
.td-surface {
  background-color: rgb(var(--td-card-rgb) / calc(var(--td-card-base-alpha) * var(--td-alpha)));
}
.td-surface-item {
  background-color: rgb(var(--td-item-rgb) / calc(var(--td-item-base-alpha) * var(--td-alpha) * var(--td-item-ratio)));
}
.td-surface-hover {
  background-color: rgb(var(--td-hover-rgb) / calc(var(--td-hover-base-alpha) * var(--td-alpha)));
}
.td-border-soft {
  border-color: rgb(var(--td-border-rgb) / calc(var(--td-border-base-alpha) * var(--td-alpha)));
}
.td-input-surface {
  background-color: rgb(var(--td-input-rgb) / calc(var(--td-input-base-alpha) * var(--td-alpha)));
}
.td-modal-surface {
  background-color: rgb(var(--td-card-rgb) / var(--td-modal-alpha)); /* 固定 0.92，不乘系数 */
}
```

三套内置主题（light-frosted / soft-mica / adaptive-clear）的 token 改为：

```json
{
  "--td-card-rgb": "255 255 255",
  "--td-card-base-alpha": "0.66",
  "--td-item-rgb": "255 255 255",
  "--td-item-base-alpha": "0.56",
  "--td-hover-rgb": "15 23 42",
  "--td-hover-base-alpha": "0.10",
  "--td-border-rgb": "255 255 255",
  "--td-border-base-alpha": "0.78",
  "--td-input-rgb": "255 255 255",
  "--td-input-base-alpha": "0.75",
  "--td-modal-alpha": "0.92",
  "--td-card-radius": "14px",
  "--td-text-primary": "#1f2937",
  "--td-text-muted": "#64748b",
  "--td-accent": "#2563eb"
}
```

### 3.2 颜色解析与兼容（关键风险点）

`themeEngine` 新增纯函数 `splitColorToken(value: string): { rgb: string; alpha: string }`：

- 支持 `rgba(r,g,b,a)`、`rgb(r g b / a)`、`#rgb`、`#rrggbb`、`#rrggbbaa`；
- 解析失败时回退 `rgb: "255 255 255"`、`alpha: "1"`，并把主题名带进一条仅开发态输出的告警（不打印颜色值以外的敏感信息）；
- 主题插件若仍只提供旧写法 `--td-card-bg: rgba(...)`，`applyThemeTokens` 自动拆分并补齐 `-rgb` / `-base-alpha`，**插件无需改动**；
- 结果有单测覆盖（含 GB 中文注释、五类输入、异常输入）。

`applyThemeTokens(tokens, options?: { alpha?: number })` 的第二参数只写 `--td-alpha`，不重算其它变量：

```ts
export function applyThemeTokens(tokens: Record<string, string>, options?: { alpha?: number }) {
  const rootStyle = document.documentElement.style;
  const normalized = normalizeSurfaceTokens(tokens);   // 旧 token → rgb + base-alpha
  for (const [key, value] of Object.entries(normalized)) rootStyle.setProperty(key, value);
  if (typeof options?.alpha === "number") {
    rootStyle.setProperty("--td-alpha", String(clampOpacity(options.alpha)));
  }
}
```

### 3.3 设置与持久化

- `DockSettings` 新增 `cardOpacity: number`（0.35 ~ 1，默认 `1`），写进 `settings.json`；
- 归一化：`normalizeCardOpacity(value)` 非数字/越界一律夹到区间，缺字段按 1；
- 设置窗「主题与外观」分区新增滑块（35%–100%，步进 5%）+ 实时预览条（一个用 `.td-surface` 绘制的示意卡）；
- 设置保存后经现有 `updateAndSaveSettings` 广播，桌面态与抽屉态各自监听设置变更并重新 `applyThemeTokens`；
- 设置窗自身的界面不受影响（独立主题）。

### 3.4 排除范围

| 区域 | 处理 |
| :--- | :--- |
| 卡片弹窗（邮件详情、账户管理、画廊、图钉菜单等） | 用 `.td-modal-surface`（固定 0.92），不乘全局系数 |
| 设置窗 | 保持独立浅色设计，不接令牌 |
| 邮件正文 iframe | 由 `buildMailFrameDocument` 自带样式，不参与 |
| 悬浮球 / 边缘触发条 | 保持现状（不在本次范围，避免与 Win32 命中测试耦合） |

### 3.5 对比度兜底

`--td-alpha < 0.55` 时给卡片正文根节点追加 `.td-alpha-contrast`：

```css
.td-alpha-contrast { text-shadow: 0 1px 2px rgb(0 0 0 / 0.35); }
```

阈值作为常量 `ALPHA_CONTRAST_THRESHOLD = 0.55` 导出并单测；**不使用 `backdrop-blur`**（GPU 红线）。

## 4. 迁移清单

按文件分组替换（示例映射，实施时逐文件确认）：

| 现有写法 | 替换为 |
| :--- | :--- |
| `bg-[var(--td-card-bg)]` | `td-surface` |
| `bg-[var(--td-item-bg)]` | `td-surface-item` |
| `hover:bg-black/10`、`hover:bg-black/5` | `hover:td-surface-hover` |
| `bg-black/10`（菜单/次要按钮底） | `td-surface-hover` |
| `bg-white/75`（输入框） | `td-input-surface` |
| `border-white/25`、`border-white/40` | `td-border-soft` |
| `border-black/10` | `td-border-soft`（边框令牌统一） |

涉及文件：`CardShell`、`ContainerCard`、`FolderMirrorCard`、`NotesCard`、`VaultCard`、`MailCard`、`BuiltinPluginCards`、`AddEntryPopover`、`CardGalleryModal`、`EdgeDrawerBar`、`EntryRow`、`DesktopApp`、`DrawerApp`。

## 5. 守卫测试（防止回潮）

新增 `src/__tests__/styleGuard.test.ts`：

- 扫描 `src/components/**/*.tsx`、`src/windows/**/*.tsx` 源码文本；
- 断言不出现：`bg-white/\d+`、`bg-black/\d+`、`border-white/\d+`、`bg-\[var\(--td-card-bg\)\]`、`bg-\[var\(--td-item-bg\)\]`；
- 白名单仅允许 `src/index.css` 与 `.td-*` 工具类定义；
- 失败信息指出文件与行号，便于搬运。

## 6. 测试计划

| 层 | 用例 |
| :--- | :--- |
| `themeEngine` | `splitColorToken` 五类输入 + 异常回退；`normalizeSurfaceTokens` 旧 token 兼容；`clampOpacity` 边界 |
| `styleGuard` | 当前代码全绿；注入一段违规代码时用例应失败（用内联字符串断言，不真的改文件） |
| 设置 | `cardOpacity` 缺字段默认 1、越界归一、保存后广播 |
| 组件 | `CardShell` 根节点带 `td-surface`；透明度 < 0.55 时正文根节点带 `td-alpha-contrast` |
| 手工 | 3 套主题 × alpha 0.35 / 0.7 / 1 × 桌面态 / 抽屉态 六宫格自测 |

## 7. 门禁

```powershell
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
npx tsc --noEmit
npx vitest run
npm run tauri build
```

## 8. 分期

- **第 1 期（本 spec）**：令牌乘法 + 全量迁移 + 滑块 + 守卫 + 对比度兜底。
- **第 2 期（另立 spec）**：单卡覆盖（`card.opacity`）、每主题默认值、悬浮球与触发条的透明度。
