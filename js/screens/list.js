import * as db from '../db.js';
import { h, fill, icon, iconButton, topBar, menu, dialog, snackbar, highlighted, photoImg, logoImg, storePickedImage, isFreshCameraPhoto } from '../ui.js';
import { tokens as searchTokens, dirFor, patternMatches, matches } from '../search.js';
import { formatHook, YARN_WEIGHTS, coverPhoto, newDoc, newId } from '../model.js';
import { go } from '../app.js';
import * as sync from '../sync.js';

const SORTS = [
  ['UPDATED', 'Recently updated'],
  ['TITLE', 'A–Z'],
  ['FAVORITES', 'Favorites first'],
  ['WORKED', 'Recently worked on'],
];

// Kept while the app is open, so coming back to the list keeps the search and filters.
const state = { query: '', sort: 'UPDATED', favoritesOnly: false, categoryIds: new Set(), tags: new Set(), hooks: new Set(), weights: new Set(), scroll: 0 };

export async function listScreen(root) {
  const [docs, cats, savedSort] = await Promise.all([db.allPatterns(), db.categories(), db.getMeta('sort')]);
  if (savedSort) state.sort = savedSort;
  const patterns = docs.filter((d) => d.pattern.deletedAt == null);
  const catName = new Map(cats.map((c) => [c.id, c.name]));
  const catIndex = new Map(cats.map((c, i) => [c.id, i])); // each category gets its own card colour

  const results = h('div.list');
  const chips = h('div.chips');
  const search = h('input.search-input', {
    type: 'search', placeholder: 'Search titles and tags', value: state.query, dir: 'auto',
    autocomplete: 'off', enterkeyhint: 'search',
    oninput: () => { state.query = search.value; render(); },
  });

  const allTags = [...new Map(patterns.flatMap((d) => d.tags).map((t) => [t.toLowerCase(), t])).values()]
    .sort((a, b) => a.localeCompare(b));
  const allHooks = [...new Set(patterns.flatMap((d) => d.hooks))].sort((a, b) => a - b);
  const allWeights = YARN_WEIGHTS.filter(([k]) => patterns.some((d) => d.yarns.some((y) => y.weight === k)));

  const kinds = [
    { key: 'categoryIds', label: 'Category', options: cats.map((c) => [c.id, c.name]) },
    { key: 'tags', label: 'Tags', options: allTags.map((t) => [t.toLowerCase(), `#${t}`]) },
    { key: 'hooks', label: 'Hook', options: allHooks.map((x) => [x, formatHook(x)]) },
    { key: 'weights', label: 'Yarn weight', options: allWeights },
  ];

  function accepts(d) {
    const p = d.pattern;
    return (!state.categoryIds.size || state.categoryIds.has(p.categoryId)) &&
      (!state.tags.size || d.tags.some((t) => state.tags.has(t.toLowerCase()))) &&
      (!state.hooks.size || d.hooks.some((x) => state.hooks.has(x))) &&
      (!state.weights.size || d.yarns.some((y) => state.weights.has(y.weight))) &&
      (!state.favoritesOnly || p.isFavorite);
  }

  function sorted(list, toks) {
    const t = (d) => d.pattern.title.toLowerCase();
    const by = {
      UPDATED: (a, b) => b.pattern.updatedAt - a.pattern.updatedAt,
      TITLE: (a, b) => t(a).localeCompare(t(b)),
      FAVORITES: (a, b) => (b.pattern.isFavorite - a.pattern.isFavorite) || t(a).localeCompare(t(b)),
      WORKED: (a, b) => ((b.pattern.lastWorkedAt || 0) - (a.pattern.lastWorkedAt || 0)) || (b.pattern.updatedAt - a.pattern.updatedAt),
    }[state.sort];
    return [...list].sort((a, b) => (toks.length ? matches(b.pattern.title, toks) - matches(a.pattern.title, toks) : 0) || by(a, b));
  }

  function renderChips() {
    const chip = (label, active, onclick) => h('button.chip', { type: 'button', class: active ? 'active' : '', onclick }, label);
    const active = kinds.filter((k) => state[k.key].size).length + (state.favoritesOnly ? 1 : 0);
    fill(chips, 
      chip([icon('star', 'small'), ' Favorites'], state.favoritesOnly, () => { state.favoritesOnly = !state.favoritesOnly; render(); }),
      ...kinds.filter((k) => k.options.length).map((k) => {
        const n = state[k.key].size;
        return chip(n ? `${k.label} · ${n}` : k.label, n > 0, () => pickFilter(k));
      }),
      chip(SORTS.find(([k]) => k === state.sort)[1], false, pickSort),
      active ? h('button.text-btn', { type: 'button', onclick: clearFilters }, 'Clear filters') : null,
    );
  }

  function clearFilters() {
    state.favoritesOnly = false;
    kinds.forEach((k) => state[k.key].clear());
    render();
  }

  async function pickFilter(kind) {
    const set = state[kind.key];
    const picked = new Set(set);
    const body = h('div.option-list', kind.options.map(([value, label]) => h('label.option',
      h('input', { type: 'checkbox', checked: picked.has(value), onchange: (e) => { if (e.target.checked) picked.add(value); else picked.delete(value); } }),
      h('span', { dir: dirFor(String(label)) }, label))));
    const r = await dialog({ title: kind.label, body, buttons: [{ label: 'Clear', value: 'clear' }, { label: 'Done', value: 'done', primary: true }] });
    if (r === 'clear') set.clear();
    else if (r === 'done') { set.clear(); picked.forEach((v) => set.add(v)); }
    render();
  }

  async function pickSort() {
    const body = h('div.option-list', SORTS.map(([k, label]) => h('label.option',
      h('input', { type: 'radio', name: 'sort', checked: state.sort === k, onchange: () => { state.sort = k; } }), label)));
    await dialog({ title: 'Sort by', body, buttons: [{ label: 'Done', value: true, primary: true }] });
    db.setMeta('sort', state.sort);
    render();
  }

  function card(d, toks) {
    const p = d.pattern;
    const title = p.title.trim() || 'Untitled pattern';
    const meta = [catName.get(p.categoryId), d.hooks.length ? d.hooks.map(formatHook).join(', ') : null, p.lastWorkedAt ? 'In progress' : null]
      .filter(Boolean).join('  ·  ');
    const tagLine = d.tags.map((t) => `#${t}`).join('  ');
    const cover = coverPhoto(d);
    const fav = iconButton('star', p.isFavorite ? 'Remove from favorites' : 'Add to favorites', async (e) => {
      e.stopPropagation();
      p.isFavorite = !p.isFavorite;
      await db.patchPattern(p.id, { isFavorite: p.isFavorite });
      render();
    }, p.isFavorite ? 'fav on' : 'fav');
    const el = h('div.card.pattern-card', {
      role: 'button', tabindex: 0, style: `--tint: var(--tint-${catIndex.has(p.categoryId) ? catIndex.get(p.categoryId) % 6 : tintOf(p.id)})`,
      onclick: () => { if (el.dataset.swiped) return; state.scroll = window.scrollY; go(`#/p/${p.id}`); },
    },
    cover ? photoImg(cover.fileName, 'thumb') : logoImg('thumb'),
    h('div.card-text',
      h('div.card-title', highlighted(title, toks)),
      meta ? h('div.card-meta', meta) : null,
      tagLine ? h('div.card-tags', highlighted(tagLine, toks)) : null),
    fav);
    return swipeToReveal(el, () => trash(d));
  }

  async function trash(d) {
    const p = d.pattern;
    p.deletedAt = Date.now();
    await db.patchPattern(p.id, { deletedAt: p.deletedAt });
    render();
    snackbar(`“${p.title.trim() || 'Untitled pattern'}” moved to Trash`, {
      label: 'Undo',
      onclick: async () => { p.deletedAt = null; await db.patchPattern(p.id, { deletedAt: null }); render(); },
    });
  }

  function render() {
    openCard = null;
    renderChips();
    const toks = searchTokens(state.query);
    const live = patterns.filter((d) => d.pattern.deletedAt == null);
    const list = sorted(live.filter((d) => accepts(d) && (!toks.length || patternMatches(d.pattern.title, d.tags, toks))), toks);
    if (!live.length) {
      fill(results, h('div.empty', 'No patterns yet.', h('br'), 'Tap “New pattern” to add one, or restore a backup from the ⋮ menu → Settings & backup.'));
    } else if (!list.length) {
      fill(results, h('div.empty', 'No patterns match.'));
    } else {
      fill(results, ...list.map((d) => card(d, toks)));
    }
  }

  const more = iconButton('more', 'More', (e) => menu(e.currentTarget, [
    { label: 'Trash', onclick: () => go('#/trash') },
    { label: 'How to add a pattern', onclick: () => go('#/help') },
    { label: 'Settings & backup', onclick: () => go('#/settings') },
  ]));

  fill(root, 
    topBar({ title: 'Crochet Notebook', actions: [syncButton(), more] }),
    h('main.content',
      h('div.search', icon('search'), search),
      chips,
      results),
    h('button.fab', { type: 'button', onclick: newPattern }, icon('plus'), 'New pattern'),
  );
  render();
  if (state.scroll) requestAnimationFrame(() => window.scrollTo(0, state.scroll));
}

