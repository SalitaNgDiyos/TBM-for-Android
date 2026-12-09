// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//! Find & Replace in project (the desktop's Ctrl+F / Ctrl+H, FormFindInProject):
//! Normal, Extended (\n \r \t \0 \xHH \uHHHH) and Regular expression modes,
//! match case, whole words, a range (whole project, current book, current
//! chapter), the texts to look in, and Replace with the word links kept
//! (TProject.ApplyVerseTexts). Nothing here depends on Tauri, so `cargo test`
//! covers it.
use crate::publish::{parse_verse, Kind};
use crate::tbm::*;
use crate::texts::{self, Slot};
use fancy_regex::{Captures, Regex, RegexBuilder};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

/// How many matching verses go back to the screen (the counts cover all).
const SHOWN: usize = 1500;

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FindOpts {
    pub find: String,
    pub replace: String,
    /// "normal" | "extended" | "regex"
    pub mode: String,
    pub match_case: bool,
    pub exact_words: bool,
    pub dot_newline: bool,
    /// "work" | "source" | "ref1" | "ref2" | "comments" | "all" | "unassoc_work" | "unassoc_source"
    pub scope: String,
    /// "all" | "book" | "chapter"
    pub range: String,
    /// The verse the phone is on (for the range).
    pub current: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct FindMatch {
    pub pare_id: String,
    pub label: String,
    pub original: String,
    pub replaced: String,
    pub count: usize,
}

#[derive(Serialize, Debug)]
pub struct FindResult {
    pub total: usize,
    pub verses: usize,
    pub shown: Vec<FindMatch>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Change {
    pub pare_id: String,
    pub before: String,
    pub after: String,
}

#[derive(Serialize, Debug)]
pub struct ReplaceDone {
    pub total: usize,
    pub applied: usize,
    pub changed: usize,
    pub slot: String,
    pub changes: Vec<Change>,
}

fn hex_val(c: char) -> Option<u32> {
    c.to_digit(16)
}

fn hex_run(chars: &[char], from: usize, max: usize) -> (u32, usize) {
    let (mut v, mut n) = (0u32, 0usize);
    while from + n < chars.len() && n < max {
        match hex_val(chars[from + n]) {
            Some(d) => {
                v = (v << 4) | d;
                n += 1;
            }
            None => break,
        }
    }
    (v, n)
}

/// Notepad++ Extended mode: \n, \r, \t, \0, \\, \xHH, \uHHHH.
pub fn unescape_extended(s: &str) -> String {
    let c: Vec<char> = s.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        if c[i] == '\\' && i + 1 < c.len() {
            match c[i + 1] {
                'n' => {
                    out.push('\n');
                    i += 2;
                }
                'r' => {
                    out.push('\r');
                    i += 2;
                }
                't' => {
                    out.push('\t');
                    i += 2;
                }
                '0' => {
                    out.push('\0');
                    i += 2;
                }
                '\\' => {
                    out.push('\\');
                    i += 2;
                }
                'x' => {
                    let (v, n) = hex_run(&c, i + 2, 2);
                    if n > 0 {
                        out.push(char::from_u32(v & 0xFF).unwrap_or('?'));
                        i += 2 + n;
                    } else {
                        out.push_str("\\x");
                        i += 2;
                    }
                }
                'u' => {
                    let (v, n) = hex_run(&c, i + 2, 4);
                    if n == 4 {
                        out.push(char::from_u32(v).unwrap_or('?'));
                        i += 6;
                    } else {
                        out.push_str("\\u");
                        i += 2;
                    }
                }
                other => {
                    out.push('\\');
                    out.push(other);
                    i += 2;
                }
            }
        } else {
            out.push(c[i]);
            i += 1;
        }
    }
    out
}

fn is_word_char(c: char) -> bool {
    !c.is_ascii() || c.is_ascii_alphanumeric() || c == '_'
}

/// Match whole words only (not for regular expressions).
fn passes_exact_word(text: &str, start: usize, end: usize) -> bool {
    if end <= start {
        return true;
    }
    let before = text[..start].chars().next_back();
    let first = text[start..].chars().next();
    if let (Some(b), Some(f)) = (before, first) {
        if is_word_char(b) && is_word_char(f) {
            return false;
        }
    }
    let last = text[..end].chars().next_back();
    let after = text[end..].chars().next();
    if let (Some(l), Some(a)) = (last, after) {
        if is_word_char(l) && is_word_char(a) {
            return false;
        }
    }
    true
}

/// \u \l \U \L \E, written as the marker char 1 + letter by the expander.
fn apply_case_transforms(tokens: &str) -> String {
    let c: Vec<char> = tokens.chars().collect();
    let (mut all, mut next) = (0u8, 0u8); // all: 1 upper 2 lower; next: 1 upper 2 lower
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        if c[i] == '\u{1}' && i + 1 < c.len() {
            match c[i + 1] {
                'u' => next = 1,
                'l' => next = 2,
                'U' => all = 1,
                'L' => all = 2,
                'E' => {
                    all = 0;
                    next = 0;
                }
                _ => {}
            }
            i += 2;
            continue;
        }
        let ch = c[i].to_string();
        let ch = if next == 1 {
            next = 0;
            ch.to_uppercase()
        } else if next == 2 {
            next = 0;
            ch.to_lowercase()
        } else if all == 1 {
            ch.to_uppercase()
        } else if all == 2 {
            ch.to_lowercase()
        } else {
            ch
        };
        out.push_str(&ch);
        i += 1;
    }
    out
}

