// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Bro. Ed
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

// 29. AMB Proper-Name Transliteration (6 LXX rules + canonical overrides)
{
  // φ -> f, Ἰ- + vowel -> J, Ἰ- + consonant -> I, ου -> u, χ -> h/k/c, θ -> t
  const src = T.parseVerse(
    'Ἐφρών<WG2185><WTN-PRI> Ἰακώβ<WG2384><WTN-PRI> Ἰσραήλ<WG2474><WTN-PRI> ' +
    'Μαθουσάλα<WG3103><WTN-PRI> Ἀβιμέλεχ<WG0><WTN-PRI> Χεβρών<WG0><WTN-PRI> Φαραώ<WG5328><WTN-PRI>',
    1
  );
  const dst = T.parseVerse(
    'Si Efron, Jacob, Israel, Matusala, Abimelec, Hebron, at Paraon ay naroon.',
    1
  );
  const srcWordIdx = w => src.findIndex(t => t.kind === 'word' && t.text === w);

  for (const [grk, fil] of [
    ['Ἐφρών', 'Efron'],
    ['Ἰακώβ', 'Jacob'],
    ['Ἰσραήλ', 'Israel'],
    ['Μαθουσάλα', 'Matusala'],
    ['Ἀβιμέλεχ', 'Abimelec'],
    ['Χεβρών', 'Hebron'],
    ['Φαραώ', 'Paraon'],
  ]) {
    const si = srcWordIdx(grk);
    const res = P.predictWorkLink([], dst, [], -1, { srcSyn: src, srcIdx: si, syn: src[si] });
    assert.strictEqual(res.source, 'grammar', `Expected grammar hit for ${grk}`);
    assert.deepStrictEqual(res.idxs, [idx(dst, fil)], `Expected ${grk} -> ${fil}`);
  }
}

// 30. AMB Finite-Verb + Adjacent Enclitic Pronoun Expansion (right & left, with aspectual "pa")
{
  const src = T.parseVerse('ἐγέννησεν<WG1080><WTV-AAI-3S> ἐπῄνεσαν<WG1867><WTV-AAI-3P>', 1);
  const dst1 = T.parseVerse('At nagsilang pa siya ng mga anak na lalake.', 1);
  const s0 = 0;
  const r1 = P.predictWorkLink([], dst1, [], -1, { srcSyn: src, srcIdx: s0, syn: src[s0] });
  assert.strictEqual(r1.source, 'grammar');
  assert.deepStrictEqual(r1.idxs, [idx(dst1, 'nagsilang'), idx(dst1, 'pa'), idx(dst1, 'siya')]);

  const dst2 = T.parseVerse('Saka niya isinilang si Isaac.', 1);
  const r2 = P.predictWorkLink([], dst2, [], -1, { srcSyn: src, srcIdx: s0, syn: src[s0] });
  assert.strictEqual(r2.source, 'grammar');
  assert.deepStrictEqual(r2.idxs, [idx(dst2, 'niya'), idx(dst2, 'isinilang')]);

  // TM single-word verb hit also expands to adjacent matching 3P enclitic pronoun
  const dst3 = T.parseVerse('At pinuri nila ang hari.', 1);
  const s1 = src.findIndex(t => t.kind === 'word' && t.text === 'ἐπῄνεσαν');
  const alts = [{ translation: 'pinuri', words: ['pinuri'], occurrences: 12, linked: 0 }];
  const r3 = P.predictWorkLink(alts, dst3, [], -1, { srcSyn: src, srcIdx: s1, syn: src[s1] });
  assert.strictEqual(r3.source, 'memory');
  assert.deepStrictEqual(r3.idxs, [idx(dst3, 'pinuri'), idx(dst3, 'nila')]);
}

// 31. AMB Honorific 2S -> 2P Tolerance (Greek 2S verb/pronoun matching Kayo/Niyo/Inyo + <FI>po<Fi>)
{
  const src = T.parseVerse('σύ<WG4771><WTP-2NS> εἶπας<WG3004><WTV-2AAI-2S>', 1);
  const dst = T.parseVerse('Kayo <FI>po<Fi> ang nagsabi, at sinabi Niyo ang totoo.', 1);

  const rPron = P.predictWorkLink([], dst, [], -1, { srcSyn: src, srcIdx: 0, syn: src[0] });
  assert.strictEqual(rPron.source, 'grammar');
  assert.deepStrictEqual(rPron.idxs, [idx(dst, 'Kayo')]);

  // 2S verb without overt Greek pronoun in a separate verse matches "sinabi Niyo"
  const srcVerbOnly = T.parseVerse('εἶπας<WG3004><WTV-2AAI-2S>', 1);
  const alts = [{ translation: 'sinabi', words: ['sinabi'], occurrences: 50, linked: 0 }];
  const rVerb = P.predictWorkLink(alts, dst, [], -1, { srcSyn: srcVerbOnly, srcIdx: 0, syn: srcVerbOnly[0] });
  assert.strictEqual(rVerb.source, 'memory');
  assert.deepStrictEqual(rVerb.idxs, [idx(dst, 'sinabi'), idx(dst, 'Niyo')]);
}

// 32. AMB Multi-Word Kinship & Spatial Preposition Syntagms (and TM single-word upgrade)
{
  const srcEn = T.parseVerse('ἐν<WG1722><WTPREP>', 1);
  const dstEn = T.parseVerse('Tumira siya sa loob ng lupain ng Canaan.', 1);
  // Even if TM only has single-word "sa", ASP upgrades it to "sa loob ng"
  const rEn = P.predictWorkLink(
    [{ translation: 'sa', words: ['sa'], occurrences: 900, linked: 0 }],
    dstEn, [], -1, { srcSyn: srcEn, srcIdx: 0, syn: srcEn[0] }
  );
  assert.deepStrictEqual(rEn.idxs, [idx(dstEn, 'sa'), idx(dstEn, 'loob'), idx(dstEn, 'ng', 0)]);

  const srcSon = T.parseVerse('υἱός<WG5207><WTN-NSM>', 1);
  const dstSon = T.parseVerse('Mayroon siyang anak na lalake at anak na babae.', 1);
  const rSon = P.predictWorkLink([], dstSon, [], -1, { srcSyn: srcSon, srcIdx: 0, syn: srcSon[0] });
  assert.strictEqual(rSon.source, 'grammar');
  assert.deepStrictEqual(rSon.idxs, [idx(dstSon, 'anak', 0), idx(dstSon, 'na', 0), idx(dstSon, 'lalake')]);

  const srcDau = T.parseVerse('θυγάτηρ<WG2364><WTN-NSF>', 1);
  const rDau = P.predictWorkLink([], dstSon, [], -1, { srcSyn: srcDau, srcIdx: 0, syn: srcDau[0] });
  assert.strictEqual(rDau.source, 'grammar');
  assert.deepStrictEqual(rDau.idxs, [idx(dstSon, 'anak', 1), idx(dstSon, 'na', 1), idx(dstSon, 'babae')]);
}

// 33. AMB Contextual σφόδρα (G4970: napaka- prefix & intensifiers) and γῆ (G1093: daigdig/lupa/lupain)
{
  const srcSphodra = T.parseVerse('σφόδρα<WG4970><WTADV>', 1);
  const dstNapaka = T.parseVerse('Ang lungsod ay napakalaki at matibay.', 1);
  const rNapaka = P.predictWorkLink([], dstNapaka, [], -1, { srcSyn: srcSphodra, srcIdx: 0, syn: srcSphodra[0] });
  assert.strictEqual(rNapaka.source, 'grammar');
  assert.deepStrictEqual(rNapaka.idxs, [idx(dstNapaka, 'napakalaki')]);

  const dstHusto = T.parseVerse('Nagalit siya nang husto.', 1);
  const rHusto = P.predictWorkLink([], dstHusto, [], -1, { srcSyn: srcSphodra, srcIdx: 0, syn: srcSphodra[0] });
  assert.strictEqual(rHusto.source, 'grammar');
  assert.deepStrictEqual(rHusto.idxs, [idx(dstHusto, 'nang'), idx(dstHusto, 'husto')]);

  const srcGe = T.parseVerse('γῆ<WG1093><WTN-NSF>', 1);
  const dstDaigdig = T.parseVerse('Sa lahat ng dako ng daigdig.', 1);
  const rGe = P.predictWorkLink([], dstDaigdig, [], -1, { srcSyn: srcGe, srcIdx: 0, syn: srcGe[0] });
  assert.strictEqual(rGe.source, 'grammar');
  assert.deepStrictEqual(rGe.idxs, [idx(dstDaigdig, 'daigdig')]);
}

