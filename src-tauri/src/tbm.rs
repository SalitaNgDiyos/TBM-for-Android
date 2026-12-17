// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//! Project rules shared with The Bible Maker desktop app: settings keys,
//! verse layouts and labels, book names, and the GitHub book file format.
//! Nothing here depends on Tauri, so it is covered by `cargo test`.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::OnceLock;

// Project settings keys, as the desktop app writes them (info table).
pub const KEY_VERSIFICATION: &str = "project.versification";
pub const KEY_DEST2_ENABLED: &str = "destination2.enabled";
pub const KEY_DEST_ACTIVE: &str = "destination.active";
pub const KEY_TOKENIZER_VERSION: &str = "tokenizer_version";
pub const KEY_GH_REPO_URL: &str = "github.repo_url";
pub const KEY_GH_BRANCH_NAME: &str = "github.branch_name";
pub const KEY_GH_BOOK_BRANCH: &str = "github.book_commit_branch";
pub const KEY_GH_BOOK_FOLDER: &str = "github.book_commit_folder";
pub const KEY_MOBILE_LAST_VERSE: &str = "mobile.last_verse";
// Keys written by TBM for Android 0.1.0-0.1.6 (migrated, then removed).
pub const OLD_KEY_LAST_VERSE: &str = "ultimo.versiculo";
pub const OLD_GH_KEYS: [&str; 5] = [
    "github.owner",
    "github.name",
    "github.branch",
    "github.folder",
    "github.mobile_token",
];

#[derive(Deserialize)]
pub struct Profile {
    pub order: Vec<i32>,
    pub labels: HashMap<String, String>,
    /// Rows that are only part of a KJV verse (desktop KjvPart).
    #[serde(default)]
    pub parts: std::collections::HashSet<String>,
    /// Every chapter of the layout: [book, chapter, verses], in file order.
    #[serde(default)]
    pub chapters: Vec<[i32; 3]>,
    /// The KJV verse a row matches: [book, chapter, row, kjv book, kjv chapter, kjv verse]
    /// (kjv book 0 = none).
    #[serde(default)]
    pub kjv: Vec<[i32; 6]>,
}

/// Verse layouts copied from the desktop app by scripts/gen-profiles.py.
pub fn profiles() -> &'static HashMap<String, Profile> {
    static P: OnceLock<HashMap<String, Profile>> = OnceLock::new();
    P.get_or_init(|| serde_json::from_str(include_str!("profiles.json")).expect("profiles.json"))
}

#[derive(Clone, Debug)]
pub struct ProjectContext {
    pub versification: String,
    pub work2_enabled: bool,
    pub active_work: i32,
    pub tokenizer_version: i32,
}

pub fn read_info(conn: &Connection, key: &str) -> String {
    conn.query_row("SELECT valor FROM info WHERE id = ?1", params![key], |r| {
        r.get::<_, Option<String>>(0)
    })
    .optional()
    .ok()
    .flatten()
    .flatten()
    .unwrap_or_default()
}

/// First non-empty value of `key` in a theWord-style header ("key=value" lines).
pub fn header_value(props: &str, key: &str) -> String {
    for line in props.lines() {
        let line = line.trim();
        if let Some(eq) = line.find('=') {
            if eq > 0 && line[..eq].trim().eq_ignore_ascii_case(key) {
                let v = line[eq + 1..].trim();
                if !v.is_empty() {
                    return v.to_string();
                }
            }
        }
    }
    String::new()
}

/// The short title of each text, worked out as the desktop does
/// (TProject.GetTextShortTitle): the stored short title, else the text's
/// properties (short.title, title, description), else its description.
#[derive(serde::Serialize, Clone, Debug, Default)]
pub struct TextTitles {
    pub source: String,
    pub work: String,
    pub ref1: String,
    pub ref2: String,
}

pub fn text_titles(conn: &Connection) -> TextTitles {
    let one = |slot: &str, legacy: &str, desc_idx: usize| -> String {
        let stored = read_info(conn, &format!("short.title.{}", slot)).trim().to_string();
        if !stored.is_empty() {
            return stored;
        }
        let mut props = read_info(conn, &format!("propriedades.{}", slot));
        if props.trim().is_empty() {
            props = read_info(conn, legacy);
        }
        for k in ["short.title", "title", "description"] {
            let v = header_value(&props, k);
            if !v.is_empty() {
                return v;
            }
        }
        read_info(conn, &format!("description.text{}", desc_idx)).trim().to_string()
    };
    TextTitles {
        source: one("origem", "Propriedades.TextoOrigem", 0),
        work: one("destino", "Propriedades.TextoDestino", 1),
        ref1: one("referencia1", "Propriedades.TextoConsulta1", 2),
        ref2: one("referencia2", "Propriedades.TextoConsulta2", 3),
    }
}

