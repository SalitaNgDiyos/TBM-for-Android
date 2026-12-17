// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//! Publish to GitHub, ported from The Bible Maker desktop app (the tagged
//! destination text of project_exporter.pas / Verse.pas GetONTLine, the theWord
//! file writer, the USFM 3.0 zip writer of esword_usfm.pas, and the release
//! upload of github_publisher.pas). It builds the same files the PC builds.
//! Nothing here depends on Tauri, so `cargo test` covers it.
use crate::tbm::*;
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::Path;
use std::sync::OnceLock;

// ---------------------------------------------------------------- tokenizer

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Word,
    Punct,
    Space,
    Tag,
    Meta,
}

#[derive(Clone, Debug)]
pub struct Syn {
    pub kind: Kind,
    pub text: String,
    pub strong: Vec<String>,
    pub morph: Vec<String>,
}

const BASE_PUNCT: [u32; 13] = [0x22, 0x2e, 0x2c, 0x3b, 0x3a, 0x21, 0x3f, 0x28, 0x29, 183, 903, 8220, 8221];

fn is_punct(cp: u32, version: i32) -> bool {
    if BASE_PUNCT.contains(&cp) {
        return true;
    }
    if version >= 2 && [0x5b, 0x5d, 1470, 1472, 1475].contains(&cp) {
        return true;
    }
    version >= 3 && (cp == 8216 || cp == 8217)
}

fn is_space(c: char) -> bool {
    c == ' ' || c == '\t' || c == '|'
}

/// The tokenizer of the desktop (TONTTokenizerV1..V3.ReadSyntagm).
fn raw_tokens(text: &str, version: i32) -> Vec<(Kind, String)> {
    let s: Vec<char> = text.strip_prefix('\u{feff}').unwrap_or(text).chars().collect();
    let n = s.len();
    let single = version >= 2;
    let mut out = Vec::new();
    let mut i = 0;
    while i < n {
        let c = s[i];
        let start = i;
        if c == '<' {
            while i < n && s[i] != '>' {
                i += 1;
            }
            if i < n {
                i += 1;
            }
            out.push((Kind::Tag, s[start..i].iter().collect()));
        } else if is_space(c) {
            while i < n && is_space(s[i]) {
                i += 1;
            }
            out.push((Kind::Space, s[start..i].iter().collect()));
        } else if is_punct(c as u32, version) {
            if single {
                i += 1;
            } else {
                while i < n && is_punct(s[i] as u32, version) {
                    i += 1;
                }
            }
            out.push((Kind::Punct, s[start..i].iter().collect()));
        } else {
            if c == '-' {
                i += 1;
            }
            while i < n {
                let d = s[i];
                if is_space(d) || d == '<' || d == '-' || is_punct(d as u32, version) {
                    break;
                }
                i += 1;
            }
            out.push((Kind::Word, s[start..i].iter().collect()));
        }
    }
    out
}

fn is_rf_open(t: &str) -> bool {
    let inner = match t.strip_prefix('<').and_then(|x| x.strip_suffix('>')) {
        Some(x) => x.trim_start(),
        None => return false,
    };
    inner == "RF" || (inner.starts_with("RF") && inner[2..].starts_with(char::is_whitespace))
}

fn is_rf_close(t: &str) -> bool {
    t.strip_prefix('<').and_then(|x| x.strip_suffix('>')).map(|x| x.trim() == "Rf").unwrap_or(false)
}

/// TONTParser.ParseLine: pieces of a verse. Strong's tags and morphology tags
/// belong to the piece before them.
pub fn parse_verse(text: &str, version: i32) -> Vec<Syn> {
    let toks = raw_tokens(text, version);
    let mut out: Vec<Syn> = Vec::new();
    let mut p = 0;
    while p < toks.len() {
        let (mut kind, mut value) = toks[p].clone();
        p += 1;
        if kind == Kind::Tag {
            let read_to = |p: &mut usize, value: &mut String, end: &dyn Fn(&str) -> bool| {
                while *p < toks.len() {
                    let (k, v) = &toks[*p];
                    *p += 1;
                    value.push_str(v);
                    if *k == Kind::Tag && end(v) {
                        break;
                    }
                }
            };
            if is_rf_open(&value) {
                read_to(&mut p, &mut value, &|v| is_rf_close(v));
                kind = Kind::Meta;
            } else if value.starts_with("<TS") {
                read_to(&mut p, &mut value, &|v| v == "<Ts>");
                kind = Kind::Meta;
            } else if value.starts_with("<NB") {
                read_to(&mut p, &mut value, &|v| v == "<Nb>");
                kind = Kind::Meta;
            } else if value.starts_with("<ST") {
                read_to(&mut p, &mut value, &|v| v == "<St>");
                kind = Kind::Meta;
            } else if value.get(..3).map(|h| h.eq_ignore_ascii_case("<WG") || h.eq_ignore_ascii_case("<WH")).unwrap_or(false)
                && out.last().map(|s| s.kind == Kind::Word).unwrap_or(false)
            {
                let inner = value[2..value.len().saturating_sub(1).max(2)].to_string();
                out.last_mut().unwrap().strong.push(inner);
                continue;
            } else if value.starts_with("<WT") && !out.is_empty() {
                let inner = value[3..value.len().saturating_sub(1).max(3)].to_string();
                out.last_mut().unwrap().morph.push(inner);
                continue;
            } else if value.starts_with("<font color")
                || value == "</font>"
                || value == "<sup>"
                || value == "</sup>"
                || value == "<FI>"
                || value == "<Fi>"
            {
                // stays a tag piece
            } else {
                kind = Kind::Meta;
            }
        } else if kind == Kind::Space && value == "|" {
            continue;
        }
        out.push(Syn { kind, text: value, strong: Vec::new(), morph: Vec::new() });
    }
    out
}

// -------------------------------------------------------------- word links

fn attr_list(tag: &str, name: &str) -> Vec<usize> {
    let key = format!(" {}=\"", name);
    let mut out = Vec::new();
    if let Some(pos) = tag.find(&key) {
        let rest = &tag[pos + key.len()..];
        if let Some(end) = rest.find('"') {
            for part in rest[..end].split(',') {
                if let Ok(n) = part.trim().parse::<usize>() {
                    out.push(n);
                }
            }
        }
    }
    out
}

fn selectable(syns: &[Syn], idx: &[usize]) -> Vec<usize> {
    let mut v: Vec<usize> = idx
        .iter()
        .copied()
        .filter(|&i| i < syns.len() && matches!(syns[i].kind, Kind::Word | Kind::Punct))
        .collect();
    v.sort_unstable();
    v.dedup();
    v
}

/// For each destination piece, the source pieces it is linked to (in verse order).
pub fn apply_pairs(xml: &str, src: &[Syn], dst: &[Syn]) -> Vec<Vec<usize>> {
    let mut dst_pairs: Vec<Vec<usize>> = vec![Vec::new(); dst.len()];
    let mut rest = xml;
    while let Some(pos) = rest.find("<par ") {
        let tail = &rest[pos..];
        let end = tail.find('>').map(|e| e + 1).unwrap_or(tail.len());
        let tag = &tail[..end];
        let a = selectable(src, &attr_list(tag, "a"));
        let b = selectable(dst, &attr_list(tag, "b"));
        for &t in &b {
            dst_pairs[t] = a.clone();
        }
        rest = &tail[end..];
    }
    dst_pairs
}

#[derive(Clone, Copy, Default)]
pub struct ExportOpts {
    pub morph: bool,
    pub na_italics: bool,
    pub reused: bool,
    pub untranslated: bool,
    pub comments: bool,
}

