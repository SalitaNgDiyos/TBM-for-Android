use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

struct AppState {
    db_path: Mutex<Option<PathBuf>>,
    project_name: Mutex<String>,
}

#[derive(Serialize)]
struct ProjectSummary {
    name: String,
    path: String,
    versification: String,
    work2_enabled: bool,
    active_work: i32,
    books: Vec<BookInfo>,
    initial_ref: String,
}

#[derive(Serialize, Clone)]
struct BookInfo {
    book_id: i32,
    name: String,
    chapters: Vec<i32>,
}

#[derive(Serialize)]
struct VerseSummaryItem {
    pare_id: String,
    book: i32,
    chapter: i32,
    verse: i32,
    status: i32,
    preview: String,
}

#[derive(Serialize)]
struct VerseData {
    pare_id: String,
    source: String,
    work_text: String,
    ref1: String,
    ref2: String,
    pairs: String,
    status: i32,
    comments: String,
    work2_enabled: bool,
    active_work: i32,
}

#[derive(Serialize)]
struct ChapterLine {
    pare_id: String,
    verse: i32,
    text: String,
    source: String,
    status: i32,
}

#[derive(Serialize, Deserialize)]
struct GitHubConfig {
    owner: String,
    repo: String,
    branch: String,
    folder: String,
    token: String,
}

fn book_name(id: i32) -> &'static str {
    match id {
        1 => "Genesis", 2 => "Exodus", 3 => "Leviticus", 4 => "Numbers", 5 => "Deuteronomy",
        6 => "Joshua", 7 => "Judges", 8 => "Ruth", 9 => "1 Samuel", 10 => "2 Samuel",
        11 => "1 Kings", 12 => "2 Kings", 13 => "1 Chronicles", 14 => "2 Chronicles",
        15 => "Ezra", 16 => "Nehemiah", 17 => "Esther", 18 => "Job", 19 => "Psalms",
        20 => "Proverbs", 21 => "Ecclesiastes", 22 => "Song of Solomon", 23 => "Isaiah",
        24 => "Jeremiah", 25 => "Lamentations", 26 => "Ezekiel", 27 => "Daniel",
        28 => "Hosea", 29 => "Joel", 30 => "Amos", 31 => "Obadiah", 32 => "Jonah",
        33 => "Micah", 34 => "Nahum", 35 => "Habakkuk", 36 => "Zephaniah",
        37 => "Haggai", 38 => "Zechariah", 39 => "Malachi",
        40 => "Matthew", 41 => "Mark", 42 => "Luke", 43 => "John", 44 => "Acts",
        45 => "Romans", 46 => "1 Corinthians", 47 => "2 Corinthians", 48 => "Galatians",
        49 => "Ephesians", 50 => "Philippians", 51 => "Colossians",
        52 => "1 Thessalonians", 53 => "2 Thessalonians", 54 => "1 Timothy", 55 => "2 Timothy",
        56 => "Titus", 57 => "Philemon", 58 => "Hebrews", 59 => "James",
        60 => "1 Peter", 61 => "2 Peter", 62 => "1 John", 63 => "2 John",
        64 => "3 John", 65 => "Jude", 66 => "Revelation",
        67 => "Tobit", 68 => "Judith", 69 => "Additions to Esther", 70 => "Wisdom",
        71 => "Sirach", 72 => "Baruch", 73 => "Letter of Jeremiah",
        74 => "Prayer of Azariah", 75 => "Susanna", 76 => "Bel and the Dragon",
        77 => "1 Maccabees", 78 => "2 Maccabees", 79 => "1 Esdras",
        80 => "Prayer of Manasseh", 81 => "Psalm 151", 82 => "3 Maccabees",
        83 => "2 Esdras", 84 => "4 Maccabees", 85 => "Odes", 86 => "Psalms of Solomon",
        _ => "Book",
    }
}

