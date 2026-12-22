//! 第一批全部内置卡片的 `backend` 总线处理器
//!
//! 覆盖：
//! - 核心卡：`container` / `folder_mirror` / `notes`（`vault` 在路由前置即被安全策略拦截）
//! - `bundled-plugins`：`todo-list` / `reminder-board` / `mail` / `desktop-organizer`

use crate::bus::contract::{BusErrorCode, BusPublishInput, BusSource};
use crate::bus::router::publish_bus_event;
use crate::commands::{
    load_cards_from_paths, save_cards_to_paths, send_mail, sync_mail_accounts, AppState,
    SendMailRequest,
};
use crate::reminders::{ReminderAct, ReminderPut, ReminderQuery};
use crate::storage::mail_db::MailDraft;
use crate::win32::shell_ops;
use chrono::Local;
use rand::RngCore;
use serde_json::{json, Value};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager};

fn next_hex_id() -> String {
    let mut bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut bytes);
    let mut out = String::with_capacity(24);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

pub type HandlerResult = Result<Value, (BusErrorCode, String, Option<Value>)>;

fn handler_err(msg: impl Into<String>) -> (BusErrorCode, String, Option<Value>) {
    (BusErrorCode::HandlerError, msg.into(), None)
}

fn invalid_err(msg: impl Into<String>) -> (BusErrorCode, String, Option<Value>) {
    (BusErrorCode::InvalidParams, msg.into(), None)
}

fn not_found_err(msg: impl Into<String>) -> (BusErrorCode, String, Option<Value>) {
    (BusErrorCode::NotFound, msg.into(), None)
}

/// 分发 backend API 调用
pub async fn execute_backend_api(
    app: &AppHandle,
    state: &AppState,
    type_id: &str,
    action: &str,
    target_card_id: Option<&str>,
    params: &Value,
    source: &BusSource,
) -> HandlerResult {
    match type_id {
        "container" => handle_container(app, state, action, target_card_id, params, source),
        "folder_mirror" => handle_folder_mirror(app, state, action, target_card_id, params, source),
        "notes" => handle_notes(app, state, action, params, source),
        "todo-list" => handle_todo_list(app, state, action, target_card_id, params, source),
        "reminder-board" => handle_reminder_board(app, state, action, params, source),
        "mail" => handle_mail(app, state, action, params, source).await,
        "desktop-organizer" => handle_desktop_organizer(app, state, action, params, source).await,
        "clipboard-history" => handle_clipboard_history(app, state, action, params, source),
        "quick-commands" => {
            handle_quick_commands(app, state, action, target_card_id, params, source).await
        }
        "system-monitor" => handle_system_monitor(state, action).await,
        _ => Err(not_found_err(format!("未实现的后端卡片处理器: {type_id}"))),
    }
}

// =========================================================================
// 通用 cards.json 定位与单卡增量写回工具
// =========================================================================

fn card_matches_type(card: &Value, type_id: &str) -> bool {
    let kind = card.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let plugin_type = card
        .get("pluginTypeId")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if type_id == "container" || type_id == "folder_mirror" || type_id == "notes" {
        kind == type_id
    } else {
        plugin_type == type_id
    }
}

fn resolve_card_index(
    cards: &[Value],
    type_id: &str,
    card_id: Option<&str>,
) -> Result<usize, (BusErrorCode, String, Option<Value>)> {
    let matches: Vec<(usize, &Value)> = cards
        .iter()
        .enumerate()
        .filter(|(_, c)| card_matches_type(c, type_id))
        .collect();
    if matches.is_empty() {
        return Err((
            BusErrorCode::NotFound,
            format!("当前工作区中未找到 {type_id} 卡片"),
            None,
        ));
    }
    if let Some(target_id) = card_id.filter(|s| !s.trim().is_empty()) {
        return matches
            .into_iter()
            .find(|(_, c)| c.get("id").and_then(|v| v.as_str()) == Some(target_id))
            .map(|(idx, _)| idx)
            .ok_or_else(|| {
                (
                    BusErrorCode::NotFound,
                    format!("未找到 id={target_id} 的 {type_id} 卡片"),
                    None,
                )
            });
    }
    if matches.len() == 1 {
        return Ok(matches[0].0);
    }
    let candidates: Vec<Value> = matches
        .iter()
        .map(|(_, c)| {
            json!({
                "cardId": c.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                "title": c.get("title").and_then(|v| v.as_str()).unwrap_or(""),
            })
        })
        .collect();
    Err((
        BusErrorCode::AmbiguousTarget,
        format!("存在多个 {type_id} 卡片实例，请通过 target.cardId 指定目标"),
        Some(Value::Array(candidates)),
    ))
}

fn persist_and_emit_patched_card(
    app: &AppHandle,
    state: &AppState,
    cards: &Value,
    updated_card: &Value,
) -> Result<u64, (BusErrorCode, String, Option<Value>)> {
    save_cards_to_paths(&state.paths, cards).map_err(handler_err)?;
    let rev = state.cards_rev.fetch_add(1, Ordering::Relaxed) + 1;
    let _ = app.emit(
        "state:card-patched",
        json!({
            "card": updated_card,
            "rev": rev,
        }),
    );
    Ok(rev)
}

fn emit_internal_event(app: &AppHandle, topic: &str, source_id: &str, payload: Value) {
    let _ = publish_bus_event(
        app,
        BusPublishInput {
            topic: topic.to_string(),
            idempotency_key: None,
            source: Some(BusSource {
                kind: "card".to_string(),
                id: source_id.to_string(),
                name: None,
            }),
            payload,
            open_target: None,
        },
        None,
    );
}

fn string_vec_from_value(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(str::trim).filter(|s| !s.is_empty()))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

// =========================================================================
// 1. 核心卡片：container（通用容器，多实例）
// =========================================================================

