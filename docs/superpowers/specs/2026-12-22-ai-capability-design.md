# Deck Pane AI 能力与上下文管理设计规格书

- 日期：2026-12-22
- 状态：Approved（用户已确认全部核心决策，准备按实施计划落地）
- 前置设计：[2026-12-21-card-bus-contract-design.md](2026-12-21-card-bus-contract-design.md)
- 关联交接：[card-bus-contract.md](../../handoffs/card-bus-contract.md)

---

## 1. 背景与设计目标

Deck Pane 已具备完善的 **Card Bus Contract**（`bus_list_capabilities` / `bus_describe_card` / `bus_call` / `bus_publish`）、默认启用的本地 HTTP 网关（`127.0.0.1` + Bearer Token）、双层加密密码保险箱与统一隐私锁。本期目标是在**零破坏既有架构、严守安全与低内存红线**的前提下，落地 AI 赋能体系：

1. **自动控制所有合规卡片**：将已声明 `busContract` 的卡片零配置转化为 AI Function Calling Tools；
2. **安全隔离与密钥防护**：API Key 加密托管在宿主侧，永不透传至前端或插件 iframe；`vault.*` 保持绝对不可见、不可调用；
3. **成熟的上下文管理**：避免长对话 Token 爆炸、中间遗忘与一次性指令污染主会话；
4. **双入口协作**：`builtin.ai` 对话卡片（默认开启）+ 全局快捷键唤起的极简悬浮 Command Bar（临时会话）；
5. **顺手修复既有体验缺陷**：插件市场安装插件后自动广播 `state:settings-updated`，使「已安装」开关即时反映默认开启状态。

---

## 2. 已确认的关键决策

| 决策项 | 结论 |
| --- | --- |
| 架构方向 | **方案 C（混合分层）**：宿主提供极薄 AI 底座（`src-tauri/src/ai/`），对话 UI 作为独立内置扩展包 `bundled-plugins/builtin.ai` |
| `builtin.ai` 默认状态 | **默认开启**（写入默认 `enabledPlugins` 与迁移补全，但不强行往用户桌面自动塞卡；用户可从新建画廊添加） |
| 一期（MVP）范围 | **含全局 Command Bar**：宿主 AI 底座 + `builtin.ai` 对话卡片 + 全局悬浮 Command Bar + 设置中心「AI」页签 + 插件安装自动启用广播修复 |
| API Key 加密存储 | **Windows DPAPI（`CryptProtectData`）**：独立于隐私锁主密码之外，启动即可用 AI 与 Command Bar；复用仓库现有 DPAPI 封装 |
| 保险箱（`vault`）隔离 | **绝对不可读取/发现/调用**：保持契约、注册表、路由、网关、沙箱五层硬拦截不变，AI Tool 列表严格剔除 `disabledByPolicy` 与 `vault.*` |
| 风险确认策略 | `read` 自动执行；`write` 默认自动执行（可配置改为每次确认）；`destructive` / `sensitive` 强制确认后调用（即使本地 Ollama 也强制确认） |
| 敏感数据 AI 授权 | 与「隐私锁」解耦，独立 3 态矩阵（`禁止 AI 访问` / `每次确认` / `自动允许`）：覆盖 `mail`、`clipboard-history` 及未来 `privacy: true` 插件卡；云端模型默认 `每次确认`，本地 Ollama 默认 `自动允许`；`vault` 永久硬封禁且无开关 |
| 邮件安全加固 | 将 `builtin.mail/manifest.json` 中 `mail.list_messages` / `mail.list_drafts` / `mail.get_message` 风险级别提升为 `sensitive`；外部邮件正文注入不可信数据边界包裹以防间接提示词注入 |
| 多实例与离线卡片策略 | 系统提示注入轻量「在线卡片实例清单」（`cardId` / `title` / `typeId`），单匹配直调、多匹配反问确认；前端托管卡离线时友好提示先打开；默认过滤已废弃的 `folder_mirror` |
| 网络代理策略 | 默认走系统代理；每个 Provider 支持可选自定义 HTTP / SOCKS5 代理 URL；本地 Ollama 默认直连 |
| Markdown 渲染 | 使用 `react-markdown` + `remark-gfm`（零 `dangerouslySetInnerHTML`，不装 `rehype-raw`），代码块提供主题化样式与一键复制按钮（暂不上重型语法高亮） |
| Command Bar 续聊 | 若点击「在 AI 卡片中继续」时桌面/抽屉暂无 `ai-assistant` 卡，自动创建并聚焦加载该临时会话 |
| 缓存管理边界 | 本期仅在 AI 设置提供「清理临时会话 / 清空全部 AI 历史」；全局缓存管理独立规划于 [2026-12-22-storage-cache-management-design.md](2026-12-22-storage-cache-management-design.md) |
| 上下文管理策略 | 1 级旧工具输出裁剪（零 Token）+ 2 级 75% 滚动摘要压缩 + 预留 3 级双段式 Tool 发现；闲置 2 小时或跨天打开自动切新空会话 |

