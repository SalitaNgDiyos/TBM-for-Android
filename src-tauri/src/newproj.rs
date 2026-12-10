// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Create a new project (port of the desktop's New project wizard and
// project_database_bootstrap.pas): an empty project file with one row per
// verse of the chosen part of the Bible, in the KJV layout.

use crate::publish::kjv_slots;
use crate::tbm::profiles;
use std::collections::HashMap;
use rusqlite::{params, Connection};
use std::path::Path;

const SCHEMA: [&str; 11] = [
    "CREATE TABLE traducoes (trad_lori_id integer not null, trad_ldes_id integer not null, trad_ocorrencias integer)",
    "CREATE TABLE sintagmas_locucoes_origem (slor_lori_id integer not null, slor_sori_id integer not null, slor_ordem integer not null)",
    "CREATE TABLE sintagmas_locucoes_destino (slde_ldes_id integer not null, slde_sdes_id integer not null, slde_ordem integer not null)",
    "CREATE TABLE pares (pare_id text primary key, pare_ref text, pare_texto_origem text, pare_texto_destino text, pare_texto_consulta1 text, pare_texto_consulta2 text, pare_pares text, pare_situacao number, pare_comentarios text)",
    "CREATE TABLE locucoes_origem (lori_id integer not null primary key, lori_qtde_sintagmas integer, lori_locucao varchar(200) unique)",
    "CREATE TABLE locucoes_destino (ldes_id integer not null primary key, ldes_qtde_sintagmas integer, ldes_locucao varchar(200) unique)",
    "CREATE TABLE info (id text primary key, valor text)",
    "CREATE TABLE association_memory_occurrences (amo_reference text not null, amo_source text not null, amo_target text not null, amo_occurrences integer not null, primary key (amo_reference, amo_source, amo_target))",
    "CREATE UNIQUE INDEX trad_uk on traducoes(trad_lori_id, trad_ldes_id)",
    "CREATE UNIQUE INDEX slor_uk on sintagmas_locucoes_origem(slor_lori_id, slor_sori_id, slor_ordem)",
    "CREATE UNIQUE INDEX slde_uk on sintagmas_locucoes_destino(slde_ldes_id, slde_sdes_id, slde_ordem)",
];

const INDEXES: [&str; 3] = [
    "CREATE INDEX lori_locucao_idx ON locucoes_origem (lori_locucao)",
    "CREATE INDEX ldes_locucao_idx ON locucoes_destino (ldes_locucao)",
    "CREATE INDEX association_memory_occurrence_pair_idx ON association_memory_occurrences (amo_source, amo_target, amo_reference)",
];

/// The statuses of a translation project (desktop DefaultStatusDefinitions).
const TRANSLATION_STATUSES: &str = r##"[{"id":0,"caption":"Awaiting translation","color":"#FF0000","display_order":0},{"id":1,"caption":"Translating","color":"#FFFF00","display_order":1},{"id":2,"caption":"Ready for review","color":"#FF8000","display_order":2},{"id":3,"caption":"Has pending issues","color":"#FF00FF","display_order":3},{"id":4,"caption":"Reviewed","color":"#008000","display_order":4}]"##;

/// A file name made from the project name: letters, digits, spaces and . _ -
pub fn file_name_for(name: &str) -> String {
    let cleaned: String = name
        .trim()
        .chars()
        .map(|c| if c.is_alphanumeric() || c == ' ' || c == '.' || c == '_' || c == '-' { c } else { ' ' })
        .collect();
    let cleaned = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let cleaned = cleaned.trim_matches('.').trim().to_string();
    if cleaned.is_empty() {
        String::new()
    } else {
        format!("{}.tbm", cleaned)
    }
}

