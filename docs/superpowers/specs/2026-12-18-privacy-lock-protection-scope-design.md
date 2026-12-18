# 隐私锁保护范围（部分卡片不加锁）设计

- 日期：2026-12-18
- 状态：已实施
- 后续（2026-12-18 统一口径）：domain 已统一为 `plugin:mail` / `core:vault` / `plugin:<typeId>`，`PrivacySnapshot` 改为动态 map，邮箱与保险箱也统一走 `CardContent` 外层 `PrivateCardGate`；详见 `2026-12-18-plugin-card-privacy-design.md`。旧 `mail` / `vault` key 作为兼容别名迁移。
- 关联：`docs/handoffs/privacy-lock-architecture.md`、`docs/designs/privacy-lock-settings-mockup.png`、`docs/designs/privacy-lock-disable-confirm-mockup.png`

## 目标

允许用户按卡片（宿主隐私 domain）关闭隐私锁，例如邮箱聚合不再需要解锁即可查看；加锁能力仍由宿主统一提供，卡片不自行加密。

## 配置模型

- 粒度：宿主隐私 domain（当前 `mail` / `vault`），设置页按卡片名展示（邮箱聚合、密钥保险箱）；不按 cardId，后端不感知卡片概念。
- 入口：设置 → 隐私与安全 → 隐私锁保护范围，每个领域一个「隐私锁」开关，默认开启。
- 持久化：`DockSettings.privacy.protection: { vault: boolean; mail: boolean }`，缺省/旧配置按 `true` 处理；Rust `PrivacySettingsData.protection` 同构并通过 `#[serde(default)]` 兼容旧 settings.json。
- 后端状态：`DomainState.enabled` 随 `PrivacySnapshot` 下发。

## 行为规则

- `enabled = false`：
  - `PrivacyState::is_locked` 恒为 false；`PrivacyDomainState.enabled=false` 时前端 `isDomainLocked` 也恒为 false；
  - 卡片不渲染锁态遮罩、启动/切回窗口/点击都直接可用；
  - 自动锁超时、失焦即锁（`privacy_lock_all`）不作用于该领域；
  - 后端既有邮箱命令门禁（`mail_privacy_locked` / `ensure_mail_unlocked`）与保险箱 `VaultSession` 门禁通过统一状态自动放行；
  - 启动时按保存的 protection 配置调用 `set_base_protection`。
- 切换规则：
  - 关闭一个当前处于锁定状态的领域：前端先要求 Windows Hello 验证（不可用/失败回退主密码输入），验证成功后调用 `privacy_set_protection(domain, false)`；后端也兜底拒绝在锁定态直接关闭（`请先解锁后再关闭该卡片的隐私锁`）。
  - 关闭一个当前已解锁的领域：确认弹窗直接关闭保护。
  - 重新开启保护：立即把该领域置为锁定状态（清空 `unlocked_until`）并广播 `state:privacy-updated`，已挂载正文立即卸载。
- 安全边界：关闭邮箱隐私锁后邮件主题/正文/附件信息仍明文保存在 `data.db`；保险箱条目仍由宿主 `VaultStore` 加密（配置主密码时 `VaultSession` 仍需主密码）。

## 涉及文件

- Rust：`src-tauri/src/storage/privacy.rs`（`enabled`、`set_protection`、`set_base_protection`、`is_unlocked/lock/touch` 适配）、`src-tauri/src/commands.rs`（`PrivacySettingsData.protection`、`privacy_set_protection` 命令、`privacy_set_options` 修正为广播真实快照）、`src-tauri/src/lib.rs`（启动应用 protection、注册命令）。
- 前端：`src/shared/types.ts`、`src/shared/themeEngine.ts`、`src/shared/ipc.ts`（`privacySetProtection`）、`src/shared/usePrivacyLock.ts`（`enabled=false` 视为未锁）、`src/windows/SettingsApp.tsx`（保护范围区块 + 关闭确认/验证弹窗）。
- 测试：`src/__tests__/privacyLock.test.tsx`、`src/__tests__/drawerAndSettings.test.tsx`、`src-tauri/src/storage/privacy.rs` 单测。

## 验证

- `npx tsc --noEmit` 通过。
- `npx vitest run` 66 文件 / 611 测试通过。
- `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings` 通过；`cargo test --lib` 348 passed / 0 failed / 4 ignored。
