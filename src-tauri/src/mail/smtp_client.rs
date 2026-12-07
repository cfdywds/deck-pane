// SMTP 发送通道：连接、隐式 TLS / STARTTLS、AUTH PLAIN 与 AUTH NTLM、信封与 DATA。
//
// 与 IMAP 一致采用「每账号短连接」策略：连接、认证、投递、登出在同一个阻塞任务内完成，
// 超时与 TLS 下限复用 mail::imap_client 的实现（企业 Exchange 仅支持 TLS 1.0）。
// 认证机制按服务商能力选择：QQ / 163 / Gmail 走 PLAIN，企业 Exchange 只广告 NTLM。

use crate::mail::imap_client::build_tls_connector;
use crate::mail::ntlm::NtlmIdentity;
use crate::mail::presets::TlsMode;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use native_tls::TlsStream;
use serde::Serialize;
use std::io::Read;
use std::io::Write;
use std::net::TcpStream;
use std::net::ToSocketAddrs;
use std::time::Duration;

/// 建立 TCP 连接的超时（秒）
const CONNECT_TIMEOUT_SECS: u64 = 20;
/// 单次读写超时（秒）
const IO_TIMEOUT_SECS: u64 = 60;
/// 单行响应上限，防御异常服务端
const MAX_LINE_BYTES: usize = 4096;

/// SMTP 连接目标（全部为非敏感公开信息）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmtpTarget {
    /// 服务器主机
    pub host: String,
    /// 端口：465 隐式 TLS，587 / 25 STARTTLS
    pub port: u16,
    /// 加密方式
    pub tls_mode: TlsMode,
}

/// SMTP 认证方式
pub enum SmtpCredential {
    /// SASL PLAIN（QQ / 163 / Gmail 授权码、应用专用密码）
    Plain {
        /// 登录账号
        username: String,
        /// 授权码或密码
        password: String,
    },
    /// NTLM（企业 Exchange 仅广告此机制）
    Ntlm(NtlmIdentity),
}

impl SmtpCredential {
    /// 认证机制名称（用于诊断与日志）
    pub fn mechanism(&self) -> &'static str {
        match self {
            Self::Plain { .. } => "PLAIN",
            Self::Ntlm(_) => "NTLM",
        }
    }
}

impl std::fmt::Debug for SmtpCredential {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Plain { username, .. } => formatter
                .debug_struct("SmtpCredential::Plain")
                .field("username", username)
                .field("password", &"<REDACTED>")
                .finish(),
            Self::Ntlm(identity) => formatter
                .debug_tuple("SmtpCredential::Ntlm")
                .field(identity)
                .finish(),
        }
    }
}

/// 失败分类：前端据此决定文案与是否给「重试」
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SmtpFailureKind {
    /// 网络不可达 / 连接被拒
    Network,
    /// TLS 握手失败
    Tls,
    /// 协议异常（响应格式不符）
    Protocol,
    /// 认证被拒
    Auth,
    /// 收件人被拒
    RecipientRejected,
    /// 附件或邮件超出服务端上限
    TooLarge,
    /// 服务端临时错误（可重试）
    ServerTemp,
    /// 服务端永久错误（不重试）
    ServerPermanent,
}

/// SMTP 失败
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SmtpFailure {
    /// 分类
    pub kind: SmtpFailureKind,
    /// 可直接展示给用户的中文说明
    pub message: String,
    /// SMTP 状态码（协议层错误时为空）
    pub code: Option<u16>,
    /// 是否值得原样重试
    pub retryable: bool,
    /// 服务器原文（已裁剪，供排查）
    pub server_reply: Option<String>,
}

impl SmtpFailure {
    /// 网络层失败
    fn network(message: impl Into<String>) -> Self {
        Self {
            kind: SmtpFailureKind::Network,
            message: message.into(),
            code: None,
            retryable: true,
            server_reply: None,
        }
    }

    /// TLS 层失败
    fn tls(message: impl Into<String>) -> Self {
        Self {
            kind: SmtpFailureKind::Tls,
            message: message.into(),
            code: None,
            retryable: false,
            server_reply: None,
        }
    }

    /// 协议层失败
    fn protocol(message: impl Into<String>) -> Self {
        Self {
            kind: SmtpFailureKind::Protocol,
            message: message.into(),
            code: None,
            retryable: false,
            server_reply: None,
        }
    }

