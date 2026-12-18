// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Predicts the active Work Text word(s) to auto-select for the current unlinked
// Source word:
//   1. Full unlinked match from Translation Memory (contiguous run first, then
//      close non-contiguous match), in TM frequency order.
//   2. Partial unlinked match from multi-word Translation Memory hits (choosing
//      the best unlinked sub-run or word from any multi-word TM entry), in TM
//      frequency order.
//   3. Fallback: the next unlinked non-italic word in the active Work Text
//      after the last linked Work Text word (wrapping around).
(function (root) {
  'use strict';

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

  function pickNearestRun(runs, after) {
    return runs.find(r => r[0] > after) || runs[0];
  }

  // Find all `words` (lowercase strings) among UNLINKED non-italic Work Text words.
  // Prefers contiguous unlinked runs (nearest after `afterIdx`, wrapping around),
  // else individual unlinked words within a close window (e.g., enclitic inserted
  // between words of a phrase).
  function findUnlinkedWords(words, dstSyn, linked, afterIdx) {
    if (!words || !words.length) return [];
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
    if (runs.length) return pickNearestRun(runs, after);

    if (words.length < 2) return [];

    // Close non-contiguous full match (allows up to 2 intervening words).
    const maxSpan = words.length + 2;
    const posOf = new Map();
    ws.forEach((j, pos) => posOf.set(j, pos));
    const out = [];
    const used = new Set();
    for (const w of words) {
      let j = ws.find(idx => idx > after && !linked.has(idx) && !used.has(idx) && low(idx) === w);
      if (j === undefined) {
        j = ws.find(idx => !linked.has(idx) && !used.has(idx) && low(idx) === w);
      }
      if (j === undefined) return [];
      used.add(j);
      out.push(j);
    }
    const positions = out.map(j => posOf.get(j));
    const span = Math.max(...positions) - Math.min(...positions) + 1;
    if (span > maxSpan) return [];
    return out.sort((a, b) => a - b);
  }

  // For a multi-word TM entry whose full phrase is not unlinked in the verse,
  // find the best unlinked sub-run or individual word hit from `words`:
  //   1. Longest contiguous unlinked sub-run (most matched words),
  //   2. On tie, highest total character length (prefers content words over short particles),
  //   3. On tie, nearest after `afterIdx` (wrapping around).
  function findPartialUnlinkedWords(words, dstSyn, linked, afterIdx) {
    if (!words || words.length < 2) return [];
    const ws = linkableWorkIdxs(dstSyn);
    if (!ws.length) return [];
    const low = j => (dstSyn[j].text || '').toLowerCase();
    const after = typeof afterIdx === 'number' ? afterIdx : -1;

    let best = [];
    let bestWordCount = 0;
    let bestCharLen = 0;
    let bestAfter = false;

    for (let len = words.length - 1; len >= 1; len--) {
      if (len < bestWordCount) break;
      for (let start = 0; start + len <= words.length; start++) {
        const sub = words.slice(start, start + len);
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
        const picked = pickNearestRun(runs, after);
        const isAfter = picked[0] > after;
        const better =
          len > bestWordCount ||
          (len === bestWordCount && charLen > bestCharLen) ||
          (len === bestWordCount && charLen === bestCharLen && isAfter && !bestAfter) ||
          (len === bestWordCount && charLen === bestCharLen && isAfter === bestAfter && best.length && picked[0] < best[0]);
        if (better) {
          best = picked;
          bestWordCount = len;
          bestCharLen = charLen;
          bestAfter = isAfter;
        }
      }
    }
    return best;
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

  function predictWorkLink(alts, dstSyn, pairs, lastDstIdx) {
    const linked = linkedWorkSet(pairs);
    const list = alts || [];

    // 1. Full unlinked match from TM (frequency order)
    for (const a of list) {
      const words = (a && a.words) || [];
      if (!words.length) continue;
      const found = findUnlinkedWords(words, dstSyn, linked, lastDstIdx);
      if (found.length) return { idxs: found, source: 'memory', alt: a, partial: false };
    }

    // 2. Partial unlinked match from any multi-word TM hit (frequency order)
    for (const a of list) {
      const words = (a && a.words) || [];
      if (words.length < 2) continue;
      const found = findPartialUnlinkedWords(words, dstSyn, linked, lastDstIdx);
      if (found.length) return { idxs: found, source: 'memory', alt: a, partial: true };
    }

    // 3. Fallback: next unlinked non-italic word in active Work Text
    const next = nextUnlinkedWork(dstSyn, linked, lastDstIdx);
    if (next >= 0) return { idxs: [next], source: 'next', alt: null, partial: false };
    return { idxs: [], source: 'none', alt: null, partial: false };
  }

  const api = { findUnlinkedWords, findPartialUnlinkedWords, nextUnlinkedWork, predictWorkLink };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TbmPredict = api;
})(typeof window !== 'undefined' ? window : globalThis);
