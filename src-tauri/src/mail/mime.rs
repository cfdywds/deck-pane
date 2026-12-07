// MIME 组装：把编辑器产出的富文本正文与附件封装成可直接交给 SMTP 的原始邮件。
//
// 约束来自真实邮件客户端行为：
// - 中文主题走 RFC 2047、中文附件名走 RFC 2231，否则 Foxmail / OWA 会乱码；
// - 正文同时给 text/plain 与 text/html，客户端自行选择，手机端不至于看到一坨标签；
// - 只输出内联样式，不依赖 <style>（Outlook 桌面版支持不可靠）；
// - Bcc 只进信封，绝不写进报文头。

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use rand::RngCore;

/// 单封附件总大小上限（10 MB）：附件需整体进内存组 MIME
pub const MAX_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;

/// 单个附件
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attachment {
    /// 原始文件名（可含中文）
    pub name: String,
    /// MIME 类型，未知时用 application/octet-stream
    pub mime: String,
    /// 文件内容
    pub data: Vec<u8>,
}

/// 正文内嵌图片（`cid:` 引用），走 multipart/related，不进附件列表
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InlineImage {
    /// Content-ID（不含尖括号，前端生成，形如 `img1.xxxx@deck-pane`）
    pub content_id: String,
    /// MIME 类型（image/png 等）
    pub mime: String,
    /// 图片内容
    pub data: Vec<u8>,
}

/// 待发送邮件
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OutgoingMessage {
    /// 发件地址（必须等于认证账号）
    pub from: String,
    /// 发件人显示名
    pub from_name: String,
    /// 收件人
    pub to: Vec<String>,
    /// 抄送
    pub cc: Vec<String>,
    /// 密送（只进信封）
    pub bcc: Vec<String>,
    /// 主题
    pub subject: String,
    /// 富文本正文（可为空，回退纯文本）
    pub body_html: String,
    /// 纯文本正文（可为空，回退从 HTML 提取）
    pub body_text: String,
    /// 附件
    pub attachments: Vec<Attachment>,
    /// 正文内嵌图片（`<img src="cid:...">`）
    pub inline_images: Vec<InlineImage>,
    /// 复用同一个 Message-ID 以保证重试幂等（为空时自动生成）
    pub message_id: Option<String>,
}

impl OutgoingMessage {
    /// 信封上的全部收件人（含密送）
    pub fn envelope_recipients(&self) -> Vec<String> {
        let mut all = Vec::new();
        for addr in self.to.iter().chain(self.cc.iter()).chain(self.bcc.iter()) {
            let trimmed = addr.trim();
            if !trimmed.is_empty() && !all.iter().any(|item: &String| item == trimmed) {
                all.push(trimmed.to_string());
            }
        }
        all
    }
}