    /// 按状态码与所处阶段分类
    fn from_reply(stage: Stage, reply: &Reply) -> Self {
        let kind = match reply.code {
            552 => SmtpFailureKind::TooLarge,
            421 | 450 | 451 | 452 => SmtpFailureKind::ServerTemp,
            530 | 534 | 535 | 504 if stage == Stage::Auth => SmtpFailureKind::Auth,
            code if code >= 500 => match stage {
                Stage::Auth => SmtpFailureKind::Auth,
                Stage::Recipient => SmtpFailureKind::RecipientRejected,
                _ => SmtpFailureKind::ServerPermanent,
            },
            code if code >= 400 => SmtpFailureKind::ServerTemp,
            _ => SmtpFailureKind::Protocol,
        };
        let text = reply.text();
        let message = match kind {
            SmtpFailureKind::TooLarge => "附件或邮件超过服务器允许的上限".to_string(),
            SmtpFailureKind::Auth => format!("SMTP 认证被拒绝：{text}"),
            SmtpFailureKind::RecipientRejected => format!("收件人被服务器拒绝：{text}"),
            SmtpFailureKind::ServerTemp => format!("服务器暂时不可用，可稍后重试：{text}"),
            SmtpFailureKind::ServerPermanent => format!("服务器拒绝投递：{text}"),
            _ => format!("SMTP 响应异常：{text}"),
        };
        Self {
            kind,
            message,
            code: Some(reply.code),
            retryable: matches!(kind, SmtpFailureKind::ServerTemp),
            server_reply: Some(text),
        }
    }
}

impl std::fmt::Display for SmtpFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

/// 协议阶段（决定错误分类）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stage {
    Greeting,
    Ehlo,
    StartTls,
    Auth,
    MailFrom,
    Recipient,
    Data,
}

/// 单条 SMTP 响应（可能由多行组成）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    /// 状态码
    pub code: u16,
    /// 原始行（按顺序）
    pub lines: Vec<String>,
}

impl Reply {
    /// 去掉状态码后的正文（多行以空格连接）
    pub fn text(&self) -> String {
        self.lines
            .iter()
            .map(|line| {
                let start = 4.min(line.len());
                line[start..].trim().to_string()
            })
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// 是否为 2xx
    pub fn is_positive(&self) -> bool {
        (200..300).contains(&self.code)
    }
}

/// EHLO 能力集合
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EhloCaps {
    /// 除问候行外的能力行
    pub lines: Vec<String>,
}

impl EhloCaps {
    /// 是否广告了某能力（大小写不敏感，前缀匹配）
    pub fn has(&self, keyword: &str) -> bool {
        let keyword = keyword.to_ascii_uppercase();
        self.lines.iter().any(|line| {
            line.split_whitespace()
                .next()
                .map(|first| {
                    first.eq_ignore_ascii_case(&keyword)
                        || first
                            .to_ascii_uppercase()
                            .starts_with(&format!("{keyword}="))
                })
                .unwrap_or(false)
        })
    }

    /// 解析 AUTH 机制列表（兼容 `AUTH PLAIN LOGIN` 与 `AUTH=PLAIN LOGIN`）
    pub fn auth_mechanisms(&self) -> Vec<String> {
        for line in &self.lines {
            let upper = line.to_ascii_uppercase();
            let rest = if let Some(rest) = upper.strip_prefix("AUTH ") {
                Some(rest)
            } else {
                upper.strip_prefix("AUTH=")
            };
            if let Some(rest) = rest {
                return rest
                    .split_whitespace()
                    .map(|item| item.trim().to_string())
                    .filter(|item| !item.is_empty())
                    .collect();
            }
        }
        Vec::new()
    }
}

/// SMTP 线路：读取响应、写入命令行
pub struct Dialogue<S: Read + Write> {
    io: S,
}

impl<S: Read + Write> Dialogue<S> {
    /// 包装一条已建立的流
    pub fn new(io: S) -> Self {
        Self { io }
    }

    /// 读取一行（按字节读，SMTP 响应很短，无需额外缓冲）
    fn read_line(&mut self) -> Result<String, SmtpFailure> {
        let mut buffer = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            match self.io.read(&mut byte) {
                Ok(0) => {
                    return Err(SmtpFailure::network("SMTP 连接已被服务器关闭"));
                }
                Ok(_) => {}
                Err(err) => {
                    return Err(SmtpFailure::network(format!("读取 SMTP 响应失败：{err}")));
                }
            }
            match byte[0] {
                b'\n' => break,
                b'\r' => {}
                other => buffer.push(other),
            }
            if buffer.len() > MAX_LINE_BYTES {
                return Err(SmtpFailure::protocol("SMTP 响应行过长"));
            }
        }
        Ok(String::from_utf8_lossy(&buffer).to_string())
    }

