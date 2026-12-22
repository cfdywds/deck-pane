# Deck Pane AI 能力（一期）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 Deck Pane 落地一期 AI 助手体系：极薄宿主 AI 底座（`src-tauri/src/ai/`）、默认启用的原生对话卡片 `bundled-plugins/builtin.ai`、懒创建全局悬浮 Command Bar（`Ctrl+Alt+Space`）、设置中心「AI」页签（含模型自动拉取与独立敏感数据授权矩阵）、邮件读取风险加固，以及插件市场安装后即时广播 `state:settings-updated`。

**Architecture:** 采用方案 C（混合分层）：所有模型鉴权、DPAPI 密钥存储、SSE 流代理、上下文裁剪/滚动摘要、敏感数据授权过滤、风险确认闸门与 SQLite 会话历史全部收敛在宿主 Rust 模块 `src-tauri/src/ai/`；`builtin.ai` 作为独立原生渲染内置插件挂接 `AiChatCard.tsx`；Command Bar 为按需懒创建的独立轻量窗口，默认使用 `ephemeral = 1` 临时会话并支持一键续聊到桌面 AI 卡片。

**Tech Stack:** Rust / Tauri 2.2 / `reqwest` (`native-tls`, `json`, `stream`, `socks`) / `rusqlite` (`deck-pane.db`) / `tokio::sync::{watch, oneshot}` / Windows DPAPI (`storage::vault`) / React 19 / TypeScript / `react-markdown` + `remark-gfm` / Vitest / Tailwind v4 (`--td-*` tokens)。

## Global Constraints

- **单文件体积**（`AGENTS.md`）：新建源码文件 `.rs` / `.ts` / `.tsx` 控制在 **600 行以内**，严禁初始超过 **1,000 行**；禁止向 `SettingsApp.tsx`、`BuiltinPluginCards.tsx`、`commands/mod.rs` 堆叠大段逻辑，仅保留极简接线。
- **表名前缀隔离**：新增 SQLite 表全部落入 `state.paths.db_file`（`deck-pane.db`），统一使用 `ai_` 前缀：`ai_providers`、`ai_sessions`、`ai_messages`。
- **安全与敏感信息红线**：
  - `vault` 永久硬封禁（五层既有拦截 + AI `tools.rs` 二次剔除 `disabledByPolicy` / `vault.*`），无开关。
  - API Key 仅存 DPAPI 加密文件 `<data_dir>/ai_secrets.enc`，IPC 永不回显明文（只返回 `hasKey: boolean`），日志/Trace/测试/文档严禁真实凭据，统一使用 `<YOUR_API_KEY>`。
  - `mail` / `clipboard-history` / 其他 `privacy: true` 插件卡采用与「隐私锁」解耦的 3 态授权（`deny` / `confirm` / `allow`）；云端默认 `confirm`，本地 Ollama 默认 `allow`；`destructive` / `sensitive` 高危动作（删除/清空/`commands.run`/`mail.send`）**即使本地 Ollama 也强制确认**。
  - `mail.list_messages` / `mail.list_drafts` / `mail.get_message` 风险升为 `sensitive`，返回值包裹 `<untrusted_external_data source="mail">...</untrusted_external_data>`。
  - 复用 `storage::vault::{dpapi_protect, dpapi_unprotect}`（提升为 `pub(crate)`），任何新增 `unsafe` 上方必须附中文 `// SAFETY:` 注释。
- **前端样式与交互红线**：
  - 禁止 `backdrop-blur-xl` / `backdrop-blur-2xl` 与硬编码表面色，统一使用 `td-surface`、`td-surface-item`、`td-border-soft`、`td-backdrop`、`--td-*`，保证 `src/__tests__/styleGuard.test.ts` 通过。
  - 桌面端模态与 Command Bar 根节点声明 `data-hit-region="modal"`。
  - `AiChatCard` 使用 `useCardPreview()` 判断只读预览态（禁止直接判断 `isEmbedded`）。
  - Markdown 使用 `react-markdown` + `remark-gfm`，严禁 `rehype-raw` / `dangerouslySetInnerHTML`。
- **协作规范**：代码注释默认使用中文；未获用户明确要求禁止擅自执行 `git commit`（本计划末尾验证全绿后向用户汇报再按需提交）。

## File Map

