// 插件市场索引：拉取、缓存、解析与降级（M1）
//
// 设计依据：docs/superpowers/specs/2026-12-10-plugin-market-design.md §12 / §13
// - 客户端只认 format = 1，遇到更大值拒绝解析并提示升级（不半解析）
// - 启动不拉；进入发现页且缓存超过 24h 才拉；force 跳过 TTL
// - 条件请求走 ETag；网络失败一律退回旧缓存并标记 stale，无缓存才报错

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

/// 默认索引地址（GitHub Pages）。可在后续版本改为读 settings.market.indexUrl
pub const DEFAULT_INDEX_URL: &str = "https://lylyuanliang.github.io/deck-pane-plugins/index.json";
/// 索引缓存有效期：24 小时
pub const CACHE_TTL: Duration = Duration::from_secs(24 * 60 * 60);
/// 客户端支持的索引格式版本
pub const SUPPORTED_FORMAT: u32 = 1;
/// 网络超时（连接与整体一致，简化实现）
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);

/// 市场错误：与前端约定的结构化错误（code / message / detail / retryable）
#[derive(Debug, Clone, Serialize)]
pub struct MarketError {
    pub code: String,
    pub message: String,
    pub detail: Option<String>,
    pub retryable: bool,
}

impl MarketError {
    /// 供其它插件模块（安装器等）构造错误
    pub fn new_public(code: &str, message: &str, detail: Option<String>) -> Self {
        Self::new(code, message, detail)
    }

    /// 内部错误（并发任务失败等），不对外暴露实现细节
    pub fn internal(detail: String) -> Self {
        let mut err = Self::new("E_IO", "内部错误", Some(detail));
        err.retryable = true;
        err
    }

    fn new(code: &str, message: &str, detail: Option<String>) -> Self {
        let retryable = matches!(code, "E_NETWORK" | "E_IO");
        Self {
            code: code.to_string(),
            message: message.to_string(),
            detail,
            retryable,
        }
    }
}

/// 索引里的标签（受控词表，客户端据此渲染筛选）
#[derive(Debug, Clone, Deserialize)]
pub struct MarketTag {
    pub id: String,
    #[serde(default)]
    pub title: LocalizedText,
}

/// 本地化文案；缺失时由前端回退
#[derive(Debug, Clone, Default, Deserialize)]
pub struct LocalizedText {
    #[serde(default)]
    pub zh: Option<String>,
    #[serde(default)]
    pub en: Option<String>,
}

/// 单个可安装版本
///
/// `rename_all = "camelCase"`：索引 JSON 用的是 camelCase（publishedAt），
/// 少了这个属性会静默解析成 None，界面就只剩一个 `v-`。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketVersion {
    pub version: String,
    #[serde(default)]
    pub published_at: Option<String>,
    pub integrity: String,
    pub tarball: String,
    #[serde(default)]
    pub deprecated: bool,
    #[serde(default)]
    pub permissions: Vec<String>,
}

/// 索引里的插件条目
///
/// 索引 JSON 是 camelCase（pluginId / defaultVersion / hostRequires），
/// 缺了 `rename_all` 会让这些字段**静默变成 None**：
/// 表现就是「版本号只显示 v-」「永远显示安装」「兼容性灰显不生效」。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketPlugin {
    pub name: String,
    #[serde(default)]
    pub plugin_id: Option<String>,
    #[serde(default)]
    pub title: LocalizedText,
    #[serde(default)]
    pub description: LocalizedText,
    #[serde(default)]
    pub author: Option<String>,
    /// 能力（宿主推导）：theme / card。未知值由前端忽略
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    /// 落位集合：right / left / auto（本版只实现 right）
    #[serde(default)]
    pub placements: Vec<String>,
    /// 包内图标相对路径（默认 icon.png）
    #[serde(default)]
    pub icon: Option<String>,
    /// 包内截图相对路径（作者提供，宿主只做展示，最多取前 3 张）
    #[serde(default)]
    pub screenshots: Vec<String>,
    #[serde(default)]
    pub host_requires: Option<String>,
    #[serde(default)]
    pub default_version: Option<String>,
    #[serde(default)]
    pub versions: Vec<MarketVersion>,
    #[serde(default)]
    pub yanked: bool,
    #[serde(default)]
    pub yanked_reason: Option<String>,
    /// 索引摘要：是否至少包含一张声明了有效 busContract 的卡片
    #[serde(default)]
    pub has_bus_contract: bool,
}

