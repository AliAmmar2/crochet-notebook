// Small DOM helpers shared by the screens.
import * as db from './db.js';
import { highlightRanges, isRtlText, dirFor } from './search.js';
import { newId } from './model.js';
import { TITLE, BOLD, displayLines } from './patternText.js';

/** h('div.card', { onclick }, 'text', child) */
export function h(tag, attrs, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs != null && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className += ` ${v}`;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'value' || (k in el && k !== 'list' && typeof v !== 'string')) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

/** Replaces el's children, skipping null/false (replaceChildren would print them as text). */
export function fill(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

const ICONS = {
  back: '<path d="M15 5 8 12l7 7"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  more: '<circle cx="12" cy="5.5" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="18.5" r="1.6" fill="currentColor" stroke="none"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="m13.5 6.5 4 4"/>',
  star: '<path d="m12 3.5 2.6 5.6 6 .6-4.5 4.1 1.3 6-5.4-3.1-5.4 3.1 1.3-6-4.5-4.1 6-.6z"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>',
  trash: '<path d="M5 7h14M9.5 7V4.5h5V7M7 7l1 13h8l1-13"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  undo: '<path d="M9 7 4.5 11.5 9 16"/><path d="M5 11.5h9a5 5 0 0 1 0 10h-2"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  play: '<path d="M8 5v14l11-7z" fill="currentColor"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  photo: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><circle cx="9" cy="10.5" r="1.8"/><path d="m4 17 5-4.5 4 3.5 3-2.5 4 3.5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  paste: '<rect x="5" y="5" width="14" height="16" rx="2"/><path d="M9 5V3.5h6V5M8.5 11h7M8.5 15h5"/>',
  camera: '<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2.3l1.4-2h5.6l1.4 2h2.3A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="12" cy="12.8" r="3.3"/>',
  rotate: '<path d="M19 12a7 7 0 1 1-2.1-5"/><path d="M17.5 3.5v4h-4"/>',
  cloud: '<path d="M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.1 4.75 4.75 0 0 0 7 18.5z"/>',
};

export function icon(name, cls = '') {
  const span = document.createElement('span');
  span.className = `icon ${cls}`;
  span.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return span;
}

export function iconButton(name, label, onclick, cls = '') {
  return h('button.icon-btn', { type: 'button', 'aria-label': label, title: label, onclick, class: cls }, icon(name));
}

/** Top bar: back/close button, title, action buttons. */
export function topBar({ back, backIcon = 'back', title, subtitle, actions = [] }) {
  return h('header.topbar',
    back ? iconButton(backIcon, backIcon === 'close' ? 'Close' : 'Back', back) : h('span.topbar-pad'),
    h('div.topbar-title', h('div.title', { dir: dirFor(title) }, title || ''), subtitle ? h('div.subtitle', subtitle) : null),
    h('div.topbar-actions', actions));
}

/** A popup menu anchored to a button. items: [{ label, onclick, danger? }] */
export function menu(anchor, items) {
  closeMenus();
  const r = anchor.getBoundingClientRect();
  const backdrop = h('div.menu-backdrop', { onclick: closeMenus });
  const list = h('div.menu', { role: 'menu' },
    items.filter(Boolean).map((it) => h('button.menu-item', {
      type: 'button',
      class: it.danger ? 'danger' : '',
      onclick: () => { closeMenus(); it.onclick(); },
    }, it.label)));
  list.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
  list.style.visibility = 'hidden';
  document.body.append(backdrop, list);
  // Open below the button if the menu fits there, otherwise above it; keep it on screen either way.
  const vh = window.visualViewport?.height ?? window.innerHeight;
  const height = list.offsetHeight;
  const below = vh - r.bottom - 8;
  const above = r.top - 8;
  let top;
  if (height <= below || below >= above) top = r.bottom + 4;
  else top = r.top - 4 - height;
  top = Math.max(8, Math.min(top, vh - 8 - height));
  list.style.top = `${top}px`;
  list.style.maxHeight = `${vh - 16}px`;
  list.style.visibility = '';
}

export function closeMenus() {
  document.querySelectorAll('.menu, .menu-backdrop').forEach((e) => e.remove());
}

/**
 * A modal dialog. buttons: [{ label, value, primary?, danger? }].
 * Resolves with the clicked button's value, or null when dismissed.
 * body may be a function (finish) => node, so things inside it can close the dialog.
 */
export function dialog({ title, body, buttons = [{ label: 'OK', value: true, primary: true }], onOpen }) {
  return new Promise((resolve) => {
    const dlg = h('dialog.dialog');
    const finish = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.append(
      title ? h('h2.dialog-title', title) : '',
      h('div.dialog-body', (typeof body === 'function' ? body(finish) : body) || ''),
      h('div.dialog-buttons', buttons.map((b) => h('button.text-btn', {
        type: 'button',
        class: `${b.primary ? 'primary' : ''} ${b.danger ? 'danger' : ''}`,
        onclick: () => finish(typeof b.value === 'function' ? b.value() : b.value),
      }, b.label))),
    );
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) finish(null); });
    document.body.append(dlg);
    dlg.showModal();
    onOpen?.(dlg);
  });
}

