// 邮箱服务商预设参数、Webmail 跳转规则与 RFC 2971 客户端标识
use serde::Deserialize;
use serde::Serialize;

/// 每账号默认拉取条数
pub const DEFAULT_FETCH_LIMIT: u32 = 25;

/// 每账号拉取条数下限
pub const MIN_FETCH_LIMIT: u32 = 10;

/// 每账号拉取条数上限
pub const MAX_FETCH_LIMIT: u32 = 50;

/// 客户端标识名称（RFC 2971 ID 命令使用）
pub const CLIENT_ID_NAME: &str = "Deck Pane";

/// 客户端标识版本（与 Cargo 包版本保持一致）
pub const CLIENT_ID_VERSION: &str = "2.0.0";

/// IMAP 连接加密方式
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TlsMode {
    /// 993 端口隐式 SSL/TLS
    Ssl,
    /// 143 端口显式 STARTTLS 升级
    StartTls,
}

impl TlsMode {
    /// 解析前端或数据库中的加密方式字符串（非法值回退 SSL）
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "starttls" | "143" => Self::StartTls,
            _ => Self::Ssl,
        }
    }

    /// 输出落库与前端契约使用的加密方式标识
    pub fn id(self) -> &'static str {
        match self {
            Self::Ssl => "ssl",
            Self::StartTls => "starttls",
        }
    }

    /// 该加密方式的默认端口
    pub fn default_port(self) -> u16 {
        match self {
            Self::Ssl => 993,
            Self::StartTls => 143,
        }
    }
}

/// 服务商预设参数（全部为非敏感公开信息）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderPreset {
    /// 服务商标识（`qq` / `163` / `enterprise` / `gmail`）
    pub provider_id: &'static str,
    /// 服务商展示名称
    pub label: &'static str,
    /// 默认 IMAP 主机
    pub imap_host: &'static str,
    /// 默认 IMAP 端口
    pub imap_port: u16,
    /// 默认加密方式
    pub tls_mode: TlsMode,
    /// Webmail 网页端地址
    pub webmail_url: &'static str,
    /// 账号徽标默认主题色
    pub color_hex: &'static str,
    /// 是否需要在登录成功后声明 RFC 2971 IMAP ID（腾讯 QQ / 网易 163 均广告 ID 能力）
    pub send_imap_id: bool,
    /// 是否支持 OAuth2 授权登录（仅 Gmail）
    pub supports_oauth: bool,
    /// 是否支持 SASL PLAIN 认证（163 只广告 AUTH=XOAUTH2，不可用 LOGIN 失败后的 PLAIN 兜底）
    pub supports_plain_auth: bool,
    /// 默认 SMTP 主机（留空表示需用户填写，或该服务商暂不支持客户端发件）
    pub smtp_host: &'static str,
    /// 默认 SMTP 端口（465 隐式 TLS，587 STARTTLS）
    pub smtp_port: u16,
    /// 默认 SMTP 加密方式
    pub smtp_tls_mode: TlsMode,
    /// SMTP 认证方式（`plain` 授权码 / `ntlm` 域账号）
    pub smtp_auth: &'static str,
    /// SMTP 投递后服务端是否自动归档至「已发送」（QQ / Gmail 为 true，避免重复 IMAP APPEND）
    pub server_auto_saves_sent: bool,
}

