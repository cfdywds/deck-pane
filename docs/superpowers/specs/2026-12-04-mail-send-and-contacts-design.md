# 邮箱第 2 期设计：发件、地址簿与卡片视觉重做

> 状态：待用户 review（2026-12-04 起草）。落地后由 `docs/superpowers/plans/2026-12-04-mail-send-and-contacts.md` 拆成可执行任务。
>
> 服务器环境事实（内网域名、端口行为、TLS 版本、认证方式）**不写进本文件**：仓库为公开仓库，原文保存在本机 `.tmp/mail-server-facts.local.md`（已 gitignore），本文件只保留脱敏后的结论与占位符。

---

## 1. 范围

### 1.1 首期做

| 能力 | 说明 | 验收 |
| :--- | :--- | :--- |
| 发件 | SMTP 发送，PLAIN（QQ/163/Gmail 授权码）与 NTLM（企业 Exchange）双认证 | 发给本人与一位同事，OWA/Foxmail/手机端均正常 |
| 已发送 | 发送成功后经 IMAP `APPEND` 写入 `\Sent` 文件夹（LIST 匹配，不写死中文名） | 已发送里能看到且不重复 |
| 正文 | 富文本输入（TipTap），发送时生成等价 `text/html`（内联样式）与从编辑器提取的 `text/plain` 备选 | OWA / Foxmail / 手机端三端排版一致，粘贴 Word 内容不炸版 |
| 附件 | 拖入/选择文件，单封 ≤ 10 MB，中文名走 RFC 2231 | 中文附件名在三端都不乱码 |
| 草稿 | 本地 SQLite 暂存，不上传服务器 | 关窗重开草稿仍在 |
| 地址簿 | LDAP 全量同步 + 增量，落本地 `contacts` 表，收件人输入即时补全 | 中文全名、拼音全拼、首字母、邮箱前缀都能命中 |
| 视觉 | 邮箱卡片按「方向 A · 阅读优先」重做，写信弹窗同一套语言 | 三主题 × 深浅 × 透明度 30% 均无硬编码色残留 |

### 1.2 首期不做

- EWS / ResolveNames / ActiveSync；POP3；服务器端草稿与发件箱回读。
- 签名模板、定时发送、撤回、邮件模板库、表格（表格邮件兼容性差，二期评估）。
- 离网发送队列（断网时只报错并保留草稿，二期再做队列）。
- 独立「地址簿」卡片；附件预览；多文件夹浏览。
- `data.db` 落库加密（沿用现有会话级隐私锁边界）。

---

## 2. 现状与复用点

| 已有 | 位置 | 本期如何复用 |
| :--- | :--- | :--- |
| IMAP 客户端 | `src-tauri/src/mail/imap_client.rs` | `APPEND` 已发送、发送后刷新；TLS 连接器与认证载荷构造照搬 |
| 服务商预设 | `src-tauri/src/mail/presets.rs` | 增补 SMTP / LDAP 默认值与 `auth` 形态 |
| 凭据保险箱 | `VaultStore`，键 `mail:<account_id>` | SMTP / LDAP 共用同一份密码，不新增密文副本 |
| 隐私锁 | `storage/privacy.rs` + `mail_privacy_locked` | 发件、草稿、通讯录读写全部走同一闸门 |
| 邮件缓存 | `src-tauri/src/storage/mail_db.rs`（`data.db`） | 扩列 + 新增 `contacts` / `mail_drafts` 表 |
| 卡片壳 | `plugins/builtin.mail`（native）+ `MailCard.tsx` | 换视觉、加写信入口；**不新建卡片类型** |

已知缺口：仓库内没有任何 SMTP / EWS / LDAP 代码；`CardContent.tsx` 的 native 分派是硬编码 `pluginTypeId === "mail"`（本期不动，地址簿不做独立卡）。

---

## 3. 关键决策

