import * as db from '../db.js';
import { h, fill, icon, iconButton, topBar, dialog, confirm, snackbar, fmtDate } from '../ui.js';
import { writeZip, readZip } from '../zip.js';
import { newId } from '../model.js';
import { back, go } from '../app.js';

const DAY = 24 * 60 * 60 * 1000;
export const TRASH_DAYS = 30;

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
          h('div.card-title', { dir: 'auto' }, d.pattern.title.trim() || 'Untitled pattern'),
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

// ---------------- Abbreviations ----------------

export async function abbreviationsScreen(root) {
  const list = (await db.glossary()).filter((g) => !g.patternId)
    .sort((a, b) => a.abbreviation.toLowerCase().localeCompare(b.abbreviation.toLowerCase()) || String(a.terminology).localeCompare(String(b.terminology)));
  const main = h('main.content',
    h('p.hint', 'Abbreviations are underlined in patterns; tap one to see what it means. “US” or “UK” entries only show in patterns that use those stitch names.'));
  for (const g of list) {
    main.append(h('button.card.abbr-item', { type: 'button', onclick: () => edit(g) },
      h('span.abbr-key', { dir: 'auto' }, g.abbreviation),
      h('span.abbr-meaning', { dir: 'auto' }, g.meaning),
      g.terminology ? h('span.badge', g.terminology) : null));
  }

  async function edit(g) {
    const entry = g ? { ...g } : { id: newId(), abbreviation: '', meaning: '', patternId: null, terminology: null };
    const abbr = h('input', { type: 'text', value: entry.abbreviation, dir: 'auto', placeholder: 'e.g. sc' });
    const meaning = h('textarea', { value: entry.meaning, rows: 3, dir: 'auto', placeholder: 'What it means' });
    const term = h('select',
      [[null, 'Same in US and UK'], ['US', 'US terms only'], ['UK', 'UK terms only']].map(([v, label]) =>
        h('option', { value: v || '', selected: entry.terminology === v }, label)));
    const buttons = [{ label: 'Cancel', value: null }];
    if (g) buttons.unshift({ label: 'Delete', value: 'delete', danger: true });
    buttons.push({ label: 'Save', value: 'save', primary: true });
    const r = await dialog({
      title: g ? 'Edit abbreviation' : 'New abbreviation',
      body: h('div.form',
        h('label.field', h('span.field-label', 'Abbreviation'), abbr),
        h('label.field', h('span.field-label', 'Meaning'), meaning),
        h('label.field', h('span.field-label', 'Applies to'), term)),
      buttons,
      onOpen: () => { if (!g) abbr.focus(); },
    });
    if (r === 'delete') await db.deleteGlossary(entry.id);
    else if (r === 'save' && abbr.value.trim()) {
      await db.saveGlossary({ ...entry, abbreviation: abbr.value, meaning: meaning.value.trim(), terminology: term.value || null });
    } else return;
    abbreviationsScreen(root);
  }

  fill(root, 
    topBar({ back, title: 'Abbreviations' }),
    main,
    h('button.fab', { type: 'button', onclick: () => edit(null) }, icon('plus'), 'Add'),
  );
}

// ---------------- Settings & backup ----------------

