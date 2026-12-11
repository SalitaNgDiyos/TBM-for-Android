// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//! Project settings -> Texts, ported from The Bible Maker desktop app:
//! reading a Bible file (theWord module, USFM files or a .zip of them) the way
//! bible_import_source.pas and esword_usfm.pas read it, the verse rules of a
//! theWord module, and the desktop's "keep the associations" rule when a verse
//! gets a new text (Verse.pas ReplaceTextPreservingAssociations).
//! Nothing here depends on Tauri, so `cargo test` covers it.
use crate::publish::{kjv_slots, parse_verse, Kind, Syn};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone, Debug)]
pub struct ImportVerse {
    pub book: i32,
    pub chapter: i32,
    pub verse: i32,
    pub text: String,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct VerseRule {
    pub from: String,
    pub to: String,
    /// On by default unless it only changes how theWord shows the text.
    pub on: bool,
}

/// A Bible file read for the Texts tab.
#[derive(Clone, Debug, Default)]
pub struct ImportSource {
    pub file_name: String,
    pub kind: String,
    /// Every verse with text, by book, chapter and verse (row) number.
    pub verses: Vec<ImportVerse>,
    /// theWord module: OT, NT or ONT and its verse lines in KJV order (for
    /// "Replace the whole text", which places the module line by line).
    pub module_scope: String,
    pub module_lines: Vec<String>,
    pub props: String,
    pub description: String,
    pub rules: Vec<VerseRule>,
    /// Names of deuterocanonical books (67 and up) found in the file.
    pub book_names: HashMap<i32, String>,
    /// Deuterocanonical books in the order the file has them.
    pub apoc_order: Vec<i32>,
    /// Lettered verse labels (50a) seen in USFM, as "GEN 31:50a".
    pub lettered: Vec<String>,
    pub brenton_rem: String,
}

pub const FIRST_APOCRYPHA_BOOK: i32 = 67;
pub const LAST_IMPORT_BOOK: i32 = 150;

fn decode(bytes: &[u8]) -> String {
    let s = String::from_utf8_lossy(bytes).into_owned();
    s.strip_prefix('\u{feff}').map(str::to_string).unwrap_or(s)
}

fn lower_ext(name: &str) -> String {
    name.rsplit_once('.')
        .map(|(_, e)| e.to_lowercase())
        .unwrap_or_default()
}

pub fn is_theword_name(name: &str) -> bool {
    matches!(lower_ext(name).as_str(), "ont" | "ot" | "nt")
}

pub fn is_usfm_name(name: &str) -> bool {
    matches!(lower_ext(name).as_str(), "usfm" | "sfm")
}

// ------------------------------------------------------------ theWord module

/// The verse rules of a module (desktop TProject.ImportTheWordModule regex).
fn module_rules(props: &str) -> (Vec<VerseRule>, String) {
    let re_rule = fancy_regex::Regex::new(
        r#"^\s*verse.rule\s*=\s*"(.*?)(?<!")"(?!")\s+"(.*?)"(?=\s*$|\s+"(.*?)(?<!")"(?!"))"#,
    )
    .expect("rule regex");
    let re_comment = fancy_regex::Regex::new(r"\s*#.*$").expect("comment regex");
    let re_desc = fancy_regex::Regex::new(r"^\s*description\s*=\s*(.*)$").expect("desc regex");
    let mut rules = Vec::new();
    let mut description = String::new();
    for raw in props.lines() {
        let line = re_comment.replace(raw, "").to_string();
        if line.trim().is_empty() {
            continue;
        }
        if let Ok(Some(c)) = re_desc.captures(&line) {
            description = c.get(1).map(|m| m.as_str().to_string()).unwrap_or_default();
            continue;
        }
        if let Ok(Some(c)) = re_rule.captures(&line) {
            let from = c
                .get(1)
                .map(|m| m.as_str())
                .unwrap_or("")
                .replace("\"\"", "\"");
            let to = c
                .get(2)
                .map(|m| m.as_str())
                .unwrap_or("")
                .replace("\"\"", "\"");
            let low = to.to_lowercase();
            let display_only = low.contains("_origword_")
                || low.contains("_nolink_")
                || low.contains("<nb")
                || low.contains("<st")
                || low.contains("<sup>")
                || low.contains("<font");
            rules.push(VerseRule {
                from,
                to,
                on: !display_only,
            });
        }
    }
    (rules, description)
}

/// A theWord module (.ont, .ot, .nt): one verse per line in KJV order, then
/// its properties (desktop TBibleImportSource.LoadTheWordModule).
pub fn load_theword(name: &str, bytes: &[u8]) -> Result<ImportSource, String> {
    let scope = match lower_ext(name).as_str() {
        "ont" => "ONT",
        "ot" => "OT",
        "nt" => "NT",
        _ => return Err("This is not a theWord Bible module (.ont, .ot or .nt).".to_string()),
    };
    let text = decode(bytes);
    let lines: Vec<String> = text
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l).to_string())
        .collect();
    let slots = kjv_slots(scope);
    let mut src = ImportSource {
        file_name: name.to_string(),
        kind: "theWord".to_string(),
        module_scope: scope.to_string(),
        ..Default::default()
    };
    for (i, &(b, c, v)) in slots.iter().enumerate() {
        let Some(line) = lines.get(i) else { break };
        src.module_lines.push(line.clone());
        if !line.trim().is_empty() {
            src.verses.push(ImportVerse {
                book: b,
                chapter: c,
                verse: v,
                text: line.clone(),
            });
        }
    }
    if src.module_lines.len() < slots.len() {
        return Err(format!(
            "The module has {} verse lines; a {} module needs {}.",
            src.module_lines.len(),
            name,
            slots.len()
        ));
    }
    src.props = lines[slots.len()..].join("\n");
    let (rules, description) = module_rules(&src.props);
    src.rules = rules;
    src.description = description;
    if src.verses.is_empty() {
        return Err("The file has no verse text.".to_string());
    }
    Ok(src)
}

/// Applies the chosen verse rules to a line, in their order.
pub fn apply_rules(line: &str, rules: &[(fancy_regex::Regex, String)]) -> String {
    let mut out = line.to_string();
    for (re, to) in rules {
        out = re.replace_all(&out, to.as_str()).to_string();
    }
    out
}

pub fn compile_rules(
    rules: &[VerseRule],
    on: &[bool],
) -> Result<Vec<(fancy_regex::Regex, String)>, String> {
    let mut out = Vec::new();
    for (i, r) in rules.iter().enumerate() {
        if on.get(i).copied().unwrap_or(r.on) {
            let re = fancy_regex::Regex::new(&r.from)
                .map_err(|e| format!("Verse rule {}: {}", r.from, e))?;
            out.push((re, r.to.clone()));
        }
    }
    Ok(out)
}

// ------------------------------------------------------------------- USFM

pub fn usfm_book_id(code: &str) -> i32 {
    let u: String = code.trim().to_uppercase().chars().take(3).collect();
    match u.as_str() {
        "GEN" => 1,
        "EXO" => 2,
        "LEV" => 3,
        "NUM" => 4,
        "DEU" => 5,
        "JOS" => 6,
        "JDG" => 7,
        "RUT" | "RTH" => 8,
        "1SA" => 9,
        "2SA" => 10,
        "1KI" => 11,
        "2KI" => 12,
        "1CH" => 13,
        "2CH" => 14,
        "EZR" => 15,
        "NEH" => 16,
        "EST" => 17,
        "JOB" => 18,
        "PSA" | "PSM" => 19,
        "PRO" | "PRV" => 20,
        "ECC" | "QOH" => 21,
        "SNG" | "SOL" | "SOS" => 22,
        "ISA" => 23,
        "JER" => 24,
        "LAM" => 25,
        "EZK" | "EZE" => 26,
        "DAN" | "DAG" => 27,
        "HOS" => 28,
        "JOL" | "JOE" => 29,
        "AMO" => 30,
        "OBA" | "OBD" => 31,
        "JON" => 32,
        "MIC" => 33,
        "NAM" | "NAH" => 34,
        "HAB" => 35,
        "ZEP" => 36,
        "HAG" => 37,
        "ZEC" => 38,
        "MAL" => 39,
        "MAT" | "MTT" => 40,
        "MRK" | "MAR" | "MK" => 41,
        "LUK" => 42,
        "JHN" | "JOH" => 43,
        "ACT" => 44,
        "ROM" => 45,
        "1CO" => 46,
        "2CO" => 47,
        "GAL" => 48,
        "EPH" => 49,
        "PHP" | "PHI" => 50,
        "COL" => 51,
        "1TH" => 52,
        "2TH" => 53,
        "1TI" => 54,
        "2TI" => 55,
        "TIT" => 56,
        "PHM" => 57,
        "HEB" => 58,
        "JAS" | "JAM" => 59,
        "1PE" => 60,
        "2PE" => 61,
        "1JN" | "1JO" => 62,
        "2JN" | "2JO" => 63,
        "3JN" | "3JO" => 64,
        "JUD" | "JDE" => 65,
        "REV" | "APO" => 66,
        "1ES" | "ESD" | "3EZ" => 67,
        "2ES" | "4EZ" | "5EZ" | "6EZ" => 68,
        "TOB" => 69,
        "JDT" => 70,
        "1MA" => 71,
        "2MA" => 72,
        "3MA" => 73,
        "4MA" => 74,
        "MAN" => 75,
        "WIS" => 76,
        "SIR" | "ECN" => 77,
        "BAR" => 78,
        "LJE" | "EPJ" => 79,
        "S3Y" | "AZA" => 80,
        "SUS" => 81,
        "BEL" => 82,
        "ESG" | "ADE" => 83,
        "PS2" => 84,
        "PSS" | "PS3" => 85,
        "ODE" | "ODA" => 86,
        "LAO" => 87,
        _ => 0,
    }
}