fn handle_container(
    app: &AppHandle,
    state: &AppState,
    action: &str,
    target_card_id: Option<&str>,
    params: &Value,
    _source: &BusSource,
) -> HandlerResult {
    match action {
        "container.get_items" => {
            let cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
            let cards = cards_val
                .as_array()
                .ok_or_else(|| handler_err("cards.json 格式错误"))?;
            let idx = resolve_card_index(cards, "container", target_card_id)?;
            let card = &cards[idx];
            Ok(json!({
                "cardId": card.get("id").cloned().unwrap_or(Value::Null),
                "title": card.get("title").cloned().unwrap_or(Value::Null),
                "items": card.get("items").cloned().unwrap_or_else(|| json!([])),
            }))
        }
        "container.add_item" => {
            let item_type = params
                .get("type")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 type"))?;
            let title = params
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| invalid_err("缺少 title"))?;
            let now = Local::now().to_rfc3339();
            let item_id = format!("item-{}", next_hex_id());
            let mut item = json!({
                "id": item_id,
                "type": item_type,
                "title": title,
                "createdAt": now,
                "updatedAt": now,
            });
            if let Some(sub) = params.get("subtitle").and_then(|v| v.as_str()) {
                item["subtitle"] = json!(sub);
            }
            if let Some(url) = params.get("url").and_then(|v| v.as_str()) {
                item["url"] = json!(url);
            }
            if let Some(path) = params.get("targetPath").and_then(|v| v.as_str()) {
                item["targetPath"] = json!(path);
                if item_type == "tool" {
                    item["toolConfig"] = json!({
                        "path": path,
                        "subtype": "exe",
                    });
                }
            }

            let (card_id, rev) = {
                let _guard = state
                    .cards_write_lock
                    .lock()
                    .map_err(|_| handler_err("卡片存储锁已损坏"))?;
                let mut cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
                let cards = cards_val
                    .as_array_mut()
                    .ok_or_else(|| handler_err("cards.json 格式错误"))?;
                let idx = resolve_card_index(cards, "container", target_card_id)?;
                let card = &mut cards[idx];
                if !card.get("items").map(|v| v.is_array()).unwrap_or(false) {
                    card["items"] = json!([]);
                }
                card["items"].as_array_mut().unwrap().push(item);
                let card_id = card
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let updated_card = card.clone();
                let rev = persist_and_emit_patched_card(app, state, &cards_val, &updated_card)?;
                (card_id, rev)
            };
            emit_internal_event(
                app,
                "container.item_added",
                &card_id,
                json!({ "cardId": card_id, "itemId": item_id, "title": title }),
            );
            Ok(json!({ "cardId": card_id, "itemId": item_id, "rev": rev }))
        }
        "container.remove_item" => {
            let item_id = params
                .get("itemId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 itemId"))?;
            let removed = {
                let _guard = state
                    .cards_write_lock
                    .lock()
                    .map_err(|_| handler_err("卡片存储锁已损坏"))?;
                let mut cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
                let cards = cards_val
                    .as_array_mut()
                    .ok_or_else(|| handler_err("cards.json 格式错误"))?;
                let idx = resolve_card_index(cards, "container", target_card_id)?;
                let card = &mut cards[idx];
                let Some(items) = card.get_mut("items").and_then(|v| v.as_array_mut()) else {
                    return Ok(json!({ "removed": false }));
                };
                let before = items.len();
                items.retain(|it| it.get("id").and_then(|v| v.as_str()) != Some(item_id));
                let changed = items.len() != before;
                if changed {
                    let updated_card = card.clone();
                    persist_and_emit_patched_card(app, state, &cards_val, &updated_card)?;
                }
                changed
            };
            Ok(json!({ "removed": removed }))
        }
        "container.launch_item" => {
            let item_id = params
                .get("itemId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 itemId"))?;
            let (card_id, item) = {
                let cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
                let cards = cards_val
                    .as_array()
                    .ok_or_else(|| handler_err("cards.json 格式错误"))?;
                let idx = resolve_card_index(cards, "container", target_card_id)?;
                let card = &cards[idx];
                let card_id = card
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let found = card
                    .get("items")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| {
                        arr.iter()
                            .find(|it| it.get("id").and_then(|v| v.as_str()) == Some(item_id))
                            .cloned()
                    })
                    .ok_or_else(|| not_found_err(format!("未找到条目: {item_id}")))?;
                (card_id, found)
            };
            let item_type = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
            match item_type {
                "url" => {
                    let url = item
                        .get("url")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| handler_err("该条目缺少 url 字段"))?;
                    shell_ops::open_url(url).map_err(handler_err)?;
                }
                "tool" => {
                    let cfg = item.get("toolConfig");
                    let path = cfg
                        .and_then(|c| c.get("path"))
                        .and_then(|v| v.as_str())
                        .or_else(|| item.get("targetPath").and_then(|v| v.as_str()))
                        .ok_or_else(|| handler_err("该工具条目缺少可执行路径"))?;
                    let args = cfg.and_then(|c| c.get("args")).and_then(|v| v.as_str());
                    let working_dir = cfg
                        .and_then(|c| c.get("workingDir"))
                        .and_then(|v| v.as_str());
                    let silent = cfg
                        .and_then(|c| c.get("silent"))
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    shell_ops::launch_program(path, args, working_dir, silent)
                        .map_err(handler_err)?;
                }
                _ => {
                    let path = item
                        .get("targetPath")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| handler_err("该条目缺少 targetPath 字段"))?;
                    shell_ops::open_folder_or_terminal(path, false).map_err(handler_err)?;
                }
            }
            emit_internal_event(
                app,
                "container.item_launched",
                &card_id,
                json!({ "cardId": card_id, "itemId": item_id }),
            );
            Ok(json!({ "launched": true }))
        }
        _ => Err(not_found_err(format!("未知 container 动作: {action}"))),
    }
}

// =========================================================================
// 2. 核心卡片：folder_mirror（文件夹镜像，多实例）
// =========================================================================

fn read_mirror_paths_from_card(card: &Value) -> Vec<String> {
    let mut paths = string_vec_from_value(card.get("mirrorFolderPaths"));
    if paths.is_empty() {
        if let Some(single) = card
            .get("mirrorFolderPath")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            paths.push(single.to_string());
        }
    }
    paths
}