let openCard = null; // the card whose Delete button is showing; only one at a time

/**
 * Like WhatsApp: swiping a card to the left uncovers a Delete button; tapping it moves the
 * pattern to the Trash. Swiping back, tapping the card or opening another card closes it.
 */
function swipeToReveal(card, onDelete) {
  const REVEAL = 96;
  const del = h('button.swipe-delete', {
    type: 'button',
    onclick: (e) => { e.stopPropagation(); close(); onDelete(); },
  }, icon('trash'), h('span', 'Delete'));
  const wrap = h('div.swipe-wrap', del, card);
  let startX = 0; let startY = 0; let base = 0; let x = 0; let mode = null;
  const set = (v, animate) => {
    x = v;
    card.style.transition = animate ? 'transform .2s ease-out' : 'none';
    card.style.transform = v ? `translateX(${v}px)` : '';
    del.style.visibility = v ? 'visible' : 'hidden';
  };
  const close = () => { set(0, true); if (openCard === api) openCard = null; };
  const open = () => { if (openCard && openCard !== api) openCard.close(); set(-REVEAL, true); openCard = api; };
  const api = { close };
  set(0, false);
  card.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX; startY = e.touches[0].clientY; base = x; mode = null;
  }, { passive: true });
  card.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    const mx = t.clientX - startX; const my = t.clientY - startY;
    if (!mode && (Math.abs(mx) > 8 || Math.abs(my) > 8)) mode = Math.abs(mx) > Math.abs(my) ? 'x' : 'y';
    if (mode !== 'x') return;
    e.preventDefault();
    if (openCard && openCard !== api) openCard.close();
    set(Math.max(-REVEAL * 1.3, Math.min(0, base + mx)), false);
  }, { passive: false });
  const end = () => {
    if (mode !== 'x') return;
    card.dataset.swiped = '1'; // the tap that ends a swipe doesn't open the pattern
    setTimeout(() => delete card.dataset.swiped, 400);
    if (x < -REVEAL / 2) open(); else close();
    mode = null;
  };
  card.addEventListener('touchend', end);
  card.addEventListener('touchcancel', end);
  // A tap on an open card just closes it.
  card.addEventListener('click', (e) => { if (x) { e.stopImmediatePropagation(); close(); } }, true);
  return wrap;
}

