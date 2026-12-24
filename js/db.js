// Everything is kept in the browser's IndexedDB on this device. If Google Drive sync is turned on
// (sync.js), changes are also copied to the app's own folder in the user's Drive.
import { seedCategories, seedGlossary } from './glossary.js';
import { cleanDoc, withPositions, doneKey, duplicateDoc } from './model.js';
import { canonical, stateOf, textHash } from './merge.js';

const DB_NAME = 'crochet-notebook';
const STORES = ['patterns', 'categories', 'glossary', 'progress', 'done', 'photos', 'meta'];
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('patterns', { keyPath: 'pattern.id' });
        db.createObjectStore('categories', { keyPath: 'id' });
        db.createObjectStore('glossary', { keyPath: 'id' });
        db.createObjectStore('progress', { keyPath: 'patternId' });
        db.createObjectStore('done'); // key: doneKey(...), value: StepDone record
        db.createObjectStore('photos'); // key: file name, value: Blob
        db.createObjectStore('meta');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

const wrap = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

/** Runs fn(stores) in one transaction and resolves when it commits. */
async function tx(names, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(names, mode);
    const stores = Object.fromEntries(names.map((n) => [n, t.objectStore(n)]));
    let result;
    Promise.resolve(fn(stores)).then((r) => { result = r; }, (e) => { reject(e); t.abort(); });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Cancelled'));
  });
}

const all = (store) => wrap(store.getAll());

// ---- Change tracking for sync ----
// meta 'chg:<patternId>'  = when the pattern itself was last changed,
// meta 'st:<patternId>'   = when its star, trash, counters… changed: { fav, trash, worked, count, scroll },
// meta 'base:<patternId>' = { t, h } the version this device and Drive last had in common,
// meta 'del:<patternId>'  = when it was deleted for good, meta 'cat:<categoryId>' = { t, del }.
const mark = (s, id, t = Date.now()) => { s.meta.put(t, `chg:${id}`); };
const FLAGS = { isFavorite: 'fav', deletedAt: 'trash', lastWorkedAt: 'worked' };
async function markState(s, id, names, before = {}) {
  const st = { ...before, ...(await wrap(s.meta.get(`st:${id}`))) };
  for (const n of names) st[n] = Date.now();
  s.meta.put(st, `st:${id}`);
}
/** doc with the star, trash and last-worked dates of `from` (they are changed on their own). */
const withFlags = (doc, from) => (from ? {
  ...doc, pattern: { ...doc.pattern, ...Object.fromEntries(Object.keys(FLAGS).map((k) => [k, from.pattern[k]])) },
} : doc);
const markCat = (s, id, del = false) => { s.meta.put({ t: Date.now(), del }, `cat:${id}`); };
const notify = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event('crochet-changed')); };
/** A read-write transaction that always includes meta, and tells sync afterwards. */
async function wtx(names, fn) {
  const r = await tx([...new Set([...names, 'meta'])], 'readwrite', fn);
  notify();
  return r;
}

export async function init() {
  const seeded = await tx(['meta'], 'readonly', (s) => wrap(s.meta.get('seeded')));
  if (!seeded) {
    await tx(['categories', 'glossary', 'meta'], 'readwrite', (s) => {
      seedCategories().forEach((c) => s.categories.put(c));
      seedGlossary().forEach((g) => s.glossary.put(g));
      s.meta.put(true, 'seeded');
    });
  }
  // Ask the browser to keep this data even when storage runs low.
  try { await navigator.storage?.persist?.(); } catch { /* not supported */ }
}

export const getMeta = (key) => tx(['meta'], 'readonly', (s) => wrap(s.meta.get(key)));
export const setMeta = (key, value) => tx(['meta'], 'readwrite', (s) => { s.meta.put(value, key); });

/** The words on the crochet keyboard, kept as { list, t } so the newer list wins in a sync. */
export const saveKeyboardWords = (list) => wtx([], (s) => { s.meta.put({ list, t: Date.now() }, 'keyboardWords'); });

export async function allPatterns() {
  const list = await tx(['patterns'], 'readonly', (s) => all(s.patterns));
  return list.map(cleanDoc);
}

export async function getPattern(id) {
  const d = await tx(['patterns'], 'readonly', (s) => wrap(s.patterns.get(id)));
  return d ? cleanDoc(d) : null;
}

