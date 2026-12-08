// Gmail OAuth2 授权（Loopback + PKCE + XOAUTH2）模块：
// 生成 PKCE 挑战、拉起系统浏览器、接收 127.0.0.1 回调、换取并刷新 Access Token
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::distributions::Alphanumeric;
use rand::Rng;
use serde::Deserialize;
use sha2::Digest;
use sha2::Sha256;
use std::io::Read;
use std::io::Write;
use std::net::TcpListener;
use std::time::Duration;
use std::time::Instant;

/// Google OAuth2 授权端点
pub const GOOGLE_AUTHORIZE_ENDPOINT: &str = "https://accounts.google.com/o/oauth2/v2/auth";

/// Google OAuth2 令牌端点
pub const GOOGLE_TOKEN_ENDPOINT: &str = "https://oauth2.googleapis.com/token";

/// Google OpenID Connect 用户信息端点（用于回填邮箱地址）
pub const GOOGLE_USERINFO_ENDPOINT: &str = "https://openidconnect.googleapis.com/v1/userinfo";

/// Gmail IMAP 所需授权范围（完整邮箱访问 + 身份信息）
pub const GMAIL_SCOPE: &str = "https://mail.google.com/ openid email";

/// Loopback 回调等待超时（秒）
pub const LOOPBACK_TIMEOUT_SECS: u64 = 180;

/// HTTP 请求头最大读取字节数
const MAX_REQUEST_BYTES: usize = 8192;

/// OAuth2 令牌响应（仅内部使用，Debug 强制脱敏）
#[derive(Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    error: Option<String>,
    error_description: Option<String>,
}

/// OpenID 用户信息响应
#[derive(Deserialize)]
struct UserInfoResponse {
    email: Option<String>,
}

/// 授权成功后返回给上层的凭据集合（Debug 强制脱敏）
pub struct GmailGrant {
    pub email: String,
    pub access_token: String,
    pub refresh_token: Option<String>,
}

impl std::fmt::Debug for GmailGrant {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("GmailGrant")
            .field("email", &self.email)
            .field("access_token", &"<REDACTED>")
            .field("refresh_token", &"<REDACTED>")
            .finish()
    }
}

/// Access Token 换取结果（Debug 强制脱敏）
pub struct OAuthAccessToken {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: u64,
}

impl std::fmt::Debug for OAuthAccessToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OAuthAccessToken")
            .field("access_token", &"<REDACTED>")
            .field("refresh_token", &"<REDACTED>")
            .field("expires_in", &self.expires_in)
            .finish()
    }
}

/// Loopback 回调分类结果
#[derive(Debug, Clone, PartialEq, Eq)]
enum LoopbackEvent {
    /// 已取得授权码与 state
    Authorized { code: String, state: String },
    /// 用户在浏览器中拒绝授权
    Rejected(String),
    /// 与授权无关的请求（如 favicon），继续等待
    Ignored,
}

