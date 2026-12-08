# 分辨率与页内滚动实施计划

**目标：** 在不丢失既有布局的前提下，为各视口保存桌面布局，支持智能补空与同页纵向滚动。

**架构：** 共用宿主布局模型和卡片数据；将页内几何与视口档案分离，保持桌面/抽屉同步；Windows 显示变化通过安全调度通知前端。实现以设计文档第 9 节为准。

**约束：** 不自动增页；旧数据先备份且迁移可恢复；保留用户手动尺寸；插件及主题遵守现有契约；不擅自提交。

## 1. 布局模型与迁移
- [ ] 核实 `src/shared/types.ts`、`src/shared/layoutHistory.ts`、`src/shared/cardTemplates.ts` 和 Rust 持久化对扩展字段的处理，确定单一权威数据源与版本。
- [ ] 为旧页坐标转换、历史数据备份和重复迁移编写失败测试；实现并验证恢复与幂等。
- [ ] 为不同视口布局的保存、切换、快速切屏和异步写入竞争添加测试并实现。

## 2. 智能补空与画布扩展
- [ ] 为 `src/shared/layoutEngine.ts` 编写空洞、尺寸下限、折叠占位、无法容纳、纵向扩展等行为测试；实现通用算法。
- [ ] 对 `src/shared/useCardWorkspace.ts` 的普通创建、快捷创建、批量添加和恢复入口接入结果；保留插件唯一性与桌面/抽屉共享语义。

## 3. 页内滚动与交互
- [ ] 在 `src/windows/DesktopApp.tsx`、`src/components/CardShell.tsx` 中接入页内坐标、滚动、拖动时自动滚动和命中区裁剪；保留整理卡固定及桌面穿透。
- [ ] 在 `src/index.css` 使用主题令牌；为滚轮归属、键盘、滚动位置、插件 iframe、窗口同步添加组件测试并实机验证。

## 4. 显示变化
- [ ] 对 `src-tauri/src/win32/desktop_layer.rs`、`src-tauri/src/lib.rs`、`src-tauri/src/commands.rs` 和 `src/shared/ipc.ts`，先测试显示度量与去重，再安全地重定位各窗口并向前端发送更新。
- [ ] 检查显示器变化、DPI 与工作区的事件投递及回退，不在窗口过程内同步重入 WebView。

## 5. 验证
- [ ] 运行 `npx tsc --noEmit`、`npx vitest run`、`npm run build`、`cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`、`cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`、`cargo test --manifest-path src-tauri/Cargo.toml`、`npm run tauri build` 和 `git diff --check`。
- [ ] 使用 playwright-local-testing 验证本地页面，用 Windows 实机核验分辨率/DPI/鼠标穿透；记录执行结果和无法验证的限制。
