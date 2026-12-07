// 邮箱聚合卡片后端模块：服务商预设、IMAP 客户端、Exchange EWS 客户端、SMTP 发件、
// NTLM 认证、富文本 MIME 组装、LDAP 地址簿与 Gmail OAuth2 加密凭据载荷
pub mod ews_client;
pub mod imap_client;
pub mod ldap_client;
pub mod mime;
pub mod ntlm;
pub mod oauth_gmail;
pub mod presets;
pub mod smtp_client;

use serde::Deserialize;
use serde::Serialize;

/// 邮箱凭据载荷：整体序列化后加密写入 VaultStore（key 约定 `mail:<account_id>`）
///
/// 该结构仅在内存与加密载荷中出现，Debug 输出强制脱敏，严禁打印或返回前端。
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MailCredentials {
    /// 应用专用密码 / 邮箱授权码（QQ、163、企业邮箱与 Gmail 应用专用密码）
    pub password: Option<String>,
    /// Gmail OAuth2 自建客户端 ID（非敏感，但与凭据同库保存避免分片）
    pub oauth_client_id: Option<String>,
    /// Gmail OAuth2 客户端密钥
    pub oauth_client_secret: Option<String>,
    /// Gmail OAuth2 长期刷新令牌
    pub oauth_refresh_token: Option<String>,
}

impl std::fmt::Debug for MailCredentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MailCredentials")
            .field("password", &redact_flag(self.password.is_some()))
            .field("oauth_client_id", &self.oauth_client_id)
            .field(
                "oauth_client_secret",
                &redact_flag(self.oauth_client_secret.is_some()),
            )
            .field(
                "oauth_refresh_token",
                &redact_flag(self.oauth_refresh_token.is_some()),
            )
            .finish()
    }
}

/// 按凭据是否存在输出 `<REDACTED>` 或 `None`
fn redact_flag(present: bool) -> &'static str {
    if present {
        "<REDACTED>"
    } else {
        "None"
    }
}

impl MailCredentials {
    /// 是否已保存应用专用密码
    pub fn has_password(&self) -> bool {
        self.password
            .as_deref()
            .map(str::trim)
            .is_some_and(|value| !value.is_empty())
    }

    /// 是否已保存 OAuth2 刷新令牌
    pub fn has_refresh_token(&self) -> bool {
        self.oauth_refresh_token
            .as_deref()
            .map(str::trim)
            .is_some_and(|value| !value.is_empty())
    }

    /// 序列化为可加密落盘的载荷字符串
    pub fn encode(&self) -> Result<String, String> {
        serde_json::to_string(self).map_err(|err| format!("序列化邮箱凭据失败: {err}"))
    }

    /// 从保险箱解密载荷中还原凭据结构
    pub fn decode(raw: &str) -> Result<Self, String> {
        serde_json::from_str(raw).map_err(|err| format!("解析邮箱凭据失败: {err}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_roundtrip_through_encrypted_payload_string() {
        let credentials = MailCredentials {
            password: Some("imap-auth-code".to_string()),
            oauth_client_id: Some("client-id.apps.googleusercontent.com".to_string()),
            oauth_client_secret: Some("client-secret-value".to_string()),
            oauth_refresh_token: Some("1//refresh-token-value".to_string()),
        };
        let encoded = credentials.encode().unwrap();
        let decoded = MailCredentials::decode(&encoded).unwrap();

        assert!(decoded.has_password());
        assert!(decoded.has_refresh_token());
        assert_eq!(decoded.password.as_deref(), Some("imap-auth-code"));
        assert_eq!(
            decoded.oauth_client_id.as_deref(),
            Some("client-id.apps.googleusercontent.com")
        );
        assert!(MailCredentials::decode("not-json").is_err());
    }

    #[test]
    fn credentials_debug_output_redacts_every_secret() {
        let credentials = MailCredentials {
            password: Some("imap-auth-code".to_string()),
            oauth_client_id: Some("client-id".to_string()),
            oauth_client_secret: Some("client-secret-value".to_string()),
            oauth_refresh_token: Some("1//refresh-token-value".to_string()),
        };
        let debug = format!("{credentials:?}");
        assert!(!debug.contains("imap-auth-code"));
        assert!(!debug.contains("client-secret-value"));
        assert!(!debug.contains("1//refresh-token-value"));
        assert!(debug.contains("<REDACTED>"));
        // 非敏感字段保留可读性便于排障
        assert!(debug.contains("client-id"));
    }

    #[test]
    fn empty_credentials_report_no_secret_available() {
        let credentials = MailCredentials {
            password: Some("   ".to_string()),
            ..Default::default()
        };
        assert!(!credentials.has_password());
        assert!(!credentials.has_refresh_token());
    }
}
