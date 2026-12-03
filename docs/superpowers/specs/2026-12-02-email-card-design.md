# Tool-Dock 邮箱卡片（第 1 期）设计规格书

**日期**：2026-12-02  
**状态**：待用户确认立项

## 1. 目标与边界

在 Tool-Dock 桌面散开态与边缘滑出态双视图中新增原生 **「邮箱卡片」**（CardKind: `"mail"`），支持绑定多个不同服务商邮箱账号，在极低常驻内存开销与加密凭据保护下提供统一收件箱体验。

### 第 1 期范围（In Scope）
- **多账号绑定与预设模板**：
  - **QQ 邮箱**：预设 `imap.qq.com:993`（SSL/TLS），邮箱 + QQ IMAP 授权码，Webmail 跳转 `https://mail.qq.com`。
  - **163 邮箱**：预设 `imap.163.com:993`（SSL/TLS），连接登录前自动发送 RFC 2971 `IMAP ID` 客户端标识（规避网易 `Unsafe Login` 拦截），Webmail 跳转 `https://mail.163.com`。
  - **企业邮箱（预设支持 `mail.yunda-tec.com`）**：支持自定义 IMAP 主机/端口/加密方式（`993 SSL/TLS` 或 `143 STARTTLS`）与登录账号/密码，默认 Webmail 跳转 `https://mail.yunda-tec.com`（支持修改）。
  - **Gmail**：预设 `imap.gmail.com:993`（SSL/TLS），同时支持：
    1. **Google 应用专用密码**（直接走标准 IMAP `LOGIN`）；
    2. **Google OAuth2 浏览器授权（Loopback + PKCE + `XOAUTH2`）**：用户可在绑定弹窗填入自建 Google Cloud Desktop OAuth Client ID（可选 Client Secret），拉起系统浏览器完成授权后将 `refresh_token` 加密存入本地保险箱，自动换取 `access_token` 连接 IMAP。
- **未读聚合与账号切换**：
  - 卡片顶部显示所有启用账号的**总未读数徽章**；
  - 账号切换栏支持 `全部账号` 与各个已绑定账号标签（各自附带独立未读角标）。
- **「全部账号」两种展示模式（卡片内可配置）**：
  - `grouped`（默认）：**按账号分段展示**，每个账号为一个可折叠分组头（账号别名、服务商标识、未读数、快捷打开 Webmail），下方展示该账号最新邮件；
  - `mixed`：**按收件时间统一混排**，每条邮件展示彩色账号来源标签。
- **拉取条数可配置**：
  - 卡片配置支持设置每个账号默认拉取最近条数（`fetchLimit`，默认 `25`，允许范围 `10..50`）。
- **邮件交互与双态同步**：
  - 点击邮件打开详情阅读弹窗（主题、发件人、收件人、时间、来源账号、标已读/未读、**「网页端回复」按钮**）；
  - 正文安全渲染：优先解析纯文本，若含 HTML 正文则使用 `sandbox=""`（禁止一切脚本/外链自动请求，或清洗危险标签后只读展示）的隔离阅读框，杜绝邮件 XSS；
  - **标已读 / 标未读**：调用 IMAP `STORE +FLAGS / -FLAGS (\Seen)` 同步服务器，同步更新 SQLite 本地缓存并广播 `"state:mail-updated"` 确保桌面态与滑入态实时一致。

### 明确不做（第 1 期 Out of Scope）
- 卡片内直接编写发送或回复邮件（不配置 SMTP，统一由「网页端回复」跳转对应邮箱网页处理）；
- 附件下载预览、多文件夹/发件箱/垃圾箱浏览（第 1 期聚焦 `INBOX` 收件箱）。

---

## 2. 架构与安全设计

### 2.1 低内存与架构位置
- 作为内置 `CardKind = "mail"` 原生 React 组件（`MailCard.tsx`）直接在主进程渲染，**不新增独立 WebView2 窗体或 `iframe` OOPIF**，常驻内存增量可控在几 MB 内；
- 邮件头元数据（非完整 HTML 大附件）缓存在现有 `data.db`（SQLite）中，打开列表秒级首屏展示，再按需增量同步。

### 2.2 凭据与隐私保护（安全红线）
- 所有密码、IMAP 授权码、OAuth `refresh_token` / `client_secret` 统一写入现有 `VaultStore`（DPAPI + 可选主密码 AES-256-GCM 加密，vault key 约定 `mail:<account_id>`）；
- 返回给前端的 `MailAccountSummary` 结构体仅包含 `id`、`provider`、`label`、`email`、`imapHost`、`imapPort`、`tlsMode`、`authType`、`webmailUrl`、`colorHex`、`enabled`、`unreadCount` 等非敏感字段，**严禁向前端或日志返回任何密码、授权码或 Token 明文**；
- 若用户启用了主密码且保险箱处于锁定状态，邮件同步命令安全返回锁定提示，引导用户在保险箱或邮箱卡片解锁后再同步。

