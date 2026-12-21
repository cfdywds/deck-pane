use super::*;

/// 桌面快捷方式与项目元数据（供桌面整理与分类插件使用）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopShortcut {
    pub name: String,
    pub path: String,
    pub kind: String,
    pub scope: String,
    /// 旧版内联图标载荷：仅在无法落盘的兜底场景使用，正常扫描一律为 None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_data_url: Option<String>,
    /// 本地图标缓存文件名（`<sha256 前 32 位 hex>.png`），前端经 `tdicon` 协议按需加载
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon_cache_key: Option<String>,
    /// 最后修改时间（Unix 毫秒时间戳；系统虚拟应用为 None）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified_at_ms: Option<i64>,
    /// 文件大小（字节；目录与系统虚拟应用为 None，与 Windows 原生桌面一致）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size_bytes: Option<u64>,
}

/// 计算标准 IEEE PNG CRC-32 校验码
pub(super) fn png_crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// 追加一个标准 PNG 数据块（长度 + 4 字节类型 + 载荷 + CRC32）
pub(super) fn push_png_chunk(out: &mut Vec<u8>, chunk_type: [u8; 4], payload: &[u8]) {
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(&chunk_type);
    out.extend_from_slice(payload);
    let mut crc_buf = Vec::with_capacity(4 + payload.len());
    crc_buf.extend_from_slice(&chunk_type);
    crc_buf.extend_from_slice(payload);
    out.extend_from_slice(&png_crc32(&crc_buf).to_be_bytes());
}

/// 将 RGBA 像素缓冲区编码为标准无压缩 PNG 字节流（零第三方图像编码依赖）
pub fn encode_rgba_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let expected_len = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if width == 0 || height == 0 || rgba.len() != expected_len {
        return Vec::new();
    }

    let stride = (width as usize) * 4;
    let mut scanlines = Vec::with_capacity((height as usize) * (stride + 1));
    for row in 0..(height as usize) {
        scanlines.push(0u8);
        let start = row * stride;
        scanlines.extend_from_slice(&rgba[start..start + stride]);
    }

    let mut zlib = Vec::with_capacity(scanlines.len() + 64);
    zlib.push(0x78);
    zlib.push(0x01);

    let mut offset = 0usize;
    while offset < scanlines.len() {
        let remaining = scanlines.len() - offset;
        let block_len = remaining.min(65_535);
        let is_final = if offset + block_len >= scanlines.len() {
            1u8
        } else {
            0u8
        };
        zlib.push(is_final);
        let len_u16 = block_len as u16;
        zlib.extend_from_slice(&len_u16.to_le_bytes());
        zlib.extend_from_slice(&(!len_u16).to_le_bytes());
        zlib.extend_from_slice(&scanlines[offset..offset + block_len]);
        offset += block_len;
    }

    let mut s1: u32 = 1;
    let mut s2: u32 = 0;
    for &byte in &scanlines {
        s1 = (s1 + u32::from(byte)) % 65_521;
        s2 = (s2 + s1) % 65_521;
    }
    let adler32 = (s2 << 16) | s1;
    zlib.extend_from_slice(&adler32.to_be_bytes());

    let mut png = Vec::with_capacity(64 + zlib.len());
    png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.push(8);
    ihdr.push(6);
    ihdr.push(0);
    ihdr.push(0);
    ihdr.push(0);
    push_png_chunk(&mut png, *b"IHDR", &ihdr);
    push_png_chunk(&mut png, *b"IDAT", &zlib);
    push_png_chunk(&mut png, *b"IEND", &[]);
    png
}

/// 进程内桌面图标 DataURL 缓存上限（防止极端目录扫描无限膨胀）
#[cfg(windows)]
pub(super) const MAX_ICON_CACHE_ENTRIES: usize = 512;

/// 图标缓存目录内最多保留的 PNG 文件数（超出后按修改时间淘汰最旧文件）
pub const MAX_ICON_CACHE_FILES: usize = 512;