impl MarketPlugin {
    /// 默认安装版本：显式 defaultVersion，否则取 versions 里最后一个
    pub fn resolve_version(&self, wanted: Option<&str>) -> Result<&MarketVersion, MarketError> {
        if let Some(target) = wanted {
            return self
                .versions
                .iter()
                .find(|v| v.version == target)
                .ok_or_else(|| {
                    MarketError::new(
                        "E_NOT_FOUND",
                        "索引里没有该版本",
                        Some(format!("{} 未提供 {}", self.name, target)),
                    )
                });
        }
        if let Some(default) = self.default_version.as_deref() {
            if let Some(found) = self.versions.iter().find(|v| v.version == default) {
                return Ok(found);
            }
        }
        self.versions.last().ok_or_else(|| {
            MarketError::new(
                "E_NOT_FOUND",
                "该插件没有可装版本",
                Some(format!("{} 的 versions 为空", self.name)),
            )
        })
    }
}

/// 完整索引文档
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketIndex {
    pub format: u32,
    #[serde(default)]
    pub generated_at: Option<String>,
    #[serde(default)]
    pub tags: Vec<MarketTag>,
    #[serde(default)]
    pub plugins: Vec<MarketPlugin>,
}

impl MarketIndex {
    pub fn find(&self, name: &str) -> Option<&MarketPlugin> {
        self.plugins.iter().find(|p| p.name == name)
    }
}

/// 返回给前端的载荷
#[derive(Debug, Clone, Serialize)]
pub struct IndexPayload {
    pub schema_version: u32,
    pub format: u32,
    /// network / cache
    pub source: String,
    pub fetched_at: Option<String>,
    pub stale: bool,
    pub index: MarketIndex,
}

impl Serialize for MarketIndex {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("MarketIndex", 4)?;
        s.serialize_field("format", &self.format)?;
        s.serialize_field("generatedAt", &self.generated_at)?;
        s.serialize_field("tags", &self.tags)?;
        s.serialize_field("plugins", &self.plugins)?;
        s.end()
    }
}

impl Serialize for MarketTag {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("MarketTag", 2)?;
        s.serialize_field("id", &self.id)?;
        s.serialize_field("title", &self.title)?;
        s.end()
    }
}

impl Serialize for LocalizedText {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("LocalizedText", 2)?;
        s.serialize_field("zh", &self.zh)?;
        s.serialize_field("en", &self.en)?;
        s.end()
    }
}

impl Serialize for MarketPlugin {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("MarketPlugin", 16)?;
        s.serialize_field("name", &self.name)?;
        s.serialize_field("pluginId", &self.plugin_id)?;
        s.serialize_field("title", &self.title)?;
        s.serialize_field("description", &self.description)?;
        s.serialize_field("author", &self.author)?;
        s.serialize_field("capabilities", &self.capabilities)?;
        s.serialize_field("tags", &self.tags)?;
        s.serialize_field("placements", &self.placements)?;
        s.serialize_field("icon", &self.icon)?;
        s.serialize_field("screenshots", &self.screenshots)?;
        s.serialize_field("hostRequires", &self.host_requires)?;
        s.serialize_field("defaultVersion", &self.default_version)?;
        s.serialize_field("versions", &self.versions)?;
        s.serialize_field("yanked", &self.yanked)?;
        s.serialize_field("yankedReason", &self.yanked_reason)?;
        s.serialize_field("hasBusContract", &self.has_bus_contract)?;
        s.end()
    }
}

impl Serialize for MarketVersion {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut s = serializer.serialize_struct("MarketVersion", 7)?;
        s.serialize_field("version", &self.version)?;
        s.serialize_field("publishedAt", &self.published_at)?;
        s.serialize_field("integrity", &self.integrity)?;
        s.serialize_field("tarball", &self.tarball)?;
        s.serialize_field("deprecated", &self.deprecated)?;
        s.serialize_field("permissions", &self.permissions)?;
        s.end()
    }
}

