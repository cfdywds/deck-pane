// NTLMv2 客户端（MS-NLMP）：企业 Exchange 的 SMTP 只广告 AUTH NTLM，
// 这里实现 NEGOTIATE / CHALLENGE / AUTHENTICATE 三步消息。
//
// 只依赖 RustCrypto 的 MD4 / MD5 / HMAC-MD5，不引入 FFI 与系统 SSPI：
// 客户端机器未加入域，必须显式携带账号密码，纯 Rust 实现更容易测试与审计。

use hmac::Mac;
use md4::Digest;
use md5::Md5;
use rand::RngCore;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

/// NTLM 协商标志（MS-NLMP 2.2.2.5）
const FLAG_UNICODE: u32 = 0x0000_0001;
const FLAG_OEM: u32 = 0x0000_0002;
const FLAG_REQUEST_TARGET: u32 = 0x0000_0004;
const FLAG_NTLM: u32 = 0x0000_0200;
const FLAG_ALWAYS_SIGN: u32 = 0x0000_8000;
const FLAG_EXTENDED_SESSION_SECURITY: u32 = 0x0008_0000;
const FLAG_TARGET_INFO: u32 = 0x0080_0000;
const FLAG_VERSION: u32 = 0x0200_0000;
const FLAG_128: u32 = 0x2000_0000;
const FLAG_56: u32 = 0x8000_0000;

/// Type 3 消息允许保留的协商位（不附带 8 字节 Version 与 EncryptedRandomSessionKey 时，
/// 必须清除 VERSION / KEY_EXCH / SIGN / SEAL / OEM 等冲突位，避免被严格 LSASS 拒收）
const SUPPORTED_TYPE3_FLAGS: u32 = FLAG_UNICODE
    | FLAG_REQUEST_TARGET
    | FLAG_NTLM
    | FLAG_ALWAYS_SIGN
    | FLAG_EXTENDED_SESSION_SECURITY
    | FLAG_TARGET_INFO
    | FLAG_128
    | FLAG_56;

/// NTLMSSP 消息签名
const SIGNATURE: &[u8; 8] = b"NTLMSSP\0";
/// 消息类型：NEGOTIATE
const MESSAGE_NEGOTIATE: u32 = 1;
/// 消息类型：CHALLENGE
const MESSAGE_CHALLENGE: u32 = 2;
/// 消息类型：AUTHENTICATE
const MESSAGE_AUTHENTICATE: u32 = 3;
/// AUTHENTICATE 消息固定头长度（不含可选的 Version 与 MIC 字段）
const AUTHENTICATE_HEADER_LEN: usize = 64;
/// AUTHENTICATE 消息含 8 字节 Version 与 16 字节 MIC 时的头长度
const AUTHENTICATE_HEADER_WITH_MIC_LEN: usize = 88;
/// Windows NTLMSSP 版本标识（Windows 10+ / NTLMSSP Revision 15）
const WINDOWS_NTLM_VERSION: [u8; 8] = [0x0A, 0x00, 0xF4, 0x65, 0x00, 0x00, 0x00, 0x0F];
/// 服务器挑战长度
const SERVER_CHALLENGE_LEN: usize = 8;
/// 目标信息 AV 编号
const AV_EOL: u16 = 0x0000;
const AV_NB_DOMAIN: u16 = 0x0002;
const AV_DNS_DOMAIN: u16 = 0x0004;
const AV_FLAGS: u16 = 0x0006;
const AV_TIMESTAMP: u16 = 0x0007;
const AV_TARGET_NAME: u16 = 0x0009;
const AV_CHANNEL_BINDINGS: u16 = 0x000A;
/// MsvAvFlags：表明 Type 3 消息体中携带 16 字节 MIC
const AV_FLAG_MIC_PRESENT: u32 = 0x0000_0002;

/// NTLM 身份：域与账号分离，登录名支持 `域\账号`、UPN 与裸账号三种写法
#[derive(Clone)]
pub struct NtlmIdentity {
    domain: String,
    username: String,
    password: String,
    /// 若用户输入的是 `user@domain` 形式（未带 `\`），保留原始 UPN 供「域拆分」失败时按 SSPI 方式（空域 + 完整 UPN）重试一次
    upn_raw: Option<String>,
}

impl NtlmIdentity {
    /// 解析登录名并绑定密码
    ///
    /// 支持三种形态：`CORP\alice`、`alice@corp.example` 与裸 `alice`。
    /// UPN 形态会把 `@` 之后的部分当作域后缀；AD 域与邮件域不一致时，
    /// 调用方应显式传 `域\账号`，或由上层在拆分失败后退回 `upn_fallback()`。
    pub fn parse(login: &str, password: impl Into<String>) -> Result<Self, String> {
        let trimmed = login.trim();
        if trimmed.is_empty() {
            return Err("NTLM 登录名不能为空：请填写「域\\账号」或登录名".to_string());
        }
        let (domain, username, upn_raw) = match trimmed.split_once('\\') {
            Some((domain, user)) => (domain.trim().to_string(), user.trim().to_string(), None),
            None => match trimmed.split_once('@') {
                Some((user, domain)) => (
                    domain.trim().to_string(),
                    user.trim().to_string(),
                    Some(trimmed.to_string()),
                ),
                None => (String::new(), trimmed.to_string(), None),
            },
        };
        if username.is_empty() {
            return Err("NTLM 登录名缺少账号部分".to_string());
        }
        Ok(Self {
            domain,
            username,
            password: password.into(),
            upn_raw,
        })
    }