fn usfm_code(id: i32) -> &'static str {
    match id {
        1 => "GEN", 2 => "EXO", 3 => "LEV", 4 => "NUM", 5 => "DEU", 6 => "JOS", 7 => "JDG",
        8 => "RUT", 9 => "1SA", 10 => "2SA", 11 => "1KI", 12 => "2KI", 13 => "1CH", 14 => "2CH",
        15 => "EZR", 16 => "NEH", 17 => "EST", 18 => "JOB", 19 => "PSA", 20 => "PRO", 21 => "ECC",
        22 => "SNG", 23 => "ISA", 24 => "JER", 25 => "LAM", 26 => "EZK", 27 => "DAN", 28 => "HOS",
        29 => "JOL", 30 => "AMO", 31 => "OBA", 32 => "JON", 33 => "MIC", 34 => "NAM", 35 => "HAB",
        36 => "ZEP", 37 => "HAG", 38 => "ZEC", 39 => "MAL", 40 => "MAT", 41 => "MRK", 42 => "LUK",
        43 => "JHN", 44 => "ACT", 45 => "ROM", 46 => "1CO", 47 => "2CO", 48 => "GAL", 49 => "EPH",
        50 => "PHP", 51 => "COL", 52 => "1TH", 53 => "2TH", 54 => "1TI", 55 => "2TI", 56 => "TIT",
        57 => "PHM", 58 => "HEB", 59 => "JAS", 60 => "1PE", 61 => "2PE", 62 => "1JN", 63 => "2JN",
        64 => "3JN", 65 => "JUD", 66 => "REV",
        _ => "XXA",
    }
}

fn parse_ref(s: &str) -> Option<(i32, i32, i32)> {
    let mut parts = s.split(',');
    let b = parts.next()?.trim().parse::<i32>().ok()?;
    let c = parts.next()?.trim().parse::<i32>().ok()?;
    let v = parts.next()?.trim().parse::<i32>().ok()?;
    Some((b, c, v))
}