    /// 读取一条完整响应（支持 `250-` 多行）
    fn read_reply(&mut self) -> Result<Reply, SmtpFailure> {
        let first = self.read_line()?;
        let code = parse_code(&first)?;
        let mut lines = vec![first.clone()];
        let mut current = first;
        while current.as_bytes().get(3) == Some(&b'-') {
            current = self.read_line()?;
            lines.push(current.clone());
        }
        Ok(Reply { code, lines })
    }

    /// 写一行命令并读取响应
    fn command(&mut self, line: &str) -> Result<Reply, SmtpFailure> {
        let payload = format!("{line}\r\n");
        self.io
            .write_all(payload.as_bytes())
            .and_then(|_| self.io.flush())
            .map_err(|err| SmtpFailure::network(format!("发送 SMTP 命令失败：{err}")))?;
        self.read_reply()
    }

    /// 读取问候并校验 220
    fn expect_greeting(&mut self) -> Result<String, SmtpFailure> {
        let reply = self.read_reply()?;
        if reply.code != 220 {
            return Err(SmtpFailure::from_reply(Stage::Greeting, &reply));
        }
        Ok(reply.text())
    }

    /// 发送 EHLO 并解析能力
    fn ehlo(&mut self, client_name: &str) -> Result<EhloCaps, SmtpFailure> {
        let reply = self.command(&format!("EHLO {client_name}"))?;
        if !reply.is_positive() {
            return Err(SmtpFailure::from_reply(Stage::Ehlo, &reply));
        }
        Ok(EhloCaps {
            lines: reply
                .lines
                .into_iter()
                .skip(1)
                .map(|line| {
                    // 去掉每行开头的「250-」/「250 」
                    let start = 4.min(line.len());
                    line[start..].trim().to_string()
                })
                .filter(|line| !line.is_empty())
                .collect(),
        })
    }

    /// 发送 STARTTLS 并校验 220
    fn starttls(&mut self) -> Result<(), SmtpFailure> {
        let reply = self.command("STARTTLS")?;
        if reply.code != 220 {
            return Err(SmtpFailure::from_reply(Stage::StartTls, &reply));
        }
        Ok(())
    }

    /// AUTH PLAIN（单步；个别服务端先回 334 再要一次载荷）
    fn auth_plain(&mut self, username: &str, password: &str) -> Result<(), SmtpFailure> {
        let payload = BASE64_STANDARD.encode(format!("\0{username}\0{password}"));
        let reply = self.command(&format!("AUTH PLAIN {payload}"))?;
        if reply.code == 235 {
            return Ok(());
        }
        if reply.code == 334 {
            let reply = self.command(&payload)?;
            if reply.code == 235 {
                return Ok(());
            }
            return Err(SmtpFailure::from_reply(Stage::Auth, &reply));
        }
        Err(SmtpFailure::from_reply(Stage::Auth, &reply))
    }

    /// AUTH LOGIN（两步质询：334 Username → base64(user) → 334 Password → base64(pass) → 235）
    fn auth_login(&mut self, username: &str, password: &str) -> Result<(), SmtpFailure> {
        let reply = self.command("AUTH LOGIN")?;
        if reply.code != 334 {
            return Err(SmtpFailure::from_reply(Stage::Auth, &reply));
        }
        let user_reply = self.command(&BASE64_STANDARD.encode(username.as_bytes()))?;
        if user_reply.code != 334 {
            return Err(SmtpFailure::from_reply(Stage::Auth, &user_reply));
        }
        let pass_reply = self.command(&BASE64_STANDARD.encode(password.as_bytes()))?;
        if pass_reply.code == 235 {
            Ok(())
        } else {
            Err(SmtpFailure::from_reply(Stage::Auth, &pass_reply))
        }
    }