| 编号 | 决策 | 理由 |
| :--- | :--- | :--- |
| D1 | 发件走 **SMTP + NTLM**，不写 EWS 客户端 | 复用现有 TLS/Vault/IMAP；同一客户端顺带覆盖 PLAIN 服务商。EWS 的连接绑定 NTLM over HTTP 与 SOAP 组装在 Rust 侧无成熟依赖，成本最高 |
| D2 | 地址簿走 **LDAP 全量同步 + 本地检索** | EWS 出局后 GAL 只剩 LDAP；全量同步后可离线、可拼音、查询 <10ms |
| D3 | 拼音在**渲染层**算（`pinyin-pro`） | 联系人量级 1~3k，前端预计算全拼/首字母后内存检索足够快；避免 Rust 拼音多音字质量与 FTS 复杂度 |
| D4 | **不新增地址簿卡片** | 省掉 native 分派改造、画廊模板、唯一卡三层守卫；地址簿是「用的时候才出现」的能力 |
| D5 | 卡片视觉走**方向 A** | 352×384 下扫读效率最高，头像可被写信弹窗的收件人芯片复用 |
| D6 | 正文用**富文本（TipTap / ProseMirror）**，发送前转成内联样式的安全 HTML + 纯文本备选 | 用户明确需要富文本；TipTap 的 schema 可控、中文 IME 组字成熟，且 `renderHTML` 可强制输出邮件兼容的内联样式；Lexical 在中文组字上有已知缺陷 |
| D7 | 附件首期 **≤10 MB** | 服务器单封上限更大，但附件需整体进内存组 MIME；10 MB 是体验与内存的平衡点，超限给明确提示 |
| D8 | 草稿**只存本地** | 不依赖服务器草稿文件夹语义，也不引入 Exchange 版本差异 |

---

## 4. 架构

### 4.1 模块与文件

```text
src-tauri/src/mail/
├── smtp_client.rs      # 连接 / TLS / EHLO / STARTTLS / AUTH / MAIL / RCPT / DATA / 响应分类
├── ntlm.rs             # NTLMv2 客户端（NEGOTIATE→CHALLENGE→AUTHENTICATE），纯 Rust
├── mime.rs             # MIME 组装：RFC 2047 / 2231、multipart/alternative + mixed、Message-ID、Date
├── ldap_client.rs      # simple bind / 分页搜索 / uSNChanged 增量 / 结果映射
├── presets.rs          # 扩：smtp_* / ldap_* 默认值
└── mod.rs              # 导出 + MailCredentials（不变）

src-tauri/src/storage/
├── mail_db.rs          # 扩列 + mail_drafts + 发送日志（轻量）
└── contacts_db.rs      # contacts 表、全量替换 / 增量 upsert、最近联系人
```

前端：

```text
src/components/MailCard.tsx        # 视觉重做（列表 / 头部 / 空态）
src/components/mail/ComposeModal.tsx      # 写信弹窗（收件人芯片 + 补全 + 附件）
src/components/mail/RecipientField.tsx    # 收件人输入与下拉（复用于抄送/密送）
src/components/mail/ContactsPanel.tsx     # 设置弹窗的「通讯录」tab（同步 / 搜索 / 状态）
src/shared/mailContacts.ts                # 拼音索引与排序（pinyin-pro）
src/shared/ipc.ts                         # 新增命令封装与事件
```

### 4.2 数据模型

`mail_accounts` **不扩列**。首版曾计划用 `ALTER TABLE ... ADD COLUMN` 把 SMTP / LDAP 参数并进账号表，实现时改为独立表 `mail_channel_settings`（账号一对一）：既有账号查询的列序不变，新增字段也就不需要 `PRAGMA table_info` 幂等补齐与历史行回填。

```sql
CREATE TABLE IF NOT EXISTS mail_channel_settings (
  account_id TEXT PRIMARY KEY,
  smtp_host TEXT NOT NULL DEFAULT '',
  smtp_port INTEGER NOT NULL DEFAULT 0,
  smtp_tls_mode TEXT NOT NULL DEFAULT 'starttls',  -- ssl | starttls
  smtp_auth TEXT NOT NULL DEFAULT 'plain',         -- plain | ntlm
  smtp_login TEXT NOT NULL DEFAULT '',             -- 域\账号 或 UPN，空则用账号 username
  ldap_host TEXT NOT NULL DEFAULT '',
  ldap_port INTEGER NOT NULL DEFAULT 389,
  ldap_base_dn TEXT NOT NULL DEFAULT '',
  ldap_bind_name TEXT NOT NULL DEFAULT '',
  ldap_last_sync_at INTEGER,
  ldap_last_error TEXT
);
```