pub fn write_info(conn: &Connection, key: &str, val: &str) -> Result<(), String> {
    conn.execute(
        "INSERT OR REPLACE INTO info (id, valor) VALUES (?1, ?2)",
        params![key, val],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn delete_info(conn: &Connection, key: &str) -> Result<(), String> {
    conn.execute("DELETE FROM info WHERE id = ?1", params![key])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn read_context(conn: &Connection) -> ProjectContext {
    let mut versification = read_info(conn, KEY_VERSIFICATION).trim().to_lowercase();
    if versification.is_empty() {
        versification = "kjv".to_string();
    }
    let work2_enabled = read_info(conn, KEY_DEST2_ENABLED).trim() == "1";
    let active_work = if work2_enabled && read_info(conn, KEY_DEST_ACTIVE).trim() == "2" {
        2
    } else {
        1
    };
    // The desktop reads this with a default of 1 (the original tokenizer).
    let tokenizer_version = match read_info(conn, KEY_TOKENIZER_VERSION).trim().parse::<i32>() {
        Ok(v @ 1..=3) => v,
        _ => 1,
    };
    ProjectContext { versification, work2_enabled, active_work, tokenizer_version }
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct StatusDef {
    pub id: i32,
    pub caption: String,
    pub color: String,
    pub order: i32,
}

/// The project's verse statuses in display order (desktop status_catalog:
/// `status.catalog` JSON, else the four classic statuses with their names
/// from `status.description.N`).
pub fn read_statuses(conn: &Connection) -> Vec<StatusDef> {
    const COLORS: [&str; 4] = ["#FF0000", "#FFFF00", "#FF8000", "#008000"];
    const NAMES: [&str; 4] = ["Not associated", "Associating", "Needs review", "Associated"];
    let legacy = || -> Vec<StatusDef> {
        (0..4)
            .map(|i| {
                let custom = read_info(conn, &format!("status.description.{}", i));
                StatusDef {
                    id: i,
                    caption: if custom.trim().is_empty() { NAMES[i as usize].to_string() } else { custom },
                    color: COLORS[i as usize].to_string(),
                    order: i,
                }
            })
            .collect()
    };
    let raw = read_info(conn, "status.catalog");
    if raw.trim().is_empty() {
        return legacy();
    }
    let Ok(serde_json::Value::Array(items)) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return legacy();
    };
    let mut out = Vec::new();
    for (i, it) in items.iter().enumerate() {
        let i = i as i32;
        let id = it.get("id").and_then(|v| v.as_i64()).map(|v| v as i32).unwrap_or(i);
        let caption = it.get("caption").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        let mut color = it.get("color").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if !(color.len() == 7 && color.starts_with('#') && color[1..].chars().all(|c| c.is_ascii_hexdigit())) {
            color = COLORS[(i as usize) % 4].to_string();
        }
        let order = it.get("display_order").and_then(|v| v.as_i64()).map(|v| v as i32).unwrap_or(i);
        out.push(StatusDef { id, caption, color, order });
    }
    // Same checks as the desktop: at least one, ids >= 0 and unique, names unique and not empty.
    let mut ids = std::collections::HashSet::new();
    let mut names = std::collections::HashSet::new();
    let ok = !out.is_empty()
        && out.iter().all(|s| s.id >= 0 && !s.caption.is_empty() && ids.insert(s.id) && names.insert(s.caption.to_lowercase()));
    if !ok {
        return legacy();
    }
    out.sort_by_key(|s| (s.order, s.id));
    out
}

pub fn parse_ref(s: &str) -> Option<(i32, i32, i32)> {
    let mut parts = s.split(',');
    let b = parts.next()?.trim().parse::<i32>().ok()?;
    let c = parts.next()?.trim().parse::<i32>().ok()?;
    let v = parts.next()?.trim().parse::<i32>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((b, c, v))
}

fn profile(versification: &str) -> Option<&'static Profile> {
    profiles().get(versification)
}

/// Position of the book in the layout's book order (desktop ProfileBookOrderIndex).
pub fn profile_order_index(versification: &str, book: i32) -> Option<usize> {
    profile(versification)?.order.iter().position(|&b| b == book)
}

/// True when the row is not the main row of its KJV verse (desktop
/// ProfileKJVReferenceIsPart): a title, a lettered or repeated text.
pub fn profile_kjv_part(versification: &str, book: i32, chapter: i32, row: i32) -> bool {
    profile(versification).map(|p| p.parts.contains(&format!("{},{},{}", book, chapter, row))).unwrap_or(false)
}

pub fn is_profile_versification(versification: &str) -> bool {
    profile(versification).is_some()
}

fn is_profile_ot_book(versification: &str, book: i32) -> bool {
    profile_order_index(versification, book).is_some()
}

/// Printed verse number of a row (desktop FormatProjectVerseLabel), e.g. Brenton
/// Genesis 31 row 51 is "50a".
pub fn verse_label(versification: &str, book: i32, chapter: i32, row: i32) -> String {
    if is_profile_ot_book(versification, book) {
        if let Some(l) = profile(versification)
            .and_then(|p| p.labels.get(&format!("{},{},{}", book, chapter, row)))
        {
            return l.clone();
        }
    }
    row.to_string()
}

/// Printed chapter number (desktop FormatProjectChapterLabel).
pub fn chapter_label(versification: &str, book: i32, chapter: i32) -> String {
    if is_profile_ot_book(versification, book) && book == 77 && chapter == 0 {
        "Prologue".to_string()
    } else {
        chapter.to_string()
    }
}

/// Sort rank of a book in the project tree (desktop BookSortRankForVersification).
pub fn book_sort_rank(versification: &str, book: i32) -> i32 {
    if is_profile_versification(versification) {
        if let Some(i) = profile_order_index(versification, book) {
            return i as i32 + 1;
        }
        if (40..=66).contains(&book) {
            return 100 + book;
        }
        return 200 + book;
    }
    book
}

const KJV_NAMES: [&str; 66] = [
    "Genesis", "Exodus", "Leviticus", "Numbers", "Deuteronomy", "Joshua", "Judges", "Ruth",
    "1 Samuel", "2 Samuel", "1 Kings", "2 Kings", "1 Chronicles", "2 Chronicles", "Ezra",
    "Nehemiah", "Esther", "Job", "Psalms", "Proverbs", "Ecclesiastes", "Song of Solomon",
    "Isaiah", "Jeremiah", "Lamentations", "Ezekiel", "Daniel", "Hosea", "Joel", "Amos",
    "Obadiah", "Jonah", "Micah", "Nahum", "Habakkuk", "Zephaniah", "Haggai", "Zechariah",
    "Malachi", "Matthew", "Mark", "Luke", "John", "Acts", "Romans", "1 Corinthians",
    "2 Corinthians", "Galatians", "Ephesians", "Philippians", "Colossians", "1 Thessalonians",
    "2 Thessalonians", "1 Timothy", "2 Timothy", "Titus", "Philemon", "Hebrews", "James",
    "1 Peter", "2 Peter", "1 John", "2 John", "3 John", "Jude", "Revelation",
];

/// Deuterocanon names (desktop apocrypha_books DefaultName).
fn apocrypha_name(book: i32) -> Option<&'static str> {
    Some(match book {
        67 => "1 Esdras",
        68 => "2 Esdras",
        69 => "Tobit",
        70 => "Judith",
        71 => "1 Maccabees",
        72 => "2 Maccabees",
        73 => "3 Maccabees",
        74 => "4 Maccabees",
        75 => "Prayer of Manasseh",
        76 => "Wisdom",
        77 => "Sirach",
        78 => "Baruch",
        79 => "Letter of Jeremiah",
        80 => "Prayer of Azariah",
        81 => "Susanna",
        82 => "Bel and the Dragon",
        83 => "Additions to Esther",
        84 => "Psalm 151",
        85 => "Psalms of Solomon",
        86 => "Odes",
        87 => "Laodiceans",
        _ => return None,
    })
}

/// Book name as the desktop project tree shows it (TProject.TreeBookName):
/// the English name for books 1-66, the deuterocanon name for 67 and up.
/// The desktop uses this name for GitHub book files.
pub fn tree_book_name(book: i32) -> String {
    if (1..=66).contains(&book) {
        KJV_NAMES[(book - 1) as usize].to_string()
    } else {
        apocrypha_name(book).map(str::to_string).unwrap_or_else(|| format!("Book {}", book))
    }
}

/// Book name for display, with the LXX names of the desktop layouts
/// (desktop ProfileBookName) where the layout renames a book.
pub fn display_book_name(versification: &str, book: i32) -> String {
    if is_profile_ot_book(versification, book) {
        let lxx = match versification {
            "lxx_brenton" | "catholic_douay" => match book {
                9 => Some("1 Kings (1 Samuel)"),
                10 => Some("2 Kings (2 Samuel)"),
                11 => Some("3 Kings (1 Kings)"),
                12 => Some("4 Kings (2 Kings)"),
                _ if versification == "catholic_douay" => match book {
                    6 => Some("Josue"),
                    13 => Some("1 Paralipomenon (1 Chronicles)"),
                    14 => Some("2 Paralipomenon (2 Chronicles)"),
                    15 => Some("1 Esdras (Ezra)"),
                    16 => Some("2 Esdras (Nehemiah)"),
                    22 => Some("Canticle of Canticles"),
                    23 => Some("Isaias"),
                    24 => Some("Jeremias"),
                    26 => Some("Ezechiel"),
                    28 => Some("Osee"),
                    31 => Some("Abdias"),
                    32 => Some("Jonas"),
                    33 => Some("Micheas"),
                    35 => Some("Habacuc"),
                    36 => Some("Sophonias"),
                    37 => Some("Aggeus"),
                    38 => Some("Zacharias"),
                    39 => Some("Malachias"),
                    69 => Some("Tobias"),
                    71 => Some("1 Machabees"),
                    72 => Some("2 Machabees"),
                    77 => Some("Ecclesiasticus"),
                    _ => None,
                },
                _ => None,
            },
            "lxx_rahlfs" | "lxx_swete" | "orthodox" => match book {
                9 => Some("1 Kingdoms"),
                10 => Some("2 Kingdoms"),
                11 => Some("3 Kingdoms"),
                12 => Some("4 Kingdoms"),
                13 => Some("1 Paralipomenon"),
                14 => Some("2 Paralipomenon"),
                15 if versification == "orthodox" => Some("2 Esdras (Ezra)"),
                15 => Some("2 Esdras"),
                67 => Some("1 Esdras"),
                _ => None,
            },
            _ => None,
        };
        if let Some(n) = lxx {
            return n.to_string();
        }
    }
    tree_book_name(book)
}

/// Book abbreviation used in GitHub book files (desktop BookAbbreviationByID).
pub fn book_abbrev(versification: &str, book: i32) -> String {
    const CANON: [&str; 66] = [
        "Gen", "Exod", "Lev", "Num", "Deut", "Josh", "Judg", "Ruth", "1Sam", "2Sam", "1Kgs",
        "2Kgs", "1Chr", "2Chr", "Ezra", "Neh", "Esth", "Job", "Ps", "Prov", "Eccl", "Song",
        "Isa", "Jer", "Lam", "Ezek", "Dan", "Hos", "Joel", "Amos", "Obad", "Jonah", "Mic",
        "Nah", "Hab", "Zeph", "Hag", "Zech", "Mal", "Matt", "Mark", "Luke", "John", "Acts",
        "Rom", "1Cor", "2Cor", "Gal", "Eph", "Phil", "Col", "1Thess", "2Thess", "1Tim",
        "2Tim", "Titus", "Phlm", "Heb", "Jas", "1Pet", "2Pet", "1John", "2John", "3John",
        "Jude", "Rev",
    ];
    if is_profile_versification(versification) {
        let lxx = match book {
            9 => Some("1Kgdms"),
            10 => Some("2Kgdms"),
            11 => Some("3Kgdms"),
            12 => Some("4Kgdms"),
            13 => Some("1Par"),
            14 => Some("2Par"),
            15 => Some("2Esd"),
            _ => None,
        };
        if let Some(a) = lxx {
            return a.to_string();
        }
    }
    if (1..=66).contains(&book) {
        return CANON[(book - 1) as usize].to_string();
    }
    match book {
        67 => "1Esd", 68 => "2Esd", 69 => "Tob", 70 => "Jdt", 71 => "1Macc", 72 => "2Macc",
        73 => "3Macc", 74 => "4Macc", 75 => "PrMan", 76 => "Wis", 77 => "Sir", 78 => "Bar",
        79 => "EpJer", 80 => "PrAzar", 81 => "Sus", 82 => "Bel", 83 => "AddEsth",
        84 => "Ps151", 85 => "PsSol", 86 => "Odes", 87 => "Laod",
        _ => return tree_book_name(book),
    }
    .to_string()
}

/// USFM book code (desktop TESwordModule.BookIDToUSFMCode).
pub fn usfm_code(book: i32) -> &'static str {
    const CANON: [&str; 66] = [
        "GEN", "EXO", "LEV", "NUM", "DEU", "JOS", "JDG", "RUT", "1SA", "2SA", "1KI", "2KI",
        "1CH", "2CH", "EZR", "NEH", "EST", "JOB", "PSA", "PRO", "ECC", "SNG", "ISA", "JER",
        "LAM", "EZK", "DAN", "HOS", "JOL", "AMO", "OBA", "JON", "MIC", "NAM", "HAB", "ZEP",
        "HAG", "ZEC", "MAL", "MAT", "MRK", "LUK", "JHN", "ACT", "ROM", "1CO", "2CO", "GAL",
        "EPH", "PHP", "COL", "1TH", "2TH", "1TI", "2TI", "TIT", "PHM", "HEB", "JAS", "1PE",
        "2PE", "1JN", "2JN", "3JN", "JUD", "REV",
    ];
    if (1..=66).contains(&book) {
        return CANON[(book - 1) as usize];
    }
    match book {
        67 => "1ES", 68 => "2ES", 69 => "TOB", 70 => "JDT", 71 => "1MA", 72 => "2MA",
        73 => "3MA", 74 => "4MA", 75 => "MAN", 76 => "WIS", 77 => "SIR", 78 => "BAR",
        79 => "LJE", 80 => "S3Y", 81 => "SUS", 82 => "BEL", 83 => "ESG", 84 => "PS2",
        85 => "PSS", 86 => "ODA", 87 => "LAO",
        _ => "XXA",
    }
}