fn swap_fi_after_tags(s: &str) -> String {
    // ((?:<W[THG][^>]+>)+)(<Fi>)  ->  <Fi> then the tags
    let b = s.as_bytes();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        if b[i] == b'<' && i + 3 < s.len() && b[i + 1] == b'W' && matches!(b[i + 2], b'T' | b'H' | b'G') {
            let mut j = i;
            loop {
                if j + 3 < s.len() && b[j] == b'<' && b[j + 1] == b'W' && matches!(b[j + 2], b'T' | b'H' | b'G') {
                    match s[j..].find('>') {
                        Some(e) if e > 3 => j += e + 1,
                        _ => break,
                    }
                } else {
                    break;
                }
            }
            if j > i {
                if s[j..].starts_with("<Fi>") {
                    out.push_str("<Fi>");
                    out.push_str(&s[i..j]);
                    i = j + 4;
                } else {
                    out.push_str(&s[i..j]);
                    i = j;
                }
                continue;
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// TVerse.GetONTLine: the destination verse with the Strong's and morphology
/// of the linked source words after each destination word or phrase.
pub fn ont_line(src: &[Syn], dst: &[Syn], dst_pairs: &[Vec<usize>], o: &ExportOpts) -> String {
    let mut line = String::new();
    let mut used: Vec<usize> = Vec::new();
    for (k, stg) in dst.iter().enumerate() {
        let pairs = &dst_pairs[k];
        let mut temp = String::new();
        let skip_fi = o.na_italics && stg.kind == Kind::Tag && (stg.text == "<FI>" || stg.text == "<Fi>");
        if !skip_fi {
            if o.na_italics && pairs.is_empty() && stg.kind == Kind::Word {
                temp.push_str("<FI>");
            }
            temp.push_str(&stg.text);
            if o.na_italics && pairs.is_empty() && stg.kind == Kind::Word {
                temp.push_str("<Fi>");
            }
            if !pairs.is_empty() && stg.kind == Kind::Word {
                for &p in pairs {
                    let already = o.reused && used.contains(&p);
                    for m in &src[p].strong {
                        temp.push_str(&format!("<W{}{}>", m, if already { "s" } else { "" }));
                    }
                    if !used.contains(&p) {
                        used.push(p);
                    }
                }
                if o.morph {
                    for &p in pairs {
                        for m in &src[p].morph {
                            temp.push_str(&format!("<WT{}>", m));
                        }
                    }
                }
            }
        }
        if temp.contains("<W") {
            line.push_str("<wt>");
        }
        line.push_str(&temp);
    }
    if o.untranslated {
        for (k, s) in src.iter().enumerate() {
            if !used.contains(&k) {
                for m in &s.strong {
                    line.push_str(&format!("<W{}x>", m));
                }
            }
        }
    }
    swap_fi_after_tags(&line).replace("<FI><wt>", "<wt><FI>")
}

fn normalize_comment(c: &str) -> String {
    let mut out = String::new();
    let mut i = 0;
    let b = c.as_bytes();
    while i < c.len() {
        if b[i] == b'\r' {
            out.push_str("<p>");
            i += 1;
            if i < c.len() && b[i] == b'\n' {
                i += 1;
            }
            continue;
        }
        if b[i] == b'\n' {
            out.push_str("<p>");
            i += 1;
            continue;
        }
        let r = &c[i..];
        if r.starts_with("<crlf/>") {
            out.push_str("<p>");
            i += 7;
            continue;
        }
        if r.starts_with("<lf/>") {
            out.push_str("<p>");
            i += 5;
            continue;
        }
        if r.starts_with("<br/>") {
            out.push_str("<CL>");
            i += 5;
            continue;
        }
        if r.starts_with("<br>") {
            out.push_str("<CL>");
            i += 4;
            continue;
        }
        let ch = r.chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// One verse as it goes into the module: tagged when it has word links, plain
/// when it has none, then the editorial comment as a translator note.
pub fn render_line(source: &str, dest: &str, pairs: &str, comments: &str, version: i32, o: &ExportOpts) -> Result<String, String> {
    let mut line = dest.to_string();
    if !pairs.is_empty() {
        let src = parse_verse(source, version);
        let dst = parse_verse(dest, version);
        let dp = apply_pairs(pairs, &src, &dst);
        line = ont_line(&src, &dst, &dp, o);
    }
    if o.comments && !comments.is_empty() {
        if parse_verse(comments, version).iter().any(|s| s.kind == Kind::Meta && (is_rf_open(&s.text) || s.text.starts_with("<RF"))) {
            return Err("Editorial comment contains a structural RF tag.".to_string());
        }
        line.push_str("<RF>");
        line.push_str(&normalize_comment(comments));
        line.push_str("<Rf>");
    }
    Ok(line)
}

// ------------------------------------------------------------ KJV line slots

fn kjv_counts() -> &'static Vec<Vec<u32>> {
    static T: OnceLock<Vec<Vec<u32>>> = OnceLock::new();
    T.get_or_init(|| serde_json::from_str(include_str!("kjv_versification.json")).expect("kjv table"))
}

/// Verses per chapter of a KJV book (1-66).
pub fn kjv_chapter_lengths(book: i32) -> Option<Vec<i32>> {
    if !(1..=66).contains(&book) {
        return None;
    }
    Some(kjv_counts()[(book - 1) as usize].iter().map(|&n| n as i32).collect())
}

pub fn scope_books(scope: &str) -> std::ops::RangeInclusive<i32> {
    match scope {
        "OT" => 1..=39,
        "NT" => 40..=66,
        _ => 1..=66,
    }
}

pub fn scope_extension(scope: &str) -> &'static str {
    match scope {
        "OT" => ".ot",
        "NT" => ".nt",
        _ => ".ont",
    }
}

/// OT, NT or ONT (desktop IdentificarEscopo).
pub fn detect_scope(conn: &Connection) -> String {
    let stored = read_info(conn, "project.scope").trim().to_uppercase();
    if stored == "NT" || stored == "OT" || stored == "ONT" {
        return stored;
    }
    let first: Option<String> = conn
        .query_row("SELECT pare_id FROM pares ORDER BY rowid LIMIT 1", [], |r| r.get(0))
        .ok();
    if first.as_deref() == Some("40,1,1") {
        return "NT".to_string();
    }
    let has_end: bool = conn
        .query_row("SELECT 1 FROM pares WHERE pare_id = '66,22,21'", [], |_| Ok(()))
        .is_ok();
    if has_end { "ONT" } else { "OT" }.to_string()
}

pub fn kjv_slots(scope: &str) -> Vec<(i32, i32, i32)> {
    let mut out = Vec::new();
    for b in scope_books(scope) {
        for (ci, &n) in kjv_counts()[(b - 1) as usize].iter().enumerate() {
            for v in 1..=n as i32 {
                out.push((b, ci as i32 + 1, v));
            }
        }
    }
    out
}

pub struct Assembler {
    profile: bool,
    pub lines: Vec<String>,
    map: HashMap<String, usize>,
    pub apoc_lines: Vec<String>,
    pub apoc_refs: Vec<String>,
    last_line: Option<usize>,
    last_book: i32,
    pending: String,
    pending_book: i32,
}

impl Assembler {
    pub fn new(profile: bool, slots: &[(i32, i32, i32)]) -> Self {
        let mut map = HashMap::new();
        for (i, (b, c, v)) in slots.iter().enumerate() {
            map.insert(format!("{},{},{}", b, c, v), i);
        }
        Assembler {
            profile,
            lines: vec![String::new(); slots.len()],
            map,
            apoc_lines: Vec::new(),
            apoc_refs: Vec::new(),
            last_line: None,
            last_book: 0,
            pending: String::new(),
            pending_book: 0,
        }
    }

    fn flush_pending(&mut self) {
        if !self.pending.is_empty() {
            if let Some(ll) = self.last_line {
                if ll < self.lines.len() {
                    let t = self.lines[ll].trim_end().to_string();
                    self.lines[ll] = format!("{} {}", t, self.pending);
                }
            }
        }
        self.pending.clear();
    }

    fn push_apoc(&mut self, rendered: &str, apoc_ref: String) {
        if self.apoc_refs.last() == Some(&apoc_ref) {
            let l = self.apoc_lines.last_mut().unwrap();
            l.push(' ');
            l.push_str(rendered);
        } else {
            self.apoc_lines.push(rendered.to_string());
            self.apoc_refs.push(apoc_ref);
        }
    }

    /// TProjectExporter.AppendLineForExport.
    pub fn append(&mut self, ref_id: &str, kjv_ref: &str, rendered: &str) {
        let book = parse_ref(ref_id).map(|r| r.0).unwrap_or(0);
        if !self.profile {
            if book >= 67 {
                if !rendered.trim().is_empty() {
                    self.apoc_lines.push(rendered.to_string());
                    self.apoc_refs.push(ref_id.to_string());
                }
            } else if let Some(&idx) = self.map.get(ref_id.trim()) {
                self.lines[idx] = rendered.to_string();
            }
            return;
        }
        let kjv = kjv_ref.trim();
        if !kjv.is_empty() {
            if let Some(&idx) = self.map.get(kjv) {
                let mut text = rendered.to_string();
                if !self.pending.is_empty() {
                    if self.pending_book == book {
                        text = if text.trim().is_empty() {
                            self.pending.clone()
                        } else {
                            format!("{} {}", self.pending, text)
                        };
                        self.pending.clear();
                    } else {
                        self.flush_pending();
                    }
                }
                if self.lines[idx].is_empty() {
                    self.lines[idx] = text;
                } else if !text.trim().is_empty() {
                    self.lines[idx].push(' ');
                    self.lines[idx].push_str(&text);
                }
                self.last_line = Some(idx);
                self.last_book = book;
                return;
            }
        }
        if (1..=39).contains(&book) {
            if rendered.trim().is_empty() {
                return;
            }
            match self.last_line {
                Some(ll) if self.last_book == book => {
                    let t = self.lines[ll].trim_end().to_string();
                    self.lines[ll] = format!("{} {}", t, rendered);
                }
                _ => {
                    if !self.pending.is_empty() && self.pending_book != book {
                        self.flush_pending();
                    }
                    if self.pending.is_empty() {
                        self.pending = rendered.to_string();
                    } else {
                        self.pending.push(' ');
                        self.pending.push_str(rendered);
                    }
                    self.pending_book = book;
                }
            }
            return;
        }
        if !rendered.trim().is_empty() {
            let r = if kjv.is_empty() { ref_id.to_string() } else { kjv.to_string() };
            self.push_apoc(rendered, r);
        }
    }

    pub fn finish(&mut self) {
        if self.profile {
            self.flush_pending();
        }
    }
}

// ---------------------------------------------------------- theWord module

fn prune_empty_pairs(line: &str) -> String {
    const PAIRS: [&str; 12] = [
        "<FI><Fi>", "<FR><Fr>", "<FO><Fo>", "<FU><Fu>", "<TS><Ts>", "<RF><Rf>", "<b></b>", "<i></i>",
        "<u></u>", "<s></s>", "<sup></sup>", "<sub></sub>",
    ];
    let mut s = line.to_string();
    if !s.contains("><") {
        return s;
    }
    loop {
        let mut changed = false;
        for p in PAIRS {
            if s.contains(p) {
                s = s.replace(p, "");
                changed = true;
            }
        }
        if !changed {
            return s;
        }
    }
}

pub fn normalize_r2l(props: &str, rtl: bool) -> String {
    let mut kept: Vec<&str> = props
        .split('\n')
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| l.split('=').next().map(|k| k.trim().eq_ignore_ascii_case("r2l")).unwrap_or(false) == false || !l.contains('='))
        .collect();
    while kept.last() == Some(&"") {
        kept.pop();
    }
    let mut out = kept.join("\r\n");
    if rtl {
        if !out.is_empty() {
            out.push_str("\r\n");
        }
        out.push_str("r2l=1");
    }
    out
}

/// WriteTheWordBible: one verse per line, CRLF, a BOM, then the properties.
pub fn the_word_file(lines: &[String], props: &str, rtl: bool) -> Vec<u8> {
    let mut v: Vec<String> = lines.to_vec();
    let first = v.iter().position(|l| !l.trim().is_empty()).unwrap_or(0);
    if !v.is_empty() && !(v[first].contains("<WG") || v[first].contains("<WH")) {
        v[first].push_str("<_MORPH_>");
    }
    let mut text = String::new();
    for l in &v {
        let one = l.replace("\r\n", " ").replace('\n', " ").replace('\r', " ");
        text.push_str(&prune_empty_pairs(&one));
        text.push_str("\r\n");
    }
    text.push_str("\r\n");
    let props_rtf = normalize_theword_about_to_rtf(props);
    text.push_str(&normalize_r2l(&props_rtf, rtl));
    text.push_str("\r\n");
    let mut out = vec![0xEF, 0xBB, 0xBF];
    out.extend_from_slice(text.as_bytes());
    out
}

// ------------------------------------------------------------- USFM writer

struct Usfm {
    out: Vec<String>,
    line: String,
    stack: Vec<String>,
    wt_start: Option<usize>,
}

fn usfm_para_marker(bound: &str, indent: i32, has_first: bool, reset: bool) -> String {
    if bound == "<CL>" || bound == "<CI>" {
        let i = indent.min(4);
        if i > 0 { format!("\\q{}", i) } else { "\\m".to_string() }
    } else {
        let i = indent.min(3);
        if i > 0 {
            if has_first || i > 1 { format!("\\pi{}", i) } else { "\\mi".to_string() }
        } else if reset && bound == "<CM>" {
            "\\m".to_string()
        } else {
            "\\p".to_string()
        }
    }
}

fn usfm_safe(s: &str) -> String {
    let t: String = s
        .chars()
        .map(|c| match c {
            '\\' => '/',
            '\t' | '\n' | '\r' => ' ',
            c => c,
        })
        .collect();
    t.replace("//", "/ /")
}

fn strip_xml(s: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for c in s.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.replace(['\r', '\n'], " ").trim().to_string()
}

fn clean_morph(raw: &str) -> String {
    let mut r = raw.trim().to_string();
    if let Some(p) = r.find(" l=\"") {
        match r[p + 4..].find('"') {
            Some(q) => {
                r.replace_range(p..p + 4 + q + 1, "");
            }
            None => r.truncate(p),
        }
        r = r.trim().to_string();
    }
    r
}

fn lemma_of(raw: &str) -> String {
    if let Some(p) = raw.find(" l=\"") {
        if let Some(q) = raw[p + 4..].find('"') {
            return raw[p + 4..p + 4 + q].to_string();
        }
    }
    String::new()
}

fn is_strong_tag(r: &str) -> bool {
    let b = r.as_bytes();
    b.len() >= 3 && b[0] == b'W' && (b[1] == b'G' || b[1] == b'H') && b[2].is_ascii_digit()
}

fn strong_of(r: &str) -> String {
    let b = r.as_bytes();
    let mut n = 2;
    while n < b.len() && b[n].is_ascii_digit() {
        n += 1;
    }
    format!("{}{}", &r[1..2], &r[2..n])
}

fn is_para_tag(r: &str) -> bool {
    r == "CM" || r == "CI" || r == "CL"
}
fn is_indent_tag(r: &str) -> bool {
    r == "PI" || r == "Pi" || (r.len() == 3 && r.starts_with("PI") && r.as_bytes()[2].is_ascii_digit())
}
fn is_first_tag(r: &str) -> bool {
    r == "PF" || (r.len() == 3 && r.starts_with("PF") && r.as_bytes()[2].is_ascii_digit())
}
fn indent_of(r: &str) -> i32 {
    if r == "PI" { 1 } else if r == "Pi" { 0 } else { (r.as_bytes()[2] - b'0') as i32 }
}
fn first_indent_of(r: &str) -> i32 {
    if r == "PF" { 1 } else if r.len() == 3 && r.as_bytes()[2].is_ascii_digit() { (r.as_bytes()[2] - b'0') as i32 } else { 0 }
}
fn heading_level(r: &str) -> i32 {
    if r == "TS" {
        1
    } else if r.len() == 3 && r.starts_with("TS") && matches!(r.as_bytes()[2], b'1'..=b'3') {
        (r.as_bytes()[2] - b'0') as i32
    } else {
        0
    }
}

fn cross_ref(items: &str) -> String {
    let lead = |s: &str| -> i32 {
        let d: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
        d.parse().unwrap_or(0)
    };
    let mut out = String::new();
    for item in items.split(';') {
        let item = item.trim();
        let Some(d1) = item.find('.') else { continue };
        let b: i32 = item[..d1].parse().unwrap_or(0);
        let rest = &item[d1 + 1..];
        let Some(d2) = rest.find('.') else { continue };
        if b < 1 {
            continue;
        }
        let c: i32 = rest[..d2].parse().unwrap_or(0);
        let rest = &rest[d2 + 1..];
        let (v, v2);
        if let Some(s) = rest.find('-') {
            v = lead(&rest[..s]);
            v2 = lead(&rest[s + 1..]);
        } else if let Some(s) = rest.find('+') {
            v = lead(&rest[..s]);
            v2 = v + lead(&rest[s + 1..]);
        } else {
            v = lead(rest);
            v2 = 0;
        }
        if c < 1 || v < 1 {
            continue;
        }
        if !out.is_empty() {
            out.push_str("; ");
        }
        out.push_str(&format!("{} {}:{}", usfm_code(b), c, v));
        if v2 > v {
            out.push_str(&format!("-{}", v2));
        }
    }
    out
}

impl Usfm {
    fn new() -> Self {
        Usfm { out: Vec::new(), line: String::new(), stack: Vec::new(), wt_start: None }
    }
    fn open_style(&mut self, name: &str) {
        if self.stack.is_empty() {
            self.line.push_str(&format!("\\{} ", name));
        } else {
            self.line.push_str(&format!("\\+{} ", name));
        }
        self.stack.push(name.to_string());
    }
    fn close_marker(&mut self, j: usize) {
        let mk = if j > 0 { format!("\\+{}", self.stack[j]) } else { format!("\\{}", self.stack[j]) };
        let open = format!("{} ", mk);
        if self.line.ends_with(&open) {
            let n = self.line.len() - open.len();
            self.line.truncate(n);
        } else {
            self.line.push_str(&mk);
            self.line.push('*');
        }
    }
    fn close_style(&mut self, name: &str) {
        let Some(idx) = self.stack.iter().rposition(|s| s == name) else { return };
        let saved: Vec<String> = self.stack[idx + 1..].to_vec();
        for j in (idx..self.stack.len()).rev() {
            self.close_marker(j);
        }
        self.stack.truncate(idx);
        for s in saved {
            self.open_style(&s);
        }
    }
    fn close_all(&mut self) {
        for j in (0..self.stack.len()).rev() {
            self.close_marker(j);
        }
        self.stack.clear();
    }
    fn reopen(&mut self, saved: &[String]) {
        for s in saved {
            self.open_style(s);
        }
    }
    fn end_line(&mut self) {
        let t = self.line.trim_end().to_string();
        if !t.is_empty() {
            self.out.push(t);
        }
        self.line.clear();
        self.wt_start = None;
    }
    fn bare_marker(&self) -> bool {
        let t = self.line.trim();
        t.len() >= 2 && t.starts_with('\\') && t[1..].bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
    }
    fn break_with(&mut self, marker: &str) {
        let saved = self.stack.clone();
        self.close_all();
        if !self.bare_marker() {
            self.end_line();
        }
        self.line = format!("{} ", marker);
        self.wt_start = None;
        self.reopen(&saved);
    }
    fn wrap_word(&mut self, strongs: &str, morphs: &str, lemmas: &str) {
        if strongs.is_empty() {
            return;
        }
        let start = match self.wt_start {
            Some(w) if w <= self.line.len() => w,
            _ => self.line.rfind(' ').map(|p| p + 1).unwrap_or(0),
        };
        self.wt_start = None;
        let mut phrase = self.line[start..].to_string();
        let mut lead = String::new();
        while let Some(c) = phrase.chars().next() {
            if "([\"' ".contains(c) {
                lead.push(c);
                phrase.remove(0);
            } else {
                break;
            }
        }
        if phrase.is_empty() || phrase.contains('\\') || phrase.ends_with(' ') {
            return;
        }
        let phrase = phrase.replace('|', " ");
        let mut attrs = String::new();
        if !lemmas.is_empty() {
            attrs.push_str(&format!("lemma=\"{}\" ", lemmas.replace('"', "")));
        }
        attrs.push_str(&format!("strong=\"{}\"", strongs));
        if !morphs.is_empty() {
            attrs.push_str(&format!(" x-morph=\"{}\"", morphs.replace('"', "")));
        }
        let pre = if self.stack.is_empty() { "\\w " } else { "\\+w " };
        self.line = format!("{}{}{}{}|{}{}*", &self.line[..start], lead, pre, phrase, attrs, &pre[..pre.len() - 1]);
    }
}

struct Trail {
    bound: String,
    indent: i32,
    first: bool,
}

fn tag_at(s: &str, pos: usize) -> Option<(String, usize)> {
    let e = s[pos..].find('>')? + pos;
    Some((s[pos + 1..e].to_string(), e))
}

/// TUSFMVerseWriter.Convert: one tagged verse as USFM lines.
fn usfm_verse(
    w: &mut Usfm,
    ont: &str,
    chap: &str,
    verse: &str,
    prev: &Trail,
    active_indent: &mut i32,
) -> (String, Trail) {
    w.out.clear();
    w.stack.clear();
    w.line.clear();
    w.wt_start = None;
    let mut trail = Trail { bound: String::new(), indent: 0, first: false };
    let s = ont.strip_prefix('\u{feff}').unwrap_or(ont).trim().to_string();
    let len = s.len();
    let mut i = 0usize;
    let mut heads: Vec<String> = Vec::new();
    let mut bound = String::new();
    let mut indent = 0;
    let mut explicit_indent = false;
    let mut has_first = false;
    let mut explicit_reset = false;
    while i < len {
        if s.as_bytes()[i] == b' ' {
            i += 1;
            continue;
        }
        if s.as_bytes()[i] != b'<' {
            break;
        }
        let Some((raw, e)) = tag_at(&s, i) else { break };
        let level = heading_level(&raw);
        if level > 0 {
            let Some(k) = s[e + 1..].find("<Ts>").map(|k| k + e + 1) else { break };
            let t = strip_xml(&s[e + 1..k]);
            if !t.is_empty() {
                heads.push(format!("\\s{} {}", level, usfm_safe(&t)));
            }
            i = k + 4;
        } else if is_para_tag(&raw) {
            bound = format!("<{}>", raw);
            i = e + 1;
        } else if is_indent_tag(&raw) {
            indent = indent_of(&raw);
            explicit_indent = true;
            if indent == 0 {
                explicit_reset = true;
            }
            i = e + 1;
        } else if is_first_tag(&raw) {
            has_first = first_indent_of(&raw) > 0;
            if first_indent_of(&raw) == 0 {
                explicit_reset = true;
            }
            i = e + 1;
        } else {
            break;
        }
    }
    if bound.is_empty() {
        bound = prev.bound.clone();
    }
    if !explicit_indent && prev.indent > 0 {
        indent = prev.indent;
        explicit_indent = true;
    }
    if !has_first && prev.first {
        has_first = true;
    }
    for h in &heads {
        w.out.push(h.clone());
    }
    if !heads.is_empty() || !bound.is_empty() || (explicit_indent && indent != *active_indent) {
        w.out.push(usfm_para_marker(&bound, indent, has_first, explicit_reset));
        *active_indent = indent;
    }
    w.line = format!("\\v {} ", verse);

    while i < len {
        let ch = s[i..].chars().next().unwrap();
        if ch != '<' {
            let c = match ch {
                '\\' => '/',
                '\t' | '\n' | '\r' => ' ',
                c => c,
            };
            w.line.push(c);
            i += ch.len_utf8();
            continue;
        }
        let Some((raw, e)) = tag_at(&s, i) else {
            w.line.push('<');
            i += 1;
            continue;
        };
        let up = raw.to_uppercase();
        if is_strong_tag(&raw) {
            let (mut strongs, mut morphs, mut lemmas) = (String::new(), String::new(), String::new());
            let mut raw = raw;
            let mut e = e;
            loop {
                if is_strong_tag(&raw) {
                    if !strongs.is_empty() {
                        strongs.push(',');
                    }
                    strongs.push_str(&strong_of(&raw));
                } else if raw.len() > 2 && raw.starts_with("WT") {
                    let t = clean_morph(&raw[2..]);
                    if !t.is_empty() {
                        if !morphs.is_empty() {
                            morphs.push(' ');
                        }
                        morphs.push_str(&t);
                    }
                    let l = lemma_of(&raw);
                    if !l.is_empty() {
                        if !lemmas.is_empty() {
                            lemmas.push(' ');
                        }
                        lemmas.push_str(&l);
                    }
                } else if raw != "wt" {
                    break;
                }
                i = e + 1;
                if i >= len || s.as_bytes()[i] != b'<' {
                    break;
                }
                match tag_at(&s, i) {
                    Some((r, ee)) => {
                        raw = r;
                        e = ee;
                    }
                    None => break,
                }
            }
            w.wrap_word(&strongs, &morphs, &lemmas);
            continue;
        }
        if raw == "wt" {
            w.wt_start = Some(w.line.len());
        } else if heading_level(&raw) > 0 {
            if let Some(k) = s[e + 1..].find("<Ts>").map(|k| k + e + 1) {
                let t = strip_xml(&s[e + 1..k]);
                let saved = w.stack.clone();
                w.close_all();
                w.end_line();
                if !t.is_empty() {
                    w.out.push(format!("\\s{} {}", heading_level(&raw), usfm_safe(&t)));
                    w.out.push("\\p".to_string());
                    *active_indent = 0;
                    w.reopen(&saved);
                }
                i = k + 4;
                continue;
            }
        } else if is_para_tag(&raw) {
            let mut bnd = format!("<{}>", raw);
            let (mut pend_indent, mut pend_first, mut pend_reset) = (0, false, false);
            let mut j = e + 1;
            while j < len {
                if s.as_bytes()[j] == b' ' {
                    j += 1;
                    continue;
                }
                if s.as_bytes()[j] != b'<' {
                    break;
                }
                let Some((t, k)) = tag_at(&s, j) else { break };
                if is_para_tag(&t) {
                    if t == "CM" || bnd.is_empty() {
                        bnd = format!("<{}>", t);
                    }
                } else if is_indent_tag(&t) {
                    pend_indent = indent_of(&t);
                    if pend_indent == 0 {
                        pend_reset = true;
                    }
                } else if is_first_tag(&t) {
                    pend_first = first_indent_of(&t) > 0;
                    if first_indent_of(&t) == 0 {
                        pend_reset = true;
                    }
                } else {
                    break;
                }
                j = k + 1;
            }
            let tail = &s[j.min(len)..];
            if strip_xml(tail).is_empty() && !tail.contains("<WG") && !tail.contains("<WH") && !tail.contains("<RF") && !tail.contains("<RX") {
                trail = Trail { bound: bnd, indent: pend_indent, first: pend_first };
                *active_indent = 0;
                i = len;
                break;
            }
            w.break_with(&usfm_para_marker(&bnd, pend_indent, pend_first, pend_reset));
            *active_indent = pend_indent;
            i = j;
            continue;
        } else if is_indent_tag(&raw) {
            let pend_indent = indent_of(&raw);
            let mut pend_first = false;
            let mut j = e + 1;
            while j < len && s.as_bytes()[j] == b' ' {
                j += 1;
            }
            if j < len && s.as_bytes()[j] == b'<' {
                if let Some((t, k)) = tag_at(&s, j) {
                    if is_first_tag(&t) {
                        pend_first = first_indent_of(&t) > 0;
                        j = k + 1;
                    }
                }
            }
            let tail = &s[j.min(len)..];
            if strip_xml(tail).is_empty() && !tail.contains("<WG") && !tail.contains("<WH") && !tail.contains("<RF") && !tail.contains("<RX") {
                trail = Trail { bound: "<CL>".to_string(), indent: pend_indent, first: pend_first };
                *active_indent = 0;
                i = len;
                break;
            }
            w.break_with(&usfm_para_marker("<CL>", pend_indent, pend_first, false));
            *active_indent = pend_indent;
            i = j;
            continue;
        } else if is_first_tag(&raw) {
            // no separate USFM marker for a standalone <PF>
        } else if raw == "FR" {
            w.open_style("wj");
        } else if raw == "Fr" {
            w.close_style("wj");
        } else if raw == "FI" {
            w.open_style("add");
        } else if raw == "Fi" {
            w.close_style("add");
        } else if raw == "FO" {
            w.open_style("qt");
        } else if raw == "Fo" {
            w.close_style("qt");
        } else if up == "B" {
            w.open_style("bd");
        } else if up == "/B" {
            w.close_style("bd");
        } else if up == "I" {
            w.open_style("it");
        } else if up == "/I" {
            w.close_style("it");
        } else if up == "SUP" {
            w.open_style("sup");
        } else if up == "/SUP" {
            w.close_style("sup");
        } else if raw == "RF" || raw.starts_with("RF ") {
            if let Some(k) = s[e + 1..].find("<Rf>").map(|k| k + e + 1) {
                let note = usfm_safe(&strip_xml(&s[e + 1..k])).trim().to_string();
                if !note.is_empty() {
                    w.line.push_str(&format!("\\f + \\ft {}\\f*", note));
                }
                i = k + 4;
                continue;
            }
        } else if raw.starts_with("RX ") {
            let mut refs = String::new();
            let mut j = i;
            while j < len && s.as_bytes()[j] == b'<' {
                let Some((t, k)) = tag_at(&s, j) else { break };
                if !t.starts_with("RX ") {
                    break;
                }
                if !refs.is_empty() {
                    refs.push(';');
                }
                refs.push_str(t[3..].trim());
                j = k + 1;
                let mut q = j;
                while q < len && s.as_bytes()[q] == b' ' {
                    q += 1;
                }
                if s[q.min(len)..].starts_with("<RX ") {
                    j = q;
                }
            }
            let refs = cross_ref(&refs);
            if !refs.is_empty() {
                w.line.push_str(&format!("\\x - \\xo {}:{} \\xt {}\\x*", chap, verse, refs));
            }
            i = j;
            continue;
        } else if raw == "NB" || raw.starts_with("NB ") {
            if let Some(k) = s[e + 1..].find("<Nb>").map(|k| k + e + 1) {
                i = k + 4;
                continue;
            }
        }
        i = e + 1;
    }
    w.close_all();
    w.end_line();
    let mut result = w.out.join("\n");
    while result.ends_with('\n') || result.ends_with('\r') {
        result.pop();
    }
    (result.replace("\r\n", "\n"), trail)
}

fn prop_value(props: &str, key: &str) -> String {
    for l in props.split('\n') {
        let l = l.trim_end_matches('\r');
        if let Some((k, v)) = l.split_once('=') {
            if k.trim().eq_ignore_ascii_case(key) {
                return v.to_string();
            }
        }
    }
    String::new()
}

/// One verse for the USFM writer: book, chapter, printed chapter and verse
/// numbers, the file number of its book, and the tagged text.
pub struct UsfmItem {
    pub book: i32,
    pub chap: i32,
    pub chap_label: String,
    pub verse_label: String,
    pub file_no: i32,
    pub book_name: String,
    pub line: String,
}

fn usfm_title(props: &str, fallback_title: &str) -> String {
    let mut title = prop_value(props, "description").trim().to_string();
    if title.is_empty() {
        title = prop_value(props, "title").trim().to_string();
    }
    if title.is_empty() {
        title = fallback_title.to_string();
    }
    title.replace(['\r', '\n'], " ").trim().to_string()
}

/// BuildUSFMBookFiles: (file name, text) of each book, Paratext style. A
/// chapter 0 (the Sirach prologue) becomes introduction paragraphs (\ip).
pub fn write_usfm_books(items: &[UsfmItem], title: &str) -> Vec<(String, String)> {
    let mut files: Vec<(String, String)> = Vec::new();
    let mut book_lines: Vec<String> = Vec::new();
    let (mut cur_book, mut cur_chap, mut cur_no) = (-1, -1, 0);
    let mut trail = Trail { bound: "<CM>".to_string(), indent: 0, first: false };
    let mut active = 0;
    let mut writer = Usfm::new();

    let flush = |cur_book: i32, no: i32, lines: &mut Vec<String>, files: &mut Vec<(String, String)>| {
        if cur_book <= 0 {
            return;
        }
        // LF line ends, as the PC writes them on Linux
        let text: String = lines.iter().map(|l| format!("{}\n", l)).collect();
        files.push((format!("{:02}-{}.usfm", no, usfm_code(cur_book)), text));
        lines.clear();
    };

    for it in items {
        let line = it.line.trim();
        if line.is_empty() {
            continue;
        }
        if it.book != cur_book {
            flush(cur_book, cur_no, &mut book_lines, &mut files);
            cur_book = it.book;
            cur_no = it.file_no;
            cur_chap = -1;
            let code = usfm_code(it.book);
            book_lines.push(format!("\\id {} {}", code, title));
            book_lines.push("\\usfm 3.0".to_string());
            book_lines.push("\\ide UTF-8".to_string());
            book_lines.push("\\rem iBiblia: Strong's numbers are written exactly as tagged".to_string());
            book_lines.push(format!("\\h {}", it.book_name));
            book_lines.push(format!("\\toc1 {}", it.book_name));
            book_lines.push(format!("\\toc2 {}", it.book_name));
            book_lines.push(format!("\\toc3 {}", code));
            book_lines.push(format!("\\mt1 {}", it.book_name));
        }
        if it.chap == 0 {
            // introduction text before chapter 1, no verse number
            let (text, _) = usfm_verse(&mut writer, line, "0", "0", &Trail { bound: String::new(), indent: 0, first: false }, &mut 0);
            let body: Vec<String> = text
                .lines()
                .filter(|l| !matches!(l.trim(), "\\p" | "\\m"))
                .map(|l| match l.strip_prefix("\\v 0 ") {
                    Some(rest) => format!("\\ip {}", rest),
                    None => l.to_string(),
                })
                .collect();
            book_lines.extend(body);
            continue;
        }
        if it.chap != cur_chap {
            cur_chap = it.chap;
            trail = Trail { bound: "<CM>".to_string(), indent: 0, first: false };
            active = 0;
            book_lines.push(format!("\\c {}", it.chap_label));
        }
        let (text, t) = usfm_verse(&mut writer, line, &it.chap_label, &it.verse_label, &trail, &mut active);
        trail = t;
        book_lines.push(text);
    }
    flush(cur_book, cur_no, &mut book_lines, &mut files);
    files
}

/// The PC's USFM books in KJV order (canonical file numbers, apocrypha after).
pub fn usfm_books(
    verses: &[String],
    refs: &[(i32, i32, i32)],
    props: &str,
    fallback_title: &str,
    has_ot: bool,
    has_nt: bool,
) -> Vec<(String, String)> {
    let mut items = Vec::new();
    let (mut cur_book, mut extra) = (-1, 0);
    for (i, line) in verses.iter().enumerate() {
        if line.trim().is_empty() || i >= refs.len() {
            continue;
        }
        let (b, c, v) = refs[i];
        if ((b <= 39 || b >= 67) && !has_ot) || ((40..=66).contains(&b) && !has_nt) {
            continue;
        }
        if b != cur_book {
            cur_book = b;
            if b >= 67 {
                extra += 1;
            }
        }
        let no = if b <= 39 { b } else if b <= 66 { b + 1 } else { 67 + extra };
        items.push(UsfmItem {
            book: b,
            chap: c,
            chap_label: c.to_string(),
            verse_label: v.to_string(),
            file_no: no,
            book_name: tree_book_name(b),
            line: line.clone(),
        });
    }
    write_usfm_books(&items, &usfm_title(props, fallback_title))
}

/// USFM in the published versification of an LXX / Catholic layout: the
/// layout's book order, the project's own chapters and printed verse numbers
/// (Gen 31:50a stays "\v 50a"), the layout's book names.
pub fn usfm_books_published(
    versification: &str,
    rows: &[(i32, i32, i32, String)],
    props: &str,
    fallback_title: &str,
) -> Vec<(String, String)> {
    let mut order: Vec<i32> = profiles().get(versification).map(|p| p.order.clone()).unwrap_or_default();
    for b in 1..=87 {
        if !order.contains(&b) {
            order.push(b);
        }
    }
    let mut sorted: Vec<&(i32, i32, i32, String)> = rows.iter().filter(|r| !r.3.trim().is_empty()).collect();
    // stable: rows keep their own order inside a chapter
    sorted.sort_by_key(|r| (order.iter().position(|&b| b == r.0).unwrap_or(999), r.1, r.2));
    let items: Vec<UsfmItem> = sorted
        .into_iter()
        .map(|(b, c, v, line)| UsfmItem {
            book: *b,
            chap: *c,
            chap_label: chapter_label(versification, *b, *c),
            verse_label: verse_label(versification, *b, *c, *v),
            file_no: order.iter().position(|&x| x == *b).map(|p| p as i32 + 1).unwrap_or(99),
            book_name: display_book_name(versification, *b),
            line: line.clone(),
        })
        .collect();
    write_usfm_books(&items, &usfm_title(props, fallback_title))
}

pub fn usfm_zip(files: &[(String, String)], about: &str) -> Result<Vec<u8>, String> {
    use std::io::Write;
    let mut buf = std::io::Cursor::new(Vec::new());
    {
        let mut z = zip::ZipWriter::new(&mut buf);
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, text) in files {
            z.start_file(name.as_str(), opts).map_err(|e| e.to_string())?;
            z.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        }
        if !about.is_empty() {
            z.start_file("copr.htm", opts).map_err(|e| e.to_string())?;
            z.write_all(about.as_bytes()).map_err(|e| e.to_string())?;
        }
        z.finish().map_err(|e| e.to_string())?;
    }
    Ok(buf.into_inner())
}

// ------------------------------------------------------------ whole project

pub struct Built {
    pub lines: Vec<String>,
    pub apoc_lines: Vec<String>,
    pub apoc_refs: Vec<String>,
    pub scope: String,
    pub warnings: Vec<String>,
    pub props: String,
    pub rtl: bool,
    pub versification: String,
    /// every project row (book, chapter, row, tagged text) in file order
    pub rows: Vec<(i32, i32, i32, String)>,
}

fn info_bool(conn: &Connection, key: &str, default: bool) -> bool {
    match read_info(conn, key).trim().to_lowercase().as_str() {
        "1" | "true" | "yes" => true,
        "0" | "false" | "no" => false,
        _ => default,
    }
}

pub fn export_options(conn: &Connection) -> ExportOpts {
    ExportOpts {
        morph: info_bool(conn, "opcoes.exportar.morfologia", false),
        na_italics: info_bool(conn, "opcoes.exportar.na.como.italicos", false),
        reused: info_bool(conn, "opcoes.exportar.strongs.reutilizados", false),
        untranslated: info_bool(conn, "opcoes.exportar.strongs.nao.traduzidos", false),
        comments: info_bool(conn, "opcoes.exportar.comentarios", false),
    }
}

/// Tagged destination text of the whole project, in KJV verse order.
pub fn build_project(conn: &Connection, progress: &dyn Fn(&str)) -> Result<Built, String> {
    let ctx = read_context(conn);
    let scope = detect_scope(conn);
    let opts = export_options(conn);
    let slots = kjv_slots(&scope);
    let profile = is_profile_versification(&ctx.versification);
    let mut asm = Assembler::new(profile, &slots);
    let mut warnings = Vec::new();
    let mut stmt = conn
        .prepare("SELECT pare_id, pare_ref, pare_texto_origem, pare_texto_destino, pare_pares, pare_comentarios FROM pares ORDER BY rowid")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                r.get::<_, Option<String>>(5)?.unwrap_or_default(),
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut n = 0;
    let mut all_rows: Vec<(i32, i32, i32, String)> = Vec::new();
    for row in rows {
        let (id, kjv, source, dest, pairs, comments) = row.map_err(|e| e.to_string())?;
        let rendered = match render_line(&source, &dest, &pairs, &comments, ctx.tokenizer_version, &opts) {
            Ok(l) => l,
            Err(e) => {
                warnings.push(format!("{}: {}", readable_ref(&id), e));
                dest.clone()
            }
        };
        asm.append(&id, &kjv, &rendered);
        if let Some((b, c, v)) = parse_ref(&id) {
            all_rows.push((b, c, v, rendered.clone()));
        }
        n += 1;
        if n % 3000 == 0 {
            progress(&format!("Built {} verses…", n));
        }
    }
    asm.finish();
    let props = read_info(conn, "propriedades.destino");
    let rtl = read_info(conn, "direction.text1").trim().eq_ignore_ascii_case("rtl");
    Ok(Built {
        lines: asm.lines,
        apoc_lines: asm.apoc_lines,
        apoc_refs: asm.apoc_refs,
        scope,
        warnings,
        props,
        rtl,
        versification: ctx.versification,
        rows: all_rows,
    })
}

pub fn the_word_bytes(b: &Built) -> Vec<u8> {
    the_word_file(&b.lines, &b.props, b.rtl)
}

/// The theWord file with only the chosen books filled in (the other verse lines
/// stay empty, as theWord needs its fixed number of lines). No books = all.
pub fn the_word_bytes_books(b: &Built, books: &[i32]) -> Vec<u8> {
    if books.is_empty() {
        return the_word_bytes(b);
    }
    let slots = kjv_slots(&b.scope);
    let lines: Vec<String> = b
        .lines
        .iter()
        .enumerate()
        .map(|(i, l)| match slots.get(i) {
            Some(s) if books.contains(&s.0) => l.clone(),
            _ => String::new(),
        })
        .collect();
    the_word_file(&lines, &b.props, b.rtl)
}

/// The USFM zip; `books` limits it to the chosen books (empty = the whole project).
pub fn usfm_zip_bytes(b: &Built, base: &str, books: &[i32]) -> Result<Vec<u8>, String> {
    let want = |n: i32| books.is_empty() || books.contains(&n);
    let props_map = parse_props(&b.props);
    let about_html = wrap_copr_html(&prop_or(&props_map, "about", ""), &usfm_title(&b.props, base));
    if is_profile_versification(&b.versification) {
        let rows: Vec<(i32, i32, i32, String)> = b.rows.iter().filter(|r| want(r.0)).cloned().collect();
        let files = usfm_books_published(&b.versification, &rows, &b.props, base);
        if files.is_empty() {
            return Err("There is no Bible text to export as USFM.".to_string());
        }
        return usfm_zip(&files, &about_html);
    }
    let slots = kjv_slots(&b.scope);
    let mut verses: Vec<String> = b.lines.iter().take(slots.len()).cloned().collect();
    let mut refs: Vec<(i32, i32, i32)> = slots.iter().take(verses.len()).copied().collect();
    let mut has_apoc = false;
    for (l, r) in b.apoc_lines.iter().zip(b.apoc_refs.iter()) {
        if l.trim().is_empty() {
            continue;
        }
        if let Some(t) = parse_ref(r) {
            verses.push(l.clone());
            refs.push(t);
            has_apoc = true;
        }
    }
    if !books.is_empty() {
        let keep: Vec<usize> = (0..refs.len()).filter(|i| want(refs[*i].0)).collect();
        verses = keep.iter().map(|i| verses[*i].clone()).collect();
        refs = keep.iter().map(|i| refs[*i]).collect();
    }
    let has_ot = matches!(b.scope.as_str(), "OT" | "ONT") || has_apoc;
    let has_nt = matches!(b.scope.as_str(), "NT" | "ONT");
    let files = usfm_books(&verses, &refs, &b.props, base, has_ot, has_nt);
    if files.is_empty() {
        return Err("There is no Bible text to export as USFM.".to_string());
    }
    usfm_zip(&files, &about_html)
}

// ------------------------------------------------ MySword & e-Sword 11+ (.bbli)

fn parse_props(props: &str) -> HashMap<String, String> {
    let normalized = props.replace("\r\n", "\n").replace('\r', "\n");
    let raw_lines: Vec<&str> = normalized.split('\n').collect();
    let mut joined: Vec<String> = Vec::with_capacity(raw_lines.len());
    let mut i = 0;
    while i < raw_lines.len() {
        let mut cur = raw_lines[i].to_string();
        while cur.ends_with('\\') && i + 1 < raw_lines.len() {
            cur.pop();
            cur.push_str("\r\n");
            i += 1;
            cur.push_str(raw_lines[i]);
        }
        joined.push(cur);
        i += 1;
    }
    let mut map = HashMap::new();
    for line in joined {
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim().to_ascii_lowercase();
            if !key.is_empty() {
                map.insert(key, v.trim().to_string());
            }
        }
    }
    map
}

