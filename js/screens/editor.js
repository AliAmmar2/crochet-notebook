import * as db from '../db.js';
import { h, fill, icon, iconButton, topBar, menu, dialog, confirm, snackbar, photoImg, autoGrow, debounce, storePickedImage } from '../ui.js';
import { parse } from '../parser.js';
import {
  newDoc, newSection, newStep, newId, isBlank, formatHook, YARN_WEIGHTS, linkTargets, sectionById,
  removeSection, insertParsed, toFreeText, toStructured,
} from '../model.js';
import { back, setLeaveGuard } from '../app.js';

const COMMON_HOOKS = [2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 8, 10];

// Text read from screenshots, waiting for the next new pattern to open: { text, files }.
let pendingImport = null;
export function setPendingImport(v) { pendingImport = v; }

/** id: an existing pattern's id, or null for a new one (freeText says which kind). */
export async function editorScreen(root, id, freeText) {
  let doc = id ? await db.getPattern(id) : newDoc(Date.now(), freeText);
  if (!doc) { back(); return; }
  let everSaved = !!id;
  let cats = await db.categories();
  const allDocs = await db.allPatterns();
  const knownTags = [...new Map(allDocs.flatMap((d) => d.tags).map((t) => [t.toLowerCase(), t])).values()];

  const save = debounce(async () => {
    if (!everSaved && isBlank(doc)) return;
    await db.savePattern(doc);
    if (!everSaved) history.replaceState(history.state, '', `#/edit/${doc.pattern.id}`);
    everSaved = true;
  }, 600);
  const changed = () => save();
  setLeaveGuard(() => save.flush());

  const main = h('main.content.editor');
  const openNotes = new Set(); // steps and parts whose empty note field is shown
  const title = () => (id ? 'Edit pattern' : 'New pattern');
  const more = iconButton('more', 'More', (e) => menu(e.currentTarget, [
    { label: doc.pattern.isFreeText ? 'Convert to parts & steps…' : 'Convert to free text…', onclick: convert },
  ]));

  async function convert() {
    const toFree = !doc.pattern.isFreeText;
    const ok = await confirm(
      toFree ? 'Convert to free text?' : 'Convert to parts & steps?',
      toFree
        ? 'All parts and steps are joined into one block of text. Ticks in work mode are cleared.'
        : 'Each line becomes a step, and lines ending in “:” start a new part. Ticks in work mode are cleared.',
      'Convert');
    if (!ok) return;
    doc = toFree ? toFreeText(doc) : toStructured(doc);
    if (everSaved) await db.resetProgress(doc.pattern.id);
    changed();
    render();
  }

  // ---------- Fields ----------

  const field = (label, input) => h('label.field', h('span.field-label', label), input);

  function textInput(obj, key, attrs = {}) {
    return h('input', { type: 'text', value: obj[key] ?? '', dir: 'auto', ...attrs, oninput: (e) => { obj[key] = e.target.value; changed(); } });
  }

  function textArea(obj, key, attrs = {}) {
    return autoGrow(h('textarea', { value: obj[key] ?? '', dir: 'auto', rows: 2, ...attrs, oninput: (e) => { obj[key] = e.target.value; changed(); } }));
  }

  function categorySelect() {
    const sel = h('select', {
      onchange: async (e) => {
        if (e.target.value === '__new') {
          const name = await askText('New category', 'Name');
          if (name) {
            const c = { id: newId(), name, sortOrder: cats.length };
            await db.saveCategory(c);
            cats = await db.categories();
            doc.pattern.categoryId = c.id;
            changed();
          }
          render();
          return;
        }
        doc.pattern.categoryId = e.target.value || null;
        changed();
      },
    },
    h('option', { value: '' }, 'None'),
    cats.map((c) => h('option', { value: c.id, selected: c.id === doc.pattern.categoryId }, c.name)),
    h('option', { value: '__new' }, 'New category…'));
    return field('Category', sel);
  }

  function terminology() {
    const btn = (t) => h('button.seg', {
      type: 'button',
      class: doc.pattern.terminology === t ? 'active' : '',
      onclick: () => { doc.pattern.terminology = t; changed(); render(); },
    }, `${t} terms`);
    return h('div.field', h('span.field-label', 'Stitch names'), h('div.segmented', btn('US'), btn('UK')));
  }

  function tagsEditor() {
    const box = h('div.field', h('span.field-label', 'Tags'));
    const chips = h('div.chip-row', doc.tags.map((t) => h('button.chip.active', {
      type: 'button',
      onclick: () => { doc.tags = doc.tags.filter((x) => x !== t); changed(); render(); },
    }, `#${t} `, icon('close', 'small'))));
    const suggest = h('div.chip-row.suggest');
    const add = (t) => {
      const tag = t.trim().replace(/^#/, '');
      if (tag && !doc.tags.some((x) => x.toLowerCase() === tag.toLowerCase())) {
        doc.tags = [...doc.tags, tag].sort((a, b) => a.localeCompare(b));
        changed();
      }
      render();
      main.querySelector('.tag-input')?.focus();
    };
    const input = h('input.tag-input', {
      type: 'text', placeholder: 'Add a tag, e.g. winter', dir: 'auto', enterkeyhint: 'done',
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(input.value); } },
      oninput: () => {
        const q = input.value.trim().toLowerCase();
        if (input.value.includes(',')) { add(input.value.replace(',', '')); return; }
        fill(suggest, ...(q ? knownTags.filter((t) => t.toLowerCase().startsWith(q) && !doc.tags.includes(t)).slice(0, 8) : [])
          .map((t) => h('button.chip', { type: 'button', onclick: () => add(t) }, t)));
      },
      onblur: () => { if (input.value.trim()) setTimeout(() => { if (document.activeElement?.closest('.suggest')) return; add(input.value); }, 150); },
    });
    box.append(chips, input, suggest);
    return box;
  }

  function hooksEditor() {
    const add = (mm) => {
      if (!(mm > 0 && mm <= 30)) return;
      doc.hooks = [...new Set([...doc.hooks, mm])].sort((a, b) => a - b);
      changed();
      render();
    };
    const other = h('input', {
      type: 'text', inputmode: 'decimal', placeholder: 'Other size in mm', enterkeyhint: 'done',
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); add(parseFloat(other.value.replace(',', '.'))); } },
      onblur: () => { if (other.value.trim()) add(parseFloat(other.value.replace(',', '.'))); },
    });
    return h('div.field', h('span.field-label', 'Hook size'),
      doc.hooks.length ? h('div.chip-row', doc.hooks.map((mm) => h('button.chip.active', {
        type: 'button', onclick: () => { doc.hooks = doc.hooks.filter((x) => x !== mm); changed(); render(); },
      }, `${formatHook(mm)} `, icon('close', 'small')))) : null,
      h('div.chip-row.scroll', COMMON_HOOKS.filter((mm) => !doc.hooks.includes(mm)).map((mm) =>
        h('button.chip', { type: 'button', onclick: () => add(mm) }, formatHook(mm)))),
      other);
  }

  function yarnsEditor() {
    const box = h('div.field', h('span.field-label', 'Yarn'));
    for (const y of doc.yarns) {
      box.append(h('div.yarn',
        h('div.row2', field('Brand / name', textInput(y, 'brand')),
          field('Weight', h('select', { onchange: (e) => { y.weight = e.target.value || null; changed(); } },
            h('option', { value: '' }, 'Not set'),
            YARN_WEIGHTS.map(([k, label]) => h('option', { value: k, selected: y.weight === k }, label))))),
        h('div.row2', field('Colour', textInput(y, 'color')), field('Amount', textInput(y, 'amount'))),
        h('button.text-btn.danger', { type: 'button', onclick: () => { doc.yarns = doc.yarns.filter((x) => x !== y); changed(); render(); } }, 'Remove yarn')));
    }
    box.append(h('button.text-btn', {
      type: 'button',
      onclick: () => { doc.yarns.push({ id: newId(), patternId: doc.pattern.id, brand: '', weight: null, color: '', amount: '', position: 0 }); changed(); render(); },
    }, icon('plus', 'small'), ' Add yarn'));
    return box;
  }

  function photosEditor() {
    const file = h('input', {
      type: 'file', accept: 'image/*', multiple: true, hidden: true,
      onchange: async () => {
        const files = [...file.files];
        file.value = '';
        for (const f of files) {
          try {
            const fileName = await storePickedImage(f);
            doc.photos.push({ id: newId(), patternId: doc.pattern.id, fileName, caption: '', position: 0, createdAt: Date.now() });
          } catch {
            snackbar("Couldn't read that picture.");
          }
        }
        changed();
        render();
      },
    });
    const box = h('div.field', h('span.field-label', 'Photos'));
    box.append(h('div.photo-strip', doc.photos.map((ph) => {
      const isCover = (doc.pattern.coverPhotoId || doc.photos[0]?.id) === ph.id;
      const btn = h('button.strip-photo', {
        type: 'button',
        onclick: (e) => menu(e.currentTarget, [
          { label: 'Use as cover', onclick: () => { doc.pattern.coverPhotoId = ph.id; changed(); render(); } },
          { label: 'Remove', danger: true, onclick: () => {
            doc.photos = doc.photos.filter((x) => x !== ph);
            if (doc.pattern.coverPhotoId === ph.id) doc.pattern.coverPhotoId = null;
            changed(); render();
          } },
        ]),
      }, photoImg(ph.fileName), isCover ? h('span.cover-badge', 'Cover') : null);
      return btn;
    })), file, h('button.text-btn', { type: 'button', onclick: () => file.click() }, icon('photo', 'small'), ' Add photos'));
    return box;
  }

  function glossaryEditor() {
    const box = h('div.field', h('span.field-label', 'Abbreviations just for this pattern'));
    for (const g of doc.glossary) {
      box.append(h('div.abbr-row',
        textInput(g, 'abbreviation', { placeholder: 'Abbr.', class: 'abbr-input' }),
        textInput(g, 'meaning', { placeholder: 'Meaning' }),
        iconButton('close', 'Remove', () => { doc.glossary = doc.glossary.filter((x) => x !== g); changed(); render(); })));
    }
    box.append(h('button.text-btn', {
      type: 'button',
      onclick: () => { doc.glossary.push({ id: newId(), abbreviation: '', meaning: '', patternId: doc.pattern.id, terminology: null }); render(); },
    }, icon('plus', 'small'), ' Add abbreviation'));
    return box;
  }

  // ---------- Parts and steps ----------

  function stepEditor(s, st, index) {
    const sec = s.section;
    const showNote = st.note.trim() || openNotes.has(st.id);
    const count = h('input.count-input', {
      type: 'text', inputmode: 'numeric', value: st.stitchCount ?? '', placeholder: 'Sts', 'aria-label': 'Stitch count',
      oninput: (e) => { const n = parseInt(e.target.value, 10); st.stitchCount = Number.isNaN(n) ? null : n; changed(); },
    });
    const row = h('div.step-edit', { 'data-step': st.id },
      h('div.step-edit-top',
        textInput(st, 'label', { placeholder: 'Rnd 1', class: 'label-input', 'aria-label': 'Label' }),
        count,
        iconButton('more', 'Step options', (e) => menu(e.currentTarget, [
          { label: 'Insert step below', onclick: () => addStep(s, index + 1) },
          !showNote ? { label: 'Add note', onclick: () => { openNotes.add(st.id); render(); focusStep(st.id, 'note'); } } : null,
          { label: 'Duplicate', onclick: () => { s.steps.splice(index + 1, 0, { ...st, id: newId() }); changed(); render(); } },
          index > 0 ? { label: 'Move up', onclick: () => { move(s.steps, index, index - 1); changed(); render(); } } : null,
          index < s.steps.length - 1 ? { label: 'Move down', onclick: () => { move(s.steps, index, index + 1); changed(); render(); } } : null,
          doc.sections.length > 1 ? { label: 'Move to another part…', onclick: () => moveStepToPart(s, st) } : null,
          { label: 'Delete', danger: true, onclick: () => deleteStep(s, st, index) },
        ]))),
      textArea(st, 'text', { placeholder: 'Instruction, e.g. (sc, inc) x6', rows: 1, class: 'step-text', 'aria-label': 'Instruction' }),
      showNote ? textArea(st, 'note', { placeholder: 'Note', rows: 1, class: 'step-note-input', 'aria-label': 'Note' }) : null);
    row.dataset.section = sec.id;
    return row;
  }

  function deleteStep(s, st, index) {
    s.steps.splice(index, 1);
    changed();
    render();
    snackbar('Step deleted', { label: 'Undo', onclick: () => { s.steps.splice(Math.min(index, s.steps.length), 0, st); changed(); render(); } });
  }

  async function moveStepToPart(from, st) {
    const others = doc.sections.filter((x) => x !== from);
    const target = await dialog({
      title: 'Move to another part',
      body: (finish) => h('div.option-list', others.map((o) => h('button.option-btn', { type: 'button', onclick: () => finish(o) },
        o.section.name.trim() || `Part ${doc.sections.indexOf(o) + 1}`))),
      buttons: [{ label: 'Cancel', value: null }],
    });
    if (!target) return;
    from.steps = from.steps.filter((x) => x !== st);
    target.steps.push({ ...st, sectionId: target.section.id });
    changed();
    render();
  }

  function addStep(s, at = s.steps.length) {
    const st = newStep(s.section.id);
    s.steps.splice(at, 0, st);
    changed();
    render();
    focusStep(st.id, 'text');
  }

  function focusStep(stepId, which) {
    requestAnimationFrame(() => {
      const el = main.querySelector(`[data-step="${stepId}"] ${which === 'note' ? '.step-note-input' : '.step-text'}`);
      el?.focus();
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  function partEditor(s, index) {
    const sec = s.section;
    const source = sectionById(doc, sec.linkedSectionId);
    const showNotes = sec.notes.trim() || openNotes.has(sec.id);
    const targets = linkTargets(doc, sec.id);
    const qty = h('div.qty-stepper',
      h('span', 'Make'),
      iconButton('minus', 'One fewer', () => { if (sec.quantity > 1) { sec.quantity--; changed(); render(); } }),
      h('strong', `× ${sec.quantity}`),
      iconButton('plus', 'One more', () => { if (sec.quantity < 99) { sec.quantity++; changed(); render(); } }));
    const card = h('section.part-edit',
      h('div.part-edit-top',
        textInput(sec, 'name', { placeholder: 'Part name (optional), e.g. Head', class: 'part-name-input', 'aria-label': 'Part name' }),
        iconButton('more', 'Part options', (e) => menu(e.currentTarget, [
          !showNotes ? { label: 'Add notes', onclick: () => { openNotes.add(sec.id); render(); } } : null,
          targets.length && !source ? { label: 'Same as another part…', onclick: () => pickLink(s, targets) } : null,
          source ? { label: 'Remove “same as” link', onclick: () => { sec.linkedSectionId = null; changed(); render(); } } : null,
          index > 0 ? { label: 'Move part up', onclick: () => { move(doc.sections, index, index - 1); changed(); render(); } } : null,
          index < doc.sections.length - 1 ? { label: 'Move part down', onclick: () => { move(doc.sections, index, index + 1); changed(); render(); } } : null,
          { label: 'Duplicate part', onclick: () => duplicatePart(index) },
          { label: 'Delete part', danger: true, onclick: () => deletePart(s, index) },
        ]))),
      qty,
      source ? h('div.link-edit',
        h('div.link-note', icon('link', 'small'), `Same as ${source.section.name.trim() || 'another part'} — its steps are shown first`),
        field("What's different?", textInput(sec, 'linkNote', { placeholder: 'e.g. stop after Rnd 8' }))) : null,
      showNotes ? field('Notes for this part', textArea(sec, 'notes')) : null,
      s.steps.map((st, i) => stepEditor(s, st, i)),
      h('div.part-actions',
        h('button.text-btn', { type: 'button', onclick: () => addStep(s) }, icon('plus', 'small'), ' Add step'),
        h('button.text-btn', { type: 'button', onclick: () => pasteLines(s.section.id) }, icon('paste', 'small'), ' Paste lines…')));
    return card;
  }

  async function pickLink(s, targets) {
    let chosen = null;
    await dialog({
      title: 'Same as which part?',
      body: h('div.option-list', targets.map((t) => h('label.option',
        h('input', { type: 'radio', name: 'link', onchange: () => { chosen = t; } }),
        h('span', { dir: 'auto' }, t.section.name.trim() || `Part ${doc.sections.indexOf(t) + 1}`)))),
      buttons: [{ label: 'Cancel', value: null }, { label: 'OK', value: true, primary: true }],
    }).then((ok) => { if (!ok) chosen = null; });
    if (!chosen) return;
    s.section.linkedSectionId = chosen.section.id;
    changed();
    render();
  }

  function duplicatePart(index) {
    const src = doc.sections[index];
    const sid = newId();
    const copy = {
      section: { ...src.section, id: sid, name: src.section.name.trim() ? `${src.section.name} (copy)` : '' },
      steps: src.steps.map((st) => ({ ...st, id: newId(), sectionId: sid })),
    };
    doc.sections.splice(index + 1, 0, copy);
    changed();
    render();
  }

  async function deletePart(s, index) {
    if (!(await confirm('Delete this part?', 'Its steps are deleted too. You can undo right after.', 'Delete', true))) return;
    const before = doc;
    doc = removeSection(doc, s.section.id);
    changed();
    render();
    snackbar('Part deleted', { label: 'Undo', onclick: () => { doc = before; changed(); render(); } });
  }

  async function pasteLines(targetSectionId, initialText = '', fromScreenshots = false) {
    const preview = h('div.paste-preview');
    const area = h('textarea.paste-area', {
      rows: 8, dir: 'auto', placeholder: 'R1: 6 sc in MR (6)\nR2: inc x6 (12)\n…',
      value: initialText,
      oninput: () => showPreview(),
    });
    function showPreview() {
      const parsed = parse(area.value);
      fill(preview, ...(parsed.length ? [h('div.field-label', 'Preview')] : []), ...parsed.map((p) => h('div.preview-part',
        p.name != null ? h('div.preview-name', { dir: 'auto' }, p.name, p.quantity > 1 ? `  · Make ${p.quantity}` : '') : null,
        p.steps.length ? p.steps.map((st) => h('div.preview-step', { dir: 'auto' },
          st.label ? h('b', `${st.label}  `) : null, st.text, st.stitchCount != null ? h('span.badge', `(${st.stitchCount})`) : null))
          : h('div.muted', '(no steps)'))));
    }
    const body = h('div',
      fromScreenshots ? h('p.hint.import-note', 'This is the text read from your pictures. Fix any wrong words, and delete names, likes and anything that isn’t part of the pattern.') : null,
      h('p.hint', 'One step per line. A line ending in “:” (like “Head:” or “Arms x2:”) starts a new part. “R1”, “Rnd 5:” or “1.” at the start becomes the label; “(18)” or “= 18” at the end becomes the stitch count.'),
      area, preview);
    if (initialText) showPreview();
    const ok = await dialog({
      title: fromScreenshots ? 'Check the text' : 'Paste or type many lines',
      body,
      buttons: [{ label: 'Cancel', value: false }, { label: fromScreenshots ? 'Create' : 'Add', value: true, primary: true }],
      onOpen: () => { if (!fromScreenshots) area.focus(); },
    });
    if (!ok) return false;
    const parsed = parse(area.value);
    if (!parsed.length) return false;
    doc = insertParsed(doc, targetSectionId, parsed);
    changed();
    render();
    return true;
  }

  /** A new pattern from screenshots: check the text, then keep the pictures with the pattern. */
  async function finishImport({ text, files }) {
    if (!(await pasteLines(null, text, true))) return;
    for (const f of files) {
      try {
        const fileName = await storePickedImage(f);
        doc.photos.push({ id: newId(), patternId: doc.pattern.id, fileName, caption: '', position: 0, createdAt: Date.now() });
      } catch { /* the steps matter more than the picture */ }
    }
    changed();
    render();
    snackbar('Pattern created. Add a title, and fix anything that was misread.');
  }

  // ---------- Layout ----------

  function render() {
    const scroll = window.scrollY;
    const p = doc.pattern;
    const instructions = h('div.instructions',
      h('div.instructions-head', h('h2', 'Instructions'),
        !p.isFreeText ? h('button.text-btn', { type: 'button', onclick: () => pasteLines(null) }, icon('paste', 'small'), ' Paste or type many lines…') : null));
    if (p.isFreeText) {
      instructions.append(autoGrow(h('textarea.body-input', {
        value: p.body, dir: 'auto', rows: 10, placeholder: 'Write the pattern any way you like, in English or Arabic.',
        oninput: (e) => { p.body = e.target.value; changed(); },
      })));
    } else {
      doc.sections.forEach((s, i) => instructions.append(partEditor(s, i)));
      instructions.append(h('button.outline-btn', {
        type: 'button',
        onclick: () => { doc.sections.push(newSection(doc.pattern.id)); changed(); render(); main.querySelector('.part-edit:last-of-type .part-name-input')?.focus(); },
      }, icon('plus', 'small'), ' Add a part (e.g. Head, Border)'));
    }
    fill(main, 
      field('Title', textInput(p, 'title', { placeholder: 'e.g. Bunny Amigurumi', class: 'title-input' })),
      h('div.row2', categorySelect(), terminology()),
      tagsEditor(),
      hooksEditor(),
      yarnsEditor(),
      h('div.row2', field('Finished size', textInput(p, 'finishedSize')), field('Time', textInput(p, 'estimatedTime'))),
      field('Source (book, link, person…)', textInput(p, 'source')),
      field('General notes', textArea(p, 'notes')),
      photosEditor(),
      glossaryEditor(),
      instructions,
    );
    window.scrollTo(0, scroll);
  }

  fill(root, 
    topBar({ back: () => back(), backIcon: 'check', title: title(), actions: [more] }),
    main,
  );
  root.querySelector('.topbar .icon-btn').setAttribute('aria-label', 'Done');
  render();
  if (!id && !freeText && pendingImport) {
    const imp = pendingImport;
    pendingImport = null;
    finishImport(imp);
  }
  if (!id) main.querySelector('.title-input')?.focus();
}

function move(list, from, to) {
  list.splice(to, 0, list.splice(from, 1)[0]);
}

async function askText(title, label) {
  const input = h('input', { type: 'text', dir: 'auto', 'aria-label': label, placeholder: label });
  const ok = await dialog({
    title, body: input,
    buttons: [{ label: 'Cancel', value: false }, { label: 'OK', value: true, primary: true }],
    onOpen: () => input.focus(),
  });
  return ok ? input.value.trim() : '';
}
