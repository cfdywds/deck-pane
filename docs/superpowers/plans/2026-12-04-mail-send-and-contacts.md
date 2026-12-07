# 实施计划：邮箱第 2 期（发件 + 地址簿 + 视觉重做）

> 依据：`docs/superpowers/specs/2026-12-04-mail-send-and-contacts-design.md`（下称 spec）。
> 执行方式：每个任务独立完成并跑对应测试；任务之间按依赖顺序推进，M0 探针不通过不进入 M1。
> 全局门禁（每个任务收尾至少跑前两项，交付前六项全跑）：
> `cargo fmt --check`、`cargo clippy --all-targets -D warnings`、`cargo test`、`npx tsc --noEmit`、`npx vitest run`、`npm run tauri build`

---

## T0 · 事实档归位与文档骨架

- 把 `docs/邮件工具-发件与地址簿-技术方案.md` 移入 `.tmp/mail-server-facts.local.md`（gitignore，不进仓库）。
- spec 与本计划入库；`docs/ARCHITECTURE.md`、`docs/EXTENSION-GUIDE.md` 增加指针（令牌表同步放到 T9）。
- 完成标准：`git status` 里 docs 下不再有含内网事实的文件。

## T1 · 数据层

**文件**：`src-tauri/src/storage/mail_db.rs`、新增 `src-tauri/src/storage/contacts_db.rs`、`src-tauri/src/storage/mod.rs`

- `mail_accounts` 扩列（smtp_*/ldap_*），按 `PRAGMA table_info` 幂等补列，老库无损升级。
- 新表 `contacts`、`mail_drafts`；`contacts` 增 `hit_count` 支持最近联系人排序。
- API：`upsert_contacts_bulk`、`replace_ldap_contacts`、`list_contacts(account, limit)`、`touch_recent`、`draft_*`。
- 测试：迁移幂等（连开两次）、全量替换与增量 upsert 去重、草稿 CRUD、最近联系人计数。
- 完成标准：`cargo test` 新增用例全绿；`data.db` 老数据不受影响。

## T2 · SMTP 传输层

**文件**：`src-tauri/src/mail/smtp_client.rs`、`mod.rs`

- `SmtpTarget { host, port, tls_mode, auth }`、`build_connection()` 复用 `imap_client` 的 TLS 下限逻辑。
- 状态机：读欢迎串 → `EHLO` → `STARTTLS` + 重新 EHLO → `AUTH` → `MAIL FROM` → `RCPT`（去重）→ `DATA` → `.` → `QUIT`。
- 响应解析：多行响应（`250-` / `250 `）、`ENHANCEDSTATUSCODES`、错误分类映射到 spec §4.6 的 `kind`。
- 测试：用记录型假会话（`&mut dyn BufRead/Write`）跑通状态机与分类，不连网。
- 完成标准：单测覆盖 250/4xx/5xx/552、STARTTLS 前后能力变化、`MAIL FROM` 必须等于认证账号。

## T3 · 认证（PLAIN / NTLM）

**文件**：`src-tauri/src/mail/ntlm.rs`、`smtp_client.rs` 认证分支

- 先评估 `ntlmssp` crate（0.1.1，纯 Rust，含 MS-NLMP 测试向量）；不可用则自写 NTLMv2（`md4` + `hmac/md-5`）。
- 登录名解析：`域\账号` / `账号@域` / 完整邮箱三种形态，`smtp_login` 为空时回退 `username`。
- 测试：Type3 对测试向量；三种登录名解析；`AUTH NTLM` 三步的 334/235 分支。
- 完成标准：单测全绿；`test_smtp_connection` 能分别报「连接失败 / TLS 失败 / 认证失败」。

## T4 · MIME 组装

**文件**：`src-tauri/src/mail/mime.rs`

- 主题 RFC 2047（base64 UTF-8）；附件名 RFC 2231 + `filename` 兜底；正文 `multipart/alternative`（plain + 富文本 HTML）+ 附件 `multipart/mixed`。
- 正文 HTML 由编辑器产出（已内联样式），MIME 侧只做白名单清洗与 `text/plain` 备选，不重新排版。
- 生成 `Message-ID`（`<uuid@domain>`）、`Date`（+0800）、`MIME-Version`；Bcc 只进信封不进头。
- 附件总量校验（10 MB）与文件名净化。
- 测试：中文主题/附件名往返解析（用 `mail-parser` 读回）、结构边界、HTML 转义、超限拒绝。
- 完成标准：单测全绿；生成物能被 `mail-parser` 解析出正确 subject/filename。

## T5 · `send_mail` 命令与已发送

