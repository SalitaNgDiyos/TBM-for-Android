// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//! theWord dictionaries (.dct.twm, SQLite): the TGBEL Greek lexicon (GBL-EPV,
//! keyed by Strong's number) and a morph-code dictionary (keyed by code, such
//! as RMAC/PMAD "V-AAI-3S"). Entries are read from `content_search`, the plain
//! text copy theWord keeps beside the RTF; the RTF is used only when that copy
//! is missing.

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use std::io::Read;
use std::path::Path;

#[derive(Serialize, Clone, Debug, Default)]
pub struct DictInfo {
    pub title: String,
    pub abbrev: String,
    pub entries: i64,
}

/// One piece of formatted text inside a paragraph.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct DictRun {
    pub t: String,
    pub b: bool,
    pub i: bool,
    pub u: bool,
    pub sup: bool,
    /// size in half-points, as the RTF gives it (20 = the body size)
    pub sz: u16,
    /// 0 = body font, 1 = Greek font, 2 = Hebrew font
    pub font: u8,
    /// "#rrggbb" when the entry sets a colour
    pub color: Option<String>,
}

/// A paragraph with the indents and spacing the PC shows (twips: 20 = 1 pt).
#[derive(Serialize, Clone, Debug, Default)]
pub struct DictPara {
    pub li: i32,
    pub fi: i32,
    pub sb: i32,
    pub sa: i32,
    pub runs: Vec<DictRun>,
}