const BOOK_NAMES: [&str; 66] = [
    "Genesis",
    "Exodus",
    "Leviticus",
    "Numbers",
    "Deuteronomy",
    "Joshua",
    "Judges",
    "Ruth",
    "1 Samuel",
    "2 Samuel",
    "1 Kings",
    "2 Kings",
    "1 Chronicles",
    "2 Chronicles",
    "Ezra",
    "Nehemiah",
    "Esther",
    "Job",
    "Psalms",
    "Proverbs",
    "Ecclesiastes",
    "Song of Solomon",
    "Isaiah",
    "Jeremiah",
    "Lamentations",
    "Ezekiel",
    "Daniel",
    "Hosea",
    "Joel",
    "Amos",
    "Obadiah",
    "Jonah",
    "Micah",
    "Nahum",
    "Habakkuk",
    "Zephaniah",
    "Haggai",
    "Zechariah",
    "Malachi",
    "Matthew",
    "Mark",
    "Luke",
    "John",
    "Acts",
    "Romans",
    "1 Corinthians",
    "2 Corinthians",
    "Galatians",
    "Ephesians",
    "Philippians",
    "Colossians",
    "1 Thessalonians",
    "2 Thessalonians",
    "1 Timothy",
    "2 Timothy",
    "Titus",
    "Philemon",
    "Hebrews",
    "James",
    "1 Peter",
    "2 Peter",
    "1 John",
    "2 John",
    "3 John",
    "Jude",
    "Revelation",
];

fn strip_trailing_digits(name: &str) -> &str {
    let b = name.as_bytes();
    let mut n = b.len();
    while n > 1 && b[n - 1].is_ascii_digit() {
        n -= 1;
    }
    &name[..n]
}

fn trailing_number(name: &str, default: i32) -> i32 {
    let b = name.as_bytes();
    let mut n = b.len();
    while n > 0 && b[n - 1].is_ascii_digit() {
        n -= 1;
    }
    name[n..].parse().unwrap_or(default)
}

fn is_block_marker(name: &str) -> bool {
    matches!(
        strip_trailing_digits(name),
        "id" | "usfm"
            | "ide"
            | "sts"
            | "rem"
            | "h"
            | "toc"
            | "mt"
            | "mte"
            | "ms"
            | "mr"
            | "s"
            | "sr"
            | "r"
            | "d"
            | "sp"
            | "cl"
            | "cd"
            | "cp"
            | "c"
            | "v"
            | "p"
            | "m"
            | "po"
            | "pr"
            | "cls"
            | "pmo"
            | "pm"
            | "pmc"
            | "pmr"
            | "pi"
            | "mi"
            | "nb"
            | "pc"
            | "ph"
            | "b"
            | "q"
            | "qr"
            | "qc"
            | "qa"
            | "qm"
            | "qd"
            | "lh"
            | "li"
            | "lf"
            | "lim"
            | "tr"
            | "esb"
            | "esbe"
            | "cat"
            | "periph"
            | "ie"
            | "im"
            | "imi"
            | "imq"
            | "ip"
            | "ipi"
            | "ipq"
            | "ipr"
            | "iq"
            | "is"
            | "imt"
            | "imte"
            | "io"
            | "iot"
            | "ili"
            | "ib"
            | "iex"
            | "lit"
            | "pb"
            | "sd"
            | "pro"
    )
}

fn is_marker_char(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'-'
}

/// SplitUSFMLogicalLines: a block marker always starts a new line; line
/// breaks inside a paragraph are spaces.
fn split_logical_lines(text: &str) -> Vec<String> {
    let t = text.as_bytes();
    let mut lines = Vec::new();
    let mut cur: Vec<u8> = Vec::new();
    let mut i = if t.starts_with(&[0xef, 0xbb, 0xbf]) {
        3
    } else {
        0
    };
    let push = |cur: &mut Vec<u8>, lines: &mut Vec<String>| {
        let s = String::from_utf8_lossy(cur).trim().to_string();
        if !s.is_empty() {
            lines.push(s);
        }
        cur.clear();
    };
    while i < t.len() {
        if t[i] == b'\\' {
            let mut j = i + 1;
            let plus = j < t.len() && t[j] == b'+';
            if plus {
                j += 1;
            }
            let start = j;
            while j < t.len() && is_marker_char(t[j]) {
                j += 1;
            }
            let name = String::from_utf8_lossy(&t[start..j]).to_lowercase();
            if !plus && !name.is_empty() && (j >= t.len() || t[j] != b'*') && is_block_marker(&name)
            {
                push(&mut cur, &mut lines);
            }
            cur.extend_from_slice(&t[i..j]);
            i = j;
            continue;
        }
        if t[i] == b'\r' || t[i] == b'\n' {
            if !cur.is_empty() && *cur.last().unwrap() != b' ' {
                cur.push(b' ');
            }
        } else {
            cur.push(t[i]);
        }
        i += 1;
    }
    push(&mut cur, &mut lines);
    lines
}

/// USFMParagraphTags: (boundary, indent) of a paragraph or poetry marker.
fn paragraph_tags(name: &str) -> Option<(String, String)> {
    let base = strip_trailing_digits(name);
    let n = trailing_number(name, 0);
    let indent = |l: i32| format!("<PI{}>", l.clamp(1, 7));
    let (b, p): (&str, String) = match base {
        "p" => ("<CM>", "<PF>".to_string()),
        "pc" | "po" | "b" => ("<CM>", String::new()),
        "m" | "pr" | "cls" | "lh" | "lf" | "qd" | "tr" => ("<CL>", String::new()),
        "mi" => ("<CM>", indent(1)),
        "pmo" | "pm" | "pmc" | "pmr" => ("<CM>", indent(1) + "<PF>"),
        "pi" | "ph" => ("<CM>", indent(n) + "<PF>"),
        "q" => ("<CL>", indent(n)),
        "qr" => ("<CL>", indent(3)),
        "qc" => ("<CL>", indent(2)),
        "qm" => ("<CL>", indent(n + 1)),
        "li" => ("<CL>", indent(n)),
        "lim" => ("<CL>", indent(n + 1)),
        "nb" => ("", String::new()),
        _ => return None,
    };
    Some((b.to_string(), p))
}

fn heading_level(name: &str) -> i32 {
    let base = strip_trailing_digits(name);
    let n = trailing_number(name, 1);
    match base {
        "s" | "ms" => {
            if n <= 1 {
                1
            } else if n == 2 {
                2
            } else {
                3
            }
        }
        "d" => 2,
        "qa" => 3,
        _ => 0,
    }
}

fn style_open(name: &str) -> &'static str {
    match name {
        "wj" => "<FR>",
        "add" => "<FI>",
        "qt" => "<FO>",
        "it" | "em" | "tl" => "<i>",
        "bd" => "<b>",
        "bdit" => "<b><i>",
        "sup" => "<sup>",
        _ => "",
    }
}

fn style_close(name: &str) -> &'static str {
    match name {
        "wj" => "<Fr>",
        "add" => "<Fi>",
        "qt" => "<Fo>",
        "it" | "em" | "tl" => "</i>",
        "bd" => "</b>",
        "bdit" => "</i></b>",
        "sup" => "</sup>",
        _ => "",
    }
}

pub fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::new();
    let mut rest = s;
    while let Some(p) = rest.find('&') {
        out.push_str(&rest[..p]);
        let tail = &rest[p..];
        let semi = tail[1..]
            .char_indices()
            .take(12)
            .find(|(_, c)| matches!(c, ';' | ' ' | '<' | '&'))
            .map(|(i, c)| (i + 1, c));
        let mut done = false;
        if let Some((sp, ';')) = semi {
            let ent = &tail[1..sp];
            let rep: Option<String> = if let Some(num) = ent.strip_prefix('#') {
                let cp = if let Some(h) = num.strip_prefix('x').or_else(|| num.strip_prefix('X')) {
                    u32::from_str_radix(h, 16).ok()
                } else {
                    num.parse::<u32>().ok()
                };
                cp.filter(|&c| c > 0)
                    .and_then(char::from_u32)
                    .map(|c| c.to_string())
            } else {
                match ent.to_lowercase().as_str() {
                    "nbsp" => Some(" ".into()),
                    "amp" => Some("&".into()),
                    "lt" => Some("<".into()),
                    "gt" => Some(">".into()),
                    "quot" => Some("\"".into()),
                    "apos" | "rsquo" => Some("'".into()),
                    "lsquo" => Some("\u{2018}".into()),
                    "ldquo" => Some("\u{201c}".into()),
                    "rdquo" => Some("\u{201d}".into()),
                    "ndash" => Some("\u{2013}".into()),
                    "mdash" => Some("\u{2014}".into()),
                    _ => None,
                }
            };
            if let Some(r) = rep {
                out.push_str(&r);
                rest = &tail[sp + 1..];
                done = true;
            }
        }
        if !done {
            out.push('&');
            rest = &tail[1..];
        }
    }
    out.push_str(rest);
    out
}