/// 返回全部内置服务商预设（顺序即前端下拉展示顺序）
pub fn provider_presets() -> Vec<ProviderPreset> {
    vec![
        ProviderPreset {
            provider_id: "qq",
            label: "QQ 邮箱",
            imap_host: "imap.qq.com",
            imap_port: 993,
            tls_mode: TlsMode::Ssl,
            webmail_url: "https://mail.qq.com",
            color_hex: "#12b7f5",
            smtp_host: "smtp.qq.com",
            smtp_port: 465,
            smtp_tls_mode: TlsMode::Ssl,
            smtp_auth: "plain",
            send_imap_id: true,
            supports_oauth: false,
            supports_plain_auth: true,
            server_auto_saves_sent: true,
        },
        ProviderPreset {
            provider_id: "163",
            label: "163 邮箱",
            imap_host: "imap.163.com",
            imap_port: 993,
            tls_mode: TlsMode::Ssl,
            webmail_url: "https://mail.163.com",
            color_hex: "#d9271d",
            smtp_host: "smtp.163.com",
            smtp_port: 465,
            smtp_tls_mode: TlsMode::Ssl,
            smtp_auth: "plain",
            // 网易要求客户端在登录后立即声明身份，否则 SELECT 会被拒绝（Unsafe Login）
            send_imap_id: true,
            supports_oauth: false,
            // 163 的 CAPABILITY 只广告 AUTH=XOAUTH2，不支持 SASL PLAIN
            supports_plain_auth: false,
            server_auto_saves_sent: false,
        },
        ProviderPreset {
            provider_id: "enterprise",
            label: "企业邮箱",
            imap_host: "",
            imap_port: 993,
            tls_mode: TlsMode::Ssl,
            webmail_url: "",
            color_hex: "#0f766e",
            // 企业邮箱通常只开放 587 STARTTLS + NTLM，主机需现场填写
            smtp_host: "",
            smtp_port: 587,
            smtp_tls_mode: TlsMode::StartTls,
            smtp_auth: "ntlm",
            send_imap_id: false,
            supports_oauth: false,
            supports_plain_auth: true,
            server_auto_saves_sent: false,
        },
        ProviderPreset {
            provider_id: "gmail",
            label: "Gmail",
            imap_host: "imap.gmail.com",
            imap_port: 993,
            tls_mode: TlsMode::Ssl,
            webmail_url: "https://mail.google.com",
            color_hex: "#ea4335",
            smtp_host: "smtp.gmail.com",
            smtp_port: 465,
            smtp_tls_mode: TlsMode::Ssl,
            smtp_auth: "plain",
            send_imap_id: false,
            // 同时支持应用专用密码 LOGIN 与 OAuth2 XOAUTH2
            supports_oauth: true,
            supports_plain_auth: true,
            server_auto_saves_sent: true,
        },
    ]
}

/// 按服务商标识取预设；未知标识回退至企业邮箱预设（允许自定义主机）
pub fn preset_for(provider_id: &str) -> ProviderPreset {
    let normalized = provider_id.trim().to_ascii_lowercase();
    provider_presets()
        .into_iter()
        .find(|preset| preset.provider_id == normalized)
        .unwrap_or_else(|| {
            provider_presets()
                .into_iter()
                .find(|preset| preset.provider_id == "enterprise")
                .expect("内置预设必须包含企业邮箱")
        })
}

/// 解析最终写入数据库的 Webmail 地址：自定义优先，其次服务商默认（企业邮箱支持按邮箱域名推断）
pub fn resolve_webmail_url(provider_id: &str, custom: Option<&str>) -> String {
    if let Some(url) = custom.map(str::trim).filter(|value| !value.is_empty()) {
        return url.to_string();
    }
    preset_for(provider_id).webmail_url.to_string()
}

/// 从邮箱地址后缀推断企业 Webmail 入口（如 `ops@example.com` -> `https://mail.example.com`）
pub fn infer_webmail_url_from_email(email: &str) -> Option<String> {
    let trimmed = email.trim();
    let (_, domain) = trimmed.split_once('@')?;
    let domain = domain.trim().to_ascii_lowercase();
    if domain.is_empty()
        || !domain.contains('.')
        || domain.chars().any(|ch| ch.is_whitespace() || ch == '/')
    {
        return None;
    }
    Some(format!("https://mail.{domain}"))
}

/// 将每账号拉取条数规范化到 10~50 区间（缺省 25）
pub fn normalize_fetch_limit(limit: u32) -> u32 {
    if limit == 0 {
        return DEFAULT_FETCH_LIMIT;
    }
    limit.clamp(MIN_FETCH_LIMIT, MAX_FETCH_LIMIT)
}

/// 构造 RFC 2971 `ID` 客户端标识命令（QQ / 163 登录成功后立即发送）
pub fn build_imap_id_command() -> String {
    format!(
        "ID (\"name\" \"{CLIENT_ID_NAME}\" \"version\" \"{CLIENT_ID_VERSION}\" \"vendor\" \"{CLIENT_ID_NAME}\" \"support-email\" \"support@deck-pane.local\")"
    )
}