fn handle_folder_mirror(
    app: &AppHandle,
    state: &AppState,
    action: &str,
    target_card_id: Option<&str>,
    params: &Value,
    _source: &BusSource,
) -> HandlerResult {
    match action {
        "folder_mirror.list_paths" => {
            let cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
            let cards = cards_val
                .as_array()
                .ok_or_else(|| handler_err("cards.json 格式错误"))?;
            let idx = resolve_card_index(cards, "folder_mirror", target_card_id)?;
            let card = &cards[idx];
            let paths = read_mirror_paths_from_card(card);
            let details: Vec<Value> = paths
                .iter()
                .map(|p| {
                    json!({
                        "path": p,
                        "exists": std::path::Path::new(p).exists(),
                    })
                })
                .collect();
            Ok(json!({
                "cardId": card.get("id").cloned().unwrap_or(Value::Null),
                "paths": details,
            }))
        }
        "folder_mirror.set_paths" => {
            let next_paths = string_vec_from_value(params.get("paths"));
            let (card_id, rev) = {
                let _guard = state
                    .cards_write_lock
                    .lock()
                    .map_err(|_| handler_err("卡片存储锁已损坏"))?;
                let mut cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
                let cards = cards_val
                    .as_array_mut()
                    .ok_or_else(|| handler_err("cards.json 格式错误"))?;
                let idx = resolve_card_index(cards, "folder_mirror", target_card_id)?;
                let card = &mut cards[idx];
                card["mirrorFolderPaths"] = json!(next_paths);
                if let Some(first) = next_paths.first() {
                    card["mirrorFolderPath"] = json!(first);
                } else {
                    card["mirrorFolderPath"] = Value::Null;
                }
                let card_id = card
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let updated_card = card.clone();
                let rev = persist_and_emit_patched_card(app, state, &cards_val, &updated_card)?;
                (card_id, rev)
            };
            emit_internal_event(
                app,
                "folder_mirror.paths_changed",
                &card_id,
                json!({ "cardId": card_id, "paths": next_paths }),
            );
            Ok(json!({ "cardId": card_id, "paths": next_paths, "rev": rev }))
        }
        "folder_mirror.open_explorer" | "folder_mirror.open_terminal" => {
            let open_terminal = action == "folder_mirror.open_terminal";
            let target_path = if let Some(explicit) = params
                .get("path")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                explicit.to_string()
            } else {
                let cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
                let cards = cards_val
                    .as_array()
                    .ok_or_else(|| handler_err("cards.json 格式错误"))?;
                let idx = resolve_card_index(cards, "folder_mirror", target_card_id)?;
                read_mirror_paths_from_card(&cards[idx])
                    .into_iter()
                    .next()
                    .ok_or_else(|| handler_err("该镜像卡片尚未绑定目录"))?
            };
            shell_ops::open_folder_or_terminal(&target_path, open_terminal).map_err(handler_err)?;
            Ok(json!({ "opened": true, "path": target_path }))
        }
        _ => Err(not_found_err(format!("未知 folder_mirror 动作: {action}"))),
    }
}

// =========================================================================
// 3. 核心卡片：notes（Markdown 随笔，FTS5）
// =========================================================================

fn handle_notes(
    app: &AppHandle,
    state: &AppState,
    action: &str,
    params: &Value,
    _source: &BusSource,
) -> HandlerResult {
    match action {
        "notes.list" => {
            let limit = params
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(50)
                .clamp(1, 200) as usize;
            let guard = state
                .notes
                .lock()
                .map_err(|_| handler_err("随笔存储锁已损坏"))?;
            let mut notes = guard.list_notes().map_err(handler_err)?;
            notes.truncate(limit);
            serde_json::to_value(notes).map_err(|e| handler_err(e.to_string()))
        }
        "notes.search" => {
            let query = params.get("query").and_then(|v| v.as_str()).unwrap_or("");
            let guard = state
                .notes
                .lock()
                .map_err(|_| handler_err("随笔存储锁已损坏"))?;
            let notes = guard.search(query).map_err(handler_err)?;
            serde_json::to_value(notes).map_err(|e| handler_err(e.to_string()))
        }
        "notes.get" => {
            let id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let guard = state
                .notes
                .lock()
                .map_err(|_| handler_err("随笔存储锁已损坏"))?;
            let detail = guard.read_note(id).map_err(not_found_err)?;
            serde_json::to_value(detail).map_err(|e| handler_err(e.to_string()))
        }
        "notes.create" => {
            let id = params
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("note-{}", next_hex_id()));
            let title = params
                .get("title")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 title"))?;
            let body = params
                .get("body")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 body"))?;
            let tags = string_vec_from_value(params.get("tags"));
            let meta = {
                let guard = state
                    .notes
                    .lock()
                    .map_err(|_| handler_err("随笔存储锁已损坏"))?;
                guard
                    .save_note(&id, title, &tags, body)
                    .map_err(handler_err)?
            };
            let _ = app.emit("state:notes-updated", ());
            emit_internal_event(
                app,
                "notes.created",
                "notes",
                json!({ "id": meta.id, "title": meta.title }),
            );
            serde_json::to_value(meta).map_err(|e| handler_err(e.to_string()))
        }
        "notes.append" => {
            let id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let text = params
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 text"))?;
            let meta = {
                let guard = state
                    .notes
                    .lock()
                    .map_err(|_| handler_err("随笔存储锁已损坏"))?;
                let existing = guard.read_note(id).map_err(not_found_err)?;
                let next_body = if existing.body.trim().is_empty() {
                    text.to_string()
                } else {
                    format!("{}\n{text}", existing.body.trim_end())
                };
                guard
                    .save_note(&existing.id, &existing.title, &existing.tags, &next_body)
                    .map_err(handler_err)?
            };
            let _ = app.emit("state:notes-updated", ());
            emit_internal_event(
                app,
                "notes.updated",
                "notes",
                json!({ "id": meta.id, "title": meta.title }),
            );
            serde_json::to_value(meta).map_err(|e| handler_err(e.to_string()))
        }
        "notes.update" => {
            let id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let meta = {
                let guard = state
                    .notes
                    .lock()
                    .map_err(|_| handler_err("随笔存储锁已损坏"))?;
                let existing = guard.read_note(id).map_err(not_found_err)?;
                let next_title = params
                    .get("title")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&existing.title);
                let next_body = params
                    .get("body")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&existing.body);
                let next_tags = if params.get("tags").is_some() {
                    string_vec_from_value(params.get("tags"))
                } else {
                    existing.tags
                };
                guard
                    .save_note(&existing.id, next_title, &next_tags, next_body)
                    .map_err(handler_err)?
            };
            let _ = app.emit("state:notes-updated", ());
            emit_internal_event(
                app,
                "notes.updated",
                "notes",
                json!({ "id": meta.id, "title": meta.title }),
            );
            serde_json::to_value(meta).map_err(|e| handler_err(e.to_string()))
        }
        "notes.delete" => {
            let id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let deleted = {
                let guard = state
                    .notes
                    .lock()
                    .map_err(|_| handler_err("随笔存储锁已损坏"))?;
                guard.delete_note(id).map_err(handler_err)?
            };
            if deleted {
                let _ = app.emit("state:notes-updated", ());
            }
            Ok(json!({ "deleted": deleted }))
        }
        _ => Err(not_found_err(format!("未知 notes 动作: {action}"))),
    }
}

// =========================================================================
// 4. builtin.todo / todo-list（CRUD 走 backend，切 Tab 走 frontend）
// =========================================================================

