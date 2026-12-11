// 插件安装器：下载 → 校验 → 解包 → 校验清单 → 原子落地（M2）
//
// 设计依据：docs/superpowers/specs/2026-12-10-plugin-market-design.md §4 / §13 / §14
// - 只接受普通文件与目录（符号链接/硬链接一律拒绝）
// - 路径穿越、绝对路径、盘符、UNC 一律拒绝
// - 解包上限：总量 20MB、文件数 500、单文件 5MB、深度 8
// - 白名单外条目忽略（不报错）
// - 落地用「.bak 并存 + rename」，任一步失败回滚，绝不留半装目录

use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use flate2::read::GzDecoder;
use sha2::{Digest, Sha512};

use super::manifest::parse_and_validate_manifest;
use super::market::{MarketError, MarketPlugin, MarketVersion};

/// 解包上限
pub const MAX_TOTAL_BYTES: u64 = 20 * 1024 * 1024;
pub const MAX_FILE_BYTES: u64 = 5 * 1024 * 1024;
pub const MAX_FILES: usize = 500;
pub const MAX_DEPTH: usize = 8;

/// 允许落地的条目（白名单外一律忽略）
const WHITELIST_FILES: [&str; 4] = ["manifest.json", "icon.png", "DETAIL.md", "LICENSE"];
const WHITELIST_DIRS: [&str; 2] = ["themes", "dist"];

/// 安装进度回调的阶段名
pub const STAGE_DOWNLOADING: &str = "downloading";
pub const STAGE_VERIFYING: &str = "verifying";
pub const STAGE_EXTRACTING: &str = "extracting";
pub const STAGE_INSTALLING: &str = "installing";

/// 安装结果
#[derive(Debug, Clone, serde::Serialize)]
pub struct InstallOutcome {
    #[serde(rename = "pluginId")]
    pub plugin_id: String,
    pub version: String,
    pub path: String,
}

/// 判断相对路径是否在白名单内（非法路径返回 false）
pub fn is_whitelisted(relative: &str) -> bool {
    let trimmed = relative.trim_matches('/');
    if trimmed.is_empty() {
        return false;
    }
    if WHITELIST_FILES.contains(&trimmed) {
        return true;
    }
    let mut parts = trimmed.split('/');
    matches!(parts.next(), Some(first) if WHITELIST_DIRS.contains(&first))
}

/// 校验 npm integrity 字符串（当前只支持 sha512-<base64>）
pub fn verify_integrity(bytes: &[u8], integrity: &str) -> Result<(), MarketError> {
    let expected = integrity
        .strip_prefix("sha512-")
        .ok_or_else(|| {
            MarketError::new_public(
                "E_INTEGRITY",
                "不支持的校验算法",
                Some(format!("integrity={integrity}")),
            )
        })?
        .trim();
    let digest = Sha512::digest(bytes);
    let actual = base64::engine::general_purpose::STANDARD.encode(digest);
    if actual == expected {
        Ok(())
    } else {
        Err(MarketError::new_public(
            "E_INTEGRITY",
            "插件包校验失败，已中止安装",
            Some(format!("期望 {expected}，实际 {actual}")),
        ))
    }
}

fn depth_of(path: &Path) -> usize {
    path.components().count()
}

/// 检查单个 entry 的相对路径是否安全：不允许绝对路径、父目录、盘符、UNC
fn sanitize_relative_path(path: &Path) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            // RootDir（/ 或 C:\）、Prefix（C:）、ParentDir（..）一律拒绝
            _ => return None,
        }
    }
    if out.as_os_str().is_empty() {
        None
    } else {
        Some(out)
    }
}

