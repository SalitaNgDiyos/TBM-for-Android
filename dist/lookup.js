// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Edmund P. Valdez
// "Go to verse" lookup: a port of the desktop's verse_lookup.pas (Ctrl+G).
// jn 3 16 | jn 3:16 | 1co 13:4 | ps 23 | jude 5 | 3 16 | 3 | :16
(function () {
  'use strict';
  const DATA = {"aliases": [["gn", 1], ["lv", 3], ["nm", 4], ["nb", 4], ["dt", 5], ["jsh", 6], ["jdg", 7], ["jg", 7], ["jgs", 7], ["rth", 8], ["1sm", 9], ["2sm", 10], ["1kgs", 11], ["1kg", 11], ["2kgs", 12], ["2kg", 12], ["1chr", 13], ["2chr", 14], ["ne", 16], ["est", 17], ["jb", 18], ["psm", 19], ["pss", 19], ["pslm", 19], ["psalm", 19], ["prv", 20], ["ec", 21], ["qoh", 21], ["sos", 22], ["sng", 22], ["ss", 22], ["cant", 22], ["canticles", 22], ["songofsongs", 22], ["isa", 23], ["jr", 24], ["la", 25], ["ezk", 26], ["dn", 27], ["hs", 28], ["jl", 29], ["obd", 31], ["jnh", 32], ["mc", 33], ["na", 34], ["zph", 36], ["zp", 36], ["hg", 37], ["zch", 38], ["zc", 38], ["ml", 39], ["mt", 40], ["mk", 41], ["mr", 41], ["mrk", 41], ["lk", 42], ["jn", 43], ["jhn", 43], ["ac", 44], ["rm", 45], ["1co", 46], ["2co", 47], ["ga", 48], ["ep", 49], ["php", 50], ["pp", 50], ["phl", 50], ["phil", 50], ["co", 51], ["1ts", 52], ["1th", 52], ["2ts", 53], ["2th", 53], ["1tm", 54], ["1ti", 54], ["2tm", 55], ["2ti", 55], ["tts", 56], ["tit", 56], ["phm", 57], ["phlm", 57], ["pm", 57], ["philem", 57], ["hb", 58], ["heb", 58], ["jas", 59], ["jm", 59], ["1pt", 60], ["1pe", 60], ["2pt", 61], ["2pe", 61], ["1jn", 62], ["1jhn", 62], ["2jn", 63], ["2jhn", 63], ["3jn", 64], ["3jhn", 64], ["jud", 65], ["jde", 65], ["rv", 66], ["re", 66], ["apoc", 66], ["apocalypse", 66], ["apocalipsis", 66], ["1kgdms", 9], ["2kgdms", 10], ["3kgdms", 11], ["4kgdms", 12], ["1kingdoms", 9], ["2kingdoms", 10], ["3kingdoms", 11], ["4kingdoms", 12], ["1par", 13], ["2par", 14], ["1paralipomenon", 13], ["2paralipomenon", 14], ["1esd", 67], ["1esdr", 67], ["1esdras", 67], ["2esd", 15], ["2esdr", 15], ["2esdras", 15], ["tob", 69], ["tobit", 69], ["jdt", 70], ["judith", 70], ["1macc", 71], ["2macc", 72], ["3macc", 73], ["4macc", 74], ["1ma", 71], ["2ma", 72], ["3ma", 73], ["4ma", 74], ["wis", 76], ["wisdom", 76], ["sir", 77], ["sirach", 77], ["bar", 78], ["baruch", 78], ["epjer", 79], ["lje", 79], ["sus", 81], ["susanna", 81], ["bel", 82], ["pssol", 85], ["psalmsofsolomon", 85], ["odes", 86], ["ode", 86], ["2esd", 68], ["2esdr", 68], ["2esdras", 68], ["wisd", 76], ["wisdomofsolomon", 76], ["ecclus", 77], ["ecclesiasticus", 77], ["aza", 80], ["azar", 80], ["prayerofazariah", 80], ["s3y", 80], ["songofthreeyoung", 80], ["songofthethreeyoungmen", 80], ["pma", 75], ["prman", 75], ["prayerofmanasseh", 75], ["ps151", 84], ["ps2", 84], ["psalm151", 84], ["lao", 87], ["laodiceans", 87], ["esg", 83], ["adde", 83], ["addesther", 83], ["additionstoesther", 83], ["psssol", 85], ["ltj", 79], ["lettofjeremiah", 79], ["letterofjeremiah", 79], ["3ezra", 67], ["4ezra", 68]], "english": ["Genesis", "Exodus", "Leviticus", "Numbers", "Deuteronomy", "Joshua", "Judges", "Ruth", "1 Samuel", "2 Samuel", "1 Kings", "2 Kings", "1 Chronicles", "2 Chronicles", "Ezra", "Nehemiah", "Esther", "Job", "Psalms", "Proverbs", "Ecclesiastes", "Song of Solomon", "Isaiah", "Jeremiah", "Lamentations", "Ezekiel", "Daniel", "Hosea", "Joel", "Amos", "Obadiah", "Jonah", "Micah", "Nahum", "Habakkuk", "Zephaniah", "Haggai", "Zechariah", "Malachi", "Matthew", "Mark", "Luke", "John", "Acts", "Romans", "1 Corinthians", "2 Corinthians", "Galatians", "Ephesians", "Philippians", "Colossians", "1 Thessalonians", "2 Thessalonians", "1 Timothy", "2 Timothy", "Titus", "Philemon", "Hebrews", "James", "1 Peter", "2 Peter", "1 John", "2 John", "3 John", "Jude", "Revelation"], "tagalog": ["Genesis", "Exodo", "Levitico", "Bilang", "Deuteronomio", "Josue", "Hukom", "Ruth", "1 Samuel", "2 Samuel", "1 Hari", "2 Hari", "1 Cronica", "2 Cronica", "Ezra", "Nehemias", "Ester", "Job", "Awit", "Kawikaan", "Mangangaral", "Awit ni Solomon", "Isaias", "Jeremias", "Panaghoy", "Ezekiel", "Daniel", "Oseas", "Joel", "Amos", "Obadias", "Jonas", "Mikas", "Nahum", "Habacuc", "Zefanias", "Hagai", "Zacarias", "Malakias", "Mateo", "Marcos", "Lucas", "Juan", "Gawa", "Roma", "1 Corinto", "2 Corinto", "Galacia", "Efeso", "Filipos", "Colosas", "1 Tesalonica", "2 Tesalonica", "1 Timoteo", "2 Timoteo", "Tito", "Filemon", "Hebreo", "Santiago", "1 Pedro", "2 Pedro", "1 Juan", "2 Juan", "3 Juan", "Judas", "Pahayag"]};
  const MAX = 99999;
  const isLetter = c => (c >= 'a' && c <= 'z') || c > '\u007f';
  const isDigit = c => c >= '0' && c <= '9';
  const isSep = c => c === ' ' || c === '.' || c === '\t';
  const normalize = s => [...String(s || '').toLowerCase()].filter(c => isLetter(c) || isDigit(c)).join('');

  // books: the project's books [{ book_id, name, chapters: [{ number }] }]
  function findBookByKey(key, books) {
    if (!key) return 0;
    const inProject = new Map(books.map(b => [b.book_id, b]));
    let best = 0, fallback = 0;
    const consider = id => {
      if (id <= 0) return;
      if (inProject.has(id)) { if (!best) best = id; } else if (!fallback) fallback = id;
    };
    for (const [k, id] of DATA.aliases) if (k === key) consider(id);
    if (best) return best;
    const matches = (name, exact) => {
      const n = normalize(name);
      if (!n) return false;
      return exact ? n === key : (key.length <= n.length && n.startsWith(key));
    };
    for (let pass = 1; pass <= 4; pass++) {
      const exact = pass <= 2, english = pass % 2 === 1;
      for (let id = 1; id <= 66; id++) {
        if (english) {
          const own = inProject.get(id);
          if (matches(DATA.english[id - 1], exact) || (own && matches(own.name, exact))) consider(id);
        } else if (matches(DATA.tagalog[id - 1], exact)) consider(id);
      }
      if (english) for (const b of books) if (b.book_id > 66 && matches(b.name, exact)) consider(b.book_id);
      if (best) return best;
    }
    return fallback;
  }

  function findBook(key, books) {
    let r = findBookByKey(key, books);
    if (!r && key.length > 3 && key.startsWith('mga')) r = findBookByKey(key.slice(3), books);
    if (!r && key.length > 3 && key.startsWith('iii')) r = findBookByKey('3' + key.slice(3), books);
    if (!r && key.length > 2 && key.startsWith('ii')) r = findBookByKey('2' + key.slice(2), books);
    if (!r && key.length > 1 && key[0] === 'i') r = findBookByKey('1' + key.slice(1), books);
    return r;
  }

  // -> { status, book, chapter, verse, suffix } ; status: empty | ok | unknownBook |
  //    bookNotInProject | noSuchChapter  (the verse itself is checked by the caller)
  function parse(input, books, curBook, curChap) {
    const out = { status: 'empty', book: 0, chapter: 0, verse: 0, suffix: '' };
    const s = String(input || '').trim().toLowerCase();
    const L = s.length;
    if (!L) return out;
    let p = 0, bookKey = '';
    if ('123'.includes(s[p])) {
      let q = p + 1;
      while (q < L && (s[q] === ' ' || s[q] === '\t')) q++;
      if (q < L && isLetter(s[q])) { bookKey = s[p]; p = q; }
    }
    while (p < L) {
      if (isLetter(s[p])) { bookKey += s[p]; p++; }
      else if (isSep(s[p]) && bookKey) {
        let q = p;
        while (q < L && isSep(s[q])) q++;
        if (q < L && isLetter(s[q])) p = q; else break;
      } else break;
    }
    let q = p;
    while (q < L && (s[q] === ' ' || s[q] === '\t')) q++;
    const verseOnly = !bookKey && q < L && (s[q] === ':' || s[q] === '.');
    let count = 0;
    const nums = [0, 0];
    let suffix = '';
    while (p < L && count < 2) {
      if (isDigit(s[p])) {
        let val = 0, digits = 0;
        while (p < L && isDigit(s[p])) {
          val = digits < 5 ? val * 10 + (s.charCodeAt(p) - 48) : MAX;
          digits++; p++;
        }
        nums[count++] = val;
        if ((count === 2 || (count === 1 && verseOnly)) && p < L && s[p] >= 'a' && s[p] <= 'z') { suffix = s[p]; p++; }
      } else p++;
    }
    const chaptersOf = id => { const b = books.find(x => x.book_id === id); return b ? b.chapters.map(c => c.number) : []; };
    const firstChap = id => { const l = chaptersOf(id); return l.length ? l[0] : 1; };
    let book, chapter, verse;
    if (bookKey) {
      book = findBook(bookKey, books);
      if (!book) { out.status = 'unknownBook'; return out; }
      if (count === 0) { chapter = firstChap(book); verse = 1; }
      else if (count === 1) {
        if (chaptersOf(book).length === 1) { chapter = firstChap(book); verse = nums[0]; }
        else { chapter = nums[0]; verse = 1; }
      } else { chapter = nums[0]; verse = nums[1]; }
    } else {
      if (count === 0 || curBook <= 0) return out;
      book = curBook;
      if (count === 1) {
        if (verseOnly) { chapter = curChap; verse = nums[0]; }
        else if (chaptersOf(book).length === 1) { chapter = firstChap(book); verse = nums[0]; }
        else { chapter = nums[0]; verse = 1; }
      } else { chapter = nums[0]; verse = nums[1]; }
    }
    Object.assign(out, { book, chapter, verse, suffix: count >= 2 || verseOnly ? suffix : '' });
    if (!books.some(b => b.book_id === book)) { out.status = 'bookNotInProject'; return out; }
    if (!chaptersOf(book).includes(chapter)) { out.status = 'noSuchChapter'; return out; }
    out.status = 'ok';
    return out;
  }

  window.TbmLookup = { parse, findBook, normalize };
})();
