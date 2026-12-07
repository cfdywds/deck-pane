// 发件与通讯录的纯函数测试：拼音检索、收件人解析、正文清洗、内嵌图片与主题令牌完整性
import { describe, expect, it } from "vitest";
import type { MailContact } from "../shared/ipc";
import {
  avatarIndexFor,
  buildPinyin,
  indexContacts,
  isEmailAddress,
  normalizeRecipientInput,
  searchContacts,
} from "../shared/mailContacts";
import {
  buildReplyDraft,
  buildReplySubject,
  extractEmailAddresses,
  extractInlineImages,
  htmlToPlainText,
  toEmailHtml,
} from "../shared/mailHtml";
import { BUILTIN_FALLBACK_THEMES } from "../shared/themeEngine";

/** 构造联系人 */
function contact(
  displayName: string,
  email: string,
  department = "",
  source: MailContact["source"] = "ldap",
): MailContact {
  return {
    id: `${email}`,
    accountId: "acc-1",
    email,
    displayName,
    department,
    title: "",
    phone: "",
    mobile: "",
    office: "",
    source,
  };
}

const DIRECTORY = indexContacts([
  contact("张三", "zhang.san@example.com", "研发部"),
  contact("李四", "li.si@example.com", "财务部"),
  contact("王五", "wang.wu@example.com", "研发部"),
  contact("Alice Chen", "alice@example.com", "市场部"),
]);

describe("中文姓名的拼音索引", () => {
  it("生成全拼与首字母", () => {
    expect(buildPinyin("张三")).toEqual({ full: "zhangsan", initials: "zs" });
    expect(buildPinyin("Alice")).toEqual({ full: "alice", initials: "a" });
    expect(buildPinyin("")).toEqual({ full: "", initials: "" });
  });

  it("头像配色稳定落在 1~6", () => {
    const first = avatarIndexFor("zhang.san@example.com");
    expect(first).toBeGreaterThanOrEqual(1);
    expect(first).toBeLessThanOrEqual(6);
    expect(avatarIndexFor("zhang.san@example.com")).toBe(first);
    expect(avatarIndexFor("Li.Si@example.com")).toBe(avatarIndexFor("li.si@example.com"));
  });
});

describe("通讯录检索排序", () => {
  it("中文姓名前缀优先命中", () => {
    expect(searchContacts(DIRECTORY, "张三")[0]?.email).toBe("zhang.san@example.com");
  });

  it("支持全拼、首字母与邮箱前缀", () => {
    expect(searchContacts(DIRECTORY, "zhangsan")[0]?.email).toBe("zhang.san@example.com");
    expect(searchContacts(DIRECTORY, "zs")[0]?.email).toBe("zhang.san@example.com");
    expect(searchContacts(DIRECTORY, "zhang.san@")[0]?.email).toBe("zhang.san@example.com");
  });

  it("支持部门检索与英文名", () => {
    expect(searchContacts(DIRECTORY, "财务部")[0]?.email).toBe("li.si@example.com");
    expect(searchContacts(DIRECTORY, "alice")[0]?.email).toBe("alice@example.com");
  });

  it("空查询与无命中返回空数组", () => {
    expect(searchContacts(DIRECTORY, "   ")).toEqual([]);
    expect(searchContacts(DIRECTORY, "不存在的人")).toEqual([]);
  });

  it("限制返回条数", () => {
    expect(searchContacts(DIRECTORY, "a", 2)).toHaveLength(2);
  });
});

describe("收件人输入解析", () => {
  it("按中英文逗号分号与空格拆分", () => {
    expect(normalizeRecipientInput("a@b.com, c@d.com；e@f.com")).toEqual([
      "a@b.com",
      "c@d.com",
      "e@f.com",
    ]);
    // 非邮箱片段被丢弃
    expect(normalizeRecipientInput("张三 a@b.com")).toEqual(["a@b.com"]);
  });

  it("校验邮箱地址", () => {
    expect(isEmailAddress("a@b.com")).toBe(true);
    expect(isEmailAddress("a@b")).toBe(false);
    expect(isEmailAddress("@b.com")).toBe(false);
    expect(isEmailAddress("a b@c.com")).toBe(false);
  });
});

