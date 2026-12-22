// 主题化极速鼠标右键菜单宿主组件：融合 --td-* 卡片风格、快捷图标工具栏、视口避障、键盘导航与原生 Shell 直通
import {
  AlertCircle,
  AppWindow,
  ArrowDownUp,
  Check,
  CheckSquare,
  ChevronRight,
  ClipboardList,
  Copy,
  CopyPlus,
  ExternalLink,
  Eye,
  FileArchive,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  Globe,
  Image as ImageIcon,
  Info,
  KeyRound,
  Link2,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Scissors,
  Shield,
  Star,
  StickyNote,
  Terminal,
  Trash2,
  Type,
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
import type { FormEvent, ReactNode } from "react";
import {
  executeContextMenuAction,
  renameLocalPath,
  resolveShortcutIconSrc,
} from "../shared/ipc";
import type { ContextMenuAction } from "../shared/ipc";
import {
  formatDesktopFileSize,
  formatDesktopModifiedFull,
} from "../shared/metroTileStyle";
import {
  openNativeShellContextMenu,
  parseContextPathMeta,
  registerContextMenuHost,
  setDeckContextMenuOpenState,
  splitEditableFileName,
  supportsRunAsAdminPath,
  validateLocalFileName,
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
const DEFAULT_MENU_WIDTH = 276;

/** 统一提取前端 Error 或 Tauri Rust Err(String) 返回的错误文案 */
function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  if (typeof err === "string" && err.trim()) {
    return err;
  }
  return fallback;
}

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
    case "folder-plus":
      return <FolderPlus className="w-3.5 h-3.5 text-amber-500" />;
    case "file-plus":
      return <FilePlus className="w-3.5 h-3.5 text-[var(--td-accent)]" />;
    case "file-text":
      return <FileText className="w-3.5 h-3.5" />;
    case "archive":
      return <FileArchive className="w-3.5 h-3.5" />;
    case "refresh":
      return <RefreshCw className="w-3.5 h-3.5" />;
    case "folder-open":
      return <FolderOpen className="w-3.5 h-3.5" />;
    case "sort":
      return <ArrowDownUp className="w-3.5 h-3.5" />;
    case "eye":
      return <Eye className="w-3.5 h-3.5" />;
    case "star":
      return <Star className="w-3.5 h-3.5 text-amber-500" />;
    case "trash":
      return <Trash2 className="w-3.5 h-3.5" />;
    case "check-square":
      return <CheckSquare className="w-3.5 h-3.5" />;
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
  const [renameMode, setRenameMode] = useState<{
    draft: string;
    hiddenExt: string;
    selectionEnd: number;
    error: string | null;
    submitting: boolean;
  } | null>(null);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  // 每次打开新菜单或关闭菜单时递增，隔离异步重命名 IPC 与后续菜单会话
  const requestTokenRef = useRef(0);
  const requestRef = useRef<DeckContextMenuRequest | null>(null);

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

  const closeMenu = useCallback((notifyDismiss = true) => {
    requestTokenRef.current += 1;
    const prev = requestRef.current;
    requestRef.current = null;
    setRequest(null);
    setActiveIndex(-1);
    setRenameMode(null);
    setDeckContextMenuOpenState(false);
    if (notifyDismiss && prev?.kind === "custom") {
      prev.onDismiss?.();
    }
  }, []);

  useEffect(() => {
    const unregister = registerContextMenuHost((nextReq) => {
      requestTokenRef.current += 1;
      const prev = requestRef.current;
      requestRef.current = nextReq;
      setRequest(nextReq);
      setActiveIndex(-1);
      setRenameMode(null);
      setDeckContextMenuOpenState(Boolean(nextReq));
      if (prev?.kind === "custom" && prev !== nextReq) {
        prev.onDismiss?.();
      }
    });
    return () => {
      unregister();
      const prev = requestRef.current;
      requestRef.current = null;
      if (prev?.kind === "custom") {
        prev.onDismiss?.();
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  /** 进入就地重命名态，智能拆分保护后缀并预选文件名主体 */
  const enterRenameMode = useCallback(
    (req: Extract<DeckContextMenuRequest, { kind: "local-path" }>) => {
      const meta = parseContextPathMeta(req.path);
      const { editableName, hiddenExt, selectionEnd } = splitEditableFileName(
        meta.fileName,
        req.isDir,
      );
      setRenameMode({
        draft: editableName,
        hiddenExt,
        selectionEnd,
        error: null,
        submitting: false,
      });
    },
    [],
  );

  // 进入重命名模式时自动聚焦输入框并仅选中文件名主体（不含扩展名）
  useEffect(() => {
    if (!renameMode) {
      return;
    }
    const input = renameInputRef.current;
    if (!input) {
      return;
    }
    input.focus();
    const end = Math.max(0, Math.min(renameMode.selectionEnd, input.value.length));
    try {
      input.setSelectionRange(0, end);
    } catch {
      input.select();
    }
    // 仅在首次打开重命名态时自动聚焦预选，不在输入过程中重置光标
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(renameMode)]);

  const handleRenameSubmit = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      if (!request || request.kind !== "local-path" || !renameMode || renameMode.submitting) {
        return;
      }
      const trimmedDraft = renameMode.draft.trim();
      const fullNextName = `${trimmedDraft}${renameMode.hiddenExt}`;
      const validationErr = validateLocalFileName(
        renameMode.hiddenExt ? trimmedDraft : fullNextName,
      );
      if (validationErr) {
        setRenameMode((prev) => (prev ? { ...prev, error: validationErr } : null));
        return;
      }

      const currentMeta = parseContextPathMeta(request.path);
      if (fullNextName === currentMeta.fileName) {
        closeMenu();
        return;
      }

      const token = requestTokenRef.current;
      setRenameMode((prev) => (prev ? { ...prev, error: null, submitting: true } : null));
      try {
        const res = await renameLocalPath(request.path, fullNextName);
        const displayName =
          renameMode.hiddenExt &&
          res.newName.toLowerCase().endsWith(renameMode.hiddenExt.toLowerCase())
            ? res.newName.slice(0, -renameMode.hiddenExt.length)
            : res.newName;
        // 仅当本次菜单会话仍有效时关闭菜单，避免误关提交期间新打开的其他菜单
        if (requestTokenRef.current === token) {
          closeMenu();
        }
        request.onRenamed?.(res);
        request.onExecuted?.("rename");
        showToast(`已重命名为「${displayName}」`);
      } catch (err) {
        const msg = extractErrorMessage(err, "重命名失败");
        if (requestTokenRef.current === token) {
          setRenameMode((prev) =>
            prev ? { ...prev, error: msg, submitting: false } : null,
          );
        }
      }
    },
    [closeMenu, renameMode, request, showToast],
  );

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
        showToast(extractErrorMessage(err, "执行系统菜单操作失败"), true);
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
        showToast(extractErrorMessage(err, "打开系统扩展菜单失败"), true);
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
      if (request.previewImageSrc) {
        iconNode = (
          <img
            src={request.previewImageSrc}
            alt=""
            className="w-5 h-5 object-cover rounded"
          />
        );
      } else if (request.iconKind === "url") {
        iconNode = <Globe className="w-4 h-4 text-[var(--td-accent)]" />;
      } else if (request.iconKind === "vault") {
        iconNode = <KeyRound className="w-4 h-4 text-amber-500" />;
      } else if (request.iconKind === "folder") {
        iconNode = <FolderPlus className="w-4 h-4 text-amber-500" />;
      } else if (request.iconKind === "image") {
        iconNode = <ImageIcon className="w-4 h-4 text-[var(--td-accent)]" />;
      } else if (request.iconKind === "clipboard") {
        iconNode = (
          <ClipboardList className="w-4 h-4 text-[var(--td-accent)]" />
        );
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
            // 选中菜单项关闭时不触发 onDismiss，避免与 action.onSelect 产生结算竞态
            closeMenu(false);
            try {
              await action.onSelect();
              if (action.feedbackText) {
                showToast(action.feedbackText);
              }
            } catch (err) {
              showToast(extractErrorMessage(err, "执行操作失败"), true);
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
          metaLine: "",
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

    // 图标统一走 tdicon 协议解析（旧数据回退内联 data URL）
    const headerIconSrc = resolveShortcutIconSrc({
      iconCacheKey: request.iconCacheKey,
      iconDataUrl: request.iconDataUrl,
    });
    const headerIcon: ReactNode = headerIconSrc ? (
      <img
        src={headerIconSrc}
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
        id: "rename",
        label: "重命名",
        shortcut: "F2",
        kind: "quick",
        icon: <Pencil className="w-3.5 h-3.5" />,
        onTrigger: () => enterRenameMode(request),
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
        shortcut: "Del",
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

    if (!request.isDir) {
      primaryGroup.push({
        id: "openWith",
        label: "打开方式...",
        kind: "item",
        icon: <AppWindow className="w-3.5 h-3.5 text-[var(--td-text-muted)]" />,
        onTrigger: () => runLocalAction(request, "openWith"),
      });
    }

    primaryGroup.push({
      id: "revealInExplorer",
      label: request.isDir ? "在资源管理器中定位" : "打开文件所在位置",
      kind: "item",
      icon: (
        <FolderSearch className="w-3.5 h-3.5 text-[var(--td-text-muted)]" />
      ),
      onTrigger: () => runLocalAction(request, "revealInExplorer"),
    });

    primaryGroup.push({
      id: "openTerminal",
      label: request.isDir ? "在终端中打开" : "在此处打开终端",
      kind: "item",
      icon: <Terminal className="w-3.5 h-3.5 text-[var(--td-text-muted)]" />,
      onTrigger: () => runLocalAction(request, "openTerminal"),
    });

    const secondaryGroup: MenuCommandDescriptor[] = [
      {
        id: "copyName",
        label: "复制名称",
        kind: "item",
        icon: <Type className="w-3.5 h-3.5 text-[var(--td-text-muted)]" />,
        onTrigger: () => runLocalAction(request, "copyName", "已复制名称"),
      },
      {
        id: "duplicate",
        label: "创建副本",
        kind: "item",
        icon: <CopyPlus className="w-3.5 h-3.5 text-[var(--td-text-muted)]" />,
        onTrigger: () => runLocalAction(request, "duplicate", "已创建副本"),
      },
      {
        id: "compressZip",
        label: "压缩为 ZIP",
        kind: "item",
        icon: <FileArchive className="w-3.5 h-3.5 text-[var(--td-text-muted)]" />,
        onTrigger: () => runLocalAction(request, "compressZip", "已压缩为 ZIP"),
      },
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

    const modifiedText = formatDesktopModifiedFull(request.modifiedAtMs);
    const sizeText = request.isDir ? "" : formatDesktopFileSize(request.sizeBytes);
    const metaLine = [
      modifiedText ? `修改于 ${modifiedText}` : "",
      sizeText,
    ]
      .filter(Boolean)
      .join(" · ");

    return {
      headerMeta: {
        title: request.title?.trim() || meta.fileName,
        subtitle: meta.parentDir || request.path,
        metaLine,
        badge: badgeText,
        icon: headerIcon,
      },
      quickCommands: quick,
      mainSections: [primaryGroup, secondaryGroup, systemGroup],
    };
  }, [
    closeMenu,
    enterRenameMode,
    request,
    runLocalAction,
    runMoreSystemOptions,
    showToast,
  ]);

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
    const height = rect && rect.height > 0 ? rect.height : 390;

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
      if (renameMode) {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setRenameMode(null);
        }
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeMenu();
        return;
      }

      if (event.key === "F2" && request.kind === "local-path") {
        event.preventDefault();
        event.stopPropagation();
        enterRenameMode(request);
        return;
      }

      if (event.key === "Delete" && request.kind === "local-path") {
        event.preventDefault();
        event.stopPropagation();
        void runLocalAction(request, "delete");
        return;
      }

      if (event.altKey && event.key === "Enter" && request.kind === "local-path") {
        event.preventDefault();
        event.stopPropagation();
        void runLocalAction(request, "properties");
        return;
      }

      const count = allCommands.length;
      if (count === 0) {
        return;
      }

      if (event.key === "ArrowDown" || event.key === "ArrowRight") {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex((prev) => (prev < 0 ? 0 : (prev + 1) % count));
        return;
      }

      if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex((prev) => (prev <= 0 ? count - 1 : prev - 1));
        return;
      }

      if (event.key === "Home") {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex(0);
        return;
      }

      if (event.key === "End") {
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex(count - 1);
        return;
      }

      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        event.stopPropagation();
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
    enterRenameMode,
    quickCommands.length,
    renameMode,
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
            className="td-context-menu fixed z-[96] w-[276px] rounded-2xl p-1.5 select-none outline-none"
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
                  <div className="text-[0.625rem] truncate text-[var(--td-text-muted)]">
                    {headerMeta.subtitle}
                  </div>
                )}
                {headerMeta.metaLine && (
                  <div
                    data-testid="deck-context-menu-meta"
                    className="text-[0.625rem] truncate tabular-nums text-[var(--td-text-muted)] opacity-85"
                  >
                    {headerMeta.metaLine}
                  </div>
                )}
              </div>
              <span className="td-context-menu-badge px-1.5 py-0.5 rounded-md text-[0.5625rem] font-semibold tracking-wide shrink-0">
                {headerMeta.badge}
              </span>
            </div>

            {renameMode && request.kind === "local-path" ? (
              <>
                <div className="td-context-menu-divider" />
                <form
                  data-testid="deck-context-menu-rename-form"
                  onSubmit={(e) => void handleRenameSubmit(e)}
                  className="px-2 py-2 space-y-2"
                >
                  <div className="flex items-center justify-between text-[0.6875rem]">
                    <span className="font-medium text-[var(--td-text-primary)]">
                      重命名{request.isDir ? "文件夹" : "文件"}
                    </span>
                    {renameMode.hiddenExt && (
                      <span className="text-[0.625rem] text-[var(--td-text-muted)]">
                        保留 {renameMode.hiddenExt}
                      </span>
                    )}
                  </div>
                  <input
                    ref={renameInputRef}
                    type="text"
                    data-testid="deck-context-menu-rename-input"
                    value={renameMode.draft}
                    disabled={renameMode.submitting}
                    onChange={(e) => {
                      const next = e.target.value;
                      setRenameMode((prev) =>
                        prev ? { ...prev, draft: next, error: null } : null,
                      );
                    }}
                    placeholder="输入新名称"
                    className="w-full rounded-xl px-2.5 py-1.5 text-xs border td-border-soft td-input-surface text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] caret-[var(--td-accent)] select-text selection:bg-[var(--td-accent)]/30 selection:text-[var(--td-text-primary)] outline-none focus:ring-2 focus:ring-[var(--td-accent)]"
                  />
                  {renameMode.error && (
                    <div
                      data-testid="deck-context-menu-rename-error"
                      className="text-[0.625rem] text-rose-500 leading-snug"
                    >
                      {renameMode.error}
                    </div>
                  )}
                  <div className="flex items-center justify-end gap-1.5 pt-0.5">
                    <button
                      type="button"
                      data-testid="deck-context-menu-rename-cancel"
                      disabled={renameMode.submitting}
                      onClick={() => setRenameMode(null)}
                      className="px-2.5 py-1 rounded-lg text-[0.6875rem] td-surface-hover text-[var(--td-text-secondary)] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      data-testid="deck-context-menu-rename-submit"
                      disabled={renameMode.submitting}
                      className="px-3 py-1 rounded-lg text-[0.6875rem] font-medium bg-[var(--td-accent)] text-white hover:brightness-110 disabled:opacity-60 cursor-pointer"
                    >
                      {renameMode.submitting ? "保存中..." : "确定"}
                    </button>
                  </div>
                </form>
              </>
            ) : (
              <>
                {/* 顶部高频快捷操作栏（5 键） */}
                {quickCommands.length > 0 && (
                  <>
                    <div className="td-context-menu-divider" />
                    <div className="grid grid-cols-5 gap-1 px-0.5 py-0.5">
                      {quickCommands.map((cmd) => {
                        const idx = commandCursor++;
                        const isActive = activeIndex === idx;
                        return (
                          <button
                            key={cmd.id}
                            type="button"
                            role="menuitem"
                            title={cmd.shortcut ? `${cmd.label} (${cmd.shortcut})` : cmd.label}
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
                            <span className="text-[0.5625rem] leading-none font-medium whitespace-nowrap">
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
                    <div className="space-y-1 py-0.5">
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
                                <span className="text-[0.625rem] text-[var(--td-text-muted)] opacity-75">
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
              </>
            )}
          </div>
        </div>
      )}

      {/* 右键动作即时反馈轻提示 */}
      {toast && (
        <div
          role="status"
          data-testid="deck-context-menu-toast"
          className="td-context-menu-toast pointer-events-none fixed bottom-6 left-1/2 -translate-x-1/2 z-[97] flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[0.6875rem] font-medium whitespace-nowrap"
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