// 34. AMB Accent Disambiguation: búhay (noun, G2222) vs buhay/buháy (adj/verb, G2198)
{
  const dst = T.parseVerse('Ang buháy na kaluluwa ay may búhay na walang hanggan.', 1);
  const srcZoe = T.parseVerse('ζωήν<WG2222><WTN-ASF>', 1);
  const srcZao = T.parseVerse('ζῶσα<WG2198><WTV-PAP-NSF>', 1);

  const rZoe = P.predictWorkLink([], dst, [], -1, { srcSyn: srcZoe, srcIdx: 0, syn: srcZoe[0] });
  assert.strictEqual(rZoe.source, 'grammar');
  assert.deepStrictEqual(rZoe.idxs, [idx(dst, 'búhay')]);

  const rZao = P.predictWorkLink([], dst, [], -1, { srcSyn: srcZao, srcIdx: 0, syn: srcZao[0] });
  assert.strictEqual(rZao.source, 'grammar');
  assert.deepStrictEqual(rZao.idxs, [idx(dst, 'buháy')]);
}

// 35. AMB OT & NT House Lexicon Anchors + Footnote Exclusion
{
  const dst = T.parseVerse(
    'Ang mensahero<RF>literal, sinugo<Rf> ng Kongregasyon at ang mga estudyante ay nasa simbahan.',
    1
  );
  const srcApost = T.parseVerse('ἀπόστολος<WG652><WTN-NSM>', 1);
  const srcEccl = T.parseVerse('ἐκκλησίας<WG1577><WTN-GSF>', 1);
  const srcMath = T.parseVerse('μαθηταί<WG3101><WTN-NPM>', 1);
  const srcSynag = T.parseVerse('συναγωγῇ<WG4864><WTN-DSF>', 1);

  assert.deepStrictEqual(
    P.predictWorkLink([], dst, [], -1, { srcSyn: srcApost, srcIdx: 0, syn: srcApost[0] }).idxs,
    [idx(dst, 'Ang'), idx(dst, 'mensahero')]
  );
  assert.deepStrictEqual(
    P.predictWorkLink([], dst, [], -1, { srcSyn: srcEccl, srcIdx: 0, syn: srcEccl[0] }).idxs,
    [idx(dst, 'Kongregasyon')]
  );
  assert.deepStrictEqual(
    P.predictWorkLink([], dst, [], -1, { srcSyn: srcMath, srcIdx: 0, syn: srcMath[0] }).idxs,
    [idx(dst, 'ang', 1), idx(dst, 'mga'), idx(dst, 'estudyante')]
  );
  assert.deepStrictEqual(
    P.predictWorkLink([], dst, [], -1, { srcSyn: srcSynag, srcIdx: 0, syn: srcSynag[0] }).idxs,
    [idx(dst, 'simbahan')]
  );
}

// 36. Tagalog Morphology: CV-reduplicated plural adjectives, d/r alternation, and n-final -ng linker
{
  // masasama <-> masama, malalaki <-> malaki, dumarating <-> dating, lupaing <-> lupain
  assert.ok(P.extractRoots('masasama').has('sama'));
  assert.ok(P.extractRoots('malalaki').has('laki'));
  assert.ok(P.extractRoots('mabubuti').has('buti'));
  assert.ok(P.extractRoots('dumarating').has('dating'));
  assert.ok(P.extractRoots('lupaing').has('lupain'));

  // d/r equivalence in TM matching: TM "din" matches AWT "rin", TM "dito" matches AWT "rito"
  const dst = T.parseVerse('Pumunta rin siya rito.', 1);
  const rRin = P.predictWorkLink([{ translation: 'din', words: ['din'], occurrences: 20, linked: 0 }], dst, [], -1);
  assert.strictEqual(rRin.source, 'memory');
  assert.deepStrictEqual(rRin.idxs, [idx(dst, 'rin')]);

  const rRito = P.predictWorkLink([{ translation: 'dito', words: ['dito'], occurrences: 15, linked: 0 }], dst, [], -1);
  assert.strictEqual(rRito.source, 'memory');
  assert.deepStrictEqual(rRito.idxs, [idx(dst, 'rito')]);
}

// 37. Scan button includes AMB Filipino grammar & proper-name matches when TM is empty
{
  const src = T.parseVerse('γῆ<WG1093><WTN-NSF>', 1);
  const dst = T.parseVerse('Ang lupa at ang lupain ng buong daigdig.', 1);
  const ctx = { srcSyn: src, srcIdx: 0, syn: src[0] };

  const s1 = P.scanNextWorkMatch([], dst, [], [], ctx);
  assert.strictEqual(s1.source, 'grammar');
  assert.deepStrictEqual(s1.idxs, [idx(dst, 'Ang'), idx(dst, 'lupa')]);

  const s2 = P.scanNextWorkMatch([], dst, [], s1.idxs, ctx);
  assert.deepStrictEqual(s2.idxs, [idx(dst, 'ang', 1), idx(dst, 'lupain')]);

  const s3 = P.scanNextWorkMatch([], dst, [], s2.idxs, ctx);
  assert.deepStrictEqual(s3.idxs, [idx(dst, 'daigdig')]);
}

// 38. Genesis 18:5 regression: nearby exact "at" must beat distant "Kaya't" -> "kaya"
{
  const src = T.parseVerse('Καὶ<WG2532><WTCONJ> λήψομαι ἄρτον, καὶ<WG2532><WTCONJ> φάγεσθε.', 1);
  const dst = T.parseVerse(
    'At kukuha po ako ng tinapay, at kumain po kayo. At pagkatapos nito ay magpatuloy po kayo sa inyong paglalakbay, dahil iyan ang dahilan kaya kayo lumiko papunta sa inyong alipin.',
    1
  );
  const pairs = [
    { a: [0], b: [idx(dst, 'At', 0)] },
    { a: [1], b: [idx(dst, 'kukuha'), idx(dst, 'ako')] },
    { a: [2], b: [idx(dst, 'ng'), idx(dst, 'tinapay')] },
    { a: [4], b: [idx(dst, 'kumain'), idx(dst, 'kayo', 0)] },
    { a: [5], b: [idx(dst, 'At', 2)] },
    { a: [6], b: [idx(dst, 'pagkatapos'), idx(dst, 'nito')] },
  ];
  const alts = [
    { translation: 'at', words: ['at'], occurrences: 8378, linked: 7566 },
    { translation: 'and', words: ['and'], occurrences: 4213, linked: 0 },
    { translation: 'rin', words: ['rin'], occurrences: 556, linked: 546 },
    { translation: 'Pero', words: ['Pero'], occurrences: 264, linked: 257 },
    { translation: 'pati', words: ['pati'], occurrences: 91, linked: 80 },
    { translation: 'din', words: ['din'], occurrences: 74, linked: 70 },
    { translation: 'ring', words: ['ring'], occurrences: 68, linked: 68 },
    { translation: 'pati na', words: ['pati', 'na'], occurrences: 64, linked: 53 },
    { translation: 'saka', words: ['saka'], occurrences: 62, linked: 26 },
    { translation: 'tapos', words: ['tapos'], occurrences: 49, linked: 47 },
    { translation: 'also', words: ['also'], occurrences: 47, linked: 0 },
    { translation: 'naman', words: ['naman'], occurrences: 42, linked: 41 },
    { translation: "Kaya't", words: ["Kaya't"], occurrences: 41, linked: 0 },
    { translation: 'pa', words: ['pa'], occurrences: 36, linked: 36 },
  ];
  const kaiIdx = src.findIndex((t, i) => i > 0 && t.kind === 'word' && t.text === 'καὶ');
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'tinapay'), { srcSyn: src, srcIdx: kaiIdx, syn: src[kaiIdx] });
  assert.strictEqual(res.source, 'memory');
  assert.deepStrictEqual(res.idxs, [idx(dst, 'at', 1)]);

  // Also verify proximity wins even when a non-function root match exists far away
  const dst2 = T.parseVerse('At tinapay at malayong nagpapakain.', 1);
  const alts2 = [
    { translation: 'at', words: ['at'], occurrences: 100, linked: 0 },
    { translation: 'kumain', words: ['kumain'], occurrences: 2, linked: 0 },
  ];
  const res2 = P.predictWorkLink(alts2, dst2, [{ a: [0], b: [idx(dst2, 'At', 0)] }], idx(dst2, 'tinapay'));
  assert.strictEqual(res2.source, 'memory');
  assert.deepStrictEqual(res2.idxs, [idx(dst2, 'at', 1)]);
}

