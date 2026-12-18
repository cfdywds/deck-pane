// 邮箱卡片回归测试：账号切换、分组/混排、未读聚合、已读同步、网页端回复、HTML 清洗与配置持久化
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardContent } from "../components/CardContent";
import { CardGalleryModal } from "../components/CardGalleryModal";
import { MailCard, buildMailFrameDocument, sanitizeMailHtml } from "../components/MailCard";
import type {
  MailAccountSummary,
  MailMessageDetail,
  MailMessageHeader,
  MailOverview,
} from "../shared/ipc";
import type { CardInstance } from "../shared/types";

/* 仅打桩需要观察的 IPC 函数，其余常量与类型保持真实实现 */
const ipcMocks = vi.hoisted(() => ({
  queryMailOverview: vi.fn<(limit?: number, folder?: string) => Promise<MailOverview>>(),
  syncMailAccounts: vi.fn<
    (accountId?: string | null, limit?: number, folder?: string) => Promise<MailOverview>
  >(),
  readMailDetail: vi.fn(),
  fetchMailAttachments: vi.fn(),
  downloadMailAttachment: vi.fn(),
  pickDirectory: vi.fn(),
  openFolderOrTerminal: vi.fn(),
  executeContextMenuAction: vi.fn(),
  getMailChannelSettings: vi.fn(),
  saveMailChannelSettings: vi.fn(),
  setMailSeen: vi.fn(),
  openExternalUrl: vi.fn(),
  upsertMailAccount: vi.fn(),
  deleteMailAccount: vi.fn(),
  testMailConnection: vi.fn(),
  startGmailOAuth: vi.fn(),
  listMailDrafts: vi.fn(),
  deleteMailDraft: vi.fn(),
  queryContacts: vi.fn(),
  privacyStatus: vi.fn(),
  listenPrivacyUpdated: vi.fn(),
  privacyUnlockWithHello: vi.fn(),
  listenMailUpdated: vi.fn(),
  listenDrawerShown: vi.fn(),
}));

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return { ...actual, ...ipcMocks };
});

/* ========================= 测试夹具 ========================= */

const QQ_ACCOUNT: MailAccountSummary = {
  id: "acc-qq",
  provider: "qq",
  label: "QQ 个人",
  email: "me@qq.com",
  username: "me@qq.com",
  imapHost: "imap.qq.com",
  imapPort: 993,
  tlsMode: "ssl",
  authType: "password",
  webmailUrl: "https://mail.qq.com",
  colorHex: "#12b7f5",
  enabled: true,
  unreadCount: 2,
  lastSyncAt: 1700000300,
  lastError: null,
};

const ENTERPRISE_ACCOUNT: MailAccountSummary = {
  id: "acc-ent",
  provider: "enterprise",
  label: "公司邮箱",
  email: "ops@yunda-tec.com",
  username: "ops@yunda-tec.com",
  imapHost: "mail.yunda-tec.com",
  imapPort: 993,
  tlsMode: "ssl",
  authType: "password",
  webmailUrl: "https://mail.yunda-tec.com",
  colorHex: "#2563eb",
  enabled: true,
  unreadCount: 1,
  lastSyncAt: 1700000400,
  lastError: null,
};

const QQ_UNREAD: MailMessageHeader = {
  accountId: "acc-qq",
  uid: 101,
  subject: "QQ 未读邮件",
  sender: "Alice",
  recipients: "me@qq.com",
  snippet: "QQ 未读摘要",
  dateTs: 1700000200,
  dateDisplay: "12-02 10:00",
  seen: false,
};

const QQ_READ: MailMessageHeader = {
  accountId: "acc-qq",
  uid: 102,
  subject: "QQ 已读邮件",
  sender: "Bob",
  recipients: "me@qq.com",
  snippet: "QQ 已读摘要",
  dateTs: 1700000100,
  dateDisplay: "12-02 09:00",
  seen: true,
};

const ENTERPRISE_UNREAD: MailMessageHeader = {
  accountId: "acc-ent",
  uid: 201,
  subject: "企业未读邮件",
  sender: "Carol",
  recipients: "ops@yunda-tec.com",
  snippet: "企业未读摘要",
  dateTs: 1700000300,
  dateDisplay: "12-02 11:00",
  seen: false,
};

const ALL_HEADERS: MailMessageHeader[] = [QQ_UNREAD, QQ_READ, ENTERPRISE_UNREAD];

/** 构造空总览 */
function emptyOverview(): MailOverview {
  return {
    accounts: [],
    messages: [],
    totalUnread: 0,
    locked: false,
    lockedReason: null,
  };
}

/** 构造两账号三封邮件的总览快照 */
function buildOverview(): MailOverview {
  return {
    accounts: [{ ...QQ_ACCOUNT }, { ...ENTERPRISE_ACCOUNT }],
    messages: ALL_HEADERS.map((header) => ({ ...header })),
    totalUnread: 3,
    locked: false,
    lockedReason: null,
  };
}

/** 构造邮件正文详情 */
function buildDetail(
  header: MailMessageHeader,
  overrides?: Partial<MailMessageDetail>,
): MailMessageDetail {
  return {
    accountId: header.accountId,
    uid: header.uid,
    subject: header.subject,
    sender: header.sender,
    recipients: header.recipients,
    dateDisplay: header.dateDisplay,
    seen: header.seen,
    bodyText: "这是纯文本正文内容。",
    bodyHtml: null,
    ...overrides,
  };
}

/** 构造邮箱卡片实例 */
function buildCard(overrides?: Partial<CardInstance>): CardInstance {
  return {
    id: "card-mail-1",
    kind: "mail",
    title: "邮箱聚合",
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.2, yPct: 0.2, width: 352, height: 384 },
    drawerOrder: 0,
    ...overrides,
  };
}

/** 渲染邮箱卡片并返回 onUpdateCard 桩 */
function renderMailCard(card: CardInstance = buildCard(), onUpdateCard = vi.fn()) {
  const view = render(
    <MailCard
      card={card}
      layoutLocked={false}
      onUpdateCard={onUpdateCard}
      onUpdateLayout={vi.fn()}
      onDeleteCard={vi.fn()}
    />,
  );
  return { ...view, onUpdateCard };
}