export async function savePattern(doc, { touch = true } = {}) {
  const now = Date.now();
  const d = withPositions(touch ? { ...doc, pattern: { ...doc.pattern, updatedAt: now } } : doc);
  await wtx(['patterns'], async (s) => {
    s.patterns.put(withFlags(d, await wrap(s.patterns.get(d.pattern.id))));
    mark(s, d.pattern.id);
  });
  return d;
}

/** Changes the star, trash or last-worked date (isFavorite, deletedAt, lastWorkedAt). */
export async function patchPattern(id, fields) {
  return wtx(['patterns'], async (s) => {
    const d = await wrap(s.patterns.get(id));
    if (!d) return;
    s.patterns.put({ ...d, pattern: { ...d.pattern, ...fields } });
    await markState(s, id, Object.keys(fields).map((k) => FLAGS[k]));
  });
}

/** fromSync: the time it was deleted on another device. */
export async function deleteForever(ids, { fromSync = 0 } = {}) {
  const t = fromSync || Date.now();
  await (fromSync ? (n, f) => tx([...n, 'meta'], 'readwrite', f) : wtx)(['patterns', 'progress', 'done'], async (s) => {
    const done = await wrap(s.done.getAll());
    const keys = await wrap(s.done.getAllKeys());
    for (const id of ids) {
      s.patterns.delete(id);
      s.progress.delete(id);
      s.meta.delete(`chg:${id}`);
      s.meta.put(t, `del:${id}`);
    }
    keys.forEach((k, i) => { if (ids.includes(done[i].patternId)) s.done.delete(k); });
  });
  // Not while syncing: a photo just added in the editor may not be saved in its pattern yet.
  if (!fromSync) await deleteUnusedPhotos();
}

export const categories = async () =>
  (await tx(['categories'], 'readonly', (s) => all(s.categories))).sort((a, b) => a.sortOrder - b.sortOrder);
export const saveCategory = (c) => wtx(['categories'], (s) => { s.categories.put(c); markCat(s, c.id); });
export async function deleteCategory(id) {
  await wtx(['categories', 'patterns'], async (s) => {
    s.categories.delete(id);
    markCat(s, id, true);
    for (const d of await all(s.patterns)) {
      if (d.pattern.categoryId === id) { s.patterns.put({ ...d, pattern: { ...d.pattern, categoryId: null } }); mark(s, d.pattern.id); }
    }
  });
}

export const glossary = () => tx(['glossary'], 'readonly', (s) => all(s.glossary));

// ---- Work mode ----

export async function progress(patternId) {
  const p = await tx(['progress'], 'readonly', (s) => wrap(s.progress.get(patternId)));
  return { patternId, ...NO_PROGRESS, updatedAt: 0, ...p };
}

const NO_PROGRESS = { rowCounter: 0, repeatCounter: 0, scrollIndex: 0, scrollOffset: 0 };
const saveInProgress = (patternId, fields, name) => wtx(['progress'], async (s) => {
  const old = await wrap(s.progress.get(patternId));
  s.progress.put({ patternId, ...NO_PROGRESS, ...old, ...fields, updatedAt: Date.now() });
  // Counters and place share one record: only the one that changed counts as new.
  await markState(s, patternId, [name], { count: old?.updatedAt || 0, scroll: old?.updatedAt || 0 });
});
export const saveCounters = ({ patternId, rowCounter, repeatCounter }) => saveInProgress(patternId, { rowCounter, repeatCounter }, 'count');
export const savePlace = ({ patternId, scrollIndex, scrollOffset }) => saveInProgress(patternId, { scrollIndex, scrollOffset }, 'scroll');

export async function doneSet(patternId) {
  const list = await tx(['done'], 'readonly', (s) => all(s.done));
  return new Set(list.filter((d) => d.patternId === patternId).map((d) => doneKey(d.patternId, d.sectionId, d.stepId, d.copyIndex)));
}

export const setDone = (rec, isDone) => wtx(['done'], async (s) => {
  const key = doneKey(rec.patternId, rec.sectionId, rec.stepId, rec.copyIndex);
  if (isDone) s.done.put(rec, key); else s.done.delete(key);
  await markState(s, rec.patternId, ['count']);
});

