// Turns pasted lines into parts and steps, the same rules as the Android app's StepParser.
//  - Each non-blank line becomes one step.
//  - A line ending in ":" (like "Head:" or "Arms x2:") or starting with "#" starts a new part.
//  - A label at the start ("R1", "Rnd 5:", "Round 3-4", "1.", "2)") becomes the step label.
//  - A count at the end ("(18)", "[18 sts]", "= 18", " - 18 sts") becomes the stitch count.

const bullet = /^(?:[-*•·]\s+)/;
const RANGE = '\\d+(?:\\s*(?:-|–|—|to)\\s*\\d+)?';
// Row words in English and Arabic: "Rnd", "Row", "R", and "لفة" / "صف" / "ل" (round, row).
const WORD = '(?:rounds?|rnds?|rds?|rows?|r|اللفة|لفة|الصف|صف|ل)';
// "R4-R6" and "ل3-ل4" repeat the word after the dash.
const WORD_RANGE = `\\d+(?:\\s*(?:-|–|—|to|إلى|الى)\\s*(?:${WORD}\\.?\\s*)?\\d+)?`;
const wordLabel = new RegExp(`^(${WORD}\\.?\\s*${WORD_RANGE})\\s*[:.)\\-–—]?\\s*`, 'i');
const wordLabelWhole = new RegExp(`^(${WORD}\\.?\\s*${WORD_RANGE})\\s*[:.)\\-–—]?\\s*$`, 'i');
const numberLabel = new RegExp(`^(${RANGE})\\s*[.):]\\s*`);
const numberLabelWhole = new RegExp(`^(${RANGE})\\s*[.):]\\s*$`);
const trailingCount = new RegExp(
  '\\s*(?:' +
    '\\(\\s*(\\d+)\\s*(?:sts?|stitches)?\\s*\\)' +
    '|\\[\\s*(\\d+)\\s*(?:sts?|stitches)?\\s*\\]' +
    '|\\{\\s*(\\d+)\\s*\\}' +
    '|(?:^|\\s)[=—–\\-]\\s*(\\d+)\\s*(?:sts?|stitches)?' +
    ')\\s*\\.?\\s*$',
  'i',
);
const quantitySuffix = /\s*(?:[x×]\s*(\d+)|\(\s*(?:make\s*|x\s*)?(\d+)\s*\)|make\s+(\d+))\s*$/i;

const firstGroup = (m) => m.slice(1).find((g) => g !== undefined && g !== '');

export function parseHeader(line) {
  let name;
  if (line.startsWith('#')) {
    name = line.replace(/^#+/, '').trim().replace(/:$/, '').trim();
  } else if (line.endsWith(':') && line.length <= 50) {
    const body = line.slice(0, -1).trim();
    if (wordLabelWhole.test(body) || numberLabelWhole.test(`${body}:`) || !body) return null;
    name = body;
  } else {
    return null;
  }
  if (!name) return null;
  const q = quantitySuffix.exec(name);
  if (q) {
    const n = parseInt(firstGroup(q) || '1', 10) || 1;
    return { name: name.slice(0, q.index).trim() || name, quantity: Math.min(99, Math.max(1, n)) };
  }
  return { name, quantity: 1 };
}

function normalizeLabel(label) {
  const compact = label.trim()
    .replace(/\s+(?:to|إلى|الى)\s+/gi, '-')
    .replace(/\s*[-–—]\s*/g, '-')
    .replace(/-(?:rounds?|rnds?|rds?|rows?|r|اللفة|لفة|الصف|صف|ل)\.?\s*(?=\d)/i, '-'); // "R4-R6" → "R4-6
  const m = /^([A-Za-z]+)\.?\s*(.*)$/.exec(compact);
  if (!m) return compact;
  const word = m[1][0].toUpperCase() + m[1].slice(1);
  const space = word.length === 1 ? '' : ' ';
  return `${word}${space}${m[2]}`.trim();
}

export function parseStep(line) {
  let rest = line;
  let label = '';
  const m = wordLabel.exec(rest) || numberLabel.exec(rest);
  if (m) {
    label = normalizeLabel(m[1]);
    rest = rest.slice(m[0].length);
  }
  let stitchCount = null;
  const c = trailingCount.exec(rest);
  if (c) {
    stitchCount = parseInt(firstGroup(c), 10);
    if (Number.isNaN(stitchCount)) stitchCount = null;
    rest = rest.slice(0, c.index);
  }
  return { label, text: rest.trim(), stitchCount };
}

/** Returns [{ name: string|null, quantity, steps: [{label, text, stitchCount}] }]. */
export function parse(input) {
  const result = [];
  let name = null;
  let quantity = 1;
  let steps = [];
  let started = false;
  const flush = () => { if (started || steps.length) result.push({ name, quantity, steps }); };
  for (const raw of (input || '').split(/\r?\n/)) {
    const line = raw.trim().replace(bullet, '').trim();
    if (!line) continue;
    const header = parseHeader(line);
    if (header) {
      flush();
      name = header.name;
      quantity = header.quantity;
      steps = [];
      started = true;
    } else {
      steps.push(parseStep(line));
    }
  }
  flush();
  return result;
}