/// $0 $& \0 $1..$99 ${1} \1..\9 ${name} $+{name} $$ \n \r \t \\ \xHH \uHHHH \u \l \U \L \E
pub fn expand_replacement(repl: &str, caps: &Captures) -> String {
    let c: Vec<char> = repl.chars().collect();
    let group = |i: usize| caps.get(i).map(|m| m.as_str().to_string()).unwrap_or_default();
    let mut out = String::new();
    let mut case_ops = false;
    let mut i = 0;
    while i < c.len() {
        if c[i] == '\\' && i + 1 < c.len() {
            let k = c[i + 1];
            match k {
                'n' => {
                    out.push('\n');
                    i += 2;
                }
                'r' => {
                    out.push('\r');
                    i += 2;
                }
                't' => {
                    out.push('\t');
                    i += 2;
                }
                '\\' => {
                    out.push('\\');
                    i += 2;
                }
                '0'..='9' => {
                    out.push_str(&group(k as usize - '0' as usize));
                    i += 2;
                }
                'x' => {
                    let (v, n) = hex_run(&c, i + 2, 2);
                    if n > 0 {
                        out.push(char::from_u32(v & 0xFF).unwrap_or('?'));
                        i += 2 + n;
                    } else {
                        out.push_str("\\x");
                        i += 2;
                    }
                }
                'u' => {
                    let (v, n) = hex_run(&c, i + 2, 4);
                    if n == 4 {
                        out.push(char::from_u32(v).unwrap_or('?'));
                        i += 6;
                    } else {
                        out.push('\u{1}');
                        out.push('u');
                        case_ops = true;
                        i += 2;
                    }
                }
                'l' | 'U' | 'L' | 'E' => {
                    out.push('\u{1}');
                    out.push(k);
                    case_ops = true;
                    i += 2;
                }
                other => {
                    out.push(other);
                    i += 2;
                }
            }
        } else if c[i] == '$' && i + 1 < c.len() {
            let k = c[i + 1];
            if k == '$' {
                out.push('$');
                i += 2;
            } else if k == '&' {
                out.push_str(&group(0));
                i += 2;
            } else if k.is_ascii_digit() {
                let mut j = i + 1;
                let mut idx = 0usize;
                while j < c.len() && c[j].is_ascii_digit() && (j - i) <= 2 {
                    idx = idx * 10 + (c[j] as usize - '0' as usize);
                    j += 1;
                }
                out.push_str(&group(idx));
                i = j;
            } else if k == '{' || (k == '+' && i + 2 < c.len() && c[i + 2] == '{') {
                let mut j = if k == '+' { i + 3 } else { i + 2 };
                let mut name = String::new();
                while j < c.len() && c[j] != '}' {
                    name.push(c[j]);
                    j += 1;
                }
                if j < c.len() {
                    match name.parse::<usize>() {
                        Ok(n) => out.push_str(&group(n)),
                        Err(_) => out.push_str(&caps.name(&name).map(|m| m.as_str().to_string()).unwrap_or_default()),
                    }
                    i = j + 1;
                } else {
                    out.push('$');
                    i += 1;
                }
            } else {
                out.push('$');
                i += 1;
            }
        } else {
            out.push(c[i]);
            i += 1;
        }
    }
    if case_ops {
        apply_case_transforms(&out)
    } else {
        out
    }
}

