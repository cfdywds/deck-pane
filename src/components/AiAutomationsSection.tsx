// AI 设置页事件驱动自动化规则 CRUD 子组件（禁止绑定 vault / vault.* 主题）
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import { aiDeleteAutomation, aiListAutomations, aiUpsertAutomation, isForbiddenVaultTopic } from "../shared/aiExtrasIpc";
import type { AiAutomation, AiAutomationActionKind } from "../shared/aiExtrasIpc";
import { busDescribeCard, busListCapabilities } from "../shared/ipc";
import type { CardCapabilitySummary } from "../shared/types";
import { ThemedSelect } from "./ThemedSelect";
import type { ThemedSelectOption } from "./ThemedSelect";

const SECTION_CLS = "rounded-2xl td-surface p-5 border td-border-soft space-y-4";
const ROW_CLS = "rounded-xl td-surface-item border td-border-soft px-3.5 py-2.5";
const INPUT_CLS = "w-full rounded-lg px-3 py-1.5 text-xs td-input-surface border td-border-soft text-[var(--td-text-primary)] outline-none";
const BTN_CLS = "inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs td-surface-hover border td-border-soft text-[var(--td-text-primary)] cursor-pointer disabled:opacity-50";
const BTN_PRIMARY_CLS = "inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium bg-[var(--td-accent)] text-white cursor-pointer disabled:opacity-50";
const ICON_BTN_CLS = "rounded-lg p-1.5 text-[var(--td-text-muted)] td-surface-hover cursor-pointer disabled:opacity-50";
const LABEL_CLS = "text-[0.6875rem] text-[var(--td-text-muted)]";
const DEFAULT_COOLDOWN_SECS = 60;

const CUSTOM_TOPIC_VALUE = "__custom__";
const CUSTOM_TOPIC_OPTION: ThemedSelectOption = {
  value: CUSTOM_TOPIC_VALUE,
  label: "自定义事件主题…",
  hint: "支持 prefix.* 通配符",
};

const ACTION_OPTIONS: ReadonlyArray<ThemedSelectOption> = [
  { value: "capsule-notify", label: "弹胶囊通知" },
  { value: "ai-summary", label: "只读 AI 摘要" },
];

interface AutomationFormState {
  id: string | null;
  name: string;
  topic: string;
  actionKind: AiAutomationActionKind;
  promptTemplate: string;
  enabled: boolean;
  cooldownSecs: string;
}

const emptyForm = (): AutomationFormState => ({
  id: null,
  name: "",
  topic: "",
  actionKind: "capsule-notify",
  promptTemplate: "",
  enabled: true,
  cooldownSecs: String(DEFAULT_COOLDOWN_SECS),
});
const actionLabel = (kind: AiAutomationActionKind) => (kind === "ai-summary" ? "只读 AI 摘要" : "弹胶囊通知");
const errorText = (prefix: string, err: unknown) => `${prefix}：${err instanceof Error ? err.message : String(err)}`;

export interface AiAutomationsSectionProps {
  /** 可选：由父组件传入的能力摘要，避免重复调用 busListCapabilities */
  capabilities?: CardCapabilitySummary[];
  onStatus?: (message: string) => void;
  onError?: (message: string) => void;
}

/**
 * 事件驱动自动化规则区：监听总线主题并触发胶囊通知或只读 AI 摘要
 */
