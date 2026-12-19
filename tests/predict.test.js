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
  assert.strictEqual(res.partial, false);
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
  assert.strictEqual(res.partial, false);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'ng'), idx(dst, 'Diyos')]);
}

// 3. Repeated word in verse: prefers closest unlinked occurrence by word-slot proximity (forward on tie)
{
  const dst = T.parseVerse('ang langit at ang lupa', 1);
  const ang1 = idx(dst, 'ang', 0);
  const langit = idx(dst, 'langit');
  const at = idx(dst, 'at');
  const ang2 = idx(dst, 'ang', 1);
  const alts = [{ translation: 'ang', words: ['ang'], occurrences: 100, linked: 0 }];

  // Adjacent unlinked ang1 (dist 1 before langit) beats farther ang2 (dist 2 after langit)
  const nearLangit = P.predictWorkLink(alts, dst, [], langit);
  assert.strictEqual(nearLangit.source, 'memory');
  assert.deepStrictEqual(nearLangit.idxs, [ang1]);

  // From "at" (pos 2), ang2 (pos 3, dist 1) beats ang1 (pos 0, dist 2)
  const nearAt = P.predictWorkLink(alts, dst, [], at);
  assert.strictEqual(nearAt.source, 'memory');
  assert.deepStrictEqual(nearAt.idxs, [ang2]);

  // When ang2 is linked, falls back to unlinked ang1
  const onlyAng1 = P.predictWorkLink(alts, dst, [{ a: [0], b: [ang2] }], ang2);
  assert.strictEqual(onlyAng1.source, 'memory');
  assert.deepStrictEqual(onlyAng1.idxs, [ang1]);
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

  const res = P.predictWorkLink([], dst, pairs, sinabi);
  assert.strictEqual(res.source, 'next');
  assert.deepStrictEqual(res.idxs, [niya]);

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

// 8. Partial match from multi-word TM hit when one word is absent or already linked
{
  const dst = T.parseVerse('At sinabi ng Diyos sa kanya.', 1);
  const pairs = [{ a: [0], b: [idx(dst, 'At')] }];
  const alts = [
    { translation: 'sinabi niya', words: ['sinabi', 'niya'], occurrences: 45, linked: 0 },
  ];
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'At'));
  assert.strictEqual(res.source, 'memory');
  assert.strictEqual(res.partial, true);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'sinabi')]);
}

// 9. Multi-word TM hit prefers longest contiguous unlinked sub-run containing a content word
{
  const dst = T.parseVerse('Nakatayo sila sa harapan ng hari.', 1);
  const pairs = [{ a: [0], b: [idx(dst, 'sa')] }];
  const alts = [
    { translation: 'sa harapan ng Panginoon', words: ['sa', 'harapan', 'ng', 'panginoon'], occurrences: 15, linked: 0 },
  ];
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'sa'));
  assert.strictEqual(res.source, 'memory');
  assert.strictEqual(res.partial, true);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'harapan'), idx(dst, 'ng')]);
}

// 10. Multi-word root phrase ("sinabi ang" -> "Nagsabi ang") wins over 1-word exact ("nagsabi");
//     when no root phrase matches, full exact match beats partial match
{
  const dst = T.parseVerse('Nagsabi ang hari sa kanya.', 1);
  const altsRoot = [
    { translation: 'sinabi ang', words: ['sinabi', 'ang'], occurrences: 80, linked: 0 },
    { translation: 'nagsabi', words: ['nagsabi'], occurrences: 12, linked: 0 },
  ];
  const resRoot = P.predictWorkLink(altsRoot, dst, [], -1);
  assert.strictEqual(resRoot.source, 'memory');
  assert.strictEqual(resRoot.rootMatch, true);
  assert.deepStrictEqual(resRoot.idxs, [idx(dst, 'Nagsabi'), idx(dst, 'ang')]);

  const altsExact = [
    { translation: 'sumagot ang', words: ['sumagot', 'ang'], occurrences: 80, linked: 0 },
    { translation: 'nagsabi', words: ['nagsabi'], occurrences: 12, linked: 0 },
  ];
  const resExact = P.predictWorkLink(altsExact, dst, [], -1);
  assert.strictEqual(resExact.source, 'memory');
  assert.strictEqual(resExact.partial, false);
  assert.deepStrictEqual(resExact.idxs, [idx(dst, 'Nagsabi')]);
}

