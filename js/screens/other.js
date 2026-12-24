import { dirFor } from '../search.js';
import * as db from '../db.js';
import { h, fill, icon, iconButton, topBar, dialog, confirm, askText, download, snackbar, fmtDate, rowsEditor } from '../ui.js';
import { writeZip, readZip } from '../zip.js';
import { newId } from '../model.js';
import { back, go } from '../app.js';
import * as sync from '../sync.js';
import { STANDARD_WORDS, MAX_WORDS } from '../crochetKeys.js';

const DAY = 24 * 60 * 60 * 1000;
const TRASH_DAYS = 30;

/** Deletes patterns that have been in the Trash for more than 30 days. */
export async function purgeTrash() {
  const old = (await db.allPatterns()).filter((d) => d.pattern.deletedAt != null && Date.now() - d.pattern.deletedAt > TRASH_DAYS * DAY);
  if (old.length) await db.deleteForever(old.map((d) => d.pattern.id));
}

// ---------------- Trash ----------------

export async function trashScreen(root) {
  const items = (await db.allPatterns()).filter((d) => d.pattern.deletedAt != null)
    .sort((a, b) => b.pattern.deletedAt - a.pattern.deletedAt);
  const empty = items.length ? iconButton('trash', 'Empty Trash', async () => {
    if (!(await confirm('Empty the Trash?', `${items.length} pattern${items.length === 1 ? '' : 's'} will be deleted for good. This can't be undone.`, 'Empty Trash', true))) return;
    await db.deleteForever(items.map((d) => d.pattern.id));
    trashScreen(root);
  }) : null;
  const main = h('main.content');
  if (!items.length) {
    main.append(h('div.empty', 'The Trash is empty.'));
  } else {
    main.append(h('p.hint', `Patterns here are deleted for good ${TRASH_DAYS} days after you trashed them.`));
    for (const d of items) {
      const left = Math.max(0, Math.ceil((d.pattern.deletedAt + TRASH_DAYS * DAY - Date.now()) / DAY));
      main.append(h('div.card.trash-item',
        h('div.card-text',
          h('div.card-title', { dir: dirFor(d.pattern.title) }, d.pattern.title.trim() || 'Untitled pattern'),
          h('div.card-meta', `Deleted for good in ${left} day${left === 1 ? '' : 's'}`)),
        h('button.text-btn', { type: 'button', onclick: async () => { await db.patchPattern(d.pattern.id, { deletedAt: null }); snackbar('Restored'); trashScreen(root); } }, 'Restore'),
        h('button.text-btn.danger', {
          type: 'button',
          onclick: async () => {
            if (!(await confirm('Delete for good?', "This can't be undone.", 'Delete', true))) return;
            await db.deleteForever([d.pattern.id]);
            trashScreen(root);
          },
        }, 'Delete')));
    }
  }
  fill(root, topBar({ back, title: 'Trash', actions: [empty] }), main);
}

// ---------------- Settings & backup ----------------

