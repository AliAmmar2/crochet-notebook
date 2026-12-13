// Google Drive sync. Each pattern (with its progress) is one JSON file in the app's own hidden
// folder in the user's Drive (appDataFolder), photos are files of their own, and categories are
// one more file. When both sides changed the same pattern, the more recent change wins.
// Signing in uses Google's token sign-in for websites: a token lasts about an hour, and getting
// a new one needs a tap (it opens a short Google window), so after a while the app asks for one.
import * as db from './db.js';
import { GOOGLE_CLIENT_ID } from './config.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const DAY = 24 * 60 * 60 * 1000;
// For local testing only: localStorage 'syncTest' = address of a fake Drive server.
const TEST = localStorage.getItem('syncTest');
const API = TEST || 'https://www.googleapis.com';

export const available = () => !!(GOOGLE_CLIENT_ID || TEST);
export const account = () => JSON.parse(localStorage.getItem('syncAccount') || 'null');
export const signedIn = () => available() && !!account();

// ---- Status, for the cloud button and Settings ----

let status = { state: 'off', message: '' }; // off | idle | syncing | needs-tap | error
const watchers = new Set();
/** Calls fn(status) now and on every change, while el is on screen. */
export function watchStatus(el, fn) {
  const w = (s) => { if (!el.isConnected && el.dataset.watched) { watchers.delete(w); return; } el.dataset.watched = '1'; fn(s); };
  watchers.add(w);
  w(status);
}
function setStatus(state, message = '') {
  status = { state, message };
  watchers.forEach((w) => w(status));
}
export const currentStatus = () => status;

// ---- Google sign-in ----

class AuthError extends Error {}

function savedToken() {
  const t = JSON.parse(localStorage.getItem('syncToken') || 'null');
  return t && t.exp > Date.now() + 60 * 1000 ? t.token : null;
}

let gisPromise = null;
let tokenClient = null;
let pending = null;

/** Loads Google's sign-in script ahead of time, so a tap can open the sign-in window at once. */
export function preload() {
  if (!GOOGLE_CLIENT_ID || TEST) return Promise.resolve();
  if (!gisPromise) {
    gisPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => {
        tokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: GOOGLE_CLIENT_ID, scope: SCOPE, callback: onToken, error_callback: onTokenError,
        });
        resolve();
      };
      s.onerror = () => { gisPromise = null; s.remove(); reject(new Error('Couldn’t reach Google. Check the internet connection.')); };
      document.head.append(s);
    });
  }
  return gisPromise;
}

function onToken(r) {
  const p = pending;
  pending = null;
  if (r.error) { p?.reject(new Error(r.error === 'access_denied' ? 'Sign-in was cancelled.' : `Sign-in failed (${r.error}).`)); return; }
  if (!window.google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) {
    p?.reject(new Error('The app wasn’t allowed to use its Drive folder. Sign in again and leave the Google Drive box ticked.'));
    return;
  }
  localStorage.setItem('syncToken', JSON.stringify({ token: r.access_token, exp: Date.now() + Number(r.expires_in || 3600) * 1000 }));
  p?.resolve(r.access_token);
}

function onTokenError(e) {
  const p = pending;
  pending = null;
  p?.reject(new Error(
    e?.type === 'popup_closed' ? 'The Google window was closed before signing in finished.'
      : e?.type === 'popup_failed_to_open' ? 'The Google window couldn’t open. Try again.'
        : 'Sign-in failed. Try again.'));
}

/** Opens Google's sign-in window. Must be called straight from a tap. */
function askToken() {
  if (TEST) {
    localStorage.setItem('syncToken', JSON.stringify({ token: 'test', exp: Date.now() + 3600 * 1000 }));
    return Promise.resolve('test');
  }
  if (!tokenClient) {
    return preload().then(() => { throw new Error('Connected to Google. Tap once more.'); });
  }
  if (pending) pending.reject(new Error('Cancelled'));
  return new Promise((resolve, reject) => {
    pending = { resolve, reject };
    const acct = account();
    tokenClient.requestAccessToken(acct ? { prompt: '', login_hint: acct.email } : { prompt: 'consent' });
  });
}

/** Sign in from a tap: asks Google, remembers the account, then syncs. */
export async function signIn() {
  const token = await askToken();
  const res = await api('/drive/v3/about?fields=user(emailAddress)', {}, token);
  const about = await res.json();
  localStorage.setItem('syncAccount', JSON.stringify({ email: about.user?.emailAddress || '', lastSync: 0 }));
  await syncNow();
}

/** Stops syncing on this device. Patterns stay on the device and in Drive. */
export function signOut() {
  const t = JSON.parse(localStorage.getItem('syncToken') || 'null');
  if (t && !TEST) { try { window.google?.accounts.oauth2.revoke(t.token, () => {}); } catch { /* ignore */ } }
  localStorage.removeItem('syncToken');
  localStorage.removeItem('syncAccount');
  clearTimeout(timer);
  setStatus('off');
}

// ---- Google Drive requests ----