// 11. Distant split words do not merge falsely; partial match prefers longer content word over short particle
{
  const dst = T.parseVerse('ang langit at sa Panginoon', 1);
  const alts = [
    { translation: 'ang Panginoon', words: ['ang', 'panginoon'], occurrences: 60, linked: 0 },
  ];
  const res = P.predictWorkLink(alts, dst, [], -1);
  assert.strictEqual(res.source, 'memory');
  assert.strictEqual(res.partial, true);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'Panginoon')]);
}

// 12. Multi-word TM entries require exact contiguous word sequence (no non-contiguous or reversed multi-word matches)
{
  // Non-contiguous: "Sinabi na niya" does NOT match ["sinabi", "niya"] as a full 2-word sequence
  const dstSplit = T.parseVerse('Sinabi na niya sa kanila.', 1);
  const alts = [
    { translation: 'sinabi niya', words: ['sinabi', 'niya'], occurrences: 30, linked: 0 },
  ];
  assert.deepStrictEqual(P.findUnlinkedWords(['sinabi', 'niya'], dstSplit, new Set(), -1), []);
  const resSplit = P.predictWorkLink(alts, dstSplit, [], -1);
  assert.strictEqual(resSplit.source, 'memory');
  assert.strictEqual(resSplit.partial, true);
  assert.deepStrictEqual(resSplit.idxs, [idx(dstSplit, 'Sinabi')]);

  // Reversed order: "niya sinabi" does NOT match ["sinabi", "niya"] in strict findUnlinkedWords,
  // but left/right adjacent TM expansion absorbs adjacent "niya" on the left of "sinabi"
  const dstRev = T.parseVerse('Nang niya sinabi ito.', 1);
  assert.deepStrictEqual(P.findUnlinkedWords(['sinabi', 'niya'], dstRev, new Set(), -1), []);
  const resRev = P.predictWorkLink(alts, dstRev, [], -1);
  assert.strictEqual(resRev.source, 'memory');
  assert.deepStrictEqual(resRev.idxs, [idx(dstRev, 'niya'), idx(dstRev, 'sinabi')]);
}

// 13. Root-word match: Tagalog verb infixes, prefixes, suffixes & CV reduplication
{
  const dst = T.parseVerse('At nagsasabi siya sa mga tao.', 1);
  const alts = [
    { translation: 'sinabi', words: ['sinabi'], occurrences: 40, linked: 0 },
  ];
  const res = P.predictWorkLink(alts, dst, [], -1);
  assert.strictEqual(res.source, 'memory');
  assert.strictEqual(res.rootMatch, true);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'nagsasabi')]);
}

// 14. Root-word match: Tagalog noun linker / circumfix (hari <-> kaharian / haring, banal <-> kabanalan)
{
  const dst = T.parseVerse('Ang kanyang kaharian ay walang hanggan.', 1);
  const alts = [
    { translation: 'hari', words: ['hari'], occurrences: 35, linked: 0 },
  ];
  const res = P.predictWorkLink(alts, dst, [], -1);
  assert.strictEqual(res.source, 'memory');
  assert.strictEqual(res.rootMatch, true);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'kaharian')]);
}

