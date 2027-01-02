// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Bro. Ed
//
// Cloud backup and restore for project .tbm.zip archives via:
//   - GitHub Releases (reusing the app's existing GitHub token and repo)
//   - Google Drive (via a user-deployed Google Apps Script Web App URL)

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use crate::tbm::parse_owner_repo;

pub const DEFAULT_GITHUB_TAG: &str = "tbm-backups";
pub const DEFAULT_GDRIVE_FOLDER: &str = "TBM Backups";
pub const DEFAULT_KEEP_COUNT: usize = 5;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(default)]
pub struct CloudBackupConfig {
    /// "none" | "github" | "gdrive"
    pub provider: String,
    /// Optional GitHub repository override (OWNER/REPO or URL). Empty = open project's repo.
    pub github_repo: String,
    /// GitHub release tag used to store backup assets (default: "tbm-backups").
    pub github_tag: String,
    /// Google Apps Script Web App URL (https://script.google.com/macros/s/.../exec).
    pub gdrive_url: String,
    /// Optional shared secret sent to the Google Apps Script Web App.
    pub gdrive_secret: String,
    /// Google Drive folder name (default: "TBM Backups").
    pub gdrive_folder: String,
    /// Maximum cloud backups retained per project (0 = unlimited).
    pub keep_count: usize,
    /// Automatically upload a cloud backup when closing/leaving a project.
    pub auto_on_close: bool,
    /// Automatic cloud backup interval in minutes (0 = off).
    pub auto_interval_mins: u32,
}