    /// 构造标准 Windows SSPI UPN 形态的兜底身份（空域 + 完整 `user@domain`）
    pub fn upn_fallback(&self) -> Option<Self> {
        self.upn_raw.as_ref().map(|upn| Self {
            domain: String::new(),
            username: upn.clone(),
            password: self.password.clone(),
            upn_raw: None,
        })
    }

    /// 根据服务器 Type 2 挑战通告的 AD 域（NetBIOS / DNS）构造有限的重试候选列表
    ///
    /// 用于解决用户按「邮件域\\工号」（如 `mail-suffix.example\\alice`）或 UPN（`alice@mail-suffix.example`）输入、
    /// 而 AD 实际 NetBIOS 域为 `CORP` / `corp.example` 的企业环境，同时最多只补充 2 次候选以免触发 AD 锁号。
    pub fn fallback_candidates(
        &self,
        server_nb_domain: Option<&str>,
        server_dns_domain: Option<&str>,
    ) -> Vec<Self> {
        let mut candidates = Vec::new();
        let mut push_unique = |domain: String, username: String| {
            let same_as_primary = domain.eq_ignore_ascii_case(&self.domain)
                && username.eq_ignore_ascii_case(&self.username);
            let dup = candidates.iter().any(|item: &Self| {
                item.domain.eq_ignore_ascii_case(&domain)
                    && item.username.eq_ignore_ascii_case(&username)
            });
            if !same_as_primary && !dup && !username.trim().is_empty() {
                candidates.push(Self {
                    domain,
                    username,
                    password: self.password.clone(),
                    upn_raw: None,
                });
            }
        };

        if let Some(nb) = server_nb_domain
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            // 若用户输入了不同的域（如把邮件域 `yunda-tec.com` 当成 AD 域），先尝试服务器通告的 NetBIOS 域
            if !self.domain.eq_ignore_ascii_case(nb)
                && !server_dns_domain
                    .is_some_and(|dns| self.domain.eq_ignore_ascii_case(dns.trim()))
            {
                push_unique(nb.to_string(), self.username.clone());
            }
        }

        if let Some(upn) = self.upn_raw.as_ref() {
            push_unique(String::new(), upn.clone());
        } else if self.domain.contains('.') && !self.username.contains('@') {
            // `邮件后缀\工号` 形式在 AD 上往往对应 UPN `工号@邮件后缀`
            push_unique(String::new(), format!("{}@{}", self.username, self.domain));
        }

        candidates.truncate(2);
        candidates
    }

    /// 域（NetBIOS 或 DNS 后缀）
    pub fn domain(&self) -> &str {
        &self.domain
    }

    /// 账号
    pub fn username(&self) -> &str {
        &self.username
    }

    /// 密码明文：仅供认证瞬间在内存中使用，不得日志化或返回前端
    pub fn password(&self) -> &str {
        &self.password
    }
}

impl std::fmt::Debug for NtlmIdentity {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("NtlmIdentity")
            .field("domain", &self.domain)
            .field("username", &self.username)
            .field("password", &"<REDACTED>")
            .finish()
    }
}

/// 服务器 CHALLENGE 消息中与响应计算相关的字段
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NtlmChallenge {
    /// 协商标志
    pub flags: u32,
    /// 8 字节服务器挑战
    pub server_challenge: [u8; SERVER_CHALLENGE_LEN],
    /// 目标信息 AV 对原始字节（可能为空）
    pub target_info: Vec<u8>,
}

/// 构造 NEGOTIATE（Type 1）消息
pub fn negotiate_message() -> Vec<u8> {
    build_negotiate_message(false)
}

/// 构造携带 Windows NTLMSSP 版本标识的 NEGOTIATE（Type 1）消息（用于支持 MIC / 通道绑定）
pub fn negotiate_message_with_version() -> Vec<u8> {
    build_negotiate_message(true)
}

fn build_negotiate_message(with_version: bool) -> Vec<u8> {
    let mut flags = FLAG_UNICODE
        | FLAG_OEM
        | FLAG_REQUEST_TARGET
        | FLAG_NTLM
        | FLAG_ALWAYS_SIGN
        | FLAG_EXTENDED_SESSION_SECURITY
        | FLAG_TARGET_INFO
        | FLAG_128
        | FLAG_56;
    if with_version {
        flags |= FLAG_VERSION;
    }
    let cap = if with_version { 40 } else { 32 };
    let mut message = Vec::with_capacity(cap);
    message.extend_from_slice(SIGNATURE);
    message.extend_from_slice(&MESSAGE_NEGOTIATE.to_le_bytes());
    message.extend_from_slice(&flags.to_le_bytes());
    // DomainNameFields 与 WorkstationFields 均为空
    message.extend_from_slice(&0u16.to_le_bytes());
    message.extend_from_slice(&0u16.to_le_bytes());
    message.extend_from_slice(&0u32.to_le_bytes());
    message.extend_from_slice(&0u16.to_le_bytes());
    message.extend_from_slice(&0u16.to_le_bytes());
    message.extend_from_slice(&0u32.to_le_bytes());
    if with_version {
        message.extend_from_slice(&WINDOWS_NTLM_VERSION);
    }
    message
}