    /// AUTH NTLM（三步：Type1 → 334 Type2 → Type3 → 235），同时返回服务器通告的 AD 域以便域/UPN 回退
    fn auth_ntlm_with_domains(
        &mut self,
        identity: &NtlmIdentity,
    ) -> (Result<(), SmtpFailure>, Option<String>, Option<String>) {
        let type1 = BASE64_STANDARD.encode(crate::mail::ntlm::negotiate_message());
        let reply = match self.command(&format!("AUTH NTLM {type1}")) {
            Ok(reply) => reply,
            Err(err) => return (Err(err), None, None),
        };
        let challenge = match reply.code {
            235 => return (Ok(()), None, None),
            334 => reply.text(),
            _ => {
                return (
                    Err(SmtpFailure::from_reply(Stage::Auth, &reply)),
                    None,
                    None,
                )
            }
        };

        let mut challenge_bytes = match BASE64_STANDARD.decode(challenge.trim()) {
            Ok(bytes) => bytes,
            Err(_) => {
                return (
                    Err(SmtpFailure::protocol(
                        "服务器返回的 NTLM 挑战不是合法 base64",
                    )),
                    None,
                    None,
                )
            }
        };
        if challenge_bytes.is_empty() {
            // 部分服务端先回空的 334，要求再发一次 Type1
            let reply = match self.command(&type1) {
                Ok(reply) => reply,
                Err(err) => return (Err(err), None, None),
            };
            if reply.code != 334 {
                return (
                    Err(SmtpFailure::from_reply(Stage::Auth, &reply)),
                    None,
                    None,
                );
            }
            challenge_bytes = match BASE64_STANDARD.decode(reply.text().trim()) {
                Ok(bytes) => bytes,
                Err(_) => {
                    return (
                        Err(SmtpFailure::protocol(
                            "服务器返回的 NTLM 挑战不是合法 base64",
                        )),
                        None,
                        None,
                    )
                }
            };
        }

        let (nb_domain, dns_domain) = crate::mail::ntlm::challenge_domains(&challenge_bytes);
        let type3 = match crate::mail::ntlm::authenticate_message(&challenge_bytes, identity) {
            Ok(bytes) => bytes,
            Err(err) => return (Err(SmtpFailure::protocol(err)), nb_domain, dns_domain),
        };
        let reply = match self.command(&BASE64_STANDARD.encode(type3)) {
            Ok(reply) => reply,
            Err(err) => return (Err(err), nb_domain, dns_domain),
        };
        if reply.code == 235 {
            (Ok(()), nb_domain, dns_domain)
        } else {
            (
                Err(SmtpFailure::from_reply(Stage::Auth, &reply)),
                nb_domain,
                dns_domain,
            )
        }
    }

    #[cfg(test)]
    fn auth_ntlm(&mut self, identity: &NtlmIdentity) -> Result<(), SmtpFailure> {
        self.auth_ntlm_with_domains(identity).0
    }

    /// MAIL FROM
    fn mail_from(&mut self, from: &str) -> Result<(), SmtpFailure> {
        let reply = self.command(&format!("MAIL FROM:<{from}>"))?;
        if reply.is_positive() {
            Ok(())
        } else {
            Err(SmtpFailure::from_reply(Stage::MailFrom, &reply))
        }
    }

    /// RCPT TO
    fn rcpt_to(&mut self, recipient: &str) -> Result<(), SmtpFailure> {
        let reply = self.command(&format!("RCPT TO:<{recipient}>"))?;
        if matches!(reply.code, 250 | 251) {
            Ok(())
        } else {
            Err(SmtpFailure::from_reply(Stage::Recipient, &reply))
        }
    }

    /// DATA：发送正文并等待最终响应
    fn data(&mut self, raw: &[u8]) -> Result<Reply, SmtpFailure> {
        let reply = self.command("DATA")?;
        if reply.code != 354 {
            return Err(SmtpFailure::from_reply(Stage::Data, &reply));
        }
        let mut body = dot_stuff(raw);
        if !body.ends_with(b"\r\n") {
            body.extend_from_slice(b"\r\n");
        }
        body.extend_from_slice(b".\r\n");
        self.io
            .write_all(&body)
            .and_then(|_| self.io.flush())
            .map_err(|err| SmtpFailure::network(format!("发送邮件正文失败：{err}")))?;
        self.read_reply()
    }

    /// QUIT（尽力而为，不因失败中断收尾）
    fn quit(&mut self) {
        let _ = self.command("QUIT");
    }
}

/// 解析状态码
fn parse_code(line: &str) -> Result<u16, SmtpFailure> {
    if line.len() < 3 {
        return Err(SmtpFailure::protocol("SMTP 响应缺少状态码"));
    }
    let code = line[0..3]
        .parse::<u16>()
        .map_err(|_| SmtpFailure::protocol(format!("无法解析 SMTP 状态码：{line}")))?;
    if code < 100 {
        return Err(SmtpFailure::protocol(format!("SMTP 状态码非法：{line}")));
    }
    Ok(code)
}