| 动作 | 文件路径 | 职责（目标 ≤ 600 行） |
| --- | --- | --- |
| Modify | `src-tauri/Cargo.toml` | 为 `reqwest` 启用 `"stream"` 特性 |
| Modify | `src-tauri/src/storage/vault.rs` | 将 `dpapi_protect` / `dpapi_unprotect` 提升为 `pub(crate)` |
| Modify | `src-tauri/src/commands/plugins_market.rs` | 安装成功后广播 `state:settings-updated` |
| Modify | `bundled-plugins/builtin.mail/manifest.json` | 将 `mail.list_messages` / `mail.list_drafts` / `mail.get_message` 的 `risk` 升为 `"sensitive"` |
| Create | `src-tauri/src/ai/mod.rs` | 模块导出与 `AiRuntime`（取消表 `watch::Sender<bool>` + 待确认表 `oneshot::Sender<bool>`） |
| Create | `src-tauri/src/ai/types.rs` | 所有 AI 配置、Provider、会话、消息、流事件与确认请求结构 |
| Create | `src-tauri/src/ai/secrets.rs` | 基于 DPAPI 的 `ai_secrets.enc` 读写（`set_key` / `get_key` / `has_key` / `remove_key`） |
| Create | `src-tauri/src/ai/store.rs` | SQLite `ai_providers` / `ai_sessions` / `ai_messages` CRUD 与迁移、临时会话清理 |
| Create | `src-tauri/src/ai/context.rs` | Token 估算器、1 级旧工具输出裁剪、2 级 75% 滚动摘要拼接、闲置/跨天新会话判定 |
| Create | `src-tauri/src/ai/tools.rs` | 总线能力 → Tool JSON Schema、过滤 `vault` / `folder_mirror`、敏感数据 3 态授权判定、不可信邮件包裹、多实例清单、`deck_describe_card` 双段发现 |
| Create | `src-tauri/src/ai/providers.rs` | 4 类 Provider（OpenAI 兼容 / Anthropic / Gemini / Ollama）代理构建、连接测试、模型拉取 + 缓存过滤 + 默认 `contextWindow` 推断、SSE/流式解析 |
| Create | `src-tauri/src/ai/orchestrator.rs` | 单轮 Agent Loop（`MAX_TOOL_ROUNDS = 8`）、风险确认挂起（120s 超时拒）、流式取消、摘要压缩与交接新会话 |
| Create | `src-tauri/src/commands/ai.rs` | AI 全量 Tauri IPC 命令与 `command_bar_show` / `command_bar_hide` / `ai_continue_in_card` |
| Modify | `src-tauri/src/commands/mod.rs` | `AppState` 挂载 `ai_runtime`、`DockSettingsData` 增 `ai` 字段、默认 `enabled_plugins` 含 `"builtin.ai"`、`pub use ai::*` |
| Modify | `src-tauri/src/lib.rs` | 注册 `pub mod ai;`、启动时迁移补全 `builtin.ai`、注册 AI IPC 命令与 `ToggleCommandBar` 热键分发 |
| Modify | `src-tauri/src/win32/hotkeys.rs` | `HotkeyConfig` / `HotkeyAction` 新增 `toggle_command_bar`（默认 `Ctrl+Alt+Space`） |
| Create | `bundled-plugins/builtin.ai/manifest.json` | 原生渲染 AI 助手内置插件声明（`typeId: "ai-assistant"`, `unique: true`） |
| Modify | `package.json` | 安装 `react-markdown` 与 `remark-gfm` |
| Create | `src/shared/aiIpc.ts` | 前端 AI 类型与 Tauri `invoke` / `listen` 强类型封装 |
| Create | `src/components/AiMarkdown.tsx` | 基于 `react-markdown` + `remark-gfm` 的主题化安全 Markdown 渲染器（含代码块复制按钮） |
| Create | `src/components/AiConfirmBar.tsx` | 内嵌风险确认条（展示动作、目标、参数预览、云端/本地标签、允许/拒绝） |
| Create | `src/components/AiMessageItem.tsx` | 单条消息渲染（用户/助手/折叠工具步骤标签/确认条） |
| Create | `src/components/AiChatCard.tsx` | `ai-assistant` 桌面/抽屉卡片 UI（会话下拉、水位指示、压缩/交接、预设按钮、首次引导态） |
| Create | `src/components/AiSettingsPanel.tsx` | 设置中心「AI」页签（Provider CRUD、失焦/按钮拉取模型、可搜索手填 Combobox、独立敏感数据 3 态授权、`vault` 只读禁项、清理历史） |
| Modify | `src/windows/SettingsApp.tsx` | 仅增加「AI」导航项与一行 `<AiSettingsPanel />` 挂载 |
| Create | `command-bar.html` + `src/windows/CommandBarApp.tsx` + `src/command-bar-main.tsx` | 懒创建居中无边框 Command Bar 独立窗口 |
| Modify | `vite.config.ts` | 注册 `command-bar.html` 多页入口 |
| Modify | `src/components/BuiltinPluginCards.tsx` | 仅一行分发：`typeId === "ai-assistant"` → `<AiChatCard />` |

---

### Task 1: 基础设施前置准备（DPAPI 复用、邮件风险加固、插件安装广播、`reqwest` stream）

**Files:**
- Modify: `src-tauri/Cargo.toml:26-28`
- Modify: `src-tauri/src/storage/vault.rs:227-271`
- Modify: `src-tauri/src/commands/plugins_market.rs:250-272`
- Modify: `bundled-plugins/builtin.mail/manifest.json:60-108`
- Test: `src-tauri/src/bus/registry.rs` (tests) & `src-tauri/src/commands/tests.rs`