pub fn build_regex(o: &FindOpts) -> Result<Regex, String> {
    let pattern = match o.mode.as_str() {
        "extended" => fancy_regex::escape(&unescape_extended(&o.find)).to_string(),
        "regex" => o.find.clone(),
        _ => fancy_regex::escape(&o.find).to_string(),
    };
    // "." matches a line break only when asked (the desktop's rcoSingleLine).
    let pattern = if o.mode == "regex" && o.dot_newline { format!("(?s){}", pattern) } else { pattern };
    RegexBuilder::new(&pattern)
        .case_insensitive(!o.match_case)
        .build()
        .map_err(|e| format!("Search pattern: {}", e))
}

/// The number of hits in `text`, and the text with every hit replaced.
pub fn match_and_replace(text: &str, o: &FindOpts, rx: &Regex, do_replace: bool) -> (usize, String) {
    if text.is_empty() {
        return (0, text.to_string());
    }
    let regex_mode = o.mode == "regex";
    let literal = if o.mode == "extended" { unescape_extended(&o.replace) } else { o.replace.clone() };
    let (mut count, mut out, mut last) = (0usize, String::new(), 0usize);
    for caps in rx.captures_iter(text).flatten() {
        let Some(m) = caps.get(0) else { continue };
        if !regex_mode && o.exact_words && !passes_exact_word(text, m.start(), m.end()) {
            continue;
        }
        count += 1;
        if do_replace {
            out.push_str(&text[last..m.start()]);
            if regex_mode {
                out.push_str(&expand_replacement(&o.replace, &caps));
            } else {
                out.push_str(&literal);
            }
            last = m.end();
        }
    }
    if do_replace {
        out.push_str(&text[last..]);
        (count, out)
    } else {
        (count, text.to_string())
    }
}

fn in_range(range: &str, current: &str, pare_id: &str) -> bool {
    if range == "all" {
        return true;
    }
    let cur: Vec<&str> = current.split(',').collect();
    if cur.len() < 2 {
        return true;
    }
    let prefix = if range == "book" { format!("{},", cur[0]) } else { format!("{},{},", cur[0], cur[1]) };
    pare_id.starts_with(&prefix)
}

/// The linked flags of a verse's pieces for one side ("a" Source, "b" Work Text).
fn linked_flags(pairs: &str, side: &str, len: usize) -> Vec<bool> {
    let mut flags = vec![false; len];
    let key = format!("{}=\"", side);
    let mut rest = pairs;
    while let Some(p) = rest.find("<par ") {
        let tail = &rest[p..];
        let end = tail.find('>').map(|e| e + 1).unwrap_or(tail.len());
        let tag = &tail[..end];
        if let Some(k) = tag.find(&key) {
            let v = &tag[k + key.len()..];
            if let Some(e) = v.find('"') {
                for n in v[..e].split(',') {
                    if let Ok(i) = n.trim().parse::<usize>() {
                        if i < len {
                            flags[i] = true;
                        }
                    }
                }
            }
        }
        rest = &tail[end..];
    }
    flags
}

pub fn scope_slot(scope: &str) -> Option<Slot> {
    match scope {
        "work" => Some(Slot::Work),
        "source" => Some(Slot::Source),
        "ref1" => Some(Slot::Ref1),
        "ref2" => Some(Slot::Ref2),
        _ => None,
    }
}

