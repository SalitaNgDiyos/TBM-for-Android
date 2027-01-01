// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Bro. Ed
//
// Predicts the active Work Text word(s) to auto-select for the current unlinked
// Source word:
//   1. Full exact unlinked sequence match from Translation Memory (strict
//      contiguous word order), in bidirectional proximity to last linked word.
//   2. Full multi-word contiguous root-word match from Translation Memory.
//   3. Multi-word (>= 2) partial exact unlinked sub-run from TM, expanded
//      left/right to adjacent unlinked words from the same TM entry.
//   4. Single-word exact match AND root-word / 4+ sequential char match on
//      content words (content/root always precedes standalone function words;
//      closer proximity wins; superset expansion wins).
//   5. Single-word partial exact match for short (< 4 char) content words.
//   5.5. AMB Filipino Grammar & Alignment Rules (when Source context is given):
//        - Greek -> Filipino proper-name transliteration (6 LXX rules + overrides)
//        - Contextual σφόδρα (napaka- prefix & intensifiers) and γῆ glosses
//        - Multi-word Filipino syntagms (kinship, spatial prepositions) &
//          AMB OT/NT Strong's anchor lexicon
//        - Finite-verb + adjacent enclitic pronoun expansion (with 2S -> 2P
//          honorific tolerance)
//        - Accent disambiguation (búhay vs buhay/buháy) & d/r normalization
//   6. Fallback: the next unlinked non-italic word in the active Work Text
//      after the last linked Work Text word (wrapping around).
(function (root) {
  'use strict';

  const TAGALOG_PREFIXES = [
    'nakapag', 'makapag', 'pagpapa', 'pinagpa', 'ipagpa', 'ipinag', 'pinag',
    'nagpa', 'magpa', 'pagpa', 'ipina', 'mapag', 'napag', 'nakiki', 'makiki',
    'pakiki', 'nangag', 'mangag', 'napaka', 'pinaka', 'magsi', 'nagsi',
    'ipag', 'pina', 'naka', 'maka', 'paka', 'naki', 'maki', 'paki',
    'nang', 'mang', 'pang', 'nag', 'mag', 'pag', 'mam', 'man', 'nam', 'nan',
    'ipa', 'ika', 'ina', 'ka', 'na', 'ma', 'pa', 'ni', 'um', 'in', 'i',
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
    'kaya', "kaya't", 'kayat', 'saka', 'pati', 'tapos', 'naman',
    'din', 'rin', 'daw', 'raw', 'pa', 'ba', 'po', 'man', 'lamang', 'lang',
    'may', 'mayroon', 'wala',
    // Tagalog pronouns & demonstratives
    'ako', 'ikaw', 'ka', 'siya', 'kami', 'tayo', 'kayo', 'sila',
    'ko', 'mo', 'niya', 'namin', 'natin', 'ninyo', 'niyo', 'nila',
    // Possessive/oblique pronouns (kanila/kanilang, kanya/kanyang, akin/aking,
    // inyo/inyong, iyo/iyong, etc.) are intentionally excluded so -ng linker
    // root matching works on them.
    'ito', 'iyan', 'iyon', 'dito', 'rito', 'diyan', 'riyan', 'doon', 'roon',
    'nito', 'niyan', 'niyon',
    // Common English function words / pronouns
    'the', 'and', 'of', 'to', 'in', 'a', 'an', 'is', 'are', 'was', 'were', 'be',
    'he', 'she', 'it', 'they', 'we', 'you', 'his', 'her', 'its', 'their', 'our', 'your',
    'that', 'this', 'for', 'with', 'from', 'by', 'on', 'as', 'not', 'but', 'or',
  ]);

  // Tagalog d/r alternation equivalences (Section 7.2)
  const DR_EQUIV = {
    rin: 'din',
    raw: 'daw',
    rito: 'dito',
    roon: 'doon',
    riyan: 'diyan',
  };

  // Deity-capitalized Filipino pronouns (Section 3)
  const DEITY_PRONOUNS = new Set([
    'Siya', 'Niya', 'Kanya', 'Ko', 'Kayo', 'Niyo', 'Inyo', 'Akin', 'Kanyang', 'Inyong',
  ]);

  // Finite Greek verb person/number -> Filipino enclitic pronouns (Sections 4.1 & 4.2)
  // 2S includes 2P honorifics (kayo/niyo) without penalty.
  const VERB_ENCLITICS = {
    '1S': new Set(['ako', 'akong', 'ko', 'kong']),
    '1P': new Set(['tayo', 'tayong', 'natin', 'nating', 'kami', 'kaming', 'namin', 'naming']),
    '2S': new Set(['ka', 'kang', 'mo', 'mong', 'kayo', 'kayong', 'niyo', 'niyong']),
    '2P': new Set(['kayo', 'kayong', 'niyo', 'niyong']),
    '3S': new Set(['siya', 'siyang', 'niya', 'niyang']),
    '3P': new Set(['sila', 'silang', 'nila', 'nilang']),
  };

  const ASPECT_ENCLITICS = new Set(['na', 'pa']);

  // Enclitic pronoun -> grammatical person ('1' | '2' | '3') for finite-verb
  // person-mismatch detection (2S and 2P share '2' to preserve honorific 2S -> 2P).
  const PRONOUN_PERSON = {
    ako: '1', akong: '1', ko: '1', kong: '1',
    tayo: '1', tayong: '1', natin: '1', nating: '1',
    kami: '1', kaming: '1', namin: '1', naming: '1',
    ikaw: '2', ka: '2', kang: '2', mo: '2', mong: '2',
    kayo: '2', kayong: '2', niyo: '2', niyong: '2',
    siya: '3', siyang: '3', niya: '3', niyang: '3',
    sila: '3', silang: '3', nila: '3', nilang: '3',
  };

  function hasVerbPersonMismatch(idxs, srcInfo, dstSyn) {
    if (!srcInfo || !srcInfo.isFiniteVerb || !srcInfo.personNum || !idxs || idxs.length < 2) {
      return false;
    }
    const srcPerson = srcInfo.personNum[0];
    for (const j of idxs) {
      const p = PRONOUN_PERSON[normWord(dstSyn[j].text)];
      if (p && p !== srcPerson) return true;
    }
    return false;
  }

  // AMB Filipino Strong's-keyed multi-word syntagm & house lexicon rules
  // (Sections 4.2, 4.3, 4.5, 4.6, 4.7, 4.8, 5.1, 5.2).
  // Entries are ordered from most specific multi-word phrases to single words.
  const AMB_STRONGS_RULES = {
    // Kinship & people (Section 4.3)
    g5207: ['anak na lalake', 'lalaking anak', 'taong gulang'],
    g2364: ['anak na babae'],
    g435: ['mga kalalakihan', 'lalake'],
    g1135: ['mga kababaihan', 'babae', 'asawa'],

    // Spatial prepositions (Section 4.5)
    g1722: ['sa loob ng', 'sa gitna ng', 'sa'],
    g1909: ['sa ibabaw ng', 'sa harap ng', 'sa buong lupain', 'sa'],
    g1519: ['papunta sa', 'sa loob ng', 'sa'],
    g3342: ['sa pagitan ng'],
    g1726: ['sa harapan ng', 'sa harapan ni', 'sa paningin ng', 'sa paningin ni'],
    g1799: ['sa harapan ng', 'sa harapan ni', 'sa paningin ng', 'sa paningin ni', 'nang mukhaan'],

    // Conjunctions & discourse particles (Section 4.6)
    g2532: ['at', 'saka'],
    g1161: ['pero', 'naman', 'at'],
    g235: ['sa halip', 'kundi', 'pero'],
    g3754: ['dahil', 'na'],
    g1063: ['dahil'],
    g2443: ['para'],
    g2400: ['tignan mo', 'tignan niyo', 'narito', 'biglang'],
    g1204: ['halika'],
    g1205: ['halikayo'],

    // Honorific 2S -> 2P pronoun tolerance (Section 4.2)
    g4771: ['kayo', 'niyo', 'inyo', 'inyong', 'ikaw', 'ka', 'mo', 'iyo', 'iyong'],

    // Contextual σφόδρα intensifiers (Section 4.7; napaka- prefix handled separately)
    g4970: ['sobra-sobra', 'nang sobra', 'nang husto', 'nang lubos', 'ubod nang', 'sobra', 'husto', 'lubusan', 'lubos', 'matindi', 'labis', 'masyado'],

    // Contextual γῆ (Section 4.8)
    g1093: ['lupain', 'daigdig', 'lupa'],

    // Accent-disambiguated life vs. alive (Section 3)
    g2222: ['búhay'],
    g5590: ['búhay', 'kaluluwa'],
    g2198: ['buháy', 'buhay', 'nabuhay', 'mabuhay'],

    // OT Anchor Lexicon (Section 5.1)
    g2316: ['diyos'],
    g2962: ['panginoon'],
    g1203: ['panginoong diyos', 'panginoon'],
    g1242: ['testamento', 'kalooban'],
    g3816: ['alipin'],
    g1401: ['alipin'],
    g3610: ['alipin'],
    g3814: ['aliping babae'],
    g2324: ['lingkod'],
    g2816: ['magiging tagapagmana', 'tagapagmana', 'manahin'],
    g2818: ['tagapagmana'],
    g4166: ['pastor'],
    g3857: ['hardin'],
    g4066: ['lugar sa palibot'],
    g5225: ['mga ari-arian'],
    g1869: ['tumingala'],
    g308: ['tumingala'],
    g4848: ['kasamang naglalakbay'],
    g522: ['bumiyahe', 'umalis'],
    g2690: ['itinaob'],
    g4046: ['iiwan nilang buháy'],
    g1080: ['nagsilang', 'isinilang', 'maisilang'],
    g4521: ['ika-7 araw'],
    g3957: ['paskua'],
    g2424: ['jesus'],
    g4633: ['tolda ng patotoo', 'tolda'],
    g2787: ['arko'],
    g2435: ['luklukan ng awa'],
    g4733: ['malaking ispasiyo'],
    g1289: ['magsikalat', 'pinagwatak-watak', 'ikinalat'],
    g5491: ['wika'],
    g5456: ['ang sinasabi', 'tinig'],
    g3170: ['gagawin kong dakila', 'pinadakila'],
    g5443: ['mga bansa', 'mga tribo'],

    // NT Distinctive AMB Lexicon (Section 5.2)
    g652: ['mensahero'],
    g908: ['lublob'],
    g907: ['ilublob', 'lublob'],
    g1577: ['kongregasyon'],
    g1985: ['tagapangasiwa'],
    g1249: ['lingkod'],
    g3101: ['estudyante'],
    g2098: ['masayang balita'],
    g5273: ['artista'],
    g4864: ['simbahan'],
  };

  // Canonical Greek LXX proper-name overrides (Section 6)
  const GREEK_NAME_OVERRIDES = {
    αγγαι: ['aggai'],
    σαρα: ['sara'],
    σαρας: ['sara'],
    σαρρα: ['sarra'],
    σαρρας: ['sarra'],
    αιγυπτος: ['egipto'],
    αιγυπτου: ['egipto'],
    αιγυπτω: ['egipto'],
    αιγυπτον: ['egipto'],
    φαραω: ['paraon'],
    δαμασκος: ['damascus', 'damasco'],
    δαμασκου: ['damascus', 'damasco'],
    δαμασκω: ['damascus', 'damasco'],
    δαμασκον: ['damascus', 'damasco'],
    ιησους: ['jesus'],
    ιησου: ['jesus'],
    ιησουν: ['jesus'],
    ιωσηφ: ['jose'],
    ιουδας: ['juda'],
    ιουδα: ['juda'],
    ιουδαν: ['juda'],
    ισσαχαρ: ['isakar'],
    συχεμ: ['sekem'],
    μελχισεδεκ: ['melkizedek'],
    σοδομα: ['sodom', 'sodoma'],
    σοδομων: ['sodom', 'sodoma'],
    σοδομοις: ['sodom', 'sodoma'],
    γομορρα: ['gomorra', 'gomora'],
    γομορρας: ['gomorra', 'gomora'],
    χανααν: ['canaan'],
    αβραμ: ['abram'],
    αβρααμ: ['abraham'],
    ιερουσαλημ: ['jerusalem'],
    ιεροσολυμα: ['jerusalem'],
  };

  // ---- Portable ASP Engine Snapshot / Import / Reset -----------------------
  const ASP_ENGINE_STORAGE_KEY = 'tbm.asp.engine';
  const ASP_RULES = {
    nominativeAng: true,
    pluralMga: true,
    infinitivePara: true,
    verbPronounExpansion: true,
    lookaheadBatch: true,
  };
  let aspIsCustom = false;

  function snapshotAspEngine() {
    const verbEnclitics = {};
    for (const [k, set] of Object.entries(VERB_ENCLITICS)) verbEnclitics[k] = [...set];
    const strongsRules = {};
    for (const [k, arr] of Object.entries(AMB_STRONGS_RULES)) strongsRules[k] = arr.slice();
    const nameOverrides = {};
    for (const [k, arr] of Object.entries(GREEK_NAME_OVERRIDES)) nameOverrides[k] = arr.slice();
    return {
      format: 'tbm-asp-engine-v1',
      rules: { ...ASP_RULES },
      tagalogPrefixes: TAGALOG_PREFIXES.slice(),
      tagalogSuffixes: TAGALOG_SUFFIXES.slice(),
      functionWords: [...FUNCTION_WORDS],
      drEquiv: { ...DR_EQUIV },
      deityPronouns: [...DEITY_PRONOUNS],
      verbEnclitics,
      aspectEnclitics: [...ASPECT_ENCLITICS],
      pronounPerson: { ...PRONOUN_PERSON },
      ambStrongsRules: strongsRules,
      greekNameOverrides: nameOverrides,
    };
  }

  const DEFAULT_ASP_SNAPSHOT = snapshotAspEngine();

  function replaceArray(target, list) {
    if (!Array.isArray(list)) return;
    target.length = 0;
    for (const item of list) {
      if (typeof item === 'string' && item) target.push(item);
    }
  }

  function replaceSet(target, list) {
    if (!Array.isArray(list)) return;
    target.clear();
    for (const item of list) {
      if (typeof item === 'string' && item) target.add(item);
    }
  }

  function replaceStringMap(target, obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const k of Object.keys(target)) delete target[k];
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string') target[k] = v;
    }
  }

  function replaceStringListMap(target, obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const k of Object.keys(target)) delete target[k];
    for (const [k, v] of Object.entries(obj)) {
      if (Array.isArray(v)) target[k] = v.filter(x => typeof x === 'string' && x);
    }
  }

  function replaceSetMap(target, obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const k of Object.keys(target)) delete target[k];
    for (const [k, v] of Object.entries(obj)) {
      if (Array.isArray(v)) target[k] = new Set(v.filter(x => typeof x === 'string' && x));
    }
  }

  function applyAspEngineData(data, persist, isDefaultReset) {
    if (!data || typeof data !== 'object') return false;
    if (data.rules && typeof data.rules === 'object') {
      for (const k of Object.keys(ASP_RULES)) {
        if (typeof data.rules[k] === 'boolean') ASP_RULES[k] = data.rules[k];
      }
    }
    replaceArray(TAGALOG_PREFIXES, data.tagalogPrefixes);
    replaceArray(TAGALOG_SUFFIXES, data.tagalogSuffixes);
    replaceSet(FUNCTION_WORDS, data.functionWords);
    replaceStringMap(DR_EQUIV, data.drEquiv);
    replaceSet(DEITY_PRONOUNS, data.deityPronouns);
    replaceSetMap(VERB_ENCLITICS, data.verbEnclitics);
    replaceSet(ASPECT_ENCLITICS, data.aspectEnclitics);
    replaceStringMap(PRONOUN_PERSON, data.pronounPerson);
    replaceStringListMap(AMB_STRONGS_RULES, data.ambStrongsRules);
    replaceStringListMap(GREEK_NAME_OVERRIDES, data.greekNameOverrides);
    aspIsCustom = !isDefaultReset;
    if (persist && typeof localStorage !== 'undefined') {
      try {
        if (isDefaultReset) localStorage.removeItem(ASP_ENGINE_STORAGE_KEY);
        else localStorage.setItem(ASP_ENGINE_STORAGE_KEY, JSON.stringify(snapshotAspEngine()));
      } catch (_) {}
    }
    return true;
  }

  function exportAspEngine() {
    return snapshotAspEngine();
  }

  function importAspEngine(data) {
    return applyAspEngineData(data, true, false);
  }

  function resetAspEngine() {
    return applyAspEngineData(DEFAULT_ASP_SNAPSHOT, true, true);
  }

  function getAspEngineInfo() {
    return {
      custom: aspIsCustom,
      strongsRules: Object.keys(AMB_STRONGS_RULES).length,
      nameOverrides: Object.keys(GREEK_NAME_OVERRIDES).length,
      functionWords: FUNCTION_WORDS.size,
      rules: { ...ASP_RULES },
    };
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const saved = localStorage.getItem(ASP_ENGINE_STORAGE_KEY);
      if (saved) applyAspEngineData(JSON.parse(saved), false, false);
    } catch (_) {}
  }

  function isFunctionWord(w) {
    const clean = (w || '').toLowerCase().replace(/^['’\-]+|['’\-]+$/g, '');
    return !clean || FUNCTION_WORDS.has(clean);
  }

  // Case-insensitive normalization preserving búhay (noun) distinct from
  // buhay / buháy (adj/verb), and normalizing d/r enclitics (din/rin, etc.).
  function normWord(w) {
    let s = (w || '').toLowerCase();
    if (s === 'buháy') s = 'buhay';
    if (DR_EQUIV[s]) s = DR_EQUIV[s];
    return s;
  }

  function normWords(words) {
    return (words || []).map(normWord);
  }

  function isBuhayNoun(w) {
    return (w || '').toLowerCase() === 'búhay';
  }

  function isBuhayAlive(w) {
    const low = (w || '').toLowerCase();
    return low === 'buhay' || low === 'buháy';
  }

  // Accent disambiguation guard (Section 3):
  // G2222 (ζωή) / G5590 (ψυχή) prefer búhay (noun), never buhay/buháy when búhay exists;
  // G2198 (ζάω) prefers buhay/buháy, never búhay (noun).
  function isAccentConflict(srcInfo, dstText) {
    if (!srcInfo || !srcInfo.strongs.length) return false;
    const isLifeNoun = srcInfo.strongs.includes('g2222') || srcInfo.strongs.includes('g5590');
    const isLiveVerb = srcInfo.strongs.includes('g2198');
    if (isLiveVerb && isBuhayNoun(dstText)) return true;
    if (isLifeNoun && isBuhayAlive(dstText)) return true;
    return false;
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
    // Full CV reduplication at start: "sasabi" -> "sabi", "kikita" -> "kita",
    // "sasama" -> "sama", "lalaki" -> "laki", "bubuti" -> "buti"
    if (w.length >= 5 && !isVowel(w[0]) && isVowel(w[1]) && w[0] === w[2] && w[1] === w[3]) {
      return w.slice(2);
    }
    // Tagalog d/r CV reduplication: "darating" -> "dating", "durugo" -> "dugo"
    if (w.length >= 5 && w[0] === 'd' && isVowel(w[1]) && w[2] === 'r' && w[1] === w[3]) {
      return 'd' + w.slice(3);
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
    const clean = normWord(word).replace(/^['’\-]+|['’\-]+$/g, '');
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

    // Strip Tagalog "-ng" / "-g" linker:
    //   vowel-final: "haring" -> "hari", "lupang" -> "lupa", "kanyang" -> "kanya", "babaeng" -> "babae"
    //   n-final:     "lupaing" -> "lupain", "aking" -> "akin", "aming" -> "amin", "ating" -> "atin"
    if (clean.length >= 5 && clean.endsWith('ng') && isVowel(clean[clean.length - 3])) {
      enqueue(clean.slice(0, -2));
      enqueue(clean.slice(0, -1));
    }

    // BFS up to a small cap for Tagalog prefixes, infixes, reduplication, suffixes
    let head = 0;
    while (head < queue.length && roots.size < 28) {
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

  // Strip Tagalog prefixes (len >= 3, including hyphenated prefixes like "mag-"),
  // CV reduplication, and suffixes before raw substring fallback so unrelated
  // words sharing a 5+ char Tagalog affix (e.g., "magpa-" in "magpapakita" vs
  // "magpatuloy") cannot trigger false-positive Tier 4 matches.
  function stripAffixesForSubstr(w) {
    let s = normWord(w).replace(/^['’\-]+|['’\-]+$/g, '');
    if (s.length < 5) return s;
    let changed = true;
    while (changed && s.length >= 5) {
      changed = false;
      for (const pre of TAGALOG_PREFIXES) {
        if (pre.length < 3) continue;
        if (s.startsWith(pre + '-') && s.length - pre.length - 1 >= 3) {
          s = s.slice(pre.length + 1);
          changed = true;
          break;
        }
        if (s.startsWith(pre) && s.length - pre.length >= 3) {
          s = s.slice(pre.length);
          changed = true;
          break;
        }
      }
    }
    const noRedup = stripReduplication(s);
    if (noRedup && noRedup.length >= 3) s = noRedup;
    for (const suf of TAGALOG_SUFFIXES) {
      if (s.length - suf.length >= 3 && s.endsWith(suf)) {
        s = s.slice(0, -suf.length);
        break;
      }
    }
    return s;
  }

  // Combined score comparing a TM word against a Work Text word:
  //   - Exact morphological root match (>= 3 chars) scores 100 + rootLen
  //   - Raw sequential substring match (>= 5 chars) on affix-stripped stems scores 40 + substrLen
  // Particles never match via roots or substrings.
  function wordAffinityScore(tmWord, tmRoots, dstWord, dstRoots) {
    if (isFunctionWord(tmWord) || isFunctionWord(dstWord)) return 0;
    if ((isBuhayNoun(tmWord) && isBuhayAlive(dstWord)) || (isBuhayAlive(tmWord) && isBuhayNoun(dstWord))) {
      return 0;
    }
    const rootLen = sharedRootScore(tmRoots, dstRoots);
    if (rootLen >= 3) return 100 + rootLen;
    const stemTm = stripAffixesForSubstr(tmWord);
    const stemDst = stripAffixesForSubstr(dstWord);
    const subLen = longestCommonSubstrLen(stemTm, stemDst);
    if (subLen >= 5) return 40 + subLen;
    return 0;
  }

  // ---- Greek Source Context & AMB Filipino Grammar Rules --------------------

  function stripGreekAccents(s) {
    return (s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/ς/g, 'σ');
  }

  function isUppercaseGreekStart(s) {
    if (!s) return false;
    const base = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const ch = base[0] || '';
    return /[\u0370-\u03FF]/.test(ch) && ch === ch.toUpperCase() && ch !== ch.toLowerCase();
  }

  function parseSourceContext(srcCtx, linkedSrc = null) {
    if (!srcCtx) return null;
    const srcSyn = srcCtx.srcSyn || [];
    const srcIdx = typeof srcCtx.srcIdx === 'number' ? srcCtx.srcIdx : -1;
    const syn = srcCtx.syn || (srcIdx >= 0 ? srcSyn[srcIdx] : null);
    if (!syn) return null;
    const raw = syn.raw || '';
    const text = syn.text || '';
    const strongs = (raw.match(/<W[GH]\d+[a-z]?>/gi) || [])
      .map(t => t.slice(2, -1).toLowerCase());
    const morphMatch = /<WT([^\s>]+)/i.exec(raw);
    const morph = morphMatch ? morphMatch[1].toUpperCase() : '';
    // Matches both Robinson (V-FDI-2P, V-2AAI-2S) and LXX Packard (VFDI2P, V-FMI2P)
    const verbMatch = /^V-?[A-Z0-9-]+?([123][SP])$/.exec(morph);
    const isFiniteVerb = !!verbMatch;
    const personNum = verbMatch ? verbMatch[1] : '';
    // Matches both Robinson (V-PAN, V-AAN, V-2AAN, V-PMN, V-APN, V-RAN) and LXX Packard (VPAN, VAAN, VAMN, VAPN, VRPN)
    const isInfinitive = !isFiniteVerb && /^V-?(?:2?[PAFRLX]|[PAFRLX]2?)[AMPDEQX]N\b/.test(morph);
    const isProperNoun = /^N-PRI\b/.test(morph) || isUppercaseGreekStart(text);
    const nomNounMatch = /^N(?:[123]|-)?N([SP])[MFN]/.exec(morph);
    const isNominativeNoun = !!nomNounMatch;
    // Plural nominal/adjectival/participial/pronominal morphology (Robinson & LXX Packard),
    // excluding finite verbs (V-*-*P) and definite articles (T-* / RA*).
    const isPlural = !isFiniteVerb && (
      /^[NA](?:[123]|-)?[NGDAV]P[MFN]/.test(morph) ||
      /^V-?[A-Z0-9]+P-?[NGDAV]P[MFN]/.test(morph) ||
      /^(?:[PDRIXCFSKQ]-|R[PDRIXCFSKQ]-?)(?:[123]?[NGDAV]P|[123][SP][NGDAV]P)/.test(morph)
    );
    const isPrep = /^PREP\b/.test(morph);
    const isDeity = strongs.includes('g2316') || strongs.includes('g2962') || strongs.includes('g1203');

    // Check whether an overt nominative personal pronoun exists nearby in the
    // Greek verse for the same person/number (so we don't double-link pronouns).
    let hasOvertGreekSubject = false;
    if (isFiniteVerb && srcSyn.length && srcIdx >= 0) {
      const pDigit = personNum[0];
      const nChar = personNum[1];
      const pronRe = new RegExp(`<WTP-?${pDigit}N${nChar}\\b`, 'i');
      const start = Math.max(0, srcIdx - 8);
      const end = Math.min(srcSyn.length - 1, srcIdx + 8);
      for (let i = start; i <= end; i++) {
        if (i === srcIdx) continue;
        if (linkedSrc && linkedSrc.has(i)) continue;
        const s = srcSyn[i];
        if (s && s.kind === 'word' && pronRe.test(s.raw || '')) {
          hasOvertGreekSubject = true;
          break;
        }
      }
    }

    // Check whether an unlinked Greek definite article (G3588 / T-N*) sits
    // immediately before this nominative noun (allowing one intervening
    // postpositive particle like δὲ/γὰρ/μὲν/οὖν/τε, e.g. "Ὁ δὲ Κύριος").
    let hasUnlinkedGreekArticle = false;
    if (isNominativeNoun && srcSyn.length && srcIdx > 0) {
      const POSTPOS = new Set(['g1161', 'g1063', 'g3303', 'g3767', 'g5037']);
      let checked = 0;
      for (let i = srcIdx - 1; i >= 0 && checked < 2; i--) {
        const prev = srcSyn[i];
        if (!prev || prev.kind !== 'word') continue;
        checked++;
        const pr = prev.raw || '';
        const pStrongs = (pr.match(/<W[GH]\d+[a-z]?>/gi) || []).map(t => t.slice(2, -1).toLowerCase());
        const isArt = pStrongs.includes('g3588') || /<WT(?:T-?|RA)N[SP]/i.test(pr);
        if (isArt) {
          if (!linkedSrc || !linkedSrc.has(i)) hasUnlinkedGreekArticle = true;
          break;
        }
        if (pStrongs.some(g => POSTPOS.has(g))) continue;
        break;
      }
    }

    return {
      text,
      raw,
      strongs,
      morph,
      isFiniteVerb,
      isInfinitive,
      personNum,
      isProperNoun,
      isNominativeNoun,
      isPlural,
      isPrep,
      isDeity,
      hasOvertGreekSubject,
      hasUnlinkedGreekArticle,
    };
  }

  // Deterministic Greek LXX -> Filipino proper-name transliterator (Section 6):
  //   1. φ -> f
  //   2. Initial Ἰ- + vowel -> J; initial Ἰ- + consonant -> I
  //   3. ου -> u
  //   4. Final χ -> c; initial/middle χ -> h or k
  //   5. θ -> t
  function transliterateGreekName(greekWord) {
    if (!greekWord) return [];
    const low = stripGreekAccents(greekWord).toLowerCase().replace(/[^α-ω]/g, '');
    if (low.length < 2) return [];
    if (GREEK_NAME_OVERRIDES[low]) return GREEK_NAME_OVERRIDES[low].slice();

    const GREEK_VOWELS = new Set(['α', 'ε', 'η', 'ι', 'ο', 'υ', 'ω']);
    let variants = [''];
    const pushStr = s => { variants = variants.map(v => v + s); };
    const branch = (a, b) => {
      const next = [];
      for (const v of variants) {
        next.push(v + a);
        if (next.length < 8) next.push(v + b);
      }
      variants = next;
    };

    for (let i = 0; i < low.length; i++) {
      const ch = low[i];
      const next = low[i + 1] || '';
      const isLast = i === low.length - 1;

      // Digraphs
      if (ch === 'ο' && next === 'υ') { pushStr('u'); i++; continue; }
      if (ch === 'α' && next === 'ι') { pushStr('ai'); i++; continue; }
      if (ch === 'ε' && next === 'ι') { pushStr('i'); i++; continue; }
      if (ch === 'ε' && next === 'υ') { pushStr('eu'); i++; continue; }
      if (ch === 'α' && next === 'υ') { pushStr('au'); i++; continue; }
      if (ch === 'γ' && next === 'γ') { pushStr('ng'); i++; continue; }
      if (ch === 'γ' && next === 'κ') { pushStr('nk'); i++; continue; }
      if (ch === 'γ' && next === 'χ') { pushStr('nc'); i++; continue; }

      // Rule 2: Initial Ἰ- + vowel -> J; Ἰ- + consonant -> I
      if (i === 0 && ch === 'ι') {
        if (GREEK_VOWELS.has(next)) pushStr('j');
        else pushStr('i');
        continue;
      }
      // Rule 1: φ -> f
      if (ch === 'φ') { pushStr('f'); continue; }
      // Rule 4 & 5: χ -> c (final) or h/k (initial/middle)
      if (ch === 'χ') {
        if (isLast) pushStr('c');
        else branch('h', 'k');
        continue;
      }
      // Rule 6: θ -> t
      if (ch === 'θ') { pushStr('t'); continue; }

      const map = {
        α: 'a', β: 'b', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'e', ι: 'i',
        κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'x', ο: 'o', π: 'p', ρ: 'r',
        σ: 's', τ: 't', υ: 'i', ψ: 'ps', ω: 'o',
      };
      if (map[ch]) pushStr(map[ch]);
    }

    const out = new Set();
    for (const v of variants) {
      if (v.length >= 2) out.add(v);
      // Common Greek declension suffixes (-s, -n, -u, -ou -> stem)
      if (v.length >= 5 && /[sn]$/.test(v)) out.add(v.slice(0, -1));
      if (v.length >= 6 && v.endsWith('es')) out.add(v.slice(0, -2));
      if (v.length >= 6 && v.endsWith('os')) out.add(v.slice(0, -2));
    }
    return [...out];
  }

  function isCapitalizedWord(w) {
    return !!w && /^\p{Lu}/u.test(w);
  }

  function properNameMatches(candidates, dstText) {
    if (!candidates.length || !isCapitalizedWord(dstText)) return false;
    const norm = w => w.toLowerCase().replace(/[^a-z]/g, '').replace(/c/g, 'k');
    const dst = norm(dstText);
    if (dst.length < 3) return false;
    for (const rawC of candidates) {
      const c = norm(rawC);
      if (dst === c) return true;
      // Handle Greek oblique declensions vs undeclined Filipino proper names
      // (e.g., Ιορδανου -> jordanu vs jordan; Ευφρατου -> eufratu vs eufrates)
      const minLen = Math.min(dst.length, c.length);
      const maxLen = Math.max(dst.length, c.length);
      if (minLen >= 4 && maxLen - minLen <= 2) {
        if (dst.startsWith(c.slice(0, minLen - 1)) && c.startsWith(dst.slice(0, minLen - 1))) {
          return true;
        }
      }
    }
    return false;
  }

  function findProperNameRuns(srcInfo, dstSyn, linked, ws) {
    if (!srcInfo || !srcInfo.isProperNoun) return [];
    const cands = transliterateGreekName(srcInfo.text);
    if (!cands.length) return [];
    const runs = [];
    for (const j of ws) {
      if (linked.has(j)) continue;
      if (properNameMatches(cands, dstSyn[j].text)) runs.push([j]);
    }
    return runs;
  }

  // Build rule-based alternative phrases from AMB Strong's lexicon (Sections 4-5).
  function buildGrammarAlts(srcInfo) {
    if (!srcInfo || !srcInfo.strongs.length) return [];
    const seen = new Set();
    const out = [];
    for (const s of srcInfo.strongs) {
      const phrases = AMB_STRONGS_RULES[s];
      if (!phrases) continue;
      for (const p of phrases) {
        if (seen.has(p)) continue;
        seen.add(p);
        out.push({ translation: p, words: p.split(/\s+/), occurrences: 1, linked: 0, grammar: true });
      }
    }
    return out;
  }

  // Finite-verb + adjacent Filipino enclitic pronoun expansion (Sections 4.1 & 4.2).
  // Skips plain-text honorific "po" (keeping "po" unlinked, matching AMB convention:
  // "kukuha [po] ako", "kumain [po] kayo", "magpatuloy [po] kayo") and handles
  // aspectual enclitics ("nagsilang pa siya", "nagsilang na [po] siya") as well as
  // left-adjacent enclitic pronouns ("niya isinilang", "siya namatay").
  const CLAUSE_BREAK_WORDS = new Set([
    'at', 'o', 'pero', 'ngunit', 'subalit', 'dahil', 'sapagkat', 'upang',
    'kung', 'kundi', 'habang', 'samantalang', 'kaya', 'kayat', "kaya't",
  ]);

  function hasClausePunctBetween(dstSyn, aIdx, bIdx) {
    const lo = Math.min(aIdx, bIdx);
    const hi = Math.max(aIdx, bIdx);
    for (let k = lo + 1; k < hi; k++) {
      const t = dstSyn[k] && dstSyn[k].text;
      if (t && /[.,;:?!“”"()]/.test(t)) return true;
    }
    return false;
  }

  function expandVerbPronoun(idxs, srcInfo, dstSyn, linked, ws) {
    if (!ASP_RULES.verbPronounExpansion) return idxs;
    if (!srcInfo || !srcInfo.isFiniteVerb || srcInfo.hasOvertGreekSubject) return idxs;
    if (!idxs || !idxs.length) return idxs;
    const enclitics = VERB_ENCLITICS[srcInfo.personNum];
    if (!enclitics) return idxs;
    const low = j => normWord(dstSyn[j].text);
    // Already contains a matching enclitic pronoun, or contains no content verb word
    if (idxs.some(j => enclitics.has(low(j)))) return idxs;
    if (idxs.every(j => isFunctionWord(dstSyn[j].text))) return idxs;

    const firstPos = ws.indexOf(idxs[0]);
    const lastPos = ws.indexOf(idxs[idxs.length - 1]);
    if (firstPos < 0 || lastPos < 0) return idxs;

    let rightBlocked = false;
    let leftBlocked = false;
    const rightSkipped = [];
    const leftSkipped = [];

    // Closest-distance priority: step 1 = adjacent (0 skipped),
    // step 2 = 1 word skipped, step 3 = 2 words skipped, step 4 = 3 words skipped.
    for (let step = 1; step <= 4; step++) {
      // Right side at distance `step`
      if (!rightBlocked && lastPos + step < ws.length) {
        const prevIdx = ws[lastPos + step - 1];
        const cand = ws[lastPos + step];
        if (hasClausePunctBetween(dstSyn, prevIdx, cand)) {
          rightBlocked = true;
        } else {
          const w = low(cand);
          if (!linked.has(cand) && enclitics.has(w)) {
            const extras = [];
            if (rightSkipped.length && rightSkipped.every(j => {
              const sw = low(j);
              return sw === 'po' || (!linked.has(j) && ASPECT_ENCLITICS.has(sw));
            })) {
              for (const j of rightSkipped) {
                if (!linked.has(j) && ASPECT_ENCLITICS.has(low(j)) && extras.length === 0) extras.push(j);
              }
            }
            return [...idxs, ...extras, cand].sort((a, b) => a - b);
          }
          if (CLAUSE_BREAK_WORDS.has(w)) {
            rightBlocked = true;
          } else {
            rightSkipped.push(cand);
          }
        }
      }

      // Left side at distance `step`
      if (!leftBlocked && firstPos - step >= 0) {
        const prevIdx = ws[firstPos - step + 1];
        const cand = ws[firstPos - step];
        if (hasClausePunctBetween(dstSyn, cand, prevIdx)) {
          leftBlocked = true;
        } else {
          const w = low(cand);
          if (!linked.has(cand) && enclitics.has(w)) {
            const extras = [];
            if (leftSkipped.length && leftSkipped.every(j => {
              const sw = low(j);
              return sw === 'po' || (!linked.has(j) && sw === 'ay');
            })) {
              for (const j of leftSkipped) {
                if (!linked.has(j) && low(j) === 'ay' && extras.length === 0) extras.push(j);
              }
            }
            return [...extras, cand, ...idxs].sort((a, b) => a - b);
          }
          if (CLAUSE_BREAK_WORDS.has(w)) {
            leftBlocked = true;
          } else {
            leftSkipped.push(cand);
          }
        }
      }
    }

    return idxs;
  }

  // For Greek infinitive verbs (V-*N / V*N, e.g., συντρίψαι), include an
  // immediately preceding unlinked Tagalog "para" on the left ("para sirain").
  function expandInfinitivePara(idxs, srcInfo, dstSyn, linked, ws) {
    if (!ASP_RULES.infinitivePara) return idxs;
    if (!srcInfo || !srcInfo.isInfinitive) return idxs;
    if (!idxs || !idxs.length) return idxs;
    const low = j => normWord(dstSyn[j].text);
    if (low(idxs[0]) === 'para') return idxs;
    const firstPos = ws.indexOf(idxs[0]);
    if (firstPos < 1) return idxs;
    const prev1 = ws[firstPos - 1];
    if (!linked.has(prev1) && low(prev1) === 'para' && !hasClausePunctBetween(dstSyn, prev1, idxs[0])) {
      return [prev1, ...idxs];
    }
    return idxs;
  }

  // For plural Greek nominals (nouns, adjectives, participles, pronouns —
  // excluding finite verbs and articles), include an immediately preceding
  // unlinked Tagalog "mga" on the left (e.g., "sa mga tao", "ng mga anak",
  // "mga lungsod", or after an already-linked "ang").
  function expandPluralMga(idxs, srcInfo, dstSyn, linked, ws) {
    if (!ASP_RULES.pluralMga) return idxs;
    if (!srcInfo || !srcInfo.isPlural) return idxs;
    if (!idxs || !idxs.length) return idxs;
    const low = j => normWord(dstSyn[j].text);
    const firstWord = low(idxs[0]);
    if (firstWord === 'mga' || firstWord === 'ang') return idxs;
    const firstPos = ws.indexOf(idxs[0]);
    if (firstPos < 1) return idxs;
    const prev1 = ws[firstPos - 1];
    if (!linked.has(prev1) && low(prev1) === 'mga' && !hasClausePunctBetween(dstSyn, prev1, idxs[0])) {
      return [prev1, ...idxs];
    }
    return idxs;
  }

  // For Greek nominative nouns (N-N* / NN*), include an immediately preceding
  // unlinked Tagalog "ang" (or "ang mga" before plural nouns) unless an
  // unlinked Greek definite article sits directly before the noun.
  function expandNominativeArticle(idxs, srcInfo, dstSyn, linked, ws) {
    if (!ASP_RULES.nominativeAng) return idxs;
    if (!srcInfo || !srcInfo.isNominativeNoun || srcInfo.hasUnlinkedGreekArticle) return idxs;
    if (!idxs || !idxs.length) return idxs;
    const low = j => normWord(dstSyn[j].text);
    if (low(idxs[0]) === 'ang') return idxs;
    const firstPos = ws.indexOf(idxs[0]);
    if (firstPos < 1) return idxs;
    const prev1 = ws[firstPos - 1];
    if (!linked.has(prev1) && low(prev1) === 'ang') {
      return [prev1, ...idxs];
    }
    if (firstPos >= 2 && !linked.has(prev1) && low(prev1) === 'mga') {
      const prev2 = ws[firstPos - 2];
      if (!linked.has(prev2) && low(prev2) === 'ang') {
        return [prev2, prev1, ...idxs];
      }
    }
    return idxs;
  }

  // If a single-word TM match (e.g., "sa" for G1722 ἐν or "anak" for G5207 υἱός)
  // sits inside an unlinked multi-word AMB grammar syntagm ("sa loob ng",
  // "sa gitna ng", "anak na lalake"), upgrade to the full AMB syntagm.
  function upgradeToAmbSyntagm(idxs, srcInfo, dstSyn, linked, after, ws) {
    if (!srcInfo || !idxs || !idxs.length) return idxs;
    const gAlts = buildGrammarAlts(srcInfo).filter(a => a.words.length >= 2);
    if (!gAlts.length) return idxs;
    const low = j => normWord(dstSyn[j].text);
    for (const a of gAlts) {
      const words = normWords(a.words);
      for (let k = 0; k + words.length <= ws.length; k++) {
        const slice = ws.slice(k, k + words.length);
        if (!idxs.some(j => slice.includes(j))) continue;
        let ok = true;
        for (let x = 0; x < words.length; x++) {
          const j = slice[x];
          if (linked.has(j) || low(j) !== words[x]) { ok = false; break; }
        }
        if (ok) {
          const merged = [...new Set([...idxs, ...slice])].sort((a, b) => a - b);
          if (merged.length > idxs.length) return merged;
        }
      }
    }
    return idxs;
  }

  function linkedWorkSet(pairs) {
    const sb = new Set();
    for (const p of pairs || []) {
      for (const j of p.b || []) sb.add(j);
    }
    return sb;
  }

  function linkedSrcSet(pairs) {
    const sa = new Set();
    for (const p of pairs || []) {
      for (const i of p.a || []) sa.add(i);
    }
    return sa;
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

  function pickNearestRun(runs, after, ws, dstSyn, srcInfo) {
    if (!runs.length) return [];
    let best = runs[0];
    for (let i = 1; i < runs.length; i++) {
      const cand = runs[i];
      if (isCloserByProximity(cand[0], best[0], ws, after)) {
        best = cand;
      } else if (srcInfo && srcInfo.isDeity && dstSyn) {
        // Deity capitalization tie-breaker on equal proximity
        const cPos = wordSlotPos(ws, cand[0]);
        const bPos = wordSlotPos(ws, best[0]);
        const lastPos = after >= 0 ? wordSlotPos(ws, after) : -1;
        const sameDist = after >= 0 && Math.abs(cPos - lastPos) === Math.abs(bPos - lastPos);
        if (sameDist) {
          const cCap = isCapitalizedWord(dstSyn[cand[0]].text) || DEITY_PRONOUNS.has(dstSyn[cand[0]].text);
          const bCap = isCapitalizedWord(dstSyn[best[0]].text) || DEITY_PRONOUNS.has(dstSyn[best[0]].text);
          if (cCap && !bCap) best = cand;
        }
      }
    }
    return best;
  }

  // Find `words` (normalized lowercase strings) as an EXACT contiguous unlinked
  // sequence in the active Work Text (nearest to `afterIdx`).
  function findUnlinkedWords(words, dstSyn, linked, afterIdx, srcInfo) {
    words = normWords(words);
    if (!words.length) return [];
    const ws = linkableWorkIdxs(dstSyn);
    if (!ws.length) return [];
    const low = j => normWord(dstSyn[j].text);
    const after = typeof afterIdx === 'number' ? afterIdx : -1;

    const runs = [];
    for (let k = 0; k + words.length <= ws.length; k++) {
      let ok = true;
      for (let x = 0; x < words.length; x++) {
        const j = ws[k + x];
        if (linked.has(j) || low(j) !== words[x] || isAccentConflict(srcInfo, dstSyn[j].text)) {
          ok = false;
          break;
        }
      }
      if (ok) runs.push(ws.slice(k, k + words.length));
    }
    return runs.length ? pickNearestRun(runs, after, ws, dstSyn, srcInfo) : [];
  }

  // For a multi-word TM entry whose full phrase is not unlinked in the verse,
  // find the best exact unlinked sub-run or individual word hit from `words`:
  //   1. Longest contiguous unlinked sub-run (most matched words),
  //   2. On tie, highest total character length (prefers content words over short particles),
  //   3. On tie, nearest to `afterIdx`.
  function findPartialUnlinkedWords(words, dstSyn, linked, afterIdx, minLen = 1, srcInfo = null) {
    words = normWords(words);
    if (words.length < 2) return [];
    const ws = linkableWorkIdxs(dstSyn);
    if (!ws.length) return [];
    const low = j => normWord(dstSyn[j].text);
    const after = typeof afterIdx === 'number' ? afterIdx : -1;

    let best = [];
    let bestWordCount = 0;
    let bestCharLen = 0;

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
            if (linked.has(j) || low(j) !== sub[x] || isAccentConflict(srcInfo, dstSyn[j].text)) {
              ok = false;
              break;
            }
          }
          if (ok) runs.push(ws.slice(k, k + len));
        }
        if (!runs.length) continue;
        const picked = pickNearestRun(runs, after, ws, dstSyn, srcInfo);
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

  function findRootPhraseRun(words, dstSyn, linked, afterIdx, dstRootsMap, srcInfo = null) {
    words = normWords(words);
    if (words.length < 2) return [];
    const ws = linkableWorkIdxs(dstSyn);
    if (!ws.length) return [];
    const after = typeof afterIdx === 'number' ? afterIdx : -1;
    const low = j => normWord(dstSyn[j].text);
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
        if (linked.has(j) || isAccentConflict(srcInfo, dstSyn[j].text)) { ok = false; break; }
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
    return runs.length ? pickNearestRun(runs, after, ws, dstSyn, srcInfo) : [];
  }

  // Root-word matching between TM `words` and unlinked active Work Text words.
  function findRootUnlinkedWords(words, dstSyn, linked, afterIdx, dstRootsMap, srcInfo = null) {
    words = normWords(words);
    if (!words.length) return [];
    const phrase = findRootPhraseRun(words, dstSyn, linked, afterIdx, dstRootsMap, srcInfo);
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
    for (const j of ws) {
      if (linked.has(j) || isAccentConflict(srcInfo, dstSyn[j].text)) continue;
      const dstWord = normWord(dstSyn[j].text);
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
    const low = j => normWord(dstSyn[j].text);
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

    const isTagalogLinkerPair = (a, b) => {
      if (!a || !b || a === b) return false;
      if (a.length >= 3 && (a + 'ng' === b || (a.endsWith('n') && a + 'g' === b))) return true;
      if (b.length >= 3 && (b + 'ng' === a || (b.endsWith('n') && b + 'g' === a))) return true;
      return false;
    };

    const tryConsume = (j, allowFunctionWord) => {
      if (linked.has(j)) return false;
      const dw = low(j);
      const isFunc = isFunctionWord(dw);
      if (isFunc && !allowFunctionWord) return false;
      // 1. Exact case-insensitive match against any unused TM word (includes particles/pronouns like "niya")
      for (let x = 0; x < tmWords.length; x++) {
        if (!used[x] && tmWords[x] === dw) {
          used[x] = true;
          return true;
        }
      }
      // 2. Tagalog -ng/-g linker pair (works even for 3-letter words like "isa" <-> "isang")
      if (!isFunc) {
        for (let x = 0; x < tmWords.length; x++) {
          if (!used[x] && isTagalogLinkerPair(tmWords[x], dw)) {
            used[x] = true;
            return true;
          }
        }
      }
      // 3. Root / 4+ sequential char match for non-function content words
      if (!isFunc) {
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

    const result = new Set(anchorIdxs);
    let expanded = true;
    while (expanded) {
      expanded = false;
      // Expand left: adjacent word, or stepping past 1-2 intervening words within the same clause.
      // Stepping past an unlinked word only absorbs content words (e.g. "isa" in "isa pang beses"),
      // never jumping over an unlinked word to grab a stray function word/pronoun (e.g. "Sinabi na niya").
      let allInterveningLinked = true;
      for (let step = 1; step <= 3 && leftPos - step >= 0; step++) {
        const prevIdx = ws[leftPos - step + 1];
        const candIdx = ws[leftPos - step];
        if (hasClausePunctBetween(dstSyn, candIdx, prevIdx)) break;
        const allowFunc = step === 1 || allInterveningLinked;
        if (!linked.has(candIdx) && tryConsume(candIdx, allowFunc)) {
          result.add(candIdx);
          leftPos -= step;
          expanded = true;
          break;
        }
        if (CLAUSE_BREAK_WORDS.has(low(candIdx))) break;
        if (!linked.has(candIdx)) allInterveningLinked = false;
      }
      // Expand right: same rule as left
      allInterveningLinked = true;
      for (let step = 1; step <= 3 && rightPos + step < ws.length; step++) {
        const prevIdx = ws[rightPos + step - 1];
        const candIdx = ws[rightPos + step];
        if (hasClausePunctBetween(dstSyn, prevIdx, candIdx)) break;
        const allowFunc = step === 1 || allInterveningLinked;
        if (!linked.has(candIdx) && tryConsume(candIdx, allowFunc)) {
          result.add(candIdx);
          rightPos += step;
          expanded = true;
          break;
        }
        if (CLAUSE_BREAK_WORDS.has(low(candIdx))) break;
        if (!linked.has(candIdx)) allInterveningLinked = false;
      }
    }
    return [...result].sort((a, b) => a - b);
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

  // Tier 5.5: AMB Filipino Grammar, Proper-Name Transliteration & House Lexicon
  function predictFromFilipinoRules(srcInfo, dstSyn, linked, after, ws, dstRootsMap) {
    if (!srcInfo) return null;

    // 1. Greek -> Filipino proper-name transliteration (6 LXX rules + overrides)
    const nameRuns = findProperNameRuns(srcInfo, dstSyn, linked, ws);
    if (nameRuns.length) {
      const picked = pickNearestRun(nameRuns, after, ws, dstSyn, srcInfo);
      return { idxs: picked, source: 'grammar', alt: null, partial: false, rootMatch: false };
    }

    // 2. Contextual σφόδρα (G4970) napaka- prefix match (e.g., napakalaki, napakarami)
    if (srcInfo.strongs.includes('g4970')) {
      const napakaRuns = [];
      for (const j of ws) {
        if (linked.has(j)) continue;
        const w = normWord(dstSyn[j].text);
        if (w.startsWith('napaka') && w.length >= 9) napakaRuns.push([j]);
      }
      if (napakaRuns.length) {
        const picked = pickNearestRun(napakaRuns, after, ws, dstSyn, srcInfo);
        return { idxs: picked, source: 'grammar', alt: null, partial: false, rootMatch: false };
      }
    }

    // 3. AMB Strong's-keyed multi-word syntagms & house lexicon
    const gAlts = buildGrammarAlts(srcInfo);
    if (!gAlts.length) return null;

    // 3a. Multi-word exact syntagm match (e.g., "sa loob ng", "anak na lalake")
    const gMulti = pickClosestAcrossAlts(gAlts, ws, after, 2, words =>
      findUnlinkedWords(words, dstSyn, linked, after, srcInfo)
    );
    if (gMulti) {
      return { idxs: gMulti.idxs, source: 'grammar', alt: gMulti.alt, partial: false, rootMatch: false };
    }

    // 3b. Single-word exact lexicon match (expanded for finite verbs with enclitic pronoun)
    const gSingle = pickClosestAcrossAlts(gAlts, ws, after, 1, words =>
      words.length === 1 ? findUnlinkedWords(words, dstSyn, linked, after, srcInfo) : []
    );
    if (gSingle) {
      let expanded = expandVerbPronoun(gSingle.idxs, srcInfo, dstSyn, linked, ws);
      expanded = expandInfinitivePara(expanded, srcInfo, dstSyn, linked, ws);
      expanded = expandPluralMga(expanded, srcInfo, dstSyn, linked, ws);
      expanded = expandNominativeArticle(expanded, srcInfo, dstSyn, linked, ws);
      return { idxs: expanded, source: 'grammar', alt: gSingle.alt, partial: false, rootMatch: false };
    }

    // 3c. Root-word match against AMB lexicon (expanded for finite verbs with enclitic pronoun)
    const gRoot = pickClosestAcrossAlts(gAlts, ws, after, 1, words =>
      findRootUnlinkedWords(words, dstSyn, linked, after, dstRootsMap, srcInfo)
    );
    if (gRoot) {
      let expanded = expandVerbPronoun(gRoot.idxs, srcInfo, dstSyn, linked, ws);
      expanded = expandInfinitivePara(expanded, srcInfo, dstSyn, linked, ws);
      expanded = expandPluralMga(expanded, srcInfo, dstSyn, linked, ws);
      expanded = expandNominativeArticle(expanded, srcInfo, dstSyn, linked, ws);
      return { idxs: expanded, source: 'grammar', alt: gRoot.alt, partial: false, rootMatch: true };
    }

    return null;
  }

  function finalizeMemoryMatch(match, srcInfo, dstSyn, linked, after, ws, partial, rootMatch) {
    let idxs = match.idxs;
    if (srcInfo) {
      idxs = upgradeToAmbSyntagm(idxs, srcInfo, dstSyn, linked, after, ws);
      idxs = expandVerbPronoun(idxs, srcInfo, dstSyn, linked, ws);
      idxs = expandInfinitivePara(idxs, srcInfo, dstSyn, linked, ws);
      idxs = expandPluralMga(idxs, srcInfo, dstSyn, linked, ws);
      idxs = expandNominativeArticle(idxs, srcInfo, dstSyn, linked, ws);
    }
    return { idxs, source: 'memory', alt: match.alt, partial, rootMatch };
  }

  function predictWorkLink(alts, dstSyn, pairs, lastDstIdx, srcCtx = null) {
    const linked = linkedWorkSet(pairs);
    const linkedSrc = linkedSrcSet(pairs);
    const list = alts || [];
    const ws = linkableWorkIdxs(dstSyn);
    const after = typeof lastDstIdx === 'number' ? lastDstIdx : -1;
    const srcInfo = parseSourceContext(srcCtx, linkedSrc);

    const dstRootsMap = new Map();

    // Precompute single-word exact match (t1Single) and content/root match (t4) so a
    // distant non-overlapping multi-word TM hit (e.g., "sa kanila" / "sa kanyang"
    // clauses away, or a finite-verb person-mismatched phrase like 2nd-person
    // "Magmadali ka" on 3rd-person ἔσπευσεν) cannot blindly override a closer exact
    // single-word TM match (e.g., adjacent "sila") or closer root match ("nagmadali").
    const t4 = pickClosestAcrossAlts(list, ws, after, 1, words =>
      expandAdjacentTmWords(
        findRootUnlinkedWords(words, dstSyn, linked, after, dstRootsMap, srcInfo),
        words, dstSyn, linked, ws, dstRootsMap
      ),
      true
    );
    const t1Single = pickClosestAcrossAlts(list, ws, after, 1, words =>
      words.length === 1 ? findUnlinkedWords(words, dstSyn, linked, after, srcInfo) : []
    );
    const t1IsFunc = t1Single && t1Single.idxs.every(j => isFunctionWord(dstSyn[j].text));

    const shouldPreferOverPhrase = (phraseMatch, candMatch) => {
      if (!phraseMatch || !candMatch) return false;
      const phraseBadPerson = hasVerbPersonMismatch(phraseMatch.idxs, srcInfo, dstSyn);
      const candBadPerson = hasVerbPersonMismatch(candMatch.idxs, srcInfo, dstSyn);
      if (phraseBadPerson && !candBadPerson) return true;
      if (!phraseBadPerson && candBadPerson) return false;
      if (isSupersetIdxs(phraseMatch.idxs, candMatch.idxs)) return false;
      return isCloserByProximity(candMatch.idxs[0], phraseMatch.idxs[0], ws, after);
    };

    const pickCloserSingleOrRoot = phraseMatch => {
      const preferT4 = shouldPreferOverPhrase(phraseMatch, t4);
      const preferT1 = shouldPreferOverPhrase(phraseMatch, t1Single);
      if (!preferT4 && !preferT1) return null;
      if (preferT1 && preferT4) {
        if (t4.idxs.length > t1Single.idxs.length && isSupersetIdxs(t4.idxs, t1Single.idxs)) {
          return finalizeMemoryMatch(t4, srcInfo, dstSyn, linked, after, ws, t4.wordsLen > t4.idxs.length, true);
        }
        if (isCloserByProximity(t4.idxs[0], t1Single.idxs[0], ws, after)) {
          return finalizeMemoryMatch(t4, srcInfo, dstSyn, linked, after, ws, t4.wordsLen > t4.idxs.length, true);
        }
        if (isCloserByProximity(t1Single.idxs[0], t4.idxs[0], ws, after)) {
          return finalizeMemoryMatch(t1Single, srcInfo, dstSyn, linked, after, ws, false, false);
        }
        if (t1IsFunc) {
          return finalizeMemoryMatch(t4, srcInfo, dstSyn, linked, after, ws, t4.wordsLen > t4.idxs.length, true);
        }
        return finalizeMemoryMatch(t1Single, srcInfo, dstSyn, linked, after, ws, false, false);
      }
      if (preferT1) {
        return finalizeMemoryMatch(t1Single, srcInfo, dstSyn, linked, after, ws, false, false);
      }
      return finalizeMemoryMatch(t4, srcInfo, dstSyn, linked, after, ws, t4.wordsLen > t4.idxs.length, true);
    };

    // 1. Multi-word full exact unlinked match from TM, closest to last linked AWT word
    const t1Multi = pickClosestAcrossAlts(list, ws, after, 2, words =>
      findUnlinkedWords(words, dstSyn, linked, after, srcInfo),
      true
    );
    if (t1Multi) {
      const closer = pickCloserSingleOrRoot(t1Multi);
      if (closer) return closer;
      return finalizeMemoryMatch(t1Multi, srcInfo, dstSyn, linked, after, ws, false, false);
    }

    // 2. Full multi-word contiguous root-word match (e.g., "ng hari" -> "ng haring")
    const t2 = pickClosestAcrossAlts(list, ws, after, 2, words =>
      findRootPhraseRun(words, dstSyn, linked, after, dstRootsMap, srcInfo),
      true
    );
    if (t2) {
      const closer = pickCloserSingleOrRoot(t2);
      if (closer) return closer;
      return finalizeMemoryMatch(t2, srcInfo, dstSyn, linked, after, ws, false, true);
    }

    // 3. Multi-word (>= 2) partial exact unlinked sub-run containing a content word,
    //    expanded left/right to adjacent unlinked words from the same TM entry
    const t3 = pickClosestAcrossAlts(list, ws, after, 3, words =>
      expandAdjacentTmWords(
        findPartialUnlinkedWords(words, dstSyn, linked, after, 2, srcInfo),
        words, dstSyn, linked, ws, dstRootsMap
      ),
      true
    );
    if (t3) {
      const closer = pickCloserSingleOrRoot(t3);
      if (closer) return closer;
      return finalizeMemoryMatch(t3, srcInfo, dstSyn, linked, after, ws, t3.wordsLen > t3.idxs.length, false);
    }

    // 4. Single-word exact match AND root-word / 4+ sequential char match on content words:
    //    compare by proximity so a nearby content/root match (e.g., "kanilang" from "sa kanila")
    //    beats a distant single-word exact match (e.g., "kanya" at the end of the verse),
    //    and content/root matches always precede standalone function words.
    if (t1Single && t4) {
      // Expanded multi-word match covering the same anchor wins
      if (t4.idxs.length > t1Single.idxs.length && isSupersetIdxs(t4.idxs, t1Single.idxs)) {
        return finalizeMemoryMatch(t4, srcInfo, dstSyn, linked, after, ws, t4.wordsLen > t4.idxs.length, true);
      }
      // Compare bidirectional word-slot proximity first so a distant root/substring
      // match (e.g., Kaya't -> kaya) never overrides a closer exact TM match (e.g., at).
      if (isCloserByProximity(t4.idxs[0], t1Single.idxs[0], ws, after)) {
        return finalizeMemoryMatch(t4, srcInfo, dstSyn, linked, after, ws, t4.wordsLen > t4.idxs.length, true);
      }
      if (isCloserByProximity(t1Single.idxs[0], t4.idxs[0], ws, after)) {
        return finalizeMemoryMatch(t1Single, srcInfo, dstSyn, linked, after, ws, false, false);
      }
      // Exact proximity tie: prefer content/root match over a standalone function word,
      // otherwise prefer the exact match.
      if (t1IsFunc) {
        return finalizeMemoryMatch(t4, srcInfo, dstSyn, linked, after, ws, t4.wordsLen > t4.idxs.length, true);
      }
      return finalizeMemoryMatch(t1Single, srcInfo, dstSyn, linked, after, ws, false, false);
    }
    if (t1Single && !t1IsFunc) {
      return finalizeMemoryMatch(t1Single, srcInfo, dstSyn, linked, after, ws, false, false);
    }
    if (t4) {
      return finalizeMemoryMatch(t4, srcInfo, dstSyn, linked, after, ws, t4.wordsLen > t4.idxs.length, true);
    }
    if (t1Single) {
      return finalizeMemoryMatch(t1Single, srcInfo, dstSyn, linked, after, ws, false, false);
    }

    // 5. Single-word partial exact match for short (< 4 char) non-function content words,
    //    expanded left/right to adjacent unlinked words from the same TM entry
    const t5 = pickClosestAcrossAlts(list, ws, after, 2, words =>
      expandAdjacentTmWords(
        findPartialUnlinkedWords(words, dstSyn, linked, after, 1, srcInfo),
        words, dstSyn, linked, ws, dstRootsMap
      ),
      true
    );
    if (t5) return finalizeMemoryMatch(t5, srcInfo, dstSyn, linked, after, ws, t5.wordsLen > t5.idxs.length, false);

    // 5.5. AMB Filipino Grammar, Proper-Name Transliteration & House Lexicon Rules
    const gMatch = predictFromFilipinoRules(srcInfo, dstSyn, linked, after, ws, dstRootsMap);
    if (gMatch) return gMatch;

    // 6. Fallback: next unlinked non-italic word in active Work Text
    //    (expanded with adjacent matching enclitic pronoun for finite Greek verbs)
    const next = nextUnlinkedWork(dstSyn, linked, after);
    if (next >= 0) {
      let idxs = expandVerbPronoun([next], srcInfo, dstSyn, linked, ws);
      idxs = expandInfinitivePara(idxs, srcInfo, dstSyn, linked, ws);
      idxs = expandPluralMga(idxs, srcInfo, dstSyn, linked, ws);
      idxs = expandNominativeArticle(idxs, srcInfo, dstSyn, linked, ws);
      return { idxs, source: 'next', alt: null, partial: false, rootMatch: false };
    }
    return { idxs: [], source: 'none', alt: null, partial: false, rootMatch: false };
  }

  // Collect all distinct AWT matches across the verse from first word to last
  // for the manual Scan button inside the Link pill (TM + AMB Filipino rules).
  function collectAllTmMatches(alts, dstSyn, linked, srcInfo = null) {
    const ws = linkableWorkIdxs(dstSyn);
    if (!ws.length) return [];
    const list = (alts || []).concat(buildGrammarAlts(srcInfo));
    const low = j => normWord(dstSyn[j].text);
    const dstRootsMap = new Map();
    const rootsOfDst = j => {
      if (dstRootsMap.has(j)) return dstRootsMap.get(j);
      const r = extractRoots(dstSyn[j].text);
      dstRootsMap.set(j, r);
      return r;
    };

    const byKey = new Map();
    const addMatch = (idxs, alt, partial, rootMatch, sourceOverride = null) => {
      if (!idxs || !idxs.length) return;
      const key = idxs.join(',');
      const src = sourceOverride || (alt && alt.grammar ? 'grammar' : 'memory');
      if (!byKey.has(key)) byKey.set(key, { idxs, source: src, alt, partial, rootMatch });
    };

    // 0. Proper-name transliteration & σφόδρα napaka- hits
    if (srcInfo) {
      for (const run of findProperNameRuns(srcInfo, dstSyn, linked, ws)) {
        addMatch(run, null, false, false, 'grammar');
      }
      if (srcInfo.strongs.includes('g4970')) {
        for (const j of ws) {
          if (linked.has(j)) continue;
          const w = low(j);
          if (w.startsWith('napaka') && w.length >= 9) addMatch([j], null, false, false, 'grammar');
        }
      }
    }

    // 1. All full exact contiguous matches
    for (const a of list) {
      const words = normWords((a && a.words) || []);
      if (!words.length) continue;
      for (let k = 0; k + words.length <= ws.length; k++) {
        let ok = true;
        for (let x = 0; x < words.length; x++) {
          const j = ws[k + x];
          if (linked.has(j) || low(j) !== words[x] || isAccentConflict(srcInfo, dstSyn[j].text)) {
            ok = false;
            break;
          }
        }
        if (ok) {
          const idxs = ws.slice(k, k + words.length);
          let expanded = expandVerbPronoun(idxs, srcInfo, dstSyn, linked, ws);
          expanded = expandInfinitivePara(expanded, srcInfo, dstSyn, linked, ws);
          expanded = expandPluralMga(expanded, srcInfo, dstSyn, linked, ws);
          expanded = expandNominativeArticle(expanded, srcInfo, dstSyn, linked, ws);
          addMatch(expanded, a, false, false);
        }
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
          if (linked.has(j) || isAccentConflict(srcInfo, dstSyn[j].text)) { ok = false; break; }
          if (low(j) === words[x]) continue;
          if (sharedRootScore(tmRoots[x], rootsOfDst(j)) >= 3) hasRootHit = true;
          else { ok = false; break; }
        }
        if (ok && hasRootHit) addMatch(ws.slice(k, k + words.length), a, false, true);
      }
    }

    // 3. All root-word / 4+ sequential char matches on content words,
    //    expanded left/right to adjacent words from the same TM entry
    for (const a of list) {
      const words = normWords((a && a.words) || []);
      if (!words.length) continue;
      const tmRoots = words.map(w => extractRoots(w));
      for (const j of ws) {
        if (linked.has(j) || isAccentConflict(srcInfo, dstSyn[j].text)) continue;
        const dstWord = low(j);
        if (isFunctionWord(dstWord)) continue;
        const dRoots = rootsOfDst(j);
        let hit = false;
        for (let x = 0; x < words.length; x++) {
          if (wordAffinityScore(words[x], tmRoots[x], dstWord, dRoots) > 0) { hit = true; break; }
        }
        if (hit) {
          let exp = expandAdjacentTmWords([j], words, dstSyn, linked, ws, dstRootsMap);
          exp = expandVerbPronoun(exp, srcInfo, dstSyn, linked, ws);
          exp = expandInfinitivePara(exp, srcInfo, dstSyn, linked, ws);
          exp = expandPluralMga(exp, srcInfo, dstSyn, linked, ws);
          exp = expandNominativeArticle(exp, srcInfo, dstSyn, linked, ws);
          addMatch(exp, a, words.length > exp.length, true);
        }
      }
    }

    return [...byKey.values()].sort((a, b) => a.idxs[0] - b.idxs[0] || a.idxs.length - b.idxs.length);
  }

  // Scan from the first word of the verse to the last (wrapping around) for the
  // next matching AWT word(s) — BOTH linked and unlinked — strictly after
  // `currentMarkIdxs`, so users can review or reconfirm already-linked words.
  // Falls back to stepping through all non-italic words first-to-last if no other match exists.
  function scanNextWorkMatch(alts, dstSyn, pairs, currentMarkIdxs, srcCtx = null) {
    // Empty set so linked AWT words are included alongside unlinked ones.
    const includeAll = new Set();
    const cur = (currentMarkIdxs || []).slice().sort((a, b) => a - b);
    const curKey = cur.join(',');
    const curStart = cur.length ? cur[0] : -1;
    const srcInfo = parseSourceContext(srcCtx);

    const matches = collectAllTmMatches(alts, dstSyn, includeAll, srcInfo);
    if (matches.length) {
      const afterCur = matches.find(m => m.idxs[0] > curStart && m.idxs.join(',') !== curKey);
      if (afterCur) return afterCur;
      const wrapped = matches.find(m => m.idxs.join(',') !== curKey);
      if (wrapped) return wrapped;
    }

    // No other match available: step through all non-italic words first-to-last
    const next = nextUnlinkedWork(dstSyn, includeAll, curStart);
    if (next >= 0) return { idxs: [next], source: 'next', alt: null, partial: false, rootMatch: false };
    return { idxs: [], source: 'none', alt: null, partial: false, rootMatch: false };
  }

  // Trim overlapping edge tokens from `baseIdxs` that are strongly claimed by
  // a lookahead Source word (`claimedSet`), never removing the last remaining
  // content word from `baseIdxs`.
  function trimEdgeOverlap(baseIdxs, claimedSet, dstSyn) {
    let start = 0;
    let end = baseIdxs.length;
    const hasContentRemaining = (lo, hi) => {
      for (let i = lo; i < hi; i++) {
        if (!isFunctionWord(dstSyn[baseIdxs[i]].text)) return true;
      }
      return false;
    };
    // Trim right edge first (most common dangling case: "inihain [sa]" before "sa kanila")
    while (end - start > 1 && claimedSet.has(baseIdxs[end - 1])) {
      if (!hasContentRemaining(start, end - 1)) break;
      end--;
    }
    // Trim left edge if a preceding lookahead strongly claimed it
    while (end - start > 1 && claimedSet.has(baseIdxs[start])) {
      if (!hasContentRemaining(start + 1, end)) break;
      start++;
    }
    return baseIdxs.slice(start, end);
  }

  // 3-word lookahead batch ASP predictor:
  // Evaluates the current Source Text word (`batch[0]`) together with the next
  // 1-2 unlinked Source Text words (`batch[1]`, `batch[2]`). If a following word
  // has a strong full match (e.g., `αὐτοῖς` -> full exact TM "sa kanila") that
  // overlaps a dangling edge word of `batch[0]`'s partial/expanded prediction
  // (e.g., `παρέθηκεν` -> "niya inihain sa" from "ihain sa mga tao"), trim that
  // claimed edge word from `batch[0]` so it stays reserved for the next word.
  function predictWorkLinkBatch(batch, dstSyn, pairs, lastDstIdx) {
    if (!batch || !batch.length) {
      return { idxs: [], source: 'none', alt: null, partial: false, rootMatch: false, lookahead: [] };
    }
    const s0 = batch[0];
    const base0 = predictWorkLink(s0.alts || [], dstSyn, pairs, lastDstIdx, s0.srcCtx || null);
    if (!ASP_RULES.lookaheadBatch || batch.length < 2 || !base0.idxs || base0.idxs.length < 2 || base0.source === 'none' || base0.source === 'next') {
      return { ...base0, lookahead: [base0] };
    }

    const lookahead = [base0];
    const claimed = new Set();
    let curPairs = (pairs || []).slice();
    let curLast = base0.idxs[0];

    for (let k = 1; k < batch.length; k++) {
      const sk = batch[k];
      if (!sk) continue;
      // Predict sk against the current verse state (without locking base0's edge
      // words yet) so sk can reveal full exact multi-word phrases like "sa kanila".
      const pk = predictWorkLink(sk.alts || [], dstSyn, curPairs, curLast, sk.srcCtx || null);
      lookahead.push(pk);

      const isStrongMemory = pk.source === 'memory' && !pk.partial;
      const isStrongGrammar = pk.source === 'grammar' && !pk.partial;
      if ((isStrongMemory || isStrongGrammar) && pk.idxs.length) {
        const overlapping = base0.idxs.filter(j => pk.idxs.includes(j));
        if (overlapping.length) {
          const allOverlapAreFunc = overlapping.every(j => isFunctionWord(dstSyn[j].text));
          const baseIsFullExact = base0.source === 'memory' && !base0.partial && !base0.rootMatch;
          const pkIsSingleFuncOnly = pk.idxs.length === 1 && allOverlapAreFunc;
          const canClaimFuncOverlap = allOverlapAreFunc && !(baseIsFullExact && pkIsSingleFuncOnly);
          const pkIsStrongerPhrase = isStrongMemory && pk.idxs.length >= 2 && (base0.partial || base0.rootMatch);
          if (base0.partial || canClaimFuncOverlap || pkIsStrongerPhrase) {
            for (const j of overlapping) claimed.add(j);
          }
        }
        // Reserve pk's words so batch[k+1] stays non-overlapping as well
        curPairs.push({ a: [-k], b: pk.idxs.slice() });
        curLast = pk.idxs[pk.idxs.length - 1];
      }
    }

    if (!claimed.size) {
      return { ...base0, lookahead };
    }
    const trimmed = trimEdgeOverlap(base0.idxs, claimed, dstSyn);
    if (!trimmed.length || trimmed.length === base0.idxs.length) {
      return { ...base0, lookahead };
    }
    const resolved = { ...base0, idxs: trimmed, partial: true, lookahead };
    lookahead[0] = resolved;
    return resolved;
  }

  const api = {
    extractRoots,
    transliterateGreekName,
    parseSourceContext,
    findUnlinkedWords,
    findPartialUnlinkedWords,
    findRootUnlinkedWords,
    nextUnlinkedWork,
    predictWorkLink,
    predictWorkLinkBatch,
    scanNextWorkMatch,
    exportAspEngine,
    importAspEngine,
    resetAspEngine,
    getAspEngineInfo,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TbmPredict = api;
})(typeof window !== 'undefined' ? window : globalThis);
