//! 存储空间盘点、安全缓存清理、数据库压缩与启动轻量维护

use crate::ai::store::AiStore;
use crate::storage::clipboard_db::ClipboardDb;
use crate::storage::paths::DataPaths;
use crate::storage::wal_path_of;
use crate::win32::clipboard_image::sanitize_clipboard_image_name;
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

/// 外部接入 HTTP 网关发现文件名（清理 cache 目录时必须无条件跳过）
const INGRESS_DISCOVERY_FILE: &str = "ingress.json";

/// 单个存储分类的空间占用统计
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageItemUsage {
    pub id: String,
    pub tier: String,
    pub label: String,
    pub description: String,
    pub bytes: u64,
    pub count: usize,
    pub path: String,
    pub can_open_dir: bool,
}

/// 单个 SQLite 数据库文件的体积与空闲页信息
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageDatabaseInfo {
    pub id: String,
    pub label: String,
    pub bytes: u64,
    pub wal_bytes: u64,
    pub freelist_bytes: u64,
}

/// 存储空间盘点报告
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsageReport {
    pub data_root: String,
    pub items: Vec<StorageItemUsage>,
    pub databases: Vec<StorageDatabaseInfo>,
    pub total_safe_cache_bytes: u64,
    pub total_history_bytes: u64,
    pub total_protected_bytes: u64,
}

/// 清理请求参数
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageCleanRequest {
    pub ids: Vec<String>,
    pub keep_snapshots: Option<usize>,
}

/// 单个清理项的执行结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageCleanItemResult {
    pub id: String,
    pub removed_count: usize,
    pub freed_bytes: u64,
}

/// 批量清理执行汇总
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageCleanResult {
    pub results: Vec<StorageCleanItemResult>,
    pub total_removed_count: usize,
    pub total_freed_bytes: u64,
    pub skipped_protected: Vec<String>,
}

/// 数据库压缩执行结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageVacuumResult {
    pub reclaimed_bytes: u64,
    pub databases: Vec<StorageDatabaseInfo>,
}

