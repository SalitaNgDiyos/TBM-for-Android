// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//! Project settings -> Texts on the project file, ported from The Bible Maker
//! desktop app: the short title of each text, Clear text, Replace text (the
//! whole text, or chosen books / chapters / verses) and Add Bible books, with
//! the desktop's rules for word links and verse status (TProject.ClearText,
//! ImportTheWordModuleWithLayout, ApplyVerseTexts, SetCurrentVerseText and
//! project_book_import.PrepareProjectRows).
//! Nothing here depends on Tauri, so `cargo test` covers it.
use crate::import::{self, remap_pairs, verse_words, ImportSource, FIRST_APOCRYPHA_BOOK};
use crate::publish::{detect_scope, kjv_slots};
use crate::tbm::*;
use rusqlite::{params, Connection, OptionalExtension};
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, HashSet};

/// One verse a text change would alter (the preview before Replace).
#[derive(serde::Serialize, Debug, Clone)]
pub struct DiffItem {
    pub pare_id: String,
    pub label: String,
    pub before: String,
    pub after: String,
}

thread_local! {
    static PREVIEW: Cell<bool> = Cell::new(false);
    static DIFFS: RefCell<Vec<DiffItem>> = RefCell::new(Vec::new());
}

/// Ends an import transaction: committed normally, rolled back in a preview.
fn end_tx(tx: rusqlite::Transaction) -> Result<(), String> {
    if PREVIEW.with(|p| p.get()) {
        tx.rollback().map_err(|e| e.to_string())
    } else {
        tx.commit().map_err(|e| e.to_string())
    }
}

/// Runs `work` as a dry run: nothing is saved, and the verses it would change
/// come back with their text before and after.
pub fn preview<F>(work: F) -> Result<(ApplyResult, Vec<DiffItem>), String>
where
    F: FnOnce() -> Result<ApplyResult, String>,
{
    PREVIEW.with(|p| p.set(true));
    DIFFS.with(|d| d.borrow_mut().clear());
    let res = work();
    PREVIEW.with(|p| p.set(false));
    let diffs = DIFFS.with(|d| std::mem::take(&mut *d.borrow_mut()));
    res.map(|r| (r, diffs))
}

const STATUS_NEEDS_REVIEW: i32 = 2;
const STATUS_ASSOCIATED: i32 = 3;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Slot {
    Source,
    Work,
    Ref1,
    Ref2,
}

impl Slot {
    pub fn parse(s: &str) -> Result<Slot, String> {
        Ok(match s {
            "source" => Slot::Source,
            "work" => Slot::Work,
            "ref1" => Slot::Ref1,
            "ref2" => Slot::Ref2,
            _ => return Err(format!("Unknown text {}", s)),
        })
    }
    pub fn column(self) -> &'static str {
        match self {
            Slot::Source => "pare_texto_origem",
            Slot::Work => "pare_texto_destino",
            Slot::Ref1 => "pare_texto_consulta1",
            Slot::Ref2 => "pare_texto_consulta2",
        }
    }
    fn index(self) -> i32 {
        match self {
            Slot::Source => 0,
            Slot::Work => 1,
            Slot::Ref1 => 2,
            Slot::Ref2 => 3,
        }
    }
    fn key(self) -> &'static str {
        match self {
            Slot::Source => "origem",
            Slot::Work => "destino",
            Slot::Ref1 => "referencia1",
            Slot::Ref2 => "referencia2",
        }
    }
    fn legacy_prop_key(self) -> &'static str {
        match self {
            Slot::Source => "Propriedades.TextoOrigem",
            Slot::Work => "Propriedades.TextoDestino",
            Slot::Ref1 => "Propriedades.TextoConsulta1",
            Slot::Ref2 => "Propriedades.TextoConsulta2",
        }
    }
}

/// What the Texts tab calls each text (desktop UpdateTextTabNames).
pub fn slot_label(slot: Slot, ctx: &ProjectContext) -> String {
    let other = if ctx.active_work == 2 { 1 } else { 2 };
    match slot {
        Slot::Source => "Source".into(),
        Slot::Work if ctx.work2_enabled => format!("Work Text {}", ctx.active_work),
        Slot::Work => "Work Text".into(),
        Slot::Ref1 if ctx.work2_enabled => format!("Work Text {}", other),
        Slot::Ref1 => "Reference 1".into(),
        Slot::Ref2 => "Reference 2".into(),
    }
}

fn has_column(conn: &Connection, col: &str) -> bool {
    conn.prepare(&format!("SELECT {} FROM pares LIMIT 0", col))
        .is_ok()
}

/// The desktop changes statuses by itself only with its four classic
/// statuses (TProject.StatusAutomationEnabled).
pub fn status_automation(conn: &Connection) -> bool {
    read_info(conn, "status.catalog").trim().is_empty()
        && (0..4).all(|i| read_info(conn, &format!("status.description.{}", i)).is_empty())
}

pub fn log_project_change(
    conn: &Connection,
    category: &str,
    summary: &str,
    details: &str,
) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS change_log (id INTEGER PRIMARY KEY AUTOINCREMENT, \
         changed_at TEXT NOT NULL, category TEXT NOT NULL, summary TEXT NOT NULL, details TEXT)",
        [],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO change_log (changed_at, category, summary, details) \
         VALUES (strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'), ?1, ?2, ?3)",
        params![category, summary, details],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// The word-link memory is built again by the desktop on its next open.
fn mark_memory_dirty(conn: &Connection) -> Result<(), String> {
    write_info(conn, "association.memory.built_revision", "0")
}

#[derive(serde::Serialize, Debug)]
pub struct TextInfo {
    pub slot: String,
    pub label: String,
    pub title: String,
    pub filled: i64,
    pub has_links: bool,
}

pub fn overview(conn: &Connection) -> Result<Vec<TextInfo>, String> {
    let ctx = read_context(conn);
    let titles = text_titles(conn);
    let pairs2 = ctx.work2_enabled && has_column(conn, "pare_pares2");
    let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap_or(0) };
    let filled = |col: &str| {
        count(&format!(
            "SELECT count(*) FROM pares WHERE coalesce({}, '') <> ''",
            col
        ))
    };
    let links = count("SELECT count(*) FROM pares WHERE coalesce(pare_pares, '') <> ''") > 0;
    let links2 =
        pairs2 && count("SELECT count(*) FROM pares WHERE coalesce(pare_pares2, '') <> ''") > 0;
    let mut out = Vec::new();
    for (slot, id, title) in [
        (Slot::Source, "source", titles.source),
        (Slot::Work, "work", titles.work),
        (Slot::Ref1, "ref1", titles.ref1),
        (Slot::Ref2, "ref2", titles.ref2),
    ] {
        let has_links = match slot {
            Slot::Source => links || links2,
            Slot::Work => links,
            Slot::Ref1 => links2,
            Slot::Ref2 => false,
        };
        out.push(TextInfo {
            slot: id.into(),
            label: slot_label(slot, &ctx),
            title,
            filled: filled(slot.column()),
            has_links,
        });
    }
    Ok(out)
}