impl DictPara {
    pub fn plain(&self) -> String {
        self.runs.iter().map(|r| r.t.as_str()).collect::<String>().trim().to_string()
    }
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct LexEntry {
    pub number: String,
    pub found: bool,
    pub headword: String,
    pub part_of_speech: String,
    pub short: String,
    /// the first definition lines, laid out like the PC
    pub short_paras: Vec<DictPara>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct MorphEntry {
    pub code: String,
    pub found: bool,
    pub lines: Vec<String>,
}

// On Android a file chosen in place reaches us as "/proc/self/fd/N". SQLite
// normally follows that link to the file's real path (in Download, say), which
// the app may not open; this copy of the default file system keeps the name as
// given, so SQLite opens the handle the phone granted.
const FD_VFS: &[u8] = b"tbm_fd\0";

unsafe extern "C" fn path_as_given(
    _vfs: *mut rusqlite::ffi::sqlite3_vfs,
    name: *const std::os::raw::c_char,
    n_out: std::os::raw::c_int,
    out: *mut std::os::raw::c_char,
) -> std::os::raw::c_int {
    let len = std::ffi::CStr::from_ptr(name).to_bytes().len();
    if len + 1 > n_out.max(0) as usize {
        return rusqlite::ffi::SQLITE_CANTOPEN;
    }
    std::ptr::copy_nonoverlapping(name, out, len + 1);
    rusqlite::ffi::SQLITE_OK
}

type OpenFn = unsafe extern "C" fn(*const std::os::raw::c_char, std::os::raw::c_int, std::os::raw::c_int) -> std::os::raw::c_int;
static mut REAL_OPEN: Option<OpenFn> = None;

// For "/proc/self/fd/N" SQLite is handed a copy of the handle N the phone
// granted. Opening the file again (through the link or its real path) is
// refused on Android, so it is never opened a second time. Only read-only
// opens of exactly that form are served this way; everything else is a
// normal open.
unsafe extern "C" fn open_allowing_fd(
    path: *const std::os::raw::c_char,
    flags: std::os::raw::c_int,
    mode: std::os::raw::c_int,
) -> std::os::raw::c_int {
    let name = std::ffi::CStr::from_ptr(path).to_bytes();
    if let Some(num) = name.strip_prefix(b"/proc/self/fd/") {
        let read_only = flags & libc::O_ACCMODE == libc::O_RDONLY && flags & libc::O_CREAT == 0;
        if read_only && !num.is_empty() && num.iter().all(u8::is_ascii_digit) {
            if let Ok(n) = std::str::from_utf8(num).unwrap_or("").parse::<libc::c_int>() {
                return libc::fcntl(n, libc::F_DUPFD_CLOEXEC, 0);
            }
        }
    }
    match REAL_OPEN {
        Some(f) => f(path, flags, mode),
        None => libc::open(path, flags, mode as libc::c_uint),
    }
}

fn register_fd_vfs() -> bool {
    static REG: std::sync::Once = std::sync::Once::new();
    static mut OK: bool = false;
    REG.call_once(|| unsafe {
        let base = rusqlite::ffi::sqlite3_vfs_find(std::ptr::null());
        if base.is_null() {
            return;
        }
        let mut v: rusqlite::ffi::sqlite3_vfs = std::ptr::read(base);
        v.zName = FD_VFS.as_ptr() as *const std::os::raw::c_char;
        v.xFullPathname = Some(path_as_given);
        v.pNext = std::ptr::null_mut();
        let (Some(get), Some(set)) = (v.xGetSystemCall, v.xSetSystemCall) else { return };
        let real = get(base, b"open\0".as_ptr() as *const std::os::raw::c_char);
        if real.is_none() {
            return;
        }
        REAL_OPEN = Some(std::mem::transmute::<unsafe extern "C" fn(), OpenFn>(real.unwrap()));
        let mine: unsafe extern "C" fn() = std::mem::transmute::<OpenFn, unsafe extern "C" fn()>(open_allowing_fd);
        if set(base, b"open\0".as_ptr() as *const std::os::raw::c_char, Some(mine)) != rusqlite::ffi::SQLITE_OK {
            return;
        }
        OK = rusqlite::ffi::sqlite3_vfs_register(Box::into_raw(Box::new(v)), 0) == rusqlite::ffi::SQLITE_OK;
    });
    unsafe { OK }
}

pub fn open_dictionary(path: &Path) -> Result<Connection, String> {
    let p = path.to_string_lossy();
    let conn = if p.starts_with("/proc/self/fd/") && register_fd_vfs() {
        // immutable: read only, no lock or journal files beside the handle
        Connection::open_with_flags_and_vfs(
            format!("file:{}?immutable=1", p),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
            "tbm_fd",
        )
    } else {
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
    }
    .map_err(|e| format!("Cannot open the dictionary: {}", e))?;
    Ok(conn)
}

fn config(conn: &Connection, name: &str) -> String {
    conn.query_row("SELECT value FROM config WHERE name = ?1", params![name], |r| {
        r.get::<_, Option<String>>(0)
    })
    .optional()
    .ok()
    .flatten()
    .flatten()
    .unwrap_or_default()
}

/// Checks that the file is a theWord dictionary and describes it.
pub fn describe(path: &Path) -> Result<DictInfo, String> {
    let conn = open_dictionary(path)?;
    let entries: i64 = conn
        .query_row("SELECT count(*) FROM topics", [], |r| r.get(0))
        .map_err(|_| "This file is not a theWord dictionary (.dct.twm): it has no topics.".to_string())?;
    let kind = config(&conn, "type");
    if !kind.is_empty() && kind.trim() != "1" {
        return Err("This theWord module is not a dictionary.".to_string());
    }
    Ok(DictInfo { title: config(&conn, "title"), abbrev: config(&conn, "abbrev"), entries })
}

/// Copies the .twm out of a .zip (the TGBEL release asset) to `dest`.
pub fn extract_twm_from_zip(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let file = std::fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("Cannot read the .zip: {}", e))?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_file() && entry.name().to_lowercase().ends_with(".twm") {
            let mut out = std::fs::File::create(dest).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut out).map_err(|e| format!("Cannot unpack the dictionary: {}", e))?;
            return Ok(());
        }
    }
    Err("The .zip holds no .twm dictionary.".to_string())
}

fn topic_id(conn: &Connection, subject: &str) -> Option<i64> {
    conn.query_row(
        "SELECT id FROM topics WHERE subject = ?1 COLLATE NOCASE AND IFNULL(content_type, '') <> 'meta' LIMIT 1",
        params![subject],
        |r| r.get::<_, i64>(0),
    )
    .optional()
    .ok()
    .flatten()
}

/// A column stored as a blob or as text (modules written by other tools use either).
fn bytes_of(r: &rusqlite::Row) -> rusqlite::Result<Vec<u8>> {
    use rusqlite::types::ValueRef;
    Ok(match r.get_ref(0)? {
        ValueRef::Blob(b) => b.to_vec(),
        ValueRef::Text(t) => t.to_vec(),
        _ => Vec::new(),
    })
}