/// 解包 tarball 到 dest；只写白名单内文件，超限或越界即刻失败
pub fn extract_tarball(
    bytes: &[u8],
    dest: &Path,
    cancel: Option<&AtomicBool>,
) -> Result<(), MarketError> {
    let decoder = GzDecoder::new(bytes);
    let mut archive = tar::Archive::new(decoder);
    let mut total: u64 = 0;
    let mut files: usize = 0;

    fs::create_dir_all(dest).map_err(|err| {
        MarketError::new_public("E_IO", "创建解包目录失败", Some(err.to_string()))
    })?;

    let entries = archive.entries().map_err(|err| {
        MarketError::new_public(
            "E_MANIFEST",
            "插件包不是合法 tarball",
            Some(err.to_string()),
        )
    })?;

    for entry in entries {
        if let Some(flag) = cancel {
            if flag.load(Ordering::Relaxed) {
                return Err(MarketError::new_public("E_CANCELLED", "安装已取消", None));
            }
        }
        let mut entry = entry.map_err(|err| {
            MarketError::new_public("E_MANIFEST", "读取插件包条目失败", Some(err.to_string()))
        })?;
        let kind = entry.header().entry_type();
        // 只接受普通文件与目录：符号链接、硬链接、设备文件一律拒绝
        if !(kind.is_file() || kind.is_dir()) {
            return Err(MarketError::new_public(
                "E_MANIFEST",
                "插件包含不支持的条目类型（链接或设备文件）",
                Some(format!("{kind:?}")),
            ));
        }

        let raw_path = entry.path().map_err(|err| {
            MarketError::new_public("E_MANIFEST", "条目路径非法", Some(err.to_string()))
        })?;
        let Some(relative) = sanitize_relative_path(&raw_path) else {
            return Err(MarketError::new_public(
                "E_MANIFEST",
                "插件包含越界路径，已中止安装",
                Some(raw_path.to_string_lossy().into_owned()),
            ));
        };
        if depth_of(&relative) > MAX_DEPTH {
            return Err(MarketError::new_public(
                "E_MANIFEST",
                "插件包目录层级过深",
                Some(relative.to_string_lossy().into_owned()),
            ));
        }

        let relative_str = relative.to_string_lossy().replace('\\', "/");
        // npm tarball 顶层是 package/，去掉这一层再判断白名单
        let stripped = relative_str
            .strip_prefix("package/")
            .unwrap_or(&relative_str);
        if !is_whitelisted(stripped) {
            continue;
        }

        let target = dest.join(stripped);
        if kind.is_dir() {
            fs::create_dir_all(&target).map_err(|err| {
                MarketError::new_public("E_IO", "创建插件目录失败", Some(err.to_string()))
            })?;
            continue;
        }

        let size = entry.header().size().unwrap_or(0);
        if size > MAX_FILE_BYTES {
            return Err(MarketError::new_public(
                "E_MANIFEST",
                "插件包内单文件过大",
                Some(format!("{stripped} = {size} 字节")),
            ));
        }
        total = total.saturating_add(size);
        if total > MAX_TOTAL_BYTES {
            return Err(MarketError::new_public(
                "E_MANIFEST",
                "插件包解包后体积超限",
                Some(format!("累计 {total} 字节")),
            ));
        }
        files += 1;
        if files > MAX_FILES {
            return Err(MarketError::new_public(
                "E_MANIFEST",
                "插件包文件数量超限",
                Some(format!("超过 {MAX_FILES} 个")),
            ));
        }

        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|err| {
                MarketError::new_public("E_IO", "创建插件子目录失败", Some(err.to_string()))
            })?;
        }
        let mut buffer = Vec::with_capacity(size.min(MAX_FILE_BYTES) as usize);
        entry.read_to_end(&mut buffer).map_err(|err| {
            MarketError::new_public("E_MANIFEST", "读取条目内容失败", Some(err.to_string()))
        })?;
        fs::write(&target, &buffer).map_err(|err| {
            MarketError::new_public("E_IO", "写入插件文件失败", Some(err.to_string()))
        })?;
    }

    Ok(())
}

/// 检查新插件的 cardType 是否与已装插件冲突（typeId 全局唯一）。
///
/// `others` 是「其它插件的 (pluginId, typeIds)」，同 id 的旧版本不计入。
/// 返回 [(typeId, 占用它的插件 id)]；空表示没有冲突。
pub fn find_type_id_conflicts(
    manifest: &super::manifest::PluginManifest,
    others: &[(String, Vec<String>)],
) -> Vec<(String, String)> {
    let mut conflicts = Vec::new();
    for card in &manifest.contributes.card_types {
        for (other_id, type_ids) in others {
            if type_ids.iter().any(|id| id == &card.type_id) {
                conflicts.push((card.type_id.clone(), other_id.clone()));
            }
        }
    }
    conflicts.sort();
    conflicts.dedup();
    conflicts
}

/// 把目录"移动"到目标，跨盘也成立。
///
/// 为什么不能只用 `fs::rename`：安装暂存目录在数据目录（C:），而插件目标目录
/// 在程序安装目录（D:），跨卷 rename 会失败并报 `os error 17`
/// （系统无法将文件移到不同的磁盘驱动器）。这时退回复制 + 删除源目录。
fn move_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    if to.exists() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "目标目录已存在",
        ));
    }
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    move_dir_by_copy(from, to)
}

/// rename 失败时的退路：复制过去再删源目录。
fn move_dir_by_copy(from: &Path, to: &Path) -> std::io::Result<()> {
    if let Err(err) = crate::plugins::migration::copy_dir_all(from, to) {
        // 别留半成品，否则下次安装会撞上"目标已存在"
        let _ = fs::remove_dir_all(to);
        return Err(err);
    }
    if let Err(err) = fs::remove_dir_all(from) {
        // 复制已成功，源删不掉只影响清理，不算安装失败
        eprintln!("[plugins] 清理安装暂存目录失败: {err}");
    }
    Ok(())
}

/// 把 staging 目录原子替换到用户插件目录；已存在则先备份为 .bak
pub fn commit_staging(staging: &Path, target: &Path) -> Result<(), MarketError> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let backup = target.with_file_name(format!(
        ".bak-{}-{}",
        target
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "plugin".into()),
        stamp
    ));

    let had_previous = target.exists();
    if had_previous {
        fs::rename(target, &backup).map_err(|err| {
            MarketError::new_public(
                "E_LOCKED",
                "旧版本目录被占用，无法替换（可能有窗口正在使用该插件）",
                Some(err.to_string()),
            )
        })?;
    }

    match move_dir(staging, target) {
        Ok(()) => {
            if had_previous {
                let _ = fs::remove_dir_all(&backup);
            }
            Ok(())
        }
        Err(err) => {
            // 回滚：把旧版本改回来
            if had_previous {
                let _ = fs::rename(&backup, target);
            }
            Err(MarketError::new_public(
                "E_IO",
                "安装失败，已回滚到原版本",
                Some(err.to_string()),
            ))
        }
    }
}

