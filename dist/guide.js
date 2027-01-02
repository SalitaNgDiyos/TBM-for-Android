// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Bro. Ed
// In-app User Guide: searchable topics, "Show me" highlights, and a step-by-step tour.
(function () {
  const $g = id => document.getElementById(id);
  const TOPICS = [
    { id: 'start', title: 'Getting started', body: [
      'The Bible Maker for Android works on the same .tbm / .bib project file as the desktop app.',
      'Open a project from Menu (the ⋯ button) → Open project…, or tap a "Resume" button on the start screen.',
      'The title at the top is the verse you are on. Tap it to jump to another book, chapter or verse.',
    ], show: { sel: '#btnMenu', text: 'The Menu button: open projects, themes, dictionaries, export, GitHub and updates.' } },
    { id: 'move', title: 'Moving between verses', body: [
      'Use the ‹ and › buttons in the bottom bar, or swipe left and right on the verse.',
      'Tap the title (for example "Genesis 1:2") to pick a book, chapter and verse from a list.',
    ], show: { sel: '#btnNav', text: 'Tap the title to go to any verse.' } },
    { id: 'status', title: 'Verse status dots', body: [
      'The four dots at the top are the verse status: not associated, associating, needs review, associated.',
      'Tap a dot to set the status. The app also sets it for you when you link or clear words, using the same rule as the desktop app.',
      'The small text under the title shows the name of the current status.',
    ], show: { sel: '#statusDots', text: 'Tap a dot to set this verse\'s status.' } },
    { id: 'link', title: 'Linking Source words to Work Text words', body: [
      '1. Turn on Link in the bottom bar. (It is always off when a project opens.)',
      '2. The next unlinked Source word is selected for you. Tap other Source words to add or remove them (one tap each), tap Skip inside the bottom pill to step to the next Source word in the verse (looping back to the first), or hold Skip to jump directly to the next unlinked Source word.',
      '3. The app automatically predicts and selects the matching unlinked word(s) closest to the previously linked word in the active Work Text using the visible Translation Memory chips—following exact word sequence for multi-word Translation Memory entries (while letting a closer non-overlapping exact single-word match beat a distant phrase clauses away), skipping standalone Tagalog particles, pronouns, and function words (ang, sa, mga, ng, na, niya, etc.) in partial hits, and prioritizing content/root-word matches (including Tagalog -ng pronoun linkers like kanila ↔ kanilang and kanya ↔ kanyang, ignoring capitalization, and stripping Tagalog prefixes/suffixes before substring fallback so unrelated words sharing a prefix like magpa- do not falsely match) ahead of standalone function words, expanding to adjacent left/right unlinked words from the same Translation Memory entry (including Tagalog -ng linker shifts like isang ↔ isa and stepping past 1–2 intervening words within the same clause), with a 3-word lookahead batch across the next two unlinked Source words to avoid grabbing dangling words that belong to the next phrase—and applies built-in Greek-to-Filipino alignment rules (LXX proper-name transliteration, finite-verb + enclitic pronoun expansion (scanning adjacent and 1–3 skipped words right/left in closest-distance priority within the clause, with 2S → 2P honorific tolerance), infinitive-verb para inclusion on the left, plural-word mga inclusion on the left (across plural nouns, adjectives, participles, and pronouns) and nominative-noun ang (and anarthrous plural ang mga) inclusion, multi-word kinship and spatial preposition syntagms like anak na lalake and sa loob ng, AMB OT/NT lexicon anchors, Tagalog affix/CV-reduplication/d-r normalization, búhay vs. buhay/buháy accent disambiguation, and contextual σφόδρα / γῆ rules)—or falls back to the next unlinked word in the active Work Text if neither Translation Memory nor grammar rules match. Tap Scan inside the bottom pill to step through matching linked and unlinked words from the first word of the verse to the last (Confirm can reconfirm or reassign already-linked words), hold Scan to jump directly to the next unlinked Active Work Text word, or tap Work Text words directly to adjust the selection.',
      '4. Tap Confirm (bottom right). The words become linked and the next Source word and Work Text prediction are selected. After your first Confirm in Link mode, an Undo button appears on the bottom pill with unlimited undo — tap Undo to revert one confirmed link at a time and re-select that Source word. You can switch the bottom Link pill between Icons+Text and compact Icons-only in Menu → View → Link pill.',
      'You can also go the other way round: tap the Work Text words first, then tap the Source word.',
      'Shortcut: tap and hold a Work Text word (in either Work Text) to add it to the words you have marked and Confirm in one step. It works with several Source or Work Text words selected.',
      'If you tap a word with Link off and then turn Link on, that word—along with any linked Source or Work Text word(s)—stays selected (no jump to the next word until you Confirm).',
      'Linked words are shown stronger, unlinked words dimmer. Only the selected word and the words linked to a tapped word are highlighted.',
    ], show: { sel: '#dock .switch', text: 'Turn Link on to start linking.' } },
    { id: 'unlink', title: 'Unlinking and clearing', body: [
      'With Link off, tap a linked word (Source or Work Text): an Unlink button appears inside the bottom bar, next to the Link switch. Tap it to remove just that link.',
      'With Link on, select a linked Source word and the same Unlink button removes its link.',
      'Clear drops the words you have selected without changing any link.',
    ], show: { sel: '#btnClearSel', text: 'Clear removes your current selection.' } },
    { id: 'details', title: 'Word details and dictionaries', body: [
      'With Link off, tap any word to see its Strong\'s number, dictionary meaning and morph code in Word details.',
      'Tap the dictionary line to open the full entry, laid out as on the PC.',
      'Choose the dictionaries in Menu → Dictionaries. A .dct.twm file is read where it is on the phone, with no copy.',
    ], show: { sel: '#detailsBody', text: 'Word details appear here when you tap a word.' } },
    { id: 'memory', title: 'Translation memory', body: [
      'Under Word details, "Translation memory" lists how the selected Source word was translated before in this project, most used first, with the number of times (as the desktop\'s Translation Memory panel). It updates in real time whenever you confirm or unlink a pair—including multi-source-word links (indexing each content Source word without polluting articles like ὁ/τήν)—so Auto Select Prediction and Scan learn immediately.',
      'Select (the default): while Link is on, the top matching unlinked suggestion is auto-selected in the active Work Text for you (falling back to the next unlinked word if no suggestion matches). You can also tap any translation chip to mark its words in the Work Text, then tap Confirm to link them.',
      'Replace: highlight the Work Text word or words first (or let the app use the words already linked to the Source word), then tap a translation: those words are replaced by it and linked to the Source word. Other links stay on their words.',
      'A green "+N linked" count comes from linked projects (next topic).',
      'Tap the "Translation memory" heading (▾) to fold the panel away and tap it again to open it. The phone remembers it.',
    ], show: { sel: '#detailsCard', text: 'Translation memory is under Word details.' } },
    { id: 'exportproj', title: 'Export, close and recent projects', body: [
      'Menu → Export (USFM / theWord): choose the format, then the whole project or only the books you tick. USFM is a zip with one file per book; theWord is a module file (.ont, .ot or .nt) in which the books you did not tick stay empty. Both are built the same way as Publish to GitHub, then the phone offers to save the file. At the bottom of the Export screen you can also export a theWord Greek–AWT Analytical Dictionary (.dct.twm) directly from your Translation Memory (with Greek words as topics), and toggle whether Work Text 1 and/or Work Text 2 are included.',
      'Menu → Recent projects lists the projects kept on this phone, newest first; tap one to open it. The start screen shows the same list.',
      'Menu → Close project puts the last changes on GitHub if they are waiting, then takes you back to the start screen.',
    ], show: { sel: '#btnMenu', text: 'Export, Recent projects and Close project are in the Menu.' } },
    { id: 'copyword', title: 'Copy a word', body: [
      'Touch and hold a word for half a second to copy it: Source words, Work Text words (with Link off; with Link on, holding a Work Text word still links it), the third panel, the Chapter tab and the Dig tab, including the dictionary entry.',
    ], show: { sel: '#btnMenu', text: 'Hold any word to copy it.' } },
    { id: 'diffview', title: 'See what will change before a Replace', body: [
      'Menu → Texts & books: when you tap Apply for Replace the whole text, Replace books or Add books, the phone first shows "Changes to be made": how many verses would change, the count per book, and each changed verse as the change log shows it, with the words that go in red and the new words in green.',
      'Nothing is saved by this view. Tap Apply these changes to go on, or Back to change your choice.',
      'Only the first 2000 changed verses can be looked through; all of them are applied.',
    ], show: { sel: '#btnMenu', text: 'The Changes view appears when you tap Apply in Texts.' } },
    { id: 'alignment', title: 'Do the verses line up?', body: [
      'Before a text is loaded (Menu → Texts & books: Replace the whole text, Replace books or Add Bible books, and New project), the app checks the file\'s verses against the verse layout of the project: KJV, Brenton, Rahlfs, Swete, Orthodox or Douay, the Deuterocanon books included.',
      'When every verse has its place, a green notice says "Perfectly aligned" with the number of verses.',
      'When they do not line up, an amber warning gives the numbers (verses filled, project verses the file leaves empty, verses of the file with no place), the books concerned, and the list of verses to fix, such as "Genesis 31:51: the project has this verse, the file has no text for it". Copy the list or Save the list (a .txt file) to send it to whoever fixes the file. Tick "I understand…" to load it anyway.',
      'A theWord module (.ot, .ont) is in KJV verse lines, so in an LXX project the verses the KJV numbers differently are listed, and the Deuterocanon books (not in a theWord module) are left as they are.',
    ] },
    { id: 'backup', title: 'Backup and restore', body: [
      'Menu → Backup and restore: type a note if you like and tap Back up now. The phone makes a zip like the PC\'s (the project file and a backup.ini) named like "Project_backup_2026-12-10_1742.tbm.zip" in the app, and offers to save a copy to your phone. Times are UTC.',
      'Cloud backup: expand Cloud backup settings to choose GitHub Releases (reuses your saved GitHub token and project repository or a dedicated OWNER/REPO, storing backups under the tbm-backups release tag) or Google Drive (tap Copy Google Drive script, deploy it as a Web App at script.google.com, and paste the Web App URL). Set how many cloud backups to keep (default 5), optionally enable Auto-backup on project close or an automatic interval (30 min, 1 hr, 4 hr, or Daily), and tap Back up to Cloud anytime. Tap any listed cloud backup to download and restore it.',
      'Save/Cloud & Restore from File / Cloud: on Android, tap Save/Cloud beside any local backup to save it directly into Google Drive, OneDrive, Dropbox, or device storage using the system picker, or tap Restore from File / Cloud… to pick a backup zip from local storage or any mounted cloud drive.',
      'Menu → Project file location shows the open project\'s file name, size, full path and folder, with Copy path and Save a copy. When "All files access" is allowed on Android, projects picked from device storage open and save directly in place instead of copying to app storage. Whenever you save a copy, backup, export, patch or log on Android, you can choose Save as new… or Replace existing… (with confirmation before overwriting).',
      'The list shows the backups of this project, newest first, with the date, type (Manual, Automatic or Phone copy), note and how many verses are associated. Phone copies are the ones the phone keeps before it replaces text, applies a patch or restores.',
      'Tap a backup to restore it. The open project is replaced by the backup, after a "before-restore" copy of the project as it is now, so nothing is lost.',
    ], show: { sel: '#btnMenu', text: 'Backup and restore is in the Menu.' } },
    { id: 'maintenance', title: 'Maintenance', body: [
      'Menu → Compact project: closes the project, keeps a "before-compact" copy, packs the file with VACUUM to free unused space, and tells you the size before and after.',
      'Menu → Update Assoc./Translation Memory: refreshes the phone\'s translation memory (including both Work Text 1 and Work Text 2 when enabled) and marks the project so the PC updates its own suggestion tables the next time it opens it. This also runs automatically every time you load a project.',
    ], show: { sel: '#btnMenu', text: 'Both are in the Menu.' } },
    { id: 'newproject', title: 'New project', body: [
      'Menu → New project: choose the scenario (Translation association, where you link a source text and a translated text, or Translation, where the work text is written in the app), a name, the part of the Bible (Old Testament, New Testament or Whole Bible), the Old Testament layout and the tokenizer version.',
      'Picking a theWord module, USFM file or zip on the Open screen by mistake: the app says what it is and offers a new project with it as the Source text.',
      'Choose the texts as theWord modules or USFM (also zipped USFM: when a zip has the same books in several folders, for example English and Greek, the app asks which folder to use). The Source text is required, and the Work text too for an association project. Reference texts are optional, and all of them can be added later in Menu → Texts & books.',
      'The project is kept on this phone as "name.tbm" and opens when it is made. The Old Testament layout is KJV numbering, or one of the PC\'s: Brenton, Rahlfs, Swete, Orthodox or Douay. It sets the books, chapters and verse rows exactly as the PC does, and each row remembers the KJV verse it matches. The New Testament always follows the KJV. The dictionary pages of the PC wizard are not on the phone yet.',
    ], show: { sel: '#btnMenu', text: 'New project is in the Menu.' } },
    { id: 'patches', title: 'Patches', body: [
      'A patch is the desktop iBiblia\'s .ibpatch file: the Source, Work Text, links, comments and status of chosen verses. The phone makes and reads the same files.',
      'Menu → Create patch: tick the chapters (or a whole book) and tap Make patch; the phone offers to save the file.',
      'Menu → Apply patch: pick a patch file. The phone lists the chapters with how many verses differ from your project; tap a chapter name to pick single verses. Identical verses are left alone. Statuses are matched by name, and you can change the match before applying. The patch goes into the Work Text, and a backup of the project is kept first.',
      'Settings → GitHub: "Commit a chapter patch when a chapter is finished" saves one patch per chapter (named like "Genesis 1.ibpatch") in a folder of your repo, "patch" unless you choose another. A chapter is finished when every verse that has Source text has the last status. The button below it commits the current chapter\'s patch now.',
    ], show: { sel: '#btnMenu', text: 'Create patch and Apply patch are in the Menu.' } },
    { id: 'linkedmem', title: 'Linked association memory', body: [
      'Menu → Linked association memory attaches other .tbm or .bib projects on the phone (for example the AMB New Testament while you work on the Old Testament). Their links are added to the translation memory, shown in green.',
      'The files are only read, never changed, and they are read where they are, so links saved in them later show up by themselves. Each row says how many links it remembers; ▲ ▼ change the order, Remove takes it off.',
      'The list is kept in the project for this phone. The PC keeps its own list of files on the computer; the screen tells you which ones it has.',
      'Portable TM + ASP Engine (.tbmtm.json): in the same screen, tap Export TM + ASP… to save a single portable .tbmtm.json bundle containing this project\'s Translation Memory (optionally merged with linked projects) and all Auto Select Prediction (ASP) engine rules and data tables. Tap Import TM + ASP… to attach an imported bundle\'s Translation Memory as a live removable source (without modifying your .tbm/.bib files) and apply its ASP engine rules live on this device; tap Reset ASP defaults at any time to restore the built-in ASP rules. Use the Work Text 1 and Work Text 2 checkboxes to include or exclude either Work Text from Translation Memory chips, ASP predictions, TM exports, and Analytical Dictionary (.dct.twm) exports. Tap Export theWord Dictionary (.dct.twm)… to export your active project\'s Translation Memory (and optionally linked projects) as a theWord Greek–AWT Language Analytical Dictionary with Greek words as the topics, complete with Strong\'s/morphology links, ranked AWT translations, and clickable verse references.',
    ], show: { sel: '#btnMenu', text: 'Open the Menu, then Linked association memory.' } },
    { id: 'zoom', title: 'Pinch to zoom', body: [
      'Pinch two fingers on a verse panel to change the Bible text size.',
      'Pinch on Word details or an open dictionary entry to change the dictionary text size, morph codes included.',
      'Pinch on the Translation memory panel to change the suggestion text size.',
      'Each size is remembered on the phone.',
    ] },
    { id: 'edit', title: 'Editing the Work Text', body: [
      'Tap Edit on the Work Text panel, change the text, and tap Save. Tags such as <PF> or notes <RF>…<Rf> are kept as written. The bottom Link bar hides automatically while editing and reappears when you save or cancel.',
      'Links stay on their words when you edit.',
      'Undo and Redo sit beside Cancel while you edit (Ctrl+Z, Ctrl+Y or Ctrl+Shift+Z on a keyboard). The steps are unlimited and kept for each verse and text, even after Save, after you close the editor or move to another verse, until you open another project.',
    ], show: { sel: '#btnEditToggle', text: 'Edit the Work Text here.' } },
    { id: 'panels', title: 'Rearranging the Bible panels', body: [
      'Menu → Rearrange Bible panels puts a grip (≡) on every panel of the Link tab.',
      'Drag a grip onto another panel and the two swap places at once. Tap Done when the order suits you.',
      'The order is saved in the project (the same setting the PC uses), so it shows on the PC too.',
      'Word details has a grip too: drag it under any panel, above the first panel (the top), or low on the screen to put it in the bottom bar. Its place is saved in the project.',
    ], show: { sel: '#btnRearrange', text: 'Start rearranging here.' } },
    { id: 'dig', title: 'Dig: dictionary and reference Bibles', body: [
      'Select a Source word on the Link tab, then open Dig. The upper part shows its dictionary entry (the one Menu → Dictionaries uses). With several Strong\'s numbers on the word, tap the number you want.',
      'Pinch on the entry to change its text size. Verse references in the entry are live: tap one and the Bible below shows that chapter with the verse marked, in the middle of the panel.',
      'The reference Bibles are in three tabs; each tab has Select Bible. Pick a text of the project (Source, Work Text, Reference 1 or 2) or a Bible file from the phone: theWord (.ont .ot .nt), e-Sword (.bblx .bbli .bbl), USFM or USFX (including the deuterocanon books), also zipped or .gz. The files are only read, nothing is imported into the project, and each tab remembers its choice.',
      'The reference Bibles draw theWord text formatting: headings (<TS>), words of Jesus in red (<FR>), added words in italics (<FI>), Old Testament quotations (<FO>), underline (<FU>) and bold, italic, underline, strike-through, superscript and subscript, besides the paragraphs and indents. Notes are left out.',
      'Tap the title of the dictionary entry (▾) to fold it away and give the Bibles and commentaries more room; tap it again to open it. The phone remembers it.',
      'Commentaries: under the Bibles, "+ Add" chooses a theWord commentary (.cmt.twm, also zipped or .gz). Up to seven are kept, each in its own tab; Remove takes the open one off. A commentary shows its notes on the verse you tapped in Dig, else on the verse open on the Link tab: verse notes first, then notes on a passage, then on the chapter. Verse references in a note are live too. Pinch on a commentary to change its text size (the phone remembers it).',
      'Drag the bar under a commentary up or down to resize the panel (double-tap the bar to go back to the standard height). The phone remembers the height.',
      'Paragraphs and indents of the chosen Bible (new paragraphs, poetry lines, indented lines) are shown as in the original; a Bible without such marks stays one flowing paragraph.',
    ], show: { sel: '.tab[data-tab=dig]', text: 'Dig is here.' } },
    { id: 'find', title: 'Find & Replace, Go to verse', body: [
      'Menu → Find & Replace (or Ctrl+F; Ctrl+H opens the Replace tab). Look in the Work Text, Source, the references, Comments, all texts, or only the unassociated words. Choose Normal, Extended (\\n \\t \\xHH) or Regular expression mode, Match case, Whole words and Wrap around.',
      'Find next and Find prev jump to the verse; a small bar at the bottom steps through the results. Find all lists every verse.',
      'Replace changes one verse, Replace all changes every match (a copy of the project is saved first). Keep word links keeps the links on words that stay. Undo and Redo bring the old texts back.',
      'Menu → Go to verse (or Ctrl+G, or Type a reference inside the verse picker): type jn 3 16, 1co 13:4, ps 23, 3 16 (this book) or :16 (this chapter). English, Tagalog and the project\'s own book names work.',
    ], show: { sel: '#btnFind', text: 'Find & Replace is here.' } },
    { id: 'changelog', title: 'Project change log', body: [
      'Menu → Project change log shows what was changed in the project: texts edited, replaced, imported, links and status. Search it, filter by category, tap an entry to see the lines that changed. For a text edit, the old (-) and new (+) lines are shown with the changed words highlighted, red for removed and green for added, as on the PC. Long lists show the first 100 changes; Show more adds 200, Show all adds the rest.',
      'Add note writes your own line into the log. Copy puts the entry (or the filtered list) on the clipboard. Export saves a text report or a CSV file.',
    ], show: { sel: '#btnChangeLog', text: 'The change log is here.' } },
    { id: 'tabs', title: 'Link, Chapter and Notes', body: [
      'Link: the working screen (Source, Work Text, Word details and the third panel; the third panel dropdown shows Reference 1, Reference 2, and up to 2 extra external reference Bibles added via + Bibles for 4 in total).',
      'Chapter: the whole chapter in the panel you choose, with the current verse marked. Tap a verse to go there.',
      'Interlinear (Chapter tab → Interlinear): each Source word with the Work Text words you linked to it. Choose the layout beside it, as on the PC: "Interlinear" puts the Work Text words in blue under the Source word, "Intralinear" puts them after it as small red text. Source words that follow each other in one link share a block; a word with no link shows nothing under it, so the view also shows what is still to link. Added words (in italic) stay italic. Tap a verse to go there.',
      'Notes: your editorial comments for the verse.',
    ], show: { sel: '.tabs', text: 'Switch screens here.' } },
    { id: 'themes', title: 'Themes', body: [
      'Menu → Theme… offers seven themes: Night, Sepia, Midnight Black, Forest, Dusk, Paper and Sky.',
      'Dictionary colours are lightened automatically on the dark themes.',
    ] },
    { id: 'save', title: 'Saving, exporting and GitHub', body: [
      'Your work is saved in the project file as you go, and the app keeps a backup when it opens a project.',
      'Menu → Save .tbm / .bib Copy puts a copy where you choose. Export Current Book (.usfm) saves the book as USFM.',
      'GitHub Book Code Commit sends the current book to the repository you set up there, in the same format as the desktop app.',
    ] },
    { id: 'work2', title: 'Work Text 1 and 2: one or both on screen', body: [
      'A project with Work Text 2 turned on (on the PC) has two Work Texts, each with its own word links, status and settings.',
      'Menu → Work Texts shown: 1 shows one Work Text, as before. Menu → Switch to Work Text 2 (or 1) chooses which one, exactly as the PC\'s menu item does; the other one moves to the third panel.',
      'Menu → Work Texts shown: 2 puts both on screen: Source, then Work Text 1, then Work Text 2, with the word details in a bar at the bottom of the screen. Your choice is kept on this phone.',
      'With both on screen, choose a Source word, then tap words in either Work Text (or in both) and tap Confirm: each link is saved to the Work Text whose words you tapped. Unlink removes the Source word\'s links in both.',
      'Each Work Text has its own status circles and its own Edit button.',
      'The GitHub settings, Commit Current Book and Publish belong to each Work Text, as on the PC: in Menu → GitHub settings, choose "Settings of Work Text 1" or "Work Text 2" first.',
    ], show: { sel: '#btnMenu', text: 'Open the Menu: Work Texts and Switch to Work Text are under View.' } },
    { id: 'autocommit', title: 'Auto-commit a verse to GitHub', body: [
      'Menu → GitHub settings → "Auto-commit the edited verse when I move to another verse" (same option as the PC, saved in the project for that Work Text). It needs the repository to be saved first.',
      'After you save an edit of the Work Text, the moment you go to another verse that verse alone is sent to GitHub: only its line in the book file changes, with the message "Update Genesis 1:2".',
      'If the phone is offline or GitHub refuses, a short message says it was skipped. Nothing is lost: the verse goes with your next Commit Current Book.',
      'Only edits of the Work Text count; changing word links does not send anything.',
    ], show: { sel: '#btnMenu', text: 'Open the Menu, then GitHub settings.' } },
    { id: 'ghstatus', title: 'Is my GitHub up to date?', body: [
      'Menu → GitHub settings → Check GitHub status compares the book you are in with its file on GitHub. It never changes anything.',
      'It answers "Book matches the repo", "N verses differ from the repo; commit needed", "Not on GitHub yet", or "Can\'t reach GitHub" when you are offline.',
      'If it says commit needed, tap Commit Current Book.',
    ], show: { sel: '#btnMenu', text: 'Open the Menu, then GitHub settings.' } },
    { id: 'texts', title: 'Texts & books (replace text, add Bible books)', body: [
      'Menu → Texts & books is the PC\'s Texts tab. Choose a text at the top: Source, Work Text (1 / 2), Reference 1 or Reference 2.',
      'Short title: the name shown beside the panel name (for example "Work Text - AMB"). Type it and tap Apply.',
      'Edit properties… (also the Props button on Source and Work Text cards): view and edit module metadata (short.title, title, description, source, author, publisher, about) in Fields view or full key=value Raw view, synced with the project.',
      'Replace text…: the whole text, or chosen books, chapters or verses. For the whole text, if the text has word links you are asked whether to keep the links of the words that stay the same.',
      'Add Bible books…: adds books the text does not have yet. Books it already has are greyed out. Adding New Testament books to an Old Testament project (or the other way round) makes it a whole-Bible project, after you agree.',
      'Choose the file: a theWord module (.ont, .ot, .nt), USFM files (.usfm, .sfm: pick several at once, one per book) or a .zip of them. In an LXX (Brenton) project, \\v 35a in USFM is Brenton\'s verse 35a.',
      'A list of books opens: tap ▸ to open a book or chapter, tick what to add or replace, and the word-level red/green diff preview updates right away (like the PC) — tap any book, chapter, verse number, or ‹ / › to inspect other verses.',
      'Clear text empties the whole text (and its word links).',
      'Before every change here, a copy of the project is kept on the phone (the three newest copies).',
      'Word documents, MySword, USFX and SWORD files are not read on the phone yet: use the PC for those.',
    ], show: { sel: '#btnMenu', text: 'Open the Menu: Texts & books is under Project.' } },
    { id: 'publish', title: 'Publish to GitHub (theWord, USFM, MySword, e-Sword)', body: [
      'Menu → Publish to GitHub… does what Project → Publish to GitHub does on the PC: it builds the whole project as tagged text in KJV verse order and puts the files on a GitHub release.',
      'It uses the repository and token you saved under Menu → GitHub settings.',
      'Tick the files you want: the theWord module (.ot / .nt / .ont), USFM zip (.usfm.zip), MySword module (.bbl.mybible) and e-Sword 11+ module (.bbli). With Sync About page ticked, your GitHub README.md is copied into each module\'s About page first (theWord gets RTF, e-Sword/MySword/USFM get UTF-8 HTML). The names follow the "File name" box, as on the PC.',
      'Release tag: leave it empty to use the latest release, or type a tag. With Update release on, files of the same name on the release are replaced, so the PC and the phone fill the same release.',
      'Publishing builds about 30,000 verses and uploads the files, so give it a minute and keep the app open. The log under the button shows each step.',
    ], show: { sel: '#btnMenu', text: 'Open the Menu, then tap Publish to GitHub (under Project). The repository is set in GitHub settings.' } },
    { id: 'about', title: 'About The Bible Maker', body: [
      'Menu → About shows the version, the author, the credits, the licence (AGPL-3.0-or-later) and where the source code lives.',
    ], show: { sel: '#btnMenu', text: 'Open the Menu, then tap About (bottom left).' } },
    { id: 'update', title: 'Updating the app', body: [
      'At every start the app checks for a newer version. If there is one it shows what\'s new and asks first.',
      'Tap Download and install, then confirm in Android\'s installer. The first time, Android asks you to allow installs from TBM.',
      'You can also check at any time in Menu → App updates → Check for updates.',
    ] },
    { id: 'tips', title: 'Tips', body: [
      'The ⋯ Menu works without a project, so you can pick a theme or a dictionary before opening one.',
      'If a verse looks wrong after linking on an older version (0.1.6), check it on the desktop app.',
    ] },
  ];

  const TOUR = [
    { sel: '#btnNav', text: 'This is the verse you are on. Tap it to go to another book, chapter or verse.' },
    { sel: '#statusDots', text: 'The verse status. Tap a dot to change it.' },
    { sel: '#btnMenu', text: 'Menu: open a project, change the theme, dictionaries, export, GitHub, updates and this guide.' },
    { sel: '.tabs', text: 'Link is the working screen. Chapter and Notes are one tap away.' },
    { sel: '#sourceWords', text: 'The Source text. Dim words are not linked yet; stronger words are linked.' },
    { sel: '#workWords', text: 'Your Work Text. Words you tap here are matched with the selected Source word.' },
    { sel: '#detailsBody', text: 'Word details: Strong\'s number, meaning and morph code for the word you tapped.' },
    { sel: '#dock .switch', text: 'Link: turn it on to link words.' },
    { sel: '#btnConfirm', text: 'Confirm links the selected words. It appears when Link is on.', force: true },
  ];

  let ring = null, tip = null;
  function clearRing() {
    if (ring) { ring.remove(); ring = null; }
    if (tip) { tip.remove(); tip = null; }
  }
  function visible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && !el.closest('.hidden');
  }
  // Draws a ring around the element and a note card; returns false if the element isn't on screen.
  function spotlight(step, buttons) {
    clearRing();
    const el = document.querySelector(step.sel);
    if (!el) return false;
    const wasInvisible = el.classList.contains('invisible');
    if (step.force && wasInvisible) el.classList.remove('invisible');
    if (!visible(el)) { if (step.force && wasInvisible) el.classList.add('invisible'); return false; }
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    ring = document.createElement('div');
    ring.className = 'guide-ring';
    ring.style.left = (r.left - 5) + 'px';
    ring.style.top = (r.top - 5) + 'px';
    ring.style.width = (r.width + 10) + 'px';
    ring.style.height = (r.height + 10) + 'px';
    document.body.appendChild(ring);
    tip = document.createElement('div');
    tip.className = 'guide-tip';
    const txt = document.createElement('div');
    txt.textContent = step.text;
    tip.appendChild(txt);
    const row = document.createElement('div');
    row.className = 'guide-tip-actions';
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.className = b.primary ? 'primary-btn small' : 'small-btn';
      btn.textContent = b.label;
      btn.onclick = () => {
        if (step.force && wasInvisible) el.classList.add('invisible');
        b.onclick();
      };
      row.appendChild(btn);
    }
    tip.appendChild(row);
    // note card goes on the side of the screen away from the highlighted item
    tip.style[r.top > window.innerHeight / 2 ? 'top' : 'bottom'] = '84px';
    document.body.appendChild(tip);
    return true;
  }

  function showMe(t) {
    $g('guideModal').classList.add('hidden');
    $g('moreModal').classList.add('hidden');
    const project = document.getElementById('dock') && !document.getElementById('dock').classList.contains('hidden');
    if (!t.show || !spotlight(t.show, [{ label: 'Back to guide', onclick: () => { clearRing(); $g('guideModal').classList.remove('hidden'); } }, { label: 'Done', primary: true, onclick: clearRing }])) {
      clearRing();
      $g('guideModal').classList.remove('hidden');
      window.toast && window.toast(project ? 'That item is not on this screen. Open the Link tab first.' : 'Open a project first, then tap Show me.', 3500);
    }
  }

  function startTour() {
    $g('guideModal').classList.add('hidden');
    $g('moreModal').classList.add('hidden');
    if (!document.querySelector('#dock:not(.hidden)')) {
      $g('guideModal').classList.remove('hidden');
      window.toast && window.toast('Open a project first. The tour points at the real screen.', 3500);
      return;
    }
    let i = 0;
    const go = dir => {
      i += dir;
      while (i >= 0 && i < TOUR.length) {
        const buttons = [];
        if (i > 0) buttons.push({ label: 'Back', onclick: () => go(-1) });
        buttons.push(i < TOUR.length - 1 ? { label: 'Next (' + (i + 1) + '/' + TOUR.length + ')', primary: true, onclick: () => go(1) } : { label: 'Done', primary: true, onclick: clearRing });
        buttons.push({ label: 'Stop', onclick: clearRing });
        if (spotlight(TOUR[i], buttons)) return;
        i += dir || 1;
      }
      clearRing();
    };
    window.scrollTo(0, 0);
    go(0);
  }

  function render(filter) {
    const list = $g('guideList');
    list.innerHTML = '';
    const q = (filter || '').trim().toLowerCase();
    let n = 0;
    for (const t of TOPICS) {
      const hay = (t.title + ' ' + t.body.join(' ')).toLowerCase();
      if (q && !hay.includes(q)) continue;
      n++;
      const det = document.createElement('details');
      det.className = 'guide-topic';
      if (q) det.open = true;
      const sum = document.createElement('summary');
      sum.textContent = t.title;
      det.appendChild(sum);
      for (const line of t.body) {
        const p = document.createElement('p');
        p.textContent = line;
        det.appendChild(p);
      }
      if (t.show) {
        const b = document.createElement('button');
        b.className = 'small-btn';
        b.textContent = 'Show me';
        b.onclick = () => showMe(t);
        det.appendChild(b);
      }
      list.appendChild(det);
    }
    if (!n) list.innerHTML = '<p class="muted">Nothing found. Try another word.</p>';
  }

  $g('btnGuide').onclick = () => {
    $g('moreModal').classList.add('hidden');
    $g('guideSearch').value = '';
    render('');
    $g('guideModal').classList.remove('hidden');
  };
  $g('btnCloseGuide').onclick = () => { clearRing(); $g('guideModal').classList.add('hidden'); };
  $g('guideSearch').oninput = e => render(e.target.value);
  $g('btnTour').onclick = startTour;
})();
