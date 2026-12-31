# TBMA Mandatory Workspace Rules

Follow these rules on every session in `SalitaNgDiyos/TBM-for-Android` (`Neon` branch):

1. **Request-Batching TODO Rule**
   - Always record every requested change, bug fix, or feature into a numbered TODO list (`#1`, `#2`, `#3`, ...) first.
   - Do **not** edit code, bump versions, build, or commit until the user explicitly says **"Build"**.
   - Reset TODO numbering back to `#1` after each release.

2. **GitHub Privacy & Attribution**
   - **Never** put the maintainer's real/full name anywhere in GitHub (commits, patches, docs, `AGENTS.md`, `README.md`, release notes, or code comments).
   - Commit strictly as `Teofilo <46296587+SalitaNgDiyos@users.noreply.github.com>`.
   - Never include AI tool names, model names, or `Co-Authored-By:` trailers in commits, code comments, or release notes.

3. **User Guide & Frontend Bundle Sync**
   - Update `src/guide.js` for every user-facing feature or UI change.
   - Run `npm run build:web` after any `src/` edit so `dist/` stays in sync.

4. **Version Bump on App Releases**
   - On `"Build"` for app changes, bump version `X.Y.Z` across all 4 files plus release notes:
     - `package.json`
     - `src-tauri/tauri.conf.json`
     - `src-tauri/Cargo.toml`
     - `src-tauri/Cargo.lock` (`name = "tbm_for_android"`)
     - `release-notes/X.Y.Z.md`
   - For docs-only commits with no app changes, omit the version bump and add `[skip ci]` to the commit subject.

5. **Verification & CI**
   - Run `npm run build:web`, `npm test`, `for f in src/*.js; do node --check "$f"; done`, and `(cd src-tauri && cargo test)` when Rust is available.
   - State honestly what was verified locally vs. on GitHub Actions CI.
   - Check CI failure logs at `https://api.github.com/repos/SalitaNgDiyos/TBM-for-Android/releases/tags/ci-log` if a build fails.

6. **Data Safety & License**
   - Preserve `AGPL-3.0-or-later` compliance.
   - Never destructively overwrite user `.tbm` SQLite data (`pare_texto_origem`, `pare_pares`, comments, status); ensure verse mutations refresh or invalidate the TM cache (`refresh_verse` / `forget`).
