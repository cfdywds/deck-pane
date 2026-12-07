// IMAP 短连接客户端：TLS/STARTTLS 建连、登录后 RFC 2971 ID 声明、
// LOGIN/PLAIN/XOAUTH2 认证、邮件头批量拉取、正文按 UID 懒加载与 \Seen 标记同步
use crate::mail::presets::build_imap_id_command;
use crate::mail::presets::preset_for;
use crate::mail::presets::TlsMode;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use imap::types::Flag;
use imap::types::NameAttribute;
use imap::Authenticator;
use imap::Client;
use imap::Session;
use mail_parser::AddressList;
use mail_parser::DateTime;
use mail_parser::Message;
use mail_parser::MessageParser;
use mail_parser::PartKind;
use native_tls::Protocol;
use native_tls::TlsConnector;
use native_tls::TlsStream;
use serde::Serialize;
use std::net::TcpStream;
use std::net::ToSocketAddrs;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

/// TCP 建连超时时间（秒）
const CONNECT_TIMEOUT_SECS: u64 = 20;

/// IMAP 单次读写超时时间（秒）
const IO_TIMEOUT_SECS: u64 = 60;

/// 单批拉取的最大邮件数（控制解析峰值内存）
const FETCH_BATCH_SIZE: usize = 8;

/// 列表摘要最大字符数
pub(crate) const SNIPPET_MAX_CHARS: usize = 140;

/// 单封邮件正文缓存最大字符数（避免 SQLite 膨胀）
const BODY_MAX_CHARS: usize = 400_000;

/// 含内嵌图片的 HTML 正文最大字符数（data URL 体积较大，单独放宽上限）
const HTML_MAX_CHARS: usize = 3_000_000;

/// 单张内嵌图片原始字节上限
pub(crate) const INLINE_IMAGE_MAX_BYTES: usize = 2 * 1024 * 1024;

/// 单封邮件内嵌图片原始字节总预算（避免正文缓存与渲染内存膨胀）
pub(crate) const INLINE_IMAGE_TOTAL_BYTES: usize = 3 * 1024 * 1024;

/// 邮件列表摘要缺失时的占位主题
const EMPTY_SUBJECT: &str = "(无主题)";

/// IMAP 连接目标参数（全部为非敏感公开信息）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImapTarget {
    /// 服务商标识（`qq` / `163` / `enterprise` / `gmail`）
    pub provider: String,
    /// 邮箱地址（OAuth2 认证时作为 XOAUTH2 用户标识）
    pub email: String,
    /// IMAP 登录账号（通常与邮箱地址一致）
    pub username: String,
    /// IMAP 主机
    pub host: String,
    /// IMAP 端口
    pub port: u16,
    /// 加密方式
    pub tls_mode: TlsMode,
}

/// IMAP 认证凭据：应用专用密码、SASL PLAIN 或 OAuth2 Access Token
pub enum ImapAuth {
    /// 标准 IMAP LOGIN 认证（QQ/163/企业邮箱与 Gmail 应用专用密码）
    Password(String),
    /// SASL PLAIN 认证（部分 Exchange 部署拒绝 LOGIN 时作为兜底）
    Plain(String),
    /// Gmail XOAUTH2 SASL 认证（Bearer Access Token）
    OAuth2Bearer(String),
}

impl ImapAuth {
    /// 构造密码认证凭据
    pub fn password(password: impl Into<String>) -> Self {
        Self::Password(password.into())
    }

    /// 构造 SASL PLAIN 认证凭据
    pub fn plain(password: impl Into<String>) -> Self {
        Self::Plain(password.into())
    }

    /// 构造 OAuth2 Bearer 认证凭据
    pub fn oauth2(access_token: impl Into<String>) -> Self {
        Self::OAuth2Bearer(access_token.into())
    }
}

impl std::fmt::Debug for ImapAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let kind = match self {
            Self::Password(_) => "Password",
            Self::Plain(_) => "Plain",
            Self::OAuth2Bearer(_) => "OAuth2Bearer",
        };
        f.debug_tuple(kind).field(&"<REDACTED>").finish()
    }
}

/// 从 IMAP 拉取到的邮件头元数据（不含正文）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchedMessage {
    pub uid: u32,
    pub message_id: Option<String>,
    pub subject: String,
    pub sender: String,
    pub recipients: String,
    pub snippet: String,
    pub date_ts: i64,
    pub date_display: String,
    pub seen: bool,
}

/// 邮件正文（纯文本与 HTML 可能并存）
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FetchedBody {
    pub text: Option<String>,
    pub html: Option<String>,
}

impl FetchedBody {
    /// 判断正文是否为空（两者皆无内容）
    pub fn is_empty(&self) -> bool {
        self.text.is_none() && self.html.is_none()
    }
}

/// XOAUTH2 SASL 认证器：每轮握手都返回同一份初始响应载荷
pub struct Xoauth2Authenticator {
    payload: Vec<u8>,
}

impl Xoauth2Authenticator {
    /// 按邮箱地址与 Access Token 构造认证器
    pub fn new(email: &str, access_token: &str) -> Self {
        Self {
            payload: xoauth2_payload(email, access_token),
        }
    }
}

