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

#[derive(Serialize, Clone, Debug, Default)]
pub struct LexEntry {
    pub number: String,
    pub found: bool,
    pub headword: String,
    pub part_of_speech: String,
    pub short: String,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct MorphEntry {
    pub code: String,
    pub found: bool,
    pub lines: Vec<String>,
}

pub fn open_dictionary(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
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
                .query_row("SELECT data FROM content WHERE topic_id = ?1", params![id], |r| r.get(0))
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
        Some(id) => short_entry(&topic_text(conn, id), number),
        None => LexEntry { number: number.to_string(), ..Default::default() },
    }
}

pub fn lexicon_full(conn: &Connection, number: &str) -> Option<String> {
    topic_id(conn, number).map(|id| topic_text(conn, id))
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
