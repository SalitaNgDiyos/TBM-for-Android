// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Predicts the active Work Text word(s) to auto-select for the current unlinked
// Source word: first from Translation Memory (unlinked words only, preferring
// matches after the last linked Work Text word), else the next unlinked
// non-italic word in the active Work Text.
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

  // Find `words` (lowercase strings) among UNLINKED non-italic Work Text words.
  // Prefers contiguous unlinked runs (nearest after `afterIdx`, wrapping around),
  // else individual unlinked words (again preferring after `afterIdx`).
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
    if (runs.length) {
      return runs.find(r => r[0] > after) || runs[0];
    }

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
    return out;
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
    for (const a of alts || []) {
      const words = (a && a.words) || [];
      if (!words.length) continue;
      const found = findUnlinkedWords(words, dstSyn, linked, lastDstIdx);
      if (found.length) return { idxs: found, source: 'memory', alt: a };
    }
    const next = nextUnlinkedWork(dstSyn, linked, lastDstIdx);
    if (next >= 0) return { idxs: [next], source: 'next', alt: null };
    return { idxs: [], source: 'none', alt: null };
  }

  const api = { findUnlinkedWords, nextUnlinkedWork, predictWorkLink };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TbmPredict = api;
})(typeof window !== 'undefined' ? window : globalThis);