impl Authenticator for Xoauth2Authenticator {
    type Response = Vec<u8>;

    /// 返回未做 base64 编码的原始 XOAUTH2 载荷，由 imap 客户端统一编码后发送
    fn process(&self, _challenge: &[u8]) -> Self::Response {
        self.payload.clone()
    }
}

/// 构造 XOAUTH2 初始响应载荷：`user=<email>\x01auth=Bearer <token>\x01\x01`
pub fn xoauth2_payload(email: &str, access_token: &str) -> Vec<u8> {
    format!("user={email}\u{1}auth=Bearer {access_token}\u{1}\u{1}").into_bytes()
}

/// SASL PLAIN 认证器：部分 Exchange 部署不接受 IMAP LOGIN，改用 PLAIN 兜底
pub struct PlainAuthenticator {
    payload: Vec<u8>,
}

impl PlainAuthenticator {
    /// 按登录账号与密码构造认证器
    pub fn new(username: &str, password: &str) -> Self {
        Self {
            payload: sasl_plain_payload(username, password),
        }
    }
}

impl Authenticator for PlainAuthenticator {
    type Response = Vec<u8>;

    /// 返回未做 base64 编码的原始 PLAIN 载荷，由 imap 客户端统一编码后发送
    fn process(&self, _challenge: &[u8]) -> Self::Response {
        self.payload.clone()
    }
}

/// 构造 SASL PLAIN 初始响应载荷：`\x00<username>\x00<password>`（授权身份留空）
pub fn sasl_plain_payload(username: &str, password: &str) -> Vec<u8> {
    format!("\u{0}{username}\u{0}{password}").into_bytes()
}

/// 会话执行失败信息：区分「服务器拒绝凭据」与其它错误，供认证机制兜底判定
#[derive(Debug)]
struct SessionFailure {
    message: String,
    auth_rejected: bool,
}

impl SessionFailure {
    /// 传输、协议或业务层错误（不触发认证机制重试）
    fn other(message: String) -> Self {
        Self {
            message,
            auth_rejected: false,
        }
    }

    /// 认证被服务端拒绝（可尝试换用其它 SASL 机制）
    fn login(context: &str, err: &imap::Error) -> Self {
        Self {
            message: format!("{context}: {err}"),
            auth_rejected: is_auth_rejection(err),
        }
    }
}

/// 判断 IMAP 错误是否属于「服务器拒绝凭据」：仅 `NO` / `BAD` 响应才值得换机制重试，
/// 网络中断、TLS 失败与解析错误都不应重复消耗连接。
fn is_auth_rejection(err: &imap::Error) -> bool {
    matches!(err, imap::Error::No(_) | imap::Error::Bad(_))
}

/// 建连后的 IMAP 客户端类型（SSL 与 STARTTLS 最终统一为 TLS 流）
type MailClient = Client<TlsStream<TcpStream>>;

/// 建连后的已登录会话类型
type MailSession = Session<TlsStream<TcpStream>>;

/// 构建系统原生 TLS 连接器（Windows 走 SChannel，无 OpenSSL 编译依赖）
///
/// 必须显式把最低协议限制为 TLS 1.0：native-tls 默认启用「SSLv3 + TLS1.0~1.3」掩码，
/// 该掩码在 Windows 11 上会让 SChannel 直接以 SEC_E_ALGORITHM_MISMATCH 拒绝协商；
/// 同时企业内网仍在运行的 Exchange 2010 等服务端只支持 TLS 1.0，因此排除 SSLv3
/// 并保留 TLS 1.0~1.3，既修掉默认掩码缺陷又能连上旧版企业邮箱。
pub(crate) fn build_tls_connector() -> Result<TlsConnector, String> {
    build_tls_connector_with_options(false)
}

/// 按需放开「证书域名与主机名匹配」校验（保留 CA 链与有效期校验，兼容企业内网别名主机）
pub(crate) fn build_tls_connector_with_options(
    accept_invalid_hostnames: bool,
) -> Result<TlsConnector, String> {
    TlsConnector::builder()
        .min_protocol_version(Some(min_tls_protocol()))
        .danger_accept_invalid_hostnames(accept_invalid_hostnames)
        .build()
        .map_err(|err| format!("初始化系统 TLS 失败: {err}"))
}

/// 连接器最低 TLS 协议版本：排除 SSLv3，同时兼容仅支持 TLS 1.0 的旧版企业邮箱
fn min_tls_protocol() -> Protocol {
    Protocol::Tlsv10
}

/// 建立带超时约束的 TCP 连接
fn open_tcp(host: &str, port: u16) -> Result<TcpStream, String> {
    let address = (host, port)
        .to_socket_addrs()
        .map_err(|err| format!("解析 IMAP 主机 {host}:{port} 失败: {err}"))?
        .next()
        .ok_or_else(|| format!("无法解析 IMAP 主机 {host}"))?;
    let stream = TcpStream::connect_timeout(&address, Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .map_err(|err| format!("连接 {host}:{port} 失败: {err}"))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(IO_TIMEOUT_SECS)))
        .map_err(|err| format!("设置 IMAP 读取超时失败: {err}"))?;
    stream
        .set_write_timeout(Some(Duration::from_secs(IO_TIMEOUT_SECS)))
        .map_err(|err| format!("设置 IMAP 写入超时失败: {err}"))?;
    Ok(stream)
}