/// Plain text of a topic, one line per paragraph, without the RTF font-table
/// residue some entries start with.
pub fn topic_text(conn: &Connection, id: i64) -> String {
    let plain: Option<Vec<u8>> = conn
        .query_row("SELECT data FROM content_search WHERE topic_id = ?1", params![id], |r| r.get(0))
        .optional()
        .ok()
        .flatten();
    let text = match plain {
        Some(bytes) if !bytes.is_empty() => {
            let units: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            String::from_utf16_lossy(&units)
        }
        _ => {
            let rtf: Option<Vec<u8>> = conn
                .query_row("SELECT data FROM content WHERE topic_id = ?1", params![id], |r| bytes_of(r))
                .optional()
                .ok()
                .flatten();
            rtf.map(|b| rtf_to_text(&String::from_utf8_lossy(&b))).unwrap_or_default()
        }
    };
    clean_lines(&text).join("\n")
}

fn clean_lines(text: &str) -> Vec<String> {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .split('\n')
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .filter(|l| !(l.contains(";;") || (l.ends_with(';') && l.matches(';').count() >= 2)))
        .collect()
}

/// Very small RTF reader: drops groups such as the font table, control words
/// and braces, and turns \par into new lines; \uN escapes become characters.
pub fn rtf_to_text(rtf: &str) -> String {
    let mut out = String::new();
    let chars: Vec<char> = rtf.chars().collect();
    let mut i = 0;
    let mut skip_depth: Option<usize> = None;
    let mut depth = 0usize;
    while i < chars.len() {
        let c = chars[i];
        match c {
            '{' => {
                depth += 1;
                if skip_depth.is_none() {
                    let rest: String = chars[i + 1..chars.len().min(i + 12)].iter().collect();
                    if rest.starts_with("\\fonttbl") || rest.starts_with("\\colortbl") || rest.starts_with("\\*")
                        || rest.starts_with("\\stylesheet") || rest.starts_with("\\info")
                    {
                        skip_depth = Some(depth);
                    }
                }
                i += 1;
            }
            '}' => {
                if skip_depth == Some(depth) {
                    skip_depth = None;
                }
                depth = depth.saturating_sub(1);
                i += 1;
            }
            '\\' => {
                i += 1;
                if i >= chars.len() {
                    break;
                }
                let n = chars[i];
                if n == '\\' || n == '{' || n == '}' {
                    if skip_depth.is_none() {
                        out.push(n);
                    }
                    i += 1;
                    continue;
                }
                if n == '\'' && i + 2 < chars.len() {
                    i += 3; // hex escape in the code page: dropped
                    continue;
                }
                let start = i;
                while i < chars.len() && chars[i].is_ascii_alphabetic() {
                    i += 1;
                }
                let word: String = chars[start..i].iter().collect();
                let nstart = i;
                if i < chars.len() && (chars[i] == '-' || chars[i].is_ascii_digit()) {
                    i += 1;
                    while i < chars.len() && chars[i].is_ascii_digit() {
                        i += 1;
                    }
                }
                let num: String = chars[nstart..i].iter().collect();
                if i < chars.len() && chars[i] == ' ' {
                    i += 1;
                }
                if skip_depth.is_some() {
                    continue;
                }
                match word.as_str() {
                    "par" | "line" => out.push('\n'),
                    "tab" => out.push(' '),
                    "u" => {
                        if let Ok(v) = num.parse::<i32>() {
                            let v = if v < 0 { v + 65536 } else { v } as u32;
                            if let Some(ch) = char::from_u32(v) {
                                out.push(ch);
                            }
                        }
                        // skip the fallback character that follows \uN
                        if i < chars.len() && chars[i] == '?' {
                            i += 1;
                        }
                    }
                    _ => {}
                }
            }
            '\r' | '\n' => i += 1,
            _ => {
                if skip_depth.is_none() {
                    out.push(c);
                }
                i += 1;
            }
        }
    }
    out
}

// ---- RTF with its layout: paragraphs, indents, bold, italic, fonts, colours ----