/// 从 Type 2 CHALLENGE 消息提取服务器通告的 NetBIOS 域与 DNS 域
pub fn challenge_domains(challenge_bytes: &[u8]) -> (Option<String>, Option<String>) {
    let Ok(challenge) = parse_challenge(challenge_bytes) else {
        return (None, None);
    };
    let mut nb_domain = extract_av_utf16(&challenge.target_info, AV_NB_DOMAIN);
    let dns_domain = extract_av_utf16(&challenge.target_info, AV_DNS_DOMAIN);
    if nb_domain.is_none() && (challenge.flags & FLAG_UNICODE) != 0 {
        if let Ok((offset, len)) = read_secbuf(challenge_bytes, 12) {
            if len > 0 && offset.saturating_add(len) <= challenge_bytes.len() {
                nb_domain = decode_utf16le(&challenge_bytes[offset..offset + len]);
            }
        }
    }
    (nb_domain, dns_domain)
}

/// 解析服务器 CHALLENGE（Type 2）消息
pub fn parse_challenge(bytes: &[u8]) -> Result<NtlmChallenge, String> {
    if bytes.len() < 32 {
        return Err(format!("NTLM 挑战消息过短（{} 字节）", bytes.len()));
    }
    if &bytes[0..8] != SIGNATURE {
        return Err("NTLM 挑战消息签名不匹配".to_string());
    }
    let message_type = read_u32(bytes, 8)?;
    if message_type != MESSAGE_CHALLENGE {
        return Err(format!("NTLM 消息类型不是 CHALLENGE：{message_type}"));
    }
    let flags = read_u32(bytes, 20)?;
    let mut server_challenge = [0u8; SERVER_CHALLENGE_LEN];
    server_challenge.copy_from_slice(&bytes[24..32]);
    let target_info = if bytes.len() >= 48 {
        let (offset, length) = read_secbuf(bytes, 40)?;
        if length == 0 {
            Vec::new()
        } else {
            let end = offset
                .checked_add(length)
                .ok_or_else(|| "NTLM 目标信息长度溢出".to_string())?;
            if end > bytes.len() {
                return Err("NTLM 目标信息越界".to_string());
            }
            bytes[offset..end].to_vec()
        }
    } else {
        Vec::new()
    };
    Ok(NtlmChallenge {
        flags,
        server_challenge,
        target_info,
    })
}

/// 计算 NT 哈希：MD4(UTF-16LE(密码))
pub fn nt_hash(password: &str) -> [u8; 16] {
    let mut hasher = md4::Md4::new();
    hasher.update(utf16le(password));
    hasher.finalize().into()
}

/// 计算 NTOWFv2：HMAC-MD5(NT 哈希, UTF-16LE(UPPER(账号) + 域))
pub fn ntowf_v2(nt_hash: &[u8; 16], username: &str, domain: &str) -> [u8; 16] {
    let mut material = utf16le(&username.to_uppercase());
    material.extend_from_slice(&utf16le(domain));
    hmac_md5(nt_hash, &material)
}

/// HTTPS / IIS Extended Protection (EPA) 所需的 NTLM 通道绑定上下文
#[derive(Debug, Clone, Default)]
pub struct NtlmChannelBinding<'a> {
    /// 目标服务 SPN（如 `HTTP/mail.corp.example`），用于写入 `MsvAvTargetName`
    pub target_spn: Option<&'a str>,
    /// RFC 5929 `tls-server-end-point` 原始证书摘要，用于写入 `MsvAvChannelBindings`
    pub tls_server_end_point: Option<&'a [u8]>,
}

/// 根据服务器挑战构造 AUTHENTICATE（Type 3）消息
///
/// 时间戳遵循 MS-NLMP：服务端在目标信息里给了 MsvAvTimestamp 就复用，
/// 否则使用本地当前时间；客户端挑战随机生成，保证每次响应不同。
pub fn authenticate_message(
    challenge_bytes: &[u8],
    identity: &NtlmIdentity,
) -> Result<Vec<u8>, String> {
    authenticate_message_internal(&[], challenge_bytes, identity, None)
}

/// 构造携带 `MsvAvTargetName`、`MsvAvChannelBindings` 与 16 字节 `MIC` 的 Type 3 消息（IIS/Exchange HTTPS EPA 必需）
pub fn authenticate_message_with_binding(
    type1_bytes: &[u8],
    challenge_bytes: &[u8],
    identity: &NtlmIdentity,
    binding: &NtlmChannelBinding<'_>,
) -> Result<Vec<u8>, String> {
    authenticate_message_internal(type1_bytes, challenge_bytes, identity, Some(binding))
}