export async function resetProgress(patternId) {
  await wtx(['progress', 'done'], async (s) => {
    s.progress.delete(patternId);
    const keys = await wrap(s.done.getAllKeys());
    keys.filter((k) => k.startsWith(`${patternId}|`)).forEach((k) => s.done.delete(k));
    await markState(s, patternId, ['count', 'scroll']);
  });
}

// ---- Photos ----

export const putPhoto = (name, blob) => tx(['photos'], 'readwrite', (s) => { s.photos.put(blob, name); });
export const getPhoto = (name) => tx(['photos'], 'readonly', (s) => wrap(s.photos.get(name)));
export const photoNames = () => tx(['photos'], 'readonly', (s) => wrap(s.photos.getAllKeys()));

export async function deleteUnusedPhotos() {
  const used = new Set((await allPatterns()).flatMap((d) => d.photos.map((p) => p.fileName)));
  await tx(['photos'], 'readwrite', async (s) => {
    for (const k of await wrap(s.photos.getAllKeys())) if (!used.has(k)) s.photos.delete(k);
  });
}

// ---- Backup ----

export async function snapshot() {
  return tx(['patterns', 'categories', 'glossary', 'progress', 'done', 'meta'], 'readonly', async (s) => ({
    format: 1,
    exportedAt: Date.now(),
    categories: await all(s.categories),
    patterns: (await all(s.patterns)).map((d) => withPositions(cleanDoc(d))),
    glossary: await all(s.glossary),
    progress: await all(s.progress),
    done: await all(s.done),
    keyboardWords: (await wrap(s.meta.get('keyboardWords')))?.list, // the Android app ignores this
  }));
}

const ALL_STATE = ['fav', 'trash', 'worked', 'count', 'scroll'];
/** Writes a backup in. "replace" wipes first; "merge" keeps the newer copy of each pattern. */
export async function applyBackup(data, mode, photoBlobs) {
  const result = { added: 0, updated: 0, skipped: 0 };
  await wtx(STORES, async (s) => {
    const progressFor = (ids) => (data.progress || []).filter((p) => ids.has(p.patternId));
    const doneFor = (ids) => (data.done || []).filter((d) => ids.has(d.patternId));
    if (mode === 'replace') {
      for (const n of ['patterns', 'categories', 'glossary', 'progress', 'done', 'photos']) s[n].clear();
      (data.categories || []).forEach((c) => { s.categories.put(c); markCat(s, c.id); });
      (data.glossary || []).forEach((g) => s.glossary.put(g));
      const ids = new Set();
      for (const d of data.patterns || []) { s.patterns.put(withPositions(cleanDoc(d))); mark(s, d.pattern.id); ids.add(d.pattern.id); result.added++; }
      progressFor(ids).forEach((p) => s.progress.put(p));
      doneFor(ids).forEach((d) => s.done.put(d, doneKey(d.patternId, d.sectionId, d.stepId, d.copyIndex)));
      for (const id of ids) await markState(s, id, ALL_STATE);
    } else {
      const existingCats = new Map((await all(s.categories)).map((c) => [c.name.trim().toLowerCase(), c]));
      let order = Math.max(-1, ...[...existingCats.values()].map((c) => c.sortOrder)) + 1;
      const catMap = new Map();
      for (const c of data.categories || []) {
        const match = existingCats.get(c.name.trim().toLowerCase());
        if (match) catMap.set(c.id, match.id);
        else { s.categories.put({ ...c, sortOrder: order++ }); markCat(s, c.id); catMap.set(c.id, c.id); }
      }
      const have = new Set((await all(s.glossary)).map((g) => `${g.abbreviation.toLowerCase()}|${g.terminology}`));
      (data.glossary || []).filter((g) => !have.has(`${g.abbreviation.toLowerCase()}|${g.terminology}`)).forEach((g) => s.glossary.put(g));
      const imported = new Set();
      for (const d of data.patterns || []) {
        const existing = await wrap(s.patterns.get(d.pattern.id));
        if (existing && existing.pattern.updatedAt >= d.pattern.updatedAt) { result.skipped++; continue; }
        const doc = cleanDoc(d);
        doc.pattern.categoryId = doc.pattern.categoryId ? catMap.get(doc.pattern.categoryId) || null : null;
        s.patterns.put(withPositions(doc));
        mark(s, d.pattern.id);
        imported.add(d.pattern.id);
        if (existing) result.updated++; else result.added++;
      }
      progressFor(imported).forEach((p) => s.progress.put(p));
      doneFor(imported).forEach((d) => s.done.put(d, doneKey(d.patternId, d.sectionId, d.stepId, d.copyIndex)));
      for (const id of imported) await markState(s, id, ALL_STATE);
    }
    for (const [name, blob] of photoBlobs) s.photos.put(blob, name);
    if (Array.isArray(data.keyboardWords) && (mode === 'replace' || !(await wrap(s.meta.get('keyboardWords'))))) {
      s.meta.put({ list: data.keyboardWords.map(String), t: Date.now() }, 'keyboardWords');
    }
  });
  await deleteUnusedPhotos();
  return result;
}