beforeEach(() => {
  vi.clearAllMocks();
  ipcMocks.queryMailOverview.mockResolvedValue(buildOverview());
  ipcMocks.syncMailAccounts.mockResolvedValue(buildOverview());
  ipcMocks.readMailDetail.mockImplementation(
    async (accountId: string, uid: number) => {
      const header =
        ALL_HEADERS.find(
          (item) => item.accountId === accountId && item.uid === uid,
        ) ?? QQ_UNREAD;
      return buildDetail(header);
    },
  );
  ipcMocks.setMailSeen.mockResolvedValue(undefined);
  ipcMocks.fetchMailAttachments.mockResolvedValue([]);
  ipcMocks.downloadMailAttachment.mockResolvedValue({
    savedPath: "D:\\MailAttachments\\合同.pdf",
    fileName: "合同.pdf",
    size: 2048,
  });
  ipcMocks.pickDirectory.mockResolvedValue("D:\\MailAttachments");
  ipcMocks.openFolderOrTerminal.mockResolvedValue(undefined);
  ipcMocks.executeContextMenuAction.mockResolvedValue({ executed: true });
  ipcMocks.getMailChannelSettings.mockImplementation(async (accountId: string) => ({
    accountId,
    smtpHost: "",
    smtpPort: 587,
    smtpTlsMode: "starttls",
    smtpAuth: "plain",
    smtpLogin: "",
    ldapHost: "",
    ldapPort: 389,
    ldapBaseDn: "",
    ldapBindName: "",
    ldapLastSyncAt: null,
    ldapLastError: null,
    signatureEnabled: false,
    signatureHtml: "",
    signatureOnReply: true,
  }));
  ipcMocks.saveMailChannelSettings.mockImplementation(async (settings) => settings);
  ipcMocks.openExternalUrl.mockResolvedValue(undefined);
  ipcMocks.upsertMailAccount.mockResolvedValue({ ...QQ_ACCOUNT });
  ipcMocks.deleteMailAccount.mockResolvedValue(undefined);
  ipcMocks.testMailConnection.mockResolvedValue("IMAP 连接正常");
  ipcMocks.startGmailOAuth.mockResolvedValue({ email: "", authorized: false });
  ipcMocks.listMailDrafts.mockResolvedValue([]);
  ipcMocks.deleteMailDraft.mockResolvedValue(true);
  ipcMocks.queryContacts.mockResolvedValue([]);
  ipcMocks.privacyStatus.mockResolvedValue({
    "core:vault": { unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
    "plugin:mail": { unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
  });
  ipcMocks.listenPrivacyUpdated.mockResolvedValue(() => {});
  ipcMocks.privacyUnlockWithHello.mockResolvedValue({
    "core:vault": { unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
    "plugin:mail": { unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
  });
  ipcMocks.listenMailUpdated.mockResolvedValue(() => {});
  ipcMocks.listenDrawerShown.mockResolvedValue(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

/* ========================= 用例 ========================= */

describe("邮箱卡片账号切换与未读聚合", () => {
  it("「全部账号」展示两个账号邮件，点击账号标签后仅展示该账号邮件", async () => {
    renderMailCard();

    expect(await screen.findByTestId("mail-item-acc-qq-101")).toBeInTheDocument();
    expect(screen.getByTestId("mail-item-acc-qq-102")).toBeInTheDocument();
    expect(screen.getByTestId("mail-item-acc-ent-201")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("mail-account-tab-acc-qq"));

    await waitFor(() => {
      expect(screen.queryByTestId("mail-item-acc-ent-201")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("mail-item-acc-qq-101")).toBeInTheDocument();
    expect(screen.getByTestId("mail-item-acc-qq-102")).toBeInTheDocument();
    // 单账号视图不出现分组头
    expect(screen.queryByTestId("mail-group-acc-qq")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("mail-account-tab-all"));
    await waitFor(() => {
      expect(screen.getByTestId("mail-item-acc-ent-201")).toBeInTheDocument();
    });
  });

  it("总未读徽章与账号标签独立角标数字正确", async () => {
    renderMailCard();

    const badge = await screen.findByTestId("mail-unread-badge");
    expect(badge).toHaveTextContent("3");
    expect(screen.getByTestId("mail-account-unread-acc-qq")).toHaveTextContent("2");
    expect(screen.getByTestId("mail-account-unread-acc-ent")).toHaveTextContent("1");
  });

  it("未读邮件主题加粗并带未读侧条，已读邮件不加粗", async () => {
    renderMailCard();

    const unreadItem = await screen.findByTestId("mail-item-acc-qq-101");
    expect(within(unreadItem).getByText("QQ 未读邮件").className).toContain(
      "font-semibold",
    );
    const readItem = screen.getByTestId("mail-item-acc-qq-102");
    expect(within(readItem).getByText("QQ 已读邮件").className).not.toContain(
      "font-semibold",
    );
    // 已读行的发件人使用中等字重（新视觉方向 A 的层级）
    expect(within(readItem).getByText("Bob").className).not.toContain(
      "font-semibold",
    );
  });
});

describe("邮箱卡片分组与混排模式", () => {
  it("grouped 下按账号渲染可折叠分组头，mixed 下分组头消失、显示账号徽标并按时间倒序", async () => {
    const card = buildCard();
    const { rerender } = render(
      <MailCard
        card={card}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    await screen.findByTestId("mail-item-acc-qq-101");
    const qqGroup = screen.getByTestId("mail-group-acc-qq");
    const entGroup = screen.getByTestId("mail-group-acc-ent");
    expect(qqGroup).toBeInTheDocument();
    expect(entGroup).toBeInTheDocument();
    expect(within(qqGroup).getByText("QQ 邮箱")).toBeInTheDocument();
    expect(within(qqGroup).getByTestId("mail-group-unread-acc-qq")).toHaveTextContent(
      "2",
    );
    expect(
      within(entGroup).getByTestId("mail-group-webmail-acc-ent"),
    ).toBeInTheDocument();

    // 折叠后该组邮件隐藏，再次展开恢复
    fireEvent.click(within(qqGroup).getByRole("button", { expanded: true }));
    await waitFor(() => {
      expect(screen.queryByTestId("mail-item-acc-qq-101")).not.toBeInTheDocument();
    });
    fireEvent.click(within(qqGroup).getByRole("button", { expanded: false }));
    await waitFor(() => {
      expect(screen.getByTestId("mail-item-acc-qq-101")).toBeInTheDocument();
    });

    // 切换为 mixed 混排
    rerender(
      <MailCard
        card={buildCard({ pluginConfig: { allAccountsLayout: "mixed" } })}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.queryByTestId("mail-group-acc-qq")).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId("mail-group-acc-ent")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("mail-account-badge-acc-qq")).toHaveLength(2);
    expect(screen.getAllByTestId("mail-account-badge-acc-ent")).toHaveLength(1);

    const order = screen
      .getAllByTestId(/^mail-item-/)
      .map((element) => element.getAttribute("data-testid"));
    expect(order).toEqual([
      "mail-item-acc-ent-201",
      "mail-item-acc-qq-101",
      "mail-item-acc-qq-102",
    ]);
  });
});

describe("邮箱卡片详情、已读同步、回复与网页端打开", () => {
  it("点击邮件打开详情，点击标已读以 (accountId, uid, true) 调用 setMailSeen", async () => {
    renderMailCard();

    fireEvent.click(await screen.findByTestId("mail-item-acc-qq-101"));

    const detail = await screen.findByTestId("mail-detail");
    expect(detail).toBeInTheDocument();
    await waitFor(() => {
      expect(ipcMocks.readMailDetail).toHaveBeenCalledWith("acc-qq", 101);
    });
    expect(within(detail).getByText("QQ 未读邮件")).toBeInTheDocument();

    const toggle = await screen.findByTestId("mail-seen-toggle");
    expect(toggle).toHaveTextContent("标已读");
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(ipcMocks.setMailSeen).toHaveBeenCalledWith("acc-qq", 101, true);
    });
    // 幂等：标记后按钮切换为「标未读」，再次点击应回调 false
    await waitFor(() => {
      expect(screen.getByTestId("mail-seen-toggle")).toHaveTextContent("标未读");
    });
  });

  it("详情内「在网页端打开」以该账号 webmailUrl 调用 openExternalUrl 且不关闭弹窗", async () => {
    renderMailCard();

    fireEvent.click(await screen.findByTestId("mail-item-acc-ent-201"));
    await screen.findByTestId("mail-detail");

    const webmailBtn = await screen.findByTestId("mail-webmail-open");
    expect(webmailBtn).toHaveTextContent("在网页端打开");
    fireEvent.click(webmailBtn);

    await waitFor(() => {
      expect(ipcMocks.openExternalUrl).toHaveBeenCalledWith(
        "https://mail.yunda-tec.com",
      );
    });
    expect(screen.getByTestId("mail-detail")).toBeInTheDocument();
  });

  it("详情内「回复」与「全部回复」自动预填收件人、抄送、Re 主题并打开写信弹窗", async () => {
    ipcMocks.readMailDetail.mockResolvedValue({
      accountId: "acc-ent",
      uid: 201,
      messageId: "<m-201@example.com>",
      subject: "项目结算通知",
      sender: "财务 <finance@yunda-tec.com>",
      recipients:
        "ops@yunda-tec.com, 同事 <colleague@yunda-tec.com>, finance@yunda-tec.com",
      cc: "抄送人 <cc@yunda-tec.com>",
      dateTs: 1700000300,
      dateDisplay: "12-02 11:00",
      seen: false,
      bodyText: "请核对附表明细。",
      bodyHtml: null,
    });
    renderMailCard();

    fireEvent.click(await screen.findByTestId("mail-item-acc-ent-201"));
    await screen.findByTestId("mail-detail");

    expect(await screen.findByTestId("mail-reply")).toHaveTextContent("回复");
    expect(screen.getByTestId("mail-reply-all")).toHaveTextContent("全部回复");

    fireEvent.click(screen.getByTestId("mail-reply-all"));

    const compose = await screen.findByTestId("mail-compose");
    expect(within(compose).getByText("finance@yunda-tec.com")).toBeInTheDocument();
    expect(within(compose).getByText("colleague@yunda-tec.com")).toBeInTheDocument();
    expect(within(compose).getByText("cc@yunda-tec.com")).toBeInTheDocument();
    expect(
      (screen.getByTestId("mail-compose-subject") as HTMLInputElement).value,
    ).toBe("Re: 项目结算通知");
  });

  it("列表悬停「回复」直接打开写信窗口，「网页打开」调用外部浏览器", async () => {
    ipcMocks.readMailDetail.mockResolvedValue(
      buildDetail(QQ_UNREAD, {
        sender: "Alice <alice@example.com>",
        recipients: "me@qq.com",
        bodyText: "列表快捷回复原文",
      }),
    );
    renderMailCard();

    const rowReply = await screen.findByTestId("mail-row-reply-acc-qq-101");
    const rowWebmail = screen.getByTestId("mail-row-webmail-acc-qq-101");
    expect(rowReply).toHaveAttribute("aria-label", "回复");
    expect(rowWebmail).toHaveAttribute("aria-label", "在网页端打开");

    fireEvent.click(rowWebmail);
    await waitFor(() => {
      expect(ipcMocks.openExternalUrl).toHaveBeenCalledWith("https://mail.qq.com");
    });

    fireEvent.click(rowReply);
    const compose = await screen.findByTestId("mail-compose");
    expect(within(compose).getByText("alice@example.com")).toBeInTheDocument();
  });

  it("详情与列表支持「转发」，自动拉取原邮件附件并生成 Fwd: 草稿", async () => {
    ipcMocks.readMailDetail.mockResolvedValue(
      buildDetail(QQ_UNREAD, {
        sender: "Alice <alice@example.com>",
        recipients: "me@qq.com",
        bodyText: "请查收附件报价单。",
        attachments: [
          {
            id: "imap-0",
            name: "报价单.pdf",
            mime: "application/pdf",
            size: 1024,
          },
        ],
      }),
    );
    ipcMocks.fetchMailAttachments.mockResolvedValue([
      {
        name: "报价单.pdf",
        mime: "application/pdf",
        size: 1024,
        dataBase64: "JVBERi0xLjQK",
        tooLarge: false,
      },
    ]);
    renderMailCard();

    fireEvent.click(
      await screen.findByTestId("mail-item-acc-qq-101", {}, { timeout: 5000 }),
    );
    const attBox = await screen.findByTestId("mail-detail-attachments");
    expect(attBox).toHaveTextContent("报价单.pdf");

    fireEvent.click(screen.getByTestId("mail-forward"));
    const compose = await screen.findByTestId("mail-compose", {}, { timeout: 5000 });
    expect(ipcMocks.fetchMailAttachments).toHaveBeenCalledWith("acc-qq", 101, "inbox");
    expect(
      (screen.getByTestId("mail-compose-subject") as HTMLInputElement).value,
    ).toBe("Fwd: QQ 未读邮件");
    expect(within(compose).getByText("报价单.pdf")).toBeInTheDocument();
  });

  it("设置弹窗「签名」页签支持配置并保存账号图文签名开关", async () => {
    renderMailCard();

    fireEvent.click(await screen.findByTestId("mail-config", {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByTestId("mail-settings-tab-signature"));

    const toggle = await screen.findByTestId("mail-signature-enabled");
    fireEvent.click(toggle);
    fireEvent.click(screen.getByTestId("mail-signature-save"));

    await waitFor(() => expect(ipcMocks.saveMailChannelSettings).toHaveBeenCalledTimes(1));
    expect(ipcMocks.saveMailChannelSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: "acc-qq",
        signatureEnabled: true,
      }),
    );
    expect(await screen.findByTestId("mail-signature-message")).toHaveTextContent(
      "图文签名已保存",
    );
  });

  it("详情正文优先展示纯文本正文", async () => {
    renderMailCard();
    fireEvent.click(await screen.findByTestId("mail-item-acc-qq-101"));
    // 默认 1000ms 的超时在满负载全量跑时可能不够：放宽到 5s，等的是同一件事
    expect(
      await screen.findByText("这是纯文本正文内容。", {}, { timeout: 5000 }),
    ).toBeInTheDocument();
  });
});

  it("详情弹窗支持全屏查看，Esc 退回普通态且不关闭弹窗", async () => {
    ipcMocks.readMailDetail.mockResolvedValue(
      buildDetail(QQ_UNREAD, { bodyText: "纯文本正文", bodyHtml: null }),
    );
    renderMailCard();

    fireEvent.click(await screen.findByTestId("mail-item-acc-qq-101"));
    const panel = await screen.findByTestId("mail-detail-panel");
    expect(panel).toHaveAttribute("data-fullscreen", "false");

    fireEvent.click(screen.getByTestId("mail-detail-fullscreen"));
    expect(screen.getByTestId("mail-detail-panel")).toHaveAttribute(
      "data-fullscreen",
      "true",
    );
    expect(screen.getByTestId("mail-detail-fullscreen")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Esc 只退出全屏，弹窗保持打开
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("mail-detail-panel")).toHaveAttribute(
      "data-fullscreen",
      "false",
    );
    expect(screen.getByTestId("mail-detail")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("mail-detail-fullscreen"));
    fireEvent.click(screen.getByTestId("mail-detail-close"));
    expect(screen.queryByTestId("mail-detail")).not.toBeInTheDocument();
  });

  it("正文 iframe 文档注入图片自适应样式，避免宽图横向滚动", () => {
    const doc = buildMailFrameDocument('<p>正文</p><img src="data:image/png;base64,AA">');
    expect(doc).toContain("<meta charset=\"utf-8\">");
    expect(doc).toContain("max-width:100%!important");
    expect(doc).toContain("<p>正文</p>");

    const withHead = buildMailFrameDocument(
      "<html><head><title>t</title></head><body>x</body></html>",
    );
    expect(withHead.indexOf("max-width:100%!important")).toBeLessThan(
      withHead.indexOf("</head>"),
    );
    expect(buildMailFrameDocument("")).toBe("");
  });

  it("正文 iframe 注入当前字体族与按缩放换算的阅读字号", () => {
    // 100% 缩放：阅读字号与旧版 13px 完全一致（零回归）
    const base = buildMailFrameDocument("<p>正文</p>", { fontScale: 1 });
    expect(base).toContain("font-size:13px");

    // 指定字体族：前置用户字体并保留系统回退栈
    const custom = buildMailFrameDocument("<p>正文</p>", {
      fontFamily: "Microsoft YaHei UI",
      fontScale: 1.2,
    });
    expect(custom).toContain('"Microsoft YaHei UI"');
    expect(custom).toContain("font-size:15.6px");

    // 样式注入串被清洗，不会闭合 body 规则
    const injected = buildMailFrameDocument("<p>正文</p>", {
      fontFamily: 'X; } body{display:none}',
    });
    expect(injected).not.toContain("display:none");
  });

describe("sanitizeMailHtml 安全清洗", () => {  it("移除 script/style/iframe/object 等危险标签及其内容", () => {
    const cleaned = sanitizeMailHtml(
      `<div><p>安全段落</p><script>alert(1)</script><style>body{color:red}</style>` +
        `<iframe src="https://evil.example.com"></iframe><object data="x"></object>` +
        `<embed src="x"><form action="/steal"><input name="p"></form><base href="https://evil/"></div>`,
    );
    const lower = cleaned.toLowerCase();
    expect(lower).not.toContain("<script");
    expect(lower).not.toContain("<style");
    expect(lower).not.toContain("<iframe");
    expect(lower).not.toContain("<object");
    expect(lower).not.toContain("<embed");
    expect(lower).not.toContain("<form");
    expect(lower).not.toContain("<base");
    expect(cleaned).toContain("安全段落");
  });

  it("移除 on* 事件属性与 javascript: / vbscript: / data:text/html 协议链接", () => {
    const cleaned = sanitizeMailHtml(
      `<p onclick="steal()">段落</p>` +
        `<a href="javascript:alert(1)">脚本链接</a>` +
        `<a href="vbscript:msgbox(1)">vb 链接</a>` +
        `<a href="data:text/html;base64,PHNjcmlwdD4=">data 链接</a>` +
        `<img src="https://cdn.example.com/ok.png" onerror="alert(2)">` +
        `<div srcdoc="<script>alert(3)</script>">容器</div>`,
    );
    const lower = cleaned.toLowerCase();
    expect(lower).not.toContain("onclick");
    expect(lower).not.toContain("onerror");
    expect(lower).not.toContain("javascript:");
    expect(lower).not.toContain("vbscript:");
    expect(lower).not.toContain("data:text/html");
    expect(lower).not.toContain("srcdoc");
    // 常规排版标签与 https 图片保留
    expect(cleaned).toContain("段落");
    expect(cleaned).toContain("https://cdn.example.com/ok.png");
    expect(cleaned).toContain("<a");
  });

  it("保留 p/div/br/table/img 等常规排版标签", () => {
    const cleaned = sanitizeMailHtml(
      `<table><tr><td><p>表格正文</p></td></tr></table><br><div>区块</div>` +
        `<img src="https://cdn.example.com/logo.png">`,
    );
    expect(cleaned).toContain("<table");
    expect(cleaned).toContain("<td");
    expect(cleaned).toContain("<br");
    expect(cleaned).toContain("表格正文");
    expect(cleaned).toContain("https://cdn.example.com/logo.png");
  });

  it("保留后端内联的 data:image 正文图片（不误判为危险协议）", () => {
    const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ";
    const cleaned = sanitizeMailHtml(
      `<p>内嵌图片</p><img src="${dataUrl}" alt="流程">`,
    );
    expect(cleaned).toContain(dataUrl);
    expect(cleaned).toContain("<img");
    // 真正的危险 data: 协议仍必须被清除
    expect(sanitizeMailHtml(`<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>`)).not.toContain(
      "data:text/html",
    );
  });

  it("无 DOMParser 环境时降级正则实现仍移除脚本标签、事件属性与脚本协议", () => {
    vi.stubGlobal("DOMParser", undefined);
    const cleaned = sanitizeMailHtml(
      `<p>降级正文</p><script>alert(1)</script>` +
        `<img src="https://cdn.example.com/a.png" onerror="alert(2)">` +
        `<a href="javascript:alert(3)">链接</a>`,
    );
    const lower = cleaned.toLowerCase();
    expect(lower).not.toContain("<script");
    expect(lower).not.toContain("onerror");
    expect(lower).not.toContain("javascript:");
    expect(cleaned).toContain("降级正文");
    expect(cleaned).toContain("https://cdn.example.com/a.png");
  });

  it("详情弹窗以 sandbox 空值 iframe 渲染清洗后的 HTML 正文", async () => {
    ipcMocks.readMailDetail.mockResolvedValue(
      buildDetail(QQ_UNREAD, {
        bodyText: null,
        bodyHtml:
          `<p>HTML 正文</p><script>alert("xss")</script>` +
          `<img src="https://cdn.example.com/mail.png" onerror="alert(1)">`,
      }),
    );

    renderMailCard();
    fireEvent.click(await screen.findByTestId("mail-item-acc-qq-101"));

    const frame = await screen.findByTestId("mail-detail-html-frame");
    expect(frame).toHaveAttribute("sandbox", "");
    const srcDoc = frame.getAttribute("srcdoc") ?? "";
    expect(srcDoc).not.toContain("<script");
    expect(srcDoc).not.toContain("onerror");
    expect(srcDoc).toContain("HTML 正文");
    expect(srcDoc).toContain("https://cdn.example.com/mail.png");
  });

  it("详情头部收件人/抄送超过阈值默认折叠可展开，iframe 底色不再写死纯白", async () => {
    ipcMocks.readMailDetail.mockResolvedValue(
      buildDetail(QQ_UNREAD, {
        recipients: "a@example.com, b@example.com, c@example.com",
        cc: "d@example.com, e@example.com, f@example.com",
        bodyText: null,
        bodyHtml: "<p>主题正文</p>",
      }),
    );
    renderMailCard();
    fireEvent.click(await screen.findByTestId("mail-item-acc-qq-101"));

    const recipientsToggle = await screen.findByTestId(
      "mail-detail-recipients-toggle",
    );
    const ccToggle = screen.getByTestId("mail-detail-cc-toggle");
    expect(recipientsToggle).toHaveTextContent("展开（3 人）");
    expect(ccToggle).toHaveTextContent("展开（3 人）");
    expect(screen.getByText("抄送")).toBeInTheDocument();

    fireEvent.click(recipientsToggle);
    expect(screen.getByTestId("mail-detail-recipients-toggle")).toHaveTextContent("收起");
    expect(screen.getByText(/c@example\.com/)).toBeInTheDocument();
    fireEvent.click(ccToggle);
    expect(screen.getByTestId("mail-detail-cc-toggle")).toHaveTextContent("收起");
    expect(screen.getByText(/f@example\.com/)).toBeInTheDocument();

    const frame = screen.getByTestId("mail-detail-html-frame");
    expect(frame.className).not.toContain("bg-white");
    expect(frame.getAttribute("style") ?? "").toContain("var(--td-item-bg)");
    const srcDoc = frame.getAttribute("srcdoc") ?? "";
    expect(srcDoc).toContain("background:transparent");
  });
});

describe("邮箱卡片手动刷新与配置持久化", () => {
  it("点击刷新按钮调用 syncMailAccounts(null, 25)，配置变更后持久化新 fetchLimit 并按其重新查询", async () => {
    const onUpdateCard = vi.fn();
    renderMailCard(buildCard(), onUpdateCard);
    await screen.findByTestId("mail-item-acc-qq-101");

    fireEvent.click(screen.getByTestId("mail-refresh"));
    await waitFor(() => {
      expect(ipcMocks.syncMailAccounts).toHaveBeenCalledWith(null, 25);
    });

    fireEvent.click(screen.getByTestId("mail-config"));
    // 满负载全量跑时 1s 默认超时偏紧，放宽到 5s（等的是同一件事）
    expect(
      await screen.findByTestId("mail-account-manage", {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("mail-settings-tab-card"));

    const limitSelect = screen.getByTestId("mail-fetch-limit");
    fireEvent.change(limitSelect, { target: { value: "50" } });

    await waitFor(() => {
      expect(onUpdateCard).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "card-mail-1",
          pluginConfig: expect.objectContaining({
            fetchLimit: 50,
            allAccountsLayout: "grouped",
            autoSyncMinutes: 5,
          }),
        }),
      );
    });
    await waitFor(() => {
      expect(ipcMocks.queryMailOverview).toHaveBeenCalledWith(50);
    });

    // 切换展示模式与自动同步频率也应持久化
    fireEvent.click(screen.getByTestId("mail-layout-mixed"));
    fireEvent.change(screen.getByTestId("mail-auto-sync"), {
      target: { value: "15" },
    });
    await waitFor(() => {
      expect(onUpdateCard).toHaveBeenLastCalledWith(
        expect.objectContaining({
          pluginConfig: expect.objectContaining({
            allAccountsLayout: "mixed",
            autoSyncMinutes: 15,
          }),
        }),
      );
    });
  });

  it("手动刷新失败时展示后端 Error.message 错误条", async () => {
    ipcMocks.syncMailAccounts.mockRejectedValueOnce(
      new Error("IMAP 登录被服务商拒绝"),
    );
    renderMailCard();
    await screen.findByTestId("mail-item-acc-qq-101");

    fireEvent.click(screen.getByTestId("mail-refresh"));
    expect(await screen.findByText("IMAP 登录被服务商拒绝")).toBeInTheDocument();
  });

  it("单账号后台同步失败记录到 lastError 时在卡片主界面直接展示并支持单账号重试", async () => {
    ipcMocks.queryMailOverview.mockResolvedValue({
      ...buildOverview(),
      accounts: [
        { ...QQ_ACCOUNT, lastError: "拉取邮件内容失败: timed out" },
        { ...ENTERPRISE_ACCOUNT },
      ],
    });
    renderMailCard();

    const banner = await screen.findByTestId("mail-account-error-banner");
    expect(banner).toHaveTextContent("QQ 个人 同步失败：");
    expect(banner).toHaveTextContent("拉取邮件内容失败: timed out");

    fireEvent.click(within(banner).getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(ipcMocks.syncMailAccounts).toHaveBeenCalledWith("acc-qq", 25);
    });
  });
});

describe("邮箱卡片空状态、锁定态与事件订阅", () => {
  it("无账号时展示「尚未绑定邮箱」引导并点击打开账户管理", async () => {
    ipcMocks.queryMailOverview.mockResolvedValue(emptyOverview());
    renderMailCard();

    const guide = await screen.findByTestId("mail-empty-bind");
    expect(guide).toHaveTextContent("尚未绑定邮箱");
    expect(screen.queryByTestId("mail-unread-badge")).not.toBeInTheDocument();

    fireEvent.click(guide);
    // 满负载全量跑时 1s 默认超时偏紧，放宽到 5s（等的是同一件事）
    expect(
      await screen.findByTestId("mail-account-manage", {}, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it("有账号但无缓存邮件时展示刷新同步引导", async () => {
    ipcMocks.queryMailOverview.mockResolvedValue({
      accounts: [{ ...QQ_ACCOUNT }],
      messages: [],
      totalUnread: 0,
      locked: false,
      lockedReason: null,
    });
    renderMailCard();

    const hint = await screen.findByTestId("mail-empty-sync");
    expect(hint).toHaveTextContent("暂无缓存邮件，点击刷新同步");

    fireEvent.click(hint);
    await waitFor(() => {
      expect(ipcMocks.syncMailAccounts).toHaveBeenCalledWith(null, 25);
    });
  });

  it("锁定态展示锁定原因并保留刷新按钮，刷新失败展示后端锁定错误", async () => {
    ipcMocks.queryMailOverview.mockResolvedValue({
      ...buildOverview(),
      locked: true,
      lockedReason: "保险箱已锁定，请先解锁",
    });
    ipcMocks.syncMailAccounts.mockRejectedValueOnce(
      new Error("保险箱已锁定，无法同步邮件"),
    );

    renderMailCard();

    const lockedBox = await screen.findByTestId("mail-locked");
    expect(lockedBox).toHaveTextContent("保险箱已锁定，请先解锁");
    expect(screen.queryByTestId("mail-item-acc-qq-101")).not.toBeInTheDocument();

    // 初始加载可能与锁定态渲染交叠：等刷新按钮真正可用再点，否则机器忙时会点到 disabled 上
    const refreshButton = await waitFor(() => {
      const button = screen.getByTestId("mail-refresh");
      expect(button).toBeEnabled();
      return button;
    });
    fireEvent.click(refreshButton);
    expect(await screen.findByText("保险箱已锁定，无法同步邮件")).toBeInTheDocument();
  });

  it("挂载时订阅邮件更新与抽屉显示事件，并响应 focus / visibilitychange 刷新", async () => {
    renderMailCard();
    await screen.findByTestId("mail-item-acc-qq-101");

    expect(ipcMocks.listenMailUpdated).toHaveBeenCalled();
    expect(ipcMocks.listenDrawerShown).toHaveBeenCalled();

    const callsBefore = ipcMocks.queryMailOverview.mock.calls.length;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(ipcMocks.queryMailOverview.mock.calls.length).toBeGreaterThan(
        callsBefore,
      );
    });

    const callsAfterFocus = ipcMocks.queryMailOverview.mock.calls.length;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => {
      expect(ipcMocks.queryMailOverview.mock.calls.length).toBeGreaterThan(
        callsAfterFocus,
      );
    });
  });
});

describe("邮箱账户管理", () => {
  it("切换服务商自动回填 IMAP 预设，OAuth2 仅 Gmail 可选", async () => {
    renderMailCard();
    fireEvent.click(await screen.findByTestId("mail-config"));
    expect(screen.queryByTestId("mail-account-form")).toBeNull();
    fireEvent.click(screen.getByTestId("mail-account-create"));
    expect(screen.getByTestId("mail-account-editor-modal")).toHaveAttribute(
      "data-hit-region",
      "modal",
    );

    expect(screen.getByTestId("mail-auth-type")).toBeDisabled();

    fireEvent.change(screen.getByTestId("mail-provider-select"), {
      target: { value: "enterprise" },
    });
    expect(
      (screen.getByTestId("mail-imap-host") as HTMLInputElement).value,
    ).toBe("");
    expect(
      (screen.getByTestId("mail-imap-port") as HTMLInputElement).value,
    ).toBe("993");
    expect(
      (screen.getByTestId("mail-tls-mode") as HTMLSelectElement).value,
    ).toBe("ssl");
    expect(
      (screen.getByTestId("mail-webmail-url") as HTMLInputElement).value,
    ).toBe("");

    fireEvent.change(screen.getByTestId("mail-provider-select"), {
      target: { value: "gmail" },
    });
    expect(screen.getByTestId("mail-auth-type")).not.toBeDisabled();
  });

  it("新增企业邮箱账号未填 IMAP 主机时拦截提示，填写自定义主机后按输入提交且留空 Webmail 自动推断", async () => {
    renderMailCard();
    fireEvent.click(await screen.findByTestId("mail-config"));
    fireEvent.click(screen.getByTestId("mail-account-create"));

    fireEvent.change(screen.getByTestId("mail-provider-select"), {
      target: { value: "enterprise" },
    });
    fireEvent.change(screen.getByTestId("mail-email-input"), {
      target: { value: "alice@acme.com" },
    });
    fireEvent.change(screen.getByTestId("mail-secret-input"), {
      target: { value: "fake-ent-password" },
    });

    // 未填 IMAP 主机时不能硬编码回落，应阻止提交并提示填写
    fireEvent.click(screen.getByTestId("mail-account-submit"));
    expect(
      await screen.findByText(/请填写企业邮箱的 IMAP 主机地址/),
    ).toBeInTheDocument();
    expect(ipcMocks.upsertMailAccount).not.toHaveBeenCalled();

  // 填写自定义企业 IMAP 主机与域\账号登录名后正常提交，留空 Webmail 自动推断为 https://mail.acme.com
    fireEvent.change(screen.getByTestId("mail-username-input"), {
      target: { value: "ACME\\alice" },
    });
    fireEvent.change(screen.getByTestId("mail-imap-host"), {
      target: { value: "imap.acme.com" },
    });
    fireEvent.click(screen.getByTestId("mail-account-submit"));

    await waitFor(() => {
      expect(ipcMocks.upsertMailAccount).toHaveBeenCalled();
    });
    expect(ipcMocks.upsertMailAccount.mock.calls[0][0]).toMatchObject({
      provider: "enterprise",
      email: "alice@acme.com",
      username: "ACME\\alice",
      imapHost: "imap.acme.com",
      webmailUrl: "https://mail.acme.com",
    });
  });

  it("提交账户表单时密码输入立即清空且以新增 id=null 调用 upsertMailAccount", async () => {
    renderMailCard();
    fireEvent.click(await screen.findByTestId("mail-config"));
    fireEvent.click(screen.getByTestId("mail-account-create"));

    fireEvent.change(screen.getByTestId("mail-email-input"), {
      target: { value: "new@qq.com" },
    });
    fireEvent.change(screen.getByTestId("mail-label-input"), {
      target: { value: "新账号" },
    });
    const secretInput = screen.getByTestId("mail-secret-input") as HTMLInputElement;
    expect(secretInput.type).toBe("password");
    fireEvent.change(secretInput, { target: { value: "fake-app-password" } });

    fireEvent.click(screen.getByTestId("mail-account-submit"));

    await waitFor(() => {
      expect(ipcMocks.upsertMailAccount).toHaveBeenCalled();
    });
    expect(ipcMocks.upsertMailAccount.mock.calls[0][0]).toMatchObject({
      id: null,
      provider: "qq",
      label: "新账号",
      email: "new@qq.com",
      authType: "password",
      tlsMode: "ssl",
      secret: "fake-app-password",
    });
    expect(await screen.findByText("账号已保存")).toBeInTheDocument();
    expect(screen.queryByTestId("mail-account-editor-modal")).toBeNull();
    // 再次打开新增弹窗时所有输入框与密码均为干净空白态
    fireEvent.click(screen.getByTestId("mail-account-create"));
    expect(
      (screen.getByTestId("mail-secret-input") as HTMLInputElement).value,
    ).toBe("");
  });

  it("删除账号需要二次确认后才调用 deleteMailAccount", async () => {
    renderMailCard();
    fireEvent.click(await screen.findByTestId("mail-config"));

    fireEvent.click(screen.getByTestId("mail-account-delete-acc-qq"));
    expect(ipcMocks.deleteMailAccount).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("mail-account-delete-confirm-acc-qq"));
    await waitFor(() => {
      expect(ipcMocks.deleteMailAccount).toHaveBeenCalledWith("acc-qq");
    });
  });

  it("已保存账号可测试连接，未填写授权码的新建账号按钮禁用", async () => {
    renderMailCard();
    fireEvent.click(await screen.findByTestId("mail-config"));
    fireEvent.click(screen.getByTestId("mail-account-create"));

    expect(screen.getByTestId("mail-test-connection")).toBeDisabled();

    // 取消新增回到账号列表后再点击现有账号的「编辑」
    fireEvent.click(screen.getByTestId("mail-account-cancel"));
    fireEvent.click(screen.getByTestId("mail-account-edit-acc-qq"));
    const testButton = screen.getByTestId("mail-test-connection");
    expect(testButton).toBeEnabled();
    fireEvent.click(testButton);

    await waitFor(() => {
      expect(ipcMocks.testMailConnection).toHaveBeenCalledWith(
        "acc-qq",
        expect.objectContaining({
          provider: "qq",
          protocol: "imap",
          email: "me@qq.com",
          imapHost: "imap.qq.com",
          secret: null,
        }),
      );
    });
    expect(await screen.findByText(/连接正常/)).toBeInTheDocument();
  });

  it("新建账号填入授权码后可直接用表单参数测试连接且不落库", async () => {
    renderMailCard();
    fireEvent.click(await screen.findByTestId("mail-config"));
    fireEvent.click(screen.getByTestId("mail-account-create"));

    fireEvent.change(screen.getByTestId("mail-email-input"), {
      target: { value: "new-user@qq.com" },
    });
    fireEvent.change(screen.getByTestId("mail-secret-input"), {
      target: { value: "auth-code-123" },
    });

    const testButton = screen.getByTestId("mail-test-connection");
    expect(testButton).toBeEnabled();
    fireEvent.click(testButton);

    await waitFor(() => {
      expect(ipcMocks.testMailConnection).toHaveBeenCalledWith(
        null,
        expect.objectContaining({
          provider: "qq",
          email: "new-user@qq.com",
          authType: "password",
          secret: "auth-code-123",
        }),
      );
    });
    expect(await screen.findByText(/连接正常/)).toBeInTheDocument();
    // 仅测试不写库：不得触发账号保存
    expect(ipcMocks.upsertMailAccount).not.toHaveBeenCalled();
  });

  it("Gmail OAuth2 模式隐藏密码框、明文展示 Client ID，保存后保留编辑态可直接发起授权", async () => {
    ipcMocks.upsertMailAccount.mockResolvedValueOnce({
      ...QQ_ACCOUNT,
      id: "acc-gmail-new",
      provider: "gmail",
      label: "我的 Gmail",
      email: "me@gmail.com",
      username: "me@gmail.com",
      imapHost: "imap.gmail.com",
      authType: "oauth2",
      webmailUrl: "https://mail.google.com",
    });
    renderMailCard();
    fireEvent.click(await screen.findByTestId("mail-config"));
    fireEvent.click(screen.getByTestId("mail-account-create"));

    fireEvent.change(screen.getByTestId("mail-provider-select"), {
      target: { value: "gmail" },
    });
    fireEvent.change(screen.getByTestId("mail-auth-type"), {
      target: { value: "oauth2" },
    });

    // OAuth2 模式下隐藏密码输入框，Client ID 为明文输入
    expect(screen.queryByTestId("mail-secret-input")).not.toBeInTheDocument();
    const clientIdInput = screen.getByTestId("mail-oauth-client-id") as HTMLInputElement;
    expect(clientIdInput.type).toBe("text");
    expect(screen.getByTestId("mail-gmail-oauth")).toBeDisabled();

    fireEvent.change(screen.getByTestId("mail-email-input"), {
      target: { value: "me@gmail.com" },
    });
    fireEvent.change(clientIdInput, {
      target: { value: "demo.apps.googleusercontent.com" },
    });
    fireEvent.click(screen.getByTestId("mail-account-submit"));

    // 保存后停留在编辑态，授权按钮立即可用
    await waitFor(() => {
      expect(screen.getByTestId("mail-gmail-oauth")).toBeEnabled();
    });
    fireEvent.click(screen.getByTestId("mail-gmail-oauth"));
    await waitFor(() => {
      expect(ipcMocks.startGmailOAuth).toHaveBeenCalledWith(
        "acc-gmail-new",
        "demo.apps.googleusercontent.com",
        null,
      );
    });
  });

  it("账户列表与表单分离，录入期间点击遮罩/外部不关闭，关闭或取消后完全复位表单状态", async () => {
    const onModalOpenChange = vi.fn();
    render(
      <CardContent
        card={buildCard()}
        plugins={[]}
        enabledPluginIds={[]}
        dockEdge="right"
        themeTokens={{}}
        layoutLocked={false}
        onModalOpenChange={onModalOpenChange}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByTestId("mail-config"));
    await waitFor(() => expect(onModalOpenChange).toHaveBeenCalledWith(true));

    // 默认只显示已绑定账号列表，新增/编辑表单隐藏不共存
    expect(screen.getByTestId("mail-manage-row-acc-qq")).toBeInTheDocument();
    expect(screen.queryByTestId("mail-account-form")).toBeNull();
    expect(screen.queryByTestId("mail-account-editor-modal")).toBeNull();

    // 点击现有账号「编辑」弹出独立录入弹窗
    fireEvent.click(screen.getByTestId("mail-account-edit-acc-qq"));
    const editorModal = screen.getByTestId("mail-account-editor-modal");
    expect(editorModal).toBeInTheDocument();
    expect(screen.getByText("编辑邮箱账号")).toBeInTheDocument();
    expect((screen.getByTestId("mail-email-input") as HTMLInputElement).value).toBe(
      "me@qq.com",
    );

    // 模拟拖选复制滑出输入框或误点桌面背景遮罩：录入弹窗及设置均不得关闭，草稿不得丢失
    fireEvent.change(screen.getByTestId("mail-label-input"), {
      target: { value: "修改未保存别名" },
    });
    fireEvent.click(editorModal);
    fireEvent.click(screen.getByTestId("mail-account-manage"));
    expect(screen.getByTestId("mail-account-editor-modal")).toBeInTheDocument();
    expect((screen.getByTestId("mail-label-input") as HTMLInputElement).value).toBe(
      "修改未保存别名",
    );

    // 仅手动点「关闭 × / 取消」关闭编辑弹窗，并同步退出外层设置弹窗
    fireEvent.click(screen.getByTestId("mail-account-editor-close"));
    expect(screen.queryByTestId("mail-account-editor-modal")).toBeNull();
    fireEvent.click(screen.getByTestId("mail-account-manage"));
    expect(screen.queryByTestId("mail-account-manage")).toBeNull();

    // 重新打开设置弹窗：保持干净列表态，再次点「+ 新增邮箱账号」为空白新表单，不会延续上次编辑态
    fireEvent.click(screen.getByTestId("mail-config"));
    expect(screen.queryByTestId("mail-account-editor-modal")).toBeNull();
    fireEvent.click(screen.getByTestId("mail-account-create"));
    expect(screen.getByText("新增邮箱账号")).toBeInTheDocument();
    expect((screen.getByTestId("mail-email-input") as HTMLInputElement).value).toBe("");
    expect((screen.getByTestId("mail-label-input") as HTMLInputElement).value).toBe("");
    expect(ipcMocks.upsertMailAccount).not.toHaveBeenCalled();

    // 手动取消并关闭设置，onModalOpenChange 回落为 false
    fireEvent.click(screen.getByTestId("mail-account-cancel"));
    fireEvent.click(screen.getByTestId("mail-account-manage"));
    await waitFor(() => expect(onModalOpenChange).toHaveBeenLastCalledWith(false));
  });
});

describe("CardContent 与卡片画廊接入", () => {
  it("CardContent 将 plugin + pluginTypeId=mail 的扩展卡分发到 MailCard", async () => {
    const mailPlugin = {
      manifest: {
        apiVersion: "1.0" as const,
        id: "builtin.mail",
        name: "邮箱聚合",
        version: "1.0.0",
        permissions: ["net.fetch"],
        contributes: {
          cardTypes: [
            {
              typeId: "mail",
              title: "邮箱聚合",
              entry: "",
              rendering: "native" as const,
              defaultSize: { width: 352, height: 384 },
              unique: true,
            },
          ],
        },
      },
      pluginDir: "/plugins/builtin.mail",
      themes: [],
    };
    render(
      <CardContent
        card={buildCard({ kind: "plugin", pluginTypeId: "mail" })}
        plugins={[mailPlugin]}
        enabledPluginIds={["builtin.mail"]}
        dockEdge="right"
        themeTokens={{}}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    expect(await screen.findByTestId("mail-account-tab-all")).toBeInTheDocument();
    expect(await screen.findByTestId("mail-item-acc-qq-101")).toBeInTheDocument();
  });

  it("CardContent 将 kind=mail 的卡片分发到 MailCard", async () => {
    render(
      <CardContent
        card={buildCard()}
        plugins={[]}
        enabledPluginIds={[]}
        dockEdge="right"
        themeTokens={{}}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    expect(await screen.findByTestId("mail-account-tab-all")).toBeInTheDocument();
    expect(await screen.findByTestId("mail-item-acc-qq-101")).toBeInTheDocument();
  });

  it("卡片画廊从插件清单新增「邮箱聚合」扩展卡（原生渲染，352x384）", () => {
    const onCreateCard = vi.fn();
    const mailPlugin = {
      manifest: {
        apiVersion: "1.0" as const,
        id: "builtin.mail",
        name: "邮箱聚合",
        version: "1.0.0",
        permissions: ["net.fetch"],
        contributes: {
          cardTypes: [
            {
              typeId: "mail",
              title: "邮箱聚合",
              description: "绑定邮箱并聚合未读",
              entry: "",
              rendering: "native" as const,
              defaultSize: { width: 352, height: 384 },
              unique: true,
            },
          ],
        },
      },
      pluginDir: "/plugins/builtin.mail",
      themes: [],
    };
    render(
      <CardGalleryModal
        open
        plugins={[mailPlugin]}
        enabledPluginIds={["builtin.mail"]}
        onCreateCard={onCreateCard}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("gallery-plugin-mail"));

    expect(onCreateCard).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "plugin",
        pluginTypeId: "mail",
        title: "邮箱聚合",
        defaultSize: { width: 352, height: 384 },
        unique: true,
      }),
    );
  });

  it("企业邮箱支持切换 Exchange (EWS) 协议、填写域账号并显示不同协议区分图标", async () => {
    const gmailOAuthAccount: MailAccountSummary = {
      ...QQ_ACCOUNT,
      id: "acc-gmail",
      provider: "gmail",
      protocol: "imap",
      authType: "oauth2",
      label: "Gmail",
      email: "me@gmail.com",
    };
    const exchangeAccount: MailAccountSummary = {
      ...ENTERPRISE_ACCOUNT,
      id: "acc-ews",
      provider: "enterprise",
      protocol: "exchange",
      authType: "ntlm",
      label: "公司 Exchange",
      email: "user@example.com",
      username: "CORP\\103955",
      imapHost: "m2.example.com",
      imapPort: 443,
    };
    ipcMocks.queryMailOverview.mockResolvedValue({
      accounts: [{ ...QQ_ACCOUNT }, gmailOAuthAccount, exchangeAccount],
      messages: [],
      totalUnread: 0,
      locked: false,
      lockedReason: null,
    });

    renderMailCard();
    await screen.findByTestId("mail-account-tab-acc-ews");
    // 顶部页签能直观区分 IMAP / OAuth2 / Exchange 三类协议图标
    expect(screen.getByTestId("mail-protocol-icon-imap")).toBeInTheDocument();
    expect(screen.getByTestId("mail-protocol-icon-oauth2")).toBeInTheDocument();
    expect(screen.getByTestId("mail-protocol-icon-exchange")).toBeInTheDocument();

    // 打开设置并新建企业 Exchange 账号
    fireEvent.click(screen.getByTestId("mail-config"));
    expect(screen.getByTestId("mail-protocol-badge-exchange")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("mail-account-create"));

    fireEvent.change(screen.getByTestId("mail-provider-select"), {
      target: { value: "enterprise" },
    });
    fireEvent.click(screen.getByTestId("mail-protocol-exchange"));
    fireEvent.change(screen.getByTestId("mail-email-input"), {
      target: { value: "alice@corp.example" },
    });
    fireEvent.change(screen.getByTestId("mail-secret-input"), {
      target: { value: "fake-exchange-pw" },
    });
    fireEvent.change(screen.getByTestId("mail-username-input"), {
      target: { value: "CORP\\alice" },
    });
    fireEvent.change(screen.getByTestId("mail-imap-host"), {
      target: { value: "m2.corp.example" },
    });
    fireEvent.click(screen.getByTestId("mail-ews-ignore-hostname"));
    fireEvent.click(screen.getByTestId("mail-account-submit"));

    await waitFor(() => {
      expect(ipcMocks.upsertMailAccount).toHaveBeenCalled();
    });
    expect(ipcMocks.upsertMailAccount.mock.calls[0][0]).toMatchObject({
      provider: "enterprise",
      protocol: "exchange",
      email: "alice@corp.example",
      username: "CORP\\alice",
      imapHost: "m2.corp.example",
      imapPort: 443,
      tlsMode: "ssl_no_host",
      authType: "ntlm",
    });
  });

  it("方案 A 导航条将写邮件归入邮件业务区并支持收件箱/已发送/草稿/通讯录切换", async () => {
    const sentHeader: MailMessageHeader = {
      accountId: "acc-qq",
      folder: "sent",
      uid: 501,
      subject: "项目周报已发送",
      sender: "me@qq.com",
      recipients: "leader@qq.com",
      snippet: "本周进度如下",
      dateTs: 1700000500,
      dateDisplay: "12-07 14:00",
      seen: true,
    };
    ipcMocks.queryMailOverview.mockImplementation(
      async (_limit?: number, folder?: string) =>
        folder === "sent"
          ? {
              accounts: [{ ...QQ_ACCOUNT }],
              messages: [sentHeader],
              totalUnread: QQ_ACCOUNT.unreadCount,
              locked: false,
              lockedReason: null,
            }
          : buildOverview(),
    );
    ipcMocks.syncMailAccounts.mockImplementation(
      async (_accId?: string | null, _limit?: number, folder?: string) =>
        folder === "sent"
          ? {
              accounts: [{ ...QQ_ACCOUNT }],
              messages: [sentHeader],
              totalUnread: QQ_ACCOUNT.unreadCount,
              locked: false,
              lockedReason: null,
            }
          : buildOverview(),
    );
    ipcMocks.listMailDrafts.mockResolvedValue([
      {
        id: "draft-1",
        accountId: "acc-qq",
        toAddrs: ["alice@qq.com"],
        ccAddrs: [],
        bccAddrs: [],
        subject: "草稿主题示例",
        bodyHtml: "<p>待补充</p>",
        bodyText: "待补充",
        createdAt: 1700000100,
        updatedAt: 1700000200,
      },
    ]);
    ipcMocks.queryContacts.mockResolvedValue([
      {
        id: "acc-qq:alice@qq.com",
        accountId: "acc-qq",
        email: "alice@qq.com",
        displayName: "张爱丽",
        department: "研发部",
        title: "",
        phone: "",
        mobile: "",
        office: "",
        source: "ldap",
        usn: null,
        hitCount: 0,
        updatedAt: 100,
      },
    ]);

    renderMailCard();
    await screen.findByTestId("mail-item-acc-qq-101");

    // 写邮件与收件按钮均位于邮件业务导航区（不再放在卡片标题栏右上角）
    const businessNav = screen.getByTestId("mail-business-nav");
    const composeBtn = screen.getByTestId("mail-compose-open");
    const receiveBtn = screen.getByTestId("mail-refresh");
    expect(within(businessNav).getByTestId("mail-compose-open")).toBe(composeBtn);
    expect(within(businessNav).getByTestId("mail-refresh")).toBe(receiveBtn);
    expect(receiveBtn).toHaveTextContent("收件");
    expect(within(businessNav).getByTestId("mail-nav-inbox")).toBeInTheDocument();
    expect(within(businessNav).getByTestId("mail-nav-sent")).toBeInTheDocument();
    expect(within(businessNav).getByTestId("mail-nav-drafts")).toBeInTheDocument();
    expect(within(businessNav).getByTestId("mail-nav-contacts")).toBeInTheDocument();

    // 切换「已发送」按需查询并触发一次 sent 服务端同步，列表显示收件人
    fireEvent.click(screen.getByTestId("mail-nav-sent"));
    await waitFor(() => {
      expect(ipcMocks.queryMailOverview).toHaveBeenCalledWith(25, "sent");
      expect(ipcMocks.syncMailAccounts).toHaveBeenCalledWith(null, 25, "sent");
    });
    expect(await screen.findByText("项目周报已发送")).toBeInTheDocument();
    expect(screen.getByText(/收件人：leader@qq\.com/)).toBeInTheDocument();

    // 切换「草稿」可直接续写或删除
    fireEvent.click(screen.getByTestId("mail-nav-drafts"));
    expect(await screen.findByTestId("mail-draft-open-draft-1")).toBeInTheDocument();
    expect(screen.getByText("草稿主题示例")).toBeInTheDocument();

    // 切换「通讯录」点击联系人可直接进入写邮件并预填收件人
    fireEvent.click(screen.getByTestId("mail-nav-contacts"));
    const contactBtn = await screen.findByTestId("mail-contact-quick-compose-alice@qq.com");
    fireEvent.click(contactBtn);
    const composeDialog = await screen.findByTestId("mail-compose");
    expect(composeDialog).toBeInTheDocument();
    expect(composeDialog).toHaveTextContent("张爱丽");
  });

  it("隐私锁锁定时 CardContent 只渲染锁态外壳：不挂载 MailCard、不发起邮箱请求，解锁后恢复", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const lockedMailSnapshot = {
      "core:vault": { enabled: true, unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
      "plugin:mail": { enabled: true, unlockedUntil: null, timeoutMinutes: 5, lastActivity: 0 },
    };
    const unlockedMailSnapshot = {
      "core:vault": { enabled: true, unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
      "plugin:mail": { enabled: true, unlockedUntil: 9_999_999_999, timeoutMinutes: 5, lastActivity: 0 },
    };
    ipcMocks.privacyStatus.mockResolvedValue(lockedMailSnapshot);
    ipcMocks.privacyUnlockWithHello.mockResolvedValue(unlockedMailSnapshot);
    const mailPlugin = {
      manifest: {
        apiVersion: "1.0" as const,
        id: "builtin.mail",
        name: "邮箱聚合",
        version: "1.0.0",
        permissions: ["net.fetch"],
        contributes: {
          cardTypes: [
            {
              typeId: "mail",
              title: "邮箱聚合",
              entry: "",
              rendering: "native" as const,
              privacy: true,
              defaultSize: { width: 352, height: 384 },
              unique: true,
            },
          ],
        },
      },
      pluginDir: "/plugins/builtin.mail",
      themes: [],
    };

    render(
      <CardContent
        card={buildCard({ kind: "plugin", pluginTypeId: "mail" })}
        plugins={[mailPlugin]}
        enabledPluginIds={["builtin.mail"]}
        dockEdge="right"
        themeTokens={{}}
        layoutLocked={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      />,
    );

    expect(await screen.findByTestId("privacy-lock-overlay")).toBeInTheDocument();
    expect(screen.getByText("邮箱聚合已锁定")).toBeInTheDocument();
    expect(ipcMocks.queryMailOverview).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100);
    });
    expect(ipcMocks.syncMailAccounts).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("privacy-unlock-button"));
    await waitFor(() => {
      expect(ipcMocks.privacyUnlockWithHello).toHaveBeenCalledWith("plugin:mail");
    });
    expect(await screen.findByTestId("mail-item-acc-qq-101")).toBeInTheDocument();
    expect(ipcMocks.queryMailOverview).toHaveBeenCalled();
  });

  it("窗口隐藏态（document.hidden）错过自动同步后，切回可见时通过 visibilitychange 立即补拉", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    let hiddenState = true;
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => hiddenState,
    });

    try {
      renderMailCard();
      await screen.findByTestId("mail-item-acc-qq-101");

      // 超过 3 秒首次自动同步定时器，但窗口处于隐藏态：跳过同步并记录漏拉标记
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_100);
      });
      expect(ipcMocks.syncMailAccounts).not.toHaveBeenCalled();

      // 恢复可见并派发 visibilitychange：立即触发一次补拉同步
      hiddenState = false;
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await waitFor(() => {
        expect(ipcMocks.syncMailAccounts).toHaveBeenCalledTimes(1);
        expect(ipcMocks.syncMailAccounts).toHaveBeenCalledWith(null, 25);
      });
    } finally {
      if (originalHidden) {
        Object.defineProperty(document, "hidden", originalHidden);
      } else {
        delete (document as unknown as Record<string, unknown>).hidden;
      }
    }
  });

  it("收件箱慢同步在途期间切换到「已发送」，延迟返回的收件箱结果不得覆写已发送视图", async () => {
    const sentOverview: MailOverview = {
      accounts: [{ ...QQ_ACCOUNT }],
      messages: [
        {
          accountId: "acc-qq",
          uid: 901,
          subject: "已发送专有主题",
          sender: "me@qq.com",
          recipients: "boss@qq.com",
          snippet: "已发送内容摘要",
          dateTs: 1700000500,
          dateDisplay: "12-02 12:00",
          seen: true,
          folder: "sent",
        },
      ],
      totalUnread: 2,
      locked: false,
      lockedReason: null,
    };
    const staleInboxSnapshot: MailOverview = {
      accounts: [{ ...QQ_ACCOUNT }],
      messages: [
        {
          ...QQ_UNREAD,
          uid: 777,
          subject: "慢同步延迟返回的收件箱主题",
        },
      ],
      totalUnread: 1,
      locked: false,
      lockedReason: null,
    };

    ipcMocks.queryMailOverview.mockImplementation(async (_limit, folder) =>
      folder === "sent" ? sentOverview : buildOverview(),
    );

    let resolveSlowInboxSync!: (value: MailOverview) => void;
    ipcMocks.syncMailAccounts.mockImplementation((_accountId, _limit, folder) => {
      if (folder === "sent") {
        return Promise.resolve(sentOverview);
      }
      return new Promise<MailOverview>((resolve) => {
        resolveSlowInboxSync = resolve;
      });
    });

    renderMailCard();
    await screen.findByTestId("mail-item-acc-qq-101");

    // 1. 触发收件箱慢同步（挂起）
    fireEvent.click(screen.getByTestId("mail-refresh"));
    await waitFor(() => {
      expect(resolveSlowInboxSync).toBeTypeOf("function");
    });

    // 2. 立即切换到「已发送」，渲染出已发送邮件列表
    fireEvent.click(screen.getByTestId("mail-nav-sent"));
    expect(await screen.findByText("已发送专有主题")).toBeInTheDocument();

    // 3. 此时早先的收件箱慢同步才姗姗来迟：不得串数据覆盖「已发送」视图
    await act(async () => {
      resolveSlowInboxSync(staleInboxSnapshot);
      await Promise.resolve();
    });
    expect(screen.getByText("已发送专有主题")).toBeInTheDocument();
    expect(screen.queryByText("慢同步延迟返回的收件箱主题")).not.toBeInTheDocument();
  });

  it("邮箱附件下载位置默认为空：初次下载弹框选择目录，勾选默认后持久化并直接落盘", async () => {
    const attachment = {
      id: "imap-0",
      name: "季度总结.pdf",
      mime: "application/pdf",
      size: 4096,
    };
    ipcMocks.readMailDetail.mockResolvedValue(
      buildDetail(QQ_UNREAD, { attachments: [attachment] }),
    );
    ipcMocks.pickDirectory.mockResolvedValue("D:\\Docs\\MailDownloads");
    ipcMocks.downloadMailAttachment.mockResolvedValue({
      savedPath: "D:\\Docs\\MailDownloads\\季度总结.pdf",
      fileName: "季度总结.pdf",
      size: 4096,
    });

    const { onUpdateCard } = renderMailCard(buildCard({ pluginConfig: {} }));
    fireEvent.click(await screen.findByTestId("mail-item-acc-qq-101"));
    const attBtn = await screen.findByTestId("mail-attachment-item-imap-0");

    // 1. 默认未配置下载位置，点击附件弹出选择目录弹窗，且默认不勾选“设为默认”
    fireEvent.click(attBtn);
    const modal = await screen.findByTestId("mail-attachment-dir-modal");
    const rememberCheckbox = within(modal).getByTestId(
      "mail-attachment-prompt-remember",
    ) as HTMLInputElement;
    expect(rememberCheckbox.checked).toBe(false);
    expect(ipcMocks.downloadMailAttachment).not.toHaveBeenCalled();

    // 2. 点击「选择文件夹」填充路径，勾选设为默认后确认下载
    fireEvent.click(within(modal).getByTestId("mail-attachment-prompt-pick"));
    await waitFor(() => {
      expect(
        (within(modal).getByTestId("mail-attachment-prompt-dir") as HTMLInputElement).value,
      ).toBe("D:\\Docs\\MailDownloads");
    });
    fireEvent.click(rememberCheckbox);
    expect(rememberCheckbox.checked).toBe(true);
    fireEvent.click(within(modal).getByTestId("mail-attachment-prompt-confirm"));

    await waitFor(() => {
      expect(ipcMocks.downloadMailAttachment).toHaveBeenCalledWith({
        accountId: "acc-qq",
        uid: 101,
        folder: "inbox",
        attachmentId: "imap-0",
        attachmentName: "季度总结.pdf",
        attachmentSize: 4096,
        targetDir: "D:\\Docs\\MailDownloads",
      });
    });

    // 验证勾选默认下载位置后已写入 card.pluginConfig
    expect(onUpdateCard).toHaveBeenCalled();
    const updatedCard = onUpdateCard.mock.calls.at(-1)?.[0] as CardInstance;
    expect(updatedCard.pluginConfig?.attachmentDownloadDir).toBe("D:\\Docs\\MailDownloads");

    // 验证下载成功反馈条及「打开文件 / 打开所在目录」操作
    const feedback = await screen.findByTestId("mail-attachment-download-feedback");
    expect(feedback).toHaveTextContent("季度总结.pdf");
    fireEvent.click(within(feedback).getByTestId("mail-attachment-open-file"));
    fireEvent.click(within(feedback).getByTestId("mail-attachment-reveal-dir"));
    expect(ipcMocks.executeContextMenuAction).toHaveBeenCalledWith(
      "D:\\Docs\\MailDownloads\\季度总结.pdf",
      "open",
    );
    expect(ipcMocks.executeContextMenuAction).toHaveBeenCalledWith(
      "D:\\Docs\\MailDownloads\\季度总结.pdf",
      "revealInExplorer",
    );

    // 3. 已有默认下载位置后再次点击附件：不再弹框，直接下载
    fireEvent.click(screen.getByTestId("mail-attachment-item-imap-0"));
    await waitFor(() => {
      expect(ipcMocks.downloadMailAttachment).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByTestId("mail-attachment-dir-modal")).not.toBeInTheDocument();
  });

  it("初次下载不勾选设为默认时仅本次下载，且支持在邮箱卡片设置页变更或清除默认下载位置", async () => {
    const attachment = {
      id: "imap-1",
      name: "发票.png",
      mime: "image/png",
      size: 1024,
    };
    ipcMocks.readMailDetail.mockResolvedValue(
      buildDetail(QQ_UNREAD, { attachments: [attachment] }),
    );
    ipcMocks.pickDirectory
      .mockResolvedValueOnce("E:\\TempSave")
      .mockResolvedValueOnce("F:\\PermanentAttachments");
    ipcMocks.downloadMailAttachment.mockResolvedValue({
      savedPath: "E:\\TempSave\\发票.png",
      fileName: "发票.png",
      size: 1024,
    });

    const { onUpdateCard } = renderMailCard(buildCard({ pluginConfig: {} }));
    fireEvent.click(await screen.findByTestId("mail-item-acc-qq-101"));
    fireEvent.click(await screen.findByTestId("mail-attachment-item-imap-1"));

    const modal = await screen.findByTestId("mail-attachment-dir-modal");
    fireEvent.click(within(modal).getByTestId("mail-attachment-prompt-pick"));
    await waitFor(() => {
      expect(
        (within(modal).getByTestId("mail-attachment-prompt-dir") as HTMLInputElement).value,
      ).toBe("E:\\TempSave");
    });
    // 不勾选设为默认，直接开始下载
    fireEvent.click(within(modal).getByTestId("mail-attachment-prompt-confirm"));
    await waitFor(() => {
      expect(ipcMocks.downloadMailAttachment).toHaveBeenCalledWith(
        expect.objectContaining({ targetDir: "E:\\TempSave" }),
      );
    });
    expect(onUpdateCard).not.toHaveBeenCalled();

    // 打开邮箱卡片设置 -> 卡片配置页签，验证默认为空并可变更/清除
    fireEvent.click(screen.getByTestId("mail-config"));
    const settingsDialog = await screen.findByTestId("mail-account-manage");
    fireEvent.click(within(settingsDialog).getByTestId("mail-settings-tab-card"));

    const dirInput = within(settingsDialog).getByTestId(
      "mail-attachment-download-dir",
    ) as HTMLInputElement;
    expect(dirInput.value).toBe("");

    // 点击「选择文件夹」变更默认下载位置
    fireEvent.click(within(settingsDialog).getByTestId("mail-pick-download-dir"));
    await waitFor(() => {
      expect(onUpdateCard).toHaveBeenCalled();
    });
    const afterPick = onUpdateCard.mock.calls.at(-1)?.[0] as CardInstance;
    expect(afterPick.pluginConfig?.attachmentDownloadDir).toBe("F:\\PermanentAttachments");
    expect(dirInput.value).toBe("F:\\PermanentAttachments");

    // 点击「清除」恢复默认为空
    fireEvent.click(within(settingsDialog).getByTestId("mail-clear-download-dir"));
    await waitFor(() => {
      expect(dirInput.value).toBe("");
    });
    const afterClear = onUpdateCard.mock.calls.at(-1)?.[0] as CardInstance;
    expect(afterClear.pluginConfig?.attachmentDownloadDir).toBe("");
  });

  it("附件并发下载独立维护禁用态、切信不串显下载反馈，且目录弹窗支持 Esc 关闭", async () => {
    const attA = { id: "imap-0", name: "报告A.pdf", mime: "application/pdf", size: 100 };
    const attB = { id: "imap-1", name: "报告B.pdf", mime: "application/pdf", size: 200 };
    const attOther = { id: "imap-0", name: "另一封.pdf", mime: "application/pdf", size: 50 };

    ipcMocks.readMailDetail.mockImplementation(async (_acc: string, uid: number) => {
      if (uid === QQ_UNREAD.uid) {
        return buildDetail(QQ_UNREAD, { attachments: [attA, attB] });
      }
      return buildDetail(QQ_READ, { attachments: [attOther] });
    });

    let resolveA!: (value: { savedPath: string; fileName: string; size: number }) => void;
    let resolveB!: (value: { savedPath: string; fileName: string; size: number }) => void;
    ipcMocks.downloadMailAttachment
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveA = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveB = resolve;
          }),
      );

    renderMailCard(
      buildCard({ pluginConfig: { attachmentDownloadDir: "D:\\MailDownloads" } }),
    );
    fireEvent.click(await screen.findByTestId(`mail-item-acc-qq-${QQ_UNREAD.uid}`));
    const btnA = (await screen.findByTestId("mail-attachment-item-imap-0")) as HTMLButtonElement;
    const btnB = (await screen.findByTestId("mail-attachment-item-imap-1")) as HTMLButtonElement;

    // 1. 并发点击 A 与 B：两者均禁用；A 先完成后，B 仍保持禁用
    fireEvent.click(btnA);
    fireEvent.click(btnB);
    expect(btnA.disabled).toBe(true);
    expect(btnB.disabled).toBe(true);

    resolveA({
      savedPath: "D:\\MailDownloads\\报告A.pdf",
      fileName: "报告A.pdf",
      size: 100,
    });
    await waitFor(() => {
      expect(btnA.disabled).toBe(false);
    });
    expect(btnB.disabled).toBe(true);

    // 2. 在 B 尚未完成时切换到另一封邮件 QQ_READ（同样有 imap-0）：
    //    B 后续 resolve 后不应串显到 QQ_READ 的详情页，且 QQ_READ 的 imap-0 不被误禁用
    fireEvent.click(screen.getByTestId(`mail-item-acc-qq-${QQ_READ.uid}`));
    const otherBtn = (await screen.findByTestId(
      "mail-attachment-item-imap-0",
    )) as HTMLButtonElement;
    expect(otherBtn).toHaveTextContent("另一封.pdf");
    expect(otherBtn.disabled).toBe(false);

    resolveB({
      savedPath: "D:\\MailDownloads\\报告B.pdf",
      fileName: "报告B.pdf",
      size: 200,
    });
    await waitFor(() => {
      expect(ipcMocks.downloadMailAttachment).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByTestId("mail-attachment-download-feedback")).not.toBeInTheDocument();

    // 3. 未设置默认目录时，目录选择弹窗按 Escape 应关闭
    cleanup();
    renderMailCard(buildCard({ pluginConfig: {} }));
    fireEvent.click(await screen.findByTestId(`mail-item-acc-qq-${QQ_READ.uid}`));
    fireEvent.click(await screen.findByTestId("mail-attachment-item-imap-0"));
    expect(await screen.findByTestId("mail-attachment-dir-modal")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("mail-attachment-dir-modal")).not.toBeInTheDocument();
    });
  });
});
