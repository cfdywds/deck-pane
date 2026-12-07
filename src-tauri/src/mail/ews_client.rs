// 通用 Exchange (EWS SOAP over HTTPS) 客户端：
// 参考 Foxmail「Exchange」模式，通过单一 HTTPS + NTLM/Basic 通道完成：
// 1. 连通性诊断（GetFolder inbox）
// 2. 收信与正文读取（FindItem / GetItem / GetAttachment 内嵌 cid 图片）
// 3. 已读状态回写（UpdateItem IsRead）
// 4. 发件并自动保存至「已发送」（CreateItem SendAndSaveCopy）
// 5. 通讯录：个人联系人同步（FindItem contacts）与企业 GAL 解析（ResolveNames）
//
// 传输层复用 native-tls（Windows SChannel，自动信任域内企业 CA 与 TLS 1.0~1.3）与纯 Rust NTLMv2，
// 在同一条 Keep-Alive TLS 流上完成 NTLM Type1 -> 401 Type2 -> Type3 握手，不引入外部 XML/HTTP 依赖。

use crate::mail::imap_client::{
    build_tls_connector_with_options, normalize_whitespace, replace_cid_urls, strip_html_tags,
    truncate_chars, FetchedBody, FetchedMessage, INLINE_IMAGE_MAX_BYTES, INLINE_IMAGE_TOTAL_BYTES,
    SNIPPET_MAX_CHARS,
};
use crate::mail::mime::{html_to_text, sanitize_outgoing_html, text_to_html, OutgoingMessage};
use crate::mail::ntlm::{
    authenticate_message_with_binding, challenge_domains, negotiate_message_with_version,
    NtlmChannelBinding, NtlmIdentity,
};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use chrono::{DateTime, Local};
use native_tls::TlsStream;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 默认 HTTPS 端口
pub const DEFAULT_EWS_PORT: u16 = 443;
/// 默认 EWS SOAP 路径
const DEFAULT_EWS_PATH: &str = "/EWS/Exchange.asmx";
/// 建立 TCP 连接超时（秒）
const CONNECT_TIMEOUT_SECS: u64 = 20;
/// 读写超时（秒）
const IO_TIMEOUT_SECS: u64 = 60;
/// Exchange SOAP 兼容性版本头（覆盖 Exchange 2010 SP2/SP3 至 2019 / Exchange Online）
const REQUEST_SERVER_VERSION: &str = "Exchange2010_SP2";
/// 个人联系人分页大小与最大拉取条数
const CONTACTS_PAGE_SIZE: usize = 500;
const CONTACTS_MAX_ITEMS: usize = 5_000;

/// EWS 连接目标（全部为公开配置，不含凭据）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EwsTarget {
    pub host: String,
    pub port: u16,
    pub path: String,
    /// 内网别名服务器或 IP 证书 CN 不匹配时由用户显式开启（仍严格校验根证书链与有效期）
    pub accept_invalid_hostnames: bool,
}

/// EWS 认证凭据（Debug 脱敏）
#[derive(Clone)]
pub struct EwsAuth {
    /// 登录名：支持 `域\账号`、`user@domain` 或裸账号
    pub login: String,
    /// 密码
    pub password: String,
    /// 认证方式：`ntlm`（默认）或 `basic`
    pub auth_type: String,
}

impl std::fmt::Debug for EwsAuth {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("EwsAuth")
            .field("login", &self.login)
            .field("auth_type", &self.auth_type)
            .field("password", &"<REDACTED>")
            .finish()
    }
}

/// EWS 同步记录（复用邮件头结构并携带远端 `ItemId`）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EwsMessageRecord {
    pub header: FetchedMessage,
    pub remote_id: String,
}

/// EWS 解析到的联系人（个人联系人或 GAL 全局地址簿）
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EwsContact {
    pub email: String,
    pub display_name: String,
    pub department: String,
    pub title: String,
    pub phone: String,
    pub mobile: String,
    pub office: String,
}

/// 按 TLS 模式构造 EWS 连接目标（`ssl_no_host` 表示忽略证书域名不匹配，仍校验 CA 链）
pub fn parse_ews_target_with_tls(
    raw_host: &str,
    raw_port: u16,
    tls_mode: &str,
) -> Result<EwsTarget, String> {
    let mut target = parse_ews_target(raw_host, raw_port)?;
    target.accept_invalid_hostnames = tls_mode.trim().eq_ignore_ascii_case("ssl_no_host");
    Ok(target)
}

/// 解析用户输入的 Exchange 服务器地址（支持主机名、`host:port` 或 `https://host/EWS/Exchange.asmx`）
pub fn parse_ews_target(raw_host: &str, raw_port: u16) -> Result<EwsTarget, String> {
    let trimmed = raw_host.trim();
    if trimmed.is_empty() {
        return Err("请填写 Exchange 服务器地址（如 mail.company.com）".to_string());
    }
    if trimmed.to_ascii_lowercase().starts_with("http://") {
        return Err("Exchange 模式要求 HTTPS 加密连接，请填写域名或 https:// 地址".to_string());
    }
    let without_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("HTTPS://"))
        .unwrap_or(trimmed);
    let (authority, path_part) = match without_scheme.find('/') {
        Some(idx) => (&without_scheme[..idx], &without_scheme[idx..]),
        None => (without_scheme, ""),
    };
    let (host, parsed_port) = if let Some((h, p)) = authority.rsplit_once(':') {
        if !h.is_empty() && p.chars().all(|c| c.is_ascii_digit()) {
            let port = p
                .parse::<u16>()
                .ok()
                .filter(|v| *v > 0)
                .ok_or_else(|| "Exchange 服务器端口无效".to_string())?;
            (h.trim().to_string(), Some(port))
        } else {
            (authority.trim().to_string(), None)
        }
    } else {
        (authority.trim().to_string(), None)
    };
    if host.is_empty() || host.contains(char::is_whitespace) {
        return Err("Exchange 服务器主机格式无效".to_string());
    }
    let port = parsed_port.unwrap_or(if raw_port == 0 || raw_port == 993 || raw_port == 143 {
        DEFAULT_EWS_PORT
    } else {
        raw_port
    });
    let clean_path = path_part.trim();
    let path = if clean_path.is_empty() || clean_path == "/" {
        DEFAULT_EWS_PATH.to_string()
    } else if clean_path.to_ascii_lowercase().ends_with(".asmx") {
        clean_path.to_string()
    } else {
        format!("{}{}", clean_path.trim_end_matches('/'), DEFAULT_EWS_PATH)
    };
    Ok(EwsTarget {
        host,
        port,
        path,
        accept_invalid_hostnames: false,
    })
}

/// 将任意长度 EWS ItemId 映射为稳定的非零 u32 缓存主键（FNV-1a）
pub fn stable_ews_uid(item_id: &str) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in item_id.as_bytes() {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    if hash == 0 {
        1
    } else {
        hash
    }
}

/* ==================== 公开业务操作 ==================== */

/// 诊断 Exchange (EWS) 连通性与凭据：读取收件箱统计
pub fn test_connection(target: &EwsTarget, auth: &EwsAuth) -> Result<String, String> {
    let body = r#"<m:GetFolder>
  <m:FolderShape><t:BaseShape>Default</t:BaseShape></m:FolderShape>
  <m:FolderIds><t:DistinguishedFolderId Id="inbox"/></m:FolderIds>
</m:GetFolder>"#;
    let doc = execute_soap(target, auth, body)?;
    let msg = first_response_message(&doc, "GetFolderResponseMessage")?;
    ensure_ews_success(msg, "读取收件箱失败")?;
    let total = msg.descendant_text("TotalCount").unwrap_or("0");
    let unread = msg.descendant_text("UnreadCount").unwrap_or("0");
    Ok(format!(
        "Exchange (EWS) 连接正常（收件箱共 {total} 封，未读 {unread} 封）"
    ))
}