fn prop_or(map: &HashMap<String, String>, key: &str, fallback: &str) -> String {
    map.get(key)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback)
        .to_string()
}

fn collect_kjv_and_apoc(b: &Built) -> (Vec<(i32, i32, i32, String)>, bool, bool, bool) {
    let slots = kjv_slots(&b.scope);
    let count = b.lines.len().min(slots.len());
    let mut verses = Vec::with_capacity(count + b.apoc_lines.len());
    for i in 0..count {
        let (bk, ch, vs) = slots[i];
        verses.push((bk, ch, vs, b.lines[i].clone()));
    }
    let mut has_apoc = false;
    for (line, ref_id) in b.apoc_lines.iter().zip(b.apoc_refs.iter()) {
        if line.trim().is_empty() {
            continue;
        }
        if let Some((bk, ch, vs)) = parse_ref(ref_id) {
            verses.push((bk, ch, vs, line.clone()));
            has_apoc = true;
        }
    }
    let has_ot = matches!(b.scope.as_str(), "OT" | "ONT") || has_apoc;
    let has_nt = matches!(b.scope.as_str(), "NT" | "ONT");
    (verses, has_ot, has_nt, has_apoc)
}

fn escape_esword_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\r' | '\n' => {}
            _ => out.push(c),
        }
    }
    out
}