async function newPattern() {
  const choice = await dialog({
    title: 'New pattern',
    body: (finish) => {
      // A real <label> around the file picker, so the tap itself opens the photo picker (iPhone needs that).
      // The iPhone then offers Photo Library, Take Photo or Choose File: a photo taken with the
      // camera goes to the scanner, pictures from the library are kept as they are.
      const picker = h('input', {
        type: 'file', accept: 'image/*', multiple: true, hidden: true,
        onchange: () => {
          const files = [...picker.files];
          if (!files.length) return;
          finish(isFreshCameraPhoto(files) ? { scan: files[0] } : { pages: files });
        },
      });
      return h('div.kind-options',
        h('label.kind-option', picker,
          h('div.kind-title', 'Photos or screenshots'),
          h('div.kind-text', 'Take Photo of a paper page and it’s straightened and cleaned up like a scanner. Pictures from your library (Instagram, YouTube…) are kept as they are.')),
        h('button.kind-option', { type: 'button', onclick: () => finish('free') },
          h('div.kind-title', 'Write it'), h('div.kind-text', 'Type or paste the pattern, in Arabic or English.')));
    },
    buttons: [{ label: 'Cancel', value: null }],
  });
  if (choice?.pages) { await patternFromPages(choice.pages); return; }
  if (choice?.scan) {
    const { scanPages } = await import('../scan.js');
    const pages = await scanPages(choice.scan, { camera: true });
    if (pages.length) await patternFromPages(pages);
    return;
  }
  if (choice) go(`#/new/${choice}`);
}

