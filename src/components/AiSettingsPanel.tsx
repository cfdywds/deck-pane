// 设置中心「AI」页签：服务商档案与密钥管理、上下文/执行策略、敏感数据授权与历史清理
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bot, Check, KeyRound, Loader2, Pencil, Plus, RefreshCw, Search, ShieldAlert, ShieldBan, Star, Trash2, X } from "lucide-react";
import { aiClearAllSessions, aiClearEphemeralSessions, aiDeleteProvider, aiFetchProviderModels, aiGetSettings, aiListProviders, aiSaveSettings, aiTestProvider, aiUpsertProvider, defaultAiSettings } from "../shared/aiIpc";
import type { AiModelInfo, AiProviderKind, AiProviderProbeInput, AiProviderSummary, AiSettings, SensitiveAccessPolicy } from "../shared/aiIpc";
import { busListCapabilities } from "../shared/ipc";

const SECTION_CLS = "rounded-2xl td-surface p-5 border td-border-soft space-y-4";
const ROW_CLS = "rounded-xl td-surface-item border td-border-soft px-3.5 py-2.5";
const INPUT_CLS = "w-full rounded-lg px-3 py-1.5 text-xs td-input-surface border td-border-soft text-[var(--td-text-primary)] outline-none";
const BTN_CLS = "inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs td-surface-hover border td-border-soft text-[var(--td-text-primary)] cursor-pointer disabled:opacity-50";
const BTN_PRIMARY_CLS = "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium bg-[var(--td-accent)] text-white cursor-pointer disabled:opacity-50";
const BTN_DANGER_CLS = "inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs td-error-surface border td-border-soft cursor-pointer disabled:opacity-50";
const LABEL_CLS = "text-[0.6875rem] text-[var(--td-text-muted)]";

/** 支持的模型服务商协议及其默认 Base URL 占位符 */
const PROVIDER_KIND_OPTIONS: ReadonlyArray<{ value: AiProviderKind; label: string; baseUrlPlaceholder: string }> = [
  { value: "openai-compatible", label: "OpenAI 兼容", baseUrlPlaceholder: "https://api.openai.com/v1" },
  { value: "anthropic", label: "Anthropic", baseUrlPlaceholder: "https://api.anthropic.com" },
  { value: "gemini", label: "Gemini", baseUrlPlaceholder: "https://generativelanguage.googleapis.com" },
  { value: "ollama", label: "Ollama（本地）", baseUrlPlaceholder: "http://127.0.0.1:11434" },
];

const COMPACT_THRESHOLD_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: "关闭" }, { value: 60, label: "60%" }, { value: 70, label: "70%" },
  { value: 75, label: "75%" }, { value: 80, label: "80%" }, { value: 90, label: "90%" },
];

const DEFAULT_CONTEXT_WINDOW = 128000;
const FIXED_SENSITIVE_CARDS: ReadonlyArray<{ typeId: string; title: string }> = [
  { typeId: "mail", title: "邮箱聚合" },
  { typeId: "clipboard-history", title: "剪贴板历史" },
];

interface SensitiveCardEntry {
  typeId: string;
  title: string;
}

interface ProviderFormState {
  id: string | null; name: string; kind: AiProviderKind; baseUrl: string; model: string;
  contextWindow: string; proxyUrl: string; apiKey: string; hasSavedKey: boolean; clearApiKey: boolean;
}

interface ProbeFeedback {
  ok: boolean;
  latencyMs?: number;
  message: string;
}

function getKindMeta(kind: AiProviderKind) {
  return PROVIDER_KIND_OPTIONS.find((item) => item.value === kind) ?? PROVIDER_KIND_OPTIONS[0];
}

function makeForm(provider?: AiProviderSummary): ProviderFormState {
  if (!provider) {
    return { id: null, name: "", kind: "openai-compatible", baseUrl: "", model: "", contextWindow: String(DEFAULT_CONTEXT_WINDOW), proxyUrl: "", apiKey: "", hasSavedKey: false, clearApiKey: false };
  }
  // 绝不从后端对象回显任何明文 Key，仅读取 hasKey 标记
  return { id: provider.id, name: provider.name, kind: provider.kind, baseUrl: provider.baseUrl, model: provider.model, contextWindow: String(provider.contextWindow || DEFAULT_CONTEXT_WINDOW), proxyUrl: provider.proxyUrl ?? "", apiKey: "", hasSavedKey: provider.hasKey, clearApiKey: false };
}

