# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright (C) 2026 Edmund P. Valdez
"""Generate src-tauri/src/profiles.json from The Bible Maker desktop app.

The desktop app keeps its LXX verse layouts (Rahlfs, Swete, Brenton, Douay,
Orthodox) in include/lxx_*_defs.inc. A project row is "book,chapter,row";
the printed verse number of a row can differ from the row (Brenton Gen 31
row 51 is printed "50a"). This script copies, for every layout, the book
order and the printed labels that differ from the row number, so the Android
app shows and exports the same numbers as the desktop.

Usage: python3 scripts/gen-profiles.py PATH/TO/The-Bible-Maker/include
"""
import json
import re
import sys
from pathlib import Path

LAYOUTS = {
    'lxx_rahlfs': ('lxx_rahlfs_defs.inc', 'Rahlfs'),
    'lxx_swete': ('lxx_swete_defs.inc', 'Swete'),
    'lxx_brenton': ('lxx_brenton_defs.inc', 'Brenton'),
    'catholic_douay': ('lxx_catholic_defs.inc', 'Catholic'),
    'orthodox': ('lxx_orthodox_defs.inc', 'Orthodox'),
}


def parse(path: Path, prefix: str) -> dict:
    text = path.read_text(encoding='utf-8')
    m = re.search(prefix + r'OTBookOrder\s*:\s*array\[[^\]]*\]\s*of\s*SmallInt\s*=\s*\((.*?)\);', text, re.S)
    if not m:
        raise SystemExit(f'{path.name}: book order not found')
    order = [int(x) for x in re.findall(r'-?\d+', m.group(1))]
    labels = {}
    m = re.search(prefix + r'SpecialLabels\s*:\s*array\[[^\]]*\]\s*of\s*TRahlfsVerseLabelDef\s*=\s*\((.*?)\n  \);', text, re.S)
    if m:
        for b, c, i, lbl in re.findall(
                r"BookID:\s*(\d+);\s*Chapter:\s*(\d+);\s*VerseIndex:\s*(\d+);\s*LabelText:\s*'((?:[^']|'')*)'",
                m.group(1)):
            labels[f'{b},{c},{i}'] = lbl.replace("''", "'")
    # rows that are only part of a KJV verse (a title, a lettered or repeated
    # text): a KJV-ordered Bible places no text of its own there
    parts = []
    m = re.search(prefix + r'KjvOverrides\s*:\s*array\[[^\]]*\]\s*of\s*TRahlfsKjvOverrideDef\s*=\s*\((.*?)\n  \);', text, re.S)
    if m:
        for b, c, i, part in re.findall(
                r'BookID:\s*(\d+);\s*Chapter:\s*(\d+);\s*VerseIndex:\s*(\d+);[^)]*?KjvPart:\s*(\d+)',
                m.group(1)):
            if int(part):
                parts.append(f'{b},{c},{i}')
    # every chapter with its verse count (the rows of a new project), in file order
    chapters = []
    m = re.search(prefix + r'Chapters\s*:\s*array\[[^\]]*\]\s*of\s*TRahlfsChapterDef\s*=\s*\((.*?)\n  \);', text, re.S)
    if not m:
        raise SystemExit(f'{path.name}: chapters not found')
    for b, c, n in re.findall(r'BookID:\s*(\d+);\s*Chapter:\s*(\d+);\s*VerseCount:\s*(\d+)', m.group(1)):
        chapters.append([int(b), int(c), int(n)])
    # the KJV verse each row matches (book 0 = none)
    kjv = []
    m = re.search(prefix + r'KjvOverrides\s*:\s*array\[[^\]]*\]\s*of\s*TRahlfsKjvOverrideDef\s*=\s*\((.*?)\n  \);', text, re.S)
    if m:
        for g in re.findall(
                r'BookID:\s*(-?\d+);\s*Chapter:\s*(-?\d+);\s*VerseIndex:\s*(-?\d+);\s*KjvBook:\s*(-?\d+);\s*KjvChapter:\s*(-?\d+);\s*KjvVerse:\s*(-?\d+)',
                m.group(1)):
            kjv.append([int(x) for x in g])
    return {'order': order, 'labels': labels, 'parts': sorted(set(parts)), 'chapters': chapters, 'kjv': kjv}


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    inc = Path(sys.argv[1])
    out = {key: parse(inc / fname, prefix) for key, (fname, prefix) in LAYOUTS.items()}
    dest = Path(__file__).resolve().parent.parent / 'src-tauri' / 'src' / 'profiles.json'
    dest.write_text(json.dumps(out, ensure_ascii=False, separators=(',', ':'), sort_keys=True) + '\n',
                    encoding='utf-8')
    for key, val in out.items():
        print(f'{key}: {len(val["order"])} books, {len(val["labels"])} labels, {len(val["parts"])} parts, {len(val["chapters"])} chapters, {sum(c[2] for c in val["chapters"])} verses, {len(val["kjv"])} kjv rows')


if __name__ == '__main__':
    main()