/// Scans the project. `compute` fills `replaced` with the replacement.
pub fn scan(conn: &Connection, o: &FindOpts, compute: bool) -> Result<FindResult, String> {
    let unassoc = o.scope == "unassoc_work" || o.scope == "unassoc_source";
    if o.find.is_empty() && !unassoc {
        return Ok(FindResult { total: 0, verses: 0, shown: vec![] });
    }
    let rx = if o.find.is_empty() { None } else { Some(build_regex(o)?) };
    let ctx = read_context(conn);
    let sel = match o.scope.as_str() {
        "comments" => "coalesce(pare_comentarios,'')".to_string(),
        "all" => "coalesce(pare_texto_destino,'') || char(10) || coalesce(pare_texto_origem,'') || char(10) || coalesce(pare_texto_consulta1,'') || char(10) || coalesce(pare_texto_consulta2,'') || char(10) || coalesce(pare_comentarios,'')".to_string(),
        "unassoc_work" | "unassoc_source" => "coalesce(pare_texto_destino,'') || char(1) || coalesce(pare_texto_origem,'') || char(1) || coalesce(pare_pares,'')".to_string(),
        s => format!("coalesce({},'')", scope_slot(s).ok_or_else(|| format!("Unknown text {}", s))?.column()),
    };
    let sql = format!("SELECT pare_id, {} FROM pares ORDER BY rowid", sel);
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    let (mut total, mut verses, mut shown) = (0usize, 0usize, Vec::new());
    for row in rows.flatten() {
        let (id, text) = row;
        if !in_range(&o.range, &o.current, &id) {
            continue;
        }
        if unassoc {
            let parts: Vec<&str> = text.split('\u{1}').collect();
            if parts.len() < 3 {
                continue;
            }
            let (side, verse) = if o.scope == "unassoc_work" { ("b", parts[0]) } else { ("a", parts[1]) };
            if verse.trim().is_empty() {
                continue;
            }
            let syns = parse_verse(verse, ctx.tokenizer_version);
            let flags = linked_flags(parts[2], side, syns.len());
            let mut hits: Vec<String> = Vec::new();
            for (j, s) in syns.iter().enumerate() {
                if s.kind == Kind::Word && !flags[j] && !s.text.trim().is_empty() {
                    let ok = match &rx {
                        None => true,
                        Some(rx) => match_and_replace(&s.text, o, rx, false).0 > 0,
                    };
                    if ok {
                        hits.push(s.text.clone());
                    }
                }
            }
            if !hits.is_empty() {
                total += hits.len();
                verses += 1;
                if shown.len() < SHOWN {
                    let line = format!("[{}]  \u{2014}  {}", hits.join(", "), verse);
                    shown.push(FindMatch { pare_id: id.clone(), label: readable_ref(&id), original: line.clone(), replaced: line, count: hits.len() });
                }
            }
            continue;
        }
        let rx = rx.as_ref().unwrap();
        let (count, replaced) = match_and_replace(&text, o, rx, compute);
        if count > 0 {
            total += count;
            verses += 1;
            if shown.len() < SHOWN {
                shown.push(FindMatch { pare_id: id.clone(), label: readable_ref(&id), original: text.clone(), replaced: if compute { replaced } else { text }, count });
            }
        }
    }
    Ok(FindResult { total, verses, shown })
}

