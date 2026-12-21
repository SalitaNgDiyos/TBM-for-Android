// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//! Association memory ("how was this Source word translated before"), as the
//! desktop's SuggestionManager answers it for the Translation Memory panel, and
//! linked association memory (other projects read as extra, read-only memory).
//!
//! The desktop keeps the memory in tables of the project file and rebuilds them
//! from the verses when they are out of date. The phone builds the same pairs
//! straight from the verses (pare_texto_origem, pare_texto_destino, pare_pares),
//! so a project whose tables are empty or outdated still gives suggestions.
//! Keys follow TSyntagm.GetSuggestionKey: a Source word is stored by its
//! Strong's and morphology tags (`<wg2316><wtn-nsm l="θεός">`), a Work Text
//! word by its text, all lower case; phrases join their words with ';'.
use crate::publish::{parse_verse, Kind, Syn};
use crate::tbm::read_context;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

/// Stored key of a word (desktop plMetaData).
pub fn meta_key(s: &Syn) -> String {
    if s.strong.is_empty() && s.morph.is_empty() {
        return s.text.to_lowercase();
    }
    let mut k = String::new();
    for i in 0..s.strong.len().max(s.morph.len()) {
        if let Some(g) = s.strong.get(i) {
            k.push_str(&format!("<w{}>", g));
        }
        if let Some(m) = s.morph.get(i) {
            k.push_str(&format!("<wt{}>", m));
        }
    }
    k.to_lowercase()
}

/// Words that may carry links: words outside <FI>…<Fi> (added words are not remembered).
fn plain_words(syns: &[Syn]) -> Vec<bool> {
    let mut out = vec![false; syns.len()];
    let mut italic = false;
    for (i, s) in syns.iter().enumerate() {
        if s.kind == Kind::Tag {
            if s.text == "<FI>" {
                italic = true;
            } else if s.text == "<Fi>" {
                italic = false;
            }
        }
        out[i] = s.kind == Kind::Word && !italic;
    }
    out
}

fn attr(tag: &str, name: &str) -> Vec<usize> {
    let key = format!(" {}=\"", name);
    let Some(p) = tag.find(&key) else { return Vec::new() };
    let rest = &tag[p + key.len()..];
    let end = rest.find('"').unwrap_or(rest.len());
    let mut v: Vec<usize> = rest[..end].split(',').filter_map(|x| x.trim().parse().ok()).collect();
    v.sort_unstable();
    v.dedup();
    v
}

fn is_greek_article_key(k: &str) -> bool {
    k.starts_with("<wg3588>")
}

/// (Source word key, Work Text phrase) entries of each link in one verse.
/// Multi-source links (e.g., `τὴν ὁδὸν` -> `paglalakbay` or `Δέσποτα κύριε` ->
/// `Panginoong Diyos`) index every unique content Source word (skipping the
/// Greek definite article `<wg3588>` when paired with content words).
pub fn verse_pairs(source: &str, dest: &str, pairs: &str, version: i32) -> Vec<(String, String)> {
    verse_pairs_forms(source, dest, pairs, version).into_iter().map(|(k, t, _)| (k, t)).collect()
}

/// The same, with the Work Text words as written (for their capital letters).
fn verse_pairs_forms(source: &str, dest: &str, pairs: &str, version: i32) -> Vec<(String, String, Vec<String>)> {
    if !pairs.contains("<par") {
        return Vec::new();
    }
    let src = parse_verse(source, version);
    let dst = parse_verse(dest, version);
    let (sw, dw) = (plain_words(&src), plain_words(&dst));
    let mut out = Vec::new();
    let mut rest = pairs;
    while let Some(pos) = rest.find("<par ") {
        let tail = &rest[pos..];
        let end = tail.find('>').map(|e| e + 1).unwrap_or(tail.len());
        let tag = &tail[..end];
        rest = &tail[end..];
        let a: Vec<String> = attr(tag, "a").into_iter().filter(|&i| i < src.len() && sw[i]).map(|i| meta_key(&src[i])).collect();
        let bi: Vec<usize> = attr(tag, "b").into_iter().filter(|&i| i < dst.len() && dw[i]).collect();
        let b: Vec<String> = bi.iter().map(|&i| meta_key(&dst[i])).collect();
        if a.is_empty() || b.is_empty() {
            continue;
        }
        let joined = b.join(";");
        let forms: Vec<String> = bi.iter().map(|&i| dst[i].text.clone()).collect();
        let candidates: Vec<String> = if a.len() > 1 {
            let content: Vec<String> = a.iter().filter(|k| !is_greek_article_key(k)).cloned().collect();
            if content.is_empty() { a } else { content }
        } else {
            a
        };
        let mut unique: Vec<String> = Vec::with_capacity(candidates.len());
        for k in candidates {
            if !unique.contains(&k) {
                unique.push(k);
            }
        }
        for (idx, k) in unique.into_iter().enumerate() {
            out.push((k, joined.clone(), if idx == 0 { forms.clone() } else { Vec::new() }));
        }
    }
    out
}