/// 计算 PKCE S256 挑战：base64url(sha256(verifier))，无填充
pub fn code_challenge_s256(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

/// 构造 Google OAuth2 授权地址（Loopback + PKCE + 离线刷新）
pub fn build_authorization_url(
    client_id: &str,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
) -> String {
    let params = [
        ("client_id", client_id),
        ("redirect_uri", redirect_uri),
        ("response_type", "code"),
        ("scope", GMAIL_SCOPE),
        ("code_challenge", challenge),
        ("code_challenge_method", "S256"),
        ("access_type", "offline"),
        ("prompt", "consent"),
        ("state", state),
    ];
    let query = params
        .iter()
        .map(|(key, value)| format!("{key}={}", url_encode(value)))
        .collect::<Vec<String>>()
        .join("&");
    format!("{GOOGLE_AUTHORIZE_ENDPOINT}?{query}")
}

/// 生成指定长度的随机安全字符串（PKCE verifier 与 state）
pub fn random_url_safe_string(length: usize) -> String {
    rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(length)
        .map(char::from)
        .collect()
}

/// 执行完整 Loopback 授权流程（阻塞调用，须在 spawn_blocking 中执行）
pub fn run_loopback_authorization(
    client_id: &str,
    client_secret: Option<&str>,
) -> Result<GmailGrant, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|err| format!("启动本地授权回调端口失败: {err}"))?;
    let port = listener
        .local_addr()
        .map_err(|err| format!("读取本地授权回调端口失败: {err}"))?
        .port();
    listener
        .set_nonblocking(true)
        .map_err(|err| format!("设置授权回调端口为非阻塞失败: {err}"))?;

    let redirect_uri = format!("http://127.0.0.1:{port}");
    let verifier = random_url_safe_string(64);
    let challenge = code_challenge_s256(&verifier);
    let state = random_url_safe_string(24);
    let authorize_url = build_authorization_url(client_id, &redirect_uri, &challenge, &state);

    crate::win32::shell_ops::open_url(&authorize_url)?;

    let deadline = Instant::now() + Duration::from_secs(LOOPBACK_TIMEOUT_SECS);
    let (code, returned_state) = loop {
        if Instant::now() > deadline {
            return Err("Gmail 授权超时：请在浏览器中完成授权后重试".to_string());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buffer = [0u8; MAX_REQUEST_BYTES];
                let read = stream.read(&mut buffer).unwrap_or(0);
                let request = String::from_utf8_lossy(&buffer[..read]).to_string();
                match classify_loopback_request(&request) {
                    LoopbackEvent::Authorized { code, state } => {
                        let _ = stream.write_all(
                            http_html_response(
                                "授权完成",
                                "Gmail 授权已完成，可以关闭此页面并返回 Deck Pane。",
                            )
                            .as_bytes(),
                        );
                        let _ = stream.flush();
                        break (code, state);
                    }
                    LoopbackEvent::Rejected(reason) => {
                        let _ = stream.write_all(
                            http_html_response("授权被取消", "授权未完成，请返回 Deck Pane 重试。")
                                .as_bytes(),
                        );
                        let _ = stream.flush();
                        return Err(format!("Gmail 授权被拒绝: {reason}"));
                    }
                    LoopbackEvent::Ignored => {
                        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                        let _ = stream.flush();
                    }
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(120));
            }
            Err(err) => return Err(format!("接收 Gmail 授权回调失败: {err}")),
        }
    };

    if returned_state != state {
        return Err("Gmail 授权回调 state 校验失败，请重新发起授权".to_string());
    }

    let tokens =
        exchange_authorization_code(client_id, client_secret, &code, &redirect_uri, &verifier)?;
    let email = fetch_user_email(&tokens.access_token)?;
    Ok(GmailGrant {
        email,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
    })
}

/// 用授权码换取 Access Token 与 Refresh Token
fn exchange_authorization_code(
    client_id: &str,
    client_secret: Option<&str>,
    code: &str,
    redirect_uri: &str,
    verifier: &str,
) -> Result<OAuthAccessToken, String> {
    let client = http_client()?;
    let mut form: Vec<(&str, &str)> = vec![
        ("code", code),
        ("client_id", client_id),
        ("redirect_uri", redirect_uri),
        ("grant_type", "authorization_code"),
        ("code_verifier", verifier),
    ];
    if let Some(secret) = client_secret.map(str::trim).filter(|v| !v.is_empty()) {
        form.push(("client_secret", secret));
    }

    let response = client
        .post(GOOGLE_TOKEN_ENDPOINT)
        .form(&form)
        .send()
        .map_err(|err| format!("请求 Google 令牌端点失败: {err}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Google 令牌交换失败（HTTP {}）",
            response.status().as_u16()
        ));
    }
    let tokens: TokenResponse = response
        .json()
        .map_err(|err| format!("解析 Google 令牌响应失败: {err}"))?;
    to_access_token(tokens)
}

/// 使用 Refresh Token 刷新 Access Token（OAuth2 授权每次同步前调用）
pub fn refresh_access_token(
    client_id: &str,
    client_secret: Option<&str>,
    refresh_token: &str,
) -> Result<OAuthAccessToken, String> {
    let client = http_client()?;
    let mut form: Vec<(&str, &str)> = vec![
        ("client_id", client_id),
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
    ];
    if let Some(secret) = client_secret.map(str::trim).filter(|v| !v.is_empty()) {
        form.push(("client_secret", secret));
    }

    let response = client
        .post(GOOGLE_TOKEN_ENDPOINT)
        .form(&form)
        .send()
        .map_err(|err| format!("刷新 Gmail Access Token 失败: {err}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "刷新 Gmail Access Token 失败（HTTP {}）",
            response.status().as_u16()
        ));
    }
    let tokens: TokenResponse = response
        .json()
        .map_err(|err| format!("解析 Google 令牌响应失败: {err}"))?;
    to_access_token(tokens)
}