function parseWindow(raw: string): number {
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_CONTEXT_WINDOW;
}

function buildProbeInput(form: ProviderFormState): AiProviderProbeInput {
  return {
    providerId: form.id, name: form.name.trim() || undefined, kind: form.kind,
    baseUrl: form.baseUrl.trim(), model: form.model.trim() || undefined,
    contextWindow: parseWindow(form.contextWindow),
    proxyUrl: form.proxyUrl.trim() || null, apiKey: form.apiKey.trim() || null,
  };
}

function isVaultTypeId(typeId: string): boolean {
  const normalized = typeId.trim().toLowerCase();
  return normalized === "vault" || normalized === "core:vault";
}

function isReadyForAutoFetch(form: ProviderFormState): boolean {
  if (!form.baseUrl.trim()) {
    return false;
  }
  return form.kind === "ollama" || (form.hasSavedKey && !form.clearApiKey) || form.apiKey.trim().length > 0;
}

function buildAutoFetchSignature(form: ProviderFormState): string {
  const keyState = form.apiKey.trim() ? `tmp:${form.apiKey.trim().length}` : form.hasSavedKey && !form.clearApiKey ? "saved" : "none";
  return [form.id ?? "new", form.kind, form.baseUrl.trim(), form.proxyUrl.trim(), keyState].join("|");
}

function errMsg(prefix: string, err: unknown): string {
  return err instanceof Error ? `${prefix}：${err.message}` : prefix;
}

