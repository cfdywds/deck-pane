// 主题化极速鼠标右键菜单宿主组件：融合 --td-* 卡片风格、快捷图标工具栏、视口避障、键盘导航与原生 Shell 直通
import {
  AlertCircle,
  AppWindow,
  Check,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  FolderSearch,
  Globe,
  Info,
  KeyRound,
  Link2,
  MoreHorizontal,
  Scissors,
  Shield,
  StickyNote,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { executeContextMenuAction } from "../shared/ipc";
import type { ContextMenuAction } from "../shared/ipc";
import {
  openNativeShellContextMenu,
  parseContextPathMeta,
  registerContextMenuHost,
  setDeckContextMenuOpenState,
  supportsRunAsAdminPath,
} from "../shared/nativeContextMenu";
import type {
  CustomContextMenuAction,
  DeckContextMenuRequest,
} from "../shared/nativeContextMenu";

interface MenuCommandDescriptor {
  id: string;
  label: string;
  shortcut?: string;
  danger?: boolean;
  primary?: boolean;
  kind: "quick" | "item";
  icon: ReactNode;
  trailing?: ReactNode;
  onTrigger: () => void | Promise<void>;
}

interface ToastState {
  message: string;
  isError?: boolean;
}

const VIEWPORT_PADDING = 8;
const DEFAULT_MENU_WIDTH = 248;

function renderCustomActionIcon(
  iconKind: CustomContextMenuAction["icon"],
): ReactNode {
  switch (iconKind) {
    case "open":
      return <ExternalLink className="w-3.5 h-3.5" />;
    case "copy":
      return <Copy className="w-3.5 h-3.5" />;
    case "link":
      return <Link2 className="w-3.5 h-3.5" />;
    case "remove":
      return <X className="w-3.5 h-3.5" />;
    case "shield":
      return <Shield className="w-3.5 h-3.5" />;
    case "terminal":
      return <Terminal className="w-3.5 h-3.5" />;
    default:
      return <ChevronRight className="w-3.5 h-3.5" />;
  }
}

/**
 * 渲染在 DesktopApp / DrawerApp 根节点内的主题化右键菜单宿主
 */
export function DeckContextMenuHost() {
  const [request, setRequest] = useState<DeckContextMenuRequest | null>(null);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [coords, setCoords] = useState<{
    left: number;
    top: number;
    origin: string;
  }>({ left: 0, top: 0, origin: "top left" });
  const [toast, setToast] = useState<ToastState | null>(null);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string, isError = false) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ message, isError });
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 1600);
  }, []);

  const closeMenu = useCallback(() => {
    setRequest(null);
    setActiveIndex(-1);
    setDeckContextMenuOpenState(false);
  }, []);

  useEffect(() => {
    const unregister = registerContextMenuHost((nextReq) => {
      setRequest(nextReq);
      setActiveIndex(-1);
      setDeckContextMenuOpenState(Boolean(nextReq));
    });
    return () => {
      unregister();
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const runLocalAction = useCallback(
    async (
      req: Extract<DeckContextMenuRequest, { kind: "local-path" }>,
      action: ContextMenuAction,
      feedbackText?: string,
    ) => {
      closeMenu();
      try {
        const res = await executeContextMenuAction(req.path, action);
        if (res.invoked) {
          req.onExecuted?.(action);
          if (feedbackText) {
            showToast(feedbackText);
          }
        }
      } catch (err) {
        req.onError?.(err);
        showToast(
          err instanceof Error ? err.message : "执行系统菜单操作失败",
          true,
        );
      }
    },
    [closeMenu, showToast],
  );

  const runMoreSystemOptions = useCallback(
    async (req: Extract<DeckContextMenuRequest, { kind: "local-path" }>) => {
      closeMenu();
      try {
        const res = await openNativeShellContextMenu(req.path, {
          extended: true,
        });
        if (res.invoked) {
          req.onExecuted?.("moreOptions");
        }
      } catch (err) {
        req.onError?.(err);
        showToast(
          err instanceof Error ? err.message : "打开系统扩展菜单失败",
          true,
        );
      }
    },
    [closeMenu, showToast],
  );

  const { headerMeta, quickCommands, mainSections } = useMemo(() => {
    if (!request) {
      return {
        headerMeta: null,
        quickCommands: [] as MenuCommandDescriptor[],
        mainSections: [] as MenuCommandDescriptor[][],
      };
    }

    if (request.kind === "custom") {
      const badgeText = request.badge ?? "条目";
      let iconNode: ReactNode = (
        <StickyNote className="w-4 h-4 text-[var(--td-accent)]" />
      );
      if (request.iconKind === "url") {
        iconNode = <Globe className="w-4 h-4 text-[var(--td-accent)]" />;
      } else if (request.iconKind === "vault") {
        iconNode = <KeyRound className="w-4 h-4 text-amber-500" />;
      }

      const customItems: MenuCommandDescriptor[] = request.actions.map(
        (action) => ({
          id: action.id,
          label: action.label,
          shortcut: action.shortcut,
          danger: action.danger,
          primary: action.primary,
          kind: "item",
          icon: renderCustomActionIcon(action.icon),
          onTrigger: async () => {
            closeMenu();
            try {
              await action.onSelect();
              if (action.feedbackText) {
                showToast(action.feedbackText);
              }
            } catch (err) {
              showToast(
                err instanceof Error ? err.message : "执行操作失败",
                true,
              );
            }
          },
        }),
      );

      const primaryItems = customItems.filter((item) => !item.danger);
      const dangerItems = customItems.filter((item) => item.danger);
      const sections = [primaryItems, dangerItems].filter(
        (group) => group.length > 0,
      );

      return {
        headerMeta: {
          title: request.title,
          subtitle: request.subtitle ?? "",
          badge: badgeText,
          icon: iconNode,
        },
        quickCommands: [] as MenuCommandDescriptor[],
        mainSections: sections,
      };
    }

    const meta = parseContextPathMeta(request.path);
    const canRunAsAdmin = supportsRunAsAdminPath(request.path, request.isDir);
    const badgeText = request.isDir
      ? "目录"
      : canRunAsAdmin
        ? "应用"
        : meta.extension || "文件";

    const headerIcon: ReactNode = request.iconDataUrl ? (
      <img
        src={request.iconDataUrl}
        alt=""
        className="w-4 h-4 object-contain rounded-sm"
      />
    ) : request.isDir ? (
      <Folder className="w-4 h-4 text-amber-500" />
    ) : canRunAsAdmin ? (
      <AppWindow className="w-4 h-4 text-[var(--td-accent)]" />
    ) : (
      <FileText className="w-4 h-4 text-[var(--td-text-muted)]" />
    );

    const quick: MenuCommandDescriptor[] = [
      {
        id: "cut",
        label: "剪切",
        kind: "quick",
        icon: <Scissors className="w-3.5 h-3.5" />,
        onTrigger: () => runLocalAction(request, "cut", "已剪切到剪贴板"),
      },
      {
        id: "copy",
        label: "复制",
        kind: "quick",
        icon: <Copy className="w-3.5 h-3.5" />,
        onTrigger: () => runLocalAction(request, "copy", "已复制到剪贴板"),
      },
      {
        id: "copyPath",
        label: "复制路径",
        kind: "quick",
        icon: <Link2 className="w-3.5 h-3.5" />,
        onTrigger: () => runLocalAction(request, "copyPath", "已复制文件地址"),
      },
      {
        id: "delete",
        label: "删除",
        kind: "quick",
        danger: true,
        icon: <Trash2 className="w-3.5 h-3.5" />,
        onTrigger: () => runLocalAction(request, "delete"),
      },
    ];

    const primaryGroup: MenuCommandDescriptor[] = [
      {
        id: "open",
        label: "打开",
        shortcut: "Enter",
        primary: true,
        kind: "item",
        icon: request.isDir ? (
          <FolderOpen className="w-3.5 h-3.5 text-[var(--td-accent)]" />
        ) : (
          <ExternalLink className="w-3.5 h-3.5 text-[var(--td-accent)]" />
        ),
        onTrigger: () => runLocalAction(request, "open"),
      },
    ];

    if (canRunAsAdmin) {
      primaryGroup.push({
        id: "runAsAdmin",
        label: "以管理员身份运行",
        kind: "item",
        icon: <Shield className="w-3.5 h-3.5 text-[var(--td-text-muted)]" />,
        onTrigger: () => runLocalAction(request, "runAsAdmin"),
      });
    }

    if (request.isDir) {
      primaryGroup.push({
        id: "openTerminal",
        label: "在终端中打开",
        kind: "item",
        icon: <Terminal className="w-3.5 h-3.5 text-[var(--td-text-muted)]" />,
        onTrigger: () => runLocalAction(request, "openTerminal"),
      });
    } else {
      primaryGroup.push({
        id: "revealInExplorer",
        label: "打开文件所在位置",
        kind: "item",
        icon: (
          <FolderSearch className="w-3.5 h-3.5 text-[var(--td-text-muted)]" />
        ),
        onTrigger: () => runLocalAction(request, "revealInExplorer"),
      });
    }

    const secondaryGroup: MenuCommandDescriptor[] = [
      {
        id: "properties",
        label: "属性",
        shortcut: "Alt+Enter",
        kind: "item",
        icon: <Info className="w-3.5 h-3.5 text-[var(--td-text-muted)]" />,
        onTrigger: () => runLocalAction(request, "properties"),
      },
    ];

    if (request.onRemove) {
      const removeFn = request.onRemove;
      secondaryGroup.push({
        id: "removeFromCard",
        label: "从卡片移除",
        danger: true,
        kind: "item",
        icon: <X className="w-3.5 h-3.5" />,
        onTrigger: () => {
          closeMenu();
          removeFn();
          showToast("已从卡片移除");
        },
      });
    }

    const systemGroup: MenuCommandDescriptor[] = [
      {
        id: "moreOptions",
        label: "显示更多系统选项",
        shortcut: "Shift+右键",
        kind: "item",
        icon: (
          <MoreHorizontal className="w-3.5 h-3.5 text-[var(--td-text-muted)]" />
        ),
        trailing: (
          <ChevronRight className="w-3.5 h-3.5 text-[var(--td-text-muted)] opacity-70" />
        ),
        onTrigger: () => runMoreSystemOptions(request),
      },
    ];

    return {
      headerMeta: {
        title: request.title?.trim() || meta.fileName,
        subtitle: meta.parentDir || request.path,
        badge: badgeText,
        icon: headerIcon,
      },
      quickCommands: quick,
      mainSections: [primaryGroup, secondaryGroup, systemGroup],
    };
  }, [closeMenu, request, runLocalAction, runMoreSystemOptions, showToast]);

  const allCommands = useMemo(
    () => [...quickCommands, ...mainSections.flat()],
    [quickCommands, mainSections],
  );

  useLayoutEffect(() => {
    if (!request) {
      return;
    }
    const vpW = Math.max(window.innerWidth || 0, 320);
    const vpH = Math.max(window.innerHeight || 0, 240);
    const rect = menuRef.current?.getBoundingClientRect();
    const width = rect && rect.width > 0 ? rect.width : DEFAULT_MENU_WIDTH;
    const height = rect && rect.height > 0 ? rect.height : 280;

    const flipLeft = request.x + width + VIEWPORT_PADDING > vpW;
    const flipUp = request.y + height + VIEWPORT_PADDING > vpH;

    const rawLeft = flipLeft ? request.x - width : request.x;
    const rawTop = flipUp ? request.y - height : request.y;

    const maxLeft = Math.max(VIEWPORT_PADDING, vpW - width - VIEWPORT_PADDING);
    const maxTop = Math.max(VIEWPORT_PADDING, vpH - height - VIEWPORT_PADDING);

    setCoords({
      left: Math.round(Math.max(VIEWPORT_PADDING, Math.min(maxLeft, rawLeft))),
      top: Math.round(Math.max(VIEWPORT_PADDING, Math.min(maxTop, rawTop))),
      origin: `${flipUp ? "bottom" : "top"} ${flipLeft ? "right" : "left"}`,
    });
  }, [request]);

  useEffect(() => {
    if (!request) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        return;
      }

      if (event.altKey && event.key === "Enter" && request.kind === "local-path") {
        event.preventDefault();
        void runLocalAction(request, "properties");
        return;
      }

      const count = allCommands.length;
      if (count === 0) {
        return;
      }

      if (event.key === "ArrowDown" || event.key === "ArrowRight") {
        event.preventDefault();
        setActiveIndex((prev) => (prev < 0 ? 0 : (prev + 1) % count));
        return;
      }

      if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
        event.preventDefault();
        setActiveIndex((prev) => (prev <= 0 ? count - 1 : prev - 1));
        return;
      }

      if (event.key === "Home") {
        event.preventDefault();
        setActiveIndex(0);
        return;
      }

      if (event.key === "End") {
        event.preventDefault();
        setActiveIndex(count - 1);
        return;
      }

      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        const fallbackIdx = quickCommands.length > 0 ? quickCommands.length : 0;
        const target =
          allCommands[activeIndex >= 0 ? activeIndex : fallbackIdx];
        if (target) {
          void target.onTrigger();
        }
      }
    };

    const handleWindowChange = () => {
      closeMenu();
    };

    document.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("blur", handleWindowChange);
    window.addEventListener("resize", handleWindowChange);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("blur", handleWindowChange);
      window.removeEventListener("resize", handleWindowChange);
    };
  }, [
    activeIndex,
    allCommands,
    closeMenu,
    quickCommands.length,
    request,
    runLocalAction,
  ]);

  const handleBackdropContextMenu = (
    event: React.MouseEvent<HTMLDivElement>,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const backdropEl = backdropRef.current;
    let underEl: Element | null = null;
    if (backdropEl) {
      const prevPointer = backdropEl.style.pointerEvents;
      backdropEl.style.pointerEvents = "none";
      underEl = document.elementFromPoint(event.clientX, event.clientY);
      backdropEl.style.pointerEvents = prevPointer;
    }

    closeMenu();
    if (
      underEl &&
      underEl !== document.body &&
      underEl !== document.documentElement
    ) {
      underEl.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: event.clientX,
          clientY: event.clientY,
          shiftKey: event.shiftKey,
        }),
      );
    }
  };

  let commandCursor = 0;

  return (
    <>
      {request && headerMeta && (
        <div
          ref={backdropRef}
          data-testid="deck-context-menu-backdrop"
          data-hit-region="modal"
          onMouseDown={() => closeMenu()}
          onContextMenu={handleBackdropContextMenu}
          className="fixed inset-0 z-[95]"
        >
          <div
            ref={menuRef}
            role="menu"
            tabIndex={-1}
            aria-label={`${headerMeta.title} 右键操作菜单`}
            data-testid="deck-context-menu"
            data-hit-region="modal"
            onMouseDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            style={{
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              transformOrigin: coords.origin,
            }}
            className="td-context-menu fixed z-[96] w-[248px] rounded-2xl p-1.5 select-none outline-none"
          >
            {/* 目标信息头 */}
            <div className="flex items-center gap-2 px-2 py-1.5">
              <div className="w-7 h-7 rounded-lg td-surface-item border td-border-soft flex items-center justify-center shrink-0">
                {headerMeta.icon}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold truncate text-[var(--td-text-primary)]">
                  {headerMeta.title}
                </div>
                {headerMeta.subtitle && (
                  <div className="text-[10px] truncate text-[var(--td-text-muted)]">
                    {headerMeta.subtitle}
                  </div>
                )}
              </div>
              <span className="td-context-menu-badge px-1.5 py-0.5 rounded-md text-[9px] font-semibold tracking-wide shrink-0">
                {headerMeta.badge}
              </span>
            </div>

            {/* 顶部高频快捷操作栏 */}
            {quickCommands.length > 0 && (
              <>
                <div className="td-context-menu-divider" />
                <div className="grid grid-cols-4 gap-1 px-0.5 py-0.5">
                  {quickCommands.map((cmd) => {
                    const idx = commandCursor++;
                    const isActive = activeIndex === idx;
                    return (
                      <button
                        key={cmd.id}
                        type="button"
                        role="menuitem"
                        title={cmd.label}
                        aria-label={cmd.label}
                        data-testid={`ctx-quick-${cmd.id}`}
                        data-active={isActive ? "true" : "false"}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => void cmd.onTrigger()}
                        className={`td-context-menu-quick-btn flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl cursor-pointer ${
                          cmd.danger ? "td-context-menu-danger" : ""
                        }`}
                      >
                        {cmd.icon}
                        <span className="text-[9px] leading-none font-medium">
                          {cmd.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {/* 分组主菜单项 */}
            {mainSections.map((section, sectionIdx) => (
              <div key={`section-${sectionIdx}`}>
                <div className="td-context-menu-divider" />
                <div className="space-y-0.5 py-0.5">
                  {section.map((cmd) => {
                    const idx = commandCursor++;
                    const isActive = activeIndex === idx;
                    return (
                      <button
                        key={cmd.id}
                        type="button"
                        role="menuitem"
                        data-testid={`ctx-item-${cmd.id}`}
                        data-active={isActive ? "true" : "false"}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => void cmd.onTrigger()}
                        className={`td-context-menu-item w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-xl text-left text-xs cursor-pointer ${
                          cmd.danger ? "td-context-menu-danger" : ""
                        } ${cmd.primary ? "font-semibold" : "font-normal"}`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="shrink-0">{cmd.icon}</span>
                          <span className="truncate">{cmd.label}</span>
                        </span>
                        <span className="flex items-center gap-1 shrink-0">
                          {cmd.shortcut && (
                            <span className="text-[10px] text-[var(--td-text-muted)] opacity-75">
                              {cmd.shortcut}
                            </span>
                          )}
                          {cmd.trailing}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 右键动作即时反馈轻提示 */}
      {toast && (
        <div
          role="status"
          data-testid="deck-context-menu-toast"
          className="td-context-menu-toast pointer-events-none fixed bottom-6 left-1/2 -translate-x-1/2 z-[97] flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-medium whitespace-nowrap"
        >
          {toast.isError ? (
            <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
          ) : (
            <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          )}
          <span>{toast.message}</span>
        </div>
      )}
    </>
  );
}