**Interfaces:**
- Produces:
  - `pub(crate) fn dpapi_protect(data: &[u8]) -> Result<Vec<u8>, String>`
  - `pub(crate) fn dpapi_unprotect(data: &[u8]) -> Result<Vec<u8>, String>`
  - `plugin_market_install` 保存设置后发射 `"state:settings-updated"` 事件，载荷为更新后的 `&settings`
  - `builtin.mail` 中 `mail.list_messages`、`mail.get_message`、`mail.list_drafts` 的 `risk` 为 `"sensitive"`

- [ ] **Step 1: 检查并编写 `builtin.mail` 风险级别断言测试**

在 `src-tauri/src/bus/registry.rs` 测试模块末尾增加：

```rust
#[test]
fn mail_read_body_and_lists_require_sensitive_risk() {
    let raw = std::fs::read_to_string("../bundled-plugins/builtin.mail/manifest.json")
        .expect("读取 builtin.mail manifest");
    let manifest = parse_and_validate_manifest(&raw).expect("校验 builtin.mail manifest");
    let apis = &manifest.contributes.card_types[0]
        .bus_contract
        .as_ref()
        .expect("mail busContract")
        .apis;
    for id in ["mail.list_messages", "mail.get_message", "mail.list_drafts"] {
        let api = apis.iter().find(|a| a.id == id).expect(id);
        assert_eq!(api.risk.as_deref(), Some("sensitive"), "{id} 必须标记为 sensitive");
    }
}
```

- [ ] **Step 2: 运行测试验证其按预期失败**

Run: `cargo test --manifest-path src-tauri/Cargo.toml mail_read_body_and_lists_require_sensitive_risk`
Expected: FAIL（当前 `risk` 为 `"read"`）

- [ ] **Step 3: 实施 4 处最小改动**

1. `src-tauri/Cargo.toml`：给 `reqwest` 加上 `"stream"` 特性：
```toml
reqwest = { version = "0.12", default-features = false, features = ["native-tls", "json", "blocking", "socks", "stream"] }
```
2. `src-tauri/src/storage/vault.rs`：将 `windows` 与 `not(windows)` 两套 `dpapi_protect` / `dpapi_unprotect` 的可见性改为 `pub(crate)`（保留原有 `// SAFETY:` 或补齐说明）。
3. `src-tauri/src/commands/plugins_market.rs`：在 `save_settings_to_paths(&state.paths, &settings)?;` 成功后立即补发：
```rust
let _ = app.emit("state:settings-updated", &settings);
```
（先读取 `plugins_market.rs:248-275` 确认 `app` 参数名及作用域，若当前无 `app` 句柄则按已有命令签名补全。）
4. `bundled-plugins/builtin.mail/manifest.json`：将 `mail.list_messages`、`mail.get_message`、`mail.list_drafts` 三处的 `"risk": "read"` 改为 `"risk": "sensitive"`。

- [ ] **Step 4: 验证单测与编译**

Run: `cargo test --manifest-path src-tauri/Cargo.toml mail_read_body_and_lists_require_sensitive_risk`
Expected: PASS

---

### Task 2: `src-tauri/src/ai/` 基础类型、DPAPI 密钥存储与运行时状态

**Files:**
- Create: `src-tauri/src/ai/mod.rs`
- Create: `src-tauri/src/ai/types.rs`
- Create: `src-tauri/src/ai/secrets.rs`

**Interfaces:**
- Produces:
  - `AiRuntime`（`cancel_stream(&self, request_id: &str)`、`register_stream`、`unregister_stream`、`register_confirm`、`resolve_confirm`）
  - `AiProviderKind`（`OpenAiCompatible` | `Anthropic` | `Gemini` | `Ollama`）
  - `SensitiveAccessPolicy`（`Deny` | `Confirm` | `Allow`）
  - `AiSettings`、`AiProviderConfig`、`AiProviderSummary`（无 `apiKey` 字段，仅 `hasKey: bool`）、`AiModelInfo`、`AiSession`、`AiMessage`、`AiStreamEvent`、`AiConfirmRequest`
  - `AiSecretsStore::new(path: PathBuf)`：`set_key`、`get_key`、`has_key`、`remove_key`（原子写入 `ai_secrets.enc`，复用 `vault::dpapi_protect` / `vault::dpapi_unprotect`）

- [ ] **Step 1: 编写 `types.rs`、`mod.rs` 与 `secrets.rs`（含单元测试）**

`secrets.rs` 核心约束：
- 存储 JSON map `BTreeMap<String, String>` 经 `serde_json::to_vec` → `dpapi_protect` → 临时文件写入 + rename 原子落盘到 `state.paths.root.join("ai_secrets.enc")`；
- `Debug` 实现严禁打印密钥内容，仅打印数量；
- 单元测试覆盖：写入 → 重新加载 → 读取一致、`has_key` 正确、`remove_key` 生效、落盘文件不含明文 `<YOUR_API_KEY>`（Windows 平台断言）。
- `mod.rs` 使用 `tokio::sync::watch::Sender<bool>` 管理流取消，用 `tokio::sync::oneshot::Sender<bool>` 管理高危调用挂起确认。