/// 拉取指定文件夹（`inbox` / `sent`）最近 `limit` 封邮件头（FindItem + 批量 GetItem）
pub fn fetch_recent_in_folder(
    target: &EwsTarget,
    auth: &EwsAuth,
    folder: &str,
    limit: u32,
) -> Result<Vec<EwsMessageRecord>, String> {
    let distinguished = if folder.trim().eq_ignore_ascii_case("sent") {
        "sentitems"
    } else {
        "inbox"
    };
    let capped = limit.clamp(1, 100);
    let find_body = format!(
        r#"<m:FindItem Traversal="Shallow">
  <m:ItemShape><t:BaseShape>IdOnly</t:BaseShape></m:ItemShape>
  <m:IndexedPageItemView MaxEntriesReturned="{capped}" Offset="0" BasePoint="Beginning"/>
  <m:SortOrder>
    <t:FieldOrder Order="Descending"><t:FieldURI FieldURI="item:DateTimeReceived"/></t:FieldOrder>
  </m:SortOrder>
  <m:ParentFolderIds><t:DistinguishedFolderId Id="{distinguished}"/></m:ParentFolderIds>
</m:FindItem>"#
    );
    let find_doc = execute_soap(target, auth, &find_body)?;
    let find_msg = first_response_message(&find_doc, "FindItemResponseMessage")?;
    ensure_ews_success(
        find_msg,
        if distinguished == "sentitems" {
            "检索 Exchange 已发送失败"
        } else {
            "检索 Exchange 收件箱失败"
        },
    )?;

    let item_ids: Vec<String> = find_msg
        .descendants("ItemId")
        .into_iter()
        .filter_map(|node| node.attr("Id").map(str::to_string))
        .filter(|id| !id.is_empty())
        .collect();
    if item_ids.is_empty() {
        return Ok(Vec::new());
    }

    let id_elements: String = item_ids
        .iter()
        .map(|id| format!(r#"<t:ItemId Id="{}"/>"#, xml_escape(id)))
        .collect::<Vec<_>>()
        .join("");
    let get_body = format!(
        r#"<m:GetItem>
  <m:ItemShape>
    <t:BaseShape>IdOnly</t:BaseShape>
    <t:BodyType>Text</t:BodyType>
    <t:AdditionalProperties>
      <t:FieldURI FieldURI="item:Subject"/>
      <t:FieldURI FieldURI="item:DateTimeReceived"/>
      <t:FieldURI FieldURI="item:Body"/>
      <t:FieldURI FieldURI="message:InternetMessageId"/>
      <t:FieldURI FieldURI="message:From"/>
      <t:FieldURI FieldURI="message:ToRecipients"/>
      <t:FieldURI FieldURI="message:IsRead"/>
    </t:AdditionalProperties>
  </m:ItemShape>
  <m:ItemIds>{id_elements}</m:ItemIds>
</m:GetItem>"#
    );
    let get_doc = execute_soap(target, auth, &get_body)?;
    Ok(parse_message_headers(&get_doc))
}

/// 拉取收件箱最近 `limit` 封邮件头（FindItem + 批量 GetItem）
pub fn fetch_recent(
    target: &EwsTarget,
    auth: &EwsAuth,
    limit: u32,
) -> Result<Vec<EwsMessageRecord>, String> {
    fetch_recent_in_folder(target, auth, "inbox", limit)
}

/// 按 EWS ItemId 拉取邮件正文详情（HTML + 内嵌 `cid:` 图片内联）
pub fn fetch_body(
    target: &EwsTarget,
    auth: &EwsAuth,
    item_id: &str,
) -> Result<FetchedBody, String> {
    let body_req = format!(
        r#"<m:GetItem>
  <m:ItemShape>
    <t:BaseShape>IdOnly</t:BaseShape>
    <t:BodyType>HTML</t:BodyType>
    <t:AdditionalProperties>
      <t:FieldURI FieldURI="item:Body"/>
      <t:FieldURI FieldURI="item:Attachments"/>
    </t:AdditionalProperties>
  </m:ItemShape>
  <m:ItemIds><t:ItemId Id="{}"/></m:ItemIds>
</m:GetItem>"#,
        xml_escape(item_id)
    );
    let doc = execute_soap(target, auth, &body_req)?;
    let msg = first_response_message(&doc, "GetItemResponseMessage")?;
    ensure_ews_success(msg, "读取 Exchange 邮件正文失败")?;

    let body_node = msg.find_descendant("Body");
    let body_type = body_node
        .and_then(|node| node.attr("BodyType"))
        .unwrap_or("HTML");
    let raw_body = body_node
        .map(|node| node.full_text())
        .unwrap_or_default()
        .trim()
        .to_string();

    if body_type.eq_ignore_ascii_case("Text") {
        return Ok(FetchedBody {
            text: (!raw_body.is_empty()).then_some(raw_body),
            html: None,
        });
    }

    let mut html = (!raw_body.is_empty()).then_some(raw_body);
    if let Some(ref current_html) = html {
        if current_html.to_ascii_lowercase().contains("cid:") {
            let inline_ids: Vec<String> = msg
                .descendants("FileAttachment")
                .into_iter()
                .filter(|att| {
                    att.descendant_text("IsInline")
                        .is_some_and(|v| v.eq_ignore_ascii_case("true"))
                        || att.descendant_text("ContentId").is_some()
                })
                .filter_map(|att| {
                    att.find_descendant("AttachmentId")
                        .and_then(|node| node.attr("Id"))
                        .map(str::to_string)
                })
                .take(16)
                .collect();
            if !inline_ids.is_empty() {
                if let Ok(replacements) = fetch_inline_attachments(target, auth, &inline_ids) {
                    if !replacements.is_empty() {
                        html = Some(replace_cid_urls(current_html, &replacements));
                    }
                }
            }
        }
    }
    let text = html
        .as_deref()
        .map(html_to_text)
        .filter(|value| !value.is_empty());
    Ok(FetchedBody { text, html })
}

/// 批量拉取内嵌图片附件并转为 `(content_id, data_url)`
fn fetch_inline_attachments(
    target: &EwsTarget,
    auth: &EwsAuth,
    attachment_ids: &[String],
) -> Result<Vec<(String, String)>, String> {
    let ids_xml: String = attachment_ids
        .iter()
        .map(|id| format!(r#"<t:AttachmentId Id="{}"/>"#, xml_escape(id)))
        .collect::<Vec<_>>()
        .join("");
    let req = format!(
        r#"<m:GetAttachment>
  <m:AttachmentIds>{ids_xml}</m:AttachmentIds>
</m:GetAttachment>"#
    );
    let doc = execute_soap(target, auth, &req)?;
    let mut replacements = Vec::new();
    let mut total_bytes = 0usize;
    for att in doc.descendants("FileAttachment") {
        let Some(content_id) = att
            .descendant_text("ContentId")
            .map(|value| value.trim_matches(|ch| ch == '<' || ch == '>').trim())
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        let Some(content_b64) = att.descendant_text("Content") else {
            continue;
        };
        let compact_b64: String = content_b64.split_whitespace().collect();
        let Ok(raw) = BASE64_STANDARD.decode(&compact_b64) else {
            continue;
        };
        if raw.len() > INLINE_IMAGE_MAX_BYTES || total_bytes + raw.len() > INLINE_IMAGE_TOTAL_BYTES
        {
            continue;
        }
        total_bytes += raw.len();
        let mime = att
            .descendant_text("ContentType")
            .map(str::trim)
            .filter(|value| value.to_ascii_lowercase().starts_with("image/"))
            .unwrap_or("image/png");
        replacements.push((
            content_id.to_string(),
            format!("data:{mime};base64,{compact_b64}"),
        ));
    }
    Ok(replacements)
}

/// 同步已读 / 未读状态到 Exchange 服务器
pub fn store_seen(
    target: &EwsTarget,
    auth: &EwsAuth,
    item_id: &str,
    seen: bool,
) -> Result<(), String> {
    let get_req = format!(
        r#"<m:GetItem>
  <m:ItemShape><t:BaseShape>IdOnly</t:BaseShape></m:ItemShape>
  <m:ItemIds><t:ItemId Id="{}"/></m:ItemIds>
</m:GetItem>"#,
        xml_escape(item_id)
    );
    let get_doc = execute_soap(target, auth, &get_req)?;
    let get_msg = first_response_message(&get_doc, "GetItemResponseMessage")?;
    ensure_ews_success(get_msg, "定位 Exchange 邮件失败")?;
    let change_key = get_msg
        .find_descendant("ItemId")
        .and_then(|node| node.attr("ChangeKey"))
        .unwrap_or("");
    let change_attr = if change_key.is_empty() {
        String::new()
    } else {
        format!(r#" ChangeKey="{}""#, xml_escape(change_key))
    };
    let read_flag = if seen { "true" } else { "false" };
    let update_req = format!(
        r#"<m:UpdateItem MessageDisposition="SaveOnly" ConflictResolution="AlwaysOverwrite">
  <m:ItemChanges>
    <t:ItemChange>
      <t:ItemId Id="{}"{change_attr}/>
      <t:Updates>
        <t:SetItemField>
          <t:FieldURI FieldURI="message:IsRead"/>
          <t:Message><t:IsRead>{read_flag}</t:IsRead></t:Message>
        </t:SetItemField>
      </t:Updates>
    </t:ItemChange>
  </m:ItemChanges>
</m:UpdateItem>"#,
        xml_escape(item_id)
    );
    let doc = execute_soap(target, auth, &update_req)?;
    let msg = first_response_message(&doc, "UpdateItemResponseMessage")?;
    ensure_ews_success(msg, "更新 Exchange 已读状态失败")
}

/// 通过 Exchange EWS 发送邮件并自动存入「已发送」文件夹（SendAndSaveCopy）
pub fn send_mail(
    target: &EwsTarget,
    auth: &EwsAuth,
    outgoing: &OutgoingMessage,
) -> Result<Vec<String>, String> {
    let recipients = outgoing.envelope_recipients();
    if recipients.is_empty() {
        return Err("请至少填写一位收件人".to_string());
    }
    let html = if outgoing.body_html.trim().is_empty() {
        text_to_html(&outgoing.body_text)
    } else {
        sanitize_outgoing_html(&outgoing.body_html)?
    };
    let (body_type, body_content) = if html.trim().is_empty() {
        ("Text", outgoing.body_text.as_str())
    } else {
        ("HTML", html.as_str())
    };

    let mut attachments_xml = String::new();
    for inline in &outgoing.inline_images {
        let content_b64 = BASE64_STANDARD.encode(&inline.data);
        let mime = if inline.mime.trim().is_empty() {
            "image/png"
        } else {
            inline.mime.trim()
        };
        let cid = inline
            .content_id
            .trim()
            .trim_start_matches('<')
            .trim_end_matches('>');
        let name = format!("{cid}.png");
        attachments_xml.push_str(&format!(
            r#"<t:FileAttachment>
  <t:Name>{}</t:Name>
  <t:ContentType>{}</t:ContentType>
  <t:ContentId>{}</t:ContentId>
  <t:IsInline>true</t:IsInline>
  <t:Content>{}</t:Content>
</t:FileAttachment>"#,
            xml_escape(&name),
            xml_escape(mime),
            xml_escape(cid),
            content_b64
        ));
    }
    for att in &outgoing.attachments {
        let content_b64 = BASE64_STANDARD.encode(&att.data);
        let mime = if att.mime.trim().is_empty() {
            "application/octet-stream"
        } else {
            att.mime.trim()
        };
        attachments_xml.push_str(&format!(
            r#"<t:FileAttachment>
  <t:Name>{}</t:Name>
  <t:ContentType>{}</t:ContentType>
  <t:IsInline>false</t:IsInline>
  <t:Content>{}</t:Content>
</t:FileAttachment>"#,
            xml_escape(&att.name),
            xml_escape(mime),
            content_b64
        ));
    }
    let attachments_block = if attachments_xml.is_empty() {
        String::new()
    } else {
        format!("<t:Attachments>{attachments_xml}</t:Attachments>")
    };

    let to_block = build_mailbox_block("ToRecipients", &outgoing.to);
    let cc_block = build_mailbox_block("CcRecipients", &outgoing.cc);
    let bcc_block = build_mailbox_block("BccRecipients", &outgoing.bcc);

    let soap_body = format!(
        r#"<m:CreateItem MessageDisposition="SendAndSaveCopy">
  <m:SavedItemFolderId><t:DistinguishedFolderId Id="sentitems"/></m:SavedItemFolderId>
  <m:Items>
    <t:Message>
      <t:Subject>{}</t:Subject>
      <t:Body BodyType="{body_type}">{}</t:Body>
      {attachments_block}
      {to_block}
      {cc_block}
      {bcc_block}
    </t:Message>
  </m:Items>
</m:CreateItem>"#,
        xml_escape(&outgoing.subject),
        xml_escape(body_content),
    );
    let doc = execute_soap(target, auth, &soap_body)?;
    let msg = first_response_message(&doc, "CreateItemResponseMessage")?;
    ensure_ews_success(msg, "Exchange 发件失败")?;
    Ok(recipients)
}

/// 同步 Exchange 个人「联系人」文件夹
pub fn fetch_personal_contacts(
    target: &EwsTarget,
    auth: &EwsAuth,
) -> Result<Vec<EwsContact>, String> {
    let mut contacts = Vec::new();
    let mut offset = 0usize;
    loop {
        let soap_body = format!(
            r#"<m:FindItem Traversal="Shallow">
  <m:ItemShape><t:BaseShape>AllProperties</t:BaseShape></m:ItemShape>
  <m:IndexedPageItemView MaxEntriesReturned="{CONTACTS_PAGE_SIZE}" Offset="{offset}" BasePoint="Beginning"/>
  <m:ParentFolderIds><t:DistinguishedFolderId Id="contacts"/></m:ParentFolderIds>
</m:FindItem>"#
        );
        let doc = execute_soap(target, auth, &soap_body)?;
        let msg = first_response_message(&doc, "FindItemResponseMessage")?;
        ensure_ews_success(msg, "读取 Exchange 个人联系人失败")?;
        let batch = parse_contact_nodes(msg.descendants("Contact"));
        contacts.extend(batch);
        let includes_last = msg
            .find_descendant("RootFolder")
            .and_then(|node| node.attr("IncludesLastItemInRange"))
            .is_some_and(|v| v.eq_ignore_ascii_case("true"));
        let next_offset = msg
            .find_descendant("RootFolder")
            .and_then(|node| node.attr("IndexedPagingOffset"))
            .and_then(|v| v.parse::<usize>().ok());
        if includes_last || next_offset.is_none() || contacts.len() >= CONTACTS_MAX_ITEMS {
            break;
        }
        offset = next_offset.unwrap_or(contacts.len());
    }
    Ok(contacts)
}

/// 使用 EWS ResolveNames 检索企业全局地址簿（GAL）与个人联系人
pub fn resolve_names(
    target: &EwsTarget,
    auth: &EwsAuth,
    query: &str,
) -> Result<Vec<EwsContact>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let soap_body = format!(
        r#"<m:ResolveNames ReturnFullContactData="true" SearchScope="ActiveDirectoryContacts">
  <m:UnresolvedEntry>{}</m:UnresolvedEntry>
</m:ResolveNames>"#,
        xml_escape(trimmed)
    );
    let doc = execute_soap(target, auth, &soap_body)?;
    let msg = first_response_message(&doc, "ResolveNamesResponseMessage")?;
    let code = msg.descendant_text("ResponseCode").unwrap_or("");
    if code == "ErrorNameResolutionNoResults" {
        return Ok(Vec::new());
    }
    if code != "NoError" && code != "ErrorNameResolutionMultipleResults" {
        ensure_ews_success(msg, "查询 Exchange 企业通讯录失败")?;
    }
    Ok(parse_resolution_set(msg))
}

/* ==================== SOAP / HTTP / NTLM 传输实现 ==================== */

/// 包裹标准 EWS SOAP 1.1 信封并发送请求
fn execute_soap(target: &EwsTarget, auth: &EwsAuth, body: &str) -> Result<XmlNode, String> {
    let envelope = format!(
        r#"<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
               xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages"
               xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"
               xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Header>
    <t:RequestServerVersion Version="{REQUEST_SERVER_VERSION}"/>
  </soap:Header>
  <soap:Body>
    {body}
  </soap:Body>
</soap:Envelope>"#
    );
    let raw_xml = post_soap_https(target, auth, envelope.as_bytes())?;
    let mut nodes = parse_xml(&raw_xml)?;
    let root = nodes
        .pop()
        .ok_or_else(|| "Exchange 返回空 XML 响应".to_string())?;
    if let Some(fault) = root.find_descendant("Fault") {
        let reason = fault
            .descendant_text("faultstring")
            .or_else(|| fault.descendant_text("Text"))
            .unwrap_or("Exchange SOAP 服务异常");
        return Err(format!("Exchange 返回协议错误：{reason}"));
    }
    Ok(root)
}

/// 打开系统原生 TLS 流（Windows 走 SChannel）
fn open_tls(target: &EwsTarget) -> Result<TlsStream<TcpStream>, String> {
    let connector = build_tls_connector_with_options(target.accept_invalid_hostnames)?;
    let address = (target.host.as_str(), target.port)
        .to_socket_addrs()
        .map_err(|err| format!("解析 Exchange 主机失败：{err}"))?
        .next()
        .ok_or_else(|| "无法解析 Exchange 主机地址".to_string())?;
    let tcp = TcpStream::connect_timeout(&address, Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .map_err(|err| format!("连接 Exchange 服务器失败：{err}"))?;
    tcp.set_read_timeout(Some(Duration::from_secs(IO_TIMEOUT_SECS)))
        .map_err(|err| format!("设置读取超时失败：{err}"))?;
    tcp.set_write_timeout(Some(Duration::from_secs(IO_TIMEOUT_SECS)))
        .map_err(|err| format!("设置写入超时失败：{err}"))?;
    connector.connect(&target.host, tcp).map_err(|err| {
        format_tls_handshake_error(&err.to_string(), target.accept_invalid_hostnames)
    })
}

/// 将 TLS 握手异常整理为可执行的中文提示（重点识别 CERT_E_CN_NO_MATCH 证书域名不匹配）
pub fn format_tls_handshake_error(detail: &str, accept_invalid_hostnames: bool) -> String {
    let lowered = detail.to_ascii_lowercase();
    let is_cn_mismatch = detail.contains("-2146762481")
        || detail.contains("CN")
        || detail.contains("不匹配")
        || lowered.contains("hostname")
        || lowered.contains("subject name");
    if is_cn_mismatch && !accept_invalid_hostnames {
        return format!(
            "Exchange HTTPS/TLS 握手失败：{detail}。若填写的内网服务器地址与外部证书域名不一致，可勾选「允许证书域名与服务器地址不一致」或改填证书上的域名重试"
        );
    }
    format!("Exchange HTTPS/TLS 握手失败：{detail}")
}

/// 执行单次 HTTP/1.1 POST（Basic 或 NTLM 两步握手），
/// 在 NTLM 被拒且用户输入与服务器通告的 AD 域（如 `YUNDA` vs `yunda-tec.com`）不一致时，
/// 自动使用服务器通告域与 UPN 候选重试（最多 2 次，均携带 TLS 通道绑定与 MIC）。
fn post_soap_https(
    target: &EwsTarget,
    auth: &EwsAuth,
    soap_bytes: &[u8],
) -> Result<String, String> {
    if auth.auth_type.eq_ignore_ascii_case("basic") {
        return post_basic_once(target, &auth.login, &auth.password, soap_bytes);
    }
    let primary = NtlmIdentity::parse(&auth.login, &auth.password)?;
    match post_ntlm_once(target, &primary, soap_bytes) {
        Ok(xml) => Ok(xml),
        Err(EwsHttpError::Unauthorized {
            nb_domain,
            dns_domain,
        }) => {
            let candidates =
                primary.fallback_candidates(nb_domain.as_deref(), dns_domain.as_deref());
            for candidate in candidates {
                match post_ntlm_once(target, &candidate, soap_bytes) {
                    Ok(xml) => return Ok(xml),
                    Err(EwsHttpError::Unauthorized { .. }) => continue,
                    Err(other) => return Err(other.into_message()),
                }
            }
            Err(EwsHttpError::Unauthorized {
                nb_domain,
                dns_domain,
            }
            .into_message())
        }
        Err(other) => Err(other.into_message()),
    }
}

enum EwsHttpError {
    Unauthorized {
        nb_domain: Option<String>,
        dns_domain: Option<String>,
    },
    Message(String),
}

impl EwsHttpError {
    fn into_message(self) -> String {
        match self {
            Self::Unauthorized {
                nb_domain: Some(domain),
                ..
            } => {
                format!(
                    "Exchange 认证被拒绝（401）：请检查登录账号（服务器 AD 域为 {domain}，可尝试 {domain}\\工号 或邮箱全称）与密码"
                )
            }
            Self::Unauthorized { .. } => {
                "Exchange 认证被拒绝（401）：请检查登录账号（如 域\\工号）与密码".to_string()
            }
            Self::Message(text) => text,
        }
    }
}

fn host_header_value(target: &EwsTarget) -> String {
    if target.port == DEFAULT_EWS_PORT {
        target.host.clone()
    } else {
        format!("{}:{}", target.host, target.port)
    }
}

fn post_basic_once(
    target: &EwsTarget,
    login: &str,
    password: &str,
    soap_bytes: &[u8],
) -> Result<String, String> {
    let mut tls = open_tls(target)?;
    let creds = BASE64_STANDARD.encode(format!("{login}:{password}"));
    let host_header = host_header_value(target);
    let req = format!(
        "POST {} HTTP/1.1\r\n\
         Host: {host_header}\r\n\
         User-Agent: DeckPane/1.0\r\n\
         Content-Type: text/xml; charset=utf-8\r\n\
         Authorization: Basic {creds}\r\n\
         Connection: close\r\n\
         Content-Length: {}\r\n\r\n",
        target.path,
        soap_bytes.len()
    );
    tls.write_all(req.as_bytes())
        .and_then(|_| tls.write_all(soap_bytes))
        .and_then(|_| tls.flush())
        .map_err(|err| format!("发送 Exchange 请求失败：{err}"))?;
    let response = read_http_response(&mut tls, true)?;
    if response.status == 401 {
        return Err(EwsHttpError::Unauthorized {
            nb_domain: None,
            dns_domain: None,
        }
        .into_message());
    }
    if response.status >= 400 && !response.body.contains('<') {
        return Err(format!("Exchange HTTP 错误：{}", response.status));
    }
    Ok(response.body)
}

fn post_ntlm_once(
    target: &EwsTarget,
    identity: &NtlmIdentity,
    soap_bytes: &[u8],
) -> Result<String, EwsHttpError> {
    let mut tls = open_tls(target).map_err(EwsHttpError::Message)?;
    let tls_end_point = tls.tls_server_end_point().ok().flatten();
    let host_header = host_header_value(target);
    let type1_raw = negotiate_message_with_version();
    let type1 = BASE64_STANDARD.encode(&type1_raw);
    let probe_req = format!(
        "POST {} HTTP/1.1\r\n\
         Host: {host_header}\r\n\
         User-Agent: DeckPane/1.0\r\n\
         Content-Type: text/xml; charset=utf-8\r\n\
         Authorization: NTLM {type1}\r\n\
         Connection: Keep-Alive\r\n\
         Content-Length: 0\r\n\r\n",
        target.path
    );
    tls.write_all(probe_req.as_bytes())
        .and_then(|_| tls.flush())
        .map_err(|err| EwsHttpError::Message(format!("发送 NTLM 探测请求失败：{err}")))?;

    let challenge_resp = read_http_response(&mut tls, false).map_err(EwsHttpError::Message)?;
    if challenge_resp.status == 200 && !challenge_resp.body.trim().is_empty() {
        return Ok(challenge_resp.body);
    }
    if challenge_resp.status != 401 {
        return Err(EwsHttpError::Message(format!(
            "Exchange 服务器返回异常状态码 HTTP {}（请检查服务器地址是否为 EWS 主机）",
            challenge_resp.status
        )));
    }
    let Some(challenge_b64) = extract_ntlm_challenge(&challenge_resp.www_authenticate) else {
        if challenge_resp
            .www_authenticate
            .iter()
            .any(|v| v.to_ascii_lowercase().starts_with("basic"))
        {
            return Err(EwsHttpError::Message(
                "Exchange 服务器未广告 NTLM（仅支持 Basic 验证），请在账号设置切换认证方式为 Basic"
                    .to_string(),
            ));
        }
        return Err(EwsHttpError::Message(
            "Exchange 服务器未返回 NTLM 挑战（WWW-Authenticate: NTLM）".to_string(),
        ));
    };
    if challenge_resp.connection_close {
        return Err(EwsHttpError::Message(
            "Exchange 服务器在 NTLM 握手阶段主动断开了持久连接".to_string(),
        ));
    }

    let challenge_bytes = BASE64_STANDARD
        .decode(challenge_b64.trim())
        .map_err(|_| EwsHttpError::Message("服务器返回的 NTLM 挑战不是合法 base64".to_string()))?;
    let (nb_domain, dns_domain) = challenge_domains(&challenge_bytes);
    let target_spn = format!("HTTP/{}", target.host);
    let binding = NtlmChannelBinding {
        target_spn: Some(&target_spn),
        tls_server_end_point: tls_end_point.as_deref(),
    };
    let type3 = authenticate_message_with_binding(&type1_raw, &challenge_bytes, identity, &binding)
        .map_err(EwsHttpError::Message)?;
    let type3_b64 = BASE64_STANDARD.encode(type3);

    let cookie_header = if challenge_resp.cookies.is_empty() {
        String::new()
    } else {
        format!("Cookie: {}\r\n", challenge_resp.cookies.join("; "))
    };
    let auth_req = format!(
        "POST {} HTTP/1.1\r\n\
         Host: {host_header}\r\n\
         User-Agent: DeckPane/1.0\r\n\
         Content-Type: text/xml; charset=utf-8\r\n\
         {cookie_header}\
         Authorization: NTLM {type3_b64}\r\n\
         Connection: close\r\n\
         Content-Length: {}\r\n\r\n",
        target.path,
        soap_bytes.len()
    );
    tls.write_all(auth_req.as_bytes())
        .and_then(|_| tls.write_all(soap_bytes))
        .and_then(|_| tls.flush())
        .map_err(|err| EwsHttpError::Message(format!("发送 Exchange SOAP 请求失败：{err}")))?;

    let final_resp = read_http_response(&mut tls, true).map_err(EwsHttpError::Message)?;
    if final_resp.status == 401 {
        return Err(EwsHttpError::Unauthorized {
            nb_domain,
            dns_domain,
        });
    }
    if final_resp.status >= 400 && !final_resp.body.contains('<') {
        return Err(EwsHttpError::Message(format!(
            "Exchange HTTP 错误：{}",
            final_resp.status
        )));
    }
    Ok(final_resp.body)
}

#[derive(Debug)]
struct HttpResponse {
    status: u16,
    www_authenticate: Vec<String>,
    cookies: Vec<String>,
    connection_close: bool,
    body: String,
}

/// 从 `WWW-Authenticate` 响应头列表中提取 NTLM Type 2 base64 挑战串
pub fn extract_ntlm_challenge(headers: &[String]) -> Option<String> {
    for raw in headers {
        for part in raw.split(',') {
            let trimmed = part.trim();
            if let Some(rest) = trimmed
                .strip_prefix("NTLM ")
                .or_else(|| trimmed.strip_prefix("ntlm "))
                .or_else(|| trimmed.strip_prefix("Ntlm "))
            {
                let token = rest.trim();
                if !token.is_empty() {
                    return Some(token.to_string());
                }
            }
        }
    }
    None
}

fn read_http_response<R: Read>(
    stream: &mut R,
    read_to_eof_fallback: bool,
) -> Result<HttpResponse, String> {
    let mut reader = BufReader::new(stream);
    let mut status_line = String::new();
    let n = reader
        .read_line(&mut status_line)
        .map_err(|err| format!("读取 Exchange 响应状态行失败：{err}"))?;
    if n == 0 {
        return Err("Exchange 服务器未返回数据即关闭连接".to_string());
    }
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| format!("无法解析 Exchange HTTP 状态行：{}", status_line.trim()))?;

    let mut content_length: Option<usize> = None;
    let mut chunked = false;
    let mut connection_close = false;
    let mut www_authenticate = Vec::new();
    let mut cookies = Vec::new();

    loop {
        let mut line = String::new();
        let read = reader
            .read_line(&mut line)
            .map_err(|err| format!("读取 Exchange 响应头失败：{err}"))?;
        if read == 0 {
            break;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            let key = name.trim().to_ascii_lowercase();
            let val = value.trim();
            match key.as_str() {
                "content-length" => content_length = val.parse::<usize>().ok(),
                "transfer-encoding" if val.to_ascii_lowercase().contains("chunked") => {
                    chunked = true;
                }
                "connection" if val.eq_ignore_ascii_case("close") => {
                    connection_close = true;
                }
                "www-authenticate" => www_authenticate.push(val.to_string()),
                "set-cookie" => {
                    if let Some(pair) = val
                        .split(';')
                        .next()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        cookies.push(pair.to_string());
                    }
                }
                _ => {}
            }
        }
    }

    let body_bytes = if chunked {
        read_chunked_body(&mut reader)?
    } else if let Some(len) = content_length {
        let mut buf = vec![0u8; len];
        reader
            .read_exact(&mut buf)
            .map_err(|err| format!("读取 Exchange 响应体失败：{err}"))?;
        buf
    } else if read_to_eof_fallback || connection_close {
        let mut buf = Vec::new();
        reader
            .read_to_end(&mut buf)
            .map_err(|err| format!("读取 Exchange 响应体失败：{err}"))?;
        buf
    } else {
        Vec::new()
    };

    Ok(HttpResponse {
        status,
        www_authenticate,
        cookies,
        connection_close,
        body: String::from_utf8_lossy(&body_bytes).to_string(),
    })
}

fn read_chunked_body<R: BufRead>(reader: &mut R) -> Result<Vec<u8>, String> {
    let mut output = Vec::new();
    loop {
        let mut size_line = String::new();
        let read = reader
            .read_line(&mut size_line)
            .map_err(|err| format!("读取分块响应长度失败：{err}"))?;
        if read == 0 {
            break;
        }
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        if hex_part.is_empty() {
            continue;
        }
        let size = usize::from_str_radix(hex_part, 16)
            .map_err(|_| format!("分块响应长度非法：{hex_part}"))?;
        if size == 0 {
            // 消耗可能存在的尾部空行/trailer
            let mut trailer = String::new();
            while reader.read_line(&mut trailer).unwrap_or(0) > 0 {
                if trailer.trim().is_empty() {
                    break;
                }
                trailer.clear();
            }
            break;
        }
        let mut chunk = vec![0u8; size];
        reader
            .read_exact(&mut chunk)
            .map_err(|err| format!("读取分块响应正文失败：{err}"))?;
        output.extend_from_slice(&chunk);
        let mut crlf = String::new();
        let _ = reader.read_line(&mut crlf);
    }
    Ok(output)
}

/* ==================== SOAP 结果映射 ==================== */

fn build_mailbox_block(container_tag: &str, addresses: &[String]) -> String {
    let entries: Vec<String> = addresses
        .iter()
        .map(|addr| addr.trim())
        .filter(|addr| !addr.is_empty())
        .map(|addr| {
            format!(
                "<t:Mailbox><t:EmailAddress>{}</t:EmailAddress></t:Mailbox>",
                xml_escape(addr)
            )
        })
        .collect();
    if entries.is_empty() {
        String::new()
    } else {
        format!(
            "<t:{container_tag}>{}</t:{container_tag}>",
            entries.join("")
        )
    }
}

fn first_response_message<'a>(doc: &'a XmlNode, tag: &str) -> Result<&'a XmlNode, String> {
    doc.find_descendant(tag)
        .ok_or_else(|| format!("Exchange 响应缺少 {tag}"))
}

fn ensure_ews_success(node: &XmlNode, context: &str) -> Result<(), String> {
    let class = node.attr("ResponseClass").unwrap_or("Success");
    if class.eq_ignore_ascii_case("Success") {
        return Ok(());
    }
    let code = node.descendant_text("ResponseCode").unwrap_or("");
    let message = node.descendant_text("MessageText").unwrap_or(code);
    Err(format!("{context}：{message} ({code})"))
}

fn parse_message_headers(doc: &XmlNode) -> Vec<EwsMessageRecord> {
    let mut output = Vec::new();
    for msg in doc.descendants("Message") {
        let Some(item_id) = msg
            .find_descendant("ItemId")
            .and_then(|node| node.attr("Id"))
            .filter(|id| !id.is_empty())
            .map(str::to_string)
        else {
            continue;
        };
        let uid = stable_ews_uid(&item_id);
        let message_id = msg
            .descendant_text("InternetMessageId")
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string);
        let subject = msg
            .descendant_text("Subject")
            .map(normalize_whitespace)
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "(无主题)".to_string());
        let sender = msg
            .find_descendant("From")
            .and_then(|node| node.find_descendant("Mailbox"))
            .map(format_mailbox_node)
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "(未知发件人)".to_string());
        let recipients = msg
            .find_descendant("ToRecipients")
            .map(|node| {
                node.descendants("Mailbox")
                    .into_iter()
                    .map(format_mailbox_node)
                    .filter(|v| !v.is_empty())
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default();
        let body_text = msg
            .find_descendant("Body")
            .map(|node| node.full_text())
            .unwrap_or_default();
        let snippet = truncate_chars(
            &normalize_whitespace(&strip_html_tags(&body_text)),
            SNIPPET_MAX_CHARS,
        );
        let (date_ts, date_display) = msg
            .descendant_text("DateTimeReceived")
            .and_then(parse_ews_datetime)
            .unwrap_or_else(current_local_timestamp);
        let seen = msg
            .descendant_text("IsRead")
            .is_some_and(|v| v.eq_ignore_ascii_case("true"));
        output.push(EwsMessageRecord {
            header: FetchedMessage {
                uid,
                message_id,
                subject,
                sender,
                recipients,
                snippet,
                date_ts,
                date_display,
                seen,
            },
            remote_id: item_id,
        });
    }
    output
}