// 15. Root-word match: Tagalog suffix o/u & d/r alternation (turo <-> turuan, luhod <-> luhuran) and hyphenated prefix (ibig <-> pag-ibig)
{
  const dst = T.parseVerse('Tinuruan niya sila nang may pag-ibig.', 1);
  const altsTuro = [{ translation: 'turo', words: ['turo'], occurrences: 12, linked: 0 }];
  const res1 = P.predictWorkLink(altsTuro, dst, [], -1);
  assert.strictEqual(res1.source, 'memory');
  assert.strictEqual(res1.rootMatch, true);
  assert.deepStrictEqual(res1.idxs, [idx(dst, 'Tinuruan')]);

  const altsIbig = [{ translation: 'umibig', words: ['umibig'], occurrences: 20, linked: 0 }];
  const res2 = P.predictWorkLink(altsIbig, dst, [], -1);
  assert.strictEqual(res2.source, 'memory');
  assert.strictEqual(res2.rootMatch, true);
  assert.deepStrictEqual(res2.idxs, [idx(dst, '-ibig')]);
}

// 16. Root-word match: Multi-word TM phrase where one word matches by root (ng haring -> ng hari)
{
  const dst = T.parseVerse('Mula sa anak ng haring David.', 1);
  const alts = [
    { translation: 'ng hari', words: ['ng', 'hari'], occurrences: 25, linked: 0 },
  ];
  const res = P.predictWorkLink(alts, dst, [], -1);
  assert.strictEqual(res.source, 'memory');
  assert.strictEqual(res.rootMatch, true);
  assert.strictEqual(res.partial, false);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'ng'), idx(dst, 'haring')]);
}

// 17. Root-word match: English inflections (walked <-> walking, cities <-> city, blessed <-> blessings)
{
  const dst = T.parseVerse('They were walking through the cities with blessings.', 1);
  const resWalk = P.predictWorkLink([{ translation: 'walked', words: ['walked'], occurrences: 18, linked: 0 }], dst, [], -1);
  assert.strictEqual(resWalk.source, 'memory');
  assert.strictEqual(resWalk.rootMatch, true);
  assert.deepStrictEqual(resWalk.idxs, [idx(dst, 'walking')]);

  const resCity = P.predictWorkLink([{ translation: 'city', words: ['city'], occurrences: 30, linked: 0 }], dst, [], -1);
  assert.strictEqual(resCity.source, 'memory');
  assert.strictEqual(resCity.rootMatch, true);
  assert.deepStrictEqual(resCity.idxs, [idx(dst, 'cities')]);
}

// 18. Exact match always takes priority over root match; already-linked root words are skipped
{
  const dst = T.parseVerse('Sinabi niya ang mga sasabihin niya.', 1);
  const pairs = [{ a: [0], b: [idx(dst, 'Sinabi')] }];
  const alts = [{ translation: 'sinabi', words: ['sinabi'], occurrences: 50, linked: 0 }];
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'Sinabi'));
  assert.strictEqual(res.source, 'memory');
  assert.strictEqual(res.rootMatch, true);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'sasabihin')]);
}

// 19. Genesis 17:14: standalone Tagalog particles (ang, sa, mga, ng, na, ay) never match alone;
//     matches content word via root word or 4+ sequential chars (tuli -> magpapatuli)
{
  const dst = T.parseVerse(
    'At ang lalakeng hindi tuli, na hindi magpapatuli sa laman ng balat ng noo ng kanyang ari sa ika-8 araw, ang kaluluwang iyon ay lubos na pupuksain.',
    1
  );
  const pairs = [
    { a: [0], b: [idx(dst, 'At')] },
    { a: [1], b: [idx(dst, 'ang', 0)] },
    { a: [2], b: [idx(dst, 'lalakeng')] },
    { a: [3], b: [idx(dst, 'hindi', 0)] },
    { a: [4], b: [idx(dst, 'tuli')] },
  ];
  const alts = [
    { translation: 'magpatuli', words: ['magpatuli'], occurrences: 2, linked: 2 },
    { translation: 'ang tutuliin', words: ['ang', 'tutuliin'], occurrences: 1, linked: 0 },
    { translation: 'ay tinuli na', words: ['ay', 'tinuli', 'na'], occurrences: 1, linked: 1 },
  ];
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'tuli'));
  assert.strictEqual(res.source, 'memory');
  assert.strictEqual(res.rootMatch, true);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'magpapatuli')]);

  // Also test "ang tutuliin" alone without "magpatuli" in TM
  const resOnly = P.predictWorkLink(
    [{ translation: 'ang tutuliin', words: ['ang', 'tutuliin'], occurrences: 1, linked: 0 }],
    dst,
    pairs,
    idx(dst, 'tuli')
  );
  assert.strictEqual(resOnly.source, 'memory');
  assert.strictEqual(resOnly.rootMatch, true);
  assert.deepStrictEqual(resOnly.idxs, [idx(dst, 'magpapatuli')]);
}

