// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
//
// Long tap copies the word under the finger: on the Link tab (Source, Work Text with Link
// off, the third panel), in the Chapter tab and in the Dig tab. Loaded after app.js.
'use strict';

async function copyWord(text) {
  const w = (text || '').trim();
  if (!w) return;
  let ok = false;
  try { await navigator.clipboard.writeText(w); ok = true; } catch (_) {}
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = w;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch (_) {}
  }
  if (navigator.vibrate) { try { navigator.vibrate(15); } catch (_) {} }
  toast(ok ? `Copied: ${w}` : 'Could not copy', 2500);
}

// The word at a point of the screen: a word piece of the Link tab, or the run of letters
// and digits (with an inner ' or -) under the finger.
function wordAtPoint(x, y, target) {
  const tok = target.closest && target.closest('.tok');
  if (tok) return tok.textContent;
  let node = null, off = 0;
  if (document.caretRangeFromPoint) {
    const r = document.caretRangeFromPoint(x, y);
    if (r) { node = r.startContainer; off = r.startOffset; }
  } else if (document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(x, y);
    if (p) { node = p.offsetNode; off = p.offset; }
  }
  if (!node || node.nodeType !== 3) return '';
  const t = node.textContent;
  const isW = ch => /[\p{L}\p{M}\p{N}]/u.test(ch);
  const joiner = ch => ch === "'" || ch === '’' || ch === '-';
  let s = Math.min(off, t.length), e = s;
  if (s > 0 && !isW(t[s] || '') && isW(t[s - 1])) { s--; e = s; }
  if (!isW(t[s] || '')) return '';
  while (s > 0 && (isW(t[s - 1]) || (joiner(t[s - 1]) && s > 1 && isW(t[s - 2])))) s--;
  while (e < t.length && (isW(t[e]) || (joiner(t[e]) && e + 1 < t.length && isW(t[e + 1])))) e++;
  return t.slice(s, e);
}

(function () {
  const zones = ['tabChapter', 'tabDig', 'thirdBody'].map(id => $(id));
  let timer = null, sx = 0, sy = 0, copiedAt = 0;
  const stop = () => { clearTimeout(timer); timer = null; };
  zones.forEach(z => {
    z.addEventListener('contextmenu', e => e.preventDefault());
    // the tap that ends a long press must not open the verse or follow a link
    z.addEventListener('click', e => { if (Date.now() - copiedAt < 1000) { e.stopPropagation(); e.preventDefault(); } }, true);
    z.addEventListener('pointerdown', e => {
      stop();
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest('button, a, input, select, textarea, .cmt-grip, .grip')) return;
      sx = e.clientX; sy = e.clientY;
      const target = e.target;
      timer = setTimeout(() => {
        timer = null;
        if (typeof pinching !== 'undefined' && pinching) return;
        const w = wordAtPoint(sx, sy, target);
        if (w) { copiedAt = Date.now(); copyWord(w); }
      }, 500);
    });
    z.addEventListener('pointermove', e => { if (timer && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) stop(); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(n => z.addEventListener(n, stop));
  });
})();