fn ensure_todos_array(card: &mut Value) -> &mut Vec<Value> {
    if !card
        .get("pluginConfig")
        .map(|v| v.is_object())
        .unwrap_or(false)
    {
        card["pluginConfig"] = json!({});
    }
    let cfg = card["pluginConfig"].as_object_mut().unwrap();
    if !cfg.get("todos").map(|v| v.is_array()).unwrap_or(false) {
        cfg.insert("todos".to_string(), json!([]));
    }
    cfg.get_mut("todos").unwrap().as_array_mut().unwrap()
}

fn handle_todo_list(
    app: &AppHandle,
    state: &AppState,
    action: &str,
    target_card_id: Option<&str>,
    params: &Value,
    _source: &BusSource,
) -> HandlerResult {
    match action {
        "todo.list" => {
            let done_filter = params.get("done").and_then(|v| v.as_bool());
            let priority_filter = params.get("priority").and_then(|v| v.as_str());
            let cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
            let cards = cards_val
                .as_array()
                .ok_or_else(|| handler_err("cards.json 格式错误"))?;
            let idx = resolve_card_index(cards, "todo-list", target_card_id)?;
            let card = &cards[idx];
            let todos: Vec<Value> = card
                .get("pluginConfig")
                .and_then(|c| c.get("todos"))
                .and_then(|t| t.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter(|it| {
                            if let Some(d) = done_filter {
                                if it.get("done").and_then(|v| v.as_bool()).unwrap_or(false) != d {
                                    return false;
                                }
                            }
                            if let Some(p) = priority_filter {
                                if it
                                    .get("priority")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("medium")
                                    != p
                                {
                                    return false;
                                }
                            }
                            true
                        })
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            Ok(json!({
                "cardId": card.get("id").cloned().unwrap_or(Value::Null),
                "todos": todos,
            }))
        }
        "todo.create" => {
            let text = params
                .get("text")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| invalid_err("缺少 text"))?;
            let priority = params
                .get("priority")
                .and_then(|v| v.as_str())
                .unwrap_or("medium");
            let todo_id = format!("todo-{}", next_hex_id());
            let todo = json!({
                "id": todo_id,
                "text": text,
                "priority": priority,
                "done": false,
            });
            let (card_id, rev) = {
                let _guard = state
                    .cards_write_lock
                    .lock()
                    .map_err(|_| handler_err("卡片存储锁已损坏"))?;
                let mut cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
                let cards = cards_val
                    .as_array_mut()
                    .ok_or_else(|| handler_err("cards.json 格式错误"))?;
                let idx = resolve_card_index(cards, "todo-list", target_card_id)?;
                let card = &mut cards[idx];
                ensure_todos_array(card).push(todo.clone());
                let card_id = card
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let updated_card = card.clone();
                let rev = persist_and_emit_patched_card(app, state, &cards_val, &updated_card)?;
                (card_id, rev)
            };
            emit_internal_event(
                app,
                "todo.created",
                &card_id,
                json!({ "cardId": card_id, "todoId": todo_id, "text": text, "priority": priority }),
            );
            Ok(json!({ "cardId": card_id, "todo": todo, "rev": rev }))
        }
        "todo.toggle" => {
            let todo_id = params
                .get("todoId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 todoId"))?;
            let explicit_done = params.get("done").and_then(|v| v.as_bool());
            let (card_id, next_done, todo_text) = {
                let _guard = state
                    .cards_write_lock
                    .lock()
                    .map_err(|_| handler_err("卡片存储锁已损坏"))?;
                let mut cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
                let cards = cards_val
                    .as_array_mut()
                    .ok_or_else(|| handler_err("cards.json 格式错误"))?;
                let idx = resolve_card_index(cards, "todo-list", target_card_id)?;
                let card = &mut cards[idx];
                let todos = ensure_todos_array(card);
                let item = todos
                    .iter_mut()
                    .find(|it| it.get("id").and_then(|v| v.as_str()) == Some(todo_id))
                    .ok_or_else(|| not_found_err(format!("未找到待办项: {todo_id}")))?;
                let cur = item.get("done").and_then(|v| v.as_bool()).unwrap_or(false);
                let next_done = explicit_done.unwrap_or(!cur);
                item["done"] = json!(next_done);
                let text = item
                    .get("text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let card_id = card
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let updated_card = card.clone();
                persist_and_emit_patched_card(app, state, &cards_val, &updated_card)?;
                (card_id, next_done, text)
            };
            if next_done {
                emit_internal_event(
                    app,
                    "todo.completed",
                    &card_id,
                    json!({ "cardId": card_id, "todoId": todo_id, "text": todo_text }),
                );
            }
            Ok(json!({ "cardId": card_id, "todoId": todo_id, "done": next_done }))
        }
        "todo.update" => {
            let todo_id = params
                .get("todoId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 todoId"))?;
            let updated_todo = {
                let _guard = state
                    .cards_write_lock
                    .lock()
                    .map_err(|_| handler_err("卡片存储锁已损坏"))?;
                let mut cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
                let cards = cards_val
                    .as_array_mut()
                    .ok_or_else(|| handler_err("cards.json 格式错误"))?;
                let idx = resolve_card_index(cards, "todo-list", target_card_id)?;
                let card = &mut cards[idx];
                let todos = ensure_todos_array(card);
                let item = todos
                    .iter_mut()
                    .find(|it| it.get("id").and_then(|v| v.as_str()) == Some(todo_id))
                    .ok_or_else(|| not_found_err(format!("未找到待办项: {todo_id}")))?;
                if let Some(text) = params.get("text").and_then(|v| v.as_str()) {
                    item["text"] = json!(text.trim());
                }
                if let Some(priority) = params.get("priority").and_then(|v| v.as_str()) {
                    item["priority"] = json!(priority);
                }
                if let Some(done) = params.get("done").and_then(|v| v.as_bool()) {
                    item["done"] = json!(done);
                }
                let todo_clone = item.clone();
                let updated_card = card.clone();
                persist_and_emit_patched_card(app, state, &cards_val, &updated_card)?;
                todo_clone
            };
            Ok(json!({ "todo": updated_todo }))
        }
        "todo.delete" => {
            let todo_id = params
                .get("todoId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 todoId"))?;
            let (card_id, deleted) = {
                let _guard = state
                    .cards_write_lock
                    .lock()
                    .map_err(|_| handler_err("卡片存储锁已损坏"))?;
                let mut cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
                let cards = cards_val
                    .as_array_mut()
                    .ok_or_else(|| handler_err("cards.json 格式错误"))?;
                let idx = resolve_card_index(cards, "todo-list", target_card_id)?;
                let card = &mut cards[idx];
                let card_id = card
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let todos = ensure_todos_array(card);
                let before = todos.len();
                todos.retain(|it| it.get("id").and_then(|v| v.as_str()) != Some(todo_id));
                let changed = todos.len() != before;
                if changed {
                    let updated_card = card.clone();
                    persist_and_emit_patched_card(app, state, &cards_val, &updated_card)?;
                }
                (card_id, changed)
            };
            if deleted {
                emit_internal_event(
                    app,
                    "todo.deleted",
                    &card_id,
                    json!({ "cardId": card_id, "todoId": todo_id }),
                );
            }
            Ok(json!({ "deleted": deleted }))
        }
        _ => Err(not_found_err(format!("未知 todo-list 动作: {action}"))),
    }
}