// 20. Standalone particles ("sa", "mga", "ng", "na") never match by themselves from a multi-word TM hit
{
  const dst = T.parseVerse('Naglakad siya sa mga daan ng na bundok.', 1);
  for (const [label, words] of [
    ['sa bundok', ['sa', 'xyzqwer']],
    ['mga tao', ['mga', 'xyzqwer']],
    ['ng hari', ['ng', 'xyzqwer']],
    ['na bato', ['na', 'xyzqwer']],
  ]) {
    const res = P.findPartialUnlinkedWords(words, dst, new Set(), -1);
    assert.deepStrictEqual(res, [], `${label} must not match standalone particle`);
  }
}

// 21. Genesis 17:14 full verse + "ay tinuli Niya" TM chip: must NOT pick standalone pronoun "niya",
//     must select "magpapatuli" via root word "tuli" from "magpatuli" / "ang tutuliin"
{
  const dst = T.parseVerse(
    'At ang lalakeng hindi tuli, na hindi magpapatuli sa laman ng balat ng noo ng kanyang ari sa ika-8 araw, ang kaluluwang iyon ay lubos na pupuksain mula sa henerasyong ito, dahil sinira niya ang aking tipan.',
    1
  );
  const pairs = [
    { a: [0], b: [idx(dst, 'At')] },
    { a: [1], b: [idx(dst, 'ang', 0)] },
    { a: [2], b: [idx(dst, 'lalakeng')] },
    { a: [3], b: [idx(dst, 'hindi', 0)] },
    { a: [4], b: [idx(dst, 'tuli')] },
  ];
  const alts = [
    { translation: 'magpatuli', words: ['magpatuli'], occurrences: 2, linked: 2 },
    { translation: 'thou shalt circumcise', words: ['thou', 'shalt', 'circumcise'], occurrences: 2, linked: 0 },
    { translation: 'was circumcised', words: ['was', 'circumcised'], occurrences: 2, linked: 0 },
    { translation: "'Magpatuli kayo", words: ["'magpatuli", 'kayo'], occurrences: 1, linked: 1 },
    { translation: 'ang tutuliin', words: ['ang', 'tutuliin'], occurrences: 1, linked: 0 },
    { translation: 'are circumcised', words: ['are', 'circumcised'], occurrences: 1, linked: 0 },
    { translation: 'ay tinuli na', words: ['ay', 'tinuli', 'na'], occurrences: 1, linked: 1 },
    { translation: 'ay tinuli Niya', words: ['ay', 'tinuli', 'niya'], occurrences: 1, linked: 1 },
  ];
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'tuli'));
  assert.strictEqual(res.source, 'memory');
  assert.strictEqual(res.rootMatch, true);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'magpapatuli')]);

  // Even when ONLY "ang tutuliin" and "ay tinuli Niya" are in TM (no "magpatuli")
  const res2 = P.predictWorkLink(
    [
      { translation: 'ay tinuli Niya', words: ['ay', 'tinuli', 'niya'], occurrences: 5, linked: 1 },
      { translation: 'ang tutuliin', words: ['ang', 'tutuliin'], occurrences: 1, linked: 0 },
    ],
    dst,
    pairs,
    idx(dst, 'tuli')
  );
  assert.strictEqual(res2.source, 'memory');
  assert.strictEqual(res2.rootMatch, true);
  assert.deepStrictEqual(res2.idxs, [idx(dst, 'magpapatuli')]);
}

