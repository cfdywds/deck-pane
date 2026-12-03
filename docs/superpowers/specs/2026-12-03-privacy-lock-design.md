# 私密卡片自动锁设计（第 1 期：会话级门禁）

- 日期：2026-12-03
- 状态：待用户 review
- 关联：`docs/ARCHITECTURE.md` §5.1（双态同步）、§5.4（低内存）、§5.5（凭据红线）

## 1. 目标

1. 私密卡片（`vault` 密码保险箱、`mail` 邮箱聚合）在**闲置 N 分钟后自动锁定**；锁定时正文整块不渲染，只留锁态遮罩。
2. 解锁优先 **Windows Hello**（PIN / 指纹 / 人脸），**主密码兜底**。
3. 锁定判定由**后端会话**兜底，不只靠前端遮罩：锁定态下邮箱/保险箱命令不返回业务数据。
4. 锁屏（Win+L）、系统睡眠、切走应用、手动点击都能立即锁定；桌面态与抽屉态状态一致。

### 已定稿决策

- 强度取 **A：会话级门禁**（用户 2026-12-03 拍板）；邮件头/正文加密落库列为第 2 期，不在本期。
- 解锁因子：**Hello 主 + 主密码兜底**（同上）。
- 诚实边界（写进交付说明，避免误解）：本期挡的是「同屏偷看 / 临时离开」，**不挡**未登录攻击者直接拷走 `data.db`（头/正文明文）。要做后者必须上第 2 期落库加密。

## 2. 现状与缺口

| 能力 | 现状 | 缺口 |
| :--- | :--- | :--- |
| 保险箱 | DPAPI + AES-256-GCM，可选主密码；有 `locked` / `lockedReason` | 无闲置超时：启动解锁后整场会话都开着 |
| 邮箱列表 | 锁定态 UI 只渲染 `mail-locked` 提示 | `query_mail_overview` 仍返回全量邮件头；`read_mail_detail` 仍可读正文 |
| 系统身份 | 无 | `windows` crate 缺 `Security_Credentials_UI` / `Foundation` 特性；无 Hello 调用 |
| 闲置检测 | 无 | 无 `GetLastInputInfo`、无前端活动计时 |
| 锁屏联动 | 无 | Win+L / 睡眠后仍解锁 |

## 3. 设计

### 3.1 后端：`PrivacyState`（会话级）

新文件 `src-tauri/src/storage/privacy.rs`（纯状态机，无 IO，便于单测）：

```rust
/// 私密域：与前端卡片一一对应
pub enum PrivacyDomain { Vault, Mail }

pub struct DomainState {
    /// 已解锁到的时刻；None 表示锁定
    unlocked_until: Option<Instant>,
    /// 闲置超时（分钟，0 = 关闭自动锁，需手动锁定）
    timeout_minutes: u32,
    /// 最近一次用户交互
    last_activity: Instant,
}

pub struct PrivacyState {
    vault: Mutex<DomainState>,
    mail: Mutex<DomainState>,
}

impl PrivacyState {
    pub fn is_locked(&self, domain: PrivacyDomain) -> bool;      // 惰性判定 last_activity + timeout
    pub fn touch(&self, domain: PrivacyDomain);                  // 刷新 last_activity
    pub fn lock(&self, domain: PrivacyDomain);                   // 清空 unlocked_until
    pub fn unlock(&self, domain: PrivacyDomain, minutes: u32);   // 写 unlocked_until
    pub fn set_timeout(&self, domain: PrivacyDomain, minutes: u32);
    pub fn snapshot(&self, domain: PrivacyDomain) -> PrivacySnapshot; // { locked, timeoutMinutes, lastActivitySecsAgo }
}
```

要点：

- **惰性判定**：`is_locked` 在每次读取时用 `last_activity + timeout` 现算，天然正确，**不使用后台轮询**（守 §5.4）。
- 领域隔离：解锁邮箱不解锁保险箱，反之亦然。
- 锁定即丢弃派生数据：邮箱域锁定不持有任何 IMAP 凭据副本；保险箱域锁定时把 `VaultStore::entries` 清空并保留 `locked_reason`（内存中不留明文）。
- 超时档位：`0 / 1 / 3 / 5 / 10 / 15` 分钟，默认 **5**；`0` 表示关闭自动锁（仍可手动锁定）。