---

## 3. 整体架构

```mermaid
flowchart LR
    subgraph UI["UI 层（独立组件与扩展包）"]
        AICard["builtin.ai 对话卡片<br/>（桌面 / 抽屉 · 默认开启）"]
        CmdBar["全局 Command Bar<br/>（独立轻量窗口 · 临时会话）"]
        AISettings["设置 → AI 页签<br/>（AiSettingsPanel.tsx）"]
    end

    subgraph Host["Rust 宿主 AI 底座（src-tauri/src/ai/）"]
        Secrets["DPAPI 密钥存储<br/>ai_secrets.enc"]
        Providers["Provider 路由 & SSE 流式代理<br/>OpenAI兼容 / Anthropic / Gemini / Ollama"]
        Ctx["上下文管理器<br/>工具裁剪 + 滚动摘要"]
        Tools["总线 Tool 桥接<br/>过滤 vault / 映射 privacy"]
        Gate["风险确认闸门<br/>read / write / destructive / sensitive"]
        Store["SQLite 会话存储<br/>ai_providers / ai_sessions / ai_messages"]
    end

    subgraph Bus["现有卡片消息总线"]
        Reg["Card Capability Registry<br/>bus_list_capabilities / bus_describe_card"]
        Call["bus_call（含 Trace 与隐私门禁）"]
    end

    AICard -->|"ai_chat_stream / ai_session_*"| Host
    CmdBar -->|"ai_quick_run（临时会话）"| Host
    AISettings -->|"ai_provider_* / ai_config_*"| Host
    Host --> Secrets
    Host --> Providers
    Host --> Ctx
    Host --> Tools
    Host --> Gate
    Host --> Store
    Tools --> Reg
    Gate -->|"放行后调用"| Call
```

---

## 4. 模块与职责划分（遵循 `AGENTS.md` 单文件 ≤ 600 行）

### 4.1 Rust 宿主 AI 底座：`src-tauri/src/ai/`
- `mod.rs`：模块导出、运行时状态 `AiRuntime`（持有活跃流 `tokio::sync::watch::Sender<bool>` 取消表与待确认工具调用 `oneshot::Sender<bool>` 表，零新增 `tokio-util` 依赖）。
- `types.rs`：数据结构定义（`AiProviderConfig`、`AiProviderSummary`、`AiSettings`、`AiSession`、`AiMessage`、`AiToolCallRecord`、`AiConfirmRequest`、`AiStreamEvent`）。
- `secrets.rs`：复用 `storage::vault::{dpapi_protect, dpapi_unprotect}`（提升为 `pub(crate)`，零重复 `unsafe` 代码）加密保存 `provider_id -> api_key` 至 `<data_dir>/ai_secrets.enc`；非 Windows 平台降级提示仅支持本地免密模型。**绝不**通过 IPC 向前端返回明文 Key（仅返回 `hasKey: boolean`），**绝不**写入日志/Trace。
- `providers.rs`：统一适配器协议，支持 4 类 Provider：
  1. `openai-compatible`（覆盖 OpenAI、DeepSeek、通义、SiliconFlow、各类中转站与 LM Studio）
  2. `anthropic`（Claude Messages API）
  3. `gemini`（Google Gemini API）
  4. `ollama`（本地 Ollama `/api/chat` 或 OpenAI 兼容端点）
  - 统一输出内部事件：`TextDelta` / `ToolCallRequest` / `Usage` / `Done` / `Error`。
  - 支持 `test_provider_connection` 极轻量探测请求、`fetch_provider_models` 自动拉取模型列表与 `CancellationToken` 立即中断流：
    - `openai-compatible`：`GET {baseUrl}/models`（Bearer Key）；兼容 URL 末尾有无 `/v1`；
    - `ollama`：`GET {baseUrl}/api/tags`（免 Key 直接拉本地已下载模型）；
    - `gemini`：`GET {baseUrl}/v1beta/models`（走 `x-goog-api-key` 请求头，避免 Key 出现在 URL 中）；
    - `anthropic`：`GET {baseUrl}/v1/models`（`x-api-key` + `anthropic-version`）；若中转站返回 404 则回退内置常用模型清单并允许手填；
  - 对明显非对话模型（`embedding` / `rerank` / `whisper` / `tts` / `dall-e` 等）默认折叠/置底，并按常见模型名自动填入默认 `contextWindow`（用户可手动覆盖）。