// ---- Sync (used by sync.js) ----

const readMeta = async (s) => {
  const [keys, vals] = [await wrap(s.meta.getAllKeys()), await wrap(s.meta.getAll())];
  return new Map(keys.map((k, i) => [k, vals[i]]));
};
const changedAt = (meta, d) => meta.get(`chg:${d.pattern.id}`) ?? d.pattern.updatedAt ?? 0;

/**
 * What this device has: patterns: id → { t, base } and, for those deleted for good,
 * deleted: id → { t, base, trashed: when it went to the Trash }.
 */
export async function syncState() {
  return tx(['patterns', 'meta'], 'readonly', async (s) => {
    const meta = await readMeta(s);
    const patterns = new Map((await all(s.patterns)).map((d) => [d.pattern.id, { t: changedAt(meta, d), base: meta.get(`base:${d.pattern.id}`) }]));
    const deleted = new Map();
    for (const [k, t] of meta) {
      const id = k.startsWith('del:') ? k.slice(4) : null;
      if (id && !patterns.has(id)) deleted.set(id, { t, base: meta.get(`base:${id}`), trashed: meta.get(`st:${id}`)?.trash ?? t });
    }
    return { patterns, deleted };
  });
}

/** The state (merge.js stateOf) of every pattern: Map id → state. */
export async function syncStates(only) {
  return tx(['patterns', 'progress', 'done', 'meta'], 'readonly', async (s) => {
    const meta = await readMeta(s);
    const progress = new Map((await all(s.progress)).map((p) => [p.patternId, p]));
    const done = new Map();
    for (const d of await all(s.done)) done.set(d.patternId, [...(done.get(d.patternId) || []), d]);
    return new Map((await all(s.patterns)).filter((d) => !only || d.pattern.id === only)
      .map(({ pattern: p }) => [p.id, stateOf(p, progress.get(p.id), done.get(p.id), meta.get(`st:${p.id}`))]));
  });
}

/** Stores the parts of a state that are later than what this device has. */
export async function syncSetState(id, state) {
  const mine = (await syncStates(id)).get(id);
  if (!mine) return;
  await tx(['patterns', 'progress', 'done', 'meta'], 'readwrite', async (s) => {
    const d = await wrap(s.patterns.get(id));
    if (!d) return;
    const st = { ...Object.fromEntries(Object.entries(mine).map(([k, x]) => [k, x.t])), ...(await wrap(s.meta.get(`st:${id}`))) };
    const take = Object.keys(state).filter((k) => state[k].t >= st[k] && canonical(state[k]) !== canonical(mine[k]));
    const pattern = { ...d.pattern };
    for (const [field, k] of Object.entries(FLAGS)) if (take.includes(k)) pattern[field] = state[k].v;
    s.patterns.put({ ...d, pattern });
    const p = { patternId: id, ...NO_PROGRESS, updatedAt: 0, ...(await wrap(s.progress.get(id))) };
    if (take.includes('count')) {
      Object.assign(p, { rowCounter: state.count.v.row, repeatCounter: state.count.v.repeat });
      for (const k of await wrap(s.done.getAllKeys())) if (k.startsWith(`${id}|`)) s.done.delete(k);
      for (const [sectionId, stepId, copyIndex] of state.count.v.done) s.done.put({ patternId: id, sectionId, stepId, copyIndex }, doneKey(id, sectionId, stepId, copyIndex));
    }
    if (take.includes('scroll')) [p.scrollIndex, p.scrollOffset] = state.scroll.v;
    if (take.includes('count') || take.includes('scroll')) s.progress.put(p);
    for (const k of take) st[k] = state[k].t;
    s.meta.put(st, `st:${id}`);
  });
}