export const confirm = (title, message, confirmLabel = 'OK', danger = false) => dialog({
  title,
  body: h('p', message),
  buttons: [{ label: 'Cancel', value: false }, { label: confirmLabel, value: true, primary: !danger, danger }],
});

/** Asks for one line of text: the trimmed text, or null when cancelled. */
export async function askText(title, { value = '', placeholder = 'Name', okLabel = 'OK' } = {}) {
  const input = h('input', { type: 'text', value, dir: 'auto', placeholder, 'aria-label': title });
  const ok = await dialog({
    title, body: input,
    buttons: [{ label: 'Cancel', value: false }, { label: okLabel, value: true, primary: true }],
    onOpen: () => input.focus(),
  });
  return ok ? input.value.trim() : null;
}

/** Saves a file through the browser's download. */
export function download(file) {
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

let snackTimer;
/** A short message at the bottom, optionally with an action such as Undo. */
export function snackbar(text, action) {
  document.querySelector('.snackbar')?.remove();
  clearTimeout(snackTimer);
  const bar = h('div.snackbar', h('span', text),
    action ? h('button.text-btn', { type: 'button', onclick: () => { bar.remove(); action.onclick(); } }, action.label) : null);
  document.body.append(bar);
  snackTimer = setTimeout(() => bar.remove(), action ? 6000 : 3000);
}

// ---- Photos: object URLs are cached per file name ----
const urls = new Map();
async function photoUrl(fileName) {
  if (!fileName) return null;
  if (urls.has(fileName)) return urls.get(fileName);
  const blob = await db.getPhoto(fileName);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  urls.set(fileName, url);
  return url;
}

/** The app logo, shown as the cover of patterns that have no cover photo (small: list size). */
export function logoImg(cls = '', small = false) {
  return h('img', { class: `logo-img ${cls}`.trim(), src: `icons/icon-${small ? 192 : 512}.png`, alt: '', decoding: 'async' });
}

export function photoImg(fileName, cls = '', loading = 'lazy') {
  const img = h('img', { class: cls, alt: '', decoding: 'async', loading });
  photoUrl(fileName).then((u) => { if (u) img.src = u; });
  return img;
}

/** A picture shown at its full width and natural shape, nothing cropped. */
export const fullPhoto = (fileName, cls = '') => photoImg(fileName, `full-photo ${cls}`.trim(), 'eager');

/** The picture on a canvas (white behind any transparency), at most max pixels on its longest side. */
export function scaledCanvas(image, max) {
  const scale = Math.min(1, max / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * Stores a picked picture at full quality and returns its file name. Screenshots and normal
 * photos are kept exactly as they are; only very large ones (over 4000 px) are reduced, so
 * small writing in a pattern stays sharp.
 */
export async function storePickedImage(file) {
  const bitmap = await loadImage(file);
  const keep = /^image\/(jpeg|png)$/.test(file.type) && Math.max(bitmap.width, bitmap.height) <= 4000;
  const blob = keep ? file : await new Promise((r) => scaledCanvas(bitmap, 4000).toBlob(r, 'image/jpeg', 0.92));
  const name = `${newId()}.${blob.type === 'image/png' ? 'png' : 'jpg'}`;
  await db.putPhoto(name, blob);
  return name;
}

/**
 * True when the picked pictures are a photo just taken with the camera (Take Photo in the
 * iPhone's picker): a single JPEG made in the last two minutes. Screenshots are PNG, and
 * pictures from the library are older, so those are kept as they are.
 */
export function isFreshCameraPhoto(files) {
  if (files.length !== 1) return false;
  const f = files[0];
  return /^image\/jpe?g$/.test(f.type) && Date.now() - (f.lastModified || 0) < 2 * 60 * 1000;
}

export async function loadImage(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* fall back */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

// ---- Web links in text ----
const TLD = 'com|net|org|io|co|me|tv|app|ly|be|edu|gov|info|shop|store|blog|uk|us|ca|de|fr|ar|sa|eg|ae|jo|kw|qa|ma|tr|ru|in|au';
const URL_RE = new RegExp(`(?:https?://|www\\.)[^\\s<>"]+|\\b[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:${TLD})(?:/[^\\s<>"]*)?(?![\\w.-])`, 'gi');

/** [{ start, end }] of web addresses in text (end exclusive), without trailing punctuation. */
function linkRanges(text) {
  const out = [];
  for (const m of (text || '').matchAll(URL_RE)) {
    let url = m[0];
    while (/[.,;:!?'"\u060C\u061B]$/.test(url) || (/\)$/.test(url) && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length)) url = url.slice(0, -1);
    if (m.index > 0 && /[@\w]/.test(text[m.index - 1])) continue; // part of an email or a word
    out.push({ start: m.index, end: m.index + url.length });
  }
  return out;
}

function linkEl(url) {
  const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  return h('a.link', { href, target: '_blank', rel: 'noopener noreferrer', dir: 'ltr', onclick: (e) => e.stopPropagation() }, url);
}

/** Text with web addresses turned into links that open in the browser. */
export function linkified(text) {
  const out = document.createDocumentFragment();
  appendRich(out, text || '');
  return out;
}

/** Text with known abbreviations underlined (tapping one shows its meaning), links, and
 *  #words# in bold. A line that starts with #Title# is shown as a title. */
export function glossaryText(text, glossary, tag = 'span') {
  const el = h(tag, { dir: dirFor(text) });
  if (TITLE.test(text)) el.classList.add('text-title');
  let pos = 0;
  for (const m of text.matchAll(BOLD)) {
    if (m.index > pos) appendRich(el, text.slice(pos, m.index), glossary);
    const b = h('strong');
    appendRich(b, m[1], glossary);
    el.append(b);
    pos = m.index + m[0].length;
  }
  if (pos < text.length) appendRich(el, text.slice(pos), glossary);
  return el;
}

/** A written pattern as one element per line, each reading right to left whatever its language. */
export const patternLines = (body, glossary) => displayLines(body).map((line) => {
  if (!line.trim()) return h('div.blank-line');
  const el = glossaryText(line, glossary, 'p');
  el.dir = 'rtl';
  return el;
});

function appendRich(el, text, glossary) {
  const links = linkRanges(text);
  const inLink = (a, b) => links.some((r) => a < r.end && b > r.start);
  const marks = [
    ...links.map((r) => ({ ...r, link: true })),
    ...(glossary ? glossary.find(text) : []).filter((x) => !inLink(x.start, x.end)),
  ].sort((a, b) => a.start - b.start);
  let pos = 0;
  for (const hit of marks) {
    if (hit.start > pos) el.append(text.slice(pos, hit.start));
    if (hit.link) { el.append(linkEl(text.slice(hit.start, hit.end))); pos = hit.end; continue; }
    // An inline span, not a button: a button would split the line's words when it reads
    // right to left.
    el.append(h('span.abbr', {
      role: 'button', tabindex: 0,
      onclick: (e) => { e.stopPropagation(); showAbbreviation(hit.entry); },
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); showAbbreviation(hit.entry); } },
    }, text.slice(hit.start, hit.end)));
    pos = hit.end;
  }
  if (pos < text.length) el.append(text.slice(pos));
}

function showAbbreviation(entry) {
  const term = entry.terminology ? ` (${entry.terminology} terms)` : '';
  dialog({ title: entry.abbreviation + term, body: h('p', { dir: dirFor(entry.meaning) }, entry.meaning), buttons: [{ label: 'OK', value: true, primary: true }] });
}

/** Text with search matches marked. */
export function highlighted(text, toks) {
  const el = h('span', { dir: dirFor(text) });
  let pos = 0;
  for (const [s, e] of highlightRanges(text, toks)) {
    if (s > pos) el.append(text.slice(pos, s));
    el.append(h('mark', text.slice(s, e + 1)));
    pos = e + 1;
  }
  if (pos < text.length) el.append(text.slice(pos));
  return el;
}

/** One read-only step: label, text, stitch-count badge, note. Arabic steps read right to left. */
export function stepView(step, glossary, dimmed = false) {
  const rtl = isRtlText(step.text || step.label);
  return h('div.step', { class: dimmed ? 'dimmed' : '', dir: rtl ? 'rtl' : 'ltr' },
    step.label.trim() ? h('span.step-label', { dir: dirFor(step.label) }, step.label) : null,
    h('div.step-body',
      step.text.trim() ? glossaryText(step.text, glossary, 'div') : null,
      step.note.trim() ? h('div.step-note', { dir: dirFor(step.note) }, linkified(step.note)) : null),
    step.stitchCount != null ? h('span.badge', `(${step.stitchCount})`) : null);
}

/**
 * Rows of one-line text fields with a remove button, and up buttons when `up` is set.
 * list is changed in place; onChange() is called after every change. attrs(i) → field attributes.
 */
export function rowsEditor(list, { onChange, attrs, addLabel, min = 0, up = false }) {
  const rows = h('div.edit-rows');
  const draw = (focusLast) => {
    const edit = (change) => () => { change(); onChange(); draw(); };
    fill(rows, list.map((v, i) => h('div.edit-row',
      h('input', {
        type: 'text', value: v, dir: dirFor(v), autocapitalize: 'off', autocorrect: 'off', spellcheck: false, enterkeyhint: 'done', ...attrs(i),
        oninput: (e) => { list[i] = e.target.value; e.target.dir = dirFor(e.target.value); onChange(); },
      }),
      up && i ? iconButton('up', 'Move up', edit(() => list.splice(i - 1, 0, list.splice(i, 1)[0]))) : null,
      list.length > min ? iconButton('close', 'Remove', edit(() => list.splice(i, 1))) : null)));
    if (focusLast) rows.lastChild.querySelector('input').focus();
  };
  draw();
  return [rows, h('button.text-btn', { type: 'button', onclick: () => { list.push(''); draw(true); } }, icon('plus', 'small'), ` ${addLabel}`)];
}

/** Text area that grows with its content. */
export function autoGrow(textarea) {
  const fit = () => { textarea.style.height = 'auto'; textarea.style.height = `${textarea.scrollHeight + 2}px`; };
  textarea.addEventListener('input', fit);
  requestAnimationFrame(fit);
  return textarea;
}

export function debounce(fn, ms) {
  let t = null;
  const d = (...args) => { clearTimeout(t); t = setTimeout(() => { t = null; fn(...args); }, ms); };
  /** Runs now if a call is waiting; otherwise does nothing. */
  d.flush = () => { if (t !== null) { clearTimeout(t); t = null; return fn(); } return undefined; };
  return d;
}

export const fmtDate = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