#[derive(Clone)]
struct Fmt {
    b: bool,
    i: bool,
    u: bool,
    sup: bool,
    font: usize,
    cf: usize,
    fs: u16,
}

impl Fmt {
    fn plain() -> Fmt {
        Fmt { b: false, i: false, u: false, sup: false, font: 0, cf: 0, fs: 20 }
    }
}

fn cp1252(b: u8) -> char {
    match b {
        0x80 => '€',
        0x85 => '…',
        0x91 => '\u{2018}',
        0x92 => '\u{2019}',
        0x93 => '\u{201C}',
        0x94 => '\u{201D}',
        0x95 => '•',
        0x96 => '–',
        0x97 => '—',
        0x99 => '™',
        _ => b as char,
    }
}

/// Index just past the group that opens at `open` (the position of '{').
fn group_end(chars: &[char], open: usize) -> usize {
    let mut depth = 0usize;
    let mut i = open;
    while i < chars.len() {
        match chars[i] {
            '\\' => i += 1, // skips an escaped brace
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return i + 1;
                }
            }
            _ => {}
        }
        i += 1;
    }
    chars.len()
}

fn digits_after(s: &str, key: &str) -> Option<i32> {
    let p = s.find(key)? + key.len();
    let rest = &s[p..];
    let end = rest.find(|c: char| !(c.is_ascii_digit() || c == '-')).unwrap_or(rest.len());
    rest[..end].parse().ok()
}

/// Font number -> 0 body, 1 Greek, 2 Hebrew (from \fcharset161 / \fcharset177).
fn font_kinds(chars: &[char]) -> std::collections::HashMap<usize, u8> {
    let mut map = std::collections::HashMap::new();
    let text: String = chars.iter().collect();
    let Some(start) = text.find("{\\fonttbl") else { return map };
    let byte_to_char = |b: usize| text[..b].chars().count();
    let open = byte_to_char(start);
    let close = group_end(chars, open);
    let table: String = chars[open..close].iter().collect();
    for part in table.split("{\\f").skip(1) {
        let num: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(n) = num.parse::<usize>() {
            let kind = match digits_after(part, "\\fcharset") {
                Some(161) => 1,
                Some(177) => 2,
                _ => 0,
            };
            map.insert(n, kind);
        }
    }
    map
}

fn colour_table(chars: &[char]) -> Vec<Option<String>> {
    let text: String = chars.iter().collect();
    let Some(start) = text.find("{\\colortbl") else { return vec![None] };
    let open = text[..start].chars().count();
    let close = group_end(chars, open);
    let table: String = chars[open..close].iter().collect();
    let body = table.trim_start_matches("{\\colortbl").trim_end_matches('}');
    body.split(';')
        .map(|seg| {
            let (r, g, b) = (digits_after(seg, "\\red")?, digits_after(seg, "\\green")?, digits_after(seg, "\\blue")?);
            Some(format!("#{:02x}{:02x}{:02x}", r.clamp(0, 255), g.clamp(0, 255), b.clamp(0, 255)))
        })
        .collect()
}

