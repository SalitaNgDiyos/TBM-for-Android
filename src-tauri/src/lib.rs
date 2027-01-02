// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Bro. Ed
mod align;
mod backup;
mod chlog;
mod cloud_backup;
mod dict;
mod dig;
mod find;
mod import;
mod memory;
mod newproj;
mod patch;
mod publish;
mod tbm;
mod texts;

use crate::tbm::*;
use base64::Engine;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

struct AppState {
    db_path: Mutex<Option<PathBuf>>,
    project_name: Mutex<String>,
    /// Dictionary files in use this session ("lexicon", "morph").
    dicts: Mutex<HashMap<String, PathBuf>>,
    /// The Bible file read for Project settings -> Texts.
    import_src: Mutex<Option<import::ImportSource>>,
}

#[derive(Serialize)]
struct ChapterInfo {
    number: i32,
    label: String,
}

#[derive(Serialize)]
struct BookInfo {
    book_id: i32,
    name: String,
    chapters: Vec<ChapterInfo>,
}

#[derive(Serialize)]
struct ProjectSummary {
    name: String,
    path: String,
    versification: String,
    work2_enabled: bool,
    active_work: i32,
    tokenizer_version: i32,
    statuses: Vec<StatusDef>,
    books: Vec<BookInfo>,
    initial_ref: String,
    /// Short titles of the four texts, as the desktop shows them.
    titles: tbm::TextTitles,
    /// Set when an older copy of this project on the phone was kept aside.
    backup_note: String,
}

#[derive(Serialize)]
struct VerseSummaryItem {
    pare_id: String,
    verse: i32,
    label: String,
    status: i32,
}

#[derive(Serialize)]
struct VerseData {
    pare_id: String,
    book_name: String,
    chapter_label: String,
    label: String,
    source: String,
    work_text: String,
    ref1: String,
    ref2: String,
    pairs: String,
    /// Links of the other Work Text (pare_pares2), when the project has one.
    pairs2: String,
    status: i32,
    /// Status of the other Work Text (pare_situacao2).
    status2: i32,
    comments: String,
    work2_enabled: bool,
    active_work: i32,
    tokenizer_version: i32,
}

#[derive(Serialize)]
struct ChapterLine {
    pare_id: String,
    label: String,
    text: String,
    source: String,
    /// The links of the verse (pare_pares), for the Interlinear view.
    pairs: String,
    status: i32,
}

#[derive(Serialize, Deserialize)]
struct GitHubConfig {
    repo_url: String,
    branch: String,
    folder: String,
    token: String,
    #[serde(default)]
    auto_commit: bool,
    /// Commit a chapter patch to the repo when a chapter is finished.
    #[serde(default)]
    chapter_patch: bool,
    /// Folder of the repo that holds the chapter patches.
    #[serde(default)]
    patch_folder: String,
}

fn now_stamp() -> String {
    utc_stamp(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0))
}

fn current_path(state: &State<AppState>) -> Result<PathBuf, String> {
    let guard = state.db_path.lock().map_err(|_| "lock poisoned".to_string())?;
    guard.clone().ok_or_else(|| "No project is currently open".to_string())
}

fn open_conn(state: &State<AppState>) -> Result<Connection, String> {
    let path = current_path(state)?;
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.busy_timeout(std::time::Duration::from_secs(3)).map_err(|e| e.to_string())?;
    Ok(conn)
}

fn app_dir(app: &AppHandle, sub: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join(sub);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn token_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("github_token"))
}

fn recent_projects_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("recent_projects.json"))
}

fn read_recent_paths(app: &AppHandle) -> Vec<String> {
    let p = match recent_projects_file(app) {
        Ok(p) => p,
        Err(_) => return Vec::new(),
    };
    fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
}

fn record_recent_path(app: &AppHandle, path: &Path) {
    let path_str = path.to_string_lossy().to_string();
    if path_str.is_empty() {
        return;
    }
    let Ok(f) = recent_projects_file(app) else {
        return;
    };
    let mut list = read_recent_paths(app);
    list.retain(|x| x != &path_str);
    list.insert(0, path_str);
    list.truncate(30);
    if let Ok(json) = serde_json::to_string(&list) {
        let _ = fs::write(f, json);
    }
}

fn read_token(app: &AppHandle) -> String {
    token_file(app)
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

fn write_token(app: &AppHandle, token: &str) -> Result<(), String> {
    let p = token_file(app)?;
    if token.trim().is_empty() {
        let _ = fs::remove_file(p);
        Ok(())
    } else {
        fs::write(p, token.trim()).map_err(|e| e.to_string())
    }
}

fn build_project_summary(conn: &Connection, path: &Path, name: &str) -> Result<ProjectSummary, String> {
    let ctx = read_context(conn);
    let mut stmt = conn.prepare("SELECT pare_id FROM pares ORDER BY rowid").map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;

    let mut book_map: BTreeMap<i32, BTreeMap<i32, ()>> = BTreeMap::new();
    let mut first_ref = String::new();
    for row in rows.flatten() {
        if let Some((b, c, _)) = parse_ref(&row) {
            if first_ref.is_empty() {
                first_ref = row.clone();
            }
            book_map.entry(b).or_default().insert(c, ());
        }
    }
    let exists = |r: &str| -> bool {
        conn.query_row("SELECT 1 FROM pares WHERE pare_id = ?1", params![r], |_| Ok(()))
            .is_ok()
    };
    let mut initial_ref = read_info(conn, KEY_MOBILE_LAST_VERSE);
    if initial_ref.is_empty() {
        initial_ref = read_info(conn, OLD_KEY_LAST_VERSE);
    }
    if parse_ref(&initial_ref).is_none() || !exists(&initial_ref) {
        initial_ref = if first_ref.is_empty() { "1,1,1".to_string() } else { first_ref };
    }

    let mut books: Vec<BookInfo> = book_map
        .into_iter()
        .map(|(book_id, chaps)| BookInfo {
            book_id,
            name: display_book_name(&ctx.versification, book_id),
            chapters: chaps
                .into_keys()
                .map(|c| ChapterInfo { number: c, label: chapter_label(&ctx.versification, book_id, c) })
                .collect(),
        })
        .collect();
    books.sort_by_key(|b| book_sort_rank(&ctx.versification, b.book_id));

    Ok(ProjectSummary {
        name: name.to_string(),
        path: path.to_string_lossy().to_string(),
        versification: ctx.versification,
        work2_enabled: ctx.work2_enabled,
        active_work: ctx.active_work,
        tokenizer_version: ctx.tokenizer_version,
        statuses: read_statuses(conn),
        books,
        initial_ref,
        titles: tbm::text_titles(conn),
        backup_note: String::new(),
    })
}

fn same_file_contents(a: &Path, b: &Path) -> bool {
    match (fs::metadata(a), fs::metadata(b)) {
        (Ok(ma), Ok(mb)) if ma.len() == mb.len() => fs::read(a).ok() == fs::read(b).ok(),
        _ => false,
    }
}

/// Before a project on the phone is replaced by a newly opened file of the same
/// name, keep the phone copy (it may hold edits made on the phone). The three
/// newest copies per project are kept.
fn keep_phone_copy(app: &AppHandle, dest: &Path) -> Result<String, String> {
    keep_copy(app, dest, "phone-copy")
}

/// Keeps a copy of the project in the app's backups folder (the three newest
/// copies of each kind are kept).
fn keep_copy(app: &AppHandle, dest: &Path, tag: &str) -> Result<String, String> {
    let backups = app_dir(app, "backups")?;
    let stem = dest.file_stem().and_then(|s| s.to_str()).unwrap_or("project").to_string();
    let ext = dest.extension().and_then(|s| s.to_str()).unwrap_or("tbm").to_string();
    let name = format!("{}_{}_{}UTC.{}", stem, tag, now_stamp(), ext);
    fs::copy(dest, backups.join(&name)).map_err(|e| format!("Could not keep a copy of the project: {}", e))?;
    let prefix = format!("{}_{}_", stem, tag);
    let mut old: Vec<PathBuf> = fs::read_dir(&backups)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().and_then(|n| n.to_str()).map_or(false, |n| n.starts_with(&prefix)))
        .collect();
    old.sort();
    while old.len() > 3 {
        let _ = fs::remove_file(old.remove(0));
    }
    Ok(name)
}

fn activate(app: &AppHandle, state: &State<AppState>, dest: &Path, name: &str, backup: String) -> Result<ProjectSummary, String> {
    let conn = Connection::open(dest).map_err(|e| e.to_string())?;
    let mut summary = build_project_summary(&conn, dest, name)
        .map_err(|e| format!("This file is not a The Bible Maker / iBiblia project: {}", e))?;
    if !backup.is_empty() {
        summary.backup_note = format!(
            "The earlier phone copy of {} was kept as {} (in case it had edits made on the phone).",
            name, backup
        );
    }
    *state.db_path.lock().map_err(|_| "lock poisoned".to_string())? = Some(dest.to_path_buf());
    *state.project_name.lock().map_err(|_| "lock poisoned".to_string())? = name.to_string();
    record_recent_path(app, dest);
    Ok(summary)
}

/// Switch to Work Text 1 or 2, as the desktop's menu item does: the two Work
/// Text slots are swapped in the project file, then the project is shown again
/// at the same verse.
#[tauri::command(async)]
fn switch_work_text(state: State<AppState>, pare_id: String) -> Result<ProjectSummary, String> {
    let path = current_path(&state)?;
    let name = state.project_name.lock().map_err(|_| "lock poisoned".to_string())?.clone();
    let mut conn = open_conn(&state)?;
    if parse_ref(&pare_id).is_some() {
        write_info(&conn, KEY_MOBILE_LAST_VERSE, &pare_id)?;
    }
    tbm::switch_active_destination(&mut conn)?;
    memory::forget(&path);
    build_project_summary(&conn, &path, &name)
}

// ---- Find & Replace in project (desktop Ctrl+F / Ctrl+H) ----

#[tauri::command(async)]
fn find_scan(state: State<AppState>, opts: find::FindOpts, compute: bool) -> Result<find::FindResult, String> {
    let conn = open_conn(&state)?;
    find::scan(&conn, &opts, compute)
}

/// Replace All (`only` empty) or Replace in one verse. A copy of the project
/// is kept first, since this changes many verses.
#[tauri::command(async)]
fn find_replace(
    app: AppHandle,
    state: State<AppState>,
    opts: find::FindOpts,
    keep: bool,
    only: Option<String>,
) -> Result<find::ReplaceDone, String> {
    if only.is_none() {
        keep_copy(&app, &current_path(&state)?, "before-replace")?;
    }
    let mut conn = open_conn(&state)?;
    let res = find::replace(&mut conn, &opts, keep, only.as_deref())?;
    if let Ok(path) = current_path(&state) {
        memory::forget(&path);
    }
    Ok(res)
}

/// Undo / Redo of a Replace: the given verse texts go back.
#[tauri::command(async)]
fn find_restore(state: State<AppState>, scope: String, items: Vec<(String, String)>, keep: bool, what: String) -> Result<usize, String> {
    let mut conn = open_conn(&state)?;
    let n = find::restore(&mut conn, &scope, &items, keep, &what)?;
    if let Ok(path) = current_path(&state) {
        memory::forget(&path);
    }
    Ok(n)
}

// ---- Dig tab: reference Bibles read in place ----

#[derive(Serialize)]
struct DigInfo {
    path: String,
    title: String,
}

/// Keeps the chosen Bible files in the app's own folder (the picker's copies live in a cache
/// Android may clear) and reads them. Nothing is added to the project.
#[tauri::command(async)]
fn dig_open(app: AppHandle, files: Vec<(String, String)>) -> Result<DigInfo, String> {
    if files.is_empty() {
        return Err("No file chosen.".to_string());
    }
    let dir = app_dir(&app, "refbibles")?.join(now_stamp());
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut last = PathBuf::new();
    for (name, from) in &files {
        let safe: String = name.chars().filter(|c| c.is_alphanumeric() || " ._-".contains(*c)).collect();
        let to = dir.join(if safe.is_empty() { "bible" } else { &safe });
        fs::copy(from, &to).map_err(|e| e.to_string())?;
        last = to;
    }
    let path = if files.len() == 1 { last } else { dir };
    let path = path.to_string_lossy().to_string();
    let m = dig::load(&path)?;
    Ok(DigInfo { path, title: m.title.clone() })
}

/// Re-reads a Bible kept earlier (when the Dig tab opens).
#[tauri::command(async)]
fn dig_load(path: String) -> Result<DigInfo, String> {
    let m = dig::load(&path)?;
    Ok(DigInfo { path, title: m.title.clone() })
}

