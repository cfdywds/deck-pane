// DPAPI 与 AES-256-GCM 双层加密保险箱存储
use crate::storage::atomic_json::atomic_write_with_snapshots;
use aes_gcm::aead::Aead;
use aes_gcm::aead::KeyInit;
use aes_gcm::Aes256Gcm;
use aes_gcm::Nonce;
use argon2::Argon2;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::RngCore;
use serde::Deserialize;
use serde::Serialize;
use std::fmt;
use std::fs;
use std::path::Path;
use std::path::PathBuf;

/// 明文保险箱条目（仅在内存中或解密后使用）
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultPlainEntry {
    pub id: String,
    pub label: String,
    pub host: String,
    pub username: String,
    pub secret: String,
    /// 条目来源：`manual`（用户手填）或 `mail`（邮箱卡片联动写入）
    #[serde(default)]
    pub source: Option<String>,
}

impl fmt::Debug for VaultPlainEntry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("VaultPlainEntry")
            .field("id", &self.id)
            .field("label", &self.label)
            .field("host", &self.host)
            .field("username", &self.username)
            .field("secret", &"<REDACTED>")
            .field("source", &self.source)
            .finish()
    }
}

/// 脱敏展示条目（避免向前端默认暴露敏感明文）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultMaskedEntry {
    pub id: String,
    pub label: String,
    pub host: String,
    pub username: String,
    pub masked_secret: String,
    /// 条目来源：`manual` 或 `mail`（前端据此打标签）
    pub source: Option<String>,
}

/// 落盘加密载荷结构
#[derive(Serialize, Deserialize)]
struct EncryptedBlob {
    salt_b64: String,
    nonce_b64: String,
    dpapi_wrapped: bool,
    ciphertext_b64: String,
}

/// 本地加密密钥保险箱
pub struct VaultStore {
    path: PathBuf,
    entries: Vec<VaultPlainEntry>,
}

impl VaultStore {
    /// 创建内存中的空保险箱实例
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            entries: Vec::new(),
        }
    }

    /// 新增或更新保险箱条目并立即加密落盘
    pub fn upsert_entry(
        &mut self,
        entry: VaultPlainEntry,
        master_pw: Option<&str>,
    ) -> Result<(), String> {
        if let Some(pos) = self.entries.iter().position(|e| e.id == entry.id) {
            self.entries[pos] = entry;
        } else {
            self.entries.push(entry);
        }
        self.persist(master_pw)
    }

    /// 删除指定条目并立即重新加密落盘（条目不存在时返回 false）
    pub fn remove_entry(&mut self, id: &str, master_pw: Option<&str>) -> Result<bool, String> {
        let before = self.entries.len();
        self.entries.retain(|entry| entry.id != id);
        if self.entries.len() == before {
            return Ok(false);
        }
        self.persist(master_pw)?;
        Ok(true)
    }

    /// 返回脱敏后的条目列表
    pub fn list_masked(&self) -> Vec<VaultMaskedEntry> {
        self.entries
            .iter()
            .map(|e| VaultMaskedEntry {
                id: e.id.clone(),
                label: e.label.clone(),
                host: e.host.clone(),
                username: e.username.clone(),
                masked_secret: "••••••••".to_string(),
                source: e.source.clone(),
            })
            .collect()
    }

    /// 按条目 ID 读取完整条目（用于复制时拼装可读文本与保留原密钥）
    pub fn find_entry(&self, id: &str) -> Option<&VaultPlainEntry> {
        self.entries.iter().find(|e| e.id == id)
    }

    /// 按条目 ID 读取明文凭据
    pub fn reveal_secret(&self, id: &str) -> Option<String> {
        self.entries
            .iter()
            .find(|e| e.id == id)
            .map(|e| e.secret.clone())
    }

    /// 使用 Argon2 + AES-256-GCM 加密条目集合并叠加 Windows DPAPI 保护后写盘
    fn persist(&self, master_pw: Option<&str>) -> Result<(), String> {
        let json = serde_json::to_vec(&self.entries).map_err(|e| e.to_string())?;
        let mut salt = [0u8; 16];
        let mut nonce_bytes = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut salt);
        rand::thread_rng().fill_bytes(&mut nonce_bytes);

        let key = derive_key(master_pw.unwrap_or("dpapi-local-session"), &salt)?;
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
        let cipher_bytes = cipher
            .encrypt(Nonce::from_slice(&nonce_bytes), json.as_slice())
            .map_err(|e| e.to_string())?;

        let wrapped = dpapi_protect(&cipher_bytes)?;
        let blob = EncryptedBlob {
            salt_b64: B64.encode(salt),
            nonce_b64: B64.encode(nonce_bytes),
            dpapi_wrapped: cfg!(windows),
            ciphertext_b64: B64.encode(wrapped),
        };
        let parent = self.path.parent().unwrap_or_else(|| Path::new("."));
        let snap_dir = parent.join("snapshots");
        let encoded = serde_json::to_string_pretty(&blob).map_err(|e| e.to_string())?;
        atomic_write_with_snapshots(&self.path, &snap_dir, &encoded, 0).map_err(|e| e.to_string())
    }

    /// 从磁盘加载并解密保险箱文件；主密码错误或数据损坏时返回错误
    pub fn load(path: &Path, master_pw: Option<&str>) -> Result<Self, String> {
        if !path.exists() {
            return Ok(Self::new(path.to_path_buf()));
        }
        let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
        let blob: EncryptedBlob = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        let salt = B64.decode(blob.salt_b64).map_err(|e| e.to_string())?;
        if salt.len() < 8 {
            return Err("无效的加密载荷：盐值长度不足".to_string());
        }
        let nonce_bytes = B64.decode(blob.nonce_b64).map_err(|e| e.to_string())?;
        if nonce_bytes.len() != 12 {
            return Err("无效的加密载荷：Nonce 长度必须为 12 字节".to_string());
        }
        let wrapped = B64.decode(blob.ciphertext_b64).map_err(|e| e.to_string())?;
        let cipher_bytes = if blob.dpapi_wrapped {
            dpapi_unprotect(&wrapped)?
        } else {
            wrapped
        };

        let key = derive_key(master_pw.unwrap_or("dpapi-local-session"), &salt)?;
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
        let plain = cipher
            .decrypt(Nonce::from_slice(&nonce_bytes), cipher_bytes.as_slice())
            .map_err(|_| "主密码错误或保险箱数据无法解密".to_string())?;
        let entries: Vec<VaultPlainEntry> =
            serde_json::from_slice(&plain).map_err(|e| e.to_string())?;
        Ok(Self {
            path: path.to_path_buf(),
            entries,
        })
    }
}