/// 组装完整的 MIME 报文（不含 SMTP 的点转义，由传输层负责）
pub fn build(message: &OutgoingMessage) -> Result<Vec<u8>, String> {
    validate_message(message)?;

    let total_attachment: usize = message
        .attachments
        .iter()
        .map(|item| item.data.len())
        .chain(message.inline_images.iter().map(|item| item.data.len()))
        .sum();
    if total_attachment > MAX_ATTACHMENT_BYTES {
        return Err(format!(
            "附件总大小 {} 超过 {} 上限",
            human_size(total_attachment),
            human_size(MAX_ATTACHMENT_BYTES)
        ));
    }

    let html = if message.body_html.trim().is_empty() {
        text_to_html(&message.body_text)
    } else {
        sanitize_outgoing_html(&message.body_html)?
    };
    let text = if message.body_text.trim().is_empty() {
        html_to_text(&html)
    } else {
        message.body_text.clone()
    };

    let domain = message
        .from
        .split_once('@')
        .map(|(_, domain)| domain.to_string())
        .unwrap_or_else(|| "deck-pane.local".to_string());

    let mut headers = String::new();
    headers.push_str(&format!(
        "From: {}\r\n",
        format_mailbox(&message.from_name, &message.from)
    ));
    // Bcc 不写进报文头（只在 RCPT TO 中出现）
    if !message.to.is_empty() {
        headers.push_str(&format!("To: {}\r\n", message.to.join(", ")));
    }
    if !message.cc.is_empty() {
        headers.push_str(&format!("Cc: {}\r\n", message.cc.join(", ")));
    }
    headers.push_str(&format!(
        "Subject: {}\r\n",
        encode_header_text(&message.subject)
    ));
    headers.push_str(&format!("Date: {}\r\n", rfc5322_now()));
    let message_id = message
        .message_id
        .clone()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| generate_message_id(&domain));
    // 前端传裸 id 时补尖括号，保证头格式合法且重试内容稳定
    let message_id = if message_id.trim().starts_with('<') {
        message_id.trim().to_string()
    } else {
        format!("<{}>", message_id.trim())
    };
    headers.push_str(&format!("Message-ID: {message_id}\r\n"));
    headers.push_str("MIME-Version: 1.0\r\n");

    if message.attachments.is_empty() {
        let (content_type, body) = body_with_inline(&text, &html, &message.inline_images);
        let mut output = headers.into_bytes();
        output.extend_from_slice(content_type.as_bytes());
        output.extend_from_slice(body.as_slice());
        return Ok(output);
    }

    let boundary = random_boundary("mix");
    headers.push_str(&format!(
        "Content-Type: multipart/mixed; boundary=\"{boundary}\"\r\n\r\n"
    ));
    let mut output = headers.into_bytes();
    output.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    let (content_type, body) = body_with_inline(&text, &html, &message.inline_images);
    output.extend_from_slice(content_type.as_bytes());
    output.extend_from_slice(body.as_slice());

    for attachment in &message.attachments {
        output.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        output.extend_from_slice(attachment_headers(attachment).as_bytes());
        output.extend_from_slice(b"\r\n");
        output.extend_from_slice(&wrap_base64(&attachment.data));
        output.extend_from_slice(b"\r\n");
    }
    output.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    Ok(output)
}