/// The memory of one project file.
#[derive(Default)]
pub struct Index {
    rows: HashMap<String, (u64, Vec<(String, String)>)>,
    counts: BTreeMap<String, HashMap<String, u32>>,
    /// How each Work Text word is written (lower case -> spellings and uses).
    forms: HashMap<String, HashMap<String, u32>>,
    pub pairs: u32,
}

impl Index {
    fn add(&mut self, list: &[(String, String)], sign: i64) {
        for (k, t) in list {
            let m = self.counts.entry(k.clone()).or_default();
            let c = m.entry(t.clone()).or_insert(0);
            *c = (*c as i64 + sign).max(0) as u32;
            if *c == 0 {
                m.remove(t);
            }
            self.pairs = (self.pairs as i64 + sign).max(0) as u32;
        }
    }

    /// Reads the verses again, re-parsing only those that changed.
    pub fn update(&mut self, conn: &Connection) -> Result<(), String> {
        let ctx = read_context(conn);
        let version = ctx.tokenizer_version;
        let has_work2 = ctx.work2_enabled
            && conn.prepare("SELECT pare_pares2 FROM pares LIMIT 0").is_ok()
            && conn.prepare("SELECT pare_texto_consulta1 FROM pares LIMIT 0").is_ok();
        let sql = if has_work2 {
            "SELECT pare_id, coalesce(pare_texto_origem,''), coalesce(pare_texto_destino,''), coalesce(pare_pares,''), coalesce(pare_texto_consulta1,''), coalesce(pare_pares2,'') FROM pares"
        } else {
            "SELECT pare_id, coalesce(pare_texto_origem,''), coalesce(pare_texto_destino,''), coalesce(pare_pares,''), '', '' FROM pares"
        };
        let mut st = conn
            .prepare(sql)
            .map_err(|e| format!("Not a project with verses: {}", e))?;
        let rows = st
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut seen: HashMap<String, ()> = HashMap::new();
        for (id, s, d, p, d2, p2) in rows.flatten() {
            let mut h = std::collections::hash_map::DefaultHasher::new();
            (&s, &d, &p, &d2, &p2).hash(&mut h);
            let hash = h.finish();
            seen.insert(id.clone(), ());
            if self.rows.get(&id).map(|r| r.0) == Some(hash) {
                continue;
            }
            if let Some((_, old)) = self.rows.remove(&id) {
                self.add(&old, -1);
            }
            let mut full = verse_pairs_forms(&s, &d, &p, version);
            if has_work2 && !p2.is_empty() {
                full.extend(verse_pairs_forms(&s, &d2, &p2, version));
            }
            for (_, _, ws) in &full {
                for w in ws {
                    *self.forms.entry(w.to_lowercase()).or_default().entry(w.clone()).or_insert(0) += 1;
                }
            }
            let list: Vec<(String, String)> = full.into_iter().map(|(k, t, _)| (k, t)).collect();
            self.add(&list, 1);
            self.rows.insert(id, (hash, list));
        }
        let gone: Vec<String> = self.rows.keys().filter(|k| !seen.contains_key(*k)).cloned().collect();
        for id in gone {
            if let Some((_, old)) = self.rows.remove(&id) {
                self.add(&old, -1);
            }
        }
        Ok(())
    }