// 22. Genesis 17:14 AWT-position-first matching: after linking "magpapatuli",
//     TM chips [ang, ng, sa, ...] must pick the next unlinked word "sa" rather than jumping to remote "ang"
{
  const dst = T.parseVerse(
    'At ang lalakeng hindi tuli, na hindi magpapatuli sa laman ng dulong balat ng kanyang ari sa ika-8 araw, ang kaluluwang iyon ay lubos na pupuksain mula sa henerasyong ito, dahil sinira niya ang aking tipan.',
    1
  );
  const pairs = [
    { a: [0], b: [idx(dst, 'At')] },
    { a: [1], b: [idx(dst, 'ang', 0)] },
    { a: [2], b: [idx(dst, 'lalakeng')] },
    { a: [3], b: [idx(dst, 'hindi', 0)] },
    { a: [4], b: [idx(dst, 'tuli')] },
    { a: [5], b: [idx(dst, 'magpapatuli')] },
  ];
  const alts = [
    { translation: 'ang', words: ['ang'], occurrences: 6270, linked: 5919 },
    { translation: 'ng', words: ['ng'], occurrences: 5806, linked: 5359 },
    { translation: 'sa', words: ['sa'], occurrences: 4039, linked: 3850 },
    { translation: 'the', words: ['the'], occurrences: 2695, linked: 0 },
    { translation: 'na', words: ['na'], occurrences: 1198, linked: 1125 },
  ];
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'magpapatuli'));
  assert.strictEqual(res.source, 'memory');
  assert.strictEqual(res.partial, false);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'sa', 0)]);
}

// 23. Genesis 17:14 end of verse ("sinira niya ang Testamento Ko"):
//     with the 14 visible TM chips for τήν (no "niya"), skips "sinira" & "niya" and selects "ang"
{
  const dst = T.parseVerse(
    'At ang lalakeng hindi tuli, na hindi magpapatuli sa laman ng dulong balat ng kanyang ari sa ika-8 araw, ang kaluluwang iyon ay lubos na pupuksain mula sa lahing ito, dahil sinira niya ang Testamento Ko."',
    1
  );
  const pairs = [
    { a: [0], b: [idx(dst, 'dahil')] },
  ];
  const visibleAlts = [
    { translation: 'ang', words: ['ang'], occurrences: 6271, linked: 5919 },
    { translation: 'ng', words: ['ng'], occurrences: 5807, linked: 5359 },
    { translation: 'sa', words: ['sa'], occurrences: 4042, linked: 3850 },
    { translation: 'the', words: ['the'], occurrences: 2695, linked: 0 },
    { translation: 'na', words: ['na'], occurrences: 1198, linked: 1125 },
    { translation: 'ni', words: ['ni'], occurrences: 844, linked: 831 },
    { translation: 'si', words: ['si'], occurrences: 472, linked: 409 },
    { translation: 'of', words: ['of'], occurrences: 417, linked: 0 },
    { translation: 'of the', words: ['of', 'the'], occurrences: 311, linked: 0 },
    { translation: 'to', words: ['to'], occurrences: 293, linked: 0 },
    { translation: 'kay', words: ['kay'], occurrences: 244, linked: 206 },
    { translation: 'that', words: ['that'], occurrences: 112, linked: 0 },
    { translation: 'God', words: ['god'], occurrences: 77, linked: 0 },
    { translation: 'nang', words: ['nang'], occurrences: 72, linked: 72 },
  ];
  const res = P.predictWorkLink(visibleAlts, dst, pairs, idx(dst, 'dahil'));
  assert.strictEqual(res.source, 'memory');
  assert.strictEqual(res.partial, false);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'ang', 2)]);
}