export function AiSettingsPanel() {
  const [settings, setSettings] = useState<AiSettings>(defaultAiSettings);
  const [providers, setProviders] = useState<AiProviderSummary[]>([]);
  const [sensitiveCards, setSensitiveCards] = useState<SensitiveCardEntry[]>(() => [...FIXED_SENSITIVE_CARDS]);
  const [loading, setLoading] = useState(true);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState<ProviderFormState>(() => makeForm());
  const [savingProvider, setSavingProvider] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [models, setModels] = useState<AiModelInfo[]>([]);
  const [modelSearch, setModelSearch] = useState("");
  const [showNonChatModels, setShowNonChatModels] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [testingProvider, setTestingProvider] = useState(false);
  const [probeFeedback, setProbeFeedback] = useState<ProbeFeedback | null>(null);
  const [idleMinutesDraft, setIdleMinutesDraft] = useState("120");
  const [savingSettings, setSavingSettings] = useState(false);
  const [clearingEphemeral, setClearingEphemeral] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const lastAutoFetchSigRef = useRef("");

  const patchForm = (patch: Partial<ProviderFormState>) => {
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorNotice(null);
    try {
      const [loadedSettings, loadedProviders, capabilities] = await Promise.all([
        aiGetSettings(),
        aiListProviders(),
        busListCapabilities(true).catch(() => []),
      ]);
      setSettings(loadedSettings);
      setIdleMinutesDraft(String(loadedSettings.idleNewSessionMinutes));
      setProviders(loadedProviders);
      const merged = new Map<string, SensitiveCardEntry>();
      for (const fixed of FIXED_SENSITIVE_CARDS) {
        merged.set(fixed.typeId, fixed);
      }
      if (Array.isArray(capabilities)) {
        for (const cap of capabilities) {
          if (cap.privacy && !isVaultTypeId(cap.typeId) && !merged.has(cap.typeId)) {
            merged.set(cap.typeId, { typeId: cap.typeId, title: cap.title || cap.typeId });
          }
        }
      }
      setSensitiveCards([...merged.values()]);
    } catch (err) {
      setErrorNotice(errMsg("加载 AI 设置失败", err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadAll(); }, [loadAll]);

  const persistSettings = useCallback(async (next: AiSettings) => {
    setSavingSettings(true);
    setErrorNotice(null);
    try {
      const saved = await aiSaveSettings(next);
      setSettings(saved);
      setIdleMinutesDraft(String(saved.idleNewSessionMinutes));
    } catch (err) {
      setErrorNotice(errMsg("保存 AI 设置失败", err));
    } finally {
      setSavingSettings(false);
    }
  }, []);

  const resetEditorTransient = () => {
    setProbeFeedback(null);
    setModelSearch("");
    setShowNonChatModels(false);
  };

  const openEditor = (provider?: AiProviderSummary) => {
    const nextForm = makeForm(provider);
    const cached = provider?.modelsCache ?? [];
    setForm(nextForm);
    setModels(cached);
    resetEditorTransient();
    // 已有缓存时记录签名，避免仅聚焦失焦就重复拉取
    lastAutoFetchSigRef.current = cached.length > 0 ? buildAutoFetchSignature(nextForm) : "";
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    resetEditorTransient();
  };

  const fetchModelsOnBlur = useCallback(async () => {
    if (!isReadyForAutoFetch(form)) return;
    const sig = buildAutoFetchSignature(form);
    if (sig === lastAutoFetchSigRef.current) return;
    lastAutoFetchSigRef.current = sig;
    setFetchingModels(true);
    setErrorNotice(null);
    try { setModels(await aiFetchProviderModels(buildProbeInput(form))); }
    catch (err) { setProbeFeedback({ ok: false, message: errMsg("拉取模型列表失败", err) }); }
    finally { setFetchingModels(false); }
  }, [form]);

  const handleTestProvider = async () => {
    if (!form.baseUrl.trim()) {
      setProbeFeedback({ ok: false, message: "请先填写 Base URL" });
      return;
    }
    setTestingProvider(true);
    setProbeFeedback(null);
    lastAutoFetchSigRef.current = buildAutoFetchSignature(form);
    try {
      const result = await aiTestProvider(buildProbeInput(form));
      setProbeFeedback({ ok: result.ok, latencyMs: result.latencyMs, message: result.message });
      if (Array.isArray(result.models) && result.models.length > 0) setModels(result.models);
    } catch (err) {
      setProbeFeedback({ ok: false, message: errMsg("测试连接失败", err) });
    } finally {
      setTestingProvider(false);
    }
  };

  const handleSelectModel = (item: AiModelInfo) => {
    setForm((prev) => ({
      ...prev,
      model: item.id,
      contextWindow: item.contextWindow && item.contextWindow > 0 ? String(item.contextWindow) : prev.contextWindow,
    }));
  };

  const handleSaveProvider = async () => {
    const name = form.name.trim();
    const baseUrl = form.baseUrl.trim();
    const model = form.model.trim();
    if (!name || !baseUrl || !model) {
      setErrorNotice("请完整填写名称、Base URL 与模型 ID");
      return;
    }
    setSavingProvider(true);
    setErrorNotice(null);
    setStatusNotice(null);
    try {
      const saved = await aiUpsertProvider({
        id: form.id, name, kind: form.kind, baseUrl, model,
        contextWindow: parseWindow(form.contextWindow),
        proxyUrl: form.proxyUrl.trim() || null,
        apiKey: form.apiKey.trim() || null,
        clearApiKey: form.clearApiKey,
      });
      setProviders((prev) => (prev.some((i) => i.id === saved.id) ? prev.map((i) => (i.id === saved.id ? saved : i)) : [...prev, saved]));
      setStatusNotice(`已保存服务商「${saved.name}」`);
      closeEditor();
    } catch (err) {
      setErrorNotice(errMsg("保存服务商失败", err));
    } finally {
      setSavingProvider(false);
    }
  };

  const handleDeleteProvider = async (provider: AiProviderSummary) => {
    setDeletingId(provider.id);
    setErrorNotice(null);
    setStatusNotice(null);
    try {
      await aiDeleteProvider(provider.id);
      setProviders((prev) => prev.filter((item) => item.id !== provider.id));
      setSettings((prev) => ({
        ...prev,
        defaultProviderId: prev.defaultProviderId === provider.id ? null : prev.defaultProviderId,
        summaryProviderId: prev.summaryProviderId === provider.id ? null : prev.summaryProviderId,
      }));
      if (form.id === provider.id) {
        closeEditor();
      }
      setStatusNotice(`已删除服务商「${provider.name}」`);
    } catch (err) {
      setErrorNotice(errMsg("删除服务商失败", err));
    } finally {
      setDeletingId(null);
    }
  };

  const handleCommitIdleMinutes = () => {
    const parsed = Number.parseInt(idleMinutesDraft, 10);
    const normalized = Number.isFinite(parsed) && parsed >= 1 ? parsed : settings.idleNewSessionMinutes;
    setIdleMinutesDraft(String(normalized));
    if (normalized !== settings.idleNewSessionMinutes) {
      void persistSettings({ ...settings, idleNewSessionMinutes: normalized });
    }
  };

  const handlePolicyChange = (typeId: string, rawValue: string) => {
    const nextPolicies = { ...settings.sensitiveAccessPolicies };
    if (rawValue === "") {
      delete nextPolicies[typeId];
    } else {
      nextPolicies[typeId] = rawValue as SensitiveAccessPolicy;
    }
    void persistSettings({ ...settings, sensitiveAccessPolicies: nextPolicies });
  };

  const runClearAction = async (kind: "ephemeral" | "all") => {
    const setBusy = kind === "all" ? setClearingAll : setClearingEphemeral;
    setBusy(true);
    setErrorNotice(null);
    setStatusNotice(null);
    try {
      if (kind === "all") {
        const removed = await aiClearAllSessions();
        setConfirmClearAll(false);
        setStatusNotice(`已清空全部 ${removed} 个 AI 会话（已保留服务商与密钥）`);
      } else {
        const removed = await aiClearEphemeralSessions();
        setStatusNotice(`已清理 ${removed} 个临时会话`);
      }
    } catch (err) {
      setErrorNotice(errMsg(kind === "all" ? "清空历史失败" : "清理临时会话失败", err));
    } finally {
      setBusy(false);
    }
  };

  const { visibleModels, nonChatCount } = useMemo(() => {
    const query = modelSearch.trim().toLowerCase();
    let totalNonChat = 0;
    const chat: AiModelInfo[] = [];
    const nonChat: AiModelInfo[] = [];
    for (const item of models) {
      if (item.isChat === false) {
        totalNonChat += 1;
      }
      if (query && !`${item.id} ${item.label ?? ""}`.toLowerCase().includes(query)) {
        continue;
      }
      if (item.isChat === false) {
        nonChat.push(item);
      } else {
        chat.push(item);
      }
    }
    return { visibleModels: showNonChatModels ? [...chat, ...nonChat] : chat, nonChatCount: totalNonChat };
  }, [models, modelSearch, showNonChatModels]);

  const kindMeta = getKindMeta(form.kind);
  const isOllama = form.kind === "ollama";

  return (
    <div data-testid="ai-settings-panel" className="space-y-5">
      {errorNotice ? <div role="alert" className="rounded-xl px-3.5 py-2.5 text-xs td-error-surface border td-border-soft">{errorNotice}</div> : null}
      {statusNotice ? <div role="status" className="rounded-xl px-3.5 py-2.5 text-xs td-success-surface border td-border-soft">{statusNotice}</div> : null}

      {/* 1. 模型服务商档案 */}
      <section className={SECTION_CLS}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Bot className="w-4 h-4 mt-0.5 text-[var(--td-accent)] shrink-0" />
            <div>
              <h2 className="text-sm font-semibold text-[var(--td-text-primary)]">模型服务商（Provider）</h2>
              <p className={`${LABEL_CLS} mt-0.5`}>API Key 使用系统 DPAPI 加密存储，设置页绝不回显明文</p>
            </div>
          </div>
          <button type="button" data-testid="ai-provider-add-btn" onClick={() => openEditor()} className={BTN_PRIMARY_CLS}><Plus className="w-3.5 h-3.5" />新增</button>
        </div>

        {loading ? (
          <div className="text-xs text-[var(--td-text-muted)] py-3">正在加载服务商配置…</div>
        ) : providers.length === 0 ? (
          <div className="rounded-xl td-surface-item border td-border-subtle px-4 py-5 text-center text-xs text-[var(--td-text-muted)]">
            尚未配置模型服务商，点击右上角「新增」接入云端 API 或本地 Ollama
          </div>
        ) : (
          <div className="space-y-2.5">
            {providers.map((provider) => {
              const isDefault = settings.defaultProviderId === provider.id;
              const isSummary = settings.summaryProviderId === provider.id;
              const keyLabel = provider.kind === "ollama" ? "免填（本地）" : provider.hasKey ? "已保存（DPAPI）" : "未保存";
              return (
                <div key={provider.id} data-testid={`ai-provider-row-${provider.id}`} className={`${ROW_CLS} flex flex-wrap items-center justify-between gap-3`}>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-[var(--td-text-primary)]">{provider.name}</span>
                      <span className="rounded-full px-2 py-0.5 text-[0.625rem] td-surface-hover text-[var(--td-text-muted)]">{getKindMeta(provider.kind).label}</span>
                      {isDefault ? <span className="rounded-full px-2 py-0.5 text-[0.625rem] font-medium border border-[var(--td-accent)] text-[var(--td-accent)]">默认对话</span> : null}
                      {isSummary ? <span className="rounded-full px-2 py-0.5 text-[0.625rem] font-medium td-success-surface">摘要压缩</span> : null}
                    </div>
                    <div className={`flex flex-wrap items-center gap-x-3 ${LABEL_CLS}`}>
                      <span>模型：{provider.model || "未指定"}</span>
                      <span>密钥：{keyLabel}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!isDefault ? <button type="button" onClick={() => void persistSettings({ ...settings, defaultProviderId: provider.id })} disabled={savingSettings} className={BTN_CLS}><Star className="w-3 h-3" />设为默认</button> : null}
                    <button type="button" onClick={() => void persistSettings({ ...settings, summaryProviderId: isSummary ? null : provider.id })} disabled={savingSettings} className={BTN_CLS}>{isSummary ? "取消压缩模型" : "设为压缩模型"}</button>
                    <button type="button" data-testid={`ai-provider-edit-${provider.id}`} onClick={() => openEditor(provider)} className={BTN_CLS}><Pencil className="w-3 h-3" />编辑</button>
                    <button type="button" data-testid={`ai-provider-delete-${provider.id}`} onClick={() => void handleDeleteProvider(provider)} disabled={deletingId === provider.id} className={BTN_DANGER_CLS}><Trash2 className="w-3 h-3" />删除</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {editorOpen ? (
          <div data-testid="ai-provider-editor" className="rounded-xl td-surface-item border td-border-soft p-4 space-y-3.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[var(--td-text-primary)]">{form.id ? "编辑服务商" : "新增服务商"}</h3>
              <button type="button" aria-label="关闭编辑表单" onClick={closeEditor} className="p-1 rounded-lg td-surface-hover text-[var(--td-text-muted)] cursor-pointer"><X className="w-3.5 h-3.5" /></button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className={LABEL_CLS}>名称</span>
                <input type="text" data-testid="ai-provider-name-input" value={form.name} onChange={(e) => patchForm({ name: e.target.value })} placeholder="例如：DeepSeek / 本地 Ollama" className={INPUT_CLS} />
              </label>
              <label className="space-y-1">
                <span className={LABEL_CLS}>协议</span>
                <select data-testid="ai-provider-kind-select" value={form.kind} onChange={(e) => patchForm({ kind: e.target.value as AiProviderKind })} className={INPUT_CLS}>
                  {PROVIDER_KIND_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </select>
              </label>
              <label className="space-y-1 sm:col-span-2">
                <span className={LABEL_CLS}>Base URL</span>
                <input type="text" data-testid="ai-provider-baseurl-input" value={form.baseUrl} onChange={(e) => patchForm({ baseUrl: e.target.value })} onBlur={() => void fetchModelsOnBlur()} placeholder={kindMeta.baseUrlPlaceholder} className={INPUT_CLS} />
              </label>
              <div className="space-y-1 sm:col-span-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={LABEL_CLS}>API Key{isOllama ? "（Ollama 本地免填）" : ""}</span>
                  {form.hasSavedKey ? (
                    <div className="flex items-center gap-2">
                      <span data-testid="ai-provider-key-saved-badge" className="inline-flex items-center gap-1 text-[0.6875rem] text-[var(--td-success)]">
                        <KeyRound className="w-3 h-3" />
                        {form.clearApiKey ? "将在保存后清除已存 Key" : "已加密保存（DPAPI）"}
                      </span>
                      <button type="button" data-testid="ai-provider-clear-key-btn" onClick={() => patchForm({ clearApiKey: !form.clearApiKey, apiKey: !form.clearApiKey ? "" : form.apiKey })} className="rounded px-1.5 py-0.5 text-[0.625rem] td-surface-hover border td-border-soft text-[var(--td-text-primary)] cursor-pointer">
                        {form.clearApiKey ? "撤销清除" : "清除 Key"}
                      </button>
                    </div>
                  ) : null}
                </div>
                <input type="password" autoComplete="new-password" data-testid="ai-provider-apikey-input" value={form.apiKey} disabled={form.clearApiKey} onChange={(e) => patchForm({ apiKey: e.target.value })} onBlur={() => void fetchModelsOnBlur()} placeholder={isOllama ? "本地 Ollama 可留空" : form.hasSavedKey ? "留空代表保持原 Key 不变" : "输入 API Key"} className={`${INPUT_CLS} disabled:opacity-50`} />
              </div>
              <label className="space-y-1 sm:col-span-2">
                <span className={LABEL_CLS}>自定义代理 URL（可选，HTTP / SOCKS5；Ollama 默认直连）</span>
                <input type="text" data-testid="ai-provider-proxy-input" value={form.proxyUrl} onChange={(e) => patchForm({ proxyUrl: e.target.value })} placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080" className={INPUT_CLS} />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button type="button" data-testid="ai-provider-test-btn" onClick={() => void handleTestProvider()} disabled={testingProvider || fetchingModels} className={BTN_CLS}>
                {testingProvider || fetchingModels ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                测试并拉取模型
              </button>
              {probeFeedback ? (
                <span data-testid="ai-provider-probe-feedback" className={`text-[0.6875rem] ${probeFeedback.ok ? "text-[var(--td-success)]" : "text-[var(--td-danger)]"}`}>
                  {probeFeedback.ok && probeFeedback.latencyMs !== undefined ? `成功（${probeFeedback.latencyMs} ms）` : "失败"}
                  {probeFeedback.message ? `：${probeFeedback.message}` : ""}
                </span>
              ) : null}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="space-y-1 sm:col-span-2">
                <span className={LABEL_CLS}>模型 ID（可从下方选择，也可直接手动输入自定义模型）</span>
                <input type="text" data-testid="ai-provider-model-input" value={form.model} onChange={(e) => patchForm({ model: e.target.value })} placeholder="例如：gpt-4o-mini / claude-sonnet-4-20250514" className={INPUT_CLS} />
              </label>
              <label className="space-y-1">
                <span className={LABEL_CLS}>上下文窗口</span>
                <input type="number" min={1024} step={1024} data-testid="ai-provider-context-input" value={form.contextWindow} onChange={(e) => patchForm({ contextWindow: e.target.value })} className={INPUT_CLS} />
              </label>
            </div>

            {models.length > 0 ? (
              <div className="rounded-lg border td-border-subtle p-2.5 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[160px]">
                    <Search className="w-3 h-3 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--td-text-muted)]" />
                    <input type="text" data-testid="ai-model-search-input" value={modelSearch} onChange={(e) => setModelSearch(e.target.value)} placeholder="搜索已拉取的模型…" className={`${INPUT_CLS} pl-7 py-1 text-[0.6875rem]`} />
                  </div>
                  {nonChatCount > 0 ? (
                    <button type="button" data-testid="ai-toggle-nonchat-btn" onClick={() => setShowNonChatModels((prev) => !prev)} className="rounded-lg px-2 py-1 text-[0.6875rem] td-surface-hover border td-border-soft text-[var(--td-text-muted)] cursor-pointer">
                      {showNonChatModels ? `折叠非对话模型（${nonChatCount}）` : `展开非对话模型（${nonChatCount}）`}
                    </button>
                  ) : null}
                </div>
                <div data-testid="ai-model-list" className="max-h-40 overflow-y-auto space-y-1">
                  {visibleModels.map((item) => (
                    <button key={item.id} type="button" onClick={() => handleSelectModel(item)} className={`w-full text-left rounded-md px-2.5 py-1.5 text-[0.6875rem] flex items-center justify-between gap-2 td-surface-hover cursor-pointer ${item.isChat === false ? "opacity-75" : ""}`}>
                      <span className="truncate text-[var(--td-text-primary)] flex items-center gap-1.5">
                        {form.model === item.id ? <Check className="w-3 h-3 text-[var(--td-accent)] shrink-0" /> : null}
                        <span className="truncate">{item.label || item.id}{item.isChat === false ? "（非对话）" : ""}</span>
                      </span>
                      {item.contextWindow ? <span className="text-[0.625rem] text-[var(--td-text-muted)] shrink-0">{item.contextWindow.toLocaleString()}</span> : null}
                    </button>
                  ))}
                  {visibleModels.length === 0 ? <div className={`px-2 py-2 ${LABEL_CLS}`}>无匹配模型，可在上方输入框手动输入自定义模型 ID</div> : null}
                </div>
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button type="button" onClick={closeEditor} className={BTN_CLS}>取消</button>
              <button type="button" data-testid="ai-provider-save-btn" onClick={() => void handleSaveProvider()} disabled={savingProvider} className={BTN_PRIMARY_CLS}>{savingProvider ? "保存中…" : "保存"}</button>
            </div>
          </div>
        ) : null}
      </section>

      {/* 2. 上下文与执行策略 */}
      <section className={SECTION_CLS}>
        <div>
          <h2 className="text-sm font-semibold text-[var(--td-text-primary)]">上下文与执行策略</h2>
          <p className={`${LABEL_CLS} mt-0.5`}>控制长对话自动摘要压缩、闲置新会话与写操作确认策略</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="space-y-1">
            <span className="text-xs text-[var(--td-text-primary)]">自动摘要压缩阈值</span>
            <select data-testid="ai-compact-threshold-select" value={settings.autoCompactThresholdPct} onChange={(e) => void persistSettings({ ...settings, autoCompactThresholdPct: Number(e.target.value) })} className={INPUT_CLS}>
              {COMPACT_THRESHOLD_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-xs text-[var(--td-text-primary)]">闲置新会话时长（分钟）</span>
            <input type="number" min={1} data-testid="ai-idle-minutes-input" value={idleMinutesDraft} onChange={(e) => setIdleMinutesDraft(e.target.value)} onBlur={handleCommitIdleMinutes} onKeyDown={(e) => { if (e.key === "Enter") { handleCommitIdleMinutes(); } }} className={INPUT_CLS} />
          </label>
        </div>
        <label className="flex items-center justify-between gap-3 pt-2 border-t td-border-subtle cursor-pointer">
          <div>
            <div className="text-xs font-medium text-[var(--td-text-primary)]">写操作（write）策略</div>
            <div className={LABEL_CLS}>
              {settings.confirmWrite ? "当前：每次执行写操作前需人工确认" : "当前：普通写操作默认自动执行（高危动作仍强制确认）"}
            </div>
          </div>
          <input type="checkbox" data-testid="ai-confirm-write-switch" className="td-switch shrink-0" checked={settings.confirmWrite} onChange={(e) => void persistSettings({ ...settings, confirmWrite: e.target.checked })} />
        </label>
      </section>

      {/* 3. 敏感数据 AI 授权（独立于「隐私锁」） */}
      <section className={SECTION_CLS}>
        <div className="flex items-start gap-2.5">
          <ShieldAlert className="w-4 h-4 mt-0.5 text-[var(--td-accent)] shrink-0" />
          <div>
            <h2 className="text-sm font-semibold text-[var(--td-text-primary)]">敏感数据 AI 授权</h2>
            <p className={`${LABEL_CLS} mt-0.5`}>即使关闭隐私锁，以下授权策略依然强制生效</p>
          </div>
        </div>
        <div className="space-y-2">
          {/* 系统级永久锁定行：绝无开关或下拉框 */}
          <div data-testid="ai-policy-vault-row" className={`${ROW_CLS} flex items-center gap-2 text-xs text-[var(--td-text-primary)]`}>
            <ShieldBan className="w-3.5 h-3.5 text-[var(--td-danger)] shrink-0" />
            <span>vault（密钥保险箱）：系统级永久禁止，不可开启</span>
          </div>
          {sensitiveCards.map((card) => (
            <div key={card.typeId} data-testid={`ai-policy-row-${card.typeId}`} className={`${ROW_CLS} flex flex-wrap items-center justify-between gap-3`}>
              <div className="text-xs text-[var(--td-text-primary)]">
                <span className="font-medium">{card.title}</span>
                <span className={`ml-1.5 ${LABEL_CLS}`}>（{card.typeId}）</span>
              </div>
              <select aria-label={`${card.title} AI 授权策略`} data-testid={`ai-policy-select-${card.typeId}`} value={settings.sensitiveAccessPolicies[card.typeId] ?? ""} onChange={(e) => handlePolicyChange(card.typeId, e.target.value)} className="rounded-lg px-2.5 py-1 text-xs td-input-surface border td-border-soft text-[var(--td-text-primary)] outline-none">
                <option value="">默认（按模型）</option>
                <option value="deny">禁止 AI 访问</option>
                <option value="confirm">每次确认</option>
                <option value="allow">自动允许</option>
              </select>
            </div>
          ))}
        </div>
        <p className={`${LABEL_CLS} leading-relaxed`}>
          未单独设置时：云端模型默认 <code className="font-mono">每次确认</code>，本地 Ollama 默认{" "}
          <code className="font-mono">自动允许</code>；删除/清空/<code className="font-mono">commands.run</code>/
          <code className="font-mono">mail.send</code> 即使本地 Ollama 也始终强制确认
        </p>
      </section>

      {/* 4. AI 历史清理 */}
      <section className={SECTION_CLS}>
        <div>
          <h2 className="text-sm font-semibold text-[var(--td-text-primary)]">AI 历史清理</h2>
          <p className={`${LABEL_CLS} mt-0.5`}>清理历史对话不会影响已配置的模型服务商与加密密钥</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button type="button" data-testid="ai-clear-ephemeral-btn" onClick={() => void runClearAction("ephemeral")} disabled={clearingEphemeral || clearingAll} className={BTN_CLS}>{clearingEphemeral ? "清理中…" : "清理临时会话"}</button>
          {!confirmClearAll ? (
            <button type="button" data-testid="ai-clear-all-btn" onClick={() => setConfirmClearAll(true)} disabled={clearingEphemeral || clearingAll} className={BTN_DANGER_CLS}>清空全部 AI 历史</button>
          ) : (
            <div data-testid="ai-clear-all-confirm" className="flex flex-wrap items-center gap-2 rounded-lg td-surface-item border td-border-soft px-3 py-1.5">
              <span className="text-[0.6875rem] text-[var(--td-text-primary)]">确定清空全部会话与消息？（保留 Provider 与 Key）</span>
              <button type="button" data-testid="ai-clear-all-confirm-btn" onClick={() => void runClearAction("all")} disabled={clearingAll} className={`${BTN_DANGER_CLS} py-1 text-[0.6875rem] font-medium`}>{clearingAll ? "清空中…" : "确认清空"}</button>
              <button type="button" onClick={() => setConfirmClearAll(false)} disabled={clearingAll} className={`${BTN_CLS} py-1 text-[0.6875rem]`}>取消</button>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
