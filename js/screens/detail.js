import * as db from '../db.js';
import { h, fill, icon, iconButton, topBar, menu, confirm, snackbar, fullPhoto, logoImg, linkified, glossaryText, stepView } from '../ui.js';
import { Glossary } from '../glossary.js';
import { dirFor } from '../search.js';
import { displayLines } from '../patternText.js';

// Every line of a written pattern reads right to left, whatever its language.
const rtlLine = (el) => { el.dir = 'rtl'; return el; };
import { formatHook, weightLabel, coverPhoto, pagesOf, picturesOf, isPageOnly, sectionById, duplicateDoc } from '../model.js';
import { go, back } from '../app.js';

const collapsed = new Set();

export async function detailScreen(root, id) {
  const [doc, cats, globalGlossary] = await Promise.all([db.getPattern(id), db.categories(), db.glossary()]);
  if (!doc || doc.pattern.deletedAt != null) {
    fill(root, topBar({ back }), h('main.content', h('div.empty', 'This pattern no longer exists.')));
    return;
  }
  const p = doc.pattern;
  const glossary = new Glossary([...doc.glossary, ...globalGlossary], p.terminology);
  const category = cats.find((c) => c.id === p.categoryId)?.name;

  const favBtn = iconButton('star', p.isFavorite ? 'Remove from favorites' : 'Add to favorites', async () => {
    p.isFavorite = !p.isFavorite;
    await db.patchPattern(p.id, { isFavorite: p.isFavorite });
    favBtn.classList.toggle('on', p.isFavorite);
  }, p.isFavorite ? 'fav on' : 'fav');

  const more = iconButton('more', 'More', (e) => menu(e.currentTarget, [
    { label: 'Share…', onclick: () => import('../share.js').then((m) => m.sharePattern(doc, category)) },
    { label: 'Duplicate', onclick: duplicate },
    { label: 'Print or save as PDF', onclick: () => window.print() },
    { label: 'Move to Trash', danger: true, onclick: trash },
  ]));

  async function duplicate() {
    const copy = duplicateDoc(doc, Date.now());
    await db.savePattern(copy, { touch: false });
    go(`#/p/${copy.pattern.id}`, true);
    snackbar('Copy made');
  }

  async function trash() {
    if (!(await confirm('Move to Trash?', 'You can restore it from the Trash for 30 days.', 'Move to Trash', true))) return;
    await db.patchPattern(p.id, { deletedAt: Date.now() });
    back();
    snackbar('Moved to Trash', { label: 'Undo', onclick: () => db.patchPattern(p.id, { deletedAt: null }).then(() => go(`#/p/${p.id}`)) });
  }

  const content = h('main.content.detail');
  // The cover (or the app logo when there is none), then the other pictures, shown whole.
  const cover = coverPhoto(doc);
  const pictures = picturesOf(doc);
  content.append(h('div.photo-stack',
    cover ? fullPhoto(cover.fileName) : h('div.logo-cover', logoImg()),
    pictures.filter((ph) => ph !== cover).map((ph) => fullPhoto(ph.fileName))));
  content.append(
    h('h1.pattern-title', { dir: dirFor(p.title) }, p.title.trim() || 'Untitled pattern'),
    h('div.meta', [category, isPageOnly(doc) ? null : `${p.terminology} terms`].filter(Boolean).join('  ·  ')),
  );

  const rows = [];
  if (doc.hooks.length) rows.push(['Hook', doc.hooks.map(formatHook).join(', ')]);
  for (const y of doc.yarns) rows.push(['Yarn', [y.brand, y.weight ? weightLabel(y.weight) : '', y.color, y.amount].filter((x) => x && x.trim()).join(' · ')]);
  if (p.finishedSize.trim()) rows.push(['Size', p.finishedSize]);
  if (p.estimatedTime.trim()) rows.push(['Time', p.estimatedTime]);
  const sources = p.source.split('\n').map((x) => x.trim()).filter(Boolean);
  if (sources.length) rows.push([sources.length > 1 ? 'Sources' : 'Source', sources.map((l) => h('div', { dir: dirFor(l) }, linkified(l)))]);
  if (rows.length) {
    content.append(infoCard('Materials & info', rows.map(([k, v]) => h('div.info-row', h('span.info-key', k),
      typeof v === 'string' ? h('span.info-value', { dir: dirFor(v) }, v) : h('div.info-value', v)))));
  }
  if (p.notes.trim()) content.append(infoCard('Notes', h('div.prewrap', { dir: dirFor(p.notes) }, linkified(p.notes))));

  // The pattern's own pages (screenshots or photos of it), full width so the writing is readable.
  const pages = pagesOf(doc);
  if (pages.length) {
    content.append(h('section.pages', pages.map((ph, i) => h('figure.page',
      fullPhoto(ph.fileName, 'page-img'),
      pages.length > 1 ? h('figcaption', `Page ${i + 1} of ${pages.length}`) : null))));
  }

  if (p.isFreeText && pages.length && !p.body.trim()) {
    // A pattern made of pages only: nothing else to show.
  } else if (p.isFreeText) {
    const card = h('section.part');
    if (!p.body.trim()) card.append(h('div.muted', 'Nothing written yet. Tap ✎ to write the pattern.'));
    else for (const line of displayLines(p.body)) card.append(line.trim() ? rtlLine(glossaryText(line, glossary, 'p')) : h('div.blank-line'));
    content.append(card);
  } else {
    const single = doc.sections.length === 1 && !doc.sections[0].section.name.trim();
    for (const s of doc.sections) content.append(partCard(doc, s, single, glossary));
  }

  const hasContent = p.isFreeText ? p.body.trim() : doc.sections.some((s) => s.steps.length || s.section.linkedSectionId);
  fill(root, 
    topBar({ back, title: '', actions: [favBtn, iconButton('edit', 'Edit', () => go(`#/edit/${p.id}`)), more] }),
    content,
    hasContent ? h('button.fab', { type: 'button', onclick: () => go(`#/work/${p.id}`) }, icon('play'), p.lastWorkedAt ? 'Resume' : 'Start working') : null,
  );
}