> 同步语义：`record_ldap_sync(account_id, None, Some(err))` 只写错误、保留上次成功时间；成功时写时间并清空错误。

```sql
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,              -- account_id + ':' + email 的稳定哈希
  account_id TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  department TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  mobile TEXT NOT NULL DEFAULT '',
  office TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'ldap',   -- ldap | history | manual
  usn INTEGER,
  hit_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  UNIQUE (account_id, email)
);

CREATE TABLE IF NOT EXISTS mail_drafts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  to_addrs TEXT NOT NULL DEFAULT '[]',   -- JSON 数组
  cc_addrs TEXT NOT NULL DEFAULT '[]',
  bcc_addrs TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL DEFAULT '',
  body_html TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

最近联系人：`contacts.source = 'history'`，发送成功后按收件人 upsert 并累加 `hit_count`（新增列，默认 0）。排序「收藏 > 近 7 天频次 > 字母序」中期做，首期只做「按最近使用时间倒序」。

### 4.3 发件流程

1. 前端校验（至少一个收件人、附件总量、主题长度）→ 调 `send_mail`。
2. 后端：隐私锁检查 → 从保险箱取 `MailCredentials` → 组装 MIME（`mime.rs`）。
3. 连接：`imap_client` 的 TLS 连接器复用（企业服务器最低 TLS 1.0 的既有兼容逻辑保持）。
4. SMTP 状态机：`EHLO → [STARTTLS → EHLO] → AUTH → MAIL FROM → RCPT TO × n → DATA → . → QUIT`。
5. 认证：`plain` 走 `AUTH PLAIN`；`ntlm` 走 `AUTH NTLM` 三步（`ntlm.rs` 生成 Type1/Type3，`smtp_login` 支持 `域\账号`）。
6. 结果分类：2xx 成功；4xx 可重试（返回 `retryable` 与服务器原文）；5xx 永久失败；`552` 映射为「附件超过服务器上限」。
7. 成功后：IMAP `APPEND` 到 `\Sent`（失败只记 warning，不回滚发送）→ 写最近联系人 → 删除同名草稿 → 广播 `state:mail-updated`。
8. 幂等：前端为每次写信生成一个 `messageId`（`随机串@deck-pane.local`）并在重试时复用，后端原样写进 `Message-ID` 头（缺尖括号时补齐），避免重复投递。

### 4.4 地址簿流程

1. 设置弹窗「通讯录」tab 点「同步」→ `sync_contacts(account_id)`。
2. `ldap_client`：`simple_bind(ldap_bind_name, password)` → 分页 500 条搜索（subtree，过滤禁用账号与无邮箱账号）。
3. 首次全量替换该账号的 `ldap` 源；后续按 `max(uSN)` 做 `(uSNChanged>=N)` 增量 upsert。
4. 失败分类：不可达 / 绑定失败 / 搜索被拒 / 分页中断；失败保留旧缓存并写 `ldap_last_error`。
5. 前端：`query_contacts()` 一次性取回全量（上限 5000）→ `pinyin-pro` 预计算全拼与首字母 → 输入时内存检索，按「邮箱前缀 > 姓名前缀 > 全拼前缀 > 首字母前缀 > 子串」排序，取前 8 条。

### 4.5 命令面

| 命令 | 入参 | 返回 | 事件 |
| :--- | :--- | :--- | :--- |
| `send_mail` | `SendRequest { accountId, to[], cc[], bcc[], subject, bodyText, attachments[] }` | `SendOutcome { ok, messageId, savedToSent, warning, errorKind, serverReply, retryable }` | `state:mail-updated` |
| `test_smtp_connection` | `accountId` 或 `draft` | 连接/认证分步结果 | — |
| `list_drafts` / `save_draft` / `delete_draft` | — | 草稿摘要 | `state:mail-updated` |
| `sync_contacts` | `accountId` | `ContactSyncSummary { total, added, updated, skipped, lastSyncAt }` | `state:contacts-updated` |
| `query_contacts` | `accountId?` | `Contact[]`（≤5000） | — |
| `test_ldap_connection` | `accountId` 或 `draft` | 分步结果 | — |

所有命令的凭据只在后端内存出现，返回结构不含密码；`Debug` 一律脱敏。

### 4.6 错误模型

统一 `{ kind, message, serverReply?, retryable }`，`kind ∈ { network, tls, auth, recipient_rejected, too_large, server_permanent, server_temp, locked, config }`。前端只用 `kind` 决定文案与是否给「重试」。

---

## 5. UI 设计（方向 A）

### 5.1 卡片本体（352×384，1:1 已出稿）

| 元素 | 规格 |
| :--- | :--- |
| 头部 | 标题 13px/650；未读胶囊 18px 高、`--td-accent` 10% 底；右侧 `lucide-react` 同步 + 蓝色「写邮件」按钮（24px） |
| 账号切换 | 无边框胶囊，激活态 `--td-item-bg` + 字重 600；账号色点 6px；未读数用强调色文字，不用红底 |
| 分组头 | 11px/600 `--td-text-muted` + 细线 + 未读数；不再包圆角卡片 |
| 列表行 | 高约 52px；26px 首字母头像；两行（发件人 12.5/时间 10，主题 12）；未读行左侧 2px `--td-accent` 竖条 + 主题 600 |
| 摘要 | 单行截断，11px `--td-text-muted`（仅未读行或悬停显示，默认一行） |
| 悬停 | `--td-item-bg` 底色，右侧浮出「标已读 / 回复」图标 |
| 空态 | 虚线框 + 一句话 + 「立即同步」 |

### 5.2 写信弹窗

- 宽 560px、`max-h 85vh`，沿用详情弹窗的全屏切换与 `data-hit-region="modal"`。
- 收件人/抄送/密送为芯片行，输入框内即时补全（头像 + 姓名 + 部门/邮箱，键盘 ↑↓ 选择，回车确认）。
- 主题单行；正文为 TipTap 编辑器（工具条：加粗 / 斜体 / 下划线 / 删除线 · 标题 · 有序 / 无序列表 · 引用 · 链接 · 图片 / 附件），高度 220px，粘贴的图片自动转为附件。
- 编辑器为非受控组件 + 防抖同步（约 150ms），避免每次按键触发 React 重渲染打断中文 IME 组字；工具条只在可编辑态显示。
- 发送前管线：`editor.getHTML()` → 结构白名单清洗（禁 `script`/`iframe`/`on*`/`javascript:`）→ 内联样式补全 → 与 `text/plain` 备选一起交给 MIME 组装；不依赖 `<style>` 标签，Outlook 桌面版才能正确渲染。
- 底部：发送（primary）、存草稿、添加附件；右侧 `10 MB` 上限与「机密内容请先确认收件人」提示。
- 附件两种入口：底部「添加附件」按钮，或把文件直接拖进弹窗；粘贴/拖入编辑区的图片走内嵌图片（`cid:` + `multipart/related`），不进附件列表。
- 发送中：按钮转圈并禁用；失败：顶部错误条按 `kind` 给不同文案，4xx 给「重试」。

### 5.3 通讯录 tab（设置弹窗内）

- 三段：账号选择与「同步通讯录」、状态行（人数 / 上次同步 / 上次错误）、搜索框 + 结果列表（头像 + 姓名 + 部门 + 邮箱）。
- LDAP 明文连接时固定显示一行提示：「当前使用未加密 LDAP（389），仅限内网使用」。

### 5.4 主题与令牌契约（硬约束）

**样式一律由全局主题控制**，实现时只允许使用下列令牌，任何新颜色必须先成为令牌：

| 令牌 | 用途 | 来源 |
| :--- | :--- | :--- |
| `--td-card-bg` / `--td-item-bg` | 卡片与条目底 | 主题引擎（已按 `--td-alpha` 合成） |
| `--td-card-border` | 边框/分隔线 | 主题引擎 |
| `--td-text-primary` / `--td-text-muted` | 文字两级 | 主题引擎 |
| `--td-accent` | 未读条、发送按钮、激活态 | 主题引擎 |
| `--td-card-radius` | 圆角基准（14px） | 主题引擎 |
| `--td-avatar-1…6`（**新增**） | 首字母头像底色 | 内置三主题各给 6 个取值；主题插件可覆盖，缺省回退到 `--td-accent` 派生 |

- 头像颜色由邮箱哈希映射到 `--td-avatar-1…6`，**不写死色值**；深色主题下取值由主题自带（`soft-mica` 给低饱和亮色）。
- 未读胶囊、错误条、成功提示全部改为语义色令牌（新增 `--td-danger`、`--td-success`，缺省回退 `#e11d48` / `#0f766e`），删除现有 `bg-rose-500`。
- 禁止：组件内出现 `#hex`、`rgb()/rgba()`、`bg-rose-*`、`backdrop-blur-*`；字号低于 11px。
- 透明度 30% 时的可读性沿用现有 `ALPHA_CONTRAST_THRESHOLD` 兜底（文字阴影），不新增离屏模糊。
- 验收：三套内置主题 × 深浅 × 透明度 30% 各截一张图，与稿子对照；`themeEngine.test.ts` 增补新令牌的三主题覆盖断言。