// 39. Finite-verb + enclitic pronoun expansion skips plain-text "po" (leaving "po" unlinked)
//     and supports LXX Packard unhyphenated verb tags (VFDI2P) & Tier 6 next fallback
{
  // Genesis 18:5: παρελεύσεσθε (2P) on "ay magpatuloy po kayo sa inyong paglalakbay"
  const srcPackard = T.parseVerse('παρελεύσεσθε<WG3928><WTVFDI2P>', 1);
  const dst = T.parseVerse('At pagkatapos nito ay magpatuloy po kayo sa inyong paglalakbay.', 1);
  const pairs = [
    { a: [0], b: [idx(dst, 'At')] },
    { a: [1], b: [idx(dst, 'pagkatapos'), idx(dst, 'nito')] },
    { a: [2], b: [idx(dst, 'ay')] },
  ];
  // Empty TM -> Tier 6 next lands on "magpatuloy", skips plain-text "po", selects [magpatuloy, kayo]
  const res = P.predictWorkLink([], dst, pairs, idx(dst, 'ay'), { srcSyn: srcPackard, srcIdx: 0, syn: srcPackard[0] });
  assert.strictEqual(res.source, 'next');
  assert.deepStrictEqual(res.idxs, [idx(dst, 'magpatuloy'), idx(dst, 'kayo')]);

  // Also works with aspectual "na" + plain-text "po": "nagsilang na po siya" -> [nagsilang, na, siya]
  const src3S = T.parseVerse('ἐγέννησεν<WG1080><WTVAAI3S>', 1);
  const dstPo = T.parseVerse('Nagsilang na po siya ng anak.', 1);
  const resPo = P.predictWorkLink([], dstPo, [], -1, { srcSyn: src3S, srcIdx: 0, syn: src3S[0] });
  assert.strictEqual(resPo.source, 'grammar');
  assert.deepStrictEqual(resPo.idxs, [idx(dstPo, 'Nagsilang'), idx(dstPo, 'na'), idx(dstPo, 'siya')]);
}

// 40. Finite-verb + enclitic pronoun expansion works on multi-word TM verb hits too
{
  const src = T.parseVerse('παρελεύσεσθε<WG3928><WTV-FDI-2P>', 1);
  const dst = T.parseVerse('At ay magpatuloy po kayo sa inyong paglalakbay.', 1);
  const alts = [{ translation: 'ay magpatuloy', words: ['ay', 'magpatuloy'], occurrences: 3, linked: 0 }];
  const res = P.predictWorkLink(alts, dst, [], -1, { srcSyn: src, srcIdx: 0, syn: src[0] });
  assert.strictEqual(res.source, 'memory');
  assert.deepStrictEqual(res.idxs, [idx(dst, 'ay'), idx(dst, 'magpatuloy'), idx(dst, 'kayo')]);
}

// 41. Genesis 18:6 regression: adjacent root match "nagmadali" (dist 1) must beat
//     distant 2nd-person multi-word TM hit "Magmadali ka" (dist 15) on 3rd-person ἔσπευσεν (V-AAI-3S)
{
  const src = T.parseVerse('Καὶ<WG2532><WTCONJ> ἔσπευσεν<WG4692><WTV-AAI-3S> Ἀβραὰμ<WG11><WTN-PRI>', 1);
  const dst = T.parseVerse(
    'At nagmadali si Abraham papunta sa tolda kay Sarra, at sinabi niya sa kanya, "Magmadali ka, at magmasa ka ng tatlong takal ng pinong harina."',
    1
  );
  const pairs = [{ a: [0], b: [idx(dst, 'At', 0)] }];
  const alts = [
    { translation: 'Hasten', words: ['Hasten'], occurrences: 3, linked: 0 },
    { translation: 'hasted', words: ['hasted'], occurrences: 2, linked: 0 },
    { translation: 'nagmamadali', words: ['nagmamadali'], occurrences: 2, linked: 2 },
    { translation: 'she hasted', words: ['she', 'hasted'], occurrences: 2, linked: 0 },
    { translation: 'Magmadali ka', words: ['Magmadali', 'ka'], occurrences: 1, linked: 1 },
    { translation: 'bilisan', words: ['bilisan'], occurrences: 1, linked: 1 },
    { translation: 'nagmamadali siya', words: ['nagmamadali', 'siya'], occurrences: 1, linked: 1 },
  ];
  const srcIdx = src.findIndex(t => t.kind === 'word' && t.text === 'ἔσπευσεν');
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'At', 0), { srcSyn: src, srcIdx, syn: src[srcIdx] });
  assert.strictEqual(res.source, 'memory');
  assert.deepStrictEqual(res.idxs, [idx(dst, 'nagmadali')]);

  // Also works even without srcCtx purely by word-slot proximity (dist 1 vs dist 15)
  const resNoCtx = P.predictWorkLink(alts, dst, pairs, idx(dst, 'At', 0));
  assert.strictEqual(resNoCtx.source, 'memory');
  assert.deepStrictEqual(resNoCtx.idxs, [idx(dst, 'nagmadali')]);
}

// 42. Genesis 18:6 regression: <WT... l="..."> inline lemma attributes must not
//     prevent finite-verb detection (φύρασον<WG5445><WTV-AAM-2S l="φυράω"> -> [magmasa, ka])
{
  const src = T.parseVerse('καὶ<WG2532><WTCONJ l="καί"> φύρασον<WG5445><WTV-AAM-2S l="φυράω"> τρία', 1);
  const dst = T.parseVerse('"Magmadali ka, at magmasa ka ng tatlong takal ng pinong harina."', 1);
  const pairs = [
    { a: [0], b: [idx(dst, 'at')] },
  ];
  const alts = [{ translation: 'knead', words: ['knead'], occurrences: 1, linked: 0 }];
  const srcIdx = src.findIndex(t => t.kind === 'word' && t.text === 'φύρασον');
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'at'), { srcSyn: src, srcIdx, syn: src[srcIdx] });
  assert.strictEqual(res.source, 'next');
  assert.deepStrictEqual(res.idxs, [idx(dst, 'magmasa'), idx(dst, 'ka', 1)]);
}