function infoCard(title, children) {
  return h('section.info-card', h('h3', title), children);
}

function partCard(doc, s, single, glossary) {
  const sec = s.section;
  const source = sectionById(doc, sec.linkedSectionId);
  const id = sec.id;
  const card = h('section.part');
  const body = h('div.part-body');
  if (!single) {
    const name = sec.name.trim() || 'Part';
    const toggle = h('button.part-head', {
      type: 'button',
      'aria-expanded': String(!collapsed.has(id)),
      onclick: () => {
        if (collapsed.has(id)) collapsed.delete(id); else collapsed.add(id);
        card.classList.toggle('collapsed', collapsed.has(id));
        toggle.setAttribute('aria-expanded', String(!collapsed.has(id)));
      },
    }, h('span.part-name', { dir: dirFor(name) }, name),
    sec.quantity > 1 ? h('span.qty', `Make ${sec.quantity}`) : null,
    icon('down', 'chev'));
    card.append(toggle);
  }
  if (source) {
    body.append(h('div.link-note', icon('link', 'small'),
      h('span', { dir: 'auto' }, `Same as ${source.section.name.trim() || 'another part'}${sec.linkNote.trim() ? ` — ${sec.linkNote}` : ''}`)));
  }
  if (sec.notes.trim()) body.append(h('div.part-notes.prewrap', { dir: dirFor(sec.notes) }, linkified(sec.notes)));
  for (const st of source?.steps || []) body.append(stepView(st, glossary, true));
  if (source && s.steps.length) body.append(h('hr'));
  for (const st of s.steps) body.append(stepView(st, glossary));
  if (!source && !s.steps.length) body.append(h('div.muted', 'No steps yet.'));
  card.append(body);
  if (collapsed.has(id) && !single) card.classList.add('collapsed');
  return card;
}