impl Default for CloudBackupConfig {
    fn default() -> Self {
        Self {
            provider: "none".to_string(),
            github_repo: String::new(),
            github_tag: DEFAULT_GITHUB_TAG.to_string(),
            gdrive_url: String::new(),
            gdrive_secret: String::new(),
            gdrive_folder: DEFAULT_GDRIVE_FOLDER.to_string(),
            keep_count: DEFAULT_KEEP_COUNT,
            auto_on_close: false,
            auto_interval_mins: 0,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct CloudBackupItem {
    pub id: String,
    pub file_name: String,
    pub provider: String,
    pub kind: String,
    pub created: String,
    pub size: u64,
    pub note: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct CloudBackupStatus {
    pub config: CloudBackupConfig,
    pub has_github_token: bool,
    pub project_github_repo: String,
}

pub fn normalize_config(mut cfg: CloudBackupConfig) -> CloudBackupConfig {
    cfg.provider = match cfg.provider.trim().to_lowercase().as_str() {
        "github" => "github".to_string(),
        "gdrive" => "gdrive".to_string(),
        _ => "none".to_string(),
    };
    cfg.github_repo = cfg.github_repo.trim().to_string();
    cfg.github_tag = cfg.github_tag.trim().to_string();
    if cfg.github_tag.is_empty() {
        cfg.github_tag = DEFAULT_GITHUB_TAG.to_string();
    }
    cfg.gdrive_url = cfg.gdrive_url.trim().to_string();
    cfg.gdrive_secret = cfg.gdrive_secret.trim().to_string();
    cfg.gdrive_folder = cfg.gdrive_folder.trim().to_string();
    if cfg.gdrive_folder.is_empty() {
        cfg.gdrive_folder = DEFAULT_GDRIVE_FOLDER.to_string();
    }
    if cfg.keep_count > 100 {
        cfg.keep_count = 100;
    }
    cfg
}

pub fn load_config(path: &Path) -> CloudBackupConfig {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<CloudBackupConfig>(&s).ok())
        .map(normalize_config)
        .unwrap_or_default()
}

pub fn save_config(path: &Path, cfg: &CloudBackupConfig) -> Result<CloudBackupConfig, String> {
    let clean = normalize_config(cfg.clone());
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(&clean).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())?;
    Ok(clean)
}

/// True when `file_name` is a zipped backup belonging to project `base`.
pub fn matches_project_backup(file_name: &str, base: &str) -> bool {
    let zipped = file_name.ends_with(".tbm.zip") || file_name.ends_with(".bib.zip");
    if !zipped {
        return false;
    }
    let p_manual = format!("{}_backup_", base);
    let p_auto = format!("{}_autobackup_", base);
    file_name.starts_with(&p_manual) || file_name.starts_with(&p_auto)
}

/// Extracts `(kind, created)` from `<base>_(backup|autobackup)_<yyyy-mm-dd_hhnn>.tbm.zip`.
pub fn parse_backup_filename(file_name: &str, fallback_created: &str) -> (String, String) {
    let kind = if file_name.contains("_autobackup_") {
        "Automatic".to_string()
    } else {
        "Manual".to_string()
    };
    let stem = file_name
        .strip_suffix(".tbm.zip")
        .or_else(|| file_name.strip_suffix(".bib.zip"))
        .unwrap_or(file_name);
    let marker = if let Some(pos) = stem.rfind("_autobackup_") {
        Some(&stem[pos + "_autobackup_".len()..])
    } else if let Some(pos) = stem.rfind("_backup_") {
        Some(&stem[pos + "_backup_".len()..])
    } else {
        None
    };
    if let Some(stamp) = marker {
        if stamp.len() >= 15 && stamp.as_bytes()[10] == b'_' {
            let pretty = format!("{} {}:{}", &stamp[..10], &stamp[11..13], &stamp[13..15]);
            return (kind, pretty);
        }
    }
    let mut fb = fallback_created.replace('T', " ");
    if fb.len() > 16 {
        fb.truncate(16);
    }
    (kind, fb)
}

/// Returns IDs of items that exceed `keep_count` when sorted newest-first.
pub fn ids_to_prune(items: &[CloudBackupItem], keep_count: usize) -> Vec<String> {
    if keep_count == 0 || items.len() <= keep_count {
        return Vec::new();
    }
    let mut sorted = items.to_vec();
    sorted.sort_by(|a, b| b.created.cmp(&a.created).then(b.file_name.cmp(&a.file_name)));
    sorted.into_iter().skip(keep_count).map(|x| x.id).collect()
}

/// Resolves the target GitHub `(owner, repo)` from config override or open project setting.
pub fn resolve_github_repo(cfg: &CloudBackupConfig, project_repo: &str) -> Result<(String, String), String> {
    let raw = if !cfg.github_repo.trim().is_empty() {
        cfg.github_repo.trim()
    } else {
        project_repo.trim()
    };
    parse_owner_repo(raw).ok_or_else(|| {
        "No GitHub repository configured. Enter OWNER/REPO in Cloud Backup settings or set a GitHub repository for this project.".to_string()
    })
}

fn percent_encode_query(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn gh_get_json(url: &str, auth: &str) -> Result<Option<serde_json::Value>, String> {
    match ureq::get(url)
        .set("Authorization", auth)
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", "TBM-for-Android")
        .call()
    {
        Ok(resp) => resp.into_json::<serde_json::Value>().map(Some).map_err(|e| e.to_string()),
        Err(ureq::Error::Status(404, _)) => Ok(None),
        Err(ureq::Error::Status(code, resp)) => {
            let msg = resp.into_string().unwrap_or_default();
            Err(format!("GitHub HTTP {}: {}", code, msg.chars().take(160).collect::<String>()))
        }
        Err(e) => Err(format!("Could not reach GitHub: {}", e)),
    }
}

fn gh_ensure_release(owner: &str, repo: &str, tag: &str, auth: &str) -> Result<serde_json::Value, String> {
    let tag_url = format!(
        "https://api.github.com/repos/{}/{}/releases/tags/{}",
        owner,
        repo,
        percent_encode_query(tag)
    );
    if let Some(rel) = gh_get_json(&tag_url, auth)? {
        return Ok(rel);
    }
    let create_url = format!("https://api.github.com/repos/{}/{}/releases", owner, repo);
    let payload = serde_json::json!({
        "tag_name": tag,
        "name": "TBM Project Backups",
        "body": "Encrypted/zipped project backups created by TBM for Android.",
        "draft": false,
        "prerelease": true,
    });
    match ureq::post(&create_url)
        .set("Authorization", auth)
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", "TBM-for-Android")
        .send_json(payload)
    {
        Ok(resp) => resp.into_json::<serde_json::Value>().map_err(|e| e.to_string()),
        Err(ureq::Error::Status(code, resp)) => {
            let msg = resp.into_string().unwrap_or_default();
            Err(format!("Could not create GitHub backup release (HTTP {}): {}", code, msg.chars().take(160).collect::<String>()))
        }
        Err(e) => Err(format!("Could not reach GitHub: {}", e)),
    }
}

fn parse_github_assets(rel: &serde_json::Value, base: &str) -> Vec<CloudBackupItem> {
    let mut out = Vec::new();
    let Some(assets) = rel.get("assets").and_then(|v| v.as_array()) else {
        return out;
    };
    for a in assets {
        let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
        if !matches_project_backup(name, base) {
            continue;
        }
        let id = a
            .get("id")
            .and_then(|v| v.as_u64())
            .map(|n| n.to_string())
            .unwrap_or_default();
        if id.is_empty() {
            continue;
        }
        let size = a.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
        let fallback = a.get("updated_at").or_else(|| a.get("created_at")).and_then(|v| v.as_str()).unwrap_or("");
        let (kind, created) = parse_backup_filename(name, fallback);
        let note = a.get("label").and_then(|v| v.as_str()).unwrap_or("").to_string();
        out.push(CloudBackupItem {
            id,
            file_name: name.to_string(),
            provider: "github".to_string(),
            kind,
            created,
            size,
            note,
        });
    }
    out.sort_by(|a, b| b.created.cmp(&a.created).then(b.file_name.cmp(&a.file_name)));
    out
}

pub fn github_list(
    cfg: &CloudBackupConfig,
    project_repo: &str,
    token: &str,
    base: &str,
) -> Result<Vec<CloudBackupItem>, String> {
    if token.trim().is_empty() {
        return Err("No GitHub token is set. Save your GitHub token in Menu → GitHub first.".into());
    }
    let (owner, repo) = resolve_github_repo(cfg, project_repo)?;
    let auth = format!("Bearer {}", token.trim());
    let tag_url = format!(
        "https://api.github.com/repos/{}/{}/releases/tags/{}",
        owner,
        repo,
        percent_encode_query(&cfg.github_tag)
    );
    let Some(rel) = gh_get_json(&tag_url, &auth)? else {
        return Ok(Vec::new());
    };
    Ok(parse_github_assets(&rel, base))
}

pub fn github_upload(
    cfg: &CloudBackupConfig,
    project_repo: &str,
    token: &str,
    base: &str,
    zip_path: &Path,
    note: &str,
) -> Result<CloudBackupItem, String> {
    if token.trim().is_empty() {
        return Err("No GitHub token is set. Save your GitHub token in Menu → GitHub first.".into());
    }
    let (owner, repo) = resolve_github_repo(cfg, project_repo)?;
    let auth = format!("Bearer {}", token.trim());
    let rel = gh_ensure_release(&owner, &repo, &cfg.github_tag, &auth)?;
    let rel_id = rel
        .get("id")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "GitHub release response did not include an id.".to_string())?;
    let file_name = zip_path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Invalid backup file name.".to_string())?
        .to_string();

    // If an asset with the exact same filename already exists on the release, delete it first.
    if let Some(assets) = rel.get("assets").and_then(|v| v.as_array()) {
        for a in assets {
            if a.get("name").and_then(|v| v.as_str()) == Some(file_name.as_str()) {
                if let Some(old_id) = a.get("id").and_then(|v| v.as_u64()) {
                    let del_url = format!("https://api.github.com/repos/{}/{}/releases/assets/{}", owner, repo, old_id);
                    let _ = ureq::delete(&del_url)
                        .set("Authorization", &auth)
                        .set("Accept", "application/vnd.github+json")
                        .set("User-Agent", "TBM-for-Android")
                        .call();
                }
            }
        }
    }

    let bytes = fs::read(zip_path).map_err(|e| format!("Could not read backup zip: {}", e))?;
    let mut upload_url = format!(
        "https://uploads.github.com/repos/{}/{}/releases/{}/assets?name={}",
        owner,
        repo,
        rel_id,
        percent_encode_query(&file_name)
    );
    if !note.trim().is_empty() {
        upload_url.push_str("&label=");
        upload_url.push_str(&percent_encode_query(note.trim()));
    }
    let uploaded = match ureq::post(&upload_url)
        .set("Authorization", &auth)
        .set("Accept", "application/vnd.github+json")
        .set("Content-Type", "application/zip")
        .set("User-Agent", "TBM-for-Android")
        .send_bytes(&bytes)
    {
        Ok(resp) => resp.into_json::<serde_json::Value>().map_err(|e| e.to_string())?,
        Err(ureq::Error::Status(code, resp)) => {
            let msg = resp.into_string().unwrap_or_default();
            return Err(format!("GitHub upload failed (HTTP {}): {}", code, msg.chars().take(160).collect::<String>()));
        }
        Err(e) => return Err(format!("Could not upload backup to GitHub: {}", e)),
    };

    let id = uploaded
        .get("id")
        .and_then(|v| v.as_u64())
        .map(|n| n.to_string())
        .unwrap_or_default();
    let size = uploaded.get("size").and_then(|v| v.as_u64()).unwrap_or(bytes.len() as u64);
    let fallback = uploaded.get("created_at").and_then(|v| v.as_str()).unwrap_or("");
    let (kind, created) = parse_backup_filename(&file_name, fallback);
    let item = CloudBackupItem {
        id,
        file_name,
        provider: "github".to_string(),
        kind,
        created,
        size,
        note: note.trim().to_string(),
    };

    // Prune older assets for this project beyond keep_count
    if cfg.keep_count > 0 {
        if let Ok(all) = github_list(cfg, project_repo, token, base) {
            for old_id in ids_to_prune(&all, cfg.keep_count) {
                let del_url = format!("https://api.github.com/repos/{}/{}/releases/assets/{}", owner, repo, old_id);
                let _ = ureq::delete(&del_url)
                    .set("Authorization", &auth)
                    .set("Accept", "application/vnd.github+json")
                    .set("User-Agent", "TBM-for-Android")
                    .call();
            }
        }
    }

    Ok(item)
}

pub fn github_download(
    cfg: &CloudBackupConfig,
    project_repo: &str,
    token: &str,
    asset_id: &str,
    dest: &Path,
) -> Result<PathBuf, String> {
    if token.trim().is_empty() {
        return Err("No GitHub token is set.".into());
    }
    let (owner, repo) = resolve_github_repo(cfg, project_repo)?;
    let auth = format!("Bearer {}", token.trim());
    let url = format!(
        "https://api.github.com/repos/{}/{}/releases/assets/{}",
        owner, repo, asset_id
    );
    let resp = match ureq::get(&url)
        .set("Authorization", &auth)
        .set("Accept", "application/octet-stream")
        .set("User-Agent", "TBM-for-Android")
        .call()
    {
        Ok(r) => r,
        Err(ureq::Error::Status(code, _)) => return Err(format!("GitHub download failed (HTTP {}).", code)),
        Err(e) => return Err(format!("Could not download backup from GitHub: {}", e)),
    };
    let mut reader = resp.into_reader();
    let mut out = fs::File::create(dest).map_err(|e| e.to_string())?;
    std::io::copy(&mut reader, &mut out).map_err(|e| e.to_string())?;
    Ok(dest.to_path_buf())
}

// ---- Google Drive (via user-owned Google Apps Script Web App URL) ----

fn validate_gdrive_url(url: &str) -> Result<&str, String> {
    let u = url.trim();
    if u.is_empty() {
        return Err("No Google Drive Web App URL is set. Paste your Apps Script URL in Cloud Backup settings.".into());
    }
    if !u.starts_with("https://") {
        return Err("Google Drive Web App URL must start with https://".into());
    }
    Ok(u)
}

fn gdrive_post(url: &str, payload: serde_json::Value) -> Result<serde_json::Value, String> {
    let resp = match ureq::post(url)
        .set("User-Agent", "TBM-for-Android")
        .send_json(payload)
    {
        Ok(r) => r,
        Err(ureq::Error::Status(code, r)) => {
            let body = r.into_string().unwrap_or_default();
            return Err(format!("Google Drive HTTP {}: {}", code, body.chars().take(160).collect::<String>()));
        }
        Err(e) => return Err(format!("Could not reach Google Drive Web App: {}", e)),
    };
    let mut text = String::new();
    resp.into_reader()
        .take(64 * 1024 * 1024)
        .read_to_string(&mut text)
        .map_err(|e| format!("Could not read Google Drive response: {}", e))?;
    let val: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| "Google Drive Web App did not return valid JSON. Check that the Web App is deployed with access set to Anyone.".to_string())?;
    if val.get("ok").and_then(|v| v.as_bool()) == Some(false) {
        let err = val.get("error").and_then(|v| v.as_str()).unwrap_or("Unknown error");
        return Err(format!("Google Drive error: {}", err));
    }
    Ok(val)
}

pub fn gdrive_list(cfg: &CloudBackupConfig, base: &str) -> Result<Vec<CloudBackupItem>, String> {
    let url = validate_gdrive_url(&cfg.gdrive_url)?;
    let val = gdrive_post(
        url,
        serde_json::json!({
            "action": "list",
            "secret": cfg.gdrive_secret,
            "folder": cfg.gdrive_folder,
            "project": base,
        }),
    )?;
    let mut out = Vec::new();
    if let Some(files) = val.get("files").and_then(|v| v.as_array()) {
        for f in files {
            let name = f.get("file_name").or_else(|| f.get("name")).and_then(|v| v.as_str()).unwrap_or("");
            if !matches_project_backup(name, base) {
                continue;
            }
            let id = f.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if id.is_empty() {
                continue;
            }
            let size = f.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
            let fallback = f.get("created").and_then(|v| v.as_str()).unwrap_or("");
            let (kind, created) = parse_backup_filename(name, fallback);
            let note = f.get("note").and_then(|v| v.as_str()).unwrap_or("").to_string();
            out.push(CloudBackupItem {
                id,
                file_name: name.to_string(),
                provider: "gdrive".to_string(),
                kind,
                created,
                size,
                note,
            });
        }
    }
    out.sort_by(|a, b| b.created.cmp(&a.created).then(b.file_name.cmp(&a.file_name)));
    Ok(out)
}

pub fn gdrive_upload(
    cfg: &CloudBackupConfig,
    base: &str,
    zip_path: &Path,
    note: &str,
) -> Result<CloudBackupItem, String> {
    let url = validate_gdrive_url(&cfg.gdrive_url)?;
    let file_name = zip_path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Invalid backup file name.".to_string())?
        .to_string();
    let bytes = fs::read(zip_path).map_err(|e| format!("Could not read backup zip: {}", e))?;
    let data_b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    let val = gdrive_post(
        url,
        serde_json::json!({
            "action": "upload",
            "secret": cfg.gdrive_secret,
            "folder": cfg.gdrive_folder,
            "project": base,
            "file_name": file_name,
            "note": note.trim(),
            "keep": cfg.keep_count,
            "data_b64": data_b64,
        }),
    )?;
    let id = val.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let size = val.get("size").and_then(|v| v.as_u64()).unwrap_or(bytes.len() as u64);
    let fallback = val.get("created").and_then(|v| v.as_str()).unwrap_or("");
    let (kind, created) = parse_backup_filename(&file_name, fallback);
    Ok(CloudBackupItem {
        id,
        file_name,
        provider: "gdrive".to_string(),
        kind,
        created,
        size,
        note: note.trim().to_string(),
    })
}

pub fn gdrive_download(cfg: &CloudBackupConfig, file_id: &str, dest: &Path) -> Result<PathBuf, String> {
    let url = validate_gdrive_url(&cfg.gdrive_url)?;
    let val = gdrive_post(
        url,
        serde_json::json!({
            "action": "download",
            "secret": cfg.gdrive_secret,
            "id": file_id,
        }),
    )?;
    let b64 = val
        .get("data_b64")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Google Drive response did not contain backup file data.".to_string())?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|_| "Google Drive returned invalid base64 backup data.".to_string())?;
    fs::write(dest, &bytes).map_err(|e| e.to_string())?;
    Ok(dest.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_round_trip_and_defaults() {
        let dir = std::env::temp_dir().join(format!("tbm_cloud_cfg_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let p = dir.join("cloud_backup.json");
        let def = load_config(&p);
        assert_eq!(def.provider, "none");
        assert_eq!(def.github_tag, DEFAULT_GITHUB_TAG);
        assert_eq!(def.gdrive_folder, DEFAULT_GDRIVE_FOLDER);
        assert_eq!(def.keep_count, DEFAULT_KEEP_COUNT);

        let saved = save_config(
            &p,
            &CloudBackupConfig {
                provider: "GitHub".into(),
                github_repo: " SalitaNgDiyos/MyBackups ".into(),
                github_tag: "".into(),
                gdrive_url: "https://script.google.com/macros/s/abc/exec".into(),
                gdrive_secret: "tok".into(),
                gdrive_folder: "".into(),
                keep_count: 7,
                auto_on_close: true,
                auto_interval_mins: 60,
            },
        )
        .unwrap();
        assert_eq!(saved.provider, "github");
        assert_eq!(saved.github_repo, "SalitaNgDiyos/MyBackups");
        assert_eq!(saved.github_tag, DEFAULT_GITHUB_TAG);
        assert_eq!(saved.gdrive_folder, DEFAULT_GDRIVE_FOLDER);
        assert_eq!(load_config(&p), saved);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn backup_filename_matching_and_parsing() {
        assert!(matches_project_backup("AMB_backup_2027-01-02_0215.tbm.zip", "AMB"));
        assert!(matches_project_backup("AMB_autobackup_2027-01-02_0215.tbm.zip", "AMB"));
        assert!(!matches_project_backup("Other_backup_2027-01-02_0215.tbm.zip", "AMB"));
        assert!(!matches_project_backup("AMB_backup_2027-01-02_0215.txt", "AMB"));

        let (k1, c1) = parse_backup_filename("AMB_backup_2027-01-02_0215.tbm.zip", "");
        assert_eq!((k1.as_str(), c1.as_str()), ("Manual", "2027-01-02 02:15"));
        let (k2, c2) = parse_backup_filename("AMB_autobackup_2027-01-02_1430.tbm.zip", "");
        assert_eq!((k2.as_str(), c2.as_str()), ("Automatic", "2027-01-02 14:30"));
    }

    #[test]
    fn retention_prunes_oldest_items_only() {
        let mk = |id: &str, created: &str| CloudBackupItem {
            id: id.into(),
            file_name: format!("P_backup_{}.tbm.zip", id),
            provider: "github".into(),
            kind: "Manual".into(),
            created: created.into(),
            size: 100,
            note: String::new(),
        };
        let items = vec![
            mk("1", "2027-01-01 01:00"),
            mk("3", "2027-01-03 01:00"),
            mk("2", "2027-01-02 01:00"),
            mk("4", "2027-01-04 01:00"),
        ];
        assert_eq!(ids_to_prune(&items, 2), vec!["2".to_string(), "1".to_string()]);
        assert!(ids_to_prune(&items, 0).is_empty());
        assert!(ids_to_prune(&items, 5).is_empty());
    }

    #[test]
    fn resolve_repo_prefers_override_then_project() {
        let mut cfg = CloudBackupConfig::default();
        assert_eq!(
            resolve_github_repo(&cfg, "https://github.com/SalitaNgDiyos/TestRepo").unwrap(),
            ("SalitaNgDiyos".to_string(), "TestRepo".to_string())
        );
        cfg.github_repo = "Owner/PrivateBackups".into();
        assert_eq!(
            resolve_github_repo(&cfg, "https://github.com/SalitaNgDiyos/TestRepo").unwrap(),
            ("Owner".to_string(), "PrivateBackups".to_string())
        );
    }
}