describe("发件正文清洗与内联样式", () => {
  it("剔除脚本、事件属性与危险协议", () => {
    const html = toEmailHtml(
      '<p onclick="steal()">hi</p><script>alert(1)</script><a href="javascript:alert(1)">x</a>',
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("javascript:");
  });

  it("给段落与加粗注入邮件可用的内联样式", () => {
    const html = toEmailHtml("<p>正文</p><p><strong>重点</strong></p>");
    expect(html).toContain("margin:0 0 12px");
    expect(html).toContain("font-weight:600");
    expect(html).toContain("font-size:14px");
  });

  it("保留普通链接并补齐外链属性", () => {
    const html = toEmailHtml('<p><a href="https://example.com">链接</a></p>');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("HTML 转纯文本保留段落边界", () => {
    const text = htmlToPlainText("<p>第一段</p><p>第二段</p>");
    expect(text).toContain("第一段");
    expect(text).toContain("第二段");
    expect(text.split("\n").filter(Boolean).length).toBeGreaterThanOrEqual(2);
  });
});

describe("主题令牌完整性", () => {
  it("三套内置主题都提供头像与语义色令牌", () => {
    for (const theme of BUILTIN_FALLBACK_THEMES) {
      for (let index = 1; index <= 6; index += 1) {
        expect(theme.tokens[`--td-avatar-${index}`], `${theme.id} 缺少头像色 ${index}`).toBeTruthy();
      }
      expect(theme.tokens["--td-danger"], `${theme.id} 缺少 danger`).toBeTruthy();
      expect(theme.tokens["--td-success"], `${theme.id} 缺少 success`).toBeTruthy();
    }
  });
});

describe("正文内嵌图片抽取", () => {
  it("把 data URL 配图换成 cid 引用并抽出载荷", () => {
    const html =
      '<div><p>看一下这张图</p><img src="data:image/png;base64,iVBORw0KGgo=" alt="示例"></div>';
    const result = extractInlineImages(html);

    expect(result.images).toHaveLength(1);
    expect(result.images[0].mime).toBe("image/png");
    expect(result.images[0].dataBase64).toBe("iVBORw0KGgo=");
    expect(result.images[0].contentId).toMatch(/^img1\..+@deck-pane$/);
    expect(result.html).toContain(`cid:${result.images[0].contentId}`);
    expect(result.html).not.toContain("data:image/png");
  });

  it("没有内嵌图片时原样返回", () => {
    const html = '<p><img src="https://example.com/a.png"></p>';
    const result = extractInlineImages(html);
    expect(result.images).toEqual([]);
    expect(result.html).toContain("https://example.com/a.png");
  });

  it("多张图片各自得到唯一 Content-ID", () => {
    const html =
      '<p><img src="data:image/jpeg;base64,AAA"></p><p><img src="data:image/png;base64,BBB"></p>';
    const result = extractInlineImages(html);
    expect(result.images).toHaveLength(2);
    expect(result.images[0].contentId).not.toBe(result.images[1].contentId);
    expect(result.html).not.toContain("data:image");
  });
});

describe("大目录检索性能", () => {
  it("1000 个联系人下单次检索低于 10ms（留 5 倍余量防抖）", () => {
    const bulk = indexContacts(
      Array.from({ length: 1000 }, (_, index) =>
        contact(`员工${index}`, `user${index}@example.com`, `部门${index % 20}`),
      ),
    );
    const started = performance.now();
    for (let round = 0; round < 10; round += 1) {
      const hits = searchContacts(bulk, "yuangong9", 8);
      expect(hits.length).toBeGreaterThan(0);
    }
    const elapsed = (performance.now() - started) / 10;
    expect(elapsed).toBeLessThan(50);
  });
});

describe("邮件 UI 源码守卫", () => {
  // 与 styleGuard 一致：用 Vite 的 ?raw 收集源码，避免在浏览器环境里碰 fs
  const SOURCES = import.meta.glob("../components/**/*.tsx", {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;

  it("卡片与写信相关组件不含硬编码红色类与字符图标", () => {
    const targets = Object.entries(SOURCES).filter(
      ([file]) => file.includes("/MailCard.tsx") || file.includes("/mail/"),
    );
    expect(targets.length).toBeGreaterThan(5);
    for (const [file, source] of targets) {
      expect(source, `${file} 不应再用 bg-rose-*`).not.toMatch(/bg-rose-/);
      expect(source, `${file} 不应再出现字符图标 ⟳⚙▸`).not.toMatch(/[⟳⚙▸↗]/);
      expect(source, `${file} 不应出现 backdrop-blur`).not.toMatch(/backdrop-blur/);
    }
  });
});

describe("邮件回复草稿构造", () => {
  it("提取去重邮箱地址并避免重复 Re: 前缀", () => {
    expect(
      extractEmailAddresses(
        "财务中心 <cwb@example.com>, 张三 <zhangsan@example.com>, CWB@example.com",
      ),
    ).toEqual(["cwb@example.com", "zhangsan@example.com"]);
    expect(buildReplySubject("财务决算通知")).toBe("Re: 财务决算通知");
    expect(buildReplySubject("Re: 财务决算通知")).toBe("Re: 财务决算通知");
    expect(buildReplySubject("回复：财务决算通知")).toBe("回复：财务决算通知");
  });

  it("回复与全部回复正确分配收件人、抄送并排除自身邮箱", () => {
    const base = {
      accountId: "acc-ent",
      selfEmail: "me@example.com",
      sender: "财务中心 <cwb@example.com>",
      recipients:
        "Me <me@example.com>, A01 <a01@example.com>, 财务中心 <cwb@example.com>",
      subject: "关于决算的通知",
      dateDisplay: "12-07 10:00",
      bodyText: "第一行正文",
    };

    const single = buildReplyDraft({ ...base, replyAll: false });
    expect(single.id).toBe("");
    expect(single.toAddrs).toEqual(["cwb@example.com"]);
    expect(single.ccAddrs).toEqual([]);
    expect(single.subject).toBe("Re: 关于决算的通知");
    expect(single.bodyHtml).toContain("原始邮件");
    expect(single.bodyHtml).toContain("第一行正文");

    const all = buildReplyDraft({ ...base, replyAll: true });
    expect(all.toAddrs).toEqual(["cwb@example.com"]);
    expect(all.ccAddrs).toEqual(["a01@example.com"]);
  });
});