- [ ] **Step 2: 临时在 `src-tauri/src/lib.rs` 声明 `pub mod ai;` 并跑测试**

Run: `cargo test --manifest-path src-tauri/Cargo.toml ai::secrets`
Expected: PASS

---

### Task 3: SQLite 会话持久化（`src-tauri/src/ai/store.rs`）

**Files:**
- Create: `src-tauri/src/ai/store.rs`

**Interfaces:**
- Consumes: `crate::ai::types::{AiProviderConfig, AiModelInfo, AiSession, AiMessage}`
- Produces: `AiStore`（操作 `state.paths.db_file` 中的 `ai_providers`、`ai_sessions`、`ai_messages`）：
  - `init_schema(conn: &Connection) -> Result<(), String>`
  - `list_providers` / `get_provider` / `upsert_provider` / `delete_provider` / `update_provider_models_cache`
  - `list_sessions(include_ephemeral: bool)` / `get_session` / `create_session(title, ephemeral)` / `update_session_title` / `update_session_summary(session_id, summary, summary_upto_seq)` / `promote_session_from_ephemeral(session_id)` / `delete_session`
  - `clear_ephemeral_sessions(keep_latest: usize) -> Result<usize, String>`
  - `clear_all_sessions() -> Result<usize, String>`
  - `append_message(session_id, role, content, tool_calls_json, tool_call_id, token_est) -> Result<AiMessage, String>`
  - `list_messages(session_id) -> Result<Vec<AiMessage>, String>`

- [ ] **Step 1: 实现 `store.rs` 与完整表结构测试**

使用独立 `Connection::open(&db_path)` + `WAL` / `busy_timeout(5000)`，与 `mail_db.rs` / `clipboard_db.rs` 风格保持一致；建表均用 `CREATE TABLE IF NOT EXISTS` 且所有表名均以 `ai_` 开头。测试使用临时目录 DB，断言：
- Provider CRUD 与 `models_cache_json` 更新；
- Session 创建、归档临时会话（`keep_latest = 20` 仅删更早的 `ephemeral = 1`，保留全部 `ephemeral = 0`）；
- `clear_all_sessions` 删除会话与消息但保留 `ai_providers`；
- `promote_session_from_ephemeral` 将临时会话转为正式会话（供 Command Bar 续聊）。

- [ ] **Step 2: 运行测试验证通过**

Run: `cargo test --manifest-path src-tauri/Cargo.toml ai::store`
Expected: PASS

---

### Task 4: 上下文管理引擎（`src-tauri/src/ai/context.rs`）

**Files:**
- Create: `src-tauri/src/ai/context.rs`

**Interfaces:**
- Consumes: `AiMessage`, `AiSession`, `AiSettings`
- Produces:
  - `estimate_tokens(text: &str) -> usize`（中文约 1.5 token/字，ASCII 约 0.25 token/字符）
  - `estimate_context_usage(system_prompt: &str, session: &AiSession, messages: &[AiMessage], context_window: usize) -> ContextUsage`（含 `usedTokens`, `contextWindow`, `ratio`）
  - `prune_old_tool_outputs(messages: &[AiMessage], keep_recent_user_turns: usize, max_chars: usize) -> Vec<AiMessage>`（**仅生成发送副本，不改原始数组**；超出 `max_chars` 且早于最近 2 轮的 `tool` 消息替换为 `{"_pruned":true,"summary":"..."}`）
  - `should_auto_compact(usage: &ContextUsage, threshold_pct: u8) -> bool`（`threshold_pct == 0` 表示关闭）
  - `should_start_new_session(last_updated_ms: i64, now_ms: i64, idle_minutes: u32) -> bool`（闲置 ≥ `idle_minutes` 或跨自然日返回 `true`）
  - `build_summary_prompt(existing_summary: Option<&str>, slice: &[AiMessage]) -> String`（输出固定三段结构：**「用户偏好与约束 / 已执行的卡片操作 / 待办与未完成事项」**）

- [ ] **Step 1: 编写 `context.rs` 与边界单元测试**

单元测试必须覆盖：
1. `prune_old_tool_outputs`：3 轮工具返回时，仅最近 2 轮保持原样，第 1 轮长 JSON 被裁剪且原切片未被修改；
2. `should_auto_compact`：74% → `false`，75% → `true`，阈值为 0 → `false`；
3. `should_start_new_session`：同日 119 分钟 → `false`，同日 121 分钟 → `true`，跨自然日即使只隔 10 分钟 → `true`。

- [ ] **Step 2: 运行测试验证通过**

Run: `cargo test --manifest-path src-tauri/Cargo.toml ai::context`
Expected: PASS

---

### Task 5: 总线 Tool 桥接与安全过滤（`src-tauri/src/ai/tools.rs`）

**Files:**
- Create: `src-tauri/src/ai/tools.rs`