/// 扫描全部 A / B / C 档存储项与 SQLite 数据库占用（纯只读，不创建新库文件）
pub fn scan_storage_usage(paths: &DataPaths) -> StorageUsageReport {
    let market_dir = paths.cache_dir.join("plugin-market");
    let staging_dir = paths.cache_dir.join("staging");
    let notes_idx_db = paths.notes_dir.join("idx.db");
    let ai_secrets = paths.root.join("ai_secrets.enc");
    let vault_dir = paths.vault_file.parent().unwrap_or(&paths.root);

    let (icon_b, icon_c) = dir_usage(&paths.icon_cache_dir, false, None, None);
    let (market_b, market_c) = dir_usage(&market_dir, true, None, None);
    let (staging_b, staging_c) = dir_usage(&staging_dir, true, None, None);
    let notes_idx_b = db_total_file_bytes(&notes_idx_db);
    let notes_idx_c = query_count(
        &notes_idx_db,
        "notes_meta",
        "SELECT COUNT(1) FROM notes_meta",
    );
    let (orphan_b, orphan_c, unpin_b, unpin_c) =
        clipboard_stats(&paths.db_file, &paths.clipboard_images_dir);
    let (snap_b, snap_c) = dir_usage(&paths.snapshots_dir, false, None, None);
    let (ai_eb, ai_ec, ai_ab, ai_ac) = ai_session_stats(&paths.db_file);
    let (vault_b, vault_c) = file_usage(&paths.vault_file);
    let (ai_sb, ai_sc) = file_usage(&ai_secrets);
    let (notes_b, notes_c) = dir_usage(&paths.notes_dir, false, None, Some("md"));
    let (cfg_b, cfg_c) = dir_usage(&paths.config_dir, false, Some(&paths.snapshots_dir), None);
    let (mut plug_b, mut plug_c) = dir_usage(&paths.plugins_dir, false, None, None);
    if paths.legacy_plugins_dir != paths.plugins_dir {
        let (lb, lc) = dir_usage(&paths.legacy_plugins_dir, false, None, None);
        plug_b = plug_b.saturating_add(lb);
        plug_c = plug_c.saturating_add(lc);
    }

    let mut items = Vec::with_capacity(14);
    let mut add = |id, tier, label, desc, stat: (u64, usize), path: &Path, open| {
        items.push(StorageItemUsage {
            id: String::from(id),
            tier: String::from(tier),
            label: String::from(label),
            description: String::from(desc),
            bytes: stat.0,
            count: stat.1,
            path: path.to_string_lossy().into_owned(),
            can_open_dir: open,
        });
    };
    let s = "safe-cache";
    let h = "history";
    let p = "protected";
    add(
        "icon-cache",
        s,
        "图标缓存",
        "桌面快捷方式图标 PNG。",
        (icon_b, icon_c),
        &paths.icon_cache_dir,
        true,
    );
    add(
        "plugin-market",
        s,
        "插件市场缓存",
        "索引缓存（保留 ingress.json）。",
        (market_b, market_c),
        &market_dir,
        true,
    );
    add(
        "plugin-staging",
        s,
        "插件安装暂存",
        "下载与解压临时残留。",
        (staging_b, staging_c),
        &staging_dir,
        true,
    );
    add(
        "notes-index",
        s,
        "随笔检索索引",
        "FTS5 索引，清理时自动重建。",
        (notes_idx_b, notes_idx_c),
        &notes_idx_db,
        false,
    );
    add(
        "clipboard-orphan-images",
        h,
        "孤立剪贴板图片",
        "未被历史引用的 PNG。",
        (orphan_b, orphan_c),
        &paths.clipboard_images_dir,
        true,
    );
    add(
        "clipboard-unpinned",
        h,
        "未置顶剪贴板历史",
        "清除未星标记录与独占图片。",
        (unpin_b, unpin_c),
        &paths.clipboard_images_dir,
        true,
    );
    add(
        "config-snapshots",
        h,
        "配置历史快照",
        "按类别保留最近 N 份快照。",
        (snap_b, snap_c),
        &paths.snapshots_dir,
        true,
    );
    add(
        "ai-ephemeral",
        h,
        "AI 临时会话",
        "清除临时对话，保留正式会话。",
        (ai_eb, ai_ec),
        &paths.db_file,
        false,
    );
    add(
        "ai-all",
        h,
        "全部 AI 会话",
        "清空对话，保留服务商与密钥。",
        (ai_ab, ai_ac),
        &paths.db_file,
        false,
    );
    add(
        "vault",
        p,
        "保险箱加密库",
        "受保护核心凭据文件。",
        (vault_b, vault_c),
        vault_dir,
        true,
    );
    add(
        "ai-secrets",
        p,
        "AI 密钥文件",
        "受保护 AI 密钥文件。",
        (ai_sb, ai_sc),
        &paths.root,
        true,
    );
    add(
        "notes",
        p,
        "随笔原文",
        "独立 Markdown 随笔目录。",
        (notes_b, notes_c),
        &paths.notes_dir,
        true,
    );
    add(
        "config",
        p,
        "应用配置",
        "设置与布局（不含快照）。",
        (cfg_b, cfg_c),
        &paths.config_dir,
        true,
    );
    add(
        "plugins",
        p,
        "已安装插件",
        "插件目录，受保护不可清理。",
        (plug_b, plug_c),
        &paths.plugins_dir,
        true,
    );
    let sum = |t: &str| items.iter().filter(|i| i.tier == t).map(|i| i.bytes).sum();
    StorageUsageReport {
        data_root: paths.root.to_string_lossy().into_owned(),
        total_safe_cache_bytes: sum("safe-cache"),
        total_history_bytes: sum("history"),
        total_protected_bytes: sum("protected"),
        items,
        databases: vec![
            inspect_db_info("main-db", "主数据库 (deck-pane.db)", &paths.db_file),
            inspect_db_info("notes-idx", "随笔索引库 (notes/idx.db)", &notes_idx_db),
        ],
    }
}