fn authenticate_message_internal(
    type1_bytes: &[u8],
    challenge_bytes: &[u8],
    identity: &NtlmIdentity,
    binding: Option<&NtlmChannelBinding<'_>>,
) -> Result<Vec<u8>, String> {
    let challenge = parse_challenge(challenge_bytes)?;
    let ntowf = ntowf_v2(
        &nt_hash(identity.password()),
        identity.username(),
        identity.domain(),
    );

    let client_challenge = random_bytes::<8>();
    let timestamp = server_timestamp(&challenge.target_info).unwrap_or_else(filetime_now);
    let include_mic_and_cbt = binding.is_some();
    let target_info = match binding {
        Some(ctx) => build_binding_target_info(&challenge.target_info, ctx),
        None => challenge.target_info.clone(),
    };
    let blob = build_blob(
        &client_challenge,
        timestamp,
        &target_info,
        include_mic_and_cbt,
    );

    let mut proof_input = Vec::with_capacity(SERVER_CHALLENGE_LEN + blob.len());
    proof_input.extend_from_slice(&challenge.server_challenge);
    proof_input.extend_from_slice(&blob);
    let proof = hmac_md5(&ntowf, &proof_input);

    let mut nt_response = Vec::with_capacity(proof.len() + blob.len());
    nt_response.extend_from_slice(&proof);
    nt_response.extend_from_slice(&blob);

    // LM 响应留空（24 个零字节）：NTLMv2 场景下服务端以 NT 响应为准
    let lm_response = [0u8; 24];
    let domain = utf16le(identity.domain());
    let username = utf16le(identity.username());
    let workstation = utf16le("");

    let header_len = if include_mic_and_cbt {
        AUTHENTICATE_HEADER_WITH_MIC_LEN
    } else {
        AUTHENTICATE_HEADER_LEN
    };
    let lm_offset = header_len as u32;
    let nt_offset = lm_offset + lm_response.len() as u32;
    let domain_offset = nt_offset + nt_response.len() as u32;
    let username_offset = domain_offset + domain.len() as u32;
    let workstation_offset = username_offset + username.len() as u32;
    let session_key_offset = workstation_offset + workstation.len() as u32;

    let mut flags = (challenge.flags & SUPPORTED_TYPE3_FLAGS)
        | FLAG_UNICODE
        | FLAG_NTLM
        | FLAG_EXTENDED_SESSION_SECURITY;
    if include_mic_and_cbt {
        flags |= FLAG_VERSION | FLAG_TARGET_INFO;
    } else if !challenge.target_info.is_empty() {
        flags |= FLAG_TARGET_INFO;
    } else {
        flags &= !FLAG_TARGET_INFO;
    }

    let mut message = Vec::with_capacity(header_len + 24 + nt_response.len() + 256);
    message.extend_from_slice(SIGNATURE);
    message.extend_from_slice(&MESSAGE_AUTHENTICATE.to_le_bytes());
    push_secbuf(&mut message, lm_response.len() as u16, lm_offset);
    push_secbuf(&mut message, nt_response.len() as u16, nt_offset);
    push_secbuf(&mut message, domain.len() as u16, domain_offset);
    push_secbuf(&mut message, username.len() as u16, username_offset);
    push_secbuf(&mut message, workstation.len() as u16, workstation_offset);
    push_secbuf(&mut message, 0, session_key_offset);
    message.extend_from_slice(&flags.to_le_bytes());
    if include_mic_and_cbt {
        message.extend_from_slice(&WINDOWS_NTLM_VERSION);
        // 16 字节 MIC 占位（先置零，拼接完整消息后再回填）
        message.extend_from_slice(&[0u8; 16]);
    }
    message.extend_from_slice(&lm_response);
    message.extend_from_slice(&nt_response);
    message.extend_from_slice(&domain);
    message.extend_from_slice(&username);
    message.extend_from_slice(&workstation);

    if include_mic_and_cbt {
        // 未协商 KEY_EXCH 时，ExportedSessionKey 等于 SessionBaseKey = HMAC_MD5(NTOWFv2, NTProofStr)
        let session_base_key = hmac_md5(&ntowf, &proof);
        let mut mic_input =
            Vec::with_capacity(type1_bytes.len() + challenge_bytes.len() + message.len());
        mic_input.extend_from_slice(type1_bytes);
        mic_input.extend_from_slice(challenge_bytes);
        mic_input.extend_from_slice(&message);
        let mic = hmac_md5(&session_base_key, &mic_input);
        message[72..88].copy_from_slice(&mic);
    }

    Ok(message)
}