**Interfaces:**
- Consumes: `crate::bus::contract::{CardCapabilitySummary, CardCapabilityDetail}`, `AiProviderKind`, `AiSettings`, `OnlineCardInstance`
- Produces:
  - `ToolDefinition { tool_name: String, type_id: String, action: String, kind: String, risk: String, privacy: bool, description: String, parameters: Value }`
  - `is_sensitive_card(type_id: &str, privacy: bool) -> bool`（`privacy == true || type_id == "mail" || type_id == "clipboard-history"`）
  - `effective_sensitive_policy(type_id: &str, privacy: bool, provider_kind: AiProviderKind, settings: &AiSettings) -> SensitiveAccessPolicy`（云端默认 `Confirm`，`Ollama` 默认 `Allow`；用户显式配置优先）
  - `requires_confirmation(tool: &ToolDefinition, provider_kind: AiProviderKind, settings: &AiSettings) -> (bool, String)`（`destructive`/`sensitive` 恒返回 `(true, reason)`；敏感数据源策略为 `Confirm` 时返回 `(true, reason)`；`write` 且 `confirm_write` 开启时返回 `(true, reason)`）
  - `build_tools_and_catalog(capabilities: &[CardCapabilityDetail], online_instances: &[OnlineCardInstance], provider_kind: AiProviderKind, settings: &AiSettings) -> BuiltTools`（剔除 `disabled_by_policy`、`vault`/`vault.*`、`folder_mirror`、`emit` 类、以及策略为 `Deny` 的敏感卡；卡数 > 12 自动切换双段发现：`deck_describe_card` 元工具 + 1 行目录）
  - `wrap_untrusted_tool_output(type_id: &str, raw_json: &str) -> String`（`mail` 返回值包裹 `<untrusted_external_data source="mail">...</untrusted_external_data>`）
  - `format_online_instances_prompt(instances: &[OnlineCardInstance]) -> String`（多实例寻址清单）

- [ ] **Step 1: 编写 `tools.rs` 与全套安全红线单元测试**

测试断言：
1. 传入含 `vault`、`folder_mirror`、`disabled_by_policy: true` 的列表时，输出 Tool 永不包含任何 `vault`、`folder_mirror`；
2. 云端模式下 `mail` / `clipboard-history` 默认 `Confirm`，`Ollama` 模式下默认 `Allow`，但 `mail.send`、`commands.run`、`todo.delete` 在 **Ollama 模式下仍返回 `requires_confirmation == true`**；
3. 当 `sensitive_policies["mail"] = Deny` 时，`mail.*` 不出现在 Tool 列表中；
4. 13 张有效卡片自动切换为双段式发现（仅暴露 `deck_describe_card` + 目录文本）；
5. `wrap_untrusted_tool_output("mail", ...)` 正确包裹边界标签。

- [ ] **Step 2: 运行测试验证通过**

Run: `cargo test --manifest-path src-tauri/Cargo.toml ai::tools`
Expected: PASS

---

### Task 6: 4 类 Provider 适配器、模型拉取与流式代理（`src-tauri/src/ai/providers.rs`）

**Files:**
- Create: `src-tauri/src/ai/providers.rs`

**Interfaces:**
- Consumes: `AiProviderConfig`, `AiProviderKind`, `AiModelInfo`, `ToolDefinition`, `tokio::sync::watch::Receiver<bool>`
- Produces:
  - `infer_context_window(model_id: &str) -> usize`（`gpt-4o`/`deepseek` → `128000`、`claude` → `200000`、`gemini` → `1000000`、其他保守 `64000`）
  - `is_non_chat_model(model_id: &str) -> bool`（匹配 `embedding`/`rerank`/`whisper`/`tts`/`dall-e`/`moderation`）
  - `normalize_openai_base_url(base_url: &str) -> String`（兼容末尾有无 `/v1` 与尾斜杠）
  - `build_http_client(kind: AiProviderKind, proxy_url: Option<&str>) -> Result<reqwest::Client, String>`（`Ollama` 默认 `no_proxy()`；有 `proxy_url` 则 `reqwest::Proxy::all`；否则跟随系统代理）
  - `fetch_models(provider: &AiProviderConfig, api_key: Option<&str>) -> Result<Vec<AiModelInfo>, String>`（OpenAI `/models`、Ollama `/api/tags`、Gemini `/v1beta/models` 走 `x-goog-api-key` 头、Anthropic `/v1/models` 404 回退常用模型）
  - `test_connection(provider: &AiProviderConfig, api_key: Option<&str>) -> Result<ProviderProbeResult, String>`（拉取模型验证连通性并返回模型清单与耗时）
  - `stream_chat(...) -> Result<ProviderTurnResult, String>`（统一解析 4 类协议的 SSE / NDJSON 流，发出 `TextDelta` 与聚合后的 `ToolCallRequest`；支持 `cancel_rx` 立即中断）

- [ ] **Step 1: 编写 `providers.rs` 及 URL 规范化 / 模型分类 / SSE 解析单元测试**

测试使用纯函数 + 本地回环 mock（无需外网）：
- `normalize_openai_base_url`：`https://api.openai.com` → `https://api.openai.com/v1`，`https://api.openai.com/v1/` → `https://api.openai.com/v1`；
- `is_non_chat_model` 正确识别 `text-embedding-3-small`、`whisper-1`、`bge-reranker`；
- `parse_openai_sse_chunk` 正确累积流式文本与分片 `tool_calls` 参数 JSON；
- Gemini 请求头使用 `x-goog-api-key`（断言构造 URL 不含 `?key=`）。

