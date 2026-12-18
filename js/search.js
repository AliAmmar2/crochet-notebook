// Search folding and matching, the same rules as the Android app (SearchText / SearchQuery):
// lower case, Arabic diacritics and tatweel removed, أ إ آ ٱ → ا, ى → ي, ة → ه.

export function isIgnorable(c) {
  const n = c.charCodeAt(0);
  return (n >= 0x064b && n <= 0x065f) || n === 0x0670 || n === 0x0640 ||
    (n >= 0x0610 && n <= 0x061a) || (n >= 0x06d6 && n <= 0x06ed);
}

function fold(c) {
  switch (c) {
    case 'أ': case 'إ': case 'آ': case 'ٱ': return 'ا';
    case 'ى': return 'ي';
    case 'ة': return 'ه';
    default: {
      const l = c.toLowerCase();
      return l.length === 1 ? l : c; // keep one character per character so ranges map back
    }
  }
}

/** The folded text, plus for each of its characters the index of the original character. */
export function normalizeWithMap(text) {
  let out = '';
  const map = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!isIgnorable(c)) { out += fold(c); map.push(i); }
  }
  return [out, map];
}

export const normalize = (text) => normalizeWithMap(text)[0];

const separators = /[^\p{L}\p{N}]+/u;
const letterOrDigit = /[\p{L}\p{N}]/u;

/** Folded words of the query, at most 8. */
export function tokens(raw) {
  return normalize(raw || '').split(separators).filter(Boolean).slice(0, 8);
}

/** [start, endInclusive] ranges in text where a word starts with one of the tokens. */
export function highlightRanges(text, toks) {
  if (!toks.length || !text) return [];
  const [lower, map] = normalizeWithMap(text);
  const ranges = [];
  let i = 0;
  while (i < lower.length) {
    const wordStart = i === 0 || !letterOrDigit.test(lower[i - 1]);
    if (wordStart && letterOrDigit.test(lower[i])) {
      let best = 0;
      for (const t of toks) if (t.length > best && lower.startsWith(t, i)) best = t.length;
      if (best) {
        let end = map[i + best - 1];
        while (end + 1 < text.length && isIgnorable(text[end + 1])) end++;
        ranges.push([map[i], end]);
        i += best;
        continue;
      }
    }
    i++;
  }
  return ranges;
}

export const matches = (text, toks) => highlightRanges(text, toks).length > 0;

/** Every token must start a word in the title or one of the tags ("bun" finds "Bunny"). */
export function patternMatches(title, tags, toks) {
  const words = normalize([title, ...tags].join(' ')).split(separators).filter(Boolean);
  return toks.every((t) => words.some((w) => w.startsWith(t)));
}

/** True when the text has any Arabic (or Hebrew) letter in it: such text reads right to left. */
export function isRtlText(text) {
  return /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/.test(text || '');
}

/** dir for an element showing text: right to left when it has any Arabic, else automatic. */
export const dirFor = (text) => (isRtlText(text) ? 'rtl' : 'auto');