/// Desktop SanitizeCustomCodeFileName: clean each path segment.
pub fn sanitize_repo_file(name: &str) -> String {
    let raw = name.trim().replace('\\', "/");
    let mut out: Vec<String> = Vec::new();
    for seg in raw.split('/') {
        let seg = seg.trim();
        if seg.is_empty() || seg == "." || seg == ".." {
            continue;
        }
        let clean: String = seg
            .replace(':', "-")
            .replace('|', "-")
            .chars()
            .filter(|c| !matches!(c, '*' | '?' | '"' | '<' | '>'))
            .collect();
        let clean = clean.trim().to_string();
        if !clean.is_empty() {
            out.push(clean);
        }
    }
    out.join("/")
}

/// Desktop FormatBookCodeFileName, e.g. "01 Genesis", "40 1 Esdras" (Brenton order).
pub fn book_code_file_name(versification: &str, book: i32) -> String {
    let name = tree_book_name(book).replace(['/', '\\'], "-");
    let order = profile_order_index(versification, book)
        .map(|i| i as i32 + 1)
        .unwrap_or(book);
    if order < 10 {
        format!("{:02} {}", order, name)
    } else {
        format!("{} {}", order, name)
    }
}

/// Desktop ResolveBookCodeRepoPath: folder + "/" + file name.
pub fn book_repo_path(folder: &str, versification: &str, book: i32) -> String {
    let mut f = folder.trim().replace('\\', "/");
    while f.starts_with('/') {
        f.remove(0);
    }
    while f.ends_with('/') {
        f.pop();
    }
    let mut file = sanitize_repo_file(&book_code_file_name(versification, book));
    if file.is_empty() {
        file = "Bible".to_string();
    }
    if f.is_empty() {
        file
    } else {
        format!("{}/{}", f, file)
    }
}

