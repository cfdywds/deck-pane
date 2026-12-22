// 设置中心：全局卡片消息总线能力目录与调用追踪（Trace）面板
import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  busDescribeCard,
  busListCapabilities,
  busListTrace,
} from "../shared/ipc";
import type {
  BusTraceEntry,
  CardCapabilityDetail,
  CardCapabilitySummary,
} from "../shared/types";

export function BusCapabilityPanel() {
  const [summaries, setSummaries] = useState<CardCapabilitySummary[]>([]);
  const [selectedTypeId, setSelectedTypeId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CardCapabilityDetail | null>(null);
  const [traces, setTraces] = useState<BusTraceEntry[]>([]);
  const [showTrace, setShowTrace] = useState(false);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [caps, traceList] = await Promise.all([
        busListCapabilities(true),
        busListTrace(30),
      ]);
      setSummaries(caps);
      setTraces(traceList);
      const nextSelected =
        selectedTypeId && caps.some((c) => c.typeId === selectedTypeId)
          ? selectedTypeId
          : caps[0]?.typeId ?? null;
      setSelectedTypeId(nextSelected);
      if (nextSelected) {
        const d = await busDescribeCard(nextSelected);
        setDetail(d);
      } else {
        setDetail(null);
      }
    } catch {
      // 浏览器预览或局部 mock 环境忽略
    } finally {
      setLoading(false);
    }
  }, [selectedTypeId]);

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelect = (typeId: string) => {
    setSelectedTypeId(typeId);
    void busDescribeCard(typeId)
      .then(setDetail)
      .catch(() => setDetail(null));
  };

  return (
    <section
      data-testid="bus-capability-panel"
      className="rounded-2xl td-surface p-5 border td-border-soft space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">卡片总线能力目录</h2>
          <p className="mt-1 text-[0.6875rem] text-[var(--td-text-secondary)]">
            展示已声明 <code>busContract</code> 的全部卡片能力（供 AI 助手、内置 MCP <code>/v1/mcp</code> 与 HTTP <code>/v1/capabilities</code> 共用同一份数据源）。
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowTrace((prev) => !prev)}
            className="rounded-lg border td-border-soft td-surface-item px-2.5 py-1 text-[0.6875rem] hover:border-[var(--td-accent)]"
          >
            {showTrace ? "隐藏调用追踪" : `调用追踪 (${traces.length})`}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void refresh()}
            className="inline-flex items-center gap-1 rounded-lg border td-border-soft td-surface-item px-2.5 py-1 text-[0.6875rem] hover:border-[var(--td-accent)]"
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            刷新
          </button>
        </div>
      </div>

      {summaries.length === 0 ? (
        <div className="rounded-xl td-surface-item p-4 text-center text-xs text-[var(--td-text-muted)]">
          当前暂无已注册的总线能力（预览模式下无法访问后端注册表）
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
            {summaries.map((item) => {
              const active = item.typeId === selectedTypeId;
              return (
                <button
                  key={item.typeId}
                  type="button"
                  onClick={() => handleSelect(item.typeId)}
                  className={`w-full text-left rounded-xl p-2.5 border transition-colors ${
                    active
                      ? "border-[var(--td-accent)] td-surface-hover"
                      : "td-border-soft td-surface-item hover:border-[var(--td-accent)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium truncate">{item.title}</span>
                    {item.disabledByPolicy ? (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[0.5625rem] text-amber-700 dark:text-amber-300">
                        已禁用
                      </span>
                    ) : (
                      <span className="text-[0.5625rem] text-[var(--td-text-muted)]">
                        {item.commandCount}C/{item.queryCount}Q/{item.emitCount}E
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[0.625rem] font-mono text-[var(--td-text-muted)] truncate">
                    {item.typeId}
                    {item.onlineInstances.length > 0 &&
                      ` · ${item.onlineInstances.length} 在线`}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="md:col-span-2 rounded-xl border td-border-soft td-surface-item p-3 max-h-72 overflow-y-auto space-y-2">
            {detail ? (
              <>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-semibold">{detail.title}</span>
                  <code className="text-[0.625rem] px-1.5 py-0.5 rounded td-surface border td-border-soft">
                    {detail.typeId}
                  </code>
                  {detail.privacyLocked && (
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[0.625rem] text-amber-700 dark:text-amber-300">
                      隐私锁锁定中
                    </span>
                  )}
                </div>
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)]">
                  {detail.disabledByPolicy
                    ? detail.disabledReason ?? detail.summary
                    : detail.summary}
                </p>
                {!detail.disabledByPolicy && (
                  <div className="space-y-1.5 pt-1">
                    {detail.apis.map((api) => (
                      <div
                        key={api.id}
                        className="rounded-lg td-surface border td-border-soft px-2.5 py-1.5 flex items-center justify-between gap-2 text-[0.6875rem]"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-medium">{api.title}</span>
                            <code className="text-[0.625rem] text-[var(--td-text-muted)]">
                              {api.id}
                            </code>
                          </div>
                          <div className="text-[0.625rem] text-[var(--td-text-muted)] truncate">
                            {api.description}
                          </div>
                        </div>
                        <span className="shrink-0 rounded td-surface-item px-1.5 py-0.5 text-[0.5625rem] uppercase text-[var(--td-text-muted)]">
                          {api.kind}
                          {api.handler ? ` · ${api.handler}` : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="text-xs text-[var(--td-text-muted)]">选择左侧卡片查看接口详情</div>
            )}
          </div>
        </div>
      )}

      {showTrace && (
        <div
          data-testid="bus-trace-list"
          className="rounded-xl border td-border-soft td-surface-item p-3 space-y-1.5 max-h-56 overflow-y-auto"
        >
          <div className="text-xs font-medium">最近调用追踪</div>
          {traces.length === 0 ? (
            <div className="text-[0.6875rem] text-[var(--td-text-muted)]">暂无调用记录</div>
          ) : (
            traces.map((t) => (
              <div
                key={t.id}
                className="flex items-center justify-between gap-2 text-[0.625rem] font-mono rounded td-surface border td-border-soft px-2 py-1"
              >
                <span className="truncate">
                  [{t.ok ? "OK" : t.errorCode ?? "ERR"}] {t.sourceKind}:{t.sourceId} →{" "}
                  {t.targetTypeId}/{t.action}
                </span>
                <span className="shrink-0 text-[var(--td-text-muted)]">
                  {t.durationMs}ms
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}