### 3.2 后端：命令契约

| 命令 | 行为 |
| :--- | :--- |
| `privacy_status(domain)` | 返回 `PrivacySnapshot`（含 `unlockMethodAvailable`：hello / password / none） |
| `privacy_touch(domain)` | 刷新 `last_activity`，前端节流上报（≤1 次/5 秒） |
| `privacy_lock(domain)` | 立即锁定并清内存，广播 `state:privacy-updated` |
| `privacy_unlock(domain, method)` | `method = "hello" \| "password"`；成功写 `unlocked_until` 并广播 |
| `privacy_set_timeout(domain, minutes)` | 归一化后只更新**会话内**超时并广播；持久化由设置窗经 `updateAndSaveSettings` 写入 `settings.json`，启动时由前端下发一次 |

门禁（锁定态一律拒绝并返回带 `locked` 标记的错误，前端据此显示锁态而不是红色报错）：

- `query_mail_overview` → 返回 `{ locked: true, ...空快照 }`，**不下发邮件头**；
- `read_mail_detail` → `Err("邮箱已锁定，请先解锁")`；
- `sync_mail_accounts` → 跳过并返回锁定提示（不发起 IMAP，省电省流量）；
- `set_mail_seen` → 同上；
- `list_vault_entries` → 现有锁定语义天然覆盖（保险箱未解锁读不到），保持不变；
- `copy_vault_secret` / `delete_vault_entry` / `upsert_vault_entry` → 已由 `VaultSession` 锁拦截，保持不变。

### 3.3 后端：Windows Hello

- `Cargo.toml` 的 `windows` 特性追加：`Security_Credentials_UI`、`Foundation`、`Win32_System_WinRT`。
- 新文件 `src-tauri/src/win32/hello.rs`：

```rust
/// 询问系统当前是否可用 Windows Hello，返回可用性枚举
pub fn availability() -> HelloAvailability;   // Available / NotConfigured / DisabledByPolicy / NotPresent

/// 带父窗口的 Hello 校验（避免对话框脱离应用窗口）
pub fn request_verification(hwnd: isize, message: &str) -> Result<(), HelloError>;
```

实现要点：

- 优先走 `IUserConsentVerifierInterop::RequestVerificationForWindowAsync(hwnd, message)`；HWND 由 Tauri `window.hwnd()` 取得（`0` 时回退无父窗口调用）；
- 结果映射：`Verified` → `Ok`；`Canceled` → `Err(UserCanceled)`（不弹错误，仅保持锁态）；`RetriesExhausted` → 「尝试次数过多，请稍后再试」；`NotConfiguredForUser` / `DisabledByPolicy` / `DeviceNotPresent` → `Err(Unavailable(reason))`，前端把主按钮降级为「用主密码解锁」；
- 解锁成功后仍然只做**会话门禁**：不把主密码或派生密钥写入任何文件；
- 保险箱域解锁：Hello 或主密码任一通过后重新 `VaultStore::load`（配置了主密码时必须提供主密码；仅有 DPAPI 包装时可无密码加载）；解锁后重新拉取条目，内存中不留锁定期明文。

> WinRT 异步调用是阻塞等待，必须放在 `tokio::task::spawn_blocking` 中执行，避免卡住 IPC 线程。

### 3.4 前端：`PrivacyLockOverlay`

新组件 `src/components/PrivacyLockOverlay.tsx`（不引入 iframe，纯 React）：

```tsx
interface Props {
  domain: "vault" | "mail";
  locked: boolean;
  reason?: string;               // "闲置 5 分钟已锁定" / "系统锁屏后已锁定"
  children: React.ReactNode;     // 锁定时整块不挂载
  onLockedChange?: (locked: boolean) => void;
}
```

锁态视觉（参考 1Password / Bitwarden / Apple 备忘录，**不用 blur**）：

- 保留 `CardShell` 标题栏（明确是哪张卡）与「立即锁定 / 设置」入口；
- 正文替换为居中的锁态：🔒 图标（SVG）+ 一句话原因 + 主按钮「用 Windows Hello 解锁」+ 次链接「用主密码解锁」；
- 主密码解锁展开为行内密码框（`type="password"`、`autoComplete="current-password"`、提交后即刻清空 state）；
- 未读数、账号数一律显示 `—`（元数据同样不外露）；
- 遮罩使用 `.td-modal-surface`（固定高 alpha，不随全局透明度变浅，保证锁态可读）。