fn format_mailbox_node(mailbox: &XmlNode) -> String {
    let name = mailbox.descendant_text("Name").unwrap_or("").trim();
    let email = mailbox.descendant_text("EmailAddress").unwrap_or("").trim();
    match (name.is_empty(), email.is_empty()) {
        (false, false) => format!("{name} <{email}>"),
        (false, true) => name.to_string(),
        (true, false) => email.to_string(),
        (true, true) => String::new(),
    }
}

fn parse_ews_datetime(raw: &str) -> Option<(i64, String)> {
    let parsed = DateTime::parse_from_rfc3339(raw.trim()).ok()?;
    let local: DateTime<Local> = parsed.with_timezone(&Local);
    Some((
        parsed.timestamp(),
        local.format("%Y-%m-%d %H:%M").to_string(),
    ))
}

fn current_local_timestamp() -> (i64, String) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let local = Local::now();
    (now, local.format("%Y-%m-%d %H:%M").to_string())
}

fn parse_contact_nodes(nodes: Vec<&XmlNode>) -> Vec<EwsContact> {
    let mut contacts = Vec::new();
    for node in nodes {
        if let Some(contact) = contact_from_xml(node, None, None) {
            contacts.push(contact);
        }
    }
    contacts
}

fn parse_resolution_set(msg: &XmlNode) -> Vec<EwsContact> {
    let mut contacts = Vec::new();
    for res in msg.descendants("Resolution") {
        let mailbox = res.find_descendant("Mailbox");
        let mailbox_name = mailbox.and_then(|m| m.descendant_text("Name"));
        let mailbox_email = mailbox.and_then(|m| m.descendant_text("EmailAddress"));
        if let Some(contact_node) = res.find_descendant("Contact") {
            if let Some(contact) = contact_from_xml(contact_node, mailbox_email, mailbox_name) {
                contacts.push(contact);
                continue;
            }
        }
        if let Some(email) = mailbox_email.map(str::trim).filter(|e| e.contains('@')) {
            contacts.push(EwsContact {
                email: email.to_string(),
                display_name: mailbox_name
                    .map(str::trim)
                    .filter(|n| !n.is_empty())
                    .unwrap_or(email)
                    .to_string(),
                ..Default::default()
            });
        }
    }
    contacts
}

