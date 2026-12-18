# 全卡片统一隐私锁设计（插件 / 邮箱 / 保险箱）

- 日期：2026-12-18
- 状态：已实施（统一口径 v2）
- 前置：`docs/superpowers/specs/2026-12-18-privacy-lock-protection-scope-design.md`、`docs/handoffs/privacy-lock-architecture.md`
- 目标：**所有私密卡片共用同一套声明、状态、门控、设置与文档口径**。卡片只要具备私密属性，就自动接入宿主隐私锁；邮箱与保险箱不再走特例分支。

## 1. 统一原则

1. **一个属性来源**：所有私密卡片通过卡片类型声明 `privacy`，宿主解析成统一的 privacy domain。
2. **一个状态模型**：后端 `PrivacyState` / `PrivacySnapshot`、前端 `usePrivacyLock`、设置 `privacy.protection` 全部只认 domain key，不再区分固定字段 `vault` / `mail`。
3. **一个门控层**：`CardContent` 统一解析卡片私密属性并套 `CardPrivacyGate`；锁定时任何卡片业务组件都不挂载（包括 `MailCard`、`VaultCard`、插件 iframe、声明式 DOM）。
4. **一个设置列表**：隐私锁保护范围由隐私卡片注册表动态生成，邮箱、保险箱、插件私密卡片用同一套开关/确认/验证逻辑。
5. **后端数据门禁与 UI 门控分层**：邮件命令、保险箱命令的 backend 校验继续存在，但统一调用通用 domain 锁判定；`VaultStore` 加密与 `VaultSession` 主密码仍是独立的数据层加密会话，不属于隐私锁 UI 口径。

## 2. Privacy domain 与卡片声明

### 2.1 Domain 命名

- 插件卡片类型（含内置插件邮箱）：`plugin:<typeId>`。
  - 例：`plugin:mail`、`plugin:demo.secret-card`。
- 宿主核心卡片（非插件）：`core:<kind>`。
  - 例：`core:vault`。
- 不再使用裸 `mail` / `vault` 作为权威 domain；仅在兼容层接受旧别名：
  - `mail` → `plugin:mail`
  - `vault` → `core:vault`
- domain 字符串校验：仅接受 `vault`/`mail` 兼容别名或 `plugin:<非空>` / `core:<非空>`；未知、空、带非法字符的 domain 拒绝。

### 2.2 卡片声明

- **插件卡片**：`contributes.cardTypes[].privacy?: boolean`（缺省 false）。
  - Rust `CardTypeContribution` 增加 `#[serde(default)] pub privacy: bool`；TS `CardTypeContribution` 增加 `privacy?: boolean`；manifest 解析要求布尔值。
  - 内置插件 `builtin.mail` 的 manifest 中给 `mail` cardType 标 `privacy: true`。
- **宿主核心卡片**：`CORE_CARD_TEMPLATES` 增加可选 `privacy?: boolean`（或独立 `CARD_PRIVACY_DESCRIPTORS`），`vault` 标 `privacy: true`。
- **统一解析函数**（前端 `resolveCardPrivacy(card, plugins)`）：
  - 插件卡（`card.pluginTypeId`）：查对应插件 cardType 的 `privacy`，为 true 返回 `{ domain: "plugin:<typeId>", title: cardType.title }`；
  - 核心卡（无 pluginTypeId，按 `card.kind`）：查 CORE 模板/registry 的 `privacy`，为 true 返回 `{ domain: "core:<kind>", title }`；
  - 其他返回 null。
- 同一卡片类型的多个实例共享一个 domain，一起锁定/解锁、共享保护开关（邮箱/保险箱仍为唯一卡，天然一致）。
- 每个 domain 的显示名：使用卡片类型 title，设置页可附加插件名。

## 3. 后端改造（Rust）

### 3.1 状态模型

- `PrivacyState` 改为 `domains: BTreeMap<String, DomainState>`（或 `HashMap`），不再有 vault/mail 固定槽。
- `PrivacySnapshot` 为 domain → state 的 map（JSON 顶层直接是各个 domain key，或采用 `{ "domains": { ... } }`；实施时二选一并保持前后端一致，推荐顶层 map，减少嵌套）：
  ```json
  {
    "plugin:mail": { "enabled": true, "unlockedUntil": null, "timeoutMinutes": 5, "lastActivity": 0 },
    "core:vault": { "enabled": true, "unlockedUntil": null, "timeoutMinutes": 5, "lastActivity": 0 },
    "plugin:demo.secret-card": { "enabled": true, "unlockedUntil": null, "timeoutMinutes": 5, "lastActivity": 0 }
  }
  ```
