// 剪贴板图片读写、DIB/PNG 编解码与本地安全存储模块
use crate::win32::shell_ops;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// 临时文件自增序号，避免同一纳秒内并发写入同一 `.tmp` 名称冲突
static TEMP_IMAGE_SEQ: AtomicU64 = AtomicU64::new(1);

/// 剪贴板图片单边最大像素尺寸（8K 防 OOM 上限）
const MAX_CLIPBOARD_IMAGE_DIM: u32 = 8192;

/// 剪贴板图片最大总像素数（约 2500 万像素）
const MAX_CLIPBOARD_IMAGE_PIXELS: usize = 25_000_000;

/// 剪贴板单张 PNG 最大体积（16 MB）
const MAX_CLIPBOARD_PNG_BYTES: usize = 16 * 1024 * 1024;

/// 剪贴板图片缓存文件名中的 SHA-256 十六进制长度
const CLIPBOARD_IMAGE_HASH_HEX_LEN: usize = 32;

/// 标准 PNG 文件头签名
const PNG_SIGNATURE: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];

#[cfg(windows)]
const CF_DIB_FMT: u32 = 8;
#[cfg(windows)]
const CF_UNICODETEXT_FMT: u32 = 13;
#[cfg(windows)]
const CF_DIBV5_FMT: u32 = 17;

/// 剪贴板图片快照（标准 PNG 字节 + 原始像素尺寸）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClipboardImageSnapshot {
    pub png_bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// 剪贴板安全读取快照（文本或图片）
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClipboardSnapshot {
    Text(String),
    Image(ClipboardImageSnapshot),
}

/// 校验剪贴板图片文件名：仅放行 `<16~64 位小写 hex>.png`，拒绝路径穿越与任意路径
pub fn sanitize_clipboard_image_name(raw: &str) -> Option<String> {
    shell_ops::sanitize_icon_request_path(raw)
}

/// 格式化剪贴板图片的可读摘要（用于卡片展示与关键词检索）
pub fn format_clipboard_image_summary(width: u32, height: u32, byte_len: usize) -> String {
    let size_label = if byte_len >= 1024 * 1024 {
        format!("{:.1} MB", byte_len as f64 / (1024.0 * 1024.0))
    } else {
        let kb = ((byte_len as f64) / 1024.0).max(1.0).round() as usize;
        format!("{kb} KB")
    };
    format!("图片 {width}×{height} · {size_label}")
}

/// 根据 PNG 字节内容计算稳定缓存文件名 `<sha256 前 32 位 hex>.png`
pub fn clipboard_image_file_name(png_bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(png_bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(CLIPBOARD_IMAGE_HASH_HEX_LEN);
    for byte in digest.iter() {
        if hex.len() >= CLIPBOARD_IMAGE_HASH_HEX_LEN {
            break;
        }
        hex.push_str(&format!("{byte:02x}"));
    }
    hex.truncate(CLIPBOARD_IMAGE_HASH_HEX_LEN);
    format!("{hex}.png")
}

/// 已在锁外写入临时目录、等待在 DB 锁内原子提交的剪贴板图片句柄
///
/// 若未调用 [`commit`]（例如去重跳过或中途出错），`Drop` 会自动删除 `.tmp` 文件，不残留垃圾。
pub struct PreparedClipboardImage {
    file_name: String,
    target_path: PathBuf,
    temp_path: Option<PathBuf>,
}

impl PreparedClipboardImage {
    /// 目标安全文件名（`<sha256 前 32 位 hex>.png`）
    pub fn file_name(&self) -> &str {
        &self.file_name
    }

    /// 在持有 `state.clipboard` 锁的临界区内原子落盘；返回 `(文件名, 是否本次新创建了目标文件)`
    pub fn commit(mut self) -> Result<(String, bool), String> {
        let Some(temp) = self.temp_path.take() else {
            return Ok((self.file_name.clone(), false));
        };
        if self.target_path.is_file() {
            let _ = fs::remove_file(&temp);
            return Ok((self.file_name.clone(), false));
        }
        if let Err(err) = fs::rename(&temp, &self.target_path) {
            let _ = fs::remove_file(&temp);
            if self.target_path.is_file() {
                return Ok((self.file_name.clone(), false));
            }
            return Err(format!("落盘剪贴板图片缓存失败: {err}"));
        }
        Ok((self.file_name.clone(), true))
    }
}

impl Drop for PreparedClipboardImage {
    fn drop(&mut self) {
        if let Some(temp) = self.temp_path.take() {
            let _ = fs::remove_file(temp);
        }
    }
}

/// 在锁外校验 PNG 字节并写入 `.tmp` 临时文件，供锁内调用 [`PreparedClipboardImage::commit`] 原子落盘
pub fn prepare_clipboard_image_png(
    dir: &Path,
    png_bytes: &[u8],
) -> Result<PreparedClipboardImage, String> {
    if png_bytes.is_empty() || png_bytes.len() > MAX_CLIPBOARD_PNG_BYTES {
        return Err("剪贴板图片体积超出允许范围".to_string());
    }
    if parse_png_dimensions(png_bytes).is_none() {
        return Err("剪贴板图片不是有效的 PNG 格式".to_string());
    }

    fs::create_dir_all(dir).map_err(|e| format!("创建剪贴板图片目录失败: {e}"))?;
    let file_name = clipboard_image_file_name(png_bytes);
    let target_path = dir.join(&file_name);

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let seq = TEMP_IMAGE_SEQ.fetch_add(1, Ordering::Relaxed);
    let temp_path = dir.join(format!(
        "{file_name}.{}.{nanos}.{seq}.tmp",
        std::process::id()
    ));
    if let Err(err) = fs::write(&temp_path, png_bytes) {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("写入剪贴板图片缓存失败: {err}"));
    }
    Ok(PreparedClipboardImage {
        file_name,
        target_path,
        temp_path: Some(temp_path),
    })
}