/// 建立 IMAP 连接：返回客户端与「服务端问候是否已读取」标记
fn connect(target: &ImapTarget) -> Result<(MailClient, bool), String> {
    let connector = build_tls_connector()?;
    match target.tls_mode {
        TlsMode::Ssl => {
            let tcp = open_tcp(&target.host, target.port)?;
            let tls = connector
                .connect(&target.host, tcp)
                .map_err(|err| format!("TLS 握手失败（{}:{}）: {err}", target.host, target.port))?;
            Ok((Client::new(tls), false))
        }
        TlsMode::StartTls => {
            let tcp = open_tcp(&target.host, target.port)?;
            let mut client = Client::new(tcp);
            client
                .read_greeting()
                .map_err(|err| format!("读取 IMAP 问候失败: {err}"))?;
            let upgraded = client
                .secure(&target.host, &connector)
                .map_err(|err| format!("STARTTLS 升级失败: {err}"))?;
            Ok((upgraded, true))
        }
    }
}

/// 执行一次完整会话：LOGIN / PLAIN / XOAUTH2 认证、业务操作与登出
fn run_session<R>(
    mut client: MailClient,
    greeting_read: bool,
    target: &ImapTarget,
    auth: &ImapAuth,
    work: &dyn Fn(&mut MailSession) -> Result<R, String>,
) -> Result<R, SessionFailure> {
    if !greeting_read {
        client
            .read_greeting()
            .map_err(|err| SessionFailure::other(format!("读取 IMAP 问候失败: {err}")))?;
    }

    let mut session = match auth {
        ImapAuth::Password(password) => client
            .login(&target.username, password)
            .map_err(|(err, _)| SessionFailure::login("IMAP LOGIN 失败", &err))?,
        ImapAuth::Plain(password) => client
            .authenticate(
                "PLAIN",
                &PlainAuthenticator::new(&target.username, password),
            )
            .map_err(|(err, _)| SessionFailure::login("AUTHENTICATE PLAIN 失败", &err))?,
        ImapAuth::OAuth2Bearer(access_token) => client
            .authenticate(
                "XOAUTH2",
                &Xoauth2Authenticator::new(&target.email, access_token),
            )
            .map_err(|(err, _)| SessionFailure::login("XOAUTH2 认证失败", &err))?,
    };

    // 腾讯 QQ 与网易 163/126 要求客户端「登录成功后立即」声明身份（RFC 2971 ID）：
    // 网易缺失时会在 SELECT 处以 "Unsafe Login" 阻断。声明采用尽力而为策略——
    // 个别服务端对已认证态 ID 的响应不规范，此处失败不中断会话，
    // 真正被拦截时由后续 SELECT 错误与对应服务商提示共同定位。
    if preset_for(&target.provider).send_imap_id {
        let _ = session.run_command_and_check_ok(build_imap_id_command());
    }

    let result = work(&mut session).map_err(SessionFailure::other);
    let _ = session.logout();
    result
}

/// 建连并执行一次会话（失败信息保留「是否认证被拒」标记）
fn connect_and_run<R>(
    target: &ImapTarget,
    auth: &ImapAuth,
    work: &dyn Fn(&mut MailSession) -> Result<R, String>,
) -> Result<R, SessionFailure> {
    let (client, greeting_read) = connect(target).map_err(SessionFailure::other)?;
    run_session(client, greeting_read, target, auth, work)
}

/// 带认证兜底地执行会话：
/// 密码类凭据先走标准 `LOGIN`，若被服务端以 NO/BAD 拒绝（Exchange 常见）
/// 则自动改用 `AUTHENTICATE PLAIN` 重连重试一次，网络类错误不重试。
fn run_with_auth<R>(
    target: &ImapTarget,
    auth: &ImapAuth,
    work: &dyn Fn(&mut MailSession) -> Result<R, String>,
) -> Result<R, String> {
    let failure = match connect_and_run(target, auth, work) {
        Ok(value) => return Ok(value),
        Err(failure) => failure,
    };
    // 仅当服务商广告 AUTH=PLAIN（QQ/企业邮箱/Gmail）且「标准 LOGIN 被拒」时才改用 PLAIN；
    // 网易 163 只广告 AUTH=XOAUTH2，重试 PLAIN 无意义，因此直接返回原始错误。
    if !preset_for(&target.provider).supports_plain_auth {
        return Err(failure.message);
    }
    let password = match auth {
        ImapAuth::Password(password) if failure.auth_rejected => password,
        _ => return Err(failure.message),
    };

    match connect_and_run(target, &ImapAuth::Plain(password.clone()), work) {
        Ok(value) => Ok(value),
        Err(retry) => Err(format!(
            "{}；已自动改用 AUTHENTICATE PLAIN 重试，仍失败: {}",
            failure.message, retry.message
        )),
    }
}