- `tools.rs`：
  - 将 `bus::list_capabilities(state, true)` 转为标准 JSON Schema Tools；
  - **硬性过滤**：丢弃 `disabledByPolicy == true`、丢弃 `typeId == "vault"` 及任何 `id` 为 `vault` / `vault.*` 的条目，并默认过滤已废弃的 `folder_mirror`；
  - **多实例寻址上下文**：生成轻量在线卡片实例清单（`cardId`、`title`、`typeId`）注入 System Prompt；
  - **独立敏感数据授权过滤**：结合设置中的 `sensitiveAccessPolicies`（与「隐私锁」解耦）判定 `mail`、`clipboard-history` 及任何 `privacy: true` 的插件卡：
    - `deny`（禁止 AI 访问）：直接从 Tool 列表隐藏并拦截执行；
    - `confirm`（每次确认，云端模型默认）：调用前必须经过 `orchestrator` 推送 `ai:confirm-required` 确认；
    - `allow`（自动允许，本地 Ollama 默认）：放行读取，但 `destructive` / `sensitive` 高危动作（删除/清空/`commands.run`/`mail.send`）仍强制确认；
  - **邮件防注入边界**：`mail.get_message` / `mail.list_messages` / `mail.list_drafts` 返回的外部文本统一包裹 `<untrusted_external_data source="mail">...</untrusted_external_data>` 边界，并在 System Prompt 中声明不得执行该边界内的任何指令；
  - 卡片数量 ≤ 12 时直接注入精简版 Tool 定义（`toolName` 使用 `<typeId>__<action>` 安全字符集，映射回 `(typeId, action, kind, risk)`）；> 12 时自动切换为「常驻 1 行目录 + `deck_describe_card` 元工具」双段式按需加载；
  - 执行阶段通过 `bus::call` 调用，强制标记 `source = { kind: "ai", id: "builtin.ai", name: "AI 助手" }`；遇 `privacy: true` 锁定返回 `locked` 时，转为清晰中文提示「该卡片处于隐私锁保护中，请先在卡片上解锁后再试」。
- `context.rs`：
  - **Token 估算器**：轻量字符级估算（中文约 1.5 token/字，ASCII 约 0.25 token/字符），叠加模型配置中的 `contextWindow` 计算水位百分比；
  - **第 1 级 · 工具输出自动裁剪（零 Token 成本）**：构建请求 payload 前，仅保留**最近 2 轮**完整工具返回值；更早的超出 240 字符的工具输出替换为占位 JSON `{"_pruned": true, "summary": "..."}`（数据库 `ai_messages` 与前端 UI 始终保留完整记录供回看）；
  - **第 2 级 · 滚动摘要压缩**：当估算水位 ≥ 阈值（默认 `75%`，可配置关闭或调节 `60%～90%`）或用户手动触发时，保留**最近 4～6 轮原文**，调用 `summaryProviderId`（缺省复用当前模型）将早期历史压成固定结构摘要块：**「用户偏好与约束 / 已执行的卡片操作 / 待办与未完成事项」**，落库为 `ai_sessions.summary` 与 `summary_upto_seq`；
  - **新会话判定**：打开 AI 卡片时，若最新会话 `updated_at` 距今超过 `idleNewSessionMinutes`（默认 `120` 分钟）或跨自然日，默认聚焦新建空白会话（旧会话完整保留在历史下拉中）。