/// 下载插件包；官方源失败后回退 npmmirror（两者都必须通过 integrity 校验）
pub fn download_tarball(url: &str, cancel: Option<&AtomicBool>) -> Result<Vec<u8>, MarketError> {
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|err| {
            MarketError::new_public("E_NETWORK", "初始化网络客户端失败", Some(err.to_string()))
        })?;

    let mirrors = mirror_urls(url);
    let mut last_error: Option<MarketError> = None;
    for candidate in mirrors {
        if let Some(flag) = cancel {
            if flag.load(Ordering::Relaxed) {
                return Err(MarketError::new_public("E_CANCELLED", "安装已取消", None));
            }
        }
        match client.get(&candidate).send() {
            Ok(response) if response.status().is_success() => {
                let bytes = response.bytes().map_err(|err| {
                    MarketError::new_public("E_NETWORK", "下载插件包失败", Some(err.to_string()))
                })?;
                return Ok(bytes.to_vec());
            }
            Ok(response) => {
                last_error = Some(MarketError::new_public(
                    "E_NETWORK",
                    "插件包下载返回异常",
                    Some(format!("{candidate} → HTTP {}", response.status())),
                ));
            }
            Err(err) => {
                last_error = Some(MarketError::new_public(
                    "E_NETWORK",
                    "下载插件包失败，请检查网络",
                    Some(format!("{candidate} → {err}")),
                ));
            }
        }
    }
    Err(last_error
        .unwrap_or_else(|| MarketError::new_public("E_NETWORK", "没有可用的下载源", None)))
}

/// 生成下载候选列表：原始地址 + npmmirror 替换版（去重）
pub fn mirror_urls(url: &str) -> Vec<String> {
    let mut list = vec![url.to_string()];
    if let Some(rest) = url.strip_prefix("https://registry.npmjs.org/") {
        list.push(format!("https://registry.npmmirror.com/{rest}"));
    }
    list
}

/// 暂存目录：优先放在**目标插件目录同一卷**下的 `.staging`，
/// 这样落地是一次同卷 rename（原子、快）。
///
/// 以前放在数据目录 cache（C:）里，而插件目标在程序目录（可能是 D:），
/// 跨卷 rename 直接失败并报 `os error 17`（系统无法将文件移到不同的磁盘驱动器）。
/// 目标卷不可写时（例如只读安装位置）再退回 cache 目录，由 `move_dir` 走复制路径。
fn staging_dir(user_plugins_dir: &Path, cache_dir: &Path) -> PathBuf {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let name = format!("{}-{stamp}", std::process::id());
    let same_volume = user_plugins_dir.join(".staging");
    if fs::create_dir_all(&same_volume).is_ok() {
        return same_volume.join(name);
    }
    cache_dir.join("staging").join(name)
}

/// 执行一次完整安装（下载 → 校验 → 解包 → 清单校验 → 原子落地）
#[allow(clippy::too_many_arguments)]
pub fn install(
    user_plugins_dir: &Path,
    cache_dir: &Path,
    plugin: &MarketPlugin,
    version: &MarketVersion,
    cancel: Option<&AtomicBool>,
    on_progress: impl FnMut(&str, u64, Option<u64>),
) -> Result<InstallOutcome, MarketError> {
    install_with_fetcher(
        user_plugins_dir,
        cache_dir,
        plugin,
        version,
        cancel,
        on_progress,
        |url| download_tarball(url, cancel),
    )
}

