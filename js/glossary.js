import { newId } from './model.js';

/**
 * Looks up abbreviations for one pattern: pattern-specific entries win, then entries for the
 * pattern's terminology (US/UK), then entries that are the same in both.
 */
export class Glossary {
  constructor(entries, terminology) {
    const usable = entries.filter((e) => !e.terminology || e.terminology === terminology);
    const rank = (e) => (e.patternId ? 0 : e.terminology ? 1 : 2);
    usable.sort((a, b) => rank(a) - rank(b));
    this.byKey = new Map();
    for (const e of usable) {
      const key = e.abbreviation.trim().toLowerCase();
      if (key && !this.byKey.has(key)) this.byKey.set(key, e);
    }
    const keys = [...this.byKey.keys()].sort((a, b) => b.length - a.length);
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
    this.regex = keys.length
      ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${keys.map(esc).join('|')})(?![\\p{L}\\p{N}])`, 'giu')
      : null;
  }

  /** [{ start, end, entry }] for each known abbreviation in text (end exclusive). */
  find(text) {
    if (!this.regex || !text) return [];
    const out = [];
    for (const m of text.matchAll(this.regex)) {
      const entry = this.byKey.get(m[0].toLowerCase().replace(/\s+/g, ' '));
      if (entry) out.push({ start: m.index, end: m.index + m[0].length, entry });
    }
    return out;
  }
}

export function seedCategories() {
  return ['Amigurumi', 'Wearables', 'Home', 'Baby', 'Accessories'].map((name, i) => ({ id: newId(), name, sortOrder: i }));
}

export function seedGlossary() {
  const e = (abbreviation, meaning, terminology = null) => ({ id: newId(), abbreviation, meaning, patternId: null, terminology });
  return [
    e('ch', 'chain'), e('sl st', 'slip stitch'), e('st', 'stitch'), e('sts', 'stitches'),
    e('MR', 'magic ring (adjustable ring)'), e('inc', 'increase: 2 stitches in the same stitch'),
    e('dec', 'decrease: work 2 stitches together'),
    e('invdec', 'invisible decrease: insert hook in the front loops of the next 2 sts, yarn over, pull through, finish the stitch'),
    e('BLO', 'back loop only'), e('FLO', 'front loop only'), e('rep', 'repeat'), e('rnd', 'round'),
    e('sk', 'skip'), e('sp', 'space'), e('yo', 'yarn over (UK: yarn round hook, yrh)'),
    e('yrh', 'yarn round hook (US: yarn over, yo)'), e('tog', 'together'), e('RS', 'right side'),
    e('WS', 'wrong side'), e('FO', 'fasten off'), e('pm', 'place marker'), e('beg', 'beginning'),
    e('sc', 'single crochet (UK: double crochet, dc)', 'US'),
    e('hdc', 'half double crochet (UK: half treble, htr)', 'US'),
    e('dc', 'double crochet (UK: treble, tr)', 'US'),
    e('tr', 'treble crochet (UK: double treble, dtr)', 'US'),
    e('dtr', 'double treble (UK: triple treble, ttr)', 'US'),
    e('dc', 'double crochet (US: single crochet, sc)', 'UK'),
    e('htr', 'half treble (US: half double crochet, hdc)', 'UK'),
    e('tr', 'treble (US: double crochet, dc)', 'UK'),
    e('dtr', 'double treble (US: treble, tr)', 'UK'),
    e('ttr', 'triple treble (US: double treble, dtr)', 'UK'),
  ];
}
