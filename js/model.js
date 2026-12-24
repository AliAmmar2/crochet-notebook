// Pattern documents in the same shape as the Android app's backup (PatternDoc):
// { pattern, tags, hooks, yarns, photos, sections: [{ section, steps }], glossary }

export const newId = () => (crypto.randomUUID ? crypto.randomUUID() : fallbackUuid());

function fallbackUuid() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const YARN_WEIGHTS = [
  ['LACE', 'Lace (0)'],
  ['FINGERING', 'Fingering / Sock (1)'],
  ['SPORT', 'Sport (2)'],
  ['DK', 'DK / Light (3)'],
  ['WORSTED', 'Worsted / Aran (4)'],
  ['CHUNKY', 'Chunky / Bulky (5)'],
  ['SUPER_BULKY', 'Super bulky (6)'],
  ['JUMBO', 'Jumbo (7)'],
];
const weightLabel = (w) => (YARN_WEIGHTS.find(([k]) => k === w) || [null, w])[1];

/** "Brand · Weight · Colour · Amount", leaving out what isn't filled in. */
export const yarnText = (y) => [y.brand, y.weight ? weightLabel(y.weight) : '', y.color, y.amount]
  .filter((x) => x && x.trim()).join(' · ');

/** Where the pattern is from: one book, person or link per line. */
export const sourcesOf = (p) => p.source.split('\n').map((x) => x.trim()).filter(Boolean);

export function newPatternEntity(id, now, isFreeText) {
  return {
    id, title: '', categoryId: null, terminology: 'US', finishedSize: '', estimatedTime: '',
    source: '', notes: '', isFavorite: false, coverPhotoId: null, createdAt: now, updatedAt: now,
    lastWorkedAt: null, deletedAt: null, isFreeText: !!isFreeText, body: '',
  };
}

export function newSection(patternId, name = '', quantity = 1) {
  return {
    section: { id: newId(), patternId, name, position: 0, quantity, notes: '', linkedSectionId: null, linkNote: '' },
    steps: [],
  };
}

export function newStep(sectionId, s = {}) {
  return { id: newId(), sectionId, position: 0, label: s.label || '', text: s.text || '', stitchCount: s.stitchCount ?? null, note: '' };
}

/** A new, empty free-text pattern. */
export function newDoc(now) {
  return {
    pattern: newPatternEntity(newId(), now, true),
    tags: [], hooks: [], yarns: [], photos: [], sections: [], glossary: [],
  };
}

/** Fills in anything missing (older backups) and sorts by position. */
export function cleanDoc(d) {
  const p = { ...newPatternEntity(d.pattern.id, 0, false), ...d.pattern };
  return {
    pattern: p,
    tags: [...(d.tags || [])],
    hooks: [...(d.hooks || [])].sort((a, b) => a - b),
    yarns: [...(d.yarns || [])].sort((a, b) => (a.position || 0) - (b.position || 0)),
    photos: [...(d.photos || [])].sort((a, b) => (a.position || 0) - (b.position || 0)),
    sections: [...(d.sections || [])]
      .sort((a, b) => (a.section.position || 0) - (b.section.position || 0))
      .map((s) => ({
        section: { notes: '', linkedSectionId: null, linkNote: '', quantity: 1, name: '', ...s.section },
        steps: [...(s.steps || [])].sort((a, b) => (a.position || 0) - (b.position || 0))
          .map((st) => ({ label: '', text: '', stitchCount: null, note: '', ...st })),
      })),
    glossary: [...(d.glossary || [])],
  };
}

/** Writes positions from list order, the way the Android app stores them. */
export function withPositions(doc) {
  return {
    ...doc,
    yarns: doc.yarns.map((y, i) => ({ ...y, patternId: doc.pattern.id, position: i })),
    photos: doc.photos.map((p, i) => ({ ...p, patternId: doc.pattern.id, position: i })),
    sections: doc.sections.map((s, i) => ({
      section: { ...s.section, patternId: doc.pattern.id, position: i },
      steps: s.steps.map((st, j) => ({ ...st, sectionId: s.section.id, position: j })),
    })),
    glossary: doc.glossary.map((g) => ({ ...g, patternId: doc.pattern.id })),
  };
}