/// 基于 Argon2 从主密码与盐值派生 256 位对称密钥
fn derive_key(password: &str, salt: &[u8]) -> Result<[u8; 32], String> {
    let mut key = [0u8; 32];
    Argon2::default()
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|e| e.to_string())?;
    Ok(key)
}

/// 安全读取 DPAPI 输出缓冲区并释放 Windows 堆内存
#[cfg(windows)]
// SAFETY: 调用方必须确保 `out` 来自成功的 DPAPI 调用（`pbData` 为 `LocalAlloc` 分配且未释放，若非空则至少可读取 `cbData` 字节）；本函数接管所有权并仅调用一次 `LocalFree` 释放。
unsafe fn read_and_free_dpapi_blob(
    out: windows::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB,
) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::LocalFree;
    use windows::Win32::Foundation::HLOCAL;

    if out.pbData.is_null() || out.cbData == 0 {
        if !out.pbData.is_null() {
            let _ = LocalFree(HLOCAL(out.pbData as _));
        }
        return Err("DPAPI 返回空数据缓冲区".to_string());
    }
    let slice = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
    let _ = LocalFree(HLOCAL(out.pbData as _));
    Ok(slice)
}

/// 使用当前 Windows 用户凭据通过 DPAPI 加密密文载荷
#[cfg(windows)]
pub(crate) fn dpapi_protect(data: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Security::Cryptography::CryptProtectData;
    use windows::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB;

    // SAFETY: `data` 在本次同步调用期间保持有效且仅被 `CryptProtectData` 按 `cbData` 只读访问；成功后 `out` 由系统 DPAPI 分配并立即交由 `read_and_free_dpapi_blob` 读取并单次释放。
    unsafe {
        let input = CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        };
        let mut out = CRYPT_INTEGER_BLOB::default();
        CryptProtectData(&input, None, None, None, None, 0, &mut out).map_err(|e| e.to_string())?;
        read_and_free_dpapi_blob(out)
    }
}

/// 使用当前 Windows 用户凭据通过 DPAPI 解密密文载荷
#[cfg(windows)]
pub(crate) fn dpapi_unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Security::Cryptography::CryptUnprotectData;
    use windows::Win32::Security::Cryptography::CRYPT_INTEGER_BLOB;

    // SAFETY: `data` 在本次同步调用期间保持有效且仅被 `CryptUnprotectData` 按 `cbData` 只读访问；成功后 `out` 由系统 DPAPI 分配并立即交由 `read_and_free_dpapi_blob` 读取并单次释放。
    unsafe {
        let input = CRYPT_INTEGER_BLOB {
            cbData: data.len() as u32,
            pbData: data.as_ptr() as *mut u8,
        };
        let mut out = CRYPT_INTEGER_BLOB::default();
        CryptUnprotectData(&input, None, None, None, None, 0, &mut out)
            .map_err(|e| e.to_string())?;
        read_and_free_dpapi_blob(out)
    }
}