/// 测试 IMAP 连接：返回收件箱邮件总数说明
pub fn test_connection(target: &ImapTarget, auth: &ImapAuth) -> Result<String, String> {
    run_with_auth(target, auth, &|session| {
        let mailbox = session
            .select("INBOX")
            .map_err(|err| format!("打开收件箱失败: {err}"))?;
        Ok(format!("IMAP 连接成功，收件箱共 {} 封邮件", mailbox.exists))
    })
}

/// 拉取指定文件夹（`inbox` / `sent`）最近 `limit` 封邮件头元数据（按时间倒序）
pub fn fetch_recent_in_folder(
    target: &ImapTarget,
    auth: &ImapAuth,
    folder: &str,
    limit: u32,
) -> Result<Vec<FetchedMessage>, String> {
    let want_sent = folder.trim().eq_ignore_ascii_case("sent");
    run_with_auth(target, auth, &|session| {
        let mailbox = if want_sent {
            resolve_sent_folder(session)?
        } else {
            "INBOX".to_string()
        };
        fetch_recent_in_session(session, &mailbox, limit as usize)
    })
}

/// 拉取收件箱最近 `limit` 封邮件头元数据（按时间倒序）
pub fn fetch_recent(
    target: &ImapTarget,
    auth: &ImapAuth,
    limit: u32,
) -> Result<Vec<FetchedMessage>, String> {
    fetch_recent_in_folder(target, auth, "inbox", limit)
}

/// 按文件夹与 UID 拉取单封邮件正文（纯文本与 HTML）
pub fn fetch_body_in_folder(
    target: &ImapTarget,
    auth: &ImapAuth,
    folder: &str,
    uid: u32,
) -> Result<FetchedBody, String> {
    let want_sent = folder.trim().eq_ignore_ascii_case("sent");
    run_with_auth(target, auth, &|session| {
        let mailbox = if want_sent {
            resolve_sent_folder(session)?
        } else {
            "INBOX".to_string()
        };
        fetch_body_in_session(session, &mailbox, uid)
    })
}

/// 按 UID 拉取收件箱单封邮件正文（纯文本与 HTML）
pub fn fetch_body(target: &ImapTarget, auth: &ImapAuth, uid: u32) -> Result<FetchedBody, String> {
    fetch_body_in_folder(target, auth, "inbox", uid)
}

/// 同步指定文件夹单封邮件的 `\Seen` 标记到 IMAP 服务器
pub fn store_seen_in_folder(
    target: &ImapTarget,
    auth: &ImapAuth,
    folder: &str,
    uid: u32,
    seen: bool,
) -> Result<(), String> {
    let want_sent = folder.trim().eq_ignore_ascii_case("sent");
    run_with_auth(target, auth, &|session| {
        let mailbox = if want_sent {
            resolve_sent_folder(session)?
        } else {
            "INBOX".to_string()
        };
        store_seen_in_session(session, &mailbox, uid, seen)
    })
}

/// 同步收件箱单封邮件的 `\Seen` 标记到 IMAP 服务器
pub fn store_seen(
    target: &ImapTarget,
    auth: &ImapAuth,
    uid: u32,
    seen: bool,
) -> Result<(), String> {
    store_seen_in_folder(target, auth, "inbox", uid, seen)
}

/// 把已发出的原始邮件追加到服务器「已发送」文件夹，返回实际使用的文件夹名
pub fn append_to_sent(target: &ImapTarget, auth: &ImapAuth, raw: &[u8]) -> Result<String, String> {
    run_with_auth(target, auth, &|session| {
        let folder = resolve_sent_folder(session)?;
        session
            .append_with_flags(&folder, raw, &[Flag::Seen])
            .map_err(|err| format!("写入「已发送」失败（{folder}）: {err}"))?;
        Ok(folder)
    })
}

/// 优先按 `\Sent` 特殊用途标记识别文件夹，其次按名称兜底
fn resolve_sent_folder(session: &mut MailSession) -> Result<String, String> {
    let names = session
        .list(Some(""), Some("*"))
        .map_err(|err| format!("列出邮箱文件夹失败: {err}"))?;
    let by_attribute = names.iter().find(|name| {
        name.attributes()
            .iter()
            .any(|attribute| matches!(attribute, NameAttribute::Custom(value) if value.eq_ignore_ascii_case("\\Sent")))
    });
    by_attribute
        .or_else(|| names.iter().find(|name| is_sent_folder_name(name.name())))
        .map(|name| name.name().to_string())
        .ok_or_else(|| "未能识别「已发送」文件夹，可先在网页端确认文件夹名称".to_string())
}

/// 文件夹名兜底匹配（部分 Exchange 不返回 `\Sent` 标记）
fn is_sent_folder_name(name: &str) -> bool {
    let lowered = name.to_ascii_lowercase();
    lowered.contains("sent") || name.contains("已发送")
}