/// One chapter as (verse label, plain text), from a project text ("project:work", "project:source",
/// "project:ref1", "project:ref2") or from a Bible file kept by dig_open.
#[tauri::command(async)]
fn dig_chapter(state: State<AppState>, source: String, book: i32, chapter: i32) -> Result<Vec<(String, String)>, String> {
    if let Some(scope) = source.strip_prefix("project:") {
        let slot = find::scope_slot(scope).ok_or_else(|| "Unknown project text.".to_string())?;
        let conn = open_conn(&state)?;
        let like = format!("{},{},%", book, chapter);
        let sql = format!("SELECT pare_id, coalesce({},'') FROM pares WHERE pare_id LIKE ?1", slot.column());
        let mut st = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = st
            .query_map(params![like], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        let mut out: Vec<(i32, String, String)> = Vec::new();
        for (id, text) in rows.flatten() {
            let label = id.rsplit(',').next().unwrap_or("").to_string();
            let t = dig::plain_fmt(&text);
            if !t.is_empty() {
                out.push((label.parse().unwrap_or(0), label, t));
            }
        }
        out.sort_by_key(|x| x.0);
        return Ok(out.into_iter().map(|x| (x.1, x.2)).collect());
    }
    let m = dig::load(&source)?;
    Ok(dig::chapter(&m, book, chapter))
}

/// One verse as plain text from an external Bible file kept by `dig_open`.
/// Tries the project's verse reference first, then falls back to the row's KJV `pare_ref`.
#[tauri::command(async)]
fn dig_verse(state: State<AppState>, source: String, pare_id: String) -> Result<String, String> {
    let m = dig::load(&source)?;
    let (book, chapter, verse) = parse_ref(&pare_id)
        .ok_or_else(|| format!("Invalid verse reference: {}", pare_id))?;
    let conn = open_conn(&state)?;
    let ctx = read_context(&conn);
    let label = verse_label(&ctx.versification, book, chapter, verse);
    if let Some(t) = dig::verse_text(&m, book, chapter, verse, &label) {
        return Ok(t);
    }
    let kjv_ref: String = conn
        .query_row(
            "SELECT coalesce(pare_ref, '') FROM pares WHERE pare_id = ?1",
            params![pare_id],
            |r| r.get(0),
        )
        .unwrap_or_default();
    if let Some((kb, kc, kv)) = parse_ref(&kjv_ref) {
        if let Some(t) = dig::verse_text(&m, kb, kc, kv, &kv.to_string()) {
            return Ok(t);
        }
    }
    Ok(String::new())
}

// ---- Association memory and linked association memory (desktop: Translation
// Memory panel, Project -> Linked Association Memory) ----

const KEY_LINKED_MEMORY_PHONE: &str = "mobile.association.memory.linked_projects";
const KEY_LINKED_MEMORY_PC: &str = "association.memory.linked_projects";

#[derive(Serialize)]
struct LinkedEntry {
    name: String,
    path: String,
    source: String,
}

#[derive(Serialize)]
struct LinkedList {
    items: Vec<LinkedEntry>,
    /// The PC's own list (paths on the computer, not readable on the phone).
    pc: Vec<String>,
}

#[tauri::command(async)]
fn linked_memory_list(state: State<AppState>) -> Result<LinkedList, String> {
    let conn = open_conn(&state)?;
    let items = memory::parse_list(&read_info(&conn, KEY_LINKED_MEMORY_PHONE))
        .into_iter()
        .map(|(name, path, source)| LinkedEntry { name, path, source })
        .collect();
    let pc = read_info(&conn, KEY_LINKED_MEMORY_PC).lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
    Ok(LinkedList { items, pc })
}

#[tauri::command(async)]
fn linked_memory_save(state: State<AppState>, items: Vec<(String, String, String)>) -> Result<(), String> {
    let conn = open_conn(&state)?;
    let old = memory::parse_list(&read_info(&conn, KEY_LINKED_MEMORY_PHONE));
    for (_, p, _) in &old {
        if !items.iter().any(|(_, q, _)| q == p) {
            memory::forget(Path::new(p));
        }
    }
    write_info(&conn, KEY_LINKED_MEMORY_PHONE, &memory::join_list(&items))?;
    let names: Vec<String> = items.iter().map(|(n, _, _)| n.clone()).collect();
    if names.is_empty() {
        texts::log_project_change(&conn, "Settings", "Cleared linked association memory projects on Android", "")
    } else {
        texts::log_project_change(
            &conn,
            "Settings",
            &format!("Updated linked association memory on Android ({} project(s))", names.len()),
            &names.join("\n"),
        )
    }
}

#[derive(Serialize)]
struct LinkedCheck {
    ok: bool,
    pairs: u32,
    error: String,
}

/// Reads a project to be linked and tells how many links it remembers.
#[tauri::command(async)]
fn linked_memory_check(
    state: State<AppState>,
    path: String,
    include_work1: Option<bool>,
    include_work2: Option<bool>,
) -> Result<LinkedCheck, String> {
    let p = PathBuf::from(&path);
    if let Ok(cur) = current_path(&state) {
        if fs::canonicalize(&cur).ok() == fs::canonicalize(&p).ok() && fs::canonicalize(&p).is_ok() {
            return Ok(LinkedCheck { ok: false, pairs: 0, error: "This is the project that is open; it cannot be linked to itself.".into() });
        }
    }
    let filter = memory::WorkFilter::new(include_work1.unwrap_or(true), include_work2.unwrap_or(true));
    Ok(match memory::index_for_filtered(&p, filter) {
        Ok(i) => LinkedCheck { ok: true, pairs: i.pairs, error: String::new() },
        Err(e) => LinkedCheck { ok: false, pairs: 0, error: e },
    })
}

#[derive(Serialize)]
struct Suggestions {
    alternatives: Vec<memory::Alternative>,
    own_pairs: u32,
}

/// Past translations of a Source word (`key`: desktop GetSuggestionKey(plStrong)),
/// from this project and the linked projects (`linked`: readable paths).
#[tauri::command(async)]
fn memory_suggestions(
    state: State<AppState>,
    key: String,
    linked: Vec<String>,
    include_work1: Option<bool>,
    include_work2: Option<bool>,
) -> Result<Suggestions, String> {
    let filter = memory::WorkFilter::new(include_work1.unwrap_or(true), include_work2.unwrap_or(true));
    let own = memory::index_for_filtered(&current_path(&state)?, filter)?;
    let others: Vec<std::sync::Arc<memory::Index>> = linked
        .iter()
        .filter_map(|p| memory::index_for_filtered(Path::new(p), filter).ok())
        .collect();
    Ok(Suggestions { alternatives: memory::alternatives(&own, &others, &key.to_lowercase()), own_pairs: own.pairs })
}

#[derive(Serialize)]
struct TmImportResult {
    path: String,
    name: String,
    pairs: u32,
    has_asp: bool,
    asp: Option<serde_json::Value>,
}

#[tauri::command(async)]
fn tm_bundle_export(
    app: AppHandle,
    state: State<AppState>,
    linked: Vec<String>,
    include_linked: bool,
    asp_json: String,
    include_work1: Option<bool>,
    include_work2: Option<bool>,
) -> Result<(String, String, u32), String> {
    let cur = current_path(&state)?;
    let filter = memory::WorkFilter::new(include_work1.unwrap_or(true), include_work2.unwrap_or(true));
    let own = memory::index_for_filtered(&cur, filter)?;
    let others: Vec<std::sync::Arc<memory::Index>> = if include_linked {
        linked.iter().filter_map(|p| memory::index_for_filtered(Path::new(p), filter).ok()).collect()
    } else {
        Vec::new()
    };
    let snap = memory::Index::export_snapshot(&own, &others);
    let pairs = snap.pairs;
    let stem = cur
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("project")
        .chars()
        .filter(|c| c.is_alphanumeric() || "._-".contains(*c))
        .collect::<String>();
    let safe_stem = if stem.is_empty() { "project".to_string() } else { stem };
    let asp: Option<serde_json::Value> = if asp_json.trim().is_empty() {
        None
    } else {
        Some(serde_json::from_str(&asp_json).map_err(|e| format!("Invalid ASP engine JSON: {}", e))?)
    };
    let bundle = memory::TmAspBundle {
        format: "tbm-tm-asp-v1".to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        project: safe_stem.clone(),
        exported_at: now_stamp(),
        tm: snap,
        asp,
    };
    let filename = format!("{}-tm-asp.tbmtm.json", safe_stem);
    let dir = app_dir(&app, "exports")?;
    let out_path = dir.join(&filename);
    let body = serde_json::to_string_pretty(&bundle).map_err(|e| e.to_string())?;
    fs::write(&out_path, body).map_err(|e| format!("Cannot write TM bundle: {}", e))?;
    Ok((out_path.to_string_lossy().to_string(), filename, pairs))
}

#[tauri::command(async)]
fn tm_bundle_import(app: AppHandle, name: String, content: String) -> Result<TmImportResult, String> {
    let bundle: memory::TmAspBundle =
        serde_json::from_str(&content).map_err(|e| format!("Not a valid .tbmtm.json bundle: {}", e))?;
    if !bundle.format.starts_with("tbm-tm-asp") && bundle.tm.counts.is_empty() && bundle.asp.is_none() {
        return Err("This JSON file does not contain TBM Translation Memory or ASP engine data.".into());
    }
    let safe: String = name
        .chars()
        .filter(|c| c.is_alphanumeric() || " ._-".contains(*c))
        .collect();
    let stem = safe
        .trim()
        .trim_end_matches(".json")
        .trim_end_matches(".tbmtm")
        .trim();
    let safe_stem = if stem.is_empty() { "imported-tm" } else { stem };
    let dir = app_dir(&app, "tm_bundles")?;
    let dest = dir.join(format!("{}-{}.tbmtm.json", now_stamp(), safe_stem));
    let normalized = serde_json::to_string_pretty(&bundle).map_err(|e| e.to_string())?;
    fs::write(&dest, normalized).map_err(|e| format!("Cannot save imported TM bundle: {}", e))?;
    let idx = memory::index_for(&dest)?;
    let has_asp = bundle.asp.is_some();
    Ok(TmImportResult {
        path: dest.to_string_lossy().to_string(),
        name: if safe.trim().is_empty() { format!("{}.tbmtm.json", safe_stem) } else { safe.trim().to_string() },
        pairs: idx.pairs,
        has_asp,
        asp: bundle.asp,
    })
}

#[tauri::command(async)]
fn tm_export_theword_dict(
    app: AppHandle,
    state: State<AppState>,
    linked: Vec<String>,
    include_linked: bool,
    include_work1: Option<bool>,
    include_work2: Option<bool>,
) -> Result<(String, String, u32, u32), String> {
    let cur = current_path(&state)?;
    let filter = memory::WorkFilter::new(include_work1.unwrap_or(true), include_work2.unwrap_or(true));
    let linked_paths: Vec<PathBuf> = if include_linked {
        linked.iter().map(PathBuf::from).collect()
    } else {
        Vec::new()
    };
    let stem = cur
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("project")
        .chars()
        .filter(|c| c.is_alphanumeric() || "._-".contains(*c))
        .collect::<String>();
    let safe_stem = if stem.is_empty() { "project".to_string() } else { stem };
    let filename = format!("{}-grc-awt-analytical.dct.twm", safe_stem);
    let dir = app_dir(&app, "exports")?;
    let out_path = dir.join(&filename);
    let module_id = format!("tbm_grc_awt_{}", safe_stem.to_lowercase());
    let stamp = now_stamp();
    let date_stamp = stamp.get(0..10).unwrap_or(&stamp);
    let (topics, links) =
        memory::export_greek_awt_dictionary_filtered(&cur, &linked_paths, &out_path, &module_id, date_stamp, filter)?;
    Ok((out_path.to_string_lossy().to_string(), filename, topics, links))
}

// ---- theWord commentaries in the Dig tab ----

#[derive(Serialize)]
struct CmtInfo {
    path: String,
    title: String,
    abbrev: String,
}

fn cmt_describe(path: &Path) -> Result<CmtInfo, String> {
    let c = dict::open_dictionary(path)?;
    let n: i64 = c
        .query_row("SELECT count(*) FROM bible_refs", [], |r| r.get(0))
        .map_err(|_| "This file is not a theWord commentary (.cmt.twm): it has no verse index.".to_string())?;
    if n == 0 {
        return Err("This commentary has no entries.".into());
    }
    let cfg = |k: &str| -> String {
        c.query_row("SELECT value FROM config WHERE name = ?1", params![k], |r| r.get::<_, Option<String>>(0)).ok().flatten().unwrap_or_default()
    };
    Ok(CmtInfo { path: path.to_string_lossy().to_string(), title: cfg("title"), abbrev: cfg("abbrev") })
}

/// Keeps a chosen commentary in the app's own folder (a .zip or .gz is unpacked).
#[tauri::command(async)]
fn cmt_open(app: AppHandle, name: String, from: String) -> Result<CmtInfo, String> {
    let dir = app_dir(&app, "commentaries")?.join(now_stamp());
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe: String = name.chars().filter(|c| c.is_alphanumeric() || " ._-".contains(*c)).collect();
    let low = safe.to_lowercase();
    let to = if low.ends_with(".zip") {
        let out = dir.join(low.trim_end_matches(".zip").to_string());
        dict::extract_twm_from_zip(Path::new(&from), &out)?;
        out
    } else if low.ends_with(".gz") {
        let out = dir.join(safe.trim_end_matches(".gz").trim_end_matches(".GZ").to_string());
        let f = fs::File::open(&from).map_err(|e| e.to_string())?;
        let mut d = flate2::read::GzDecoder::new(f);
        let mut w = fs::File::create(&out).map_err(|e| e.to_string())?;
        std::io::copy(&mut d, &mut w).map_err(|e| e.to_string())?;
        out
    } else {
        let out = dir.join(if safe.is_empty() { "commentary.cmt.twm".to_string() } else { safe });
        fs::copy(&from, &out).map_err(|e| e.to_string())?;
        out
    };
    match cmt_describe(&to) {
        Ok(i) => Ok(i),
        Err(e) => {
            let _ = fs::remove_dir_all(&dir);
            Err(e)
        }
    }
}

#[tauri::command(async)]
fn cmt_load(path: String) -> Result<CmtInfo, String> {
    cmt_describe(Path::new(&path))
}

#[derive(Serialize)]
struct CmtEntry {
    label: String,
    level: String,
    paras: Vec<dict::DictPara>,
}

/// The entries of a commentary for a verse (or range): verse notes first, then
/// notes on a passage that takes it in, then notes on the whole chapter.
#[tauri::command(async)]
fn cmt_entries(path: String, book: i32, chapter: i32, verse: i32, verse_end: i32) -> Result<Vec<CmtEntry>, String> {
    let c = dict::open_dictionary(Path::new(&path))?;
    let mut st = c
        .prepare("SELECT topic_id, coalesce(ci,0), coalesce(fvi,0), coalesce(tvi,0) FROM bible_refs WHERE bi = ?1 AND (ci = ?2 OR ci = 0)")
        .map_err(|e| e.to_string())?;
    let rows: Vec<(i64, i32, i32, i32)> = st
        .query_map(params![book, chapter], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    let ve = verse_end.max(verse);
    let mut hits: Vec<(u8, i32, i32, i64, i32, i32)> = Vec::new();
    for (id, ci, f, t) in rows {
        let t = t.max(f);
        let (rank, label) = if ci == 0 {
            continue;
        } else if f == 0 {
            (2u8, 0)
        } else if f <= ve && t >= verse {
            (if f == t { 0 } else { 1 }, f)
        } else {
            continue;
        };
        hits.push((rank, label, t - f, id, f, t));
    }
    hits.sort();
    hits.dedup_by_key(|h| h.3);
    let name = tree_book_name(book);
    Ok(hits
        .into_iter()
        .take(40)
        .map(|(rank, _, _, id, f, t)| CmtEntry {
            label: match rank {
                2 => format!("{} {}", name, chapter),
                _ if f == t => format!("{} {}:{}", name, chapter, f),
                _ => format!("{} {}:{}-{}", name, chapter, f, t),
            },
            level: ["verse", "passage", "chapter"][rank as usize].to_string(),
            paras: dict::topic_paragraphs(&c, id),
        })
        .collect())
}

// ---- Project change log (desktop Project change log) ----

#[tauri::command(async)]
fn change_log_list(state: State<AppState>) -> Result<Vec<chlog::Entry>, String> {
    let conn = open_conn(&state)?;
    chlog::list(&conn)
}

#[tauri::command(async)]
fn change_log_add_note(state: State<AppState>, text: String) -> Result<(), String> {
    let conn = open_conn(&state)?;
    chlog::add_note(&conn, &text)
}

/// The entries with these ids (all when empty) as a text report or CSV file.
#[tauri::command(async)]
fn change_log_export(app: AppHandle, state: State<AppState>, ids: Vec<i64>, format: String) -> Result<(String, String), String> {
    let conn = open_conn(&state)?;
    let all = chlog::list(&conn)?;
    let entries: Vec<chlog::Entry> = if ids.is_empty() { all } else { all.into_iter().filter(|e| ids.contains(&e.id)).collect() };
    let title = state.project_name.lock().map_err(|_| "lock poisoned".to_string())?.clone();
    let path = current_path(&state)?;
    let stamp = now_stamp();
    let exported = format!("{} UTC", stamp.replace('_', " "));
    let base = path.file_stem().and_then(|s| s.to_str()).unwrap_or("project").to_string();
    let csv = format == "csv";
    let name = format!("{}_changelog_{}.{}", base, stamp, if csv { "csv" } else { "txt" });
    let body = if csv { chlog::format_csv(&entries) } else { chlog::format_text(&title, &path.to_string_lossy(), &exported, &entries) };
    let out = app_dir(&app, "exports")?.join(&name);
    fs::write(&out, body).map_err(|e| e.to_string())?;
    Ok((out.to_string_lossy().to_string(), name))
}

/// The order of the four Bible panels, as the desktop keeps it in the project
/// ("layout.panel_order": four slot numbers 0-3, each once; 0 Source, 1 Work
/// Text 1, 2 Work Text 2 (or Reference 1), 3 Reference 2).
#[tauri::command(async)]
fn get_panel_order(state: State<AppState>) -> Result<String, String> {
    let conn = open_conn(&state)?;
    let raw = read_info(&conn, "layout.panel_order");
    Ok(clean_panel_order(&raw).unwrap_or_else(|| "0,1,2,3".to_string()))
}

/// Where the word details sit: "auto", "dock" (bar at the bottom), "top" (above all panels) or "after:N"
/// (right under the panel of slot N). Kept in the project, per layout.
#[tauri::command(async)]
fn get_details_pos(state: State<AppState>) -> Result<String, String> {
    let conn = open_conn(&state)?;
    let raw = read_info(&conn, "mobile.details_pos");
    Ok(clean_details_pos(&raw))
}

#[tauri::command(async)]
fn set_details_pos(state: State<AppState>, pos: String) -> Result<(), String> {
    let conn = open_conn(&state)?;
    write_info(&conn, "mobile.details_pos", &clean_details_pos(&pos))
}

fn clean_details_pos(raw: &str) -> String {
    let t = raw.trim();
    if t == "dock" || t == "top" {
        return t.to_string();
    }
    if let Some(n) = t.strip_prefix("after:") {
        if let Ok(n) = n.parse::<u8>() {
            if n <= 3 {
                return format!("after:{}", n);
            }
        }
    }
    "auto".to_string()
}

#[tauri::command(async)]
fn set_panel_order(state: State<AppState>, order: String) -> Result<(), String> {
    let order = clean_panel_order(&order).ok_or_else(|| "The panel order must list the slots 0 to 3 once each.".to_string())?;
    let conn = open_conn(&state)?;
    write_info(&conn, "layout.panel_order", &order)
}

/// "2,0,1,3" when the text holds the four slots 0-3 exactly once, else None.
fn clean_panel_order(raw: &str) -> Option<String> {
    let parts: Vec<i32> = raw.split(',').filter_map(|p| p.trim().parse::<i32>().ok()).collect();
    let mut seen = [false; 4];
    if raw.split(',').count() != 4 || parts.len() != 4 {
        return None;
    }
    for p in &parts {
        if !(0..4).contains(p) || seen[*p as usize] {
            return None;
        }
        seen[*p as usize] = true;
    }
    Some(parts.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(","))
}

/// Opens a project file. When `in_place` is true (or opening a known path directly),
/// works directly on `source_path`; otherwise copies the picked cache file into the
/// app's own projects folder first.
#[tauri::command(async)]
fn open_project_file(
    app: AppHandle,
    state: State<AppState>,
    source_path: String,
    display_name: Option<String>,
    remove_source: Option<bool>,
    in_place: Option<bool>,
) -> Result<ProjectSummary, String> {
    let src = PathBuf::from(&source_path);
    if !src.is_file() {
        return Err(format!("File not found: {}", source_path));
    }
    let file_name = display_name
        .as_deref()
        .and_then(|n| Path::new(n).file_name())
        .or_else(|| src.file_name())
        .and_then(|s| s.to_str())
        .unwrap_or("project.tbm")
        .to_string();
    if in_place.unwrap_or(false) || !remove_source.unwrap_or(false) {
        return activate(&app, &state, &src, &file_name, String::new());
    }
    let dest = app_dir(&app, "projects")?.join(&file_name);
    let mut backup = String::new();
    if src != dest {
        if dest.exists() && !same_file_contents(&src, &dest) {
            backup = keep_phone_copy(&app, &dest)?;
        }
        fs::copy(&src, &dest).map_err(|e| format!("Failed to copy project: {}", e))?;
        if remove_source.unwrap_or(false) {
            let _ = fs::remove_file(&src);
        }
    }
    activate(&app, &state, &dest, &file_name, backup)
}

/// Fallback for small files when the Android picker is not available.
#[tauri::command(async)]
fn import_project_bytes(
    app: AppHandle,
    state: State<AppState>,
    file_name: String,
    bytes_b64: String,
) -> Result<ProjectSummary, String> {
    let raw = base64::engine::general_purpose::STANDARD
        .decode(bytes_b64.trim())
        .map_err(|e| format!("Invalid base64 payload: {}", e))?;
    let clean_name = Path::new(&file_name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("project.tbm")
        .to_string();
    let dest = app_dir(&app, "projects")?.join(&clean_name);
    let mut backup = String::new();
    if dest.exists() && fs::read(&dest).ok().as_deref() != Some(raw.as_slice()) {
        backup = keep_phone_copy(&app, &dest)?;
    }
    fs::write(&dest, &raw).map_err(|e| format!("Failed to save project: {}", e))?;
    activate(&app, &state, &dest, &clean_name, backup)
}

#[tauri::command(async)]
fn list_recent_projects(app: AppHandle) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for p in read_recent_paths(&app) {
        if Path::new(&p).is_file() && !out.contains(&p) {
            out.push(p);
        }
    }
    let dir = app_dir(&app, "projects")?;
    let mut app_files = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let p = entry.path();
        if p.is_file() {
            if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                let low = name.to_lowercase();
                if low.ends_with(".tbm") || low.ends_with(".bib") {
                    app_files.push(p.to_string_lossy().to_string());
                }
            }
        }
    }
    app_files.sort_by_key(|p| std::cmp::Reverse(fs::metadata(p).and_then(|m| m.modified()).ok()));
    for p in app_files {
        if !out.contains(&p) {
            out.push(p);
        }
    }
    Ok(out)
}