// 24. Genesis 17:16 bidirectional proximity: after linking "pagpapalain" (word 1),
//     Greek postpositive δέ picks immediately adjacent unlinked "At" (word 0, dist 1) over distant "at" (word 4, dist 3)
{
  const dst = T.parseVerse(
    'At pagpapalain Ko siya, at bibigyan kita ng isang anak mula sa kanya, at pagpapalain Ko ang batang iyon, at siya ay magiging mga bansa.',
    1
  );
  const pairs = [{ a: [0], b: [idx(dst, 'pagpapalain', 0)] }];
  const alts = [
    { translation: 'At', words: ['at'], occurrences: 500, linked: 400 },
    { translation: 'naman', words: ['naman'], occurrences: 63, linked: 62 },
    { translation: "Kaya't", words: ["kaya't"], occurrences: 43, linked: 41 },
  ];
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'pagpapalain', 0));
  assert.strictEqual(res.source, 'memory');
  assert.strictEqual(res.partial, false);
  assert.deepStrictEqual(res.idxs, [idx(dst, 'At', 0)]);
}

// 25. Manual Scan button: scans matching unlinked words from first word of the verse to last (wrapping around)
{
  const dst = T.parseVerse(
    'At pagpapalain Ko siya, at bibigyan kita ng isang anak mula sa kanya, at pagpapalain Ko ang batang iyon.',
    1
  );
  const pairs = [{ a: [0], b: [idx(dst, 'pagpapalain', 0)] }];
  const alts = [{ translation: 'At', words: ['at'], occurrences: 500, linked: 400 }];

  const s1 = P.scanNextWorkMatch(alts, dst, pairs, []);
  assert.deepStrictEqual(s1.idxs, [idx(dst, 'At', 0)]);

  const s2 = P.scanNextWorkMatch(alts, dst, pairs, s1.idxs);
  assert.deepStrictEqual(s2.idxs, [idx(dst, 'at', 1)]);

  const s3 = P.scanNextWorkMatch(alts, dst, pairs, s2.idxs);
  assert.deepStrictEqual(s3.idxs, [idx(dst, 'at', 2)]);

  // Wraps back to first match in the verse
  const s4 = P.scanNextWorkMatch(alts, dst, pairs, s3.idxs);
  assert.deepStrictEqual(s4.idxs, [idx(dst, 'At', 0)]);

  // When no TM match exists, scans BOTH linked and unlinked words from first word to last
  const u1 = P.scanNextWorkMatch([], dst, pairs, []);
  assert.strictEqual(u1.source, 'next');
  assert.deepStrictEqual(u1.idxs, [idx(dst, 'At', 0)]);
  const u2 = P.scanNextWorkMatch([], dst, pairs, u1.idxs);
  assert.strictEqual(u2.source, 'next');
  assert.deepStrictEqual(u2.idxs, [idx(dst, 'pagpapalain', 0)]);
  const u3 = P.scanNextWorkMatch([], dst, pairs, u2.idxs);
  assert.strictEqual(u3.source, 'next');
  assert.deepStrictEqual(u3.idxs, [idx(dst, 'Ko', 0)]);
}

// 26. Genesis 17:23 case-insensitive left/right adjacent TM expansion:
//     TM "ay tinuli Niya" on "... saka niya tinuli ang ..." selects BOTH "niya" and "tinuli"
//     (ignoring capitalization of "Niya" vs "niya") and beats 1-word "ay tinuli na"
{
  const dst = T.parseVerse(
    'At kinuha ni Abraham si Ismael na kanyang anak na lalake, saka niya tinuli ang dulong balat ng kanilang ari.',
    1
  );
  const pairs = [
    { a: [0], b: [idx(dst, 'saka')] },
  ];
  const alts = [
    { translation: 'ay tinuli na', words: ['ay', 'tinuli', 'na'], occurrences: 1, linked: 1 },
    { translation: 'ay tinuli Niya', words: ['ay', 'tinuli', 'Niya'], occurrences: 1, linked: 1 },
    { translation: 'circumcised', words: ['circumcised'], occurrences: 1, linked: 0 },
  ];
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'saka'));
  assert.strictEqual(res.source, 'memory');
  assert.deepStrictEqual(res.idxs, [idx(dst, 'niya'), idx(dst, 'tinuli')]);

  // Also works when expanding to the right (e.g., "tinuli Niya" -> "tinuli niya")
  const dstRight = T.parseVerse('At tinuli niya ang mga lalake.', 1);
  const resRight = P.predictWorkLink(alts, dstRight, [], -1);
  assert.strictEqual(resRight.source, 'memory');
  assert.deepStrictEqual(resRight.idxs, [idx(dstRight, 'tinuli'), idx(dstRight, 'niya')]);

  // Manual Scan button also yields the expanded [niya, tinuli] match
  const scanRes = P.scanNextWorkMatch(alts, dst, pairs, []);
  assert.deepStrictEqual(scanRes.idxs, [idx(dst, 'niya'), idx(dst, 'tinuli')]);
}