// =========================================================================
// 5. builtin.todo / reminder-board（复用 ReminderStore）
// =========================================================================

fn handle_reminder_board(
    app: &AppHandle,
    state: &AppState,
    action: &str,
    params: &Value,
    source: &BusSource,
) -> HandlerResult {
    match action {
        "reminder.list" => {
            let state_filter = params
                .get("state")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let store = state
                .reminders
                .lock()
                .map_err(|_| handler_err("提醒存储锁失效"))?;
            let mut list = store
                .query(ReminderQuery {
                    include_archived: Some(state_filter.as_deref() == Some("done")),
                    ..ReminderQuery::default()
                })
                .map_err(handler_err)?;
            if let Some(s) = state_filter.as_deref() {
                list.retain(|item| item.state == s);
            }
            serde_json::to_value(list).map_err(|e| handler_err(e.to_string()))
        }
        "reminder.expand" => {
            let from_raw = params
                .get("from")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 from"))?;
            let to_raw = params
                .get("to")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 to"))?;
            let from = chrono::DateTime::parse_from_rfc3339(from_raw)
                .map_err(|_| invalid_err("from 必须是合法的 RFC3339 时间戳"))?
                .with_timezone(&Local);
            let to = chrono::DateTime::parse_from_rfc3339(to_raw)
                .map_err(|_| invalid_err("to 必须是合法的 RFC3339 时间戳"))?
                .with_timezone(&Local);
            let store = state
                .reminders
                .lock()
                .map_err(|_| handler_err("提醒存储锁失效"))?;
            let occs = store.expand(from, to).map_err(handler_err)?;
            serde_json::to_value(occs).map_err(|e| handler_err(e.to_string()))
        }
        "reminder.notify" | "reminder.schedule" => {
            let title = params
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| invalid_err("缺少 title"))?;
            let body = params
                .get("body")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let delivery = params
                .get("delivery")
                .and_then(|v| v.as_str())
                .filter(|d| matches!(*d, "capsule" | "system"))
                .map(str::to_string);
            let recurrence = params.get("recurrence").cloned().filter(|v| !v.is_null());
            let (kind, fire_at) = if recurrence.is_some() {
                ("recurring".to_string(), None)
            } else if action == "reminder.notify" {
                ("once".to_string(), Some(Local::now().to_rfc3339()))
            } else {
                let raw_fire = params
                    .get("fireAt")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| invalid_err("reminder.schedule 缺少 RFC3339 格式 fireAt"))?;
                chrono::DateTime::parse_from_rfc3339(raw_fire)
                    .map_err(|_| invalid_err("fireAt 必须是合法的 RFC3339 时间戳"))?;
                ("once".to_string(), Some(raw_fire.to_string()))
            };
            let entry_id = params
                .get("idempotencyKey")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| format!("bus-{}", next_hex_id()));
            let outcome = {
                let mut store = state
                    .reminders
                    .lock()
                    .map_err(|_| handler_err("提醒存储锁失效"))?;
                store
                    .upsert(ReminderPut {
                        producer_card_id: format!("bus:{}", source.id),
                        producer_plugin_id: None,
                        source_entry_id: entry_id,
                        source_kind: Some(source.kind.clone()),
                        source_name: source.name.clone().or_else(|| Some(source.id.clone())),
                        open_target: params
                            .get("openTarget")
                            .and_then(|v| v.as_str())
                            .map(str::to_string),
                        title: title.to_string(),
                        body,
                        kind,
                        fire_at,
                        recurrence,
                        payload: Some(json!({ "sourceKind": source.kind })),
                        delivery,
                    })
                    .map_err(handler_err)?
            };
            let _ = app.emit("state:reminders-updated", ());
            state.reminder_wakeup.notify_one();
            emit_internal_event(
                app,
                "reminder.scheduled",
                "reminder-board",
                json!({ "id": outcome.id, "title": title }),
            );
            serde_json::to_value(outcome).map_err(|e| handler_err(e.to_string()))
        }
        "reminder.pause" => {
            let id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let paused = params
                .get("paused")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let act_name = if paused { "pause" } else { "resume" };
            let next_state = if paused { "paused" } else { "active" };
            let mut store = state
                .reminders
                .lock()
                .map_err(|_| handler_err("提醒存储锁失效"))?;
            let view = store
                .act(ReminderAct {
                    id: id.to_string(),
                    occurrence_at: Local::now().to_rfc3339(),
                    action: act_name.to_string(),
                    note: None,
                })
                .map_err(handler_err)?;
            let _ = app.emit("state:reminders-updated", ());
            Ok(json!({ "id": view.id, "state": next_state }))
        }
        "reminder.complete" => {
            let id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let occurrence_at = params
                .get("occurrenceAt")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| Local::now().to_rfc3339());
            let view = {
                let mut store = state
                    .reminders
                    .lock()
                    .map_err(|_| handler_err("提醒存储锁失效"))?;
                store
                    .act(ReminderAct {
                        id: id.to_string(),
                        occurrence_at,
                        action: "done".to_string(),
                        note: None,
                    })
                    .map_err(handler_err)?
            };
            let _ = app.emit("state:reminders-updated", ());
            emit_internal_event(
                app,
                "reminder.acted",
                "reminder-board",
                json!({ "id": id, "action": "done" }),
            );
            Ok(json!({
                "id": view.id,
                "action": "done",
                "nextFireAt": view.next_fire_at,
            }))
        }
        "reminder.delete" => {
            let id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let mut store = state
                .reminders
                .lock()
                .map_err(|_| handler_err("提醒存储锁失效"))?;
            store.delete(id).map_err(handler_err)?;
            let _ = app.emit("state:reminders-updated", ());
            Ok(json!({ "deleted": true }))
        }
        _ => Err(not_found_err(format!("未知 reminder-board 动作: {action}"))),
    }
}

// =========================================================================
// 6. builtin.mail / mail（已在 router 层完成隐私锁拦截）
// =========================================================================