/// 按 ID 执行清理；C 档受保护项及未知 ID 一律记录至 `skipped_protected` 且绝不删除
pub fn clean_storage_items(
    paths: &DataPaths,
    clipboard: Option<&ClipboardDb>,
    req: &StorageCleanRequest,
) -> Result<StorageCleanResult, String> {
    let keep_snapshots = req.keep_snapshots.unwrap_or(5).max(1);
    let mut results = Vec::new();
    let mut skipped_protected = Vec::new();
    let (mut total_removed_count, mut total_freed_bytes) = (0usize, 0u64);
    for raw_id in &req.ids {
        let id = raw_id.trim();
        let outcome = match id {
            "icon-cache" => clear_dir_contents(&paths.icon_cache_dir, false),
            "plugin-market" => {
                clear_cache_subdir(&paths.cache_dir, &paths.cache_dir.join("plugin-market"))
            }
            "plugin-staging" => {
                clear_cache_subdir(&paths.cache_dir, &paths.cache_dir.join("staging"))
            }
            "notes-index" => rebuild_notes_index(&paths.notes_dir, &paths.notes_dir.join("idx.db")),
            "clipboard-orphan-images" => Ok(clean_clipboard_orphan_images(paths, clipboard)),
            "clipboard-unpinned" => clean_clipboard_unpinned(paths, clipboard),
            "config-snapshots" => clean_config_snapshots(&paths.snapshots_dir, keep_snapshots),
            "ai-ephemeral" => clean_ai_sessions(&paths.db_file, false),
            "ai-all" => clean_ai_sessions(&paths.db_file, true),
            _ => {
                skipped_protected.push(id.to_string());
                continue;
            }
        }?;
        total_removed_count = total_removed_count.saturating_add(outcome.0);
        total_freed_bytes = total_freed_bytes.saturating_add(outcome.1);
        results.push(StorageCleanItemResult {
            id: id.into(),
            removed_count: outcome.0,
            freed_bytes: outcome.1,
        });
    }
    Ok(StorageCleanResult {
        results,
        total_removed_count,
        total_freed_bytes,
        skipped_protected,
    })
}

/// 对主库与随笔索引库执行 WAL 截断与 VACUUM 压缩
pub fn vacuum_databases(paths: &DataPaths) -> Result<StorageVacuumResult, String> {
    let notes_idx_db = paths.notes_dir.join("idx.db");
    let mut reclaimed_bytes = 0u64;
    for db_path in [&paths.db_file, &notes_idx_db] {
        if !db_path.exists() {
            continue;
        }
        let before = db_total_file_bytes(db_path);
        let conn = Connection::open(db_path).map_err(|e| format!("打开数据库失败: {e}"))?;
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(|e| format!("设置超时失败: {e}"))?;
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;")
            .map_err(|e| format!("压缩数据库失败: {e}"))?;
        drop(conn);
        reclaimed_bytes =
            reclaimed_bytes.saturating_add(before.saturating_sub(db_total_file_bytes(db_path)));
    }
    Ok(StorageVacuumResult {
        reclaimed_bytes,
        databases: vec![
            inspect_db_info("main-db", "主数据库 (deck-pane.db)", &paths.db_file),
            inspect_db_info("notes-idx", "随笔索引库 (notes/idx.db)", &notes_idx_db),
        ],
    })
}

/// 启动静默轻量维护：清理 staging 残留、回收超出 20 条临时 AI 会话、清理孤立剪贴板图片
pub fn run_startup_maintenance(paths: &DataPaths) {
    let _ = clear_cache_subdir(&paths.cache_dir, &paths.cache_dir.join("staging"));
    if paths.db_file.exists() {
        let _ = AiStore::new(paths.db_file.clone()).clear_ephemeral_sessions(20);
    }
    let _ = clean_clipboard_orphan_images(paths, None);
}

/// 白名单映射允许打开的目录路径（严禁接收任意前端路径）
pub fn resolve_openable_dir(paths: &DataPaths, id: &str) -> Option<PathBuf> {
    Some(match id.trim() {
        "data-root" | "ai-secrets" => paths.root.clone(),
        "icon-cache" => paths.icon_cache_dir.clone(),
        "plugin-market" => paths.cache_dir.join("plugin-market"),
        "plugin-staging" => paths.cache_dir.join("staging"),
        "clipboard-orphan-images" | "clipboard-unpinned" => paths.clipboard_images_dir.clone(),
        "config-snapshots" => paths.snapshots_dir.clone(),
        "vault" => paths.vault_file.parent()?.to_path_buf(),
        "notes" => paths.notes_dir.clone(),
        "config" => paths.config_dir.clone(),
        "plugins" if paths.plugins_dir.exists() || !paths.legacy_plugins_dir.exists() => {
            paths.plugins_dir.clone()
        }
        "plugins" => paths.legacy_plugins_dir.clone(),
        _ => return None,
    })
}

fn has_ext(path: &Path, ext: &str) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case(ext))
}

fn is_ingress(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case(INGRESS_DISCOVERY_FILE))
}

fn file_usage(path: &Path) -> (u64, usize) {
    fs::metadata(path)
        .ok()
        .filter(|m| m.is_file())
        .map_or((0, 0), |m| (m.len(), 1))
}

