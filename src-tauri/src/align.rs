// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
//! Verse alignment check before a text is imported (Texts & books): does the
//! file have a verse for every verse of the project's layout (KJV, Brenton,
//! Rahlfs, Swete, Orthodox or Douay, the Deuterocanon included), and does every
//! verse of the file have a place in the project? Read only; it places verses
//! exactly the way texts.rs does.

use crate::import::ImportSource;
use crate::publish::kjv_slots;
use crate::tbm::*;
use rusqlite::Connection;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(serde::Serialize, Debug, Default, Clone)]
pub struct BookAlign {
    pub name: String,
    pub matched: usize,
    /// Verses of the file that have no verse in the project.
    pub extra: usize,
    /// Verses of the project the file does not fill.
    pub missing: usize,
    pub note: String,
}

#[derive(serde::Serialize, Debug, Clone)]
pub struct AlignItem {
    /// "extra", "missing", "shared", "nokjv", "joined" or "book".
    pub kind: String,
    pub text: String,
}

#[derive(serde::Serialize, Debug, Default, Clone)]
pub struct Alignment {
    pub layout: String,
    pub checked: usize,
    pub matched: usize,
    pub extra: usize,
    pub missing: usize,
    pub perfect: bool,
    pub books: Vec<BookAlign>,
    pub items: Vec<AlignItem>,
    pub items_total: usize,
    pub note: String,
}

pub fn layout_name(versification: &str) -> String {
    match versification {
        "lxx_brenton" => "Brenton LXX",
        "lxx_rahlfs" => "Rahlfs LXX",
        "lxx_swete" => "Swete LXX",
        "orthodox" => "Orthodox",
        "catholic_douay" => "Douay (Catholic)",
        _ => "KJV",
    }
    .to_string()
}

const MAX_ITEMS: usize = 5000;

struct Acc {
    vers: String,
    per: BTreeMap<i32, BookAlign>,
    raw: Vec<(String, (i32, i32, i32), String)>, // kind, ref, extra text
}

impl Acc {
    fn book(&mut self, b: i32) -> &mut BookAlign {
        let v = self.vers.clone();
        self.per.entry(b).or_insert_with(|| BookAlign { name: display_book_name(&v, b), ..Default::default() })
    }
    fn item(&mut self, kind: &str, r: (i32, i32, i32), extra: &str) {
        self.raw.push((kind.to_string(), r, extra.to_string()));
    }
}

fn rows_of(conn: &Connection) -> Result<Vec<(String, String)>, String> {
    let mut st = conn
        .prepare("SELECT pare_id, coalesce(pare_ref,'') FROM pares ORDER BY rowid")
        .map_err(|e| e.to_string())?;
    let rows = st
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    Ok(rows.flatten().collect())
}