/// 图标缓存文件名中的 SHA-256 十六进制位数（32 位 = 128 bit，桌面量级下碰撞可忽略）
pub(super) const ICON_CACHE_HASH_HEX_LEN: usize = 32;

/// 按路径键值缓存已提取图标 DataURL，减少重复 GDI/PNG 编解码与内存分配
#[cfg(windows)]
pub(super) fn icon_data_url_cache(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, Option<String>>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, Option<String>>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// 计算图标源指纹：规范化路径 + 文件字节数 + 修改时间
///
/// 缓存文件名由该指纹派生，因此目标文件内容一变（重装、改图标、换快捷方式）就会换名，
/// 天然避免读到过期图标；读取失败时退化为「路径 + 0 + 0」，仍能给出稳定文件名。
pub(super) fn icon_source_fingerprint(path: &Path) -> String {
    let normalized = path.to_string_lossy().to_ascii_lowercase();
    let (size, mtime) = match fs::metadata(path) {
        Ok(meta) => {
            let size = meta.len();
            let mtime = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|delta| delta.as_nanos())
                .unwrap_or(0);
            (size, mtime)
        }
        Err(_) => (0, 0),
    };
    format!("{normalized}|{size}|{mtime}")
}

/// 由源指纹推导本地图标缓存文件名 `<sha256 前 32 位 hex>.png`
///
/// 命名完全由指纹决定，因此同一文件重复扫描只会命中同一个文件名，不会反复写盘。
pub fn icon_cache_file_name(path: &Path) -> String {
    use sha2::{Digest, Sha256};

    let mut hasher = Sha256::new();
    hasher.update(icon_source_fingerprint(path).as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(ICON_CACHE_HASH_HEX_LEN);
    for byte in digest.iter() {
        if hex.len() >= ICON_CACHE_HASH_HEX_LEN {
            break;
        }
        hex.push_str(&format!("{byte:02x}"));
    }
    hex.truncate(ICON_CACHE_HASH_HEX_LEN);
    format!("{hex}.png")
}

/// 校验 `tdicon` 请求路径：仅放行 `<16~64 位小写 hex>.png`，其余（含 `..`、斜杠、非 png）一律拒绝
///
/// 允许一个前导 `/`（`tdicon://localhost/<name>` 的真实形态），其余任何路径成分都视为穿越尝试。
pub fn sanitize_icon_request_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let name = trimmed.strip_prefix('/').unwrap_or(trimmed);
    if name.is_empty() || name.contains('/') || name.contains('\\') || name.contains("..") {
        return None;
    }
    let stem = name.strip_suffix(".png")?;
    if !(16..=64).contains(&stem.len()) {
        return None;
    }
    if !stem
        .bytes()
        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return None;
    }
    Some(name.to_string())
}

/// 按修改时间淘汰超出上限的缓存 PNG
///
/// 只 `stat` 目录项、不读文件内容，因此即使缓存目录很大也只是轻量遍历；
/// 目录不存在或不可读时静默返回，不影响本次图标提取。
pub fn prune_icon_cache(cache_dir: &Path, max_files: usize) {
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return;
    };
    let mut candidates: Vec<(std::time::SystemTime, std::path::PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let is_png = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("png"))
            .unwrap_or(false);
        if !is_png {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .unwrap_or(std::time::UNIX_EPOCH);
        candidates.push((modified, path));
    }
    if candidates.len() <= max_files {
        return;
    }
    candidates.sort_by_key(|entry| entry.0);
    let remove_count = candidates.len() - max_files;
    for (_, path) in candidates.into_iter().take(remove_count) {
        let _ = fs::remove_file(path);
    }
}