/** "Same as Arm — stop after Rnd 8", for a part that repeats another part's steps. */
export const sameAsText = (source, section) =>
  `Same as ${source.section.name.trim() || 'another part'}${section.linkNote.trim() ? ` — ${section.linkNote.trim()}` : ''}`;

export const sectionById = (doc, id) => (id ? doc.sections.find((s) => s.section.id === id) : null);

/**
 * Pattern pages (screenshots or photos of the pattern itself) are photos marked kind: 'page'.
 * Android keeps them as ordinary photos; the web app shows them full size as the pattern.
 */
export const isPage = (ph) => ph.kind === 'page';
export const pagesOf = (doc) => doc.photos.filter(isPage);
export const picturesOf = (doc) => doc.photos.filter((ph) => !isPage(ph));
/** A pattern that is only its pages (nothing written), where US/UK stitch names don't apply. */
export const isPageOnly = (doc) => doc.pattern.isFreeText && !doc.pattern.body.trim() && pagesOf(doc).length > 0;

/** The cover: the chosen picture, else the first one (never a pattern page). Null means the app
 *  logo is shown: there are no pictures, or the user chose the logo (coverPhotoId 'logo'). */
export function coverPhoto(doc) {
  if (doc.pattern.coverPhotoId === 'logo') return null;
  const pics = picturesOf(doc);
  return pics.find((p) => p.id === doc.pattern.coverPhotoId) || pics[0] || null;
}

export function isBlank(doc) {
  const p = doc.pattern;
  return !p.title.trim() && !doc.tags.length && !doc.hooks.length && !doc.yarns.length &&
    !doc.photos.length && !p.notes.trim() && !p.source.trim() && !p.finishedSize.trim() &&
    !p.estimatedTime.trim() && !doc.glossary.length && !p.body.trim() &&
    doc.sections.every((s) => !s.section.name.trim() && !s.section.notes.trim() &&
      s.steps.every((st) => !st.text.trim() && !st.label.trim()));
}

export function formatHook(mm) {
  return `${Number.isInteger(mm) ? mm : String(mm)} mm`;
}

/** Sections a section may link to ("same as"): no chains, no self-links. */
export function linkTargets(doc, sectionId) {
  if (doc.sections.some((s) => s.section.linkedSectionId === sectionId)) return [];
  return doc.sections.filter((s) => s.section.id !== sectionId && !s.section.linkedSectionId);
}

/** Removes a section; sections that linked to it get their own copy of its steps first. */
export function removeSection(doc, sectionId) {
  const removed = sectionById(doc, sectionId);
  if (!removed) return doc;
  const sections = doc.sections.filter((s) => s.section.id !== sectionId).map((s) => {
    if (s.section.linkedSectionId !== sectionId) return s;
    const copied = removed.steps.map((st) => ({ ...st, id: newId(), sectionId: s.section.id }));
    const notes = [s.section.notes.trim(), s.section.linkNote.trim()].filter(Boolean).join('\n');
    return { section: { ...s.section, linkedSectionId: null, linkNote: '', notes }, steps: [...copied, ...s.steps] };
  });
  return { ...doc, sections };
}

const isEmptyUnnamed = (s) => !s.section.name.trim() && !s.section.linkedSectionId &&
  s.steps.every((st) => !st.text.trim() && !st.label.trim());

/** Adds parsed lines: lines before the first header go into the target part. */
export function insertParsed(doc, targetSectionId, parsed) {
  if (!parsed.length) return doc;
  const sections = [...doc.sections];
  let targetIndex = targetSectionId ? sections.findIndex((s) => s.section.id === targetSectionId) : -1;
  const emptyStarter = !targetSectionId && sections.length === 1 && isEmptyUnnamed(sections[0]);
  if (emptyStarter) targetIndex = 0;
  let insertAt = targetIndex >= 0 ? targetIndex + 1 : sections.length;
  let rest = parsed;
  if (targetIndex >= 0 && parsed[0].name === null) {
    const s = sections[targetIndex];
    const kept = s.steps.filter((st) => st.text.trim() || st.label.trim());
    sections[targetIndex] = { ...s, steps: [...kept, ...parsed[0].steps.map((p) => newStep(s.section.id, p))] };
    rest = parsed.slice(1);
  } else if (emptyStarter) {
    sections.splice(0, 1);
    insertAt = 0;
  }
  for (const p of rest) {
    const s = newSection(doc.pattern.id, p.name || '', p.quantity);
    s.steps = p.steps.map((st) => newStep(s.section.id, st));
    sections.splice(insertAt++, 0, s);
  }
  return { ...doc, sections };
}

