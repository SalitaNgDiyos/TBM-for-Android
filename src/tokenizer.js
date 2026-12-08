// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Port of The Bible Maker's verse parser (onttokenizer.pas + ontparser.pas).
// Word links (pare_pares, <par a="1,3" b="4">) count EVERY piece of a verse:
// words, spaces, punctuation and tags. Strong's tags (<WG…>, <WH…>) after a
// word and morphology tags (<WT…>) join the piece before them; a footnote
// <RF>…<Rf>, a heading <TS>…<Ts> and <NB>/<ST> blocks are one piece each.
// The phone must cut a verse exactly like the desktop, or links point at the
// wrong words.
(function (root) {
  'use strict';

  const BASE_PUNCT = [0x22, 0x2e, 0x2c, 0x3b, 0x3a, 0x21, 0x3f, 0x28, 0x29, 183, 903, 8220, 8221];
  const PUNCT = {
    1: new Set(BASE_PUNCT),
    2: new Set([...BASE_PUNCT, 0x5b, 0x5d, 1470, 1472, 1475]),
    3: new Set([...BASE_PUNCT, 0x5b, 0x5d, 1470, 1472, 1475, 8216, 8217]),
  };
  const isSpace = cp => cp === 0x20 || cp === 0x09 || cp === 0x7c; // space, tab, |

  function normalizeVersion(v) {
    v = Number(v);
    return v === 1 || v === 2 || v === 3 ? v : 1;
  }

  // Raw tokens, as TONTTokenizerV1..V3.ReadSyntagm returns them.
  function* rawTokens(text, version) {
    const punct = PUNCT[version];
    const single = version >= 2; // V2/V3 read one punctuation mark per token
    let s = text || '';
    if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
    let i = 0;
    const n = s.length;
    const cpAt = j => s.codePointAt(j);
    const step = j => (cpAt(j) > 0xffff ? 2 : 1);
    while (i < n) {
      const cp = cpAt(i);
      const start = i;
      if (cp === 0x3c) { // '<' tag, up to and including '>'
        const gt = s.indexOf('>', i);
        i = gt < 0 ? n : gt + 1;
        yield { kind: 'tag', value: s.slice(start, i) };
      } else if (isSpace(cp)) {
        while (i < n && isSpace(s.charCodeAt(i))) i++;
        yield { kind: 'space', value: s.slice(start, i) };
      } else if (punct.has(cp)) {
        if (single) i += step(i);
        else while (i < n && punct.has(cpAt(i))) i += step(i);
        yield { kind: 'punct', value: s.slice(start, i) };
      } else {
        if (cp === 0x2d) i++; // a word may start with '-'
        while (i < n) {
          const c = cpAt(i);
          if (isSpace(c) || c === 0x3c || c === 0x2d || punct.has(c)) break;
          i += step(i);
        }
        yield { kind: 'word', value: s.slice(start, i) };
      }
    }
  }

  const isRFOpening = t => /^<\s*RF(\s[^>]*)?\s*>$/.test(t);
  const isRFClosing = t => /^<\s*Rf\s*>$/.test(t);

  // Syntagms, as TONTParser.ParseLine builds them. Each item:
  // { kind: 'word'|'punct'|'space'|'tag'|'meta', text, raw, italic }
  function parseVerse(text, version) {
    version = normalizeVersion(version);
    const it = rawTokens(text, version);
    const out = [];
    let cur = null;
    let italic = false;
    const readUntil = (first, endTag, closingTest) => {
      let value = first;
      for (let r = it.next(); !r.done; r = it.next()) {
        value += r.value.value;
        if (closingTest ? (r.value.kind === 'tag' && closingTest(r.value.value)) : r.value.value === endTag) break;
      }
      return value;
    };
    for (let r = it.next(); !r.done; r = it.next()) {
      let { kind, value } = r.value;
      if (kind === 'tag') {
        if (isRFOpening(value)) {
          value = readUntil(value, null, isRFClosing);
          kind = 'meta';
        } else if (value.startsWith('<TS')) {
          value = readUntil(value, '<Ts>');
          kind = 'meta';
        } else if (value.startsWith('<NB')) {
          value = readUntil(value, '<Nb>');
          kind = 'meta';
        } else if (value.startsWith('<ST')) {
          value = readUntil(value, '<St>');
          kind = 'meta';
        } else if (/^<w[gh]/i.test(value) && cur && cur.kind === 'word') {
          cur.raw += value;
          continue;
        } else if (value.startsWith('<WT') && cur) {
          cur.raw += value;
          continue;
        } else if (value.startsWith('<font color') || value === '</font>' ||
                   value === '<sup>' || value === '</sup>') {
          // stays a tag piece
        } else if (value === '<FI>' || value === '<Fi>') {
          italic = value === '<FI>';
        } else {
          kind = 'meta';
        }
      } else if (kind === 'space' && value === '|') {
        if (cur) cur.raw += value;
        continue;
      }
      cur = { kind, text: value, raw: value, italic };
      out.push(cur);
    }
    return out;
  }

  // Pieces the desktop lets you link (TVerse IsAssociationUnit).
  const isLinkable = s => s && (s.kind === 'word' || s.kind === 'punct');

  function parsePairs(xml) {
    const out = [];
    const re = /<par\s+([^>]*)>/gi;
    let m;
    while ((m = re.exec(xml || '')) !== null) {
      const attr = name => {
        const a = new RegExp('\\b' + name + '="([^"]*)"').exec(m[1]);
        return a ? a[1].split(',').map(x => parseInt(x, 10)).filter(Number.isFinite) : [];
      };
      const a = attr('a');
      const b = attr('b');
      if (a.length && b.length) out.push({ a, b });
    }
    return out;
  }

  function serializePairs(pairs) {
    return pairs.map(p => `<par a="${p.a.join(',')}" b="${p.b.join(',')}">`).join('');
  }

  // After the Work Text is edited, its pieces move. Keep each link on the same
  // word: match the old and new linkable pieces in order (longest common
  // subsequence) and renumber. A link whose words were all deleted is dropped.
  function remapAfterEdit(oldSyntagms, newSyntagms, pairs) {
    const oi = [], ni = [];
    oldSyntagms.forEach((s, i) => { if (isLinkable(s)) oi.push(i); });
    newSyntagms.forEach((s, i) => { if (isLinkable(s)) ni.push(i); });
    const n = oi.length, m = ni.length;
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let x = n - 1; x >= 0; x--) {
      for (let y = m - 1; y >= 0; y--) {
        L[x][y] = oldSyntagms[oi[x]].text === newSyntagms[ni[y]].text
          ? L[x + 1][y + 1] + 1
          : Math.max(L[x + 1][y], L[x][y + 1]);
      }
    }
    const map = new Map();
    for (let x = 0, y = 0; x < n && y < m;) {
      if (oldSyntagms[oi[x]].text === newSyntagms[ni[y]].text) { map.set(oi[x], ni[y]); x++; y++; }
      else if (L[x + 1][y] >= L[x][y + 1]) x++;
      else y++;
    }
    const out = [];
    for (const p of pairs) {
      const b = p.b.map(i => map.get(i)).filter(i => i !== undefined);
      if (b.length) out.push({ a: p.a.slice(), b });
    }
    return out;
  }

  const api = { parseVerse, parsePairs, serializePairs, remapAfterEdit, isLinkable, normalizeVersion };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TbmTokenizer = api;
})(typeof window !== 'undefined' ? window : globalThis);