fn replace_par_with_br(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if i + 4 <= bytes.len() && bytes[i..i + 4].eq_ignore_ascii_case(b"\\par") {
            out.push_str("<br/>");
            i += 4;
        } else {
            let ch = s[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

/// Converts a tagged theWord ONT verse line to e-Sword 11+ HTML (.bbli),
/// matching desktop TESwordModule.ConvertONTToESwordHTML in esword_usfm.pas.
pub fn convert_ont_to_esword_html(ont: &str) -> String {
    let trimmed = ont.strip_prefix('\u{feff}').unwrap_or(ont);
    if trimmed.trim().is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(trimmed.len());
    let mut plain_run = String::new();
    let mut rest = trimmed;
    while !rest.is_empty() {
        let Some(lt) = rest.find('<') else {
            plain_run.push_str(rest);
            break;
        };
        if lt > 0 {
            plain_run.push_str(&rest[..lt]);
        }
        if !plain_run.is_empty() {
            out.push_str(&escape_esword_html(&plain_run));
            plain_run.clear();
        }
        let after_lt = &rest[lt + 1..];
        let Some(gt) = after_lt.find('>') else {
            out.push_str(&escape_esword_html(&rest[lt..]));
            break;
        };
        let raw = &after_lt[..gt];
        let tag_upper = raw.trim().to_ascii_uppercase();
        let rb = raw.as_bytes();
        if rb.len() >= 3
            && rb[0].eq_ignore_ascii_case(&b'W')
            && (rb[1].eq_ignore_ascii_case(&b'G') || rb[1].eq_ignore_ascii_case(&b'H'))
            && rb[2].is_ascii_digit()
        {
            out.push_str("<num>");
            out.push((rb[1] as char).to_ascii_uppercase());
            out.push_str(&raw[2..]);
            out.push_str("</num>");
        } else if rb.len() > 2 && rb[..2].eq_ignore_ascii_case(b"WT") {
            let morph = clean_morph(&raw[2..]);
            if !morph.is_empty() {
                out.push_str("<tvm>");
                out.push_str(&escape_esword_html(&morph));
                out.push_str("</tvm>");
            }
        } else if raw == "FI" || tag_upper == "I" {
            out.push_str("<i>");
        } else if raw == "Fi" || tag_upper == "/I" {
            out.push_str("</i>");
        } else if raw == "FR" {
            out.push_str("<red>");
        } else if raw == "Fr" {
            out.push_str("</red>");
        } else if raw == "FO" || tag_upper == "B" {
            out.push_str("<b>");
        } else if raw == "Fo" || tag_upper == "/B" {
            out.push_str("</b>");
        } else if raw == "FU" || tag_upper == "U" {
            out.push_str("<u>");
        } else if raw == "Fu" || tag_upper == "/U" {
            out.push_str("</u>");
        } else if raw.starts_with("TS") {
            out.push_str("<h3>");
        } else if raw == "Ts" {
            out.push_str("</h3>");
        } else if raw == "RF" || raw.starts_with("RF ") || is_rf_open(&format!("<{}>", raw)) {
            out.push_str(" <span class=\"note\">[Note: ");
        } else if raw == "Rf" || is_rf_close(&format!("<{}>", raw)) {
            out.push_str("]</span>");
        } else if matches!(tag_upper.as_str(), "CM" | "CI" | "CL" | "BR" | "BR/") {
            out.push_str("<br/>");
        }
        rest = &after_lt[gt + 1..];
    }
    if !plain_run.is_empty() {
        out.push_str(&escape_esword_html(&plain_run));
    }
    out.trim().to_string()
}

fn with_temp_sqlite<F>(tmp_dir: &Path, filename: &str, build: F) -> Result<Vec<u8>, String>
where
    F: FnOnce(&mut Connection) -> Result<(), String>,
{
    std::fs::create_dir_all(tmp_dir).map_err(|e| e.to_string())?;
    let path = tmp_dir.join(filename);
    let _ = std::fs::remove_file(&path);
    let res = (|| -> Result<(), String> {
        let mut conn = Connection::open(&path).map_err(|e| e.to_string())?;
        conn.execute_batch(
            "PRAGMA journal_mode = MEMORY; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;",
        )
        .map_err(|e| e.to_string())?;
        build(&mut conn)
    })();
    let bytes = match res {
        Ok(()) => std::fs::read(&path).map_err(|e| e.to_string()),
        Err(e) => Err(e),
    };
    let _ = std::fs::remove_file(&path);
    bytes
}

/// Builds a MySword module (.bbl.mybible) matching desktop TMySwordModule.
pub fn mysword_bytes(b: &Built, base: &str, tmp_dir: &Path) -> Result<Vec<u8>, String> {
    let fname = format!("publish-mysword-{}.bbl.mybible", std::process::id());
    with_temp_sqlite(tmp_dir, &fname, |conn| {
        conn.execute_batch(
            "CREATE TABLE \"Bible\" (\"Book\" INT,\"Chapter\" INT,\"Verse\" INT,\"Scripture\" TEXT);
             CREATE UNIQUE INDEX \"bible_key\" ON \"Bible\" (\"Book\" ASC, \"Chapter\" ASC, \"Verse\" ASC);
             CREATE TABLE \"Details\" (\"Title\" NVARCHAR(255), \"Description\" TEXT, \"Abbreviation\" NVARCHAR(50), \"Comments\" TEXT, \"Version\" TEXT, \"VersionDate\" DATETIME, \"PublishDate\" DATETIME, \"Publisher\" TEXT, \"Author\" TEXT, \"Creator\" TEXT, \"Source\" TEXT, \"EditorialComments\" TEXT, \"Language\" NVARCHAR(3), \"RightToLeft\" BOOL, \"OT\" BOOL, \"NT\" BOOL, \"Strong\" BOOL, \"VerseRules\" TEXT);",
        )
        .map_err(|e| e.to_string())?;

        let (mut verses, has_ot, has_nt, _) = collect_kjv_and_apoc(b);
        let mut has_strongs = false;
        for (_, _, _, line) in &mut verses {
            let cleaned = prune_empty_pairs(line).replace("<RX ", "<RX");
            if cleaned.contains("<WG") || cleaned.contains("<WH") {
                has_strongs = true;
            }
            *line = cleaned;
        }

        let props = parse_props(&b.props);
        let mut title = prop_or(&props, "title", "");
        let mut desc = prop_or(&props, "description", &title);
        if desc.trim().is_empty() {
            desc = base.to_string();
        }
        if title.trim().is_empty() {
            title = desc.clone();
        }
        let id_fallback = prop_or(&props, "id", "").replace(' ', "_");
        let mut abbr = prop_or(&props, "short.title", &id_fallback);
        if abbr.trim().is_empty() {
            abbr = base.to_string();
        }
        let comments = prop_or(&props, "about", "");
        let version = format!(
            "{}.{}",
            prop_or(&props, "version.major", "0"),
            prop_or(&props, "version.minor", "0")
        );
        let version_date = prop_or(&props, "version.date", "");
        let publish_date = prop_or(&props, "publish.date", "");
        let publisher = prop_or(&props, "publisher", "");
        let author = prop_or(&props, "author", "The Bible Maker");
        let creator = prop_or(&props, "creator", "The Bible Maker");
        let source = prop_or(&props, "source", "The Bible Maker");
        let language = prop_or(&props, "lang", "");
        let rtl = (b.rtl
            || matches!(
                prop_or(&props, "r2l", "").to_ascii_lowercase().as_str(),
                "1" | "true"
            )) as i32;

        conn.execute(
            "INSERT INTO Details (title, description, abbreviation, comments, ot, nt, strong, version, versiondate, publishdate, publisher, author, creator, source, language, righttoleft) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            rusqlite::params![
                title,
                desc,
                abbr,
                comments,
                has_ot as i32,
                has_nt as i32,
                has_strongs as i32,
                version,
                version_date,
                publish_date,
                publisher,
                author,
                creator,
                source,
                language,
                rtl,
            ],
        )
        .map_err(|e| e.to_string())?;

        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("INSERT OR REPLACE INTO Bible (Book, Chapter, Verse, Scripture) VALUES (?1, ?2, ?3, ?4)")
                .map_err(|e| e.to_string())?;
            for (bk, ch, vs, line) in &verses {
                stmt.execute(rusqlite::params![bk, ch, vs, line])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    })
}

/// Wraps an HTML fragment in a UTF-8 HTML document for USFM copr.htm so browsers render UTF-8 cleanly.
pub fn wrap_copr_html(about: &str, title: &str) -> String {
    let trimmed = about.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.to_ascii_lowercase().contains("<html") {
        return trimmed.to_string();
    }
    format!(
        "<!DOCTYPE html>\n<html>\n<head><meta charset=\"utf-8\"><title>{}</title></head>\n<body>\n{}\n</body>\n</html>\n",
        escape_esword_html(title),
        trimmed
    )
}

fn decode_html_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while !rest.is_empty() {
        let Some(amp) = rest.find('&') else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let mut decoded = None;
        if let Some(semi) = after.find(';').filter(|&p| p <= 10) {
            let ent = &after[..semi];
            decoded = match ent {
                "amp" => Some("&".to_string()),
                "lt" => Some("<".to_string()),
                "gt" => Some(">".to_string()),
                "quot" => Some("\"".to_string()),
                "apos" | "#39" => Some("'".to_string()),
                "nbsp" => Some(" ".to_string()),
                _ if ent.starts_with("#x") || ent.starts_with("#X") => {
                    u32::from_str_radix(&ent[2..], 16).ok().and_then(char::from_u32).map(|c| c.to_string())
                }
                _ if ent.starts_with('#') => {
                    ent[1..].parse::<u32>().ok().and_then(char::from_u32).map(|c| c.to_string())
                }
                _ => None,
            };
            if let Some(val) = decoded {
                out.push_str(&val);
                rest = &after[semi + 1..];
                continue;
            }
        }
        let _ = decoded;
        out.push('&');
        rest = after;
    }
    out
}

fn push_rtf_text(out: &mut String, text: &str) {
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '\r' | '\n' | '\t' => out.push(' '),
            c if (c as u32) < 128 => out.push(c),
            c => {
                let code = c as u32;
                if code < 0x10000 {
                    out.push_str(&format!("\\u{}?", code as u16 as i16));
                } else {
                    let v = code - 0x10000;
                    let hi = ((v >> 10) + 0xD800) as u16 as i16;
                    let lo = ((v & 0x3FF) + 0xDC00) as u16 as i16;
                    out.push_str(&format!("\\u{}?\\u{}?", hi, lo));
                }
            }
        }
    }
}