/// Replaces or adds `key=value` in theWord-style properties.
fn upsert_header(props: &str, key: &str, value: &str) -> String {
    let mut found = false;
    let mut lines: Vec<String> = props
        .lines()
        .map(|l| {
            let t = l.trim();
            if let Some(eq) = t.find('=') {
                if t[..eq].trim().eq_ignore_ascii_case(key) && !found {
                    found = true;
                    return format!("{}={}", key, value);
                }
            }
            l.to_string()
        })
        .collect();
    if !found {
        lines.push(format!("{}={}", key, value));
    }
    lines.join("\r\n")
}

/// The text's short title (desktop TProject.SetTextShortTitle).
pub fn set_title(conn: &Connection, slot: Slot, title: &str) -> Result<(), String> {
    let t = title.trim();
    write_info(conn, &format!("short.title.{}", slot.key()), t)?;
    let pk = format!("propriedades.{}", slot.key());
    let props = read_info(conn, &pk);
    if !props.trim().is_empty() {
        write_info(conn, &pk, &upsert_header(&props, "short.title", t))?;
    }
    Ok(())
}

/// Reads the module properties text for one slot (desktop TProject.GetTextPropertiesText).
pub fn get_properties(conn: &Connection, slot: Slot) -> String {
    let mut props = read_info(conn, &format!("propriedades.{}", slot.key()));
    if props.trim().is_empty() {
        props = read_info(conn, slot.legacy_prop_key());
    }
    if props.trim().is_empty() {
        let descr = read_info(conn, &format!("description.text{}", slot.index()));
        let trimmed = descr.trim();
        if !trimmed.is_empty() {
            return format!("description={}", trimmed);
        }
    }
    props
}

/// Saves the module properties text for one slot and synchronizes derived metadata
/// (`description.textN` and `short.title.<slot>`), matching desktop TProject.SetTextPropertiesText.
pub fn set_properties(conn: &Connection, slot: Slot, props_text: &str) -> Result<(), String> {
    let normalized = props_text
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .split('\n')
        .collect::<Vec<_>>()
        .join("\r\n");
    write_info(conn, &format!("propriedades.{}", slot.key()), &normalized)?;
    let mut descr = header_value(&normalized, "description");
    if descr.is_empty() {
        descr = header_value(&normalized, "title");
    }
    if !descr.is_empty() {
        write_info(conn, &format!("description.text{}", slot.index()), &descr)?;
    }
    let short_t = header_value(&normalized, "short.title");
    if !short_t.is_empty() {
        write_info(conn, &format!("short.title.{}", slot.key()), &short_t)?;
    }
    let ctx = read_context(conn);
    log_project_change(
        conn,
        "properties",
        &format!("Updated {} properties", slot_label(slot, &ctx)),
        "",
    )?;
    Ok(())
}

/// Clear text (desktop TProject.ClearText / ClearTextFieldForAll).
pub fn clear_text(conn: &mut Connection, slot: Slot) -> Result<(), String> {
    let ctx = read_context(conn);
    let reset = status_automation(conn);
    let inactive = ctx.work2_enabled && has_column(conn, "pare_pares2");
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute(&format!("UPDATE pares SET {} = ''", slot.column()), [])
        .map_err(|e| e.to_string())?;
    if matches!(slot, Slot::Source | Slot::Work) {
        tx.execute("UPDATE pares SET pare_pares = ''", [])
            .map_err(|e| e.to_string())?;
        if reset {
            tx.execute("UPDATE pares SET pare_situacao = 0", [])
                .map_err(|e| e.to_string())?;
        }
    }
    if inactive && matches!(slot, Slot::Source | Slot::Ref1) {
        tx.execute("UPDATE pares SET pare_pares2 = ''", [])
            .map_err(|e| e.to_string())?;
        if reset && has_column(&tx, "pare_situacao2") {
            tx.execute("UPDATE pares SET pare_situacao2 = 0", [])
                .map_err(|e| e.to_string())?;
        }
    }
    if matches!(slot, Slot::Source | Slot::Work) || (inactive && slot == Slot::Ref1) {
        mark_memory_dirty(&tx)?;
    }
    write_info(&tx, &format!("description.text{}", slot.index()), "")?;
    log_project_change(
        &tx,
        "Delete",
        &format!("Cleared all {} text on Android", slot_label(slot, &ctx)),
        "",
    )?;
    tx.commit().map_err(|e| e.to_string())
}

struct RowState {
    text: String,
    pairs: String,
    status: i32,
    pairs2: String,
    status2: i32,
}

/// Gives several verses a new text in one go (desktop TProject.ApplyVerseTexts)
/// and writes one change-log entry. Returns (verses applied, verses changed).
pub fn apply_verse_texts(
    conn: &mut Connection,
    slot: Slot,
    items: &[(String, String)],
    keep: bool,
    category: &str,
    summary: &str,
    extra: &str,
) -> Result<(usize, usize), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut ap = Applier::new(&tx, slot, keep);
    for (id, text) in items {
        ap.set(&tx, id, text)?;
    }
    if ap.touches_links() && ap.changed > 0 {
        mark_memory_dirty(&tx)?;
    }
    if ap.changed > 0 {
        let details = if extra.is_empty() { ap.details() } else { format!("{}\n{}", extra, ap.details()) };
        log_project_change(&tx, category, summary, &details)?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok((ap.applied, ap.changed))
}