    /// Incrementally updates a single verse row inside the in-memory TM index
    /// (called immediately after Confirm / Unlink so TM, ASP, and Scan reflect
    /// the change on the very next word without rescanning all verses).
    pub fn update_verse(&mut self, conn: &Connection, pare_id: &str) -> Result<(), String> {
        let ctx = read_context(conn);
        let version = ctx.tokenizer_version;
        let has_work2 = ctx.work2_enabled
            && conn.prepare("SELECT pare_pares2 FROM pares LIMIT 0").is_ok()
            && conn.prepare("SELECT pare_texto_consulta1 FROM pares LIMIT 0").is_ok();
        let sql = if has_work2 {
            "SELECT coalesce(pare_texto_origem,''), coalesce(pare_texto_destino,''), coalesce(pare_pares,''), coalesce(pare_texto_consulta1,''), coalesce(pare_pares2,'') FROM pares WHERE pare_id = ?1"
        } else {
            "SELECT coalesce(pare_texto_origem,''), coalesce(pare_texto_destino,''), coalesce(pare_pares,''), '', '' FROM pares WHERE pare_id = ?1"
        };
        let row = conn.query_row(sql, [pare_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        });
        let Ok((s, d, p, d2, p2)) = row else {
            if let Some((_, old)) = self.rows.remove(pare_id) {
                self.add(&old, -1);
            }
            return Ok(());
        };
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (&s, &d, &p, &d2, &p2).hash(&mut h);
        let hash = h.finish();
        if self.rows.get(pare_id).map(|r| r.0) == Some(hash) {
            return Ok(());
        }
        if let Some((_, old)) = self.rows.remove(pare_id) {
            self.add(&old, -1);
        }
        let mut full = verse_pairs_forms(&s, &d, &p, version);
        if has_work2 && !p2.is_empty() {
            full.extend(verse_pairs_forms(&s, &d2, &p2, version));
        }
        for (_, _, ws) in &full {
            for w in ws {
                *self.forms.entry(w.to_lowercase()).or_default().entry(w.clone()).or_insert(0) += 1;
            }
        }
        let list: Vec<(String, String)> = full.into_iter().map(|(k, t, _)| (k, t)).collect();
        self.add(&list, 1);
        self.rows.insert(pare_id.to_string(), (hash, list));
        Ok(())
    }

    /// Translations of a Source word (desktop: the stored key equals the
    /// lookup key or starts with it followed by another tag).
    pub fn lookup(&self, key: &str) -> HashMap<String, u32> {
        let mut out: HashMap<String, u32> = HashMap::new();
        if key.is_empty() {
            return out;
        }
        for (k, m) in self.counts.range(key.to_string()..) {
            if !k.starts_with(key) {
                break;
            }
            if k.len() > key.len() && !k[key.len()..].starts_with('<') {
                continue;
            }
            for (t, c) in m {
                *out.entry(t.clone()).or_insert(0) += c;
            }
        }
        out
    }