fn contact_from_xml(
    node: &XmlNode,
    fallback_email: Option<&str>,
    fallback_name: Option<&str>,
) -> Option<EwsContact> {
    let mut email = fallback_email
        .map(str::trim)
        .filter(|value| value.contains('@'))
        .map(str::to_string);
    if email.is_none() {
        for entry in node.descendants("Entry") {
            let text = entry.full_text();
            let trimmed = text.trim();
            if trimmed.contains('@') {
                email = Some(trimmed.to_string());
                break;
            }
        }
    }
    let email = email?;
    let display_name = node
        .descendant_text("DisplayName")
        .or_else(|| node.descendant_text("FileAs"))
        .or(fallback_name)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(&email)
        .to_string();
    let mut phone = String::new();
    let mut mobile = String::new();
    for entry in node.descendants("Entry") {
        let key = entry.attr("Key").unwrap_or("");
        let value = entry.full_text();
        let trimmed = value.trim();
        if trimmed.is_empty() {
            continue;
        }
        if key.eq_ignore_ascii_case("MobilePhone") && mobile.is_empty() {
            mobile = trimmed.to_string();
        } else if (key.eq_ignore_ascii_case("BusinessPhone")
            || key.eq_ignore_ascii_case("PrimaryPhone"))
            && phone.is_empty()
        {
            phone = trimmed.to_string();
        }
    }
    Some(EwsContact {
        email,
        display_name,
        department: node
            .descendant_text("Department")
            .unwrap_or("")
            .trim()
            .to_string(),
        title: node
            .descendant_text("JobTitle")
            .unwrap_or("")
            .trim()
            .to_string(),
        phone,
        mobile,
        office: node
            .descendant_text("OfficeLocation")
            .unwrap_or("")
            .trim()
            .to_string(),
    })
}