/// kind: "whole", "replace" or "add"; refs: the chosen verse ids.
pub fn check(conn: &Connection, src: &ImportSource, kind: &str, refs: &[String]) -> Result<Alignment, String> {
    let ctx = read_context(conn);
    let vers = ctx.versification.clone();
    let mut acc = Acc { vers: vers.clone(), per: BTreeMap::new(), raw: Vec::new() };
    let rows = rows_of(conn)?;
    let mut note = String::new();
    let in_file: HashSet<(i32, i32, i32)> = src
        .verses
        .iter()
        .filter(|v| !v.text.trim().is_empty())
        .map(|v| (v.book, v.chapter, v.verse))
        .collect();

    if kind == "whole" && src.kind == "theWord" && is_profile_versification(&vers) {
        // The module is in KJV verse lines; each line goes to the main row of
        // its KJV verse (texts::whole_from_module).
        let slots = kjv_slots(&src.module_scope);
        let kjv: HashSet<(i32, i32, i32)> = slots.iter().copied().collect();
        let mut main: HashMap<(i32, i32, i32), usize> = HashMap::new();
        let parsed: Vec<Option<(i32, i32, i32)>> = rows.iter().map(|(id, _)| parse_ref(id)).collect();
        let krefs: Vec<Option<(i32, i32, i32)>> = rows.iter().map(|(_, k)| parse_ref(k.trim())).collect();
        for pass in 0..2 {
            for (j, k) in krefs.iter().enumerate() {
                let Some(k) = k else { continue };
                if !kjv.contains(k) || main.contains_key(k) {
                    continue;
                }
                let part = parsed[j].map(|(b, c, v)| profile_kjv_part(&vers, b, c, v)).unwrap_or(false);
                if pass == 1 || !part {
                    main.insert(*k, j);
                }
            }
        }
        let nt = src.module_scope != "OT";
        let ot = src.module_scope != "NT";
        let mut deutero_untouched: BTreeMap<i32, usize> = BTreeMap::new();
        for (j, p) in parsed.iter().enumerate() {
            let Some((b, c, v)) = *p else { continue };
            let is_nt = (40..=66).contains(&b);
            if (is_nt && !nt) || (!is_nt && !ot) {
                continue;
            }
            match krefs[j] {
                Some(k) if kjv.contains(&k) => {
                    if main.get(&k) == Some(&j) {
                        if in_file.contains(&k) {
                            acc.book(b).matched += 1;
                        } else {
                            acc.book(b).missing += 1;
                            acc.item("missing", (b, c, v), "");
                        }
                    } else {
                        acc.book(b).missing += 1;
                        let (kb, kc, kv) = k;
                        acc.item("shared", (b, c, v), &format!("{} {}:{}", display_book_name("kjv", kb), kc, kv));
                    }
                }
                _ if b >= crate::import::FIRST_APOCRYPHA_BOOK => {
                    *deutero_untouched.entry(b).or_default() += 1;
                }
                _ => {
                    acc.book(b).missing += 1;
                    acc.item("nokjv", (b, c, v), "");
                }
            }
        }
        for (b, n) in &deutero_untouched {
            let bk = acc.book(*b);
            bk.note = format!("not in a theWord module: its {} verses are left as they are", n);
        }
        if !deutero_untouched.is_empty() {
            note = "A theWord .ot or .ont has only the 39 KJV books; the Deuterocanon books of the project are left as they are. Load them from USFM with Add Bible books or Replace.".into();
        }
        for v in &src.verses {
            let k = (v.book, v.chapter, v.verse);
            if v.text.trim().is_empty() || main.contains_key(&k) {
                continue;
            }
            acc.book(v.book).extra += 1;
            acc.item("joined", k, "");
        }
    } else {
        // Every verse of the file goes to the row with the same id.
        let all_project: Vec<(i32, i32, i32)> = rows.iter().filter_map(|(id, _)| parse_ref(id)).collect();
        let project: HashSet<(i32, i32, i32)> = all_project.iter().copied().collect();
        let scope_rows: Vec<(i32, i32, i32)> = if kind == "whole" {
            if src.kind == "theWord" {
                // KJV project: only the module's testaments are written.
                let slots: HashSet<(i32, i32, i32)> = kjv_slots(&src.module_scope).into_iter().collect();
                all_project.iter().copied().filter(|r| slots.contains(r)).collect()
            } else {
                all_project.clone()
            }
        } else if kind == "replace" {
            // texts::candidates filters out unchanged verses before the user ticks refs,
            // so expand the alignment check to every project verse in the chosen chapters.
            let chosen_chaps: HashSet<(i32, i32)> =
                refs.iter().filter_map(|r| parse_ref(r)).map(|(b, c, _)| (b, c)).collect();
            all_project.iter().copied().filter(|r| chosen_chaps.contains(&(r.0, r.1))).collect()
        } else {
            refs.iter().filter_map(|r| parse_ref(r)).collect()
        };
        let set: HashSet<(i32, i32, i32)> = scope_rows.iter().copied().collect();
        let file_books: HashSet<i32> = in_file.iter().map(|r| r.0).collect();
        let mut gone: BTreeMap<i32, usize> = BTreeMap::new();
        for r in &scope_rows {
            if in_file.contains(r) {
                acc.book(r.0).matched += 1;
            } else if kind == "whole" && !file_books.contains(&r.0) {
                *gone.entry(r.0).or_default() += 1;
            } else {
                acc.book(r.0).missing += 1;
                acc.item("missing", *r, "");
            }
        }
        for (b, n) in &gone {
            let bk = acc.book(*b);
            bk.missing += n;
            bk.note = format!("not in the file: its {} verses will be emptied", n);
        }
        let chosen: HashSet<(i32, i32)> = scope_rows.iter().map(|r| (r.0, r.1)).collect();
        let project_books: HashSet<i32> = project.iter().map(|p| p.0).collect();
        // A book whose every verse is ticked (or a new book) counts whole.
        let mut in_project: HashMap<i32, usize> = HashMap::new();
        for p in &project {
            *in_project.entry(p.0).or_default() += 1;
        }
        let mut ticked: HashMap<i32, usize> = HashMap::new();
        for r in &set {
            if project.contains(r) {
                *ticked.entry(r.0).or_default() += 1;
            }
        }
        let full: HashSet<i32> = set
            .iter()
            .map(|r| r.0)
            .filter(|b| ticked.get(b).copied().unwrap_or(0) >= in_project.get(b).copied().unwrap_or(0))
            .collect();
        let mut outside: BTreeMap<i32, usize> = BTreeMap::new();
        let mut sorted: Vec<&(i32, i32, i32)> = in_file.iter().collect();
        sorted.sort();
        for r in sorted {
            if set.contains(r) {
                continue;
            }
            if kind != "whole" && project.contains(r) {
                continue; // exists in the project layout (unticked/unchanged)
            }
            if kind != "whole" && !chosen.contains(&(r.0, r.1)) && !full.contains(&r.0) {
                continue; // a chapter that was not ticked
            }
            if kind == "whole" && !project_books.contains(&r.0) {
                *outside.entry(r.0).or_default() += 1;
                continue;
            }
            acc.book(r.0).extra += 1;
            acc.item("extra", *r, "");
        }
        for (b, n) in &outside {
            let bk = acc.book(*b);
            bk.extra += n;
            bk.note = format!("not in the project: its {} verses are not imported", n);
        }
    }

    // Order books as the project shows them, and turn the items into ranges.
    let mut books: Vec<(i32, BookAlign)> = acc.per.clone().into_iter().collect();
    books.sort_by_key(|(b, _)| book_sort_rank(&vers, *b));
    let rank: HashMap<i32, i32> = books.iter().map(|(b, _)| (*b, book_sort_rank(&vers, *b))).collect();
    let mut raw = std::mem::take(&mut acc.raw);
    raw.sort_by(|a, b| (rank.get(&a.1 .0), a.1, &a.0).cmp(&(rank.get(&b.1 .0), b.1, &b.0)));
    let mut items: Vec<AlignItem> = Vec::new();
    let mut i = 0;
    while i < raw.len() {
        let (k, (b, c, v), x) = raw[i].clone();
        let mut j = i;
        while j + 1 < raw.len() {
            let (k2, (b2, c2, v2), x2) = &raw[j + 1];
            if *k2 == k && *b2 == b && *c2 == c && *v2 == raw[j].1 .2 + 1 && (k != "shared" || *x2 == x) {
                j += 1;
            } else {
                break;
            }
        }
        let first = if src.kind == "theWord" && k == "joined" {
            format!("{} {}:{}", display_book_name("kjv", b), c, v)
        } else {
            format!("{} {}:{}", display_book_name(&vers, b), c, verse_label(&vers, b, c, v))
        };
        let last_v = raw[j].1 .2;
        let range = if j > i {
            let lv = if src.kind == "theWord" && k == "joined" { last_v.to_string() } else { verse_label(&vers, b, c, last_v) };
            format!("{}-{}", first, lv)
        } else {
            first
        };
        let n = j - i + 1;
        let vs = if n > 1 { format!(" ({} verses)", n) } else { String::new() };
        let text = match k.as_str() {
            "missing" => format!("{}{}: the project has this verse, the file has no text for it", range, vs),
            "extra" => format!("{}{}: in the file, but the project has no such verse (not imported)", range, vs),
            "shared" => format!("{}{}: shares KJV verse {} with another verse, so a KJV-numbered module cannot fill it", range, vs, x),
            "nokjv" => format!("{}{}: has no KJV verse, so a KJV-numbered module cannot fill it", range, vs),
            _ => format!("KJV {}{}: in the module, but the project has no verse for it; its text is joined to the verse before", range, vs),
        };
        items.push(AlignItem { kind: k, text });
        i = j + 1;
    }
    for (b, bk) in &books {
        if !bk.note.is_empty() {
            items.push(AlignItem { kind: "book".into(), text: format!("{}: {}", display_book_name(&vers, *b), bk.note) });
        }
    }
    let items_total = items.len();
    items.truncate(MAX_ITEMS);
    let books: Vec<BookAlign> = books.into_iter().map(|(_, b)| b).collect();
    let matched: usize = books.iter().map(|b| b.matched).sum();
    let extra: usize = books.iter().map(|b| b.extra).sum();
    let missing: usize = books.iter().map(|b| b.missing).sum();
    Ok(Alignment {
        layout: layout_name(&vers),
        checked: matched + missing,
        matched,
        extra,
        missing,
        perfect: extra == 0 && missing == 0 && matched > 0,
        books,
        items,
        items_total,
        note,
    })
}