---

## 3. 数据模型与存储

### 3.1 SQLite 表结构（复用 `data.db`）
1. `mail_accounts`：
   - `id TEXT PRIMARY KEY`
   - `provider TEXT NOT NULL`（`qq` | `163` | `enterprise` | `gmail`）
   - `label TEXT NOT NULL`（显示别名，如 `公司邮箱`、`QQ 个人`）
   - `email TEXT NOT NULL`
   - `username TEXT NOT NULL`（通常同 `email`）
   - `imap_host TEXT NOT NULL`
   - `imap_port INTEGER NOT NULL`
   - `tls_mode TEXT NOT NULL`（`ssl` | `starttls`）
   - `auth_type TEXT NOT NULL`（`password` | `oauth2`）
   - `webmail_url TEXT NOT NULL`
   - `color TEXT NOT NULL`
   - `enabled INTEGER NOT NULL DEFAULT 1`
   - `last_sync_at INTEGER`
   - `last_error TEXT`
   - `sort_order INTEGER NOT NULL DEFAULT 0`
2. `mail_messages`：
   - `account_id TEXT NOT NULL`
   - `uid INTEGER NOT NULL`
   - `message_id TEXT`
   - `subject TEXT NOT NULL`
   - `sender TEXT NOT NULL`
   - `recipients TEXT NOT NULL`
   - `snippet TEXT NOT NULL`
   - `date_ts INTEGER NOT NULL`（Unix 秒级时间戳，用于精确排序）
   - `date_display TEXT NOT NULL`
   - `seen INTEGER NOT NULL DEFAULT 0`
   - `body_text TEXT`（懒加载缓存）
   - `body_html TEXT`（懒加载缓存）
   - `PRIMARY KEY (account_id, uid)`

### 3.2 卡片实例配置（`card.pluginConfig` / 专属字段）
- `fetchLimit?: number`（10 ~ 50，默认 `25`）
- `allAccountsLayout?: "grouped" | "mixed"`（默认 `"grouped"`）
- `autoSyncMinutes?: number`（0 表示仅手动/唤醒同步，默认 `5` 分钟）

---

## 4. Rust 后端模块与 IPC 契约

- **依赖选型（纯 Rust / Windows 原生 SChannel，零 OpenSSL 编译依赖）**：
  - `imap = "2.4"`（默认 `native-tls`，Windows 上直接调用系统 SChannel，天然信任常见企业自签名/私有导入根证书；在 `tokio::task::spawn_blocking` 中以每账号短连接/连接池执行）；
  - `mail-parser = "1.0.3"`（解析 MIME 编码主题/发件人、GBK/UTF-8 字符集及 text/plain + text/html 正文）。
- **新增模块**：
  - `src-tauri/src/storage/mail_db.rs`：管理 `mail_accounts` 与 `mail_messages` 表结构、按账号分组/混排查询、未读聚合统计、UID 清理裁剪（仅保留每账号最新 `fetchLimit` 条缓存避免 SQLite 膨胀）。
  - `src-tauri/src/mail/mod.rs` + `imap_client.rs` + `oauth_gmail.rs`：
    - 封装服务商预设参数；
    - 实现 NetEase `163` 的 RFC 2971 `ID` 握手；
    - 实现标准 Password Login 与 Gmail `XOAUTH2` SASL 认证；
    - 实现并发多账号同步（限制并发上限如 4，单账号失败不阻断其他账号，报错记录在 `last_error`）；
    - 实现按 UID 拉取邮件正文、IMAP `\Seen` 标记双向同步。
- **Tauri IPC 命令与广播事件**：
  - `list_mail_accounts` / `upsert_mail_account` / `delete_mail_account` / `test_mail_connection`
  - `start_gmail_oauth`（启动临时本地 `127.0.0.1` loopback 监听并拉起系统浏览器换取 Token）
  - `sync_mail_accounts(account_id?: String, limit: u32)` -> 返回快照并广播 `"state:mail-updated"`
  - `query_mail_overview(limit_per_account: u32)` -> 从 SQLite 快速读取当前全部账号汇总、未读计数及最新邮件头
  - `read_mail_detail(account_id, uid)` -> 缓存命中直接返回，未命中时连 IMAP 抓取并缓存正文字段
  - `set_mail_seen(account_id, uid, seen)` -> 同步 IMAP `\Seen` + SQLite + 广播 `"state:mail-updated"`