### 5.5 图标与动效

- 图标统一 `lucide-react`（已是依赖），尺寸 14/16，`stroke-width 2`；删除 `⟳ ⚙ ▸` 字符图标。
- 动效只做 120–160ms 的底色/透明度过渡，不用位移与缩放，避免桌面态重绘。

---

## 6. 安全与红线

1. 凭据仍只进 `VaultStore`（`mail:<account_id>`），LDAP/SMTP 复用同一密码；`Debug` 脱敏为 `<REDACTED>`。
2. 发件、草稿、通讯录读写全部经过隐私锁；锁定态返回 `kind: "locked"`，前端给解锁遮罩。
3. 日志脱敏：邮箱保留前 2 位 + `***`；服务器原文只保留状态码与增强状态码，正文与地址列表不入日志。
4. 附件只读取用户显式选择的文件，路径不落库；发送后立即释放内存。
5. 公开仓库不得出现内网域名/IP/域控 DN/真实邮箱；`docs/` 与默认模板一律占位符。
6. 外部 HTML 渲染规则不变（清洗 + `sandbox=""` iframe）。

---

## 7. 测试计划

**Rust**
- `mime.rs`：中文主题（RFC 2047）、中文附件名（RFC 2231）、`multipart/alternative` + `mixed` 边界、`Message-ID`/`Date` 格式、富文本 HTML 的纯文本备选与内联样式输出、危险标签清洗。
- `smtp_client.rs`：响应分类（250/4xx/5xx/552）、EHLO 能力解析、`MAIL FROM` 与认证账号一致性校验、地址列表去重。
- `ntlm.rs`：对 MS-NLMP 测试向量校验 Type3；`域\账号` 与 UPN 两种登录名解析。
- `ldap_client.rs`：过滤串构造、分页循环、增量阈值、结果映射（纯函数，不连网）。
- `mail_db.rs` / `contacts_db.rs`：迁移幂等、全量替换与增量 upsert 去重、草稿 CRUD、最近联系人计数。
- 隐私锁：锁定态下 `send_mail` / `sync_contacts` 拒绝。