/// 将 PNG 字节原子写入剪贴板图片目录，返回安全文件名（内容相同则自动复用已有文件）
pub fn save_clipboard_image_png(dir: &Path, png_bytes: &[u8]) -> Result<String, String> {
    let prepared = prepare_clipboard_image_png(dir, png_bytes)?;
    let (file_name, _) = prepared.commit()?;
    Ok(file_name)
}

/// 解析并校验剪贴板图片的本地存储路径（只允许位于 `clipboard-images` 目录内的合法 PNG 文件名）
pub fn resolve_clipboard_image_file(dir: &Path, image_path: &str) -> Result<PathBuf, String> {
    let file_name = sanitize_clipboard_image_name(image_path)
        .ok_or_else(|| "无效的剪贴板图片路径".to_string())?;
    Ok(dir.join(file_name))
}

/// 安全清理不再被引用的剪贴板图片文件（仅删除通过文件名校验的托管缓存文件）
pub fn remove_clipboard_image_files(dir: &Path, image_paths: &[String]) {
    for raw in image_paths {
        if let Some(file_name) = sanitize_clipboard_image_name(raw) {
            let _ = fs::remove_file(dir.join(file_name));
        }
    }
}

/// 校验 PNG 签名与 IHDR 块并提取 `(width, height)`
pub fn parse_png_dimensions(png: &[u8]) -> Option<(u32, u32)> {
    // 8 字节签名 + 4 字节长度 + 4 字节 "IHDR" + 13 字节载荷 + 4 字节 CRC = 33 字节
    if png.len() < 33 || png[..8] != PNG_SIGNATURE {
        return None;
    }
    let chunk_len = u32::from_be_bytes([png[8], png[9], png[10], png[11]]);
    if chunk_len != 13 || &png[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes([png[16], png[17], png[18], png[19]]);
    let height = u32::from_be_bytes([png[20], png[21], png[22], png[23]]);
    if !validate_image_dimensions(width, height) {
        return None;
    }
    Some((width, height))
}

/// 校验图像宽高是否在安全范围内
fn validate_image_dimensions(width: u32, height: u32) -> bool {
    if width == 0
        || height == 0
        || width > MAX_CLIPBOARD_IMAGE_DIM
        || height > MAX_CLIPBOARD_IMAGE_DIM
    {
        return false;
    }
    let Some(pixels) = (width as usize).checked_mul(height as usize) else {
        return false;
    };
    pixels <= MAX_CLIPBOARD_IMAGE_PIXELS
}

/// 增量更新标准 IEEE PNG CRC-32 校验状态（零额外堆分配）
fn png_crc32_update(mut crc: u32, data: &[u8]) -> u32 {
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    crc
}

/// 追加一个标准 PNG 数据块
fn push_png_chunk(out: &mut Vec<u8>, chunk_type: [u8; 4], payload: &[u8]) {
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(&chunk_type);
    out.extend_from_slice(payload);
    let crc = !png_crc32_update(png_crc32_update(0xFFFF_FFFF, &chunk_type), payload);
    out.extend_from_slice(&crc.to_be_bytes());
}

/// 将 RGBA 像素编码为 zlib 快速压缩的标准 PNG 字节流（零额外图像库依赖）
pub fn encode_rgba_png_compressed(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    if !validate_image_dimensions(width, height) {
        return Err("图片尺寸无效或超出上限".to_string());
    }
    let expected_len = (width as usize)
        .checked_mul(height as usize)
        .and_then(|p| p.checked_mul(4))
        .ok_or_else(|| "图片缓冲区大小溢出".to_string())?;
    if rgba.len() != expected_len {
        return Err("RGBA 像素数据长度与尺寸不匹配".to_string());
    }

    let stride = (width as usize) * 4;
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
    let mut filtered_row = vec![0u8; stride + 1];

    // 每行采用 PNG Sub (1) 滤波，显著提升屏幕截图与 UI 图像压缩率
    for row in 0..(height as usize) {
        let src = &rgba[row * stride..(row + 1) * stride];
        filtered_row[0] = 1;
        for i in 0..stride {
            let left = if i >= 4 { src[i - 4] } else { 0 };
            filtered_row[i + 1] = src[i].wrapping_sub(left);
        }
        encoder
            .write_all(&filtered_row)
            .map_err(|e| format!("压缩 PNG 数据失败: {e}"))?;
    }
    let zlib_bytes = encoder
        .finish()
        .map_err(|e| format!("完成 PNG 压缩失败: {e}"))?;

    let mut png = Vec::with_capacity(64 + zlib_bytes.len());
    png.extend_from_slice(&PNG_SIGNATURE);

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.push(8); // bit depth = 8
    ihdr.push(6); // color type = RGBA
    ihdr.push(0); // compression
    ihdr.push(0); // filter
    ihdr.push(0); // interlace = none
    push_png_chunk(&mut png, *b"IHDR", &ihdr);
    push_png_chunk(&mut png, *b"IDAT", &zlib_bytes);
    push_png_chunk(&mut png, *b"IEND", &[]);
    Ok(png)
}

/// PNG Paeth 预测器
#[inline]
fn paeth_predictor(a: u8, b: u8, c: u8) -> u8 {
    let a = i32::from(a);
    let b = i32::from(b);
    let c = i32::from(c);
    let p = a + b - c;
    let pa = (p - a).abs();
    let pb = (p - b).abs();
    let pc = (p - c).abs();
    if pa <= pb && pa <= pc {
        a as u8
    } else if pb <= pc {
        b as u8
    } else {
        c as u8
    }
}

/// 将标准非交错 8-bit PNG 解码为 RGBA 像素缓冲区（供写回 Windows CF_DIB 使用）
pub fn decode_png_to_rgba(png: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    if png.len() < 33 || png[..8] != PNG_SIGNATURE {
        return Err("无效的 PNG 文件头".to_string());
    }

    let mut offset = 8usize;
    let mut width = 0u32;
    let mut height = 0u32;
    let mut color_type = 0u8;
    let mut seen_ihdr = false;
    let mut palette: Vec<u8> = Vec::new();
    let mut trns: Vec<u8> = Vec::new();
    let mut idat = Vec::new();

    while offset + 12 <= png.len() {
        let len = u32::from_be_bytes([
            png[offset],
            png[offset + 1],
            png[offset + 2],
            png[offset + 3],
        ]) as usize;
        let chunk_type = &png[offset + 4..offset + 8];
        let data_start = offset + 8;
        let data_end = data_start
            .checked_add(len)
            .ok_or_else(|| "PNG 数据块长度溢出".to_string())?;
        let next_offset = data_end
            .checked_add(4)
            .ok_or_else(|| "PNG 数据块偏移溢出".to_string())?;
        if next_offset > png.len() {
            return Err("PNG 数据块被截断".to_string());
        }
        let payload = &png[data_start..data_end];

        match chunk_type {
            b"IHDR" => {
                if payload.len() != 13 {
                    return Err("PNG IHDR 块长度异常".to_string());
                }
                width = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
                height = u32::from_be_bytes([payload[4], payload[5], payload[6], payload[7]]);
                let bit_depth = payload[8];
                color_type = payload[9];
                let compression = payload[10];
                let filter = payload[11];
                let interlace = payload[12];
                if !validate_image_dimensions(width, height) {
                    return Err("PNG 图片尺寸超出安全范围".to_string());
                }
                if bit_depth != 8 || compression != 0 || filter != 0 || interlace != 0 {
                    return Err("暂不支持非 8-bit 或交错 PNG 转码".to_string());
                }
                seen_ihdr = true;
            }
            b"PLTE" => {
                palette.extend_from_slice(payload);
            }
            b"tRNS" => {
                trns.extend_from_slice(payload);
            }
            b"IDAT" => {
                idat.extend_from_slice(payload);
            }
            b"IEND" => break,
            _ => {}
        }

        offset = next_offset;
    }

    if !seen_ihdr || idat.is_empty() {
        return Err("PNG 缺少核心图像数据".to_string());
    }

    let bpp: usize = match color_type {
        0 => 1, // Grayscale
        2 => 3, // RGB
        3 => 1, // Indexed
        4 => 2, // Grayscale + Alpha
        6 => 4, // RGBA
        _ => return Err("不支持的 PNG 色彩模式".to_string()),
    };

    let row_bytes = (width as usize)
        .checked_mul(bpp)
        .ok_or_else(|| "PNG 行宽溢出".to_string())?;
    let expected_raw_len = (height as usize)
        .checked_mul(row_bytes + 1)
        .ok_or_else(|| "PNG 解压缓冲区大小溢出".to_string())?;

    let mut raw = Vec::with_capacity(expected_raw_len);
    let mut decoder = ZlibDecoder::new(idat.as_slice()).take((expected_raw_len + 1) as u64);
    decoder
        .read_to_end(&mut raw)
        .map_err(|e| format!("解压 PNG 图像数据失败: {e}"))?;
    if raw.len() != expected_raw_len {
        return Err("PNG 解压后字节长度不匹配".to_string());
    }

    // 逐行反滤波
    let mut prev_row = vec![0u8; row_bytes];
    let mut curr_row = vec![0u8; row_bytes];
    let mut rgba = Vec::with_capacity((width as usize) * (height as usize) * 4);

    for row in 0..(height as usize) {
        let start = row * (row_bytes + 1);
        let filter_type = raw[start];
        let src = &raw[start + 1..start + 1 + row_bytes];

        for i in 0..row_bytes {
            let left = if i >= bpp { curr_row[i - bpp] } else { 0 };
            let up = prev_row[i];
            let up_left = if i >= bpp { prev_row[i - bpp] } else { 0 };
            curr_row[i] = match filter_type {
                0 => src[i],
                1 => src[i].wrapping_add(left),
                2 => src[i].wrapping_add(up),
                3 => src[i].wrapping_add(((u16::from(left) + u16::from(up)) / 2) as u8),
                4 => src[i].wrapping_add(paeth_predictor(left, up, up_left)),
                _ => return Err("PNG 包含未知行滤波器".to_string()),
            };
        }

        match color_type {
            6 => rgba.extend_from_slice(&curr_row),
            2 => {
                for px in curr_row.as_chunks::<3>().0 {
                    rgba.extend_from_slice(&[px[0], px[1], px[2], 255]);
                }
            }
            0 => {
                for &g in &curr_row {
                    rgba.extend_from_slice(&[g, g, g, 255]);
                }
            }
            4 => {
                for px in curr_row.as_chunks::<2>().0 {
                    rgba.extend_from_slice(&[px[0], px[0], px[0], px[1]]);
                }
            }
            3 => {
                for &idx in &curr_row {
                    let pal_off = (idx as usize) * 3;
                    if pal_off + 2 >= palette.len() {
                        return Err("PNG 调色板索引越界".to_string());
                    }
                    let alpha = trns.get(idx as usize).copied().unwrap_or(255);
                    rgba.extend_from_slice(&[
                        palette[pal_off],
                        palette[pal_off + 1],
                        palette[pal_off + 2],
                        alpha,
                    ]);
                }
            }
            _ => unreachable!(),
        }

        std::mem::swap(&mut prev_row, &mut curr_row);
    }

    Ok((width, height, rgba))
}

/// 按掩码提取颜色通道并归一化到 0..=255
#[inline]
fn extract_masked_channel(value: u32, mask: u32) -> u8 {
    if mask == 0 {
        return 0;
    }
    let shift = mask.trailing_zeros();
    let max_val = mask >> shift;
    if max_val == 0 {
        return 0;
    }
    let raw = (value & mask) >> shift;
    if max_val == 255 {
        raw as u8
    } else {
        ((u64::from(raw) * 255 + u64::from(max_val) / 2) / u64::from(max_val)) as u8
    }
}

/// 轻量预检 DIB 头部与数据长度是否受 `decode_dib_to_rgba` 支持（用于 `CF_DIBV5` 不兼容时自动回退 `CF_DIB`）
pub fn is_supported_dib_bytes(dib: &[u8]) -> bool {
    if dib.len() < 40 {
        return false;
    }
    let read_u16 = |off: usize| u16::from_le_bytes([dib[off], dib[off + 1]]);
    let read_u32 =
        |off: usize| u32::from_le_bytes([dib[off], dib[off + 1], dib[off + 2], dib[off + 3]]);
    let read_i32 =
        |off: usize| i32::from_le_bytes([dib[off], dib[off + 1], dib[off + 2], dib[off + 3]]);

    let header_size = read_u32(0) as usize;
    if header_size < 40 || header_size > dib.len() {
        return false;
    }
    let raw_width = read_i32(4);
    let raw_height = read_i32(8);
    if raw_width <= 0 || raw_height == 0 {
        return false;
    }
    let width = raw_width as u32;
    let height = raw_height.unsigned_abs();
    if !validate_image_dimensions(width, height) {
        return false;
    }
    let bit_count = read_u16(14);
    if !matches!(bit_count, 8 | 16 | 24 | 32) {
        return false;
    }
    let compression = read_u32(16);
    let clr_used = read_u32(32) as usize;
    let mut pixel_offset = header_size;
    if compression == 3 {
        // BI_BITFIELDS
        if header_size == 40 {
            if dib.len() < header_size + 12 {
                return false;
            }
            pixel_offset += 12;
        } else if header_size < 52 {
            return false;
        }
    } else if compression != 0 {
        // 仅支持 BI_RGB (0) 与 BI_BITFIELDS (3)
        return false;
    }

    let palette_entries = if bit_count <= 8 {
        if clr_used == 0 {
            1usize << bit_count
        } else {
            clr_used
        }
    } else {
        clr_used
    };
    let Some(palette_bytes) = palette_entries.checked_mul(4) else {
        return false;
    };
    let Some(pixel_offset) = pixel_offset.checked_add(palette_bytes) else {
        return false;
    };
    let row_stride = ((width as usize) * (bit_count as usize)).div_ceil(32) * 4;
    let Some(required_bytes) = row_stride
        .checked_mul(height as usize)
        .and_then(|n| pixel_offset.checked_add(n))
    else {
        return false;
    };
    dib.len() >= required_bytes
}

/// 将 Windows `CF_DIB` / `CF_DIBV5` 原始字节解码为标准 top-down RGBA 像素缓冲区
pub fn decode_dib_to_rgba(dib: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    if dib.len() < 40 {
        return Err("DIB 头长度不足".to_string());
    }

    let read_u16 = |off: usize| u16::from_le_bytes([dib[off], dib[off + 1]]);
    let read_u32 =
        |off: usize| u32::from_le_bytes([dib[off], dib[off + 1], dib[off + 2], dib[off + 3]]);
    let read_i32 =
        |off: usize| i32::from_le_bytes([dib[off], dib[off + 1], dib[off + 2], dib[off + 3]]);

    let header_size = read_u32(0) as usize;
    if header_size < 40 || header_size > dib.len() {
        return Err("DIB 头尺寸异常".to_string());
    }
    let raw_width = read_i32(4);
    let raw_height = read_i32(8);
    if raw_width <= 0 || raw_height == 0 {
        return Err("DIB 图像尺寸无效".to_string());
    }
    let width = raw_width as u32;
    let height = raw_height.unsigned_abs();
    let top_down = raw_height < 0;
    if !validate_image_dimensions(width, height) {
        return Err("DIB 图像尺寸超出安全上限".to_string());
    }

    let bit_count = read_u16(14);
    let compression = read_u32(16);
    let clr_used = read_u32(32) as usize;

    const BI_RGB: u32 = 0;
    const BI_BITFIELDS: u32 = 3;

    let mut mask_r = 0u32;
    let mut mask_g = 0u32;
    let mut mask_b = 0u32;
    let mut mask_a = 0u32;
    let mut pixel_offset = header_size;

    if compression == BI_BITFIELDS {
        if header_size == 40 {
            if dib.len() < header_size + 12 {
                return Err("DIB BI_BITFIELDS 掩码数据被截断".to_string());
            }
            mask_r = read_u32(40);
            mask_g = read_u32(44);
            mask_b = read_u32(48);
            pixel_offset += 12;
        } else if header_size >= 52 {
            mask_r = read_u32(40);
            mask_g = read_u32(44);
            mask_b = read_u32(48);
            if header_size >= 56 {
                mask_a = read_u32(52);
            }
        } else {
            return Err("不支持的 DIB BI_BITFIELDS 头长度".to_string());
        }
    } else if compression != BI_RGB {
        return Err(format!("暂不支持该 DIB 压缩格式: {compression}"));
    }

    let palette_entries = if bit_count <= 8 {
        if clr_used == 0 {
            1usize << bit_count
        } else {
            clr_used
        }
    } else {
        clr_used
    };
    let palette_offset = pixel_offset;
    let palette_bytes = palette_entries
        .checked_mul(4)
        .ok_or_else(|| "DIB 调色板大小溢出".to_string())?;
    pixel_offset = pixel_offset
        .checked_add(palette_bytes)
        .ok_or_else(|| "DIB 像素偏移溢出".to_string())?;

    let row_stride = ((width as usize) * (bit_count as usize)).div_ceil(32) * 4;
    let required_bytes = row_stride
        .checked_mul(height as usize)
        .and_then(|n| pixel_offset.checked_add(n))
        .ok_or_else(|| "DIB 数据大小溢出".to_string())?;
    if dib.len() < required_bytes {
        return Err("DIB 像素数据不完整".to_string());
    }

    let mut rgba = vec![0u8; (width as usize) * (height as usize) * 4];
    let mut has_nonzero_alpha = false;

    for y in 0..(height as usize) {
        let src_y = if top_down {
            y
        } else {
            (height as usize) - 1 - y
        };
        let src_row =
            &dib[pixel_offset + src_y * row_stride..pixel_offset + (src_y + 1) * row_stride];
        let dst_row = &mut rgba[y * (width as usize) * 4..(y + 1) * (width as usize) * 4];

        match bit_count {
            32 => {
                for x in 0..(width as usize) {
                    let s = x * 4;
                    let d = x * 4;
                    if compression == BI_BITFIELDS {
                        let px = u32::from_le_bytes([
                            src_row[s],
                            src_row[s + 1],
                            src_row[s + 2],
                            src_row[s + 3],
                        ]);
                        let a = if mask_a != 0 {
                            extract_masked_channel(px, mask_a)
                        } else {
                            255
                        };
                        if a != 0 {
                            has_nonzero_alpha = true;
                        }
                        dst_row[d] = extract_masked_channel(px, mask_r);
                        dst_row[d + 1] = extract_masked_channel(px, mask_g);
                        dst_row[d + 2] = extract_masked_channel(px, mask_b);
                        dst_row[d + 3] = a;
                    } else {
                        let a = src_row[s + 3];
                        if a != 0 {
                            has_nonzero_alpha = true;
                        }
                        dst_row[d] = src_row[s + 2];
                        dst_row[d + 1] = src_row[s + 1];
                        dst_row[d + 2] = src_row[s];
                        dst_row[d + 3] = a;
                    }
                }
            }
            24 => {
                has_nonzero_alpha = true;
                for x in 0..(width as usize) {
                    let s = x * 3;
                    let d = x * 4;
                    dst_row[d] = src_row[s + 2];
                    dst_row[d + 1] = src_row[s + 1];
                    dst_row[d + 2] = src_row[s];
                    dst_row[d + 3] = 255;
                }
            }
            16 => {
                has_nonzero_alpha = true;
                let (mr, mg, mb) = if compression == BI_BITFIELDS {
                    (mask_r, mask_g, mask_b)
                } else {
                    (0x7C00, 0x03E0, 0x001F)
                };
                for x in 0..(width as usize) {
                    let px = u32::from(u16::from_le_bytes([src_row[x * 2], src_row[x * 2 + 1]]));
                    let d = x * 4;
                    dst_row[d] = extract_masked_channel(px, mr);
                    dst_row[d + 1] = extract_masked_channel(px, mg);
                    dst_row[d + 2] = extract_masked_channel(px, mb);
                    dst_row[d + 3] = 255;
                }
            }
            8 => {
                has_nonzero_alpha = true;
                for (x, &raw_idx) in src_row.iter().enumerate().take(width as usize) {
                    let idx = raw_idx as usize;
                    if idx >= palette_entries {
                        return Err("DIB 8-bit 调色板索引越界".to_string());
                    }
                    let p = palette_offset + idx * 4;
                    let d = x * 4;
                    dst_row[d] = dib[p + 2];
                    dst_row[d + 1] = dib[p + 1];
                    dst_row[d + 2] = dib[p];
                    dst_row[d + 3] = 255;
                }
            }
            _ => return Err(format!("暂不支持 {bit_count}-bit DIB 位图")),
        }
    }

    // Windows 许多 GDI 截图写入的 32bpp CF_DIB 将第 4 字节全部留 0，此时应视为不透明而非全透明
    if bit_count == 32 && !has_nonzero_alpha {
        for px in rgba.as_chunks_mut::<4>().0 {
            px[3] = 255;
        }
    }

    Ok((width, height, rgba))
}

/// 将 top-down RGBA 像素编码为标准 Windows 32-bit bottom-up `CF_DIB` 字节流
pub fn encode_rgba_to_dib(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    if !validate_image_dimensions(width, height) {
        return Err("图片尺寸无效或超出上限".to_string());
    }
    let pixel_bytes = (width as usize)
        .checked_mul(height as usize)
        .and_then(|p| p.checked_mul(4))
        .ok_or_else(|| "DIB 像素缓冲区溢出".to_string())?;
    if rgba.len() != pixel_bytes {
        return Err("RGBA 像素长度与尺寸不匹配".to_string());
    }

    let mut dib = Vec::with_capacity(40 + pixel_bytes);
    dib.extend_from_slice(&40u32.to_le_bytes()); // biSize
    dib.extend_from_slice(&(width as i32).to_le_bytes()); // biWidth
    dib.extend_from_slice(&(height as i32).to_le_bytes()); // biHeight > 0 => bottom-up
    dib.extend_from_slice(&1u16.to_le_bytes()); // biPlanes
    dib.extend_from_slice(&32u16.to_le_bytes()); // biBitCount
    dib.extend_from_slice(&0u32.to_le_bytes()); // biCompression = BI_RGB
    dib.extend_from_slice(&(pixel_bytes as u32).to_le_bytes()); // biSizeImage
    dib.extend_from_slice(&0i32.to_le_bytes()); // biXPelsPerMeter
    dib.extend_from_slice(&0i32.to_le_bytes()); // biYPelsPerMeter
    dib.extend_from_slice(&0u32.to_le_bytes()); // biClrUsed
    dib.extend_from_slice(&0u32.to_le_bytes()); // biClrImportant

    let row_bytes = (width as usize) * 4;
    for y in (0..(height as usize)).rev() {
        let src = &rgba[y * row_bytes..(y + 1) * row_bytes];
        for px in src.as_chunks::<4>().0 {
            dib.push(px[2]); // B
            dib.push(px[1]); // G
            dib.push(px[0]); // R
            dib.push(px[3]); // A
        }
    }

    Ok(dib)
}

/// 在已打开剪贴板会话内读取指定格式的原始字节副本
#[cfg(windows)]
// SAFETY: 调用方已通过 `ClipboardSession::open_with_retry` 持有进程级剪贴板锁与打开会话，
// GetClipboardData 返回的 HGLOBAL 在本会话关闭前有效，经 GlobalLock 校验非空且按 GlobalSize 拷贝后立即 GlobalUnlock。
unsafe fn read_clipboard_format_bytes(fmt: u32, max_bytes: usize) -> Option<Vec<u8>> {
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::DataExchange::{GetClipboardData, IsClipboardFormatAvailable};
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

    if fmt == 0 || IsClipboardFormatAvailable(fmt).is_err() {
        return None;
    }
    let Ok(handle) = GetClipboardData(fmt) else {
        return None;
    };
    if handle.0.is_null() {
        return None;
    }
    let hmem = HGLOBAL(handle.0);
    let byte_size = GlobalSize(hmem);
    if byte_size == 0 || byte_size > max_bytes {
        return None;
    }
    let ptr = GlobalLock(hmem);
    if ptr.is_null() {
        return None;
    }
    let slice = std::slice::from_raw_parts(ptr.cast::<u8>(), byte_size);
    let copied = slice.to_vec();
    let _ = GlobalUnlock(hmem);
    Some(copied)
}

/// 在已打开剪贴板会话内读取 UTF-16 文本
#[cfg(windows)]
// SAFETY: 调用方已持有打开的系统剪贴板会话与进程级锁，仅委托 `read_clipboard_format_bytes` 安全拷贝字节。
unsafe fn read_clipboard_unicode_text_while_open() -> Option<String> {
    let bytes = read_clipboard_format_bytes(CF_UNICODETEXT_FMT, 8 * 1024 * 1024)?;
    if bytes.len() < 2 {
        return None;
    }
    let wide_len = bytes.len() / 2;
    let mut wide = Vec::with_capacity(wide_len);
    for chunk in bytes[..wide_len * 2].as_chunks::<2>().0 {
        let code_unit = u16::from_le_bytes([chunk[0], chunk[1]]);
        if code_unit == 0 {
            break;
        }
        wide.push(code_unit);
    }
    Some(String::from_utf16_lossy(&wide))
}

/// 安全读取系统剪贴板快照（支持文本与图片，严格遵守防监听/禁入历史隔离标记）
pub fn read_clipboard_snapshot_if_safe() -> Result<Option<ClipboardSnapshot>, String> {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::System::DataExchange::{
            IsClipboardFormatAvailable, RegisterClipboardFormatW,
        };

        enum RawClipboardPayload {
            Text(String),
            Png(Vec<u8>),
            Dib(Vec<u8>),
        }

        let exclude_fmt_name =
            shell_ops::to_wide_null("ExcludeClipboardContentFromMonitorProcessing");
        let history_fmt_name = shell_ops::to_wide_null("CanIncludeInClipboardHistory");
        let png_fmt_name = shell_ops::to_wide_null("PNG");

        // SAFETY: 所有格式名均以 NUL 结尾的 UTF-16 切片构造；剪贴板读写在 `ClipboardSession` RAII 会话内串行完成并自动 CloseClipboard。
        let raw_payload = unsafe {
            let exclude_fmt = RegisterClipboardFormatW(PCWSTR(exclude_fmt_name.as_ptr()));
            if exclude_fmt != 0 && IsClipboardFormatAvailable(exclude_fmt).is_ok() {
                return Ok(None);
            }
            let history_fmt = RegisterClipboardFormatW(PCWSTR(history_fmt_name.as_ptr()));
            let png_fmt = RegisterClipboardFormatW(PCWSTR(png_fmt_name.as_ptr()));

            let has_text = IsClipboardFormatAvailable(CF_UNICODETEXT_FMT).is_ok();
            let has_png = png_fmt != 0 && IsClipboardFormatAvailable(png_fmt).is_ok();
            let has_dibv5 = IsClipboardFormatAvailable(CF_DIBV5_FMT).is_ok();
            let has_dib = IsClipboardFormatAvailable(CF_DIB_FMT).is_ok();
            if !has_text && !has_png && !has_dibv5 && !has_dib {
                return Ok(None);
            }

            let _session = shell_ops::ClipboardSession::open_with_retry()?;

            // 会话内二次复核，消除 TOCTOU 窗口
            if exclude_fmt != 0 && IsClipboardFormatAvailable(exclude_fmt).is_ok() {
                return Ok(None);
            }
            if shell_ops::is_clipboard_history_disabled_while_open(history_fmt) {
                return Ok(None);
            }

            // 优先识别非空纯文本（避免 Excel/Word 复制富文本附带缩略图时误存成图片）
            if let Some(text) = read_clipboard_unicode_text_while_open() {
                if !text.trim().is_empty() {
                    Some(RawClipboardPayload::Text(text))
                } else {
                    None
                }
            } else {
                None
            }
            .or_else(|| {
                if png_fmt != 0 {
                    if let Some(png_bytes) =
                        read_clipboard_format_bytes(png_fmt, MAX_CLIPBOARD_PNG_BYTES)
                    {
                        if parse_png_dimensions(&png_bytes).is_some() {
                            return Some(RawClipboardPayload::Png(png_bytes));
                        }
                    }
                }
                // DIB 原始未压缩字节可能大于 PNG 上限，按最大像素 × 4 + 4KB 限制
                let max_dib = MAX_CLIPBOARD_IMAGE_PIXELS * 4 + 4096;
                // 优先尝试 CF_DIBV5；若其使用 BI_JPEG/BI_PNG 等未支持格式或数据截断，则自动回退 CF_DIB
                if let Some(dib_bytes) = read_clipboard_format_bytes(CF_DIBV5_FMT, max_dib) {
                    if is_supported_dib_bytes(&dib_bytes) {
                        return Some(RawClipboardPayload::Dib(dib_bytes));
                    }
                }
                if let Some(dib_bytes) = read_clipboard_format_bytes(CF_DIB_FMT, max_dib) {
                    if is_supported_dib_bytes(&dib_bytes) {
                        return Some(RawClipboardPayload::Dib(dib_bytes));
                    }
                }
                None
            })
        };

        // 释放系统剪贴板锁后再做图片解码与 PNG 压缩，避免阻塞其它应用读写剪贴板
        match raw_payload {
            None => Ok(None),
            Some(RawClipboardPayload::Text(text)) => Ok(Some(ClipboardSnapshot::Text(text))),
            Some(RawClipboardPayload::Png(png_bytes)) => {
                let Some((width, height)) = parse_png_dimensions(&png_bytes) else {
                    return Ok(None);
                };
                Ok(Some(ClipboardSnapshot::Image(ClipboardImageSnapshot {
                    png_bytes,
                    width,
                    height,
                })))
            }
            Some(RawClipboardPayload::Dib(dib_bytes)) => {
                let (width, height, rgba) = decode_dib_to_rgba(&dib_bytes)?;
                let png_bytes = encode_rgba_png_compressed(width, height, &rgba)?;
                if png_bytes.len() > MAX_CLIPBOARD_PNG_BYTES {
                    return Err("剪贴板图片过大，已跳过保存".to_string());
                }
                Ok(Some(ClipboardSnapshot::Image(ClipboardImageSnapshot {
                    png_bytes,
                    width,
                    height,
                })))
            }
        }
    }

    #[cfg(not(windows))]
    {
        Ok(None)
    }
}