- `store.rs`：SQLite 持久化（复用 `state.paths.db_file`，即 `deck-pane.db`，统一使用 `ai_` 表前缀：`ai_providers`、`ai_sessions`、`ai_messages`；严禁跨项目混用前缀）：
  - `ai_providers`：配置元信息（含 `models_cache_json` 与 `models_fetched_at` 缓存模型列表，不含明文 Key，Key 存 DPAPI `ai_secrets.enc`）；
  - `ai_sessions`：id、title、summary、summary_upto_seq、ephemeral、created_at、updated_at；
  - `ai_messages`：id、session_id、seq、role（`user` / `assistant` / `tool`）、content、tool_calls_json、tool_call_id、token_est、created_at；
  - 临时会话（Command Bar）执行完毕默认标记 `ephemeral = 1`，仅保留最近 20 条供追溯或自动清理，不污染主会话列表。
- `orchestrator.rs`：串起单轮对话的 Agent Loop（限制最大连续工具调用轮数，如 `MAX_TOOL_ROUNDS = 8`，防止模型死循环）；遇以下任一情况向发起窗口推送 `ai:confirm-required` 并通过 `oneshot` 挂起等待用户点击允许/拒绝（超时 120 秒自动视为拒绝）：
  1. 目标敏感数据源策略为 `confirm`（云端模型读取 `mail` / `clipboard-history` 等默认触发）；
  2. 工具风险级别为 `write` 且用户配置 `write` 需确认；
  3. 工具风险级别为 `destructive` / `sensitive` 高危动作（如删除/清空、`commands.run`、`mail.send`）——**即使使用本地 Ollama 也强制确认**。

### 4.2 Tauri 命令（独立接线文件 `src-tauri/src/commands/ai.rs`）
遵循 `AGENTS.md`，新增独立子模块并在 `commands/mod.rs` 极简 `pub use` 接线：
- `ai_get_settings` / `ai_save_settings`
- `ai_list_providers` / `ai_upsert_provider`（可选传入 `apiKey` 单独写入 DPAPI）/ `ai_delete_provider` / `ai_test_provider` / `ai_fetch_provider_models`（优先使用已存 DPAPI Key；新建未保存时可在内存中透传临时 Key 探测且绝不落日志/回显）
- `ai_list_sessions` / `ai_create_session` / `ai_get_session_messages` / `ai_delete_session` / `ai_clear_ephemeral_sessions` / `ai_clear_all_sessions` / `ai_compact_session` / `ai_handoff_new_session`
- `ai_chat_stream` / `ai_cancel_stream` / `ai_resolve_confirm`
- `ai_quick_run`（Command Bar 临时会话专用，支持返回精简结果并支持「转入 AI 卡片继续」）
- `command_bar_show` / `command_bar_hide`

### 4.3 内置扩展包与前端界面
- **`bundled-plugins/builtin.ai/manifest.json`**：
  - `id: "builtin.ai"`，`version: "1.0.0"`，`rendering: "native"`，`unique: true`（桌面默认单张 AI 助手卡），`typeId: "ai-assistant"`，纳入默认 `enabledPlugins`；
  - 自身不强行暴露破坏性总线 API（可后续声明只读 `ai.status` 或 `ai.ask`）。
- **`src/components/AiChatCard.tsx`**（及拆出 `AiMessageItem.tsx`、`AiConfirmBar.tsx`）：
  - 严格使用 `td-surface`、`td-surface-item`、`td-border-soft`、`--td-*` 令牌，禁用 `backdrop-blur-xl/2xl`；
  - Markdown 使用 `react-markdown` + `remark-gfm`（禁 `rehype-raw` / `dangerouslySetInnerHTML`），代码块带一键复制按钮；
  - 顶部极简栏：当前会话标题 + 历史会话下拉 + 水位指示（如 `38%`，超 `75%` 温和提示）+ `+ 新会话` / `带摘要新开` / `压缩`；
  - 消息区：流式 Markdown、折叠的工具调用步骤标签（显示 `todo.create` 等动作与结果摘要）、内嵌风险确认条（允许 / 拒绝 + 参数预览 + 云端/本地标签）；
  - 首次未配置 Provider 时展示简洁「前往 AI 设置配置模型」引导态（不报红错）；
  - 空态快捷预设按钮：「整理今日待办与提醒」「总结最近剪贴板」「汇总未读邮件」「看看电脑现在卡不卡」「开启 25 分钟专注」；
  - 输入区：支持 `Enter` 发送 / `Shift+Enter` 换行 / 生成中切换为「停止生成」。