// 43. Genesis 18:7 regression: Tagalog -ng linker enclitic pronoun ("siyang")
//     must expand with finite 3S verb ("nagmadali" -> [nagmadali, siyang])
{
  const src = T.parseVerse('καὶ<WG2532><WTCONJ l="καί"> ἐτάχυνε<WG5030><WTV-AAI-3S l="ταχύνω"> τοῦ', 1);
  const dst = T.parseVerse('at ibinigay niya sa alipin, saka nagmadali siyang ihanda iyon.', 1);
  const pairs = [
    { a: [0], b: [idx(dst, 'saka')] },
  ];
  const alts = [
    { translation: 'nagmadali', words: ['nagmadali'], occurrences: 1, linked: 1 },
    { translation: 'he hasted', words: ['he', 'hasted'], occurrences: 1, linked: 0 },
  ];
  const srcIdx = src.findIndex(t => t.kind === 'word' && t.text === 'ἐτάχυνε');
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'saka'), { srcSyn: src, srcIdx, syn: src[srcIdx] });
  assert.strictEqual(res.source, 'memory');
  assert.deepStrictEqual(res.idxs, [idx(dst, 'nagmadali'), idx(dst, 'siyang')]);
}

// 44. Genesis 18:8 regression: 3-word lookahead batch keeps "sa" reserved for
//     αὐτοῖς ("sa kanila") so παρέθηκεν selects [niya, inihain] instead of [niya, inihain, sa]
{
  const src = T.parseVerse(
    'καὶ<WG2532><WTCONJ l="καί"> παρέθηκεν<WG3908><WTV-AAI-3S l="παρατίθημι"> αὐτοῖς,<WG846><WTP-DPM l="αὐτός"> καὶ<WG2532><WTCONJ l="καί">',
    1
  );
  const dst = T.parseVerse(
    'saka niya inihain sa kanila, at kumain sila;',
    1
  );
  const pairs = [{ a: [0], b: [idx(dst, 'saka')] }];
  const s0 = src.findIndex(t => t.kind === 'word' && t.text === 'παρέθηκεν');
  const s1 = src.findIndex(t => t.kind === 'word' && t.text === 'αὐτοῖς');
  const s2 = src.findIndex((t, i) => i > s1 && t.kind === 'word' && t.text === 'καὶ');

  const batch = [
    {
      alts: [
        { translation: 'ihain sa mga tao', words: ['ihain', 'sa', 'mga', 'tao'], occurrences: 1, linked: 1 },
        { translation: 'inihain', words: ['inihain'], occurrences: 1, linked: 1 },
        { translation: 'he laid', words: ['he', 'laid'], occurrences: 1, linked: 0 },
      ],
      srcCtx: { srcSyn: src, srcIdx: s0, syn: src[s0] },
    },
    {
      alts: [
        { translation: 'sa kanila', words: ['sa', 'kanila'], occurrences: 510, linked: 505 },
        { translation: 'kanila', words: ['kanila'], occurrences: 40, linked: 40 },
      ],
      srcCtx: { srcSyn: src, srcIdx: s1, syn: src[s1] },
    },
    {
      alts: [
        { translation: 'at', words: ['at'], occurrences: 8000, linked: 7500 },
      ],
      srcCtx: { srcSyn: src, srcIdx: s2, syn: src[s2] },
    },
  ];

  // Single-word greedy predictor grabs dangling "sa" from "ihain sa mga tao"
  const greedy = P.predictWorkLink(batch[0].alts, dst, pairs, idx(dst, 'saka'), batch[0].srcCtx);
  assert.deepStrictEqual(greedy.idxs, [idx(dst, 'niya'), idx(dst, 'inihain'), idx(dst, 'sa')]);

  // 3-word lookahead batch sees αὐτοῖς wants exact "sa kanila", trims "sa" cleanly
  const batched = P.predictWorkLinkBatch(batch, dst, pairs, idx(dst, 'saka'));
  assert.strictEqual(batched.source, 'memory');
  assert.deepStrictEqual(batched.idxs, [idx(dst, 'niya'), idx(dst, 'inihain')]);
  assert.deepStrictEqual(batched.lookahead[1].idxs, [idx(dst, 'sa'), idx(dst, 'kanila')]);
  assert.deepStrictEqual(batched.lookahead[2].idxs, [idx(dst, 'at')]);
}

// 45. Genesis 18:8 regression: left-side finite-verb expansion crosses Tagalog "ay"
//     inversion marker ("siya ay nakatayo sa tabi") for 3S verb παρειστήκει (V-LAI-3S)
{
  const src = T.parseVerse('παρειστήκει<WG3936><WTV-LAI-3S l="παρίστημι"> αὐτοῖς', 1);
  const dst = T.parseVerse('at siya ay nakatayo sa tabi nila sa ilalim ng puno.', 1);
  const pairs = [{ a: [99], b: [idx(dst, 'at')] }];
  const alts = [
    { translation: 'nakatayo sa tabi', words: ['nakatayo', 'sa', 'tabi'], occurrences: 1, linked: 1 },
  ];
  const res = P.predictWorkLink(alts, dst, pairs, idx(dst, 'at'), { srcSyn: src, srcIdx: 0, syn: src[0] });
  assert.strictEqual(res.source, 'memory');
  assert.deepStrictEqual(res.idxs, [
    idx(dst, 'siya'),
    idx(dst, 'ay'),
    idx(dst, 'nakatayo'),
    idx(dst, 'sa', 0),
    idx(dst, 'tabi'),
  ]);
}

// 46. Genesis 18:8 regression: an overt Greek nominative pronoun (αὐτὸς <WTP-3NS>)
//     that is already linked must NOT suppress left-side "siya ay" expansion on
//     the finite verb παρειστήκει.
{
  const src = T.parseVerse('αὐτὸς<WG846><WTP-3NS> δὲ<WG1161> παρειστήκει<WG3936><WTV-LAI-3S l="παρίστημι"> αὐτοῖς', 1);
  const dst = T.parseVerse('at siya ay nakatayo sa tabi nila sa ilalim ng puno.', 1);
  const autosPos = src.findIndex(s => s.kind === 'word' && s.text === 'αὐτὸς');
  const verbPos = src.findIndex(s => s.kind === 'word' && s.text === 'παρειστήκει');
  const alts = [
    { translation: 'nakatayo sa tabi', words: ['nakatayo', 'sa', 'tabi'], occurrences: 1, linked: 1 },
  ];

  // Unlinked αὐτὸς still suppresses pronoun expansion (avoids double-linking)
  const unlinkedRes = P.predictWorkLink(alts, dst, [{ a: [99], b: [idx(dst, 'at')] }], idx(dst, 'at'), { srcSyn: src, srcIdx: verbPos, syn: src[verbPos] });
  assert.deepStrictEqual(unlinkedRes.idxs, [idx(dst, 'nakatayo'), idx(dst, 'sa', 0), idx(dst, 'tabi')]);

  // Linked αὐτὸς no longer blocks unlinked "siya ay" expansion
  const linkedRes = P.predictWorkLink(alts, dst, [{ a: [autosPos], b: [idx(dst, 'at')] }], idx(dst, 'at'), { srcSyn: src, srcIdx: verbPos, syn: src[verbPos] });
  assert.deepStrictEqual(linkedRes.idxs, [
    idx(dst, 'siya'),
    idx(dst, 'ay'),
    idx(dst, 'nakatayo'),
    idx(dst, 'sa', 0),
    idx(dst, 'tabi'),
  ]);
}

