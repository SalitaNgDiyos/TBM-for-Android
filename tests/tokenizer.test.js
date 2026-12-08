// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
// Run: node tests/tokenizer.test.js
const assert = require('assert');
const path = require('path');
const T = require(path.join(__dirname, '..', 'src', 'tokenizer.js'));
const fixture = require('./fixtures/desktop-parser.json');

// 1. Cuts verses exactly like the desktop parser (expected output produced by
//    The Bible Maker's own ONTParser on real verses and edge cases).
let n = 0;
for (const c of fixture.cases) {
  const got = T.parseVerse(c.text, c.v).map(s => [s.kind, s.text, s.raw]);
  const norm = k => (k === 'tag' || k === 'meta' ? 'tag/meta' : k);
  assert.strictEqual(got.length, c.expect.length, `piece count, v${c.v}: ${c.text.slice(0, 80)}`);
  got.forEach((g, i) => {
    const e = c.expect[i];
    assert.deepStrictEqual([norm(g[0]), g[1], g[2]], [norm(e[0]), e[1], e[2]], `piece ${i}, v${c.v}: ${c.text.slice(0, 80)}`);
  });
  n++;
}

// 2. Links count every piece: in "<PF>Noong simula, ginawa" the word "Noong" is piece 1.
const dst = T.parseVerse('<PF>Noong simula, ginawa ng Diyos', 1);
assert.strictEqual(dst[1].text, 'Noong');
assert.strictEqual(dst[3].text, 'simula');
assert.strictEqual(dst[4].kind, 'punct');

// 3. Pairs read and written in the desktop format.
const pairs = T.parsePairs('<par a="1" b="1"><par a="3,5" b="6,8">');
assert.deepStrictEqual(pairs, [{ a: [1], b: [1] }, { a: [3, 5], b: [6, 8] }]);
assert.strictEqual(T.serializePairs(pairs), '<par a="1" b="1"><par a="3,5" b="6,8">');

// 4. Editing the Work Text keeps links on the same words.
const before = T.parseVerse('Noong simula, ginawa ng Diyos ang langit.', 1);
const after = T.parseVerse('<PF>Sa simula, nilikha ng Diyos ang langit.', 1);
const idx = (syn, w) => syn.findIndex(s => s.text === w);
const remapped = T.remapAfterEdit(before, after, [
  { a: [1], b: [idx(before, 'Noong')] },   // word deleted: link dropped
  { a: [3], b: [idx(before, 'simula')] },
  { a: [9], b: [idx(before, 'Diyos'), idx(before, 'langit')] },
]);
assert.deepStrictEqual(remapped, [
  { a: [3], b: [idx(after, 'simula')] },
  { a: [9], b: [idx(after, 'Diyos'), idx(after, 'langit')] },
]);

console.log(`tokenizer tests passed (${n} desktop-parser cases)`);
