// The rules for joining what two devices have, without any storage or network (sync.js uses
// them; tests/merge.test.mjs checks them).
import { cleanDoc, withPositions, doneKey } from './model.js';

/** JSON with sorted keys, so the same content always gives the same text. */
export function canonical(v) {
  const norm = (x) => (Array.isArray(x) ? x.map(norm)
    : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, norm(x[k])])) : x);
  return JSON.stringify(norm(v));
}

/** A short fingerprint of a text (cyrb53). */
export function hash(text) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** Fingerprint of what the user wrote in a pattern: not its category, dates, star or trash. */
export function textHash(doc) {
  const { pattern, photos, ...rest } = withPositions(cleanDoc(doc));
  const { id, categoryId, createdAt, updatedAt, lastWorkedAt, deletedAt, isFavorite, ...text } = pattern;
  return hash(canonical({ ...rest, text, photos: photos.map((p) => [p.id, p.fileName, p.kind || '', p.caption || '']) }));
}

/**
 * What to do with one pattern that is on this device and in Drive.
 * local, remote: when each last changed. base: { t } that both had at the last sync, if known.
 * lastSync: for patterns synced before the app remembered a base.
 * → 'same' | 'up' | 'down' | 'both' (changed in both places)
 */
export function plan({ local, remote, base, lastSync = 0 }) {
  if (local === remote) return 'same';
  let here = base ? local !== base.t : local > lastSync;
  let there = base ? remote !== base.t : remote > lastSync;
  if (!here && !there) { here = local > remote; there = !here; }
  return here && there ? 'both' : here ? 'up' : 'down';
}

/** Changed in both places: which text wins, or 'copy' when the user wrote different things. */
export function settleBoth({ local, remote, base, localHash, remoteHash }) {
  if (localHash === remoteHash) return local > remote ? 'up' : 'down';
  if (base?.h === localHash) return 'down'; // only the other device's text changed
  if (base?.h === remoteHash) return 'up';
  return 'copy';
}

/**
 * The things that change without editing the pattern, each with the time it changed:
 * star, trash, last opened in work mode, counters and ticks, reading place.
 */
export function stateOf(pattern, progress, done, times = {}) {
  const p = progress || {};
  return {
    fav: { v: !!pattern.isFavorite, t: times.fav ?? 0 },
    trash: { v: pattern.deletedAt ?? null, t: times.trash ?? pattern.deletedAt ?? 0 },
    worked: { v: pattern.lastWorkedAt ?? null, t: times.worked ?? pattern.lastWorkedAt ?? 0 },
    count: {
      v: {
        row: p.rowCounter || 0,
        repeat: p.repeatCounter || 0,
        done: (done || []).map((d) => [d.sectionId, d.stepId, d.copyIndex])
          .sort((a, b) => (doneKey('', ...a) < doneKey('', ...b) ? -1 : 1)),
      },
      t: times.count ?? p.updatedAt ?? 0,
    },
    scroll: { v: [p.scrollIndex || 0, p.scrollOffset || 0], t: times.scroll ?? p.updatedAt ?? 0 },
  };
}

/** The later value of each thing, from a and b (b wins a tie). */
export function mergeStates(a, b) {
  return Object.fromEntries(Object.keys(a).map((k) => [k, b?.[k] && b[k].t >= a[k].t ? b[k] : a[k]]));
}

/**
 * Merges categories item by item (the newer change wins), then joins categories with the same
 * name (each device starts with its own copy of the standard ones). Returns the merged list and
 * times, and which ids were joined into which.
 */
export function mergeCategories(local, remote) {
  const lc = new Map(local.list.map((c) => [c.id, c]));
  const rc = new Map((remote.list || []).map((c) => [c.id, c]));
  const lt = local.times || {};
  const rt = remote.times || {};
  const ids = new Set([...lc.keys(), ...rc.keys(), ...Object.keys(lt), ...Object.keys(rt)]);
  const out = new Map();
  const times = {};
  for (const id of ids) {
    const inR = rc.has(id) || rt[id]?.del;
    const inL = lc.has(id) || lt[id]?.del;
    const useRemote = inR && (!inL || (rt[id]?.t || 0) >= (lt[id]?.t || 0));
    const cat = useRemote ? rc.get(id) : lc.get(id);
    const info = (useRemote ? rt[id] : lt[id]) || { t: 0, del: false };
    times[id] = info;
    if (cat && !info.del) out.set(id, cat);
  }
  const moved = { ...(remote.moved || {}) };
  const byName = new Map();
  for (const c of out.values()) {
    const key = c.name.trim().toLowerCase();
    byName.set(key, [...(byName.get(key) || []), c]);
  }
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => (rc.has(b.id) - rc.has(a.id)) || (a.id < b.id ? -1 : 1));
    for (const c of group.slice(1)) {
      out.delete(c.id);
      moved[c.id] = group[0].id;
      times[c.id] = { t: Date.now(), del: true };
    }
  }
  const list = [...out.values()].sort((a, b) => a.sortOrder - b.sortOrder).map((c, i) => ({ ...c, sortOrder: i }));
  return { list, times, moved };
}