**前端**
- 补全排序：中文全名、全拼、首字母、邮箱前缀、部门；空查询给最近联系人。
- 写信表单：无收件人/超限附件/发送中禁用/错误文案分支。
- 视觉：`mailCard.test.tsx` 更新为新结构（头像、未读条、写邮件按钮），断言不含 `bg-rose-500` 与字符图标。
- `themeEngine.test.ts`：新增令牌在三主题下均有值。

**门禁**：`cargo fmt --check`、`cargo clippy --all-targets -D warnings`、`cargo test`、`npx tsc --noEmit`、`npx vitest run`、`npm run tauri build`。

---

## 8. 里程碑

| 阶段 | 交付 | 验收 |
| :--- | :--- | :--- |
| M0 | 真机探针：用真实凭据验证 SMTP 账号形态（`域\账号` vs UPN）与 587 STARTTLS 认证 | 探针脚本成功 `AUTH` 并 `QUIT`，不真发信 |
| M1 | 数据层 + MIME + SMTP 纯文本发件 | 发一封纯文本给自己，OWA 可见 |
| M2 | 附件 + 自动 HTML + 已发送 APPEND | 中文附件名三端正常，已发送不重复 |
| M3 | LDAP 同步 + 补全 + 通讯录 tab | `张三`/`zhang`/`zs`/邮箱前缀均命中 |
| M4 | 草稿 + 视觉方向 A 全量落地 | 三主题截图对照通过 |
| M5 | 错误文案、重试、门禁、文档 | 六道门禁全绿 |