// 47. Nominative-noun "ang" inclusion:
//     - Anarthrous nominative noun (θεός <WTN-NSM>) includes preceding unlinked "ang"
//     - Plural nominative noun includes preceding unlinked "ang mga"
//     - Unlinked Greek definite article (ὁ <WG3588>) right before noun skips "ang"
//     - Linked Greek definite article allows "ang" inclusion
//     - Non-nominative noun (genitive N-GSM) does NOT include "ang"
{
  // (a) Anarthrous nominative noun -> includes "ang"
  const src1 = T.parseVerse('ὤφθη<WG3700><WTV-API-3S> αὐτῷ<WG846> Θεὸς<WG2316><WTN-NSM>', 1);
  const dst1 = T.parseVerse('At nagpakita sa kanya ang Diyos.', 1);
  const theosPos = src1.findIndex(s => s.kind === 'word' && s.text === 'Θεὸς');
  const alts1 = [{ translation: 'Diyos', words: ['Diyos'], occurrences: 5, linked: 5 }];
  const r1 = P.predictWorkLink(alts1, dst1, [{ a: [0], b: [idx(dst1, 'nagpakita')] }], idx(dst1, 'nagpakita'), { srcSyn: src1, srcIdx: theosPos, syn: src1[theosPos] });
  assert.deepStrictEqual(r1.idxs, [idx(dst1, 'ang'), idx(dst1, 'Diyos')]);

  // (b) Plural nominative noun -> includes "ang mga"
  const src2 = T.parseVerse('υἱοὶ<WG5207><WTN-NPM> ἀνθρώπων', 1);
  const dst2 = T.parseVerse('ang mga anak ng mga tao', 1);
  const alts2 = [{ translation: 'anak', words: ['anak'], occurrences: 3, linked: 3 }];
  const r2 = P.predictWorkLink(alts2, dst2, [], -1, { srcSyn: src2, srcIdx: 0, syn: src2[0] });
  assert.deepStrictEqual(r2.idxs, [idx(dst2, 'ang'), idx(dst2, 'mga', 0), idx(dst2, 'anak')]);

  // (c) Unlinked preceding Greek article ὁ <WG3588> -> skips "ang"
  const src3 = T.parseVerse('ὁ<WG3588><WTT-NSM> δὲ<WG1161> Κύριος<WG2962><WTN-NSM> εἶπεν', 1);
  const dst3 = T.parseVerse('At nagsalita ang Panginoon', 1);
  const artPos = src3.findIndex(s => s.kind === 'word' && s.text === 'ὁ');
  const kyriosPos = src3.findIndex(s => s.kind === 'word' && s.text === 'Κύριος');
  const alts3 = [{ translation: 'Panginoon', words: ['Panginoon'], occurrences: 5, linked: 5 }];
  const r3Unlinked = P.predictWorkLink(alts3, dst3, [], -1, { srcSyn: src3, srcIdx: kyriosPos, syn: src3[kyriosPos] });
  assert.deepStrictEqual(r3Unlinked.idxs, [idx(dst3, 'Panginoon')]);

  // (d) Linked preceding Greek article ὁ -> includes unlinked "ang"
  const r3Linked = P.predictWorkLink(alts3, dst3, [{ a: [artPos], b: [idx(dst3, 'At')] }], idx(dst3, 'At'), { srcSyn: src3, srcIdx: kyriosPos, syn: src3[kyriosPos] });
  assert.deepStrictEqual(r3Linked.idxs, [idx(dst3, 'ang'), idx(dst3, 'Panginoon')]);

  // (e) Genitive noun (N-GSM) -> does NOT include "ang"
  const src4 = T.parseVerse('Θεοῦ<WG2316><WTN-GSM>', 1);
  const r4 = P.predictWorkLink(alts1, dst1, [], -1, { srcSyn: src4, srcIdx: 0, syn: src4[0] });
  assert.deepStrictEqual(r4.idxs, [idx(dst1, 'Diyos')]);
}

// 48. Exportable & importable ASP engine snapshot, custom rule toggle, and reset
{
  const snap = P.exportAspEngine();
  assert.strictEqual(snap.format, 'tbm-asp-engine-v1');
  assert.strictEqual(snap.rules.nominativeAng, true);
  assert.ok(snap.ambStrongsRules && snap.ambStrongsRules.g5207);
  assert.ok(snap.greekNameOverrides && snap.greekNameOverrides['αβρααμ']);

  // Import customized ASP engine: disable nominativeAng and add a custom Strong's rule
  const custom = JSON.parse(JSON.stringify(snap));
  custom.rules.nominativeAng = false;
  custom.ambStrongsRules.g99999 = ['espesyal na salita'];
  assert.strictEqual(P.importAspEngine(custom), true);
  assert.strictEqual(P.getAspEngineInfo().custom, true);

  // With nominativeAng disabled, anarthrous nominative noun should NOT include "ang"
  const srcNom = T.parseVerse('Θεὸς<WG2316><WTN-NSM>', 1);
  const dstNom = T.parseVerse('ang Diyos ay mabuti', 1);
  const altsNom = [{ translation: 'Diyos', words: ['Diyos'], occurrences: 5, linked: 5 }];
  const rOff = P.predictWorkLink(altsNom, dstNom, [], -1, { srcSyn: srcNom, srcIdx: 0, syn: srcNom[0] });
  assert.deepStrictEqual(rOff.idxs, [idx(dstNom, 'Diyos')]);

  // Custom Strong's rule should fire
  const srcCustom = T.parseVerse('λόγος<WG99999><WTN-NSM>', 1);
  const dstCustom = T.parseVerse('ito ang espesyal na salita niya', 1);
  const rCustom = P.predictWorkLink([], dstCustom, [], -1, { srcSyn: srcCustom, srcIdx: 0, syn: srcCustom[0] });
  assert.deepStrictEqual(rCustom.idxs, [idx(dstCustom, 'espesyal'), idx(dstCustom, 'na'), idx(dstCustom, 'salita')]);

  // Reset restores defaults: nominativeAng active again & custom Strong's rule cleared
  P.resetAspEngine();
  assert.strictEqual(P.getAspEngineInfo().custom, false);
  const rOn = P.predictWorkLink(altsNom, dstNom, [], -1, { srcSyn: srcNom, srcIdx: 0, syn: srcNom[0] });
  assert.deepStrictEqual(rOn.idxs, [idx(dstNom, 'ang'), idx(dstNom, 'Diyos')]);
  assert.strictEqual(P.exportAspEngine().ambStrongsRules.g99999, undefined);
}

// 49. Finite verb pronoun expansion: 1, 2, to 3 skipped words left & right in priority order
{
  // (a) Genesis 18:30: 1 word skipped on left ("Hinding-hindi Ko ito lilipulin" -> Ko + lilipulin, skipping ito)
  const src1 = T.parseVerse('ἀπολέσω<WG622><WTV-AAS-1S>', 1);
  const dst1 = T.parseVerse('"Hinding-hindi Ko ito lilipulin alang-alang sa 30."', 1);
  const alts1 = [{ translation: 'lilipulin', words: ['lilipulin'], occurrences: 5, linked: 5 }];
  const r1 = P.predictWorkLink(alts1, dst1, [], -1, { srcSyn: src1, srcIdx: 0, syn: src1[0] });
  assert.deepStrictEqual(r1.idxs, [idx(dst1, 'Ko'), idx(dst1, 'lilipulin')]);

  // (b) 2 words skipped on left ("Hindi Ko na ito lilipulin" -> Ko + lilipulin)
  const dst2 = T.parseVerse('Hindi Ko na ito lilipulin.', 1);
  const r2 = P.predictWorkLink(alts1, dst2, [], -1, { srcSyn: src1, srcIdx: 0, syn: src1[0] });
  assert.deepStrictEqual(r2.idxs, [idx(dst2, 'Ko'), idx(dst2, 'lilipulin')]);

  // (c) 3 words skipped on left ("Hindi Ko po sana ito lilipulin" -> Ko + lilipulin)
  const dst3 = T.parseVerse('Hindi Ko po sana ito lilipulin.', 1);
  const r3 = P.predictWorkLink(alts1, dst3, [], -1, { srcSyn: src1, srcIdx: 0, syn: src1[0] });
  assert.deepStrictEqual(r3.idxs, [idx(dst3, 'Ko'), idx(dst3, 'lilipulin')]);

  // (d) 4 words skipped on left exceeds 3-word skip limit -> verb only
  const dst4 = T.parseVerse('Hindi Ko po talaga sana ito lilipulin.', 1);
  const r4 = P.predictWorkLink(alts1, dst4, [], -1, { srcSyn: src1, srcIdx: 0, syn: src1[0] });
  assert.deepStrictEqual(r4.idxs, [idx(dst4, 'lilipulin')]);

  // (e) Closest-distance priority: 1-word-skipped left ("Ko ito lilipulin") beats 3-word-skipped right
  const dst5 = T.parseVerse('Ko ito lilipulin muna bago ako umalis.', 1);
  const r5 = P.predictWorkLink(alts1, dst5, [], -1, { srcSyn: src1, srcIdx: 0, syn: src1[0] });
  assert.deepStrictEqual(r5.idxs, [idx(dst5, 'Ko'), idx(dst5, 'lilipulin')]);

  // (f) 2 words skipped on right ("lilipulin muna ito ko" -> lilipulin + ko)
  const dst6 = T.parseVerse('lilipulin muna ito ko.', 1);
  const r6 = P.predictWorkLink(alts1, dst6, [], -1, { srcSyn: src1, srcIdx: 0, syn: src1[0] });
  assert.deepStrictEqual(r6.idxs, [idx(dst6, 'lilipulin'), idx(dst6, 'ko')]);

  // (g) Clause punctuation boundary stops scan ("Sinabi Ko, lilipulin" -> verb only)
  const dst7 = T.parseVerse('Sinabi Ko, lilipulin.', 1);
  const r7 = P.predictWorkLink(alts1, dst7, [], -1, { srcSyn: src1, srcIdx: 0, syn: src1[0] });
  assert.deepStrictEqual(r7.idxs, [idx(dst7, 'lilipulin')]);

  // (h) Clause conjunction boundary stops scan ("umalis ako at lilipulin" -> verb only)
  const dst8 = T.parseVerse('umalis ako at lilipulin.', 1);
  const r8 = P.predictWorkLink(alts1, dst8, [], -1, { srcSyn: src1, srcIdx: 0, syn: src1[0] });
  assert.deepStrictEqual(r8.idxs, [idx(dst8, 'lilipulin')]);
}