/// 包内说明文件上限（防止被塞进超大文件拖垮界面）
const MAX_DETAIL_BYTES: usize = 256 * 1024;

/// 包名只允许 `name` 或 `@scope/name`，禁止路径字符
pub fn is_safe_package_name(name: &str) -> bool {
    if name.is_empty() || name.len() > 214 {
        return false;
    }
    let body = name.strip_prefix('@').unwrap_or(name);
    if body.is_empty() || body.contains("..") {
        return false;
    }
    body.chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-' | '/'))
        && !body.starts_with('/')
        && !body.ends_with('/')
        && body.matches('/').count() <= 1
}

/// 版本号只允许数字、字母与 `. - +`
pub fn is_safe_version(version: &str) -> bool {
    !version.is_empty()
        && version.len() <= 64
        && version
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '+'))
}

/// DETAIL.md 的候选地址：主源 CDN，失败回退镜像
pub fn detail_urls(name: &str, version: &str) -> Vec<String> {
    if !is_safe_package_name(name) || !is_safe_version(version) {
        return Vec::new();
    }
    vec![
        format!("https://cdn.jsdelivr.net/npm/{name}@{version}/DETAIL.md"),
        format!("https://registry.npmmirror.com/{name}/{version}/files/DETAIL.md"),
    ]
}

/// 拉取结果：命中内容 / 该地址没有文件 / 网络异常
pub enum DetailFetch {
    Found(String),
    Missing,
    Failed(String),
}

/// 拉取插件包内的 DETAIL.md（纯文本，前端自己渲染）
pub fn fetch_detail(name: &str, version: &str) -> Result<String, MarketError> {
    fetch_detail_with(name, version, |url| {
        let client = match reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
        {
            Ok(client) => client,
            Err(err) => return DetailFetch::Failed(err.to_string()),
        };
        match client.get(url).send() {
            Ok(response) => {
                let status = response.status();
                if status.is_success() {
                    match response.bytes() {
                        Ok(bytes) if bytes.len() > MAX_DETAIL_BYTES => {
                            DetailFetch::Failed(format!("说明文件过大（{} 字节）", bytes.len()))
                        }
                        Ok(bytes) => match String::from_utf8(bytes.to_vec()) {
                            Ok(text) => DetailFetch::Found(text),
                            Err(_) => DetailFetch::Failed("说明文件不是合法 UTF-8".to_string()),
                        },
                        Err(err) => DetailFetch::Failed(err.to_string()),
                    }
                } else if status == reqwest::StatusCode::NOT_FOUND {
                    DetailFetch::Missing
                } else {
                    DetailFetch::Failed(format!("HTTP {status}"))
                }
            }
            Err(err) => DetailFetch::Failed(err.to_string()),
        }
    })
}

/// 可注入取数实现的版本，便于测试回退顺序
pub fn fetch_detail_with<F>(name: &str, version: &str, fetcher: F) -> Result<String, MarketError>
where
    F: Fn(&str) -> DetailFetch,
{
    let urls = detail_urls(name, version);
    if urls.is_empty() {
        return Err(MarketError::new_public(
            "E_MANIFEST",
            "插件包名或版本不合法",
            Some(format!("{name}@{version}")),
        ));
    }
    let mut last_error = String::new();
    // 保留第一条真实错误：后面的 404 不该把"连接被重置"这类有用信息顶掉
    let mut first_failure: Option<String> = None;
    let mut all_missing = true;
    for url in &urls {
        match fetcher(url) {
            DetailFetch::Found(text) => return Ok(text),
            DetailFetch::Missing => last_error = format!("{url} → 404"),
            DetailFetch::Failed(reason) => {
                all_missing = false;
                let message = format!("{url} → {reason}");
                if first_failure.is_none() {
                    first_failure = Some(message.clone());
                }
                last_error = message;
            }
        }
    }
    if let Some(message) = first_failure {
        last_error = message;
    }
    if all_missing {
        // 插件没提供 DETAIL.md 是正常情况，交给前端显示"作者没写说明"
        return Err(MarketError::new_public(
            "E_NOT_FOUND",
            "该插件没有提供说明文件",
            Some(last_error),
        ));
    }
    Err(MarketError::new(
        "E_NETWORK",
        "拉取插件说明失败",
        Some(last_error),
    ))
}
/// 校验插件 id 能否安全用作目录名（也用于卸载时的二次防护）
pub fn validate_plugin_id(plugin_id: &str) -> Result<(), MarketError> {
    let invalid = plugin_id.is_empty()
        || plugin_id.contains('/')
        || plugin_id.contains('\\')
        || plugin_id.contains("..")
        || plugin_id.contains(':')
        || plugin_id.trim() != plugin_id;
    if invalid {
        return Err(MarketError::new_public(
            "E_MANIFEST",
            "插件 id 非法",
            Some(format!("{plugin_id:?}")),
        ));
    }
    Ok(())
}