/// 原子写入图标缓存：先写 `.tmp` 再 rename，避免 `tdicon` 协议读到半截 PNG
#[cfg(windows)]
pub(super) fn write_icon_cache_file(cache_dir: &Path, file_name: &str, bytes: &[u8]) -> bool {
    if fs::create_dir_all(cache_dir).is_err() {
        return false;
    }
    let target = cache_dir.join(file_name);
    let temp = cache_dir.join(format!("{file_name}.tmp"));
    if fs::write(&temp, bytes).is_err() {
        let _ = fs::remove_file(&temp);
        return false;
    }
    if fs::rename(&temp, &target).is_err() {
        let _ = fs::remove_file(&temp);
        return false;
    }
    prune_icon_cache(cache_dir, MAX_ICON_CACHE_FILES);
    true
}

/// 进程内轻量索引：`缓存目录|源指纹` → 缓存文件名
///
/// 只保留 40 字节级的文件名，不再持有 `data:image/png;base64,...` 大字符串，
/// 图标本体由 `tdicon` 协议按需从磁盘读取。
#[cfg(windows)]
pub(super) fn icon_file_cache(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, Option<String>>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, Option<String>>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// 将 Win32 HICON 转为 PNG 字节流并负责销毁该图标句柄
#[cfg(windows)]
pub(super) fn hicon_to_png_bytes(
    hicon: windows::Win32::UI::WindowsAndMessaging::HICON,
) -> Option<Vec<u8>> {
    use std::ffi::c_void;
    use windows::Win32::Graphics::Gdi::{
        DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
    };
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, ICONINFO};

    if hicon.is_invalid() {
        return None;
    }

    unsafe {
        let mut icon_info = ICONINFO::default();
        if GetIconInfo(hicon, &mut icon_info).is_err() {
            let _ = DestroyIcon(hicon);
            return None;
        }

        let target_bmp: HBITMAP = if !icon_info.hbmColor.is_invalid() {
            icon_info.hbmColor
        } else {
            icon_info.hbmMask
        };
        if target_bmp.is_invalid() {
            if !icon_info.hbmColor.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(icon_info.hbmColor.0));
            }
            if !icon_info.hbmMask.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(icon_info.hbmMask.0));
            }
            let _ = DestroyIcon(hicon);
            return None;
        }

        let mut bmp = BITMAP::default();
        let got_obj = GetObjectW(
            HGDIOBJ(target_bmp.0),
            std::mem::size_of::<BITMAP>() as i32,
            Some((&raw mut bmp).cast::<c_void>()),
        );
        let w = bmp.bmWidth.clamp(1, 64);
        let raw_h = if icon_info.hbmColor.is_invalid() {
            (bmp.bmHeight / 2).max(1)
        } else {
            bmp.bmHeight
        };
        let h = raw_h.clamp(1, 64);

        let mut extracted: Option<Vec<u8>> = None;
        if got_obj > 0 && w > 0 && h > 0 {
            let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };

            let hdc = GetDC(None);
            let lines = GetDIBits(
                hdc,
                target_bmp,
                0,
                h as u32,
                Some(pixels.as_mut_ptr().cast::<c_void>()),
                &mut bmi,
                DIB_RGB_COLORS,
            );
            if lines > 0 {
                let (pixel_chunks, _) = pixels.as_chunks_mut::<4>();
                let has_alpha = pixel_chunks.iter().any(|px| px[3] != 0);
                if !has_alpha && !icon_info.hbmMask.is_invalid() {
                    let mut mask_pixels = vec![0u8; pixel_chunks.len() * 4];
                    let mask_lines = GetDIBits(
                        hdc,
                        icon_info.hbmMask,
                        0,
                        h as u32,
                        Some(mask_pixels.as_mut_ptr().cast::<c_void>()),
                        &mut bmi,
                        DIB_RGB_COLORS,
                    );
                    if mask_lines > 0 {
                        let (mask_chunks, _) = mask_pixels.as_chunks::<4>();
                        for (px, mk) in pixel_chunks.iter_mut().zip(mask_chunks.iter()) {
                            px[3] = if mk[0] == 0 { 255 } else { 0 };
                        }
                    } else {
                        for px in pixel_chunks.iter_mut() {
                            px[3] = 255;
                        }
                    }
                }
                for px in pixel_chunks.iter_mut() {
                    px.swap(0, 2);
                }
                let png = encode_rgba_png(w as u32, h as u32, &pixels);
                if !png.is_empty() {
                    extracted = Some(png);
                }
            }
            if !hdc.is_invalid() {
                let _ = ReleaseDC(None, hdc);
            }
        }

        if !icon_info.hbmColor.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(icon_info.hbmColor.0));
        }
        if !icon_info.hbmMask.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(icon_info.hbmMask.0));
        }
        let _ = DestroyIcon(hicon);
        extracted
    }
}