/// Replaces in every matching verse (or only in `only`), keeping word links
/// when `keep`; one change-log entry, as the desktop writes.
pub fn replace(conn: &mut Connection, o: &FindOpts, keep: bool, only: Option<&str>) -> Result<ReplaceDone, String> {
    let slot = scope_slot(&o.scope).ok_or_else(|| "Only the Source, Work Text and Reference texts can be replaced.".to_string())?;
    if o.find.is_empty() {
        return Err("Enter the text to find first.".into());
    }
    let rx = build_regex(o)?;
    let ctx = read_context(conn);
    let col = slot.column();
    let rows: Vec<(String, String)> = {
        let mut stmt = conn
            .prepare(&format!("SELECT pare_id, coalesce({},'') FROM pares ORDER BY rowid", col))
            .map_err(|e| e.to_string())?;
        let r = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        r.flatten().collect()
    };
    let (mut total, mut changes) = (0usize, Vec::new());
    for (id, text) in rows {
        if let Some(one) = only {
            if id != one {
                continue;
            }
        } else if !in_range(&o.range, &o.current, &id) {
            continue;
        }
        let (n, after) = match_and_replace(&text, o, &rx, true);
        if n > 0 && after != text {
            total += n;
            changes.push(Change { pare_id: id, before: text, after });
        }
    }
    if changes.is_empty() {
        return Ok(ReplaceDone { total: 0, applied: 0, changed: 0, slot: o.scope.clone(), changes });
    }
    let items: Vec<(String, String)> = changes.iter().map(|c| (c.pare_id.clone(), c.after.clone())).collect();
    let label = texts::slot_label(slot, &ctx);
    let range = match o.range.as_str() {
        "book" => "Current book",
        "chapter" => "Current chapter",
        _ => "Whole project",
    };
    let (applied, changed) = texts::apply_verse_texts(
        conn,
        slot,
        &items,
        keep,
        "Find & Replace",
        &format!("Replaced {} occurrence(s) across {} verse(s) in {} ({}) on Android", total, changes.len(), label, range),
        &format!("Find: {} | Replace: {} | Keep associations: {}", o.find, o.replace, if keep { "True" } else { "False" }),
    )?;
    Ok(ReplaceDone { total, applied, changed, slot: o.scope.clone(), changes })
}