// 50. Genesis 18:32: expandAdjacentTmWords Tagalog -ng linker (isa <-> isang) & skipping intervening linked word (pang)
{
  // (a) "nang isa pang beses" with "pang" already linked and TM chip "isang beses" -> [isa, beses]
  const src1 = T.parseVerse('ἔτι<WG2089> ἅπαξ<WG530>', 1);
  const dst1 = T.parseVerse('kung magsalita po ako nang isa pang beses:', 1);
  const alts1 = [{ translation: 'isang beses', words: ['isang', 'beses'], occurrences: 4, linked: 4 }];
  const pairs1 = [{ a: [0], b: [idx(dst1, 'pang')] }];
  const hapaxPos = src1.findIndex(s => s.kind === 'word' && s.text === 'ἅπαξ');
  const r1 = P.predictWorkLink(alts1, dst1, pairs1, idx(dst1, 'pang'), { srcSyn: src1, srcIdx: hapaxPos, syn: src1[hapaxPos] });
  assert.deepStrictEqual(r1.idxs, [idx(dst1, 'isa'), idx(dst1, 'beses')]);

  // (b) Stepping past 2 linked words on the right within the same clause
  const dst2 = T.parseVerse('isang pa po beses', 1);
  const pairs2 = [{ a: [0], b: [idx(dst2, 'pa'), idx(dst2, 'po')] }];
  const r2 = P.predictWorkLink(alts1, dst2, pairs2, -1);
  assert.deepStrictEqual(r2.idxs, [idx(dst2, 'isang'), idx(dst2, 'beses')]);

  // (c) Clause punctuation stops stepping past a linked word
  const dst3 = T.parseVerse('isa, pang beses', 1);
  const pairs3 = [{ a: [0], b: [idx(dst3, 'pang')] }];
  const r3 = P.predictWorkLink(alts1, dst3, pairs3, idx(dst3, 'pang'));
  assert.deepStrictEqual(r3.idxs, [idx(dst3, 'beses')]);

  // (d) Works even when "pang" is UNLINKED (e.g., before linking ἔτι, or during Scan)
  const r4 = P.predictWorkLink(alts1, dst1, [], -1, { srcSyn: src1, srcIdx: hapaxPos, syn: src1[hapaxPos] });
  assert.deepStrictEqual(r4.idxs, [idx(dst1, 'isa'), idx(dst1, 'beses')]);

  // (e) scanNextWorkMatch also expands [isa, beses] across "pang"
  const rScan = P.scanNextWorkMatch(alts1, dst1, pairs1, [], { srcSyn: src1, srcIdx: hapaxPos, syn: src1[hapaxPos] });
  assert.deepStrictEqual(rScan.idxs, [idx(dst1, 'isa'), idx(dst1, 'beses')]);

  // (f) Clause conjunction stops stepping past an intervening word
  const dst4 = T.parseVerse('isa at beses', 1);
  const r5 = P.predictWorkLink(alts1, dst4, [], -1);
  assert.deepStrictEqual(r5.idxs, [idx(dst4, 'beses')]);
}

// 51. Plural STW automatically includes immediately preceding unlinked "mga" on the left
{
  // (a) Plural dative noun: "sa mga tao" -> [mga, tao]
  const srcA = T.parseVerse('τοῖς<WG3588><WTT-DPM> ἀνθρώποις<WG444><WTN-DPM>', 1);
  const dstA = T.parseVerse('Sinabi niya sa mga tao.', 1);
  const altsA = [{ translation: 'tao', words: ['tao'], occurrences: 12, linked: 12 }];
  const posA = srcA.findIndex(s => s.kind === 'word' && s.text === 'ἀνθρώποις');
  const rA = P.predictWorkLink(altsA, dstA, [{ a: [0], b: [idx(dstA, 'sa')] }], idx(dstA, 'sa'), { srcSyn: srcA, srcIdx: posA, syn: srcA[posA] });
  assert.deepStrictEqual(rA.idxs, [idx(dstA, 'mga'), idx(dstA, 'tao')]);

  // (b) Articular nominative plural noun: "οἱ ἄνθρωποι" on "ang mga tao" -> [mga, tao] (keeps "ang" for οἱ)
  const srcB = T.parseVerse('οἱ<WG3588><WTT-NPM> ἄνθρωποι<WG444><WTN-NPM>', 1);
  const dstB = T.parseVerse('Nakita ng hari ang mga tao.', 1);
  const posB = srcB.findIndex(s => s.kind === 'word' && s.text === 'ἄνθρωποι');
  const rB = P.predictWorkLink(altsA, dstB, [], -1, { srcSyn: srcB, srcIdx: posB, syn: srcB[posB] });
  assert.deepStrictEqual(rB.idxs, [idx(dstB, 'mga'), idx(dstB, 'tao')]);

  // (c) Anarthrous nominative plural noun: "ἄνθρωποι" on "ang mga tao" -> [ang, mga, tao]
  const srcC = T.parseVerse('ἄνθρωποι<WG444><WTN-NPM>', 1);
  const rC = P.predictWorkLink(altsA, dstB, [], -1, { srcSyn: srcC, srcIdx: 0, syn: srcC[0] });
  assert.deepStrictEqual(rC.idxs, [idx(dstB, 'ang'), idx(dstB, 'mga'), idx(dstB, 'tao')]);

  // (d) Plain plural accusative noun without article: "mga lungsod" -> [mga, lungsod]
  const srcD = T.parseVerse('πόλεις<WG4172><WTN-APF>', 1);
  const dstD = T.parseVerse('Naglakbay sila sa mga lungsod.', 1);
  const altsD = [{ translation: 'lungsod', words: ['lungsod'], occurrences: 8, linked: 8 }];
  const rD = P.predictWorkLink(altsD, dstD, [], -1, { srcSyn: srcD, srcIdx: 0, syn: srcD[0] });
  assert.deepStrictEqual(rD.idxs, [idx(dstD, 'mga'), idx(dstD, 'lungsod')]);

  // (e) LXX Packard plural noun (N2GPM), plural adjective (A-NPM), and plural participle (V-PAP-NPM)
  const srcE1 = T.parseVerse('υἱῶν<WG5207><WTN2GPM>', 1);
  const dstE1 = T.parseVerse('ng mga anak ni Israel', 1);
  const altsE1 = [{ translation: 'anak', words: ['anak'], occurrences: 10, linked: 10 }];
  const rE1 = P.predictWorkLink(altsE1, dstE1, [], -1, { srcSyn: srcE1, srcIdx: 0, syn: srcE1[0] });
  assert.deepStrictEqual(rE1.idxs, [idx(dstE1, 'mga'), idx(dstE1, 'anak')]);

  const srcE2 = T.parseVerse('δίκαιοι<WG1342><WTA-NPM>', 1);
  const dstE2 = T.parseVerse('ang mga matuwid', 1);
  const altsE2 = [{ translation: 'matuwid', words: ['matuwid'], occurrences: 5, linked: 5 }];
  const rE2 = P.predictWorkLink(altsE2, dstE2, [], -1, { srcSyn: srcE2, srcIdx: 0, syn: srcE2[0] });
  assert.deepStrictEqual(rE2.idxs, [idx(dstE2, 'mga'), idx(dstE2, 'matuwid')]);

  const srcE3 = T.parseVerse('πιστεύοντες<WG4100><WTV-PAP-NPM>', 1);
  const dstE3 = T.parseVerse('sa mga sumasampalataya', 1);
  const altsE3 = [{ translation: 'sumasampalataya', words: ['sumasampalataya'], occurrences: 5, linked: 5 }];
  const rE3 = P.predictWorkLink(altsE3, dstE3, [], -1, { srcSyn: srcE3, srcIdx: 0, syn: srcE3[0] });
  assert.deepStrictEqual(rE3.idxs, [idx(dstE3, 'mga'), idx(dstE3, 'sumasampalataya')]);

  // (f) Singular noun (N-DSM) and finite plural verb (V-AAI-3P) do NOT absorb "mga"
  const srcF1 = T.parseVerse('ἀνθρώπῳ<WG444><WTN-DSM>', 1);
  const rF1 = P.predictWorkLink(altsA, dstA, [], -1, { srcSyn: srcF1, srcIdx: 0, syn: srcF1[0] });
  assert.deepStrictEqual(rF1.idxs, [idx(dstA, 'tao')]);

  const srcF2 = T.parseVerse('εἶπον<WG3004><WTV-2AAI-3P>', 1);
  const dstF2 = T.parseVerse('mga sinabi nila', 1);
  const altsF2 = [{ translation: 'sinabi', words: ['sinabi'], occurrences: 10, linked: 10 }];
  const rF2 = P.predictWorkLink(altsF2, dstF2, [], -1, { srcSyn: srcF2, srcIdx: 0, syn: srcF2[0] });
  assert.ok(!rF2.idxs.includes(idx(dstF2, 'mga')));

  // (g) scanNextWorkMatch on plural STW also includes "mga"
  const rScan = P.scanNextWorkMatch(altsA, dstA, [], [], { srcSyn: srcA, srcIdx: posA, syn: srcA[posA] });
  assert.deepStrictEqual(rScan.idxs, [idx(dstA, 'mga'), idx(dstA, 'tao')]);
}