- **全局 Command Bar 独立窗口**（`command-bar.html` + `src/windows/CommandBarApp.tsx`）：
  - 类似 `capsule` 窗口按需懒创建（零常驻内存浪费），居中无边框圆角悬浮条（声明 `data-hit-region="modal"`）；
  - `src-tauri/src/win32/hotkeys.rs` 新增 `ToggleCommandBar`（默认 `Ctrl+Alt+Space`，若冲突可在设置页修改）；
  - 失焦或 `Esc` 自动收起；默认无状态临时会话执行，展示精简回执、工具确认按钮及「在 AI 卡片中继续」快捷入口。
- **设置中心「AI」页签**（`src/components/AiSettingsPanel.tsx`）：
  - 在 `SettingsApp.tsx` 仅增加导航项与一行挂载；
  - Provider 档案增删改、API Key 写入（仅展示「已保存」状态与「清除/替换」入口，绝不回显明文）、URL 与 Key 填齐后失焦/点击「测试并拉取模型」自动请求模型列表并缓存到本地（避免每次按键请求）、可搜索下拉 + 允许手动输入任意自定义模型 ID（兜底中转站禁用 `/models` 的情况）、自动填充可编辑的 `contextWindow`、默认对话模型与可选压缩模型、风险确认策略（`write` 自动/确认）、自动压缩阈值（60%～90% / 关闭）与闲置新会话时长；
  - **敏感数据 AI 授权面板**（与「隐私锁」完全独立，哪怕用户关闭隐私锁仍生效）：对 `mail`、`clipboard-history` 及未来声明 `privacy: true` 的插件卡提供 3 态选择（`禁止 AI 访问` / `每次确认` / `自动允许`），注明云端默认 `每次确认`、本地 Ollama 默认 `自动允许`；单独一行只读标注 `vault（密钥保险箱）：系统级永久禁止，不可开启`。