fn dir_usage(
    dir: &Path,
    skip_ingress: bool,
    exclude_dir: Option<&Path>,
    only_ext: Option<&str>,
) -> (u64, usize) {
    let Ok(entries) = fs::read_dir(dir) else {
        return (0, 0);
    };
    let (mut bytes, mut count) = (0u64, 0usize);
    for entry in entries.flatten() {
        let path = entry.path();
        if exclude_dir.is_some_and(|ex| path == ex) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            let (sb, sc) = dir_usage(&path, skip_ingress, exclude_dir, only_ext);
            bytes = bytes.saturating_add(sb);
            count = count.saturating_add(sc);
        } else if meta.is_file()
            && !(skip_ingress && is_ingress(&path))
            && only_ext.is_none_or(|ext| has_ext(&path, ext))
        {
            bytes = bytes.saturating_add(meta.len());
            count = count.saturating_add(1);
        }
    }
    (bytes, count)
}

fn clear_cache_subdir(cache_root: &Path, target: &Path) -> Result<(usize, u64), String> {
    if !target.starts_with(cache_root) {
        return Err("拒绝清理缓存目录之外的路径".into());
    }
    clear_dir_contents(target, true)
}

/// 清空目录内容（保留目录本身），强制跳过 `ingress.json` 与符号链接
fn clear_dir_contents(dir: &Path, skip_ingress: bool) -> Result<(usize, u64), String> {
    if !dir.exists() {
        return Ok((0, 0));
    }
    let root = fs::canonicalize(dir).map_err(|e| format!("解析目录路径失败: {e}"))?;
    clear_dir_recursive(&root, &root, skip_ingress)
}

fn clear_dir_recursive(
    root: &Path,
    cur: &Path,
    skip_ingress: bool,
) -> Result<(usize, u64), String> {
    let (mut removed, mut freed) = (0usize, 0u64);
    for entry in fs::read_dir(cur)
        .map_err(|e| format!("读取目录失败: {e}"))?
        .flatten()
    {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let Ok(canon) = fs::canonicalize(&path) else {
            continue;
        };
        if !canon.starts_with(root) {
            continue;
        }
        if meta.is_dir() {
            let (sr, sf) = clear_dir_recursive(root, &canon, skip_ingress)?;
            removed = removed.saturating_add(sr);
            freed = freed.saturating_add(sf);
            let _ = fs::remove_dir(&canon);
        } else if meta.is_file() && !(skip_ingress && is_ingress(&canon)) {
            fs::remove_file(&canon).map_err(|e| format!("删除缓存文件失败: {e}"))?;
            removed = removed.saturating_add(1);
            freed = freed.saturating_add(meta.len());
        }
    }
    Ok((removed, freed))
}

fn db_total_file_bytes(db_path: &Path) -> u64 {
    let mut shm = db_path.as_os_str().to_os_string();
    shm.push("-shm");
    let len = |p: &Path| fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    len(db_path)
        .saturating_add(len(&wal_path_of(db_path)))
        .saturating_add(len(Path::new(&shm)))
}

fn open_readonly(db_path: &Path) -> Option<Connection> {
    if !db_path.exists() {
        return None;
    }
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    let _ = conn.busy_timeout(Duration::from_secs(2));
    Some(conn)
}

fn table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1",
        params![table],
        |_| Ok(()),
    )
    .is_ok()
}

fn query_count(db_path: &Path, table: &str, sql: &str) -> usize {
    open_readonly(db_path)
        .filter(|c| table_exists(c, table))
        .and_then(|c| c.query_row(sql, [], |r| r.get(0)).ok())
        .unwrap_or(0)
}

fn inspect_db_info(id: &str, label: &str, db_path: &Path) -> StorageDatabaseInfo {
    let bytes = fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);
    let wal_bytes = fs::metadata(wal_path_of(db_path))
        .map(|m| m.len())
        .unwrap_or(0);
    let freelist_bytes = open_readonly(db_path)
        .map(|c| {
            let ps: u64 = c
                .query_row("PRAGMA page_size;", [], |r| r.get(0))
                .unwrap_or(0);
            let fl: u64 = c
                .query_row("PRAGMA freelist_count;", [], |r| r.get(0))
                .unwrap_or(0);
            ps.saturating_mul(fl)
        })
        .unwrap_or(0);
    StorageDatabaseInfo {
        id: id.into(),
        label: label.into(),
        bytes,
        wal_bytes,
        freelist_bytes,
    }
}

