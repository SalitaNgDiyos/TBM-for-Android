// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//! Patch files, as the desktop's patchfile.pas and project_patch_applier.pas make and apply them:
//! a zlib-compressed text, one verse per line with tab-separated fields
//! `reference, Source text, Work Text, links, comments, status`, comments written with
//! `<crlf/>` and `<lf/>` for line breaks, and an optional first line
//! `@status.catalog<TAB>[json]` with the project's statuses.

use crate::tbm::*;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};

#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub reference: String,
    pub source: String,
    pub work: String,
    pub pairs: String,
    /// Comments with the line breaks as `<crlf/>` / `<lf/>` (the form kept in a patch).
    pub comments: String,
    pub status: i32,
}

#[derive(Clone, Debug, Default)]
pub struct Patch {
    pub catalog: String,
    pub entries: Vec<Entry>,
}

/// Comments for a patch line (desktop FormatComments).
pub fn format_comments(c: &str) -> String {
    c.replace("\r\n", "<crlf/>").replace('\n', "<lf/>")
}

fn catalog_json(conn: &Connection) -> String {
    let defs = read_statuses(conn);
    let items: Vec<String> = defs
        .iter()
        .map(|s| {
            format!(
                "{{\"id\":{},\"caption\":{},\"color\":{},\"display_order\":{}}}",
                s.id,
                serde_json::to_string(&s.caption).unwrap_or_default(),
                serde_json::to_string(&s.color).unwrap_or_default(),
                s.order
            )
        })
        .collect();
    format!("[{}]", items.join(","))
}

/// The entries for the given verse references, from the project's active Work Text.
pub fn collect(conn: &Connection, refs: &[String]) -> Result<Patch, String> {
    let mut stmt = conn
        .prepare("SELECT pare_texto_origem, pare_texto_destino, pare_pares, pare_comentarios, pare_situacao FROM pares WHERE pare_id = ?1")
        .map_err(|e| e.to_string())?;
    let mut patch = Patch { catalog: catalog_json(conn), entries: Vec::new() };
    for r in refs {
        let row = stmt.query_row(params![r], |x| {
            Ok((
                x.get::<_, Option<String>>(0)?.unwrap_or_default(),
                x.get::<_, Option<String>>(1)?.unwrap_or_default(),
                x.get::<_, Option<String>>(2)?.unwrap_or_default(),
                x.get::<_, Option<String>>(3)?.unwrap_or_default(),
                x.get::<_, Option<i32>>(4)?.unwrap_or(0),
            ))
        });
        if let Ok((source, work, pairs, comments, status)) = row {
            patch.entries.push(Entry { reference: r.clone(), source, work, pairs, comments: format_comments(&comments), status });
        }
    }
    Ok(patch)
}

/// The patch as the compressed bytes of a patch file.
pub fn to_bytes(p: &Patch) -> Result<Vec<u8>, String> {
    let mut text = String::new();
    if !p.catalog.is_empty() {
        text.push_str(&format!("@status.catalog\t{}\n", p.catalog));
    }
    for e in &p.entries {
        text.push_str(&format!("{}\t{}\t{}\t{}\t{}\t{}\n", e.reference, e.source, e.work, e.pairs, e.comments, e.status));
    }
    let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::best());
    enc.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
    enc.finish().map_err(|e| e.to_string())
}

