// 卡片消息总线快捷 API 说明与在线试调弹窗（仅对声明了 busContract 的卡片开放）
import { useEffect, useState } from "react";
import { Check, Copy, Play, X } from "lucide-react";
import { busCall, busDescribeCard, busPublish, getIngressStatus } from "../shared/ipc";
import type {
  CardBusApiSpec,
  CardCapabilityDetail,
  CardInstance,
  IngressStatus,
} from "../shared/types";
import { resolveCardBusTypeId } from "../shared/cardBus";
import { ModalPortal } from "./ModalPortal";

interface Props {
  card: CardInstance;
  onClose: () => void;
}

const RISK_LABEL: Record<string, { label: string; cls: string }> = {
  read: {
    label: "只读",
    cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  },
  write: {
    label: "写入",
    cls: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  },
  destructive: {
    label: "破坏性",
    cls: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  },
  sensitive: {
    label: "敏感",
    cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  },
};

function extractSchemaParams(schema?: Record<string, unknown>): Array<{
  name: string;
  type: string;
  required: boolean;
  enumValues?: string[];
}> {
  if (!schema || typeof schema !== "object") return [];
  const props = schema.properties;
  if (!props || typeof props !== "object" || Array.isArray(props)) return [];
  const reqSet = new Set<string>(
    Array.isArray(schema.required)
      ? schema.required.filter((x): x is string => typeof x === "string")
      : [],
  );
  return Object.entries(props as Record<string, unknown>).map(([name, raw]) => {
    const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    return {
      name,
      type: typeof obj.type === "string" ? obj.type : "any",
      required: reqSet.has(name),
      enumValues: Array.isArray(obj.enum)
        ? obj.enum.map((v) => String(v))
        : undefined,
    };
  });
}

function buildCurlExample(
  typeId: string,
  cardId: string,
  multiInstance: boolean,
  api: CardBusApiSpec,
  ingress: IngressStatus | null,
): string {
  const base = ingress?.endpoint
    ? ingress.endpoint.replace(/\/v1\/events$/, "")
    : "http://127.0.0.1:<PORT>";
  const sample = JSON.stringify(api.example ?? {});
  if (api.kind === "emit") {
    return `curl -X POST "${base}/v1/events" -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" -d '${JSON.stringify({
      topic: api.id,
      source: { id: "external-cli", name: "CLI" },
      payload: api.example ?? {},
    })}'`;
  }
  const target = multiInstance ? { typeId, cardId } : { typeId };
  return `curl -X POST "${base}/v1/call" -H "Authorization: Bearer <TOKEN>" -H "Content-Type: application/json" -d '${JSON.stringify({
    target,
    action: api.id,
    kind: api.kind,
    params: JSON.parse(sample),
  })}'`;
}

let openCardApiModalCount = 0;

/** 当前是否有卡片总线 API 说明弹窗处于打开状态（供机械轮转舞台等防误收起复用） */
export function isCardApiModalOpen(): boolean {
  return openCardApiModalCount > 0;
}