fn chapter_rows(conn: &Connection, book_id: i32, chapter: i32, cols: &str) -> Result<Vec<(i32, Vec<String>, i32, String)>, String> {
    let sql = format!(
        "SELECT pare_id, pare_situacao, {} FROM pares WHERE pare_id LIKE ?1",
        cols
    );
    let ncols = cols.split(',').count();
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![format!("{},{},%", book_id, chapter)], |r| {
            let id: String = r.get(0)?;
            let st: i32 = r.get::<_, Option<i32>>(1)?.unwrap_or(0);
            let mut texts = Vec::with_capacity(ncols);
            for i in 0..ncols {
                texts.push(r.get::<_, Option<String>>(2 + i)?.unwrap_or_default());
            }
            Ok((id, st, texts))
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows.flatten() {
        if let Some((b, c, v)) = parse_ref(&row.0) {
            if b == book_id && c == chapter {
                out.push((v, row.2, row.1, row.0));
            }
        }
    }
    out.sort_by_key(|x| x.0);
    Ok(out)
}

#[tauri::command(async)]
fn list_chapter_verses(state: State<AppState>, book_id: i32, chapter: i32) -> Result<Vec<VerseSummaryItem>, String> {
    let conn = open_conn(&state)?;
    let ctx = read_context(&conn);
    Ok(chapter_rows(&conn, book_id, chapter, "pare_id")?
        .into_iter()
        .map(|(v, _, st, id)| VerseSummaryItem {
            pare_id: id,
            verse: v,
            label: verse_label(&ctx.versification, book_id, chapter, v),
            status: st,
        })
        .collect())
}

#[tauri::command(async)]
fn get_verse(state: State<AppState>, pare_id: String) -> Result<VerseData, String> {
    let conn = open_conn(&state)?;
    let ctx = read_context(&conn);
    let (b, c, v) = parse_ref(&pare_id).ok_or_else(|| format!("Bad verse reference {}", pare_id))?;
    let has_pairs2 = conn
        .prepare("SELECT pare_pares2 FROM pares LIMIT 0")
        .is_ok();
    let has_status2 = conn
        .prepare("SELECT pare_situacao2 FROM pares LIMIT 0")
        .is_ok();
    let sql = format!(
        "SELECT pare_texto_origem, pare_texto_destino, pare_texto_consulta1, pare_texto_consulta2, pare_pares, pare_situacao, pare_comentarios, {}, {} FROM pares WHERE pare_id = ?1",
        if has_pairs2 { "pare_pares2" } else { "NULL" },
        if has_status2 { "pare_situacao2" } else { "NULL" }
    );
    let row = conn
        .query_row(
            &sql,
            params![pare_id],
            |r| {
                Ok(VerseData {
                    pare_id: pare_id.clone(),
                    book_name: display_book_name(&ctx.versification, b),
                    chapter_label: chapter_label(&ctx.versification, b, c),
                    label: verse_label(&ctx.versification, b, c, v),
                    source: r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                    work_text: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    ref1: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    ref2: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    pairs: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                    pairs2: r.get::<_, Option<String>>(7)?.unwrap_or_default(),
                    status: r.get::<_, Option<i32>>(5)?.unwrap_or(0),
                    status2: r.get::<_, Option<i32>>(8)?.unwrap_or(0),
                    comments: r.get::<_, Option<String>>(6)?.unwrap_or_default(),
                    work2_enabled: ctx.work2_enabled,
                    active_work: ctx.active_work,
                    tokenizer_version: ctx.tokenizer_version,
                })
            },
        )
        .map_err(|e| e.to_string())?;
    let _ = write_info(&conn, KEY_MOBILE_LAST_VERSE, &pare_id);
    Ok(row)
}

/// Saves the Work Text. The word links are saved in the same step: the app
/// renumbers them for the new text, because a link points at the n-th piece
/// of the verse and editing the text moves the pieces.
#[tauri::command(async)]
fn save_verse_text(state: State<AppState>, pare_id: String, work_text: String, pairs: Option<String>, other: Option<bool>) -> Result<(), String> {
    let mut conn = open_conn(&state)?;
    // `other`: the Work Text not being worked on (desktop: Destination 2),
    // kept in pare_texto_consulta1 with its links in pare_pares2.
    let other = other.unwrap_or(false) && read_context(&conn).work2_enabled;
    let (col, pcol, field) = if other {
        ("pare_texto_consulta1", "pare_pares2", "Other Work text")
    } else {
        ("pare_texto_destino", "pare_pares", "Work text")
    };
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let old: String = tx
        .query_row(&format!("SELECT {} FROM pares WHERE pare_id = ?1", col), params![pare_id], |r| {
            r.get::<_, Option<String>>(0)
        })
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    if old == work_text {
        return Ok(());
    }
    match &pairs {
        Some(p) => tx.execute(
            &format!("UPDATE pares SET {} = ?1, {} = ?2 WHERE pare_id = ?3", col, pcol),
            params![work_text, p, pare_id],
        ),
        None => tx.execute(
            &format!("UPDATE pares SET {} = ?1 WHERE pare_id = ?2", col),
            params![work_text, pare_id],
        ),
    }
    .map_err(|e| e.to_string())?;
    record_change(&tx, &pare_id, field, &old, &work_text)?;
    tx.commit().map_err(|e| e.to_string())?;
    if let Ok(path) = current_path(&state) {
        memory::refresh_verse(&path, &conn, &pare_id);
    }
    Ok(())
}

#[tauri::command(async)]
fn save_verse_pairs(state: State<AppState>, pare_id: String, pairs: String, status: Option<i32>, other: Option<bool>) -> Result<(), String> {
    let conn = open_conn(&state)?;
    let other = other.unwrap_or(false) && read_context(&conn).work2_enabled;
    let (pcol, scol) = if other { ("pare_pares2", "pare_situacao2") } else { ("pare_pares", "pare_situacao") };
    match status {
        Some(st) => conn.execute(
            &format!("UPDATE pares SET {} = ?1, {} = ?2 WHERE pare_id = ?3", pcol, scol),
            params![pairs, st, pare_id],
        ),
        None => conn.execute(&format!("UPDATE pares SET {} = ?1 WHERE pare_id = ?2", pcol), params![pairs, pare_id]),
    }
    .map_err(|e| e.to_string())?;
    if let Ok(path) = current_path(&state) {
        memory::refresh_verse(&path, &conn, &pare_id);
    }
    Ok(())
}

#[tauri::command(async)]
fn set_verse_status(state: State<AppState>, pare_id: String, status: i32, other: Option<bool>) -> Result<(), String> {
    let conn = open_conn(&state)?;
    let other = other.unwrap_or(false) && read_context(&conn).work2_enabled;
    let scol = if other { "pare_situacao2" } else { "pare_situacao" };
    conn.execute(&format!("UPDATE pares SET {} = ?1 WHERE pare_id = ?2", scol), params![status, pare_id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command(async)]
fn save_verse_comments(state: State<AppState>, pare_id: String, comments: String) -> Result<(), String> {
    let mut conn = open_conn(&state)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let old: String = tx
        .query_row("SELECT pare_comentarios FROM pares WHERE pare_id = ?1", params![pare_id], |r| {
            r.get::<_, Option<String>>(0)
        })
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    if old == comments {
        return Ok(());
    }
    tx.execute("UPDATE pares SET pare_comentarios = ?1 WHERE pare_id = ?2", params![comments, pare_id])
        .map_err(|e| e.to_string())?;
    record_change(&tx, &pare_id, "Comments", &old, &comments)?;
    tx.commit().map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn get_chapter_view(state: State<AppState>, book_id: i32, chapter: i32, panel: String) -> Result<Vec<ChapterLine>, String> {
    let conn = open_conn(&state)?;
    let ctx = read_context(&conn);
    let col = match panel.as_str() {
        "source" => "pare_texto_origem",
        "ref1" => "pare_texto_consulta1",
        "ref2" => "pare_texto_consulta2",
        _ => "pare_texto_destino",
    };
    Ok(chapter_rows(&conn, book_id, chapter, &format!("{}, pare_texto_origem, pare_pares", col))?
        .into_iter()
        .map(|(v, mut texts, st, id)| ChapterLine {
            pare_id: id,
            label: verse_label(&ctx.versification, book_id, chapter, v),
            pairs: texts.pop().unwrap_or_default(),
            source: texts.pop().unwrap_or_default(),
            text: texts.pop().unwrap_or_default(),
            status: st,
        })
        .collect())
}

fn stamped_name(name: &str) -> String {
    let p = Path::new(name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("project");
    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("tbm");
    format!("{}_{}UTC.{}", stem, now_stamp(), ext)
}

#[tauri::command(async)]
fn prepare_export_project(app: AppHandle, state: State<AppState>) -> Result<(String, String), String> {
    let src = current_path(&state)?;
    let name = state.project_name.lock().map_err(|_| "lock poisoned".to_string())?.clone();
    let out_name = stamped_name(&name);
    let out = app_dir(&app, "exports")?.join(&out_name);
    {
        // Make sure everything is written into the main file before copying.
        let conn = Connection::open(&src).map_err(|e| e.to_string())?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    fs::copy(&src, &out).map_err(|e| e.to_string())?;
    Ok((out.to_string_lossy().to_string(), out_name))
}

/// Export of the whole project or chosen books, as USFM (a zip, one file per
/// book) or as a theWord module (.ont/.ot/.nt, chosen books filled in).
#[tauri::command(async)]
fn export_project(app: AppHandle, state: State<AppState>, format: String, books: Vec<i32>) -> Result<(String, String), String> {
    let conn = open_conn(&state)?;
    let name = state.project_name.lock().map_err(|_| "lock poisoned".to_string())?.clone();
    let stem = Path::new(&name).file_stem().and_then(|s| s.to_str()).unwrap_or("project").to_string();
    let saved = read_info(&conn, "github.base_filename");
    let base = clean_base_name(if saved.trim().is_empty() { &stem } else { saved.trim() });
    let built = publish::build_project(&conn, &|_| {})?;
    let part = if books.is_empty() { String::new() } else if books.len() == 1 { format!("_{}", usfm_code(books[0])) } else { "_books".to_string() };
    let (bytes, out_name) = if format == "usfm" {
        (publish::usfm_zip_bytes(&built, &base, &books)?, format!("{}{}_{}UTC.usfm.zip", base, part, now_stamp()))
    } else {
        let ext = publish::scope_extension(&built.scope);
        (publish::the_word_bytes_books(&built, &books), format!("{}{}_{}UTC{}", base, part, now_stamp(), ext))
    };
    let out = app_dir(&app, "exports")?.join(&out_name);
    fs::write(&out, bytes).map_err(|e| e.to_string())?;
    Ok((out.to_string_lossy().to_string(), out_name))
}

/// Closes the project (the front end shows the start screen again).
#[tauri::command]
fn close_project(state: State<AppState>) -> Result<(), String> {
    *state.db_path.lock().map_err(|_| "lock poisoned".to_string())? = None;
    state.project_name.lock().map_err(|_| "lock poisoned".to_string())?.clear();
    Ok(())
}

/// One book as USFM, with the printed verse numbers of the project's layout
/// (Brenton "\v 50a"), notes as \f, headings as \s1 and <CM> as \p.
#[tauri::command(async)]
fn export_usfm_book(app: AppHandle, state: State<AppState>, book_id: i32) -> Result<(String, String), String> {
    let conn = open_conn(&state)?;
    let ctx = read_context(&conn);
    let mut stmt = conn
        .prepare("SELECT pare_id, pare_texto_destino FROM pares WHERE pare_id LIKE ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![format!("{},%", book_id)], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?.unwrap_or_default()))
        })
        .map_err(|e| e.to_string())?;
    let mut by_chap: BTreeMap<i32, Vec<(i32, String)>> = BTreeMap::new();
    for row in rows.flatten() {
        if let Some((b, c, v)) = parse_ref(&row.0) {
            if b == book_id {
                by_chap.entry(c).or_default().push((v, row.1));
            }
        }
    }
    let code = usfm_code(book_id);
    let bname = display_book_name(&ctx.versification, book_id);
    let mut usfm = format!("\\id {}\n\\usfm 3.0\n\\h {}\n\\toc1 {}\n\\mt1 {}\n", code, bname, bname, bname);
    for (chap, mut verses) in by_chap {
        verses.sort_by_key(|x| x.0);
        if chap == 0 {
            // Sirach prologue: introduction paragraphs before chapter 1.
            for (_, raw) in verses {
                let (_, body) = verse_to_usfm(&raw);
                if !body.is_empty() {
                    usfm.push_str(&format!("\\ip {}\n", body.replace("\n\\p\n", "\n\\ip ")));
                }
            }
            continue;
        }
        usfm.push_str(&format!("\\c {}\n\\p\n", chap));
        for (v, raw) in verses {
            let (headings, body) = verse_to_usfm(&raw);
            for h in headings {
                usfm.push_str(&format!("\\s1 {}\n\\p\n", h));
            }
            if !body.is_empty() {
                usfm.push_str(&format!(
                    "\\v {} {}\n",
                    verse_label(&ctx.versification, book_id, chap, v),
                    body
                ));
            }
        }
    }
    let file_name = format!("{:02}_{}_{}UTC.usfm", book_id, code, now_stamp());
    let out = app_dir(&app, "exports")?.join(&file_name);
    fs::write(&out, usfm).map_err(|e| e.to_string())?;
    Ok((out.to_string_lossy().to_string(), file_name))
}

/// Moves settings written by TBM for Android 0.1.0-0.1.6 to the desktop's keys,
/// and the access token out of the project file into the phone's private
/// storage (a token inside the .tbm went along with every exported copy).
fn migrate_old_github_settings(app: &AppHandle, conn: &Connection) -> Result<(), String> {
    let old = |k: &str| read_info(conn, k).trim().to_string();
    let token = old("github.mobile_token");
    if !token.is_empty() && read_token(app).is_empty() {
        write_token(app, &token)?;
    }
    let (owner, repo) = (old("github.owner"), old("github.name"));
    if read_info(conn, KEY_GH_REPO_URL).trim().is_empty() && !owner.is_empty() && !repo.is_empty() {
        write_info(conn, KEY_GH_REPO_URL, &format!("https://github.com/{}/{}", owner, repo))?;
    }
    let branch = old("github.branch");
    if read_info(conn, KEY_GH_BOOK_BRANCH).trim().is_empty() && !branch.is_empty() {
        write_info(conn, KEY_GH_BOOK_BRANCH, &branch)?;
    }
    let folder = old("github.folder");
    if read_info(conn, KEY_GH_BOOK_FOLDER).trim().is_empty() && !folder.is_empty() {
        write_info(conn, KEY_GH_BOOK_FOLDER, &folder)?;
    }
    for k in OLD_GH_KEYS {
        delete_info(conn, k)?;
    }
    Ok(())
}

/// The settings key of a Work Text: the one being worked on keeps the
/// desktop's key, the other one keeps it with ".inactive" (desktop
/// destination_slots), so each Work Text has its own GitHub settings.
fn slot_key(key: &str, other: bool) -> String {
    if other {
        format!("{}.inactive", key)
    } else {
        key.to_string()
    }
}

fn is_other(conn: &Connection, other: Option<bool>) -> bool {
    other.unwrap_or(false) && read_context(conn).work2_enabled
}

/// A copy of the project with the other Work Text in front, so the commit and
/// publish code (which reads the Work Text being worked on, as the desktop's
/// does) builds the other one. Settings changed in the copy are put back.
fn other_slot_view(app: &AppHandle, state: &State<AppState>) -> Result<Connection, String> {
    let path = current_path(state)?;
    let tmp = app_dir(app, "slotview")?.join("other-work-text.tbm");
    let _ = fs::remove_file(&tmp);
    fs::copy(&path, &tmp).map_err(|e| format!("Could not prepare the other Work Text: {}", e))?;
    let mut conn = Connection::open(&tmp).map_err(|e| e.to_string())?;
    tbm::switch_active_destination(&mut conn)?;
    Ok(conn)
}

fn copy_back_slot_settings(real: &Connection, view: &Connection) -> Result<(), String> {
    for (active, inactive) in destination_slot_key_pairs() {
        if !(active.starts_with("github.") || active.starts_with("opcoes.exportar") || active == "export.dest.tagged") {
            continue;
        }
        let v = read_info(view, &active);
        if v != read_info(real, &inactive) {
            write_info(real, &inactive, &v)?;
        }
    }
    Ok(())
}

#[tauri::command(async)]
fn get_github_config(app: AppHandle, state: State<AppState>, other: Option<bool>) -> Result<GitHubConfig, String> {
    let conn = open_conn(&state)?;
    migrate_old_github_settings(&app, &conn)?;
    let o = is_other(&conn, other);
    let mut branch = read_info(&conn, &slot_key(KEY_GH_BOOK_BRANCH, o)).trim().to_string();
    if branch.is_empty() {
        branch = read_info(&conn, &slot_key(KEY_GH_BRANCH_NAME, o)).trim().to_string();
    }
    Ok(GitHubConfig {
        repo_url: read_info(&conn, &slot_key(KEY_GH_REPO_URL, o)).trim().to_string(),
        branch,
        folder: read_info(&conn, &slot_key(KEY_GH_BOOK_FOLDER, o)).trim().to_string(),
        token: read_token(&app),
        auto_commit: publish_flag(&conn, &slot_key(KEY_GH_AUTO_COMMIT, o), false),
        chapter_patch: publish_flag(&conn, &slot_key(KEY_GH_CHAPTER_PATCH, o), false),
        patch_folder: patch_folder(&conn, o),
    })
}

#[tauri::command(async)]
fn save_github_config(app: AppHandle, state: State<AppState>, cfg: GitHubConfig, other: Option<bool>) -> Result<(), String> {
    let conn = open_conn(&state)?;
    let o = is_other(&conn, other);
    let url = cfg.repo_url.trim();
    let url = if url.is_empty() {
        String::new()
    } else {
        let (o, r) = parse_owner_repo(url)
            .ok_or_else(|| "Repository: use https://github.com/OWNER/REPO or OWNER/REPO".to_string())?;
        format!("https://github.com/{}/{}", o, r)
    };
    write_info(&conn, &slot_key(KEY_GH_REPO_URL, o), &url)?;
    write_info(&conn, &slot_key(KEY_GH_BOOK_BRANCH, o), cfg.branch.trim())?;
    write_info(&conn, &slot_key(KEY_GH_BOOK_FOLDER, o), cfg.folder.trim())?;
    write_info(&conn, &slot_key(KEY_GH_AUTO_COMMIT, o), if cfg.auto_commit { "1" } else { "0" })?;
    write_info(&conn, &slot_key(KEY_GH_CHAPTER_PATCH, o), if cfg.chapter_patch { "1" } else { "0" })?;
    write_info(&conn, &slot_key(KEY_GH_PATCH_FOLDER, o), cfg.patch_folder.trim().trim_matches('/'))?;
    write_token(&app, &cfg.token)
}

const KEY_GH_AUTO_COMMIT: &str = "github.auto_commit_on_verse_change";
const KEY_GH_CHAPTER_PATCH: &str = "github.chapter_patch_on_finish";
const KEY_GH_PATCH_FOLDER: &str = "github.chapter_patch_folder";

fn patch_folder(conn: &Connection, other: bool) -> String {
    let f = read_info(conn, &slot_key(KEY_GH_PATCH_FOLDER, other)).trim().trim_matches('/').to_string();
    if f.is_empty() { "patch".to_string() } else { f }
}

/// The desktop's "Auto-commit verse to GitHub on verse change" switch (per Work Text).
#[tauri::command(async)]
fn set_auto_commit(state: State<AppState>, on: bool, other: Option<bool>) -> Result<(), String> {
    let conn = open_conn(&state)?;
    let o = is_other(&conn, other);
    if on && parse_owner_repo(&read_info(&conn, &slot_key(KEY_GH_REPO_URL, o))).is_none() {
        return Err("This project is not linked to a GitHub repository yet. Save the repository in GitHub settings first.".to_string());
    }
    write_info(&conn, &slot_key(KEY_GH_AUTO_COMMIT, o), if on { "1" } else { "0" })
}

/// Commits only one verse (the desktop's CommitSingleVerseToGitHub): its line is merged into
/// the book file in the repo, every other line stays. Does nothing unless the switch is on.
#[tauri::command(async)]
fn github_commit_verse(app: AppHandle, state: State<AppState>, pare_id: String) -> Result<String, String> {
    let conn = open_conn(&state)?;
    migrate_old_github_settings(&app, &conn)?;
    if !publish_flag(&conn, KEY_GH_AUTO_COMMIT, false) {
        return Ok("off".to_string());
    }
    let ctx = read_context(&conn);
    let (book, chapter, row) = parse_ref(&pare_id).ok_or("Bad verse reference")?;
    let text: String = conn
        .query_row("SELECT pare_texto_destino FROM pares WHERE pare_id = ?1", params![pare_id], |r| r.get::<_, Option<String>>(0))
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    if text.trim().is_empty() {
        return Ok("empty".to_string());
    }
    let token = read_token(&app);
    let (owner, repo) = parse_owner_repo(&read_info(&conn, KEY_GH_REPO_URL)).ok_or("No GitHub repository is set.")?;
    if token.is_empty() {
        return Err("No GitHub token is set.".to_string());
    }
    let auth = format!("Bearer {}", token);
    let api = format!("https://api.github.com/repos/{}/{}", owner, repo);
    let mut branch = read_info(&conn, KEY_GH_BOOK_BRANCH).trim().to_string();
    if branch.is_empty() {
        branch = read_info(&conn, KEY_GH_BRANCH_NAME).trim().to_string();
    }
    if branch.is_empty() {
        let info = gh_get(&api, &auth)?.ok_or_else(|| format!("Repository {}/{} not found.", owner, repo))?;
        branch = info.get("default_branch").and_then(|v| v.as_str()).unwrap_or("main").to_string();
    }
    let line = book_verse_line(&ctx.versification, book, chapter, row, &text);
    let prefix = format!("{} {}:{} ", book_abbrev(&ctx.versification, book), chapter_label(&ctx.versification, book, chapter), verse_label(&ctx.versification, book, chapter, row));
    let mut order: Vec<String> = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT pare_id FROM pares WHERE pare_id LIKE ?1 ORDER BY rowid").map_err(|e| e.to_string())?;
        let ids = stmt.query_map(params![format!("{},%", book)], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        for id in ids {
            if let Some((b, c, v)) = parse_ref(&id.map_err(|e| e.to_string())?) {
                order.push(format!("{} {}:{} ", book_abbrev(&ctx.versification, b), chapter_label(&ctx.versification, b, c), verse_label(&ctx.versification, b, c, v)));
            }
        }
    }
    let path = book_repo_path(&read_info(&conn, KEY_GH_BOOK_FOLDER), &ctx.versification, book);
    let url = format!("{}/contents/{}", api, encode_path(&path));
    let existing = gh_get(&format!("{}?ref={}", url, encode_path(&branch)), &auth)?;
    let (mut sha, mut remote) = (None, String::new());
    if let Some(json) = existing {
        sha = json.get("sha").and_then(|s| s.as_str()).map(str::to_string);
        if let Some(b64) = json.get("content").and_then(|s| s.as_str()) {
            let clean: String = b64.chars().filter(|c| !c.is_whitespace()).collect();
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(clean) {
                remote = String::from_utf8_lossy(&bytes).to_string();
            }
        }
    }
    let merged = if remote.trim().is_empty() { format!("{}\n", line) } else { merge_verse_line(&remote, &order, &prefix, &line) };
    if sha.is_some() && merged == remote.replace("\r\n", "\n") {
        return Ok("No changes".to_string());
    }
    let label = format!("{} {}:{}", tree_book_name(book), chapter_label(&ctx.versification, book, chapter), verse_label(&ctx.versification, book, chapter, row));
    let mut payload = serde_json::json!({
        "message": format!("Update {}", label),
        "content": base64::engine::general_purpose::STANDARD.encode(merged.as_bytes()),
        "branch": branch,
    });
    if let Some(s) = sha {
        payload["sha"] = serde_json::json!(s);
    }
    match ureq::put(&url)
        .set("Authorization", &auth)
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", "TBM-for-Android")
        .send_json(payload)
    {
        Ok(_) => Ok(format!("Committed {}", label)),
        Err(ureq::Error::Status(code, _)) => Err(format!("HTTP {}", code)),
        Err(e) => Err(format!("Could not reach GitHub: {}", e)),
    }
}

fn gh_get(url: &str, auth: &str) -> Result<Option<serde_json::Value>, String> {
    match ureq::get(url)
        .set("Authorization", auth)
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", "TBM-for-Android")
        .call()
    {
        Ok(resp) => resp.into_json::<serde_json::Value>().map(Some).map_err(|e| e.to_string()),
        Err(ureq::Error::Status(404, _)) => Ok(None),
        Err(ureq::Error::Status(code, resp)) => Err(format!(
            "GitHub returned HTTP {}: {}",
            code,
            resp.into_string().unwrap_or_default().chars().take(300).collect::<String>()
        )),
        Err(e) => Err(format!("Could not reach GitHub: {}", e)),
    }
}

fn commit_book(conn: &Connection, token: &str, book_id: i32) -> Result<String, String> {
    let ctx = read_context(conn);
    let repo_url = read_info(conn, KEY_GH_REPO_URL);
    let (owner, repo) = parse_owner_repo(&repo_url)
        .ok_or_else(|| "Set the GitHub repository and token in GitHub settings first.".to_string())?;
    if token.is_empty() {
        return Err("Set the GitHub repository and token in GitHub settings first.".to_string());
    }
    let auth = format!("Bearer {}", token);
    let api = format!("https://api.github.com/repos/{}/{}", owner, repo);

    let mut branch = read_info(conn, KEY_GH_BOOK_BRANCH).trim().to_string();
    if branch.is_empty() {
        branch = read_info(conn, KEY_GH_BRANCH_NAME).trim().to_string();
    }
    if branch.is_empty() {
        let info = gh_get(&api, &auth)?.ok_or_else(|| format!("Repository {}/{} not found (or the token cannot see it).", owner, repo))?;
        branch = info.get("default_branch").and_then(|v| v.as_str()).unwrap_or("main").to_string();
    }

    let (text, count) = build_book_text(conn, &ctx, book_id)?;
    if count == 0 {
        return Err("No Work Text verses found in this book to commit.".to_string());
    }
    let path = book_repo_path(&read_info(conn, KEY_GH_BOOK_FOLDER), &ctx.versification, book_id);
    let url = format!("{}/contents/{}", api, encode_path(&path));
    let existing = gh_get(&format!("{}?ref={}", url, encode_path(&branch)), &auth)?;
    let mut sha = None;
    if let Some(json) = existing {
        sha = json.get("sha").and_then(|s| s.as_str()).map(str::to_string);
        if let Some(b64) = json.get("content").and_then(|s| s.as_str()) {
            let clean: String = b64.chars().filter(|c| !c.is_whitespace()).collect();
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(clean) {
                if String::from_utf8_lossy(&bytes).replace("\r\n", "\n") == text {
                    return Ok(format!("No changes: {} on {} already matches this book.", path, branch));
                }
            }
        }
    }
    let mut payload = serde_json::json!({
        "message": format!("Update {} from The Bible Maker for Android", tree_book_name(book_id)),
        "content": base64::engine::general_purpose::STANDARD.encode(text.as_bytes()),
        "branch": branch,
    });
    if let Some(s) = sha {
        payload["sha"] = serde_json::json!(s);
    }
    match ureq::put(&url)
        .set("Authorization", &auth)
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", "TBM-for-Android")
        .send_json(payload)
    {
        Ok(_) => Ok(format!("Committed {} ({} verses) to {}/{} ({})", path, count, owner, repo, branch)),
        Err(ureq::Error::Status(code, resp)) => Err(format!(
            "GitHub commit failed (HTTP {}): {}",
            code,
            resp.into_string().unwrap_or_default().chars().take(300).collect::<String>()
        )),
        Err(e) => Err(format!("Could not reach GitHub: {}", e)),
    }
}


// ---- patches (the desktop's Create patch / Apply patch) and chapter patches ----

#[tauri::command(async)]
fn patch_create(app: AppHandle, state: State<AppState>, chapters: Vec<String>) -> Result<(String, String), String> {
    let conn = open_conn(&state)?;
    let mut refs: Vec<String> = Vec::new();
    for ch in &chapters {
        let mut it = ch.split(',');
        if let (Some(Ok(b)), Some(Ok(c))) = (it.next().map(|x| x.trim().parse::<i32>()), it.next().map(|x| x.trim().parse::<i32>())) {
            refs.extend(patch::chapter_state(&conn, b, c)?.0);
        }
    }
    if refs.is_empty() {
        return Err("Choose at least one chapter.".to_string());
    }
    let p = patch::collect(&conn, &refs)?;
    let ctx = read_context(&conn);
    let base = if chapters.len() == 1 {
        let (b, c, _) = parse_ref(&format!("{},0", chapters[0].trim())).unwrap_or((0, 0, 0));
        let c = chapters[0].split(',').nth(1).and_then(|x| x.trim().parse::<i32>().ok()).unwrap_or(c);
        format!("{} {}", tree_book_name(b), chapter_label(&ctx.versification, b, c))
    } else {
        let name = state.project_name.lock().map_err(|_| "lock poisoned".to_string())?.clone();
        let stem = Path::new(&name).file_stem().and_then(|s| s.to_str()).unwrap_or("project").to_string();
        format!("{} patch", stem)
    };
    let out_name = stamped_name(&format!("{}.ibpatch", base));
    let out = app_dir(&app, "exports")?.join(&out_name);
    fs::write(&out, patch::to_bytes(&p)?).map_err(|e| e.to_string())?;
    texts::log_project_change(&conn, "Patch", &format!("Created patch ({} verse(s))", p.entries.len()), &out_name)?;
    Ok((out.to_string_lossy().to_string(), out_name))
}

#[derive(Serialize)]
struct PatchVerse {
    reference: String,
    label: String,
    kind: patch::Kind,
}

#[derive(Serialize)]
struct PatchChapter {
    key: String,
    name: String,
    verses: Vec<PatchVerse>,
}

#[derive(Serialize)]
struct PatchPreview {
    chapters: Vec<PatchChapter>,
    total: usize,
    new: usize,
    same: usize,
    missing: usize,
    has_catalog: bool,
    project_statuses: Vec<StatusDef>,
}

#[tauri::command(async)]
fn patch_read(state: State<AppState>, path: String) -> Result<PatchPreview, String> {
    let conn = open_conn(&state)?;
    let ctx = read_context(&conn);
    let p = patch::from_bytes(&fs::read(&path).map_err(|e| e.to_string())?)?;
    let mut chapters: Vec<PatchChapter> = Vec::new();
    let (mut n, mut s, mut m) = (0, 0, 0);
    for e in &p.entries {
        let kind = patch::kind_of(&conn, e);
        match kind {
            patch::Kind::New => n += 1,
            patch::Kind::Same => s += 1,
            patch::Kind::Missing => m += 1,
        }
        let (b, c, v) = parse_ref(&e.reference).unwrap_or((0, 0, 0));
        let key = format!("{},{}", b, c);
        if chapters.last().map_or(true, |x| x.key != key) {
            chapters.push(PatchChapter { key: key.clone(), name: format!("{} {}", tree_book_name(b), chapter_label(&ctx.versification, b, c)), verses: Vec::new() });
        }
        if let Some(ch) = chapters.last_mut() {
            ch.verses.push(PatchVerse { reference: e.reference.clone(), label: verse_label(&ctx.versification, b, c, v), kind });
        }
    }
    Ok(PatchPreview { chapters, total: p.entries.len(), new: n, same: s, missing: m, has_catalog: !p.catalog.is_empty(), project_statuses: read_statuses(&conn) })
}

#[tauri::command(async)]
fn patch_status_plan(state: State<AppState>, path: String, refs: Vec<String>) -> Result<Vec<patch::StatusPlan>, String> {
    let conn = open_conn(&state)?;
    let p = patch::from_bytes(&fs::read(&path).map_err(|e| e.to_string())?)?;
    let sel: std::collections::HashSet<String> = refs.into_iter().collect();
    Ok(patch::status_plan(&conn, &p, Some(&sel)))
}

#[tauri::command(async)]
fn patch_apply(app: AppHandle, state: State<AppState>, path: String, refs: Vec<String>, map: Vec<(i32, i32)>) -> Result<patch::Applied, String> {
    let p = patch::from_bytes(&fs::read(&path).map_err(|e| e.to_string())?)?;
    let dest = current_path(&state)?;
    {
        let conn = Connection::open(&dest).map_err(|e| e.to_string())?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    keep_copy(&app, &dest, "before-patch")?;
    let mut conn = open_conn(&state)?;
    let sel: std::collections::HashSet<String> = refs.into_iter().collect();
    let r = patch::apply(&mut conn, &p, Some(&sel), &map.into_iter().collect())?;
    if r.updated > 0 {
        texts::log_project_change(&conn, "Patch", &format!("Applied patch on Android ({} verse(s) updated)", r.updated), &Path::new(&path).file_name().and_then(|n| n.to_str()).unwrap_or("").to_string())?;
        write_info(&conn, "association.memory.built_revision", "0")?;
        memory::forget(&dest);
    }
    Ok(r)
}

/// Commits the chapter patch of the chapter this verse belongs to (when "Commit a chapter patch when a
/// chapter is finished" is on and every verse of the chapter has the last status; `force` skips both
/// checks): `<patch folder>/<Book> <Chapter>.ibpatch` in the repo. Nothing is sent when the file in the
/// repo already holds the same verses.
#[tauri::command(async)]
fn chapter_patch_commit(app: AppHandle, state: State<AppState>, pare_id: String, force: Option<bool>) -> Result<String, String> {
    let force = force.unwrap_or(false);
    let conn = open_conn(&state)?;
    migrate_old_github_settings(&app, &conn)?;
    if !force && !publish_flag(&conn, KEY_GH_CHAPTER_PATCH, false) {
        return Ok("off".to_string());
    }
    let (book, chapter, _) = parse_ref(&pare_id).ok_or("Bad verse reference")?;
    let (refs, finished) = patch::chapter_state(&conn, book, chapter)?;
    if refs.is_empty() {
        return Ok("empty".to_string());
    }
    if !force && !finished {
        return Ok("not finished".to_string());
    }
    let token = read_token(&app);
    let (owner, repo) = parse_owner_repo(&read_info(&conn, KEY_GH_REPO_URL)).ok_or("No GitHub repository is set.")?;
    if token.is_empty() {
        return Err("No GitHub token is set.".to_string());
    }
    let auth = format!("Bearer {}", token);
    let api = format!("https://api.github.com/repos/{}/{}", owner, repo);
    let mut branch = read_info(&conn, KEY_GH_BOOK_BRANCH).trim().to_string();
    if branch.is_empty() {
        branch = read_info(&conn, KEY_GH_BRANCH_NAME).trim().to_string();
    }
    if branch.is_empty() {
        let info = gh_get(&api, &auth)?.ok_or_else(|| format!("Repository {}/{} not found.", owner, repo))?;
        branch = info.get("default_branch").and_then(|v| v.as_str()).unwrap_or("main").to_string();
    }
    let ctx = read_context(&conn);
    let label = format!("{} {}", tree_book_name(book), chapter_label(&ctx.versification, book, chapter));
    let path = format!("{}/{}.ibpatch", patch_folder(&conn, false), label);
    let local = patch::collect(&conn, &refs)?;
    let url = format!("{}/contents/{}", api, encode_path(&path));
    let existing = gh_get(&format!("{}?ref={}", url, encode_path(&branch)), &auth)?;
    let mut sha = None;
    if let Some(json) = existing {
        sha = json.get("sha").and_then(|s| s.as_str()).map(str::to_string);
        if let Some(b64) = json.get("content").and_then(|s| s.as_str()) {
            let clean: String = b64.chars().filter(|c| !c.is_whitespace()).collect();
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(clean) {
                if let Ok(remote) = patch::from_bytes(&bytes) {
                    if remote.entries == local.entries {
                        return Ok(format!("No changes: {} already holds this chapter", path));
                    }
                }
            }
        }
    }
    let mut payload = serde_json::json!({
        "message": format!("Patch {}", label),
        "content": base64::engine::general_purpose::STANDARD.encode(patch::to_bytes(&local)?),
        "branch": branch,
    });
    if let Some(s) = sha {
        payload["sha"] = serde_json::json!(s);
    }
    match ureq::put(&url)
        .set("Authorization", &auth)
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", "TBM-for-Android")
        .send_json(payload)
    {
        Ok(_) => Ok(format!("Committed patch {} ({} verses)", label, local.entries.len())),
        Err(ureq::Error::Status(code, resp)) => Err(format!("HTTP {}: {}", code, resp.into_string().unwrap_or_default().chars().take(200).collect::<String>())),
        Err(e) => Err(format!("Could not reach GitHub: {}", e)),
    }
}

/// Commits the whole book in the desktop's book file format, to the same file
/// the desktop's book commit writes (same folder, file name and line format).
#[tauri::command(async)]
fn github_commit_book(app: AppHandle, state: State<AppState>, book_id: i32, other: Option<bool>) -> Result<String, String> {
    let conn = open_conn(&state)?;
    migrate_old_github_settings(&app, &conn)?;
    if is_other(&conn, other) {
        let view = other_slot_view(&app, &state)?;
        let res = commit_book(&view, &read_token(&app), book_id);
        copy_back_slot_settings(&conn, &view)?;
        return res;
    }
    commit_book(&conn, &read_token(&app), book_id)
}

#[derive(Serialize)]
struct GitHubStatus {
    state: String, // "match" | "differ" | "missing" | "unconfigured"
    differ: usize,
    total: usize,
    path: String,
    branch: String,
}

/// Read-only: compares this book's Work Text with the book file on GitHub. Never commits.
fn book_status(conn: &Connection, token: &str, book_id: i32) -> Result<GitHubStatus, String> {
    let ctx = read_context(conn);
    let repo_url = read_info(conn, KEY_GH_REPO_URL);
    let (owner, repo) = match parse_owner_repo(&repo_url) {
        Some(x) if !token.is_empty() => x,
        _ => return Ok(GitHubStatus { state: "unconfigured".into(), differ: 0, total: 0, path: String::new(), branch: String::new() }),
    };
    let auth = format!("Bearer {}", token);
    let api = format!("https://api.github.com/repos/{}/{}", owner, repo);
    let mut branch = read_info(conn, KEY_GH_BOOK_BRANCH).trim().to_string();
    if branch.is_empty() {
        branch = read_info(conn, KEY_GH_BRANCH_NAME).trim().to_string();
    }
    if branch.is_empty() {
        let info = gh_get(&api, &auth)?.ok_or_else(|| format!("Repository {}/{} not found (or the token cannot see it).", owner, repo))?;
        branch = info.get("default_branch").and_then(|v| v.as_str()).unwrap_or("main").to_string();
    }
    let (text, count) = build_book_text(conn, &ctx, book_id)?;
    let path = book_repo_path(&read_info(conn, KEY_GH_BOOK_FOLDER), &ctx.versification, book_id);
    let url = format!("{}/contents/{}?ref={}", api, encode_path(&path), encode_path(&branch));
    let remote = match gh_get(&url, &auth)? {
        None => return Ok(GitHubStatus { state: "missing".into(), differ: count, total: count, path, branch }),
        Some(j) => j,
    };
    let b64 = remote.get("content").and_then(|s| s.as_str()).unwrap_or("");
    let clean: String = b64.chars().filter(|c| !c.is_whitespace()).collect();
    let bytes = base64::engine::general_purpose::STANDARD.decode(clean).map_err(|e| format!("Could not read the GitHub file: {}", e))?;
    let remote_text = String::from_utf8_lossy(&bytes).replace("\r\n", "\n");
    Ok(GitHubStatus {
        state: if remote_text == text { "match".into() } else { "differ".into() },
        differ: diff_line_count(&text, &remote_text),
        total: count,
        path,
        branch,
    })
}

/// Number of lines that differ between two texts (position by position; surplus lines count too).
fn diff_line_count(a: &str, b: &str) -> usize {
    let (la, lb): (Vec<&str>, Vec<&str>) = (a.trim_end_matches('\n').split('\n').collect(), b.trim_end_matches('\n').split('\n').collect());
    (0..la.len().max(lb.len())).filter(|i| la.get(*i) != lb.get(*i)).count()
}

#[tauri::command(async)]
fn github_status(app: AppHandle, state: State<AppState>, book_id: i32, other: Option<bool>) -> Result<GitHubStatus, String> {
    let conn = open_conn(&state)?;
    migrate_old_github_settings(&app, &conn)?;
    if is_other(&conn, other) {
        let view = other_slot_view(&app, &state)?;
        let res = book_status(&view, &read_token(&app), book_id);
        copy_back_slot_settings(&conn, &view)?;
        return res;
    }
    book_status(&conn, &read_token(&app), book_id)
}

// ---------------------------------------------------------------------------
// Publish to GitHub (the desktop's Project -> Publish to GitHub)
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone)]
struct PublishSettings {
    repo_url: String,
    has_token: bool,
    theword: bool,
    usfm_zip: bool,
    #[serde(default)]
    mysword: bool,
    #[serde(default)]
    esword_bbli: bool,
    #[serde(default)]
    sync_readme_about: bool,
    release_tag: String,
    update_release: bool,
    base_filename: String,
    scope: String,
    theword_name: String,
    usfm_name: String,
    #[serde(default)]
    mysword_name: String,
    #[serde(default)]
    esword_bbli_name: String,
}

fn clean_base_name(raw: &str) -> String {
    let c: String = raw.chars().filter(|c| c.is_ascii_alphanumeric() || "+-_.".contains(*c)).collect();
    if c.is_empty() { "module".to_string() } else { c }
}

fn publish_flag(conn: &Connection, key: &str, default: bool) -> bool {
    match read_info(conn, key).trim().to_lowercase().as_str() {
        "1" | "true" | "yes" => true,
        "0" | "false" | "no" => false,
        _ => default,
    }
}

fn read_publish_settings(app: &AppHandle, state: &State<AppState>, conn: &Connection, other: bool) -> PublishSettings {
    let k = |key: &str| slot_key(key, other);
    let name = state.project_name.lock().map(|g| g.clone()).unwrap_or_default();
    let stem = Path::new(&name).file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
    let mut base = read_info(conn, &k("github.base_filename")).trim().to_string();
    if base.is_empty() {
        base = clean_base_name(&stem);
    }
    let scope = publish::detect_scope(conn);
    let ext = publish::scope_extension(&scope);
    PublishSettings {
        repo_url: read_info(conn, &k(KEY_GH_REPO_URL)).trim().to_string(),
        has_token: !read_token(app).is_empty(),
        theword: publish_flag(conn, &k("github.fmt.theword"), true),
        usfm_zip: publish_flag(conn, &k("github.fmt.usfm_zip"), true),
        mysword: publish_flag(conn, &k("github.fmt.mysword"), true),
        esword_bbli: publish_flag(conn, &k("github.fmt.esword_bbli"), true),
        sync_readme_about: publish_flag(conn, &k("github.sync_readme_about"), true),
        release_tag: read_info(conn, &k("github.release_tag")).trim().to_string(),
        update_release: publish_flag(conn, &k("github.update_release"), true),
        theword_name: format!("{}{}", base, ext),
        usfm_name: format!("{}.usfm.zip", base),
        mysword_name: format!("{}.bbl.mybible", base),
        esword_bbli_name: format!("{}.bbli", base),
        base_filename: base,
        scope,
    }
}

#[tauri::command(async)]
fn get_publish_settings(app: AppHandle, state: State<AppState>, other: Option<bool>) -> Result<PublishSettings, String> {
    let conn = open_conn(&state)?;
    migrate_old_github_settings(&app, &conn)?;
    let o = is_other(&conn, other);
    Ok(read_publish_settings(&app, &state, &conn, o))
}

#[derive(Serialize)]
struct PublishResult {
    tag: String,
    release_url: String,
    files: Vec<String>,
    warnings: Vec<String>,
}

#[tauri::command(async)]
fn publish_github(app: AppHandle, state: State<AppState>, settings: PublishSettings, notes: Option<String>, other: Option<bool>) -> Result<PublishResult, String> {
    let real = open_conn(&state)?;
    migrate_old_github_settings(&app, &real)?;
    if is_other(&real, other) {
        let view = other_slot_view(&app, &state)?;
        let res = publish_on(&app, &view, settings, notes);
        copy_back_slot_settings(&real, &view)?;
        return res;
    }
    publish_on(&app, &real, settings, notes)
}

fn publish_on(app: &AppHandle, conn: &Connection, settings: PublishSettings, notes: Option<String>) -> Result<PublishResult, String> {
    let progress = |m: &str| {
        let _ = app.emit("publish-progress", m.to_string());
    };
    let token = read_token(&app);
    let (owner, repo) = parse_owner_repo(&read_info(&conn, KEY_GH_REPO_URL))
        .ok_or_else(|| "Set the GitHub repository and token in Menu \u{2192} GitHub first.".to_string())?;
    if token.is_empty() {
        return Err("Set the GitHub repository and token in Menu \u{2192} GitHub first.".to_string());
    }
    if !settings.theword && !settings.usfm_zip && !settings.mysword && !settings.esword_bbli {
        return Err("Choose at least one file to publish.".to_string());
    }
    if !settings.update_release {
        return Err("Turn on \"Update release\": the phone publishes to a GitHub release.".to_string());
    }
    // remember the choices in the project, in the desktop's own keys
    write_info(&conn, "github.fmt.theword", if settings.theword { "1" } else { "0" })?;
    write_info(&conn, "github.fmt.usfm_zip", if settings.usfm_zip { "1" } else { "0" })?;
    write_info(&conn, "github.fmt.mysword", if settings.mysword { "1" } else { "0" })?;
    write_info(&conn, "github.fmt.esword_bbli", if settings.esword_bbli { "1" } else { "0" })?;
    write_info(&conn, "github.sync_readme_about", if settings.sync_readme_about { "1" } else { "0" })?;
    write_info(&conn, "github.update_release", "1")?;
    write_info(&conn, "github.release_tag", settings.release_tag.trim())?;
    let base = clean_base_name(settings.base_filename.trim());
    write_info(&conn, "github.base_filename", &base)?;

    let auth = format!("Bearer {}", token);
    if settings.sync_readme_about {
        progress("Syncing About page from GitHub README.md\u{2026}");
        if let Ok(raw_readme) = publish::fetch_repo_readme(&auth, &owner, &repo) {
            let about_html = publish::normalize_readme_to_about_html(&raw_readme);
            if !about_html.is_empty() {
                let updated_props = publish::upsert_about_in_props(&read_info(&conn, "propriedades.destino"), &about_html);
                write_info(&conn, "propriedades.destino", &updated_props)?;
            }
        }
    }

    progress("Building the tagged text of the whole project\u{2026}");
    let built = publish::build_project(&conn, &progress)?;
    let ext = publish::scope_extension(&built.scope);
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    if settings.theword {
        files.push((format!("{}{}", base, ext), publish::the_word_bytes(&built)));
    }
    if settings.usfm_zip {
        progress("Building the USFM zip\u{2026}");
        files.push((format!("{}.usfm.zip", base), publish::usfm_zip_bytes(&built, &base, &[])?));
    }
    if settings.mysword || settings.esword_bbli {
        let pub_dir = app_dir(app, "publish")?;
        if settings.mysword {
            progress("Building the MySword module\u{2026}");
            files.push((
                format!("{}.bbl.mybible", base),
                publish::mysword_bytes(&built, &base, &pub_dir)?,
            ));
        }
        if settings.esword_bbli {
            progress("Building the e-Sword module\u{2026}");
            files.push((
                format!("{}.bbli", base),
                publish::esword_bbli_bytes(&built, &base, &pub_dir)?,
            ));
        }
    }
    let rel = publish::create_or_load_release(
        &auth,
        &owner,
        &repo,
        settings.release_tag.trim(),
        notes.as_deref().unwrap_or(""),
        &progress,
    )?;
    for (name, bytes) in &files {
        publish::upload_asset(&auth, &owner, &repo, &rel, name, bytes, &progress)?;
    }
    let _ = write_info(&conn, "github.last_published_at", &now_stamp());
    Ok(PublishResult {
        tag: rel.tag,
        release_url: rel.url,
        files: files.iter().map(|f| f.0.clone()).collect(),
        warnings: built.warnings,
    })
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct DictChoice {
    /// Where the file is: an Android content URI (read in place) or a plain path.
    source: String,
    name: String,
}

#[derive(Serialize)]
struct DictState {
    kind: String,
    name: String,
    source: String,
    ready: bool,
    title: String,
    abbrev: String,
    entries: i64,
}

fn dict_settings_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("dictionaries.json"))
}

fn read_dict_settings(app: &AppHandle) -> HashMap<String, DictChoice> {
    dict_settings_file(app)
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_dict_settings(app: &AppHandle, s: &HashMap<String, DictChoice>) -> Result<(), String> {
    let p = dict_settings_file(app)?;
    fs::write(p, serde_json::to_string_pretty(s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

fn check_kind(kind: &str) -> Result<(), String> {
    if kind == "lexicon" || kind == "morph" {
        Ok(())
    } else {
        Err(format!("Unknown dictionary kind {}", kind))
    }
}

fn dict_state(state: &State<AppState>, app: &AppHandle, kind: &str) -> DictState {
    let choice = read_dict_settings(app).remove(kind).unwrap_or_default();
    let path = state.dicts.lock().ok().and_then(|m| m.get(kind).cloned());
    let info = path.as_deref().and_then(|p| dict::describe(p).ok());
    DictState {
        kind: kind.to_string(),
        name: choice.name,
        source: choice.source,
        ready: info.is_some(),
        title: info.as_ref().map(|i| i.title.clone()).unwrap_or_default(),
        abbrev: info.as_ref().map(|i| i.abbrev.clone()).unwrap_or_default(),
        entries: info.map(|i| i.entries).unwrap_or(0),
    }
}

/// The dictionaries chosen earlier. On Android the app reopens each content
/// URI and calls `activate_dictionary` with the path it gets.
#[tauri::command(async)]
fn dictionary_settings(app: AppHandle, state: State<AppState>) -> Result<Vec<DictState>, String> {
    // A plain-path dictionary (an unpacked .zip in app storage, or a desktop
    // test) is opened right away.
    for (kind, choice) in read_dict_settings(&app) {
        if !choice.source.starts_with("content:") && Path::new(&choice.source).is_file() {
            state.dicts.lock().map_err(|_| "lock poisoned".to_string())?.insert(kind, PathBuf::from(&choice.source));
        }
    }
    Ok(vec![dict_state(&state, &app, "lexicon"), dict_state(&state, &app, "morph")])
}

/// Uses a dictionary for this session (path = a file, or Android's
/// /proc/self/fd/N for a file read in place).
#[tauri::command(async)]
fn activate_dictionary(app: AppHandle, state: State<AppState>, kind: String, path: String) -> Result<DictState, String> {
    check_kind(&kind)?;
    dict::describe(Path::new(&path))?;
    state.dicts.lock().map_err(|_| "lock poisoned".to_string())?.insert(kind.clone(), PathBuf::from(path));
    Ok(dict_state(&state, &app, &kind))
}

/// Chooses a dictionary. A .twm is read where it is (`source` = its Android
/// URI, or its path); a .zip is unpacked into the app's own storage.
#[tauri::command(async)]
fn choose_dictionary(
    app: AppHandle,
    state: State<AppState>,
    kind: String,
    path: String,
    name: String,
    source: String,
) -> Result<DictState, String> {
    check_kind(&kind)?;
    let src = PathBuf::from(&path);
    let (use_path, keep_source) = if name.to_lowercase().ends_with(".zip") {
        let dest = app_dir(&app, "dictionaries")?.join(format!("{}.dct.twm", kind));
        dict::extract_twm_from_zip(&src, &dest)?;
        if path.contains("/cache/import/") {
            let _ = fs::remove_file(&src);
        }
        (dest.clone(), dest.to_string_lossy().to_string())
    } else {
        (src.clone(), if source.is_empty() { path.clone() } else { source })
    };
    dict::describe(&use_path)?;
    state.dicts.lock().map_err(|_| "lock poisoned".to_string())?.insert(kind.clone(), use_path);
    let mut all = read_dict_settings(&app);
    all.insert(kind.clone(), DictChoice { source: keep_source, name });
    write_dict_settings(&app, &all)?;
    Ok(dict_state(&state, &app, &kind))
}

#[derive(Serialize)]
struct WordDetails {
    lexicon_ready: bool,
    morph_ready: bool,
    lexicon: Vec<dict::LexEntry>,
    morph: Vec<dict::MorphEntry>,
}

/// Dictionary entries for the Strong's numbers and morph codes of the chosen words.
#[tauri::command(async)]
fn word_details(state: State<AppState>, strongs: Vec<String>, morphs: Vec<String>) -> Result<WordDetails, String> {
    let paths = state.dicts.lock().map_err(|_| "lock poisoned".to_string())?.clone();
    let lex = paths.get("lexicon").and_then(|p| dict::open_dictionary(p).ok());
    let mor = paths.get("morph").and_then(|p| dict::open_dictionary(p).ok());
    let mut out = WordDetails { lexicon_ready: lex.is_some(), morph_ready: mor.is_some(), lexicon: vec![], morph: vec![] };
    for s in strongs {
        if let Some(n) = dict::normalize_strong(&s) {
            if let Some(c) = &lex {
                out.lexicon.push(dict::lookup_lexicon(c, &n));
            }
        }
    }
    for m in morphs {
        if let Some(c) = &mor {
            out.morph.push(dict::lookup_morph(c, m.trim()));
        }
    }
    Ok(out)
}

#[tauri::command(async)]
fn lexicon_entry(state: State<AppState>, number: String) -> Result<Vec<dict::DictPara>, String> {
    let path = state
        .dicts
        .lock()
        .map_err(|_| "lock poisoned".to_string())?
        .get("lexicon")
        .cloned()
        .ok_or_else(|| "Choose the TGBEL dictionary first (More > Dictionaries).".to_string())?;
    let c = dict::open_dictionary(&path)?;
    let n = dict::normalize_strong(&number).ok_or_else(|| format!("Not a Strong's number: {}", number))?;
    dict::lexicon_full(&c, &n).ok_or_else(|| format!("{} is not in the dictionary.", n))
}

// ---- in-app update (GitHub releases) ----

#[derive(Serialize)]
struct UpdateInfo {
    current: String,
    latest: String,
    newer: bool,
    notes: String,
    asset_url: String,
    asset_name: String,
    size: u64,
}

fn version_parts(v: &str) -> Vec<u32> {
    v.trim().trim_start_matches('v').split('.').map(|p| p.trim().parse::<u32>().unwrap_or(0)).collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    let (a, b) = (version_parts(latest), version_parts(current));
    for i in 0..a.len().max(b.len()) {
        let (x, y) = (a.get(i).copied().unwrap_or(0), b.get(i).copied().unwrap_or(0));
        if x != y {
            return x > y;
        }
    }
    false
}

#[tauri::command]
fn check_for_update() -> Result<UpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let resp = ureq::get("https://api.github.com/repos/SalitaNgDiyos/TBM-for-Android/releases/latest")
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", "TBM-for-Android")
        .timeout(std::time::Duration::from_secs(15))
        .call()
        .map_err(|e| format!("Could not reach GitHub: {}", e))?;
    let v: serde_json::Value = resp.into_json().map_err(|e| e.to_string())?;
    let latest = v["tag_name"].as_str().unwrap_or("").trim_start_matches('v').to_string();
    let notes = v["body"].as_str().unwrap_or("").to_string();
    let mut asset_url = String::new();
    let mut asset_name = String::new();
    let mut size = 0u64;
    if let Some(list) = v["assets"].as_array() {
        for a in list {
            let name = a["name"].as_str().unwrap_or("");
            if name.ends_with(".apk") {
                asset_url = a["browser_download_url"].as_str().unwrap_or("").to_string();
                asset_name = name.to_string();
                size = a["size"].as_u64().unwrap_or(0);
                break;
            }
        }
    }
    let newer = !latest.is_empty() && !asset_url.is_empty() && is_newer(&latest, &current);
    Ok(UpdateInfo { current, latest, newer, notes, asset_url, asset_name, size })
}

#[tauri::command]
fn download_update(app: AppHandle, url: String, name: String) -> Result<String, String> {
    if !url.starts_with("https://github.com/SalitaNgDiyos/TBM-for-Android/") {
        return Err("Refusing to download from an unexpected address.".into());
    }
    let safe: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || "._-".contains(*c)).collect();
    if !safe.ends_with(".apk") {
        return Err("Unexpected file name.".into());
    }
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("updates");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(&safe);
    let resp = ureq::get(&url)
        .set("User-Agent", "TBM-for-Android")
        .timeout(std::time::Duration::from_secs(300))
        .call()
        .map_err(|e| format!("Download failed: {}", e))?;
    let mut reader = resp.into_reader();
    let mut out = fs::File::create(&dest).map_err(|e| e.to_string())?;
    std::io::copy(&mut reader, &mut out).map_err(|e| format!("Download failed: {}", e))?;
    Ok(dest.to_string_lossy().to_string())
}

// ---------------------------------------------------------------------------
// Project settings -> Texts (desktop FormProjectProperties, Texts tab)
// ---------------------------------------------------------------------------

#[tauri::command(async)]
fn texts_overview(state: State<AppState>) -> Result<Vec<texts::TextInfo>, String> {
    let conn = open_conn(&state)?;
    texts::overview(&conn)
}

#[tauri::command(async)]
fn set_text_title(state: State<AppState>, slot: String, title: String) -> Result<ProjectSummary, String> {
    let conn = open_conn(&state)?;
    texts::set_title(&conn, texts::Slot::parse(&slot)?, &title)?;
    summary_again(&state, &conn)
}

#[tauri::command(async)]
fn get_text_properties(state: State<AppState>, slot: String) -> Result<String, String> {
    let conn = open_conn(&state)?;
    Ok(texts::get_properties(&conn, texts::Slot::parse(&slot)?))
}

#[tauri::command(async)]
fn set_text_properties(state: State<AppState>, slot: String, properties: String) -> Result<ProjectSummary, String> {
    let conn = open_conn(&state)?;
    texts::set_properties(&conn, texts::Slot::parse(&slot)?, &properties)?;
    summary_again(&state, &conn)
}

#[derive(Serialize)]
struct ProjectFileInfo {
    name: String,
    path: String,
    folder: String,
    size_bytes: u64,
    in_app_storage: bool,
}

#[tauri::command(async)]
fn project_file_info(app: AppHandle, state: State<AppState>) -> Result<ProjectFileInfo, String> {
    let path = current_path(&state)?;
    let name = state.project_name.lock().map_err(|_| "lock poisoned".to_string())?.clone();
    let folder = path
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let size_bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let in_app_storage = app_dir(&app, "projects")
        .map(|d| path.starts_with(&d))
        .unwrap_or(false);
    Ok(ProjectFileInfo {
        name,
        path: path.to_string_lossy().to_string(),
        folder,
        size_bytes,
        in_app_storage,
    })
}

#[tauri::command(async)]
fn clear_text(app: AppHandle, state: State<AppState>, slot: String) -> Result<ProjectSummary, String> {
    keep_copy(&app, &current_path(&state)?, "before-texts")?;
    let mut conn = open_conn(&state)?;
    texts::clear_text(&mut conn, texts::Slot::parse(&slot)?)?;
    summary_again(&state, &conn)
}

fn summary_again(state: &State<AppState>, conn: &Connection) -> Result<ProjectSummary, String> {
    let path = current_path(state)?;
    let name = state.project_name.lock().map_err(|_| "lock poisoned".to_string())?.clone();
    build_project_summary(conn, &path, &name)
}

#[derive(Serialize)]
struct ImportBook {
    book_id: i32,
    name: String,
    verses: usize,
}

#[derive(Serialize)]
struct ImportSummary {
    file_name: String,
    kind: String,
    books: Vec<ImportBook>,
    verses: usize,
    rules: Vec<import::VerseRule>,
    description: String,
}

/// Reads the Bible file(s) chosen in the Texts tab. `files` are (name, path)
/// pairs of copies the Android picker made in the app's cache.
#[tauri::command(async)]
fn import_read(state: State<AppState>, files: Vec<(String, String)>, folder: Option<String>) -> Result<ImportSummary, String> {
    let conn = open_conn(&state)?;
    let ctx = read_context(&conn);
    let mut loaded = Vec::new();
    for (name, path) in &files {
        let bytes = fs::read(path).map_err(|e| format!("{}: {}", name, e))?;
        loaded.push((name.clone(), bytes));
    }
    let (keep, labels) = texts::usfm_labels(&conn)?;
    let res = labels.map(|m| move |b: i32, c: i32, l: &str| m.get(&(b, c, l.to_string())).copied());
    let resolve: Option<&dyn Fn(i32, i32, &str) -> Option<i32>> = res.as_ref().map(|f| f as &dyn Fn(i32, i32, &str) -> Option<i32>);
    let src = import::load_files_in(&loaded, &import::UsfmPlacement { keep_overflow: keep, resolve_label: resolve }, folder.as_deref())?;
    for (_, path) in &files {
        let _ = fs::remove_file(path);
    }
    let mut per: BTreeMap<i32, usize> = BTreeMap::new();
    for v in &src.verses {
        *per.entry(v.book).or_default() += 1;
    }
    let mut books: Vec<ImportBook> = per
        .into_iter()
        .map(|(b, n)| ImportBook { book_id: b, name: src.book_names.get(&b).cloned().unwrap_or_else(|| display_book_name(&ctx.versification, b)), verses: n })
        .collect();
    books.sort_by_key(|b| book_sort_rank(&ctx.versification, b.book_id));
    let summary = ImportSummary {
        file_name: src.file_name.clone(),
        kind: src.kind.clone(),
        verses: src.verses.len(),
        books,
        rules: src.rules.clone(),
        description: src.description.clone(),
    };
    *state.import_src.lock().map_err(|_| "lock poisoned".to_string())? = Some(src);
    Ok(summary)
}

/// Without the Android picker (a desktop test): the file's bytes are put in
/// the cache and its path comes back for `import_read`.
#[tauri::command(async)]
fn stage_import_bytes(app: AppHandle, file_name: String, bytes_b64: String) -> Result<String, String> {
    let raw = base64::engine::general_purpose::STANDARD.decode(bytes_b64.trim()).map_err(|e| format!("Invalid base64 payload: {}", e))?;
    let clean: String = Path::new(&file_name).file_name().and_then(|s| s.to_str()).unwrap_or("bible").to_string();
    let dest = app_dir(&app, "bible-import")?.join(format!("{}_{}", now_stamp(), clean));
    fs::write(&dest, raw).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().to_string())
}

/// A text file (the alignment list) put in the cache for the Android "save as".
#[tauri::command(async)]
fn stage_text_file(app: AppHandle, file_name: String, text: String) -> Result<String, String> {
    let clean: String = Path::new(&file_name).file_name().and_then(|s| s.to_str()).unwrap_or("list.txt").to_string();
    let dir = app_dir(&app, "reports")?;
    let dest = dir.join(clean);
    fs::write(&dest, text.replace('\n', "\r\n")).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().to_string())
}

fn staged(state: &State<AppState>) -> Result<import::ImportSource, String> {
    state.import_src.lock().map_err(|_| "lock poisoned".to_string())?.clone().ok_or_else(|| "Choose the Bible file again.".to_string())
}

#[tauri::command(async)]
fn import_candidates(state: State<AppState>, slot: String, add: bool) -> Result<texts::Candidates, String> {
    let conn = open_conn(&state)?;
    texts::candidates(&conn, texts::Slot::parse(&slot)?, add, &staged(&state)?)
}

#[derive(Serialize)]
struct ImportCompare {
    project: String,
    file: String,
}

/// The project's text and the file's text of one verse, for the preview.
#[tauri::command(async)]
fn import_compare(state: State<AppState>, slot: String, pare_id: String) -> Result<ImportCompare, String> {
    let conn = open_conn(&state)?;
    let slot = texts::Slot::parse(&slot)?;
    let project: String =
        conn.query_row(&format!("SELECT coalesce({}, '') FROM pares WHERE pare_id = ?1", slot.column()), params![pare_id], |r| r.get(0)).unwrap_or_default();
    let src = staged(&state)?;
    let file = src.verses.iter().find(|v| format!("{},{},{}", v.book, v.chapter, v.verse) == pare_id).map(|v| v.text.clone()).unwrap_or_default();
    Ok(ImportCompare { project, file })
}

// ---- Backup and restore (desktop project_backup.pas) ----

fn project_base(state: &State<AppState>) -> Result<String, String> {
    let path = current_path(state)?;
    Ok(path.file_stem().and_then(|s| s.to_str()).unwrap_or("project").to_string())
}

/// A zipped backup of the open project, kept in the app's backups folder.
/// With `save` it is also offered to the phone's storage.
#[tauri::command(async)]
fn backup_create(app: AppHandle, state: State<AppState>, note: String) -> Result<backup::BackupInfo, String> {
    let path = current_path(&state)?;
    let base = project_base(&state)?;
    let dir = app_dir(&app, "backups")?;
    let zip = backup::make_backup(&path, &dir, &base, note.trim(), &now_stamp(), false)?;
    backup::read_info(&zip)
}

#[tauri::command(async)]
fn backup_list(app: AppHandle, state: State<AppState>) -> Result<Vec<backup::BackupInfo>, String> {
    let base = project_base(&state)?;
    Ok(backup::list_for(&app_dir(&app, "backups")?, &base))
}

/// What a chosen zip is (the "Other backup file" button).
#[tauri::command(async)]
fn backup_inspect(path: String) -> Result<backup::BackupInfo, String> {
    backup::read_info(Path::new(&path))
}

/// Replaces the open project with a backup (a zip, or a raw phone copy). A
/// copy of what is open now is kept first, as `before-restore`.
#[tauri::command(async)]
fn backup_restore(app: AppHandle, state: State<AppState>, path: String) -> Result<ProjectSummary, String> {
    let from = PathBuf::from(&path);
    if !from.is_file() {
        return Err("The backup file was not found.".into());
    }
    let current = current_path(&state)?;
    let name = state.project_name.lock().map_err(|_| "lock poisoned".to_string())?.clone();
    let staging = app_dir(&app, "backups")?.join(format!(".restore_{}.tmp", now_stamp()));
    let _ = fs::remove_file(&staging);
    let lower = path.to_lowercase();
    if lower.ends_with(".zip") {
        backup::extract_project(&from, &staging)?;
    } else {
        fs::copy(&from, &staging).map_err(|e| e.to_string())?;
        if let Err(e) = backup::validate_project(&staging) {
            let _ = fs::remove_file(&staging);
            return Err(e);
        }
    }
    let kept = keep_copy(&app, &current, "before-restore")?;
    // the open project is replaced by the checked backup
    let _ = fs::remove_file(current.with_extension("tbm-wal"));
    let _ = fs::remove_file(current.with_extension("tbm-shm"));
    if let Err(e) = fs::rename(&staging, &current).or_else(|_| fs::copy(&staging, &current).map(|_| ()).and_then(|_| fs::remove_file(&staging))) {
        return Err(format!("Could not put the backup in place: {} (your project was not changed).", e));
    }
    activate(&app, &state, &current, &name, kept)
}

fn cloud_backup_config_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("cloud_backup.json"))
}

fn project_github_repo(state: &State<AppState>) -> String {
    let Ok(path) = current_path(state) else { return String::new() };
    let Ok(conn) = Connection::open(&path) else { return String::new() };
    read_info(&conn, KEY_GH_REPO_URL)
}

#[tauri::command(async)]
fn cloud_backup_get_config(app: AppHandle, state: State<AppState>) -> Result<cloud_backup::CloudBackupStatus, String> {
    let cfg = cloud_backup::load_config(&cloud_backup_config_file(&app)?);
    let has_github_token = !read_token(&app).trim().is_empty();
    let project_github_repo = project_github_repo(&state);
    Ok(cloud_backup::CloudBackupStatus {
        config: cfg,
        has_github_token,
        project_github_repo,
    })
}

#[tauri::command(async)]
fn cloud_backup_save_config(
    app: AppHandle,
    state: State<AppState>,
    config: cloud_backup::CloudBackupConfig,
) -> Result<cloud_backup::CloudBackupStatus, String> {
    let saved = cloud_backup::save_config(&cloud_backup_config_file(&app)?, &config)?;
    let has_github_token = !read_token(&app).trim().is_empty();
    let project_github_repo = project_github_repo(&state);
    Ok(cloud_backup::CloudBackupStatus {
        config: saved,
        has_github_token,
        project_github_repo,
    })
}

#[tauri::command(async)]
fn cloud_backup_upload(
    app: AppHandle,
    state: State<AppState>,
    note: String,
    automatic: Option<bool>,
) -> Result<cloud_backup::CloudBackupItem, String> {
    let cfg = cloud_backup::load_config(&cloud_backup_config_file(&app)?);
    if cfg.provider == "none" {
        return Err("Cloud backup is turned off. Choose GitHub or Google Drive in Cloud Backup settings.".into());
    }
    let path = current_path(&state)?;
    let base = project_base(&state)?;
    let dir = app_dir(&app, "backups")?;
    let is_auto = automatic.unwrap_or(false);
    let zip = backup::make_backup(&path, &dir, &base, note.trim(), &now_stamp(), is_auto)?;
    let res = match cfg.provider.as_str() {
        "github" => {
            let token = read_token(&app);
            let proj_repo = project_github_repo(&state);
            cloud_backup::github_upload(&cfg, &proj_repo, &token, &base, &zip, note.trim())
        }
        "gdrive" => cloud_backup::gdrive_upload(&cfg, &base, &zip, note.trim()),
        _ => Err("No cloud backup provider selected.".into()),
    };
    res
}

#[tauri::command(async)]
fn cloud_backup_list(app: AppHandle, state: State<AppState>) -> Result<Vec<cloud_backup::CloudBackupItem>, String> {
    let cfg = cloud_backup::load_config(&cloud_backup_config_file(&app)?);
    if cfg.provider == "none" {
        return Ok(Vec::new());
    }
    let base = project_base(&state)?;
    match cfg.provider.as_str() {
        "github" => {
            let token = read_token(&app);
            let proj_repo = project_github_repo(&state);
            cloud_backup::github_list(&cfg, &proj_repo, &token, &base)
        }
        "gdrive" => cloud_backup::gdrive_list(&cfg, &base),
        _ => Ok(Vec::new()),
    }
}

#[tauri::command(async)]
fn cloud_backup_restore(
    app: AppHandle,
    state: State<AppState>,
    provider: String,
    id: String,
) -> Result<ProjectSummary, String> {
    let cfg = cloud_backup::load_config(&cloud_backup_config_file(&app)?);
    let dir = app_dir(&app, "backups")?;
    let dl_zip = dir.join(format!(".cloud_restore_{}.tbm.zip", now_stamp()));
    let _ = fs::remove_file(&dl_zip);
    let dl_res = match provider.as_str() {
        "github" => {
            let token = read_token(&app);
            let proj_repo = project_github_repo(&state);
            cloud_backup::github_download(&cfg, &proj_repo, &token, &id, &dl_zip)
        }
        "gdrive" => cloud_backup::gdrive_download(&cfg, &id, &dl_zip),
        _ => Err("Unsupported cloud backup provider.".into()),
    };
    if let Err(e) = dl_res {
        let _ = fs::remove_file(&dl_zip);
        return Err(e);
    }
    let current = current_path(&state)?;
    let name = state.project_name.lock().map_err(|_| "lock poisoned".to_string())?.clone();
    let staging = dir.join(format!(".restore_{}.tmp", now_stamp()));
    let _ = fs::remove_file(&staging);
    let extract_res = backup::extract_project(&dl_zip, &staging);
    let _ = fs::remove_file(&dl_zip);
    extract_res?;
    let kept = keep_copy(&app, &current, "before-restore")?;
    let _ = fs::remove_file(current.with_extension("tbm-wal"));
    let _ = fs::remove_file(current.with_extension("tbm-shm"));
    if let Err(e) = fs::rename(&staging, &current).or_else(|_| fs::copy(&staging, &current).map(|_| ()).and_then(|_| fs::remove_file(&staging))) {
        return Err(format!("Could not put the backup in place: {} (your project was not changed).", e));
    }
    activate(&app, &state, &current, &name, kept)
}

// ---- Create a new project (desktop New project wizard) ----

/// An empty project of the chosen part of the Bible. `scenario` is
/// "association" or "translation"; `scope` is OT, NT or ONT.
#[tauri::command(async)]
fn create_project(
    app: AppHandle,
    state: State<AppState>,
    name: String,
    scenario: String,
    scope: String,
    tokenizer: i32,
    versification: Option<String>,
    folder: Option<String>,
) -> Result<ProjectSummary, String> {
    if name.trim().is_empty() {
        return Err("Please choose a name for your project".into());
    }
    let file = newproj::file_name_for(&name);
    if file.is_empty() {
        return Err("The project name needs some letters or digits for the file name.".into());
    }
    let target_dir = match folder.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(dir) => {
            let p = PathBuf::from(dir);
            fs::create_dir_all(&p).map_err(|e| e.to_string())?;
            p
        }
        None => app_dir(&app, "projects")?,
    };
    let dest = target_dir.join(&file);
    newproj::create_database(&dest, &name, &scenario, &scope, tokenizer, versification.as_deref().unwrap_or("kjv"))?;
    activate(&app, &state, &dest, &file, String::new())
}