/// 在已登录会话的指定文件夹中按 UID 倒序拉取最近若干封邮件（分批拉取控制内存）
fn fetch_recent_in_session(
    session: &mut MailSession,
    mailbox: &str,
    limit: usize,
) -> Result<Vec<FetchedMessage>, String> {
    session
        .select(mailbox)
        .map_err(|err| format!("打开邮箱文件夹（{mailbox}）失败: {err}"))?;

    let mut uids: Vec<u32> = session
        .uid_search("ALL")
        .map_err(|err| format!("查询文件夹（{mailbox}）邮件 UID 失败: {err}"))?
        .into_iter()
        .collect();
    if uids.is_empty() {
        return Ok(Vec::new());
    }
    uids.sort_unstable();

    let take = limit.clamp(1, uids.len());
    let selected = &uids[uids.len() - take..];
    let mut messages: Vec<FetchedMessage> = Vec::with_capacity(take);

    for chunk in selected.chunks(FETCH_BATCH_SIZE) {
        let uid_set = chunk
            .iter()
            .map(u32::to_string)
            .collect::<Vec<String>>()
            .join(",");
        let fetches = session
            .uid_fetch(uid_set.as_str(), "(UID FLAGS BODY.PEEK[])")
            .map_err(|err| format!("拉取邮件内容失败: {err}"))?;
        for fetch in fetches.iter() {
            let Some(uid) = fetch.uid else {
                continue;
            };
            let seen = fetch.flags().iter().any(|flag| matches!(flag, Flag::Seen));
            if let Some(raw) = fetch.body() {
                messages.push(parse_raw_message(uid, raw, seen));
            }
        }
    }

    messages.sort_by(|left, right| {
        right
            .date_ts
            .cmp(&left.date_ts)
            .then_with(|| right.uid.cmp(&left.uid))
    });
    Ok(messages)
}

/// 在已登录会话的指定文件夹中按 UID 拉取正文
fn fetch_body_in_session(
    session: &mut MailSession,
    mailbox: &str,
    uid: u32,
) -> Result<FetchedBody, String> {
    session
        .select(mailbox)
        .map_err(|err| format!("打开邮箱文件夹（{mailbox}）失败: {err}"))?;
    let fetches = session
        .uid_fetch(uid.to_string().as_str(), "(UID BODY.PEEK[])")
        .map_err(|err| format!("拉取邮件正文失败: {err}"))?;
    let raw = fetches
        .iter()
        .find_map(|fetch| fetch.body())
        .ok_or_else(|| "未获取到邮件正文内容".to_string())?;
    Ok(parse_body(raw))
}

/// 在已登录会话的指定文件夹中设置或清除 `\Seen` 标记
fn store_seen_in_session(
    session: &mut MailSession,
    mailbox: &str,
    uid: u32,
    seen: bool,
) -> Result<(), String> {
    session
        .select(mailbox)
        .map_err(|err| format!("打开邮箱文件夹（{mailbox}）失败: {err}"))?;
    let query = if seen {
        "+FLAGS (\\Seen)"
    } else {
        "-FLAGS (\\Seen)"
    };
    session
        .uid_store(uid.to_string().as_str(), query)
        .map_err(|err| format!("同步邮件已读状态失败: {err}"))?;
    Ok(())
}

/// 解析单封原始邮件为列表元数据（主题、收发件人、摘要、时间与已读状态）
pub fn parse_raw_message(uid: u32, raw: &[u8], seen: bool) -> FetchedMessage {
    let Some(message) = MessageParser::new().parse(raw) else {
        let (date_ts, date_display) = current_timestamp();
        return FetchedMessage {
            uid,
            message_id: None,
            subject: EMPTY_SUBJECT.to_string(),
            sender: String::new(),
            recipients: String::new(),
            snippet: String::new(),
            date_ts,
            date_display,
            seen,
        };
    };

    let subject = message
        .subject()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(EMPTY_SUBJECT)
        .to_string();
    let (date_ts, date_display) = message
        .date()
        .filter(DateTime::is_valid)
        .map(|date| (date.to_timestamp(), format_datetime(&date)))
        .unwrap_or_else(current_timestamp);

    FetchedMessage {
        uid,
        message_id: message.message_id().map(str::to_string),
        subject,
        sender: format_address_list(message.from()),
        recipients: format_address_list(message.to()),
        snippet: build_snippet(&message),
        date_ts,
        date_display,
        seen,
    }
}

/// 解析单封原始邮件正文：仅取原生 text/plain 与 text/html 正文，
/// 避免 mail-parser 按 RFC 8621 在缺失版本时互相转换导致同一内容重复渲染
pub fn parse_body(raw: &[u8]) -> FetchedBody {
    let Some(message) = MessageParser::new().parse(raw) else {
        return FetchedBody::default();
    };

    let text = first_native_text(&message).map(|body| truncate_chars(&body, BODY_MAX_CHARS));
    let html = first_native_html(&message).map(|body| {
        // 内嵌图片（cid:）在离线阅读时无法解析，就地转成 data URL 供沙箱只读渲染
        let inlined = inline_cid_images(&body, &message);
        truncate_chars(&inlined, HTML_MAX_CHARS)
    });
    if text.is_none() && html.is_none() {
        // 既无原生纯文本也无原生 HTML 时，回退至解析器转换后的纯文本
        let fallback = message
            .text_bodies()
            .find(|body| !body.trim().is_empty())
            .map(|body| truncate_chars(&body, BODY_MAX_CHARS));
        return FetchedBody {
            text: fallback,
            html: None,
        };
    }
    FetchedBody { text, html }
}