export async function settingsScreen(root) {
  const cats = await db.categories();
  const words = [...((await db.getMeta('keyboardWords'))?.list || STANDARD_WORDS)];
  const status = h('div.status');
  const busy = (text) => { status.textContent = text || ''; };

  async function exportBackup() {
    busy('Working…');
    try {
      const data = await db.snapshot();
      const entries = [{ name: 'data.json', data: new TextEncoder().encode(JSON.stringify(data)), compress: true }];
      const names = new Set(data.patterns.flatMap((p) => p.photos.map((ph) => ph.fileName)));
      for (const name of names) {
        const blob = await db.getPhoto(name);
        if (blob) entries.push({ name: `photos/${name}`, data: new Uint8Array(await blob.arrayBuffer()) });
      }
      const zip = await writeZip(entries);
      const fileName = `crochet-backup-${new Date().toISOString().slice(0, 10)}.zip`;
      const file = new File([zip], fileName, { type: 'application/zip' });
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: fileName });
          busy('');
          return;
        } catch (e) {
          if (e.name === 'AbortError') { busy(''); return; }
        }
      }
      download(file);
      busy('');
    } catch (e) {
      busy(`Backup failed: ${e.message}`);
    }
  }

  const fileInput = h('input', {
    type: 'file', accept: '.zip,application/zip', hidden: true,
    onchange: async () => {
      const f = fileInput.files[0];
      fileInput.value = '';
      if (!f) return;
      const mode = await dialog({
        title: 'Restore backup',
        body: h('div',
          h('p', h('b', 'Replace all'), ' deletes everything here first, then loads the backup.'),
          h('p', h('b', 'Merge'), ' adds patterns you don’t have yet; when both have the same pattern, the more recently edited copy is kept.')),
        buttons: [{ label: 'Cancel', value: null }, { label: 'Replace all', value: 'replace', danger: true }, { label: 'Merge', value: 'merge', primary: true }],
      });
      if (!mode) return;
      if (mode === 'replace') {
        const count = (await db.allPatterns()).filter((d) => d.pattern.deletedAt == null).length;
        const sure = await confirm(
          'Delete everything first?',
          `This deletes the ${count} pattern${count === 1 ? '' : 's'} in this app, with all photos and progress, and loads only what is in the backup. It can't be undone. To keep your patterns and just add the backup's, choose Merge instead.`,
          'Delete and replace', true,
        );
        if (!sure) return;
        if (sync.signedIn()) snackbar('Patterns saved in your Google Drive come back at the next sync.');
      }
      busy('Working…');
      try {
        const files = await readZip(await f.arrayBuffer());
        const json = files.get('data.json');
        if (!json) throw new Error("This file isn't a Crochet Notebook backup (no data.json inside).");
        const data = JSON.parse(new TextDecoder().decode(json));
        if ((data.format || 1) > 1) throw new Error('This backup was made by a newer version of the app.');
        const photos = new Map();
        for (const [name, bytes] of files) {
          if (!name.startsWith('photos/')) continue;
          const base = name.slice('photos/'.length);
          if (!base || base.includes('/') || base.includes('\\') || base === '..') continue;
          photos.set(base, new Blob([bytes], { type: /\.png$/i.test(base) ? 'image/png' : 'image/jpeg' }));
        }
        const r = await db.applyBackup(data, mode, photos);
        busy('');
        snackbar(mode === 'replace' ? `Restored ${r.added} patterns` : `Added ${r.added}, updated ${r.updated}, kept ${r.skipped} as they were`);
        settingsScreen(root);
      } catch (e) {
        busy(e.message || String(e));
      }
    },
  });

  const catList = h('div.cat-list', cats.map((c) => h('div.cat-row',
    h('span', { dir: dirFor(c.name) }, c.name),
    iconButton('edit', `Rename ${c.name}`, async () => {
      const name = await askText('Rename category', { value: c.name });
      if (name) { await db.saveCategory({ ...c, name }); settingsScreen(root); }
    }),
    iconButton('trash', `Delete ${c.name}`, async () => {
      if (!(await confirm(`Delete “${c.name}”?`, 'Patterns in it are kept; they just won’t have a category.', 'Delete', true))) return;
      await db.deleteCategory(c.id);
      settingsScreen(root);
    }))));

  let usage = '';
  try {
    const est = await navigator.storage?.estimate?.();
    if (est?.usage) usage = `Using ${(est.usage / 1024 / 1024).toFixed(1)} MB on this device.`;
  } catch { /* ignore */ }

  fill(root, 
    topBar({ back, title: 'Settings & backup' }),
    h('main.content.settings',
      syncCard(root),
      h('section.info-card',
        h('h3', 'Backup'),
        h('p', sync.signedIn()
          ? 'Sync keeps a copy in your Google Drive. A backup file is still handy now and then: save it to Files or iCloud Drive.'
          : 'Your patterns and photos are kept only on this device. Make a backup now and then and save it to Files or iCloud Drive.'),
        h('p.hint', 'Backups work both ways with the Android app: a backup made there can be restored here, and the other way round.'),
        h('div.button-row',
          h('button.filled-btn', { type: 'button', onclick: exportBackup }, 'Create backup'),
          h('button.outline-btn', { type: 'button', onclick: () => fileInput.click() }, 'Restore…')),
        fileInput, status, usage ? h('p.hint', usage) : null),
      h('section.info-card',
        h('h3', 'Crochet keyboard words'),
        h('p.hint', `The words on the keyboard in the pattern box, in this order. The first ${MAX_WORDS} fit.`),
        h('div.word-rows', rowsEditor(words, {
          up: true,
          addLabel: 'Add word',
          onChange: () => db.saveKeyboardWords(words.map((w) => w.trim()).filter(Boolean)),
          attrs: (i) => ({ 'aria-label': `Word ${i + 1}`, placeholder: 'Word', maxlength: 30 }),
        })),
        h('button.text-btn', {
          type: 'button',
          onclick: async () => {
            if (!(await confirm('Use the standard words?', 'Your list is replaced by the words the keyboard came with.', 'Replace', true))) return;
            await db.saveKeyboardWords(STANDARD_WORDS);
            settingsScreen(root);
          },
        }, 'Use the standard words')),
      h('section.info-card',
        h('h3', 'Categories'),
        catList,
        h('button.text-btn', {
          type: 'button',
          onclick: async () => {
            const name = await askText('New category');
            if (name) { await db.saveCategory({ id: newId(), name, sortOrder: cats.length }); settingsScreen(root); }
          },
        }, icon('plus', 'small'), ' Add category')),
      h('section.info-card',
        h('h3', 'About'),
        h('p.hint', sync.available()
          ? 'Crochet Notebook, web version. Nothing you write is sent anywhere, except to your own Google Drive when sync is on.'
          : 'Crochet Notebook, web version. Nothing you write is sent anywhere.'))),
  );
}