/// One verse gets a new text (desktop TCurrentVerseWorkspace.SetCurrentVerseText).
/// `keep` = "keep the associations". Returns true when anything changed.
fn set_verse_text(
    conn: &Connection,
    pare_id: &str,
    slot: Slot,
    new_text: &str,
    keep: bool,
    inactive: bool,
    reset: bool,
    version: i32,
) -> Result<bool, String> {
    let col = slot.column();
    let sql = if inactive {
        format!("SELECT coalesce({},''), coalesce(pare_pares,''), coalesce(pare_situacao,0), coalesce(pare_pares2,''), coalesce(pare_situacao2,0) FROM pares WHERE pare_id = ?1", col)
    } else {
        format!("SELECT coalesce({},''), coalesce(pare_pares,''), coalesce(pare_situacao,0), '', 0 FROM pares WHERE pare_id = ?1", col)
    };
    let Some(old) = conn
        .query_row(&sql, params![pare_id], |r| {
            Ok(RowState {
                text: r.get(0)?,
                pairs: r.get(1)?,
                status: r.get(2)?,
                pairs2: r.get(3)?,
                status2: r.get(4)?,
            })
        })
        .optional()
        .map_err(|e| e.to_string())?
    else {
        return Ok(false);
    };
    let mut new = RowState {
        text: new_text.to_string(),
        pairs: old.pairs.clone(),
        status: old.status,
        pairs2: old.pairs2.clone(),
        status2: old.status2,
    };
    let words_changed = || verse_words(&old.text, version) != verse_words(new_text, version);
    let is_source = slot == Slot::Source;
    if inactive && matches!(slot, Slot::Ref1 | Slot::Source) {
        if !keep {
            new.pairs2.clear();
            if reset {
                new.status2 = 0;
            }
        } else if !old.pairs2.is_empty() && old.text != new_text {
            new.pairs2 = remap_pairs(&old.text, new_text, &old.pairs2, is_source, version);
            if reset && old.status2 == STATUS_ASSOCIATED && words_changed() {
                new.status2 = STATUS_NEEDS_REVIEW;
            }
        }
    }
    let participates = matches!(slot, Slot::Source | Slot::Work);
    if participates {
        if keep {
            if !old.pairs.is_empty() && old.text != new_text {
                new.pairs = remap_pairs(&old.text, new_text, &old.pairs, is_source, version);
                if reset && old.status == STATUS_ASSOCIATED && words_changed() {
                    new.status = STATUS_NEEDS_REVIEW;
                }
            }
        } else {
            new.pairs.clear();
            if reset {
                new.status = 0;
            }
        }
    }
    let changed = new.text != old.text
        || new.pairs != old.pairs
        || new.status != old.status
        || new.pairs2 != old.pairs2
        || new.status2 != old.status2;
    if !changed {
        return Ok(false);
    }
    if inactive {
        conn.execute(
            &format!("UPDATE pares SET {} = ?1, pare_pares = ?2, pare_situacao = ?3, pare_pares2 = ?4, pare_situacao2 = ?5 WHERE pare_id = ?6", col),
            params![new.text, new.pairs, new.status, new.pairs2, new.status2, pare_id],
        )
    } else {
        conn.execute(
            &format!("UPDATE pares SET {} = ?1, pare_pares = ?2, pare_situacao = ?3 WHERE pare_id = ?4", col),
            params![new.text, new.pairs, new.status, pare_id],
        )
    }
    .map_err(|e| e.to_string())?;
    Ok(true)
}

struct Applier {
    slot: Slot,
    keep: bool,
    inactive: bool,
    reset: bool,
    version: i32,
    applied: usize,
    changed: usize,
    lines: Vec<String>,
}