/// Reads a patch file (compressed as the desktop writes it; plain text is accepted too).
pub fn from_bytes(bytes: &[u8]) -> Result<Patch, String> {
    let mut text = String::new();
    let mut dec = flate2::read::ZlibDecoder::new(bytes);
    if dec.read_to_string(&mut text).is_err() {
        text = String::from_utf8_lossy(bytes).to_string();
        if !(text.contains('\t') && (text.contains("@status.catalog") || text.contains(','))) {
            return Err("This file is not a patch file.".to_string());
        }
    }
    let mut p = Patch::default();
    for line in text.split('\n') {
        let line = line.trim_end_matches('\r');
        let f: Vec<&str> = line.split('\t').collect();
        if f.len() >= 2 && f[0] == "@status.catalog" {
            p.catalog = f[1].to_string();
            continue;
        }
        if f.len() < 6 || parse_ref(f[0]).is_none() {
            continue;
        }
        p.entries.push(Entry {
            reference: f[0].to_string(),
            source: f[1].to_string(),
            work: f[2].to_string(),
            pairs: f[3].to_string(),
            comments: f[4].to_string(),
            status: f[5].trim().parse().unwrap_or(0),
        });
    }
    if p.entries.is_empty() {
        return Err("This patch file has no verses.".to_string());
    }
    Ok(p)
}

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// Differs from the project: applying it changes the verse.
    New,
    /// Identical to what the project has.
    Same,
    /// The project has no such verse.
    Missing,
}

pub fn kind_of(conn: &Connection, e: &Entry) -> Kind {
    let row = conn.query_row(
        "SELECT pare_texto_origem, pare_texto_destino, pare_pares, pare_comentarios, pare_situacao FROM pares WHERE pare_id = ?1",
        params![e.reference],
        |x| {
            Ok((
                x.get::<_, Option<String>>(0)?.unwrap_or_default(),
                x.get::<_, Option<String>>(1)?.unwrap_or_default(),
                x.get::<_, Option<String>>(2)?.unwrap_or_default(),
                x.get::<_, Option<String>>(3)?.unwrap_or_default(),
                x.get::<_, Option<i32>>(4)?.unwrap_or(0),
            ))
        },
    );
    match row {
        Err(_) => Kind::Missing,
        Ok((s, w, p, c, st)) => {
            if s == e.source && w == e.work && p == e.pairs && format_comments(&c) == e.comments && st == e.status {
                Kind::Same
            } else {
                Kind::New
            }
        }
    }
}

// ---- word-correction patches (Timotheos): "Target word(s): ... / New word(s): ..." in the comments ----

pub fn word_correction(comments: &str) -> Option<(String, String)> {
    let text = comments.replace("<crlf/>", "\n").replace("<lf/>", "\n").replace("\r\n", "\n");
    let (mut target, mut new) = (String::new(), String::new());
    for line in text.lines() {
        let l = line.trim();
        if target.is_empty() {
            if let Some(r) = l.strip_prefix("Target word(s):") {
                target = r.trim().to_string();
                continue;
            }
        }
        if new.is_empty() {
            if let Some(r) = l.strip_prefix("New word(s):") {
                new = r.trim().to_string();
            }
        }
    }
    if target.is_empty() || new.is_empty() {
        None
    } else {
        Some((target, new))
    }
}

fn apply_word_correction(existing: &str, target: &str, new: &str) -> String {
    if existing.is_empty() || target.is_empty() {
        return existing.to_string();
    }
    if let Some(i) = existing.find(target) {
        return format!("{}{}{}", &existing[..i], new, &existing[i + target.len()..]);
    }
    let (le, lt) = (existing.to_lowercase(), target.to_lowercase());
    if le.len() == existing.len() {
        if let Some(i) = le.find(&lt) {
            return format!("{}{}{}", &existing[..i], new, &existing[i + target.len()..]);
        }
    }
    existing.to_string()
}

fn merge_correction_comments(existing: &str, patch_comments: &str) -> String {
    let np = patch_comments.replace("<crlf/>", "\r\n").replace("<lf/>", "\n");
    if np.trim().is_empty() {
        return existing.to_string();
    }
    if existing.trim().is_empty() {
        return np;
    }
    if existing.contains(&np) {
        return existing.to_string();
    }
    format!("{}\r\n---\r\n{}", existing, np)
}

// ---- statuses ----

#[derive(Serialize, Debug, Clone)]
pub struct StatusPlan {
    pub patch_id: i32,
    pub caption: String,
    /// The project status it is applied as (the same one when the two catalogs agree).
    pub project_id: i32,
    /// The patch and the project describe this status differently (or the project has no such id).
    pub differs: bool,
}