fn extract_href(attrs: &str) -> String {
    let low = attrs.to_ascii_lowercase();
    let Some(pos) = low.find("href") else {
        return String::new();
    };
    let mut rest = attrs[pos + 4..].trim_start();
    if !rest.starts_with('=') {
        return String::new();
    }
    rest = rest[1..].trim_start();
    if let Some(q) = rest.chars().next().filter(|&c| c == '"' || c == '\'') {
        if let Some(end) = rest[1..].find(q) {
            return decode_html_entities(&rest[1..1 + end]);
        }
    }
    String::new()
}

fn looks_like_html_about(s: &str) -> bool {
    let low = s.to_ascii_lowercase();
    [
        "<p", "<h1", "<h2", "<h3", "<h4", "<br", "<div", "<ol", "<ul", "<li", "<a ", "<b", "<i",
        "<em", "<strong", "<span", "<center",
    ]
    .iter()
    .any(|pat| low.contains(pat))
}

/// Converts an HTML About page into a single-line RTF value compatible with
/// both desktop theWord and Timotheos; leaves existing RTF and plain text unchanged.
pub fn html_about_to_rtf(about: &str) -> String {
    let trimmed = about.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.len() >= 5 && trimmed[..5].eq_ignore_ascii_case("{\\rtf") {
        return trimmed.to_string();
    }
    if !looks_like_html_about(trimmed) {
        return trimmed.to_string();
    }

    let mut body = String::with_capacity(trimmed.len() + 256);
    let mut rest = trimmed;
    let mut in_ol = false;
    let mut ol_idx = 0usize;
    let mut in_link = false;
    let mut red_depth = 0usize;

    while !rest.is_empty() {
        let Some(lt) = rest.find('<') else {
            let decoded = decode_html_entities(rest);
            push_rtf_text(&mut body, &decoded);
            break;
        };
        if lt > 0 {
            let decoded = decode_html_entities(&rest[..lt]);
            push_rtf_text(&mut body, &decoded);
        }
        let after_lt = &rest[lt + 1..];
        let Some(gt) = after_lt.find('>') else {
            let decoded = decode_html_entities(&rest[lt..]);
            push_rtf_text(&mut body, &decoded);
            break;
        };
        let raw_tag = after_lt[..gt].trim();
        rest = &after_lt[gt + 1..];
        if raw_tag.is_empty() || raw_tag.starts_with('!') {
            continue;
        }
        let is_close = raw_tag.starts_with('/');
        let tag_body = raw_tag.trim_start_matches('/').trim_end_matches('/').trim();
        let (name_raw, attrs) = match tag_body.find(|c: char| c.is_ascii_whitespace()) {
            Some(sp) => (&tag_body[..sp], tag_body[sp..].trim()),
            None => (tag_body, ""),
        };
        let tag = name_raw.to_ascii_lowercase();
        let attrs_low = attrs.to_ascii_lowercase();

        match (is_close, tag.as_str()) {
            (false, "h1" | "h2") => {
                if attrs_low.contains("center") {
                    body.push_str("\\pard\\qc\\sa120\\b\\fs28 ");
                } else {
                    body.push_str("\\pard\\sa120\\b\\fs28 ");
                }
            }
            (true, "h1" | "h2") => body.push_str("\\b0\\fs20\\par "),
            (false, "h3" | "h4") => body.push_str("\\pard\\sb120\\sa80\\b\\fs24 "),
            (true, "h3" | "h4") => body.push_str("\\b0\\fs20\\par "),
            (false, "center") => body.push_str("\\qc "),
            (true, "center") => {}
            (false, "p") => {
                if attrs_low.contains("text-indent") {
                    body.push_str("\\pard\\fi360\\sa120 ");
                } else {
                    body.push_str("\\pard\\sa120 ");
                }
            }
            (true, "p") => body.push_str("\\par "),
            (false, "ol") => {
                in_ol = true;
                ol_idx = 0;
            }
            (true, "ol") => in_ol = false,
            (false, "ul") => in_ol = false,
            (true, "ul") => {}
            (false, "li") => {
                if in_ol {
                    ol_idx += 1;
                    body.push_str(&format!("\\pard\\li360\\fi-240\\sa80 {}. ", ol_idx));
                } else {
                    body.push_str("\\pard\\li360\\fi-240\\sa80 \\bullet  ");
                }
            }
            (true, "li") => body.push_str("\\par "),
            (false, "br") => body.push_str("\\line "),
            (false, "b" | "strong" | "code") => body.push_str("\\b "),
            (true, "b" | "strong" | "code") => body.push_str("\\b0 "),
            (false, "i" | "em") => body.push_str("\\i "),
            (true, "i" | "em") => body.push_str("\\i0 "),
            (false, "u") => body.push_str("\\ul "),
            (true, "u") => body.push_str("\\ulnone "),
            (false, "span") => {
                if attrs_low.contains("color") && attrs_low.contains("red") {
                    red_depth += 1;
                    body.push_str("\\cf2 ");
                }
            }
            (true, "span") => {
                if red_depth > 0 {
                    red_depth -= 1;
                    body.push_str("\\cf0 ");
                }
            }
            (false, "a") => {
                let href = extract_href(attrs);
                if !href.is_empty() && !in_link {
                    body.push_str("{\\field{\\*\\fldinst{HYPERLINK \"");
                    push_rtf_text(&mut body, &href);
                    body.push_str("\"}}{\\fldrslt\\cf1\\ul ");
                    in_link = true;
                }
            }
            (true, "a") => {
                if in_link {
                    body.push_str("}}");
                    in_link = false;
                }
            }
            _ => {}
        }
    }
    if in_link {
        body.push_str("}}");
    }
    let clean_body = body.trim_end_matches("\\par ").trim_end();
    format!(
        "{{\\rtf1\\ansi\\deff0{{\\fonttbl{{\\f0\\fnil\\fcharset0 Segoe UI;}}}}{{\\colortbl ;\\red0\\green0\\blue238;\\red204\\green0\\blue0;}}\\uc1\\pard\\f0\\fs20 {}}}",
        clean_body
    )
}