/// 用户是否已忽略这个版本（忽略精确到版本号：出了更新版本仍会提示）
pub fn is_update_ignored(
    ignored: &std::collections::BTreeMap<String, String>,
    plugin_id: &str,
    latest: &str,
) -> bool {
    ignored
        .get(plugin_id)
        .map(|ignored_version| ignored_version == latest)
        .unwrap_or(false)
}
/// 计算权限升级：新版本申请了哪些已装版本没有的权限。
///
/// 返回空表示没有新增权限（可以静默安装）；非空表示必须先让用户确认。
pub fn permission_escalation(installed: &[String], offered: &[String]) -> Vec<String> {
    let mut added: Vec<String> = offered
        .iter()
        .filter(|permission| !installed.contains(permission))
        .cloned()
        .collect();
    added.sort();
    added.dedup();
    added
}

/// 解析索引文本；format 不认识就明确拒绝（不半解析）
pub fn parse_index(text: &str) -> Result<MarketIndex, MarketError> {
    let index: MarketIndex = serde_json::from_str(text)
        .map_err(|err| MarketError::new("E_MANIFEST", "索引格式无法解析", Some(err.to_string())))?;
    if index.format > SUPPORTED_FORMAT {
        return Err(MarketError::new(
            "E_FORMAT",
            "索引版本过新，请升级 Deck Pane",
            Some(format!(
                "索引 format={}，客户端支持 {}",
                index.format, SUPPORTED_FORMAT
            )),
        ));
    }
    Ok(index)
}