/// StripAllXMLTags: the text without tags, entities decoded, trimmed.
pub fn strip_all_tags(s: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for c in s.chars() {
        if c == '<' {
            in_tag = true;
        } else if c == '>' {
            in_tag = false;
        } else if !in_tag {
            out.push(c);
        }
    }
    decode_entities(&out)
        .replace(['\r', '\n'], " ")
        .trim()
        .to_string()
}

fn is_morph_token(tok: &str) -> bool {
    let u = tok.trim().to_uppercase();
    if u.is_empty() {
        return false;
    }
    if matches!(
        u.as_str(),
        "PREP"
            | "CONJ"
            | "ADV"
            | "PRT"
            | "INJ"
            | "COND"
            | "ARAM"
            | "HEB"
            | "N-PRI"
            | "A-NUI"
            | "PRT-N"
            | "PRT-I"
    ) {
        return true;
    }
    u.len() >= 3
        && u.find('-').map(|p| p >= 1).unwrap_or(false)
        && u.as_bytes()[0].is_ascii_uppercase()
        && u.bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'-')
}

/// ClassifyAndFormatSuperscriptTag: Strong's numbers and morphology codes as
/// theWord tags.
fn classify_tags(raw: &str, explicit_morph: bool, is_nt: bool, has_strong: &mut bool) -> String {
    let mut out = String::new();
    let seps = |c: char| matches!(c, ' ' | '\t' | '\r' | '\n' | ',' | ';' | '/');
    for tok in raw.trim().split(seps).filter(|t| !t.is_empty()) {
        let in_parens = tok.len() >= 2
            && ((tok.starts_with('(') && tok.ends_with(')'))
                || (tok.starts_with('[') && tok.ends_with(']')));
        let clean = tok
            .trim_start_matches(['(', '[', '{', ':', '.'])
            .trim_end_matches([')', ']', '}', ':', '.', ',']);
        if clean.is_empty() {
            continue;
        }
        let up3 = clean
            .get(..3)
            .map(|s| s.to_ascii_uppercase())
            .unwrap_or_default();
        if up3 == "<WG" || up3 == "<WH" || up3 == "<WT" {
            if up3 != "<WT" {
                *has_strong = true;
            }
            out.push_str(clean);
            continue;
        }
        let cb = clean.as_bytes();
        if cb.len() >= 2 && matches!(cb[0], b'G' | b'g' | b'H' | b'h') && cb[1].is_ascii_digit() {
            let prefix = (cb[0] as char).to_ascii_uppercase();
            let mut p = 1;
            while p < cb.len() && cb[p].is_ascii_digit() {
                p += 1;
            }
            if let Ok(num) = clean[1..p].parse::<i64>() {
                let suffix = &clean[p..];
                let mut is_morph = explicit_morph || in_parens;
                if !is_morph {
                    if prefix == 'H' && (8675..=8999).contains(&num) {
                        is_morph = true;
                    } else if prefix == 'G' && is_nt && *has_strong && (5625..=5999).contains(&num)
                    {
                        is_morph = true;
                    }
                }
                if is_morph {
                    out.push_str(&format!("<WT{}{}{}>", prefix, num, suffix));
                } else {
                    *has_strong = true;
                    out.push_str(&format!("<W{}{}{}>", prefix, num, suffix));
                }
                continue;
            }
        }
        if explicit_morph || in_parens || is_morph_token(clean) {
            out.push_str(&format!("<WT{}>", clean));
        }
    }
    out
}

/// FormatStrongAndMorphAttrsToONT.
fn strong_morph_tags(strong: &str, morph: &str, lemma: &str, is_nt: bool) -> String {
    let mut out = String::new();
    let mut has = false;
    if !strong.trim().is_empty() {
        out.push_str(&classify_tags(strong.trim(), false, is_nt, &mut has));
    }
    let lemma_clean = lemma.trim().replace('"', "");
    let morphs: Vec<&str> = morph.trim().split(' ').collect();
    let lemmas: Vec<&str> = if lemma_clean.is_empty() {
        Vec::new()
    } else {
        lemma_clean.split(' ').collect()
    };
    let morph_count = if morph.trim().is_empty() {
        0
    } else {
        morphs.len()
    };
    for (k, m) in morphs.iter().enumerate().take(morph_count) {
        let mut tok = m.trim();
        if tok.is_empty() {
            continue;
        }
        if let Some(c) = tok.find(':') {
            tok = tok[c + 1..].trim();
        }
        if tok.is_empty() {
            continue;
        }
        let l = if lemmas.len() == morph_count {
            lemmas[k]
        } else if !lemmas.is_empty() {
            lemmas[0]
        } else {
            ""
        };
        if !l.is_empty() {
            out.push_str(&format!("<WT{} l=\"{}\">", tok, l));
        } else {
            out.push_str(&format!("<WT{}>", tok));
        }
    }
    out
}

fn looks_like_strong(s: &str) -> bool {
    let mut t = s.trim();
    if t.is_empty() {
        return false;
    }
    if matches!(t.as_bytes()[0], b'G' | b'g' | b'H' | b'h') {
        t = &t[1..];
    }
    if t.is_empty() {
        return false;
    }
    let b = t.as_bytes();
    for (i, &c) in b.iter().enumerate() {
        if !(c.is_ascii_digit() || matches!(c, b',' | b' ' | b';')) {
            if i + 1 == b.len() && c.is_ascii_alphabetic() && i > 0 {
                continue;
            }
            return false;
        }
    }
    true
}