/// 拼接 NTLMv2 客户端 blob
fn build_blob(
    client_challenge: &[u8; 8],
    timestamp: u64,
    target_info: &[u8],
    trailing_reserved: bool,
) -> Vec<u8> {
    let mut blob = Vec::with_capacity(28 + target_info.len() + 8);
    // MS-NLMP 2.2.2.7 NTLMv2_CLIENT_CHALLENGE: RespType(1) + HiRespType(1) + Reserved1(2) + Reserved2(4) = 8 字节头部
    blob.extend_from_slice(&[0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    blob.extend_from_slice(&timestamp.to_le_bytes());
    blob.extend_from_slice(client_challenge);
    blob.extend_from_slice(&[0x00, 0x00, 0x00, 0x00]); // Reserved3(4)
    blob.extend_from_slice(target_info);
    // 目标信息若已带 EOL，非绑定模式保持兼容，绑定模式额外补齐 MS-NLMP 2.2.2.7 尾部 4 字节零填充
    if trailing_reserved || !ends_with_eol(target_info) {
        blob.extend_from_slice(&[0x00, 0x00, 0x00, 0x00]);
    }
    blob
}

/// 构造附加 `MsvAvFlags`、`MsvAvChannelBindings` 与 `MsvAvTargetName` 的 TargetInfo
fn build_binding_target_info(
    server_target_info: &[u8],
    binding: &NtlmChannelBinding<'_>,
) -> Vec<u8> {
    let mut pairs = strip_av_eol(server_target_info);
    push_av_pair(&mut pairs, AV_FLAGS, &AV_FLAG_MIC_PRESENT.to_le_bytes());

    let cbt_md5 = match binding
        .tls_server_end_point
        .filter(|bytes| !bytes.is_empty())
    {
        Some(endpoint) => rfc2744_channel_binding_md5(endpoint),
        None => [0u8; 16],
    };
    push_av_pair(&mut pairs, AV_CHANNEL_BINDINGS, &cbt_md5);

    if let Some(spn) = binding
        .target_spn
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        push_av_pair(&mut pairs, AV_TARGET_NAME, &utf16le(spn));
    }

    pairs.extend_from_slice(&AV_EOL.to_le_bytes());
    pairs.extend_from_slice(&0u16.to_le_bytes());
    pairs
}

/// 按 MS-NLMP 3.1.5.1.2 / RFC 2744 计算 `MsvAvChannelBindings` 16 字节 MD5 摘要
fn rfc2744_channel_binding_md5(endpoint_digest: &[u8]) -> [u8; 16] {
    const PREFIX: &[u8] = b"tls-server-end-point:";
    let app_len = PREFIX.len() + endpoint_digest.len();
    let mut buf = Vec::with_capacity(20 + app_len);
    buf.extend_from_slice(&[0u8; 16]); // initiator_addrtype + initiator_len + acceptor_addrtype + acceptor_len
    buf.extend_from_slice(&(app_len as u32).to_le_bytes());
    buf.extend_from_slice(PREFIX);
    buf.extend_from_slice(endpoint_digest);
    Md5::digest(&buf).into()
}

fn push_av_pair(out: &mut Vec<u8>, av_id: u16, value: &[u8]) {
    out.extend_from_slice(&av_id.to_le_bytes());
    out.extend_from_slice(&(value.len() as u16).to_le_bytes());
    out.extend_from_slice(value);
}

fn strip_av_eol(target_info: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(target_info.len() + 64);
    let mut index = 0usize;
    while index + 4 <= target_info.len() {
        let av_id = u16::from_le_bytes([target_info[index], target_info[index + 1]]);
        let av_len = u16::from_le_bytes([target_info[index + 2], target_info[index + 3]]) as usize;
        if av_id == AV_EOL || index + 4 + av_len > target_info.len() {
            break;
        }
        // 跳过旧的 Flags / ChannelBindings / TargetName，由客户端重新生成
        if av_id != AV_FLAGS && av_id != AV_CHANNEL_BINDINGS && av_id != AV_TARGET_NAME {
            out.extend_from_slice(&target_info[index..index + 4 + av_len]);
        }
        index += 4 + av_len;
    }
    out
}

fn extract_av_utf16(target_info: &[u8], target_id: u16) -> Option<String> {
    let mut index = 0usize;
    while index + 4 <= target_info.len() {
        let av_id = u16::from_le_bytes([target_info[index], target_info[index + 1]]);
        let av_len = u16::from_le_bytes([target_info[index + 2], target_info[index + 3]]) as usize;
        index += 4;
        if av_id == AV_EOL || index + av_len > target_info.len() {
            break;
        }
        if av_id == target_id && av_len > 0 {
            return decode_utf16le(&target_info[index..index + av_len]);
        }
        index += av_len;
    }
    None
}

fn decode_utf16le(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 2 || !bytes.len().is_multiple_of(2) {
        return None;
    }
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes(*pair))
        .collect();
    let text = String::from_utf16_lossy(&units).trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// 判断目标信息是否以 EOL 结束
fn ends_with_eol(target_info: &[u8]) -> bool {
    target_info.len() >= 4 && target_info[target_info.len() - 4..] == [0, 0, 0, 0]
}

/// 从目标信息中取服务端时间戳（MsvAvTimestamp）
fn server_timestamp(target_info: &[u8]) -> Option<u64> {
    let mut index = 0usize;
    while index + 4 <= target_info.len() {
        let av_id = u16::from_le_bytes([target_info[index], target_info[index + 1]]);
        let av_len = u16::from_le_bytes([target_info[index + 2], target_info[index + 3]]) as usize;
        index += 4;
        if av_id == AV_EOL {
            return None;
        }
        if index + av_len > target_info.len() {
            return None;
        }
        if av_id == AV_TIMESTAMP && av_len == 8 {
            let mut value = [0u8; 8];
            value.copy_from_slice(&target_info[index..index + 8]);
            return Some(u64::from_le_bytes(value));
        }
        index += av_len;
    }
    None
}

/// 当前时间的 Windows FILETIME（1601-01-01 起的 100 纳秒数）
fn filetime_now() -> u64 {
    let unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    // 1601-01-01 到 1970-01-01 之间的秒数
    const EPOCH_DIFFERENCE_SECS: u64 = 11_644_473_600;
    (unix.as_secs() + EPOCH_DIFFERENCE_SECS) * 10_000_000 + u64::from(unix.subsec_nanos()) / 100
}

/// 字符串转 UTF-16LE
fn utf16le(text: &str) -> Vec<u8> {
    text.encode_utf16().flat_map(u16::to_le_bytes).collect()
}

/// HMAC-MD5
fn hmac_md5(key: &[u8], data: &[u8]) -> [u8; 16] {
    let mut mac =
        <hmac::Hmac<md5::Md5> as Mac>::new_from_slice(key).expect("HMAC 支持任意长度密钥");
    mac.update(data);
    mac.finalize().into_bytes().into()
}

/// 读取小端 u32
fn read_u32(bytes: &[u8], offset: usize) -> Result<u32, String> {
    let end = offset + 4;
    if end > bytes.len() {
        return Err(format!("NTLM 消息在偏移 {offset} 处截断"));
    }
    Ok(u32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ]))
}

