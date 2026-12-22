//! AI 服务商 API Key 加密存储（基于 Windows DPAPI）
//!
//! 跨平台说明：
//! - Windows 平台复用 `crate::storage::vault::dpapi_protect` / `dpapi_unprotect`，
//!   由当前 Windows 用户凭据保护密文，磁盘文件不出现任何明文密钥。
//! - 非 Windows 平台上 `dpapi_protect` / `dpapi_unprotect` 为直通占位实现，
//!   不提供系统级密钥加密保护，后续非 Windows 构建仅限使用本地免密模型（如 Ollama）。

use crate::storage::vault::dpapi_protect;
use crate::storage::vault::dpapi_unprotect;
use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;

/// AI 服务商密钥持久化存储
pub struct AiSecretsStore {
    path: PathBuf,
    io_lock: Mutex<()>,
}

impl AiSecretsStore {
    /// 以指定文件路径创建密钥存储实例（运行时通常为 `state.paths.root.join("ai_secrets.enc")`）
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            io_lock: Mutex::new(()),
        }
    }

    /// 写入或更新指定服务商的 API Key（原子落盘）
    pub fn set_key(&self, provider_id: &str, api_key: &str) -> Result<(), String> {
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| "AI 密钥存储锁已损坏".to_string())?;
        let mut map = read_secrets_map(&self.path)?;
        map.insert(provider_id.to_string(), api_key.to_string());
        write_secrets_map(&self.path, &map)
    }

    /// 读取指定服务商的 API Key（不存在时返回 `Ok(None)`）
    pub fn get_key(&self, provider_id: &str) -> Result<Option<String>, String> {
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| "AI 密钥存储锁已损坏".to_string())?;
        let map = read_secrets_map(&self.path)?;
        Ok(map.get(provider_id).cloned())
    }

    /// 检查指定服务商是否已保存非空 API Key
    pub fn has_key(&self, provider_id: &str) -> bool {
        matches!(self.get_key(provider_id), Ok(Some(value)) if !value.is_empty())
    }

    /// 删除指定服务商的 API Key（若不存在则保持幂等成功）
    pub fn remove_key(&self, provider_id: &str) -> Result<(), String> {
        let _guard = self
            .io_lock
            .lock()
            .map_err(|_| "AI 密钥存储锁已损坏".to_string())?;
        let mut map = read_secrets_map(&self.path)?;
        if map.remove(provider_id).is_some() {
            write_secrets_map(&self.path, &map)?;
        }
        Ok(())
    }
}

impl fmt::Debug for AiSecretsStore {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // 严禁输出任何密钥内容，仅展示文件路径与键数量
        let key_count = read_secrets_map(&self.path)
            .map(|map| map.len())
            .unwrap_or(0);
        f.debug_struct("AiSecretsStore")
            .field("path", &self.path)
            .field("key_count", &key_count)
            .finish()
    }
}

/// 生成与目标文件同目录的临时文件名，避免跨分区 rename 失败
fn temp_path_for(target: &Path) -> PathBuf {
    let mut tmp = target.as_os_str().to_os_string();
    tmp.push(".tmp");
    PathBuf::from(tmp)
}

/// 从磁盘读取并解密密钥映射；文件缺失或为空文件时返回空映射
fn read_secrets_map(path: &Path) -> Result<BTreeMap<String, String>, String> {
    if !path.exists() {
        return Ok(BTreeMap::new());
    }
    let encrypted = fs::read(path).map_err(|e| format!("读取 AI 密钥文件失败: {e}"))?;
    if encrypted.is_empty() {
        return Ok(BTreeMap::new());
    }
    let plain = dpapi_unprotect(&encrypted)?;
    if plain.is_empty() {
        return Ok(BTreeMap::new());
    }
    serde_json::from_slice::<BTreeMap<String, String>>(&plain)
        .map_err(|e| format!("解析 AI 密钥数据失败: {e}"))
}

