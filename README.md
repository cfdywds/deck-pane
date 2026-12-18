<div align="center">

# Deck Pane

**把常用卡片铺在桌面，也能从屏幕边缘一键滑出。**
Windows 双态效率工作台：桌面散开态与边缘抽屉态共享同一份数据。

[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D4?logo=windows&logoColor=white)](https://github.com/lylyuanliang/deck-pane)
[![Tauri](https://img.shields.io/badge/Tauri-2.2-24C8DB?logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-2021-000000?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

`windows` · `tauri` · `rust` · `desktop-app` · `bento` · `productivity` · `edge-drawer` · `organizer`

[功能](#核心功能) · [主题预览](#主题预览) · [双态与抽屉](#桌面与边缘抽屉) · [隐私安全](#隐私与安全) · [快速开始](#快速开始) · [扩展开发](#扩展开发)

</div>

---

## 核心功能

| 能力 | 说明 |
| :--- | :--- |
| **双态工作台** | 桌面散开态多卡片自由定位与缩放，空白处鼠标穿透、`Win+D` 不闪退；鼠标划入屏幕边缘或快捷键呼出边缘抽屉，两态共享同一份数据 |
| **开箱即用的卡片** | 邮箱聚合、密钥保险箱、Markdown 随笔、待办清单、桌面快捷整理、文件夹镜像、快捷命令台、剪贴板历史与系统监控番茄钟 |
| **三套内置主题** | 自适应通透玻璃、极简无框雪镜、机械轮转舞台；支持 30%～100% 卡片透明度与布局历史快照 |
| **统一隐私锁** | 邮箱、保险箱与声明 `privacy: true` 的插件卡片共用一套隐私锁；支持按卡片关闭保护、Windows Hello / 主密码解锁、失焦/超时自动锁定；锁定时不挂载卡片内容或插件 iframe |
| **本地优先与安全** | 密钥保险箱采用 Windows DPAPI + AES-256-GCM + Argon2；数据默认落在本机 `%APPDATA%/deck-pane` 或便携 `data/`，支持原子快照与配置 JSON 导入导出 |
| **声明式插件生态** | 新卡片与新主题通过 `manifest.json` 接入，支持插件市场、沙箱 iframe、统一隐私锁与主题令牌 |

## 快速开始

环境要求：Windows 10 / 11、Node.js ≥ 20、Rust `stable`（MSVC ABI）与 WebView2 运行时。

```powershell
git clone https://github.com/lylyuanliang/deck-pane.git
cd deck-pane

npm install            # 安装前端依赖
npm run tauri dev      # 启动开发模式（热重载 + 桌面态）
npm run dev:build      # 开发调试打包（产物到 dist-dev/）
npm run tauri build    # 构建 Release 可执行文件与 NSIS 安装包
```

需要一键跑完质量检查并生成完整安装包：

```powershell
.\scripts\build_local.ps1 -CleanRelease -StopRunningApp
```

## 主题预览

| 自适应通透玻璃 | 极简无框雪镜 | 机械轮转舞台 |
| :---: | :---: | :---: |
| [![自适应通透玻璃主题实际界面](docs/images/readme/theme-adaptive-clear.jpg)](docs/images/readme/theme-adaptive-clear.jpg) | [![极简无框雪镜主题实际界面](docs/images/readme/theme-minimal-frameless.jpg)](docs/images/readme/theme-minimal-frameless.jpg) | [![机械轮转舞台主题实际界面](docs/images/readme/theme-mechanical-reel.jpg)](docs/images/readme/theme-mechanical-reel.jpg) |
| 通透玻璃卡片，多分区桌面整理与管理工具卡片同屏。 | 极简无框布局，时钟、胶囊卡片与右侧工作区卡片并存。 | 木板、黄铜与金属机械舞台，支持水车/摩天轮/胶片卷/卡栈形态。 |

<sub>以上均为真实界面截图，点击可看完整分辨率。邮箱、账号、文件路径、待办、命令与任务栏等隐私内容已做**不可还原脱敏**；被遮挡区域替换为中性占位内容，不包含可恢复的原始数据。</sub>

## 桌面与边缘抽屉

| 边缘抽屉 | 说明 |
| :---: | :--- |
| <img src="docs/images/readme/drawer.jpg" width="300" alt="边缘抽屉实际界面（隐私已脱敏）" /> | **同一份数据，另一种打开方式**<br><br>鼠标划入屏幕边缘中段感应条，或按 `Shift + 空格`，即可从停靠边滑出抽屉；在「设置 → 边缘与热区」可切换鼠标悬停、快捷键或两者同时启用。<br><br>抽屉内支持卡片搜索、Todo 日历视图、随笔速记与快捷入口；隐藏后挂起释放内存，桌面卡片保持同步。 |

## 隐私与安全

| 能力 | 说明 |
| :--- | :--- |
| **统一隐私锁** | 在「设置 → 隐私与安全 → 隐私锁保护范围」中单独开启或关闭邮箱、保险箱及私密插件卡片。锁定时卡片业务组件与插件 iframe 完全不挂载；关闭当前锁定中的卡片保护前需通过 Windows Hello 或主密码 |
| **自动锁定** | 支持闲置超时自动锁、失焦即锁，以及手动立即锁定；重新开启保护会立即锁定该卡片 |
| **本机加密** | 保险箱凭据与邮箱授权码经 Windows DPAPI + AES-256-GCM 加密保存；剪贴板密码复制后 30 秒自动清空 |
| **隔离渲染** | 邮箱 HTML 正文先安全清洗，再通过 `sandbox=""` 无脚本 iframe 渲染 |
| **边界说明** | 邮箱正文/主题仍明文存储于本地 `data.db`；关闭隐私锁不会加密它们；插件自行保存的数据不会由宿主自动加密 |

## 扩展开发

| 插件管理 · 发现 | 说明 |
| :---: | :--- |
| <img src="docs/images/readme/plugin-market.jpg" width="460" alt="插件管理发现页实际界面" /> | Deck Pane 使用声明式插件规范：`contributes.cardTypes[]` 声明卡片类型与入口，`contributes.themes[]` 只需提供 `--td-*` 设计令牌；第三方卡片运行在受控沙箱 `iframe` 中，声明 `privacy: true` 后自动接入宿主统一隐私锁。<br><br>插件市场支持按主题/卡片/悬浮球/标签筛选、搜索与一键安装/更新；本地也支持 npm 包与手动 `.tgz` 安装。 |

- 完整插件协议与发布检查：[EXTENSION-GUIDE.md](docs/EXTENSION-GUIDE.md)
- 整体架构与开发约束：[ARCHITECTURE.md](docs/ARCHITECTURE.md)

## 更多文档

| 文档 | 内容 |
| :--- | :--- |
| [docs/USAGE.md](docs/USAGE.md) | 桌面快捷整理详细操作、完整卡片清单、插件安装与目录、版本规范与发版、目录结构、开发验证 |
| [docs/EXTENSION-GUIDE.md](docs/EXTENSION-GUIDE.md) | 插件 manifest、卡片/主题/悬浮球扩展、沙箱 Bridge、样式规范与上架清单 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 双态架构、窗口与存储设计、隐私边界、测试与性能约束 |
| [docs/superpowers/specs/](docs/superpowers/specs/) | 各功能设计规格书 |

---

<div align="center">

[Issues](https://github.com/lylyuanliang/deck-pane/issues) · [Pull Requests](https://github.com/lylyuanliang/deck-pane/pulls) · [MIT License](LICENSE)

</div>