/// 从 `notes/*.md` 安全重建 `notes/idx.db`（绝不修改或删除任何 `.md` 原文）
fn rebuild_notes_index(notes_dir: &Path, idx_db: &Path) -> Result<(usize, u64), String> {
    if !idx_db.exists() {
        return Ok((0, 0));
    }
    let before = db_total_file_bytes(idx_db);
    let conn = Connection::open(idx_db).map_err(|e| format!("打开随笔索引库失败: {e}"))?;
    conn.busy_timeout(Duration::from_secs(5))
        .map_err(|e| format!("设置超时失败: {e}"))?;
    conn.execute_batch(
        "CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(id UNINDEXED, title, tags, body);
         CREATE TABLE IF NOT EXISTS notes_meta (id TEXT PRIMARY KEY, title TEXT, tags TEXT, preview TEXT, file_name TEXT);",
    )
    .map_err(|e| format!("初始化随笔索引表失败: {e}"))?;
    let old_count: usize = conn
        .query_row("SELECT COUNT(1) FROM notes_meta", [], |r| r.get(0))
        .unwrap_or(0);
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM notes_meta", [])
        .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM notes_fts", [])
        .map_err(|e| e.to_string())?;
    for entry in fs::read_dir(notes_dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if !path.is_file() || !has_ext(&path, "md") {
            continue;
        }
        let (Some(id), Some(file_name), Ok(raw)) = (
            path.file_stem().and_then(|s| s.to_str()),
            path.file_name().and_then(|s| s.to_str()),
            fs::read_to_string(&path),
        ) else {
            continue;
        };
        let (title, tags, body) = parse_md_frontmatter(id, &raw);
        let preview: String = body.chars().take(120).collect();
        tx.execute(
            "INSERT OR REPLACE INTO notes_meta (id, title, tags, preview, file_name) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, title, tags, preview, file_name],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO notes_fts (id, title, tags, body) VALUES (?1, ?2, ?3, ?4)",
            params![id, title, tags, body],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;")
        .map_err(|e| format!("压缩随笔索引库失败: {e}"))?;
    drop(conn);
    Ok((
        old_count,
        before.saturating_sub(db_total_file_bytes(idx_db)),
    ))
}

fn parse_md_frontmatter(id: &str, raw: &str) -> (String, String, String) {
    let (mut title, mut tags, mut body) = (id.to_string(), String::new(), raw.to_string());
    let start = raw
        .starts_with("---\r\n")
        .then_some(5)
        .or_else(|| raw.starts_with("---\n").then_some(4));
    if let Some(off) = start {
        let rest = &raw[off..];
        let mut cursor = 0usize;
        for seg in rest.split_inclusive('\n') {
            let line = seg.trim_end_matches(['\r', '\n']);
            cursor += seg.len();
            if line == "---" {
                let after = &rest[cursor..];
                body = after
                    .strip_prefix("\r\n")
                    .or_else(|| after.strip_prefix('\n'))
                    .unwrap_or(after)
                    .to_string();
                break;
            }
            if let Some(v) = line.strip_prefix("title:") {
                title = v.trim().to_string();
            } else if let Some(v) = line.strip_prefix("tags:") {
                tags = v
                    .trim()
                    .trim_matches(|c| c == '[' || c == ']')
                    .trim()
                    .to_string();
            }
        }
    }
    (title, tags, body)
}

fn norm_img(raw: &str) -> Option<String> {
    Path::new(raw.trim())
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_ascii_lowercase())
}

fn referenced_images(db_path: &Path, clipboard: Option<&ClipboardDb>) -> HashSet<String> {
    let mut refs = HashSet::new();
    if let Some(db) = clipboard {
        for e in db.query("all", "").unwrap_or_default() {
            if let Some(n) = e.image_path.as_deref().and_then(norm_img) {
                refs.insert(n);
            }
        }
        return refs;
    }
    if let Some(conn) = open_readonly(db_path).filter(|c| table_exists(c, "clipboard_history")) {
        if let Ok(mut stmt) =
            conn.prepare("SELECT image_path FROM clipboard_history WHERE image_path IS NOT NULL")
        {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for raw in rows.flatten() {
                    if let Some(n) = norm_img(&raw) {
                        refs.insert(n);
                    }
                }
            }
        }
    }
    refs
}