/// 正文段：返回（Content-Type 头行，段内容）
///
/// 存在内嵌图片时外层再包一层 multipart/related，正文作为第一个 part，
/// 图片以 Content-ID 引用，客户端才会按 `cid:` 渲染而不是当附件。
fn body_with_inline(text: &str, html: &str, images: &[InlineImage]) -> (String, Vec<u8>) {
    if images.is_empty() {
        return body_entity(text, html);
    }
    let outer = random_boundary("rel");
    let (content_type, entity) = body_entity(text, html);
    let mut body = Vec::new();
    body.extend_from_slice(format!("--{outer}\r\n").as_bytes());
    body.extend_from_slice(content_type.as_bytes());
    body.extend_from_slice(&entity);
    for image in images {
        body.extend_from_slice(format!("--{outer}\r\n").as_bytes());
        body.extend_from_slice(inline_image_headers(image).as_bytes());
        body.extend_from_slice(&wrap_base64(&image.data));
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{outer}--\r\n").as_bytes());
    (
        format!("Content-Type: multipart/related; boundary=\"{outer}\"\r\n\r\n"),
        body,
    )
}

/// 内嵌图片头：只给 Content-ID 与 inline 语义，不写文件名
fn inline_image_headers(image: &InlineImage) -> String {
    let mime = if image.mime.trim().is_empty() {
        "application/octet-stream"
    } else {
        image.mime.trim()
    };
    let cid = sanitize_content_id(&image.content_id);
    format!(
        "Content-Type: {mime}\r\n\
         Content-Transfer-Encoding: base64\r\n\
         Content-ID: <{cid}>\r\n\
         Content-Disposition: inline\r\n"
    )
}

/// Content-ID 净化：去掉尖括号与空白，阻断头注入
fn sanitize_content_id(raw: &str) -> String {
    raw.trim()
        .trim_start_matches('<')
        .trim_end_matches('>')
        .chars()
        .filter(|ch| !ch.is_whitespace() && *ch != '\r' && *ch != '\n' && *ch != '<' && *ch != '>')
        .collect()
}

/// 正文段：返回（Content-Type 头行，段内容）
///
/// 同时存在纯文本与 HTML 时使用 multipart/alternative，顺序必须是 plain 在前，
/// 客户端按「越靠后越优先」选择。
fn body_entity(text: &str, html: &str) -> (String, Vec<u8>) {
    let has_text = !text.trim().is_empty();
    let has_html = !html.trim().is_empty();
    if has_text && has_html {
        let boundary = random_boundary("alt");
        let mut body = Vec::new();
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            b"Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n",
        );
        body.extend_from_slice(&wrap_base64(text.as_bytes()));
        body.extend_from_slice(format!("\r\n--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            b"Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n",
        );
        body.extend_from_slice(&wrap_base64(html.as_bytes()));
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        return (
            format!("Content-Type: multipart/alternative; boundary=\"{boundary}\"\r\n\r\n"),
            body,
        );
    }
    if has_html {
        let mut body = Vec::new();
        body.extend_from_slice(
            b"Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n",
        );
        body.extend_from_slice(&wrap_base64(html.as_bytes()));
        body.extend_from_slice(b"\r\n");
        return ("".to_string(), body);
    }
    let mut body = Vec::new();
    body.extend_from_slice(
        b"Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n",
    );
    body.extend_from_slice(&wrap_base64(text.as_bytes()));
    body.extend_from_slice(b"\r\n");
    ("".to_string(), body)
}

/// 附件头：文件名同时给 ASCII 兜底与 RFC 2231 编码形式
fn attachment_headers(attachment: &Attachment) -> String {
    let fallback = ascii_fallback_name(&attachment.name);
    let encoded = percent_encode_utf8(&attachment.name);
    let mime = if attachment.mime.trim().is_empty() {
        "application/octet-stream"
    } else {
        attachment.mime.trim()
    };
    format!(
        "Content-Type: {mime}\r\n\
         Content-Transfer-Encoding: base64\r\n\
         Content-Disposition: attachment; filename*=UTF-8''{encoded}; filename=\"{fallback}\"\r\n"
    )
}

/// 校验发件人与收件人：阻断头注入与明显非法地址
fn validate_message(message: &OutgoingMessage) -> Result<(), String> {
    if message.from.trim().is_empty() {
        return Err("发件地址不能为空".to_string());
    }
    if !is_plain_address(&message.from) {
        return Err("发件地址包含非法字符".to_string());
    }
    for address in message
        .to
        .iter()
        .chain(message.cc.iter())
        .chain(message.bcc.iter())
    {
        if !is_plain_address(address) {
            return Err(format!("收件人地址非法：{address}"));
        }
    }
    if message.envelope_recipients().is_empty() {
        return Err("至少需要一个收件人".to_string());
    }
    for value in [&message.from, &message.from_name, &message.subject] {
        if value.contains('\r') || value.contains('\n') {
            return Err("头字段不得包含换行".to_string());
        }
    }
    for image in &message.inline_images {
        if sanitize_content_id(&image.content_id).is_empty() {
            return Err("内嵌图片缺少 Content-ID".to_string());
        }
    }
    Ok(())
}

/// 是否为可投递的纯地址（禁止包含尖括号、逗号、控制字符）
fn is_plain_address(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 320 {
        return false;
    }
    if trimmed.contains('\r') || trimmed.contains('\n') {
        return false;
    }
    if trimmed.contains(['<', '>', ',', ';', '"']) {
        return false;
    }
    match trimmed.split_once('@') {
        Some((local, domain)) => {
            !local.is_empty()
                && !domain.is_empty()
                && domain.contains('.')
                && !domain.contains(' ')
                && !local.contains(' ')
        }
        None => false,
    }
}

/// 编码头字段：纯 ASCII 原样返回，否则按 RFC 2047 base64 分片
fn encode_header_text(value: &str) -> String {
    let cleaned = value.replace(['\r', '\n'], " ");
    if cleaned.is_ascii() {
        return cleaned;
    }
    let mut words: Vec<String> = Vec::new();
    let mut chunk = String::new();
    for ch in cleaned.chars() {
        // 45 字节以内，base64 后不超过 60 字符，留出 =?UTF-8?B??= 的空间
        if chunk.len() + ch.len_utf8() > 45 {
            words.push(encode_word(&chunk));
            chunk.clear();
        }
        chunk.push(ch);
    }
    if !chunk.is_empty() {
        words.push(encode_word(&chunk));
    }
    words.join("\r\n ")
}

/// 单个 RFC 2047 编码字
fn encode_word(value: &str) -> String {
    format!("=?UTF-8?B?{}?=", BASE64_STANDARD.encode(value.as_bytes()))
}

/// 组装发件人显示名
fn format_mailbox(name: &str, address: &str) -> String {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        address.to_string()
    } else {
        format!("{} <{}>", encode_header_text(trimmed), address.trim())
    }
}