- `PrivacyDomain` 改为字符串 domain 的薄封装：
  - `normalize(domain)` 做兼容别名转换与格式校验；
  - 任何命令不再把 domain 限定死在两个枚举值。
- 新增/调整方法：
  - `ensure_domain(domain, timeout, enabled)`；
  - `remove_domain(domain)` / `retain_domains(valid)`；
  - `set_base_protection(protection: &HashMap<String, bool>, timeout)`；
  - `lock_all()` 遍历全部 domain（disabled 仍不参与）；
  - 超时、失效、解锁、touch 逻辑全部按 domain 操作。

### 3.2 Domain 注册与同步

- 内置 domain 始终存在：`plugin:mail`、`core:vault`。
- 插件私密 cardType 从已加载插件 manifest 生成 `plugin:<typeId>` 列表。
- 同步时机：
  - 启动时：读取设置 protection map，初始化内置 domain + 插件 domain；
  - 插件安装/卸载/禁用/启用/热重载后（在 `reload_plugins_state` 或等价入口）刷新插件 domain；
  - `privacy_status` 返回前做一次轻量核对，避免事件遗漏。
- 插件卸载：移除其 domain 快照状态；`settings.privacy.protection` 中该 key 保留，重装同 typeId 时恢复偏好。
- 未知 domain 的 `privacy_set_protection` / `privacy_touch` 等调用返回明确错误。

### 3.3 设置与命令

- Rust `PrivacySettingsData.protection` 改为 `HashMap<String, bool>`，默认值 `{ "plugin:mail": true, "core:vault": true }`；读取旧 `settings.json` 时把 `mail` / `vault` 键迁移到新 key（同时兼容读取旧 key 作为 fallback）。
- `privacy_set_protection(domain, enabled)`：
  - 先 normalize domain 并校验已注册；
  - 关闭仍要求当前未锁定（锁定态返回 `请先解锁后再关闭该卡片的隐私锁`）；
  - 开启立即锁定该 domain；持久化 map 并广播 snapshot。
- 所有隐私命令（status/touch/lock/unlock Hello/master password/set_timeout/set_options）统一使用 normalize + 动态 domain map。
- `privacy_set_timeout` 对全部已注册 domain 生效。
- 数据门禁：
  - 邮箱相关命令的 `mail_privacy_locked` 改查 `plugin:mail`；
  - 保险箱命令/`VaultSession` 相关隐私判断改查 `core:vault`；`VaultStore` 加密、主密码、Hello 解锁会话逻辑本身不变；
  - 其他未来私密 domain 通过同一 `is_locked(domain)` 判定。

## 4. 前端改造

### 4.1 类型与 hook

- `src/shared/types.ts`：
  - `CardTypeContribution.privacy?: boolean`；
  - `PrivacySnapshot = Record<string, PrivacyDomainState>`（name 仍保留）；`PrivacyDomainState.enabled` 不变；
  - `PrivacySettings.protection?: Record<string, boolean>`；
  - 新增 `CardPrivacyDescriptor` 类型 `{ domain: string; title: string }`。
- `src/shared/ipc.ts`：`emptyPrivacySnapshot` 返回含默认 domain 的可预览空快照；`privacySetProtection` 等接受 string domain；无 Tauri fallback 与真实返回结构一致。
- `src/shared/usePrivacyLock.ts`：
  - 直接按 `snapshot[domain]` 查；缺失 fail-closed（锁定）；
  - `enabled === false` 视为未锁；
  - 倒计时/到期刷新沿用同一 state。
- 新增 `src/shared/cardPrivacy.ts`：
  - `resolveCardPrivacy(card, plugins)`；
  - `listPrivateCardTypes(plugins)` 返回核心 + 插件所有私密卡描述，供设置页使用；
  - 兼容旧 domain 别名（读取设置时）。

