// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Backup and restore of a project, in the format of the desktop app
// (project_backup.pas): a zip named <project>_backup_<yyyy-mm-dd_hhnn>.tbm.zip
// holding the project file and a small backup.ini.

use rusqlite::Connection;
use serde::Serialize;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

/// The newest automatic backups the desktop keeps; manual ones are never deleted.
pub const AUTO_BACKUPS_KEPT: usize = 2;

#[derive(Serialize, Clone, Debug, Default)]
pub struct BackupInfo {
    pub path: String,
    pub file_name: String,
    /// "Manual", "Automatic" or "Phone copy"
    pub kind: String,
    /// "yyyy-mm-dd hh:nn" (UTC)
    pub created: String,
    pub note: String,
    pub verses: i64,
    pub associated: i64,
    pub size: u64,
    pub project_name: String,
}

fn count(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap_or(0)
}

/// "2026-12-10_1742" -> "2026-12-10 17:42"
fn pretty_stamp(stamp: &str) -> String {
    if stamp.len() >= 15 && stamp.as_bytes()[10] == b'_' {
        format!("{} {}:{}", &stamp[..10], &stamp[11..13], &stamp[13..15])
    } else {
        stamp.to_string()
    }
}

fn ini_value(ini: &str, key: &str) -> String {
    for line in ini.lines() {
        if let Some((k, v)) = line.split_once('=') {
            if k.trim().eq_ignore_ascii_case(key) {
                return v.trim().to_string();
            }
        }
    }
    String::new()
}

/// Makes a consistent copy of the project (SQLite's own VACUUM INTO, so a
/// project that is open and being written to is copied safely) and zips it.
/// Returns the zip's path.
pub fn make_backup(
    project: &Path,
    dest_dir: &Path,
    base: &str,
    note: &str,
    stamp: &str,
    automatic: bool,
) -> Result<PathBuf, String> {
    fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;
    let tmp = dest_dir.join(format!(".backup_{}.tmp", stamp));
    let _ = fs::remove_file(&tmp);
    let (verses, associated, pname) = {
        let conn = Connection::open(project).map_err(|e| e.to_string())?;
        conn.busy_timeout(std::time::Duration::from_secs(5)).map_err(|e| e.to_string())?;
        conn.execute("VACUUM INTO ?1", [tmp.to_string_lossy().as_ref()])
            .map_err(|e| format!("Could not copy the project: {}", e))?;
        (
            count(&conn, "SELECT count(*) FROM pares"),
            count(&conn, "SELECT count(*) FROM pares WHERE coalesce(pare_pares,'') <> ''"),
            conn.query_row("SELECT valor FROM info WHERE id = 'descricao'", [], |r| r.get::<_, Option<String>>(0))
                .ok()
                .flatten()
                .unwrap_or_default(),
        )
    };
    // the copy must open and hold the project before it is trusted
    {
        let c = Connection::open(&tmp).map_err(|e| e.to_string())?;
        let n = count(&c, "SELECT count(*) FROM pares");
        if n != verses {
            let _ = fs::remove_file(&tmp);
            return Err("The copy of the project did not check out, so no backup was made.".into());
        }
    }
    let kind = if automatic { "automatic" } else { "manual" };
    let tag = if automatic { "autobackup" } else { "backup" };
    let zip_name = format!("{}_{}_{}.tbm.zip", base, tag, stamp);
    let zip_path = dest_dir.join(&zip_name);
    let result = (|| -> Result<(), String> {
        let file = fs::File::create(&zip_path).map_err(|e| e.to_string())?;
        let mut zw = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zw.start_file(format!("{}.tbm", base), opts).map_err(|e| e.to_string())?;
        let mut src = fs::File::open(&tmp).map_err(|e| e.to_string())?;
        std::io::copy(&mut src, &mut zw).map_err(|e| e.to_string())?;
        zw.start_file("backup.ini", opts).map_err(|e| e.to_string())?;
        let ini = format!(
            "[backup]\r\ncreated={}:00\r\nkind={}\r\nnote={}\r\nproject.file={}.tbm\r\nproject.name={}\r\nverses={}\r\nverses.associated={}\r\n",
            pretty_stamp(stamp),
            kind,
            note.replace(['\r', '\n'], " "),
            base,
            pname.replace(['\r', '\n'], " "),
            verses,
            associated
        );
        zw.write_all(ini.as_bytes()).map_err(|e| e.to_string())?;
        zw.finish().map_err(|e| e.to_string())?;
        Ok(())
    })();
    let _ = fs::remove_file(&tmp);
    if let Err(e) = result {
        let _ = fs::remove_file(&zip_path);
        return Err(format!("Could not write the backup: {}", e));
    }
    if automatic {
        prune_automatic(dest_dir, base);
    }
    Ok(zip_path)
}