/// The rows of a new project: (pare_id, pare_ref). KJV layout, or one of the
/// profile layouts for the Old Testament part (the desktop's
/// TBibleReferenceEnumerator: the layout's books in its order, its chapters
/// and verse counts, and the KJV verse each row matches); the New Testament
/// is always KJV.
pub fn rows_for(scope: &str, versification: &str) -> Result<Vec<(String, String)>, String> {
    let kjv_rows = |books: std::ops::RangeInclusive<i32>| -> Vec<(String, String)> {
        kjv_slots(scope)
            .into_iter()
            .filter(|(b, _, _)| books.contains(b))
            .map(|(b, c, v)| {
                let id = format!("{},{},{}", b, c, v);
                (id.clone(), id)
            })
            .collect()
    };
    if versification.is_empty() || versification == "kjv" {
        return Ok(kjv_rows(1..=66));
    }
    let Some(p) = profiles().get(versification) else {
        return Err(format!("Unknown Old Testament layout {}", versification));
    };
    let mut rows = Vec::new();
    if scope != "NT" {
        let over: HashMap<(i32, i32, i32), (i32, i32, i32)> = p.kjv.iter().map(|g| ((g[0], g[1], g[2]), (g[3], g[4], g[5]))).collect();
        for book in &p.order {
            for ch in p.chapters.iter().filter(|c| c[0] == *book) {
                for v in 1..=ch[2] {
                    let id = format!("{},{},{}", book, ch[1], v);
                    let r = match over.get(&(*book, ch[1], v)) {
                        None => id.clone(),
                        Some((kb, kc, kv)) if *kb > 0 => format!("{},{},{}", kb, kc, kv),
                        Some(_) => String::new(),
                    };
                    rows.push((id, r));
                }
            }
        }
    }
    if scope != "OT" {
        rows.extend(kjv_slots("NT").into_iter().map(|(b, c, v)| {
            let id = format!("{},{},{}", b, c, v);
            (id.clone(), id)
        }));
    }
    Ok(rows)
}

pub fn valid_scope(scope: &str) -> bool {
    matches!(scope, "OT" | "NT" | "ONT")
}

