# Tool-Dock

Windows 桌面双态效率工作台：桌面壁纸层铺开 Bento 卡片，工作时从屏幕边缘滑出抽屉，两态共享同一份卡片数据。

- **桌面态**：卡片一张张独立摆放，空白壁纸 100% 鼠标穿透；`Win+D` 不闪退。
- **工作态**：鼠标划入屏幕边缘 4px 感应条，原生 DWM 亚克力抽屉滑出，取完即走。
- **卡片体系**：容器 / 文件夹镜像 / Markdown 随笔 / 密钥保险箱 为核心卡片；扩展能力一律以插件形式交付（邮箱聚合、剪贴板、待办等 7 个官方插件）。

## 技术栈

| 层 | 选型 |
| :--- | :--- |
| 桌面壳 | Tauri 2（Rust 2021 + `windows-rs` 0.58 + WebView2） |
| 前端 | React 19 + TypeScript 5.7 + Tailwind CSS v4 + Vite 6 |
| 存储 | 原子快照 JSON（`settings.json` / `cards.json`）、`notes/*.md` + SQLite FTS5、`data.db`（剪贴板 / 邮件缓存）、`vault/secrets.enc`（DPAPI + AES-256-GCM） |
| 测试 | `cargo test` + Vitest & React Testing Library |

## 快速开始

先决条件：Node.js ≥ 20、pnpm/npm、Rust stable（MSVC 工具链）、WebView2 运行时（Win11 自带）。

```powershell
npm install            # 安装前端依赖
npm run tauri dev      # 开发模式（热重载 + 桌面态窗口）
npm run tauri build    # 产出 exe 与 NSIS 安装包
```

产物路径：

- `src-tauri/target/release/tool-dock.exe`
- `src-tauri/target/release/bundle/nsis/Tool-Dock_*_x64-setup.exe`

## 常用命令

```powershell
npx vitest run                                                # 前端测试
cargo test --manifest-path src-tauri/Cargo.toml               # Rust 测试
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
npx tsc --noEmit                                              # 类型检查
```

提交前六项必须全绿，详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) §6。

## 目录结构

```text
tool-dock/
├── index.html / drawer.html / settings.html   # 三窗体入口
├── plugins/                                   # 官方内置主题与卡片插件
├── src/
│   ├── windows/       # DesktopApp / DrawerApp / SettingsApp
│   ├── components/    # CardShell 与各类卡片
│   ├── shared/        # types / ipc / 布局 / 主题 / 插件桥 / 卡片模板注册表
│   └── __tests__/     # Vitest 套件
├── src-tauri/src/
│   ├── commands.rs    # AppState 与全部 IPC 命令
│   ├── storage/       # 原子 JSON / 随笔 / 保险箱 / 剪贴板 / 邮件库 / 隐私会话
│   ├── mail/          # IMAP 客户端、服务商预设、Gmail OAuth2
│   ├── plugins/       # 清单校验与本地插件加载
│   └── win32/         # 双态与系统集成
└── docs/              # 架构指南、规格书、扩展指南
```

## 卡片清单

| 分组 | 卡片 | 实例数 |
| :--- | :--- | :--- |
| 核心 | 通用容器 | 多实例 |
| 核心 | 文件夹镜像 | 多实例 |
| 核心 | Markdown 随笔 | 多实例 |
| 核心 | 密钥保险箱 | 唯一 |
| 扩展（插件 `builtin.mail`） | 邮箱聚合 | 唯一 |
| 扩展（插件） | 剪贴板历史 / 快捷命令台 / 桌面整理收纳 / 系统监控 / 待办清单 | 唯一 |
| 扩展（插件） | 番茄专注时钟 | 多实例 |

「唯一」表示同类只允许存在一张卡：已添加后画廊置灰并显示「已添加」，创建入口另有守卫兜底（隐藏卡片同样计入）。

## 数据与安全

- 运行时数据默认在 `%APPDATA%`（或便携目录 `data/`），支持自定义目录；两处均不入库。
- 所有密码 / 授权码 / Token 只进 `vault/secrets.enc`（DPAPI 包装 + AES-256-GCM，可选主密码），`Debug` 一律脱敏，绝不返回前端明文。
- 剪贴板复制 30 秒后自动清空。
- 邮件正文以 `sandbox=""` 无脚本 iframe 渲染，且先经 HTML 清洗。

## 扩展开发

Tool-Dock 的卡片与主题都通过 `plugins/<id>/manifest.json` 声明式扩展，官方卡片同样如此（邮箱聚合就是 `plugins/builtin.mail`），新增卡片一律走插件接入。关键契约：

- `contributes.cardTypes[]` 声明卡片类型：`typeId`、`title`、`entry`、`defaultSize`、`configSchema`（自动生成配置表单）、`unique`（唯一卡片）。
- `contributes.themes[]` 声明主题：只提供 `--td-*` 设计令牌，不允许覆盖组件样式。
- 卡片运行在受控沙箱 iframe 中，通过 Host SDK Bridge 与宿主通信；权限需在 `permissions` 显式声明。
- 样式必须使用 `--td-*` 令牌；**禁止** `backdrop-blur-xl/2xl`、常驻轮询、隐藏态继续采集。

完整规范（清单字段、Bridge API、双态上下文、配置表单、调试与发布清单）见 **[docs/EXTENSION-GUIDE.md](docs/EXTENSION-GUIDE.md)**。

## 文档

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：整体架构、双态引擎、卡片开发红线与验证门禁
- [docs/EXTENSION-GUIDE.md](docs/EXTENSION-GUIDE.md)：扩展开发规范
- `docs/superpowers/specs/` 与 `plans/`：各期设计规格与实施计划

## 已知限制

- 仅支持 Windows（依赖 Win32 桌面层、DPAPI 与 WebView2）。
- 邮件卡片第 1 期只同步收件箱最近 N 封，不含附件与多文件夹；邮件头/正文目前明文存于 `data.db`（落库加密列入后续版本）。
- 全局透明度与私密卡片自动锁已出设计，尚未实施。

## 命名提醒

GitHub 上存在同名项目 `ErikPrograa/ToolDock`，对外发布时建议使用差异化名称（如 `ToolDock-Deck` / `EdgeDock`）并检查商标与许可证。