fn normalize_strong_list(s: &str) -> String {
    s.split([' ', ',', ';', '\t'])
        .filter(|t| !t.is_empty())
        .map(|t| t.rsplit_once(':').map(|(_, r)| r).unwrap_or(t))
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// ParseUSFMAttributeString: (strong, morph, lemma).
fn parse_attrs(attr: &str) -> (String, String, String) {
    let (mut s, mut m, mut l) = (String::new(), String::new(), String::new());
    if attr.is_empty() {
        return (s, m, l);
    }
    if !attr.contains('=') {
        if looks_like_strong(attr) {
            s = attr.trim().to_string();
        } else {
            l = attr.trim().to_string();
        }
        return (s, m, l);
    }
    let b = attr.as_bytes();
    let len = b.len();
    let mut p = 0;
    while p < len {
        while p < len && (b[p] == b' ' || b[p] == b'\t') {
            p += 1;
        }
        if p >= len {
            break;
        }
        let Some(eq) = attr[p..].find('=').map(|e| e + p) else {
            break;
        };
        let key = attr[p..eq].trim().to_lowercase();
        let mut k = eq + 1;
        while k < len && (b[k] == b' ' || b[k] == b'\t') {
            k += 1;
        }
        let val;
        if k < len && (b[k] == b'"' || b[k] == b'\'') {
            let q = b[k];
            k += 1;
            let st = k;
            while k < len && b[k] != q {
                k += 1;
            }
            val = attr[st..k].to_string();
            if k < len {
                k += 1;
            }
        } else {
            let st = k;
            while k < len && b[k] != b' ' && b[k] != b'\t' {
                k += 1;
            }
            val = attr[st..k].to_string();
        }
        p = k;
        match key.as_str() {
            "strong" | "s" | "str" | "x-strong" => s = normalize_strong_list(&val),
            "x-morph" | "morph" | "m" | "oshm" => m = val,
            "lemma" | "l" | "x-lemma" => l = val,
            _ => {}
        }
    }
    (s, m, l)
}

/// CleanUSFMFootnoteToPlain.
fn footnote_plain(raw: &str) -> String {
    let b = raw.as_bytes();
    let len = b.len();
    let mut out: Vec<u8> = Vec::new();
    let mut i = 0;
    while i < len && (b[i] == b' ' || b[i] == b'\t') {
        i += 1;
    }
    if i < len && b[i] != b'\\' {
        while i < len && !matches!(b[i], b' ' | b'\t' | b'\\') {
            i += 1;
        }
        while i < len && (b[i] == b' ' || b[i] == b'\t') {
            i += 1;
        }
    }
    while i < len {
        if b[i] == b'\\' {
            let mut ms = i + 1;
            if ms < len && b[ms] == b'+' {
                ms += 1;
            }
            i = ms;
            while i < len && is_marker_char(b[i]) {
                i += 1;
            }
            let name = String::from_utf8_lossy(&b[ms..i]).to_lowercase();
            if i < len && (b[i] == b'*' || b[i] == b' ') {
                i += 1;
            }
            if name == "fr" || name == "xo" || name == "fv" {
                while i < len && b[i] != b'\\' {
                    i += 1;
                }
            }
            continue;
        }
        if b[i] == b'|' {
            while i < len && b[i] != b'\\' {
                i += 1;
            }
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    let mut s = String::from_utf8_lossy(&out).replace(['\r', '\n', '~'], " ");
    while s.contains("  ") {
        s = s.replace("  ", " ");
    }
    s.trim().to_string()
}

fn reference_book_id(name: &str) -> i32 {
    let norm: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if norm.len() < 2 {
        return 0;
    }
    if norm.len() == 3 {
        let id = usfm_book_id(&norm);
        if (1..=66).contains(&id) {
            return id;
        }
    }
    match norm.as_str() {
        "mt" => return 40,
        "mk" => return 41,
        "lk" => return 42,
        "jn" => return 43,
        "rm" => return 45,
        "ph" => return 50,
        _ => {}
    }
    for (i, n) in BOOK_NAMES.iter().enumerate() {
        let cand = n.replace(' ', "").to_lowercase();
        if cand.starts_with(&norm) {
            return i as i32 + 1;
        }
    }
    0
}

fn leading_int(s: &str, default: i32) -> i32 {
    let t = s.trim_start_matches([' ', '\t', '"', '\'']);
    let digits: String = t.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        default
    } else {
        digits.parse().unwrap_or(default)
    }
}

#[derive(Clone, Default)]
struct Aln {
    strong: String,
    lemma: String,
    morph: String,
}

/// TUSFMInlineReader: inline markers of USFM lines as theWord tags.
#[derive(Default)]
struct InlineReader {
    out: Vec<u8>,
    nt: bool,
    book: i32,
    styles: Vec<String>,
    aln: Vec<Aln>,
    aln_group: Vec<Aln>,
    aln_start: usize,
    jesus: i32,
}

impl InlineReader {
    fn reset(&mut self) {
        self.styles.clear();
        self.aln.clear();
        self.aln_group.clear();
        self.aln_start = 0;
        self.jesus = 0;
    }
    fn clear_styles(&mut self) {
        self.styles.clear();
        self.jesus = 0;
    }
    fn close_tags(&self) -> String {
        self.styles.iter().rev().map(|s| style_close(s)).collect()
    }
    fn reopen_tags(&self) -> String {
        self.styles.iter().map(|s| style_open(s)).collect()
    }
    fn open_style(&mut self, name: &str) {
        let t = style_open(name);
        if t.is_empty() {
            return;
        }
        self.styles.push(name.to_string());
        self.out.extend_from_slice(t.as_bytes());
    }
    fn close_style(&mut self, name: &str) {
        if style_open(name).is_empty() {
            return;
        }
        let Some(k) = self.styles.iter().rposition(|s| s == name) else {
            return;
        };
        for j in (k + 1..self.styles.len()).rev() {
            let t = style_close(&self.styles[j]);
            self.out.extend_from_slice(t.as_bytes());
        }
        self.out.extend_from_slice(style_close(name).as_bytes());
        for j in k + 1..self.styles.len() {
            let t = style_open(&self.styles[j]);
            self.out.extend_from_slice(t.as_bytes());
        }
        self.styles.remove(k);
    }
    fn push_aln(&mut self, attrs: &str) {
        let (s, mut m, l) = parse_attrs(attrs.replacen('|', " ", 1).trim());
        if m.contains(',') {
            m.clear();
        }
        let e = Aln {
            strong: s,
            lemma: l,
            morph: m,
        };
        if self.aln.is_empty() {
            self.aln_start = self.out.len();
            self.aln_group.clear();
        }
        self.aln.push(e.clone());
        self.aln_group.push(e);
    }
    fn pop_aln(&mut self) {
        if self.aln.is_empty() {
            return;
        }
        self.aln.pop();
        if !self.aln.is_empty() {
            return;
        }
        while self.aln_start < self.out.len() && self.out[self.aln_start] == b' ' {
            self.aln_start += 1;
        }
        let phrase =
            String::from_utf8_lossy(&self.out[self.aln_start.min(self.out.len())..]).to_string();
        let (mut wg, mut wt) = (String::new(), String::new());
        for a in std::mem::take(&mut self.aln_group) {
            let combined = strong_morph_tags(&a.strong, &a.morph, &a.lemma, self.nt);
            let mut rest = combined.as_str();
            while let Some(p) = rest.find('<') {
                let Some(q) = rest[p..].find('>') else { break };
                let tag = &rest[p..p + q + 1];
                if tag.len() >= 3 && tag[..3].eq_ignore_ascii_case("<WT") {
                    wt.push_str(tag);
                } else {
                    wg.push_str(tag);
                }
                rest = &rest[p + q + 1..];
            }
        }
        let plain = strip_all_tags(&phrase);
        if wg.is_empty() || plain.trim().is_empty() {
            return;
        }
        if plain.trim().contains(' ') {
            let at = self.aln_start.min(self.out.len());
            self.out.splice(at..at, b"<wt>".iter().copied());
        }
        let mut trail = 0;
        while self.out.last() == Some(&b' ') {
            self.out.pop();
            trail += 1;
        }
        self.out.extend_from_slice(wg.as_bytes());
        self.out.extend_from_slice(wt.as_bytes());
        self.out.extend(std::iter::repeat(b' ').take(trail));
    }
    fn word_marker(&mut self, inner: &str, plain: bool) {
        let Some(pipe) = inner.find('|') else {
            self.out.extend_from_slice(inner.trim().as_bytes());
            return;
        };
        let word = inner[..pipe].trim();
        let attr = inner[pipe + 1..].trim();
        self.out.extend_from_slice(word.as_bytes());
        if plain || !self.aln.is_empty() {
            return;
        }
        let (s, mut m, l) = parse_attrs(attr);
        if m.contains(',') {
            m.clear();
        }
        let tags = strong_morph_tags(&s, &m, &l, self.nt);
        if tags.contains("<W") {
            self.out.extend_from_slice(tags.as_bytes());
        }
    }
    fn milestone(&mut self, name: &str, attrs: &str) {
        match name {
            "zaln-s" => self.push_aln(attrs),
            "zaln-e" => self.pop_aln(),
            "qt-s" => {
                let low = attrs.to_lowercase();
                let who = low.find("who=").map(|p| {
                    let rest = &attrs[(p + 5).min(attrs.len())..];
                    rest[..rest.find('"').unwrap_or(rest.len())].to_lowercase()
                });
                if who.map(|w| w.contains("jesus")).unwrap_or(false) {
                    self.jesus += 1;
                    self.open_style("wj");
                }
            }
            "qt-e" => {
                if self.jesus > 0 {
                    self.jesus -= 1;
                    self.close_style("wj");
                }
            }
            _ => {}
        }
    }
    /// \x ... \xt Gen 1:1; Exo 3:4-6\x*  ->  <RX 1.1.1><RX 2.3.4-6>
    fn cross_refs(&self, raw: &str) -> String {
        let b = raw.as_bytes();
        let mut segs = Vec::new();
        let mut i = 0;
        while i < b.len() {
            if b[i] == b'\\' {
                let mut p = i + 1;
                if p < b.len() && b[p] == b'+' {
                    p += 1;
                }
                i = p;
                while i < b.len() && is_marker_char(b[i]) {
                    i += 1;
                }
                let name = raw[p..i].to_lowercase();
                if i < b.len() && (b[i] == b'*' || b[i] == b' ') {
                    i += 1;
                }
                if name == "xt" {
                    let st = i;
                    while i < b.len() && b[i] != b'\\' {
                        i += 1;
                    }
                    let mut seg = raw[st..i].trim();
                    if let Some(pp) = seg.find('|') {
                        seg = seg[..pp].trim();
                    }
                    if !seg.is_empty() {
                        segs.push(seg.to_string());
                    }
                }
                continue;
            }
            i += 1;
        }
        let mut out = String::new();
        for seg in segs {
            let mut book = self.book;
            let mut chap = 0;
            for part in seg.split(';') {
                let part = part.trim();
                if part.is_empty() {
                    continue;
                }
                let pb = part.as_bytes();
                let mut has_book = false;
                let mut n = 0;
                if matches!(pb[0], b'1'..=b'3') {
                    n = 1;
                    while n < pb.len() && (pb[n] == b' ' || pb[n] == b'.') {
                        n += 1;
                    }
                    if n < pb.len() && pb[n].is_ascii_alphabetic() {
                        has_book = true;
                    } else {
                        n = 0;
                    }
                } else if pb[0].is_ascii_alphabetic() {
                    has_book = true;
                }
                let rest;
                if has_book {
                    while n < pb.len() && (pb[n].is_ascii_alphabetic() || pb[n] == b'.') {
                        n += 1;
                    }
                    let tok = part[..n].trim();
                    rest = part[n..].trim().to_string();
                    book = reference_book_id(tok);
                    if book == 0 {
                        continue;
                    }
                    chap = 0;
                } else {
                    rest = part.to_string();
                }
                if book == 0 {
                    continue;
                }
                for item in rest.split(',') {
                    let mut item = item.trim().replacen('.', ":", 1);
                    if item.is_empty() {
                        continue;
                    }
                    if let Some(c) = item.find(':') {
                        chap = item[..c].trim().parse().unwrap_or(0);
                        item = item[c + 1..].to_string();
                    }
                    if chap == 0 {
                        chap = 1;
                    }
                    let (v1, v2) = if let Some(d) = item.find('-') {
                        let v1 = leading_int(&item[..d], 0);
                        let tail = &item[d + 1..];
                        (
                            v1,
                            if tail.contains(':') {
                                0
                            } else {
                                leading_int(tail, 0)
                            },
                        )
                    } else {
                        (leading_int(&item, 0), 0)
                    };
                    if v1 <= 0 {
                        continue;
                    }
                    if v2 > v1 {
                        out.push_str(&format!("<RX {}.{}.{}-{}>", book, chap, v1, v2));
                    } else {
                        out.push_str(&format!("<RX {}.{}.{}>", book, chap, v1));
                    }
                }
            }
        }
        out
    }

    fn convert(&mut self, s: &str, is_nt: bool, book: i32) -> String {
        self.out.clear();
        self.nt = is_nt;
        self.book = book;
        if !self.aln.is_empty() {
            self.aln_start = 0;
        }
        let b = s.as_bytes();
        let len = b.len();
        let find_end = |name: &str, start: usize| -> Option<(usize, usize)> {
            let t1 = format!("\\{}*", name);
            let t2 = format!("\\+{}*", name);
            let mut p = start;
            while p < len {
                if b[p] == b'\\' {
                    for t in [&t1, &t2] {
                        if s.get(p..p + t.len())
                            .map(|x| x.eq_ignore_ascii_case(t))
                            .unwrap_or(false)
                        {
                            return Some((p, p + t.len()));
                        }
                    }
                }
                p += 1;
            }
            None
        };
        let mut i = 0;
        while i < len {
            if b[i] == b'\\' {
                let mut j = i + 1;
                if j < len && b[j] == b'+' {
                    j += 1;
                }
                if j < len && b[j] == b'*' {
                    i = j + 1;
                    continue;
                }
                let ns = j;
                while j < len && is_marker_char(b[j]) {
                    j += 1;
                }
                let name = s[ns..j].to_lowercase();
                if name.is_empty() {
                    self.out.push(b'\\');
                    i += 1;
                    continue;
                }
                let closing = j < len && b[j] == b'*';
                if closing || (j < len && b[j] == b' ') {
                    j += 1;
                }
                i = j;
                if closing {
                    self.close_style(&name);
                    continue;
                }
                let base = strip_trailing_digits(&name).to_string();
                if matches!(name.as_str(), "w" | "wg" | "wh" | "wa") {
                    if let Some((ce, next)) = find_end(&name, i) {
                        let inner = s[i..ce].to_string();
                        self.word_marker(&inner, name != "w");
                        i = next;
                    }
                    continue;
                }
                if matches!(name.as_str(), "f" | "fe" | "ef") {
                    if let Some((ce, next)) = find_end(&name, i) {
                        let note = footnote_plain(&s[i..ce]);
                        if !note.is_empty() {
                            self.out
                                .extend_from_slice(format!("<RF>{}<Rf>", note).as_bytes());
                        }
                        i = next;
                    }
                    continue;
                }
                if name == "x" || name == "ex" {
                    if let Some((ce, next)) = find_end(&name, i) {
                        let refs = self.cross_refs(&s[i..ce]);
                        self.out.extend_from_slice(refs.as_bytes());
                        i = next;
                    }
                    continue;
                }
                if matches!(name.as_str(), "fig" | "va" | "vp" | "ca" | "rq") {
                    if let Some((_, next)) = find_end(&name, i) {
                        i = next;
                    }
                    continue;
                }
                if (name.len() > 2 && (name.ends_with("-s") || name.ends_with("-e")))
                    || name == "ts"
                {
                    match s[i..].find("\\*") {
                        None => {
                            let attrs = s[i..].to_string();
                            self.milestone(&name, &attrs);
                            i = len;
                        }
                        Some(k) => {
                            let attrs = s[i..i + k].trim().to_string();
                            self.milestone(&name, &attrs);
                            i = i + k + 2;
                        }
                    }
                    continue;
                }
                if matches!(base.as_str(), "th" | "tc" | "thr" | "tcr") {
                    if self
                        .out
                        .last()
                        .map(|&c| c != b' ' && c != b'\t')
                        .unwrap_or(false)
                    {
                        self.out.push(b' ');
                    }
                    continue;
                }
                self.open_style(&name);
                continue;
            }
            if b[i] == b'|' {
                let mut k = i + 1;
                while k < len && !matches!(b[k], b' ' | b'\t' | b'\\') {
                    k += 1;
                }
                if s[i + 1..k].contains('=') {
                    while k < len && b[k] != b'\\' {
                        k += 1;
                    }
                    i = k;
                    continue;
                }
            }
            if b[i] == b'\r' || b[i] == b'\n' {
                if self
                    .out
                    .last()
                    .map(|&c| c != b' ' && c != b'\t')
                    .unwrap_or(false)
                {
                    self.out.push(b' ');
                }
                i += 1;
                continue;
            }
            self.out.push(if b[i] == b'~' { b' ' } else { b[i] });
            i += 1;
        }
        let mut r = String::from_utf8_lossy(&self.out).to_string();
        while r.contains("  ") {
            r = r.replace("  ", " ");
        }
        r.trim().to_string()
    }
}

fn needs_space_between(buf: &str, text: &str) -> bool {
    if buf.is_empty() || text.is_empty() {
        return false;
    }
    if buf.ends_with([' ', '\t']) || text.starts_with([' ', '\t']) {
        return false;
    }
    if !buf.ends_with('>') {
        return true;
    }
    let Some(p) = buf.rfind('<') else { return true };
    let tag = &buf[p..];
    !(matches!(
        tag,
        "<CM>"
            | "<CI>"
            | "<CL>"
            | "<FR>"
            | "<FI>"
            | "<FO>"
            | "<b>"
            | "<i>"
            | "<sup>"
            | "<Ts>"
            | "<wt>"
    ) || tag.starts_with("<PI")
        || tag.starts_with("<PF"))
}

fn plain_heading(t: &str) -> String {
    let mut r = t.to_string();
    while let Some(p) = r.find("<RF>") {
        let Some(q) = r[p..].find("<Rf>") else { break };
        r.replace_range(p..p + q + 4, "");
    }
    strip_all_tags(&r)
}

/// JoinVerseTexts: two verses on one line, a blank between them except beside
/// a paragraph boundary.
pub fn join_verse_texts(a: &str, b: &str) -> String {
    // (a byte slice could cut a Greek letter in two: compare the ends instead)
    let tags = ["<CM>", "<CI>", "<CL>"];
    if a.is_empty() || b.is_empty() {
        format!("{}{}", a, b)
    } else if tags.iter().any(|t| a.ends_with(t) || b.starts_with(t)) {
        format!("{}{}", a, b)
    } else {
        format!("{} {}", a, b)
    }
}

#[cfg(test)]
#[test]
fn joining_greek_verses_does_not_cut_a_letter() {
    assert_eq!(join_verse_texts("ἀρχῇ", "καὶ"), "ἀρχῇ καὶ");
    assert_eq!(join_verse_texts("ῆῆ", "<CM>x"), "ῆῆ<CM>x");
    assert_eq!(join_verse_texts("x<CL>", "ῆ"), "x<CL>ῆ");
}

fn is_lettered_label(l: &str) -> bool {
    let s = l.trim().as_bytes();
    let mut i = 0;
    while i < s.len() && s[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 || i >= s.len() || !s[i].is_ascii_alphabetic() {
        return false;
    }
    while i < s.len() && s[i].is_ascii_alphabetic() {
        i += 1;
    }
    i == s.len()
}

/// How USFM verse numbers become project rows.
pub struct UsfmPlacement<'a> {
    /// Profile projects (LXX layouts): a verse beyond the KJV length of a
    /// chapter stays a verse of its own (desktop USFMKeepOverflowVerses).
    pub keep_overflow: bool,
    /// LXX (Brenton): \v 35a is Brenton's printed label; it gives the row.
    pub resolve_label: Option<&'a dyn Fn(i32, i32, &str) -> Option<i32>>,
}

fn kjv_chapter_len(book: i32, chap: i32) -> Option<i32> {
    crate::publish::kjv_chapter_lengths(book).and_then(|v| v.get((chap - 1) as usize).copied())
}

/// USFM files read as the desktop's LoadUSFMBibleWithApocrypha reads them
/// (paragraphs, poetry, headings, notes, cross-references, Strong's).
#[allow(unused_assignments)]
pub fn load_usfm(
    files: &[(String, String)],
    place: &UsfmPlacement,
) -> Result<ImportSource, String> {
    let mut out: BTreeMap<(i32, i32, i32), String> = BTreeMap::new();
    let mut order: Vec<(i32, i32, i32)> = Vec::new();
    let mut src = ImportSource {
        kind: "USFM".to_string(),
        ..Default::default()
    };
    src.file_name = files.first().map(|f| f.0.clone()).unwrap_or_default();
    if files.len() > 1 {
        src.file_name = format!("{} USFM files", files.len());
    }
    let mut reader = InlineReader::default();
    let mut non_empty = 0usize;

    for (_, text) in files {
        let mut cur_book = 0i32;
        let mut cur_chap = 0i32;
        let mut cur_verse = 0i32;
        let mut pending_heading = String::new();
        let mut buf = String::new();
        let mut has_text = false;
        let mut pend_active = false;
        let mut pend_bound = String::new();
        let mut pend_pi = String::new();
        let mut carry_pi = String::new();
        let mut last_key: Option<(i32, i32, i32)> = None;
        let mut active_para = 0;
        let mut in_sidebar = false;
        let mut in_periph = false;
        reader.reset();

        // where a USFM verse goes: (book, chapter, verse) of the file
        let target = |b: i32, c: i32, v: i32| -> Option<(i32, i32, i32)> {
            if b <= 0 || c <= 0 || v <= 0 {
                return None;
            }
            if (1..=66).contains(&b) {
                if let Some(max) = kjv_chapter_len(b, c) {
                    if v > max && !place.keep_overflow {
                        return Some((b, c, max)); // joined onto the KJV last verse
                    }
                }
                return Some((b, c, v));
            }
            if (FIRST_APOCRYPHA_BOOK..=LAST_IMPORT_BOOK).contains(&b) {
                return Some((b, c, v));
            }
            None
        };

        macro_rules! flush {
            () => {{
                if cur_book > 0 && cur_chap > 0 && cur_verse > 0 {
                    if has_text {
                        buf.push_str(&reader.close_tags());
                    }
                    if strip_all_tags(&buf).trim().is_empty() {
                        buf.clear();
                    }
                    let line = buf.trim().to_string();
                    if !line.is_empty() {
                        if let Some(key) = target(cur_book, cur_chap, cur_verse) {
                            non_empty += 1;
                            let e = out.entry(key).or_insert_with(|| {
                                order.push(key);
                                String::new()
                            });
                            *e = if e.is_empty() {
                                line
                            } else {
                                join_verse_texts(e, &line)
                            };
                            last_key = Some(key);
                        }
                    }
                }
                buf.clear();
                has_text = false;
            }};
        }
        let append_boundary = |out: &mut BTreeMap<(i32, i32, i32), String>,
                               last: Option<(i32, i32, i32)>,
                               book: i32,
                               chap: i32,
                               tag: &str| {
            let Some(key) = last else { return };
            if tag.is_empty() || key.0 != book || key.1 != chap {
                return;
            }
            let Some(t) = out.get_mut(&key) else { return };
            if t.is_empty() || t.ends_with("<CM>") || t.ends_with("<CI>") {
                return;
            }
            if t.ends_with("<CL>") {
                if tag != "<CM>" {
                    return;
                }
                t.truncate(t.len() - 4);
            }
            t.push_str(tag);
        };

        for line in split_logical_lines(text) {
            if line.is_empty() {
                continue;
            }
            let (marker, rest) = if let Some(stripped) = line.strip_prefix('\\') {
                let end = stripped.find([' ', '\t']).unwrap_or(stripped.len());
                (
                    stripped[..end].to_lowercase(),
                    stripped[end..].trim().to_string(),
                )
            } else {
                (String::new(), line.clone())
            };
            if in_sidebar {
                if marker == "esbe" {
                    in_sidebar = false;
                }
                continue;
            }
            if in_periph {
                if marker != "id" {
                    continue;
                }
                in_periph = false;
            }
            let is_nt = (40..=66).contains(&cur_book);
            if marker == "id" {
                flush!();
                let code = rest.split([' ', '\t']).next().unwrap_or("");
                cur_book = usfm_book_id(code);
                cur_chap = 0;
                cur_verse = 0;
                pending_heading.clear();
                buf.clear();
                has_text = false;
                pend_active = false;
                carry_pi.clear();
                last_key = None;
                active_para = 0;
                reader.reset();
            } else if marker == "c" {
                flush!();
                if pend_active {
                    append_boundary(&mut out, last_key, cur_book, cur_chap, &pend_bound);
                    carry_pi = pend_pi.clone();
                    pend_active = false;
                }
                reader.clear_styles();
                cur_chap = leading_int(&rest, cur_chap + 1);
                cur_verse = 0;
                pending_heading.clear();
                buf.clear();
                active_para = 0;
            } else if heading_level(&marker) > 0 {
                let level = heading_level(&marker);
                flush!();
                if pend_active {
                    append_boundary(&mut out, last_key, cur_book, cur_chap, &pend_bound);
                    carry_pi = pend_pi.clone();
                    pend_active = false;
                }
                reader.clear_styles();
                cur_verse = 0;
                let h = plain_heading(&reader.convert(&rest, is_nt, cur_book));
                if !h.is_empty() {
                    pending_heading.push_str(&format!("<TS{}>{}<Ts>", level, h));
                }
            } else if marker == "v" {
                flush!();
                if pend_active {
                    append_boundary(&mut out, last_key, cur_book, cur_chap, &pend_bound);
                    carry_pi = pend_pi.clone();
                    pend_active = false;
                }
                if cur_chap <= 0 {
                    cur_chap = 1;
                }
                let end = rest.find([' ', '\t']).unwrap_or(rest.len());
                let label = rest[..end].to_string();
                if is_lettered_label(&label) && src.lettered.len() < 6 {
                    src.lettered.push(format!(
                        "{} {}:{}",
                        crate::tbm::usfm_code(cur_book),
                        cur_chap,
                        label
                    ));
                }
                let mut v = leading_int(&label, cur_verse + 1);
                if let Some(res) = place.resolve_label {
                    if let Some(row) = res(cur_book, cur_chap, &label) {
                        v = row;
                    }
                }
                cur_verse = v.max(1);
                let text_rest = rest[end..].trim().to_string();
                buf = format!("{}{}{}", pending_heading, carry_pi, reader.reopen_tags());
                has_text = false;
                pending_heading.clear();
                carry_pi.clear();
                // AddInlineText
                let t = reader.convert(&text_rest, is_nt, cur_book);
                if !t.is_empty() {
                    if needs_space_between(&buf, &t) {
                        buf.push(' ');
                    }
                    buf.push_str(&t);
                    if !strip_all_tags(&t).trim().is_empty() {
                        has_text = true;
                    }
                }
            } else if marker == "rem" {
                if src.brenton_rem.is_empty() && rest.to_lowercase().contains("brenton") {
                    src.brenton_rem = rest.chars().take(120).collect();
                }
            } else if marker == "esb" {
                in_sidebar = true;
            } else if marker == "periph" {
                in_periph = true;
            } else if let Some((mut bound, mut pi)) = paragraph_tags(&marker) {
                if marker == "m" && cur_verse > 0 && has_text {
                    if active_para == 1 {
                        bound = "<CM>".into();
                        pi = "<PF0>".into();
                    } else if active_para == 2 {
                        bound = "<CM>".into();
                        pi = "<PI0><PF>".into();
                    }
                }
                if cur_verse > 0 && has_text {
                    buf.push_str(&reader.close_tags());
                    reader.clear_styles();
                } else if cur_verse == 0 {
                    reader.clear_styles();
                }
                if cur_verse == 0 || !has_text {
                    append_boundary(&mut out, last_key, cur_book, cur_chap, &bound);
                    if cur_verse == 0 {
                        carry_pi = pi.clone();
                    } else if !pi.is_empty() && !buf.ends_with(&pi) {
                        buf.push_str(&pi);
                    }
                    pend_active = false;
                } else if !bound.is_empty() || !pi.is_empty() {
                    if !(pend_active && pend_bound == "<CM>" && bound == "<CL>") {
                        pend_bound = bound.clone();
                    }
                    pend_pi = pi.clone();
                    pend_active = true;
                }
                if pi.contains("<PI0>") {
                    active_para = 1;
                } else if pi.contains("<PI") {
                    active_para = 2;
                } else if pi.contains("<PF0>") {
                    active_para = 0;
                } else if pi.contains("<PF>") {
                    active_para = 1;
                } else if matches!(marker.as_str(), "m" | "b" | "pc" | "po") {
                    active_para = 0;
                }
                if cur_verse > 0 && !rest.is_empty() {
                    add_inline(
                        &mut reader,
                        &mut buf,
                        &mut has_text,
                        &mut pend_active,
                        &pend_bound,
                        &pend_pi,
                        &rest,
                        is_nt,
                        cur_book,
                    );
                }
            } else if !marker.is_empty() && is_block_marker(&marker) {
                // header, title, introduction and label lines: not verse text
            } else if cur_verse > 0 {
                add_inline(
                    &mut reader,
                    &mut buf,
                    &mut has_text,
                    &mut pend_active,
                    &pend_bound,
                    &pend_pi,
                    &line,
                    is_nt,
                    cur_book,
                );
            }
        }
        flush!();
    }

    if non_empty == 0 {
        return Err("No USFM Scripture verses were found in the file.".to_string());
    }
    let mut seen = HashSet::new();
    for key in order {
        let text = out.get(&key).cloned().unwrap_or_default();
        if key.0 >= FIRST_APOCRYPHA_BOOK && seen.insert(key.0) {
            src.apoc_order.push(key.0);
            src.book_names
                .insert(key.0, crate::tbm::tree_book_name(key.0));
        }
        src.verses.push(ImportVerse {
            book: key.0,
            chapter: key.1,
            verse: key.2,
            text,
        });
    }
    src.verses.sort_by_key(|v| (v.book, v.chapter, v.verse));
    Ok(src)
}

#[allow(clippy::too_many_arguments)]
fn add_inline(
    reader: &mut InlineReader,
    buf: &mut String,
    has_text: &mut bool,
    pend_active: &mut bool,
    pend_bound: &str,
    pend_pi: &str,
    raw: &str,
    is_nt: bool,
    book: i32,
) {
    let t = reader.convert(raw, is_nt, book);
    if t.is_empty() {
        return;
    }
    if *pend_active {
        while buf.ends_with(' ') {
            buf.pop();
        }
        buf.push_str(pend_bound);
        buf.push_str(pend_pi);
        *pend_active = false;
    } else if needs_space_between(buf, &t) {
        buf.push(' ');
    }
    buf.push_str(&t);
    if !strip_all_tags(&t).trim().is_empty() {
        *has_text = true;
    }
}

/// The book code of a USFM file (its \id line).
fn usfm_id(text: &str) -> String {
    for l in text.lines().take(50) {
        let l = l.trim_start();
        if let Some(r) = l.strip_prefix("\\id ") {
            return r.split_whitespace().next().unwrap_or("").to_uppercase();
        }
    }
    String::new()
}

/// Error prefix when a .zip holds the same books in several folders (for
/// example English/ and Greek/); the rest is a JSON list of the folders.
pub const ZIP_FOLDERS: &str = "ZIPFOLDERS:";

/// Reads the chosen files: one theWord module, USFM files, or a .zip of them.
pub fn load_files(
    files: &[(String, Vec<u8>)],
    place: &UsfmPlacement,
) -> Result<ImportSource, String> {
    load_files_in(files, place, None)
}

/// As load_files; `folder` picks one folder of a .zip that has several.
pub fn load_files_in(
    files: &[(String, Vec<u8>)],
    place: &UsfmPlacement,
    folder: Option<&str>,
) -> Result<ImportSource, String> {
    let mut usfm: Vec<(String, String)> = Vec::new();
    let mut modules: Vec<(String, Vec<u8>)> = Vec::new();
    let mut skipped: Vec<String> = Vec::new();
    for (name, bytes) in files {
        if lower_ext(name) == "zip" {
            let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes.as_slice()))
                .map_err(|e| format!("{}: not a readable .zip ({})", name, e))?;
            let mut entries: Vec<(String, String, Vec<u8>)> = Vec::new();
            for i in 0..zip.len() {
                let mut f = zip.by_index(i).map_err(|e| e.to_string())?;
                if f.is_dir() {
                    continue;
                }
                let full = f.name().replace('\\', "/");
                let (dir, n) = match full.rsplit_once('/') {
                    Some((d, n)) => (d.to_string(), n.to_string()),
                    None => (String::new(), full.clone()),
                };
                if dir.split('/').any(|p| p == "__MACOSX") {
                    continue;
                }
                let mut data = Vec::new();
                std::io::Read::read_to_end(&mut f, &mut data).map_err(|e| e.to_string())?;
                entries.push((dir, n, data));
            }
            entries.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
            // The same book in two folders: the user picks the folder.
            let mut seen: std::collections::HashMap<String, String> = std::collections::HashMap::new();
            let mut clash = false;
            let mut dirs: Vec<String> = Vec::new();
            for (dir, n, data) in &entries {
                if !is_usfm_name(n) {
                    continue;
                }
                if !dirs.contains(dir) {
                    dirs.push(dir.clone());
                }
                let id = usfm_id(&decode(data));
                if id.is_empty() {
                    continue;
                }
                match seen.get(&id) {
                    Some(d) if d != dir => clash = true,
                    _ => {
                        seen.insert(id, dir.clone());
                    }
                }
            }
            let pick: Option<String> = match folder {
                Some(f) if dirs.iter().any(|d| d == f) => Some(f.to_string()),
                _ if clash => {
                    return Err(format!(
                        "{}{}",
                        ZIP_FOLDERS,
                        serde_json::to_string(&dirs).unwrap_or_default()
                    ))
                }
                _ => None,
            };
            for (dir, n, data) in entries {
                if let Some(p) = &pick {
                    if &dir != p {
                        continue;
                    }
                }
                if is_usfm_name(&n) {
                    usfm.push((n, decode(&data)));
                } else if is_theword_name(&n) {
                    modules.push((n, data));
                } else if !n.starts_with('.')
                    && !n.to_lowercase().ends_with(".htm")
                    && !n.to_lowercase().ends_with(".html")
                {
                    skipped.push(n);
                }
            }
        } else if is_usfm_name(name) {
            usfm.push((name.clone(), decode(bytes)));
        } else if is_theword_name(name) {
            modules.push((name.clone(), bytes.clone()));
        } else {
            return Err(format!(
                "{}: this file type is not read on the phone yet. Choose a theWord module (.ont, .ot, .nt), USFM files (.usfm, .sfm) or a .zip of them.",
                name
            ));
        }
    }
    if !modules.is_empty() && !usfm.is_empty() {
        return Err("Choose either a theWord module or USFM files, not both at once.".to_string());
    }
    if modules.len() > 1 {
        return Err("Choose one theWord module at a time.".to_string());
    }
    if let Some((n, b)) = modules.into_iter().next() {
        return load_theword(&n, &b);
    }
    if usfm.is_empty() {
        return Err(if skipped.is_empty() {
            "No Bible file was chosen.".to_string()
        } else {
            format!(
                "The .zip has no theWord module or USFM file (it has: {}).",
                skipped.join(", ")
            )
        });
    }
    let mut src = load_usfm(&usfm, place)?;
    if files.len() == 1 {
        src.file_name = files[0].0.clone();
    }
    Ok(src)
}