// ---- Maintenance (desktop File -> Maintenance) ----

#[derive(Serialize)]
struct Compacted {
    before: u64,
    after: u64,
    kept: String,
}

/// Compact project (the desktop's Vacuum project): SQLite's VACUUM gives back
/// the space of deleted data. A copy is kept first, as `before-compact`.
#[tauri::command(async)]
fn maint_compact(app: AppHandle, state: State<AppState>) -> Result<Compacted, String> {
    let path = current_path(&state)?;
    {
        let c = Connection::open(&path).map_err(|e| e.to_string())?;
        let _ = c.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    let before = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let kept = keep_copy(&app, &path, "before-compact")?;
    {
        let c = open_conn(&state)?;
        c.execute_batch("VACUUM;").map_err(|e| format!("Could not compact the project: {}", e))?;
        let _ = c.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    let after = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    Ok(Compacted { before, after, kept })
}

/// Rebuild association memory (the desktop's Rebuild suggestion database): the
/// phone's memory is forgotten and built again from the verses now, and the
/// project is marked so the PC rebuilds its own memory tables when it opens it.
#[tauri::command(async)]
fn maint_rebuild_memory(state: State<AppState>) -> Result<usize, String> {
    let path = current_path(&state)?;
    {
        let conn = open_conn(&state)?;
        write_info(&conn, "association.memory.built_revision", "0")?;
    }
    memory::forget(&path);
    let idx = memory::index_for(&path)?;
    Ok(idx.pairs as usize)
}

#[derive(Serialize)]
struct ImportPreview {
    applied: usize,
    changed: usize,
    total: usize,
    shown: usize,
    books: Vec<(String, usize)>,
    items: Vec<texts::DiffItem>,
    alignment: align::Alignment,
    report: String,
    file: String,
}

/// Dry run of Replace / Replace whole text / Add: nothing is saved. Gives the
/// verses that would change with their text before and after (the PC's
/// "what words are about to be replaced" view).
#[tauri::command(async)]
fn import_preview(
    state: State<AppState>,
    slot: String,
    kind: String,
    refs: Vec<String>,
    keep: bool,
    rules: Vec<bool>,
    whole_bible: bool,
) -> Result<ImportPreview, String> {
    let src = staged(&state)?;
    let slot = texts::Slot::parse(&slot)?;
    let ctx_ver;
    let mut conn = open_conn(&state)?;
    ctx_ver = read_context(&conn).versification;
    let alignment = align::check(&conn, &src, &kind, &refs)?;
    let report = align::report(&alignment, &src.file_name);
    let (res, items) = texts::preview(|| match kind.as_str() {
        "whole" => texts::replace_whole(&mut conn, slot, &src, keep, &rules),
        "replace" => texts::apply_books(&mut conn, slot, false, &src, &refs, keep, false),
        "add" => texts::apply_books(&mut conn, slot, true, &src, &refs, false, whole_bible),
        _ => Err(format!("Unknown action {}", kind)),
    })?;
    let mut per: BTreeMap<i32, usize> = BTreeMap::new();
    for it in &items {
        if let Some((b, _, _)) = parse_ref(&it.pare_id) {
            *per.entry(b).or_default() += 1;
        }
    }
    let mut books: Vec<(i32, usize)> = per.into_iter().collect();
    books.sort_by_key(|(b, _)| book_sort_rank(&ctx_ver, *b));
    let books = books
        .into_iter()
        .map(|(b, n)| (src.book_names.get(&b).cloned().unwrap_or_else(|| display_book_name(&ctx_ver, b)), n))
        .collect();
    let total = items.len();
    let mut items = items;
    items.truncate(2000);
    let applied = if kind == "replace" { alignment.matched.max(res.applied) } else { res.applied };
    Ok(ImportPreview { applied, changed: res.changed, total, shown: items.len(), books, items, alignment, report, file: src.file_name.clone() })
}

#[derive(Serialize)]
struct AlignmentOnly {
    alignment: align::Alignment,
    report: String,
}

/// The verse alignment check alone (New project uses it before loading a text).
#[tauri::command(async)]
fn import_alignment(state: State<AppState>, kind: String, refs: Vec<String>) -> Result<AlignmentOnly, String> {
    let src = staged(&state)?;
    let conn = open_conn(&state)?;
    let alignment = align::check(&conn, &src, &kind, &refs)?;
    let report = align::report(&alignment, &src.file_name);
    Ok(AlignmentOnly { alignment, report })
}

#[derive(Serialize)]
struct ImportApplied {
    result: texts::ApplyResult,
    summary: ProjectSummary,
}

/// kind: "whole" (Replace the whole text), "replace" (chosen books, chapters
/// or verses) or "add" (Add Bible books).
#[tauri::command(async)]
fn import_apply(
    app: AppHandle,
    state: State<AppState>,
    slot: String,
    kind: String,
    refs: Vec<String>,
    keep: bool,
    rules: Vec<bool>,
    whole_bible: bool,
    pare_id: String,
) -> Result<ImportApplied, String> {
    let src = staged(&state)?;
    let slot = texts::Slot::parse(&slot)?;
    keep_copy(&app, &current_path(&state)?, "before-texts")?;
    let mut conn = open_conn(&state)?;
    if parse_ref(&pare_id).is_some() {
        write_info(&conn, KEY_MOBILE_LAST_VERSE, &pare_id)?;
    }
    let result = match kind.as_str() {
        "whole" => texts::replace_whole(&mut conn, slot, &src, keep, &rules)?,
        "replace" => texts::apply_books(&mut conn, slot, false, &src, &refs, keep, false)?,
        "add" => texts::apply_books(&mut conn, slot, true, &src, &refs, false, whole_bible)?,
        _ => return Err(format!("Unknown action {}", kind)),
    };
    *state.import_src.lock().map_err(|_| "lock poisoned".to_string())? = None;
    let summary = summary_again(&state, &conn)?;
    Ok(ImportApplied { result, summary })
}

#[cfg(test)]
mod update_tests {
    use super::*;
    #[test]
    fn compares_versions() {
        assert!(is_newer("0.3.0", "0.2.3"));
        assert!(is_newer("v0.10.0", "0.9.9"));
        assert!(!is_newer("0.2.3", "0.2.3"));
        assert!(!is_newer("0.2.2", "0.2.3"));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState {
            db_path: Mutex::new(None),
            project_name: Mutex::new(String::new()),
            dicts: Mutex::new(HashMap::new()),
            import_src: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            open_project_file,
            get_panel_order,
            set_panel_order,
            get_details_pos,
            set_details_pos,
            dig_open,
            dig_load,
            dig_chapter,
            dig_verse,
            find_scan,
            patch_create,
            patch_read,
            patch_status_plan,
            patch_apply,
            chapter_patch_commit,
            find_replace,
            find_restore,
            change_log_list,
            change_log_add_note,
            change_log_export,
            import_project_bytes,
            list_recent_projects,
            list_chapter_verses,
            get_verse,
            save_verse_text,
            save_verse_pairs,
            set_verse_status,
            save_verse_comments,
            get_chapter_view,
            prepare_export_project,
            export_usfm_book,
            export_project,
            close_project,
            get_github_config,
            save_github_config,
            github_commit_book,
            github_status,
            linked_memory_list,
            linked_memory_save,
            linked_memory_check,
            memory_suggestions,
            tm_bundle_export,
            tm_bundle_import,
            tm_export_theword_dict,
            cmt_open,
            cmt_load,
            cmt_entries,
            github_commit_verse,
            set_auto_commit,
            get_publish_settings,
            publish_github,
            switch_work_text,
            texts_overview,
            set_text_title,
            get_text_properties,
            set_text_properties,
            project_file_info,
            clear_text,
            import_read,
            stage_import_bytes,
            import_candidates,
            import_compare,
            import_apply,
            import_preview,
            import_alignment,
            stage_text_file,
            create_project,
            maint_compact,
            maint_rebuild_memory,
            backup_create,
            backup_list,
            backup_inspect,
            backup_restore,
            cloud_backup_get_config,
            cloud_backup_save_config,
            cloud_backup_upload,
            cloud_backup_list,
            cloud_backup_restore,
            dictionary_settings,
            activate_dictionary,
            choose_dictionary,
            word_details,
            lexicon_entry,
            check_for_update,
            download_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running TBM for Android");
}

#[cfg(test)]
mod panel_order_tests {
    use super::clean_panel_order;

    #[test]
    fn commentary_entries_for_a_verse() {
        let dir = std::env::temp_dir().join(format!("tbm-cmt-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("t.cmt.twm");
        let _ = std::fs::remove_file(&p);
        let c = rusqlite::Connection::open(&p).unwrap();
        c.execute_batch(
            r"CREATE TABLE config (name TEXT PRIMARY KEY, value TEXT);
             INSERT INTO config VALUES ('type','2'),('title','Test Commentary'),('abbrev','TC');
             CREATE TABLE bible_refs (topic_id INTEGER PRIMARY KEY, bi INTEGER, ci INTEGER, fvi INTEGER, tvi INTEGER, content_type TEXT);
             CREATE TABLE content (topic_id INTEGER PRIMARY KEY, data BLOB, data2 BLOB);
             INSERT INTO bible_refs VALUES (1,1,1,3,3,'rtf'),(2,1,1,1,5,'rtf'),(3,1,1,0,0,'rtf'),(4,1,1,7,7,'rtf'),(5,1,2,3,3,'rtf'),(6,1,0,0,0,'rtf');
             INSERT INTO content VALUES (1,'{\rtf1\ansi\f0\fs20 Let there be light.}',NULL),(2,'{\rtf1 Days one to five.}',NULL),(3,'{\rtf1 Chapter one.}',NULL),(4,'{\rtf1 Seven.}',NULL),(5,'{\rtf1 Other chapter.}',NULL),(6,'{\rtf1 Book intro.}',NULL);",
        )
        .unwrap();
        drop(c);
        let info = super::cmt_describe(&p).unwrap();
        assert_eq!((info.title.as_str(), info.abbrev.as_str()), ("Test Commentary", "TC"));
        let e = super::cmt_entries(p.to_string_lossy().to_string(), 1, 1, 3, 3).unwrap();
        let labels: Vec<(String, String)> = e.iter().map(|x| (x.label.clone(), x.level.clone())).collect();
        assert_eq!(labels, vec![
            ("Genesis 1:3".to_string(), "verse".to_string()),
            ("Genesis 1:1-5".to_string(), "passage".to_string()),
            ("Genesis 1".to_string(), "chapter".to_string()),
        ]);
        assert!(e[0].paras.iter().flat_map(|p| p.runs.iter()).any(|r| r.t.contains("Let there be light")));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn diff_line_count_counts_changed_and_extra_lines() {
        assert_eq!(super::diff_line_count("a\nb\nc\n", "a\nb\nc\n"), 0);
        assert_eq!(super::diff_line_count("a\nX\nc\n", "a\nb\nc\n"), 1);
        assert_eq!(super::diff_line_count("a\nb\nc\nd\n", "a\nb\nc\n"), 1);
    }

    #[test]
    fn panel_order_accepts_only_the_four_slots_once() {
        assert_eq!(clean_panel_order("2, 0,1,3").as_deref(), Some("2,0,1,3"));
        assert_eq!(clean_panel_order("0,1,2,3").as_deref(), Some("0,1,2,3"));
        assert_eq!(clean_panel_order(""), None);
        assert_eq!(clean_panel_order("0,1,2"), None);
        assert_eq!(clean_panel_order("0,1,1,3"), None);
        assert_eq!(clean_panel_order("0,1,2,4"), None);
        assert_eq!(clean_panel_order("0,1,2,x"), None);
    }
}