export function CardApiModal({ card, onClose }: Props) {
  const typeId = resolveCardBusTypeId(card);
  const [detail, setDetail] = useState<CardCapabilityDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ingress, setIngress] = useState<IngressStatus | null>(null);
  const [activeGroup, setActiveGroup] = useState<"command" | "query" | "emit">("command");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [testingApi, setTestingApi] = useState<string | null>(null);
  const [testOutput, setTestOutput] = useState<Record<string, string>>({});

  // 挂载期间登记打开计数，避免宿主预览态/浮层因 Portal 移出 DOM 子树而在 pointerleave 时误卸载本弹窗
  useEffect(() => {
    openCardApiModalCount += 1;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      openCardApiModalCount = Math.max(0, openCardApiModalCount - 1);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose]);

  useEffect(() => {
    let active = true;
    void busDescribeCard(typeId)
      .then((res) => {
        if (!active) return;
        setDetail(res);
        if (res.apis.some((a) => a.kind === "command")) {
          setActiveGroup("command");
        } else if (res.apis.some((a) => a.kind === "query")) {
          setActiveGroup("query");
        } else {
          setActiveGroup("emit");
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "未找到该卡片的 API 契约");
      });
    if (typeof getIngressStatus === "function") {
      void getIngressStatus()
        .then((s) => {
          if (active) setIngress(s);
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [typeId]);

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1500);
    });
  };

  const handleTryRun = async (api: CardBusApiSpec) => {
    setTestingApi(api.id);
    try {
      if (api.kind === "emit") {
        const res = await busPublish({
          topic: api.id,
          source: { kind: "card", id: card.id, name: card.title },
          payload: api.example ?? {},
        });
        setTestOutput((prev) => ({
          ...prev,
          [api.id]: JSON.stringify(res, null, 2),
        }));
      } else {
        const res = await busCall({
          source: { kind: "ai", id: "api-panel", name: "API 试调面板" },
          target: {
            typeId,
            ...(detail?.multiInstance ? { cardId: card.id } : {}),
          },
          action: api.id,
          kind: api.kind,
          params: api.example ?? {},
        });
        setTestOutput((prev) => ({
          ...prev,
          [api.id]: JSON.stringify(res, null, 2),
        }));
      }
    } catch (err) {
      setTestOutput((prev) => ({
        ...prev,
        [api.id]: JSON.stringify(
          { ok: false, error: err instanceof Error ? err.message : String(err) },
          null,
          2,
        ),
      }));
    } finally {
      setTestingApi(null);
    }
  };

  const groupedApis = (detail?.apis ?? []).filter((a) => a.kind === activeGroup);
  const countOf = (kind: "command" | "query" | "emit") =>
    (detail?.apis ?? []).filter((a) => a.kind === kind).length;

  return (
    <ModalPortal>
      <div
        data-hit-region="modal"
        data-testid="card-api-modal"
        onClick={onClose}
        className="fixed inset-0 z-[120] flex items-center justify-center td-backdrop p-4"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-2xl max-h-[82vh] flex flex-col rounded-2xl border td-border-soft td-modal-surface shadow-2xl text-[var(--td-text-primary)] overflow-hidden"
        >
          <div className="flex items-start justify-between gap-3 px-5 py-4 border-b td-border-subtle">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-semibold">{card.title} · 总线 API</h3>
                <button
                  type="button"
                  onClick={() => copyText("typeId", typeId)}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.6875rem] font-mono td-surface-item hover:brightness-95"
                  title="复制卡片类型 typeId"
                >
                  {typeId}
                  {copiedKey === "typeId" ? <Check size={11} /> : <Copy size={11} />}
                </button>
                <button
                  type="button"
                  onClick={() => copyText("cardId", card.id)}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.6875rem] font-mono td-surface-item text-[var(--td-text-muted)] hover:brightness-95"
                  title="复制当前实例 cardId"
                >
                  ID: {card.id.slice(0, 8)}
                  {copiedKey === "cardId" ? <Check size={11} /> : <Copy size={11} />}
                </button>
              </div>
              {detail?.summary && (
                <p className="mt-1 text-xs text-[var(--td-text-muted)]">{detail.summary}</p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭 API 面板"
              className="w-7 h-7 rounded-lg flex items-center justify-center td-surface-hover shrink-0"
            >
              <X size={15} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            {error && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300">
                {error}
              </div>
            )}

            {detail?.disabledByPolicy && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
                {detail.disabledReason ?? "该卡片已按安全策略禁用消息总线接口"}
              </div>
            )}

            {detail && !detail.disabledByPolicy && (
              <>
                <div className="flex items-center gap-2 border-b td-border-subtle pb-2">
                  {(
                    [
                      ["command", `指令 (${countOf("command")})`],
                      ["query", `查询 (${countOf("query")})`],
                      ["emit", `事件 (${countOf("emit")})`],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      data-testid={`card-api-tab-${key}`}
                      onClick={() => setActiveGroup(key)}
                      className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                        activeGroup === key
                          ? "bg-[var(--td-accent)] text-white"
                          : "td-surface-item text-[var(--td-text-primary)] hover:brightness-95"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  {detail.privacyLocked && (
                    <span className="ml-auto rounded-md bg-amber-500/15 px-2 py-0.5 text-[0.6875rem] text-amber-700 dark:text-amber-300">
                      隐私锁已锁定
                    </span>
                  )}
                </div>

                {groupedApis.length === 0 ? (
                  <div className="py-6 text-center text-xs text-[var(--td-text-muted)]">
                    当前分类暂无开放接口
                  </div>
                ) : (
                  <div className="space-y-3">
                    {groupedApis.map((api) => {
                      const params = extractSchemaParams(api.inputSchema);
                      const riskMeta = RISK_LABEL[api.risk ?? "read"] ?? RISK_LABEL.read;
                      const curlText = buildCurlExample(
                        typeId,
                        card.id,
                        detail.multiInstance,
                        api,
                        ingress,
                      );
                      return (
                        <div
                          key={api.id}
                          className="rounded-xl border td-border-subtle td-surface-item p-3 space-y-2.5"
                        >
                          <div className="flex items-start justify-between gap-2 flex-wrap">
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-semibold">{api.title}</span>
                                <code className="text-[0.6875rem] rounded td-surface px-1.5 py-0.5 border td-border-subtle">
                                  {api.id}
                                </code>
                                <span className={`rounded px-1.5 py-0.5 text-[0.625rem] font-medium ${riskMeta.cls}`}>
                                  {riskMeta.label}
                                </span>
                                {api.handler && (
                                  <span className="rounded px-1.5 py-0.5 text-[0.625rem] td-surface border td-border-subtle text-[var(--td-text-muted)]">
                                    {api.handler === "backend" ? "后端" : "前端"}
                                  </span>
                                )}
                              </div>
                              <p className="text-[0.6875rem] text-[var(--td-text-muted)]">
                                {api.description}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => copyText(`curl:${api.id}`, curlText)}
                                className="inline-flex items-center gap-1 rounded-lg border td-border-subtle td-surface px-2 py-1 text-[0.6875rem] hover:border-[var(--td-accent)]"
                              >
                                {copiedKey === `curl:${api.id}` ? <Check size={11} /> : <Copy size={11} />}
                                复制 curl
                              </button>
                              <button
                                type="button"
                                disabled={testingApi === api.id}
                                onClick={() => void handleTryRun(api)}
                                className="inline-flex items-center gap-1 rounded-lg bg-[var(--td-accent)] text-white px-2.5 py-1 text-[0.6875rem] disabled:opacity-60"
                              >
                                <Play size={11} />
                                {testingApi === api.id ? "调用中..." : "试调"}
                              </button>
                            </div>
                          </div>

                          {params.length > 0 && (
                            <div className="rounded-lg td-surface border td-border-subtle overflow-hidden">
                              <table className="w-full text-left text-[0.6875rem]">
                                <thead className="border-b td-border-subtle text-[var(--td-text-muted)]">
                                  <tr>
                                    <th className="px-2 py-1 font-medium">参数</th>
                                    <th className="px-2 py-1 font-medium">类型</th>
                                    <th className="px-2 py-1 font-medium">说明</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {params.map((p) => (
                                    <tr key={p.name} className="border-t td-border-subtle">
                                      <td className="px-2 py-1 font-mono">
                                        {p.name}
                                        {p.required && (
                                          <span className="ml-1 text-rose-500">*</span>
                                        )}
                                      </td>
                                      <td className="px-2 py-1 text-[var(--td-text-muted)]">
                                        {p.type}
                                      </td>
                                      <td className="px-2 py-1 text-[var(--td-text-muted)]">
                                        {p.enumValues ? `可选值: ${p.enumValues.join(" / ")}` : "-"}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}

                          {api.example !== undefined && (
                            <pre className="whitespace-pre-wrap rounded-lg td-surface border td-border-subtle p-2 text-[0.625rem] font-mono text-[var(--td-text-muted)]">
                              {JSON.stringify(api.example, null, 2)}
                            </pre>
                          )}

                          {testOutput[api.id] && (
                            <pre
                              data-testid={`card-api-output-${api.id}`}
                              className="whitespace-pre-wrap rounded-lg td-surface border td-border-soft p-2 text-[0.625rem] font-mono text-[var(--td-text-primary)] max-h-40 overflow-y-auto"
                            >
                              {testOutput[api.id]}
                            </pre>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