/// 将 PNG 图片同时以 `CF_DIB` 与 `"PNG"` 格式写回系统剪贴板（兼容微信/QQ/Office/浏览器等应用）
pub fn write_clipboard_image_png(png_bytes: &[u8]) -> Result<(), String> {
    if png_bytes.is_empty() || png_bytes.len() > MAX_CLIPBOARD_PNG_BYTES {
        return Err("剪贴板图片大小无效".to_string());
    }
    if parse_png_dimensions(png_bytes).is_none() {
        return Err("图片文件格式无效".to_string());
    }

    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::{GlobalFree, HGLOBAL};
        use windows::Win32::System::DataExchange::{
            EmptyClipboard, GetClipboardSequenceNumber, RegisterClipboardFormatW, SetClipboardData,
        };

        // 锁外提前构造 CF_DIB；若遇极罕见交错/非 8-bit PNG，仍保底写入 PNG 格式
        let dib_bytes = decode_png_to_rgba(png_bytes)
            .ok()
            .and_then(|(w, h, rgba)| encode_rgba_to_dib(w, h, &rgba).ok());
        let png_fmt_name = shell_ops::to_wide_null("PNG");

        // SAFETY: `png_fmt_name` 为以 NUL 结尾的 UTF-16 切片；`ClipboardSession` 串行化并自动关闭剪贴板；
        // `alloc_hglobal_bytes` 分配的 HGLOBAL 仅在 SetClipboardData 失败时调用 GlobalFree，成功则交由系统接管，无双重释放。
        unsafe {
            let png_fmt = RegisterClipboardFormatW(PCWSTR(png_fmt_name.as_ptr()));
            let _session = shell_ops::ClipboardSession::open_with_retry()?;
            EmptyClipboard().map_err(|e| format!("清空剪贴板失败: {e}"))?;

            let mut wrote_any = false;

            if let Some(ref dib) = dib_bytes {
                let dib_handle = shell_ops::alloc_hglobal_bytes(dib)?;
                if let Err(err) = SetClipboardData(CF_DIB_FMT, dib_handle) {
                    let _ = GlobalFree(HGLOBAL(dib_handle.0));
                    return Err(format!("写入 CF_DIB 图片失败: {err}"));
                }
                wrote_any = true;
            }

            if png_fmt != 0 {
                let png_handle = shell_ops::alloc_hglobal_bytes(png_bytes)?;
                if let Err(err) = SetClipboardData(png_fmt, png_handle) {
                    let _ = GlobalFree(HGLOBAL(png_handle.0));
                    if !wrote_any {
                        return Err(format!("写入 PNG 图片失败: {err}"));
                    }
                } else {
                    wrote_any = true;
                }
            }

            if !wrote_any {
                return Err("写入系统剪贴板图片失败".to_string());
            }
            // 在关闭剪贴板派发 WM_CLIPBOARDUPDATE 之前登记本次回写序列号，避免监听器重复入库
            crate::win32::clipboard_watcher::record_self_clipboard_write(
                GetClipboardSequenceNumber(),
            );
            Ok(())
        }
    }

    #[cfg(not(windows))]
    {
        Err("系统剪贴板图片写入仅支持 Windows 平台".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_compressed_png_and_dib_with_alpha_preservation() {
        // 构造 3x2 带真实半透明通道的 RGBA 图像
        let width = 3;
        let height = 2;
        let rgba = vec![
            255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 64, // row 0
            10, 20, 30, 200, 240, 220, 100, 255, 50, 60, 70, 0, // row 1
        ];

        let png = encode_rgba_png_compressed(width, height, &rgba).unwrap();
        assert_eq!(parse_png_dimensions(&png), Some((width, height)));

        let (dw, dh, decoded_rgba) = decode_png_to_rgba(&png).unwrap();
        assert_eq!((dw, dh), (width, height));
        assert_eq!(decoded_rgba, rgba);

        let dib = encode_rgba_to_dib(width, height, &rgba).unwrap();
        let (bw, bh, dib_rgba) = decode_dib_to_rgba(&dib).unwrap();
        assert_eq!((bw, bh), (width, height));
        assert_eq!(dib_rgba, rgba);
    }

    #[test]
    fn fixes_all_zero_alpha_on_gdi_32bpp_dib_and_handles_24bpp_top_down_dib() {
        // 1. 模拟 GDI 32bpp bottom-up DIB：alpha 全部为 0，应自动修正为 255
        let mut dib32 = vec![0u8; 40 + 2 * 4];
        dib32[0..4].copy_from_slice(&40u32.to_le_bytes());
        dib32[4..8].copy_from_slice(&2i32.to_le_bytes());
        dib32[8..12].copy_from_slice(&1i32.to_le_bytes());
        dib32[12..14].copy_from_slice(&1u16.to_le_bytes());
        dib32[14..16].copy_from_slice(&32u16.to_le_bytes());
        // pixel 0: B=10, G=20, R=30, A=0 ; pixel 1: B=40, G=50, R=60, A=0
        dib32[40..48].copy_from_slice(&[10, 20, 30, 0, 40, 50, 60, 0]);
        let (w, h, rgba) = decode_dib_to_rgba(&dib32).unwrap();
        assert_eq!((w, h), (2, 1));
        assert_eq!(rgba, vec![30, 20, 10, 255, 60, 50, 40, 255]);

        // 2. 24bpp top-down (biHeight = -2) 1x2，每行带 1 字节 4 字节对齐填充
        let mut dib24 = vec![0u8; 40 + 2 * 4];
        dib24[0..4].copy_from_slice(&40u32.to_le_bytes());
        dib24[4..8].copy_from_slice(&1i32.to_le_bytes());
        dib24[8..12].copy_from_slice(&(-2i32).to_le_bytes());
        dib24[12..14].copy_from_slice(&1u16.to_le_bytes());
        dib24[14..16].copy_from_slice(&24u16.to_le_bytes());
        // row 0: BGR(1, 2, 3) + pad(0)
        dib24[40..44].copy_from_slice(&[1, 2, 3, 0]);
        // row 1: BGR(4, 5, 6) + pad(0)
        dib24[44..48].copy_from_slice(&[4, 5, 6, 0]);
        let (w24, h24, rgba24) = decode_dib_to_rgba(&dib24).unwrap();
        assert_eq!((w24, h24), (1, 2));
        assert_eq!(rgba24, vec![3, 2, 1, 255, 6, 5, 4, 255]);
    }

    #[test]
    fn saves_deduplicates_and_safely_removes_clipboard_png_files() {
        let dir = std::env::temp_dir().join("deckpane_clip_img_store_test");
        fs::remove_dir_all(&dir).ok();
        let png = encode_rgba_png_compressed(2, 2, &[120u8; 16]).unwrap();

        let name1 = save_clipboard_image_png(&dir, &png).unwrap();
        let name2 = save_clipboard_image_png(&dir, &png).unwrap();
        assert_eq!(name1, name2);
        assert!(dir.join(&name1).is_file());
        assert!(resolve_clipboard_image_file(&dir, "../evil.png").is_err());

        // 非托管路径被忽略，合法托管文件名被安全删除
        remove_clipboard_image_files(&dir, &["../evil.png".to_string(), name1.clone()]);
        assert!(!dir.join(&name1).exists());

        assert_eq!(
            format_clipboard_image_summary(1920, 1080, 250_880),
            "图片 1920×1080 · 245 KB"
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rejects_unsupported_dib_headers_and_cleans_uncommitted_temp_files() {
        // 1. BI_JPEG (4) 压缩格式不被支持，应被预检拒绝以触发回退 CF_DIB
        let mut jpeg_dib = vec![0u8; 40 + 16];
        jpeg_dib[0..4].copy_from_slice(&40u32.to_le_bytes());
        jpeg_dib[4..8].copy_from_slice(&2i32.to_le_bytes());
        jpeg_dib[8..12].copy_from_slice(&2i32.to_le_bytes());
        jpeg_dib[12..14].copy_from_slice(&1u16.to_le_bytes());
        jpeg_dib[14..16].copy_from_slice(&32u16.to_le_bytes());
        jpeg_dib[16..20].copy_from_slice(&4u32.to_le_bytes()); // BI_JPEG
        assert!(!is_supported_dib_bytes(&jpeg_dib));

        // 2. 未 commit 的 PreparedClipboardImage 在 Drop 时应自动删除 .tmp
        let dir = std::env::temp_dir().join("deckpane_clip_img_prepared_test");
        fs::remove_dir_all(&dir).ok();
        let png = encode_rgba_png_compressed(2, 2, &[90u8; 16]).unwrap();
        {
            let prepared = prepare_clipboard_image_png(&dir, &png).unwrap();
            assert!(!dir.join(prepared.file_name()).exists());
            // 不调用 commit，离开作用域自动清理
        }
        let entries: Vec<_> = fs::read_dir(&dir).unwrap().flatten().collect();
        assert!(entries.is_empty(), "未提交的临时文件应在 Drop 时自动清理");

        // 3. 正常 commit 后目标文件落盘，且二次 commit 返回 created_new = false
        let p1 = prepare_clipboard_image_png(&dir, &png).unwrap();
        let (name1, created1) = p1.commit().unwrap();
        assert!(created1);
        assert!(dir.join(&name1).is_file());

        let p2 = prepare_clipboard_image_png(&dir, &png).unwrap();
        let (name2, created2) = p2.commit().unwrap();
        assert_eq!(name1, name2);
        assert!(!created2);

        fs::remove_dir_all(&dir).ok();
    }
}
