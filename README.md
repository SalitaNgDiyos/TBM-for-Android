# TBM (The Bible Maker) for Android
The Bible Maker for Android (Tauri 2 + Rust + SQLite).

## Features
- Open `.tbm` and `.bib` projects from the phone or Drive (copied into the app; a different phone copy of the same name is kept as a backup)
- **Associate** switch: reading mode shows each word's links, dictionary entry and morph code; linking mode auto-selects the next unlinked Source word, takes phrases (hold the first word, tap the rest) and saves with Confirm, in the desktop's `pare_pares` format
- TGBEL dictionary and morph-code dictionary read in place on the phone (no copy)
- Third panel (Reference 1 / other Work Text, Reference 2), desktop paragraph layout, swipe between verses, the project's own statuses
- Edit **Work Text** (links stay on their words) and **Editorial Comments**; edits appear in the desktop's Project change tracker
- 4-dot verse status (`pare_situacao`), Book/Chapter/Verse navigator with the layout's printed verse numbers (Brenton, Rahlfs…)
- **Chapter View** (Work Text, Source, Reference 1/other Work Text, Reference 2, Interlinear)
- Export a dated `.tbm`/`.bib` copy or a `.usfm` book
- **GitHub book commit** to the same file and in the same format as the desktop's book commit; the token stays on the phone

## Development
- `node tests/tokenizer.test.js` checks the verse cutting against output of the desktop parser.
- `cd src-tauri && cargo test` checks labels, file names, line format and settings keys.
- `python3 scripts/gen-profiles.py PATH/TO/The-Bible-Maker/include` refreshes the LXX verse layouts (`src-tauri/src/profiles.json`).

## Signing
Release APKs are signed with the key in the repository secrets `TBM_ANDROID_KEYSTORE_B64` and `TBM_ANDROID_KEYSTORE_PASSWORD`. Android installs an update only when it is signed with the same key, so this key must never change. Without the secrets the build uses a one-off key and says so in the release notes.

## Licence

AGPL-3.0-or-later. Copyright (C) 2026 Edmund P. Valdez. See LICENSE.