/// RFC 5322 日期（本地时区，带 +0800 之类偏移）
pub fn rfc5322_now() -> String {
    chrono::Local::now()
        .format("%a, %d %b %Y %H:%M:%S %z")
        .to_string()
}

/// 生成 `Message-ID`：重试时由调用方复用同一个值保证幂等
pub fn generate_message_id(domain: &str) -> String {
    let mut random = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut random);
    let hex: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    let stamp = chrono::Local::now().timestamp_millis();
    format!("<{hex}.{stamp}@{domain}>")
}

/// base64 编码并按 76 字符折行（RFC 2045）
fn wrap_base64(data: &[u8]) -> Vec<u8> {
    let encoded = BASE64_STANDARD.encode(data);
    let mut output = Vec::with_capacity(encoded.len() + encoded.len() / 76 + 2);
    for (index, chunk) in encoded.as_bytes().chunks(76).enumerate() {
        if index > 0 {
            output.extend_from_slice(b"\r\n");
        }
        output.extend_from_slice(chunk);
    }
    output
}

/// 生成 MIME 边界
fn random_boundary(prefix: &str) -> String {
    let mut random = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut random);
    let hex: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("=_{prefix}_{hex}")
}

/// 附件名的 ASCII 兜底（非 ASCII 与引号一律替换为下划线）
fn ascii_fallback_name(name: &str) -> String {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return "attachment".to_string();
    }
    let fallback: String = trimmed
        .chars()
        .map(|ch| {
            if ch.is_ascii_graphic() && ch != '"' && ch != '\\' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    if fallback.trim_matches('_').is_empty() {
        "attachment".to_string()
    } else {
        fallback
    }
}

/// RFC 5987 百分号编码（用于 `filename*`）
fn percent_encode_utf8(value: &str) -> String {
    let mut output = String::new();
    for byte in value.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '.' | '_' | '~') {
            output.push(ch);
        } else {
            output.push_str(&format!("%{byte:02X}"));
        }
    }
    output
}

/// 人类可读大小
fn human_size(bytes: usize) -> String {
    if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else if bytes >= 1024 {
        format!("{:.0} KB", bytes as f64 / 1024.0)
    } else {
        format!("{bytes} B")
    }
}

/// 发送前清洗：只接受我们认识的正文标签集，发现脚本类内容直接拒绝（fail-closed）
pub fn sanitize_outgoing_html(html: &str) -> Result<String, String> {
    let lower = html.to_ascii_lowercase();
    for token in [
        "<script", "<iframe", "<object", "<embed", "<form", "<meta", "<link", "<style",
    ] {
        if lower.contains(token) {
            return Err(format!("正文包含不支持的标签：{token}"));
        }
    }
    if has_event_handler(&lower) {
        return Err("正文包含内联事件属性（on*=），已拒绝发送".to_string());
    }
    if lower.contains("javascript:")
        || lower.contains("vbscript:")
        || lower.contains("data:text/html")
    {
        return Err("正文包含危险链接协议，已拒绝发送".to_string());
    }
    Ok(html.to_string())
}