fn clipboard_stats(db_path: &Path, images_dir: &Path) -> (u64, usize, u64, usize) {
    let (mut pinned_imgs, mut unpinned_imgs) = (HashSet::new(), HashSet::new());
    let (mut unpin_b, mut unpin_c) = (0u64, 0usize);
    if let Some(conn) = open_readonly(db_path).filter(|c| table_exists(c, "clipboard_history")) {
        if let Ok(mut stmt) = conn.prepare(
            "SELECT pinned, LENGTH(CAST(content AS BLOB)), image_path FROM clipboard_history",
        ) {
            if let Ok(rows) = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, i32>(0)? != 0,
                    r.get::<_, i64>(1)?.max(0) as u64,
                    r.get::<_, Option<String>>(2)?,
                ))
            }) {
                for (pinned, len, img) in rows.flatten() {
                    let norm = img.as_deref().and_then(norm_img);
                    if pinned {
                        if let Some(n) = norm {
                            pinned_imgs.insert(n);
                        }
                    } else {
                        unpin_c = unpin_c.saturating_add(1);
                        unpin_b = unpin_b.saturating_add(len);
                        if let Some(n) = norm {
                            unpinned_imgs.insert(n);
                        }
                    }
                }
            }
        }
    }
    for name in unpinned_imgs.difference(&pinned_imgs) {
        unpin_b = unpin_b.saturating_add(
            fs::metadata(images_dir.join(name))
                .map(|m| m.len())
                .unwrap_or(0),
        );
    }
    let refs: HashSet<String> = pinned_imgs.union(&unpinned_imgs).cloned().collect();
    let orphans = orphan_png_files(images_dir, &refs);
    let orphan_b = orphans
        .iter()
        .fold(0u64, |acc, (_, sz)| acc.saturating_add(*sz));
    (orphan_b, orphans.len(), unpin_b, unpin_c)
}

fn orphan_png_files(images_dir: &Path, refs: &HashSet<String>) -> Vec<(PathBuf, u64)> {
    let mut out = Vec::new();
    for entry in fs::read_dir(images_dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_file() && has_ext(&path, "png") {
            if let Some(n) = path.file_name().and_then(|s| s.to_str()) {
                if !refs.contains(&n.to_ascii_lowercase()) {
                    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                    out.push((path, size));
                }
            }
        }
    }
    out
}

fn clean_clipboard_orphan_images(
    paths: &DataPaths,
    clipboard: Option<&ClipboardDb>,
) -> (usize, u64) {
    let refs = referenced_images(&paths.db_file, clipboard);
    let (mut removed, mut freed) = (0usize, 0u64);
    for (path, size) in orphan_png_files(&paths.clipboard_images_dir, &refs) {
        if fs::remove_file(&path).is_ok() {
            removed = removed.saturating_add(1);
            freed = freed.saturating_add(size);
        }
    }
    (removed, freed)
}

fn clean_clipboard_unpinned(
    paths: &DataPaths,
    clipboard: Option<&ClipboardDb>,
) -> Result<(usize, u64), String> {
    let (deleted, orphans) = if let Some(db) = clipboard {
        db.clear_unpinned()?
    } else if paths.db_file.exists() {
        ClipboardDb::open(&paths.db_file)?.clear_unpinned()?
    } else {
        return Ok((0, 0));
    };
    let mut freed = 0u64;
    for raw in orphans {
        if let Some(name) = sanitize_clipboard_image_name(&raw) {
            let target = paths.clipboard_images_dir.join(name);
            let size = fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
            if fs::remove_file(&target).is_ok() {
                freed = freed.saturating_add(size);
            }
        }
    }
    Ok((deleted, freed))
}

fn clean_config_snapshots(snapshots_dir: &Path, keep: usize) -> Result<(usize, u64), String> {
    if !snapshots_dir.exists() {
        return Ok((0, 0));
    }
    let keep = keep.max(1);
    let mut groups: BTreeMap<String, Vec<(u128, String, PathBuf, u64)>> = BTreeMap::new();
    for entry in fs::read_dir(snapshots_dir)
        .map_err(|e| format!("读取快照目录失败: {e}"))?
        .flatten()
    {
        let path = entry.path();
        let (Some(name), Ok(meta)) = (
            path.file_name().and_then(|n| n.to_str()),
            fs::metadata(&path),
        ) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let stem = name
            .strip_suffix(".bak.json")
            .and_then(|core| core.rsplit_once('.'))
            .map(|(s, _)| s)
            .filter(|s| !s.is_empty())
            .unwrap_or("__default__")
            .to_string();
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        groups
            .entry(stem)
            .or_default()
            .push((mtime, name.into(), path, meta.len()));
    }
    let (mut removed, mut freed) = (0usize, 0u64);
    for items in groups.values_mut() {
        items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        for (_, _, path, size) in items.iter().skip(keep) {
            if fs::remove_file(path).is_ok() {
                removed = removed.saturating_add(1);
                freed = freed.saturating_add(*size);
            }
        }
    }
    Ok((removed, freed))
}