async fn handle_mail(
    app: &AppHandle,
    state: &AppState,
    action: &str,
    params: &Value,
    _source: &BusSource,
) -> HandlerResult {
    match action {
        "mail.list_accounts" => {
            let db = state
                .mail_db
                .lock()
                .map_err(|_| handler_err("邮箱数据库锁已损坏"))?;
            let rows = db.list_accounts().map_err(handler_err)?;
            let summaries: Vec<Value> = rows
                .into_iter()
                .map(|row| {
                    let unread = db.count_unread(&row.id).unwrap_or(0);
                    serde_json::to_value(row.to_summary(unread)).unwrap_or(Value::Null)
                })
                .collect();
            Ok(Value::Array(summaries))
        }
        "mail.list_messages" => {
            let limit = params
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(20)
                .clamp(1, 100) as usize;
            let folder = params.get("folder").and_then(|v| v.as_str());
            let account_id = params.get("accountId").and_then(|v| v.as_str());
            let db = state
                .mail_db
                .lock()
                .map_err(|_| handler_err("邮箱数据库锁已损坏"))?;
            let normalized_folder = crate::storage::mail_db::normalize_mail_folder(folder);
            let mut snapshot = db
                .query_overview_in_folder(limit, normalized_folder)
                .map_err(handler_err)?;
            if let Some(acc) = account_id.filter(|s| !s.trim().is_empty()) {
                snapshot.messages.retain(|m| m.account_id == acc);
            }
            serde_json::to_value(snapshot.messages).map_err(|e| handler_err(e.to_string()))
        }
        "mail.get_message" => {
            let account_id = params
                .get("accountId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 accountId"))?;
            let uid = params
                .get("uid")
                .and_then(|v| v.as_u64())
                .ok_or_else(|| invalid_err("缺少 uid"))? as u32;
            let folder = params.get("folder").and_then(|v| v.as_str());
            let normalized = crate::storage::mail_db::normalize_mail_folder(folder);
            let db = state
                .mail_db
                .lock()
                .map_err(|_| handler_err("邮箱数据库锁已损坏"))?;
            let detail = db
                .read_detail_in_folder(account_id, normalized, uid)
                .map_err(handler_err)?
                .ok_or_else(|| not_found_err("未找到对应邮件"))?;
            serde_json::to_value(detail).map_err(|e| handler_err(e.to_string()))
        }
        "mail.list_drafts" => {
            let account_id = params.get("accountId").and_then(|v| v.as_str());
            let db = state
                .mail_db
                .lock()
                .map_err(|_| handler_err("邮箱数据库锁已损坏"))?;
            let drafts = db.list_drafts(account_id).map_err(handler_err)?;
            serde_json::to_value(drafts).map_err(|e| handler_err(e.to_string()))
        }
        "mail.mark_read" => {
            let account_id = params
                .get("accountId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 accountId"))?;
            let uid = params
                .get("uid")
                .and_then(|v| v.as_u64())
                .ok_or_else(|| invalid_err("缺少 uid"))? as u32;
            let seen = params.get("seen").and_then(|v| v.as_bool()).unwrap_or(true);
            let folder = crate::storage::mail_db::normalize_mail_folder(
                params.get("folder").and_then(|v| v.as_str()),
            );
            {
                let db = state
                    .mail_db
                    .lock()
                    .map_err(|_| handler_err("邮箱数据库锁已损坏"))?;
                db.update_seen_in_folder(account_id, folder, uid, seen)
                    .map_err(handler_err)?;
            }
            let _ = app.emit("state:mail-updated", ());
            Ok(json!({ "updated": true, "seen": seen }))
        }
        "mail.save_draft" => {
            let account_id = params
                .get("accountId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 accountId"))?
                .to_string();
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            let draft_id = params
                .get("id")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("draft-{}", next_hex_id()));
            let draft = MailDraft {
                id: draft_id,
                account_id,
                to_addrs: string_vec_from_value(params.get("to")),
                cc_addrs: string_vec_from_value(params.get("cc")),
                bcc_addrs: string_vec_from_value(params.get("bcc")),
                subject: params
                    .get("subject")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                body_html: params
                    .get("bodyHtml")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                body_text: params
                    .get("bodyText")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                created_at: now,
                updated_at: now,
            };
            {
                let db = state
                    .mail_db
                    .lock()
                    .map_err(|_| handler_err("邮箱数据库锁已损坏"))?;
                db.upsert_draft(&draft).map_err(handler_err)?;
            }
            let _ = app.emit("state:mail-updated", ());
            serde_json::to_value(draft).map_err(|e| handler_err(e.to_string()))
        }
        "mail.sync" => {
            let account_id = params
                .get("accountId")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let limit = params.get("limit").and_then(|v| v.as_u64()).unwrap_or(25) as u32;
            let folder = params
                .get("folder")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let res = sync_mail_accounts(
                app.clone(),
                app.state::<AppState>(),
                account_id,
                limit,
                folder,
            )
            .await
            .map_err(handler_err)?;
            emit_internal_event(
                app,
                "mail.synced",
                "mail",
                json!({ "accountCount": res.accounts.len() }),
            );
            Ok(json!({ "synced": true, "accountCount": res.accounts.len() }))
        }
        "mail.send" => {
            let account_id = params
                .get("accountId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 accountId"))?
                .to_string();
            let req = SendMailRequest {
                account_id: account_id.clone(),
                to: string_vec_from_value(params.get("to")),
                cc: string_vec_from_value(params.get("cc")),
                bcc: string_vec_from_value(params.get("bcc")),
                subject: params
                    .get("subject")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                body_html: params
                    .get("bodyHtml")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                body_text: params
                    .get("bodyText")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                attachments: Vec::new(),
                inline_images: Vec::new(),
                message_id: params
                    .get("messageId")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
                draft_id: params
                    .get("draftId")
                    .and_then(|v| v.as_str())
                    .map(str::to_string),
            };
            let outcome = send_mail(app.clone(), app.state::<AppState>(), req)
                .await
                .map_err(|err| handler_err(err.message))?;
            emit_internal_event(
                app,
                "mail.sent",
                "mail",
                json!({
                    "accountId": account_id,
                    "messageId": outcome.message_id,
                    "accepted": outcome.accepted,
                }),
            );
            serde_json::to_value(outcome).map_err(|e| handler_err(e.to_string()))
        }
        _ => Err(not_found_err(format!("未知 mail 动作: {action}"))),
    }
}

// =========================================================================
// 7. builtin.desktop-organizer / desktop-organizer
// =========================================================================

