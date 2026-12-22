//! 存储与缓存管理 Tauri IPC 命令

use super::AppState;
use crate::storage::maintenance;
use crate::storage::maintenance::StorageCleanRequest;
use crate::storage::maintenance::StorageCleanResult;
use crate::storage::maintenance::StorageUsageReport;
use crate::storage::maintenance::StorageVacuumResult;
use std::fs;
use std::process::Command;
use tauri::State;

/// 盘点本地存储各档占用与 SQLite 数据库信息
#[tauri::command]
pub fn storage_scan_usage(state: State<'_, AppState>) -> Result<StorageUsageReport, String> {
    Ok(maintenance::scan_storage_usage(&state.paths))
}

/// 按 ID 清理缓存或历史数据（持有剪贴板存储锁防止与后台监听竞争）
#[tauri::command]
pub fn storage_clean_items(
    req: StorageCleanRequest,
    state: State<'_, AppState>,
) -> Result<StorageCleanResult, String> {
    let guard = state
        .clipboard
        .lock()
        .map_err(|_| "剪贴板存储锁已损坏".to_string())?;
    maintenance::clean_storage_items(&state.paths, Some(&guard), &req)
}

/// 对主库与随笔索引库执行 WAL 截断与 VACUUM 压缩
#[tauri::command]
pub fn storage_vacuum_dbs(state: State<'_, AppState>) -> Result<StorageVacuumResult, String> {
    maintenance::vacuum_databases(&state.paths)
}

/// 按白名单分类 ID 在系统文件管理器中打开对应目录（严禁传入任意路径）
#[tauri::command]
pub fn storage_open_dir(id: String, state: State<'_, AppState>) -> Result<(), String> {
    let target = maintenance::resolve_openable_dir(&state.paths, &id)
        .ok_or_else(|| "不允许打开该目录标识".to_string())?;
    fs::create_dir_all(&target).map_err(|e| format!("创建目标目录失败: {e}"))?;

    #[cfg(target_os = "windows")]
    let status = Command::new("explorer").arg(&target).spawn();
    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(&target).spawn();
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let status = Command::new("xdg-open").arg(&target).spawn();

    status.map_err(|e| format!("打开目录失败: {e}"))?;
    Ok(())
}