/// 读取安全缓冲区（长度 + 偏移）
fn read_secbuf(bytes: &[u8], offset: usize) -> Result<(usize, usize), String> {
    let end = offset + 8;
    if end > bytes.len() {
        return Err("NTLM 安全缓冲区越界".to_string());
    }
    let length = u16::from_le_bytes([bytes[offset], bytes[offset + 1]]) as usize;
    let data_offset = u32::from_le_bytes([
        bytes[offset + 4],
        bytes[offset + 5],
        bytes[offset + 6],
        bytes[offset + 7],
    ]) as usize;
    Ok((data_offset, length))
}

/// 写入安全缓冲区（长度 + 最大长度 + 偏移）
fn push_secbuf(message: &mut Vec<u8>, length: u16, offset: u32) {
    message.extend_from_slice(&length.to_le_bytes());
    message.extend_from_slice(&length.to_le_bytes());
    message.extend_from_slice(&offset.to_le_bytes());
}

/// 生成指定长度的随机字节
fn random_bytes<const N: usize>() -> [u8; N] {
    let mut buffer = [0u8; N];
    rand::thread_rng().fill_bytes(&mut buffer);
    buffer
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    #[test]
    fn md4_matches_rfc1320_vectors() {
        // RFC 1320 附录 A.5 的公开测试向量
        assert_eq!(hex(&md4_digest(b"")), "31d6cfe0d16ae931b73c59d7e0c089c0");
        assert_eq!(hex(&md4_digest(b"abc")), "a448017aaf21d8525fc10ae87aa6729d");
        assert_eq!(
            hex(&md4_digest(b"message digest")),
            "d9130a8164549fe818874806e1c7014b"
        );
    }

    #[test]
    fn hmac_md5_matches_rfc2202_vector() {
        // RFC 2202 测试用例 1
        let key = [0x0bu8; 16];
        assert_eq!(
            hex(&hmac_md5(&key, b"Hi There")),
            "9294727a3638bb1c13f48ef8158bfc9d"
        );
    }

    #[test]
    fn password_is_hashed_as_utf16le() {
        assert_eq!(utf16le("abc"), vec![0x61, 0x00, 0x62, 0x00, 0x63, 0x00]);
        // UTF-16LE 下中文占两个编码单元
        assert_eq!(utf16le("密").len(), 2);
    }

    #[test]
    fn login_name_accepts_domain_user_upn_and_bare_account() {
        let domain_user = NtlmIdentity::parse("CORP\\alice", "secret").unwrap();
        assert_eq!(domain_user.domain(), "CORP");
        assert_eq!(domain_user.username(), "alice");

        let upn = NtlmIdentity::parse("alice@corp.example", "secret").unwrap();
        assert_eq!(upn.domain(), "corp.example");
        assert_eq!(upn.username(), "alice");

        let bare = NtlmIdentity::parse("alice", "secret").unwrap();
        assert_eq!(bare.domain(), "");
        assert_eq!(bare.username(), "alice");

        assert!(NtlmIdentity::parse("   ", "secret").is_err());
        assert!(NtlmIdentity::parse("CORP\\", "secret").is_err());

        // UPN 提供按空域完整用户名重试的兜底，而 `域\账号` 不提供
        let upn_fallback = upn.upn_fallback().unwrap();
        assert_eq!(upn_fallback.domain(), "");
        assert_eq!(upn_fallback.username(), "alice@corp.example");
        assert!(domain_user.upn_fallback().is_none());
        assert!(identity_candidates_contains(
            &domain_user.fallback_candidates(Some("AD_DOM"), Some("ad.example")),
            "AD_DOM",
            "alice"
        ));
    }

    #[test]
    fn type3_strips_unsupported_challenge_flags() {
        const FLAG_SIGN: u32 = 0x0000_0010;
        const FLAG_SEAL: u32 = 0x0000_0020;
        const FLAG_VERSION: u32 = 0x0200_0000;
        const FLAG_KEY_EXCH: u32 = 0x4000_0000;
        let mut challenge = synthetic_challenge();
        // 模拟 Windows Server Challenge 常见的 VERSION / KEY_EXCH / SIGN / SEAL / OEM 位
        let noisy_flags = FLAG_UNICODE
            | FLAG_OEM
            | FLAG_SIGN
            | FLAG_SEAL
            | FLAG_NTLM
            | FLAG_EXTENDED_SESSION_SECURITY
            | FLAG_TARGET_INFO
            | FLAG_VERSION
            | FLAG_KEY_EXCH;
        challenge[20..24].copy_from_slice(&noisy_flags.to_le_bytes());

        let identity = NtlmIdentity::parse("CORP\\alice", "Password").unwrap();
        let type3 = authenticate_message(&challenge, &identity).unwrap();
        let flags = read_u32(&type3, 60).unwrap();
        assert_eq!(flags & FLAG_VERSION, 0);
        assert_eq!(flags & FLAG_KEY_EXCH, 0);
        assert_eq!(flags & FLAG_OEM, 0);
        assert_eq!(flags & FLAG_SIGN, 0);
        assert_eq!(flags & FLAG_SEAL, 0);
        assert_ne!(flags & FLAG_UNICODE, 0);
        assert_ne!(flags & FLAG_NTLM, 0);
    }

    #[test]
    fn debug_output_never_leaks_password() {
        let identity = NtlmIdentity::parse("CORP\\alice", "top-secret-value").unwrap();
        let rendered = format!("{identity:?}");
        assert!(rendered.contains("<REDACTED>"));
        assert!(!rendered.contains("top-secret-value"));
    }

    #[test]
    fn negotiate_message_advertises_ntlm_and_unicode() {
        let message = negotiate_message();
        assert_eq!(message.len(), 32);
        assert_eq!(&message[0..8], SIGNATURE);
        assert_eq!(read_u32(&message, 8).unwrap(), MESSAGE_NEGOTIATE);
        let flags = read_u32(&message, 12).unwrap();
        assert_eq!(flags & FLAG_NTLM, FLAG_NTLM);
        assert_eq!(flags & FLAG_UNICODE, FLAG_UNICODE);
        assert_eq!(
            flags & FLAG_EXTENDED_SESSION_SECURITY,
            FLAG_EXTENDED_SESSION_SECURITY
        );
    }

    #[test]
    fn challenge_parses_flags_and_target_info() {
        let bytes = synthetic_challenge();
        let challenge = parse_challenge(&bytes).unwrap();
        assert_eq!(challenge.server_challenge, [1, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(challenge.target_info.len(), 16);
        assert_eq!(server_timestamp(&challenge.target_info), Some(1111));
    }

    #[test]
    fn challenge_rejects_broken_messages() {
        assert!(parse_challenge(&[0u8; 8]).is_err());
        assert!(parse_challenge(&[0u8; 32]).is_err());
        let mut bytes = synthetic_challenge();
        bytes[0] = b'X';
        assert!(parse_challenge(&bytes).is_err());
    }

    #[test]
    fn authenticate_message_embeds_identity_in_utf16le() {
        let challenge = synthetic_challenge();
        let identity = NtlmIdentity::parse("CORP\\alice", "Password").unwrap();
        let message = authenticate_message(&challenge, &identity).unwrap();

        assert_eq!(&message[0..8], SIGNATURE);
        assert_eq!(read_u32(&message, 8).unwrap(), MESSAGE_AUTHENTICATE);

        let (nt_offset, nt_length) = read_secbuf(&message, 20).unwrap();
        assert!(nt_length > 24);
        assert!(nt_offset + nt_length <= message.len());

        let (domain_offset, domain_length) = read_secbuf(&message, 28).unwrap();
        let domain = &message[domain_offset..domain_offset + domain_length];
        assert_eq!(domain, utf16le("CORP").as_slice());

        let (user_offset, user_length) = read_secbuf(&message, 36).unwrap();
        let user = &message[user_offset..user_offset + user_length];
        assert_eq!(user, utf16le("alice").as_slice());
    }

    #[test]
    fn authenticate_response_changes_with_server_challenge() {
        let identity = NtlmIdentity::parse("CORP\\alice", "Password").unwrap();
        let first = authenticate_message(&synthetic_challenge(), &identity).unwrap();
        let mut other = synthetic_challenge();
        other[24] = 0xAA;
        let second = authenticate_message(&other, &identity).unwrap();
        // NT 响应区（同样长度）必须不同
        let (offset, length) = read_secbuf(&first, 20).unwrap();
        let (other_offset, other_length) = read_secbuf(&second, 20).unwrap();
        assert_eq!(length, other_length);
        assert_ne!(
            &first[offset..offset + length],
            &second[other_offset..other_offset + other_length]
        );
    }

    fn identity_candidates_contains(items: &[NtlmIdentity], dom: &str, usr: &str) -> bool {
        items
            .iter()
            .any(|item| item.domain() == dom && item.username() == usr)
    }

    #[test]
    fn fallback_candidates_map_email_domain_to_ad_domain_and_upn() {
        let slashed = NtlmIdentity::parse("mail-suffix.example\\alice", "secret").unwrap();
        let candidates = slashed.fallback_candidates(Some("CORP"), Some("corp.example"));
        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].domain(), "CORP");
        assert_eq!(candidates[0].username(), "alice");
        assert_eq!(candidates[1].domain(), "");
        assert_eq!(candidates[1].username(), "alice@mail-suffix.example");

        // 已是服务器 AD NetBIOS 域时不再重复生成同一候选
        let ad = NtlmIdentity::parse("CORP\\alice", "secret").unwrap();
        assert!(ad
            .fallback_candidates(Some("CORP"), Some("corp.example"))
            .is_empty());
    }

    #[test]
    fn rfc2744_channel_binding_md5_matches_windows_sspi_vector() {
        let digest = b"0123456789ABCDEF0123456789ABCDEF";
        let md5_bytes = rfc2744_channel_binding_md5(digest);
        assert_eq!(hex(&md5_bytes), "493e8e0e31286a47562ad40a2c418241");
    }

    #[test]
    fn binding_type3_embeds_version_cbt_target_name_and_valid_mic() {
        let type1 = negotiate_message_with_version();
        assert_eq!(type1.len(), 40);
        let challenge = synthetic_challenge_with_domains("CORP", "corp.example");
        let (nb, dns) = challenge_domains(&challenge);
        assert_eq!(nb.as_deref(), Some("CORP"));
        assert_eq!(dns.as_deref(), Some("corp.example"));

        let identity = NtlmIdentity::parse("CORP\\alice", "DummyPassword123!").unwrap();
        let binding = NtlmChannelBinding {
            target_spn: Some("HTTP/exchange.corp.example"),
            tls_server_end_point: Some(b"0123456789ABCDEF0123456789ABCDEF"),
        };
        let type3 =
            authenticate_message_with_binding(&type1, &challenge, &identity, &binding).unwrap();
        assert_ne!(read_u32(&type3, 60).unwrap() & FLAG_VERSION, 0);
        assert_eq!(&type3[64..72], &WINDOWS_NTLM_VERSION);

        let (nt_offset, nt_len) = read_secbuf(&type3, 20).unwrap();
        assert!(nt_offset >= AUTHENTICATE_HEADER_WITH_MIC_LEN);
        let nt_proof = &type3[nt_offset..nt_offset + 16];
        let av_bytes = &type3[nt_offset + 16 + 28..nt_offset + nt_len - 4];
        assert_eq!(
            extract_av_utf16(av_bytes, AV_TARGET_NAME).as_deref(),
            Some("HTTP/exchange.corp.example")
        );

        // 校验 MIC 等于 HMAC_MD5(SessionBaseKey, T1 || T2 || T3_zero_mic)
        let ntowf = ntowf_v2(&nt_hash("DummyPassword123!"), "alice", "CORP");
        let session_base_key = hmac_md5(&ntowf, nt_proof);
        let mut t3_zero = type3.clone();
        t3_zero[72..88].fill(0);
        let mut mic_input = Vec::new();
        mic_input.extend_from_slice(&type1);
        mic_input.extend_from_slice(&challenge);
        mic_input.extend_from_slice(&t3_zero);
        let expected_mic = hmac_md5(&session_base_key, &mic_input);
        assert_eq!(&type3[72..88], &expected_mic);
    }

    /// 构造一条最小可解析的 CHALLENGE（Type 2）消息
    fn synthetic_challenge() -> Vec<u8> {
        synthetic_challenge_bytes(&[])
    }

    fn synthetic_challenge_with_domains(nb_domain: &str, dns_domain: &str) -> Vec<u8> {
        let mut extra = Vec::new();
        push_av_pair(&mut extra, AV_NB_DOMAIN, &utf16le(nb_domain));
        push_av_pair(&mut extra, AV_DNS_DOMAIN, &utf16le(dns_domain));
        synthetic_challenge_bytes(&extra)
    }

    fn synthetic_challenge_bytes(extra_av: &[u8]) -> Vec<u8> {
        let target_info: Vec<u8> = {
            let mut info = Vec::new();
            info.extend_from_slice(extra_av);
            info.extend_from_slice(&AV_TIMESTAMP.to_le_bytes());
            info.extend_from_slice(&8u16.to_le_bytes());
            info.extend_from_slice(&1111u64.to_le_bytes());
            info.extend_from_slice(&AV_EOL.to_le_bytes());
            info.extend_from_slice(&0u16.to_le_bytes());
            info
        };
        let mut message = Vec::new();
        message.extend_from_slice(SIGNATURE);
        message.extend_from_slice(&MESSAGE_CHALLENGE.to_le_bytes());
        message.extend_from_slice(&[0u8; 8]); // TargetName 置空
        message.extend_from_slice(&(FLAG_UNICODE | FLAG_NTLM | FLAG_TARGET_INFO).to_le_bytes());
        message.extend_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]);
        message.extend_from_slice(&[0u8; 8]); // Reserved
        message.extend_from_slice(&(target_info.len() as u16).to_le_bytes());
        message.extend_from_slice(&(target_info.len() as u16).to_le_bytes());
        message.extend_from_slice(&48u32.to_le_bytes());
        message.extend_from_slice(&target_info);
        message
    }

    /// MD4 摘要（测试基元，复用生产实现以保证向量覆盖同一段代码）
    fn md4_digest(data: &[u8]) -> [u8; 16] {
        let mut hasher = md4::Md4::new();
        hasher.update(data);
        hasher.finalize().into()
    }
}