fn strip_tags(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn read_info(conn: &Connection, key: &str) -> String {
    conn.query_row("SELECT valor FROM info WHERE id = ?1", params![key], |r| r.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
        .unwrap_or_default()
}

fn write_info(conn: &Connection, key: &str, val: &str) -> Result<(), String> {
    conn.execute(
        "INSERT OR REPLACE INTO info (id, valor) VALUES (?1, ?2)",
        params![key, val],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn open_conn(state: &State<AppState>) -> Result<Connection, String> {
    let guard = state.db_path.lock().map_err(|_| "lock poisoned".to_string())?;
    let path = guard.as_ref().ok_or_else(|| "No project is currently open".to_string())?;
    Connection::open(path).map_err(|e| e.to_string())
}

fn build_project_summary(conn: &Connection, path: &Path, name: &str) -> Result<ProjectSummary, String> {
    let versification = read_info(conn, "versificacao");
    let work2_enabled = read_info(conn, "projeto.destino2") == "1";
    let active_work = if work2_enabled && read_info(conn, "projeto.destino_ativo").trim() == "2" {
        2
    } else {
        1
    };

    let mut stmt = conn
        .prepare("SELECT pare_id FROM pares")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;

    let mut book_map: BTreeMap<i32, BTreeMap<i32, ()>> = BTreeMap::new();
    let mut first_ref = String::new();
    for row in rows.flatten() {
        if let Some((b, c, _v)) = parse_ref(&row) {
            if first_ref.is_empty() {
                first_ref = row.clone();
            }
            book_map.entry(b).or_default().insert(c, ());
        }
    }

    let last_ref = read_info(conn, "ultimo.versiculo");
    let initial_ref = if !last_ref.is_empty() && parse_ref(&last_ref).is_some() {
        last_ref
    } else if !first_ref.is_empty() {
        first_ref
    } else {
        "1,1,1".to_string()
    };

    let books = book_map
        .into_iter()
        .map(|(book_id, chaps)| BookInfo {
            book_id,
            name: book_name(book_id).to_string(),
            chapters: chaps.into_keys().collect(),
        })
        .collect();

    Ok(ProjectSummary {
        name: name.to_string(),
        path: path.to_string_lossy().to_string(),
        versification,
        work2_enabled,
        active_work,
        books,
        initial_ref,
    })
}

fn projects_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    let dir = base.join("projects");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn exports_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?;
    let dir = base.join("exports");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[tauri::command]
fn open_project_file(
    app: AppHandle,
    state: State<AppState>,
    source_path: String,
) -> Result<ProjectSummary, String> {
    let src = Path::new(&source_path);
    if !src.exists() {
        return Err(format!("File not found: {}", source_path));
    }
    let file_name = src
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("project.tbm")
        .to_string();
    let dest = projects_dir(&app)?.join(&file_name);
    if src != dest {
        fs::copy(src, &dest).map_err(|e| format!("Failed to copy project: {}", e))?;
    }
    let conn = Connection::open(&dest).map_err(|e| e.to_string())?;
    let summary = build_project_summary(&conn, &dest, &file_name)?;
    *state.db_path.lock().map_err(|_| "lock poisoned".to_string())? = Some(dest);
    *state.project_name.lock().map_err(|_| "lock poisoned".to_string())? = file_name;
    Ok(summary)
}

#[tauri::command]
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
    let dest = projects_dir(&app)?.join(&clean_name);
    fs::write(&dest, &raw).map_err(|e| format!("Failed to save project: {}", e))?;
    let conn = Connection::open(&dest).map_err(|e| e.to_string())?;
    let summary = build_project_summary(&conn, &dest, &clean_name)?;
    *state.db_path.lock().map_err(|_| "lock poisoned".to_string())? = Some(dest);
    *state.project_name.lock().map_err(|_| "lock poisoned".to_string())? = clean_name;
    Ok(summary)
}

#[tauri::command]
fn list_recent_projects(app: AppHandle) -> Result<Vec<String>, String> {
    let dir = projects_dir(&app)?;
    let mut out = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        if let Ok(e) = entry {
            let p = e.path();
            if p.is_file() {
                if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                    let low = name.to_lowercase();
                    if low.ends_with(".tbm") || low.ends_with(".bib") {
                        out.push(p.to_string_lossy().to_string());
                    }
                }
            }
        }
    }
    out.sort();
    Ok(out)
}

#[tauri::command]
fn list_chapter_verses(
    state: State<AppState>,
    book_id: i32,
    chapter: i32,
) -> Result<Vec<VerseSummaryItem>, String> {
    let conn = open_conn(&state)?;
    let prefix = format!("{},{},%", book_id, chapter);
    let mut stmt = conn
        .prepare("SELECT pare_id, pare_situacao, pare_texto_destino FROM pares WHERE pare_id LIKE ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![prefix], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<i32>>(1)?.unwrap_or(0),
                r.get::<_, Option<String>>(2)?.unwrap_or_default(),
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut list = Vec::new();
    for row in rows.flatten() {
        if let Some((b, c, v)) = parse_ref(&row.0) {
            if b == book_id && c == chapter {
                list.push(VerseSummaryItem {
                    pare_id: row.0,
                    book: b,
                    chapter: c,
                    verse: v,
                    status: row.1,
                    preview: strip_tags(&row.2),
                });
            }
        }
    }
    list.sort_by_key(|x| x.verse);
    Ok(list)
}

#[tauri::command]
fn get_verse(state: State<AppState>, pare_id: String) -> Result<VerseData, String> {
    let conn = open_conn(&state)?;
    let work2_enabled = read_info(&conn, "projeto.destino2") == "1";
    let active_work = if work2_enabled && read_info(&conn, "projeto.destino_ativo").trim() == "2" {
        2
    } else {
        1
    };

    let row = conn
        .query_row(
            "SELECT pare_texto_origem, pare_texto_destino, pare_texto_consulta1, pare_texto_consulta2, pare_pares, pare_situacao, pare_comentarios FROM pares WHERE pare_id = ?1",
            params![pare_id],
            |r| {
                Ok(VerseData {
                    pare_id: pare_id.clone(),
                    source: r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                    work_text: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    ref1: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    ref2: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    pairs: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                    status: r.get::<_, Option<i32>>(5)?.unwrap_or(0),
                    comments: r.get::<_, Option<String>>(6)?.unwrap_or_default(),
                    work2_enabled,
                    active_work,
                })
            },
        )
        .map_err(|e| e.to_string())?;

    let _ = write_info(&conn, "ultimo.versiculo", &pare_id);
    Ok(row)
}

#[tauri::command]
fn save_verse_text(
    state: State<AppState>,
    pare_id: String,
    work_text: String,
) -> Result<(), String> {
    let conn = open_conn(&state)?;
    conn.execute(
        "UPDATE pares SET pare_texto_destino = ?1 WHERE pare_id = ?2",
        params![work_text, pare_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn save_verse_pairs(
    state: State<AppState>,
    pare_id: String,
    pairs: String,
    status: Option<i32>,
) -> Result<(), String> {
    let conn = open_conn(&state)?;
    if let Some(st) = status {
        conn.execute(
            "UPDATE pares SET pare_pares = ?1, pare_situacao = ?2 WHERE pare_id = ?3",
            params![pairs, st, pare_id],
        )
        .map_err(|e| e.to_string())?;
    } else {
        conn.execute(
            "UPDATE pares SET pare_pares = ?1 WHERE pare_id = ?2",
            params![pairs, pare_id],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn set_verse_status(
    state: State<AppState>,
    pare_id: String,
    status: i32,
) -> Result<(), String> {
    let conn = open_conn(&state)?;
    conn.execute(
        "UPDATE pares SET pare_situacao = ?1 WHERE pare_id = ?2",
        params![status, pare_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn save_verse_comments(
    state: State<AppState>,
    pare_id: String,
    comments: String,
) -> Result<(), String> {
    let conn = open_conn(&state)?;
    conn.execute(
        "UPDATE pares SET pare_comentarios = ?1 WHERE pare_id = ?2",
        params![comments, pare_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn get_chapter_view(
    state: State<AppState>,
    book_id: i32,
    chapter: i32,
    panel: String,
) -> Result<Vec<ChapterLine>, String> {
    let conn = open_conn(&state)?;
    let prefix = format!("{},{},%", book_id, chapter);
    let col = match panel.as_str() {
        "source" => "pare_texto_origem",
        "ref1" => "pare_texto_consulta1",
        "ref2" => "pare_texto_consulta2",
        _ => "pare_texto_destino",
    };
    let sql = format!(
        "SELECT pare_id, {}, pare_texto_origem, pare_situacao FROM pares WHERE pare_id LIKE ?1",
        col
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![prefix], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                r.get::<_, Option<i32>>(3)?.unwrap_or(0),
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut lines = Vec::new();
    for row in rows.flatten() {
        if let Some((b, c, v)) = parse_ref(&row.0) {
            if b == book_id && c == chapter {
                lines.push(ChapterLine {
                    pare_id: row.0,
                    verse: v,
                    text: row.1,
                    source: row.2,
                    status: row.3,
                });
            }
        }
    }
    lines.sort_by_key(|x| x.verse);
    Ok(lines)
}

#[tauri::command]
fn prepare_export_project(
    app: AppHandle,
    state: State<AppState>,
) -> Result<(String, String), String> {
    let guard = state.db_path.lock().map_err(|_| "lock poisoned".to_string())?;
    let src = guard.as_ref().ok_or_else(|| "No project open".to_string())?;
    let name = state
        .project_name
        .lock()
        .map_err(|_| "lock poisoned".to_string())?
        .clone();
    let out = exports_dir(&app)?.join(&name);
    fs::copy(src, &out).map_err(|e| e.to_string())?;
    Ok((out.to_string_lossy().to_string(), name))
}

#[tauri::command]
fn export_usfm_book(
    app: AppHandle,
    state: State<AppState>,
    book_id: i32,
) -> Result<(String, String), String> {
    let conn = open_conn(&state)?;
    let prefix = format!("{},%", book_id);
    let mut stmt = conn
        .prepare("SELECT pare_id, pare_texto_destino FROM pares WHERE pare_id LIKE ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![prefix], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?.unwrap_or_default(),
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut by_chap: BTreeMap<i32, Vec<(i32, String)>> = BTreeMap::new();
    for row in rows.flatten() {
        if let Some((b, c, v)) = parse_ref(&row.0) {
            if b == book_id {
                by_chap.entry(c).or_default().push((v, strip_tags(&row.1)));
            }
        }
    }

    let code = usfm_code(book_id);
    let bname = book_name(book_id);
    let mut usfm = format!("\\id {}\n\\h {}\n\\mt1 {}\n", code, bname, bname);
    for (chap, mut verses) in by_chap {
        verses.sort_by_key(|x| x.0);
        usfm.push_str(&format!("\\c {}\n\\p\n", chap));
        for (v, txt) in verses {
            let clean = txt.trim();
            if !clean.is_empty() {
                usfm.push_str(&format!("\\v {} {}\n", v, clean));
            }
        }
    }

    let file_name = format!("{:02}_{}.usfm", book_id, code);
    let out = exports_dir(&app)?.join(&file_name);
    fs::write(&out, usfm).map_err(|e| e.to_string())?;
    Ok((out.to_string_lossy().to_string(), file_name))
}

#[tauri::command]
fn get_github_config(state: State<AppState>) -> Result<GitHubConfig, String> {
    let conn = open_conn(&state)?;
    let repo_url = read_info(&conn, "github.repo");
    let mut owner = read_info(&conn, "github.owner");
    let mut repo = read_info(&conn, "github.name");
    if owner.is_empty() && repo_url.contains("github.com/") {
        let tail = repo_url.split("github.com/").nth(1).unwrap_or("");
        let parts: Vec<&str> = tail.trim_end_matches(".git").split('/').collect();
        if parts.len() >= 2 {
            owner = parts[0].to_string();
            repo = parts[1].to_string();
        }
    }
    let branch = {
        let b = read_info(&conn, "github.branch");
        if b.is_empty() { "main".to_string() } else { b }
    };
    let folder = read_info(&conn, "github.folder");
    let token = read_info(&conn, "github.mobile_token");
    Ok(GitHubConfig { owner, repo, branch, folder, token })
}

#[tauri::command]
fn save_github_config(state: State<AppState>, cfg: GitHubConfig) -> Result<(), String> {
    let conn = open_conn(&state)?;
    write_info(&conn, "github.owner", cfg.owner.trim())?;
    write_info(&conn, "github.name", cfg.repo.trim())?;
    write_info(&conn, "github.branch", cfg.branch.trim())?;
    write_info(&conn, "github.folder", cfg.folder.trim())?;
    write_info(&conn, "github.mobile_token", cfg.token.trim())?;
    Ok(())
}

#[tauri::command]
fn github_commit_book(state: State<AppState>, book_id: i32) -> Result<String, String> {
    let conn = open_conn(&state)?;
    let cfg = get_github_config(state)?;
    if cfg.owner.is_empty() || cfg.repo.is_empty() || cfg.token.is_empty() {
        return Err("Set GitHub Owner, Repo, and Token in GitHub settings first.".to_string());
    }

    let prefix = format!("{},%", book_id);
    let mut stmt = conn
        .prepare("SELECT pare_id, pare_texto_destino FROM pares WHERE pare_id LIKE ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![prefix], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?.unwrap_or_default(),
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut entries: Vec<(i32, i32, String)> = Vec::new();
    for row in rows.flatten() {
        if let Some((b, c, v)) = parse_ref(&row.0) {
            if b == book_id {
                let clean = strip_tags(&row.1).replace(['\r', '\n'], " ").trim().to_string();
                if !clean.is_empty() {
                    entries.push((c, v, clean));
                }
            }
        }
    }
    entries.sort_by_key(|x| (x.0, x.1));
    if entries.is_empty() {
        return Err("No Work Text verses found in this book to commit.".to_string());
    }

    let bname = book_name(book_id);
    let file_title = format!("{:02} {}", book_id, bname);
    let remote_path = if cfg.folder.trim().is_empty() {
        file_title.clone()
    } else {
        format!("{}/{}", cfg.folder.trim_matches('/'), file_title)
    };

    let mut body_text = String::new();
    for (c, v, txt) in entries {
        body_text.push_str(&format!("{} {}:{} {}\n", bname, c, v, txt));
    }

    let api_url = format!(
        "https://api.github.com/repos/{}/{}/contents/{}",
        cfg.owner, cfg.repo, remote_path.replace(' ', "%20")
    );
    let auth_header = format!("Bearer {}", cfg.token);

    let mut existing_sha: Option<String> = None;
    let get_resp = ureq::get(&format!("{}?ref={}", api_url, cfg.branch))
        .set("Authorization", &auth_header)
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", "TBM-for-Android")
        .call();

    if let Ok(resp) = get_resp {
        if let Ok(json) = resp.into_json::<serde_json::Value>() {
            if let Some(sha) = json.get("sha").and_then(|s| s.as_str()) {
                existing_sha = Some(sha.to_string());
            }
        }
    }

    let encoded = base64::engine::general_purpose::STANDARD.encode(body_text.as_bytes());
    let mut payload: HashMap<&str, serde_json::Value> = HashMap::new();
    payload.insert("message", serde_json::json!(format!("Update {} from TBM Android", bname)));
    payload.insert("content", serde_json::json!(encoded));
    payload.insert("branch", serde_json::json!(cfg.branch));
    if let Some(sha) = existing_sha {
        payload.insert("sha", serde_json::json!(sha));
    }

    let put_resp = ureq::put(&api_url)
        .set("Authorization", &auth_header)
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", "TBM-for-Android")
        .send_json(serde_json::json!(payload))
        .map_err(|e| format!("GitHub commit failed: {}", e))?;

    let status = put_resp.status();
    if status >= 200 && status < 300 {
        Ok(format!("Committed {} to {}/{} ({})", remote_path, cfg.owner, cfg.repo, cfg.branch))
    } else {
        Err(format!("GitHub returned HTTP {}", status))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            db_path: Mutex::new(None),
            project_name: Mutex::new(String::new()),
        })
        .invoke_handler(tauri::generate_handler![
            open_project_file,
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
            get_github_config,
            save_github_config,
            github_commit_book,
        ])
        .run(tauri::generate_context!())
        .expect("error while running TBM for Android");
}