/// DATA 前对以 `.` 开头的行做转义（RFC 5321 4.5.2）
fn dot_stuff(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len() + 64);
    let mut at_line_start = true;
    for &byte in raw {
        if at_line_start && byte == b'.' {
            out.push(b'.');
        }
        out.push(byte);
        at_line_start = byte == b'\n';
    }
    out
}

/// 建立 TCP 连接并设置超时
fn open_tcp(target: &SmtpTarget) -> Result<TcpStream, SmtpFailure> {
    let address = (target.host.as_str(), target.port)
        .to_socket_addrs()
        .map_err(|err| SmtpFailure::network(format!("解析 SMTP 主机失败：{err}")))?
        .next()
        .ok_or_else(|| SmtpFailure::network("无法解析 SMTP 主机"))?;
    let stream = TcpStream::connect_timeout(&address, Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .map_err(|err| SmtpFailure::network(format!("连接 SMTP 服务器失败：{err}")))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(IO_TIMEOUT_SECS)))
        .map_err(|err| SmtpFailure::network(format!("设置读取超时失败：{err}")))?;
    stream
        .set_write_timeout(Some(Duration::from_secs(IO_TIMEOUT_SECS)))
        .map_err(|err| SmtpFailure::network(format!("设置写入超时失败：{err}")))?;
    Ok(stream)
}

/// 建连后的会话：已 TLS、已 EHLO
struct Session {
    dialogue: Dialogue<TlsStream<TcpStream>>,
    caps: EhloCaps,
    greeting: String,
    tls_label: String,
}

/// 建连 + TLS + EHLO（不认证）
fn connect(target: &SmtpTarget) -> Result<Session, SmtpFailure> {
    let connector = build_tls_connector().map_err(SmtpFailure::tls)?;
    let mut tcp = open_tcp(target)?;
    let client_name = "deck-pane.local";

    match target.tls_mode {
        TlsMode::Ssl => {
            let tls = connector
                .connect(&target.host, tcp)
                .map_err(|err| SmtpFailure::tls(format!("TLS 握手失败：{err}")))?;
            let mut dialogue = Dialogue::new(tls);
            let greeting = dialogue.expect_greeting()?;
            let caps = dialogue.ehlo(client_name)?;
            Ok(Session {
                dialogue,
                caps,
                greeting,
                tls_label: "tls".to_string(),
            })
        }
        TlsMode::StartTls => {
            {
                let mut dialogue = Dialogue::new(&mut tcp);
                dialogue.expect_greeting()?;
                let caps = dialogue.ehlo(client_name)?;
                if !caps.has("STARTTLS") {
                    return Err(SmtpFailure::protocol(
                        "服务器未广告 STARTTLS，拒绝明文发送凭据",
                    ));
                }
                dialogue.starttls()?;
            }
            let tls = connector
                .connect(&target.host, tcp)
                .map_err(|err| SmtpFailure::tls(format!("STARTTLS 握手失败：{err}")))?;
            let mut dialogue = Dialogue::new(tls);
            // RFC 3207：升级后必须丢弃旧能力并重新 EHLO
            let caps = dialogue.ehlo(client_name)?;
            Ok(Session {
                dialogue,
                caps,
                greeting: String::new(),
                tls_label: "starttls".to_string(),
            })
        }
    }
}

/// 按 EHLO 能力与凭据执行认证，并在 NTLM 场景返回服务器通告的 AD 域
fn authenticate_with_domains(
    dialogue: &mut Dialogue<TlsStream<TcpStream>>,
    caps: &EhloCaps,
    credential: &SmtpCredential,
) -> (Result<(), SmtpFailure>, Option<String>, Option<String>) {
    let mechanisms = caps.auth_mechanisms();
    let supports = |name: &str| {
        mechanisms
            .iter()
            .any(|item| item.eq_ignore_ascii_case(name))
    };
    match credential {
        SmtpCredential::Plain { username, password } => {
            if !mechanisms.is_empty() && !supports("PLAIN") && supports("LOGIN") {
                return (dialogue.auth_login(username, password), None, None);
            }
            match dialogue.auth_plain(username, password) {
                Ok(()) => (Ok(()), None, None),
                Err(failure) if failure.code == Some(504) && supports("LOGIN") => {
                    (dialogue.auth_login(username, password), None, None)
                }
                Err(failure) => (Err(failure), None, None),
            }
        }
        SmtpCredential::Ntlm(identity) => {
            if !mechanisms.is_empty() && !supports("NTLM") && supports("LOGIN") {
                let login = if identity.domain().is_empty() {
                    identity.username().to_string()
                } else {
                    format!("{}\\{}", identity.domain(), identity.username())
                };
                return (dialogue.auth_login(&login, identity.password()), None, None);
            }
            dialogue.auth_ntlm_with_domains(identity)
        }
    }
}

