# TBM for Android (TBMA) — Repository & Workflow Guide

This file provides repository context, architecture, build/test commands, and mandatory workflow rules for any contributor or coding agent working on **TBM for Android (TBMA)**.

---

## 1. Project Identity & Baseline

| Field | Value |
| :--- | :--- |
| **App Name** | TBM for Android (TBMA) — `tbm-for-android` |
| **Canonical Repo** | `https://github.com/SalitaNgDiyos/TBM-for-Android` |
| **Clone URL** | `https://github.com/SalitaNgDiyos/TBM-for-Android.git` |
| **Active Branch** | `Neon` |
| **Current Baseline** | `v0.4.73` (`2f0e488`; next release `v0.4.74`) |
| **License** | `AGPL-3.0-or-later` |
| **Companion Desktop Repo** | `https://github.com/SalitaNgDiyos/The-Bible-Maker` (`Neon` branch) |
| **CI Failure Log Endpoint** | `https://api.github.com/repos/SalitaNgDiyos/TBM-for-Android/releases/tags/ci-log` |

> **Repo Rename Note:** The repository was renamed from `TBM-for-Android-` (trailing hyphen) to `TBM-for-Android`. Always use `SalitaNgDiyos/TBM-for-Android` for git remotes and GitHub API calls.

---

## 2. Mandatory Workflow Rules

1. **Request-Batching TODO Rule**
   - Record every requested change, fix, or feature into a numbered TODO list (`#1`, `#2`, `#3`, ...) first.
   - Do **not** edit source files, bump versions, build, or commit until the user explicitly says **"Build"**.
   - Reset TODO numbering back to `#1` after each shipped release.

2. **GitHub Privacy & Attribution Rule (Strict)**
   - **Never** put the maintainer's real/full name anywhere in GitHub (commits, patches, docs, `AGENTS.md`, `README.md`, release notes, or code comments).
   - Commit strictly as:
     `Teofilo <46296587+SalitaNgDiyos@users.noreply.github.com>`
   - Never include AI/assistant names, model names, or `Co-Authored-By:` trailers in commit messages, code comments, or release notes.

3. **User Guide & Web Bundle Sync**
   - Update `src/guide.js` for every user-facing feature or UI change.
   - Always run `npm run build:web` after editing `src/` so `dist/` stays in sync.

4. **Version Bump Checklist (4 Files + Release Notes)**
   When shipping a new app version `X.Y.Z` on `"Build"`, update:
   - `package.json` (`"version": "X.Y.Z"`)
   - `src-tauri/tauri.conf.json` (`"version": "X.Y.Z"`)
   - `src-tauri/Cargo.toml` (`version = "X.Y.Z"`)
   - `src-tauri/Cargo.lock` (`name = "tbm_for_android"` entry)
   - `release-notes/X.Y.Z.md` (concise user-facing changelog)

   For docs-only commits with no app changes, include `[skip ci]` in the commit subject and omit the version bump.

5. **Verification & CI Hygiene**
   - Before committing code changes, run:
     ```bash
     npm run build:web
     npm test
     for f in src/*.js; do node --check "$f"; done
     (cd src-tauri && cargo test)
     ```
   - Clearly state what was verified locally vs. what will be verified by GitHub Actions CI.
   - If `.github/workflows/android.yml` fails, inspect the log at `https://api.github.com/repos/SalitaNgDiyos/TBM-for-Android/releases/tags/ci-log` and fix before closing the release.
   - Retain only the latest 2 APK releases on GitHub.

6. **Data Safety & License**
   - Maintain `AGPL-3.0-or-later` compliance.
   - Never make destructive changes to user `.tbm` SQLite databases (Greek source text `pare_texto_origem`, word-to-word links `pare_pares`, comments, status). Any verse mutation must refresh or invalidate the Translation Memory cache (`refresh_verse` / `forget`).

---

## 3. Architecture & File Map

TBM for Android is a **Tauri 2** Android app with a vanilla HTML/CSS/JS frontend bundled into `dist/` and a Rust backend handling `.tbm` SQLite databases, Translation Memory, alignment, search/replace, export/publishing, and GitHub sync.

