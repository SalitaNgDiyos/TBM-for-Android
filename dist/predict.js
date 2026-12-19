// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Predicts the active Work Text word(s) to auto-select for the current unlinked
// Source word:
//   1. Full exact unlinked sequence match from Translation Memory (strict
//      contiguous word order), in TM frequency order.
//   2. Partial exact unlinked match from multi-word Translation Memory hits
//      (longest contiguous unlinked sub-run, then longer content word, then
//      nearest after the last linked Work Text word), in TM frequency order.
//   3. Root-word / morphological match between Translation Memory words and
//      unlinked active Work Text words (supporting Tagalog prefixes, infixes,
//      suffixes, CV reduplication, and English inflections), in TM frequency
//      order.
//   4. Fallback: the next unlinked non-italic word in the active Work Text
//      after the last linked Work Text word (wrapping around).
(function (root) {
  'use strict';

  const TAGALOG_PREFIXES = [
    'nakapag', 'makapag', 'ipagpa', 'ipinag', 'pinag', 'nagpa', 'magpa', 'pagpa',
    'ipina', 'mapag', 'napag', 'nakiki', 'makiki', 'pakiki', 'ipag', 'pina',
    'naka', 'maka', 'paka', 'naki', 'maki', 'paki', 'nang', 'mang', 'pang',
    'nag', 'mag', 'pag', 'ipa', 'ika', 'ina', 'ka', 'na', 'ma', 'pa', 'ni', 'um', 'in', 'i',
  ];

  const TAGALOG_SUFFIXES = ['han', 'hin', 'an', 'in'];

  // Tagalog particles, linkers, pronouns, and common function words that must
  // never match standalone as a partial leftover from a multi-word TM entry
  // or via root/substring affinity. (They still match normally in Tier 1 exact
  // full-entry matches such as a single-word TM chip for an article or pronoun.)
  const FUNCTION_WORDS = new Set([
    // Tagalog markers, particles, linkers, conjunctions, negators
    'ang', 'sa', 'mga', 'ng', 'na', 'ay', 'ni', 'si', 'kay', 'nang', 'at', 'o',
    'kung', 'pero', 'ngunit', 'subalit', 'dahil', 'upang', 'para', 'hindi', 'huwag',
    'din', 'rin', 'daw', 'raw', 'pa', 'ba', 'po', 'man', 'lamang', 'lang',
    'may', 'mayroon', 'wala',
    // Tagalog pronouns & demonstratives
    'ako', 'ikaw', 'ka', 'siya', 'kami', 'tayo', 'kayo', 'sila',
    'ko', 'mo', 'niya', 'namin', 'natin', 'ninyo', 'nila',
    // Possessive/oblique pronouns (kanila/kanilang, kanya/kanyang, akin/aking, etc.)
    // are intentionally excluded so -ng linker root matching works on them.
    'ito', 'iyan', 'iyon', 'dito', 'diyan', 'doon', 'nito', 'niyan', 'niyon',
    // Common English function words / pronouns
    'the', 'and', 'of', 'to', 'in', 'a', 'an', 'is', 'are', 'was', 'were', 'be',
    'he', 'she', 'it', 'they', 'we', 'you', 'his', 'her', 'its', 'their', 'our', 'your',
    'that', 'this', 'for', 'with', 'from', 'by', 'on', 'as', 'not', 'but', 'or',
  ]);

  function isFunctionWord(w) {
    const clean = (w || '').toLowerCase().replace(/^['’\-]+|['’\-]+$/g, '');
    return !clean || FUNCTION_WORDS.has(clean);
  }

  function normWord(w) {
    return (w || '').toLowerCase();
  }

  function normWords(words) {
    return (words || []).map(normWord);
  }

  // Length of the longest contiguous common substring between two lowercase words.
  function longestCommonSubstrLen(a, b) {
    if (!a || !b || a.length < 4 || b.length < 4) return 0;
    let best = 0;
    const prev = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
      let prevDiag = 0;
      for (let j = 1; j <= b.length; j++) {
        const tmp = prev[j];
        if (a[i - 1] === b[j - 1]) {
          prev[j] = prevDiag + 1;
          if (prev[j] > best) best = prev[j];
        } else {
          prev[j] = 0;
        }
        prevDiag = tmp;
      }
    }
    return best;
  }

  const VOWELS = 'aeiou';

  function isVowel(ch) {
    return ch.length === 1 && VOWELS.indexOf(ch) >= 0;
  }

  function stripReduplication(w) {
    // Full CV reduplication at start: "sasabi" -> "sabi", "kikita" -> "kita"
    if (w.length >= 5 && !isVowel(w[0]) && isVowel(w[1]) && w[0] === w[2] && w[1] === w[3]) {
      return w.slice(2);
    }
    // Vowel reduplication at start: "aalis" -> "alis", "iibig" -> "ibig"
    if (w.length >= 4 && isVowel(w[0]) && w[0] === w[1]) {
      return w.slice(1);
    }
    return '';
  }

  function stripTagalogInfix(w) {
    // -in- or -um- after initial consonant: "sinabi" -> "sabi", "lumakad" -> "lakad"
    if (w.length >= 5 && !isVowel(w[0])) {
      const inf = w.slice(1, 3);
      if (inf === 'in' || inf === 'um') {
        const stem = w[0] + w.slice(3);
        if (stem.length >= 3) return stem;
      }
    }
    return '';
  }

  // Extract candidate root words / stems for a lowercase word (len >= 4).
  // Short words (< 4 chars) only match via exact Tiers 1-2 to avoid false hits
  // on particles like "ang", "mga", "sa", "ng", "the", "and".
  function extractRoots(word) {
    const clean = (word || '').toLowerCase().replace(/^['’\-]+|['’\-]+$/g, '');
    const roots = new Set();
    if (clean.length < 4) return roots;

    const queue = [];
    const enqueue = s => {
      if (!s || s.length < 3 || roots.has(s)) return;
      roots.add(s);
      queue.push(s);
    };

    // Hyphenated Tagalog forms: "pag-ibig" -> "ibig", "araw-araw" -> "araw"
    if (clean.includes('-')) {
      const parts = clean.split('-').filter(Boolean);
      for (const p of parts) {
        if (p.length >= 4) enqueue(p);
      }
    }
    enqueue(clean);

    // Strip Tagalog "-ng" linker after a vowel: "haring" -> "hari", "lupang" -> "lupa"
    if (clean.length >= 5 && clean.endsWith('ng') && isVowel(clean[clean.length - 3])) {
      enqueue(clean.slice(0, -2));
    }

    // BFS up to a small cap for Tagalog prefixes, infixes, reduplication, suffixes
    let head = 0;
    while (head < queue.length && roots.size < 24) {
      const cur = queue[head++];

      const noRedup = stripReduplication(cur);
      if (noRedup && noRedup.length >= 3) enqueue(noRedup);

      const noInf = stripTagalogInfix(cur);
      if (noInf && noInf.length >= 3) {
        enqueue(noInf);
        const r2 = stripReduplication(noInf);
        if (r2 && r2.length >= 3) enqueue(r2);
      }

      for (const pre of TAGALOG_PREFIXES) {
        if (cur.length - pre.length >= 3 && cur.startsWith(pre)) {
          const rest = cur.slice(pre.length);
          enqueue(rest);
          if (rest.startsWith('r') && rest.length >= 4) enqueue('d' + rest.slice(1));
        }
      }

      for (const suf of TAGALOG_SUFFIXES) {
        if (cur.length - suf.length >= 3 && cur.endsWith(suf)) {
          const stem = cur.slice(0, -suf.length);
          enqueue(stem);
          // Tagalog o/u and d/r alternation before suffix: "turuan" -> "turo", "luhuran" -> "luhod"
          if (stem.endsWith('u') && stem.length >= 4) enqueue(stem.slice(0, -1) + 'o');
          if (stem.endsWith('r') && stem.length >= 4) enqueue(stem.slice(0, -1) + 'd');
          const lastU = stem.lastIndexOf('u');
          if (lastU >= stem.length - 2 && lastU > 0 && stem.length >= 4) {
            const alt = stem.slice(0, lastU) + 'o' + stem.slice(lastU + 1);
            enqueue(alt);
            if (alt.endsWith('r')) enqueue(alt.slice(0, -1) + 'd');
          }
        }
      }
    }

    // Common English inflections (only on non-hyphenated words >= 4 chars)
    if (!clean.includes('-')) {
      if (clean.length >= 5 && clean.endsWith('ies')) enqueue(clean.slice(0, -3) + 'y');
      if (clean.length >= 5 && clean.endsWith('ied')) enqueue(clean.slice(0, -3) + 'y');
      if (clean.length >= 6 && clean.endsWith('ing')) {
        const stem = clean.slice(0, -3);
        enqueue(stem);
        enqueue(stem + 'e');
        if (stem.length >= 4 && stem[stem.length - 1] === stem[stem.length - 2]) enqueue(stem.slice(0, -1));
      }
      if (clean.length >= 5 && clean.endsWith('ed')) {
        const stem = clean.slice(0, -2);
        enqueue(stem);
        enqueue(stem + 'e');
        if (stem.length >= 4 && stem[stem.length - 1] === stem[stem.length - 2]) enqueue(stem.slice(0, -1));
      }
      if (clean.length >= 5 && clean.endsWith('es')) enqueue(clean.slice(0, -2));
      if (clean.length >= 4 && clean.endsWith('s') && !clean.endsWith('ss')) enqueue(clean.slice(0, -1));
      if (clean.length >= 6 && clean.endsWith('ly')) enqueue(clean.slice(0, -2));
      if (clean.length >= 7 && clean.endsWith('ness')) enqueue(clean.slice(0, -4));
    }

    return roots;
  }

  // Returns the longest shared root length (>= 3) between two root sets, or 0.
  function sharedRootScore(rootsA, rootsB) {
    if (!rootsA.size || !rootsB.size) return 0;
    let best = 0;
    for (const r of rootsA) {
      if (r.length > best && rootsB.has(r)) best = r.length;
    }
    return best;
  }

  // Combined score comparing a TM word against a Work Text word:
  //   - Exact morphological root match (>= 3 chars) scores 100 + rootLen
  //   - Raw sequential substring match (>= 4 chars) scores 40 + substrLen
  // Particles never match via roots or substrings.
  function wordAffinityScore(tmWord, tmRoots, dstWord, dstRoots) {
    if (isFunctionWord(tmWord) || isFunctionWord(dstWord)) return 0;
    const rootLen = sharedRootScore(tmRoots, dstRoots);
    if (rootLen >= 3) return 100 + rootLen;
    const cleanTm = (tmWord || '').toLowerCase().replace(/^['’\-]+|['’\-]+$/g, '');
    const cleanDst = (dstWord || '').toLowerCase().replace(/^['’\-]+|['’\-]+$/g, '');
    const subLen = longestCommonSubstrLen(cleanTm, cleanDst);
    if (subLen >= 4) return 40 + subLen;
    return 0;
  }

  function linkedWorkSet(pairs) {
    const sb = new Set();
    for (const p of pairs || []) {
      for (const j of p.b || []) sb.add(j);
    }
    return sb;
  }

  function linkableWorkIdxs(dstSyn) {
    const ws = [];
    for (let j = 0; j < (dstSyn || []).length; j++) {
      const s = dstSyn[j];
      if (s && s.kind === 'word' && !s.italic) ws.push(j);
    }
    return ws;
  }

  // Word-slot position of token index `idx` within linkable word list `ws`.
  function wordSlotPos(ws, idx) {
    if (idx < 0 || !ws.length) return -1;
    const exact = ws.indexOf(idx);
    if (exact >= 0) return exact;
    for (let k = 0; k < ws.length; k++) {
      if (ws[k] >= idx) return k;
    }
    return ws.length - 1;
  }

  // Returns true if `candStart` is strictly closer in word-slot proximity to
  // `after` (the previously linked AWT word) than `bestStart`.
  // Equal-distance ties prefer the forward word (> lastPos).
  // When `after < 0` (nothing linked yet), prefers earlier words left-to-right.
  function isCloserByProximity(candStart, bestStart, ws, after) {
    if (after < 0) return candStart < bestStart;
    const lastPos = wordSlotPos(ws, after);
    const cPos = wordSlotPos(ws, candStart);
    const bPos = wordSlotPos(ws, bestStart);
    const cDist = Math.abs(cPos - lastPos);
    const bDist = Math.abs(bPos - lastPos);
    if (cDist !== bDist) return cDist < bDist;
    const cAfter = cPos > lastPos;
    const bAfter = bPos > lastPos;
    if (cAfter !== bAfter) return cAfter;
    return cPos < bPos;
  }

  function pickNearestRun(runs, after, ws) {
    if (!runs.length) return [];
    let best = runs[0];
    for (let i = 1; i < runs.length; i++) {
      if (isCloserByProximity(runs[i][0], best[0], ws, after)) best = runs[i];
    }
    return best;
  }

  // Find `words` (lowercase strings) as an EXACT contiguous unlinked sequence
  // in the active Work Text (nearest after `afterIdx`, wrapping around).
  function findUnlinkedWords(words, dstSyn, linked, afterIdx) {
    words = normWords(words);
    if (!words.length) return [];
    const ws = linkableWorkIdxs(dstSyn);
    if (!ws.length) return [];
    const low = j => (dstSyn[j].text || '').toLowerCase();
    const after = typeof afterIdx === 'number' ? afterIdx : -1;

    const runs = [];
    for (let k = 0; k + words.length <= ws.length; k++) {
      let ok = true;
      for (let x = 0; x < words.length; x++) {
        const j = ws[k + x];
        if (linked.has(j) || low(j) !== words[x]) { ok = false; break; }
      }
      if (ok) runs.push(ws.slice(k, k + words.length));
    }
    return runs.length ? pickNearestRun(runs, after, ws) : [];
  }

  // For a multi-word TM entry whose full phrase is not unlinked in the verse,
  // find the best exact unlinked sub-run or individual word hit from `words`:
  //   1. Longest contiguous unlinked sub-run (most matched words),
  //   2. On tie, highest total character length (prefers content words over short particles),
  //   3. On tie, nearest after `afterIdx` (wrapping around).
  function findPartialUnlinkedWords(words, dstSyn, linked, afterIdx, minLen = 1) {
    words = normWords(words);
    if (words.length < 2) return [];
    const ws = linkableWorkIdxs(dstSyn);
    if (!ws.length) return [];
    const low = j => (dstSyn[j].text || '').toLowerCase();
    const after = typeof afterIdx === 'number' ? afterIdx : -1;

    let best = [];
    let bestWordCount = 0;
    let bestCharLen = 0;
    let bestAfter = false;

    const floor = Math.max(1, minLen);
    for (let len = words.length - 1; len >= floor; len--) {
      if (len < bestWordCount) break;
      for (let start = 0; start + len <= words.length; start++) {
        const sub = words.slice(start, start + len);
        // Never allow standalone Tagalog particles, pronouns, or function words
        // from a multi-word TM entry to match by themselves.
        if (sub.every(isFunctionWord)) continue;
        const charLen = sub.reduce((acc, w) => acc + w.length, 0);
        const runs = [];
        for (let k = 0; k + len <= ws.length; k++) {
          let ok = true;
          for (let x = 0; x < len; x++) {
            const j = ws[k + x];
            if (linked.has(j) || low(j) !== sub[x]) { ok = false; break; }
          }
          if (ok) runs.push(ws.slice(k, k + len));
        }
        if (!runs.length) continue;
        const picked = pickNearestRun(runs, after, ws);
        const better =
          len > bestWordCount ||
          (len === bestWordCount && charLen > bestCharLen) ||
          (len === bestWordCount && charLen === bestCharLen && (!best.length || isCloserByProximity(picked[0], best[0], ws, after)));
        if (better) {
          best = picked;
          bestWordCount = len;
          bestCharLen = charLen;
        }
      }
    }
    return best;
  }

  function findRootPhraseRun(words, dstSyn, linked, afterIdx, dstRootsMap) {
    words = normWords(words);
    if (words.length < 2) return [];
    const ws = linkableWorkIdxs(dstSyn);
    if (!ws.length) return [];
    const after = typeof afterIdx === 'number' ? afterIdx : -1;
    const low = j => (dstSyn[j].text || '').toLowerCase();
    const rootsOfDst = j => {
      if (dstRootsMap && dstRootsMap.has(j)) return dstRootsMap.get(j);
      const r = extractRoots(dstSyn[j].text);
      if (dstRootsMap) dstRootsMap.set(j, r);
      return r;
    };
    const tmRoots = words.map(w => extractRoots(w));
    const runs = [];
    for (let k = 0; k + words.length <= ws.length; k++) {
      let ok = true;
      let hasRootHit = false;
      for (let x = 0; x < words.length; x++) {
        const j = ws[k + x];
        if (linked.has(j)) { ok = false; break; }
        if (low(j) === words[x]) continue;
        if (sharedRootScore(tmRoots[x], rootsOfDst(j)) >= 3) {
          hasRootHit = true;
        } else {
          ok = false;
          break;
        }
      }
      if (ok && hasRootHit) runs.push(ws.slice(k, k + words.length));
    }
    return runs.length ? pickNearestRun(runs, after, ws) : [];
  }

  // Root-word matching between TM `words` and unlinked active Work Text words.
  function findRootUnlinkedWords(words, dstSyn, linked, afterIdx, dstRootsMap) {
    words = normWords(words);
    if (!words.length) return [];
    const phrase = findRootPhraseRun(words, dstSyn, linked, afterIdx, dstRootsMap);
    if (phrase.length) return phrase;
    const ws = linkableWorkIdxs(dstSyn);
    if (!ws.length) return [];
    const after = typeof afterIdx === 'number' ? afterIdx : -1;
    const rootsOfDst = j => {
      if (dstRootsMap && dstRootsMap.has(j)) return dstRootsMap.get(j);
      const r = extractRoots(dstSyn[j].text);
      if (dstRootsMap) dstRootsMap.set(j, r);
      return r;
    };
    const tmRoots = words.map(w => extractRoots(w));

    // Single unlinked word sharing the longest root with any TM word
    let bestIdx = -1;
    let bestScore = 0;
    let bestAfter = false;
    for (const j of ws) {
      if (linked.has(j)) continue;
      const dstWord = (dstSyn[j].text || '').toLowerCase();
      if (isFunctionWord(dstWord)) continue;
      const dRoots = rootsOfDst(j);
      let score = 0;
      for (let x = 0; x < words.length; x++) {
        const s = wordAffinityScore(words[x], tmRoots[x], dstWord, dRoots);
        if (s > score) score = s;
      }
      if (score <= 0) continue;
      const better =
        score > bestScore ||
        (score === bestScore && (bestIdx < 0 || isCloserByProximity(j, bestIdx, ws, after)));
      if (better) {
        bestIdx = j;
        bestScore = score;
      }
    }
    return bestIdx >= 0 ? [bestIdx] : [];
  }

  // Next unlinked non-italic word in the active Work Text after `afterIdx`,
  // wrapping around to the start of the verse.
  function nextUnlinkedWork(dstSyn, linked, afterIdx) {
    const ws = linkableWorkIdxs(dstSyn);
    const after = typeof afterIdx === 'number' ? afterIdx : -1;
    const forward = ws.find(j => j > after && !linked.has(j));
    if (forward !== undefined) return forward;
    const wrapped = ws.find(j => !linked.has(j));
    return wrapped !== undefined ? wrapped : -1;
  }

  // Given an already-matched unlinked anchor `anchorIdxs` for a TM entry `words`,
  // expand outward to immediately adjacent unlinked AWT words on BOTH the left
  // and right that match remaining unused words of that same TM entry
  // (case-insensitive exact match, or root/4+ char match for content words).
  // Example: TM "ay tinuli Niya" on "... saka niya tinuli ang ..." expands
  // anchor [tinuli] leftward to [niya, tinuli].
  function expandAdjacentTmWords(anchorIdxs, words, dstSyn, linked, ws, dstRootsMap) {
    if (!anchorIdxs || !anchorIdxs.length || !words || words.length <= anchorIdxs.length) {
      return anchorIdxs || [];
    }
    const tmWords = normWords(words);
    const low = j => (dstSyn[j].text || '').toLowerCase();
    const rootsOfDst = j => {
      if (dstRootsMap && dstRootsMap.has(j)) return dstRootsMap.get(j);
      const r = extractRoots(dstSyn[j].text);
      if (dstRootsMap) dstRootsMap.set(j, r);
      return r;
    };
    const tmRoots = tmWords.map(w => extractRoots(w));
    const used = new Array(tmWords.length).fill(false);

    // Mark TM words already consumed by the anchor
    for (const j of anchorIdxs) {
      const dw = low(j);
      let picked = -1;
      for (let x = 0; x < tmWords.length; x++) {
        if (!used[x] && tmWords[x] === dw) { picked = x; break; }
      }
      if (picked < 0) {
        const dRoots = rootsOfDst(j);
        let bestS = 0;
        for (let x = 0; x < tmWords.length; x++) {
          if (used[x]) continue;
          const s = wordAffinityScore(tmWords[x], tmRoots[x], dw, dRoots);
          if (s > bestS) { bestS = s; picked = x; }
        }
      }
      if (picked >= 0) used[picked] = true;
    }

    const tryConsume = j => {
      if (linked.has(j)) return false;
      const dw = low(j);
      // 1. Exact case-insensitive match against any unused TM word (includes particles/pronouns like "niya")
      for (let x = 0; x < tmWords.length; x++) {
        if (!used[x] && tmWords[x] === dw) {
          used[x] = true;
          return true;
        }
      }
      // 2. Root / 4+ sequential char match for non-function content words
      if (!isFunctionWord(dw)) {
        const dRoots = rootsOfDst(j);
        let picked = -1;
        let bestS = 0;
        for (let x = 0; x < tmWords.length; x++) {
          if (used[x]) continue;
          const s = wordAffinityScore(tmWords[x], tmRoots[x], dw, dRoots);
          if (s > bestS) { bestS = s; picked = x; }
        }
        if (picked >= 0) {
          used[picked] = true;
          return true;
        }
      }
      return false;
    };

    let leftPos = ws.indexOf(anchorIdxs[0]);
    let rightPos = ws.indexOf(anchorIdxs[anchorIdxs.length - 1]);
    if (leftPos < 0 || rightPos < 0) return anchorIdxs;

    let expanded = true;
    while (expanded) {
      expanded = false;
      if (leftPos > 0 && tryConsume(ws[leftPos - 1])) {
        leftPos--;
        expanded = true;
      }
      if (rightPos + 1 < ws.length && tryConsume(ws[rightPos + 1])) {
        rightPos++;
        expanded = true;
      }
    }
    return ws.slice(leftPos, rightPos + 1);
  }

  function isSupersetIdxs(a, b) {
    if (a.length <= b.length) return false;
    const setA = new Set(a);
    return b.every(j => setA.has(j));
  }

  // Evaluate all TM entries for a tier and choose the match closest in
  // bidirectional word-slot proximity to `after` (the previously linked AWT
  // word). When one candidate is a superset of another (e.g., [niya, tinuli]
  // vs [tinuli]), prefer the larger match that covers more words from TM.
  function pickClosestAcrossAlts(list, ws, after, minWords, finder, preferMoreOnOverlap = false) {
    let best = null;
    for (const a of list) {
      const words = normWords((a && a.words) || []);
      if (words.length < minWords) continue;
      const found = finder(words);
      if (!found.length) continue;
      if (!best) {
        best = { idxs: found, alt: a, wordsLen: words.length };
        continue;
      }
      if (preferMoreOnOverlap) {
        if (isSupersetIdxs(found, best.idxs)) {
          best = { idxs: found, alt: a, wordsLen: words.length };
          continue;
        }
        if (isSupersetIdxs(best.idxs, found)) continue;
      }
      if (isCloserByProximity(found[0], best.idxs[0], ws, after)) {
        best = { idxs: found, alt: a, wordsLen: words.length };
      } else if (found[0] === best.idxs[0] && preferMoreOnOverlap && found.length > best.idxs.length) {
        best = { idxs: found, alt: a, wordsLen: words.length };
      }
    }
    return best;
  }

  function predictWorkLink(alts, dstSyn, pairs, lastDstIdx) {
    const linked = linkedWorkSet(pairs);
    const list = alts || [];
    const ws = linkableWorkIdxs(dstSyn);
    const after = typeof lastDstIdx === 'number' ? lastDstIdx : -1;

    // 1. Multi-word full exact unlinked match from TM, closest to last linked AWT word
    const t1Multi = pickClosestAcrossAlts(list, ws, after, 2, words =>
      findUnlinkedWords(words, dstSyn, linked, after)
    );
    if (t1Multi) return { idxs: t1Multi.idxs, source: 'memory', alt: t1Multi.alt, partial: false, rootMatch: false };

    const dstRootsMap = new Map();

    // 2. Full multi-word contiguous root-word match (e.g., "ng hari" -> "ng haring")
    const t2 = pickClosestAcrossAlts(list, ws, after, 2, words =>
      findRootPhraseRun(words, dstSyn, linked, after, dstRootsMap)
    );
    if (t2) return { idxs: t2.idxs, source: 'memory', alt: t2.alt, partial: false, rootMatch: true };

    // 3. Multi-word (>= 2) partial exact unlinked sub-run containing a content word,
    //    expanded left/right to adjacent unlinked words from the same TM entry
    const t3 = pickClosestAcrossAlts(list, ws, after, 3, words =>
      expandAdjacentTmWords(
        findPartialUnlinkedWords(words, dstSyn, linked, after, 2),
        words, dstSyn, linked, ws, dstRootsMap
      ),
      true
    );
    if (t3) return { idxs: t3.idxs, source: 'memory', alt: t3.alt, partial: t3.wordsLen > t3.idxs.length, rootMatch: false };

    // 4. Single-word exact match AND root-word / 4+ sequential char match on content words:
    //    compare by proximity so a nearby content/root match (e.g., "kanilang" from "sa kanila")
    //    beats a distant single-word exact match (e.g., "kanya" at the end of the verse),
    //    and content/root matches always precede standalone function words.
    const t1Single = pickClosestAcrossAlts(list, ws, after, 1, words =>
      words.length === 1 ? findUnlinkedWords(words, dstSyn, linked, after) : []
    );
    const t4 = pickClosestAcrossAlts(list, ws, after, 1, words =>
      expandAdjacentTmWords(
        findRootUnlinkedWords(words, dstSyn, linked, after, dstRootsMap),
        words, dstSyn, linked, ws, dstRootsMap
      ),
      true
    );

    const t1IsFunc = t1Single && t1Single.idxs.every(j => isFunctionWord(dstSyn[j].text));
    if (t1Single && t4) {
      // Content/root match always precedes a standalone function word
      if (t1IsFunc) {
        return { idxs: t4.idxs, source: 'memory', alt: t4.alt, partial: t4.wordsLen > t4.idxs.length, rootMatch: true };
      }
      // Expanded multi-word match covering the same anchor wins
      if (t4.idxs.length > t1Single.idxs.length && isSupersetIdxs(t4.idxs, t1Single.idxs)) {
        return { idxs: t4.idxs, source: 'memory', alt: t4.alt, partial: t4.wordsLen > t4.idxs.length, rootMatch: true };
      }
      // Otherwise prefer whichever is closer in word-slot proximity to the last linked AWT word
      // (exact match wins on an exact tie or same starting position)
      if (isCloserByProximity(t4.idxs[0], t1Single.idxs[0], ws, after)) {
        return { idxs: t4.idxs, source: 'memory', alt: t4.alt, partial: t4.wordsLen > t4.idxs.length, rootMatch: true };
      }
      return { idxs: t1Single.idxs, source: 'memory', alt: t1Single.alt, partial: false, rootMatch: false };
    }
    if (t1Single && !t1IsFunc) {
      return { idxs: t1Single.idxs, source: 'memory', alt: t1Single.alt, partial: false, rootMatch: false };
    }
    if (t4) {
      return { idxs: t4.idxs, source: 'memory', alt: t4.alt, partial: t4.wordsLen > t4.idxs.length, rootMatch: true };
    }
    if (t1Single) {
      return { idxs: t1Single.idxs, source: 'memory', alt: t1Single.alt, partial: false, rootMatch: false };
    }

    // 5. Single-word partial exact match for short (< 4 char) non-function content words,
    //    expanded left/right to adjacent unlinked words from the same TM entry
    const t5 = pickClosestAcrossAlts(list, ws, after, 2, words =>
      expandAdjacentTmWords(
        findPartialUnlinkedWords(words, dstSyn, linked, after, 1),
        words, dstSyn, linked, ws, dstRootsMap
      ),
      true
    );
    if (t5) return { idxs: t5.idxs, source: 'memory', alt: t5.alt, partial: t5.wordsLen > t5.idxs.length, rootMatch: false };

    // 6. Fallback: next unlinked non-italic word in active Work Text
    const next = nextUnlinkedWork(dstSyn, linked, after);
    if (next >= 0) return { idxs: [next], source: 'next', alt: null, partial: false, rootMatch: false };
    return { idxs: [], source: 'none', alt: null, partial: false, rootMatch: false };
  }

  // Collect all distinct unlinked AWT matches across the verse from first word
  // to last for the manual Scan button inside the Link pill.
  function collectAllTmMatches(alts, dstSyn, linked) {
    const ws = linkableWorkIdxs(dstSyn);
    if (!ws.length) return [];
    const list = alts || [];
    const low = j => (dstSyn[j].text || '').toLowerCase();
    const dstRootsMap = new Map();
    const rootsOfDst = j => {
      if (dstRootsMap.has(j)) return dstRootsMap.get(j);
      const r = extractRoots(dstSyn[j].text);
      dstRootsMap.set(j, r);
      return r;
    };

    const byKey = new Map();
    const addMatch = (idxs, alt, partial, rootMatch) => {
      if (!idxs || !idxs.length) return;
      const key = idxs.join(',');
      if (!byKey.has(key)) byKey.set(key, { idxs, source: 'memory', alt, partial, rootMatch });
    };

    // 1. All full exact contiguous unlinked matches
    for (const a of list) {
      const words = normWords((a && a.words) || []);
      if (!words.length) continue;
      for (let k = 0; k + words.length <= ws.length; k++) {
        let ok = true;
        for (let x = 0; x < words.length; x++) {
          const j = ws[k + x];
          if (linked.has(j) || low(j) !== words[x]) { ok = false; break; }
        }
        if (ok) addMatch(ws.slice(k, k + words.length), a, false, false);
      }
    }

    // 2. All full multi-word contiguous root-word matches
    for (const a of list) {
      const words = normWords((a && a.words) || []);
      if (words.length < 2) continue;
      const tmRoots = words.map(w => extractRoots(w));
      for (let k = 0; k + words.length <= ws.length; k++) {
        let ok = true;
        let hasRootHit = false;
        for (let x = 0; x < words.length; x++) {
          const j = ws[k + x];
          if (linked.has(j)) { ok = false; break; }
          if (low(j) === words[x]) continue;
          if (sharedRootScore(tmRoots[x], rootsOfDst(j)) >= 3) hasRootHit = true;
          else { ok = false; break; }
        }
        if (ok && hasRootHit) addMatch(ws.slice(k, k + words.length), a, false, true);
      }
    }

    // 3. All root-word / 4+ sequential char matches on unlinked content words,
    //    expanded left/right to adjacent unlinked words from the same TM entry
    for (const a of list) {
      const words = normWords((a && a.words) || []);
      if (!words.length) continue;
      const tmRoots = words.map(w => extractRoots(w));
      for (const j of ws) {
        if (linked.has(j)) continue;
        const dstWord = low(j);
        if (isFunctionWord(dstWord)) continue;
        const dRoots = rootsOfDst(j);
        let hit = false;
        for (let x = 0; x < words.length; x++) {
          if (wordAffinityScore(words[x], tmRoots[x], dstWord, dRoots) > 0) { hit = true; break; }
        }
        if (hit) {
          const exp = expandAdjacentTmWords([j], words, dstSyn, linked, ws, dstRootsMap);
          addMatch(exp, a, words.length > exp.length, true);
        }
      }
    }

    return [...byKey.values()].sort((a, b) => a.idxs[0] - b.idxs[0] || a.idxs.length - b.idxs.length);
  }

  // Scan from the first word of the verse to the last (wrapping around) for the
  // next matching AWT word(s) — BOTH linked and unlinked — strictly after
  // `currentMarkIdxs`, so users can review or reconfirm already-linked words.
  // Falls back to stepping through all non-italic words first-to-last if no other TM match exists.
  function scanNextWorkMatch(alts, dstSyn, pairs, currentMarkIdxs) {
    // Empty set so linked AWT words are included alongside unlinked ones.
    const includeAll = new Set();
    const cur = (currentMarkIdxs || []).slice().sort((a, b) => a - b);
    const curKey = cur.join(',');
    const curStart = cur.length ? cur[0] : -1;

    const matches = collectAllTmMatches(alts, dstSyn, includeAll);
    if (matches.length) {
      const afterCur = matches.find(m => m.idxs[0] > curStart && m.idxs.join(',') !== curKey);
      if (afterCur) return afterCur;
      const wrapped = matches.find(m => m.idxs.join(',') !== curKey);
      if (wrapped) return wrapped;
    }

    // No other TM match available: step through all non-italic words first-to-last
    const next = nextUnlinkedWork(dstSyn, includeAll, curStart);
    if (next >= 0) return { idxs: [next], source: 'next', alt: null, partial: false, rootMatch: false };
    return { idxs: [], source: 'none', alt: null, partial: false, rootMatch: false };
  }

  const api = {
    extractRoots,
    findUnlinkedWords,
    findPartialUnlinkedWords,
    findRootUnlinkedWords,
    nextUnlinkedWork,
    predictWorkLink,
    scanNextWorkMatch,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TbmPredict = api;
})(typeof window !== 'undefined' ? window : globalThis);