/// Converts any HTML `about=` property (including multiline backslash continuations)
/// to a single-line RTF property in theWord `.ont/.ot/.nt` exports.
pub fn normalize_theword_about_to_rtf(props: &str) -> String {
    let norm = props.replace("\r\n", "\n").replace('\r', "\n");
    let raw_lines: Vec<&str> = norm.split('\n').collect();
    let mut out = Vec::with_capacity(raw_lines.len());
    let mut i = 0;
    while i < raw_lines.len() {
        let ln = raw_lines[i];
        if ln.trim_start().get(..6).map(|h| h.eq_ignore_ascii_case("about=")).unwrap_or(false) {
            let eq = ln.find('=').unwrap();
            let mut val = ln[eq + 1..].to_string();
            while val.ends_with('\\') && i + 1 < raw_lines.len() {
                val.pop();
                val.push(' ');
                i += 1;
                val.push_str(raw_lines[i].trim_start());
            }
            out.push(format!("about={}", html_about_to_rtf(&val)));
        } else {
            out.push(ln.to_string());
        }
        i += 1;
    }
    out.join("\r\n")
}

/// Builds an e-Sword 11+ HTML Bible module (.bbli) using native Details columns.
pub fn esword_bbli_bytes(b: &Built, base: &str, tmp_dir: &Path) -> Result<Vec<u8>, String> {
    let fname = format!("publish-esword-{}.bbli", std::process::id());
    with_temp_sqlite(tmp_dir, &fname, |conn| {
        conn.execute_batch(
            "CREATE TABLE Details (Title NVARCHAR(100), Abbreviation NVARCHAR(50), Information TEXT, Version INT, OldTestament BOOL, NewTestament BOOL, Apocrypha BOOL, Strongs BOOL, RightToLeft BOOL);
             CREATE TABLE Bible (Book INT, Chapter INT, Verse INT, Scripture TEXT);
             CREATE INDEX BookChapterVerseIndex ON Bible (Book, Chapter, Verse);",
        )
        .map_err(|e| e.to_string())?;

        let (verses, has_ot, has_nt, has_apoc) = collect_kjv_and_apoc(b);
        let mut has_strongs = false;
        let mut converted = Vec::with_capacity(verses.len());
        for (bk, ch, vs, line) in &verses {
            if line.contains("<WG") || line.contains("<WH") {
                has_strongs = true;
            }
            converted.push((*bk, *ch, *vs, convert_ont_to_esword_html(line)));
        }

        let props = parse_props(&b.props);
        let raw_title = prop_or(&props, "title", "");
        let raw_desc = prop_or(&props, "description", &raw_title);
        let desc = if raw_desc.is_empty() {
            base.to_string()
        } else {
            raw_desc
        };
        let id_fallback = prop_or(&props, "id", "");
        let mut abbr = prop_or(&props, "short.title", &id_fallback);
        if abbr.is_empty() {
            abbr = base.chars().take(15).collect();
        }
        let about = prop_or(&props, "about", "");
        let raw_info = if !raw_title.is_empty() && !about.is_empty() {
            format!("{} - {}", raw_title, about)
        } else if !about.is_empty() {
            about
        } else if !raw_title.is_empty() {
            raw_title
        } else {
            desc.clone()
        };
        let info = replace_par_with_br(&raw_info);
        let rtl = (b.rtl
            || matches!(
                prop_or(&props, "r2l", "").to_ascii_lowercase().as_str(),
                "1" | "true"
            )) as i32;

        conn.execute(
            "INSERT INTO Details (Title, Abbreviation, Information, Version, OldTestament, NewTestament, Apocrypha, Strongs, RightToLeft) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                desc,
                abbr,
                info,
                4i32,
                has_ot as i32,
                has_nt as i32,
                has_apoc as i32,
                has_strongs as i32,
                rtl,
            ],
        )
        .map_err(|e| e.to_string())?;

        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("INSERT INTO Bible (Book, Chapter, Verse, Scripture) VALUES (?1, ?2, ?3, ?4)")
                .map_err(|e| e.to_string())?;
            for (bk, ch, vs, html) in &converted {
                stmt.execute(rusqlite::params![bk, ch, vs, html])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    })
}

