<div align="center">

# Deck Pane

**Windows 桌面双态效率工作台：桌面壁纸层铺开 Bento 卡片，工作时从屏幕边缘滑出抽屉，两态共享同一份数据。**

[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D4?logo=windows&logoColor=white)](https://github.com/lylyuanliang/deck-pane)
[![Tauri](https://img.shields.io/badge/Tauri-2.2-24C8DB?logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-2021-000000?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

`windows` · `tauri` · `rust` · `desktop-app` · `bento` · `productivity` · `edge-drawer` · `organizer`

</div>

---

## 核心特性

### 双态协同引擎
- **桌面散开态（Desktop）**：多卡片在桌面壁纸层独立定位与自由缩放（16px 微网格吸附），空白区域 100% 鼠标穿透；拦截 `Win+D` 最小化消息不闪退；重叠卡片点击任意位置即时置顶。
- **边缘抽屉态（Drawer）**：鼠标划入屏幕边缘中段 4px 感应条自动滑出（支持全屏静默防误触与多屏跨屏边避让），采用原生 DWM 亚克力材质，取完即走、隐藏即挂起释放内存。
- **全局控制球**：56px 桌面可拖拽悬浮控制球，悬停展开扇形菜单（新建卡片 / 切换主题 / 重排紧凑布局 / 纯净桌面一键隐藏 / 设置与插件中心）。

### 外观定制与布局恢复
- **三套内置主题 & 绝对透明度**：提供「清爽浅色磨砂」「自适应通透玻璃」「温和深灰云母」，支持 `30% 通透 ~ 100% 实心` 卡片透明度实时调节，切主题自动同步默认浓度。
- **桌面布局历史记录**：手动拖拽、调整尺寸与「重排紧凑布局」前自动保留快照（连续微调合并防刷屏，最多保留 20 条并支持收藏），在「设置 → 主题与外观」左侧选列表、右侧比例微缩图预览；恢复时**仅还原几何位置与显隐状态，绝不回滚卡片内部业务数据**。

### 数据隐私与本地安全
- **密钥保险箱 & 会话锁**：敏感密码、邮箱授权码与 OAuth2 Token 经 Windows DPAPI 包装 + AES-256-GCM 加密写入 `vault/secrets.enc`，前端全程零明文暴露；支持 Windows Hello / 主密码解锁与失焦/超时自动锁定。
- **隔离防护**：剪贴板密码复制 30 秒自动清空；邮箱 HTML 正文先做安全清洗后再通过 `sandbox=""` 无脚本 `iframe` 渲染。
- **零侵入便携存储**：运行时数据默认置于 `%APPDATA%/deck-pane` 或同级便携 `data/` 目录，支持自定义数据根目录、滚动原子快照写入与配置 JSON 导入导出。

---

## 内置卡片与扩展插件

核心卡片直接内置宿主，其余扩展能力全部以 `<id>/manifest.json` 声明式接入：其中 **4 个核心插件随应用分发**（源码在 `bundled-plugins/`，安装后落在 `<安装目录>\bundled\`），剪贴板、快捷命令台、系统监控番茄钟这 3 个从插件市场安装：

| 分组 | 卡片 / 插件 | 实例约束 | 说明 |
| :--- | :--- | :--- | :--- |
| 核心卡片 | 通用容器 (`container`) | 多实例 | 支持拖放应用/脚本/网页/文件夹及关联保险箱凭据入口 |
| 核心卡片 | 文件夹镜像 (`folder_mirror`) | 多实例 | 实时映射本地目录，支持在目录或终端中打开 |
| 核心卡片 | Markdown 随笔 (`notes`) | 多实例 | 独立 Markdown 文件持久化 + SQLite FTS5 全文检索 |
| 核心卡片 | 密钥保险箱 (`vault`) | 唯一 | DPAPI + AES-256-GCM 加密凭据管理（联动邮箱账号安全存储） |
| 官方插件 | 邮箱聚合 (`builtin.mail`) | 唯一 | 对接 QQ / 163 / 企业邮箱 / Gmail：多账号未读聚合、原文阅读、SMTP 发件（PLAIN / NTLM）、富文本写信与附件、本地草稿、LDAP 通讯录拼音补全 |
| 官方插件 | 桌面快捷整理 (`builtin.desktop-organizer`) | 唯一 | 扫描桌面应用/网页/目录/文件，联动隐藏系统桌面图标与分类过滤 |
| 官方插件 | 剪贴板历史 (`builtin.clipboard`) | 唯一 | 文本与图片历史管理、关键字搜索、星标置顶与自动配额清理 |
| 官方插件 | Todo 待办清单 (`builtin.todo`) | 唯一 | 优先级筛选与双态实时同步 |
| 官方插件 | 快捷命令台 (`builtin.commands`) | 唯一 | 一键执行预设命令并截断展示最近输出 |
| 官方插件 | 系统监控 & 番茄时钟 (`builtin.monitor-pomodoro`) | 单卡 / 多实例 | 轻量 CPU / 内存占用监控与专注计时 |
| 官方主题 | 主题资产包 (`builtin.themes`) | 主题扩展 | 提供 3 套官方磨砂 / 玻璃 / 云母设计令牌主题 |

> 「唯一」卡片在画廊创建过一次后置灰并标记「已添加」，同时有后端/工作区双重防重复守卫（已隐藏卡片同样计入）。

### 插件怎么装

| 方式 | 操作 | 落点 |
| :--- | :--- | :--- |
| 插件市场（推荐） | 设置 → 插件管理 → 发现 → 安装 | `<安装目录>\plugins\<插件id>\` |
| npm | `npm install @deckpane/xxx` 后把包目录拷过去 | 同上 |
| 手动 | 下载 Release 的 `.tgz`，解压后整个目录拷过去，再点「热重载插件」 | 同上 |

三种方式装出来的是同一份插件，**只维护 `<安装目录>\plugins\` 一个位置**；随应用分发的内置插件在 `<安装目录>\bundled\`，升级时只覆盖后者，用户插件不受影响。1.0.0 及以前装在 `%APPDATA%\deck-pane\plugins\` 的插件，升级后首次启动会自动迁移过来（程序目录不可写时保留原处）。

---

## 技术栈

| 层次 | 技术选型 |
| :--- | :--- |
| **桌面框架** | Tauri 2.2 · Rust 2021 · `windows-rs` 0.58 · WebView2 |
| **前端界面** | React 19 · TypeScript 5.7 · Tailwind CSS v4 · Vite 6 |
| **持久化与安全** | 原子写盘 JSON（`cards.json` / `settings.json` / `layout_history.json`）、`notes/*.md` + SQLite FTS5、`data.db`（剪贴板与邮件缓存）、`vault/secrets.enc`（DPAPI + AES-256-GCM + Argon2） |
| **质量保障** | `cargo test` · `cargo clippy` · `cargo fmt` · `tsc --noEmit` · Vitest & React Testing Library |

---

## 快速开始

### 环境要求
- Windows 10 / 11（依赖 Win32 桌面层 API、DPAPI、Windows Hello 与 WebView2 运行时）
- Node.js ≥ 20 与 npm
- Rust `stable` 工具链（`msvc` ABI，含 Visual Studio C++ Build Tools）

### 获取源码与运行

```powershell
git clone https://github.com/lylyuanliang/deck-pane.git
cd deck-pane

npm install            # 安装前端依赖
npm run tauri dev      # 启动开发模式（热重载 + 桌面态）
npm run dev:build      # 开发调试打包（自动产出 vX.Y.Z.<时间戳> 4段产物到 dist-dev/）
npm run tauri build    # 构建 Release 可执行文件与 NSIS 安装包
```

### 版本规范与自动发版

- **正式 Release Tag 规范**：`vX.Y.Z`（3 段语义化版本，如 `v0.1.1`），每次正式发版**至少递增其中一位**；仅用于触发 GitHub Release（带 `-beta` / `-rc.1` 等后缀时自动标为 Pre-release）。
- **开发调试构建规范**：`vX.Y.Z.<时间戳>`（4 段格式，如 `v0.1.0.202612031520`），只迭代第 4 位时间戳；运行 `npm run dev:build` 自动输出至 `dist-dev/<tag>/` 且不改动仓库内清单版本号。
- **CI 自动构建与发布**（[.github/workflows/release.yml](.github/workflows/release.yml)）：
  - 推送 `v*` Tag 或手动触发 `workflow_dispatch` 后，先在 `windows-latest` 执行全部类型检查、单测、Rust fmt/clippy 与 `cargo test`，再产出并校验免管理员用户态 NSIS 安装包与绿色 `.zip` 便携包；最后生成更新日志、`SHA256SUMS.txt` 并发布 Release，同时回写产物校验哈希至 [version.json](version.json)（`[skip ci]`）。

```powershell
# 标准发版命令（不会由脚手架自动提交或推送）
npm run version:bump patch
git add -- version.json package.json src-tauri/Cargo.toml src-tauri/tauri.conf.json src-tauri/src/mail/presets.rs
git commit -m "chore(release): 升级版本至 v0.1.1"
git tag v0.1.1
git push origin main --tags
```

默认构建产物位置（名称随当前工作区 `productName` / Cargo 包名生成）：

- 绿色可执行文件：`src-tauri/target/release/deck-pane.exe`
- NSIS 安装包：`src-tauri/target/release/bundle/nsis/Deck Pane_0.1.0_x64-setup.exe`

---

## 开发与验证

提交或打包前请确保以下五项检查全部通过（详细规范见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)）：

```powershell
npx tsc --noEmit                                                       # TypeScript 类型检查
npx vitest run                                                         # 前端单元测试与组件测试
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check              # Rust 格式检查
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml                        # Rust 单元测试
```

---

## 目录结构

```text
deck-pane/
├── index.html / drawer.html / settings.html   # 桌面、边缘抽屉、设置中心三窗体入口
├── bundled-plugins/                           # 随应用分发的 4 个内置插件源（构建时映射成安装目录的 bundled/）
├── src/
│   ├── windows/       # DesktopApp / DrawerApp / SettingsApp
│   ├── components/    # CardShell、LayoutHistoryPanel、FloatingOrb 及各类卡片
│   ├── shared/        # types / ipc / layoutEngine / layoutHistory / themeEngine / cardLayer / pluginBridge
│   └── __tests__/     # Vitest 回归测试套件
├── src-tauri/src/
│   ├── commands.rs    # AppState、异步窗口调度与全部 Tauri IPC 命令
│   ├── storage/       # 原子 JSON / 随笔 / 保险箱 / 剪贴板 / 邮件缓存 / 隐私会话
│   ├── mail/          # IMAP（含兼容 TLS 适配）、服务商预设、Gmail OAuth2 PKCE
│   ├── plugins/       # 清单校验与本地插件加载
│   └── win32/         # 桌面挂载、鼠标穿透、边缘热区、亚克力、快捷键与 Windows Hello
├── docs/              # ARCHITECTURE.md、EXTENSION-GUIDE.md、设计规格书与交接记录
└── LICENSE            # MIT 开源协议
```

---

## 扩展开发

Deck Pane 采用声明式插件规范接入新卡片与新主题，详细协议、权限模型、`configSchema` 自动表单生成与调试清单请阅读 **[扩展开发指南](docs/EXTENSION-GUIDE.md)** 与 **[整体架构说明](docs/ARCHITECTURE.md)**：

- `contributes.cardTypes[]` 声明 `typeId`、`title`、`entry`、`defaultSize`、`configSchema` 与 `unique`；
- `contributes.themes[]` 仅声明 `--td-*` 设计令牌；
- 第三方插件运行于受控沙箱 `iframe`，须使用 `--td-*` 表面令牌并禁止高开销 `backdrop-blur-xl/2xl` 与隐藏态后台轮询。

---

## 已知限制与后续规划

- **仅支持 Windows**：核心交互深度依赖 Win32 桌面层（`WorkerW`/`Progman`）、DWM 亚克力、DPAPI 与 Windows Hello。
- **邮箱卡片**：收发已通（IMAP 收件 + SMTP 发件、富文本、≤10MB 附件、本地草稿、LDAP 通讯录），暂未覆盖撤回/定时发送、离线队列与多文件夹浏览；企业邮箱的 SMTP 登录名形态需按现场用「测试发件通道」自检。

---

## 参与贡献

欢迎通过 Issue 反馈问题或提交 Pull Request：

1. Fork 本仓库并创建功能分支（`git checkout -b feat/your-feature`）
2. 确保遵循 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 与 [docs/EXTENSION-GUIDE.md](docs/EXTENSION-GUIDE.md) 的架构及样式守卫约束
3. 跑通前后端全部 5 项测试与 lint 检查后提交中文 Conventional Commit 信息并发起 PR

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源，你可以自由使用、修改与分发，但请保留原作者版权与协议声明。