### Frontend (`src/` → `dist/` via `npm run build:web`)
| File | Responsibility |
| :--- | :--- |
| `src/index.html` | App shell, panels, menus, modals |
| `src/app.css` | Styling, themes, compact/icon Link pills, responsive layouts |
| `src/app.js` | Main UI controller, Link mode, STW/AWT selection (`startWorkFirst`, `onTapWork`), Reference Bible panels (4 external Bibles) |
| `src/predict.js` | Automatic Suggestion / Prediction (ASP) engine and lookahead matching |
| `src/guide.js` | In-app User Guide |
| `src/memory.js` | Translation Memory UI and Analytical Dictionary controls |
| `src/tokenizer.js` | Verse/word tokenizer aligned with desktop TBM parser |
| `src/editundo.js` | Unlimited per-verse Undo stack for Link mode |
| `src/tools.js`, `src/dig.js`, `src/lookup.js` | Word study, concordance/dig, and dictionary lookup panels |
| `src/patch.js`, `src/diffview.js` | Patch application and verse diff visualization |
| `src/newproject.js`, `src/projectio.js`, `src/backup.js`, `src/copyword.js` | Project creation, import/export, backups, and word-copy helpers |

### Rust Backend (`src-tauri/src/`)
| File | Responsibility |
| :--- | :--- |
| `lib.rs` | Tauri command registry and entrypoints |
| `memory.rs` | Translation Memory index, real-time cache (`Arc::make_mut` + monotonic write-revision counter), `WorkFilter`, Analytical Dictionary export |
| `tbm.rs`, `texts.rs` | `.tbm` SQLite database access and verse/work-text persistence |
| `align.rs`, `dig.rs`, `dict.rs` | Word alignment, dig/concordance queries, lexicon lookups |
| `find.rs`, `patch.rs`, `chlog.rs` | Find/replace/restore, patch apply, changelog tracking |
| `import.rs`, `publish.rs`, `newproj.rs`, `backup.rs` | Project import, publishing/export, project initialization, backup |
| `profiles.json`, `kjv_versification.json` | Bundled project profiles and KJV versification map |
| `main.rs` | Binary entrypoint |

### Tests, Build Scripts & CI
- `tests/tokenizer.test.js` — 399 desktop-parser parity test cases.
- `tests/predict.test.js` — 56 ASP engine test cases (including `#56` exact multi-word match protection).
- `scripts/build-web.mjs` — Bundles `src/` into `dist/`.
- `scripts/gen-profiles.py` — Generates `src-tauri/src/profiles.json`.
- `.github/workflows/android.yml` — Android APK CI build, release publishing, and `ci-log` upload.

---

## 4. Recent Milestones (`v0.4.68` – `v0.4.73`)

- **`v0.4.68` (`caeed55`):** Unlimited per-verse `Undo` button on Link mode pill (`src/editundo.js`).
- **`v0.4.69` (`b974ad4` / `42270b6`):** `Menu → View → Link pill` toggle (`Icons+Text` and `Icons`-only compact styles).
- **`v0.4.70` (`ca335ce` / `fb0d421`):** Protected exact multi-word ASP matches from single-word function-word lookahead trimming (`src/predict.js`, `tests/predict.test.js` Test `#56`).
- **`v0.4.71` (`73189ef` / `3724c5c`):** Fixed real-time Translation Memory updates via monotonic write-revision counter and clone-on-write (`Arc::make_mut`) in `src-tauri/src/memory.rs`, wired across `save_verse_text`, `switch_work_text`, `find_replace`, `find_restore`, and `patch_apply`.
- **`v0.4.72` (`c853f05`):** Preserved first STW selection when tapping an adjacent STW after adjusting an ASP prediction (`startWorkFirst()` / `onTapWork()` in `src/app.js`).
- **`v0.4.73` (`2f0e488`):** Added 2 extra external Reference Bibles (4 total) to Reference 2 panel dropdown.

---

## 5. Workspace Onboarding Checklist

- [ ] Confirm branch is `Neon` and remote points to `https://github.com/SalitaNgDiyos/TBM-for-Android.git`.
- [ ] Confirm git identity: `Teofilo <46296587+SalitaNgDiyos@users.noreply.github.com>`.
- [ ] Run `npm run build:web && npm test` to verify baseline frontend and unit tests.
- [ ] Run `(cd src-tauri && cargo test)` on machines with Rust installed.
- [ ] Confirm `.agent/rules/tbma-workflow.md` is active in your workspace rules.