/// 识别常见服务商认证错误，返回可直接展示给用户的中文排查提示
pub fn provider_error_hint(provider_id: &str, message: &str) -> Option<&'static str> {
    let lowered = message.to_ascii_lowercase();
    if lowered.contains("unsafe login") {
        return Some(
            "网易邮箱要求客户端在登录后声明身份（本客户端已自动发送 IMAP ID）；若仍失败，请确认已在网页端开启 IMAP 服务并使用授权码登录",
        );
    }
    if lowered.contains("application-specific password") {
        return Some(
            "Gmail 要求应用专用密码：请在开启两步验证后生成应用专用密码，或改用 OAuth2 浏览器授权（走 HTTPS 443）",
        );
    }
    if preset_for(provider_id).provider_id == "gmail"
        && (lowered.contains("993")
            || lowered.contains("unexpected eof")
            || lowered.contains("放行 993 端口"))
    {
        return Some(
            "多数代理节点会封禁 IMAP 993 邮件端口；可将登录方式切换为「OAuth2（走 HTTPS 443）」彻底绕过邮件端口限制",
        );
    }
    if lowered.contains("authenticationfailed")
        || lowered.contains("authentication failed")
        || lowered.contains("login fail")
        || lowered.contains("invalid credentials")
        || lowered.contains("authenticate failed")
    {
        return Some(match preset_for(provider_id).provider_id {
            "qq" => {
                "QQ 邮箱必须使用网页端生成的 16 位授权码（不是 QQ 登录密码），并先在「设置 - 账号与安全 - 安全设置」开启 IMAP 服务"
            }
            "163" => {
                "网易邮箱需在网页端开启 IMAP 服务并用授权码登录（不是邮箱登录密码）"
            }
            "gmail" => {
                "Gmail 需使用应用专用密码（开启两步验证后生成），或改用 OAuth2 浏览器授权"
            }
            _ => {
                "请确认填入的是「授权码 / 应用专用密码」而非邮箱登录密码，并已在网页端开启 IMAP 服务"
            }
        });
    }
    None
}