// 52. Closer exact single-word TM match beats distant non-overlapping multi-word/root TM matches (Genesis 19:3)
{
  const src = T.parseVerse('Καὶ<WG2532> κατεβιάσατο<WG2601> αὐτοὺς<WG846><WTP-APM>', 1);
  const dst = T.parseVerse('At pinilit niya sila nang husto, kaya lumiko sila kasama niya at pumasok sila sa kanyang bahay; at naghanda siya ng handaan para sa kanila.', 1);
  const alts = [
    { translation: 'Niya', words: ['niya'], occurrences: 88, linked: 1022 },
    { translation: 'sa Kanya', words: ['sa', 'kanya'], occurrences: 35, linked: 816 },
    { translation: 'siya', words: ['siya'], occurrences: 31, linked: 806 },
    { translation: 'sa kanila', words: ['sa', 'kanila'], occurrences: 8, linked: 505 },
    { translation: 'Kanyang', words: ['kanyang'], occurrences: 20, linked: 313 },
    { translation: 'sila', words: ['sila'], occurrences: 27, linked: 292 },
  ];
  const pairs = [
    { a: [0], b: [idx(dst, 'At')] },
    { a: [1], b: [idx(dst, 'pinilit'), idx(dst, 'niya'), idx(dst, 'nang'), idx(dst, 'husto')] },
  ];
  const pos = src.findIndex(s => s.kind === 'word' && s.text === 'αὐτοὺς');
  const r1 = P.predictWorkLink(alts, dst, pairs, idx(dst, 'husto'), { srcSyn: src, srcIdx: pos, syn: src[pos] });
  assert.deepStrictEqual(r1.idxs, [idx(dst, 'sila')]);

  // Overlapping multi-word match ("sa kanila") still beats single-word ("kanila") at the same spot
  const dst2 = T.parseVerse('Naghanda siya para sa kanila.', 1);
  const alts2 = [
    { translation: 'sa kanila', words: ['sa', 'kanila'], occurrences: 8, linked: 505 },
    { translation: 'kanila', words: ['kanila'], occurrences: 12, linked: 100 },
  ];
  const r2 = P.predictWorkLink(alts2, dst2, [], idx(dst2, 'para'));
  assert.deepStrictEqual(r2.idxs, [idx(dst2, 'sa'), idx(dst2, 'kanila')]);

  // Closer multi-word match ("sa kanila") still beats a farther single-word match ("sila")
  const dst3 = T.parseVerse('Naghanda siya para sa kanila, at saka sila kumain.', 1);
  const r3 = P.predictWorkLink(alts, dst3, [], idx(dst3, 'para'));
  assert.deepStrictEqual(r3.idxs, [idx(dst3, 'sa'), idx(dst3, 'kanila')]);
}

// 53. Infinitive verbs absorb immediately preceding unlinked "para" on the left (Genesis 19:9)
{
  const srcA = T.parseVerse('καὶ<WG2532> ἤγγισαν<WG1448><WTV-AAI-3P> συντρίψαι<WG4937><WTV-AAN> τὴν<WG3588> θύραν<WG2374>', 1);
  const dstA = T.parseVerse('at lumapit sila para sirain ang pinto.', 1);
  const altsA = [{ translation: 'sirain', words: ['sirain'], occurrences: 5, linked: 5 }];
  const posA = srcA.findIndex(s => s.kind === 'word' && s.text === 'συντρίψαι');
  const rA = P.predictWorkLink(altsA, dstA, [], idx(dstA, 'sila'), { srcSyn: srcA, srcIdx: posA, syn: srcA[posA] });
  assert.deepStrictEqual(rA.idxs, [idx(dstA, 'para'), idx(dstA, 'sirain')]);

  // LXX Packard infinitive (VAAN) also absorbs "para"
  const srcB = T.parseVerse('συντρίψαι<WG4937><WTVAAN>', 1);
  const rB = P.predictWorkLink(altsA, dstA, [], idx(dstA, 'sila'), { srcSyn: srcB, srcIdx: 0, syn: srcB[0] });
  assert.deepStrictEqual(rB.idxs, [idx(dstA, 'para'), idx(dstA, 'sirain')]);

  // Scan also absorbs "para" for infinitives
  const rScan = P.scanNextWorkMatch(altsA, dstA, [], [], { srcSyn: srcA, srcIdx: posA, syn: srcA[posA] });
  assert.deepStrictEqual(rScan.idxs, [idx(dstA, 'para'), idx(dstA, 'sirain')]);

  // Finite verb does NOT absorb "para"
  const srcC = T.parseVerse('συνέτριψαν<WG4937><WTV-AAI-3P>', 1);
  const rC = P.predictWorkLink(altsA, dstA, [], idx(dstA, 'sila'), { srcSyn: srcC, srcIdx: 0, syn: srcC[0] });
  assert.ok(!rC.idxs.includes(idx(dstA, 'para')));
}