// ----------------------------------------------------------- GitHub release

fn gh_err(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(code, resp) => format!(
            "GitHub returned HTTP {}: {}",
            code,
            resp.into_string().unwrap_or_default().chars().take(300).collect::<String>()
        ),
        e => format!("Could not reach GitHub: {}", e),
    }
}

fn gh_request(method: &str, url: &str, auth: &str) -> ureq::Request {
    ureq::request(method, url)
        .set("Authorization", auth)
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", "TBM-for-Android")
        .timeout(std::time::Duration::from_secs(300))
}

pub struct Release {
    pub id: i64,
    pub tag: String,
    pub url: String,
    pub assets: Vec<(i64, String)>,
}

fn release_from(v: &serde_json::Value) -> Release {
    Release {
        id: v["id"].as_i64().unwrap_or(0),
        tag: v["tag_name"].as_str().unwrap_or("").to_string(),
        url: v["html_url"].as_str().unwrap_or("").to_string(),
        assets: v["assets"]
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|x| (x["id"].as_i64().unwrap_or(0), x["name"].as_str().unwrap_or("").to_string()))
                    .collect()
            })
            .unwrap_or_default(),
    }
}

fn today_tag() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let stamp = utc_stamp(secs); // yyyymmdd-hhmmss style from tbm.rs
    let digits: String = stamp.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() >= 8 {
        format!("{}.{}.{}", &digits[..4], &digits[4..6], &digits[6..8])
    } else {
        "release".to_string()
    }
}

/// CreateOrLoadRelease: the project's release tag, else the latest release,
/// else a new release named by today's date.
pub fn create_or_load_release(auth: &str, owner: &str, repo: &str, tag: &str, notes: &str, progress: &dyn Fn(&str)) -> Result<Release, String> {
    let api = format!("https://api.github.com/repos/{}/{}", owner, repo);
    let lookup = if tag.is_empty() {
        format!("{}/releases/latest", api)
    } else {
        format!("{}/releases/tags/{}", api, encode_path(tag))
    };
    match gh_request("GET", &lookup, auth).call() {
        Ok(r) => return Ok(release_from(&r.into_json::<serde_json::Value>().map_err(|e| e.to_string())?)),
        Err(ureq::Error::Status(404, _)) => {}
        Err(e) => return Err(gh_err(e)),
    }
    let to_create = if tag.is_empty() { today_tag() } else { tag.to_string() };
    progress(&format!("Creating release \"{}\" on {}/{}…", to_create, owner, repo));
    let body = if notes.trim().is_empty() { "Published from The Bible Maker for Android.".to_string() } else { notes.trim().to_string() };
    let payload = serde_json::json!({
        "tag_name": to_create, "name": to_create, "body": body, "draft": false, "prerelease": false
    });
    let r = gh_request("POST", &format!("{}/releases", api), auth).send_json(payload).map_err(gh_err)?;
    Ok(release_from(&r.into_json::<serde_json::Value>().map_err(|e| e.to_string())?))
}

/// Uploads a file to the release, replacing an asset of the same name.
pub fn upload_asset(auth: &str, owner: &str, repo: &str, rel: &Release, name: &str, bytes: &[u8], progress: &dyn Fn(&str)) -> Result<(), String> {
    for (id, existing) in &rel.assets {
        if existing.eq_ignore_ascii_case(name) && *id > 0 {
            progress(&format!("Replacing existing release file: {}…", name));
            gh_request("DELETE", &format!("https://api.github.com/repos/{}/{}/releases/assets/{}", owner, repo, id), auth)
                .call()
                .map_err(gh_err)?;
        }
    }
    progress(&format!("Uploading {} to release {}…", name, rel.tag));
    let url = format!(
        "https://uploads.github.com/repos/{}/{}/releases/{}/assets?name={}",
        owner,
        repo,
        rel.id,
        encode_path(name).replace('/', "%2F")
    );
    gh_request("POST", &url, auth)
        .set("Content-Type", "application/octet-stream")
        .send_bytes(bytes)
        .map_err(gh_err)?;
    Ok(())
}

/// Fetches README.md from a GitHub repository via `/readme`.
pub fn fetch_repo_readme(auth: &str, owner: &str, repo: &str) -> Result<String, String> {
    use base64::Engine;
    let url = format!("https://api.github.com/repos/{}/{}/readme", owner, repo);
    let resp = gh_request("GET", &url, auth).call().map_err(gh_err)?;
    let v: serde_json::Value = resp.into_json().map_err(|e| e.to_string())?;
    let enc = v["encoding"].as_str().unwrap_or("");
    let content = v["content"].as_str().unwrap_or("");
    if enc.eq_ignore_ascii_case("base64") && !content.is_empty() {
        let clean: String = content.chars().filter(|c| !c.is_ascii_whitespace()).collect();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(clean.as_bytes())
            .map_err(|e| e.to_string())?;
        String::from_utf8(bytes).map_err(|e| e.to_string())
    } else {
        Ok(content.to_string())
    }
}

/// Normalizes multi-line README HTML into a single-line `about=` value (matching desktop).
pub fn normalize_readme_to_about_html(raw: &str) -> String {
    let mut s = raw.trim().strip_prefix('\u{feff}').unwrap_or(raw.trim()).to_string();
    if s.is_empty() {
        return String::new();
    }
    s = s.replace("\r\n", " ").replace(['\r', '\n'], " ");
    while s.contains("  ") {
        s = s.replace("  ", " ");
    }
    s.replace("> <", "><").trim().to_string()
}