/* ==================== 轻量纯 Rust XML 工具 ==================== */

/// XML 字符转义
pub fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

/// 反转义 XML 实体（含十进制与十六进制字符实体）
fn xml_unescape(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let entity = &after[..semi];
            let replacement = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => {
                    entity[1..].parse::<u32>().ok().and_then(char::from_u32)
                }
                _ => None,
            };
            if let Some(ch) = replacement {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

/// 极简 XML DOM 节点（按本地标签名匹配，忽略命名空间前缀差异）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XmlNode {
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub text: String,
    pub children: Vec<XmlNode>,
}

impl XmlNode {
    fn attr(&self, key: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(name, _)| local_xml_name(name).eq_ignore_ascii_case(key))
            .map(|(_, value)| value.as_str())
    }

    fn full_text(&self) -> String {
        if self.children.is_empty() {
            return self.text.clone();
        }
        let mut combined = self.text.clone();
        for child in &self.children {
            combined.push_str(&child.full_text());
        }
        combined
    }

    fn find_descendant(&self, local_name: &str) -> Option<&XmlNode> {
        if self.name.eq_ignore_ascii_case(local_name) {
            return Some(self);
        }
        for child in &self.children {
            if let Some(found) = child.find_descendant(local_name) {
                return Some(found);
            }
        }
        None
    }

    fn descendants(&self, local_name: &str) -> Vec<&XmlNode> {
        let mut result = Vec::new();
        self.collect_descendants(local_name, &mut result);
        result
    }

    fn collect_descendants<'a>(&'a self, local_name: &str, out: &mut Vec<&'a XmlNode>) {
        if self.name.eq_ignore_ascii_case(local_name) {
            out.push(self);
        }
        for child in &self.children {
            child.collect_descendants(local_name, out);
        }
    }

    fn descendant_text(&self, local_name: &str) -> Option<&str> {
        self.find_descendant(local_name)
            .map(|node| node.text.as_str())
    }
}