// 27. Genesis 17:23 αὐτῶν: after linking "ang dulong balat",
//     nearby root match "kanilang" (from TM "sa kanila" via -ng linker) beats distant exact "kanya",
//     and Scan cycles cleanly between "kanilang" and "kanya".
{
  const dst = T.parseVerse(
    'At kinuha ni Abraham si Ismael, saka niya tinuli ang dulong balat ng kanilang ari sa tinakdang panahon sa loob ng araw na iyon, ayon sa sinabi sa kanya ng Diyos.',
    1
  );
  const pairs = [
    { a: [0], b: [idx(dst, 'ang', 0)] },
    { a: [1], b: [idx(dst, 'dulong')] },
    { a: [2], b: [idx(dst, 'balat')] },
  ];
  const alts = [
    { translation: 'sa kanila', words: ['sa', 'kanila'], occurrences: 510, linked: 505 },
    { translation: 'nila', words: ['nila'], occurrences: 366, linked: 349 },
    { translation: 'Kanyang', words: ['Kanyang'], occurrences: 317, linked: 307 },
    { translation: 'sila', words: ['sila'], occurrences: 311, linked: 289 },
    { translation: 'him', words: ['him'], occurrences: 304, linked: 0 },
    { translation: 'them', words: ['them'], occurrences: 269, linked: 0 },
    { translation: 'Kanya', words: ['Kanya'], occurrences: 259, linked: 249 },
    { translation: 'nito', words: ['nito'], occurrences: 203, linked: 182 },
  ];
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'balat'));
  assert.strictEqual(res.source, 'memory');
  assert.deepStrictEqual(res.idxs, [idx(dst, 'kanilang')]);

  // Scan steps from "kanilang" to "kanya" and wraps back to "kanilang"
  const s1 = P.scanNextWorkMatch(alts, dst, pairs, [idx(dst, 'kanilang')]);
  assert.deepStrictEqual(s1.idxs, [idx(dst, 'kanya')]);
  const s2 = P.scanNextWorkMatch(alts, dst, pairs, s1.idxs);
  assert.deepStrictEqual(s2.idxs, [idx(dst, 'kanilang')]);
}

// 28. Scan button selects BOTH linked and unlinked TM matches from first word to last
{
  const dst = T.parseVerse('At ang lalake ay tinuli niya at ang babae.', 1);
  const pairs = [
    { a: [0], b: [idx(dst, 'ang', 0)] }, // already linked!
  ];
  const alts = [{ translation: 'ang', words: ['ang'], occurrences: 500, linked: 400 }];

  const s1 = P.scanNextWorkMatch(alts, dst, pairs, []);
  assert.deepStrictEqual(s1.idxs, [idx(dst, 'ang', 0)]); // linked word is included
  const s2 = P.scanNextWorkMatch(alts, dst, pairs, s1.idxs);
  assert.deepStrictEqual(s2.idxs, [idx(dst, 'ang', 1)]); // unlinked word next
  const s3 = P.scanNextWorkMatch(alts, dst, pairs, s2.idxs);
  assert.deepStrictEqual(s3.idxs, [idx(dst, 'ang', 0)]); // wraps back to linked word
}

console.log('predict tests passed (28 cases)');