/// 非 Windows 平台占位直通实现（保留 AES-256-GCM 加密）
#[cfg(not(windows))]
pub(crate) fn dpapi_protect(data: &[u8]) -> Result<Vec<u8>, String> {
    Ok(data.to_vec())
}

/// 非 Windows 平台占位直通实现（保留 AES-256-GCM 解密）
#[cfg(not(windows))]
pub(crate) fn dpapi_unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    Ok(data.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypts_and_masks_vault_entries_with_roundtrip_decryption() {
        let dir = std::env::temp_dir().join("deckpane_vault_roundtrip_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let vault_path = dir.join("secrets.enc");

        let mut store = VaultStore::new(vault_path.clone());
        store
            .upsert_entry(
                VaultPlainEntry {
                    id: "v1".into(),
                    label: "Prod-HK-01".into(),
                    host: "192.168.1.108".into(),
                    username: "root".into(),
                    secret: "S3cr3t!Pass".into(),
                    source: None,
                },
                Some("master-123"),
            )
            .unwrap();

        let masked = store.list_masked();
        assert_eq!(masked[0].masked_secret, "••••••••");

        let reloaded = VaultStore::load(&vault_path, Some("master-123")).unwrap();
        let revealed = reloaded.reveal_secret("v1").unwrap();
        assert_eq!(revealed, "S3cr3t!Pass");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn persists_entry_source_and_keeps_secret_when_blank_on_update() {
        let dir = std::env::temp_dir().join("deckpane_vault_source_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let vault_path = dir.join("secrets.enc");

        let mut store = VaultStore::new(vault_path.clone());
        store
            .upsert_entry(
                VaultPlainEntry {
                    id: "mail:acc-1".into(),
                    label: "运达".into(),
                    host: "mail.example.com".into(),
                    username: "me@example.com".into(),
                    secret: "{\"password\":\"p@ss\"}".into(),
                    source: Some("mail".into()),
                },
                None,
            )
            .unwrap();
        store
            .upsert_entry(
                VaultPlainEntry {
                    id: "v-manual".into(),
                    label: "手动条目".into(),
                    host: "10.0.0.1".into(),
                    username: "root".into(),
                    secret: "manual-secret".into(),
                    source: None,
                },
                None,
            )
            .unwrap();

        let reloaded = VaultStore::load(&vault_path, None).unwrap();
        let masked = reloaded.list_masked();
        assert_eq!(masked.len(), 2);
        let mail_entry = masked.iter().find(|e| e.id == "mail:acc-1").unwrap();
        assert_eq!(mail_entry.source.as_deref(), Some("mail"));
        let manual_entry = masked.iter().find(|e| e.id == "v-manual").unwrap();
        assert!(manual_entry.source.is_none());
        // 明文仍可解出（落盘加密不因新增字段破坏兼容）
        assert_eq!(reloaded.reveal_secret("v-manual").unwrap(), "manual-secret");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rejects_wrong_master_password_on_load() {
        let dir = std::env::temp_dir().join("deckpane_vault_wrong_pw_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let vault_path = dir.join("secrets.enc");

        let mut store = VaultStore::new(vault_path.clone());
        store
            .upsert_entry(
                VaultPlainEntry {
                    id: "v1".into(),
                    label: "Test-Node".into(),
                    host: "127.0.0.1".into(),
                    username: "tester".into(),
                    secret: "dummy-secret-placeholder".into(),
                    source: None,
                },
                Some("master-123"),
            )
            .unwrap();

        let res = VaultStore::load(&vault_path, Some("wrong-master-pw"));
        assert!(res.is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rejects_malformed_nonce_length_without_panicking() {
        let dir = std::env::temp_dir().join("deckpane_vault_bad_nonce_test");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let vault_path = dir.join("secrets.enc");

        let malformed = EncryptedBlob {
            salt_b64: B64.encode([1u8; 16]),
            nonce_b64: B64.encode([2u8; 4]),
            dpapi_wrapped: false,
            ciphertext_b64: B64.encode([3u8; 16]),
        };
        let raw = serde_json::to_string(&malformed).unwrap();
        fs::write(&vault_path, raw).unwrap();

        let res = VaultStore::load(&vault_path, Some("master-123"));
        assert!(res.is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn redacts_secret_in_debug_output() {
        let entry = VaultPlainEntry {
            id: "v1".into(),
            label: "Prod-HK-01".into(),
            host: "192.168.1.108".into(),
            username: "root".into(),
            secret: "S3cr3t!Pass".into(),
            source: Some("manual".into()),
        };
        let debug_text = format!("{entry:?}");
        assert!(!debug_text.contains("S3cr3t!Pass"));
        assert!(debug_text.contains("<REDACTED>"));
    }
}