fn local_xml_name(raw: &str) -> &str {
    raw.rsplit_once(':').map(|(_, local)| local).unwrap_or(raw)
}

/// 解析 EWS SOAP XML 为节点树
pub fn parse_xml(input: &str) -> Result<Vec<XmlNode>, String> {
    let mut stack: Vec<XmlNode> = Vec::new();
    let mut roots: Vec<XmlNode> = Vec::new();
    let mut pos = 0usize;
    let bytes = input.as_bytes();

    while pos < bytes.len() {
        if let Some(lt_rel) = input[pos..].find('<') {
            if lt_rel > 0 {
                let text = xml_unescape(&input[pos..pos + lt_rel]);
                if let Some(top) = stack.last_mut() {
                    top.text.push_str(&text);
                }
            }
            let tag_start = pos + lt_rel;
            if input[tag_start..].starts_with("<!--") {
                let end = input[tag_start + 4..]
                    .find("-->")
                    .map(|rel| tag_start + 4 + rel + 3)
                    .unwrap_or(bytes.len());
                pos = end;
                continue;
            }
            if input[tag_start..].starts_with("<?") {
                let end = input[tag_start + 2..]
                    .find("?>")
                    .map(|rel| tag_start + 2 + rel + 2)
                    .unwrap_or(bytes.len());
                pos = end;
                continue;
            }
            if input[tag_start..].starts_with("<![CDATA[") {
                let cdata_start = tag_start + 9;
                let end = input[cdata_start..]
                    .find("]]>")
                    .map(|rel| cdata_start + rel)
                    .unwrap_or(bytes.len());
                if let Some(top) = stack.last_mut() {
                    top.text.push_str(&input[cdata_start..end]);
                }
                pos = (end + 3).min(bytes.len());
                continue;
            }

            let gt_end = find_tag_end(&input[tag_start..])
                .map(|rel| tag_start + rel)
                .ok_or_else(|| "Exchange XML 标签未闭合".to_string())?;
            let inner = input[tag_start + 1..gt_end].trim();
            pos = gt_end + 1;

            if let Some(closing) = inner.strip_prefix('/') {
                let closing_name = local_xml_name(closing.trim());
                if let Some(finished) = stack.pop() {
                    if !finished.name.eq_ignore_ascii_case(closing_name) {
                        // 容错回推至父节点（防止少量非对称标签中断）
                        if let Some(parent) = stack.last_mut() {
                            parent.children.push(finished);
                        } else {
                            roots.push(finished);
                        }
                    } else if let Some(parent) = stack.last_mut() {
                        parent.children.push(finished);
                    } else {
                        roots.push(finished);
                    }
                }
                continue;
            }

            let (self_closing, header) = match inner.strip_suffix('/') {
                Some(stripped) => (true, stripped.trim()),
                None => (false, inner),
            };
            let (raw_name, attrs) = parse_tag_header(header);
            let node = XmlNode {
                name: local_xml_name(raw_name).to_string(),
                attrs,
                text: String::new(),
                children: Vec::new(),
            };
            if self_closing {
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(node);
                } else {
                    roots.push(node);
                }
            } else {
                stack.push(node);
            }
        } else {
            let text = xml_unescape(&input[pos..]);
            if let Some(top) = stack.last_mut() {
                top.text.push_str(&text);
            }
            break;
        }
    }
    while let Some(node) = stack.pop() {
        if let Some(parent) = stack.last_mut() {
            parent.children.push(node);
        } else {
            roots.push(node);
        }
    }
    Ok(roots)
}