    /// The usual spelling of a Work Text word ("diyos" -> "Diyos").
    pub fn form(&self, lower: &str) -> Option<(String, u32)> {
        self.forms.get(lower)?.iter().max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(a.0))).map(|(f, c)| (f.clone(), *c))
    }

    /// Exports this index (optionally merged with linked indexes) into a
    /// portable, deterministic snapshot for `.tbmtm.json`.
    pub fn export_snapshot(own: &Index, linked: &[Arc<Index>]) -> TmSnapshot {
        let mut counts: BTreeMap<String, BTreeMap<String, u32>> = BTreeMap::new();
        let mut forms: BTreeMap<String, BTreeMap<String, u32>> = BTreeMap::new();
        let mut pairs: u32 = 0;
        for src in std::iter::once(own).chain(linked.iter().map(|a| a.as_ref())) {
            for (k, m) in &src.counts {
                let dst_m = counts.entry(k.clone()).or_default();
                for (t, &c) in m {
                    if c > 0 {
                        *dst_m.entry(t.clone()).or_insert(0) += c;
                        pairs = pairs.saturating_add(c);
                    }
                }
            }
            for (low, fm) in &src.forms {
                let dst_f = forms.entry(low.clone()).or_default();
                for (w, &c) in fm {
                    if c > 0 {
                        *dst_f.entry(w.clone()).or_insert(0) += c;
                    }
                }
            }
        }
        TmSnapshot { counts, forms, pairs }
    }

    /// Reconstructs an in-memory TM index from a portable `.tbmtm.json` snapshot.
    pub fn from_snapshot(snap: &TmSnapshot) -> Index {
        let mut idx = Index::default();
        for (k, m) in &snap.counts {
            let entry = idx.counts.entry(k.clone()).or_default();
            for (t, &c) in m {
                if c > 0 {
                    *entry.entry(t.clone()).or_insert(0) += c;
                    idx.pairs = idx.pairs.saturating_add(c);
                }
            }
        }
        for (low, fm) in &snap.forms {
            let entry = idx.forms.entry(low.clone()).or_default();
            for (w, &c) in fm {
                if c > 0 {
                    *entry.entry(w.clone()).or_insert(0) += c;
                }
            }
        }
        idx
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct TmSnapshot {
    #[serde(default)]
    pub counts: BTreeMap<String, BTreeMap<String, u32>>,
    #[serde(default)]
    pub forms: BTreeMap<String, BTreeMap<String, u32>>,
    #[serde(default)]
    pub pairs: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct TmAspBundle {
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub app_version: String,
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub exported_at: String,
    #[serde(default)]
    pub tm: TmSnapshot,
    #[serde(default)]
    pub asp: Option<serde_json::Value>,
}

fn is_json_bundle(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("json"))
        .unwrap_or(false)
}

pub fn load_bundle_file(path: &Path) -> Result<TmAspBundle, String> {
    let raw = std::fs::read_to_string(path).map_err(|e| format!("Cannot read TM bundle: {}", e))?;
    serde_json::from_str::<TmAspBundle>(&raw).map_err(|e| format!("Invalid TM+ASP JSON bundle: {}", e))
}

type Stamp = (i64, u64, i64, u64);

fn file_stamp(p: &Path) -> (i64, u64) {
    match std::fs::metadata(p) {
        Ok(m) => {
            let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0);
            (t, m.len())
        }
        Err(_) => (-1, 0),
    }
}

fn stamp(p: &Path) -> Stamp {
    let (a, b) = file_stamp(p);
    let mut wal = p.as_os_str().to_owned();
    wal.push("-wal");
    let (c, d) = file_stamp(Path::new(&wal));
    (a, b, c, d)
}

struct Cached {
    stamp: Stamp,
    index: Arc<Index>,
}

fn cache() -> &'static Mutex<HashMap<PathBuf, Cached>> {
    static C: OnceLock<Mutex<HashMap<PathBuf, Cached>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

fn open_read_only(path: &Path) -> Result<Connection, String> {
    if path.to_string_lossy().starts_with("/proc/self/fd/") {
        return crate::dict::open_dictionary(path).map_err(|e| e.replace("dictionary", "project"));
    }
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|e| format!("Cannot open the project: {}", e))?;
    let _ = c.busy_timeout(std::time::Duration::from_secs(3));
    Ok(c)
}

/// The memory of a project file, kept up to date with the file (desktop:
/// a linked project saved elsewhere shows its new links at the next lookup).
pub fn index_for(path: &Path) -> Result<Arc<Index>, String> {
    let now = stamp(path);
    let mut map = cache().lock().map_err(|_| "lock poisoned".to_string())?;
    if let Some(c) = map.get(path) {
        if c.stamp == now {
            return Ok(c.index.clone());
        }
    }
    if is_json_bundle(path) {
        let bundle = load_bundle_file(path)?;
        let arc = Arc::new(Index::from_snapshot(&bundle.tm));
        map.insert(path.to_path_buf(), Cached { stamp: now, index: arc.clone() });
        return Ok(arc);
    }
    let conn = open_read_only(path)?;
    let mut idx = match map.remove(path) {
        Some(c) => Arc::try_unwrap(c.index).unwrap_or_default(),
        None => Index::default(),
    };
    idx.update(&conn)?;
    let arc = Arc::new(idx);
    map.insert(path.to_path_buf(), Cached { stamp: now, index: arc.clone() });
    Ok(arc)
}

