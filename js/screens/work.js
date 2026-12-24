import { dirFor } from '../search.js';
import * as db from '../db.js';
import { h, fill, icon, iconButton, topBar, menu, confirm, patternLines, stepView, debounce, linkified } from '../ui.js';
import { Glossary } from '../glossary.js';
import { workSteps, doneKey, sectionById, sameAsText, ordinal } from '../model.js';
import { back, setLeaveGuard } from '../app.js';

const copyShown = new Map(); // part id → which copy ("1st of 2") is shown

export async function workScreen(root, id) {
  const [doc, globalGlossary, savedScale] = await Promise.all([db.getPattern(id), db.glossary(), db.getMeta('workTextScale')]);
  if (!doc) { back(); return; }
  await db.patchPattern(id, { lastWorkedAt: Date.now() });
  let progress = await db.progress(id);
  const done = await db.doneSet(id);
  const glossary = new Glossary([...globalGlossary, ...doc.glossary], doc.pattern.terminology);
  const steps = workSteps(doc);
  const keyOf = (ws) => doneKey(id, ws.section.section.id, ws.step.id, ws.copyIndex);
  let scale = savedScale || 1;

  const letSleep = keepAwake();
  const list = h('main.work-list');
  const progressBar = h('div.progress', h('div.progress-fill'));
  const progressText = h('div.progress-text');

  function setScale(v) {
    scale = Math.min(2.2, Math.max(0.8, Math.round(v * 100) / 100));
    root.style.setProperty('--work-scale', scale);
    db.setMeta('workTextScale', scale);
  }

  const more = iconButton('more', 'More', (e) => menu(e.currentTarget, [
    { label: 'Reset counters', onclick: () => { progress = { ...progress, rowCounter: 0, repeatCounter: 0 }; saveCounters(); } },
    { label: 'Reset all progress…', danger: true, onclick: resetAll },
  ]));

  async function resetAll() {
    const ok = await confirm('Reset all progress?',
      doc.pattern.isFreeText
        ? 'This sets both counters back to 0 and goes back to the top of the pattern.'
        : 'This unchecks every step and sets both counters back to 0.', 'Reset', true);
    if (!ok) return;
    await db.resetProgress(id);
    progress = await db.progress(id);
    done.clear();
    updateCounters();
    if (doc.pattern.isFreeText) window.scrollTo(0, 0); else renderSteps();
  }

  // ---- Counters ----
  const rowValue = h('div.counter-value');
  const repValue = h('div.counter-value');
  const counter = (label, valueEl, field) => h('div.counter',
    h('button.counter-btn', { type: 'button', 'aria-label': `${label} minus one`, onclick: () => change(field, -1) }, icon('minus')),
    h('div.counter-mid', h('div.counter-label', label), valueEl),
    h('button.counter-btn.plus', { type: 'button', 'aria-label': `${label} plus one`, onclick: () => change(field, 1) }, icon('plus')));
  function change(field, delta) {
    progress = { ...progress, [field]: Math.max(0, progress[field] + delta) };
    saveCounters();
  }
  function saveCounters() { updateCounters(); db.saveCounters(progress); }
  function updateCounters() {
    rowValue.textContent = progress.rowCounter;
    repValue.textContent = progress.repeatCounter;
  }

  // ---- Steps ----
  function renderSteps() {
    const current = steps.find((ws) => !done.has(keyOf(ws)));
    const total = steps.length;
    const doneCount = steps.filter((ws) => done.has(keyOf(ws))).length;
    progressBar.firstChild.style.width = total ? `${(doneCount / total) * 100}%` : '0';
    progressText.textContent = `${doneCount} of ${total} steps done`;

    const single = doc.sections.length === 1 && !doc.sections[0].section.name.trim() && doc.sections[0].section.quantity === 1;
    const rows = [];
    for (const s of doc.sections) {
      const sid = s.section.id;
      const all = steps.filter((ws) => ws.section === s);
      const q = s.section.quantity;
      const shown = Math.min(copyShown.get(sid) ?? 0, q - 1);
      if (!single) {
        const per = [...Array(q).keys()].map((c) => {
          const inCopy = all.filter((ws) => ws.copyIndex === c);
          return [inCopy.filter((ws) => done.has(keyOf(ws))).length, inCopy.length];
        });
        const [d, t] = per[shown] || [0, 0];
        const source = sectionById(doc, s.section.linkedSectionId);
        rows.push(h('div.work-head',
          h('div.work-head-top', h('span.work-part-name', { dir: dirFor(s.section.name) }, s.section.name.trim() || 'Part'), h('span.muted', `${d}/${t}`)),
          q > 1 ? h('div.chip-row', per.map(([pd, pt], i) => h('button.chip', {
            type: 'button', class: i === shown ? 'active' : '',
            onclick: () => { copyShown.set(sid, i); renderSteps(); },
          }, `${ordinal(i + 1)} of ${q}${pt > 0 && pd === pt ? ' ✓' : ''}`))) : null,
          source ? h('div.link-note', icon('link', 'small'),
            h('span', { dir: 'auto' }, sameAsText(source, s.section))) : null,
          s.section.notes.trim() ? h('div.prewrap', { dir: dirFor(s.section.notes) }, linkified(s.section.notes)) : null));
      }
      for (const ws of all.filter((x) => x.copyIndex === shown)) {
        const key = keyOf(ws);
        const isDone = done.has(key);
        rows.push(h('label.work-step', { class: `${ws === current ? 'current' : ''} ${isDone ? 'done' : ''}` },
          h('input', {
            type: 'checkbox', checked: isDone,
            onchange: (e) => toggle(ws, e.target.checked),
          }),
          stepView(ws.step, glossary, isDone)));
      }
    }
    if (!steps.length) rows.push(h('div.empty', 'This pattern has no steps yet.'));
    fill(list, ...rows);
  }

  async function toggle(ws, isDone) {
    const key = keyOf(ws);
    if (isDone) done.add(key); else done.delete(key);
    db.setDone({ patternId: id, sectionId: ws.section.section.id, stepId: ws.step.id, copyIndex: ws.copyIndex }, isDone);
    const y = window.scrollY;
    renderSteps();
    window.scrollTo(0, y);
  }

  // ---- Free text: lines in large print, opening where you left off ----
  let lineEls = [];
  function renderFreeText() {
    lineEls = patternLines(doc.pattern.body, glossary);
    list.classList.add('free');
    fill(list, ...lineEls);
  }

  const saveScroll = debounce(() => {
    const top = document.querySelector('.topbar')?.getBoundingClientRect().bottom || 0;
    const i = lineEls.findIndex((el) => el.getBoundingClientRect().bottom > top);
    if (i < 0) return;
    const offset = Math.max(0, Math.round(top - lineEls[i].getBoundingClientRect().top));
    // (A pixel or two is just rounding, not the user moving on.)
    if (i === progress.scrollIndex && Math.abs(offset - progress.scrollOffset) < 3) return;
    progress = { ...progress, scrollIndex: i, scrollOffset: offset };
    db.savePlace(progress);
  }, 600);

  fill(root, 
    topBar({
      back, backIcon: 'close', title: doc.pattern.title.trim() || 'Untitled', subtitle: 'Work mode',
      actions: [
        h('button.icon-btn.text-size', { type: 'button', 'aria-label': 'Smaller text', onclick: () => setScale(scale - 0.15) }, 'A−'),
        h('button.icon-btn.text-size', { type: 'button', 'aria-label': 'Larger text', onclick: () => setScale(scale + 0.15) }, 'A+'),
        more,
      ],
    }),
    doc.pattern.isFreeText ? null : h('div.work-progress', progressBar, progressText),
    list,
    h('footer.counters', counter('Row', rowValue, 'rowCounter'), counter('Repeat', repValue, 'repeatCounter')),
  );
  root.classList.add('work');
  setScale(scale);
  updateCounters();

  if (doc.pattern.isFreeText) {
    renderFreeText();
    requestAnimationFrame(() => {
      const el = lineEls[Math.min(progress.scrollIndex, lineEls.length - 1)];
      if (el && (progress.scrollIndex || progress.scrollOffset)) {
        const top = document.querySelector('.topbar').getBoundingClientRect().bottom;
        window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - top + progress.scrollOffset);
      }
      window.addEventListener('scroll', saveScroll, { passive: true });
    });
  } else {
    renderSteps();
    // Scroll to the first step that isn't ticked yet.
    requestAnimationFrame(() => {
      const cur = list.querySelector('.work-step.current');
      if (cur && cur !== list.querySelector('.work-step')) cur.scrollIntoView({ block: 'center' });
    });
  }

  // Counters and ticks that arrived from another device.
  const onSynced = async () => {
    const { rowCounter, repeatCounter } = await db.progress(id);
    progress = { ...progress, rowCounter, repeatCounter };
    const ticks = await db.doneSet(id);
    done.clear();
    ticks.forEach((k) => done.add(k));
    updateCounters();
    if (!doc.pattern.isFreeText) { const y = window.scrollY; renderSteps(); window.scrollTo(0, y); }
  };
  window.addEventListener('crochet-synced', onSynced);

  setLeaveGuard(() => {
    window.removeEventListener('crochet-synced', onSynced);
    window.removeEventListener('scroll', saveScroll);
    saveScroll.flush();
    root.classList.remove('work');
    root.style.removeProperty('--work-scale');
    letSleep();
  }, () => saveScroll.flush());
}

/** Keeps the screen on while working, where the browser allows it. Returns a function to stop. */
function keepAwake() {
  let lock = null;
  let on = true;
  // The browser lets go whenever the app is left for a moment, so ask again on coming back.
  const ask = async () => {
    if (!on || document.visibilityState !== 'visible') return;
    try {
      const l = await navigator.wakeLock?.request('screen');
      if (on) lock = l; else l?.release();
    } catch { /* not allowed, e.g. in Low Power Mode */ }
  };
  document.addEventListener('visibilitychange', ask);
  ask();
  return () => {
    on = false;
    document.removeEventListener('visibilitychange', ask);
    lock?.release().catch(() => {});
  };
}