async fn handle_desktop_organizer(
    app: &AppHandle,
    state: &AppState,
    action: &str,
    params: &Value,
    _source: &BusSource,
) -> HandlerResult {
    match action {
        "organizer.list_shortcuts" => {
            let icon_cache_dir = state.paths.icon_cache_dir.clone();
            let list = tokio::task::spawn_blocking(move || {
                shell_ops::list_desktop_shortcuts_with_icon_cache(&icon_cache_dir)
            })
            .await
            .map_err(|e| handler_err(format!("扫描桌面快捷方式异常: {e}")))?;
            serde_json::to_value(list).map_err(|e| handler_err(e.to_string()))
        }
        "organizer.get_icons_visibility" => {
            let hidden = state.icon_flag_file.exists();
            Ok(json!({ "hidden": hidden }))
        }
        "organizer.set_icons_hidden" => {
            let hidden = params
                .get("hidden")
                .and_then(|v| v.as_bool())
                .ok_or_else(|| invalid_err("缺少 boolean 参数 hidden"))?;
            let flag = state.icon_flag_file.clone();
            tokio::task::spawn_blocking(move || shell_ops::set_desktop_icons_hidden(&flag, hidden))
                .await
                .map_err(|e| handler_err(format!("切换桌面图标状态异常: {e}")))?
                .map_err(handler_err)?;
            emit_internal_event(
                app,
                "organizer.icons_visibility_changed",
                "desktop-organizer",
                json!({ "hidden": hidden }),
            );
            Ok(json!({ "hidden": hidden }))
        }
        "organizer.refresh" => {
            let icon_cache_dir = state.paths.icon_cache_dir.clone();
            let list = tokio::task::spawn_blocking(move || {
                shell_ops::list_desktop_shortcuts_with_icon_cache(&icon_cache_dir)
            })
            .await
            .map_err(|e| handler_err(format!("刷新桌面快捷方式异常: {e}")))?;
            let _ = app.emit("desktop:shortcuts-changed", &json!({ "count": list.len() }));
            Ok(json!({ "refreshed": true, "count": list.len() }))
        }
        _ => Err(not_found_err(format!(
            "未知 desktop-organizer 动作: {action}"
        ))),
    }
}

// =========================================================================
// 8. 剪贴板历史总线处理器：clipboard-history（复用宿主 ClipboardDb）
// =========================================================================

fn handle_clipboard_history(
    app: &AppHandle,
    state: &AppState,
    action: &str,
    params: &Value,
    _source: &BusSource,
) -> HandlerResult {
    match action {
        "clipboard.list" => {
            let kind_filter = params.get("kind").and_then(|v| v.as_str()).unwrap_or("all");
            let keyword = params.get("keyword").and_then(|v| v.as_str()).unwrap_or("");
            let pinned_only = params
                .get("pinnedOnly")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let limit = params
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(50)
                .clamp(1, 200) as usize;
            let db = state
                .clipboard
                .lock()
                .map_err(|_| handler_err("剪贴板数据库锁已损坏"))?;
            let mut rows = db.query(kind_filter, keyword).map_err(handler_err)?;
            if pinned_only {
                rows.retain(|r| r.pinned);
            }
            rows.truncate(limit);
            serde_json::to_value(rows).map_err(|e| handler_err(e.to_string()))
        }
        "clipboard.get" => {
            let id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let db = state
                .clipboard
                .lock()
                .map_err(|_| handler_err("剪贴板数据库锁已损坏"))?;
            let row = db
                .get_entry(id)
                .map_err(handler_err)?
                .ok_or_else(|| not_found_err(format!("未找到剪贴板记录: {id}")))?;
            serde_json::to_value(row).map_err(|e| handler_err(e.to_string()))
        }
        "clipboard.copy" => {
            let id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let row = {
                let db = state
                    .clipboard
                    .lock()
                    .map_err(|_| handler_err("剪贴板数据库锁已损坏"))?;
                db.get_entry(id)
                    .map_err(handler_err)?
                    .ok_or_else(|| not_found_err(format!("未找到剪贴板记录: {id}")))?
            };
            if row.kind == "image" {
                let image_path = row
                    .image_path
                    .as_deref()
                    .ok_or_else(|| handler_err("图片剪贴板记录缺少图片路径"))?;
                let file = crate::win32::clipboard_image::resolve_clipboard_image_file(
                    &state.paths.clipboard_images_dir,
                    image_path,
                )
                .map_err(handler_err)?;
                let bytes = std::fs::read(&file)
                    .map_err(|_| handler_err("图片缓存文件不存在或已被清理"))?;
                crate::win32::clipboard_image::write_clipboard_image_png(&bytes)
                    .map_err(handler_err)?;
            } else {
                shell_ops::write_clipboard_text(&row.content).map_err(handler_err)?;
            }
            emit_internal_event(
                app,
                "clipboard.copied",
                "clipboard-history",
                json!({ "id": id }),
            );
            Ok(json!({ "copied": true, "id": id }))
        }
        "clipboard.pin" => {
            let id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let pinned = {
                let db = state
                    .clipboard
                    .lock()
                    .map_err(|_| handler_err("剪贴板数据库锁已损坏"))?;
                db.toggle_pin(id).map_err(handler_err)?
            };
            let _ = app.emit("state:clipboard-updated", ());
            Ok(json!({ "id": id, "pinned": pinned }))
        }
        "clipboard.delete" => {
            let id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let deleted = {
                let db = state
                    .clipboard
                    .lock()
                    .map_err(|_| handler_err("剪贴板数据库锁已损坏"))?;
                let (deleted, orphan_images) = db.delete_entry(id).map_err(handler_err)?;
                crate::win32::clipboard_image::remove_clipboard_image_files(
                    &state.paths.clipboard_images_dir,
                    &orphan_images,
                );
                deleted
            };
            if deleted {
                let _ = app.emit("state:clipboard-updated", ());
            }
            Ok(json!({ "deleted": deleted }))
        }
        "clipboard.clear" => {
            let removed = {
                let db = state
                    .clipboard
                    .lock()
                    .map_err(|_| handler_err("剪贴板数据库锁已损坏"))?;
                let (removed, orphan_images) =
                    db.clear_entries(true, "all").map_err(handler_err)?;
                crate::win32::clipboard_image::remove_clipboard_image_files(
                    &state.paths.clipboard_images_dir,
                    &orphan_images,
                );
                removed
            };
            let _ = app.emit("state:clipboard-updated", ());
            Ok(json!({ "removed": removed }))
        }
        _ => Err(not_found_err(format!(
            "未知 clipboard-history 动作: {action}"
        ))),
    }
}

// =========================================================================
// 9. 市场官方原生卡：quick-commands（复用 cards.json 与 shell_ops::run_quick_command）
// =========================================================================

