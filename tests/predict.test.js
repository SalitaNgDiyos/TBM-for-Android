// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
// Run: node tests/predict.test.js
const assert = require('assert');
const path = require('path');
const T = require(path.join(__dirname, '..', 'src', 'tokenizer.js'));
const P = require(path.join(__dirname, '..', 'src', 'predict.js'));

const idx = (syn, w, occurrence = 0) => {
  let seen = 0;
  for (let i = 0; i < syn.length; i++) {
    if (syn[i].kind === 'word' && !syn[i].italic && syn[i].text.toLowerCase() === w.toLowerCase()) {
      if (seen === occurrence) return i;
      seen++;
    }
  }
  throw new Error(`Word not found: ${w} (#${occurrence})`);
};

// 1. Translation memory single-word match
{
  const dst = T.parseVerse('<PF>Noong simula, ginawa ng Diyos ang langit at ang lupa.', 1);
  const alts = [
    { translation: 'Diyos', words: ['diyos'], occurrences: 50, linked: 0 },
  ];
  const res = P.predictWorkLink(alts, dst, [], -1);
  assert.strictEqual(res.source, 'memory');
  assert.deepStrictEqual(res.idxs, [idx(dst, 'Diyos')]);
}

// 2. Translation memory contiguous multi-word match
{
  const dst = T.parseVerse('Noong simula, ginawa ng Diyos ang langit.', 1);
  const alts = [
    { translation: 'ng Diyos', words: ['ng', 'diyos'], occurrences: 20, linked: 0 },
  ];
  const res = P.predictWorkLink(alts, dst, [], -1);
  assert.strictEqual(res.source, 'memory');
  assert.deepStrictEqual(res.idxs, [idx(dst, 'ng'), idx(dst, 'Diyos')]);
}

// 3. Repeated word in verse: prefers unlinked occurrence AFTER lastDstIdx, wraps around otherwise
{
  const dst = T.parseVerse('ang langit at ang lupa', 1);
  const ang1 = idx(dst, 'ang', 0);
  const langit = idx(dst, 'langit');
  const ang2 = idx(dst, 'ang', 1);
  const alts = [{ translation: 'ang', words: ['ang'], occurrences: 100, linked: 0 }];

  const afterLangit = P.predictWorkLink(alts, dst, [], langit);
  assert.strictEqual(afterLangit.source, 'memory');
  assert.deepStrictEqual(afterLangit.idxs, [ang2]);

  // Wrap around when lastDstIdx is already at or past ang2
  const wrapped = P.predictWorkLink(alts, dst, [], ang2);
  assert.strictEqual(wrapped.source, 'memory');
  assert.deepStrictEqual(wrapped.idxs, [ang1]);
}

// 4. Never steals already-linked words; tries next TM suggestion, else falls back
{
  const dst = T.parseVerse('Sinabi ng Panginoon sa kanya.', 1);
  const panginoon = idx(dst, 'Panginoon');
  const pairs = [{ a: [0], b: [panginoon] }];
  const alts = [
    { translation: 'Panginoon', words: ['panginoon'], occurrences: 80, linked: 0 },
    { translation: 'sinabi', words: ['sinabi'], occurrences: 10, linked: 0 },
  ];
  const res = P.predictWorkLink(alts, dst, pairs, -1);
  assert.strictEqual(res.source, 'memory');
  assert.deepStrictEqual(res.idxs, [idx(dst, 'Sinabi')]);

  // When all TM suggestions are already linked, fall back to next unlinked word
  const pairs2 = [{ a: [0], b: [panginoon] }, { a: [1], b: [idx(dst, 'Sinabi')] }];
  const res2 = P.predictWorkLink(alts, dst, pairs2, idx(dst, 'Sinabi'));
  assert.strictEqual(res2.source, 'next');
  assert.deepStrictEqual(res2.idxs, [idx(dst, 'ng')]);
}

// 5. Fallback when TM is empty or has no match in verse: selects next unlinked word after lastDstIdx
{
  const dst = T.parseVerse('At sinabi <FI>po<Fi> niya sa kanila.', 1);
  const at = idx(dst, 'At');
  const sinabi = idx(dst, 'sinabi');
  const niya = idx(dst, 'niya');
  const pairs = [{ a: [0], b: [at] }, { a: [1], b: [sinabi] }];

  // Skips italic "po" and selects "niya"
  const res = P.predictWorkLink([], dst, pairs, sinabi);
  assert.strictEqual(res.source, 'next');
  assert.deepStrictEqual(res.idxs, [niya]);

  // Also works when TM has non-matching alternatives
  const resMiss = P.predictWorkLink(
    [{ translation: 'hindi-dito', words: ['hindi-dito'], occurrences: 5, linked: 0 }],
    dst,
    pairs,
    sinabi
  );
  assert.strictEqual(resMiss.source, 'next');
  assert.deepStrictEqual(resMiss.idxs, [niya]);
}

// 6. Fallback wrap-around to start of verse when nothing unlinked remains after lastDstIdx
{
  const dst = T.parseVerse('unang ikalawa ikatlo', 1);
  const unang = idx(dst, 'unang');
  const ikatlo = idx(dst, 'ikatlo');
  const pairs = [{ a: [2], b: [ikatlo] }];
  const res = P.predictWorkLink([], dst, pairs, ikatlo);
  assert.strictEqual(res.source, 'next');
  assert.deepStrictEqual(res.idxs, [unang]);
}

// 7. All non-italic Work Text words linked -> none
{
  const dst = T.parseVerse('Diyos <FI>po<Fi>', 1);
  const pairs = [{ a: [0], b: [idx(dst, 'Diyos')] }];
  const res = P.predictWorkLink([], dst, pairs, -1);
  assert.strictEqual(res.source, 'none');
  assert.deepStrictEqual(res.idxs, []);
}

console.log('predict tests passed (7 cases)');