/** One pattern as it is uploaded, with its state. */
export async function syncPayload(id) {
  const state = (await syncStates(id)).get(id);
  return tx(['patterns', 'progress', 'done'], 'readonly', async (s) => {
    const d = await wrap(s.patterns.get(id));
    if (!d) return null;
    const done = (await all(s.done)).filter((x) => x.patternId === id);
    return { doc: withPositions(cleanDoc(d)), progress: (await wrap(s.progress.get(id))) || null, done, state };
  });
}

/** Remembers that this device and Drive both have version t (doc: as uploaded, else as stored). */
export async function syncSetBase(id, t, doc) {
  await tx(['patterns', 'meta'], 'readwrite', async (s) => {
    const d = doc || (await wrap(s.patterns.get(id)));
    if (d) s.meta.put({ t, h: textHash(d) }, `base:${id}`);
  });
}

/** An older text, kept as a pattern of its own next to the newer one. */
function putCopy(s, doc) {
  const now = Date.now();
  const copy = duplicateDoc(doc, now);
  copy.pattern.title = `${doc.pattern.title.trim() || 'Untitled pattern'} (other copy)`;
  s.patterns.put(copy);
  mark(s, copy.pattern.id, now);
}

/**
 * Stores a pattern that came from Drive (version t), unless it was edited here since `expected`.
 * mine: this device's own text, when it must be kept as a copy. Returns false when skipped.
 */
export async function syncApply(doc, t, expected, mine) {
  const id = doc.pattern.id;
  return tx(['patterns', 'meta'], 'readwrite', async (s) => {
    const cur = await wrap(s.patterns.get(id));
    if (cur && ((await wrap(s.meta.get(`chg:${id}`))) ?? cur.pattern.updatedAt ?? 0) !== expected) return false;
    if (mine) putCopy(s, mine);
    s.patterns.put(withFlags(withPositions(cleanDoc(doc)), cur));
    s.meta.put(t, `chg:${id}`);
    s.meta.put({ t, h: textHash(doc) }, `base:${id}`);
    s.meta.delete(`del:${id}`);
    return true;
  });
}

/** Keeps Drive's older text (version t) as a copy; this device's own text will replace it there. */
export async function syncKeepCopy(doc, t, id) {
  return tx(['patterns', 'meta'], 'readwrite', (s) => {
    putCopy(s, doc);
    s.meta.put({ t, h: textHash(doc) }, `base:${id}`);
    return true;
  });
}

/** Categories with their change times: { list, times: { id: { t, del } } }. */
export async function syncCategories() {
  return tx(['categories', 'meta'], 'readonly', async (s) => {
    return readCategories(s);
  });
}
async function readCategories(s) {
  const times = {};
  for (const [k, v] of await readMeta(s)) if (k.startsWith('cat:')) times[k.slice(4)] = v;
  return { list: await all(s.categories), times };
}

/**
 * Replaces the categories with the merged ones and moves patterns off merged-away categories.
 * Returns false, changing nothing, when they were changed here since `before` was read.
 */
export async function syncSetCategories({ list, times, moved }, before) {
  let changed = false;
  const ok = await tx(['categories', 'patterns', 'meta'], 'readwrite', async (s) => {
    if (canonical(await readCategories(s)) !== canonical(before)) return false;
    s.categories.clear();
    list.forEach((c) => s.categories.put(c));
    for (const [id, v] of Object.entries(times)) s.meta.put(v, `cat:${id}`);
    const live = new Set(list.map((c) => c.id));
    for (const d of await all(s.patterns)) {
      const c = d.pattern.categoryId;
      if (c == null || live.has(c)) continue;
      s.patterns.put({ ...d, pattern: { ...d.pattern, categoryId: resolveCategory(c, moved, live) } });
      mark(s, d.pattern.id);
      changed = true;
    }
    return true;
  });
  if (changed) notify();
  return ok;
}

export function resolveCategory(id, moved, live) {
  for (let i = 0; i < 10 && id != null && !live.has(id); i++) id = moved?.[id] ?? null;
  return id != null && live.has(id) ? id : null;
}