impl Applier {
    fn new(conn: &Connection, slot: Slot, keep: bool) -> Applier {
        let ctx = read_context(conn);
        Applier {
            slot,
            keep,
            inactive: ctx.work2_enabled
                && has_column(conn, "pare_pares2")
                && has_column(conn, "pare_situacao2"),
            reset: status_automation(conn),
            version: ctx.tokenizer_version,
            applied: 0,
            changed: 0,
            lines: Vec::new(),
        }
    }
    fn set(&mut self, conn: &Connection, pare_id: &str, text: &str) -> Result<(), String> {
        let before: Option<String> = conn
            .query_row(
                &format!(
                    "SELECT coalesce({},'') FROM pares WHERE pare_id = ?1",
                    self.slot.column()
                ),
                params![pare_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(before) = before else { return Ok(()) };
        self.applied += 1;
        if set_verse_text(
            conn,
            pare_id,
            self.slot,
            text,
            self.keep,
            self.inactive,
            self.reset,
            self.version,
        )? && before != text
        {
            self.changed += 1;
            if PREVIEW.with(|p| p.get()) {
                DIFFS.with(|d| {
                    d.borrow_mut().push(DiffItem {
                        pare_id: pare_id.to_string(),
                        label: readable_ref(pare_id),
                        before: before.clone(),
                        after: text.to_string(),
                    })
                });
            }
            if self.lines.len() < 600 {
                self.lines.push(format!("  - {}:", readable_ref(pare_id)));
                self.lines.push(format!(
                    "      Before: {}",
                    if before.is_empty() {
                        "(empty)".into()
                    } else {
                        clip(&before)
                    }
                ));
                self.lines.push(format!(
                    "      After:  {}",
                    if text.is_empty() {
                        "(empty)".into()
                    } else {
                        clip(text)
                    }
                ));
            }
        }
        Ok(())
    }
    fn details(&self) -> String {
        if self.changed == 0 {
            return String::new();
        }
        format!(
            "Verses changed ({} of {} applied, {} already identical):\n{}",
            self.changed,
            self.applied,
            self.applied - self.changed,
            self.lines.join("\n")
        )
    }
    fn touches_links(&self) -> bool {
        matches!(self.slot, Slot::Source | Slot::Work) || (self.inactive && self.slot == Slot::Ref1)
    }
}

fn clip(s: &str) -> String {
    let one = s.replace(['\r', '\n'], " ");
    if one.chars().count() > 2000 {
        format!(
            "{} ... [truncated]",
            one.chars().take(2000).collect::<String>()
        )
    } else {
        one
    }
}

#[derive(serde::Serialize, Debug, Default)]
pub struct ApplyResult {
    pub applied: usize,
    pub changed: usize,
    pub added_rows: usize,
    pub message: String,
}

/// Rows of the project in file order with their KJV reference.
fn project_rows(conn: &Connection) -> Result<Vec<(String, String)>, String> {
    let mut stmt = conn
        .prepare("SELECT pare_id, coalesce(pare_ref, '') FROM pares ORDER BY rowid")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    Ok(rows.flatten().collect())
}

/// Replace the whole text with a theWord module (desktop
/// ImportTheWordModuleWithLayout): line by line in KJV order; in an LXX
/// layout each KJV verse goes to the main row of its KJV reference and a KJV
/// verse with no row there joins the row before it.
fn whole_from_module(
    conn: &Connection,
    src: &ImportSource,
    rules_on: &[bool],
    ap: &mut Applier,
) -> Result<(), String> {
    let ctx = read_context(conn);
    let rules = import::compile_rules(&src.rules, rules_on)?;
    let mod_slots = kjv_slots(&src.module_scope);
    let line_of = |i: usize| -> String {
        let l = src.module_lines.get(i).cloned().unwrap_or_default();
        if rules.is_empty() {
            l
        } else {
            import::apply_rules(&l, &rules)
        }
    };
    let rows = project_rows(conn)?;
    if is_profile_versification(&ctx.versification) {
        let kjv_index: HashMap<String, usize> = mod_slots
            .iter()
            .enumerate()
            .map(|(i, (b, c, v))| (format!("{},{},{}", b, c, v), i))
            .collect();
        let mut main_row: HashMap<String, usize> = HashMap::new();
        for (j, (id, kref)) in rows.iter().enumerate() {
            let kref = kref.trim();
            if kref.is_empty() || !kjv_index.contains_key(kref) || main_row.contains_key(kref) {
                continue;
            }
            let part = parse_ref(id)
                .map(|(b, c, v)| profile_kjv_part(&ctx.versification, b, c, v))
                .unwrap_or(false);
            if !part {
                main_row.insert(kref.to_string(), j);
            }
        }
        for (j, (_, kref)) in rows.iter().enumerate() {
            let kref = kref.trim();
            if !kref.is_empty() && kjv_index.contains_key(kref) && !main_row.contains_key(kref) {
                main_row.insert(kref.to_string(), j);
            }
        }
        let mut row_text: Vec<Option<String>> = vec![None; rows.len()];
        let mut last: Option<usize> = None;
        for (i, (b, c, v)) in mod_slots.iter().enumerate() {
            let line = line_of(i);
            let key = format!("{},{},{}", b, c, v);
            let j = match main_row.get(&key) {
                Some(&j) => j,
                None => match last {
                    Some(l) if !line.trim().is_empty() => l,
                    _ => continue,
                },
            };
            let cur = row_text[j].take();
            row_text[j] = Some(match cur {
                Some(t) if !t.trim().is_empty() && !line.trim().is_empty() => {
                    format!("{} {}", t.trim_end(), line.trim())
                }
                Some(t) if line.trim().is_empty() => t,
                _ => line,
            });
            last = Some(j);
        }
        for (j, (id, _)) in rows.iter().enumerate() {
            if let Some(t) = &row_text[j] {
                ap.set(conn, id, t)?;
            }
        }
        if ap.applied == 0 {
            return Err(
                "No verse of this module has a place in the project's verse layout.".into(),
            );
        }
        return Ok(());
    }
    let scope = detect_scope(conn);
    let fits = src.module_scope == "ONT" || src.module_scope == scope;
    if !fits {
        return Err(format!(
            "This {} module does not have the {} of the project.",
            src.module_scope,
            match scope.as_str() {
                "OT" => "Old Testament",
                "NT" => "New Testament",
                _ => "whole Bible",
            }
        ));
    }
    let index: HashMap<(i32, i32, i32), usize> =
        mod_slots.iter().enumerate().map(|(i, s)| (*s, i)).collect();
    let present: HashSet<&str> = rows.iter().map(|r| r.0.as_str()).collect();
    for slot in kjv_slots(&scope) {
        let id = format!("{},{},{}", slot.0, slot.1, slot.2);
        if !present.contains(id.as_str()) {
            continue;
        }
        if let Some(&i) = index.get(&slot) {
            ap.set(conn, &id, &line_of(i))?;
        }
    }
    Ok(())
}

/// Replace the whole text with USFM: every verse goes to its own row; rows the
/// file has no verse for become empty.
fn whole_from_verses(
    conn: &Connection,
    src: &ImportSource,
    ap: &mut Applier,
) -> Result<(), String> {
    let map: HashMap<String, &str> = src
        .verses
        .iter()
        .map(|v| {
            (
                format!("{},{},{}", v.book, v.chapter, v.verse),
                v.text.as_str(),
            )
        })
        .collect();
    let rows = project_rows(conn)?;
    if !rows.iter().any(|(id, _)| map.contains_key(id)) {
        return Err("No verse of this file has a place in the project.".into());
    }
    for (id, _) in rows {
        let t = map.get(&id).copied().unwrap_or("");
        ap.set(conn, &id, t)?;
    }
    Ok(())
}

fn finish_description(conn: &Connection, slot: Slot, src: &ImportSource) -> Result<(), String> {
    if !src.description.trim().is_empty() {
        write_info(
            conn,
            &format!("description.text{}", slot.index()),
            src.description.trim(),
        )?;
    }
    if matches!(slot, Slot::Source | Slot::Work) && !src.props.trim().is_empty() {
        let pk = format!("propriedades.{}", slot.key());
        if read_info(conn, &pk).trim().is_empty() {
            write_info(
                conn,
                &pk,
                &src.props
                    .trim()
                    .replace('\n', "\r\n")
                    .replace("\r\r\n", "\r\n"),
            )?;
        }
    }
    Ok(())
}

/// Replace the whole text.
pub fn replace_whole(
    conn: &mut Connection,
    slot: Slot,
    src: &ImportSource,
    keep: bool,
    rules_on: &[bool],
) -> Result<ApplyResult, String> {
    let ctx = read_context(conn);
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut ap = Applier::new(&tx, slot, keep);
    if src.kind == "theWord" {
        whole_from_module(&tx, src, rules_on, &mut ap)?;
    } else {
        whole_from_verses(&tx, src, &mut ap)?;
    }
    finish_description(&tx, slot, src)?;
    if ap.touches_links() {
        mark_memory_dirty(&tx)?;
    }
    log_project_change(
        &tx,
        "Import",
        &format!(
            "Imported {} text from {} on Android",
            slot_label(slot, &ctx),
            src.file_name
        ),
        &format!(
            "Source file: {}\nKeep associations: {}\n{}",
            src.file_name,
            if keep { "True" } else { "False" },
            ap.details()
        ),
    )?;
    end_tx(tx)?;
    Ok(ApplyResult {
        applied: ap.applied,
        changed: ap.changed,
        added_rows: 0,
        message: format!("{} verses placed, {} changed.", ap.applied, ap.changed),
    })
}

// ------------------------------------------------- Add / Replace books

#[derive(serde::Serialize, Debug, Clone)]
pub struct CandVerse {
    pub r#ref: String,
    pub label: String,
}

#[derive(serde::Serialize, Debug, Clone)]
pub struct CandChapter {
    pub chapter: i32,
    pub label: String,
    pub verses: Vec<CandVerse>,
}

#[derive(serde::Serialize, Debug, Clone)]
pub struct CandBook {
    pub book_id: i32,
    pub name: String,
    /// Add Bible books: the text already has this book (greyed out).
    pub in_project: bool,
    /// Add Bible books: the book is not in the project's Testament yet.
    pub outside_scope: bool,
    pub chapters: Vec<CandChapter>,
}

#[derive(serde::Serialize, Debug, Default)]
pub struct Candidates {
    pub books: Vec<CandBook>,
    pub identical: usize,
    pub no_place: Vec<String>,
    pub info: Vec<String>,
    /// A USFM file that looks Brenton-numbered, in a project that is not.
    pub warning: String,
    /// Adding these books would make an OT-only or NT-only project a whole Bible.
    pub scope_change: String,
}

fn book_in_scope(scope: &str, book: i32) -> bool {
    if book >= FIRST_APOCRYPHA_BOOK {
        return scope != "NT";
    }
    match scope {
        "OT" => book <= 39,
        "NT" => (40..=66).contains(&book),
        _ => true,
    }
}

/// Texts of the chosen text, by row.
fn slot_texts(conn: &Connection, slot: Slot) -> Result<HashMap<String, String>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT pare_id, coalesce({}, '') FROM pares",
            slot.column()
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    Ok(rows.flatten().collect())
}

/// The verses of the file that can be added / replaced (desktop
/// RunBookImportDialogInner): for Add, verses with a place in the project and
/// books the text does not have yet; for Replace, only verses whose text
/// differs from the project.
pub fn candidates(
    conn: &Connection,
    slot: Slot,
    add: bool,
    src: &ImportSource,
) -> Result<Candidates, String> {
    let ctx = read_context(conn);
    let scope = detect_scope(conn);
    let texts = slot_texts(conn, slot)?;
    let profile = is_profile_versification(&ctx.versification);
    let mut book_has_text: HashSet<i32> = HashSet::new();
    for (id, t) in &texts {
        if !t.trim().is_empty() {
            if let Some((b, _, _)) = parse_ref(id) {
                book_has_text.insert(b);
            }
        }
    }
    let mut out = Candidates::default();
    let mut tree: BTreeMap<i32, BTreeMap<i32, Vec<CandVerse>>> = BTreeMap::new();
    let mut needs_other = false;
    for v in &src.verses {
        if v.book < 1 || v.book > import::LAST_IMPORT_BOOK {
            continue;
        }
        let id = format!("{},{},{}", v.book, v.chapter, v.verse);
        let row = texts.get(&id);
        if add {
            let in_scope = book_in_scope(&scope, v.book);
            if v.book < FIRST_APOCRYPHA_BOOK {
                let kjv_ok = crate::publish::kjv_chapter_lengths(v.book)
                    .and_then(|c| c.get((v.chapter - 1) as usize).copied())
                    .map(|n| v.verse >= 1 && v.verse <= n)
                    .unwrap_or(false);
                if (in_scope && row.is_none()) || (!in_scope && (profile || !kjv_ok)) {
                    out.no_place.push(readable_ref(&id));
                    continue;
                }
                if !in_scope {
                    needs_other = true;
                }
            }
        } else {
            match row {
                None => {
                    out.no_place.push(readable_ref(&id));
                    continue;
                }
                Some(t) if *t == v.text => {
                    out.identical += 1;
                    continue;
                }
                _ => {}
            }
        }
        tree.entry(v.book)
            .or_default()
            .entry(v.chapter)
            .or_default()
            .push(CandVerse {
                r#ref: id,
                label: verse_label(&ctx.versification, v.book, v.chapter, v.verse),
            });
    }
    let mut books: Vec<CandBook> = tree
        .into_iter()
        .map(|(b, chaps)| CandBook {
            book_id: b,
            name: src
                .book_names
                .get(&b)
                .cloned()
                .unwrap_or_else(|| display_book_name(&ctx.versification, b)),
            in_project: add && book_has_text.contains(&b),
            outside_scope: add && !profile && !book_in_scope(&scope, b),
            chapters: chaps
                .into_iter()
                .map(|(c, mut vs)| {
                    vs.sort_by_key(|x| parse_ref(&x.r#ref).map(|r| r.2).unwrap_or(0));
                    CandChapter {
                        chapter: c,
                        label: chapter_label(&ctx.versification, b, c),
                        verses: vs,
                    }
                })
                .collect(),
        })
        .collect();
    books.sort_by_key(|b| book_sort_rank(&ctx.versification, b.book_id));
    out.books = books;
    if needs_other && !profile {
        out.scope_change = if scope == "OT" {
            "This project has the Old Testament only. Adding New Testament books makes it a whole-Bible project (Old and New Testament).".into()
        } else {
            "This project has the New Testament only. Adding Old Testament books makes it a whole-Bible project (Old and New Testament).".into()
        };
    }
    out.info.push(format!("File: {}", src.file_name));
    if add {
        if !out.books.iter().any(|b| !b.in_project) {
            return Err(format!(
                "Every book of this file is already in the {} text of the project.",
                slot_label(slot, &ctx)
            ));
        }
    } else if out.books.is_empty() {
        return Err(format!(
            "The verses of this file that the project has are identical to the {} text of the project. There is nothing to replace.",
            slot_label(slot, &ctx)
        ));
    } else if out.identical > 0 {
        out.info.push(format!(
            "{} verses are identical to the project and are not listed.",
            out.identical
        ));
    }
    if !out.no_place.is_empty() {
        out.info.push(format!("{} verses of this file have no place in the project (different verse numbering) and are not listed.", out.no_place.len()));
    }
    if src.kind == "USFM"
        && ctx.versification != "lxx_brenton"
        && (!src.brenton_rem.is_empty() || !src.lettered.is_empty())
    {
        let mut why = Vec::new();
        if !src.brenton_rem.is_empty() {
            why.push(format!(
                "the file header (\\rem) indicates Brenton numbering: \"{}\"",
                src.brenton_rem
            ));
        }
        if !src.lettered.is_empty() {
            why.push(format!(
                "it has lettered verse numbers (e.g. {})",
                src.lettered.join(", ")
            ));
        }
        out.warning = format!(
            "This USFM file appears to use Brenton (or a different) verse numbering: {}. Importing it into a project that does not use the LXX (Brenton) layout can shift verses out of alignment.",
            why.join("; ")
        );
    }
    Ok(out)
}

/// Puts the rows of a KJV-layout project in Bible order (desktop ReorderRows):
/// Genesis-Malachi, the deuterocanon (in 'apocrypha.order'), Matthew-Revelation.
fn reorder_rows(conn: &Connection) -> Result<(), String> {
    let order: Vec<i32> = read_info(conn, "apocrypha.order")
        .split(',')
        .filter_map(|s| s.trim().parse().ok())
        .collect();
    let ctx = read_context(conn);
    let profile = is_profile_versification(&ctx.versification);
    let rank = |b: i32| -> i64 {
        if profile {
            return book_sort_rank(&ctx.versification, b) as i64;
        }
        if b >= FIRST_APOCRYPHA_BOOK {
            1_000_000
                + order
                    .iter()
                    .position(|&x| x == b)
                    .map(|p| p as i64)
                    .unwrap_or(1000 + b as i64)
        } else if b <= 39 {
            b as i64
        } else {
            2_000_000 + b as i64
        }
    };
    let ids: Vec<String> = project_rows(conn)?.into_iter().map(|r| r.0).collect();
    let mut sorted = ids.clone();
    sorted.sort_by_key(|id| {
        let (b, c, v) = parse_ref(id).unwrap_or((9999, 0, 0));
        (rank(b), c, v)
    });
    if sorted == ids {
        return Ok(());
    }
    let create: String = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'pares'",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let mut idx_stmt =
        conn.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'pares' AND sql IS NOT NULL").map_err(|e| e.to_string())?;
    let indexes: Vec<String> = idx_stmt
        .query_map([], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .flatten()
        .collect();
    drop(idx_stmt);
    conn.execute_batch("CREATE TEMP TABLE row_order (pare_id TEXT PRIMARY KEY, seq INTEGER)")
        .map_err(|e| e.to_string())?;
    {
        let mut ins = conn
            .prepare("INSERT INTO row_order (pare_id, seq) VALUES (?1, ?2)")
            .map_err(|e| e.to_string())?;
        for (i, id) in sorted.iter().enumerate() {
            ins.execute(params![id, i as i64])
                .map_err(|e| e.to_string())?;
        }
    }
    let create_ordered = create.replacen("pares", "pares_ordered", 1);
    conn.execute_batch(&format!(
        "{};\nINSERT INTO pares_ordered SELECT p.* FROM pares p JOIN row_order o ON o.pare_id = p.pare_id ORDER BY o.seq;\n\
         DROP TABLE pares;\nALTER TABLE pares_ordered RENAME TO pares;\nDROP TABLE row_order;",
        create_ordered
    ))
    .map_err(|e| e.to_string())?;
    for sql in indexes {
        let _ = conn.execute_batch(&sql);
    }
    Ok(())
}

fn merge_list(existing: &str, incoming: &[(i32, String)]) -> String {
    let mut items: Vec<(i32, String)> = existing
        .split(';')
        .filter_map(|p| {
            let (k, v) = p.split_once('=')?;
            Some((k.trim().parse().ok()?, v.trim().to_string()))
        })
        .collect();
    for (k, v) in incoming {
        if let Some(e) = items.iter_mut().find(|e| e.0 == *k) {
            e.1 = v.clone();
        } else {
            items.push((*k, v.clone()));
        }
    }
    items
        .iter()
        .map(|(k, v)| format!("{}={}", k, v.replace(';', ",")))
        .collect::<Vec<_>>()
        .join(";")
}

/// Adds the rows Add Bible books needs (desktop PrepareProjectRows): the other
/// Testament when the project becomes a whole Bible, and deuterocanonical rows.
fn prepare_rows(
    conn: &Connection,
    refs: &[String],
    to_whole_bible: bool,
    src: &ImportSource,
) -> Result<usize, String> {
    let mut existing: HashSet<String> = project_rows(conn)?.into_iter().map(|r| r.0).collect();
    let mut added = 0;
    let mut add_row = |conn: &Connection, id: &str| -> Result<(), String> {
        if existing.contains(id) {
            return Ok(());
        }
        conn.execute(
            "INSERT INTO pares (pare_id, pare_ref, pare_texto_origem, pare_texto_destino, pare_texto_consulta1, \
             pare_texto_consulta2, pare_pares, pare_situacao, pare_comentarios) VALUES (?1, ?1, '', '', '', '', '', 0, '')",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        existing.insert(id.to_string());
        added += 1;
        Ok(())
    };
    let old_scope = detect_scope(conn);
    if to_whole_bible {
        for (b, c, v) in kjv_slots("ONT") {
            add_row(conn, &format!("{},{},{}", b, c, v))?;
        }
    }
    let mut new_books: Vec<i32> = Vec::new();
    for id in refs {
        if let Some((b, _, _)) = parse_ref(id) {
            if b >= FIRST_APOCRYPHA_BOOK && !new_books.contains(&b) {
                new_books.push(b);
            }
        }
        add_row(conn, id)?;
    }
    if !new_books.is_empty() {
        let names: Vec<(i32, String)> = new_books
            .iter()
            .map(|&b| {
                (
                    b,
                    src.book_names
                        .get(&b)
                        .cloned()
                        .unwrap_or_else(|| tree_book_name(b)),
                )
            })
            .collect();
        let merged = merge_list(&read_info(conn, "apocrypha.books"), &names);
        write_info(conn, "apocrypha.books", &merged)?;
        let mut order: Vec<i32> = read_info(conn, "apocrypha.order")
            .split(',')
            .filter_map(|s| s.trim().parse().ok())
            .collect();
        for b in src.apoc_order.iter().filter(|b| new_books.contains(b)) {
            if !order.contains(b) {
                order.push(*b);
            }
        }
        write_info(
            conn,
            "apocrypha.order",
            &order
                .iter()
                .map(|b| b.to_string())
                .collect::<Vec<_>>()
                .join(","),
        )?;
    }
    if added > 0 {
        reorder_rows(conn)?;
    }
    if to_whole_bible && old_scope != "ONT" && !read_info(conn, "project.scope").is_empty() {
        write_info(conn, "project.scope", "ONT")?;
    }
    Ok(added)
}

/// Add Bible books / Replace chosen books, chapters or verses (desktop
/// ApplyBookImportRequests + TProject.ApplyVerseTexts).
pub fn apply_books(
    conn: &mut Connection,
    slot: Slot,
    add: bool,
    src: &ImportSource,
    refs: &[String],
    keep: bool,
    to_whole_bible: bool,
) -> Result<ApplyResult, String> {
    if refs.is_empty() {
        return Err("Nothing is selected.".into());
    }
    let ctx = read_context(conn);
    let map: HashMap<String, &str> = src
        .verses
        .iter()
        .map(|v| {
            (
                format!("{},{},{}", v.book, v.chapter, v.verse),
                v.text.as_str(),
            )
        })
        .collect();
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let added = if add {
        prepare_rows(&tx, refs, to_whole_bible, src)?
    } else {
        0
    };
    // Add Bible books never keeps links (the verses had no text).
    let mut ap = Applier::new(&tx, slot, keep && !add);
    let mut per_book: BTreeMap<i32, usize> = BTreeMap::new();
    for id in refs {
        if let Some(t) = map.get(id) {
            ap.set(&tx, id, t)?;
            if let Some((b, _, _)) = parse_ref(id) {
                *per_book.entry(b).or_default() += 1;
            }
        }
    }
    if ap.touches_links() && ap.changed > 0 {
        mark_memory_dirty(&tx)?;
    }
    let summary_books = per_book
        .iter()
        .map(|(b, n)| {
            format!(
                "{} ({} verses)",
                src.book_names
                    .get(b)
                    .cloned()
                    .unwrap_or_else(|| display_book_name(&ctx.versification, *b)),
                n
            )
        })
        .collect::<Vec<_>>()
        .join(", ");
    let label = slot_label(slot, &ctx);
    let (cat, summary) = if add {
        (
            "Add books",
            format!(
                "Added to {} text on Android: {} ({} verse(s))",
                label, summary_books, ap.applied
            ),
        )
    } else {
        (
            "Replace",
            format!(
                "Replaced in {} text on Android: {} ({} verse(s))",
                label, summary_books, ap.applied
            ),
        )
    };
    log_project_change(
        &tx,
        cat,
        &summary,
        &format!("Source file: {}\n{}", src.file_name, ap.details()),
    )?;
    end_tx(tx)?;
    Ok(ApplyResult {
        applied: ap.applied,
        changed: ap.changed,
        added_rows: added,
        message: summary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::ImportVerse;

    fn project(rows: &[(&str, &str, &str, &str)]) -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE info (id TEXT PRIMARY KEY, valor TEXT);
             CREATE TABLE pares (pare_id TEXT, pare_ref TEXT, pare_texto_origem TEXT, pare_texto_destino TEXT,
               pare_texto_consulta1 TEXT, pare_texto_consulta2 TEXT, pare_pares TEXT, pare_situacao INTEGER,
               pare_comentarios TEXT, pare_pares2 TEXT, pare_situacao2 INTEGER);
             CREATE INDEX idx_pares_id ON pares(pare_id);",
        )
        .unwrap();
        for (id, src, dst, pairs) in rows {
            c.execute(
                "INSERT INTO pares VALUES (?1, ?1, ?2, ?3, '', '', ?4, 3, '', '', 0)",
                params![id, src, dst, pairs],
            )
            .unwrap();
        }
        c
    }

    fn source(verses: &[(i32, i32, i32, &str)]) -> ImportSource {
        ImportSource {
            file_name: "t.usfm".into(),
            kind: "USFM".into(),
            verses: verses
                .iter()
                .map(|&(b, c, v, t)| ImportVerse {
                    book: b,
                    chapter: c,
                    verse: v,
                    text: t.into(),
                })
                .collect(),
            ..Default::default()
        }
    }

    fn get(c: &Connection, id: &str) -> (String, String, i32) {
        c.query_row(
            "SELECT pare_texto_destino, pare_pares, pare_situacao FROM pares WHERE pare_id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap()
    }

    #[test]
    fn replace_keeps_or_clears_links() {
        let mut c = project(&[(
            "40,1,1",
            "Biblos geneseos",
            "Ang aklat",
            "<par a=\"0\" b=\"2\">",
        )]);
        let s = source(&[(40, 1, 1, "Ang bagong aklat")]);
        let cand = candidates(&c, Slot::Work, false, &s).unwrap();
        assert_eq!(cand.books.len(), 1);
        apply_books(
            &mut c,
            Slot::Work,
            false,
            &s,
            &["40,1,1".into()],
            true,
            false,
        )
        .unwrap();
        // "aklat" moved from piece 2 to piece 4; words changed -> Needs review
        assert_eq!(
            get(&c, "40,1,1"),
            ("Ang bagong aklat".into(), "<par a=\"0\" b=\"4\">".into(), 2)
        );
        let s = source(&[(40, 1, 1, "Iba")]);
        apply_books(
            &mut c,
            Slot::Work,
            false,
            &s,
            &["40,1,1".into()],
            false,
            false,
        )
        .unwrap();
        assert_eq!(get(&c, "40,1,1"), ("Iba".into(), String::new(), 0));
        // identical verses are not offered
        assert!(candidates(&c, Slot::Work, false, &s).is_err());
        let log: i64 = c
            .query_row("SELECT count(*) FROM change_log", [], |r| r.get(0))
            .unwrap();
        assert_eq!(log, 2);
    }

    #[test]
    fn add_books_adds_deuterocanon_rows_in_order() {
        let mut c = project(&[("39,4,6", "x", "", ""), ("40,1,1", "y", "", "")]);
        let mut s = source(&[(69, 1, 1, "Tobit one"), (40, 1, 1, "Matthew")]);
        s.book_names.insert(69, "Tobit".into());
        s.apoc_order.push(69);
        let cand = candidates(&c, Slot::Work, true, &s).unwrap();
        assert_eq!(cand.books.len(), 2);
        apply_books(
            &mut c,
            Slot::Work,
            true,
            &s,
            &["69,1,1".into()],
            false,
            false,
        )
        .unwrap();
        let ids: Vec<String> = project_rows(&c).unwrap().into_iter().map(|r| r.0).collect();
        assert_eq!(ids, vec!["39,4,6", "69,1,1", "40,1,1"]);
        assert_eq!(get(&c, "69,1,1").0, "Tobit one");
        assert_eq!(read_info(&c, "apocrypha.books"), "69=Tobit");
        // the index survived the reorder
        let idx: i64 = c
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type='index' AND name='idx_pares_id'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(idx, 1);
    }

    #[test]
    fn preview_changes_nothing_and_lists_the_verses() {
        let mut c = project(&[("40,1,1", "a", "old words", ""), ("40,1,2", "b", "same", "")]);
        let s = source(&[(40, 1, 1, "new words"), (40, 1, 2, "same")]);
        let refs = vec!["40,1,1".to_string(), "40,1,2".to_string()];
        let (res, diffs) = preview(|| apply_books(&mut c, Slot::Work, false, &s, &refs, false, false)).unwrap();
        assert_eq!(res.changed, 1);
        assert_eq!(diffs.len(), 1);
        assert_eq!(diffs[0].pare_id, "40,1,1");
        assert_eq!(diffs[0].before, "old words");
        assert_eq!(diffs[0].after, "new words");
        assert_eq!(get(&c, "40,1,1").0, "old words");
        // the real run changes it, and no stale preview state is left behind
        apply_books(&mut c, Slot::Work, false, &s, &refs, false, false).unwrap();
        assert_eq!(get(&c, "40,1,1").0, "new words");
    }

    #[test]
    fn clear_and_titles() {
        let mut c = project(&[("40,1,1", "a", "b", "<par a=\"0\" b=\"0\">")]);
        set_title(&c, Slot::Work, "AMB").unwrap();
        assert_eq!(read_info(&c, "short.title.destino"), "AMB");
        clear_text(&mut c, Slot::Work).unwrap();
        assert_eq!(get(&c, "40,1,1"), (String::new(), String::new(), 0));
        let o = overview(&c).unwrap();
        assert_eq!(o[1].filled, 0);
        assert_eq!(o[0].filled, 1);
    }

    #[test]
    fn upsert_header_replaces_or_adds() {
        assert_eq!(
            upsert_header("title=A\r\nshort.title=X", "short.title", "Y"),
            "title=A\r\nshort.title=Y"
        );
        assert_eq!(
            upsert_header("title=A", "short.title", "Y"),
            "title=A\r\nshort.title=Y"
        );
    }

    #[test]
    fn properties_round_trip_syncs_short_title_and_description() {
        let c = project(&[("40,1,1", "a", "b", "")]);
        write_info(&c, "description.text1", "Fallback Desc").unwrap();
        assert_eq!(get_properties(&c, Slot::Work), "description=Fallback Desc");

        write_info(&c, "Propriedades.TextoOrigem", "description=Legacy Src").unwrap();
        assert_eq!(get_properties(&c, Slot::Source), "description=Legacy Src");

        set_properties(
            &c,
            Slot::Work,
            "short.title=AMB\ntitle=Ang Malayang Biblia\ndescription=New Tagalog NT\nsource=https://example.com\n",
        )
        .unwrap();
        assert_eq!(
            read_info(&c, "propriedades.destino"),
            "short.title=AMB\r\ntitle=Ang Malayang Biblia\r\ndescription=New Tagalog NT\r\nsource=https://example.com\r\n"
        );
        assert_eq!(read_info(&c, "short.title.destino"), "AMB");
        assert_eq!(read_info(&c, "description.text1"), "New Tagalog NT");
    }
}

/// How USFM verse numbers map to rows in this project (desktop
/// RunBookImportDialog): LXX layouts keep verses past the KJV length; in an
/// LXX (Brenton) project \v 35a is Brenton's printed label.
pub fn usfm_labels(
    conn: &Connection,
) -> Result<(bool, Option<HashMap<(i32, i32, String), i32>>), String> {
    let ctx = read_context(conn);
    let keep = is_profile_versification(&ctx.versification);
    if ctx.versification != "lxx_brenton" {
        return Ok((keep, None));
    }
    let mut map = HashMap::new();
    for (id, _) in project_rows(conn)? {
        if let Some((b, c, v)) = parse_ref(&id) {
            map.insert((b, c, verse_label(&ctx.versification, b, c, v)), v);
        }
    }
    Ok((keep, Some(map)))
}

#[cfg(test)]
mod real_project {
    use super::*;
    use crate::import::{load_files, UsfmPlacement};

    /// Replace the Source of a project copy with a theWord module and dump before/after per row:
    /// TBM_TEST_PROJECT=p.tbm TBM_TEST_MODULE=m.ot TBM_TEST_OUT=dir cargo test --lib real_source_replace -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_source_replace() {
        let path = std::env::var("TBM_TEST_PROJECT").expect("TBM_TEST_PROJECT");
        let module = std::env::var("TBM_TEST_MODULE").expect("TBM_TEST_MODULE");
        let out = std::env::var("TBM_TEST_OUT").unwrap_or("/tmp".into());
        let tmp = std::path::Path::new(&out).join("copy.tbm");
        std::fs::copy(&path, &tmp).unwrap();
        let mut conn = Connection::open(&tmp).unwrap();
        let dump = |conn: &Connection| -> Vec<(String, String, String, String)> {
            let mut st = conn.prepare("SELECT pare_id, coalesce(pare_ref,''), coalesce(pare_texto_origem,''), coalesce(pare_pares,'') FROM pares ORDER BY rowid").unwrap();
            let r = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap().flatten().collect();
            r
        };
        let before = dump(&conn);
        let bytes = std::fs::read(&module).unwrap();
        let name = std::path::Path::new(&module).file_name().unwrap().to_string_lossy().to_string();
        let src = load_files(&[(name, bytes)], &UsfmPlacement { keep_overflow: false, resolve_label: None }).unwrap();
        println!("module kind {} scope {} lines {} rules {}", src.kind, src.module_scope, src.module_lines.len(), src.rules.len());
        let off = vec![false; src.rules.len()];
        let r = replace_whole(&mut conn, Slot::Source, &src, true, &off).unwrap();
        println!("{}", r.message);
        let after = dump(&conn);
        let mut f = String::new();
        for (b, a) in before.iter().zip(after.iter()) {
            f.push_str(&format!("{}\t{}\t{}\t{}\t{}\t{}\n", b.0, b.1, b.2.replace('\t', " "), b.3, a.2.replace('\t', " "), a.3));
        }
        std::fs::write(std::path::Path::new(&out).join("rows.tsv"), f).unwrap();
    }

    /// TBM_TEST_PROJECT=path cargo test --lib real_texts -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_texts() {
        let path = std::env::var("TBM_TEST_PROJECT").expect("TBM_TEST_PROJECT");
        let tmp = std::env::temp_dir().join("tbm_texts_real.tbm");
        std::fs::copy(&path, &tmp).unwrap();
        let mut conn = Connection::open(&tmp).unwrap();
        let before: Vec<(String, String, String)> = {
            let mut st = conn.prepare("SELECT pare_id, coalesce(pare_texto_destino,''), coalesce(pare_pares,'') FROM pares ORDER BY rowid").unwrap();
            let r = st
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .unwrap()
                .flatten()
                .collect();
            r
        };
        let built = crate::publish::build_project(&conn, &|_| {}).unwrap();
        let zip = crate::publish::usfm_zip_bytes(&built, "t", &[]).unwrap();
        let module = crate::publish::the_word_bytes(&built);
        let (keep, labels) = usfm_labels(&conn).unwrap();
        let res =
            labels.map(|m| move |b: i32, c: i32, l: &str| m.get(&(b, c, l.to_string())).copied());
        let resolve: Option<&dyn Fn(i32, i32, &str) -> Option<i32>> = res
            .as_ref()
            .map(|f| f as &dyn Fn(i32, i32, &str) -> Option<i32>);
        let t = std::time::Instant::now();
        let src = load_files(
            &[("t.usfm.zip".into(), zip)],
            &UsfmPlacement {
                keep_overflow: keep,
                resolve_label: resolve,
            },
        )
        .unwrap();
        println!(
            "USFM read: {} verses in {:?}",
            src.verses.len(),
            t.elapsed()
        );
        let filled = before.iter().filter(|r| !r.1.trim().is_empty()).count();
        let words = |s: &str| {
            import::strip_all_tags(s)
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        };
        let by: HashMap<String, &str> = src
            .verses
            .iter()
            .map(|v| {
                (
                    format!("{},{},{}", v.book, v.chapter, v.verse),
                    v.text.as_str(),
                )
            })
            .collect();
        let mut same = 0;
        let mut diff = Vec::new();
        for (id, text, _) in &before {
            if text.trim().is_empty() {
                continue;
            }
            match by.get(id) {
                Some(t) if words(t) == words(text) => same += 1,
                other => diff.push((
                    id.clone(),
                    words(text),
                    other.map(|t| words(t)).unwrap_or_default(),
                )),
            }
        }
        println!(
            "{} filled rows; {} come back with the same words; {} differ",
            filled,
            same,
            diff.len()
        );
        for d in diff.iter().take(8) {
            println!("  {}\n    project: {}\n    usfm:    {}", d.0, d.1, d.2);
        }
        let t = std::time::Instant::now();
        let r = replace_whole(&mut conn, Slot::Work, &src, true, &[]).unwrap();
        println!("whole replace from USFM: {:?} in {:?}", r, t.elapsed());
        let links_before = before.iter().filter(|r| !r.2.is_empty()).count();
        let links_after: i64 = conn
            .query_row(
                "SELECT count(*) FROM pares WHERE coalesce(pare_pares,'') <> ''",
                [],
                |r| r.get(0),
            )
            .unwrap();
        println!(
            "verses with links: before {}, after {}",
            links_before, links_after
        );
        // module: back from the KJV-ordered .ot
        let t = std::time::Instant::now();
        let m = import::load_theword("t.ot", &module).unwrap();
        let r = replace_whole(&mut conn, Slot::Ref2, &m, false, &[]).unwrap();
        println!(
            "whole replace of Reference 2 from the .ot: {:?} in {:?}",
            r,
            t.elapsed()
        );
        let mut st = conn
            .prepare("SELECT pare_id, coalesce(pare_texto_consulta2,'') FROM pares ORDER BY rowid")
            .unwrap();
        let got: HashMap<String, String> = st
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .flatten()
            .collect();
        let mut same = 0;
        let mut miss = Vec::new();
        for (id, text, _) in &before {
            if text.trim().is_empty() {
                continue;
            }
            let g = got.get(id).map(|s| words(s)).unwrap_or_default();
            if g == words(text) {
                same += 1
            } else {
                miss.push(id.clone())
            }
        }
        println!(
            "Reference 2 from .ot: {} rows equal to the work text, {} differ (joined or moved by KJV order): {:?}",
            same,
            miss.len(),
            miss.iter().take(10).collect::<Vec<_>>()
        );
    }
}