fn prune_automatic(dir: &Path, base: &str) {
    let prefix = format!("{}_autobackup_", base);
    let mut files: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().and_then(|n| n.to_str()).map_or(false, |n| n.starts_with(&prefix) && (n.ends_with(".tbm.zip") || n.ends_with(".bib.zip"))))
        .collect();
    files.sort();
    while files.len() > AUTO_BACKUPS_KEPT {
        let _ = fs::remove_file(files.remove(0));
    }
}

/// What a backup zip says about itself. Err if it is not a zipped project.
pub fn read_info(zip_path: &Path) -> Result<BackupInfo, String> {
    let file = fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut za = zip::ZipArchive::new(file).map_err(|_| "This file is not a zipped The Bible Maker project.".to_string())?;
    let mut has_project = false;
    for i in 0..za.len() {
        if let Ok(f) = za.by_index(i) {
            let n = f.name().to_lowercase();
            if n.ends_with(".tbm") || n.ends_with(".bib") {
                has_project = true;
            }
        }
    }
    if !has_project {
        return Err("This file is not a zipped The Bible Maker project.".into());
    }
    let mut ini = String::new();
    if let Ok(mut f) = za.by_name("backup.ini") {
        let mut raw = Vec::new();
        let _ = f.read_to_end(&mut raw);
        ini = String::from_utf8_lossy(&raw).trim_start_matches('\u{feff}').to_string();
    }
    let fname = zip_path.file_name().and_then(|s| s.to_str()).unwrap_or("").to_string();
    let kind_raw = ini_value(&ini, "kind");
    let kind = if kind_raw == "automatic" || fname.contains("_autobackup_") { "Automatic" } else { "Manual" };
    let mut created = ini_value(&ini, "created");
    if created.len() > 16 {
        created.truncate(16);
    }
    Ok(BackupInfo {
        path: zip_path.to_string_lossy().to_string(),
        file_name: fname,
        kind: kind.into(),
        created,
        note: ini_value(&ini, "note"),
        verses: ini_value(&ini, "verses").parse().unwrap_or(0),
        associated: ini_value(&ini, "verses.associated").parse().unwrap_or(0),
        size,
        project_name: ini_value(&ini, "project.name"),
    })
}

/// The backups of one project in a folder, newest first: the zips of this
/// app and the desktop, and the raw copies the phone keeps before it replaces
/// or patches something.
pub fn list_for(dir: &Path, base: &str) -> Vec<BackupInfo> {
    let mut out: Vec<BackupInfo> = Vec::new();
    let Ok(rd) = fs::read_dir(dir) else { return out };
    for e in rd.flatten() {
        let p = e.path();
        let Some(name) = p.file_name().and_then(|s| s.to_str()).map(|s| s.to_string()) else { continue };
        if name.starts_with('.') {
            continue;
        }
        let zipped = name.ends_with(".tbm.zip") || name.ends_with(".bib.zip");
        if zipped && (name.starts_with(&format!("{}_backup_", base)) || name.starts_with(&format!("{}_autobackup_", base))) {
            if let Ok(info) = read_info(&p) {
                out.push(info);
            }
        } else if name.ends_with(".tbm") && name.starts_with(&format!("{}_", base)) && name.contains("UTC.") {
            // <base>_<tag>_<yyyy-mm-dd_hhmm>UTC.tbm
            let rest = &name[base.len() + 1..];
            let stamp_at = rest.rfind("UTC.").and_then(|i| i.checked_sub(15));
            let (tag, created) = match stamp_at {
                Some(i) if rest.is_char_boundary(i) => (rest[..i].trim_end_matches('_').to_string(), pretty_stamp(&rest[i..i + 15])),
                _ => (String::new(), String::new()),
            };
            let size = e.metadata().map(|m| m.len()).unwrap_or(0);
            let c = Connection::open_with_flags(&p, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY);
            let (verses, assoc) = match c {
                Ok(c) => (count(&c, "SELECT count(*) FROM pares"), count(&c, "SELECT count(*) FROM pares WHERE coalesce(pare_pares,'') <> ''")),
                Err(_) => continue,
            };
            out.push(BackupInfo {
                path: p.to_string_lossy().to_string(),
                file_name: name.clone(),
                kind: "Phone copy".into(),
                created,
                note: tag.replace('-', " "),
                verses,
                associated: assoc,
                size,
                project_name: String::new(),
            });
        }
    }
    out.sort_by(|a, b| b.created.cmp(&a.created).then(b.file_name.cmp(&a.file_name)));
    out
}