- [ ] **Step 2: 运行测试验证通过**

Run: `cargo test --manifest-path src-tauri/Cargo.toml ai::providers`
Expected: PASS

---

### Task 7: Agent Loop 编排器（`src-tauri/src/ai/orchestrator.rs`）

**Files:**
- Create: `src-tauri/src/ai/orchestrator.rs`

**Interfaces:**
- Consumes: `AiRuntime`, `AiStore`, `AiSecretsStore`, `providers`, `context`, `tools`, `crate::bus::router`
- Produces:
  - `pub const MAX_TOOL_ROUNDS: usize = 8;`
  - `pub const CONFIRM_TIMEOUT_SECS: u64 = 120;`
  - `run_chat_turn(...)`：
    1. 加载会话与消息 → 追加用户消息 → 估算水位，若超阈值先触发 2 级摘要压缩；
    2. `prune_old_tool_outputs` 构建请求副本（保留最近 2 轮完整工具输出）；
    3. 循环调用 `providers::stream_chat`（上限 `MAX_TOOL_ROUNDS`）；
    4. 若模型请求 Tool Call：检查 `requires_confirmation` → 需确认则通过 `app.emit("ai:confirm-required", ...)` 挂起等待 `oneshot`（120 秒超时视为拒绝）→ 放行则通过 `bus::router::execute_bus_call` 强制标记 `source = { kind: "ai", id: "builtin.ai", name: "AI 助手" }` → `locked` 与 `card_offline` 转为清晰中文提示 → `mail` 返回值包裹不可信边界 → 落库 `tool` 消息进入下一轮；
    5. 输出完毕更新会话标题（首次自动截取前 24 字）并推送 `Done` 事件。
  - `compact_session_now(...)`：强制压缩当前会话为三段摘要。
  - `handoff_to_new_session(...)`：压缩当前会话并将摘要写入新创建的正式会话。

- [ ] **Step 1: 编写 `orchestrator.rs` 与 mock 边界单元测试**

单元测试重点覆盖：
- 连续工具调用超过 `MAX_TOOL_ROUNDS = 8` 时安全终止并给出提示；
- 确认挂起通道在收到 `true` 时放行、收到 `false` 或超时时返回「用户已拒绝执行」且不触发总线调用。

- [ ] **Step 2: 运行测试验证通过**

Run: `cargo test --manifest-path src-tauri/Cargo.toml ai::orchestrator`
Expected: PASS

---

### Task 8: IPC 命令、设置接线、热键与内置 `builtin.ai` 清单

**Files:**
- Create: `src-tauri/src/commands/ai.rs`
- Create: `bundled-plugins/builtin.ai/manifest.json`
- Modify: `src-tauri/src/commands/mod.rs`
- Modify: `src-tauri/src/win32/hotkeys.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Produces IPC Commands：
  - `ai_get_settings` / `ai_save_settings`
  - `ai_list_providers` / `ai_upsert_provider` / `ai_delete_provider` / `ai_test_provider` / `ai_fetch_provider_models`
  - `ai_list_sessions` / `ai_create_session` / `ai_get_session_messages` / `ai_delete_session` / `ai_clear_ephemeral_sessions` / `ai_clear_all_sessions` / `ai_compact_session` / `ai_handoff_new_session` / `ai_promote_session`
  - `ai_chat_stream` / `ai_cancel_stream` / `ai_resolve_confirm` / `ai_quick_run`
  - `command_bar_show` / `command_bar_hide`
- Produces Event：`ai:stream`、`ai:confirm-required`、`ai:open-session`、`state:settings-updated`
- Produces Hotkey：`HotkeyAction::ToggleCommandBar`（ID = `5`，默认 `"Ctrl+Alt+Space"`）

- [ ] **Step 1: 新增 `bundled-plugins/builtin.ai/manifest.json`**

```json
{
  "apiVersion": "1.0",
  "id": "builtin.ai",
  "name": "AI 桌面助手",
  "version": "1.0.0",
  "author": "Deck Pane",
  "permissions": [],
  "contributes": {
    "cardTypes": [
      {
        "typeId": "ai-assistant",
        "title": "AI 助手",
        "description": "通过卡片消息总线自然语言查询与操控已授权的桌面卡片（严禁访问密码保险箱）",
        "entry": "",
        "rendering": "native",
        "unique": true,
        "defaultSize": { "width": 384, "height": 480 }
      }
    ]
  }
}
```

- [ ] **Step 2: 编写 `src-tauri/src/commands/ai.rs`**

重点：
- `command_bar_show`：若窗口 `command-bar` 不存在则懒创建（无边框、透明/圆角、置顶、`always_on_top(true)`、居中偏上 `620×420` 逻辑尺寸，URL 为 `command-bar.html`）；已存在则 `show()` + `set_focus()`；失焦自动 `hide()`。
- `ai_upsert_provider`：若入参带 `apiKey: Some(raw)` 且非空则单独写入 `AiSecretsStore`；若 `clearApiKey: true` 则删除；返回脱敏 `AiProviderSummary`。
- `ai_fetch_provider_models`：已保存 Provider 未传新 Key 时自动从 DPAPI 读取；若传入非空临时 Key 仅在本次请求内存使用，绝不写日志。

- [ ] **Step 3: 极简接线 `commands/mod.rs`、`win32/hotkeys.rs`、`lib.rs`**

- `commands/mod.rs`：`AppState` 增加 `pub ai_runtime: Arc<AiRuntime>`；`DockSettingsData` 增加 `#[serde(default)] pub ai: AiSettings`；`enabled_plugins` 默认清单追加 `"builtin.ai".to_string()`；文件顶部/底部 `pub mod ai; pub use ai::*;`。
- `lib.rs`：初始化 `AiRuntime`、启动迁移若 `enabled_plugins` 不含 `"builtin.ai"` 且无显式禁用记录则自动补全、在 `invoke_handler!` 注册全部 AI 命令、在热键回调中处理 `ToggleCommandBar` 调用 `command_bar_show`。