/// Reads theWord's RTF into paragraphs, keeping the layout the PC shows.
pub fn rtf_paragraphs(rtf: &str) -> Vec<DictPara> {
    let chars: Vec<char> = rtf.chars().collect();
    let kinds = font_kinds(&chars);
    let colours = colour_table(&chars);
    let mut paras: Vec<DictPara> = Vec::new();
    let mut cur = DictPara { sa: 0, ..Default::default() };
    let mut stack: Vec<(Fmt, bool)> = Vec::new(); // format and "skip this group"
    let mut fmt = Fmt::plain();
    let mut skip = false;
    let mut uc: usize = 1;
    let mut i = 0;
    let push_char = |cur: &mut DictPara, fmt: &Fmt, ch: char| {
        let color = colours.get(fmt.cf).cloned().flatten();
        let font = kinds.get(&fmt.font).copied().unwrap_or(0);
        if let Some(last) = cur.runs.last_mut() {
            if last.b == fmt.b && last.i == fmt.i && last.u == fmt.u && last.sup == fmt.sup
                && last.sz == fmt.fs && last.font == font && last.color == color
            {
                last.t.push(ch);
                return;
            }
        }
        cur.runs.push(DictRun { t: ch.to_string(), b: fmt.b, i: fmt.i, u: fmt.u, sup: fmt.sup, sz: fmt.fs, font, color });
    };
    while i < chars.len() {
        let c = chars[i];
        match c {
            '{' => {
                stack.push((fmt.clone(), skip));
                if !skip {
                    let rest: String = chars[i + 1..chars.len().min(i + 14)].iter().collect();
                    if rest.starts_with("\\fonttbl") || rest.starts_with("\\colortbl") || rest.starts_with("\\*")
                        || rest.starts_with("\\stylesheet") || rest.starts_with("\\info")
                    {
                        skip = true;
                    }
                }
                i += 1;
            }
            '}' => {
                if let Some((f, s)) = stack.pop() {
                    fmt = f;
                    skip = s;
                }
                i += 1;
            }
            '\\' => {
                i += 1;
                if i >= chars.len() {
                    break;
                }
                let n = chars[i];
                if n == '\\' || n == '{' || n == '}' {
                    if !skip {
                        push_char(&mut cur, &fmt, n);
                    }
                    i += 1;
                    continue;
                }
                if n == '\'' {
                    if i + 2 < chars.len() {
                        let h: String = chars[i + 1..i + 3].iter().collect();
                        if !skip {
                            if let Ok(b) = u8::from_str_radix(&h, 16) {
                                push_char(&mut cur, &fmt, cp1252(b));
                            }
                        }
                        i += 3;
                    } else {
                        i += 1;
                    }
                    continue;
                }
                if n == '~' {
                    if !skip {
                        push_char(&mut cur, &fmt, '\u{a0}');
                    }
                    i += 1;
                    continue;
                }
                let start = i;
                while i < chars.len() && chars[i].is_ascii_alphabetic() {
                    i += 1;
                }
                let word: String = chars[start..i].iter().collect();
                let nstart = i;
                if i < chars.len() && (chars[i] == '-' || chars[i].is_ascii_digit()) {
                    i += 1;
                    while i < chars.len() && chars[i].is_ascii_digit() {
                        i += 1;
                    }
                }
                let num: Option<i32> = chars[nstart..i].iter().collect::<String>().parse().ok();
                if i < chars.len() && chars[i] == ' ' {
                    i += 1;
                }
                if word == "uc" {
                    uc = num.unwrap_or(1).max(0) as usize;
                    continue;
                }
                if skip {
                    continue;
                }
                let on = num != Some(0);
                match word.as_str() {
                    "par" => {
                        paras.push(std::mem::take(&mut cur));
                    }
                    "pard" => {
                        cur.li = 0;
                        cur.fi = 0;
                        cur.sb = 0;
                        cur.sa = 0;
                    }
                    "li" => cur.li = num.unwrap_or(0),
                    "fi" => cur.fi = num.unwrap_or(0),
                    "sb" => cur.sb = num.unwrap_or(0),
                    "sa" => cur.sa = num.unwrap_or(0),
                    "plain" => fmt = Fmt::plain(),
                    "b" => fmt.b = on,
                    "i" => fmt.i = on,
                    "ul" => fmt.u = on,
                    "ulnone" => fmt.u = false,
                    "super" => fmt.sup = true,
                    "nosupersub" => fmt.sup = false,
                    "f" => fmt.font = num.unwrap_or(0).max(0) as usize,
                    "fs" => fmt.fs = num.unwrap_or(20).clamp(6, 120) as u16,
                    "cf" => fmt.cf = num.unwrap_or(0).max(0) as usize,
                    "tab" => push_char(&mut cur, &fmt, ' '),
                    "line" => push_char(&mut cur, &fmt, '\n'),
                    "u" => {
                        if let Some(v) = num {
                            let v = if v < 0 { v + 65536 } else { v } as u32;
                            if let Some(ch) = char::from_u32(v) {
                                push_char(&mut cur, &fmt, ch);
                            }
                        }
                        i = (i + uc).min(chars.len()); // the fallback characters
                    }
                    _ => {}
                }
            }
            '\r' | '\n' => i += 1,
            _ => {
                if !skip {
                    push_char(&mut cur, &fmt, c);
                }
                i += 1;
            }
        }
    }
    if !cur.runs.is_empty() {
        paras.push(cur);
    }
    // Trim the line ends and drop a run of empty paragraphs at either end.
    for p in paras.iter_mut() {
        if let Some(l) = p.runs.last_mut() {
            l.t = l.t.trim_end().to_string();
        }
        p.runs.retain(|r| !r.t.is_empty());
    }
    while paras.last().map_or(false, |p| p.runs.is_empty()) {
        paras.pop();
    }
    while paras.first().map_or(false, |p| p.runs.is_empty()) {
        paras.remove(0);
    }
    paras
}