/// Undo / Redo of a replace: puts the given texts back (links kept as asked).
pub fn restore(conn: &mut Connection, scope: &str, items: &[(String, String)], keep: bool, what: &str) -> Result<usize, String> {
    let slot = scope_slot(scope).ok_or_else(|| "Unknown text.".to_string())?;
    let (_, changed) = texts::apply_verse_texts(
        conn,
        slot,
        items,
        keep,
        "Find & Replace",
        &format!("{} on Android: {} verse(s)", what, items.len()),
        "",
    )?;
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts(find: &str, replace: &str, mode: &str) -> FindOpts {
        FindOpts {
            find: find.into(),
            replace: replace.into(),
            mode: mode.into(),
            match_case: false,
            exact_words: false,
            dot_newline: false,
            scope: "work".into(),
            range: "all".into(),
            current: "1,1,1".into(),
        }
    }

    fn project() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE info (id TEXT PRIMARY KEY, valor TEXT);
             CREATE TABLE pares (pare_id TEXT PRIMARY KEY, pare_ref TEXT, pare_texto_origem TEXT, pare_texto_destino TEXT, pare_texto_consulta1 TEXT, pare_texto_consulta2 TEXT, pare_pares TEXT, pare_situacao INTEGER, pare_comentarios TEXT);
             INSERT INTO pares VALUES ('1,1,1','','Αρχη λογος','Sa simula ang Salita','','','<par a=\"0\" b=\"0\"><par a=\"2\" b=\"6\">',3,''),
               ('1,1,2','','καὶ','At ang salita at ang Diyos','','','',0,''),
               ('2,1,1','','x','Ibang libro, salita','','','',0,'');",
        )
        .unwrap();
        c
    }

    #[test]
    fn extended_unescape() {
        assert_eq!(unescape_extended("a\\tb\\n\\x41\\u00e9\\\\"), "a\tb\nA\u{e9}\\");
        assert_eq!(unescape_extended("\\q"), "\\q");
    }

    #[test]
    fn normal_mode_is_literal_and_case_option_works() {
        let mut o = opts("a.b", "X", "normal");
        let rx = build_regex(&o).unwrap();
        assert_eq!(match_and_replace("a.b axb A.B", &o, &rx, true), (2, "X axb X".to_string()));
        o.match_case = true;
        let rx = build_regex(&o).unwrap();
        assert_eq!(match_and_replace("a.b A.B", &o, &rx, true).0, 1);
    }

    #[test]
    fn whole_words_only() {
        let mut o = opts("sa", "X", "normal");
        o.exact_words = true;
        let rx = build_regex(&o).unwrap();
        assert_eq!(match_and_replace("sa salita sa", &o, &rx, true), (2, "X salita X".to_string()));
    }

    #[test]
    fn regex_groups_and_case_transforms() {
        let o = opts("(\\w+) (\\w+)", "$2 \\u$1", "regex");
        let rx = build_regex(&o).unwrap();
        assert_eq!(match_and_replace("ang salita", &o, &rx, true).1, "salita Ang");
        let o = opts("(?<w>salita)", "\\U${w}\\E!", "regex");
        let rx = build_regex(&o).unwrap();
        assert_eq!(match_and_replace("ang salita", &o, &rx, true).1, "ang SALITA!");
        let o = opts("a", "$$", "regex");
        let rx = build_regex(&o).unwrap();
        assert_eq!(match_and_replace("aa", &o, &rx, true).1, "$$");
        assert!(build_regex(&opts("(", "", "regex")).is_err());
    }

    #[test]
    fn scan_counts_and_range() {
        let c = project();
        let mut o = opts("salita", "", "normal");
        let r = scan(&c, &o, false).unwrap();
        assert_eq!((r.total, r.verses), (3, 3));
        o.range = "book".into();
        let r = scan(&c, &o, false).unwrap();
        assert_eq!((r.total, r.verses), (2, 2));
        o.range = "chapter".into();
        o.current = "1,1,2".into();
        assert_eq!(scan(&c, &o, false).unwrap().total, 2);
    }

    #[test]
    fn unassociated_words_are_found() {
        let c = project();
        let mut o = opts("", "", "normal");
        o.scope = "unassoc_work".into();
        let r = scan(&c, &o, false).unwrap();
        // verse 1,1,1: pieces linked are 0 and 6 ("Sa", "Salita"); others are free
        assert!(r.shown.iter().any(|m| m.pare_id == "1,1,1" && m.original.starts_with("[simula, ang]")), "{:?}", r.shown);
        assert!(r.shown.iter().any(|m| m.pare_id == "1,1,2"));
    }

    #[test]
    fn replace_all_keeps_links_and_undo_restores() {
        let mut c = project();
        let mut o = opts("Salita", "Pananalita", "normal");
        o.range = "book".into();
        let done = replace(&mut c, &o, true, None).unwrap();
        assert_eq!((done.total, done.changed), (2, 2));
        let t: String = c.query_row("SELECT pare_texto_destino FROM pares WHERE pare_id='1,1,1'", [], |r| r.get(0)).unwrap();
        assert_eq!(t, "Sa simula ang Pananalita");
        let p: String = c.query_row("SELECT pare_pares FROM pares WHERE pare_id='1,1,1'", [], |r| r.get(0)).unwrap();
        assert!(p.contains("a=\"0\"") && p.contains("a=\"2\""), "links kept: {}", p);
        let other: String = c.query_row("SELECT pare_texto_destino FROM pares WHERE pare_id='2,1,1'", [], |r| r.get(0)).unwrap();
        assert_eq!(other, "Ibang libro, salita");
        let log: i64 = c.query_row("SELECT count(*) FROM change_log WHERE category='Find & Replace'", [], |r| r.get(0)).unwrap();
        assert_eq!(log, 1);
        let back: Vec<(String, String)> = done.changes.iter().map(|c| (c.pare_id.clone(), c.before.clone())).collect();
        restore(&mut c, "work", &back, true, "Undo Replace All").unwrap();
        let t: String = c.query_row("SELECT pare_texto_destino FROM pares WHERE pare_id='1,1,1'", [], |r| r.get(0)).unwrap();
        assert_eq!(t, "Sa simula ang Salita");
    }

    #[test]
    fn replace_one_verse_and_search_only_scopes() {
        let mut c = project();
        let o = opts("ang", "ANG", "normal");
        let done = replace(&mut c, &o, true, Some("1,1,2")).unwrap();
        assert_eq!(done.changes.len(), 1);
        let mut o2 = opts("ang", "x", "normal");
        o2.scope = "comments".into();
        assert!(replace(&mut c, &o2, true, None).is_err());
    }
}