// 54. Tighten raw substring matching: 4-char Tagalog affix overlap ("ahan") must not match unrelated words (Genesis 19:11)
{
  const src = T.parseVerse('ἐπάταξαν<WG3960><WTV-AAI-3P>', 1);
  const dst = T.parseVerse('At ang mga kalalakihang nasa harap ng pintuan ng bahay ay hinampas nila ng pagkabulag, mula sa bata hanggang sa matanda; at nanghina sila sa paghahanap ng pinto.', 1);
  const alts = [
    { translation: 'parusahan Niya', words: ['parusahan', 'niya'], occurrences: 1, linked: 1 },
    { translation: 'pagtaga', words: ['pagtaga'], occurrences: 1, linked: 1 },
    { translation: 'pinatay', words: ['pinatay'], occurrences: 1, linked: 1 },
  ];
  const bahayIdx = idx(dst, 'bahay');
  const pairs = [{ a: [0], b: dst.map((s, i) => (s.kind === 'word' && i <= bahayIdx ? i : -1)).filter(i => i >= 0) }];
  const r = P.predictWorkLink(alts, dst, pairs, bahayIdx, { srcSyn: src, srcIdx: 0, syn: src[0] });
  assert.ok(!r.idxs.includes(idx(dst, 'paghahanap')));
  assert.strictEqual(r.source, 'next');
}

// 55. Longer overlapping multi-word TM chip & AMB syntagm extension absorb "na lalake" (Genesis 19:12)
{
  const src = T.parseVerse('ἢ<WG2228> υἱοὶ<WG5207><WTN-NPM>', 1);
  const dst = T.parseVerse('Mayroon ka ba ritong mga manugang na lalake, o mga anak na lalake, o mga anak na babae?', 1);
  const alts = [
    { translation: 'anak na Lalake', words: ['anak', 'na', 'lalake'], occurrences: 231, linked: 221 },
    { translation: 'mga anak', words: ['mga', 'anak'], occurrences: 46, linked: 43 },
    { translation: 'mga anak na Lalake', words: ['mga', 'anak', 'na', 'lalake'], occurrences: 11, linked: 3 },
  ];
  const oIdx = idx(dst, 'o');
  const pos = src.findIndex(s => s.kind === 'word' && s.text === 'υἱοὶ');
  const r1 = P.predictWorkLink(alts, dst, [{ a: [0], b: [oIdx] }], oIdx, { srcSyn: src, srcIdx: pos, syn: src[pos] });
  assert.deepStrictEqual(r1.idxs.map(i => dst[i].text.toLowerCase()), ['mga', 'anak', 'na', 'lalake']);

  // Even without "mga anak na Lalake" in TM, upgradeToAmbSyntagm extends [mga, anak] -> [mga, anak, na, lalake]
  const altsShort = [
    { translation: 'mga anak', words: ['mga', 'anak'], occurrences: 46, linked: 43 },
  ];
  const r2 = P.predictWorkLink(altsShort, dst, [{ a: [0], b: [oIdx] }], oIdx, { srcSyn: src, srcIdx: pos, syn: src[pos] });
  assert.deepStrictEqual(r2.idxs.map(i => dst[i].text.toLowerCase()), ['mga', 'anak', 'na', 'lalake']);
}

// 56. Genesis 19:21 — εἶπεν αὐτῷ ("At sinabi niya sa kanya"):
//     Exact 2-word TM match "sinabi Niya" -> [sinabi, niya] must NOT have "niya"
//     trimmed by lookahead when the next Greek word (αὐτῷ / G846) has a single-word
//     function-word chip ("niya") sitting closer than its dative phrase ("sa kanya").
{
  const src = T.parseVerse('Καὶ<WG2532><WTCONJ> εἶπεν<WG2036><WTVAI3S> αὐτῷ,<WG846><WTRPDMS>', 1);
  const dst = T.parseVerse('At sinabi niya sa kanya, "Tignan mo."', 1);
  const pos0 = src.findIndex(s => s.kind === 'word' && s.text === 'εἶπεν');
  const pos1 = src.findIndex(s => s.kind === 'word' && s.text === 'αὐτῷ');
  const pairs = [{ a: [0], b: [idx(dst, 'At')] }];
  const batch = [
    {
      alts: [
        { words: ['sinabi'], count: 369 },
        { words: ['sinabi', 'Niya'], count: 167 },
        { words: ['ay', 'sinabi', 'Niya'], count: 94 },
      ],
      srcCtx: { srcSyn: src, srcIdx: pos0, syn: src[pos0] },
    },
    {
      alts: [
        { words: ['niya'], count: 200 },
        { words: ['sa', 'kanya'], count: 150 },
      ],
      srcCtx: { srcSyn: src, srcIdx: pos1, syn: src[pos1] },
    },
  ];
  const res = P.predictWorkLinkBatch(batch, dst, pairs, idx(dst, 'At'));
  assert.strictEqual(res.source, 'memory');
  assert.deepStrictEqual(res.idxs, [idx(dst, 'sinabi'), idx(dst, 'niya')]);
}

// 57. Genesis 22:8 — shared 5+ char Tagalog prefix ("magpa-" in "magpapakita" vs
//     "magpatuloy") must NOT trigger a false-positive substring match across the verse;
//     ASP should fall back to the next unlinked AWT word instead.
{
  const src = T.parseVerse('Εἶπε<WG2036> δὲ<WG1161> Ἁβραάμ,<WG11> ὁ<WG3588> Θεὸς<WG2316> ὄψεται<WG3708><WTVFMI3S> ἑαυτῷ<WG1438> πρόβατον<WG4263>', 1);
  const dst = T.parseVerse('At sinabi ni Abraham, "Ang Diyos ang maglalabas para sa sarili Niya ng tupa para sa buong handog na susunugin, anak." At nang magpatuloy silang dalawa nang magkasama,', 1);
  const diyosIdx = idx(dst, 'Diyos');
  const pairs = [{
    a: [0, 1, 2, 3, 4],
    b: dst.map((s, i) => (s.kind === 'word' && i <= diyosIdx ? i : -1)).filter(i => i >= 0),
  }];
  const pos = src.findIndex(s => s.kind === 'word' && s.text === 'ὄψεται');
  const alts = [
    { translation: 'niyo makikita', words: ['niyo', 'makikita'], occurrences: 3, linked: 3 },
    { translation: 'ay makakakita', words: ['ay', 'makakakita'], occurrences: 2, linked: 2 },
    { translation: 'makikita', words: ['makikita'], occurrences: 2, linked: 2 },
    { translation: 'nakita', words: ['nakita'], occurrences: 2, linked: 2 },
    { translation: 'akong magpapakita', words: ['akong', 'magpapakita'], occurrences: 1, linked: 1 },
    { translation: 'ang bahala', words: ['ang', 'bahala'], occurrences: 1, linked: 1 },
    { translation: 'ang dumating', words: ['ang', 'dumating'], occurrences: 1, linked: 1 },
  ];
  const r = P.predictWorkLink(alts, dst, pairs, diyosIdx, { srcSyn: src, srcIdx: pos, syn: src[pos] });
  assert.ok(!r.idxs.includes(idx(dst, 'magpatuloy')));
  assert.strictEqual(r.source, 'next');
  const nextAngIdx = dst.findIndex((s, i) => i > diyosIdx && s.kind === 'word' && s.text.toLowerCase() === 'ang');
  assert.deepStrictEqual(r.idxs, [nextAngIdx]);

  // Also verify chained / hyphenated Tagalog prefixes ("nakapag-", "mag-") do not falsely match
  const dst2 = T.parseVerse('tumakbo siya at nakapaglakad at mag-anak', 1);
  const alts2 = [
    { translation: 'nakapagsalita', words: ['nakapagsalita'], occurrences: 1, linked: 1 },
    { translation: 'mag-asawa', words: ['mag-asawa'], occurrences: 1, linked: 1 },
  ];
  const r2 = P.predictWorkLink(alts2, dst2, [], -1);
  assert.strictEqual(r2.source, 'next');
  assert.deepStrictEqual(r2.idxs, [idx(dst2, 'tumakbo')]);
}

console.log('predict tests passed (57 cases)');