---

## 9. 风险与未知

| 风险 | 影响 | 应对 |
| :--- | :--- | :--- |
| NTLM 登录名形态未实证（AD 域 ≠ 邮件域） | 企业邮箱认证失败 | M0 先探针；`smtp_login` 字段可配，失败文案区分「账号形态错」与「密码错」 |
| Exchange 2010 对 8BITMIME/中文的处理 | 乱码 | 正文与主题走 base64/quoted-printable，不裸发 UTF-8 |
| `\Sent` 文件夹名本地化 | 已发送重复/丢失 | LIST 后按 `\Sent` 属性匹配，退化为名称包含「Sent/已发送」 |
| 389 明文绑定被 AD 策略拒绝（签名/通道绑定） | 地址簿同步失败 | 保留错误原文与提示；不默认 636（内部 CA 不受信） |
| 公开仓库泄露内网事实 | 安全事故 | 事实档只留本机；文档/代码用占位符；提交前 grep 检查 |
| `pinyin-pro` 体积与多音字 | 包体/命中率 | 只在邮件卡打开时按需加载；姓名多音字用词库默认表，允许别名手填 |
| 富文本 IME 组字与粘贴保真 | 中文输入被打断、粘贴 Word 样式丢失 | 选 TipTap（ProseMirror）而非 Lexical；编辑器非受控 + 防抖；粘贴内容按 schema 清洗并提示「仅保留常用格式」 |
| 邮件客户端对富文本 HTML 的兼容 | 排版塌陷 | 只用受控标签集（段落/标题/粗斜体/列表/引用/链接/图片），全部内联样式，不输出 `class` 与 `<style>` |

---

## 附录 A · 服务器事实（脱敏）

| 项 | 结论 |
| :--- | :--- |
| 邮件协议主机 | `mail.<corp-domain>`（内网地址，需内网/VPN） |
| Exchange 版本 | 2010 SP3（EWS 版本号 14.3） |
| HTTPS / EWS / OWA | 443，TLS 1.2 可用，NTLM/Negotiate |
| IMAP | 993 SSL / 143 STARTTLS，仅 TLS 1.0 |
| SMTP | 587 / 25 STARTTLS，仅 TLS 1.0，**仅 AUTH NTLM**；465 未开放 |
| 单封上限 | 约 50 MB |
| LDAP | 389 明文，域账号 simple bind，base DN `DC=<corp>,DC=<tld>` |
| 客户端环境 | 未加域（WORKGROUP），必须显式传账号密码 |

> 需要原始实测记录时看本机 `.tmp/mail-server-facts.local.md`，不要复制回仓库。

## 附录 B · 文档去向

- 本文件替代 `docs/邮件工具-发件与地址簿-技术方案.md`（原始版本已移入 `.tmp/`，不进仓库）。
- 实施计划：`docs/superpowers/plans/2026-12-04-mail-send-and-contacts.md`。
- 架构与扩展规范需同步：`docs/ARCHITECTURE.md`（邮箱能力清单、令牌表）、`docs/EXTENSION-GUIDE.md`（主题令牌清单新增头像/语义色）。