/// 将 HTML 中的 `cid:` 内嵌图片引用替换为 `data:` URL（受单图与总预算限制）
fn inline_cid_images(html: &str, message: &Message<'_>) -> String {
    let mut replacements: Vec<(String, String)> = Vec::new();
    let mut budget = INLINE_IMAGE_TOTAL_BYTES;

    for part in message.parts() {
        let Some(content_id) = part
            .content_id()
            .map(str::trim)
            .map(|value| value.trim_matches(['<', '>']))
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        let Some(content_type) = part.content_type() else {
            continue;
        };
        if !content_type.ctype().eq_ignore_ascii_case("image") {
            continue;
        }
        let subtype = content_type.subtype().unwrap_or("png");
        let bytes = part.decoded();
        if bytes.is_empty() || bytes.len() > INLINE_IMAGE_MAX_BYTES || bytes.len() > budget {
            continue;
        }
        budget -= bytes.len();
        let data_url = format!(
            "data:image/{subtype};base64,{}",
            BASE64_STANDARD.encode(bytes.as_ref())
        );
        replacements.push((content_id.to_string(), data_url));
    }

    if replacements.is_empty() {
        return html.to_string();
    }

    replace_cid_urls(html, &replacements)
}

/// 将 HTML 中的 `cid:` 引用批量替换为 `data:` URL（IMAP 与 Exchange EWS 共用）
pub(crate) fn replace_cid_urls(html: &str, replacements: &[(String, String)]) -> String {
    let mut output = html.to_string();
    for (content_id, data_url) in replacements {
        output = output.replace(&format!("cid:{content_id}"), data_url);
        output = output.replace(&format!("cid:<{content_id}>"), data_url);
        // 少数客户端会把 Content-ID 中的 @ 做百分号编码
        let encoded = content_id.replace('@', "%40");
        if encoded != *content_id {
            output = output.replace(&format!("cid:{encoded}"), data_url);
        }
    }
    output
}

/// 提取原生纯文本正文（不含由 HTML 转换而来的替身）
fn first_native_text(message: &Message<'_>) -> Option<String> {
    message
        .text_body()
        .filter(|part| matches!(part.kind(), PartKind::Text))
        .filter_map(|part| part.text())
        .find(|body| !body.trim().is_empty())
        .map(|body| body.into_owned())
}

/// 提取原生 HTML 正文（不含由纯文本转换而来的替身）
fn first_native_html(message: &Message<'_>) -> Option<String> {
    message
        .html_body()
        .filter(|part| matches!(part.kind(), PartKind::Html))
        .filter_map(|part| part.text())
        .find(|body| !body.trim().is_empty())
        .map(|body| body.into_owned())
}

/// 构造列表摘要：优先解析器给出的纯文本（含 HTML 转换结果），否则剥离 HTML 标签
fn build_snippet(message: &Message<'_>) -> String {
    let source = message
        .text_bodies()
        .find(|body| !body.trim().is_empty())
        .map(|body| body.into_owned())
        .or_else(|| first_native_html(message).map(|html| strip_html_tags(&html)))
        .unwrap_or_default();
    truncate_chars(&normalize_whitespace(&source), SNIPPET_MAX_CHARS)
}

/// 将 HTML 片段粗粒度剥离为纯文本（仅用于列表摘要，不参与正文渲染）
pub(crate) fn strip_html_tags(html: &str) -> String {
    let mut output = String::with_capacity(html.len());
    let mut inside_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => inside_tag = true,
            '>' => {
                inside_tag = false;
                output.push(' ');
            }
            _ if !inside_tag => output.push(ch),
            _ => {}
        }
    }
    output
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
}

/// 压缩空白字符为单空格（摘要与标题展示前统一整形）
pub(crate) fn normalize_whitespace(value: &str) -> String {
    value.split_whitespace().collect::<Vec<&str>>().join(" ")
}

/// 按字符数截断（避免按字节截断破坏中文）
pub(crate) fn truncate_chars(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_string();
    }
    let mut truncated: String = value.chars().take(max_chars).collect();
    truncated.push('…');
    truncated
}

/// 格式化地址列表为 `姓名 <地址>` 形式并以逗号分隔
fn format_address_list(list: Option<AddressList<'_>>) -> String {
    let Some(list) = list else {
        return String::new();
    };
    let mut parts: Vec<String> = Vec::new();
    for mailbox in list.mailboxes() {
        let name = mailbox.name().unwrap_or("").trim();
        let address = mailbox.address().unwrap_or("").trim();
        match (name.is_empty(), address.is_empty()) {
            (false, false) => parts.push(format!("{name} <{address}>")),
            (false, true) => parts.push(name.to_string()),
            (true, false) => parts.push(address.to_string()),
            (true, true) => {}
        }
    }
    parts.join(", ")
}

/// 将邮件时间格式化为 `YYYY-MM-DD HH:MM` 展示串
fn format_datetime(date: &DateTime) -> String {
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}",
        date.year, date.month, date.day, date.hour, date.minute
    )
}