/// Replaces `about=` (and any trailing `\` continuation lines) or appends it to properties.
pub fn upsert_about_in_props(props: &str, about_html: &str) -> String {
    let norm = props.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = norm.split('\n').collect();
    let mut out = Vec::with_capacity(lines.len() + 1);
    let mut found = false;
    let mut i = 0;
    while i < lines.len() {
        let ln = lines[i];
        if !found
            && ln
                .trim_start()
                .get(..6)
                .map(|h| h.eq_ignore_ascii_case("about="))
                .unwrap_or(false)
        {
            while lines[i].ends_with('\\') && i + 1 < lines.len() {
                i += 1;
            }
            out.push(format!("about={}", about_html));
            found = true;
        } else {
            out.push(ln.to_string());
        }
        i += 1;
    }
    if !found {
        out.push(format!("about={}", about_html));
    }
    out.join("\r\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(src: &str, dst: &str, pairs: &str, o: ExportOpts) -> String {
        render_line(src, dst, pairs, "", 1, &o).unwrap()
    }

    #[test]
    fn tags_follow_the_linked_words() {
        let src = "Βίβλος<WG976><WTN-NSF l=\"βίβλος\"> γενέσεως<WG1078><WTN-GSF l=\"γένεσις\">";
        let dst = "Ang kasulatan ng pinagmulan";
        // source pieces: 0 word, 1 space, 2 word; destination: 0 Ang,1 sp,2 kasulatan,3 sp,4 ng,5 sp,6 pinagmulan
        let pairs = "<par a=\"0\" b=\"0,2\"><par a=\"2\" b=\"6\">";
        let o = ExportOpts { morph: true, na_italics: true, ..Default::default() };
        assert_eq!(
            line(src, dst, pairs, o),
            "<wt>Ang<WG976><WTN-NSF l=\"βίβλος\"> <wt>kasulatan<WG976><WTN-NSF l=\"βίβλος\"> <FI>ng<Fi> <wt>pinagmulan<WG1078><WTN-GSF l=\"γένεσις\">"
        );
    }

    #[test]
    fn unlinked_verse_is_plain() {
        assert_eq!(line("x", "Ang salita", "", ExportOpts::default()), "Ang salita");
    }

    #[test]
    fn fi_moves_before_the_tags() {
        assert_eq!(swap_fi_after_tags("<wt>bla <FI>ble<WG1><WTX l=\"a\"><Fi>"), "<wt>bla <FI>ble<Fi><WG1><WTX l=\"a\">");
    }

    #[test]
    fn untranslated_and_reused() {
        let src = "α<WG1> β<WG2> γ<WG3>";
        let dst = "a b";
        let pairs = "<par a=\"0\" b=\"0\"><par a=\"0\" b=\"2\">";
        let o = ExportOpts { reused: true, untranslated: true, ..Default::default() };
        assert_eq!(line(src, dst, pairs, o), "<wt>a<WG1> <wt>b<WG1s><WG2x><WG3x>".replace("<WG2x><WG3x>", "<WG2x><WG3x>"));
    }

    #[test]
    fn usfm_words_and_paragraphs() {
        let mut w = Usfm::new();
        let mut act = 0;
        let prev = Trail { bound: "<CM>".into(), indent: 0, first: false };
        let (t, _) = usfm_verse(&mut w, "<CM><wt>Ang<WG976><WTN-NSF l=\"βίβλος\"> <FR>salita<Fr>", "1", "1", &prev, &mut act);
        assert_eq!(t, "\\p\n\\v 1 \\w Ang|lemma=\"βίβλος\" strong=\"G976\" x-morph=\"N-NSF\"\\w* \\wj salita\\wj*");
    }

    #[test]
    fn the_word_file_has_bom_and_props() {
        let f = the_word_file(&["a<WG1>".to_string(), "".to_string()], "title=T", false);
        assert_eq!(&f[..3], &[0xEF, 0xBB, 0xBF]);
        let s = String::from_utf8(f[3..].to_vec()).unwrap();
        assert_eq!(s, "a<WG1>\r\n\r\n\r\ntitle=T\r\n");
    }

    #[test]
    fn kjv_has_31102_slots() {
        assert_eq!(kjv_slots("ONT").len(), 31102);
        assert_eq!(kjv_slots("OT").len(), 23145);
        assert_eq!(kjv_slots("NT").len(), 7957);
    }

    #[test]
    fn r2l_property() {
        assert_eq!(normalize_r2l("description=S\nR2L=1\nfont=E\n", false), "description=S\r\nfont=E");
        assert_eq!(normalize_r2l("", true), "r2l=1");
    }

    #[test]
    fn esword_html_tags() {
        let html = convert_ont_to_esword_html(
            "\u{feff}<CM><wt>Ang<WG976><WTN-NSF l=\"βίβλος\"> <FI>ay<Fi> & <FR>buhay<Fr><RF q=*>note<Rf>",
        );
        assert_eq!(
            html,
            "<br/>Ang<num>G976</num><tvm>N-NSF</tvm> <i>ay</i> &amp; <red>buhay</red> <span class=\"note\">[Note: note]</span>"
        );
    }

    fn sample_built_nt() -> Built {
        let count = kjv_slots("NT").len();
        let mut lines = vec![String::new(); count];
        lines[0] = "<wt>Ang<WG976><WTN-NSF l=\"βίβλος\"> <FI><Fi>salita<RX 1.2.3>".to_string();
        Built {
            lines,
            apoc_lines: vec!["<wt>Karunungan<WG4678>".to_string()],
            apoc_refs: vec!["70,1,1".to_string()],
            scope: "NT".to_string(),
            warnings: vec![],
            props: "title=Test Bible\ndescription=Test Description\nshort.title=TB\nversion.major=1\nversion.minor=2\nabout=Line 1\\par Line 2\nlang=tgl".to_string(),
            rtl: false,
            versification: "KJV".to_string(),
            rows: vec![],
        }
    }

    #[test]
    fn mysword_sqlite_builds_details_and_verses() {
        let built = sample_built_nt();
        let bytes = mysword_bytes(&built, "TestBase", &std::env::temp_dir()).unwrap();
        let check = std::env::temp_dir().join(format!("chk-ms-{}.bbl.mybible", std::process::id()));
        std::fs::write(&check, &bytes).unwrap();
        let conn = Connection::open(&check).unwrap();
        let (title, desc, abbr, ver, ot, nt, strong): (String, String, String, String, i32, i32, i32) = conn
            .query_row("SELECT Title, Description, Abbreviation, Version, OT, NT, Strong FROM Details LIMIT 1", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?))
            })
            .unwrap();
        assert_eq!((title.as_str(), desc.as_str(), abbr.as_str(), ver.as_str(), ot, nt, strong), ("Test Bible", "Test Description", "TB", "1.2", 1, 1, 1));
        let sc: String = conn
            .query_row("SELECT Scripture FROM Bible WHERE Book=40 AND Chapter=1 AND Verse=1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(sc, "<wt>Ang<WG976><WTN-NSF l=\"βίβλος\"> salita<RX1.2.3>");
        let ap: String = conn
            .query_row("SELECT Scripture FROM Bible WHERE Book=70 AND Chapter=1 AND Verse=1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ap, "<wt>Karunungan<WG4678>");
        drop(conn);
        let _ = std::fs::remove_file(&check);

        // When title= is absent, Details.Title falls back to Description so it is never blank.
        let mut no_title = sample_built_nt();
        no_title.props = "description=Only Desc\nshort.title=OD\nabout=<p>Tagalog</p>".to_string();
        let bytes2 = mysword_bytes(&no_title, "Fallback", &std::env::temp_dir()).unwrap();
        let check2 = std::env::temp_dir().join(format!("chk-ms2-{}.bbl.mybible", std::process::id()));
        std::fs::write(&check2, &bytes2).unwrap();
        let conn2 = Connection::open(&check2).unwrap();
        let t2: String = conn2.query_row("SELECT Title FROM Details LIMIT 1", [], |r| r.get(0)).unwrap();
        assert_eq!(t2, "Only Desc");
        drop(conn2);
        let _ = std::fs::remove_file(&check2);
    }

    #[test]
    fn esword_bbli_sqlite_builds_details_and_verses() {
        let built = sample_built_nt();
        let bytes = esword_bbli_bytes(&built, "TestBase", &std::env::temp_dir()).unwrap();
        let check = std::env::temp_dir().join(format!("chk-es-{}.bbli", std::process::id()));
        std::fs::write(&check, &bytes).unwrap();
        let conn = Connection::open(&check).unwrap();
        let (title, abbr, info, ver, ot, nt, apoc, strong, rtl): (String, String, String, i32, i32, i32, i32, i32, i32) = conn
            .query_row("SELECT Title, Abbreviation, Information, Version, OldTestament, NewTestament, Apocrypha, Strongs, RightToLeft FROM Details LIMIT 1", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?))
            })
            .unwrap();
        assert_eq!((title.as_str(), abbr.as_str(), info.as_str(), ver, ot, nt, apoc, strong, rtl), ("Test Description", "TB", "Test Bible - Line 1<br/> Line 2", 4, 1, 1, 1, 1, 0));
        let sc: String = conn
            .query_row("SELECT Scripture FROM Bible WHERE Book=40 AND Chapter=1 AND Verse=1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(sc, "Ang<num>G976</num><tvm>N-NSF</tvm> salita");
        drop(conn);
        let _ = std::fs::remove_file(&check);
    }

    #[test]
    fn html_about_converts_to_single_line_rtf_and_preserves_rtf() {
        let html = "<h2>Heading</h2><p>Hello <span style=\"color: red;\">Jesus</span> &amp; <a href=\"https://example.org\">link</a> — π</p><ol><li>Una</li></ol>";
        let rtf = html_about_to_rtf(html);
        assert!(rtf.starts_with("{\\rtf1"));
        assert!(!rtf.contains('\n') && !rtf.contains('\r'));
        assert!(rtf.contains("HYPERLINK \"https://example.org\""));
        assert!(rtf.contains("\\cf2 Jesus\\cf0"));
        assert!(rtf.contains("\\u8212?"));
        assert!(rtf.contains("1. Una"));
        assert_eq!(html_about_to_rtf("{\\rtf1\\ansi Already}"), "{\\rtf1\\ansi Already}");
        assert_eq!(html_about_to_rtf("Plain\\parText"), "Plain\\parText");
    }

    #[test]
    fn wrap_copr_and_upsert_multiline_about() {
        let wrapped = wrap_copr_html("<p>Salin</p>", "AMB & Test");
        assert!(wrapped.contains("<meta charset=\"utf-8\">"));
        assert!(wrapped.contains("<title>AMB &amp; Test</title>"));
        assert!(wrapped.contains("<p>Salin</p>"));

        let props = "short.title=AMB\r\nabout=line1\\\r\nline2\r\nid=b321";
        assert_eq!(upsert_about_in_props(props, "<p>Fresh</p>"), "short.title=AMB\r\nabout=<p>Fresh</p>\r\nid=b321");
    }
}

#[cfg(test)]
mod real_project {
    use super::*;

    /// Builds the files of a real project: TBM_TEST_PROJECT=/path/to.tbm TBM_TEST_OUT=/dir
    #[test]
    #[ignore]
    fn builds_real_project() {
        let Ok(path) = std::env::var("TBM_TEST_PROJECT") else { return };
        let out = std::env::var("TBM_TEST_OUT").unwrap_or("/tmp".to_string());
        let conn = Connection::open(path).unwrap();
        let built = build_project(&conn, &|m| eprintln!("{}", m)).unwrap();
        eprintln!("scope {} lines {} apoc {} warnings {}", built.scope, built.lines.len(), built.apoc_lines.len(), built.warnings.len());
        for w in built.warnings.iter().take(10) {
            eprintln!("warn: {}", w);
        }
        std::fs::write(format!("{}/out.ot", out), the_word_bytes(&built)).unwrap();
        std::fs::write(format!("{}/out.usfm.zip", out), usfm_zip_bytes(&built, "base", &[]).unwrap()).unwrap();
        std::fs::write(format!("{}/part.ot", out), the_word_bytes_books(&built, &[1])).unwrap();
        std::fs::write(format!("{}/part.usfm.zip", out), usfm_zip_bytes(&built, "base", &[1]).unwrap()).unwrap();
    }
}