**文件**：`src-tauri/src/commands.rs`、`lib.rs` 注册、`imap_client.rs` 增 `append_to_sent`

- 组装 → 发送 → `APPEND` 到 `\Sent`（LIST 匹配，失败记 warning）→ 最近联系人 → 删草稿 → 广播 `state:mail-updated`。
- 隐私锁闸门、凭据解密、日志脱敏。
- 测试：命令层用可注入的传输替身；锁定态拒绝；`savedToSent=false` 时仍算成功。
- 完成标准：`send_mail` 在单测替身下完成全链路；错误结构符合 spec §4.6。

## T6 · 草稿 CRUD

**文件**：`commands.rs`、前端 `ipc.ts`

- `list_drafts` / `save_draft` / `delete_draft`；保存即广播。
- 完成标准：关窗重开草稿仍在（单测 + 手动）。

## T7 · LDAP 与地址簿检索

**文件**：`src-tauri/src/mail/ldap_client.rs`、`commands.rs`、`src/shared/mailContacts.ts`

- `ldap3`（tokio）simple bind；分页 500；过滤禁用账号与无邮箱账号；`uSNChanged` 增量。
- 命令：`sync_contacts`、`query_contacts`、`test_ldap_connection`；广播 `state:contacts-updated`。
- 前端：`pinyin-pro` 预计算全拼/首字母，内存检索与排序（spec §4.4）。
- 测试：过滤串/分页/增量纯函数；前端排序用例（张三/zhangsan/zs/前缀/部门）。
- 完成标准：1000+ 联系人在内存中检索 <10ms（性能用例打印耗时）。

## T8 · 视觉重做（方向 A）

**文件**：`src/components/MailCard.tsx`、`src/index.css`（新令牌）、三套主题 JSON

- 列表/头部/空态按 spec §5.1 重写；`lucide-react` 替换字符图标。
- 新增令牌 `--td-avatar-1…6`、`--td-danger`、`--td-success`（三主题各给值，兜底回退）。
- 删除 `bg-rose-500` 等硬编码；确保透明度滑块与深色主题下可读。
- 测试：`mailCard.test.tsx` 按新结构更新；断言源码不含 `bg-rose-`、不含 `⟳/⚙/▸`；`themeEngine.test.ts` 校验新令牌三主题齐全。
- 完成标准：三主题 × 深浅 × 透明度 30% 截图与稿子一致。

## T9 · 写信弹窗与通讯录 tab

**文件**：`src/components/mail/{ComposeModal,RecipientField,ContactsPanel,RichTextEditor}.tsx`、`MailCard.tsx`、`ipc.ts`

- 新增依赖：`@tiptap/react` + `@tiptap/starter-kit` + 下划线 / 链接 / 图片 / 文本对齐，懒加载（只在写信弹窗打开时 import）。
- `RichTextEditor`：非受控 + 150ms 防抖同步；扩展的 `renderHTML` 统一输出内联样式，不产出 `class`；粘贴图片转附件；工具条使用 `--td-*` 令牌与 `lucide-react` 图标。
- 收件人芯片与补全（键盘 ↑↓ / 回车 / Esc）、抄送密送折叠、附件拖入与选择、发送中与错误分支。
- 设置弹窗加「通讯录」tab：同步、状态、搜索、389 明文提示。
- `data-hit-region="modal"` 与全屏切换照详情弹窗实现。
- 测试：补全排序、表单校验、发送中禁用、错误文案分支、锁定态遮罩。
- 完成标准：`vitest` 新增用例全绿；桌面态与抽屉态各走一遍。

## T10 · 收口

- 错误文案统一（按 `kind`）；4xx 提供「重试」且 `Message-ID` 不变。
- 文档：`ARCHITECTURE.md`（邮箱能力与令牌表）、`EXTENSION-GUIDE.md`（主题令牌清单）、`README`（能力清单）。
- 全量六道门禁 + 真机验收（M1~M3 各一次）。
- 完成标准：门禁全绿；真机发件、附件、地址簿三链路验收记录写回 handoff。

---

## 依赖与并行

- T1 可与 T2/T4 并行（不同文件）。
- T3 依赖 T2 的状态机接口；T5 依赖 T1/T2/T3/T4。
- T7 独立于发件链路，可提前；T8/T9 依赖 T1（命令面）但不依赖 T3。
- 若 M0 探针发现 NTLM 形态与预期不符，先改 spec 再动 T3。

## 回滚策略

- 数据库扩列只增不改，回滚旧版本时多余列被忽略。
- 发送链路可用开关（`smtp_enabled` 默认 true）临时关闭，前端隐藏写信入口。
- 视觉重做集中在 `MailCard.tsx` 与令牌，回滚按文件还原即可。