fn ensure_commands_array(card: &mut Value) -> &mut Vec<Value> {
    if !card
        .get("pluginConfig")
        .map(|v| v.is_object())
        .unwrap_or(false)
    {
        card["pluginConfig"] = json!({});
    }
    let cfg = card["pluginConfig"].as_object_mut().unwrap();
    if !cfg.get("commands").map(|v| v.is_array()).unwrap_or(false) {
        cfg.insert("commands".to_string(), json!([]));
    }
    cfg.get_mut("commands").unwrap().as_array_mut().unwrap()
}

async fn handle_quick_commands(
    app: &AppHandle,
    state: &AppState,
    action: &str,
    target_card_id: Option<&str>,
    params: &Value,
    _source: &BusSource,
) -> HandlerResult {
    match action {
        "commands.list" => {
            let cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
            let cards = cards_val
                .as_array()
                .ok_or_else(|| handler_err("cards.json 格式错误"))?;
            let idx = resolve_card_index(cards, "quick-commands", target_card_id)?;
            let card = &cards[idx];
            let commands = card
                .get("pluginConfig")
                .and_then(|c| c.get("commands"))
                .cloned()
                .unwrap_or_else(|| json!([]));
            Ok(json!({
                "cardId": card.get("id").cloned().unwrap_or(Value::Null),
                "commands": commands,
            }))
        }
        "commands.add" => {
            let name = params
                .get("name")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| invalid_err("缺少 name"))?;
            let command = params
                .get("command")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| invalid_err("缺少 command"))?;
            let cmd_id = format!("cmd-{}", next_hex_id());
            let mut entry = json!({
                "id": cmd_id,
                "name": name,
                "command": command,
            });
            if let Some(wd) = params.get("workingDir").and_then(|v| v.as_str()) {
                entry["workingDir"] = json!(wd);
            }
            if let Some(sh) = params.get("shell").and_then(|v| v.as_str()) {
                entry["shell"] = json!(sh);
            }
            let (card_id, rev) = {
                let _guard = state
                    .cards_write_lock
                    .lock()
                    .map_err(|_| handler_err("卡片存储锁已损坏"))?;
                let mut cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
                let cards = cards_val
                    .as_array_mut()
                    .ok_or_else(|| handler_err("cards.json 格式错误"))?;
                let idx = resolve_card_index(cards, "quick-commands", target_card_id)?;
                let card = &mut cards[idx];
                ensure_commands_array(card).push(entry.clone());
                let card_id = card
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let updated_card = card.clone();
                let rev = persist_and_emit_patched_card(app, state, &cards_val, &updated_card)?;
                (card_id, rev)
            };
            Ok(json!({ "cardId": card_id, "command": entry, "rev": rev }))
        }
        "commands.remove" => {
            let cmd_id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let removed = {
                let _guard = state
                    .cards_write_lock
                    .lock()
                    .map_err(|_| handler_err("卡片存储锁已损坏"))?;
                let mut cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
                let cards = cards_val
                    .as_array_mut()
                    .ok_or_else(|| handler_err("cards.json 格式错误"))?;
                let idx = resolve_card_index(cards, "quick-commands", target_card_id)?;
                let card = &mut cards[idx];
                let list = ensure_commands_array(card);
                let before = list.len();
                list.retain(|it| it.get("id").and_then(|v| v.as_str()) != Some(cmd_id));
                let changed = list.len() != before;
                if changed {
                    let updated_card = card.clone();
                    persist_and_emit_patched_card(app, state, &cards_val, &updated_card)?;
                }
                changed
            };
            Ok(json!({ "removed": removed }))
        }
        "commands.run" => {
            let cmd_id = params
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| invalid_err("缺少 id"))?;
            let silent = params
                .get("silent")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let (command, working_dir, shell) = {
                let cards_val = load_cards_from_paths(&state.paths).map_err(handler_err)?;
                let cards = cards_val
                    .as_array()
                    .ok_or_else(|| handler_err("cards.json 格式错误"))?;
                let idx = resolve_card_index(cards, "quick-commands", target_card_id)?;
                let card = &cards[idx];
                let default_wd = card
                    .get("pluginConfig")
                    .and_then(|c| c.get("defaultWorkDir"))
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
                let default_shell = card
                    .get("pluginConfig")
                    .and_then(|c| c.get("shell"))
                    .and_then(|v| v.as_str())
                    .map(str::to_string);
                let found = card
                    .get("pluginConfig")
                    .and_then(|c| c.get("commands"))
                    .and_then(|v| v.as_array())
                    .and_then(|arr| {
                        arr.iter()
                            .find(|it| it.get("id").and_then(|v| v.as_str()) == Some(cmd_id))
                            .cloned()
                    })
                    .ok_or_else(|| not_found_err(format!("未找到快捷命令: {cmd_id}")))?;
                let cmd = found
                    .get("command")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| handler_err("该快捷命令缺少 command 字段"))?
                    .to_string();
                let wd = found
                    .get("workingDir")
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
                    .or(default_wd);
                let sh = found
                    .get("shell")
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
                    .or(default_shell);
                (cmd, wd, sh)
            };
            let result = tokio::task::spawn_blocking(move || {
                shell_ops::run_quick_command(
                    &command,
                    working_dir.as_deref(),
                    silent,
                    shell.as_deref(),
                )
            })
            .await
            .map_err(|e| handler_err(format!("快捷命令执行线程异常: {e}")))?
            .map_err(handler_err)?;
            emit_internal_event(
                app,
                "commands.executed",
                "quick-commands",
                json!({ "id": cmd_id, "exitCode": result.exit_code, "silent": silent }),
            );
            serde_json::to_value(result).map_err(|e| handler_err(e.to_string()))
        }
        _ => Err(not_found_err(format!("未知 quick-commands 动作: {action}"))),
    }
}

// =========================================================================
// 10. 市场官方原生卡：system-monitor（复用 state.sys_monitor）
// =========================================================================

async fn handle_system_monitor(state: &AppState, action: &str) -> HandlerResult {
    match action {
        "monitor.get_stats" => {
            let sample = {
                let mut sys = state
                    .sys_monitor
                    .lock()
                    .map_err(|_| handler_err("系统监控锁已损坏"))?;
                sys.sample()
            };
            Ok(json!({
                "cpuPercent": sample.cpu_percent,
                "usedMemoryMb": sample.used_memory_mb,
                "totalMemoryMb": sample.total_memory_mb,
                "memoryPercent": sample.memory_percent,
            }))
        }
        _ => Err(not_found_err(format!("未知 system-monitor 动作: {action}"))),
    }
}
