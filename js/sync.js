// Google Drive sync, in the app's own hidden folder in the user's Drive (appDataFolder):
//   p_<id>.json  a pattern as written    s_<id>.json  its star, trash, counters, ticks, place
//   f_<name>     a photo                 categories.json, words.json (the crochet keyboard)
// The two pattern files are separate so that opening a pattern on one device never overwrites
// text written on another. If the text itself was changed on two devices, both are kept.
// Signing in uses Google's token sign-in for websites: a token lasts about an hour, and getting
// a new one needs a tap (it opens a short Google window), so after a while the app asks for one.
import * as db from './db.js';
import { GOOGLE_CLIENT_ID } from './config.js';
import { canonical, hash, textHash, plan, settleBoth, stateOf, mergeStates, mergeCategories } from './merge.js';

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
const readJson = async (file, token) => (await getFile(file.id, token)).json();
const jsonBlob = (o) => new Blob([JSON.stringify(o)], { type: 'application/json' });

// ---- Syncing ----

let running = null;
let again = false;
let timer = null;
let editing = null; // the pattern open in the editor: its text isn't replaced underneath the user

/** Called by the editor when it opens a pattern, and with null when it is left. */
export function setEditing(id) {
  editing = id;
  if (!id) syncSoon(1000);
}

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
  const saved = savedToken();
  // Checked before `running` is set: nothing would clear it again when we stop here.
  if (!saved && !interactive) { setStatus('needs-tap'); return Promise.resolve(); }
  running = (async () => {
    try {
      const token = saved || await askToken(); // straight from the tap, or Google's window is blocked
      setStatus('syncing');
      let changed = 0;
      const copies = [];
      for (let round = 0; round < 5 && (again || !round); round++) {
        again = false;
        changed += await runSync(token, copies);
      }
      localStorage.setItem('syncAccount', JSON.stringify({ ...account(), lastSync: Date.now() }));
      setStatus('idle');
      if (changed) window.dispatchEvent(new CustomEvent('crochet-synced', { detail: { copies } }));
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

/** One full sync. Returns how many patterns changed here; adds titles of patterns kept twice. */
async function runSync(token, copies) {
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
  await syncWords(byName.get('words.json'), token);

  const remote = new Map();
  const states = new Map();
  const photos = new Map();
  for (const f of byName.values()) {
    const [, kind, name] = /^([psf])_(.+)$/.exec(f.name) || [];
    if (kind === 'f') photos.set(name, f);
    else if (kind) (kind === 'p' ? remote : states).set(name.replace(/\.json$/, ''), { file: f, t: Number(f.appProperties?.t || 0) });
  }
  const local = await db.syncState();
  const have = new Set(await db.photoNames());
  const lastSync = account()?.lastSync || 0;
  let changed = 0;
  let waiting = 0; // patterns left for the next sync

  const getPhotos = async (doc) => {
    let n = 0;
    for (const ph of doc.photos || []) {
      if (have.has(ph.fileName) || !photos.has(ph.fileName)) continue;
      await db.putPhoto(ph.fileName, await (await getFile(photos.get(ph.fileName).id, token)).blob());
      have.add(ph.fileName);
      n++;
    }
    return n;
  };
  /** The pattern in Drive, ready to be stored here. */
  const fetchDoc = async (R) => {
    const data = await readJson(R.file, token);
    if (data.deleted) return data;
    await getPhotos(data.doc);
    data.doc.pattern.categoryId = db.resolveCategory(data.doc.pattern.categoryId, cats.moved, cats.live);
    // Written by an older version of the app, which kept everything in this one file.
    if (data.v === 1) data.state = stateOf(data.doc.pattern, data.progress, data.done, { fav: R.t, trash: R.t });
    return data;
  };
  /** False when another device replaced the file since it was listed. */
  const unchanged = async (R) => {
    const f = await (await api(`/drive/v3/files/${R.file.id}?fields=appProperties`, {}, token)).json();
    return Number(f.appProperties?.t || 0) === R.t;
  };
  const up = async (id, L, R) => {
    if (R && !(await unchanged(R))) { again = true; waiting++; return; }
    await uploadPattern(id, L.t, R?.file.id, photos, token);
  };
  const down = async (id, R, L, data, copy) => {
    if (await db.syncApply(data.doc, R.t, L?.t, copy)) {
      if (data.state) await db.syncSetState(id, data.state);
      changed++;
      return true;
    }
    again = true; // edited here in the meantime
    waiting++;
    return false;
  };
  const uploadDeleted = async (id, D, R) => {
    await upload(`p_${id}.json`, jsonBlob({ v: 2, id, deleted: true, trashed: D.trashed }), { t: String(D.t) }, R?.file.id, token);
    if (states.has(id)) await removeFile(states.get(id).file.id, token);
  };

  const both = async (id, L, R) => {
    const data = await fetchDoc(R);
    if (data.deleted) {
      // Deleted for good elsewhere. Kept if it was edited here since (in the Trash, if it was
      // put there), or taken out of the Trash.
      const { doc, state } = await db.syncPayload(id);
      const restored = state.trash.v == null && state.trash.t > (data.trashed ?? R.t);
      const edited = L.base ? L.base.h !== textHash(doc) : L.t > R.t;
      if (!restored && !edited) {
        await db.deleteForever([id], { fromSync: R.t });
        changed++;
      } else await up(id, L, R);
      return;
    }
    const mine = await db.syncPayload(id);
    const verdict = settleBoth({ local: L.t, remote: R.t, base: L.base, localHash: textHash(mine.doc), remoteHash: textHash(data.doc) });
    if (verdict === 'up') await up(id, L, R);
    else if (verdict === 'down') await down(id, R, L, data);
    else {
      // The newer text keeps its place; the older one becomes a pattern of its own.
      const title = data.doc.pattern.title.trim() || mine.doc.pattern.title.trim() || 'Untitled pattern';
      const ok = L.t > R.t ? await db.syncKeepCopy(data.doc, R.t, id) : await down(id, R, L, data, mine.doc);
      if (!ok) return;
      copies.push(title);
      changed++;
      again = true; // sends the copy
    }
  };

  const ids = new Set([...local.patterns.keys(), ...local.deleted.keys(), ...remote.keys()]);
  const work = [];
  for (const id of ids) {
    const L = local.patterns.get(id);
    const D = local.deleted.get(id);
    const R = remote.get(id);
    if (L) {
      const what = R ? plan({ local: L.t, remote: R.t, base: L.base, lastSync }) : 'up';
      if (what === 'same') { if (L.base?.t !== R.t) await db.syncSetBase(id, R.t); continue; }
      if (what === 'up') { work.push(() => up(id, L, R)); continue; }
      if (editing === id) { waiting++; continue; }
      work.push(() => both(id, L, R));
    } else if (!D) work.push(async () => {
      const data = await fetchDoc(R);
      if (data.deleted) await db.deleteForever([id], { fromSync: R.t });
      else await down(id, R, null, data);
    });
    else if (!R || D.t !== R.t) work.push(async () => {
      const back = R && states.has(id) ? await readJson(states.get(id).file, token) : null;
      const restored = back && back.trash.v == null && back.trash.t > D.trashed;
      const edited = R && plan({ local: D.t, remote: R.t, base: D.base, lastSync }) !== 'up';
      if (!restored && !edited) { await uploadDeleted(id, D, R); return; }
      const data = await fetchDoc(R);
      if (data.deleted) await db.deleteForever([id], { fromSync: R.t });
      else if (restored || textHash(data.doc) !== D.base?.h) await down(id, R, null, data);
      else await uploadDeleted(id, D, R);
    });
  }
  let n = 0;
  for (const job of work) {
    if (work.length > 3) setStatus('syncing', `${++n} of ${work.length}`);
    await job();
  }

  // Stars, trash, counters, ticks and reading places: the later value of each.
  for (const [id, mine] of await db.syncStates()) {
    const S = states.get(id);
    const mineHash = hash(canonical(mine));
    if (S?.file.appProperties?.h === mineHash) continue;
    if (!S && Object.values(mine).every((x) => !x.t)) continue; // never starred or worked on
    const merged = S ? mergeStates(mine, await readJson(S.file, token)) : mine;
    const h = hash(canonical(merged));
    if (h !== mineHash) { await db.syncSetState(id, merged); changed++; }
    if (S?.file.appProperties?.h !== h) await upload(`s_${id}.json`, jsonBlob(merged), { h, t: String(Date.now()) }, S?.file.id, token);
  }

  // Photos that arrived after their pattern did.
  const docs = await db.allPatterns();
  for (const d of docs) changed += await getPhotos(d);
  // Photos in Drive that no pattern uses any more (a day old, so another device's upload in
  // progress is left alone; not while a newer version of a pattern is still waiting there).
  const used = new Set(docs.flatMap((d) => d.photos.map((p) => p.fileName)));
  for (const [name, f] of photos) {
    if (!waiting && !used.has(name) && Date.now() - Date.parse(f.createdTime || 0) > DAY) await removeFile(f.id, token);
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
  // The progress goes along for a device that still has an older version of the app.
  await upload(`p_${id}.json`, jsonBlob({ v: 2, doc: p.doc, progress: p.progress, done: p.done }), { t: String(t) }, fileId, token);
  await db.syncSetBase(id, t, p.doc);
}

/** Joins the categories. Returns the live ids and which ids were joined into which. */
async function syncCategories(file, token) {
  const local = await db.syncCategories();
  let remote = { list: [], times: {}, moved: {} };
  if (file) remote = { ...remote, ...(await readJson(file, token)) };
  const merged = mergeCategories(local, remote);
  if (!(await db.syncSetCategories(merged, local))) again = true; // changed here in the meantime
  if (!file || canon(merged) !== canon(remote)) {
    await upload('categories.json', jsonBlob(merged), { t: String(Date.now()) }, file?.id, token);
  }
  return { live: new Set(merged.list.map((c) => c.id)), moved: merged.moved };
}

/** Categories with their order removed, to tell whether two versions are the same. */
const canon = (o) => canonical({ list: [...(o.list || [])].sort((a, b) => (a.id < b.id ? -1 : 1)), times: o.times || {}, moved: o.moved || {} });

/** The words on the crochet keyboard: the newer list wins. */
async function syncWords(file, token) {
  const local = await db.getMeta('keyboardWords');
  const t = Number(file?.appProperties?.t || 0);
  if (t > (local?.t || 0)) await db.setMeta('keyboardWords', await readJson(file, token));
  else if ((local?.t || 0) > t) await upload('words.json', jsonBlob(local), { t: String(local.t) }, file?.id, token);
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