/// 读取授权账号邮箱地址（仅返回邮箱，不返回任何 Token）
fn fetch_user_email(access_token: &str) -> Result<String, String> {
    let client = http_client()?;
    let response = client
        .get(GOOGLE_USERINFO_ENDPOINT)
        .bearer_auth(access_token)
        .send()
        .map_err(|err| format!("读取 Google 账号信息失败: {err}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "读取 Google 账号信息失败（HTTP {}）",
            response.status().as_u16()
        ));
    }
    let info: UserInfoResponse = response
        .json()
        .map_err(|err| format!("解析 Google 账号信息失败: {err}"))?;
    info.email
        .filter(|email| !email.trim().is_empty())
        .ok_or_else(|| "Google 账号信息缺少邮箱地址".to_string())
}

/// 构建带超时约束的阻塞式 HTTP 客户端（Windows 走原生 SChannel，无 OpenSSL 依赖）
fn http_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|err| format!("初始化 HTTP 客户端失败: {err}"))
}

/// 将令牌响应统一转换为内部结果，并隐藏 Token 明文
fn to_access_token(tokens: TokenResponse) -> Result<OAuthAccessToken, String> {
    if let Some(error) = tokens.error {
        let detail = tokens.error_description.unwrap_or_default();
        return Err(format!("Google 授权失败: {error} {detail}")
            .trim()
            .to_string());
    }
    let access_token = tokens
        .access_token
        .filter(|token| !token.is_empty())
        .ok_or_else(|| "Google 令牌响应缺少 access_token".to_string())?;
    Ok(OAuthAccessToken {
        access_token,
        refresh_token: tokens.refresh_token.filter(|token| !token.is_empty()),
        expires_in: tokens.expires_in.unwrap_or(3600),
    })
}

/// 分类解析 Loopback 回调请求（仅解析首个请求行）
fn classify_loopback_request(raw: &str) -> LoopbackEvent {
    let Some(first_line) = raw.lines().next() else {
        return LoopbackEvent::Ignored;
    };
    let mut segments = first_line.split_whitespace();
    let _method = segments.next();
    let Some(target) = segments.next() else {
        return LoopbackEvent::Ignored;
    };
    let Some((_, query)) = target.split_once('?') else {
        return LoopbackEvent::Ignored;
    };

    let mut code: Option<String> = None;
    let mut state: Option<String> = None;
    let mut error: Option<String> = None;
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        match key {
            "code" => code = Some(percent_decode(value)),
            "state" => state = Some(percent_decode(value)),
            "error" => error = Some(percent_decode(value)),
            _ => {}
        }
    }

    if let Some(error) = error.filter(|value| !value.is_empty()) {
        return LoopbackEvent::Rejected(error);
    }
    match (code, state) {
        (Some(code), Some(state)) if !code.is_empty() && !state.is_empty() => {
            LoopbackEvent::Authorized { code, state }
        }
        _ => LoopbackEvent::Ignored,
    }
}