/// 读取当前本地时间戳与其展示串（邮件缺失 Date 头时的兜底）
fn current_timestamp() -> (i64, String) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let date = DateTime::from_timestamp(now);
    (now, format_datetime(&date))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::presets::CLIENT_ID_NAME;

    /// 构造一封 UTF-8 编码的 multipart/alternative 邮件（纯文本 + HTML 双正文）
    fn multipart_fixture() -> Vec<u8> {
        let raw = "From: =?UTF-8?B?5byg5LiJ?= <zhangsan@example.com>\r\n\
To: 李四 <lisi@example.com>\r\n\
Subject: =?UTF-8?B?5rWL6K+V6YKu5Lu2?=\r\n\
Date: Tue, 02 Dec 2026 16:45:00 +0800\r\n\
Message-ID: <abc123@example.com>\r\n\
MIME-Version: 1.0\r\n\
Content-Type: multipart/alternative; boundary=\"BOUND-1\"\r\n\
\r\n\
--BOUND-1\r\n\
Content-Type: text/plain; charset=utf-8\r\n\
Content-Transfer-Encoding: base64\r\n\
\r\n\
6L+Z5piv57qv5paH5pys5q2j5paH44CCDQrnrKzkuozooYzlhoXlrrnjgII=\r\n\
--BOUND-1\r\n\
Content-Type: text/html; charset=utf-8\r\n\
Content-Transfer-Encoding: base64\r\n\
\r\n\
PGh0bWw+PGJvZHk+PHA+SFRNTCDmraPmlofmrrXokL08L3A+PC9ib2R5PjwvaHRtbD4=\r\n\
--BOUND-1--\r\n";
        raw.as_bytes().to_vec()
    }

    #[test]
    fn rfc2971_id_handshake_targets_tencent_and_netease_presets() {
        // 腾讯 QQ 与网易 163 均广告 ID 能力，登录后声明身份；Gmail/Exchange 不发送
        assert!(preset_for("163").send_imap_id);
        assert!(preset_for("qq").send_imap_id);
        assert!(!preset_for("gmail").send_imap_id);
        assert!(!preset_for("enterprise").send_imap_id);

        let command = build_imap_id_command();
        assert!(command.starts_with("ID (\"name\" \""));
        assert!(command.contains(CLIENT_ID_NAME));
    }

    #[test]
    fn tls_connector_excludes_ssl3_and_allows_legacy_tls10_servers() {
        // native-tls 默认掩码含 SSLv3，Windows 11 上会被 SChannel 以
        // SEC_E_ALGORITHM_MISMATCH 直接拒绝，因此最低版本必须是 TLS 1.0
        assert!(matches!(min_tls_protocol(), Protocol::Tlsv10));
        assert!(build_tls_connector().is_ok());
    }

    #[test]
    fn xoauth2_payload_matches_sasl_initial_response_layout() {
        let payload = xoauth2_payload("user@gmail.com", "ya29.token-value");
        assert_eq!(
            payload,
            b"user=user@gmail.com\x01auth=Bearer ya29.token-value\x01\x01".to_vec()
        );

        let authenticator = Xoauth2Authenticator::new("user@gmail.com", "ya29.token-value");
        // 服务端挑战内容不影响客户端固定返回的初始响应
        assert_eq!(authenticator.process(b""), payload);
        assert_eq!(authenticator.process(b"challenge"), payload);
    }

    #[test]
    fn sasl_plain_payload_matches_rfc4616_layout() {
        let payload = sasl_plain_payload("103955@example.com", "mail-password");
        assert_eq!(payload, b"\x00103955@example.com\x00mail-password".to_vec());

        let authenticator = PlainAuthenticator::new("103955@example.com", "mail-password");
        assert_eq!(authenticator.process(b""), payload);
        assert_eq!(authenticator.process(b"challenge"), payload);
    }

    #[test]
    fn classifies_auth_rejection_errors_for_plain_fallback() {
        // 服务端 NO / BAD 才算拒绝凭据，值得换 PLAIN 重试
        assert!(is_auth_rejection(&imap::Error::No(
            "LOGIN failed.".to_string()
        )));
        assert!(is_auth_rejection(&imap::Error::Bad(
            "unknown command".to_string()
        )));
        // 网络中断与 TLS 失败不应重复消耗连接
        assert!(!is_auth_rejection(&imap::Error::ConnectionLost));
        assert!(!is_auth_rejection(&imap::Error::Io(std::io::Error::other(
            "connection reset"
        ))));
    }

    #[test]
    fn imap_auth_debug_output_is_redacted() {
        let password_auth = ImapAuth::password("S3cr3t-IMAP-code");
        let plain_auth = ImapAuth::plain("S3cr3t-IMAP-code");
        let oauth_auth = ImapAuth::oauth2("ya29.secret-access-token");
        let password_debug = format!("{password_auth:?}");
        let plain_debug = format!("{plain_auth:?}");
        let oauth_debug = format!("{oauth_auth:?}");
        assert!(!password_debug.contains("S3cr3t-IMAP-code"));
        assert!(!plain_debug.contains("S3cr3t-IMAP-code"));
        assert!(!oauth_debug.contains("ya29.secret-access-token"));
        assert!(password_debug.contains("<REDACTED>"));
        assert!(plain_debug.contains("<REDACTED>"));
        assert!(oauth_debug.contains("<REDACTED>"));
    }

    #[test]
    fn parses_multipart_message_with_chinese_headers_and_dual_bodies() {
        let raw = multipart_fixture();
        let parsed = parse_raw_message(42, &raw, true);

        assert_eq!(parsed.uid, 42);
        assert_eq!(parsed.subject, "测试邮件");
        assert_eq!(parsed.sender, "张三 <zhangsan@example.com>");
        assert_eq!(parsed.recipients, "李四 <lisi@example.com>");
        // mail-parser 返回的 Message-ID 已剥离尖括号
        assert_eq!(parsed.message_id.as_deref(), Some("abc123@example.com"));
        assert!(parsed.seen);
        // 2026-12-02 16:45:00 +0800 => 2026-12-02 08:45:00 UTC
        assert_eq!(parsed.date_display, "2026-12-02 16:45");
        assert!(parsed.snippet.contains("这是纯文本正文"));
        assert!(!parsed.snippet.contains("<p>"));

        let body = parse_body(&raw);
        assert!(body
            .text
            .as_deref()
            .unwrap_or_default()
            .contains("第二行内容"));
        assert!(body
            .html
            .as_deref()
            .unwrap_or_default()
            .contains("<p>HTML 正文段落</p>"));
        assert!(!body.is_empty());
    }

    #[test]
    fn decodes_gbk_encoded_plain_text_body() {
        // 中文测试 的 GBK 编码字节：D6 D0 CE C4 B2 E2 CA D4
        let raw = b"From: user@example.com\r\n\
Subject: gbk body\r\n\
Date: Tue, 02 Dec 2026 10:00:00 +0800\r\n\
MIME-Version: 1.0\r\n\
Content-Type: text/plain; charset=gbk\r\n\
Content-Transfer-Encoding: 8bit\r\n\
\r\n\
\xD6\xD0\xCE\xC4\xB2\xE2\xCA\xD4\r\n"
            .to_vec();

        let body = parse_body(&raw);
        assert_eq!(
            body.text.as_deref().map(str::trim),
            Some("中文测试"),
            "GBK 正文必须按 charset 正确解码为 UTF-8"
        );
        assert!(body.html.is_none());

        let parsed = parse_raw_message(7, &raw, false);
        assert_eq!(parsed.snippet, "中文测试");
    }

    #[test]
    fn html_only_message_snippet_strips_markup_and_truncates() {
        let long_text = "内容".repeat(120);
        let raw = format!(
            "From: notify@example.com\r\n\
Subject: html only\r\n\
MIME-Version: 1.0\r\n\
Content-Type: text/html; charset=utf-8\r\n\
\r\n\
<html><body><p>{long_text}</p></body></html>\r\n"
        );

        let parsed = parse_raw_message(9, raw.as_bytes(), false);
        assert!(!parsed.snippet.contains('<'));
        assert!(!parsed.snippet.contains("内容</p>"));
        assert!(parsed.snippet.starts_with("内容"));
        assert!(parsed.snippet.chars().count() <= SNIPPET_MAX_CHARS + 1);
    }

    #[test]
    fn resolves_inline_cid_images_into_data_urls() {
        // 1x1 透明 PNG（base64）
        let png_b64 =
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        let raw = format!(
            "From: notice@example.com\r\n\
Subject: 内嵌图片\r\n\
MIME-Version: 1.0\r\n\
Content-Type: multipart/related; boundary=\"REL-1\"\r\n\
\r\n\
--REL-1\r\n\
Content-Type: text/html; charset=utf-8\r\n\
\r\n\
<html><body><p>提交流程</p><img src=\"cid:logo1@local\"><img src=\"cid:missing@local\"></body></html>\r\n\
--REL-1\r\n\
Content-Type: image/png; name=\"logo.png\"\r\n\
Content-Transfer-Encoding: base64\r\n\
Content-ID: <logo1@local>\r\n\
\r\n\
{png_b64}\r\n\
--REL-1--\r\n"
        );

        let body = parse_body(raw.as_bytes());
        let html = body.html.as_deref().expect("HTML 正文应存在");
        assert!(html.contains("data:image/png;base64,"));
        assert!(html.contains(png_b64));
        // 已解析的内嵌图片引用必须被替换，未命中 cid 原样保留
        assert!(!html.contains("cid:logo1@local"));
        assert!(html.contains("cid:missing@local"));
        assert!(html.contains("提交流程"));
    }

    #[test]
    fn malformed_message_falls_back_to_placeholder_subject() {
        let parsed = parse_raw_message(3, b"\x00\x01 not a mail", false);
        assert_eq!(parsed.subject, EMPTY_SUBJECT);
        assert!(!parsed.seen);
        assert!(!parsed.date_display.is_empty());
    }

    #[test]
    fn normalizes_whitespace_and_truncates_by_chars() {
        assert_eq!(
            normalize_whitespace("  第一行\r\n\t第二行  "),
            "第一行 第二行"
        );
        assert_eq!(truncate_chars("中文", 10), "中文");
        assert_eq!(truncate_chars("中文字符", 3), "中文字…");
    }
}