/// A topic with its layout; plain lines when the entry holds no RTF.
pub fn topic_paragraphs(conn: &Connection, id: i64) -> Vec<DictPara> {
    let rtf: Option<Vec<u8>> = conn
        .query_row("SELECT data FROM content WHERE topic_id = ?1", params![id], |r| bytes_of(r))
        .optional()
        .ok()
        .flatten();
    if let Some(bytes) = rtf {
        let s = String::from_utf8_lossy(&bytes);
        if s.trim_start().starts_with("{\\rtf") {
            let paras = rtf_paragraphs(&s);
            if paras.iter().any(|p| !p.runs.is_empty()) {
                return paras;
            }
        }
    }
    topic_text(conn, id)
        .lines()
        .map(|l| DictPara {
            sa: 120,
            runs: vec![DictRun { t: l.to_string(), sz: 20, ..Default::default() }],
            ..Default::default()
        })
        .collect()
}

/// The paragraphs of the first definition, as the PC lays them out.
pub fn short_paragraphs(paras: &[DictPara]) -> Vec<DictPara> {
    let Some(start) = paras.iter().position(|p| p.plain().ends_with("Definition:")) else { return Vec::new() };
    let mut out = Vec::new();
    let mut chars = 0usize;
    for p in &paras[start + 1..] {
        let t = p.plain();
        if t.is_empty() {
            continue;
        }
        if t.ends_with("Definition:") || t.starts_with("OT (LXX)") || t.starts_with("NT ") {
            break;
        }
        chars += t.chars().count();
        out.push(p.clone());
        if out.len() >= 6 || chars > 360 {
            break;
        }
    }
    out
}

/// "WG2316" / "G2316" / "g02316x" -> "G2316".
pub fn normalize_strong(raw: &str) -> Option<String> {
    let s = raw.trim().trim_start_matches(['W', 'w']);
    let mut chars = s.chars();
    let letter = chars.next()?.to_ascii_uppercase();
    if letter != 'G' && letter != 'H' {
        return None;
    }
    let digits: String = chars.take_while(|c| c.is_ascii_digit()).collect();
    let n: u32 = digits.parse().ok()?;
    Some(format!("{}{}", letter, n))
}

/// Short form of a lexicon entry: headword, part of speech and the first
/// lines of the first definition.
pub fn short_entry(text: &str, number: &str) -> LexEntry {
    let lines: Vec<&str> = text.lines().collect();
    let mut e = LexEntry { number: number.to_string(), found: true, ..Default::default() };
    let mut it = lines.iter().map(|l| l.trim()).filter(|l| !l.is_empty());
    // A "Form of x" line comes before the headword in some entries.
    let mut head = it.next().unwrap_or("").to_string();
    if head.starts_with("Form of ") {
        head = it.next().unwrap_or("").to_string();
    }
    e.headword = head;
    for (i, l) in lines.iter().enumerate() {
        let l = l.trim();
        if let Some(p) = l.strip_prefix("Part of Speech:") {
            e.part_of_speech = p.trim().to_string();
        }
        if e.short.is_empty() && l.ends_with("Definition:") {
            let mut picked: Vec<String> = Vec::new();
            for d in lines[i + 1..].iter().map(|x| x.trim()).filter(|x| !x.is_empty()) {
                if d.ends_with("Definition:") || d.starts_with("OT (LXX)") || d.starts_with("NT ") {
                    break;
                }
                picked.push(d.to_string());
                if picked.len() >= 3 || picked.iter().map(|p| p.len()).sum::<usize>() > 220 {
                    break;
                }
            }
            e.short = picked.join("  ");
        }
    }
    if e.short.is_empty() {
        e.short = lines
            .iter()
            .map(|l| l.trim())
            .filter(|l| !l.is_empty() && *l != e.headword && !l.starts_with(number) && !l.starts_with("Part of Speech"))
            .take(2)
            .collect::<Vec<_>>()
            .join("  ");
    }
    e
}

