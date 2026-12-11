// 提醒胶囊窗口：事件驱动显示，到点展开、15 秒无操作收起、未读清零后消隐
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import {
  capsuleHide,
  capsuleShow,
  listPlugins,
  listenReminderDue,
  listenRemindersUpdated,
  listenSettingsUpdated,
  loadSettings,
  openSettingsWindow,
  reminderAct,
  reminderQuery,
  revealCard,
} from "../shared/ipc";
import type { LoadedPlugin, ReminderView } from "../shared/ipc";
import type { DockSettings } from "../shared/types";
import {
  BUILTIN_FALLBACK_THEMES,
  applyThemeTokens,
  resolveActiveTheme,
  resolveAvailableThemes,
} from "../shared/themeEngine";
import {
  CAPSULE_COLLAPSED_HEIGHT,
  CAPSULE_COLLAPSED_WIDTH,
  CAPSULE_EXPANDED_WIDTH,
  CapsuleCard,
  capsuleExpandedHeight,
  capsuleReducer,
  initialCapsuleState,
} from "../components/CapsuleCard";

/** 展开后多久自动收起（毫秒） */
const AUTO_COLLAPSE_MS = 15_000;
/** 只看未来 10 分钟内要到点的提醒：提前量已折算进 fireAt，这里不能再叠加 */
const LOOKAHEAD_MS = 10 * 60 * 1000;