fn cache_paths(cache_dir: &Path) -> (PathBuf, PathBuf) {
    let dir = cache_dir.join("plugin-market");
    (dir.join("index.json"), dir.join("index.meta.json"))
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct CacheMeta {
    fetched_at: Option<String>,
    etag: Option<String>,
}

fn read_meta(path: &Path) -> CacheMeta {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn write_meta(path: &Path, meta: &CacheMeta) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(raw) = serde_json::to_string_pretty(meta) {
        let _ = fs::write(path, raw);
    }
}

fn now_rfc3339() -> String {
    chrono::Local::now().to_rfc3339()
}

fn cache_age(cache_file: &Path) -> Option<Duration> {
    let modified = fs::metadata(cache_file).ok()?.modified().ok()?;
    SystemTime::now().duration_since(modified).ok()
}

/// 读缓存并解析；没有缓存或损坏时返回 None
fn load_cached(cache_file: &Path, meta_path: &Path) -> Option<(MarketIndex, CacheMeta)> {
    let raw = fs::read_to_string(cache_file).ok()?;
    let index = parse_index(&raw).ok()?;
    Some((index, read_meta(meta_path)))
}

/// 拉取索引（带缓存与降级）。
///
/// - `force = false` 且缓存未过期：直接返回缓存（source = cache）
/// - 网络失败但有缓存：返回旧缓存并标记 stale
/// - 网络失败且无缓存：E_NETWORK
pub fn load_index(
    cache_dir: &Path,
    index_url: &str,
    force: bool,
) -> Result<IndexPayload, MarketError> {
    let (cache_file, meta_path) = cache_paths(cache_dir);

    if !force {
        if let (Some((index, meta)), Some(age)) =
            (load_cached(&cache_file, &meta_path), cache_age(&cache_file))
        {
            if age < CACHE_TTL {
                return Ok(IndexPayload {
                    schema_version: SUPPORTED_FORMAT,
                    format: index.format,
                    source: "cache".into(),
                    fetched_at: meta.fetched_at,
                    stale: false,
                    index,
                });
            }
        }
    }

    let cached = load_cached(&cache_file, &meta_path);
    let etag = cached.as_ref().and_then(|(_, meta)| meta.etag.clone());

    match fetch_remote(index_url, etag.as_deref()) {
        Ok(FetchOutcome::Modified { body, etag }) => {
            let index = parse_index(&body)?;
            if let Some(parent) = cache_file.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::write(&cache_file, &body);
            let meta = CacheMeta {
                fetched_at: Some(now_rfc3339()),
                etag,
            };
            write_meta(&meta_path, &meta);
            Ok(IndexPayload {
                schema_version: SUPPORTED_FORMAT,
                format: index.format,
                source: "network".into(),
                fetched_at: meta.fetched_at,
                stale: false,
                index,
            })
        }
        Ok(FetchOutcome::NotModified) => {
            let (index, mut meta) = cached.ok_or_else(|| {
                MarketError::new("E_IO", "缓存索引缺失", Some("304 但没有本地缓存".into()))
            })?;
            meta.fetched_at = Some(now_rfc3339());
            write_meta(&meta_path, &meta);
            // 触碰缓存文件时间，让 TTL 重新计时
            if let Ok(file) = fs::OpenOptions::new().append(true).open(&cache_file) {
                let _ = file.set_modified(SystemTime::now());
            }
            Ok(IndexPayload {
                schema_version: SUPPORTED_FORMAT,
                format: index.format,
                source: "network".into(),
                fetched_at: meta.fetched_at,
                stale: false,
                index,
            })
        }
        Err(err) => match cached {
            Some((index, meta)) => Ok(IndexPayload {
                schema_version: SUPPORTED_FORMAT,
                format: index.format,
                source: "cache".into(),
                fetched_at: meta.fetched_at,
                stale: true,
                index,
            }),
            None => Err(err),
        },
    }
}

enum FetchOutcome {
    Modified { body: String, etag: Option<String> },
    NotModified,
}

fn fetch_remote(url: &str, etag: Option<&str>) -> Result<FetchOutcome, MarketError> {
    let client = reqwest::blocking::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .build()
        .map_err(|err| {
            MarketError::new("E_NETWORK", "初始化网络客户端失败", Some(err.to_string()))
        })?;

    let mut request = client.get(url);
    if let Some(tag) = etag {
        request = request.header(reqwest::header::IF_NONE_MATCH, tag);
    }

    let response = request.send().map_err(|err| {
        MarketError::new(
            "E_NETWORK",
            "拉取插件索引失败，请检查网络",
            Some(err.to_string()),
        )
    })?;

    if response.status() == reqwest::StatusCode::NOT_MODIFIED {
        return Ok(FetchOutcome::NotModified);
    }
    if !response.status().is_success() {
        return Err(MarketError::new(
            "E_NETWORK",
            "插件索引服务返回异常",
            Some(format!("HTTP {}", response.status())),
        ));
    }

    let etag = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.to_string());
    let body = response
        .text()
        .map_err(|err| MarketError::new("E_NETWORK", "读取索引内容失败", Some(err.to_string())))?;
    Ok(FetchOutcome::Modified { body, etag })
}

#[cfg(test)]
mod tests {
    use super::*;

