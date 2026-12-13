// Everything is kept in the browser's IndexedDB on this device. If Google Drive sync is turned on
// (sync.js), changes are also copied to the app's own folder in the user's Drive.
import { seedCategories, seedGlossary } from './glossary.js';
import { cleanDoc, withPositions, doneKey } from './model.js';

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
// meta 'chg:<patternId>' = when the pattern (or its progress) last changed on this device,
// meta 'del:<patternId>' = when it was deleted for good, meta 'cat:<categoryId>' = { t, del }.
const mark = (s, id, t = Date.now()) => { s.meta.put(t, `chg:${id}`); };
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
  await wtx(['patterns'], (s) => { s.patterns.put(d); mark(s, d.pattern.id); });
  return d;
}

/** Changes pattern fields without touching updatedAt (favorite, trash, last worked). */
export async function patchPattern(id, fields) {
  return wtx(['patterns'], async (s) => {
    const d = await wrap(s.patterns.get(id));
    if (d) { s.patterns.put({ ...d, pattern: { ...d.pattern, ...fields } }); mark(s, id); }
  });
}

export async function deleteForever(ids, { fromSync = false } = {}) {
  const t = typeof fromSync === 'number' ? fromSync : Date.now();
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
export const saveGlossary = (g) => tx(['glossary'], 'readwrite', (s) => { s.glossary.put({ ...g, abbreviation: g.abbreviation.trim() }); });
export const deleteGlossary = (id) => tx(['glossary'], 'readwrite', (s) => { s.glossary.delete(id); });

// ---- Work mode ----

export async function progress(patternId) {
  const p = await tx(['progress'], 'readonly', (s) => wrap(s.progress.get(patternId)));
  return { patternId, rowCounter: 0, repeatCounter: 0, updatedAt: 0, scrollIndex: 0, scrollOffset: 0, ...(p || {}) };
}

export const saveProgress = (p) => wtx(['progress'], (s) => {
  mark(s, p.patternId);
  s.progress.put({
    ...p,
    rowCounter: Math.max(0, p.rowCounter),
    repeatCounter: Math.max(0, p.repeatCounter),
    updatedAt: Date.now(),
  });
});

export async function doneSet(patternId) {
  const list = await tx(['done'], 'readonly', (s) => all(s.done));
  return new Set(list.filter((d) => d.patternId === patternId).map((d) => doneKey(d.patternId, d.sectionId, d.stepId, d.copyIndex)));
}

export const setDone = (rec, isDone) => wtx(['done'], (s) => {
  mark(s, rec.patternId);
  const key = doneKey(rec.patternId, rec.sectionId, rec.stepId, rec.copyIndex);
  if (isDone) s.done.put(rec, key); else s.done.delete(key);
});

export async function resetProgress(patternId) {
  await wtx(['progress', 'done'], async (s) => {
    mark(s, patternId);
    s.progress.delete(patternId);
    const keys = await wrap(s.done.getAllKeys());
    keys.filter((k) => k.startsWith(`${patternId}|`)).forEach((k) => s.done.delete(k));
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
  return tx(['patterns', 'categories', 'glossary', 'progress', 'done'], 'readonly', async (s) => ({
    format: 1,
    exportedAt: Date.now(),
    categories: await all(s.categories),
    patterns: (await all(s.patterns)).map((d) => withPositions(cleanDoc(d))),
    glossary: await all(s.glossary),
    progress: await all(s.progress),
    done: await all(s.done),
  }));
}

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
    }
    for (const [name, blob] of photoBlobs) s.photos.put(blob, name);
  });
  await deleteUnusedPhotos();
  return result;
}

// ---- Sync (used by sync.js) ----

/** What this device has: { patterns: Map id→changed time, deleted: Map id→time }. */
export async function syncState() {
  return tx(['patterns', 'meta'], 'readonly', async (s) => {
    const keys = await wrap(s.meta.getAllKeys());
    const vals = await wrap(s.meta.getAll());
    const meta = new Map(keys.map((k, i) => [k, vals[i]]));
    const patterns = new Map();
    for (const d of await all(s.patterns)) patterns.set(d.pattern.id, meta.get(`chg:${d.pattern.id}`) ?? d.pattern.updatedAt ?? 0);
    const deleted = new Map();
    for (const [k, v] of meta) if (typeof k === 'string' && k.startsWith('del:') && !patterns.has(k.slice(4))) deleted.set(k.slice(4), v);
    return { patterns, deleted };
  });
}

/** One pattern with its progress, as it is uploaded. */
export async function syncPayload(id) {
  return tx(['patterns', 'progress', 'done'], 'readonly', async (s) => {
    const d = await wrap(s.patterns.get(id));
    if (!d) return null;
    const done = (await all(s.done)).filter((x) => x.patternId === id);
    return { doc: withPositions(cleanDoc(d)), progress: (await wrap(s.progress.get(id))) || null, done };
  });
}

/**
 * Writes a pattern that came from Drive, unless this device changed it after `notAfter`
 * (it was edited while syncing). Returns false when it was skipped.
 */
export async function syncApply(payload, t, notAfter) {
  const id = payload.doc.pattern.id;
  const ok = await tx(['patterns', 'progress', 'done', 'meta'], 'readwrite', async (s) => {
    const cur = await wrap(s.meta.get(`chg:${id}`));
    if (cur != null && cur > notAfter) return false;
    s.patterns.put(withPositions(cleanDoc(payload.doc)));
    s.progress.delete(id);
    if (payload.progress) s.progress.put(payload.progress);
    const keys = await wrap(s.done.getAllKeys());
    keys.filter((k) => k.startsWith(`${id}|`)).forEach((k) => s.done.delete(k));
    (payload.done || []).forEach((d) => s.done.put(d, doneKey(d.patternId, d.sectionId, d.stepId, d.copyIndex)));
    s.meta.put(t, `chg:${id}`);
    s.meta.delete(`del:${id}`);
    return true;
  });
  return ok;
}

/** Categories with their change times: { list, times: { id: { t, del } } }. */
export async function syncCategories() {
  return tx(['categories', 'meta'], 'readonly', async (s) => {
    const keys = await wrap(s.meta.getAllKeys());
    const vals = await wrap(s.meta.getAll());
    const times = {};
    keys.forEach((k, i) => { if (typeof k === 'string' && k.startsWith('cat:')) times[k.slice(4)] = vals[i]; });
    return { list: await all(s.categories), times };
  });
}

/** Replaces the categories with the merged ones and moves patterns off merged-away categories. */
export async function syncSetCategories(list, times, moved) {
  let changed = false;
  await tx(['categories', 'patterns', 'meta'], 'readwrite', async (s) => {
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
  });
  if (changed) notify();
}

export function resolveCategory(id, moved, live) {
  for (let i = 0; i < 10 && id != null && !live.has(id); i++) id = moved?.[id] ?? null;
  return id != null && live.has(id) ? id : null;
}
