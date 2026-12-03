# 邮箱卡片（第 1 期）实施计划

> **说明**：基于设计规格书 [2026-12-02-email-card-design.md](../specs/2026-12-02-email-card-design.md) 拆分的 TDD 实施步骤，遵循 Tool-Dock 双态单源架构与敏感凭据零泄露红线。

## Task 1：Rust 邮件数据库层（`mail_db.rs`）
- **文件**：`src-tauri/src/storage/mail_db.rs`、`src-tauri/src/storage/mod.rs`
- **内容**：
  - 初始化 `mail_accounts` 与 `mail_messages` 表结构；
  - 实现账号 CRUD（脱敏返回，不含密钥）、消息批量 Upsert 与按每账号 `limit` 自动裁剪旧缓存；
  - 实现 `query_overview`（各账号未读数 + 总未读数 + 最新邮件头列表）、`update_seen`、`save_body_cache`。
- **测试**：SQLite 临时库单元测试（多账号隔离、按账号未读统计、超出 `limit` 自动清理旧消息）。

## Task 2：服务商预设与 IMAP / MIME 客户端（`mail/`）
- **依赖**：在 `src-tauri/Cargo.toml` 引入 `imap = "2.4"`（`native-tls`）、`mail-parser = "1.0.3"`。
- **文件**：`src-tauri/src/mail/{mod.rs,presets.rs,imap_client.rs,oauth_gmail.rs}`
- **内容**：
  - 内置 `qq` / `163` / `enterprise`（默认建议 `mail.yunda-tec.com`） / `gmail` 预设参数与 Webmail 跳转链接生成器；
  - 实现 IMAP 连接封装：自动判断 `ssl` (993) / `starttls` (143)，为 `163` 自动发送 `ID ("name" "Tool-Dock" "version" "0.1.0")`，支持 `LOGIN` 与 `XOAUTH2`；
  - 使用 `mail-parser` 解码邮件头与纯文本/HTML 正文摘要；
  - 实现 Gmail Loopback OAuth2 PKCE 授权与 Access Token 自动刷新。
- **测试**：服务商预设校验、RFC 2971 网易识别逻辑、XOAUTH2 SASL 载荷格式化与 MIME 解析单元测试（中文编码、Multipart HTML+Plain 提取）。

## Task 3：Tauri IPC 命令与凭据 Vault 集成（`commands.rs`、`lib.rs`）
- **文件**：`src-tauri/src/commands.rs`、`src-tauri/src/lib.rs`
- **内容**：
  - 在 `AppState` 挂载 `mail_db: Mutex<MailDb>`；
  - 通过 `VaultStore` 按 `mail:<account_id>` 安全保存/读取凭据与 OAuth `refresh_token`，全程遵循 Debug 脱敏；
  - 注册全部邮箱 IPC 命令，并在同步/已读状态变更时广播 `"state:mail-updated"` 事件。
- **测试**：锁定 Vault 时拒绝保存/读取凭据但允许查询已脱敏本地元数据的单元测试。

## Task 4：前端 IPC 契约与 `MailCard` 组件（桌面态 + 抽屉态）
- **文件**：`src/shared/types.ts`、`src/shared/ipc.ts`、`src/components/MailCard.tsx`、`src/components/CardContent.tsx`、`src/components/CardGalleryModal.tsx`
- **内容**：
  - `CardKind` 扩展 `"mail"`，在新建卡片画廊中新增「邮箱聚合」内置模板；
  - `MailCard` UI：
    - 标题栏总未读徽章 + 手动刷新按钮 + 账号管理/卡片配置入口；
    - 账号切换栏：`全部账号` + 各账号标签（带独立未读角标）；
    - 「全部账号」支持卡片设置切换 `grouped`（按账号分段折叠）与 `mixed`（按时间混排带账号彩色徽标）；
    - 配置面板支持调节 `fetchLimit`（10~50 封）与自动同步频率；
    - 点击邮件打开详情阅读弹窗：元信息、标已读/未读、隔离渲染（无脚本 HTML `sandbox=""` 或纯文本）、**「在网页端回复」** 一键拉起系统浏览器；
    - 订阅 `"state:mail-updated"`、`"drawer:shown"`、`focus` 实现桌面态与滑入态实时同步。
- **测试**：Vitest 组件测试（多账号切换、分组展示 vs 时间混排切换、未读角标聚合、标已读 IPC 调用、网页端回复 URL 跳转、禁止渲染内联脚本）。

## Task 5：全量联调、真机连调提示与打包交付
- 运行 `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`、`npx vitest run`、`npm run tauri build`；
- 更新 `docs/handoffs/tool-dock-design.md`。