/** Joins parts and steps into one free-text block (converting back gives the same parts). */
export function toFreeText(doc) {
  const blocks = [];
  for (const s of doc.sections) {
    const sec = s.section;
    let header = null;
    if (sec.name.trim()) header = sec.name + (sec.quantity > 1 ? ` x${sec.quantity}` : '');
    else if (sec.quantity > 1) header = `Part x${sec.quantity}`;
    else if (doc.sections.length > 1) header = 'Part';
    const lines = [];
    if (header) lines.push(`${header}:`);
    const src = sectionById(doc, sec.linkedSectionId);
    if (src) lines.push(`Same as ${src.section.name.trim() || 'the part above'}${sec.linkNote.trim() ? ` — ${sec.linkNote}` : ''}`);
    if (sec.notes.trim()) lines.push(sec.notes);
    for (const st of s.steps) {
      if (!st.text.trim() && !st.label.trim()) continue;
      const label = st.label.trim() ? `${st.label}: ` : '';
      const count = st.stitchCount != null ? ` (${st.stitchCount})` : '';
      lines.push(`${label}${st.text}${count}`.trim());
      if (st.note.trim()) lines.push(st.note);
    }
    if (lines.length) blocks.push(lines.join('\n'));
  }
  const body = [doc.pattern.body, blocks.join('\n\n')].filter((t) => t.trim()).join('\n\n');
  return { ...doc, pattern: { ...doc.pattern, isFreeText: true, body }, sections: [] };
}

/** Checkable steps in work mode; a "make 2" part has each step twice. */
export function workSteps(doc) {
  const out = [];
  for (const s of doc.sections) {
    const source = sectionById(doc, s.section.linkedSectionId)?.steps || [];
    for (let copy = 0; copy < Math.max(1, s.section.quantity); copy++) {
      for (const st of source) out.push({ section: s, copyIndex: copy, step: st, fromLink: true });
      for (const st of s.steps) out.push({ section: s, copyIndex: copy, step: st, fromLink: false });
    }
  }
  return out;
}

export const doneKey = (patternId, sectionId, stepId, copyIndex) => `${patternId}|${sectionId}|${stepId}|${copyIndex}`;

export function ordinal(n) {
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
}

export function duplicateDoc(doc, now) {
  const id = newId();
  const sectionIds = new Map(doc.sections.map((s) => [s.section.id, newId()]));
  const photoIds = new Map(doc.photos.map((p) => [p.id, newId()]));
  return withPositions({
    pattern: {
      ...doc.pattern, id, title: doc.pattern.title ? `${doc.pattern.title} (copy)` : '', createdAt: now, updatedAt: now,
      lastWorkedAt: null, deletedAt: null, isFavorite: false, coverPhotoId: photoIds.get(doc.pattern.coverPhotoId) || null,
    },
    tags: [...doc.tags],
    hooks: [...doc.hooks],
    yarns: doc.yarns.map((y) => ({ ...y, id: newId() })),
    photos: doc.photos.map((p) => ({ ...p, id: photoIds.get(p.id) })), // the image files are shared
    sections: doc.sections.map((s) => ({
      section: { ...s.section, id: sectionIds.get(s.section.id), linkedSectionId: sectionIds.get(s.section.linkedSectionId) || null },
      steps: s.steps.map((st) => ({ ...st, id: newId() })),
    })),
    glossary: doc.glossary.map((g) => ({ ...g, id: newId() })),
  });
}