### 4.2 统一门控 `CardPrivacyGate`

- 放置位置：`CardContent` 渲染最外层；先解析描述符，命中私密卡则用 `CardPrivacyGate` 包住实际卡片组件。
- 门控行为：
  - 使用 `usePrivacyLock(descriptor.domain)`；
  - **锁定时**：
    - 不挂载任何卡片业务组件：`MailCard`、`VaultCard`、`PluginCardHost`（含 iframe）、`DeclarativeCardHost` 都不渲染；
    - 渲染共享的锁定外壳：使用与卡片一致的 `resolveCardPresentation` / `CardShell` 参数（shell、compact、shaped、hitShape、dragMode、resizable），保留标题与宿主外壳操作；
    - 正文渲染统一 `PrivacyLockOverlay`；
    - 隐藏卡片类型专属的 header 操作/设置入口；外壳通用菜单保留；
    - 这样邮箱不会在锁定态轮询/同步/显示未读，插件 iframe 不会运行，保险箱不会发起条目读取。
  - **解锁后**：挂载原卡片组件，行为与未加隐私属性时一致。
- 现有特例清理：
  - `MailCard.tsx`：移除 `usePrivacyLock("mail")` / `PrivacyLockOverlay` / `privacy.locked` 的 UI 分支；后端 `overview.locked` 保留为防御性数据状态或同步移除（实施时按现有测试确认），业务数据逻辑不改；
  - `VaultCard.tsx`：移除隐私锁 `usePrivacyLock` / `PrivacyLockOverlay` 分支；保留 `VaultSession` 的 `locked`（真正的主密码加密会话）表单与逻辑；
  - `PluginCardHost` / `DeclarativeCardHost`：不再自己处理隐私锁，统一由外层 gate 负责（避免双重锁）。
- 注意保留各主题的紧凑/异形卡片外观：锁定外壳必须复用卡片原始的 presentation，不能用默认矩形壳。

### 4.3 设置页

- 「隐私与安全 → 隐私锁保护范围」列表改为动态渲染：
  - 来源：`listPrivateCardTypes(plugins)`，即核心 `vault`、插件 `mail`、所有 `privacy: true` 的插件卡片；
  - 每条显示：卡片 title（需要时加插件名）、`domain` 可作 data 属性；开关读写 `settings.privacy.protection?.[domain] ?? true`；
  - 关闭/开启弹窗、Hello/主密码回退、锁定态后端拒绝、广播刷新全部复用现有逻辑，并适用于所有卡片；
  - 关闭提示按 domain 给出通用说明；邮箱额外提示 `data.db` 明文，保险箱额外提示 `VaultStore` 加密；其他插件卡提示插件自行存储的数据不受宿主自动加密。
- 不再硬编码邮箱/保险箱两行，避免两套口径。

### 4.4 性能约束：隐私状态必须单例共享

现有 `usePrivacyLock` 是每挂载一个私密卡片就各自拉一次 `privacy_status`、各自注册一个 `state:privacy-updated` 监听、各自注册 `visibilitychange` 监听和到期定时器。统一门控后若每个私密卡片仍这样调用，私密卡片数为 N 时会出现：

- 每个窗口挂载时 N 次 `privacy_status` IPC；
- 每次窗口重新可见时 N 次 `privacy_status` IPC；
- 每次隐私广播 N 次 listener 回调与 N 份 snapshot 拷贝；
- N 个到期定时器。

因此前端改为**每个 WebView 窗口一个隐私状态单例（Provider/Store）**：

- 窗口启动时只拉一次 `privacy_status`，只注册一个 `state:privacy-updated` 监听和一个 `visibilitychange` 监听；
- 用一个全局下一次到期定时器（或由单例统一管理的按 domain 定时器），不按卡片实例创建；
- `CardPrivacyGate` 通过 selector 只订阅所属 domain 的 slice（优先 `useSyncExternalStore`，或 context + memo selector），任一 domain 解锁/加锁只重渲染该 domain 的卡片；
- 卡片隐私注册表（`buildCardPrivacyRegistry(plugins)`）在插件列表变化时用 `useMemo` 构建 `Map<typeId, CardPrivacyDescriptor>`，`resolveCardPrivacy` 为 O(1) 查找；设置页列表同样 memo；
- 后端 snapshot 只在状态变更时广播；`lock_all` 等操作若实际无变化可跳过广播（可选优化）；
- plugin domain 同步放在启动和插件清单变化时，不在 `privacy_status` 中每次全量扫描插件（如保留兜底核对，需按插件版本/数量缓存）。

