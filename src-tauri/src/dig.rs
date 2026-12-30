// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Bro. Ed
//
// Dig tab: reference Bibles read in place (theWord .ont/.ot/.nt, e-Sword
// .bblx/.bbl, USFM, USFX, or a zip of them). Nothing goes into the project;
// each file is read into memory when the tab asks for it.

use crate::import;
use fancy_regex::Regex;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

pub struct Module {
    pub title: String,
    /// (book, chapter) -> (verse label, text)
    pub chapters: BTreeMap<(i32, i32), Vec<(String, String)>>,
}

static CACHE: OnceLock<Mutex<HashMap<String, Arc<Module>>>> = OnceLock::new();

fn lower_ext(name: &str) -> String {
    Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase()
}

// Paragraph marks kept in verse text (private-use characters) so the Dig tab can draw
// the paragraphs: PARA new paragraph, LINE new line, IND0-7 left indent, FIRST0-7 first-line indent.
pub const PARA: char = '\u{E000}';
pub const LINE: char = '\u{E001}';
pub fn ind(n: u32) -> char {
    char::from_u32(0xE010 + n.min(7)).unwrap_or(LINE)
}
pub fn first(n: u32) -> char {
    char::from_u32(0xE020 + n.min(7)).unwrap_or(LINE)
}

// Inline style marks (on = STYLE + 2k, off = on + 1): 0 <FR> words of Jesus, 1 <FI> added words,
// 2 <FO> OT quotation, 3 <FU> underline, 4 <b>, 5 <i>, 6 <u>, 7 <s>, 8 <sup>, 9 <sub>.
// Heading marks: HEAD + level-1 (1-3) opens a heading (<TS> <TS1> <TS2> <TS3>), HEAD_END closes it (<Ts>).
pub const STYLE: u32 = 0xE030;
pub const HEAD: u32 = 0xE044;
pub const HEAD_END: char = '\u{E047}';
const STYLE_TAGS: [(&str, &str); 10] = [
    ("FR", "Fr"), ("FI", "Fi"), ("FO", "Fo"), ("FU", "Fu"), ("b", "/b"), ("i", "/i"), ("u", "/u"), ("s", "/s"), ("sup", "/sup"), ("sub", "/sub"),
];

/// theWord paragraph, heading and text-style tags to marks that the Dig tab draws
/// (<CM> <CI> <CL> <PI1> <PF1> <TS1>..<Ts> <FR>..<Fr> <FI> <FO> <FU> <b> <i> <u> <s> <sup> <sub> ...).
fn theword_marks(s: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        let styles: Vec<String> = STYLE_TAGS.iter().flat_map(|(a, b)| [a.to_string(), b.to_string()]).collect();
        Regex::new(&format!(r"<(CM|CI|CL|PI[0-7]?|Pi|PF[0-7]?|TS[1-3]?|Ts|{})>", styles.join("|").replace('/', "\\/"))).unwrap()
    });
    re.replace_all(s, |c: &fancy_regex::Captures| {
        let t = c.get(1).map(|m| m.as_str()).unwrap_or("");
        match t {
            "CM" | "CI" => PARA.to_string(),
            "CL" => LINE.to_string(),
            "Pi" => ind(0).to_string(),
            "Ts" => HEAD_END.to_string(),
            _ if t.starts_with("TS") => char::from_u32(HEAD + t[2..].parse::<u32>().unwrap_or(1).clamp(1, 3) - 1).unwrap_or(LINE).to_string(),
            _ if t.starts_with("PI") => ind(t[2..].parse().unwrap_or(1)).to_string(),
            _ if t.starts_with("PF") => first(t[2..].parse().unwrap_or(1)).to_string(),
            _ => STYLE_TAGS
                .iter()
                .enumerate()
                .find_map(|(k, (a, b))| {
                    if t == *a {
                        char::from_u32(STYLE + 2 * k as u32)
                    } else if t == *b {
                        char::from_u32(STYLE + 2 * k as u32 + 1)
                    } else {
                        None
                    }
                })
                .map(|c| c.to_string())
                .unwrap_or_default(),
        }
    })
    .to_string()
}

fn is_mark(c: char) -> bool {
    ('\u{E000}'..='\u{E047}').contains(&c)
}

