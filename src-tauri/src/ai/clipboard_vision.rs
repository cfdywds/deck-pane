//! 剪贴板图片（`tdclip`）多模态读取辅助模块（受 `clipboard-history` 敏感授权管控）

use std::fs;
use std::path::Path;

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use serde::Serialize;

use crate::ai::tools;
use crate::ai::types::AiImageAttachment;
use crate::ai::types::AiProviderKind;
use crate::ai::types::AiSettings;
use crate::ai::types::SensitiveAccessPolicy;
use crate::ai::types::MAX_IMAGE_BASE64_LEN;
use crate::storage::clipboard_db::ClipboardDb;
use crate::win32::clipboard_image::sanitize_clipboard_image_name;

/// 默认返回最近剪贴板图片数量上限
const DEFAULT_IMAGE_LIST_LIMIT: usize = 12;
const MAX_IMAGE_LIST_LIMIT: usize = 30;

/// 暴露给 AI 卡片「从剪贴板选图」弹层的脱敏图片元数据
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardImageItem {
    pub id: String,
    pub image_name: String,
    pub summary: String,
    pub pinned: bool,
}

/// 校验当前策略下是否允许 AI 访问剪贴板图片
pub fn ensure_clipboard_image_access(
    provider_kind: AiProviderKind,
    settings: &AiSettings,
) -> Result<(), String> {
    let policy =
        tools::effective_sensitive_policy("clipboard-history", false, provider_kind, settings);
    if policy == SensitiveAccessPolicy::Deny {
        return Err("剪贴板历史当前设为「禁止 AI 访问」，请在 AI 设置中调整授权策略".to_string());
    }
    Ok(())
}

/// 列出最近剪贴板图片条目（仅放行通过 `sanitize_clipboard_image_name` 校验的安全文件名）
pub fn list_recent_clipboard_images(
    db: &ClipboardDb,
    limit: Option<usize>,
) -> Result<Vec<ClipboardImageItem>, String> {
    let cap = limit
        .unwrap_or(DEFAULT_IMAGE_LIST_LIMIT)
        .clamp(1, MAX_IMAGE_LIST_LIMIT);
    let entries = db.query("image", "")?;
    let mut items = Vec::new();
    for entry in entries {
        let Some(raw_path) = entry.image_path.as_deref() else {
            continue;
        };
        let Some(safe_name) = sanitize_clipboard_image_name(raw_path) else {
            continue;
        };
        items.push(ClipboardImageItem {
            id: entry.id,
            image_name: safe_name,
            summary: entry.content,
            pinned: entry.pinned,
        });
        if items.len() >= cap {
            break;
        }
    }
    Ok(items)
}

/// 根据剪贴板条目 ID 安全读取 PNG 图片并编码为 `AiImageAttachment`
pub fn load_clipboard_image_as_attachment(
    db: &ClipboardDb,
    images_dir: &Path,
    entry_id: &str,
) -> Result<AiImageAttachment, String> {
    let entry = db
        .get_entry(entry_id.trim())?
        .ok_or_else(|| "未找到对应的剪贴板图片记录".to_string())?;
    if entry.kind != "image" {
        return Err("目标剪贴板记录不是图片类型".to_string());
    }
    let raw_name = entry
        .image_path
        .as_deref()
        .ok_or_else(|| "该剪贴板图片缺少文件路径记录".to_string())?;
    let safe_name = sanitize_clipboard_image_name(raw_name)
        .ok_or_else(|| "非法的剪贴板图片文件名，已拒绝读取".to_string())?;

    let target_path = images_dir.join(&safe_name);
    let canonical_root =
        fs::canonicalize(images_dir).map_err(|e| format!("无法访问剪贴板图片目录：{e}"))?;
    let canonical_target =
        fs::canonicalize(&target_path).map_err(|e| format!("剪贴板图片文件不存在或不可读：{e}"))?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err("图片路径越界，已拒绝读取".to_string());
    }

    let bytes = fs::read(&canonical_target).map_err(|e| format!("读取剪贴板图片失败：{e}"))?;
    if bytes.is_empty() {
        return Err("剪贴板图片文件为空".to_string());
    }
    let encoded = BASE64_STANDARD.encode(&bytes);
    if encoded.len() > MAX_IMAGE_BASE64_LEN {
        return Err("该剪贴板图片体积超出 AI 多模态单图上限（约 4.5MB）".to_string());
    }

    Ok(AiImageAttachment {
        mime_type: "image/png".to_string(),
        data_base64: encoded,
        name: Some(safe_name),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("deck-pane-clipvision-{tag}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn list_and_load_clipboard_image_roundtrip_and_policy_block() {
        let dir = make_temp_dir("ok");
        let db_path = dir.join("clip.db");
        let images_dir = dir.join("images");
        fs::create_dir_all(&images_dir).unwrap();

        let safe_name = "0123456789abcdef0123456789abcdef.png";
        let png_stub = vec![137u8, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4];
        fs::write(images_dir.join(safe_name), &png_stub).unwrap();

        let db = ClipboardDb::open(&db_path).unwrap();
        let id = "clip-img-1".to_string();
        let _ = db
            .insert_entry(&id, "image", "图片 10×10 · 1 KB", Some(safe_name), false)
            .unwrap();

        let list = list_recent_clipboard_images(&db, Some(5)).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].image_name, safe_name);

        let att = load_clipboard_image_as_attachment(&db, &images_dir, &id).unwrap();
        assert_eq!(att.mime_type, "image/png");
        assert_eq!(BASE64_STANDARD.decode(&att.data_base64).unwrap(), png_stub);

        let mut settings = AiSettings::default();
        settings
            .sensitive_access_policies
            .insert("clipboard-history".to_string(), SensitiveAccessPolicy::Deny);
        assert!(
            ensure_clipboard_image_access(AiProviderKind::OpenAiCompatible, &settings).is_err()
        );
        assert!(ensure_clipboard_image_access(AiProviderKind::Ollama, &settings).is_err());

        let _ = fs::remove_dir_all(&dir);
    }
}