/// Creates the project file at `path` (which must not exist). On any failure
/// the half-made file is removed.
pub fn create_database(path: &Path, name: &str, scenario: &str, scope: &str, tokenizer: i32, versification: &str) -> Result<usize, String> {
    if !valid_scope(scope) {
        return Err("Choose Old Testament, New Testament or Whole Bible.".into());
    }
    if path.exists() {
        return Err("A project file already exists at this location".into());
    }
    let result = (|| -> Result<usize, String> {
        let mut conn = Connection::open(path).map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for s in SCHEMA {
            tx.execute(s, []).map_err(|e| e.to_string())?;
        }
        for s in INDEXES {
            tx.execute(s, []).map_err(|e| e.to_string())?;
        }
        let slots = rows_for(scope, versification)?;
        {
            let mut ins = tx
                .prepare("INSERT INTO pares (pare_id, pare_ref, pare_texto_origem, pare_texto_destino, pare_texto_consulta1, pare_texto_consulta2, pare_pares, pare_situacao, pare_comentarios) VALUES (?1, ?2, '', '', '', '', '', 0, '')")
                .map_err(|e| e.to_string())?;
            for (id, r) in &slots {
                ins.execute(params![id, r]).map_err(|e| e.to_string())?;
            }
        }
        let translation = scenario == "translation";
        let mut info: Vec<(&str, String)> = vec![
            ("descricao", name.trim().to_string()),
            ("tokenizer_version", tokenizer.clamp(1, 3).to_string()),
            ("project.scenario", if translation { "translation" } else { "association" }.to_string()),
            ("project.scope", scope.to_string()),
            ("workflow.suggestion_mode", "0".into()),
            ("workflow.automatic_suggestion", "0".into()),
            ("workflow.default_verse_mode", if translation { "1" } else { "0" }.into()),
        ];
        if translation {
            info.push(("status.catalog", TRANSLATION_STATUSES.to_string()));
        }
        if versification != "kjv" && !versification.is_empty() {
            info.push(("project.versification", versification.to_string()));
        }
        for (k, v) in info {
            tx.execute("INSERT INTO info (id, valor) VALUES (?1, ?2)", params![k, v]).map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(slots.len())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(path);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_become_file_names() {
        assert_eq!(file_name_for("  My / Bible: 2026 "), "My Bible 2026.tbm");
        assert_eq!(file_name_for("***"), "");
        assert_eq!(file_name_for("Ang Biblia.v2"), "Ang Biblia.v2.tbm");
    }

    #[test]
    fn databases_have_the_right_rows() {
        let d = std::env::temp_dir().join(format!("tbm_newproj_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        for (scope, n) in [("NT", 7957), ("OT", 23145), ("ONT", 31102)] {
            let p = d.join(format!("{}.tbm", scope));
            assert_eq!(create_database(&p, "T", "association", scope, 2, "kjv").unwrap(), n);
            let c = Connection::open(&p).unwrap();
            let rows: i64 = c.query_row("SELECT count(*) FROM pares", [], |r| r.get(0)).unwrap();
            assert_eq!(rows as usize, n);
            let first: String = c.query_row("SELECT pare_id FROM pares ORDER BY rowid LIMIT 1", [], |r| r.get(0)).unwrap();
            assert_eq!(first, if scope == "NT" { "40,1,1" } else { "1,1,1" });
            assert!(create_database(&p, "T", "association", scope, 2, "kjv").is_err());
        }
        let p = d.join("tr.tbm");
        create_database(&p, "Tr", "translation", "NT", 3, "kjv").unwrap();
        let c = Connection::open(&p).unwrap();
        let sc: String = c.query_row("SELECT valor FROM info WHERE id='project.scenario'", [], |r| r.get(0)).unwrap();
        assert_eq!(sc, "translation");
        assert_eq!(crate::tbm::read_statuses(&c).len(), 5);
        assert!(create_database(&d.join("bad.tbm"), "x", "association", "XX", 2, "kjv").is_err());
        assert!(!d.join("bad.tbm").exists());
        // the PC's layouts: row counts as the desktop's tables, first row, KJV refs
        for (key, ot, first) in [("lxx_brenton", 28597, "1,1,1"), ("lxx_rahlfs", 29204, "1,1,1"), ("lxx_swete", 28887, "1,1,1"), ("catholic_douay", 27860, "1,1,1"), ("orthodox", 28627, "1,1,1")] {
            let p = d.join(format!("{}.tbm", key));
            assert_eq!(create_database(&p, "L", "association", "OT", 2, key).unwrap(), ot);
            let c = Connection::open(&p).unwrap();
            let f: String = c.query_row("SELECT pare_id FROM pares ORDER BY rowid LIMIT 1", [], |r| r.get(0)).unwrap();
            assert_eq!(f, first);
            let v: String = c.query_row("SELECT valor FROM info WHERE id='project.versification'", [], |r| r.get(0)).unwrap();
            assert_eq!(v, key);
        }
        let p = d.join("b_ont.tbm");
        let n = create_database(&p, "B", "association", "ONT", 2, "lxx_brenton").unwrap();
        assert_eq!(n, 28597 + 7957);
        let c = Connection::open(&p).unwrap();
        // Brenton Gen 10 row 28 shares its KJV verse (Gen 10:28 is a split)
        let r: String = c.query_row("SELECT pare_ref FROM pares WHERE pare_id='1,10,28'", [], |r| r.get(0)).unwrap();
        assert_eq!(r, "1,10,28");
        let r: String = c.query_row("SELECT pare_ref FROM pares WHERE pare_id='1,17,4'", [], |r| r.get(0)).unwrap();
        assert_eq!(r, "1,17,3");
        let last: String = c.query_row("SELECT pare_id FROM pares ORDER BY rowid DESC LIMIT 1", [], |r| r.get(0)).unwrap();
        assert_eq!(last, "66,22,21");
        let nt1: String = c.query_row("SELECT pare_id FROM pares WHERE rowid = 28598", [], |r| r.get(0)).unwrap();
        assert_eq!(nt1, "40,1,1");
        assert!(create_database(&d.join("u.tbm"), "x", "association", "OT", 2, "nope").is_err());
        let _ = std::fs::remove_dir_all(&d);
    }
}