/** A new pattern made of its pages: asks for a title, keeps the pictures, opens it. */
async function patternFromPages(files) {
  const input = h('input', { type: 'text', dir: 'auto', placeholder: 'e.g. Bunny Amigurumi', 'aria-label': 'Title' });
  const ok = await dialog({
    title: files.length > 1 ? `Name this pattern (${files.length} pages)` : 'Name this pattern',
    body: input,
    buttons: [{ label: 'Cancel', value: false }, { label: 'Create', value: true, primary: true }],
    onOpen: () => input.focus(),
  });
  if (!ok) return;
  const doc = newDoc(Date.now(), true);
  doc.pattern.title = input.value.trim();
  let failed = 0;
  for (const f of files) {
    try {
      const fileName = await storePickedImage(f);
      doc.photos.push({ id: newId(), patternId: doc.pattern.id, fileName, caption: '', position: doc.photos.length, createdAt: Date.now(), kind: 'page' });
    } catch {
      failed++;
    }
  }
  if (!doc.photos.length) { snackbar("Couldn't read those pictures."); return; }
  await db.savePattern(doc);
  go(`#/p/${doc.pattern.id}`);
  if (failed) snackbar(`${failed} picture${failed === 1 ? '' : 's'} couldn't be read.`);
}


/** Cloud button: shows the sync status; a tap syncs now (and signs in again when needed). */
function syncButton() {
  if (!sync.signedIn()) return null;
  const label = h('span.sync-label');
  const btn = h('button.sync-btn', {
    type: 'button',
    onclick: () => {
      sync.syncNow({ interactive: true })
        .then(() => { if (sync.currentStatus().state === 'idle') snackbar('Synced with Google Drive'); })
        .catch((e) => snackbar(e.message || String(e)));
    },
  }, icon('cloud'), label);
  sync.watchStatus(btn, (s) => {
    btn.className = `sync-btn ${s.state}`;
    const text = { idle: 'Synced', syncing: s.message ? `Syncing ${s.message}` : 'Syncing…', 'needs-tap': 'Tap to sync', error: 'Sync problem' }[s.state] || '';
    btn.setAttribute('aria-label', s.state === 'error' ? `Sync problem: ${s.message}. Tap to try again.` : text);
    btn.title = btn.getAttribute('aria-label');
    label.textContent = s.state === 'needs-tap' || s.state === 'error' || (s.state === 'syncing' && s.message) ? text : '';
  });
  return btn;
}

/** A colour (0–5) for a pattern with no category, from its id. */
function tintOf(key) {
  let n = 0;
  for (const ch of String(key)) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return n % 6;
}