pub fn lookup_lexicon(conn: &Connection, number: &str) -> LexEntry {
    match topic_id(conn, number) {
        Some(id) => {
            let mut e = short_entry(&topic_text(conn, id), number);
            e.short_paras = short_paragraphs(&topic_paragraphs(conn, id));
            e
        }
        None => LexEntry { number: number.to_string(), ..Default::default() },
    }
}

pub fn lexicon_full(conn: &Connection, number: &str) -> Option<Vec<DictPara>> {
    topic_id(conn, number).map(|id| topic_paragraphs(conn, id))
}

pub fn lookup_morph(conn: &Connection, code: &str) -> MorphEntry {
    match topic_id(conn, code) {
        Some(id) => MorphEntry {
            code: code.to_string(),
            found: true,
            lines: topic_text(conn, id)
                .lines()
                .map(str::to_string)
                .filter(|l| l != "Bible Search:" && !l.starts_with("m/") && l != "[?]")
                .collect(),
        },
        None => MorphEntry { code: code.to_string(), ..Default::default() },
    }
}

/// Reads a small file fully (used by tests).
#[allow(dead_code)]
pub fn read_all(path: &Path) -> std::io::Result<Vec<u8>> {
    let mut v = Vec::new();
    std::fs::File::open(path)?.read_to_end(&mut v)?;
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strong_numbers() {
        assert_eq!(normalize_strong("WG2316").as_deref(), Some("G2316"));
        assert_eq!(normalize_strong("g02316x").as_deref(), Some("G2316"));
        assert_eq!(normalize_strong("H430").as_deref(), Some("H430"));
        assert_eq!(normalize_strong("X1"), None);
    }

    #[test]
    fn short_entries() {
        let t = "θεός (theos)\nG2316\nPart of Speech: noun masculine\nThayer Definition:\n1) a god or goddess\n2) the Godhead, trinity\n2a) God the Father\n2b) Christ\nLSJ Definition:\nθεός, ὁ";
        let e = short_entry(t, "G2316");
        assert_eq!(e.headword, "θεός (theos)");
        assert_eq!(e.part_of_speech, "noun masculine");
        assert_eq!(e.short, "1) a god or goddess  2) the Godhead, trinity  2a) God the Father");
        let e = short_entry("Form of ὁ\nὁ / ἡ / τό (ho / hē / to)\nPart of Speech: article\nThayer Definition:\n1) the definite article", "G3588");
        assert_eq!(e.headword, "ὁ / ἡ / τό (ho / hē / to)");
    }

    /// A dictionary given as a phone file handle opens through the handle,
    /// not through the file's real path.
    #[test]
    fn opens_through_file_handle() {
        use std::os::unix::io::AsRawFd;
        let dir = std::env::temp_dir().join(format!("tbm_fd_test_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("d.dct.twm");
        let _ = std::fs::remove_file(&p);
        Connection::open(&p).unwrap().execute_batch(
            "create table config(name,value); insert into config values('type','1'),('abbrev','T');\
             create table topics(id,pid,subject,rel_order,content_type); insert into topics values(1,0,'V-AAI-3S',0,NULL);\
             create table content(topic_id,data); insert into content values(1,'{\\rtf1 Verb\\par}');").unwrap();
        let f = std::fs::File::open(&p).unwrap();
        let fd = format!("/proc/self/fd/{}", f.as_raw_fd());
        // As on Android: the handle is granted, but opening the file again is
        // refused (seen only when the test runs as an ordinary user, not root).
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o000)).unwrap();
        let c = open_dictionary(Path::new(&fd)).unwrap();
        let file: String = c.query_row("select file from pragma_database_list", [], |r| r.get(0)).unwrap();
        assert_eq!(file, fd, "SQLite must keep the handle path");
        assert!(lookup_morph(&c, "V-AAI-3S").found);
        assert_eq!(describe(Path::new(&fd)).unwrap().abbrev, "T");
        drop(c);
        std::fs::remove_file(&p).unwrap();
        std::fs::remove_dir(&dir).unwrap();
    }

    #[test]
    fn rtf_layout() {
        let rtf = "{\\rtf1\\ansi\\uc0{\\fonttbl{\\f0\\fnil Segoe UI;}{\\f1\\fnil\\fcharset161 Gentium;}}{\\colortbl;\\red128\\green0\\blue0;}\n\\pard\\sb0\\sa120\\li0\\fi0 {\\plain\\f1\\fs24\\b\\cf1 \\u952 \\u949 }{\\plain\\f0\\fs20  (theos)}\\par\n\\pard\\sb0\\sa120\\li720\\fi-360 {\\plain\\f0\\fs20 2a) God\\u8217 s}\\par}";
        let p = rtf_paragraphs(rtf);
        assert_eq!(p.len(), 2);
        assert_eq!(p[0].runs[0].t, "θε");
        assert!(p[0].runs[0].b);
        assert_eq!(p[0].runs[0].font, 1);
        assert_eq!(p[0].runs[0].sz, 24);
        assert_eq!(p[0].runs[0].color.as_deref(), Some("#800000"));
        assert_eq!(p[0].plain(), "θε (theos)");
        assert_eq!((p[1].li, p[1].fi, p[1].sa), (720, -360, 120));
        assert_eq!(p[1].plain(), "2a) God\u{2019}s");
    }

    #[test]
    fn rtf_reader() {
        let t = rtf_to_text("{\\rtf1{\\fonttbl{\\f0 Segoe UI;}}\\b Theos\\b0\\par 1) a god \\u952?x\\par}");
        assert_eq!(clean_lines(&t), vec!["Theos".to_string(), "1) a god θx".to_string()]);
    }

    /// TBM_TEST_LEXICON / TBM_TEST_MORPH = paths to real dictionaries.
    #[test]
    fn real_dictionaries() {
        if let Ok(p) = std::env::var("TBM_TEST_LEXICON") {
            let c = open_dictionary(Path::new(&p)).unwrap();
            let e = lookup_lexicon(&c, "G2316");
            assert!(e.found, "G2316 not found");
            println!("{:?}", e);
            println!("{:?}", lookup_lexicon(&c, "G3588"));
            let full = lexicon_full(&c, "G2316").unwrap();
            assert!(full.len() > 10, "paragraphs: {}", full.len());
            assert_eq!(full[0].runs[0].font, 1, "headword is in the Greek font");
            assert!(full.iter().any(|p| p.li == 720 && p.fi == -360), "indented senses");
            assert!(!lookup_lexicon(&c, "G2316").short_paras.is_empty());
            println!("paras {} first {:?}", full.len(), full[0]);
            if let Ok(dir) = std::env::var("TBM_DUMP_DIR") {
                std::fs::write(format!("{}/entry_G2316.json", dir), serde_json::to_string(&full).unwrap()).unwrap();
                let lex: Vec<LexEntry> = ["G746", "G2316", "G3588", "G3056"].iter().map(|n| lookup_lexicon(&c, n)).collect();
                std::fs::write(format!("{}/lex.json", dir), serde_json::to_string(&lex).unwrap()).unwrap();
            }
            println!("{:?}", lookup_lexicon(&c, "G13150"));
            println!("{:?}", describe(Path::new(&p)).unwrap());
        }
        if let Ok(p) = std::env::var("TBM_TEST_MORPH") {
            let c = open_dictionary(Path::new(&p)).unwrap();
            let m = lookup_morph(&c, "V-AAI-3S");
            assert!(m.found);
            println!("{:?}", m);
            println!("{:?}", lookup_morph(&c, "conj"));
        }
    }
}

#[cfg(test)]
mod realfd {
    use super::*;
    #[test]
    fn real_morph_through_handle() {
        use std::os::unix::io::AsRawFd;
        let Ok(p) = std::env::var("TBM_TEST_MORPH") else { return };
        let f = std::fs::File::open(&p).unwrap();
        let fd = format!("/proc/self/fd/{}", f.as_raw_fd());
        println!("{:?}", describe(Path::new(&fd)).unwrap());
        let c = open_dictionary(Path::new(&fd)).unwrap();
        let m = lookup_morph(&c, "V-AAI-3S");
        assert!(m.found);
        println!("{:?}", m);
    }
}