// ------------------------------------------------------------ word links

fn attr_nums(tag: &str, name: &str) -> Vec<usize> {
    let key = format!("{}=\"", name);
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(p) = tag[from..].find(&key) {
        let at = from + p;
        if at == 0 || tag.as_bytes()[at - 1].is_ascii_whitespace() {
            let rest = &tag[at + key.len()..];
            if let Some(end) = rest.find('"') {
                for part in rest[..end].split(',') {
                    if let Ok(n) = part.trim().parse::<usize>() {
                        out.push(n);
                    }
                }
            }
            break;
        }
        from = at + key.len();
    }
    out
}

pub fn read_pairs(xml: &str) -> Vec<(Vec<usize>, Vec<usize>)> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(pos) = rest.find("<par ") {
        let tail = &rest[pos..];
        let end = tail.find('>').map(|e| e + 1).unwrap_or(tail.len());
        let tag = &tail[..end];
        let a = attr_nums(tag, "a");
        let b = attr_nums(tag, "b");
        if !a.is_empty() && !b.is_empty() {
            out.push((a, b));
        }
        rest = &tail[end..];
    }
    out
}

pub fn write_pairs(pairs: &[(Vec<usize>, Vec<usize>)]) -> String {
    let j = |v: &Vec<usize>| {
        v.iter()
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join(",")
    };
    pairs
        .iter()
        .map(|(a, b)| format!("<par a=\"{}\" b=\"{}\">", j(a), j(b)))
        .collect()
}