fn pascal_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c <= ' ')
}

/// Desktop FormatBookVerseLineForVersification: "Gen 31:50a <raw Work Text>".
pub fn book_verse_line(versification: &str, book: i32, chapter: i32, row: i32, raw: &str) -> String {
    let single = raw.replace("\r\n", " ").replace(['\r', '\n'], " ");
    format!(
        "{} {}:{} {}",
        book_abbrev(versification, book),
        chapter_label(versification, book, chapter),
        verse_label(versification, book, chapter, row),
        pascal_trim(&single)
    )
}

/// The whole book as the desktop commits it: one line per non-empty Work Text
/// verse, in project order, each line ending in LF.
pub fn build_book_text(conn: &Connection, ctx: &ProjectContext, book: i32) -> Result<(String, usize), String> {
    let mut stmt = conn
        .prepare("SELECT pare_id, pare_texto_destino FROM pares WHERE pare_id LIKE ?1 ORDER BY rowid")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![format!("{},%", book)], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?.unwrap_or_default()))
        })
        .map_err(|e| e.to_string())?;
    let mut out = String::new();
    let mut count = 0;
    for row in rows {
        let (id, text) = row.map_err(|e| e.to_string())?;
        if let Some((b, c, v)) = parse_ref(&id) {
            if b == book && !text.trim().is_empty() {
                out.push_str(&book_verse_line(&ctx.versification, b, c, v, &text));
                out.push('\n');
                count += 1;
            }
        }
    }
    Ok((out, count))
}