/// Removes every `open ... close` block (a note, a heading); only real tags count
/// (<RF>, <RF q=a>, <TS1>), not other words that start the same.
fn drop_blocks(s: &str, pairs: &[(&str, &str)]) -> String {
    let mut t = s.to_string();
    for (open, close) in pairs {
        while let Some(a) = t.find(open) {
            let rest = &t[a + open.len()..];
            let ok = rest.chars().next().map_or(false, |c| c == '>' || c == ' ' || c.is_ascii_digit());
            if !ok {
                break;
            }
            match t[a..].find(close) {
                Some(b) => t.replace_range(a..a + b + close.len(), ""),
                None => {
                    t.truncate(a);
                    break;
                }
            }
        }
    }
    t
}

/// Verse text as plain words: notes, headings and every tag removed.
pub fn plain(s: &str) -> String {
    plain_fmt(&drop_blocks(s, &[("<TS", "<Ts>")])).chars().filter(|c| !is_mark(*c)).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Like `plain`, but the paragraph, heading and style marks stay in the text.
pub fn plain_fmt(s: &str) -> String {
    let t = drop_blocks(s, &[("<RF", "<Rf>"), ("<NB", "<Nb>")]);
    let t = import::strip_all_tags(&theword_marks(&t));
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}


/// e-Sword verse text (.bblx RTF, .bbli HTML or .bbl plain) as plain words:
/// Strong's/morph/notes/headings dropped, RTF and HTML codes removed.
pub fn esword_plain(raw: &str) -> String {
    let mut t = raw.to_string();
    if t.contains("\\") && (t.contains("\\cf") || t.contains("\\i0") || t.contains("\\super") || t.starts_with("{\\rtf") || t.contains("\\'") || t.contains("\\u")) {
        t = rtf_plain(&t);
    }
    // HTML-ish blocks that are not Bible text
    for tag in ["num", "tvm", "morph", "note", "sup", "h1", "h2", "h3", "h4", "ref", "wh", "wg"] {
        let open = format!("<{}", tag);
        let close = format!("</{}>", tag);
        let mut guard = 0;
        loop {
            guard += 1;
            let low = t.to_lowercase();
            let Some(a) = low.find(&open) else { break };
            let after = low[a + open.len()..].chars().next();
            if !matches!(after, Some('>') | Some(' ') | Some('/')) || guard > 5000 {
                break;
            }
            match low[a..].find(&close) {
                Some(b) => t.replace_range(a..a + b + close.len(), ""),
                None => match t[a..].find('>') {
                    Some(g) => t.replace_range(a..a + g + 1, ""),
                    None => break,
                },
            }
        }
    }
    let t = t.replace("<br>", " ").replace("<br/>", " ").replace("<br />", " ").replace("</p>", " ");
    plain(&t)
}

fn rtf_plain(s: &str) -> String {
    let cs: Vec<char> = s.chars().collect();
    let mut out = String::new();
    // each open group: skip its text (a Strong's number, a note, a colour table...)
    let mut skip_depth: Vec<bool> = Vec::new();
    let mut i = 0;
    let skipping = |d: &Vec<bool>| d.iter().any(|x| *x);
    while i < cs.len() {
        let c = cs[i];
        match c {
            '{' => {
                // look ahead for \super, \footnote, \*\ or a table
                let rest: String = cs[i + 1..(i + 40).min(cs.len())].iter().collect();
                let hide = rest.starts_with("\\super") || rest.contains("\\super") && rest.find("\\super").map_or(false, |p| p < 14) || rest.starts_with("\\*") || rest.starts_with("\\fonttbl") || rest.starts_with("\\colortbl") || rest.starts_with("\\footnote") || rest.starts_with("\\stylesheet");
                skip_depth.push(hide);
                i += 1;
            }
            '}' => {
                skip_depth.pop();
                i += 1;
            }
            '\\' => {
                i += 1;
                if i >= cs.len() {
                    break;
                }
                let n = cs[i];
                if n == '\'' {
                    let h: String = cs[i + 1..(i + 3).min(cs.len())].iter().collect();
                    if let Ok(b) = u8::from_str_radix(&h, 16) {
                        if !skipping(&skip_depth) {
                            out.push(b as char);
                        }
                    }
                    i += 3;
                } else if n.is_ascii_alphabetic() {
                    let st = i;
                    while i < cs.len() && cs[i].is_ascii_alphabetic() {
                        i += 1;
                    }
                    let word: String = cs[st..i].iter().collect();
                    let ns = i;
                    if i < cs.len() && (cs[i] == '-' || cs[i].is_ascii_digit()) {
                        i += 1;
                        while i < cs.len() && cs[i].is_ascii_digit() {
                            i += 1;
                        }
                    }
                    let num: String = cs[ns..i].iter().collect();
                    if i < cs.len() && cs[i] == ' ' {
                        i += 1;
                    }
                    if word == "u" {
                        if let Ok(v) = num.parse::<i32>() {
                            let cp = if v < 0 { (v + 65536) as u32 } else { v as u32 };
                            if !skipping(&skip_depth) {
                                if let Some(ch) = char::from_u32(cp) {
                                    out.push(ch);
                                }
                            }
                            // the plain fallback character after \uN
                            if i < cs.len() && cs[i] != '\\' && cs[i] != '{' && cs[i] != '}' {
                                i += 1;
                            }
                        }
                    } else if (word == "par" || word == "line") && !skipping(&skip_depth) {
                        out.push(' ');
                    }
                } else {
                    // \\, \{ or \}
                    if !skipping(&skip_depth) && matches!(n, '\\' | '{' | '}') {
                        out.push(n);
                    }
                    i += 1;
                }
            }
            '\n' | '\r' => i += 1,
            _ => {
                if !skipping(&skip_depth) {
                    out.push(c);
                }
                i += 1;
            }
        }
    }
    out
}

fn add(m: &mut Module, book: i32, chapter: i32, label: String, text: String) {
    if book <= 0 || chapter < 0 || text.trim().is_empty() {
        return;
    }
    m.chapters.entry((book, chapter)).or_default().push((label, text));
}

fn prop(props: &str, key: &str) -> Option<String> {
    props.lines().find_map(|l| {
        let (k, v) = l.split_once('=')?;
        (k.trim() == key && !v.trim().is_empty()).then(|| v.trim().to_string())
    })
}

fn load_theword(name: &str, bytes: &[u8]) -> Result<Module, String> {
    let src = import::load_theword(name, bytes)?;
    let title = prop(&src.props, "short.title").or_else(|| prop(&src.props, "title")).unwrap_or_else(|| stem(name));
    let mut m = Module { title, chapters: BTreeMap::new() };
    for v in &src.verses {
        add(&mut m, v.book, v.chapter, v.verse.to_string(), plain_fmt(&v.text));
    }
    Ok(m)
}

fn load_esword(path: &Path) -> Result<Module, String> {
    let conn = rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    let title: String = conn
        .query_row("SELECT Abbreviation FROM Details", [], |r| r.get(0))
        .or_else(|_: rusqlite::Error| conn.query_row("SELECT Title FROM Details", [], |r| r.get(0)))
        .unwrap_or_else(|_| stem(&path.to_string_lossy()));
    let mut m = Module { title, chapters: BTreeMap::new() };
    let mut st = conn
        .prepare("SELECT Book, Chapter, Verse, Scripture FROM Bible ORDER BY Book, Chapter, Verse")
        .map_err(|_| "This is not an e-Sword Bible (no Bible table), or it is encrypted.".to_string())?;
    let rows = st
        .query_map([], |r| Ok((r.get::<_, i32>(0)?, r.get::<_, i32>(1)?, r.get::<_, i32>(2)?, r.get::<_, String>(3).unwrap_or_default())))
        .map_err(|e| e.to_string())?;
    for row in rows.flatten() {
        add(&mut m, row.0, row.1, row.2.to_string(), esword_plain(&row.3));
    }
    Ok(m)
}

fn stem(name: &str) -> String {
    Path::new(name).file_stem().and_then(|s| s.to_str()).unwrap_or("Bible").to_string()
}

/// USFM text -> verses. Several books can be passed one after another.
fn read_usfm(m: &mut Module, text: &str) {
    let note = Regex::new(r"\\(f|fe|x)\s.*?\\\1\*").unwrap();
    let word = Regex::new(r"\\w\s+([^|\\]*?)(?:\|[^\\]*)?\\w\*").unwrap();
    let marks = Regex::new(r"\\\+?[a-z][a-z0-9]*\*?").unwrap();
    let skip_line = Regex::new(r"^\\(id|ide|h|toc\d|mt\d?|ms\d?|mr|s\d?|sr|r|d|sp|cl|cp|rem|imt\d?|is\d?|ip|ili\d?|b|restore|usfm)\b").unwrap();
    let text = note.replace_all(text, "").to_string();
    let (mut book, mut chap) = (0, 0);
    let (mut vlabel, mut vtext) = (String::new(), String::new());
    let mut pending = String::new();
    let para_line = Regex::new(r"^\\(p|m|mi|pi\d?|pm|pmo|pmc|pmr|nb|cls|b|q\d?|qm\d?|qr|qc|qa|li\d?|lim\d?|pc|pr|ph\d?)(?=\s|$)").unwrap();
    let flush = |m: &mut Module, book: i32, chap: i32, label: &mut String, txt: &mut String| {
        if !label.is_empty() {
            let t = txt.split_whitespace().collect::<Vec<_>>().join(" ");
            add(m, book, chap, label.clone(), t);
        }
        label.clear();
        txt.clear();
    };
    for raw in text.lines() {
        let line = raw.trim();
        if let Some(rest) = line.strip_prefix("\\id ") {
            flush(m, book, chap, &mut vlabel, &mut vtext);
            book = import::usfm_book_id(rest.split_whitespace().next().unwrap_or(""));
            chap = 0;
            continue;
        }
        if let Some(rest) = line.strip_prefix("\\c ") {
            flush(m, book, chap, &mut vlabel, &mut vtext);
            chap = rest.split_whitespace().next().and_then(|n| n.parse().ok()).unwrap_or(chap);
            continue;
        }
        let mut line = line.to_string();
        if let Some(c) = para_line.captures(&line).ok().flatten() {
            let tag = c.get(1).map(|m| m.as_str()).unwrap_or("").to_string();
            let n: u32 = tag.chars().filter(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(1);
            let base = tag.trim_end_matches(|c: char| c.is_ascii_digit());
            match base {
                "q" | "qm" | "li" | "lim" | "qr" | "qc" | "qa" => {
                    pending.push(LINE);
                    pending.push(ind(if base == "qr" || base == "qc" { 0 } else { n }));
                }
                "pi" | "pmo" | "pmc" | "pmr" | "ph" => {
                    pending.push(PARA);
                    pending.push(first(1));
                    pending.push(ind(n));
                }
                "p" | "pm" | "pc" | "pr" => {
                    pending.push(PARA);
                    pending.push(first(1));
                }
                _ => pending.push(PARA), // m, mi, nb, cls, b: a new paragraph without a first-line indent
            }
            line = line[c.get(0).map(|m| m.end()).unwrap_or(0)..].trim().to_string();
            if line.is_empty() {
                continue;
            }
        }
        let line = line.as_str();
        if skip_line.is_match(line).unwrap_or(false) {
            continue;
        }
        // a line may hold several verses
        let mut rest = line.to_string();
        loop {
            let at = if rest.starts_with("\\v ") { Some(0) } else { rest.find(" \\v ").map(|i| i + 1) };
            match at {
                Some(0) => {
                    flush(m, book, chap, &mut vlabel, &mut vtext);
                    let body = &rest[3..];
                    let mut it = body.splitn(2, char::is_whitespace);
                    vlabel = it.next().unwrap_or("").to_string();
                    rest = it.next().unwrap_or("").to_string();
                    vtext.push_str(&pending);
                    pending.clear();
                }
                Some(i) => {
                    let head = rest[..i].to_string();
                    vtext.push(' ');
                    vtext.push_str(&pending);
                    pending.clear();
                    vtext.push_str(&clean_usfm(&head, &word, &marks));
                    rest = rest[i..].to_string();
                }
                None => {
                    vtext.push(' ');
                    vtext.push_str(&pending);
                    pending.clear();
                    vtext.push_str(&clean_usfm(&rest, &word, &marks));
                    break;
                }
            }
        }
    }
    flush(m, book, chap, &mut vlabel, &mut vtext);
}

fn clean_usfm(s: &str, word: &Regex, marks: &Regex) -> String {
    let s = word.replace_all(s, "$1").to_string();
    marks.replace_all(&s, "").to_string()
}

/// USFX (XML) -> verses.
fn read_usfx(m: &mut Module, text: &str) {
    let tag = Regex::new(r"<[^>]+>|[^<]+").unwrap();
    let attr = Regex::new(r#"\bid="([^"]*)""#).unwrap();
    let (mut book, mut chap) = (0, 0);
    let (mut label, mut buf) = (String::new(), String::new());
    let mut skip = 0usize;
    let mut pending = String::new();
    let flush = |m: &mut Module, book: i32, chap: i32, label: &mut String, buf: &mut String| {
        if !label.is_empty() {
            add(m, book, chap, label.clone(), buf.split_whitespace().collect::<Vec<_>>().join(" "));
        }
        label.clear();
        buf.clear();
    };
    for tk in tag.find_iter(text).flatten() {
        let t = tk.as_str();
        if let Some(inner) = t.strip_prefix('<') {
            let name: String = inner.trim_start_matches('/').chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
            let closing = inner.starts_with('/');
            let selfclose = inner.ends_with("/>");
            let id = attr.captures(t).ok().flatten().and_then(|c| c.get(1)).map(|x| x.as_str().to_string()).unwrap_or_default();
            match name.as_str() {
                "book" if !closing => {
                    flush(m, book, chap, &mut label, &mut buf);
                    book = import::usfm_book_id(&id);
                    chap = 0;
                }
                "c" if !closing => {
                    flush(m, book, chap, &mut label, &mut buf);
                    chap = id.parse().unwrap_or(chap);
                }
                "v" if !closing => {
                    flush(m, book, chap, &mut label, &mut buf);
                    label = id;
                }
                "ve" => flush(m, book, chap, &mut label, &mut buf),
                "p" | "pi" | "m" | "mi" | "nb" | "b" | "pc" | "pr" if !closing => {
                    pending.push(PARA);
                    if matches!(name.as_str(), "p" | "pi" | "pc" | "pr") {
                        pending.push(first(1));
                    }
                }
                "q" | "qm" | "li" if !closing => {
                    let lvl: u32 = Regex::new(r#"level="(\d)""#).unwrap().captures(t).ok().flatten().and_then(|c| c.get(1)).and_then(|x| x.as_str().parse().ok()).unwrap_or(1);
                    pending.push(LINE);
                    pending.push(ind(lvl));
                }
                "f" | "fe" | "x" | "fig" | "h" | "toc" => {
                    if closing {
                        skip = skip.saturating_sub(1);
                    } else if !selfclose {
                        skip += 1;
                    }
                }
                _ => {}
            }
        } else if skip == 0 && !label.is_empty() {
            buf.push(' ');
            buf.push_str(&pending);
            pending.clear();
            buf.push_str(&import::decode_entities(t));
        }
    }
    flush(m, book, chap, &mut label, &mut buf);
}

fn read_file_into(m: &mut Module, name: &str, bytes: &[u8]) -> Result<bool, String> {
    let text = || String::from_utf8_lossy(bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes)).to_string();
    match lower_ext(name).as_str() {
        "usfm" | "sfm" | "usf" | "ptx" => {
            read_usfm(m, &text());
            Ok(true)
        }
        "usfx" | "xml" => {
            read_usfx(m, &text());
            Ok(true)
        }
        _ => Ok(false),
    }
}

fn is_gz(path: &Path) -> bool {
    matches!(lower_ext(&path.to_string_lossy()).as_str(), "gz" | "tgz")
}

/// The files inside a zip, .gz or .tar.gz as (name, bytes).
fn archive_files(path: &Path) -> Result<Vec<(String, Vec<u8>)>, String> {
    use std::io::Read;
    let mut out = Vec::new();
    if is_gz(path) {
        let mut raw = Vec::new();
        flate2::read::GzDecoder::new(std::fs::File::open(path).map_err(|e| e.to_string())?)
            .read_to_end(&mut raw)
            .map_err(|_| "That compressed file could not be unpacked.".to_string())?;
        // a tar inside (ustar magic at 257) or a single compressed file
        if raw.len() > 262 && &raw[257..262] == b"ustar" {
            let mut ar = tar::Archive::new(std::io::Cursor::new(raw));
            for e in ar.entries().map_err(|e| e.to_string())? {
                let mut e = e.map_err(|e| e.to_string())?;
                if !e.header().entry_type().is_file() {
                    continue;
                }
                let name = e.path().map_err(|e| e.to_string())?.to_string_lossy().to_string();
                let mut b = Vec::new();
                e.read_to_end(&mut b).map_err(|e| e.to_string())?;
                out.push((name, b));
            }
        } else {
            // name.usfm.gz -> name.usfm
            let n = path.file_name().and_then(|s| s.to_str()).unwrap_or("bible.usfm");
            let inner = n.strip_suffix(".gz").or_else(|| n.strip_suffix(".tgz")).unwrap_or(n).to_string();
            out.push((inner, raw));
        }
    } else {
        let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
        let mut zip = zip::ZipArchive::new(file).map_err(|_| "This file is not a Bible module I can read.".to_string())?;
        let names: Vec<String> = zip.file_names().map(|s| s.to_string()).collect();
        for n in names {
            let mut e = zip.by_name(&n).map_err(|e| e.to_string())?;
            if e.is_dir() {
                continue;
            }
            let mut b = Vec::new();
            e.read_to_end(&mut b).map_err(|e| e.to_string())?;
            out.push((n, b));
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}

fn load_dir_or_zip(path: &Path) -> Result<Module, String> {
    let mut m = Module { title: stem(&path.to_string_lossy()), chapters: BTreeMap::new() };
    let mut any = false;
    if path.is_dir() {
        let mut files: Vec<_> = std::fs::read_dir(path).map_err(|e| e.to_string())?.flatten().map(|e| e.path()).collect();
        files.sort();
        for f in files {
            let name = f.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
            if matches!(lower_ext(&name).as_str(), "zip" | "gz" | "tgz") {
                for (n, b) in archive_files(&f)? {
                    any |= read_file_into(&mut m, &n, &b)?;
                }
            } else {
                let bytes = std::fs::read(&f).map_err(|e| e.to_string())?;
                any |= read_file_into(&mut m, &name, &bytes)?;
            }
        }
    } else {
        for (n, b) in archive_files(path)? {
            any |= read_file_into(&mut m, &n, &b)?;
        }
    }
    if !any || m.chapters.is_empty() {
        return Err("No USFM or USFX Bible text found there.".to_string());
    }
    // within a chapter, verses in number order
    for v in m.chapters.values_mut() {
        v.sort_by_key(|(l, _)| l.trim_end_matches(|c: char| c.is_ascii_alphabetic()).parse::<i32>().unwrap_or(0));
    }
    Ok(m)
}

fn load_uncached(path: &str) -> Result<Module, String> {
    let p = Path::new(path);
    if !p.exists() {
        return Err("That Bible file is not on the phone any more. Select it again.".to_string());
    }
    if p.is_dir() {
        return load_dir_or_zip(p);
    }
    let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
    match lower_ext(&name).as_str() {
        "ont" | "ot" | "nt" => load_theword(&name, &std::fs::read(p).map_err(|e| e.to_string())?),
        "bblx" | "bbli" | "bbl" => load_esword(p),
        "zip" | "gz" | "tgz" => load_dir_or_zip(p),
        "usfm" | "sfm" | "usf" | "ptx" | "usfx" | "xml" => {
            let mut m = Module { title: stem(&name), chapters: BTreeMap::new() };
            read_file_into(&mut m, &name, &std::fs::read(p).map_err(|e| e.to_string())?)?;
            if m.chapters.is_empty() {
                return Err("No Bible text found in that file.".to_string());
            }
            Ok(m)
        }
        _ => Err("Use a theWord (.ont .ot .nt), e-Sword (.bblx .bbli .bbl), USFM or USFX Bible (also zipped or .gz).".to_string()),
    }
}

pub fn load(path: &str) -> Result<Arc<Module>, String> {
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(m) = cache.lock().map_err(|_| "lock poisoned".to_string())?.get(path) {
        return Ok(m.clone());
    }
    let m = Arc::new(load_uncached(path)?);
    cache.lock().map_err(|_| "lock poisoned".to_string())?.insert(path.to_string(), m.clone());
    Ok(m)
}

pub fn chapter(m: &Module, book: i32, chapter: i32) -> Vec<(String, String)> {
    m.chapters.get(&(book, chapter)).cloned().unwrap_or_default()
}

/// Removes Dig private-use formatting marks and heading spans, leaving clean plain verse text.
pub fn strip_marks(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_head = false;
    let mut prev_space = true;
    for ch in s.chars() {
        let code = ch as u32;
        if (HEAD..HEAD_END as u32).contains(&code) {
            in_head = true;
            continue;
        }
        if ch == HEAD_END {
            in_head = false;
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
            continue;
        }
        if in_head {
            continue;
        }
        if ch == PARA || ch == LINE {
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
            continue;
        }
        if (0xE000..=0xE04F).contains(&code) {
            continue;
        }
        if ch.is_whitespace() {
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    out.trim().to_string()
}

/// Looks up one verse from a loaded module by book, chapter, verse number or printed label.
pub fn verse_text(m: &Module, book: i32, chapter: i32, verse: i32, label: &str) -> Option<String> {
    let verses = m.chapters.get(&(book, chapter))?;
    let hit = verses.iter().find(|(l, _)| {
        (!label.is_empty() && l.eq_ignore_ascii_case(label))
            || l.parse::<i32>().ok() == Some(verse)
    })?;
    Some(strip_marks(&hit.1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usfm_reads_verses_without_notes_or_markers() {
        let mut m = Module { title: "t".into(), chapters: BTreeMap::new() };
        read_usfm(
            &mut m,
            "\\id GEN\n\\c 1\n\\s Heading\n\\p\n\\v 1 In the \\w beginning|strong=\"H7225\"\\w* God\\f + \\ft note\\f* made.\n\\v 2 And the earth\n\\q1 was void.\n\\c 2\n\\v 1 Next.\n",
        );
        let c1 = chapter(&m, 1, 1);
        let bare = |t: &str| t.chars().filter(|c| !is_mark(*c)).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
        assert_eq!(c1[0].0, "1");
        assert_eq!(bare(&c1[0].1), "In the beginning God made.");
        assert_eq!(bare(&c1[1].1), "And the earth was void.");
        assert_eq!(bare(&chapter(&m, 1, 2)[0].1), "Next.");
        // paragraph marks: \p before verse 1, a poetry line (\q1) inside verse 2
        assert!(c1[0].1.contains(PARA));
        assert!(c1[1].1.contains(LINE) && c1[1].1.contains(ind(1)));
    }

    #[test]
    fn theword_paragraph_tags_become_marks() {
        let t = plain_fmt("<CM><PI1><PF1>In the beginning<CL>God<Pi> made.");
        assert_eq!(t, format!("{}{}{}In the beginning{}God{} made.", PARA, ind(1), first(1), LINE, ind(0)));
        assert_eq!(plain("<CM><PI1>In <CL>God"), "In God");
    }

    #[test]
    fn theword_style_and_heading_tags_become_marks() {
        let on = |k: u32| char::from_u32(STYLE + 2 * k).unwrap();
        let off = |k: u32| char::from_u32(STYLE + 2 * k + 1).unwrap();
        let t = plain_fmt("<TS2>Head<Ts><CM>He said, <FR>Let there be<Fr> <FI>a<Fi> <FO>light<Fo> <b>b</b><i>i</i><u>u</u><s>s</s><sup>p</sup><sub>q</sub><FU>w<Fu>");
        assert!(t.starts_with(&format!("{}Head{}{}He said, ", char::from_u32(HEAD + 1).unwrap(), HEAD_END, PARA)));
        assert!(t.contains(&format!("{}Let there be{}", on(0), off(0))));
        assert!(t.contains(&format!("{}a{}", on(1), off(1))));
        assert!(t.contains(&format!("{}light{}", on(2), off(2))));
        assert!(t.contains(&format!("{}w{}", on(3), off(3))));
        for k in 4..10 {
            assert!(t.contains(on(k)) && t.contains(off(k)), "style {}", k);
        }
        assert_eq!(plain("<FR>Let<Fr> <b>it</b> be"), "Let it be");
    }

    #[test]
    fn usfx_reads_verses() {
        let mut m = Module { title: "t".into(), chapters: BTreeMap::new() };
        read_usfx(&mut m, r#"<usfx><book id="JHN"><c id="3"/><p><v id="16"/>For God so <w>loved</w> the world<f>note</f>.<ve/><v id="17"/>Not to condemn.<ve/></p></book></usfx>"#);
        let v16 = chapter(&m, 43, 3)[0].1.clone();
        assert!(v16.contains(PARA));
        assert_eq!(v16.chars().filter(|c| !is_mark(*c)).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "), "For God so loved the world .");
        assert_eq!(chapter(&m, 43, 3)[1].0, "17");
    }

    #[test]
    fn plain_drops_notes_headings_and_tags() {
        assert_eq!(plain("<TS>Head<Ts><CM>In <WG1>the<WTX l=\"a\"> <FI>big<Fi> start<RF>note<Rf>."), "In the big start.");
    }

    #[test]
    fn esword_and_theword_files_are_read_in_place() {
        let dir = std::env::temp_dir().join(format!("tbm_dig_test_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("t.bblx");
        {
            let c = rusqlite::Connection::open(&db).unwrap();
            c.execute_batch("CREATE TABLE Details(Title TEXT, Abbreviation TEXT); INSERT INTO Details VALUES('Test Bible','TB'); CREATE TABLE Bible(Book INT, Chapter INT, Verse INT, Scripture TEXT); INSERT INTO Bible VALUES(43,3,16,'For God so <FI>loved<Fi> the world<RF>n<Rf>.');").unwrap();
        }
        let m = load(&db.to_string_lossy()).unwrap();
        assert_eq!(m.title, "TB");
        assert_eq!(chapter(&m, 43, 3)[0].1, "For God so loved the world.");
        // a theWord NT: 7,957 lines, the first is Matthew 1:1
        let mut lines = vec![String::new(); 7957];
        lines[0] = "<TS>Head<Ts>The book of <WG976>Jesus.".to_string();
        let nt = dir.join("t.nt");
        std::fs::write(&nt, format!("{}\nshort.title=TNT\n", lines.join("\n"))).unwrap();
        let m = load(&nt.to_string_lossy()).unwrap();
        assert_eq!(m.title, "TNT");
        // the heading stays as heading marks so the Dig tab can draw it
        assert_eq!(chapter(&m, 40, 1)[0], ("1".to_string(), format!("{}Head{}The book of Jesus.", char::from_u32(HEAD).unwrap(), HEAD_END)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn compressed_usfm_and_usfx_are_read() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!("tbm_dig_gz_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let usfm = "\\id JHN\n\\c 3\n\\v 16 For God so loved.\n";
        // .usfm.gz
        let gz = dir.join("john.usfm.gz");
        let mut e = flate2::write::GzEncoder::new(std::fs::File::create(&gz).unwrap(), flate2::Compression::default());
        e.write_all(usfm.as_bytes()).unwrap();
        e.finish().unwrap();
        assert_eq!(chapter(&load(&gz.to_string_lossy()).unwrap(), 43, 3)[0].1, "For God so loved.");
        // .tar.gz with a usfx file
        let tgz = dir.join("b.tar.gz");
        {
            let enc = flate2::write::GzEncoder::new(std::fs::File::create(&tgz).unwrap(), flate2::Compression::default());
            let mut tb = tar::Builder::new(enc);
            let data = br#"<usfx><book id="JHN"><c id="3"/><v id="17"/>Not to condemn.<ve/></book></usfx>"#;
            let mut h = tar::Header::new_ustar();
            h.set_size(data.len() as u64);
            h.set_mode(0o644);
            h.set_cksum();
            tb.append_data(&mut h, "john.usfx", &data[..]).unwrap();
            tb.into_inner().unwrap().finish().unwrap();
        }
        assert_eq!(chapter(&load(&tgz.to_string_lossy()).unwrap(), 43, 3)[0].1, "Not to condemn.");
        // .zip of usfm
        let zp = dir.join("b.zip");
        {
            let mut z = zip::ZipWriter::new(std::fs::File::create(&zp).unwrap());
            z.start_file("43-JHN.usfm", zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(usfm.as_bytes()).unwrap();
            z.finish().unwrap();
        }
        assert_eq!(chapter(&load(&zp.to_string_lossy()).unwrap(), 43, 3)[0].0, "16");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn esword_html_rtf_and_plain_text_are_cleaned() {
        assert_eq!(esword_plain("In the <i>beginning</i><num>H7225</num> God<sup>1</sup> created.<note>a note</note>"), "In the beginning God created.");
        assert_eq!(esword_plain("{\\rtf1 In {\\cf15\\super H7225} the \\i beginning\\i0  caf\\'e9 \\u8212?}"), "In the beginning caf\u{e9} \u{2014}");
        assert_eq!(esword_plain("Plain &amp; simple"), "Plain & simple");
    }

    #[test]
    fn bbli_and_deuterocanon_files_load() {
        let dir = std::env::temp_dir().join(format!("tbm_dig_bbli_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("apoc.bbli");
        {
            let c = rusqlite::Connection::open(&db).unwrap();
            c.execute_batch("CREATE TABLE Details(Title TEXT, Abbreviation TEXT); INSERT INTO Details VALUES('Apoc','AP'); CREATE TABLE Bible(Book INT, Chapter INT, Verse INT, Scripture TEXT); INSERT INTO Bible VALUES(69,1,1,'The <b>book</b> of the words of Tobit.');").unwrap();
        }
        assert_eq!(chapter(&load(&db.to_string_lossy()).unwrap(), 69, 1)[0].1, "The book of the words of Tobit.");
        let usfm = dir.join("TOB.usfm");
        std::fs::write(&usfm, "\\id TOB\n\\c 3\n\\v 1 Then I was grieved.\n").unwrap();
        assert_eq!(chapter(&load(&usfm.to_string_lossy()).unwrap(), 69, 3)[0].1, "Then I was grieved.");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn verse_text_strips_marks_and_headings() {
        let mut m = Module { title: "t".into(), chapters: BTreeMap::new() };
        let formatted = format!("{}Heading{}In the {}beginning{} God made.", char::from_u32(HEAD).unwrap(), HEAD_END, char::from_u32(STYLE).unwrap(), char::from_u32(STYLE + 1).unwrap());
        m.chapters.insert((1, 1), vec![("1".into(), formatted)]);
        assert_eq!(verse_text(&m, 1, 1, 1, "1").as_deref(), Some("In the beginning God made."));
        assert_eq!(verse_text(&m, 1, 1, 2, "2"), None);
    }
}