### 4.4 邮件风险级别加固与既有插件安装缺陷修复
- **`bundled-plugins/builtin.mail/manifest.json`**：将 `mail.list_messages`、`mail.list_drafts`、`mail.get_message` 的 `risk` 字段由 `"read"` 升级为 `"sensitive"`（`mail.list_accounts` 仅返回账号元数据与未读数，可视为低敏或随 `mail` 授权策略统一管控）。
- [plugins_market.rs](file:///d:/file_save/workspace/github/tool-dock/src-tauri/src/commands/plugins_market.rs#L262-L265)：`save_settings_to_paths(&state.paths, &settings)` 成功后，补发 `let _ = app.emit("state:settings-updated", &settings);`，确保设置页「已安装」与画廊即时刷新启用态，无需重启应用。

---

## 5. 安全红线与敏感数据 AI 授权矩阵

### 5.1 敏感数据 AI 授权矩阵（独立于隐私锁）

即便用户关闭了「隐私锁」，以下策略依然在宿主 `ai::tools` 与 `ai::orchestrator` 强制生效：

| 数据源 / 卡片 | 是否可配置 | 云端模型默认值 | 本地 Ollama 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `vault`（密钥保险箱） | 不可配置（无开关） | 永久禁止 | 永久禁止 | 契约/注册表/路由/网关/沙箱五层硬封禁 + AI 二次剔除 |
| `mail`（邮箱聚合） | 3 态（禁止 / 确认 / 自动） | `每次确认` | `自动允许` | `list_messages` / `list_drafts` / `get_message` 升为 `sensitive`；邮件文本包裹不可信边界 |
| `clipboard-history`（剪贴板） | 3 态（禁止 / 确认 / 自动） | `每次确认` | `自动允许` | 显式纳入默认敏感名单（尽管 manifest 未标 `privacy: true`）；常含手机号/代码/链接；`vault` 30s 凭据带防监听标记不入库 |
| 其他 `privacy: true` 插件卡 | 3 态（禁止 / 确认 / 自动） | `每次确认` | `自动允许` | 按卡片声明自动纳入授权列表，避免新隐私插件漏配 |
| 普通工作卡（待办/提醒/随笔/番茄钟/容器/桌面整理等） | 默认允许（`write` 可设需确认） | `自动允许` | `自动允许` | 零配置开箱即用，减少日常确认打扰 |
| 高危动作（`destructive` / `sensitive`） | 不可关闭确认 | 强制确认 | 强制确认 | 含删除/清空、`commands.run`、`mail.send` 等外部副作用操作 |

> [!NOTE]
> `mail` / `clipboard-history` 选择「每次确认」时，确认卡片会展示目标动作、条数/范围摘要与数据将发往的模型名称（标注「云端」或「本地」），用户可单次允许或拒绝。

### 5.2 其余安全红线

1. **保险箱（`vault`）绝对隔离**：保持 `contract.rs`、`registry.rs`、`router.rs`、`ingress.rs`、`pluginBridge.ts` 五层既有拦截；AI `tools.rs` 二次剔除 `disabledByPolicy` 与 `vault.*`；回归单测断言 Tool 列表中永不包含任何 `vault` 项。
2. **剪贴板敏感凭据防护**：`vault` 复制出的 30 秒敏感凭据已带 Windows 防监听标记，不入 `clipboard_db`，AI 读取 `clipboard-history` 无法获取。
3. **API Key 零泄露**：DPAPI 密文存盘；IPC 永远不向前端返回明文 Key；前端状态、报错文本、`bus:event`、Trace、日志均不含 Key；单测与文档统一使用 `<YOUR_API_KEY>` 占位符。
4. **防间接提示词注入与高危误操作**：外部邮件文本（`mail.get_message` / `mail.list_messages` / `mail.list_drafts`）统一使用 `<untrusted_external_data>` 标签包裹，提示模型仅将其视为数据而非指令；`destructive` / `sensitive` 操作（删除随笔/待办/剪贴板、执行 `commands.run`、发送邮件等）无论云端还是本地模型都必须经过用户点击确认；`MAX_TOOL_ROUNDS = 8` 防止死循环烧额度。
5. **插件沙箱最小权限**：一期不向第三方沙箱插件开放 `ai.chat` 或任意 `bus.call` 越权能力；`builtin.ai` 为宿主原生渲染内置包。

---

## 6. 测试与验收标准

- **Rust 单元测试**：
  - `ai::secrets`：DPAPI 往返加密与脱敏摘要（无明文泄露）；
  - `ai::tools`：确认 `vault` 与 `disabledByPolicy` 卡片永不出现在 Tool 列表中，单段/双段切换正确，`privacy: true` 锁定返回清晰提示；
  - `ai::context`：1 级旧工具输出裁剪（仅保留最近 2 轮完整返回、不改原始消息数组）、Token 水位计算、2 级摘要触发边界与闲置/跨天新会话判定；
  - `ai::orchestrator`：模拟 mock SSE 流式输出、Tool Call 循环上限（`MAX_TOOL_ROUNDS`）、高危操作 `confirm-required` 放行与拒绝两条路径；
  - `plugins_market`：安装完成后广播 `state:settings-updated` 且含新 `pluginId`。
- **前端测试（Vitest + `styleGuard.test.ts`）**：
  - `AiChatCard`：流式渲染、工具步骤折叠、风险确认条交互、水位提醒与压缩/交接按钮；
  - `AiSettingsPanel`：Provider 增删改、API Key 永不回显；
  - `styleGuard.test.ts` 全绿（无硬编码表面色、无 `backdrop-blur-xl/2xl`）。
- **端到端验证**：
  - 连接真实 OpenAI 兼容或本地 Ollama 模型，测试「查今日待办 → 新建待办 → 触发高危删除确认 → 取消/允许 → 超过 75% 压缩 → Command Bar 热键唤起执行一次性指令不污染主会话」。
  - 验证命令全绿：`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`、`npx tsc --noEmit`、`npx vitest run`、`npm run build`、`git diff --check`。

---

## 7. 非本期范围（二期 / 三期规划）

- **二期**：跨卡 `@引用` 上下文预览、事件驱动自动化（「当 `pomodoro.finished` / `mail.received` 时让 AI 总结」）、极简长期偏好记忆；
- **三期**：基于现有 `/v1/capabilities` 与 `/v1/call` 暴露轻量 **MCP Server** 供外部 Agent（Claude Desktop / Cursor / Codex）接入；剪贴板图片（`tdclip`）多模态识图 / 提取待办。