fn find_tag_end(slice: &str) -> Option<usize> {
    let mut quote: Option<char> = None;
    for (idx, ch) in slice.char_indices() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => {}
            None if ch == '"' || ch == '\'' => quote = Some(ch),
            None if ch == '>' => return Some(idx),
            None => {}
        }
    }
    None
}

fn parse_tag_header(header: &str) -> (&str, Vec<(String, String)>) {
    let mut split_at = header.len();
    for (idx, ch) in header.char_indices() {
        if ch.is_whitespace() {
            split_at = idx;
            break;
        }
    }
    let name = &header[..split_at];
    let mut rest = header[split_at..].trim();
    let mut attrs = Vec::new();
    while !rest.is_empty() {
        let Some(eq) = rest.find('=') else {
            break;
        };
        let key = rest[..eq].trim();
        let after_eq = rest[eq + 1..].trim_start();
        let mut chars = after_eq.chars();
        let Some(quote) = chars.next() else {
            break;
        };
        if quote == '"' || quote == '\'' {
            let value_start = 1;
            if let Some(end_quote) = after_eq[value_start..].find(quote) {
                let raw_val = &after_eq[value_start..value_start + end_quote];
                attrs.push((key.to_string(), xml_unescape(raw_val)));
                rest = after_eq[value_start + end_quote + 1..].trim_start();
            } else {
                break;
            }
        } else {
            break;
        }
    }
    (name, attrs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ews_host_port_and_rejects_plaintext_http() {
        let bare = parse_ews_target("m2.example.com", 993).unwrap();
        assert_eq!(bare.host, "m2.example.com");
        assert_eq!(bare.port, 443);
        assert_eq!(bare.path, "/EWS/Exchange.asmx");

        let custom =
            parse_ews_target("https://mail.example.com:8443/ews/exchange.asmx", 0).unwrap();
        assert_eq!(custom.host, "mail.example.com");
        assert_eq!(custom.port, 8443);
        assert_eq!(custom.path, "/ews/exchange.asmx");

        assert!(parse_ews_target("http://mail.example.com", 443).is_err());
        assert!(parse_ews_target("", 443).is_err());

        let strict = parse_ews_target_with_tls("m2.example.com", 443, "ssl").unwrap();
        assert!(!strict.accept_invalid_hostnames);
        let relaxed = parse_ews_target_with_tls("m2.example.com", 443, "ssl_no_host").unwrap();
        assert!(relaxed.accept_invalid_hostnames);
        assert!(format_tls_handshake_error(
            "证书的 CN 名与传递的值不匹配 (os error -2146762481)",
            false
        )
        .contains("允许证书域名与服务器地址不一致"));
    }

    #[test]
    fn extracts_ntlm_challenge_from_mixed_www_authenticate_headers() {
        let headers = vec![
            "Negotiate".to_string(),
            "NTLM TlRMTVNTUAACAAAADAAMADg=".to_string(),
            "Basic realm=\"mail.example.com\"".to_string(),
        ];
        assert_eq!(
            extract_ntlm_challenge(&headers).as_deref(),
            Some("TlRMTVNTUAACAAAADAAMADg=")
        );
        assert_eq!(
            extract_ntlm_challenge(&["Basic realm=\"x\"".to_string()]),
            None
        );
    }

    #[test]
    fn parses_chunked_http_response_cleanly() {
        let raw = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: text/xml\r\n\r\n\
                   5\r\n<ok/>\r\n0\r\n\r\n";
        let mut cursor = std::io::Cursor::new(raw.as_bytes());
        let resp = read_http_response(&mut cursor, false).unwrap();
        assert_eq!(resp.status, 200);
        assert_eq!(resp.body, "<ok/>");
    }

    #[test]
    fn parses_ews_message_headers_and_gal_resolutions() {
        let sample = r#"<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
  <s:Body>
    <m:GetItemResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages"
                       xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
      <m:ResponseMessages>
        <m:GetItemResponseMessage ResponseClass="Success">
          <m:ResponseCode>NoError</m:ResponseCode>
          <m:Items>
            <t:Message>
              <t:ItemId Id="AAMkTest1" ChangeKey="ck1"/>
              <t:Subject>周报 &amp; 进度</t:Subject>
              <t:Body BodyType="Text">正文第一行</t:Body>
              <t:DateTimeReceived>2026-12-07T02:00:00Z</t:DateTimeReceived>
              <t:InternetMessageId>&lt;msg1@example.com&gt;</t:InternetMessageId>
              <t:From><t:Mailbox><t:Name>张三</t:Name><t:EmailAddress>zs@example.com</t:EmailAddress></t:Mailbox></t:From>
              <t:ToRecipients><t:Mailbox><t:Name>李四</t:Name><t:EmailAddress>ls@example.com</t:EmailAddress></t:Mailbox></t:ToRecipients>
              <t:IsRead>false</t:IsRead>
            </t:Message>
          </m:Items>
        </m:GetItemResponseMessage>
      </m:ResponseMessages>
    </m:GetItemResponse>
  </s:Body>
</s:Envelope>"#;
        let nodes = parse_xml(sample).unwrap();
        let records = parse_message_headers(&nodes[0]);
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].remote_id, "AAMkTest1");
        assert_eq!(records[0].header.uid, stable_ews_uid("AAMkTest1"));
        assert_eq!(records[0].header.subject, "周报 & 进度");
        assert_eq!(records[0].header.sender, "张三 <zs@example.com>");
        assert_eq!(records[0].header.recipients, "李四 <ls@example.com>");
        assert_eq!(records[0].header.snippet, "正文第一行");
        assert!(!records[0].header.seen);
        assert_eq!(
            records[0].header.message_id.as_deref(),
            Some("<msg1@example.com>")
        );

        let resolve_xml = r#"<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
  <s:Body>
    <m:ResolveNamesResponse xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages"
                            xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
      <m:ResponseMessages>
        <m:ResolveNamesResponseMessage ResponseClass="Warning">
          <m:ResponseCode>ErrorNameResolutionMultipleResults</m:ResponseCode>
          <m:ResolutionSet TotalItemsInView="1" IncludesLastItemInRange="true">
            <t:Resolution>
              <t:Mailbox><t:Name>王五</t:Name><t:EmailAddress>ww@example.com</t:EmailAddress></t:Mailbox>
              <t:Contact>
                <t:DisplayName>王五(技术中心)</t:DisplayName>
                <t:Department>技术中心</t:Department>
                <t:JobTitle>架构师</t:JobTitle>
                <t:PhoneNumbers><t:Entry Key="MobilePhone">13800000001</t:Entry></t:PhoneNumbers>
              </t:Contact>
            </t:Resolution>
          </m:ResolutionSet>
        </m:ResolveNamesResponseMessage>
      </m:ResponseMessages>
    </m:ResolveNamesResponse>
  </s:Body>
</s:Envelope>"#;
        let resolved_nodes = parse_xml(resolve_xml).unwrap();
        let msg =
            first_response_message(&resolved_nodes[0], "ResolveNamesResponseMessage").unwrap();
        let contacts = parse_resolution_set(msg);
        assert_eq!(contacts.len(), 1);
        assert_eq!(contacts[0].email, "ww@example.com");
        assert_eq!(contacts[0].display_name, "王五(技术中心)");
        assert_eq!(contacts[0].department, "技术中心");
        assert_eq!(contacts[0].title, "架构师");
        assert_eq!(contacts[0].mobile, "13800000001");
    }

    #[test]
    fn stable_ews_uid_is_deterministic_and_nonzero() {
        let a = stable_ews_uid("AAMk123");
        let b = stable_ews_uid("AAMk123");
        let c = stable_ews_uid("AAMk456");
        assert_eq!(a, b);
        assert_ne!(a, 0);
        assert_ne!(a, c);
    }

    #[test]
    fn ews_auth_debug_output_redacts_password() {
        let auth = EwsAuth {
            login: "CORP\\alice".to_string(),
            password: "super-secret-exchange-pw".to_string(),
            auth_type: "ntlm".to_string(),
        };
        let rendered = format!("{auth:?}");
        assert!(rendered.contains("<REDACTED>"));
        assert!(!rendered.contains("super-secret-exchange-pw"));
    }
}