/// 建连并认证；若 NTLM 拆域与服务器 AD 域不一致被拒，自动用服务器 AD 域及标准 UPN 候选重试
fn connect_and_authenticate(
    target: &SmtpTarget,
    credential: &SmtpCredential,
) -> Result<(Session, &'static str), SmtpFailure> {
    let mut session = connect(target)?;
    let (result, nb_domain, dns_domain) =
        authenticate_with_domains(&mut session.dialogue, &session.caps, credential);
    match result {
        Ok(()) => Ok((session, credential.mechanism())),
        Err(failure) if failure.kind == SmtpFailureKind::Auth => {
            if let SmtpCredential::Ntlm(identity) = credential {
                let candidates =
                    identity.fallback_candidates(nb_domain.as_deref(), dns_domain.as_deref());
                for candidate in candidates {
                    session.dialogue.quit();
                    let Ok(mut retry_session) = connect(target) else {
                        break;
                    };
                    let retry_cred = SmtpCredential::Ntlm(candidate);
                    if authenticate_with_domains(
                        &mut retry_session.dialogue,
                        &retry_session.caps,
                        &retry_cred,
                    )
                    .0
                    .is_ok()
                    {
                        return Ok((retry_session, "NTLM(Fallback)"));
                    }
                    retry_session.dialogue.quit();
                }
            }
            Err(failure)
        }
        Err(failure) => Err(failure),
    }
}

/// 发件通道诊断结果（不含任何凭据）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtpProbeReport {
    /// 加密方式：tls / starttls
    pub tls: String,
    /// 服务端问候语
    pub greeting: String,
    /// EHLO 能力行
    pub capabilities: Vec<String>,
    /// 实际使用的认证机制
    pub auth_mechanism: String,
}

/// 诊断发件通道：连接、TLS、EHLO、认证、QUIT（不投递任何邮件）
pub fn test_connection(
    target: &SmtpTarget,
    credential: &SmtpCredential,
) -> Result<SmtpProbeReport, SmtpFailure> {
    let (mut session, mechanism) = connect_and_authenticate(target, credential)?;
    session.dialogue.quit();
    Ok(SmtpProbeReport {
        tls: session.tls_label,
        greeting: session.greeting,
        capabilities: session.caps.lines,
        auth_mechanism: mechanism.to_string(),
    })
}

/// 投递结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtpSendReport {
    /// 被接受的收件人
    pub accepted: Vec<String>,
    /// 被拒绝的收件人及原因
    pub rejected: Vec<(String, String)>,
    /// 服务端最终响应
    pub server_reply: String,
}

/// 投递一封已经组装好的 MIME 邮件
pub fn send(
    target: &SmtpTarget,
    credential: &SmtpCredential,
    from: &str,
    recipients: &[String],
    raw_message: &[u8],
) -> Result<SmtpSendReport, SmtpFailure> {
    let unique = normalize_envelope(from, recipients)?;
    let (mut session, _) = connect_and_authenticate(target, credential)?;
    session.dialogue.mail_from(from.trim())?;

    let mut accepted = Vec::new();
    let mut rejected = Vec::new();
    for recipient in &unique {
        match session.dialogue.rcpt_to(recipient) {
            Ok(()) => accepted.push(recipient.clone()),
            Err(failure) if failure.kind == SmtpFailureKind::RecipientRejected => {
                rejected.push((recipient.clone(), failure.message));
            }
            Err(failure) => return Err(failure),
        }
    }
    if accepted.is_empty() {
        return Err(SmtpFailure {
            kind: SmtpFailureKind::RecipientRejected,
            message: "所有收件人都被服务器拒绝".to_string(),
            code: None,
            retryable: false,
            server_reply: None,
        });
    }

    let reply = session.dialogue.data(raw_message)?;
    if !reply.is_positive() {
        return Err(SmtpFailure::from_reply(Stage::Data, &reply));
    }
    let server_reply = reply.text();
    session.dialogue.quit();
    Ok(SmtpSendReport {
        accepted,
        rejected,
        server_reply,
    })
}