fn ai_session_stats(db_path: &Path) -> (u64, usize, u64, usize) {
    let Some(conn) = open_readonly(db_path).filter(|c| table_exists(c, "ai_sessions")) else {
        return (0, 0, 0, 0);
    };
    let has_msgs = table_exists(&conn, "ai_messages");
    let query = |cond: &str| -> (u64, usize) {
        let count: usize = conn
            .query_row(
                &format!("SELECT COUNT(1) FROM ai_sessions {cond}"),
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let mut bytes: u64 = conn
            .query_row(
                &format!("SELECT COALESCE(SUM(LENGTH(CAST(title AS BLOB)) + COALESCE(LENGTH(CAST(summary AS BLOB)), 0)), 0) FROM ai_sessions {cond}"),
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if has_msgs {
            bytes = bytes.saturating_add(
                conn.query_row(
                    &format!("SELECT COALESCE(SUM(LENGTH(CAST(m.content AS BLOB)) + COALESCE(LENGTH(CAST(m.tool_calls_json AS BLOB)), 0)), 0) FROM ai_messages m JOIN ai_sessions s ON m.session_id = s.id {cond}"),
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0),
            );
        }
        (bytes, count)
    };
    let (eb, ec) = query("WHERE ephemeral = 1");
    let (ab, ac) = query("");
    (eb, ec, ab, ac)
}

fn clean_ai_sessions(db_path: &Path, all: bool) -> Result<(usize, u64), String> {
    if !db_path.exists() {
        return Ok((0, 0));
    }
    let (eb, _, ab, _) = ai_session_stats(db_path);
    let store = AiStore::new(db_path.to_path_buf());
    let deleted = if all {
        store.clear_all_sessions()?
    } else {
        store.clear_ephemeral_sessions(0)?
    };
    Ok((
        deleted,
        if deleted == 0 {
            0
        } else if all {
            ab
        } else {
            eb
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::SystemTime;

    static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    fn make_paths(tag: &str) -> (PathBuf, DataPaths) {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "deckpane_maint_{tag}_{nanos}_{}",
            TEST_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let paths = DataPaths::resolve(Some(&root.join("data")), &root.join("exe"));
        paths.ensure_dirs().unwrap();
        (root, paths)
    }

    #[test]
    fn clean_safe_caches_preserves_ingress_json_and_rebuilds_notes_index() {
        let (root, paths) = make_paths("ingress");
        fs::write(paths.icon_cache_dir.join("a.png"), b"icon").unwrap();
        let (market, staging) = (
            paths.cache_dir.join("plugin-market"),
            paths.cache_dir.join("staging"),
        );
        fs::create_dir_all(&market).unwrap();
        fs::create_dir_all(&staging).unwrap();
        fs::write(paths.cache_dir.join("ingress.json"), b"{\"port\":1234}").unwrap();
        fs::write(market.join("index.json"), b"{}").unwrap();
        fs::write(market.join("ingress.json"), b"keep").unwrap();
        fs::write(staging.join("tmp.tar"), b"tmp").unwrap();
        let notes = crate::storage::notes::NotesStore::open(
            &paths.notes_dir,
            &paths.notes_dir.join("idx.db"),
        )
        .unwrap();
        notes
            .save_note("n1", "标题", &["标签".into()], "正文内容")
            .unwrap();
        drop(notes);

        let res = clean_storage_items(
            &paths,
            None,
            &StorageCleanRequest {
                ids: [
                    "icon-cache",
                    "plugin-market",
                    "plugin-staging",
                    "notes-index",
                ]
                .into_iter()
                .map(String::from)
                .collect(),
                keep_snapshots: None,
            },
        )
        .unwrap();
        assert!(res.skipped_protected.is_empty());
        assert!(
            paths.cache_dir.join("ingress.json").exists() && market.join("ingress.json").exists()
        );
        assert!(!market.join("index.json").exists() && !staging.join("tmp.tar").exists());
        assert!(paths.notes_dir.join("n1.md").exists());
        let reopened = crate::storage::notes::NotesStore::open(
            &paths.notes_dir,
            &paths.notes_dir.join("idx.db"),
        )
        .unwrap();
        assert_eq!(reopened.search("正文内容").unwrap().len(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn protected_items_are_skipped_and_never_deleted() {
        let (root, paths) = make_paths("protected");
        let ai_sec = paths.root.join("ai_secrets.enc");
        let (note_f, cfg_f, plug_f) = (
            paths.notes_dir.join("keep.md"),
            paths.config_dir.join("settings.json"),
            paths.plugins_dir.join("manifest.json"),
        );
        fs::create_dir_all(&paths.plugins_dir).unwrap();
        for f in [&paths.vault_file, &ai_sec, &note_f, &cfg_f, &plug_f] {
            fs::write(f, b"keep").unwrap();
        }
        let ids = ["vault", "ai-secrets", "notes", "config", "plugins"]
            .into_iter()
            .map(String::from)
            .collect();
        let res = clean_storage_items(
            &paths,
            None,
            &StorageCleanRequest {
                ids,
                keep_snapshots: None,
            },
        )
        .unwrap();
        assert_eq!(res.skipped_protected.len(), 5);
        assert!([&paths.vault_file, &ai_sec, &note_f, &cfg_f, &plug_f]
            .iter()
            .all(|f| f.exists()));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cleans_clipboard_orphans_and_unpinned_while_preserving_pinned() {
        let (root, paths) = make_paths("clip");
        let db = ClipboardDb::open(&paths.db_file).unwrap();
        let (pin, unpin, orphan) = (
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png",
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png",
            "cccccccccccccccccccccccccccccccc.png",
        );
        for f in [pin, unpin, orphan] {
            fs::write(paths.clipboard_images_dir.join(f), b"png").unwrap();
        }
        db.insert_entry("p1", "image", "pin", Some(pin), true)
            .unwrap();
        db.insert_entry("u1", "image", "unpin", Some(unpin), false)
            .unwrap();

        let r1 = clean_storage_items(
            &paths,
            Some(&db),
            &StorageCleanRequest {
                ids: vec!["clipboard-orphan-images".into()],
                keep_snapshots: None,
            },
        )
        .unwrap();
        assert_eq!(r1.total_removed_count, 1);
        assert!(!paths.clipboard_images_dir.join(orphan).exists());
        assert!(
            paths.clipboard_images_dir.join(pin).exists()
                && paths.clipboard_images_dir.join(unpin).exists()
        );

        let r2 = clean_storage_items(
            &paths,
            Some(&db),
            &StorageCleanRequest {
                ids: vec!["clipboard-unpinned".into()],
                keep_snapshots: None,
            },
        )
        .unwrap();
        assert_eq!(r2.total_removed_count, 1);
        assert!(
            paths.clipboard_images_dir.join(pin).exists()
                && !paths.clipboard_images_dir.join(unpin).exists()
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cleans_config_snapshots_keeping_latest_n() {
        let (root, paths) = make_paths("snaps");
        for i in 1..=6 {
            fs::write(
                paths.snapshots_dir.join(format!("cards.{i:04}.bak.json")),
                format!("{{\"v\":{i}}}"),
            )
            .unwrap();
        }
        let res = clean_storage_items(
            &paths,
            None,
            &StorageCleanRequest {
                ids: vec!["config-snapshots".into()],
                keep_snapshots: Some(2),
            },
        )
        .unwrap();
        assert_eq!(res.total_removed_count, 4);
        assert_eq!(fs::read_dir(&paths.snapshots_dir).unwrap().count(), 2);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn vacuum_and_startup_maintenance_work_as_expected() {
        let (root, paths) = make_paths("vacuum");
        let staging = paths.cache_dir.join("staging");
        fs::create_dir_all(&staging).unwrap();
        fs::write(staging.join("leftover.bin"), b"123").unwrap();
        let store = AiStore::new(paths.db_file.clone());
        for i in 0..25 {
            store
                .create_session(&format!("e{i}"), "tmp", true, 100 + i)
                .unwrap();
        }
        run_startup_maintenance(&paths);
        assert!(!staging.join("leftover.bin").exists());
        assert_eq!(store.list_sessions(true).unwrap().len(), 20);
        assert_eq!(scan_storage_usage(&paths).databases.len(), 2);
        assert_eq!(vacuum_databases(&paths).unwrap().databases.len(), 2);
        let _ = fs::remove_dir_all(&root);
    }
}