/// 为原始错误信息追加服务商排查提示（无法识别时原样返回）
pub fn with_provider_hint(provider_id: &str, message: &str) -> String {
    match provider_error_hint(provider_id, message) {
        Some(hint) => format!("{message}｜提示：{hint}"),
        None => message.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qq_preset_uses_ssl_993_and_qq_webmail() {
        let preset = preset_for("qq");
        assert_eq!(preset.imap_host, "imap.qq.com");
        assert_eq!(preset.imap_port, 993);
        assert_eq!(preset.tls_mode, TlsMode::Ssl);
        assert_eq!(preset.webmail_url, "https://mail.qq.com");
        // QQ 的 CAPABILITY 广告 ID 能力，登录后声明身份可规避腾讯风控
        assert!(preset.send_imap_id);
        assert!(preset.supports_plain_auth);
        assert!(preset.server_auto_saves_sent);
    }

    #[test]
    fn netease_163_preset_requires_rfc2971_imap_id_after_login() {
        let preset = preset_for("163");
        assert_eq!(preset.imap_host, "imap.163.com");
        assert_eq!(preset.imap_port, 993);
        assert!(preset.send_imap_id);
        // 163 不支持 SASL PLAIN，登录失败时不应改用 PLAIN 重试
        assert!(!preset.supports_plain_auth);
        assert_eq!(preset.webmail_url, "https://mail.163.com");

        let command = build_imap_id_command();
        assert!(command.starts_with("ID (\"name\" \""));
        assert!(command.contains(CLIENT_ID_NAME));
        assert!(command.contains(CLIENT_ID_VERSION));
        // 参数必须成对出现（成对双引号数量为 4 的倍数）
        assert_eq!(command.matches('"').count() % 4, 0);
    }

    #[test]
    fn enterprise_preset_does_not_hardcode_host_and_supports_custom_values() {
        let preset = preset_for("enterprise");
        assert_eq!(preset.imap_host, "");
        assert_eq!(preset.imap_port, 993);
        assert_eq!(preset.webmail_url, "");

        // 自定义主机与 Webmail 必须原样保留
        assert_eq!(
            resolve_webmail_url("enterprise", Some("https://mail.example.com")),
            "https://mail.example.com"
        );
        assert_eq!(resolve_webmail_url("enterprise", Some("   ")), "");
        assert_eq!(
            infer_webmail_url_from_email("ops@example.com").as_deref(),
            Some("https://mail.example.com")
        );
        assert_eq!(infer_webmail_url_from_email("invalid-email"), None);
    }

    #[test]
    fn gmail_preset_supports_oauth2_and_app_password() {
        let preset = preset_for("gmail");
        assert_eq!(preset.imap_host, "imap.gmail.com");
        assert_eq!(preset.imap_port, 993);
        assert_eq!(preset.webmail_url, "https://mail.google.com");
        assert!(preset.supports_oauth);
        assert!(!preset.send_imap_id);
        assert!(preset.server_auto_saves_sent);
        assert!(!preset_for("163").server_auto_saves_sent);
        assert!(!preset_for("enterprise").server_auto_saves_sent);
    }

    #[test]
    fn unknown_provider_falls_back_to_enterprise_preset() {
        let preset = preset_for("unknown-mailbox");
        assert_eq!(preset.provider_id, "enterprise");
        assert_eq!(preset.imap_host, "");
    }

    #[test]
    fn tls_mode_parses_and_reports_default_ports() {
        assert_eq!(TlsMode::parse("starttls"), TlsMode::StartTls);
        assert_eq!(TlsMode::parse("STARTTLS"), TlsMode::StartTls);
        assert_eq!(TlsMode::parse("143"), TlsMode::StartTls);
        assert_eq!(TlsMode::parse("ssl"), TlsMode::Ssl);
        assert_eq!(TlsMode::parse("bogus"), TlsMode::Ssl);
        assert_eq!(TlsMode::StartTls.id(), "starttls");
        assert_eq!(TlsMode::Ssl.default_port(), 993);
        assert_eq!(TlsMode::StartTls.default_port(), 143);
    }

    #[test]
    fn fetch_limit_is_clamped_into_supported_range() {
        assert_eq!(normalize_fetch_limit(0), DEFAULT_FETCH_LIMIT);
        assert_eq!(normalize_fetch_limit(1), MIN_FETCH_LIMIT);
        assert_eq!(normalize_fetch_limit(25), 25);
        assert_eq!(normalize_fetch_limit(500), MAX_FETCH_LIMIT);
    }

    #[test]
    fn qq_authentication_failure_maps_to_authorization_code_hint() {
        // 真实 QQ 邮箱返回的原始错误文案
        let raw = "[AUTHENTICATIONFAILED] Login fail. Account is abnormal, service is not open, password is incorrect, login frequency limited, or system is busy.";
        let hint = provider_error_hint("qq", raw).expect("QQ 认证失败必须给出排查提示");
        assert!(hint.contains("授权码"));
        assert!(hint.contains("IMAP"));

        let decorated = with_provider_hint("qq", raw);
        assert!(decorated.starts_with(raw));
        assert!(decorated.contains("提示："));
    }

    #[test]
    fn netease_unsafe_login_and_gmail_hints_are_specific() {
        let unsafe_login =
            provider_error_hint("163", "NO SELECT Unsafe Login. Please contact kefu@188.com")
                .expect("Unsafe Login 必须给出提示");
        assert!(unsafe_login.contains("IMAP ID"));

        let gmail = provider_error_hint("gmail", "WEBLOGIN Application-specific password required")
            .expect("Gmail 应用专用密码错误必须给出提示");
        assert!(gmail.contains("应用专用密码"));

        let enterprise =
            provider_error_hint("enterprise", "LOGIN failed").expect("通用认证失败必须给出提示");
        assert!(enterprise.contains("授权码"));
    }

    #[test]
    fn unrelated_errors_are_returned_unchanged() {
        assert!(provider_error_hint("qq", "连接 imap.qq.com:993 失败: 拒绝连接").is_none());
        let raw = "TLS 握手失败（imap.qq.com:993）：算法不同";
        assert_eq!(with_provider_hint("qq", raw), raw);
    }
}