锁定触发（全部走同一 `lock()` 入口）：

| 触发 | 判定方式 | 备注 |
| :--- | :--- | :--- |
| 闲置超时 | 前端 `setTimeout` 按 `timeoutMinutes` 计时；任意 `pointerdown`/`keydown`/`wheel` 节流重置 | 计时器仅在 `!document.hidden` 时运行 |
| 页面重新可见 | `visibilitychange` 时若 `now - lastActivity > timeout` 立即锁 | 覆盖睡眠/挂起 |
| 窗口失焦 | 可选配置 `lockOnBlur`（默认关） | 默认关避免桌面态误锁 |
| 系统锁屏 | `window.blur` + `visibilitychange`（第 1 期够用） | 第 2 期接 `WM_WTSSESSION_CHANGE` |
| 手动 | 卡片头部「立即锁定」 | — |

### 3.5 卡片接入

- **VaultCard**：把现有 `locked` / `lockMessage` 收敛到 `privacy_status("vault")`；锁定时不渲染条目、不保留 `entries` 状态（清空）；解锁成功后重新 `listVaultEntries`。
- **MailCard**：`overview.locked` 分支保留为数据层事实，外层再包 `PrivacyLockOverlay`；锁定时停用定时同步、徽章显示 `—`；解锁后刷新一次总览。
- **双态同步**：两个卡片都订阅 `state:privacy-updated`、`drawer:shown`、`focus`、`visibilitychange`（符合 §5.1 四类事件要求）。

### 3.6 设置

`DockSettings` 新增：

```ts
privacy: {
  autoLockMinutes: number;   // 0/1/3/5/10/15，默认 5
  lockOnBlur: boolean;       // 默认 false
  helloEnabled: boolean;     // 检测到可用时默认 true
}
```

设置窗新增「隐私与安全」分区：超时下拉、切走即锁开关、Hello 可用性状态（可用 / 未配置 / 被策略禁用）+ 一行说明「启用 Windows Hello 后可用 PIN / 指纹解锁」。

## 4. 错误处理

| 场景 | 表现 |
| :--- | :--- |
| Hello 未配置 / 被禁用 | 主按钮降级为「用主密码解锁」，旁边灰字说明原因 |
| 主密码未设置且 Hello 不可用 | 锁态显示「未配置解锁方式」，引导去设置窗配置主密码或 Hello |
| Hello 校验取消 | 保持锁态，不报错 |
| 锁定态命令被拒绝 | 前端识别 `locked` 标记，切换到锁态而不是红条错误 |
| 保险箱文件损坏 | 复用现有 `locked_reason` 文案，并要求主密码解锁 |

## 5. 测试计划

| 层 | 用例 |
| :--- | :--- |
| `privacy.rs` | 解锁/超时/惰性判定/领域隔离/`timeout=0` 不自动锁/归一化非法值 |
| 命令门禁 | 锁定态 `query_mail_overview` 不含 `messages`；`read_mail_detail` 报锁定；`sync_mail_accounts` 不发起网络 |
| `hello.rs` | 结果枚举映射纯函数单测（`Verified`/`Canceled`/`RetriesExhausted`/`NotConfigured`）；真实调用只做手工验证 |
| 前端 | 锁定时 children 不渲染；未读显示 `—`；Hello 不可用时按钮降级；主密码表单提交后 state 清空；`visibilitychange` 超时立即锁 |
| 双态 | 桌面态锁定后抽屉态同步显示锁态（事件广播） |
| 手工 | 三档超时 × Hello / 主密码 × 桌面/抽屉；Win+L 后回来应已锁 |

## 6. 门禁

同透明度 spec 的六条（fmt / clippy / cargo test / tsc / vitest / tauri build），另加一条**手工**验证：真实 Windows Hello 弹窗与取消路径。

## 7. 非目标（第 1 期）

- 邮件头/正文加密落库（第 2 期，需 schema 迁移与解密查询）；
- 防截图（`SetWindowDisplayAffinity`）与多显示器差异；
- 卡级独立超时（第 2 期，先全局）；
- 生物识别失败次数锁定策略（交给系统 Hello）。
