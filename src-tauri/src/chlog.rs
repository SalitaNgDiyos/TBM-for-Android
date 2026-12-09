// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//! Project change log (the desktop's project_change_log.pas): the history kept
//! inside the project file, one entry per change with its date and time, a
//! short category, a one-line summary and optional multi-line details. The
//! phone reads and writes the same `change_log` table as the desktop, so each
//! shows the other's entries.
use rusqlite::{params, Connection};
use serde::Serialize;

#[derive(Serialize, Clone, Debug)]
pub struct Entry {
    pub id: i64,
    pub changed_at: String,
    pub category: String,
    pub summary: String,
    pub details: String,
}

const MAX_ENTRIES: i64 = 5000;

fn ensure(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS change_log (id INTEGER PRIMARY KEY AUTOINCREMENT, \
         changed_at TEXT NOT NULL, category TEXT NOT NULL, summary TEXT NOT NULL, details TEXT)",
        [],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// The newest entries first, at most 5000 (as the desktop loads them).
pub fn list(conn: &Connection) -> Result<Vec<Entry>, String> {
    ensure(conn)?;
    let mut stmt = conn
        .prepare("SELECT id, changed_at, category, summary, coalesce(details,'') FROM change_log ORDER BY id DESC LIMIT ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![MAX_ENTRIES], |r| {
            Ok(Entry { id: r.get(0)?, changed_at: r.get(1)?, category: r.get(2)?, summary: r.get(3)?, details: r.get(4)? })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.flatten().collect())
}

/// Adds a note (category "Note", as the desktop's Add note button does).
pub fn add_note(conn: &Connection, text: &str) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("Write the note first.".into());
    }
    ensure(conn)?;
    conn.execute(
        "INSERT INTO change_log (changed_at, category, summary, details) \
         VALUES (strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'), 'Note', ?1, '')",
        params![text],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// The desktop's text report (FormatProjectChangeLogText).
pub fn format_text(title: &str, file: &str, exported: &str, entries: &[Entry]) -> String {
    let mut l: Vec<String> = vec!["The Bible Maker Project Change Log".into()];
    if !title.trim().is_empty() {
        l.push(format!("Project: {}", title));
    }
    if !file.trim().is_empty() {
        l.push(format!("File: {}", file));
    }
    l.push(format!("Exported: {}", exported));
    l.push(format!("Entries: {}", entries.len()));
    l.push("-".repeat(72));
    for e in entries {
        l.push(format!("[{}] [{}] {}", e.changed_at, e.category, e.summary));
        if !e.details.trim().is_empty() {
            for d in e.details.lines() {
                l.push(format!("    {}", d));
            }
        }
        l.push(String::new());
    }
    l.join("\n") + "\n"
}

fn csv_field(v: &str) -> String {
    if v.contains(',') || v.contains('"') || v.contains('\n') || v.contains('\r') {
        format!("\"{}\"", v.replace('"', "\"\""))
    } else {
        v.to_string()
    }
}

/// The desktop's CSV (FormatProjectChangeLogCSV).
pub fn format_csv(entries: &[Entry]) -> String {
    let mut l = vec!["ID,Date and Time,Category,Summary,Details".to_string()];
    for e in entries {
        l.push(format!(
            "{},{},{},{},{}",
            e.id,
            csv_field(&e.changed_at),
            csv_field(&e.category),
            csv_field(&e.summary),
            csv_field(&e.details)
        ));
    }
    l.join("\n") + "\n"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_list_newest_first_and_export() {
        let c = Connection::open_in_memory().unwrap();
        assert!(list(&c).unwrap().is_empty());
        add_note(&c, "First milestone").unwrap();
        c.execute(
            "INSERT INTO change_log (changed_at, category, summary, details) VALUES ('2026-12-09 08:00:00','Save','Saved Gen 1:1','Verses modified (1):\n  - Gen 1:1')",
            [],
        )
        .unwrap();
        assert!(add_note(&c, "   ").is_err());
        let e = list(&c).unwrap();
        assert_eq!(e.len(), 2);
        assert_eq!(e[0].category, "Save");
        assert_eq!(e[1].category, "Note");
        let t = format_text("AMB", "/p/x.tbm", "2026-12-09 08:30:00", &e);
        assert!(t.starts_with("The Bible Maker Project Change Log\nProject: AMB\nFile: /p/x.tbm\nExported: 2026-12-09 08:30:00\nEntries: 2\n"));
        assert!(t.contains("[2026-12-09 08:00:00] [Save] Saved Gen 1:1\n    Verses modified (1):\n      - Gen 1:1\n"));
        let csv = format_csv(&e);
        assert!(csv.starts_with("ID,Date and Time,Category,Summary,Details\n"));
        assert!(csv.contains("\"Verses modified (1):\n  - Gen 1:1\""));
    }
}