export function AiAutomationsSection({ capabilities, onStatus, onError }: AiAutomationsSectionProps) {
  const [rules, setRules] = useState<AiAutomation[]>([]);
  const [loading, setLoading] = useState(true);
  const [topicOptions, setTopicOptions] = useState<ThemedSelectOption[]>([]);
  const [topicsLoading, setTopicsLoading] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [customTopicMode, setCustomTopicMode] = useState(false);
  const [form, setForm] = useState<AutomationFormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const presetTopicValues = useMemo(() => new Set(topicOptions.map((item) => item.value)), [topicOptions]);
  const selectTopicOptions = useMemo<ThemedSelectOption[]>(
    () => [...topicOptions, CUSTOM_TOPIC_OPTION],
    [topicOptions],
  );
  const showCustomTopicInput = customTopicMode || (Boolean(form.topic) && !presetTopicValues.has(form.topic));
  const topicSelectValue = showCustomTopicInput ? CUSTOM_TOPIC_VALUE : form.topic;

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const list = await aiListAutomations();
      setRules(Array.isArray(list) ? list : []);
    } catch (err) {
      onErrorRef.current?.(errorText("加载自动化规则失败", err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  // 动态拉取已注册卡片的 emit 事件主题（排除禁用、vault 与 folder_mirror）
  useEffect(() => {
    let cancelled = false;
    const loadEmitTopics = async () => {
      setTopicsLoading(true);
      try {
        const caps = capabilities !== undefined ? capabilities : await busListCapabilities(true);
        if (!Array.isArray(caps) || cancelled) {
          return;
        }
        const candidates = caps.filter(
          (cap) =>
            !cap.disabledByPolicy &&
            !isForbiddenVaultTopic(cap.typeId) &&
            cap.typeId !== "folder_mirror" &&
            cap.emitCount > 0,
        );
        if (candidates.length === 0) {
          if (!cancelled) {
            setTopicOptions([]);
          }
          return;
        }
        const settled = await Promise.allSettled(
          candidates.map(async (cap) => ({ cap, detail: await busDescribeCard(cap.typeId) })),
        );
        if (cancelled) {
          return;
        }
        const merged = new Map<string, ThemedSelectOption>();
        for (const result of settled) {
          if (result.status !== "fulfilled" || !result.value.detail?.apis) {
            continue;
          }
          const { cap, detail } = result.value;
          for (const api of detail.apis) {
            if (api.kind !== "emit" || isForbiddenVaultTopic(api.id) || merged.has(api.id)) {
              continue;
            }
            merged.set(api.id, {
              value: api.id,
              label: `${api.title}（${cap.title}）`,
              hint: api.id,
            });
          }
        }
        setTopicOptions([...merged.values()]);
      } catch {
        // 浏览器预览或局部 mock 环境忽略事件主题拉取失败，仍可手填自定义主题
      } finally {
        if (!cancelled) {
          setTopicsLoading(false);
        }
      }
    };
    void loadEmitTopics();
    return () => {
      cancelled = true;
    };
  }, [capabilities]);

  const openCreate = () => {
    setForm(emptyForm());
    setCustomTopicMode(false);
    setFormError(null);
    setEditorOpen(true);
  };

  const openEdit = (rule: AiAutomation) => {
    setForm({
      id: rule.id,
      name: rule.name,
      topic: rule.topic,
      actionKind: rule.actionKind,
      promptTemplate: rule.promptTemplate,
      enabled: rule.enabled,
      cooldownSecs: String(rule.cooldownSecs ?? DEFAULT_COOLDOWN_SECS),
    });
    setCustomTopicMode(!presetTopicValues.has(rule.topic));
    setFormError(null);
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    setCustomTopicMode(false);
    setFormError(null);
    setForm(emptyForm());
  };

  const handleTopicSelect = (selected: string) => {
    if (formError) {
      setFormError(null);
    }
    if (selected === CUSTOM_TOPIC_VALUE) {
      setCustomTopicMode(true);
      setForm((prev) => ({
        ...prev,
        topic: presetTopicValues.has(prev.topic) ? "" : prev.topic,
      }));
      return;
    }
    setCustomTopicMode(false);
    setForm((prev) => ({ ...prev, topic: selected }));
  };

  const handleSave = async () => {
    const name = form.name.trim();
    const topic = form.topic.trim();
    const promptTemplate = form.promptTemplate.trim();
    if (!name || !topic || !promptTemplate) {
      const msg = "请完整填写规则名称、事件主题与模板内容";
      setFormError(msg);
      onError?.(msg);
      return;
    }
    if (isForbiddenVaultTopic(topic)) {
      const msg = "安全限制：禁止监听 vault 或 vault.* 相关事件主题";
      setFormError(msg);
      onError?.(msg);
      return;
    }
    const parsed = Number.parseInt(form.cooldownSecs, 10);
    const cooldownSecs = Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_COOLDOWN_SECS;
    setSaving(true);
    setFormError(null);
    try {
      const saved = await aiUpsertAutomation({ id: form.id, name, topic, actionKind: form.actionKind, promptTemplate, enabled: form.enabled, cooldownSecs });
      setRules((prev) => (prev.some((i) => i.id === saved.id) ? prev.map((i) => (i.id === saved.id ? saved : i)) : [...prev, saved]));
      setEditorOpen(false);
      onStatus?.(form.id ? `已更新规则「${saved.name}」` : `已新增规则「${saved.name}」`);
    } catch (err) {
      const msg = errorText("保存自动化规则失败", err);
      setFormError(msg);
      onError?.(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (rule: AiAutomation, enabled: boolean) => {
    setBusyId(rule.id);
    try {
      const updated = await aiUpsertAutomation({ id: rule.id, name: rule.name, topic: rule.topic, actionKind: rule.actionKind, promptTemplate: rule.promptTemplate, enabled, cooldownSecs: rule.cooldownSecs });
      setRules((prev) => prev.map((i) => (i.id === rule.id ? updated : i)));
      onStatus?.(enabled ? `已启用「${rule.name}」` : `已停用「${rule.name}」`);
    } catch (err) {
      onError?.(errorText("切换自动化规则状态失败", err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (rule: AiAutomation) => {
    setBusyId(rule.id);
    try {
      await aiDeleteAutomation(rule.id);
      setRules((prev) => prev.filter((i) => i.id !== rule.id));
      if (form.id === rule.id) closeEditor();
      onStatus?.(`已删除规则「${rule.name}」`);
    } catch (err) {
      onError?.(errorText("删除自动化规则失败", err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className={SECTION_CLS} data-testid="ai-automations-section">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[var(--td-text-primary)]">事件驱动自动化</h2>
          <p className={`${LABEL_CLS} mt-0.5`}>响应卡片事件（如 pomodoro.finished / mail.synced），仅允许弹通知或只读摘要，禁止接入 vault.*</p>
        </div>
        <button type="button" data-testid="ai-automation-new-btn" onClick={openCreate} className={BTN_CLS}>
          <Plus className="w-3.5 h-3.5" />
          <span>新增规则</span>
        </button>
      </div>

      {editorOpen ? (
        <div data-testid="ai-automation-editor" className="rounded-xl td-surface-item border td-border-soft p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--td-text-primary)]">{form.id ? "编辑自动化规则" : "新增自动化规则"}</span>
            <button type="button" aria-label="关闭规则编辑" onClick={closeEditor} className="rounded-lg p-1 text-[var(--td-text-muted)] td-surface-hover cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {formError ? <div role="alert" data-testid="ai-automation-validation-error" className="rounded-lg td-error-surface border td-border-soft px-3 py-1.5 text-[0.6875rem]">{formError}</div> : null}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className={LABEL_CLS}>规则名称</span>
              <input type="text" data-testid="ai-automation-name-input" value={form.name} onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))} placeholder="例如：番茄钟结束提醒" className={INPUT_CLS} />
            </label>
            <div className="space-y-1">
              <span className={LABEL_CLS}>事件主题（禁止 vault.*）</span>
              <ThemedSelect
                testId="ai-automation-topic-select"
                ariaLabel="事件主题"
                value={topicSelectValue}
                options={selectTopicOptions}
                placeholder={topicsLoading ? "正在加载事件主题…" : "选择卡片事件主题…"}
                onChange={handleTopicSelect}
              />
              {showCustomTopicInput ? (
                <input
                  type="text"
                  data-testid="ai-automation-topic-input"
                  value={form.topic}
                  onChange={(e) => {
                    setForm((p) => ({ ...p, topic: e.target.value }));
                    if (formError) setFormError(null);
                  }}
                  placeholder="pomodoro.finished 或 mail.*"
                  className={`${INPUT_CLS} mt-1.5`}
                />
              ) : null}
            </div>
            <div className="space-y-1">
              <span className={LABEL_CLS}>触发动作</span>
              <ThemedSelect
                testId="ai-automation-action-select"
                ariaLabel="触发动作"
                value={form.actionKind}
                options={ACTION_OPTIONS}
                onChange={(val) => setForm((p) => ({ ...p, actionKind: val as AiAutomationActionKind }))}
              />
            </div>
            <label className="space-y-1">
              <span className={LABEL_CLS}>冷却秒数</span>
              <input type="number" min={0} data-testid="ai-automation-cooldown-input" value={form.cooldownSecs} onChange={(e) => setForm((p) => ({ ...p, cooldownSecs: e.target.value }))} className={INPUT_CLS} />
            </label>
          </div>
          <label className="block space-y-1">
            <span className={LABEL_CLS}>模板内容（支持 <code className="font-mono">{"{{topic}}"}</code> 与 <code className="font-mono">{"{{payload}}"}</code> 占位符）</span>
            <textarea rows={2} data-testid="ai-automation-template-input" value={form.promptTemplate} onChange={(e) => setForm((p) => ({ ...p, promptTemplate: e.target.value }))} placeholder="收到事件 {{topic}}：{{payload}}，请简短提醒我休息" className={`${INPUT_CLS} resize-y`} />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-[var(--td-text-primary)] cursor-pointer">
              <input type="checkbox" data-testid="ai-automation-enabled-switch" className="td-switch shrink-0" checked={form.enabled} onChange={(e) => setForm((p) => ({ ...p, enabled: e.target.checked }))} />
              <span>保存后立即启用</span>
            </label>
            <div className="flex items-center gap-2">
              <button type="button" onClick={closeEditor} className={BTN_CLS}>取消</button>
              <button type="button" data-testid="ai-automation-save-btn" onClick={() => void handleSave()} disabled={saving} className={BTN_PRIMARY_CLS}>
                {saving ? "保存中…" : "保存"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {loading && rules.length === 0 ? (
        <div className={`${ROW_CLS} flex items-center gap-2 text-xs text-[var(--td-text-muted)]`}>
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>正在加载自动化规则…</span>
        </div>
      ) : rules.length === 0 ? (
        <div data-testid="ai-automation-empty" className={`${ROW_CLS} text-xs text-[var(--td-text-muted)]`}>暂无自动化规则</div>
      ) : (
        <div data-testid="ai-automation-list" className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
          {rules.map((rule) => {
            const busy = busyId === rule.id;
            return (
              <div key={rule.id} data-testid={`ai-automation-row-${rule.id}`} className={`${ROW_CLS} flex items-start justify-between gap-3`}>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-medium text-[var(--td-text-primary)] truncate">{rule.name}</span>
                    <span className="rounded px-1.5 py-0.5 text-[0.625rem] border td-border-subtle text-[var(--td-accent)] font-mono">{rule.topic}</span>
                    <span className="rounded px-1.5 py-0.5 text-[0.625rem] border td-border-subtle text-[var(--td-text-muted)]">{actionLabel(rule.actionKind)} · 冷却 {rule.cooldownSecs}s</span>
                  </div>
                  <div className={`${LABEL_CLS} line-clamp-2 break-words`}>{rule.promptTemplate}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <input type="checkbox" aria-label={`启用规则 ${rule.name}`} data-testid={`ai-automation-toggle-${rule.id}`} className="td-switch shrink-0" checked={rule.enabled} disabled={busy} onChange={(e) => void handleToggle(rule, e.target.checked)} />
                  <button type="button" aria-label={`编辑规则 ${rule.name}`} data-testid={`ai-automation-edit-${rule.id}`} disabled={busy} onClick={() => openEdit(rule)} className={ICON_BTN_CLS}>
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button type="button" aria-label={`删除规则 ${rule.name}`} data-testid={`ai-automation-delete-${rule.id}`} disabled={busy} onClick={() => void handleDelete(rule)} className={`${ICON_BTN_CLS} hover:text-[var(--td-danger)]`}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