/// Takes the project file out of a backup zip into `dest` (which must not
/// exist) and checks that it opens as a project.
pub fn extract_project(zip_path: &Path, dest: &Path) -> Result<(), String> {
    if dest.exists() {
        return Err("The restored file's place is already taken.".into());
    }
    let file = fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut za = zip::ZipArchive::new(file).map_err(|_| "This file is not a zipped The Bible Maker project.".to_string())?;
    let mut idx = None;
    for i in 0..za.len() {
        if let Ok(f) = za.by_index(i) {
            let n = f.name().to_lowercase();
            if !f.is_dir() && (n.ends_with(".tbm") || n.ends_with(".bib")) {
                idx = Some(i);
                break;
            }
        }
    }
    let Some(i) = idx else { return Err("This file is not a zipped The Bible Maker project.".into()) };
    let result = (|| -> Result<(), String> {
        let mut f = za.by_index(i).map_err(|e| e.to_string())?;
        let mut out = fs::File::create(dest).map_err(|e| e.to_string())?;
        std::io::copy(&mut f, &mut out).map_err(|e| e.to_string())?;
        drop(out);
        validate_project(dest)
    })();
    if result.is_err() {
        let _ = fs::remove_file(dest);
    }
    result
}

pub fn validate_project(path: &Path) -> Result<(), String> {
    let c = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| "The backup does not hold a project that can be opened.".to_string())?;
    let n: i64 = c
        .query_row("SELECT count(*) FROM pares", [], |r| r.get(0))
        .map_err(|_| "The backup does not hold a project that can be opened.".to_string())?;
    if n == 0 {
        return Err("The backup holds a project with no verses.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tbm_backup_test_{}_{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn project(path: &Path) {
        let c = Connection::open(path).unwrap();
        c.execute_batch(
            "CREATE TABLE info (id TEXT PRIMARY KEY, valor TEXT);
             INSERT INTO info VALUES ('descricao','Test project');
             CREATE TABLE pares (pare_id TEXT PRIMARY KEY, pare_pares TEXT);
             INSERT INTO pares VALUES ('40,1,1','<par a=\"0\" b=\"0\">'),('40,1,2','');",
        )
        .unwrap();
    }

    #[test]
    fn backup_round_trip() {
        let d = tmpdir("rt");
        let p = d.join("Proj.tbm");
        project(&p);
        let out = d.join("backups");
        let z = make_backup(&p, &out, "Proj", "before big edit", "2026-12-10_1742", false).unwrap();
        assert!(z.file_name().unwrap().to_str().unwrap() == "Proj_backup_2026-12-10_1742.tbm.zip");
        let info = read_info(&z).unwrap();
        assert_eq!(info.kind, "Manual");
        assert_eq!(info.note, "before big edit");
        assert_eq!(info.verses, 2);
        assert_eq!(info.associated, 1);
        assert_eq!(info.created, "2026-12-10 17:42");
        let list = list_for(&out, "Proj");
        assert_eq!(list.len(), 1);
        let back = d.join("restored.tbm");
        extract_project(&z, &back).unwrap();
        assert_eq!(count(&Connection::open(&back).unwrap(), "SELECT count(*) FROM pares"), 2);
        // a second extract to the same place is refused
        assert!(extract_project(&z, &back).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn automatic_backups_are_pruned_and_zip_check() {
        let d = tmpdir("auto");
        let p = d.join("P.tbm");
        project(&p);
        let out = d.join("b");
        for s in ["2026-12-01_0100", "2026-12-02_0100", "2026-12-03_0100"] {
            make_backup(&p, &out, "P", "", s, true).unwrap();
        }
        let l = list_for(&out, "P");
        assert_eq!(l.len(), AUTO_BACKUPS_KEPT);
        assert_eq!(l[0].kind, "Automatic");
        assert!(l[0].created.starts_with("2026-12-03"));
        let bad = d.join("x_backup_1.tbm.zip");
        fs::write(&bad, b"not a zip").unwrap();
        assert!(read_info(&bad).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn phone_copies_are_listed() {
        let d = tmpdir("copies");
        let p = d.join("Q.tbm");
        project(&p);
        fs::copy(&p, d.join("Q_before-replace_2026-12-09_0830UTC.tbm")).unwrap();
        let l = list_for(&d, "Q");
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].kind, "Phone copy");
        assert_eq!(l[0].note, "before replace");
        assert_eq!(l[0].created, "2026-12-09 08:30");
        let _ = fs::remove_dir_all(&d);
    }

    /// TBM_TEST_PROJECT=/path/to/real.tbm cargo test --lib real_backup -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_backup() {
        let Ok(p) = std::env::var("TBM_TEST_PROJECT") else { return };
        let d = tmpdir("real");
        let z = make_backup(Path::new(&p), &d, "Real", "real test", "2026-12-10_1800", false).unwrap();
        let info = read_info(&z).unwrap();
        println!("{:?}", info);
        let back = d.join("back.tbm");
        extract_project(&z, &back).unwrap();
        let a = Connection::open(&p).unwrap();
        let b = Connection::open(&back).unwrap();
        let q = "SELECT count(*), sum(length(coalesce(pare_texto_destino,''))), sum(length(coalesce(pare_pares,''))) FROM pares";
        let ra: (i64, Option<i64>, Option<i64>) = a.query_row(q, [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        let rb: (i64, Option<i64>, Option<i64>) = b.query_row(q, [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!(ra, rb);
        let _ = fs::remove_dir_all(&d);
    }
}