- [ ] **Step 4: 验证 Rust 格式化、Clippy 与全量单测**

Run:
```powershell
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check; cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings; cargo test --manifest-path src-tauri/Cargo.toml
```
Expected: 全部 0 错误 / 0 warning / PASS

---

### Task 9: 安装前端 Markdown 依赖与封装 `src/shared/aiIpc.ts`

**Files:**
- Modify: `package.json`
- Create: `src/shared/aiIpc.ts`
- Create: `src/components/AiMarkdown.tsx`

- [ ] **Step 1: 安装 `react-markdown` 与 `remark-gfm`**

Run: `npm install react-markdown remark-gfm`
Expected: `package.json` 增加 `react-markdown`、`remark-gfm`

- [ ] **Step 2: 编写 `src/shared/aiIpc.ts` 与 `src/components/AiMarkdown.tsx`**

- `aiIpc.ts`：完整 TS 类型镜像 Rust 契约，封装所有 `invoke` 与 `listen("ai:stream" | "ai:confirm-required" | "ai:open-session")`。
- `AiMarkdown.tsx`：
  - 使用 `<ReactMarkdown remarkPlugins={[remarkGfm]} components={...}>`；
  - **禁用** `rehype-raw` 与 `dangerouslySetInnerHTML`；
  - 自定义 `pre`/`code`：主题令牌背景 `td-surface-item` + `td-border-soft` + 右上角「复制」按钮；
  - 链接统一 `target="_blank" rel="noopener noreferrer"` 并限制仅允许 `http:` / `https:` / `mailto:` 协议。

- [ ] **Step 3: 类型检查**

Run: `npx tsc --noEmit`
Expected: 0 errors

---

### Task 10: AI 对话卡片 UI（`AiConfirmBar` / `AiMessageItem` / `AiChatCard`）与接线

**Files:**
- Create: `src/components/AiConfirmBar.tsx`
- Create: `src/components/AiMessageItem.tsx`
- Create: `src/components/AiChatCard.tsx`
- Modify: `src/components/BuiltinPluginCards.tsx` (仅增加 1 行分支分发)
- Test: `src/__tests__/aiChatCard.test.tsx`

- [ ] **Step 1: 实现 `AiConfirmBar.tsx`、`AiMessageItem.tsx`、`AiChatCard.tsx`**

严格遵守 `AGENTS.md`：
- 全量使用 `td-surface` / `td-surface-item` / `td-border-soft` / `--td-*`，禁 `backdrop-blur-xl/2xl` 与硬编码表面色；
- `useCardPreview()` 判断只读预览态（预览态禁用输入/发送/按钮操作）；
- 顶栏：会话标题下拉切换、水位百分比胶囊（≥75% 高亮提示）、`+ 新会话`、`带摘要新开`、`压缩`；
- 空态：无 Provider 时显示「前往 AI 设置配置模型」引导卡；有 Provider 时显示 5 个预设按钮（「整理今日待办与提醒」「总结最近剪贴板」「汇总未读邮件」「看看电脑现在卡不卡」「开启 25 分钟专注」）；
- 输入区：`Enter` 发送 / `Shift+Enter` 换行 / 生成中变为「停止生成」；
- 监听 `ai:open-session` 事件，从 Command Bar 点「在 AI 卡片中继续」时自动切换加载对应会话。

- [ ] **Step 2: 编写 `src/__tests__/aiChatCard.test.tsx` 并运行测试 + `styleGuard.test.ts`**

测试覆盖：
1. 未配置 Provider 时展示引导态，不报错；
2. 渲染流式助手 Markdown（表格 + 代码块 + 无 `<script>` 执行）；
3. 收到 `ai:confirm-required` 时显示风险确认条并能点击允许/拒绝触发 `ai_resolve_confirm`；
4. 水位达 75% 时显示压缩提示且点击「压缩」触发 `ai_compact_session`。