export function CapsuleApp() {
  const [state, dispatch] = useReducer(capsuleReducer, initialCapsuleState);
  const [items, setItems] = useState<ReminderView[]>([]);
  const [settings, setSettings] = useState<DockSettings | null>(null);
  const [plugins, setPlugins] = useState<LoadedPlugin[]>([]);
  const collapseTimer = useRef<number | null>(null);
  /** 胶囊常驻：没有待提醒时也保持折叠显示，不自动隐藏/销毁 */
  const pinned = settings?.reminders?.capsulePinned ?? false;
  const pinnedRef = useRef(false);
  pinnedRef.current = pinned;
  /** 鼠标是否停在胶囊上：悬停期间不启动自动收起 */
  const hoveringRef = useRef(false);
  /** 胶囊从何时开始隐藏，用于空闲自毁 */
  const hiddenSince = useRef<number | null>(null);
  /** 正在提交动作的那一条：给即时反馈并防连点 */
  const [busyId, setBusyId] = useState<string | null>(null);

  const activeTheme = useMemo(() => {
    if (!settings) {
      return BUILTIN_FALLBACK_THEMES[0];
    }
    const available = resolveAvailableThemes(plugins, settings.enabledPlugins);
    return resolveActiveTheme(available, settings.themeId);
  }, [plugins, settings]);

  // 主题：与其它窗口同一套令牌，透明度完全跟随全局设置
  useEffect(() => {
    if (!settings) {
      return;
    }
    applyThemeTokens(document, activeTheme.tokens, activeTheme.css, {
      alpha: settings.cardOpacity,
    });
  }, [activeTheme, settings]);

  /** 拉取「已到点未处理 + 未来 10 分钟内到点」的提醒 */
  const refresh = useCallback(async () => {
    try {
      const rows = await reminderQuery({});
      const now = Date.now();
      // 待处理 = 已到点但没处理（fired 且无 done/skip/snooze），或未来 10 分钟内要到点的
      const handledAt = (row: ReminderView) =>
        new Set(
          row.occurrences
            .filter(
              (occurrence) =>
                occurrence.state === "done" ||
                occurrence.state === "skipped" ||
                occurrence.state === "snoozed",
            )
            .map((occurrence) => occurrence.at),
        );
      const pending = rows
        .filter((row) => row.state === "active")
        .filter((row) => {
          const handled = handledAt(row);
          const unhandledFired = row.occurrences.some(
            (occurrence) => occurrence.state === "fired" && !handled.has(occurrence.at),
          );
          if (unhandledFired) {
            return true;
          }
          const next = row.nextFireAt ? Date.parse(row.nextFireAt) : Number.NaN;
          if (!Number.isFinite(next) || next - now > LOOKAHEAD_MS) {
            return false;
          }
          return !handled.has(row.nextFireAt ?? "");
        })
        .sort((left, right) => {
          const leftAt = left.nextFireAt ? Date.parse(left.nextFireAt) : 0;
          const rightAt = right.nextFireAt ? Date.parse(right.nextFireAt) : 0;
          return leftAt - rightAt;
        });
      setItems(pending);
      dispatch({ type: "sync", unread: pending.length });
      if (pending.length === 0 && !pinnedRef.current) {
        await capsuleHide();
      }
      return pending;
    } catch {
      // 非 Tauri 环境下静默降级
      return [];
    }
  }, []);

  // 初始加载设置与插件，然后拉一次数据
  useEffect(() => {
    void (async () => {
      try {
        const [nextSettings, nextPlugins] = await Promise.all([loadSettings(), listPlugins()]);
        setSettings(nextSettings);
        setPlugins(nextPlugins);
      } catch {
        // 忽略：测试或受限环境
      }
      await refresh();
    })();
  }, [refresh]);

  const clearCollapseTimer = useCallback(() => {
    if (collapseTimer.current !== null) {
      window.clearTimeout(collapseTimer.current);
      collapseTimer.current = null;
    }
  }, []);

  const scheduleCollapse = useCallback(() => {
    if (collapseTimer.current !== null) {
      window.clearTimeout(collapseTimer.current);
      collapseTimer.current = null;
    }
    // 鼠标还在胶囊上就别计时：用户很可能正要点击按钮
    if (hoveringRef.current) {
      return;
    }
    collapseTimer.current = window.setTimeout(() => {
      dispatch({ type: "collapse" });
      void applyWindowSize(CAPSULE_COLLAPSED_WIDTH, CAPSULE_COLLAPSED_HEIGHT);
    }, AUTO_COLLAPSE_MS);
  }, []);

  // 订阅数据变动与设置变动
  useEffect(() => {
    const unlisteners: Array<Promise<() => void>> = [
      listenRemindersUpdated(() => void refresh()),
      listenSettingsUpdated((nextSettings) => {
        setSettings(nextSettings);
        void refresh();
      }),
      listenReminderDue(async (payload) => {
        dispatch({ type: "due", id: payload.id ?? payload.entryId });
        const pending = await refresh();
        // 全屏 / 勿扰 / 不支持胶囊时后端只发系统通知，这里不再弹窗打扰
        if (payload.delivery === "system") {
          return;
        }
        if (pending.length === 0) {
          await capsuleHide();
          return;
        }
        const height = capsuleExpandedHeight(pending.length);
        await applyWindowSize(CAPSULE_EXPANDED_WIDTH, height);
        await capsuleShow(CAPSULE_EXPANDED_WIDTH, height);
        scheduleCollapse();
      }),
    ];
    return () => {
      void Promise.all(unlisteners).then((fns) => fns.forEach((fn) => fn()));
    };
  }, [refresh, scheduleCollapse]);


  // 窗口刚创建时事件可能已错过：只要有待处理项就主动展开并显示
  useEffect(() => {
    if (items.length === 0) {
      return;
    }
    dispatch({ type: "expand" });
    const height = capsuleExpandedHeight(items.length);
    void applyWindowSize(CAPSULE_EXPANDED_WIDTH, height);
    void capsuleShow(CAPSULE_EXPANDED_WIDTH, height);
    scheduleCollapse();
    // 只在条数变化时触发，避免用户手动收起后被立刻弹开
  }, [items.length, scheduleCollapse]);

  const expand = useCallback(async () => {
    dispatch({ type: "expand" });
    const height = capsuleExpandedHeight(items.length);
    await applyWindowSize(CAPSULE_EXPANDED_WIDTH, height);
    await capsuleShow(CAPSULE_EXPANDED_WIDTH, height);
    scheduleCollapse();
  }, [items.length, scheduleCollapse]);

  const collapse = useCallback(async () => {
    dispatch({ type: "collapse" });
    await applyWindowSize(CAPSULE_COLLAPSED_WIDTH, CAPSULE_COLLAPSED_HEIGHT);
  }, []);

  const act = useCallback(
    async (item: ReminderView, action: "done" | "skip" | "snooze", minutes = 10) => {
      const occurrenceAt = item.nextFireAt ?? new Date().toISOString();
      // 立刻进入"处理中"：用户点了就有反馈，也挡住连点发出的重复请求
      setBusyId(item.id);
      try {
        await reminderAct({
          id: item.id,
          occurrenceAt,
          action,
          note:
            action === "snooze"
              ? new Date(Date.now() + minutes * 60_000).toISOString()
              : undefined,
        });
      } catch {
        // 失败时保持现状，等待下一次刷新
      }
      // 只有"完成"才算消解一条；稍后 / 跳过之后这条仍然待处理。
      // 之前这里无条件 dispatch resolved，会让 unread 归零并把胶囊压回折叠态，
      // 用户看到的就是"按钮点了没反应、胶囊反而缩回去"。
      if (action === "done") {
        dispatch({ type: "resolved", id: item.id });
      }
      // 用本次 refresh 的真实结果判断是否还有待处理项，避免读到旧闭包里的 items
      const pending = await refresh();
      setBusyId(null);
      if (pending.length === 0) {
        await capsuleHide();
      } else {
        // 还有待处理项：保持展开并把窗口尺寸校正回展开态，不依赖上一帧状态
        dispatch({ type: "expand" });
        const height = capsuleExpandedHeight(pending.length);
        await applyWindowSize(CAPSULE_EXPANDED_WIDTH, height);
      }
    },
    [refresh],
  );

  const openSource = useCallback(async (item: ReminderView) => {
    await revealCard(item.producerCardId);
    await capsuleHide();
  }, []);

  // 隐藏超过 5 分钟自毁窗口：下次到点由 ensure_capsule_window 重新创建，避免常驻空窗口
  useEffect(() => {
    if (state.visible) {
      hiddenSince.current = null;
      return;
    }
    if (hiddenSince.current === null) {
      hiddenSince.current = Date.now();
    }
    const timer = window.setInterval(() => {
      if (pinnedRef.current) {
        return;
      }
      if (hiddenSince.current !== null && Date.now() - hiddenSince.current > 5 * 60_000) {
        void getCurrentWindow()
          .destroy()
          .catch(() => {});
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [state.visible]);

  return (
    <div
      className="h-full w-full"
      onMouseEnter={() => {
        hoveringRef.current = true;
        clearCollapseTimer();
      }}
      onMouseLeave={() => {
        hoveringRef.current = false;
        if (state.expanded) {
          scheduleCollapse();
        }
      }}
    >
      <CapsuleCard
        items={items}
        state={state}
        pinned={pinned}
        busyId={busyId}
        onExpand={() => void expand()}
        onCollapse={() => void collapse()}
        onAct={(item, action, minutes) => void act(item, action, minutes)}
        onOpenSource={(item) => void openSource(item)}
        onOpenSettings={() => void openSettingsWindow("reminders")}
      />
    </div>
  );
}

/** 只改高度，宽度固定 380（折叠态在窗口内居中） */
async function applyWindowSize(width: number, height: number) {
  try {
    const window = getCurrentWindow();
    await window.setSize(new LogicalSize(width, height));
  } catch {
    // 非 Tauri 环境忽略
  }
}
