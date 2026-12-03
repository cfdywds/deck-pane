# 实施计划：卡片透明度 + 私密卡片自动锁

- 日期：2026-12-03
- 依据规格：`docs/superpowers/specs/2026-12-03-card-opacity-design.md`、`docs/superpowers/specs/2026-12-03-privacy-lock-design.md`
- 前置：扩展卡统一为插件交付（已完成，见 `plugins/builtin.mail` 与 `docs/EXTENSION-GUIDE.md`）

## 交付顺序与提交点

每个阶段独立可回退：跑完门禁→单独提交→再进入下一阶段。

| 阶段 | 内容 | 提交信息（建议） |
| :--- | :--- | :--- |
| P0（已完成） | 邮箱聚合迁为 `builtin.mail` 原生渲染插件 + 唯一卡片 + README/扩展规范 | `feat(plugin): 邮箱聚合迁为原生渲染插件` |
| P1 | 全局透明度：令牌乘法 + 全量迁移硬编码表面 + 设置滑块 + 守卫测试 | `feat(theme): 卡片全局透明度` |
| P2 | 隐私锁：`PrivacyState` + 命令门禁 + `PrivacyLockOverlay` + Windows Hello | `feat(privacy): 私密卡片自动锁` |

## P1 · 全局透明度

1. **令牌拆分**（`src/shared/themeEngine.ts` + `src/index.css`）
   - `splitColorToken(value)`：支持 rgba / rgb 空格语法 / #rgb / #rrggbb / #rrggbbaa，失败回退白 + 1；
   - `normalizeSurfaceTokens(tokens)`：把旧 `--td-card-bg` 等 rgba 拆成 `-rgb` + `-base-alpha`；
   - `applyThemeTokens(tokens, { alpha })` 只额外写 `--td-alpha`；
   - CSS 定义 `.td-surface` / `.td-surface-item` / `.td-surface-hover` / `.td-border-soft` / `.td-input-surface` / `.td-modal-surface`。
2. **迁移硬编码**：`bg-[var(--td-card-bg)]` → `td-surface`；`bg-[var(--td-item-bg)]` → `td-surface-item`；`bg-white/xx` → `td-input-surface`；`bg-black/xx`（hover/次要底）→ `td-surface-hover`；`border-white/xx` → `td-border-soft`。涉及 CardShell、ContainerCard、FolderMirrorCard、NotesCard、VaultCard、MailCard、BuiltinPluginCards、AddEntryPopover、CardGalleryModal、EdgeDrawerBar、EntryRow、两个 App。
3. **设置**：`DockSettings.cardOpacity`（0.35–1，默认 1）+ `normalizeCardOpacity`；设置窗「主题与外观」加滑块与实时预览。
4. **对比度兜底**：`--td-alpha < 0.55` 时卡片正文根节点加 `.td-alpha-contrast`。
5. **守卫**：`src/__tests__/styleGuard.test.ts` 扫描组件源码禁止硬编码表面类。
6. **测试**：颜色解析、令牌兼容、`cardOpacity` 归一化、`CardShell` 带 `td-surface`、低 alpha 加对比类、守卫用例。
7. **手工**：3 主题 × 0.35/0.7/1 × 桌面/抽屉。

## P2 · 私密卡片自动锁

1. **后端状态机**：`src-tauri/src/storage/privacy.rs`
   - `PrivacyState { vault, mail }`，`DomainState { unlocked_until, timeout_minutes, last_activity }`；
   - 惰性过期（读取时按 `last_activity + timeout` 判定，零轮询）；
   - `snapshot / touch / lock / unlock / set_timeout`，含超时归一化与领域隔离。
2. **命令**：`privacy_status` / `privacy_touch` / `privacy_lock` / `privacy_unlock` / `privacy_set_timeout`，注册到 `lib.rs`，变更广播 `state:privacy-updated`。
3. **门禁**：`query_mail_overview`（锁定返回空快照）、`read_mail_detail`、`sync_mail_accounts`、`set_mail_seen`；保险箱沿用现有 `VaultSession` 锁定语义，锁定时清空内存条目。
4. **Windows Hello**：`src-tauri/src/win32/hello.rs`，`windows` 特性补 `Security_Credentials_UI` + `Foundation` + `Win32_System_WinRT`；`availability()` + `request_verification(hwnd, message)`，结果枚举映射；`spawn_blocking` 中调用。
5. **前端**：`PrivacyLockOverlay`（保留标题、正文不挂载、锁图标 + Hello 主按钮 + 主密码次入口 + 「立即锁定」）；VaultCard / MailCard 接入；`visibilitychange` 超时即锁。
6. **设置**：`DockSettings.privacy { autoLockMinutes, lockOnBlur, helloEnabled }`，设置窗新增「隐私与安全」分区。
7. **测试**：状态机（解锁/超时/隔离/0 关闭/非法值）、命令门禁、Hello 结果映射、遮罩不渲染子内容、未读显示 `—`、降级按钮；手工验证 Win+L 与真实 Hello 弹窗。

## 风险与对策

| 风险 | 对策 |
| :--- | :--- |
| 透明度迁移遗漏导致局部不透明 | 守卫测试 + 逐文件清单 + 手工六宫格 |
| 低 alpha 下文字不可读 | 0.55 阈值加文字阴影；预览条直接暴露对比度问题 |
| 隐私锁被绕过 | 后端惰性判定为唯一真相，前端遮罩只是表现层 |
| Hello 在部分设备不可用 | `availability()` 预检 + 主密码兜底 + 明确文案 |
| 锁屏后仍处解锁态 | `visibilitychange` / `blur` 触发即时 lock，并以后端过期兜底 |

## 验收

- 六道门禁全绿（fmt / clippy / cargo test / tsc / vitest / tauri build）；
- 手工清单：三主题透明度、Win+L 回来自动锁、Hello 取消与降级、锁定时邮件列表不可见且未读显示 `—`。