/// The whole check as plain text, to copy or send to whoever fixes the file.
pub fn report(a: &Alignment, file: &str) -> String {
    let mut s = format!(
        "Verse alignment of {} with the {} layout of the project\n{} of {} project verses filled, {} project verses not filled, {} verses of the file with no place.\n",
        file, a.layout, a.matched, a.checked, a.missing, a.extra
    );
    if !a.note.is_empty() {
        s.push_str(&format!("{}\n", a.note));
    }
    s.push_str("\nBy book:\n");
    for b in &a.books {
        s.push_str(&format!("  {}: {} filled, {} not filled, {} with no place{}\n", b.name, b.matched, b.missing, b.extra, if b.note.is_empty() { String::new() } else { format!(" ({})", b.note) }));
    }
    s.push_str("\nTo fix:\n");
    for it in &a.items {
        s.push_str(&format!("  - {}\n", it.text));
    }
    if a.items_total > a.items.len() {
        s.push_str(&format!("  ... and {} more\n", a.items_total - a.items.len()));
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::{ImportSource, ImportVerse};

    fn project(tag: &str, vers: &str, scope: &str) -> (std::path::PathBuf, Connection) {
        let d = std::env::temp_dir().join(format!("tbm_align_{}_{}_{}_{}", tag, vers, scope, std::process::id()));
        let _ = std::fs::create_dir_all(&d);
        let p = d.join("a.tbm");
        let _ = std::fs::remove_file(&p);
        crate::newproj::create_database(&p, "A", "association", scope, 2, vers).unwrap();
        let c = Connection::open(&p).unwrap();
        (d, c)
    }

    fn usfm_from(rows: &[(String, String)]) -> ImportSource {
        let mut s = ImportSource { file_name: "x.usfm".into(), kind: "USFM".into(), ..Default::default() };
        for (id, _) in rows {
            let (b, c, v) = parse_ref(id).unwrap();
            s.verses.push(ImportVerse { book: b, chapter: c, verse: v, text: "w".into() });
        }
        s
    }

    #[test]
    fn perfect_and_broken_usfm_in_a_brenton_project() {
        let (d, c) = project("u", "lxx_brenton", "OT");
        let rows = rows_of(&c).unwrap();
        let mut src = usfm_from(&rows);
        let a = check(&c, &src, "whole", &[]).unwrap();
        assert!(a.perfect, "{:?}", a.items.first());
        assert_eq!(a.matched, 28597);
        assert_eq!(a.layout, "Brenton LXX");
        // drop Gen 1:3-5, add a verse the layout does not have, drop Tobit
        src.verses.retain(|v| !(v.book == 1 && v.chapter == 1 && (3..=5).contains(&v.verse)) && v.book != 69);
        src.verses.push(ImportVerse { book: 1, chapter: 1, verse: 99, text: "w".into() });
        let a = check(&c, &src, "whole", &[]).unwrap();
        assert!(!a.perfect);
        assert_eq!(a.extra, 1);
        assert!(a.items.iter().any(|i| i.text.starts_with("Genesis 1:3-5 (3 verses): the project has")), "{:?}", &a.items[..3]);
        assert!(a.items.iter().any(|i| i.kind == "extra" && i.text.starts_with("Genesis 1:99")));
        assert!(a.books.iter().any(|b| b.note.contains("will be emptied")));
        assert!(report(&a, "x.usfm").contains("To fix:"));
        // chosen books: only the ticked verses count
        let refs: Vec<String> = rows.iter().filter(|r| r.0.starts_with("1,1,")).map(|r| r.0.clone()).collect();
        let a = check(&c, &src, "replace", &refs).unwrap();
        assert_eq!(a.missing, 3);
        assert_eq!(a.extra, 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn partial_diff_replace_has_no_false_extra_warnings() {
        let (d, c) = project("partial_replace", "lxx_brenton", "OT");
        let rows = rows_of(&c).unwrap();
        let gen_rows: Vec<(String, String)> = rows
            .iter()
            .filter(|(id, _)| id.starts_with("1,"))
            .cloned()
            .collect();
        let mut src = usfm_from(&gen_rows);
        let ch18_50_total = gen_rows
            .iter()
            .filter(|(id, _)| parse_ref(id).map(|(_, ch, _)| (18..=50).contains(&ch)).unwrap_or(false))
            .count();
        let changed_refs: Vec<String> = gen_rows
            .iter()
            .filter(|(id, _)| {
                parse_ref(id)
                    .map(|(_, ch, v)| (18..=50).contains(&ch) && (v == 1 || v == 3))
                    .unwrap_or(false)
            })
            .map(|(id, _)| id.clone())
            .collect();
        assert!(changed_refs.len() < ch18_50_total);

        let a = check(&c, &src, "replace", &changed_refs).unwrap();
        assert!(a.perfect, "unexpected alignment issues: {:?}", a.items.first());
        assert_eq!(a.checked, ch18_50_total);
        assert_eq!(a.matched, ch18_50_total);
        assert_eq!(a.missing, 0);
        assert_eq!(a.extra, 0);

        src.verses.push(ImportVerse { book: 1, chapter: 18, verse: 99, text: "w".into() });
        let a2 = check(&c, &src, "replace", &changed_refs).unwrap();
        assert!(!a2.perfect);
        assert_eq!(a2.checked, ch18_50_total);
        assert_eq!(a2.matched, ch18_50_total);
        assert_eq!(a2.missing, 0);
        assert_eq!(a2.extra, 1);
        assert!(a2.items.iter().any(|i| i.kind == "extra" && i.text.starts_with("Genesis 18:99")));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn kjv_module_in_a_brenton_project_lists_what_it_cannot_fill() {
        let (d, c) = project("m", "lxx_brenton", "OT");
        let slots = kjv_slots("OT");
        let mut src = ImportSource { file_name: "m.ot".into(), kind: "theWord".into(), module_scope: "OT".into(), ..Default::default() };
        for (b, ch, v) in &slots {
            src.module_lines.push("w".into());
            src.verses.push(ImportVerse { book: *b, chapter: *ch, verse: *v, text: "w".into() });
        }
        let a = check(&c, &src, "whole", &[]).unwrap();
        assert!(!a.perfect);
        assert!(a.matched > 20000);
        assert!(a.items.iter().any(|i| i.kind == "shared"));
        assert!(a.note.contains("Deuterocanon"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn kjv_module_in_a_kjv_project_is_perfect() {
        let (d, c) = project("k", "kjv", "NT");
        let mut src = ImportSource { file_name: "m.nt".into(), kind: "theWord".into(), module_scope: "NT".into(), ..Default::default() };
        for (b, ch, v) in kjv_slots("NT") {
            src.module_lines.push("w".into());
            src.verses.push(ImportVerse { book: b, chapter: ch, verse: v, text: "w".into() });
        }
        let a = check(&c, &src, "whole", &[]).unwrap();
        assert!(a.perfect);
        assert_eq!(a.matched, 7957);
        src.verses.retain(|v| !(v.book == 43 && v.chapter == 3 && v.verse == 16));
        let a = check(&c, &src, "whole", &[]).unwrap();
        assert_eq!(a.missing, 1);
        assert_eq!(a.items[0].text, "John 3:16: the project has this verse, the file has no text for it");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_zip_with_the_same_books_in_two_folders_asks_for_the_folder() {
        use std::io::Write;
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut z = zip::ZipWriter::new(&mut buf);
            let o = zip::write::SimpleFileOptions::default();
            for (dir, w) in [("English", "In"), ("Greek", "En")] {
                z.start_file(format!("{}/01-GEN.usfm", dir), o).unwrap();
                z.write_all(format!("\\id GEN\n\\c 1\n\\v 1 {} the beginning\n", w).as_bytes()).unwrap();
            }
            z.start_file("__MACOSX/Greek/._01-GEN.usfm", o).unwrap();
            z.write_all(b"x").unwrap();
            z.finish().unwrap();
        }
        let files = vec![("b.zip".to_string(), buf.into_inner())];
        let place = crate::import::UsfmPlacement { keep_overflow: false, resolve_label: None };
        let e = crate::import::load_files(&files, &place).unwrap_err();
        assert_eq!(e, format!("{}[\"English\",\"Greek\"]", crate::import::ZIP_FOLDERS));
        let src = crate::import::load_files_in(&files, &place, Some("Greek")).unwrap();
        assert_eq!(src.verses.len(), 1);
        assert!(src.verses[0].text.contains("En the beginning"), "{}", src.verses[0].text);
    }

    /// cargo test --lib real_alignment -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_alignment() {
        let p = std::env::var("TBM_PROJECT").unwrap();
        let m = std::env::var("TBM_MODULE").unwrap();
        let c = Connection::open(&p).unwrap();
        let name = std::path::Path::new(&m).file_name().unwrap().to_string_lossy().to_string();
        let bytes = std::fs::read(&m).unwrap();
        let (keep, labels) = crate::texts::usfm_labels(&c).unwrap();
        let res = labels.map(|m| move |b: i32, ch: i32, l: &str| m.get(&(b, ch, l.to_string())).copied());
        let resolve: Option<&dyn Fn(i32, i32, &str) -> Option<i32>> = res.as_ref().map(|f| f as &dyn Fn(i32, i32, &str) -> Option<i32>);
        let place = crate::import::UsfmPlacement { keep_overflow: keep, resolve_label: resolve };
        let src = crate::import::load_files(&[(name.clone(), bytes)], &place).unwrap();
        let a = check(&c, &src, "whole", &[]).unwrap();
        let r = report(&a, &name);
        println!("{}", r.lines().take(80).collect::<Vec<_>>().join("\n"));
        println!("items {}", a.items_total);
    }
}