/// Immediately refreshes one verse in the cached TM index for `path`
/// after `save_verse_pairs` writes to SQLite, updating its stamp so the
/// next lookup sees the new/removed link without rescanning all verses.
pub fn refresh_verse(path: &Path, conn: &Connection, pare_id: &str) {
    let Ok(mut map) = cache().lock() else { return };
    if let Some(c) = map.remove(path) {
        if let Ok(mut idx) = Arc::try_unwrap(c.index) {
            if idx.update_verse(conn, pare_id).is_ok() {
                map.insert(path.to_path_buf(), Cached { stamp: stamp(path), index: Arc::new(idx) });
            }
        }
    }
}

/// Forgets a file (a linked project removed from the list).
pub fn forget(path: &Path) {
    if let Ok(mut m) = cache().lock() {
        m.remove(path);
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Alternative {
    /// The Work Text words, separated by spaces (desktop shows ';' as ' ').
    pub translation: String,
    /// The words one by one, as stored (lower case).
    pub words: Vec<String>,
    /// The words as they are usually written in the Work Texts.
    pub forms: Vec<String>,
    /// All uses: this project plus the linked projects.
    pub occurrences: u32,
    /// Uses found in linked projects.
    pub linked: u32,
}

/// Translations of the Source word with `key`, most used first (desktop
/// SortTranslationAlternatives: by count, then alphabetically).
pub fn alternatives(own: &Index, linked: &[Arc<Index>], key: &str) -> Vec<Alternative> {
    let mut map: HashMap<String, (u32, u32)> = HashMap::new();
    for (t, c) in own.lookup(key) {
        map.entry(t).or_default().0 += c;
    }
    for l in linked {
        for (t, c) in l.lookup(key) {
            let e = map.entry(t).or_default();
            e.0 += c;
            e.1 += c;
        }
    }
    let mut v: Vec<Alternative> = map
        .into_iter()
        .filter(|(_, (n, _))| *n > 0)
        .map(|(t, (n, l))| {
            let words: Vec<String> = t.split(';').map(str::to_string).collect();
            let forms = words
                .iter()
                .map(|w| {
                    std::iter::once(own)
                        .chain(linked.iter().map(|a| a.as_ref()))
                        .filter_map(|i| i.form(w))
                        .max_by_key(|x| x.1)
                        .map(|x| x.0)
                        .unwrap_or_else(|| w.clone())
                })
                .collect::<Vec<_>>();
            Alternative { translation: forms.join(" "), words, forms, occurrences: n, linked: l }
        })
        .collect();
    v.sort_by(|a, b| b.occurrences.cmp(&a.occurrences).then_with(|| a.words.join(";").cmp(&b.words.join(";"))));
    v
}

/// One line per linked project in the project's phone-only key: "name\tpath\tsource".
pub fn parse_list(raw: &str) -> Vec<(String, String, String)> {
    raw.lines()
        .filter_map(|l| {
            let mut p = l.splitn(3, '\t');
            let name = p.next()?.trim().to_string();
            let path = p.next()?.trim().to_string();
            let source = p.next().unwrap_or("").trim().to_string();
            if path.is_empty() {
                None
            } else {
                Some((name, path, source))
            }
        })
        .collect()
}

pub fn join_list(items: &[(String, String, String)]) -> String {
    items.iter().map(|(n, p, s)| format!("{}\t{}\t{}", n.replace(['\t', '\n'], " "), p, s)).collect::<Vec<_>>().join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    const SRC: &str = "Καὶ<WG2532><WTCONJ l=\"καί\"> εἶπεν<WG2036><WTV-2AAI-3S l=\"λέγω\"> ὁ<WG3588><WTT-NSM l=\"ὁ\"> θεός<WG2316><WTN-NSM l=\"θεός\">";
    const DST: &str = "At sinabi ng Diyos <FI>na<Fi> ito";

    #[test]
    fn meta_key_follows_the_desktop() {
        let s = parse_verse(SRC, 1);
        let w: Vec<&Syn> = s.iter().filter(|x| x.kind == Kind::Word).collect();
        assert_eq!(meta_key(w[3]), "<wg2316><wtn-nsm l=\"θεός\">");
        let d = parse_verse("Diyos", 1);
        assert_eq!(meta_key(&d[0]), "diyos");
    }

    #[test]
    fn pairs_skip_added_words_and_join_phrases() {
        // θεός (piece 6) -> "ng Diyos" (pieces 4, 6); ὁ (4) -> "na" (added word, skipped)
        let p = verse_pairs(SRC, DST, "<par a=\"6\" b=\"4,6\"/><par a=\"4\" b=\"9\"/>", 1);
        assert_eq!(p, vec![("<wg2316><wtn-nsm l=\"θεός\">".to_string(), "ng;diyos".to_string())]);
    }

    #[test]
    fn lookup_matches_strong_prefix_and_counts_linked() {
        let mut own = Index::default();
        own.add(&[("<wg2316><wtn-nsm l=\"θεός\">".into(), "diyos".into()), ("<wg2316><wtn-gsm l=\"θεός\">".into(), "diyos".into()), ("<wg23160>".into(), "x".into())], 1);
        let mut other = Index::default();
        other.add(&[("<wg2316><wtn-nsm l=\"θεός\">".into(), "ng;diyos".into()), ("<wg2316>".into(), "diyos".into())], 1);
        let alts = alternatives(&own, &[Arc::new(other)], "<wg2316>");
        assert_eq!(alts.len(), 2);
        assert_eq!((alts[0].words.join(";").as_str(), alts[0].occurrences, alts[0].linked), ("diyos", 3, 1));
        assert_eq!((alts[1].words.join(";").as_str(), alts[1].occurrences, alts[1].linked), ("ng;diyos", 1, 1));
    }

    #[test]
    fn index_updates_only_changed_verses() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE info (id TEXT, valor TEXT); CREATE TABLE pares (pare_id TEXT, pare_texto_origem TEXT, pare_texto_destino TEXT, pare_pares TEXT);").unwrap();
        c.execute("INSERT INTO pares VALUES ('1,1,1', ?1, ?2, '<par a=\"6\" b=\"6\"/>')", [SRC, DST]).unwrap();
        let mut idx = Index::default();
        idx.update(&c).unwrap();
        assert_eq!(idx.pairs, 1);
        c.execute("UPDATE pares SET pare_pares = '<par a=\"6\" b=\"4,6\"/><par a=\"2\" b=\"2\"/>'", []).unwrap();
        idx.update(&c).unwrap();
        assert_eq!(idx.pairs, 2);
        assert_eq!(idx.lookup("<wg2316>").get("ng;diyos"), Some(&1));
        assert_eq!(idx.form("diyos").map(|f| f.0), Some("Diyos".to_string()));
        assert!(idx.lookup("<wg2316>").get("diyos").is_none());
        c.execute("DELETE FROM pares", []).unwrap();
        idx.update(&c).unwrap();
        assert_eq!(idx.pairs, 0);
    }

    #[test]
    fn work2_contributes_to_translation_memory() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE info (id TEXT, valor TEXT);
             CREATE TABLE pares (pare_id TEXT, pare_texto_origem TEXT, pare_texto_destino TEXT, pare_pares TEXT, pare_texto_consulta1 TEXT, pare_pares2 TEXT);",
        )
        .unwrap();
        c.execute("INSERT INTO info VALUES (?1, '1')", [crate::tbm::KEY_DEST2_ENABLED]).unwrap();
        let dst2 = "And God said";
        c.execute(
            "INSERT INTO pares VALUES ('1,1,1', ?1, ?2, '<par a=\"6\" b=\"6\"/>', ?3, '<par a=\"6\" b=\"2\"/>')",
            [SRC, DST, dst2],
        )
        .unwrap();
        let mut idx = Index::default();
        idx.update(&c).unwrap();
        assert_eq!(idx.pairs, 2);
        let hits = idx.lookup("<wg2316>");
        assert_eq!(hits.get("diyos"), Some(&1));
        assert_eq!(hits.get("god"), Some(&1));
    }

    #[test]
    fn update_verse_updates_tm_in_real_time() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE info (id TEXT, valor TEXT);
             CREATE TABLE pares (pare_id TEXT, pare_texto_origem TEXT, pare_texto_destino TEXT, pare_pares TEXT);",
        )
        .unwrap();
        c.execute(
            "INSERT INTO pares VALUES ('1,1,1', ?1, ?2, '')",
            [SRC, DST],
        )
        .unwrap();
        let mut idx = Index::default();
        idx.update(&c).unwrap();
        assert_eq!(idx.pairs, 0);

        c.execute(
            "UPDATE pares SET pare_pares = ?1 WHERE pare_id = '1,1,1'",
            [r#"<par a="6" b="6"/>"#],
        )
        .unwrap();
        idx.update_verse(&c, "1,1,1").unwrap();
        assert_eq!(idx.pairs, 1);
        assert_eq!(idx.lookup("<wg2316>").get("diyos"), Some(&1));

        c.execute("UPDATE pares SET pare_pares = '' WHERE pare_id = '1,1,1'", []).unwrap();
        idx.update_verse(&c, "1,1,1").unwrap();
        assert_eq!(idx.pairs, 0);
        assert!(idx.lookup("<wg2316>").get("diyos").is_none());
    }

    #[test]
    fn multi_source_word_links_index_all_content_source_words() {
        // Article + noun ("ὁ θεός", pieces 4 and 6) -> "Diyos" (piece 6):
        // indexes under θεός (<wg2316>) without polluting the article ὁ (<wg3588>).
        let p = verse_pairs(SRC, DST, r#"<par a="4,6" b="6"/>"#, 1);
        assert_eq!(p, vec![(r#"<wg2316><wtn-nsm l="θεός">"#.to_string(), "diyos".to_string())]);

        // Two content Source words ("εἶπεν θεός", pieces 2 and 6) -> "sinabi" (piece 2):
        // indexes under BOTH Source words.
        let p2 = verse_pairs(SRC, DST, r#"<par a="2,6" b="2"/>"#, 1);
        assert_eq!(
            p2,
            vec![
                (r#"<wg2036><wtv-2aai-3s l="λέγω">"#.to_string(), "sinabi".to_string()),
                (r#"<wg2316><wtn-nsm l="θεός">"#.to_string(), "sinabi".to_string()),
            ]
        );
    }

    #[test]
    fn list_round_trip() {
        let l = vec![("AMB NT.tbm".to_string(), "/proc/self/fd/9".to_string(), "content://x".to_string())];
        assert_eq!(parse_list(&join_list(&l)), l);
    }

    #[test]
    fn tm_bundle_roundtrip_lookup_and_forms() {
        let mut own = Index::default();
        own.add(&[("<wg2316><wtn-nsm>".to_string(), "diyos".to_string())], 1);
        own.forms.entry("diyos".to_string()).or_default().insert("Diyos".to_string(), 1);
        let snap = Index::export_snapshot(&own, &[]);
        let bundle = TmAspBundle {
            format: "tbm-tm-asp-v1".to_string(),
            app_version: "0.4.58".to_string(),
            project: "AMB".to_string(),
            exported_at: "2026-12-21T00:00:00Z".to_string(),
            tm: snap,
            asp: Some(serde_json::json!({"version": 1})),
        };
        let encoded = serde_json::to_string(&bundle).unwrap();
        let decoded: TmAspBundle = serde_json::from_str(&encoded).unwrap();
        let restored = Arc::new(Index::from_snapshot(&decoded.tm));
        assert_eq!(restored.pairs, 1);
        let empty = Index::default();
        let alts = alternatives(&empty, &[restored], "<wg2316>");
        assert_eq!(alts.len(), 1);
        assert_eq!(alts[0].translation, "Diyos");
        assert_eq!(alts[0].linked, 1);
    }
}

#[cfg(test)]
mod real_tests {
    #[test]
    #[ignore]
    fn real_project() {
        let p = std::env::var("TBM_REAL").unwrap();
        let t = std::time::Instant::now();
        let i = super::index_for(std::path::Path::new(&p)).unwrap();
        println!("pairs {} in {:?}", i.pairs, t.elapsed());
        let t = std::time::Instant::now();
        let _ = super::index_for(std::path::Path::new(&p)).unwrap();
        println!("again {:?}", t.elapsed());
        let c = rusqlite::Connection::open(&p).unwrap();
        let mut idx = super::Index::default();
        idx.update(&c).unwrap();
        let t = std::time::Instant::now();
        idx.update(&c).unwrap();
        println!("re-read unchanged {:?}", t.elapsed());
        for k in ["<wg2316>", "<wg3588>", "<wg2532>", "<wg1093>"] {
            let a = super::alternatives(&i, &[], k);
            println!("{} {:?}", k, a.iter().take(5).map(|x| (x.translation.clone(), x.occurrences)).collect::<Vec<_>>());
        }
    }
}