const ago = (ms) => {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const hr = Math.round(m / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'} ago`;
  return fmtDate(ms);
};

/** Sign in with Google to keep patterns in the user's own Drive and on every device. */
function syncCard(root) {
  if (!sync.available()) return null;
  const card = h('section.info-card.sync-card', h('h3', 'Sync across devices'));
  if (!sync.signedIn()) {
    sync.preload().catch(() => {});
    const msg = h('p.hint');
    card.append(
      h('p', 'Sign in with Google to keep your patterns in your own Google Drive, and see them on every phone or computer where you sign in.'),
      h('p.hint', 'They go in a hidden folder that only this app can open. The app can’t see anything else in your Drive.'),
      h('button.filled-btn', {
        type: 'button',
        onclick: () => {
          msg.textContent = 'Signing in…';
          sync.signIn()
            .then(() => { snackbar('Signed in. Your patterns are syncing.'); settingsScreen(root); })
            .catch((e) => { msg.textContent = e.message || String(e); });
        },
      }, 'Sign in with Google'),
      msg);
    return card;
  }
  const line = h('p.sync-status');
  sync.watchStatus(line, (st) => {
    const last = sync.account()?.lastSync;
    line.className = `sync-status ${st.state}`;
    line.textContent = {
      syncing: `Syncing${st.message ? ` ${st.message}` : '…'}`,
      'needs-tap': 'Tap Sync now to sync again. (Google asks websites to sign in again after an hour.)',
      error: `Couldn’t sync: ${st.message}`,
    }[st.state] || (last ? `Last synced ${ago(last)}.` : 'Not synced yet.');
  });
  card.append(
    h('p', 'Signed in as ', h('b', sync.account().email || 'your Google account'), '.'),
    line,
    h('div.button-row',
      h('button.filled-btn', {
        type: 'button',
        onclick: () => {
          sync.syncNow({ interactive: true })
            .then(() => { if (sync.currentStatus().state === 'idle') snackbar('Synced with Google Drive'); })
            .catch(() => { /* shown in the status line */ });
        },
      }, 'Sync now'),
      h('button.outline-btn', {
        type: 'button',
        onclick: async () => {
          const ok = await confirm('Sign out?', 'This device stops syncing. Your patterns stay here and in your Google Drive.', 'Sign out');
          if (!ok) return;
          sync.signOut();
          settingsScreen(root);
        },
      }, 'Sign out')),
    h('p.hint', 'Changes sync by themselves while the app is open. If the same pattern was changed on two devices, the newer change is kept.'));
  return card;
}

// ---------------- Help ----------------

export function helpScreen(root) {
  const block = (title, text) => h('section.help-block', h('h3', title), h('p', text));
  fill(root, 
    topBar({ back, title: 'How to add a pattern' }),
    h('main.content.help',
      block('Photos or screenshots', 'Tap New pattern, then Photos or screenshots. The iPhone asks where from: choose Take Photo for a pattern on paper, or Photo Library for screenshots and saved pictures (pick several, in order). Give it a title, and the pictures become the pattern’s pages, full size.'),
      block('Scanning a paper page', 'After Take Photo, the scanner opens. It finds the page by itself; drag a round handle if a corner is off, then tap Next. The page comes out straight and cleaned up; try Clean, Black & white or Original, and Turn if it’s sideways. Tap Next page for the next one, Done when finished.'),
      block('Write it', 'Type or paste the pattern in Arabic or English. Every line reads right to left. Steps are numbered for you in Arabic (١- ٢- ٣-); other numbers stay in English digits. Press Enter twice for a line without a number. Write #Head# for a bold title (the # signs disappear); the steps under it start again at ١. A step for several rows can be written like ٥->٧; the next one is then ٨. While writing, the crochet keyboard at the bottom has your crochet words, numbers and symbols; tap ABC for the normal keyboard and Crochet keys to come back. The curved arrows undo and redo. Choose your own words in Settings & backup.'),
      block('Pattern pages and photos', 'In the editor, Pattern pages are the pattern itself: add more (Take Photo scans a paper page), change their order, or tap one and choose Straighten & clean. Photos are pictures of the finished piece; the cover is chosen from these.'),
      block('Sharing', 'On a pattern, tap ⋮ then Share to send it to someone as a PDF or as pictures.'),
      sync.available() ? block('On more than one device', 'In Settings & backup, tap Sign in with Google. Your patterns are kept in your own Google Drive and appear on every device where you sign in. The cloud at the top of the list shows the sync; if it says Tap to sync, tap it.') : null,
      block('Arabic', 'Write any word or sentence in Arabic or English. Arabic lines read right to left, and search ignores diacritics and the different alef forms.'),
      h('button.outline-btn', { type: 'button', onclick: () => go('#/') }, 'Back to patterns')),
  );
}