fn is_unit(s: &Syn) -> bool {
    matches!(s.kind, Kind::Word | Kind::Punct)
}

/// The words of a verse (desktop TVerseRenderBuffer.VerseWords).
pub fn verse_words(text: &str, version: i32) -> String {
    parse_verse(text, version)
        .into_iter()
        .filter(|s| s.kind == Kind::Word)
        .map(|s| s.text + " ")
        .collect()
}

/// A verse gets a new text and keeps its word links (desktop
/// TVerse.ReplaceTextPreservingAssociations): unchanged words keep their
/// links; a word replaced by one word (or N words by N words) takes over the
/// links; a phrase replaced by a phrase of another length passes the links
/// of the old phrase to the new one; links of deleted words go.
/// `replace_source` says which side of the links gets the new text.
pub fn remap_pairs(
    old_text: &str,
    new_text: &str,
    pairs: &str,
    replace_source: bool,
    version: i32,
) -> String {
    let old = parse_verse(old_text, version);
    let new = parse_verse(new_text, version);
    let ou: Vec<usize> = (0..old.len()).filter(|&i| is_unit(&old[i])).collect();
    let nu: Vec<usize> = (0..new.len()).filter(|&i| is_unit(&new[i])).collect();
    let (n, m) = (ou.len(), nu.len());
    let same = |i: usize, j: usize| {
        old[ou[i]].kind == new[nu[j]].kind && old[ou[i]].text == new[nu[j]].text
    };
    let mut dp = vec![vec![0u32; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i][j] = if same(i, j) {
                dp[i + 1][j + 1] + 1
            } else {
                dp[i + 1][j].max(dp[i][j + 1])
            };
        }
    }
    let mut anchors: Vec<(usize, usize)> = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if same(i, j) && dp[i][j] == dp[i + 1][j + 1] + 1 {
            anchors.push((i, j));
            i += 1;
            j += 1;
        } else if dp[i + 1][j] >= dp[i][j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    // old piece index -> new piece index
    let mut map: HashMap<usize, usize> = HashMap::new();
    for &(a, b) in &anchors {
        map.insert(ou[a], nu[b]);
    }
    // phrase transfers: old words of a hunk -> new words of the hunk
    let mut transfers: Vec<(HashSet<usize>, Vec<usize>)> = Vec::new();
    let mut bounds = anchors.clone();
    bounds.push((n, m));
    let (mut os, mut ns) = (0usize, 0usize);
    for &(oe, ne) in &bounds {
        let ow: Vec<usize> = (os..oe)
            .map(|k| ou[k])
            .filter(|&p| old[p].kind == Kind::Word)
            .collect();
        let nw: Vec<usize> = (ns..ne)
            .map(|k| nu[k])
            .filter(|&p| new[p].kind == Kind::Word)
            .collect();
        if !ow.is_empty() && !nw.is_empty() {
            if ow.len() == nw.len() {
                for (a, b) in ow.iter().zip(nw.iter()) {
                    map.insert(*a, *b);
                }
            } else {
                transfers.push((ow.into_iter().collect(), nw));
            }
        }
        os = oe + 1;
        ns = ne + 1;
    }

    let mut kept: Vec<(Vec<usize>, Vec<usize>)> = Vec::new();
    let mut merged: Vec<Option<(Vec<usize>, Vec<usize>)>> = vec![None; transfers.len()];
    for (a, b) in read_pairs(pairs) {
        let (side, other) = if replace_source { (a, b) } else { (b, a) };
        let mapped: Vec<usize> = side.iter().filter_map(|k| map.get(k).copied()).collect();
        let group = transfers
            .iter()
            .position(|(olds, _)| side.iter().any(|k| olds.contains(k)));
        match group {
            Some(g) => {
                let e = merged[g].get_or_insert_with(|| (Vec::new(), Vec::new()));
                e.0.extend(mapped);
                e.1.extend(other);
            }
            None => {
                if !mapped.is_empty() {
                    kept.push((mapped, other));
                }
            }
        }
    }
    for (g, e) in merged.into_iter().enumerate() {
        if let Some((mut side, other)) = e {
            side.extend(transfers[g].1.iter().copied());
            kept.push((side, other));
        }
    }
    let norm = |mut v: Vec<usize>| {
        v.sort_unstable();
        v.dedup();
        v
    };
    let out: Vec<(Vec<usize>, Vec<usize>)> = kept
        .into_iter()
        .map(|(side, other)| {
            let (side, other) = (norm(side), norm(other));
            if replace_source {
                (side, other)
            } else {
                (other, side)
            }
        })
        .filter(|(a, b)| !a.is_empty() && !b.is_empty())
        .collect();
    write_pairs(&out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn none() -> UsfmPlacement<'static> {
        UsfmPlacement {
            keep_overflow: false,
            resolve_label: None,
        }
    }

    #[test]
    fn usfm_paragraphs_notes_and_words() {
        let f = "\\id GEN\n\\c 1\n\\s1 The Creation\n\\p\n\\v 1 In the \\w beginning|strong=\"H7225\"\\w* God created.\\f + \\fr 1:1 \\ft Or, at first\\f*\n\\v 2 And the earth\n\\q1 was empty.\n\\p\n\\v 3 And God said, \\wj Let there be light\\wj*.\n";
        let s = load_usfm(&[("a.usfm".into(), f.into())], &none()).unwrap();
        let v: Vec<_> = s
            .verses
            .iter()
            .map(|v| (v.chapter, v.verse, v.text.as_str()))
            .collect();
        assert_eq!(v[0], (1, 1, "<TS1>The Creation<Ts><PF>In the beginning<WH7225> God created.<RF>Or, at first<Rf>"));
        assert_eq!(v[1], (1, 2, "And the earth<CL><PI1>was empty.<CM>"));
        assert_eq!(
            v[2],
            (1, 3, "<PF>And God said, <FR>Let there be light<Fr>.")
        );
    }

    #[test]
    fn usfm_overflow_joins_unless_profile() {
        // KJV Genesis 31 has 55 verses
        let f = "\\id GEN\n\\c 31\n\\v 55 a\n\\v 56 b\n";
        let s = load_usfm(&[("a.usfm".into(), f.into())], &none()).unwrap();
        assert_eq!(s.verses.len(), 1);
        assert_eq!(s.verses[0].text, "a b");
        let keep = UsfmPlacement {
            keep_overflow: true,
            resolve_label: None,
        };
        let s = load_usfm(&[("a.usfm".into(), f.into())], &keep).unwrap();
        assert_eq!(s.verses.len(), 2);
        // Brenton labels: 50a is a row of its own
        let res = |b: i32, c: i32, l: &str| {
            if (b, c, l) == (1, 31, "50a") {
                Some(51)
            } else {
                l.parse().ok().map(|n: i32| if n > 50 { n + 1 } else { n })
            }
        };
        let brenton = UsfmPlacement {
            keep_overflow: true,
            resolve_label: Some(&res),
        };
        let f = "\\id GEN\n\\c 31\n\\v 50 x\n\\v 50a y\n\\v 51 z\n";
        let s = load_usfm(&[("a.usfm".into(), f.into())], &brenton).unwrap();
        let v: Vec<_> = s
            .verses
            .iter()
            .map(|v| (v.verse, v.text.as_str()))
            .collect();
        assert_eq!(v, vec![(50, "x"), (51, "y"), (52, "z")]);
        assert_eq!(s.lettered, vec!["GEN 31:50a".to_string()]);
    }

    #[test]
    fn theword_module_and_rules() {
        let slots = kjv_slots("NT").len();
        let mut lines = vec![String::new(); slots];
        lines[0] = "Book of the generation".into();
        let mut text = lines.join("\r\n");
        text.push_str("\r\nverse.rule=\"(Book)\" \"$1!\"\r\nverse.rule=\"x\" \"<font color=red>x</font>\"\r\ndescription=Test NT\r\n");
        let s = load_theword("t.nt", text.as_bytes()).unwrap();
        assert_eq!(s.verses.len(), 1);
        assert_eq!(
            (s.verses[0].book, s.verses[0].chapter, s.verses[0].verse),
            (40, 1, 1)
        );
        assert_eq!(s.rules.len(), 2);
        assert!(s.rules[0].on && !s.rules[1].on);
        assert_eq!(s.description, "Test NT");
        let r = compile_rules(&s.rules, &[]).unwrap();
        assert_eq!(apply_rules("Book of", &r), "Book! of");
        assert!(load_theword("t.nt", b"short\n").is_err());
    }

    #[test]
    fn keeps_links_through_new_text() {
        // source: "In the beginning God" ; dest pieces: Sa(0) _(1) pasimula(2) _(3) ang(4) _(5) Diyos(6)
        let pairs = "<par a=\"0\" b=\"0\"><par a=\"4\" b=\"2\"><par a=\"6\" b=\"6\">";
        // one word replaced by one word: link moves to it
        let out = remap_pairs(
            "Sa pasimula ang Diyos",
            "Sa simula ang Diyos",
            pairs,
            false,
            1,
        );
        assert_eq!(
            out,
            "<par a=\"0\" b=\"0\"><par a=\"4\" b=\"2\"><par a=\"6\" b=\"6\">"
        );
        // a word inserted before: links move with their words
        let out = remap_pairs(
            "Sa pasimula ang Diyos",
            "Noon Sa pasimula ang Diyos",
            pairs,
            false,
            1,
        );
        assert_eq!(
            out,
            "<par a=\"0\" b=\"2\"><par a=\"4\" b=\"4\"><par a=\"6\" b=\"8\">"
        );
        // one word replaced by two: the link goes to both
        let out = remap_pairs(
            "Sa pasimula ang Diyos",
            "Sa unang panahon ang Diyos",
            pairs,
            false,
            1,
        );
        assert_eq!(
            out,
            "<par a=\"0\" b=\"0\"><par a=\"6\" b=\"8\"><par a=\"4\" b=\"2,4\">"
        );
        // a deleted word loses its link
        let out = remap_pairs("Sa pasimula ang Diyos", "Sa pasimula ang", pairs, false, 1);
        assert_eq!(out, "<par a=\"0\" b=\"0\"><par a=\"4\" b=\"2\">");
        // the source side
        let out = remap_pairs(
            "In the beginning God",
            "In the beginning, God",
            "<par a=\"6\" b=\"6\">",
            true,
            1,
        );
        assert_eq!(out, "<par a=\"7\" b=\"6\">");
    }

    #[test]
    fn zip_of_usfm_files() {
        use std::io::Write;
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut z = zip::ZipWriter::new(&mut buf);
            let o = zip::write::SimpleFileOptions::default();
            z.start_file("41-MAT.usfm", o).unwrap();
            z.write_all(b"\\id MAT\n\\c 1\n\\v 1 The book.\n").unwrap();
            z.start_file("42-MRK.usfm", o).unwrap();
            z.write_all(b"\\id MRK\n\\c 1\n\\v 1 The beginning.\n")
                .unwrap();
            z.start_file("copr.htm", o).unwrap();
            z.write_all(b"<p>x</p>").unwrap();
            z.finish().unwrap();
        }
        let s = load_files(&[("nt.usfm.zip".into(), buf.into_inner())], &none()).unwrap();
        assert_eq!(s.verses.len(), 2);
        assert_eq!(s.verses[1].book, 41);
        assert!(load_files(&[("a.docx".into(), vec![1])], &none()).is_err());
    }
}