/// 校验发件地址与收件人列表：阻断头注入、空地址与重复投递
fn normalize_envelope(from: &str, recipients: &[String]) -> Result<Vec<String>, SmtpFailure> {
    let from = from.trim();
    if from.is_empty() || !from.contains('@') || from.contains(['<', '>', '\r', '\n', ' ', '\t']) {
        return Err(SmtpFailure::protocol("发件地址非法，无法作为 MAIL FROM"));
    }
    let mut unique: Vec<String> = Vec::new();
    for recipient in recipients {
        let trimmed = recipient.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !trimmed.contains('@') || trimmed.contains(['<', '>', '\r', '\n', ' ', '\t']) {
            return Err(SmtpFailure::protocol(format!("收件人地址非法：{trimmed}")));
        }
        if unique.iter().any(|item| item.eq_ignore_ascii_case(trimmed)) {
            continue;
        }
        unique.push(trimmed.to_string());
    }
    if unique.is_empty() {
        return Err(SmtpFailure::protocol("没有收件人"));
    }
    Ok(unique)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::io::Cursor;
    use std::rc::Rc;

    /// 测试用双向流：读预置响应，写出的内容被记录下来
    struct TestIo {
        input: Cursor<Vec<u8>>,
        output: Rc<RefCell<Vec<u8>>>,
    }

    impl TestIo {
        fn new(input: &str) -> (Self, Rc<RefCell<Vec<u8>>>) {
            let output = Rc::new(RefCell::new(Vec::new()));
            (
                Self {
                    input: Cursor::new(input.as_bytes().to_vec()),
                    output: Rc::clone(&output),
                },
                output,
            )
        }
    }

    impl Read for TestIo {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.input.read(buf)
        }
    }

    impl Write for TestIo {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.output.borrow_mut().extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn written(output: &Rc<RefCell<Vec<u8>>>) -> String {
        String::from_utf8_lossy(&output.borrow()).to_string()
    }

    #[test]
    fn multiline_greeting_is_joined_into_one_reply() {
        let (io, _) = TestIo::new("220-mail.example ESMTP\r\n220 ready\r\n");
        let mut dialogue = Dialogue::new(io);
        let reply = dialogue.read_reply().unwrap();
        assert_eq!(reply.code, 220);
        assert_eq!(reply.lines.len(), 2);
        assert_eq!(reply.text(), "mail.example ESMTP ready");
    }

    #[test]
    fn ehlo_capabilities_parse_auth_and_starttls() {
        let (io, _) = TestIo::new(
            "250-mail.example\r\n250-SIZE 53248000\r\n250-AUTH NTLM LOGIN\r\n250 STARTTLS\r\n",
        );
        let mut dialogue = Dialogue::new(io);
        let caps = dialogue.ehlo("client.local").unwrap();
        assert!(caps.has("SIZE"));
        assert!(caps.has("STARTTLS"));
        assert_eq!(caps.auth_mechanisms(), vec!["NTLM", "LOGIN"]);
    }

    #[test]
    fn auth_plain_sends_sasl_payload() {
        let (io, output) = TestIo::new("235 2.7.0 Authentication successful\r\n");
        let mut dialogue = Dialogue::new(io);
        dialogue.auth_plain("alice", "secret").unwrap();
        let sent = written(&output);
        assert!(sent.starts_with("AUTH PLAIN "));
        let encoded = sent.lines().next().unwrap()[11..].to_string();
        let decoded = BASE64_STANDARD.decode(encoded).unwrap();
        assert_eq!(decoded, b"\0alice\0secret");
    }

    #[test]
    fn auth_plain_rejection_is_classified_as_auth() {
        let (io, _) = TestIo::new("535 5.7.8 Authentication failed\r\n");
        let mut dialogue = Dialogue::new(io);
        let failure = dialogue.auth_plain("alice", "wrong").unwrap_err();
        assert_eq!(failure.kind, SmtpFailureKind::Auth);
        assert_eq!(failure.code, Some(535));
    }

    #[test]
    fn auth_ntlm_completes_three_steps() {
        let challenge = synthetic_ntlm_challenge();
        let challenge_b64 = BASE64_STANDARD.encode(challenge);
        let input = format!("334 {challenge_b64}\r\n235 2.7.0 Authentication successful\r\n");
        let (io, output) = TestIo::new(&input);
        let mut dialogue = Dialogue::new(io);
        let identity = NtlmIdentity::parse("CORP\\alice", "Password").unwrap();
        dialogue.auth_ntlm(&identity).unwrap();

        let sent = written(&output);
        let lines: Vec<&str> = sent.lines().collect();
        assert!(lines[0].starts_with("AUTH NTLM "));
        // 第二条是 Type3，解出来应带 NTLMSSP 签名与 AUTHENTICATE 类型
        let type3 = BASE64_STANDARD.decode(lines[1]).unwrap();
        assert_eq!(&type3[0..8], b"NTLMSSP\0");
        assert_eq!(u32::from_le_bytes(type3[8..12].try_into().unwrap()), 3);
    }

    #[test]
    fn data_stuffs_leading_dots_and_appends_terminator() {
        let (io, output) = TestIo::new("354 go ahead\r\n250 2.0.0 queued\r\n");
        let mut dialogue = Dialogue::new(io);
        let reply = dialogue
            .data(b"Subject: x\r\n\r\n.hidden\r\nsecond")
            .unwrap();
        assert!(reply.is_positive());
        let sent = written(&output);
        assert!(sent.contains("\r\n..hidden\r\n"));
        assert!(sent.ends_with("\r\n.\r\n"));
    }

    #[test]
    fn too_large_reply_maps_to_too_large_failure() {
        let (io, _) = TestIo::new("552 5.3.4 Message size exceeds fixed maximum\r\n");
        let mut dialogue = Dialogue::new(io);
        let failure = dialogue.data(b"body").unwrap_err();
        assert_eq!(failure.kind, SmtpFailureKind::TooLarge);
    }

    #[test]
    fn recipient_rejection_is_not_fatal_but_recorded() {
        let failure = SmtpFailure::from_reply(
            Stage::Recipient,
            &Reply {
                code: 550,
                lines: vec!["550 5.1.1 User unknown".to_string()],
            },
        );
        assert_eq!(failure.kind, SmtpFailureKind::RecipientRejected);
        assert!(!failure.retryable);
    }

    #[test]
    fn temporary_failures_are_retryable() {
        let failure = SmtpFailure::from_reply(
            Stage::Data,
            &Reply {
                code: 451,
                lines: vec!["451 4.3.0 Try again later".to_string()],
            },
        );
        assert_eq!(failure.kind, SmtpFailureKind::ServerTemp);
        assert!(failure.retryable);
    }

    /// 构造一条 32 字节的最小 CHALLENGE 消息
    fn synthetic_ntlm_challenge() -> Vec<u8> {
        let mut message = Vec::new();
        message.extend_from_slice(b"NTLMSSP\0");
        message.extend_from_slice(&2u32.to_le_bytes());
        message.extend_from_slice(&[0u8; 8]);
        message.extend_from_slice(&0x0008_0201u32.to_le_bytes());
        message.extend_from_slice(&[9, 8, 7, 6, 5, 4, 3, 2]);
        message
    }

    #[test]
    fn envelope_deduplicates_recipients_case_insensitively() {
        let recipients = vec![
            "a@example.com".to_string(),
            " A@Example.com ".to_string(),
            "b@example.com".to_string(),
            "  ".to_string(),
        ];
        let unique = normalize_envelope("me@example.com", &recipients).unwrap();
        assert_eq!(unique, vec!["a@example.com", "b@example.com"]);
    }

    #[test]
    fn envelope_rejects_invalid_or_missing_addresses() {
        // 发件地址缺失或含头注入字符
        assert!(normalize_envelope("", &["a@example.com".to_string()]).is_err());
        assert!(
            normalize_envelope("me@example.com\r\nBcc: x", &["a@example.com".to_string()]).is_err()
        );
        assert!(normalize_envelope("not-an-address", &["a@example.com".to_string()]).is_err());
        // 收件人非法与空列表
        assert!(normalize_envelope("me@example.com", &["bad".to_string()]).is_err());
        assert!(normalize_envelope("me@example.com", &[]).is_err());
        assert!(normalize_envelope("me@example.com", &["  ".to_string()]).is_err());
    }

    #[test]
    fn auth_login_sends_two_base64_challenges() {
        let (io, output) = TestIo::new(
            "334 VXNlcm5hbWU6\r\n334 UGFzc3dvcmQ6\r\n235 2.7.0 Authentication successful\r\n",
        );
        let mut dialogue = Dialogue::new(io);
        dialogue.auth_login("alice@example.com", "secret").unwrap();
        let sent = written(&output);
        let lines: Vec<&str> = sent.lines().collect();
        assert_eq!(lines[0], "AUTH LOGIN");
        assert_eq!(
            BASE64_STANDARD.decode(lines[1]).unwrap(),
            b"alice@example.com"
        );
        assert_eq!(BASE64_STANDARD.decode(lines[2]).unwrap(), b"secret");
    }
}