/// The desktop's MergePlainDestinationText for one verse: the line of this verse in the
/// repo's book file is replaced by `new_line`; a verse not in the file yet is put in
/// project order; every other line stays as it is. `order` lists the "Abbr C:V " prefixes
/// of the book's verses in project order.
pub fn merge_verse_line(remote: &str, order: &[String], prefix: &str, new_line: &str) -> String {
    let norm = remote.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<String> = norm.split('\n').map(str::to_string).collect();
    while lines.last().map(|l| l.is_empty()).unwrap_or(false) {
        lines.pop();
    }
    if let Some(i) = lines.iter().position(|l| l.starts_with(prefix)) {
        lines[i] = new_line.to_string();
    } else {
        let my = order.iter().position(|o| o == prefix);
        let mut at = lines.len();
        if let Some(my) = my {
            for (i, l) in lines.iter().enumerate() {
                if let Some(k) = order.iter().position(|o| l.starts_with(o.as_str())) {
                    if k > my {
                        at = i;
                        break;
                    }
                }
            }
        }
        lines.insert(at, new_line.to_string());
    }
    let mut out = lines.join("\n");
    out.push('\n');
    out
}

/// Owner and repository from "https://github.com/owner/repo(.git)" or "owner/repo".
pub fn parse_owner_repo(url: &str) -> Option<(String, String)> {
    let mut s = url.trim();
    if let Some(i) = s.find("github.com") {
        s = &s[i + "github.com".len()..];
        s = s.trim_start_matches([':', '/']);
    }
    let s = s.trim_end_matches('/');
    let s = s.strip_suffix(".git").unwrap_or(s);
    let mut parts = s.split('/').filter(|p| !p.is_empty());
    let owner = parts.next()?.to_string();
    let repo = parts.next()?.to_string();
    if parts.next().is_some() || owner.contains(' ') || repo.contains(' ') {
        return None;
    }
    Some((owner, repo))
}

/// Percent-encode one URL path segment (GitHub contents API paths).
pub fn encode_path(path: &str) -> String {
    path.split('/')
        .map(|seg| {
            let mut o = String::new();
            for b in seg.bytes() {
                if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                    o.push(b as char);
                } else {
                    o.push_str(&format!("%{:02X}", b));
                }
            }
            o
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// "Genesis 31:51" (desktop FormatReadableVerseRef, used in the change tracker).
pub fn readable_ref(pare_id: &str) -> String {
    match parse_ref(pare_id) {
        Some((b, c, v)) => format!("{} {}:{}", tree_book_name(b), c, v),
        None => pare_id.to_string(),
    }
}

fn log_value(s: &str) -> String {
    if s.is_empty() {
        return "(empty)".to_string();
    }
    let n = s.chars().count();
    if n > 2000 {
        format!("{} ... [truncated, {} chars total]", s.chars().take(2000).collect::<String>(), n)
    } else {
        s.to_string()
    }
}

/// Adds an entry to the project's change tracker in the desktop's format, so
/// edits made on the phone show up in the desktop's Project change tracker.
pub fn record_change(conn: &Connection, pare_id: &str, field: &str, before: &str, after: &str) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS change_log (id INTEGER PRIMARY KEY AUTOINCREMENT, \
         changed_at TEXT NOT NULL, category TEXT NOT NULL, summary TEXT NOT NULL, details TEXT)",
        [],
    )
    .map_err(|e| e.to_string())?;
    let r = readable_ref(pare_id);
    let summary = format!("Saved {} ({}) on Android", r, field);
    let details = if field == "Associations" {
        format!("Verses modified (1):\n  - {} (Associations updated)", r)
    } else {
        format!(
            "Verses modified (1):\n  - {} ({}):\n      Before: {}\n      After:  {}",
            r,
            field,
            log_value(before),
            log_value(after)
        )
    };
    conn.execute(
        "INSERT INTO change_log (changed_at, category, summary, details) \
         VALUES (strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'), 'Android', ?1, ?2)",
        params![summary, details],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Civil date and time (UTC) for file names: "2026-12-08_0412".
pub fn utc_stamp(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    // Howard Hinnant's days-to-civil algorithm.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{:04}-{:02}-{:02}_{:02}{:02}", y, m, d, rem / 3600, (rem % 3600) / 60)
}

/// Text of a theWord verse turned into USFM: notes become \f, headings come
/// back separately (they go before the verse), <CM>/<CI>/<CL> start a new
/// paragraph, other tags are dropped.
pub fn verse_to_usfm(raw: &str) -> (Vec<String>, String) {
    let mut headings = Vec::new();
    let mut out = String::new();
    let mut rest = raw;
    while !rest.is_empty() {
        let Some(lt) = rest.find('<') else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..lt]);
        rest = &rest[lt..];
        let Some(gt) = rest.find('>') else {
            break;
        };
        let tag = &rest[..=gt];
        rest = &rest[gt + 1..];
        let block = |close: &str, rest: &mut &str| -> String {
            match rest.find(close) {
                Some(i) => {
                    let inner = rest[..i].to_string();
                    *rest = &rest[i + close.len()..];
                    inner
                }
                None => {
                    let inner = rest.to_string();
                    *rest = "";
                    inner
                }
            }
        };
        let bare = tag.trim_start_matches('<').trim_start();
        let is_rf = bare.starts_with("RF")
            && bare[2..].chars().next().map_or(false, |c| c == '>' || c.is_whitespace());
        if is_rf {
            let note = strip_tags(&block("<Rf>", &mut rest));
            let note = collapse_spaces(&note);
            if !note.is_empty() {
                out.push_str(&format!("\\f + \\ft {}\\f*", note));
            }
        } else if bare.starts_with("TS") {
            let h = collapse_spaces(&strip_tags(&block("<Ts>", &mut rest)));
            if !h.is_empty() {
                headings.push(h);
            }
        } else if bare.starts_with("NB") {
            block("<Nb>", &mut rest);
        } else if bare.starts_with("ST") {
            block("<St>", &mut rest);
        } else if tag == "<CM>" || tag == "<CI>" || tag == "<CL>" {
            out.push_str("\n\\p\n");
        }
    }
    let body = out
        .split('\n')
        .map(|l| collapse_spaces(l))
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    let body = body.trim_end_matches("\\p").trim().to_string();
    (headings, body)
}