/// 是否包含 `onclick=` 之类的事件属性
fn has_event_handler(lower: &str) -> bool {
    let mut rest = lower;
    while let Some(index) = rest.find(" on") {
        let candidate = &rest[index + 3..];
        let name_len = candidate
            .find(|ch: char| !ch.is_ascii_alphabetic())
            .unwrap_or(candidate.len());
        if name_len > 0 && candidate[name_len..].starts_with('=') {
            return true;
        }
        rest = &candidate[name_len..];
    }
    false
}

/// 纯文本转 HTML（正文只有纯文本时使用）
pub fn text_to_html(text: &str) -> String {
    if text.trim().is_empty() {
        return String::new();
    }
    let mut html =
        String::from("<div style=\"font-family:inherit;font-size:14px;line-height:1.7\">");
    for line in text.split('\n') {
        if line.trim().is_empty() {
            html.push_str("<p style=\"margin:0 0 8px\">&nbsp;</p>");
        } else {
            html.push_str(&format!(
                "<p style=\"margin:0 0 8px\">{}</p>",
                escape_html(line.trim_end())
            ));
        }
    }
    html.push_str("</div>");
    html
}

/// HTML 转纯文本（正文只有 HTML 时的备选）
pub fn html_to_text(html: &str) -> String {
    let mut output = String::new();
    let mut tag = String::new();
    let mut in_tag = false;
    for ch in html.chars() {
        if in_tag {
            if ch == '>' {
                let inner = tag.trim();
                let closing = inner.starts_with('/');
                let name = inner
                    .trim_start_matches('/')
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let breaks = matches!(name.as_str(), "br" | "hr")
                    || (closing
                        && matches!(
                            name.as_str(),
                            "p" | "div" | "li" | "tr" | "h1" | "h2" | "h3" | "blockquote"
                        ));
                if breaks {
                    output.push('\n');
                }
                tag.clear();
                in_tag = false;
            } else {
                tag.push(ch);
            }
        } else if ch == '<' {
            in_tag = true;
        } else {
            output.push(ch);
        }
    }
    let decoded = decode_entities(&output);
    collapse_blank_lines(&decoded)
}