fn parse_catalog(json: &str) -> Vec<StatusDef> {
    let Ok(serde_json::Value::Array(items)) = serde_json::from_str::<serde_json::Value>(json) else { return Vec::new() };
    items
        .iter()
        .enumerate()
        .filter_map(|(i, it)| {
            let id = it.get("id").and_then(|v| v.as_i64())? as i32;
            Some(StatusDef {
                id,
                caption: it.get("caption").and_then(|v| v.as_str()).unwrap_or("").trim().to_string(),
                color: it.get("color").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                order: it.get("display_order").and_then(|v| v.as_i64()).map(|v| v as i32).unwrap_or(i as i32),
            })
        })
        .collect()
}

/// The statuses the selected entries use and how each lands in this project: by the same
/// definition when the catalogs agree, else by the same caption, else by the same id, else
/// the project's first status (the desktop asks you; the phone shows its choice for you to change).
pub fn status_plan(conn: &Connection, p: &Patch, selected: Option<&HashSet<String>>) -> Vec<StatusPlan> {
    let project = read_statuses(conn);
    let patch_defs = parse_catalog(&p.catalog);
    let mut used: Vec<i32> = p
        .entries
        .iter()
        .filter(|e| selected.map_or(true, |s| s.contains(&e.reference)))
        .map(|e| e.status)
        .collect();
    used.sort();
    used.dedup();
    used.into_iter()
        .map(|id| {
            let pd = patch_defs.iter().find(|d| d.id == id);
            let same_id = project.iter().find(|d| d.id == id);
            let caption = pd.map(|d| d.caption.clone()).filter(|c| !c.is_empty()).or_else(|| same_id.map(|d| d.caption.clone())).unwrap_or_else(|| format!("Status {}", id));
            let agrees = match (pd, same_id) {
                (Some(a), Some(b)) => a.caption.eq_ignore_ascii_case(&b.caption) && a.color.eq_ignore_ascii_case(&b.color) && a.order == b.order,
                (None, Some(_)) => true,
                _ => false,
            };
            let project_id = if agrees {
                id
            } else if let Some(m) = pd.and_then(|a| project.iter().find(|d| d.caption.eq_ignore_ascii_case(&a.caption))) {
                m.id
            } else if same_id.is_some() {
                id
            } else {
                project.first().map(|d| d.id).unwrap_or(0)
            };
            StatusPlan { patch_id: id, caption, project_id, differs: !agrees }
        })
        .collect()
}

#[derive(Serialize, Debug, Default)]
pub struct Applied {
    pub updated: usize,
    pub missing: usize,
    pub same: usize,
}