/// 构造带中文提示的极简 HTTP 200 响应
fn http_html_response(title: &str, message: &str) -> String {
    let body = format!(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>{title}</title></head><body style=\"font-family:system-ui;padding:48px;text-align:center\"><h2>{title}</h2><p>{message}</p></body></html>"
    );
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

/// URL 查询参数百分号编码（RFC 3986 非保留字符保持不变）
fn url_encode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                encoded.push(byte as char)
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

/// URL 查询参数百分号解码
fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut decoded: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0usize;
    while index < bytes.len() {
        match bytes[index] {
            b'%' if index + 3 <= bytes.len() => {
                let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).ok();
                match hex.and_then(|hex| u8::from_str_radix(hex, 16).ok()) {
                    Some(byte) => {
                        decoded.push(byte);
                        index += 3;
                    }
                    None => {
                        decoded.push(bytes[index]);
                        index += 1;
                    }
                }
            }
            b'+' => {
                decoded.push(b' ');
                index += 1;
            }
            byte => {
                decoded.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&decoded).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_matches_rfc7636_test_vector() {
        // RFC 7636 Appendix B 官方测试向量
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(
            code_challenge_s256(verifier),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        // 35~70 位 URL 安全随机串
        let generated = random_url_safe_string(64);
        assert_eq!(generated.len(), 64);
        assert!(generated.chars().all(|ch| ch.is_ascii_alphanumeric()));
    }

    #[test]
    fn authorization_url_contains_pkce_and_offline_parameters() {
        let url = build_authorization_url(
            "client-id.apps.googleusercontent.com",
            "http://127.0.0.1:53123",
            "challenge-value",
            "state-value",
        );
        assert!(url.starts_with(GOOGLE_AUTHORIZE_ENDPOINT));
        assert!(url.contains("response_type=code"));
        assert!(url.contains("code_challenge=challenge-value"));
        assert!(url.contains("code_challenge_method=S256"));
        assert!(url.contains("access_type=offline"));
        assert!(url.contains("prompt=consent"));
        // redirect_uri 必须完整百分号编码，避免被解析成额外参数
        assert!(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A53123"));
        assert!(!url.contains("redirect_uri=http://"));
        // 授权范围包含完整 Gmail IMAP 访问权限
        assert!(url.contains("https%3A%2F%2Fmail.google.com%2F"));
    }

    #[test]
    fn classifies_loopback_callback_requests() {
        let authorized = classify_loopback_request(
            "GET /?state=abc123&code=4%2F0AX4XfWi_xyz-123&scope=email HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        );
        assert_eq!(
            authorized,
            LoopbackEvent::Authorized {
                code: "4/0AX4XfWi_xyz-123".to_string(),
                state: "abc123".to_string(),
            }
        );

        let rejected = classify_loopback_request(
            "GET /?error=access_denied&state=abc123 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        );
        assert_eq!(
            rejected,
            LoopbackEvent::Rejected("access_denied".to_string())
        );

        // favicon 等无授权码请求必须继续等待，而不是中断流程
        assert_eq!(
            classify_loopback_request("GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"),
            LoopbackEvent::Ignored
        );
        assert_eq!(
            classify_loopback_request("GET /?state=only-state HTTP/1.1\r\n\r\n"),
            LoopbackEvent::Ignored
        );
    }

    #[test]
    fn percent_encoding_roundtrip_handles_utf8_and_specials() {
        let raw = "https://mail.qq.com/a b?x=1&y=中文";
        let encoded = url_encode(raw);
        assert!(!encoded.contains('&'));
        assert!(!encoded.contains(' '));
        assert_eq!(percent_decode(&encoded), raw);
        assert_eq!(percent_decode("a+b"), "a b");
        assert_eq!(percent_decode("100%"), "100%");
    }

    #[test]
    fn debug_output_redacts_oauth_tokens() {
        let grant = GmailGrant {
            email: "user@gmail.com".to_string(),
            access_token: "ya29.access-secret".to_string(),
            refresh_token: Some("1//refresh-secret".to_string()),
        };
        let debug = format!("{grant:?}");
        assert!(!debug.contains("ya29.access-secret"));
        assert!(!debug.contains("1//refresh-secret"));
        assert!(debug.contains("<REDACTED>"));
        assert!(debug.contains("user@gmail.com"));

        let tokens = OAuthAccessToken {
            access_token: "ya29.access-secret".to_string(),
            refresh_token: Some("1//refresh-secret".to_string()),
            expires_in: 3599,
        };
        let debug = format!("{tokens:?}");
        assert!(!debug.contains("ya29.access-secret"));
        assert!(!debug.contains("1//refresh-secret"));
    }

    #[test]
    fn token_error_response_is_reported_without_leaking_payloads() {
        let err = to_access_token(TokenResponse {
            access_token: None,
            refresh_token: None,
            expires_in: None,
            error: Some("invalid_grant".to_string()),
            error_description: Some("Bad Request".to_string()),
        })
        .expect_err("缺少 access_token 时必须返回错误");
        assert!(err.contains("invalid_grant"));
        assert!(!err.contains("ya29"));
    }
}