    const VALID: &str = r#"{
        "format": 1,
        "generatedAt": "2026-12-10T08:39:20.601Z",
        "tags": [{ "id": "theme", "title": { "zh": "主题与外观", "en": "Themes" } }],
        "plugins": [{
            "name": "@deckpane/themes-atelier",
            "pluginId": "custom.atelier-themes",
            "title": { "zh": "质感美学主题集", "en": "Atelier Themes" },
            "description": { "zh": "四套主题", "en": "Four themes" },
            "capabilities": ["theme"],
            "tags": ["theme", "dark"],
            "hostRequires": ">=1.0.0",
            "defaultVersion": "1.0.0",
            "versions": [{
                "version": "1.0.0",
                "integrity": "sha512-abc",
                "tarball": "https://registry.npmjs.org/@deckpane/themes-atelier/-/themes-atelier-1.0.0.tgz"
            }],
            "yanked": false
        }]
    }"#;

    #[test]
    fn parses_valid_index_and_resolves_version() {
        let index = parse_index(VALID).expect("应当解析成功");
        assert_eq!(index.format, 1);
        assert_eq!(index.plugins.len(), 1);
        let plugin = index
            .find("@deckpane/themes-atelier")
            .expect("应能找到插件");
        assert_eq!(plugin.capabilities, vec!["theme".to_string()]);
        let version = plugin.resolve_version(None).expect("应有默认版本");
        assert_eq!(version.version, "1.0.0");
        assert!(plugin.resolve_version(Some("9.9.9")).is_err());
    }

    #[test]
    fn ignores_only_the_exact_version() {
        use std::collections::BTreeMap;

        let mut ignored = BTreeMap::new();
        ignored.insert("builtin.commands".to_string(), "1.1.0".to_string());

        // 同样的版本不再提示
        assert!(is_update_ignored(&ignored, "builtin.commands", "1.1.0"));
        // 出了更新的版本仍然提示
        assert!(!is_update_ignored(&ignored, "builtin.commands", "1.2.0"));
        // 没忽略过的插件照常提示
        assert!(!is_update_ignored(&ignored, "builtin.clipboard", "1.1.0"));
        // 空表不忽略任何东西
        assert!(!is_update_ignored(&BTreeMap::new(), "x", "1.0.0"));
    }

    #[test]
    fn permission_escalation_lists_only_new_permissions() {
        let installed = vec!["clipboard.read".to_string(), "fs.read".to_string()];
        assert!(permission_escalation(&installed, &installed).is_empty());
        assert_eq!(
            permission_escalation(
                &installed,
                &["fs.read".to_string(), "net.fetch".to_string()]
            ),
            vec!["net.fetch".to_string()]
        );
        // 权限变少或首次安装不算升级
        assert!(permission_escalation(&installed, &["fs.read".to_string()]).is_empty());
        assert_eq!(
            permission_escalation(&[], &["net.fetch".to_string()]),
            vec!["net.fetch".to_string()]
        );
        // 去重并排序，便于稳定展示
        assert_eq!(
            permission_escalation(
                &[],
                &[
                    "net.fetch".to_string(),
                    "fs.read".to_string(),
                    "net.fetch".to_string()
                ]
            ),
            vec!["fs.read".to_string(), "net.fetch".to_string()]
        );
    }

    #[test]
    fn rejects_newer_format_instead_of_half_parsing() {
        let newer = VALID.replace("\"format\": 1", "\"format\": 2");
        let err = parse_index(&newer).expect_err("format=2 必须拒绝");
        assert_eq!(err.code, "E_FORMAT");
        assert!(!err.retryable);
    }

    #[test]
    fn parses_camel_case_index_fields() {
        // 索引是 camelCase；缺了 rename_all 会让 pluginId/defaultVersion/hostRequires
        // 静默变 None —— 线上症状就是「版本号只显示 v-」「永远显示安装」。
        let raw = r#"{
          "format": 1,
          "generatedAt": "2026-12-11T01:24:46.000Z",
          "tags": [],
          "plugins": [{
            "name": "@deckpane/plugin-commands",
            "pluginId": "builtin.commands",
            "defaultVersion": "1.0.0",
            "hostRequires": ">=1.0.0",
            "versions": [{
              "version": "1.0.0",
              "publishedAt": "2026-12-11T01:10:28.000Z",
              "integrity": "sha512-abc",
              "tarball": "https://example.com/a.tgz"
            }]
          }]
        }"#;
        let index = parse_index(raw).expect("应能解析 camelCase 索引");
        assert_eq!(
            index.generated_at.as_deref(),
            Some("2026-12-11T01:24:46.000Z")
        );
        let plugin = &index.plugins[0];
        assert_eq!(plugin.plugin_id.as_deref(), Some("builtin.commands"));
        assert_eq!(plugin.default_version.as_deref(), Some("1.0.0"));
        assert_eq!(plugin.host_requires.as_deref(), Some(">=1.0.0"));
        assert_eq!(
            plugin.versions[0].published_at.as_deref(),
            Some("2026-12-11T01:10:28.000Z")
        );
    }
    #[test]
    fn rejects_broken_json() {
        let err = parse_index("{ not json").expect_err("坏 JSON 必须报错");
        assert_eq!(err.code, "E_MANIFEST");
    }

    #[test]
    fn falls_back_to_cache_when_network_fails() {
        let root =
            std::env::temp_dir().join(format!("td-market-{}", std::process::id() as u64 * 7919));
        let (cache_file, meta_path) = cache_paths(&root);
        fs::create_dir_all(cache_file.parent().unwrap()).unwrap();
        fs::write(&cache_file, VALID).unwrap();
        let _ = fs::remove_file(&meta_path);

        // 指向必然失败的地址；TTL 内应直接命中缓存
        let payload =
            load_index(&root, "http://127.0.0.1:1/index.json", false).expect("应当使用缓存");
        assert_eq!(payload.source, "cache");
        assert!(!payload.stale);
        assert_eq!(payload.index.plugins.len(), 1);

        fs::remove_dir_all(&root).ok();
    }

    /// 真实网络联调：默认忽略，手动 `cargo test --lib plugins::market -- --ignored` 触发
    #[test]
    #[ignore]
    fn fetches_real_index_from_pages() {
        let root = std::env::temp_dir().join(format!(
            "td-market-live-{}",
            std::process::id() as u64 * 4099
        ));
        let payload = load_index(&root, DEFAULT_INDEX_URL, true).expect("应能拉到线上索引");
        assert_eq!(payload.source, "network");
        assert_eq!(payload.format, 1);
        assert!(!payload.index.plugins.is_empty(), "线上索引不应为空");
        let plugin = &payload.index.plugins[0];
        assert!(!plugin.capabilities.is_empty(), "应带上 capabilities");
        assert!(plugin.resolve_version(None).is_ok());
        assert_eq!(
            plugin.icon.as_deref(),
            Some("icon.png"),
            "线上索引应带图标路径"
        );
        assert!(
            !plugin.placements.is_empty() || plugin.capabilities.iter().all(|cap| cap == "theme"),
            "有卡片的插件应带 placements（纯主题包可为空）"
        );

        // 详情：真实从 CDN 取已发布包里的 DETAIL.md
        let version = plugin.resolve_version(None).unwrap().version.clone();
        let detail = fetch_detail(&plugin.name, &version).expect("应能取到作者说明");
        assert!(!detail.trim().is_empty(), "说明不应为空");
        fs::remove_dir_all(&root).ok();
    }

    /// 本地起一个只应答一次的 HTTP 服务，用来测 304 分支
    fn serve_once(status_line: &str, extra_headers: &str) -> (String, std::thread::JoinHandle<()>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("绑定本地端口");
        let addr = listener.local_addr().expect("取本地地址");
        let status = status_line.to_string();
        let headers = extra_headers.to_string();
        let handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buffer = [0u8; 2048];
                let _ = stream.read(&mut buffer);
                let response = format!(
                    "HTTP/1.1 {status}\r\n{headers}Content-Length: 0\r\nConnection: close\r\n\r\n"
                );
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
            }
        });
        (format!("http://{addr}/index.json"), handle)
    }

    #[test]
    fn reuses_cache_when_server_says_not_modified() {
        let root = std::env::temp_dir().join(format!(
            "td-market-304-{}",
            std::process::id() as u64 * 3571
        ));
        let (cache_file, meta_path) = cache_paths(&root);
        fs::create_dir_all(cache_file.parent().unwrap()).unwrap();
        fs::write(&cache_file, VALID).unwrap();
        fs::write(
            &meta_path,
            serde_json::json!({ "fetched_at": null, "etag": "\"abc\"" }).to_string(),
        )
        .unwrap();

        let (url, server) = serve_once("304 Not Modified", "ETag: \"abc\"\r\n");
        let payload = load_index(&root, &url, true).expect("304 应复用缓存");
        server.join().ok();

        assert_eq!(payload.source, "network");
        assert!(!payload.stale);
        assert_eq!(payload.index.plugins.len(), 1);
        assert!(payload.fetched_at.is_some(), "304 后应刷新抓取时间");
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn reports_io_error_when_not_modified_without_cache() {
        let root = std::env::temp_dir().join(format!(
            "td-market-304-empty-{}",
            std::process::id() as u64 * 2633
        ));
        let (url, server) = serve_once("304 Not Modified", "");
        let err = load_index(&root, &url, true).expect_err("没有缓存时 304 是异常状态");
        server.join().ok();
        assert_eq!(err.code, "E_IO");
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn builds_detail_urls_only_for_safe_coordinates() {
        assert_eq!(
            detail_urls("@deckpane/themes-atelier", "1.0.0"),
            vec![
                "https://cdn.jsdelivr.net/npm/@deckpane/themes-atelier@1.0.0/DETAIL.md".to_string(),
                "https://registry.npmmirror.com/@deckpane/themes-atelier/1.0.0/files/DETAIL.md"
                    .to_string(),
            ]
        );
        // 路径穿越、绝对路径、多余斜杠都拒绝
        assert!(detail_urls("../evil", "1.0.0").is_empty());
        assert!(detail_urls("@a/b/c", "1.0.0").is_empty());
        assert!(detail_urls("a/../../b", "1.0.0").is_empty());
        assert!(detail_urls("@a/b", "../1").is_empty());
        assert!(!is_safe_package_name(""));
        assert!(is_safe_package_name("plain-name"));
        assert!(is_safe_version("1.0.0-beta.1+build"));
        assert!(!is_safe_version("1.0.0/../evil"));
    }

    #[test]
    fn fetch_detail_falls_back_to_mirror_and_reports_missing() {
        use std::cell::RefCell;

        // 主源 404、镜像命中 → 取镜像内容，且确实按顺序请求了两个地址
        let seen = RefCell::new(Vec::new());
        let text = fetch_detail_with("@deckpane/demo", "1.0.0", |url| {
            seen.borrow_mut().push(url.to_string());
            if url.contains("jsdelivr") {
                DetailFetch::Missing
            } else {
                DetailFetch::Found("# 说明\n正文".to_string())
            }
        })
        .expect("镜像命中应成功");
        assert_eq!(text, "# 说明\n正文");
        assert_eq!(seen.borrow().len(), 2);
        assert!(seen.borrow()[0].contains("cdn.jsdelivr.net"));

        // 两个地址都 404 → E_NOT_FOUND（插件没写说明是正常情况）
        let err = fetch_detail_with("@deckpane/demo", "1.0.0", |_| DetailFetch::Missing)
            .expect_err("全 404 应报 E_NOT_FOUND");
        assert_eq!(err.code, "E_NOT_FOUND");

        // 一个地址异常、另一个 404 → 报真实错误而不是"没写说明"
        let err = fetch_detail_with("@deckpane/demo", "1.0.0", |url| {
            if url.contains("jsdelivr") {
                DetailFetch::Failed("连接被重置".to_string())
            } else {
                DetailFetch::Missing
            }
        })
        .expect_err("网络异常应报 E_NETWORK");
        assert_eq!(err.code, "E_NETWORK");
        assert!(err.detail.unwrap_or_default().contains("连接被重置"));

        // 坐标不合法时不发请求
        let err = fetch_detail("../evil", "1.0.0").expect_err("非法坐标必须拒绝");
        assert_eq!(err.code, "E_MANIFEST");
    }
    #[test]
    fn validate_plugin_id_rejects_traversal_and_separators() {
        assert!(validate_plugin_id("builtin.commands").is_ok());
        assert!(validate_plugin_id("custom.atelier-themes").is_ok());
        for bad in ["", "..", "../evil", "a/b", "a\\b", "C:evil", " pad "] {
            let err = validate_plugin_id(bad).expect_err("非法 id 必须拒绝");
            assert_eq!(err.code, "E_MANIFEST", "{bad} 应被拒绝");
        }
    }

    #[test]
    fn reports_network_error_without_cache() {
        let root = std::env::temp_dir().join(format!(
            "td-market-empty-{}",
            std::process::id() as u64 * 6151
        ));
        let err = load_index(&root, "http://127.0.0.1:1/index.json", false)
            .expect_err("无缓存且网络失败必须报错");
        assert_eq!(err.code, "E_NETWORK");
        assert!(err.retryable);
        fs::remove_dir_all(&root).ok();
    }
}