/// Applies the selected entries (all when `selected` is None). Verses the patch holds identically
/// are left alone; verses the project does not have are counted as missing.
pub fn apply(conn: &mut Connection, p: &Patch, selected: Option<&HashSet<String>>, map: &HashMap<i32, i32>) -> Result<Applied, String> {
    let mut out = Applied::default();
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for e in &p.entries {
        if selected.map_or(false, |s| !s.contains(&e.reference)) {
            continue;
        }
        match kind_of(&tx, e) {
            Kind::Missing => {
                out.missing += 1;
                continue;
            }
            Kind::Same => {
                out.same += 1;
                continue;
            }
            Kind::New => {}
        }
        if let Some((target, new)) = word_correction(&e.comments) {
            let (dst, com): (String, String) = tx
                .query_row("SELECT pare_texto_destino, pare_comentarios FROM pares WHERE pare_id = ?1", params![e.reference], |r| {
                    Ok((r.get::<_, Option<String>>(0)?.unwrap_or_default(), r.get::<_, Option<String>>(1)?.unwrap_or_default()))
                })
                .map_err(|x| x.to_string())?;
            tx.execute(
                "UPDATE pares SET pare_texto_destino = ?1, pare_comentarios = ?2 WHERE pare_id = ?3",
                params![apply_word_correction(&dst, &target, &new), merge_correction_comments(&com, &e.comments), e.reference],
            )
            .map_err(|x| x.to_string())?;
        } else {
            let status = map.get(&e.status).copied().unwrap_or(e.status);
            tx.execute(
                "UPDATE pares SET pare_texto_origem = ?1, pare_texto_destino = ?2, pare_pares = ?3, pare_comentarios = ?4, pare_situacao = ?5 WHERE pare_id = ?6",
                params![e.source, e.work, e.pairs, e.comments.replace("<crlf/>", "\r\n").replace("<lf/>", "\n"), status, e.reference],
            )
            .map_err(|x| x.to_string())?;
        }
        out.updated += 1;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(out)
}

/// The verses of a chapter that a finished chapter is judged by: every verse that has Source text.
/// Returns (all references in verse order, whether every such verse has the last status).
pub fn chapter_state(conn: &Connection, book: i32, chapter: i32) -> Result<(Vec<String>, bool), String> {
    let mut stmt = conn
        .prepare("SELECT pare_id, pare_texto_origem, pare_situacao FROM pares WHERE pare_id LIKE ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![format!("{},{},%", book, chapter)], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?.unwrap_or_default(), r.get::<_, Option<i32>>(2)?.unwrap_or(0)))
        })
        .map_err(|e| e.to_string())?;
    let statuses = read_statuses(conn);
    let last = statuses.last().map(|s| s.id).unwrap_or(3);
    let mut all: Vec<(i32, String)> = Vec::new();
    let (mut counted, mut done) = (0, 0);
    for row in rows.flatten() {
        let Some((b, c, v)) = parse_ref(&row.0) else { continue };
        if b != book || c != chapter {
            continue;
        }
        all.push((v, row.0.clone()));
        if !crate::dig::plain(&row.1).is_empty() {
            counted += 1;
            if row.2 == last {
                done += 1;
            }
        }
    }
    all.sort_by_key(|x| x.0);
    Ok((all.into_iter().map(|x| x.1).collect(), counted > 0 && counted == done))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE info (id TEXT PRIMARY KEY, valor TEXT);
             CREATE TABLE pares (pare_id TEXT, pare_texto_origem TEXT, pare_texto_destino TEXT, pare_pares TEXT, pare_comentarios TEXT, pare_situacao INTEGER);
             INSERT INTO pares VALUES ('1,1,1','In <wt>arche<WG746>','Sa simula','<par a=\"0\" b=\"0\">','',1);
             INSERT INTO pares VALUES ('1,1,2','And earth','At lupa','','a\r\nb',3);
             INSERT INTO pares VALUES ('1,2,1','Chap two','','', '',0);",
        )
        .unwrap();
        c
    }

    #[test]
    fn patch_round_trips_through_the_compressed_file() {
        let c = project();
        let p = collect(&c, &["1,1,1".to_string(), "1,1,2".to_string(), "9,9,9".to_string()]).unwrap();
        assert_eq!(p.entries.len(), 2);
        assert_eq!(p.entries[1].comments, "a<crlf/>b");
        let q = from_bytes(&to_bytes(&p).unwrap()).unwrap();
        assert_eq!(q.entries, p.entries);
        assert!(q.catalog.starts_with("[{\"id\":0,"), "{}", q.catalog);
    }

    #[test]
    fn reading_a_plain_or_wrong_file() {
        let plain = "@status.catalog\t[]\n1,1,1\ta\tb\tc\t\t2\n";
        let p = from_bytes(plain.as_bytes()).unwrap();
        assert_eq!(p.entries[0].status, 2);
        assert!(from_bytes(b"hello").is_err());
    }

    #[test]
    fn apply_updates_changed_verses_and_counts_the_rest() {
        let mut c = project();
        let mut p = collect(&c, &["1,1,1".to_string(), "1,1,2".to_string()]).unwrap();
        p.entries[0].work = "Nang una".to_string();
        p.entries[0].status = 3;
        p.entries.push(Entry { reference: "5,5,5".into(), source: "x".into(), work: "y".into(), pairs: String::new(), comments: String::new(), status: 0 });
        assert_eq!(kind_of(&c, &p.entries[0]), Kind::New);
        assert_eq!(kind_of(&c, &p.entries[1]), Kind::Same);
        let r = apply(&mut c, &p, None, &HashMap::new()).unwrap();
        assert_eq!((r.updated, r.same, r.missing), (1, 1, 1));
        let (w, st): (String, i32) = c.query_row("SELECT pare_texto_destino, pare_situacao FROM pares WHERE pare_id='1,1,1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((w.as_str(), st), ("Nang una", 3));
    }

    #[test]
    fn status_ids_follow_the_chosen_map_and_selection() {
        let mut c = project();
        let mut p = collect(&c, &["1,1,1".to_string()]).unwrap();
        p.entries[0].work = "Nang una".to_string();
        p.entries[0].status = 2;
        let mut map = HashMap::new();
        map.insert(2, 3);
        let only: HashSet<String> = ["1,1,2".to_string()].into_iter().collect();
        assert_eq!(apply(&mut c, &p, Some(&only), &map).unwrap().updated, 0);
        assert_eq!(apply(&mut c, &p, None, &map).unwrap().updated, 1);
        let st: i32 = c.query_row("SELECT pare_situacao FROM pares WHERE pare_id='1,1,1'", [], |r| r.get(0)).unwrap();
        assert_eq!(st, 3);
        let plan = status_plan(&c, &p, None);
        assert_eq!(plan.len(), 1);
        assert!(!plan[0].differs);
    }

    #[test]
    fn a_status_the_project_calls_differently_is_matched_by_caption() {
        let c = project();
        c.execute_batch("INSERT INTO info VALUES ('status.catalog','[{\"id\":10,\"caption\":\"Draft\",\"color\":\"#FF0000\",\"display_order\":0},{\"id\":11,\"caption\":\"Done\",\"color\":\"#008000\",\"display_order\":1}]');").unwrap();
        let p = Patch {
            catalog: "[{\"id\":0,\"caption\":\"Draft\",\"color\":\"#FF0000\",\"display_order\":0},{\"id\":3,\"caption\":\"Done\",\"color\":\"#008000\",\"display_order\":3}]".to_string(),
            entries: vec![
                Entry { reference: "1,1,1".into(), source: String::new(), work: String::new(), pairs: String::new(), comments: String::new(), status: 3 },
                Entry { reference: "1,1,2".into(), source: String::new(), work: String::new(), pairs: String::new(), comments: String::new(), status: 0 },
            ],
        };
        let plan = status_plan(&c, &p, None);
        assert_eq!((plan[0].patch_id, plan[0].project_id, plan[0].differs), (0, 10, true));
        assert_eq!((plan[1].patch_id, plan[1].project_id, plan[1].differs), (3, 11, true));
    }

    #[test]
    fn word_corrections_change_the_word_and_keep_the_comment() {
        let mut c = project();
        let p = Patch {
            catalog: String::new(),
            entries: vec![Entry {
                reference: "1,1,1".into(),
                source: String::new(),
                work: String::new(),
                pairs: String::new(),
                comments: "Target word(s): simula<crlf/>New word(s): umpisa".into(),
                status: 0,
            }],
        };
        apply(&mut c, &p, None, &HashMap::new()).unwrap();
        let (w, com): (String, String) = c.query_row("SELECT pare_texto_destino, pare_comentarios FROM pares WHERE pare_id='1,1,1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(w, "Sa umpisa");
        assert!(com.contains("New word(s): umpisa"));
    }

    #[test]
    fn a_chapter_is_finished_when_every_verse_with_source_has_the_last_status() {
        let c = project();
        let (refs, done) = chapter_state(&c, 1, 1).unwrap();
        assert_eq!(refs, vec!["1,1,1", "1,1,2"]);
        assert!(!done);
        c.execute_batch("UPDATE pares SET pare_situacao = 3 WHERE pare_id = '1,1,1';").unwrap();
        assert!(chapter_state(&c, 1, 1).unwrap().1);
        assert!(!chapter_state(&c, 1, 2).unwrap().1);
    }
}