async function api(path, opts, token, tries = 3) {
  let res;
  try {
    res = await fetch(API + path, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${token}` } });
  } catch {
    throw new Error('No connection to Google Drive. It will sync when you’re back online.');
  }
  if (res.status === 401) { localStorage.removeItem('syncToken'); throw new AuthError('Sign-in expired'); }
  if ((res.status === 429 || res.status >= 500 || res.status === 403) && tries > 1) {
    let rate = res.status !== 403;
    if (!rate) { try { rate = /rate|limit/i.test(JSON.stringify(await res.clone().json())); } catch { /* ignore */ } }
    if (rate) {
      await new Promise((r) => setTimeout(r, (4 - tries) * 1500));
      return api(path, opts, token, tries - 1);
    }
  }
  if (!res.ok && !(opts.method === 'DELETE' && res.status === 404)) {
    let msg = '';
    try { msg = (await res.json()).error?.message || ''; } catch { /* ignore */ }
    if (res.status === 403 && /storage quota/i.test(msg)) throw new Error('Your Google Drive is full.');
    throw new Error(`Google Drive said: ${msg || res.status}`);
  }
  return res;
}

async function listFiles(token) {
  const out = [];
  let page = '';
  do {
    const q = `/drive/v3/files?spaces=appDataFolder&pageSize=1000&fields=${encodeURIComponent('nextPageToken,files(id,name,appProperties,createdTime)')}${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`;
    const r = await (await api(q, {}, token)).json();
    out.push(...(r.files || []));
    page = r.nextPageToken || '';
  } while (page);
  return out;
}

/** Creates (or, with fileId, replaces) a file. Returns { id }. */
async function upload(name, blob, appProperties, fileId, token) {
  const meta = fileId ? { appProperties } : { name, parents: ['appDataFolder'], appProperties };
  const type = blob.type || 'application/octet-stream';
  if (blob.size > 4.5 * 1024 * 1024 && !fileId) {
    const start = await api('/upload/drive/v3/files?uploadType=resumable&fields=id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': type },
      body: JSON.stringify(meta),
    }, token);
    const where = start.headers.get('Location');
    if (!where) throw new Error('Google Drive didn’t accept the upload.');
    const res = await fetch(where, { method: 'PUT', headers: { 'Content-Type': type }, body: blob });
    if (!res.ok) throw new Error(`Uploading a photo failed (${res.status}).`);
    return res.json();
  }
  const b = `crochet${Math.random().toString(36).slice(2)}`;
  const body = new Blob([
    `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: ${type}\r\n\r\n`,
    blob, `\r\n--${b}--`,
  ]);
  const path = fileId ? `/upload/drive/v3/files/${fileId}?uploadType=multipart&fields=id` : '/upload/drive/v3/files?uploadType=multipart&fields=id';
  const res = await api(path, { method: fileId ? 'PATCH' : 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body }, token);
  return res.json();
}

const getFile = (id, token) => api(`/drive/v3/files/${id}?alt=media`, {}, token);
const removeFile = (id, token) => api(`/drive/v3/files/${id}`, { method: 'DELETE' }, token);
const jsonBlob = (o) => new Blob([JSON.stringify(o)], { type: 'application/json' });

// ---- Syncing ----

let running = null;
let again = false;
let timer = null;

/** Syncs a few seconds from now (after edits), or marks that a tap is needed. */
export function syncSoon(ms = 4000) {
  if (!signedIn()) return;
  if (running) { again = true; return; }
  clearTimeout(timer);
  timer = setTimeout(() => { timer = null; syncNow(); }, ms);
}

/** interactive: called from a tap, so Google's window may be opened if needed. */
export function syncNow({ interactive = false } = {}) {
  if (!signedIn()) return Promise.resolve();
  clearTimeout(timer);
  timer = null;
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      let token = savedToken();
      if (!token) {
        if (!interactive) { setStatus('needs-tap'); return; }
        token = await askToken();
      }
      setStatus('syncing');
      let changed = 0;
      do {
        again = false;
        changed += await runSync(token);
      } while (again);
      localStorage.setItem('syncAccount', JSON.stringify({ ...account(), lastSync: Date.now() }));
      setStatus('idle');
      if (changed) window.dispatchEvent(new CustomEvent('crochet-synced', { detail: changed }));
    } catch (e) {
      if (e instanceof AuthError) setStatus('needs-tap');
      else setStatus('error', e.message || String(e));
      if (interactive) throw e;
    } finally {
      running = null;
    }
  })();
  return running;
}

/** One full sync. Returns how many patterns changed on this device. */
async function runSync(token) {
  const files = await listFiles(token);
  // Two devices may have made the same file at once: keep the newest, delete the rest.
  const byName = new Map();
  for (const f of files) {
    const old = byName.get(f.name);
    if (!old) { byName.set(f.name, f); continue; }
    const keepNew = Number(f.appProperties?.t || 0) > Number(old.appProperties?.t || 0);
    await removeFile((keepNew ? old : f).id, token);
    if (keepNew) byName.set(f.name, f);
  }

  const cats = await syncCategories(byName.get('categories.json'), token);

  const remote = new Map();
  const photos = new Map();
  for (const f of byName.values()) {
    const m = /^p_(.+)\.json$/.exec(f.name);
    if (m) remote.set(m[1], { file: f, t: Number(f.appProperties?.t || 0) });
    else if (f.name.startsWith('f_')) photos.set(f.name.slice(2), f);
  }
  const local = await db.syncState();
  const have = new Set(await db.photoNames());
  const ids = new Set([...local.patterns.keys(), ...local.deleted.keys(), ...remote.keys()]);

  const work = [];
  for (const id of ids) {
    const L = local.patterns.get(id);
    const D = local.deleted.get(id);
    const lt = L ?? D;
    const R = remote.get(id);
    if (!R) work.push(['up', id, L, D]);
    else if (lt === undefined || R.t > lt) work.push(['down', id, R, lt ?? -1]);
    else if (lt > R.t) work.push(['up', id, L, D, R.file.id]);
  }

  let changed = 0;
  let n = 0;
  for (const [dir, id, a, b, fileId] of work) {
    if (work.length > 3) setStatus('syncing', `${++n} of ${work.length}`);
    if (dir === 'up') {
      if (a !== undefined) await uploadPattern(id, a, fileId, photos, token);
      else await upload(`p_${id}.json`, jsonBlob({ v: 1, id, deleted: true }), { t: String(b) }, fileId, token);
    } else {
      const data = await (await getFile(a.file.id, token)).json();
      if (data.deleted) {
        if (local.patterns.has(id)) changed++;
        await db.deleteForever([id], { fromSync: a.t });
        continue;
      }
      for (const ph of data.doc.photos || []) {
        if (have.has(ph.fileName) || !photos.has(ph.fileName)) continue;
        await db.putPhoto(ph.fileName, await (await getFile(photos.get(ph.fileName).id, token)).blob());
        have.add(ph.fileName);
      }
      data.doc.pattern.categoryId = db.resolveCategory(data.doc.pattern.categoryId, cats.moved, cats.live);
      if (await db.syncApply(data, a.t, b)) changed++;
    }
  }

  // Photos that arrived after their pattern did.
  const docs = await db.allPatterns();
  for (const d of docs) {
    for (const ph of d.photos) {
      if (have.has(ph.fileName) || !photos.has(ph.fileName)) continue;
      await db.putPhoto(ph.fileName, await (await getFile(photos.get(ph.fileName).id, token)).blob());
      have.add(ph.fileName);
      changed++;
    }
  }
  // Photos in Drive that no pattern uses any more (a day old, so another device's upload in
  // progress is left alone).
  const used = new Set(docs.flatMap((d) => d.photos.map((p) => p.fileName)));
  for (const [name, f] of photos) {
    if (!used.has(name) && Date.now() - Date.parse(f.createdTime || 0) > DAY) await removeFile(f.id, token);
  }
  return changed;
}

async function uploadPattern(id, t, fileId, photos, token) {
  const p = await db.syncPayload(id);
  if (!p) return;
  for (const ph of p.doc.photos) {
    if (photos.has(ph.fileName)) continue;
    const blob = await db.getPhoto(ph.fileName);
    if (!blob) continue;
    const f = await upload(`f_${ph.fileName}`, blob, {}, null, token);
    photos.set(ph.fileName, { id: f.id, createdTime: new Date().toISOString() });
  }
  await upload(`p_${id}.json`, jsonBlob({ v: 1, ...p }), { t: String(t) }, fileId, token);
}

/**
 * Merges categories item by item (the newer change wins), then joins categories with the same
 * name (each device starts with its own copy of the standard ones). Returns the live ids and
 * which ids were joined into which.
 */
async function syncCategories(file, token) {
  const local = await db.syncCategories();
  let remote = { list: [], times: {}, moved: {} };
  if (file) remote = { ...remote, ...(await (await getFile(file.id, token)).json()) };
  const merged = mergeCategories(local, remote);
  await db.syncSetCategories(merged.list, merged.times, merged.moved);
  if (!file || canon(merged) !== canon(remote)) {
    await upload('categories.json', jsonBlob(merged), { t: String(Date.now()) }, file?.id, token);
  }
  return { live: new Set(merged.list.map((c) => c.id)), moved: merged.moved };
}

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

/** JSON with sorted keys, to tell whether two versions are the same. */
function canon(o) {
  const norm = (v) => (Array.isArray(v) ? v.map(norm)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm(v[k])])) : v);
  const x = { list: [...(o.list || [])].sort((a, b) => (a.id < b.id ? -1 : 1)), times: o.times || {}, moved: o.moved || {} };
  return JSON.stringify(norm(x));
}

// ---- Starting up ----

/** Called once when the app starts. */
export function start() {
  window.addEventListener('crochet-changed', () => syncSoon());
  document.addEventListener('visibilitychange', () => {
    if (!signedIn()) return;
    if (document.visibilityState === 'hidden' && timer) syncNow();
    if (document.visibilityState === 'visible') syncSoon(500);
  });
  window.addEventListener('online', () => syncSoon(500));
  if (!signedIn()) return;
  setStatus(savedToken() ? 'idle' : 'needs-tap');
  preload().catch(() => {});
  syncNow();
}