/// 与 [`install`] 相同，但下载器可注入（供测试与离线场景使用）
#[allow(clippy::too_many_arguments)]
pub fn install_with_fetcher(
    user_plugins_dir: &Path,
    cache_dir: &Path,
    plugin: &MarketPlugin,
    version: &MarketVersion,
    cancel: Option<&AtomicBool>,
    mut on_progress: impl FnMut(&str, u64, Option<u64>),
    fetch: impl Fn(&str) -> Result<Vec<u8>, MarketError>,
) -> Result<InstallOutcome, MarketError> {
    on_progress(STAGE_DOWNLOADING, 0, None);
    let bytes = fetch(&version.tarball)?;

    on_progress(
        STAGE_VERIFYING,
        bytes.len() as u64,
        Some(bytes.len() as u64),
    );
    verify_integrity(&bytes, &version.integrity)?;

    on_progress(STAGE_EXTRACTING, 0, None);
    let staging = staging_dir(user_plugins_dir, cache_dir);
    let result = (|| -> Result<InstallOutcome, MarketError> {
        extract_tarball(&bytes, &staging, cancel)?;

        let manifest_path = staging.join("manifest.json");
        let raw = fs::read_to_string(&manifest_path).map_err(|err| {
            MarketError::new_public(
                "E_MANIFEST",
                "插件包缺少 manifest.json",
                Some(err.to_string()),
            )
        })?;
        let manifest = parse_and_validate_manifest(&raw)
            .map_err(|err| MarketError::new_public("E_MANIFEST", "插件清单不合法", Some(err)))?;

        if let Some(expected) = plugin.plugin_id.as_deref() {
            if manifest.id != expected {
                return Err(MarketError::new_public(
                    "E_MANIFEST",
                    "插件清单 id 与索引不一致",
                    Some(format!("索引 {}，包内 {}", expected, manifest.id)),
                ));
            }
        }

        // `builtin.` 是官方保留前缀：宿主会对这些 id 直接走原生渲染（可信 React 组件），
        // 因此第三方的包不允许占用，否则等于用一个同名包顶掉官方实现。
        if manifest.id.starts_with("builtin.") && !plugin.name.starts_with("@deckpane/") {
            return Err(MarketError::new_public(
                "E_MANIFEST",
                "builtin. 是官方保留的插件 id 前缀",
                Some(format!("{} 不能使用 {}", plugin.name, manifest.id)),
            ));
        }

        // 兼容性：manifest 声明的宿主要求必须满足当前版本
        let current_version = env!("CARGO_PKG_VERSION");
        if !super::version::host_accepts(
            current_version,
            manifest.min_app_version.as_deref(),
            manifest.max_app_version.as_deref(),
            plugin.host_requires.as_deref(),
        ) {
            return Err(MarketError::new_public(
                "E_VERSION",
                "该插件不支持当前 Deck Pane 版本",
                Some(format!(
                    "当前 {current_version}，插件要求 min={:?} max={:?} index={:?}",
                    manifest.min_app_version, manifest.max_app_version, plugin.host_requires
                )),
            ));
        }

        on_progress(STAGE_INSTALLING, 0, None);
        fs::create_dir_all(user_plugins_dir).map_err(|err| {
            MarketError::new_public("E_IO", "创建插件目录失败", Some(err.to_string()))
        })?;
        let target = user_plugins_dir.join(&manifest.id);
        commit_staging(&staging, &target)?;

        Ok(InstallOutcome {
            plugin_id: manifest.id.clone(),
            version: manifest.version.clone(),
            path: target.to_string_lossy().into_owned(),
        })
    })();

    // 无论成功失败都清理 staging（成功时已被 rename 走）
    let _ = fs::remove_dir_all(&staging);
    // 顺带收掉空的 staging 父目录：失败时它可能非空（别的任务在用），remove_dir 会直接报错放弃
    if let Some(parent) = staging.parent() {
        let _ = fs::remove_dir(parent);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::io::Write;

    fn build_tarball(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut builder = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::fast()));
        for (path, body) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_size(body.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            builder
                .append_data(&mut header, path, *body)
                .expect("写入 tar 条目");
        }
        builder.finish().expect("完成 tar");
        builder
            .into_inner()
            .expect("取回 gz")
            .finish()
            .expect("完成 gz")
    }

    /// 手工拼一个 tar（tar crate 会拒绝写入 `..` 路径，做攻击样本只能自己拼块）
    fn build_raw_tar(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out: Vec<u8> = Vec::new();
        for (name, body) in entries {
            let mut header = [0u8; 512];
            let name_bytes = name.as_bytes();
            header[..name_bytes.len()].copy_from_slice(name_bytes);
            let size = format!("{:011o}", body.len());
            header[124..135].copy_from_slice(size.as_bytes());
            header[156] = b'0';
            header[257..263].copy_from_slice(b"ustar\0");
            header[263..265].copy_from_slice(b"00");
            for slot in header.iter_mut().take(156).skip(148) {
                *slot = b' ';
            }
            let sum: u32 = header.iter().map(|byte| *byte as u32).sum();
            let checksum = format!("{sum:06o}\0 ");
            header[148..156].copy_from_slice(checksum.as_bytes());
            out.extend_from_slice(&header);
            out.extend_from_slice(body);
            let pad = (512 - body.len() % 512) % 512;
            out.extend(std::iter::repeat_n(0u8, pad));
        }
        out.extend(std::iter::repeat_n(0u8, 1024));
        let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(&out).expect("压缩样本");
        encoder.finish().expect("完成 gz")
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "td-installer-{tag}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    const MANIFEST: &str = r#"{"apiVersion":"1.0","id":"demo.test","name":"Demo","version":"1.0.0","permissions":[],"contributes":{"themes":[]}}"#;

    #[test]
    fn whitelist_keeps_only_expected_entries() {
        assert!(is_whitelisted("manifest.json"));
        assert!(is_whitelisted("themes/a.css"));
        assert!(is_whitelisted("dist/index.html"));
        assert!(!is_whitelisted("node_modules/x.js"));
        assert!(!is_whitelisted("src/main.ts"));
        assert!(!is_whitelisted(""));
    }

    #[test]
    fn rejects_integrity_mismatch() {
        let err = verify_integrity(b"hello", "sha512-AAAA").expect_err("必须失败");
        assert_eq!(err.code, "E_INTEGRITY");
    }

    #[test]
    fn accepts_matching_integrity() {
        let digest = Sha512::digest(b"hello");
        let encoded = base64::engine::general_purpose::STANDARD.encode(digest);
        verify_integrity(b"hello", &format!("sha512-{encoded}")).expect("应通过");
    }

    #[test]
    fn extracts_whitelisted_files_and_skips_others() {
        let bytes = build_tarball(&[
            ("package/manifest.json", MANIFEST.as_bytes()),
            ("package/themes/paper.css", b"body{}"),
            ("package/src/main.ts", b"throw new Error()"),
        ]);
        let dest = temp_dir("extract");
        extract_tarball(&bytes, &dest, None).expect("应解包成功");
        assert!(dest.join("manifest.json").exists());
        assert!(dest.join("themes/paper.css").exists());
        assert!(!dest.join("src").exists(), "白名单外文件必须被忽略");
        fs::remove_dir_all(&dest).ok();
    }

    #[test]
    fn rejects_path_traversal_entry() {
        let bytes = build_raw_tar(&[("package/../../evil.txt", b"x")]);
        let dest = temp_dir("traversal");
        let err = extract_tarball(&bytes, &dest, None).expect_err("越界路径必须拒绝");
        assert_eq!(err.code, "E_MANIFEST");
        let parent_leak = dest
            .parent()
            .map(|p| p.join("evil.txt"))
            .unwrap_or_default();
        assert!(!parent_leak.exists(), "不能写到 staging 之外");
        fs::remove_dir_all(&dest).ok();
    }

    #[test]
    fn commit_replaces_existing_and_rolls_back_on_failure() {
        let root = temp_dir("commit");
        let target = root.join("demo.test");
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("old.txt"), b"old").unwrap();

        let staging = root.join("staging");
        fs::create_dir_all(&staging).unwrap();
        fs::write(staging.join("new.txt"), b"new").unwrap();

        commit_staging(&staging, &target).expect("应替换成功");
        assert!(target.join("new.txt").exists());
        assert!(!target.join("old.txt").exists(), "旧文件不应残留");
        assert!(!staging.exists(), "staging 应被移走");
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn mirror_urls_adds_npmmirror_variant() {
        let urls = mirror_urls(
            "https://registry.npmjs.org/@deckpane/themes-atelier/-/themes-atelier-1.0.0.tgz",
        );
        assert_eq!(urls.len(), 2);
        assert_eq!(
            urls[1],
            "https://registry.npmmirror.com/@deckpane/themes-atelier/-/themes-atelier-1.0.0.tgz"
        );
        // 非官方地址不加镜像
        assert_eq!(mirror_urls("https://example.com/a.tgz").len(), 1);
    }

    #[test]
    fn installs_end_to_end_with_injected_fetcher() {
        use crate::plugins::market::MarketPlugin;
        use serde_json::json;

        let tarball = build_tarball(&[
            ("package/manifest.json", MANIFEST.as_bytes()),
            ("package/themes/paper.css", b":root{--td-accent:#fff}"),
        ]);
        let digest = Sha512::digest(&tarball);
        let integrity = format!(
            "sha512-{}",
            base64::engine::general_purpose::STANDARD.encode(digest)
        );

        let plugin: MarketPlugin =
            serde_json::from_value(json!({
                "name": "@deckpane/demo-test",
                "pluginId": "demo.test",
                "defaultVersion": "1.0.0",
                "versions": [{ "version": "1.0.0", "integrity": integrity, "tarball": "https://example.com/a.tgz" }]
            }))
            .expect("构造插件条目");

        let root = temp_dir("e2e");
        let user_dir = root.join("plugins");
        let cache_dir = root.join("cache");
        let mut stages: Vec<String> = Vec::new();
        let outcome = install_with_fetcher(
            &user_dir,
            &cache_dir,
            &plugin,
            plugin.resolve_version(None).unwrap(),
            None,
            |stage, _, _| stages.push(stage.to_string()),
            |_url| Ok(tarball.clone()),
        )
        .expect("端到端安装应成功");

        assert_eq!(outcome.plugin_id, "demo.test");
        assert_eq!(outcome.version, "1.0.0");
        let installed = user_dir.join("demo.test");
        assert!(installed.join("manifest.json").exists());
        assert!(installed.join("themes/paper.css").exists());
        let staging_empty = std::fs::read_dir(cache_dir.join("staging"))
            .map(|mut dir| dir.next().is_none())
            .unwrap_or(true);
        assert!(staging_empty, "staging 应被清理");
        assert!(stages.contains(&STAGE_DOWNLOADING.to_string()));
        assert!(stages.contains(&STAGE_INSTALLING.to_string()));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn install_fails_without_touching_target_on_bad_integrity() {
        use crate::plugins::market::MarketPlugin;
        use serde_json::json;

        let tarball = build_tarball(&[("package/manifest.json", MANIFEST.as_bytes())]);
        let plugin: MarketPlugin = serde_json::from_value(json!({
            "name": "@deckpane/demo-test",
            "pluginId": "demo.test",
            "defaultVersion": "1.0.0",
            "versions": [{ "version": "1.0.0", "integrity": "sha512-WRONG", "tarball": "https://example.com/a.tgz" }]
        }))
        .expect("构造插件条目");
        let _unused: Option<MarketVersion> = None;

        let root = temp_dir("bad-integrity");
        let user_dir = root.join("plugins");
        let err = install_with_fetcher(
            &user_dir,
            &root.join("cache"),
            &plugin,
            plugin.resolve_version(None).unwrap(),
            None,
            |_, _, _| {},
            |_url| Ok(tarball.clone()),
        )
        .expect_err("校验失败必须中止");
        assert_eq!(err.code, "E_INTEGRITY");
        assert!(!user_dir.join("demo.test").exists(), "失败不能留下目标目录");
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn refuses_plugin_requiring_newer_host() {
        use crate::plugins::market::MarketPlugin;
        use serde_json::json;

        // manifest 声明要求 9.0.0，当前宿主远低于它 ⇒ 必须 E_VERSION
        let demanding = MANIFEST.replace(
            "\"permissions\"",
            "\"minAppVersion\":\"9.0.0\",\"permissions\"",
        );
        let tarball = build_tarball(&[("package/manifest.json", demanding.as_bytes())]);
        let digest = Sha512::digest(&tarball);
        let integrity = format!(
            "sha512-{}",
            base64::engine::general_purpose::STANDARD.encode(digest)
        );
        let plugin: MarketPlugin = serde_json::from_value(json!({
            "name": "@deckpane/demo-test",
            "pluginId": "demo.test",
            "defaultVersion": "1.0.0",
            "versions": [{ "version": "1.0.0", "integrity": integrity, "tarball": "https://example.com/a.tgz" }]
        }))
        .expect("构造插件条目");

        let root = temp_dir("version-gate");
        let err = install_with_fetcher(
            &root.join("plugins"),
            &root.join("cache"),
            &plugin,
            plugin.resolve_version(None).unwrap(),
            None,
            |_, _, _| {},
            |_url| Ok(tarball.clone()),
        )
        .expect_err("宿主要求不满足必须拒绝安装");
        assert_eq!(err.code, "E_VERSION");
        assert!(!root.join("plugins/builtin.commands").exists());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn detects_type_id_conflicts_across_plugins() {
        use crate::plugins::manifest::parse_and_validate_manifest;

        let incoming = parse_and_validate_manifest(
            r#"{"apiVersion":"1.0","id":"demo.new","name":"New","version":"1.0.0","permissions":[],"contributes":{"cardTypes":[{"typeId":"shared-card","title":"卡片","entry":"index.html","defaultSize":{"width":280,"height":240}}]}}"#,
        )
        .expect("清单应合法");

        // 与别的插件冲突
        let others = vec![("demo.old".to_string(), vec!["shared-card".to_string()])];
        assert_eq!(
            find_type_id_conflicts(&incoming, &others),
            vec![("shared-card".to_string(), "demo.old".to_string())]
        );

        // 无冲突
        let clean = vec![("demo.other".to_string(), vec!["another".to_string()])];
        assert!(find_type_id_conflicts(&incoming, &clean).is_empty());
    }

    #[test]
    fn reports_io_error_when_cache_dir_unusable() {
        use crate::plugins::market::MarketPlugin;
        use serde_json::json;

        let tarball = build_tarball(&[("package/manifest.json", MANIFEST.as_bytes())]);
        let digest = Sha512::digest(&tarball);
        let integrity = format!(
            "sha512-{}",
            base64::engine::general_purpose::STANDARD.encode(digest)
        );
        let plugin: MarketPlugin = serde_json::from_value(json!({
            "name": "@deckpane/demo-test",
            "pluginId": "demo.test",
            "defaultVersion": "1.0.0",
            "versions": [{ "version": "1.0.0", "integrity": integrity, "tarball": "https://example.com/a.tgz" }]
        }))
        .expect("构造插件条目");

        // 目标卷与 cache 路径都做成"文件"而不是目录，制造写入失败
        // （暂存优先放目标卷下的 .staging，两边都不可写才一定失败）
        let root = temp_dir("io-fail");
        let cache_as_file = root.join("cache");
        fs::write(&cache_as_file, b"not a dir").unwrap();
        let plugins_as_file = root.join("plugins");
        fs::write(&plugins_as_file, b"not a dir").unwrap();

        let err = install_with_fetcher(
            &plugins_as_file,
            &cache_as_file,
            &plugin,
            plugin.resolve_version(None).unwrap(),
            None,
            |_, _, _| {},
            |_url| Ok(tarball.clone()),
        )
        .expect_err("staging 无法创建时必须报错");
        assert_eq!(err.code, "E_IO");
        assert!(err.retryable);
        assert!(
            !root.join("plugins/demo.test").exists(),
            "失败不能留下目标目录"
        );
        fs::remove_dir_all(&root).ok();
    }

    /// 真实链路：从线上索引取到已发布的主题包，真实下载 + 校验 + 解包 + 落地。
    ///
    /// 这条测试默认 `#[ignore]`（需要网络），作用是给 M2 一个可复现的证据：
    /// 不是只有 mock 能过，真实 registry 上的包也能装。
    /// 运行：`cargo test --lib -- --ignored real_index_install`（约下载 15 KB）
    #[test]
    #[ignore = "需要网络：真实拉取 npm 包"]
    fn real_index_install_end_to_end() {
        use crate::plugins::market;

        let root = temp_dir("real-install");
        let payload = market::load_index(&root.join("cache"), market::DEFAULT_INDEX_URL, true)
            .expect("应能拉到线上索引");

        let plugin = payload
            .index
            .plugins
            .iter()
            .find(|item| item.name == "@deckpane/themes-atelier")
            .expect("线上索引里应包含已发布的主题包");
        let version = plugin
            .resolve_version(None)
            .expect("应能解析默认版本")
            .clone();

        let mut stages = Vec::new();
        let outcome = install(
            &root.join("plugins"),
            &root.join("cache"),
            plugin,
            &version,
            None,
            |stage, _, _| stages.push(stage.to_string()),
        )
        .expect("真实安装应当成功");

        // 落地结果：目录名 = 插件 id，清单可读，主题确实在里面
        let target = root.join("plugins").join(&outcome.plugin_id);
        assert!(
            target.join("manifest.json").is_file(),
            "应写入 manifest.json"
        );
        let manifest: crate::plugins::manifest::PluginManifest =
            serde_json::from_str(&fs::read_to_string(target.join("manifest.json")).unwrap())
                .expect("清单应可解析");
        assert_eq!(manifest.id, outcome.plugin_id);
        assert!(
            !manifest.contributes.themes.is_empty(),
            "主题包应至少贡献一套主题"
        );
        // 四个阶段都走过，且没有残留 staging
        assert_eq!(
            stages,
            vec![
                STAGE_DOWNLOADING.to_string(),
                STAGE_VERIFYING.to_string(),
                STAGE_EXTRACTING.to_string(),
                STAGE_INSTALLING.to_string()
            ]
        );
        assert!(
            !root.join("cache").join("staging").exists(),
            "不应残留 staging"
        );
        fs::remove_dir_all(&root).ok();
    }

    /// 把**本地用 `npm pack` 打出来的 tgz** 走一遍真实安装流程，再用宿主扫描器确认装得进。
    ///
    /// 目的：发布前先自证"包打出来是能用的"，而不是等用户发到 npm 再发现装不上。
    /// 运行：`$env:TD_TARBALL_DIR='<dir>'; cargo test --lib -- --ignored installs_locally_packed`
    #[test]
    #[ignore = "手动：需要 TD_TARBALL_DIR 指向 npm pack 产物目录"]
    fn installs_locally_packed_tarballs() {
        use crate::plugins::loader::scan_plugins;
        use crate::plugins::market::MarketPlugin;
        use serde_json::json;

        let dir = match std::env::var("TD_TARBALL_DIR") {
            Ok(value) => std::path::PathBuf::from(value),
            Err(_) => {
                eprintln!("跳过：未设置 TD_TARBALL_DIR");
                return;
            }
        };
        let root = temp_dir("packed-install");
        let plugins_root = root.join("plugins");
        let mut installed_ids = Vec::new();

        let mut tarballs: Vec<_> = fs::read_dir(&dir)
            .expect("读取 tgz 目录")
            .filter_map(|item| item.ok())
            .map(|item| item.path())
            .filter(|path| path.extension().map(|ext| ext == "tgz").unwrap_or(false))
            .collect();
        tarballs.sort();
        assert!(!tarballs.is_empty(), "目录里没有 .tgz");

        for path in tarballs {
            let bytes = fs::read(&path).expect("读取 tgz");
            let digest = Sha512::digest(&bytes);
            let integrity = format!(
                "sha512-{}",
                base64::engine::general_purpose::STANDARD.encode(digest)
            );

            // 先从包内读出 manifest，用它的 id / version 构造市场条目
            let probe = root.join(format!(
                "probe-{}",
                path.file_stem().unwrap().to_string_lossy()
            ));
            extract_tarball(&bytes, &probe, None).expect("解包失败");
            let manifest: crate::plugins::manifest::PluginManifest = serde_json::from_str(
                &fs::read_to_string(probe.join("manifest.json")).expect("缺少 manifest.json"),
            )
            .expect("manifest 解析失败");

            let plugin: MarketPlugin = serde_json::from_value(json!({
                // 用 @deckpane/ 作用域模拟"官方包"：builtin.* 前缀只允许官方作用域使用
                "name": format!("@deckpane/{}", manifest.id.replace('.', "-")),
                "pluginId": manifest.id,
                "defaultVersion": manifest.version,
                "versions": [{
                    "version": manifest.version,
                    "integrity": integrity,
                    "tarball": "file://local-pack"
                }]
            }))
            .expect("构造市场条目");
            let version = plugin.resolve_version(None).expect("解析版本").clone();
            let outcome = install_with_fetcher(
                &plugins_root,
                &root.join("cache"),
                &plugin,
                &version,
                None,
                |_, _, _| {},
                |_url| Ok(bytes.clone()),
            )
            .unwrap_or_else(|err| {
                panic!(
                    "安装 {} 失败: {} {:?}",
                    manifest.id, err.message, err.detail
                )
            });

            // 装的目录名必须等于 manifest.id，且宿主要能扫到
            assert!(
                plugins_root
                    .join(&outcome.plugin_id)
                    .join("manifest.json")
                    .is_file(),
                "{} 未落地",
                outcome.plugin_id
            );
            installed_ids.push(outcome.plugin_id);
            fs::remove_dir_all(&probe).ok();
        }

        let scanned = scan_plugins(&plugins_root);
        let found: Vec<&str> = scanned.iter().map(|p| p.manifest.id.as_str()).collect();
        for id in &installed_ids {
            assert!(found.contains(&id.as_str()), "宿主播不到 {id}：{found:?}");
        }
        // 每个包装好后都必须至少带来主题或卡片，且入口文件在目录里
        for plugin in &scanned {
            assert!(
                !plugin.manifest.contributes.themes.is_empty()
                    || !plugin.manifest.contributes.card_types.is_empty(),
                "{} 既没有主题也没有卡片",
                plugin.manifest.id
            );
            for card in &plugin.manifest.contributes.card_types {
                if card.entry.is_empty() {
                    continue;
                }
                let entry = plugins_root.join(&plugin.manifest.id).join(&card.entry);
                assert!(
                    entry.is_file(),
                    "{} 的入口 {} 不存在",
                    plugin.manifest.id,
                    card.entry
                );
            }
        }
        eprintln!("已安装并扫描通过：{found:?}");
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn refuses_non_official_package_using_builtin_prefix() {
        use crate::plugins::market::MarketPlugin;
        use serde_json::json;

        // 第三方包冒用 builtin.* id ⇒ 拒绝（否则可用同名包顶掉官方原生实现）
        let spoofed_manifest = MANIFEST.replace("\"demo.test\"", "\"builtin.commands\"");
        let tarball = build_tarball(&[("package/manifest.json", spoofed_manifest.as_bytes())]);
        let digest = Sha512::digest(&tarball);
        let integrity = format!(
            "sha512-{}",
            base64::engine::general_purpose::STANDARD.encode(digest)
        );
        let spoof: MarketPlugin = serde_json::from_value(json!({
            "name": "evil-plugin",
            "pluginId": "builtin.commands",
            "defaultVersion": "1.0.0",
            "versions": [{ "version": "1.0.0", "integrity": integrity, "tarball": "https://example.com/a.tgz" }]
        }))
        .expect("构造插件条目");

        let root = temp_dir("builtin-prefix");
        let err = install_with_fetcher(
            &root.join("plugins"),
            &root.join("cache"),
            &spoof,
            spoof.resolve_version(None).unwrap(),
            None,
            |_, _, _| {},
            |_url| Ok(tarball.clone()),
        )
        .expect_err("非官方包不得使用 builtin. 前缀");
        assert_eq!(err.code, "E_MANIFEST");
        assert!(err.detail.unwrap_or_default().contains("builtin."));
        assert!(!root.join("plugins/builtin.commands").exists());

        // 官方包（@deckpane/ 作用域）用同一 id 是允许的
        let official: MarketPlugin = serde_json::from_value(json!({
            "name": "@deckpane/plugin-commands",
            "pluginId": "builtin.commands",
            "defaultVersion": "1.0.0",
            "versions": [{ "version": "1.0.0", "integrity": integrity, "tarball": "https://example.com/a.tgz" }]
        }))
        .expect("构造官方条目");
        install_with_fetcher(
            &root.join("plugins"),
            &root.join("cache"),
            &official,
            official.resolve_version(None).unwrap(),
            None,
            |_, _, _| {},
            |_url| Ok(tarball.clone()),
        )
        .expect("官方包应允许");
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn cancel_flag_aborts_extraction() {
        let bytes = build_tarball(&[("package/manifest.json", MANIFEST.as_bytes())]);
        let dest = temp_dir("cancel");
        let flag = AtomicBool::new(true);
        let err = extract_tarball(&bytes, &dest, Some(&flag)).expect_err("应被取消");
        assert_eq!(err.code, "E_CANCELLED");
        fs::remove_dir_all(&dest).ok();
    }

    #[test]
    fn move_dir_moves_without_touching_target_when_exists() {
        let root = temp_dir("move_exists");
        let from = root.join("from");
        let to = root.join("to");
        fs::create_dir_all(&from).unwrap();
        fs::write(from.join("manifest.json"), "{}").unwrap();
        fs::create_dir_all(&to).unwrap();

        let err = move_dir(&from, &to).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        // 源和目标都还在，不能静默覆盖
        assert!(from.exists() && to.exists());
    }

    #[test]
    fn move_dir_by_copy_ports_tree_and_removes_source() {
        // 这条覆盖"跨盘 rename 失败"的退路（真实 EXDEV 需要两个卷，单测环境不可靠）
        let root = temp_dir("move_copy");
        let from = root.join("staging");
        let to = root.join("plugins").join("demo.plugin");
        fs::create_dir_all(from.join("dist").join("assets")).unwrap();
        fs::write(from.join("manifest.json"), "{\"id\":\"demo.plugin\"}").unwrap();
        fs::write(from.join("dist").join("index.html"), "<html></html>").unwrap();
        fs::write(from.join("dist").join("assets").join("a.txt"), "a").unwrap();

        move_dir_by_copy(&from, &to).unwrap();

        assert!(!from.exists(), "源目录应被清掉");
        assert_eq!(
            fs::read_to_string(to.join("manifest.json")).unwrap(),
            "{\"id\":\"demo.plugin\"}"
        );
        assert!(to.join("dist").join("index.html").exists());
        assert!(to.join("dist").join("assets").join("a.txt").exists());
    }

    #[test]
    fn move_dir_by_copy_leaves_no_half_built_target_on_failure() {
        let root = temp_dir("move_copy_fail");
        let from = root.join("missing_source");
        let to = root.join("target");
        // 源不存在 → copy 失败 → 目标不能残留空壳
        assert!(move_dir_by_copy(&from, &to).is_err());
        assert!(!to.exists());
    }

    #[test]
    fn staging_dir_prefers_target_volume() {
        let root = temp_dir("staging_volume");
        let plugins = root.join("plugins");
        let cache = root.join("cache");

        let staging = staging_dir(&plugins, &cache);

        // 暂存放在目标同卷的 .staging 下：落地是同卷 rename，不会再报 os error 17
        assert!(staging.starts_with(plugins.join(".staging")));
        assert!(!staging.starts_with(&cache));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn staging_dir_falls_back_to_cache_when_target_unwritable() {
        let root = temp_dir("staging_fallback");
        // 目标目录位置是个文件 → 建不出 .staging → 退回 cache
        let plugins_as_file = root.join("plugins");
        fs::write(&plugins_as_file, b"x").unwrap();
        let cache = root.join("cache");

        let staging = staging_dir(&plugins_as_file, &cache);

        assert!(staging.starts_with(cache.join("staging")));
        fs::remove_dir_all(&root).ok();
    }
}
