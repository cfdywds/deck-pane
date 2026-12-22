# Deck Pane 存储与缓存管理规划

- 日期：2026-12-22
- 状态：Planned（独立于 AI 能力一期，建议紧跟 AI 一期之后落地）
- 关联文档：[2026-12-22-ai-capability-design.md](2026-12-22-ai-capability-design.md)

## 1. 目标

为长期运行的 Deck Pane 提供可视化的磁盘占用盘点与安全清理入口，避免图标缓存、剪贴板图片、插件下载残留、历史快照与 SQLite 空闲页随时间无限膨胀，同时杜绝误删核心用户数据。

## 2. 真实存储盘点与三档分类（基于 `src-tauri/src/storage/paths.rs`）

| 档位 | 目标 | 策略 |
| --- | --- | --- |
| **A. 安全缓存（无损可重建）** | `icon-cache/`、`cache/plugin-market/`、`cache/staging/`、`notes/idx.db`（FTS5 索引） | 支持一键清理，无需二次输入；**白名单保护 `cache/ingress.json`**（运行中 HTTP 网关发现文件，严禁删除） |
| **B. 历史与冗余数据（需确认）** | `clipboard-images/` + `clip.db` 未置顶记录、`config/snapshots/`、`deck-pane.db` 内 `ai_sessions`/`ai_messages`、SQLite `VACUUM`（`deck-pane.db` / `clip.db`） | 单项勾选 + 二次确认；支持「保留置顶剪贴板」「清理孤立剪贴板图片」「只留最近 N 份配置快照」「清理 AI 临时会话 / 全部 AI 历史」；删除后可选 `VACUUM` 回收空闲页 |
| **C. 核心受保护数据（绝不清）** | `vault/secrets.enc`、`ai_secrets.enc`、`notes/` Markdown 原文、`config/cards.json`、`config/settings.json`、`layout_history.json`、`plugins/` | 仅展示占用体积与「打开所在目录」，严禁纳入一键清理 |

> [!NOTE]
> WebView2 运行时缓存（`EBWebView`）在 Windows 运行中被进程锁住，不可热删；如需清理，采用「写入标记 → 下次启动建窗前清理」机制。

## 3. 模块与界面规划

- 后端：新增 `src-tauri/src/storage/maintenance.rs` 与 `src-tauri/src/commands/storage.rs`（遵循 `AGENTS.md` 单文件 ≤ 600 行），提供 `storage_scan_usage`、`storage_clean_items`、`storage_vacuum_dbs`、`storage_open_dir`；
- 前端：新增独立设置页签 `src/components/StorageSettingsPanel.tsx`（在 `SettingsApp.tsx` 仅加导航项与一行挂载）；
- 启动期轻量自动维护：清理 `cache/staging/` 残留、保留最近 20 条 `ephemeral` AI 临时会话、清理孤立剪贴板图片。

## 4. 验收要点

- 单元测试验证清理 `cache/` 时 `cache/ingress.json` 完好保留；
- 单元测试验证 `vault/secrets.enc`、`ai_secrets.enc`、`notes/*.md` 与 `config/*.json` 永不被清理函数触碰；
- 清理未置顶剪贴板后孤立 PNG 文件同步回收且已置顶条目完好；
- `VACUUM` 前后可观测到数据库空闲页释放。