Run: `npx vitest run src/__tests__/aiChatCard.test.tsx src/__tests__/styleGuard.test.ts`
Expected: PASS

---

### Task 11: 设置中心「AI」页签（`src/components/AiSettingsPanel.tsx`）

**Files:**
- Create: `src/components/AiSettingsPanel.tsx`
- Modify: `src/windows/SettingsApp.tsx` (仅增导航项与 1 行组件挂载)
- Test: `src/__tests__/aiSettingsPanel.test.tsx`

- [ ] **Step 1: 实现 `AiSettingsPanel.tsx`**

功能模块：
1. **Provider 档案列表与表单**：新增 / 编辑 / 删除 / 设为默认对话模型 / 可选摘要压缩模型；
   - API Key 输入框仅用于写入或替换（已存时显示「已加密保存（DPAPI）」+「清除」按钮，**永不回显明文**）；
   - Base URL 与 Key（Ollama 免 Key）填齐后失焦自动拉取一次，并提供「测试并拉取模型」按钮；
   - 模型选择框支持**搜索下拉 + 手动输入任意自定义模型 ID**（非对话模型默认折叠/置底），选中常见模型自动回填可编辑的 `contextWindow`；
   - 可选自定义 HTTP / SOCKS5 代理 URL（Ollama 默认直连）。
2. **上下文与执行策略**：
   - 自动摘要压缩阈值（关闭 / 60%～90%）；
   - 闲置新会话时长（默认 120 分钟）；
   - `write` 写操作默认自动执行 / 每次确认切换。
3. **敏感数据 AI 授权面板（独立于隐私锁）**：
   - 只读锁定行：`vault（密钥保险箱）：系统级永久禁止，不可开启`；
   - 对 `mail`、`clipboard-history` 及当前已注册的 `privacy: true` 插件卡逐行提供 3 态切换：`禁止 AI 访问` / `每次确认` / `自动允许`，标明云端默认 `每次确认`、本地 Ollama 默认 `自动允许`；
   - 提示「删除 / 清空 / `commands.run` / `mail.send` 即使使用本地 Ollama 也始终强制确认」。
4. **AI 历史清理**：提供「清理临时会话」「清空全部 AI 历史」（带二次确认，不影响 Provider 与 Key）。

- [ ] **Step 2: 编写 `src/__tests__/aiSettingsPanel.test.tsx` 并运行**

测试断言：API Key 永不回显、拉取模型后能搜索并也能手填自定义 ID、敏感数据 3 态切换正常调用 `ai_save_settings`、`vault` 行无开关。

Run: `npx vitest run src/__tests__/aiSettingsPanel.test.tsx src/__tests__/styleGuard.test.ts`
Expected: PASS

---

### Task 12: 全局 Command Bar 独立窗口

**Files:**
- Create: `command-bar.html`
- Create: `src/command-bar-main.tsx`
- Create: `src/windows/CommandBarApp.tsx`
- Modify: `vite.config.ts`

- [ ] **Step 1: 实现 `command-bar.html`、`src/command-bar-main.tsx`、`src/windows/CommandBarApp.tsx`**

- 根节点声明 `data-hit-region="modal"`，全量复用 `--td-*` 与 `td-surface` 令牌；
- `Esc` 或失焦自动调用 `command_bar_hide`；
- 默认以 `ephemeral = true` 执行 `ai_quick_run`，流式显示精简回答 + 内嵌 `AiConfirmBar`；
- 底部提供「在 AI 卡片中继续」按钮：调用 `ai_promote_session(sessionId)` → 若桌面/抽屉无 `ai-assistant` 卡片则通知主窗口自动添加一张 → 广播 `ai:open-session` → 隐藏 Command Bar。

- [ ] **Step 2: 在 `vite.config.ts` 注册 `command-bar` HTML 入口**

- [ ] **Step 3: 最终全量校验（后端 + 前端 + diff 检查）**

Run:
```powershell
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check; cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings; cargo test --manifest-path src-tauri/Cargo.toml; npx tsc --noEmit; npx vitest run; npm run build; git diff --check
```
Expected: 全部 0 错误 / 0 warning / PASS

- [ ] **Step 4: 端到端手动验收清单（交付前汇报给用户实测）**

1. 设置 → AI：添加 OpenAI 兼容或本地 Ollama → 失焦/点击自动拉取模型列表 → API Key 刷新后不回显；
2. 新建画廊添加「AI 助手」（确认 `builtin.ai` 默认开启且桌面不强制塞卡）→ 查询今日待办 → 创建待办；
3. 触发 `todo.delete` 或 `commands.run` → 确认强制弹出确认条（包括 Ollama 模式）；
4. 触发读取 `mail`（云端模型）→ 确认弹出敏感数据授权确认；`vault` 永远不可被列出或读取；
5. 按 `Ctrl+Alt+Space` 唤起 Command Bar → 发一条一次性指令 → 主会话不被污染 → 点击「在 AI 卡片中继续」成功续聊；
6. 插件市场安装一个新插件 → 设置页「已安装」开关即时显示开启（无需重启）。
