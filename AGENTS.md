# Deck Pane（tool-dock）项目开发规范

本文件为仓库级工程规范，所有参与开发的人工贡献者与 AI Agent 均须遵循（与全局基线冲突时以全局基线为准）。

## 1. 模块化与单文件体积规范

- **新增文件规范**：新建业务源码文件（`.rs` / `.ts` / `.tsx`）建议控制在 **600 行以内**，严禁初始设计即超过 **1,000 行**（纯类型声明、静态映射表、测试文件可适当放宽）。
- **已超标存量文件处理规范**（单文件 ≥ 1,000 行）：
  - **禁止继续膨胀**：不得向已超标文件继续堆叠新的独立业务功能、页面/页签或大段子流程。
  - **新增功能外置**：涉及新增功能时，须抽为独立子模块、子组件或自定义 Hook（如 `foo/<sub_domain>.rs`、`*Panel.tsx` / `*Section.tsx`、`use*.ts`），原文件仅保留极简接线与重导出。
  - **bugfix 与小改动就地最小修复**：仅修复缺陷或做小范围调整时，不强制触发大面积重构；若需大幅改动某一段逻辑，优先顺手将该子域迁出。
  - **零破坏重导出**：Rust 拆分优先采用目录形式 `foo/` + `mod.rs`，在 `mod.rs` 中通过 `pub use` 重导出既有公共符号与 `#[tauri::command]`，确保对外调用路径与前端 IPC 零变更。
- **拆分粒度**：按真实业务边界划分（目标单模块 300～800 行），避免为凑行数而产生过度碎片化的小文件；纯搬移拆分建议与业务功能改动分开提交。

## 2. Rust 安全与 `unsafe` 规范

- 每次编写或审查 `unsafe { ... }` 块、`unsafe fn`、`unsafe impl`、`unsafe extern` 时，必须在紧邻上方补写中文 `// SAFETY:` 注释，明确说明安全前提（例如指针非空与所有权归属、释放次数保证、线程安全依据等）。
- 涉及 Win32 / COM / OLE 资源（PIDL、`CoTaskMem`、句柄、`CoInitializeEx` / `OleInitialize`）时，优先用 RAII Guard 封装释放逻辑，防止异常或提前返回导致泄漏。
- 严禁在源码、日志、测试、示例或文档中写入任何真实凭据、API Key、Token 或私钥；文档与 curl 示例统一使用 `<TOKEN>` 等占位符。

## 3. 前端样式、交互语义与低内存红线

- **低内存**：禁止使用 `backdrop-blur-xl` / `backdrop-blur-2xl` 等大半径背景模糊。
- **主题令牌**：卡片与浮层组件禁止硬编码表面色（如 `bg-white/*`、`bg-black/*`、`bg-[var(--td-card-bg)]`），统一使用 `td-surface`、`td-surface-item`、`td-border-soft`、`td-backdrop` 与 `--td-*` CSS 变量，确保 `src/__tests__/styleGuard.test.ts` 通过。
- **弹窗命中区**：桌面端模态弹窗根节点须声明 `data-hit-region="modal"`。
- **卡片预览态语义**：交互与菜单门禁统一使用 `useCardPreview()` 提供的 `isReadOnlyPreview` / `canInteract` / `canFreePosition`；禁止直接以 `isEmbedded` 判断是否只读。

## 4. 卡片消息总线与插件底线

- `busContract` 为可选声明，纯展示类贴纸/主题/悬浮球插件无需强行接入。
- `vault.*` 永久禁止接入消息总线；声明 `privacy: true` 的卡片在隐私锁锁定期间必须拒绝总线调用并返回 `locked`。
- 所有总线路由须保留 `hop >= 4` 防环校验与外部调用身份强覆写（`source.kind = "external"`）。
- 插件扩展开发细则见 [docs/EXTENSION-GUIDE.md](docs/EXTENSION-GUIDE.md)。

## 5. 验证命令与协作规范

- 改动 Rust 代码后必须通过：
  - `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`
  - `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`
  - `cargo test --manifest-path src-tauri/Cargo.toml`
- 改动前端代码后必须通过：
  - `npx tsc --noEmit`
  - `npx vitest run`
  - `npm run build`
- 通用要求：代码注释默认使用中文；提交前运行 `git diff --check`；提交信息采用中文 Conventional Commit 格式；精准暂存目标文件，严禁盲目 `git add .`。