/// 从 Windows 文件/快捷方式/文件夹提取与桌面一致的真实原生图标（PNG 字节）
#[cfg(windows)]
pub(super) fn extract_path_icon_png(path: &Path) -> Option<Vec<u8>> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES;
    use windows::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};

    let wide = to_wide_null(&path.to_string_lossy());
    let mut shfi = SHFILEINFOW::default();
    let ok = unsafe {
        SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            FILE_FLAGS_AND_ATTRIBUTES(0),
            Some(&mut shfi),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if ok == 0 || shfi.hIcon.is_invalid() {
        return None;
    }

    hicon_to_png_bytes(shfi.hIcon)
}

/// 提取图标并落盘为 `<cache_dir>/<hash>.png`，返回缓存文件名
///
/// 命中顺序：进程内索引 → 磁盘已有文件 → GDI 提取并原子写盘。
/// 因此同一份桌面反复扫描时只有首轮有 GDI 与 PNG 编码开销，此后零编码、零大字符串。
#[cfg(windows)]
pub fn extract_path_icon_cache_file(path: &Path, cache_dir: &Path) -> Option<String> {
    let index_key = format!(
        "{}|{}",
        cache_dir.to_string_lossy(),
        icon_source_fingerprint(path)
    );
    if let Ok(guard) = icon_file_cache().lock() {
        if let Some(cached) = guard.get(&index_key) {
            return cached.clone();
        }
    }

    let file_name = icon_cache_file_name(path);
    let result = if cache_dir.join(&file_name).is_file() {
        Some(file_name.clone())
    } else {
        extract_path_icon_png(path)
            .and_then(|png| write_icon_cache_file(cache_dir, &file_name, &png).then_some(file_name))
    };

    if let Ok(mut guard) = icon_file_cache().lock() {
        if guard.len() >= MAX_ICON_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(index_key, result.clone());
    }
    result
}

/// 非 Windows 平台图标文件缓存占位实现
#[cfg(not(windows))]
pub fn extract_path_icon_cache_file(_path: &Path, _cache_dir: &Path) -> Option<String> {
    None
}

/// 从 Windows 文件/快捷方式/文件夹提取与桌面一致的真实原生图标（PNG Data URL，带轻量缓存）
///
/// 保留该入口用于右键菜单等仍需要内联 data URL 的场景与单测；桌面扫描走文件缓存。
#[cfg(windows)]
pub fn extract_path_icon_data_url(path: &Path) -> Option<String> {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;

    let cache_key = path.to_string_lossy().to_ascii_lowercase();
    if let Ok(guard) = icon_data_url_cache().lock() {
        if let Some(cached) = guard.get(&cache_key) {
            return cached.clone();
        }
    }

    let result = extract_path_icon_png(path)
        .map(|png| format!("data:image/png;base64,{}", STANDARD.encode(&png)));

    if let Ok(mut guard) = icon_data_url_cache().lock() {
        if guard.len() >= MAX_ICON_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(cache_key, result.clone());
    }
    result
}

/// 非 Windows 平台图标提取占位实现
#[cfg(not(windows))]
pub fn extract_path_icon_data_url(_path: &Path) -> Option<String> {
    None
}
