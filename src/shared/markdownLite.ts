// 极简 Markdown 解析：只支持插件说明里实际会用的语法
//
// 为什么不用完整 Markdown 库：说明来自第三方包，渲染面越小越安全。
// 这里只产出纯文本块，**不做行内 HTML/链接渲染**，前端也只按文本节点输出。

export type DetailBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "bullets"; items: string[] }
  | { type: "code"; text: string }
  | { type: "paragraph"; text: string };

export function parseMarkdownLite(source: string): DetailBlock[] {
  const blocks: DetailBlock[] = [];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: string[] = [];
  let bullets: string[] = [];
  let code: string[] | null = null;

  const flushParagraph = () => {
    if (paragraph.length > 0) {
      blocks.push({ type: "paragraph", text: paragraph.join(" ").trim() });
      paragraph = [];
    }
  };
  const flushBullets = () => {
    if (bullets.length > 0) {
      blocks.push({ type: "bullets", items: bullets });
      bullets = [];
    }
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");

    if (code !== null) {
      if (/^\s*```/.test(line)) {
        blocks.push({ type: "code", text: code.join("\n") });
        code = null;
      } else {
        code.push(raw);
      }
      continue;
    }

    if (/^\s*```/.test(line)) {
      flushParagraph();
      flushBullets();
      code = [];
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      flushBullets();
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      flushBullets();
      blocks.push({
        type: "heading",
        level: heading[1].length,
        text: heading[2].trim(),
      });
      continue;
    }

    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      flushParagraph();
      bullets.push(bullet[1].trim());
      continue;
    }

    // 其它行都当普通段落，连续行合并成一段
    flushBullets();
    paragraph.push(line.trim());
  }

  if (code !== null) blocks.push({ type: "code", text: code.join("\n") });
  flushParagraph();
  flushBullets();
  return blocks;
}