export async function settingsScreen(root) {
  const cats = await db.categories();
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
      const a = h('a', { href: URL.createObjectURL(zip), download: fileName });
      document.body.append(a);
      a.click();
      a.remove();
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
    h('span', { dir: 'auto' }, c.name),
    iconButton('edit', `Rename ${c.name}`, async () => {
      const name = await askName('Rename category', c.name);
      if (name) { await db.saveCategory({ ...c, name }); settingsScreen(root); }
    }),
    iconButton('trash', `Delete ${c.name}`, async () => {
      if (!(await confirm(`Delete “${c.name}”?`, 'Patterns in it are kept; they just won’t have a category.', 'Delete', true))) return;
      await db.deleteCategory(c.id);
      settingsScreen(root);
    }))));

  const installed = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  let usage = '';
  try {
    const est = await navigator.storage?.estimate?.();
    if (est?.usage) usage = `Using ${(est.usage / 1024 / 1024).toFixed(1)} MB on this device.`;
  } catch { /* ignore */ }

  fill(root, 
    topBar({ back, title: 'Settings & backup' }),
    h('main.content.settings',
      h('section.info-card',
        h('h3', 'Backup'),
        h('p', 'Your patterns and photos are kept only on this device. Make a backup now and then and save it to Files or iCloud Drive.'),
        h('p.hint', 'Backups work both ways with the Android app: a backup made there can be restored here, and the other way round.'),
        h('div.button-row',
          h('button.filled-btn', { type: 'button', onclick: exportBackup }, 'Create backup'),
          h('button.outline-btn', { type: 'button', onclick: () => fileInput.click() }, 'Restore…')),
        fileInput, status, usage ? h('p.hint', usage) : null),
      h('section.info-card',
        h('h3', 'Categories'),
        catList,
        h('button.text-btn', {
          type: 'button',
          onclick: async () => {
            const name = await askName('New category', '');
            if (name) { await db.saveCategory({ id: newId(), name, sortOrder: cats.length }); settingsScreen(root); }
          },
        }, icon('plus', 'small'), ' Add category')),
      installed ? null : h('section.info-card',
        h('h3', 'Add to Home Screen'),
        h('p', 'On iPhone, open this page in Safari, tap the Share button, then “Add to Home Screen”. It then opens like an app, works offline, and keeps your patterns safe from Safari’s clean-up of unused websites.')),
      h('section.info-card',
        h('h3', 'About'),
        h('p.hint', 'Crochet Notebook, web version. Nothing you write is sent anywhere.'))),
  );
}

async function askName(title, value) {
  const input = h('input', { type: 'text', value, dir: 'auto', placeholder: 'Name' });
  const ok = await dialog({
    title, body: input,
    buttons: [{ label: 'Cancel', value: false }, { label: 'OK', value: true, primary: true }],
    onOpen: () => input.focus(),
  });
  return ok ? input.value.trim() : '';
}

// ---------------- Help ----------------

const PASTE_EXAMPLE = `Head:
R1: 6 sc in MR (6)
R2: inc x6 (12)
R3: (sc, inc) x6 (18)
Ears x2:
R1: 4 sc in MR (4)
R2-8: sc around (4)`;

export function helpScreen(root) {
  const block = (title, text) => h('section.help-block', h('h3', title), h('p', text));
  fill(root, 
    topBar({ back, title: 'How to add a pattern' }),
    h('main.content.help',
      block('Two kinds of pattern', 'Free text is one block you write any way you like. Parts & steps splits the pattern into parts (Head, Arms…) with one step per round or row, so you can tick them off in work mode. You can convert between them from ⋮ in the editor.'),
      block('Typing many lines at once', 'In a parts & steps pattern, tap “Paste or type many lines…”. Each line becomes a step. A line ending in “:” starts a new part, and “x2” makes it twice.'),
      h('section.help-block', h('h3', 'Example'), h('pre', PASTE_EXAMPLE),
        h('p', 'This makes a part “Head” with three steps and a part “Ears” you make twice. “R1” becomes the label and “(6)” the stitch count.')),
      block('“Same as” parts', 'For a part that repeats another (like a second arm), open the part’s ⋮ menu and pick “Same as another part…”. Its steps show first, and you can note what’s different.'),
      block('Work mode', 'Tap “Start working” on a pattern. Tick steps as you go, and use the Row and Repeat counters at the bottom. Your place is saved.'),
      block('Arabic', 'Write any word or sentence in Arabic or English. Arabic lines read right to left, and search ignores diacritics and the different alef forms.'),
      h('button.outline-btn', { type: 'button', onclick: () => go('#/') }, 'Back to patterns')),
  );
}