这样隐私锁的运行时开销基本为：每个窗口 1 个监听器 + 少量内存 map + 锁态变化时一次性广播；不会随私密卡片数量线性放大 IPC 与监听器。

## 5. 迁移与兼容

- 旧 domain → 新 domain：
  - `mail` → `plugin:mail`
  - `vault` → `core:vault`
- 设置迁移：读取旧的 `protection.mail` / `protection.vault` 自动映射到新 key（保留旧 key 的 fallback，保存时写新 key）；后续新 domain 缺失按 true。
- 快照结构变化（固定两字段 → 顶层 map）前后端同步切换；旧测试夹具改为动态 map。
- 已安装但没有 `privacy` 字段的插件：行为完全不变。
- 内置 `builtin.mail` 的 manifest 声明 `privacy: true`；`vault` 由核心模板声明；其他核心卡片/插件默认不声明。
- 插件升级新增 `privacy: true`：下次同步后自动注册 domain 并锁定；插件移除该字段/卸载后对应 domain 从快照消失，保护设置偏好保留。

## 6. 文档与测试

### 6.1 文档

- `docs/EXTENSION-GUIDE.md` 新增「私密卡片」章节：
  - `contributes.cardTypes[].privacy: true` 示例；
  - 宿主统一保证：锁定时不挂载插件 iframe/声明式 DOM、统一 Hello/主密码/超时/失焦锁/保护范围开关；
  - 插件数据（`pluginConfig`、插件目录、网络）的落盘加密不由宿主自动保证，后续如需加密使用宿主受控存储 API。
- 更新 README、ARCHITECTURE、本轮隐私锁保护范围设计文档，统一 domain 名称与“所有私密卡片同一套设计”的描述。

### 6.2 测试

- Rust：
  - manifest `privacy` 字段解析/类型错误；
  - 动态 domain 注册、同步、卸载清理、别名迁移；
  - `privacy_set_protection` 校验、锁定态拒绝、持久化 map；
  - 邮箱/保险箱隐私门禁改用新 domain 后回归通过；
  - 共享 `lock_all`、超时、disabled、snapshot。
- 前端：
  - `resolveCardPrivacy` / `listPrivateCardTypes`；
  - 隐私 store：同一窗口挂载 N 个私密卡只触发 1 次 `privacy_status`、1 个监听、1 次可见性回读；单 domain 变化只重渲染对应卡片；
  - 邮箱、保险箱、插件卡锁定时 CardContent 不挂载业务组件、显示统一锁态与外壳；解锁后恢复；
  - 紧凑/异形卡锁定外壳 presentation 一致；
  - 设置页动态列出邮箱/保险箱/私密插件卡，开关/验证/持久化一致；
  - 旧 `mail`/`vault` 设置迁移；
  - 现有 mail/vault 测试更新后全绿。

## 7. 工作量与风险

- 后端动态 domain + 插件同步 + 设置迁移：约 1.5 天
- 前端统一 registry + `CardPrivacyGate` + 设置动态列表：约 1 天
- 邮箱/保险箱迁移（移除专用隐私 UI、回归 compact/shaped 外观）：约 0.5~1 天
- 文档、插件契约、完整测试回归：约 0.5~1 天
- 合计约 3.5~4 天，约 800~1000 行（含测试与文档）。
- 主要风险：邮箱/保险箱有多种主题/紧凑形态，锁定外壳需要与解锁态一致；`MailCard` 内部存在未读脱敏与 `overview.locked` 防御分支，迁移时需逐项回归。

## 8. 非目标

- 不实现插件自存数据的落盘加密（`pluginConfig`、插件目录、网络数据）。
- 不改变 `VaultStore` 加密与 `VaultSession` 主密码会话；它属于数据加密层，不是隐私锁门控。
- 不允许插件自定义解锁 UI 或绕过宿主隐私门控。
- 不迁移主题、卡片外观插件等非卡片扩展。