pub fn strip_tags(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn collapse_spaces(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Settings that belong to a Work Text slot, as (active key, inactive key)
/// pairs (desktop destination_slots.GetDestinationSlotKeyPairs).
pub fn destination_slot_key_pairs() -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = [
        ("propriedades.destino", "propriedades.referencia1"),
        ("Propriedades.TextoDestino", "Propriedades.TextoConsulta1"),
        ("short.title.destino", "short.title.referencia1"),
        ("description.text1", "description.text2"),
        ("direction.text1", "direction.text2"),
        ("dicstrong1", "dicstrong2"),
        ("dicmorfo1", "dicmorfo2"),
        ("usedefaultdict1", "usedefaultdict2"),
        ("moduletype.1", "moduletype.2"),
        ("modulepath.1", "modulepath.2"),
        ("propriedades.1", "propriedades.2"),
        ("moduletype.destino", "moduletype.referencia1"),
        ("modulepath.destino", "modulepath.referencia1"),
        ("fonte1.nome", "fonte2.nome"),
        ("fonte1.tamanho", "fonte2.tamanho"),
        ("fonte1.bold", "fonte2.bold"),
    ]
    .iter()
    .map(|(a, b)| (a.to_string(), b.to_string()))
    .collect();
    const PER_SLOT: [&str; 31] = [
        "opcoes.exportar.comentarios",
        "opcoes.exportar.morfologia",
        "opcoes.exportar.na.como.italicos",
        "opcoes.exportar.strongs.reutilizados",
        "opcoes.exportar.strongs.nao.traduzidos",
        "export.dest.tagged",
        "github.repo_url",
        "github.text_kind",
        "github.base_filename",
        "github.fmt.theword",
        "github.fmt.usfm_zip",
        "github.fmt.mysword",
        "github.fmt.esword_bbli",
        "github.sync_readme_about",
        "github.update_release",
        "github.release_tag",
        "github.commit_branch_enabled",
        "github.branch_name",
        "github.branch_folder",
        "github.book_commit_branch",
        "github.book_commit_folder",
        "github.last_book_commit_at",
        "github.timotheos.enabled",
        "github.timotheos.repo_url",
        "github.timotheos.branch",
        "github.timotheos.file_path",
        "github.timotheos.skip_ci",
        "github.last_published_at",
        "github.last_publish_summary",
        "github.has_uncommitted_changes",
        "github.auto_commit_on_verse_change",
    ];
    for k in PER_SLOT {
        v.push((k.to_string(), format!("{}.inactive", k)));
    }
    v
}

fn has_pares_column(conn: &Connection, col: &str) -> bool {
    conn.prepare(&format!("SELECT {} FROM pares LIMIT 0", col)).is_ok()
}

/// Switch to Work Text 1 or 2 (desktop SwitchActiveDestinationInFile): swaps
/// the two Work Text slots (text, word links, status and their settings) in
/// one transaction and records which one is now active. Returns 1 or 2.
pub fn switch_active_destination(conn: &mut Connection) -> Result<i32, String> {
    if read_info(conn, KEY_DEST2_ENABLED).trim() != "1"
        || !has_pares_column(conn, "pare_pares2")
        || !has_pares_column(conn, "pare_situacao2")
    {
        return Err("Work Text 2 is not turned on in this project (turn it on in The Bible Maker on the PC).".to_string());
    }
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    // SQLite reads every right-hand side from the row as it was, so this swaps.
    tx.execute_batch(
        "UPDATE pares SET \
           pare_texto_destino = pare_texto_consulta1, \
           pare_texto_consulta1 = pare_texto_destino, \
           pare_pares = pare_pares2, \
           pare_pares2 = pare_pares, \
           pare_situacao = coalesce(pare_situacao2, 0), \
           pare_situacao2 = coalesce(pare_situacao, 0);",
    )
    .map_err(|e| e.to_string())?;
    const TEMP: &str = "__destination_slot_swap__";
    for (active, inactive) in destination_slot_key_pairs() {
        for (from, to) in [(active.as_str(), TEMP), (inactive.as_str(), active.as_str()), (TEMP, inactive.as_str())] {
            tx.execute("UPDATE info SET id = ?1 WHERE id = ?2", params![to, from]).map_err(|e| e.to_string())?;
        }
    }
    tx.execute("INSERT OR REPLACE INTO info (id, valor) VALUES ('association.memory.built_revision', '0')", [])
        .map_err(|e| e.to_string())?;
    let was: String = tx
        .query_row("SELECT valor FROM info WHERE id = ?1", params![KEY_DEST_ACTIVE], |r| r.get::<_, Option<String>>(0))
        .ok()
        .flatten()
        .unwrap_or_default();
    let now = if was.trim() == "2" { 1 } else { 2 };
    tx.execute("INSERT OR REPLACE INTO info (id, valor) VALUES (?1, ?2)", params![KEY_DEST_ACTIVE, now.to_string()])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(now)
}

#[cfg(test)]
mod tests {
    #[test]
    fn merge_verse_line_replaces_inserts_and_appends() {
        let order: Vec<String> = ["Gen 1:1 ", "Gen 1:2 ", "Gen 1:3 ", "Gen 1:4 "].iter().map(|s| s.to_string()).collect();
        let remote = "Gen 1:1 a\nGen 1:3 c\n";
        // replace
        assert_eq!(merge_verse_line(remote, &order, "Gen 1:3 ", "Gen 1:3 C"), "Gen 1:1 a\nGen 1:3 C\n");
        // insert in project order
        assert_eq!(merge_verse_line(remote, &order, "Gen 1:2 ", "Gen 1:2 b"), "Gen 1:1 a\nGen 1:2 b\nGen 1:3 c\n");
        // append at the end
        assert_eq!(merge_verse_line(remote, &order, "Gen 1:4 ", "Gen 1:4 d"), "Gen 1:1 a\nGen 1:3 c\nGen 1:4 d\n");
        // CRLF remote, other lines kept
        assert_eq!(merge_verse_line("Gen 1:1 a\r\nGen 1:3 c\r\n", &order, "Gen 1:1 ", "Gen 1:1 A"), "Gen 1:1 A\nGen 1:3 c\n");
        // empty remote
        assert_eq!(merge_verse_line("", &order, "Gen 1:1 ", "Gen 1:1 a"), "Gen 1:1 a\n");
    }

    use super::*;

    #[test]
    fn brenton_labels_match_desktop() {
        assert_eq!(verse_label("lxx_brenton", 1, 31, 51), "50a");
        assert_eq!(verse_label("lxx_brenton", 1, 31, 54), "54");
        assert_eq!(verse_label("lxx_brenton", 1, 35, 28), "29");
        assert_eq!(verse_label("lxx_brenton", 9, 18, 4), "12");
        assert_eq!(verse_label("lxx_brenton", 11, 2, 36), "35a");
        // KJV projects and New Testament books keep the row number
        assert_eq!(verse_label("kjv", 1, 31, 51), "51");
        assert_eq!(verse_label("lxx_brenton", 40, 1, 1), "1");
    }

    #[test]
    fn book_file_names_match_desktop() {
        assert_eq!(book_code_file_name("kjv", 1), "01 Genesis");
        assert_eq!(book_code_file_name("kjv", 40), "40 Matthew");
        // Brenton order puts 1 Esdras (67) after Malachi
        assert_eq!(book_code_file_name("lxx_brenton", 67), "40 1 Esdras");
        assert_eq!(book_repo_path("/AMB/OT/", "lxx_brenton", 1), "AMB/OT/01 Genesis");
        assert_eq!(book_repo_path("", "kjv", 2), "02 Exodus");
    }

    #[test]
    fn book_lines_match_desktop() {
        assert_eq!(
            book_verse_line("lxx_brenton", 1, 31, 51, "<PF>At sinabi\r\nni Laban. "),
            "Gen 31:50a <PF>At sinabi ni Laban."
        );
        assert_eq!(book_verse_line("lxx_rahlfs", 9, 1, 1, "x"), "1Kgdms 1:1 x");
        assert_eq!(book_verse_line("lxx_brenton", 77, 0, 1, "x"), "Sir Prologue:1 x");
    }

    #[test]
    fn repo_urls() {
        assert_eq!(
            parse_owner_repo("https://github.com/SalitaNgDiyos/AMB-OT.git"),
            Some(("SalitaNgDiyos".into(), "AMB-OT".into()))
        );
        assert_eq!(parse_owner_repo("SalitaNgDiyos/AMB-OT"), Some(("SalitaNgDiyos".into(), "AMB-OT".into())));
        assert_eq!(parse_owner_repo("nonsense"), None);
        assert_eq!(encode_path("AMB/01 Genesis"), "AMB/01%20Genesis");
    }

    #[test]
    fn usfm_text() {
        let (h, b) = verse_to_usfm("<TS>Ang Simula<Ts><PF>Noong simula<RF>o, sa pasimula<Rf>, ginawa.<CM>");
        assert_eq!(h, vec!["Ang Simula".to_string()]);
        assert_eq!(b, "Noong simula\\f + \\ft o, sa pasimula\\f*, ginawa.");
        let (_, b) = verse_to_usfm("Una.<CM>Ikalawa.");
        assert_eq!(b, "Una.\n\\p\nIkalawa.");
        assert_eq!(usfm_code(80), "S3Y");
    }

    #[test]
    fn stamp() {
        assert_eq!(utc_stamp(0), "1970-01-01_0000");
        assert_eq!(utc_stamp(1_796_700_000), "2026-12-08_0320");
    }

    #[test]
    fn header_values() {
        let p = "\r\nverse.rule=\"x\"\r\nSHORT.title = AMB OT \r\ntitle=Ang Malayang\r\ndescription=\r\n";
        assert_eq!(header_value(p, "short.title"), "AMB OT");
        assert_eq!(header_value(p, "description"), "");
        assert_eq!(header_value(p, "id"), "");
    }

    #[test]
    fn statuses() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE info (id text primary key, valor text);").unwrap();
        let s = read_statuses(&c);
        assert_eq!(s.len(), 4);
        assert_eq!((s[0].caption.as_str(), s[3].caption.as_str(), s[2].color.as_str()), ("Not associated", "Associated", "#FF8000"));
        c.execute_batch("INSERT INTO info VALUES ('status.catalog','[{\"id\":0,\"caption\":\"Draft\",\"color\":\"#112233\",\"display_order\":1},{\"id\":5,\"caption\":\"New\",\"color\":\"bad\",\"display_order\":0}]');").unwrap();
        let s = read_statuses(&c);
        assert_eq!(s.iter().map(|x| (x.id, x.caption.as_str())).collect::<Vec<_>>(), vec![(5, "New"), (0, "Draft")]);
        assert_eq!(s[0].color, "#FFFF00");
    }

    #[test]
    fn switch_work_text_swaps_slots() {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE info (id text primary key, valor text);
             CREATE TABLE pares (pare_id text primary key, pare_texto_destino text, pare_texto_consulta1 text, pare_pares text, pare_situacao number, pare_pares2 text, pare_situacao2 number);
             INSERT INTO pares VALUES ('1,1,1','W1','W2','<par a=\"1\" b=\"1\">',3,'<par a=\"2\" b=\"2\">',NULL);
             INSERT INTO info VALUES ('propriedades.destino','P1'),('propriedades.referencia1','P2'),('github.repo_url','R1');",
        )
        .unwrap();
        assert!(switch_active_destination(&mut c).is_err());
        c.execute_batch("INSERT INTO info VALUES ('destination2.enabled','1');").unwrap();
        assert_eq!(switch_active_destination(&mut c).unwrap(), 2);
        let row: (String, String, String, i32, String, i32) = c
            .query_row("SELECT pare_texto_destino, pare_texto_consulta1, pare_pares, pare_situacao, pare_pares2, pare_situacao2 FROM pares", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
            })
            .unwrap();
        assert_eq!(row, ("W2".into(), "W1".into(), "<par a=\"2\" b=\"2\">".into(), 0, "<par a=\"1\" b=\"1\">".into(), 3));
        assert_eq!(read_info(&c, "propriedades.destino"), "P2");
        assert_eq!(read_info(&c, "propriedades.referencia1"), "P1");
        assert_eq!(read_info(&c, "github.repo_url"), "");
        assert_eq!(read_info(&c, "github.repo_url.inactive"), "R1");
        assert_eq!(read_info(&c, "destination.active"), "2");
        assert_eq!(switch_active_destination(&mut c).unwrap(), 1);
        assert_eq!(read_info(&c, "propriedades.destino"), "P1");
        assert_eq!(read_info(&c, "github.repo_url"), "R1");
    }

    #[test]
    fn context_keys() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE info (id text primary key, valor text);").unwrap();
        let ctx = read_context(&c);
        assert_eq!((ctx.versification.as_str(), ctx.work2_enabled, ctx.active_work, ctx.tokenizer_version), ("kjv", false, 1, 1));
        c.execute_batch("INSERT INTO info VALUES ('project.versification','lxx_brenton'),('destination2.enabled','1'),('destination.active','2'),('tokenizer_version','3');").unwrap();
        let ctx = read_context(&c);
        assert_eq!((ctx.versification.as_str(), ctx.work2_enabled, ctx.active_work, ctx.tokenizer_version), ("lxx_brenton", true, 2, 3));
    }
}

#[cfg(test)]
mod real_project {
    use super::*;

    /// Run with TBM_TEST_PROJECT=/path/to/project.tbm cargo test real_project -- --nocapture
    #[test]
    fn book_text_from_a_real_project() {
        let Ok(path) = std::env::var("TBM_TEST_PROJECT") else { return };
        let conn = Connection::open(path).unwrap();
        let ctx = read_context(&conn);
        let t = text_titles(&conn);
        println!("TITLES {:?}", t);
        assert_eq!(t.work, "AMB OT");
        assert!(!t.ref1.is_empty());
        let (text, count) = build_book_text(&conn, &ctx, 1).unwrap();
        assert!(count > 1000);
        assert!(text.ends_with('\n'));
        for l in text.lines().take(2).chain(text.lines().filter(|l| l.starts_with("Gen 35:2")).take(3)) {
            println!("{}", l.chars().take(90).collect::<String>());
        }
        println!("{} lines, file {}", count, book_repo_path("", &ctx.versification, 1));
    }
}