/// 序列化并经 DPAPI 加密后，通过临时文件写入并原子替换目标文件
fn write_secrets_map(path: &Path, map: &BTreeMap<String, String>) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("创建 AI 密钥目录失败: {e}"))?;
        }
    }
    let plain = serde_json::to_vec(map).map_err(|e| format!("序列化 AI 密钥数据失败: {e}"))?;
    let encrypted = dpapi_protect(&plain)?;
    let tmp_path = temp_path_for(path);
    {
        let mut file =
            fs::File::create(&tmp_path).map_err(|e| format!("创建 AI 密钥临时文件失败: {e}"))?;
        file.write_all(&encrypted)
            .map_err(|e| format!("写入 AI 密钥临时文件失败: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("刷新 AI 密钥临时文件失败: {e}"))?;
    }
    fs::rename(&tmp_path, path).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("原子替换 AI 密钥文件失败: {e}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::SystemTime;
    use std::time::UNIX_EPOCH;

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("deckpane_ai_secrets_{label}_{pid}_{nanos}"));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn missing_and_empty_file_return_empty_without_error() {
        let dir = make_temp_dir("empty");
        let path = dir.join("ai_secrets.enc");
        let store = AiSecretsStore::new(path.clone());

        assert_eq!(store.get_key("provider-a").unwrap(), None);
        assert!(!store.has_key("provider-a"));

        fs::write(&path, []).unwrap();
        assert_eq!(store.get_key("provider-a").unwrap(), None);
        assert!(!store.has_key("provider-a"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn set_reload_get_has_and_remove_roundtrip() {
        let dir = make_temp_dir("roundtrip");
        let path = dir.join("ai_secrets.enc");
        let placeholder_a = "test-key-placeholder-alpha";
        let placeholder_b = "test-key-placeholder-beta";

        let store = AiSecretsStore::new(path.clone());
        store.set_key("provider-a", placeholder_a).unwrap();
        store.set_key("provider-b", placeholder_b).unwrap();

        let reloaded = AiSecretsStore::new(path);
        assert!(reloaded.has_key("provider-a"));
        assert!(reloaded.has_key("provider-b"));
        assert!(!reloaded.has_key("provider-c"));
        assert_eq!(
            reloaded.get_key("provider-a").unwrap().as_deref(),
            Some(placeholder_a)
        );
        assert_eq!(
            reloaded.get_key("provider-b").unwrap().as_deref(),
            Some(placeholder_b)
        );

        reloaded.remove_key("provider-a").unwrap();
        assert!(!reloaded.has_key("provider-a"));
        assert_eq!(reloaded.get_key("provider-a").unwrap(), None);
        assert!(reloaded.has_key("provider-b"));

        // 重复删除不存在的键保持幂等成功
        reloaded.remove_key("provider-a").unwrap();

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn debug_output_contains_path_and_count_without_secret_values() {
        let dir = make_temp_dir("debug");
        let path = dir.join("ai_secrets.enc");
        let placeholder = "test-key-placeholder-secret";

        let store = AiSecretsStore::new(path);
        store.set_key("provider-1", placeholder).unwrap();

        let debug_text = format!("{store:?}");
        assert!(!debug_text.contains(placeholder));
        assert!(debug_text.contains("ai_secrets.enc"));
        assert!(debug_text.contains("key_count: 1"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn persisted_file_does_not_contain_plaintext_key_on_windows() {
        let dir = make_temp_dir("ciphertext");
        let path = dir.join("ai_secrets.enc");
        let placeholder = "test-key-placeholder-windows-dpapi";

        let store = AiSecretsStore::new(path.clone());
        store.set_key("provider-win", placeholder).unwrap();

        let raw_bytes = fs::read(&path).unwrap();
        assert!(!raw_bytes.is_empty());
        let needle = placeholder.as_bytes();
        let contains_plain = raw_bytes.windows(needle.len()).any(|w| w == needle);
        assert!(!contains_plain, "DPAPI 加密后的文件不应包含明文密钥");

        let _ = fs::remove_dir_all(&dir);
    }
}