/// 解码常见 HTML 实体
fn decode_entities(text: &str) -> String {
    text.replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

/// 合并连续空行，去掉首尾空白
fn collapse_blank_lines(text: &str) -> String {
    let mut output = String::new();
    let mut blank = 0usize;
    for line in text.split('\n') {
        let trimmed = line.trim_end();
        if trimmed.trim().is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        output.push_str(trimmed);
        output.push('\n');
    }
    output.trim().to_string()
}

/// HTML 转义
fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;
    use mail_parser::MessageParser;

    fn sample_message() -> OutgoingMessage {
        OutgoingMessage {
            from: "alice@example.com".to_string(),
            from_name: "张三".to_string(),
            to: vec!["bob@example.com".to_string()],
            cc: vec![],
            bcc: vec!["secret@example.com".to_string()],
            subject: "季度预算复核：三处需要确认".to_string(),
            body_html: "<p style=\"margin:0\">你好，<strong>预算</strong>见附件。</p>".to_string(),
            body_text: "你好，预算见附件。".to_string(),
            attachments: vec![],
            inline_images: vec![],
            message_id: None,
        }
    }

    fn parse(raw: &[u8]) -> mail_parser::Message<'_> {
        MessageParser::default()
            .parse(raw)
            .expect("生成的报文必须可解析")
    }

    #[test]
    fn chinese_subject_roundtrips_through_rfc2047() {
        let message = sample_message();
        let raw = build(&message).unwrap();
        let parsed = parse(&raw);
        assert_eq!(parsed.subject().unwrap(), "季度预算复核：三处需要确认");
        assert_eq!(
            parsed.from().unwrap().first().unwrap().address(),
            Some("alice@example.com")
        );
    }

    #[test]
    fn bcc_never_appears_in_headers() {
        let raw = build(&sample_message()).unwrap();
        let text = String::from_utf8_lossy(&raw);
        assert!(!text.to_ascii_lowercase().contains("bcc:"));
        assert!(!text.contains("secret@example.com"));
        assert_eq!(
            sample_message().envelope_recipients(),
            vec![
                "bob@example.com".to_string(),
                "secret@example.com".to_string()
            ]
        );
    }

    #[test]
    fn body_is_multipart_alternative_with_plain_first() {
        let raw = build(&sample_message()).unwrap();
        let text = String::from_utf8_lossy(&raw);
        assert!(text.contains("multipart/alternative"));
        let plain = text.find("text/plain").expect("必须包含纯文本段");
        let html = text.find("text/html").expect("必须包含 HTML 段");
        assert!(plain < html, "纯文本段必须排在 HTML 段之前");
    }

    #[test]
    fn chinese_attachment_name_uses_rfc2231() {
        let mut message = sample_message();
        message.attachments = vec![Attachment {
            name: "报价单 2026Q4.pdf".to_string(),
            mime: "application/pdf".to_string(),
            data: b"%PDF-1.4 fake".to_vec(),
        }];
        let raw = build(&message).unwrap();
        let text = String::from_utf8_lossy(&raw);
        assert!(text.contains("multipart/mixed"));
        assert!(text.contains("filename*=UTF-8''"));

        let parsed = parse(&raw);
        let attachment = parsed.attachments().next().expect("必须解析出附件");
        assert_eq!(attachment.attachment_name(), Some("报价单 2026Q4.pdf"));
    }

    #[test]
    fn attachment_over_limit_is_rejected() {
        let mut message = sample_message();
        message.attachments = vec![Attachment {
            name: "big.bin".to_string(),
            mime: "application/octet-stream".to_string(),
            data: vec![0u8; MAX_ATTACHMENT_BYTES + 1],
        }];
        let failure = build(&message).unwrap_err();
        assert!(failure.contains("超过"));
    }

    #[test]
    fn message_id_is_generated_with_domain() {
        let id = generate_message_id("example.com");
        let mut message = sample_message();
        message.body_text = format!("引用 {id}");
        let raw = build(&message).unwrap();
        let parsed = parse(&raw);
        assert!(parsed.message_id().is_some());
        assert!(parsed.message_id().unwrap().contains('@'));
    }

    #[test]
    fn dangerous_html_is_rejected_before_send() {
        let mut message = sample_message();
        message.body_html = "<p onclick=\"steal()\">hi</p>".to_string();
        assert!(build(&message).is_err());

        message.body_html = "<script>alert(1)</script>".to_string();
        assert!(build(&message).is_err());

        message.body_html = "<a href=\"javascript:alert(1)\">x</a>".to_string();
        assert!(build(&message).is_err());
    }

    #[test]
    fn text_only_message_gets_html_fallback() {
        let mut message = sample_message();
        message.body_html.clear();
        let raw = build(&message).unwrap();
        let text = String::from_utf8_lossy(&raw);
        assert!(text.contains("text/html"));
        assert!(text.contains("text/plain"));
    }

    #[test]
    fn invalid_addresses_are_rejected() {
        let mut message = sample_message();
        message.to = vec!["not-an-address".to_string()];
        assert!(build(&message).is_err());

        message.to = vec!["ok@example.com\r\nBcc: evil@example.com".to_string()];
        assert!(build(&message).is_err());
    }

    #[test]
    fn html_to_text_keeps_readable_content() {
        let text = html_to_text("<p>第一段</p><p>第二段<br>换行</p>");
        assert!(text.contains("第一段"));
        assert!(text.contains("第二段"));
        assert!(text.contains("换行"));
    }

    #[test]
    fn ascii_names_stay_readable() {
        assert_eq!(ascii_fallback_name("report.pdf"), "report.pdf");
        assert_eq!(ascii_fallback_name("报价单.pdf"), "___.pdf");
        assert_eq!(
            percent_encode_utf8("报价单 2026.pdf"),
            "%E6%8A%A5%E4%BB%B7%E5%8D%95%202026.pdf"
        );
    }

    #[test]
    fn inline_images_use_multipart_related_with_content_id() {
        let message = OutgoingMessage {
            from: "me@example.com".to_string(),
            to: vec!["you@example.com".to_string()],
            subject: "带图正文".to_string(),
            body_html: "<p><img src=\"cid:img1@deck-pane\"></p>".to_string(),
            inline_images: vec![InlineImage {
                content_id: "img1@deck-pane".to_string(),
                mime: "image/png".to_string(),
                data: vec![0x89, 0x50, 0x4e, 0x47],
            }],
            ..Default::default()
        };
        let raw = build(&message).unwrap();
        let text = String::from_utf8_lossy(&raw);

        assert!(text.contains("multipart/related"));
        assert!(text.contains("Content-ID: <img1@deck-pane>"));
        assert!(text.contains("Content-Disposition: inline"));
        assert!(!text.contains("multipart/mixed"));

        // 被 mail-parser 读回后，图片以 cid 引用、正文仍可解析
        let parsed = mail_parser::MessageParser::default()
            .parse(raw.as_slice())
            .expect("应能解析自身产物");
        let html = parsed.body_html(0).unwrap_or_default();
        assert!(html.contains("cid:img1@deck-pane"));
    }

    #[test]
    fn inline_images_coexist_with_attachments() {
        let message = OutgoingMessage {
            from: "me@example.com".to_string(),
            to: vec!["you@example.com".to_string()],
            body_html: "<p><img src=\"cid:a@b\"></p>".to_string(),
            attachments: vec![Attachment {
                name: "报价单.pdf".to_string(),
                mime: "application/pdf".to_string(),
                data: vec![1, 2, 3],
            }],
            inline_images: vec![InlineImage {
                content_id: "a@b".to_string(),
                mime: "image/jpeg".to_string(),
                data: vec![9, 9],
            }],
            ..Default::default()
        };
        let text = String::from_utf8_lossy(&build(&message).unwrap()).to_string();
        assert!(text.contains("multipart/mixed"));
        assert!(text.contains("multipart/related"));
        assert!(text.contains("Content-ID: <a@b>"));
        // 附件名仍走 RFC 2231
        assert!(text.contains("filename*=UTF-8''"));
    }

    #[test]
    fn rejects_inline_image_without_content_id() {
        let message = OutgoingMessage {
            from: "me@example.com".to_string(),
            to: vec!["you@example.com".to_string()],
            inline_images: vec![InlineImage {
                content_id: "   ".to_string(),
                mime: "image/png".to_string(),
                data: vec![1],
            }],
            ..Default::default()
        };
        assert!(build(&message).is_err());
    }

    #[test]
    fn keeps_provided_message_id_for_retry() {
        let message = OutgoingMessage {
            from: "me@example.com".to_string(),
            to: vec!["you@example.com".to_string()],
            message_id: Some("fixed-id@example.com".to_string()),
            ..Default::default()
        };
        let first = String::from_utf8_lossy(&build(&message).unwrap()).to_string();
        let second = String::from_utf8_lossy(&build(&message).unwrap()).to_string();
        assert!(first.contains("Message-ID: <fixed-id@example.com>"));
        assert_eq!(
            first.lines().find(|line| line.starts_with("Message-ID:")),
            second.lines().find(|line| line.starts_with("Message-ID:"))
        );
    }
}
