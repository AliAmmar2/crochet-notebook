// The free-text pattern box. The text is stored as plain lines (p.body); this box shows it with
// a few rules:
// - Every line reads right to left, whatever the language.
// - Step numbers are Arabic digits ("١- ", "٢- ", ranges like "٥->٧"); every other number is
//   kept in English digits, even when typed on the Arabic keyboard.
// - Typing the first letter into an empty box adds "١- ". Enter starts the next step with the
//   next number. Enter on a line that has only a number removes the number.
// - "#Head#" is shown in bold without the # signs. A line that starts with #Title# is a title:
//   the steps after it are numbered from 1 again.
// - When lines are added or removed, the steps are renumbered: each run of steps (between
//   titles) keeps the number of its first step and counts on from there.
// The box is a contenteditable element with one <div> per line, so titles can be bold and the
// page doesn't jump while typing (a growing textarea made the page jump to the top).

const AR = '٠١٢٣٤٥٦٧٨٩';
const ZW = '\u200B'; // lets the caret sit after a bold title so typing there isn't bold
const toArabic = (s) => String(s).replace(/[0-9]/g, (d) => AR[d]);
const toLatin = (s) => s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x6F0));
const parseNum = (s) => Number(toLatin(s));
const D = '[0-9\\u0660-\\u0669\\u06F0-\\u06F9]+';

// Digits at the start of a line are the step number: "3", "3-", "3->5", "3 - > 5", "3-5".
const PREFIX = new RegExp(`^(\\s*)(${D})(?:(\\s*(?:-\\s*>|→|=\\s*>)\\s*|-)(${D}))?`);
// A numbered step: "٣- text", "٣-text", "٣ - text" (not a range).
const NUM = new RegExp(`^(\\s*)(${D})\\s*-(?!\\s*>)(?![0-9\\u0660-\\u0669\\u06F0-\\u06F9])[ \\t]*`);
// A step for several rows; its parts are lead, first, arrow, last.
const RANGE = new RegExp(`^(\\s*)(${D})(\\s*(?:-\\s*>|→|=\\s*>)\\s*|-)(${D})`);
export const TITLE = /^\s*#[^#\n]+#/;
export const BOLD = /#([^#\n]+)#/g;

export const stepLabel = (n) => `${toArabic(n)}- `;

/** Step digits in Arabic, every other digit in English, no direction marks. */
export function normalizeLine(line) {
  line = line.replace(/[\u200E\u200F\u200B]/g, '');
  const m = PREFIX.exec(line);
  if (!m) return toLatin(line);
  const head = m[0].replace(/[0-9\u06F0-\u06F9]/g, (d) => toArabic(toLatin(d)));
  return head + toLatin(line.slice(m[0].length));
}

/** Renumbers each run of steps: a run starts after a title (or at the top) and keeps the
 *  number of its first step; ranges keep their length. */
export function renumber(lines) {
  let next = null;
  return lines.map((l) => {
    if (TITLE.test(l)) { next = null; return l; }
    const r = RANGE.exec(l);
    if (r) {
      const first = parseNum(r[2]);
      const start = next ?? first;
      const end = start + Math.max(0, parseNum(r[4]) - first);
      next = end + 1;
      return r[1] + toArabic(start) + r[3] + toArabic(end) + l.slice(r[0].length);
    }
    const m = NUM.exec(l);
    if (!m) return l;
    const start = next ?? parseNum(m[2]);
    next = start + 1;
    return m[1] + toArabic(start) + l.slice(m[1].length + m[2].length);
  });
}

/** The number the step after line i would get (1 after a title or at the top). */
function nextNumber(lines, i) {
  for (let j = i; j >= 0; j--) {
    if (TITLE.test(lines[j])) return 1;
    const r = RANGE.exec(lines[j]);
    if (r) return Math.max(parseNum(r[2]), parseNum(r[4])) + 1;
    const m = NUM.exec(lines[j]);
    if (m) return parseNum(m[2]) + 1;
  }
  return 1;
}

// ---------- Drawing lines ----------

function renderLine(text) {
  const div = document.createElement('div');
  div.className = 'pt-line';
  if (TITLE.test(text)) div.classList.add('pt-title');
  if (!text) { div.append(document.createElement('br')); return div; }
  let pos = 0;
  for (const m of text.matchAll(BOLD)) {
    if (m.index > pos) div.append(document.createTextNode(text.slice(pos, m.index)));
    const b = document.createElement('strong');
    b.textContent = m[1];
    div.append(b);
    pos = m.index + m[0].length;
  }
  if (pos < text.length) div.append(document.createTextNode(text.slice(pos)));
  else if (div.lastChild?.nodeName === 'STRONG') div.append(document.createTextNode(ZW));
  return div;
}

/** Reads one line element back to text (# around bold parts) and where the caret is in it. */
function readLine(node, caretNode, caretOffset) {
  let text = '';
  let caret = null;
  const walk = (n) => {
    if (n === caretNode && n.nodeType === Node.TEXT_NODE) {
      caret = text.length + n.data.slice(0, caretOffset).replace(/[\u200B]/g, '').length;
    }
    if (n.nodeType === Node.TEXT_NODE) { text += n.data.replace(/[\u200B]/g, '').replace(/\n/g, ''); return; }
    if (n.nodeName === 'BR') return;
    const bold = n.nodeName === 'STRONG' || n.nodeName === 'B';
    if (bold) text += '#';
    n.childNodes.forEach((c, i) => {
      if (n === caretNode && i === caretOffset) caret = text.length;
      walk(c);
    });
    if (n === caretNode && caretOffset >= n.childNodes.length) caret = text.length;
    if (bold) text += '#';
  };
  walk(node);
  return { text, caret };
}

/** Where model offset `off` of a line is in the drawn line element. */
function domPoint(div, off) {
  let pos = 0;
  let last = null;
  for (const c of div.childNodes) {
    if (c.nodeType === Node.TEXT_NODE) {
      const len = c.data.replace(/\u200B/g, '').length;
      if (c.data === ZW) { if (off <= pos) return [c, 1]; last = [c, 1]; continue; }
      if (off <= pos + len) return [c, off - pos];
      pos += len;
      last = [c, c.data.length];
    } else if (c.nodeName === 'STRONG') {
      const t = c.firstChild;
      const len = t ? t.data.length : 0;
      if (off <= pos) return t ? [t, 0] : [c, 0];
      if (off <= pos + 1 + len) return t ? [t, Math.max(0, off - pos - 1)] : [c, 0];
      pos += len + 2;
      last = t ? [t, len] : [c, 0];
    }
  }
  return last || [div, 0];
}

// ---------- The box ----------

/**
 * Makes the pattern text box. onChange(text) is called after every change.
 * Returns the element; el.getCaret() / el.setCaret(caret) keep the place across redraws.
 * history: { undo, redo }, kept by the editor so Undo still works after it redraws the box.
 */
export function patternTextBox(initial, { placeholder = '', onChange, history = { undo: [], redo: [] } } = {}) {
  const el = document.createElement('div');
  el.className = 'pt-box';
  el.contentEditable = 'true';
  el.dir = 'rtl';
  el.spellcheck = false;
  el.setAttribute('role', 'textbox');
  el.setAttribute('aria-multiline', 'true');
  el.setAttribute('aria-label', 'Pattern');
  el.dataset.placeholder = placeholder;

  let lines = (initial || '').split('\n').map(normalizeLine);
  let composing = false;

  // ---- Undo. The browser's own undo doesn't know about redrawn lines, so the box keeps its own.
  let caretBefore = null; // where the caret was before the change being made
  let last = { kind: '', at: 0 }; // the latest change: letters typed in a row are undone together
  let joinNext = false; // the next change belongs to the one just recorded
  let kind = 'type'; // what the change being made is: 'type', 'delete' or 'step' (always on its own)
  const starting = (k) => { kind = k; caretBefore = caretNow(); };
  const historyChanged = () => el.dispatchEvent(new CustomEvent('pt-history'));

  function record(textBefore) {
    const now = Date.now();
    const joined = joinNext || (kind !== 'step' && kind === last.kind && now - last.at < 1000);
    if (!joined) history.undo.push({ text: textBefore, caret: caretBefore });
    if (history.undo.length > 200) history.undo.shift();
    history.redo.length = 0;
    joinNext = false;
    last = { kind, at: now };
    historyChanged();
  }

  function travel(from, to) {
    const h = from.pop();
    if (!h) return;
    to.push({ text: textOf(), caret: caretNow() });
    lines = h.text.split('\n');
    drawAll();
    placeCaret(h.caret);
    last = { kind: '', at: 0 };
    joinNext = false;
    onChange?.(textOf());
    historyChanged();
  }
  el.undo = () => travel(history.undo, history.redo);
  el.redo = () => travel(history.redo, history.undo);
  el.canUndo = () => history.undo.length > 0;
  el.canRedo = () => history.redo.length > 0;

  const textOf = () => lines.join('\n');
  const isEmpty = () => lines.length === 1 && !lines[0];
  const drawAll = () => {
    el.replaceChildren(...lines.map(renderLine));
    el.classList.toggle('empty', isEmpty());
  };

  function caretNow() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !el.contains(sel.anchorNode)) return null;
    let n = sel.anchorNode;
    if (n === el) return { line: Math.min(sel.anchorOffset, el.childNodes.length - 1), off: sel.anchorOffset >= el.childNodes.length ? Infinity : 0 };
    while (n.parentNode !== el) n = n.parentNode;
    const idx = [...el.childNodes].indexOf(n);
    const { caret } = readLine(n, sel.anchorNode, sel.anchorOffset);
    return { line: idx, off: caret ?? 0 };
  }

  function placeCaret(c) {
    if (!c) return;
    const i = Math.max(0, Math.min(c.line, el.childNodes.length - 1));
    const div = el.childNodes[i];
    const off = Math.min(c.off, lines[i].length);
    const [node, o] = domPoint(div, off);
    const sel = window.getSelection();
    const r = document.createRange();
    r.setStart(node, Math.min(o, node.nodeType === Node.TEXT_NODE ? node.data.length : node.childNodes.length));
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  /** Reads the box back into lines after the browser changed it. */
  function readAll() {
    const sel = window.getSelection();
    const cNode = sel && sel.rangeCount ? sel.anchorNode : null;
    const cOff = sel && sel.rangeCount ? sel.anchorOffset : 0;
    const out = [];
    let caret = null;
    let loose = null; // text the browser put straight in the box, outside a line
    const flushLoose = () => { if (loose) { out.push(loose.text); if (loose.caret != null) caret = { line: out.length - 1, off: loose.caret }; loose = null; } };
    el.childNodes.forEach((n, i) => {
      if (n.nodeName === 'DIV' || n.nodeName === 'P') {
        flushLoose();
        // A line the browser split itself (it shouldn't, but just in case).
        const inner = [...n.childNodes].filter((c) => c.nodeName === 'DIV' || c.nodeName === 'P');
        if (inner.length) {
          inner.forEach((c) => { const r = readLine(c, cNode, cOff); out.push(r.text); if (r.caret != null) caret = { line: out.length - 1, off: r.caret }; });
          return;
        }
        const r = readLine(n, cNode, cOff);
        out.push(r.text);
        if (r.caret != null) caret = { line: out.length - 1, off: r.caret };
        if (cNode === el && cOff === i) caret = { line: out.length - 1, off: 0 };
      } else {
        const r = readLine(n, cNode, cOff);
        if (!loose) loose = { text: '', caret: null };
        if (r.caret != null) loose.caret = loose.text.length + r.caret;
        loose.text += r.text;
      }
    });
    flushLoose();
    if (!out.length) out.push('');
    return { lines: out, caret: caret || { line: out.length - 1, off: out[out.length - 1].length } };
  }

  /** After any change: tidy the lines, renumber if lines were added or removed, redraw lines
   *  whose drawing is out of date, and put the caret back. */
  function settle(read, { force = false, structural = false } = {}) {
    let next = read.lines.map(normalizeLine);
    let caret = read.caret;
    // The first letter in an empty box gets a step number (not "#" or a digit: the user is
    // writing a title or their own number).
    if (isEmpty() && next.length === 1 && next[0] && !/^\s*[#0-9\u0660-\u0669]/.test(next[0])) {
      next[0] = stepLabel(1) + next[0];
      if (caret.line === 0) caret = { line: 0, off: caret.off + stepLabel(1).length };
    }
    if (structural || next.length !== lines.length) next = renumber(next);
    const changedText = next.join('\n') !== textOf();
    if (changedText) record(textOf());
    lines = next;
    let redrew = false;
    const kids = [...el.childNodes];
    const fine = kids.length === lines.length && kids.every((k) => k.nodeName === 'DIV');
    if (!fine || force) { drawAll(); redrew = true; } else {
      lines.forEach((l, i) => {
        const want = renderLine(l);
        if (kids[i].innerHTML !== want.innerHTML || kids[i].className !== want.className) {
          // A line the user just emptied may hold "" or <br>: both are fine to leave.
          if (!l && !kids[i].textContent) { kids[i].className = want.className; return; }
          kids[i].replaceWith(want);
          redrew = true;
        }
      });
    }
    el.classList.toggle('empty', isEmpty());
    if (redrew) placeCaret(caret);
    if (changedText || redrew) onChange?.(textOf());
  }

  el.addEventListener('compositionstart', () => { composing = true; });
  el.addEventListener('compositionend', () => { composing = false; settle(readAll()); });

  el.addEventListener('beforeinput', (e) => {
    starting(e.inputType.startsWith('delete') ? 'delete' : 'type');
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      e.preventDefault();
      enter();
    } else if (e.inputType === 'deleteContentBackward' && backspaceNumber()) {
      e.preventDefault();
    } else if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') { // shake to undo
      e.preventDefault();
      if (e.inputType === 'historyUndo') el.undo(); else el.redo();
    }
  });
  el.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[zy]$/i.test(e.key)) {
      e.preventDefault();
      if (e.key.toLowerCase() === 'y' || e.shiftKey) el.redo(); else el.undo();
    }
    // Older browsers without beforeinput for Enter.
    if (e.key === 'Enter' && !e.isComposing && !('onbeforeinput' in el)) { e.preventDefault(); enter(); }
  });

  el.addEventListener('input', () => {
    if (composing) return;
    settle(readAll());
  });

  el.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n');
    if (!text) return;
    starting('step');
    deleteSelection();
    const read = readAll();
    const { line, off } = read.caret;
    const cur = read.lines[line];
    const parts = text.split('\n');
    const merged = [...read.lines.slice(0, line)];
    if (parts.length === 1) merged.push(cur.slice(0, off) + parts[0] + cur.slice(off));
    else {
      merged.push(cur.slice(0, off) + parts[0], ...parts.slice(1, -1), parts[parts.length - 1] + cur.slice(off));
    }
    merged.push(...read.lines.slice(line + 1));
    const endLine = line + parts.length - 1;
    const endOff = parts.length === 1 ? off + parts[0].length : parts[parts.length - 1].length;
    settle({ lines: merged, caret: { line: endLine, off: endOff } }, { force: true, structural: true });
  });

  function deleteSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      sel.getRangeAt(0).deleteContents();
      settle(readAll());
      joinNext = true;
    }
  }

  /** Backspace right after a step number takes the whole number away at once. */
  function backspaceNumber() {
    const sel = window.getSelection();
    if (!sel || !sel.isCollapsed) return false;
    const read = readAll();
    const { line: i, off } = read.caret;
    const cur = normalizeLine(read.lines[i] ?? '');
    const num = NUM.exec(cur) || RANGE.exec(cur);
    if (!num || off !== num[0].length || off === 0) return false;
    starting('step');
    const ls = read.lines.map(normalizeLine);
    ls[i] = cur.slice(num[0].length);
    settle({ lines: ls, caret: { line: i, off: 0 } }, { force: true, structural: true });
    return true;
  }

  function enter() {
    starting('step');
    deleteSelection();
    const read = readAll();
    const ls = read.lines.map(normalizeLine);
    const { line: i, off } = read.caret;
    const cur = ls[i] ?? '';
    const num = NUM.exec(cur);
    // Only a number on this line (Enter pressed twice): take the number away.
    if (num && !cur.slice(num[0].length).trim()) {
      ls[i] = '';
      settle({ lines: ls, caret: { line: i, off: 0 } }, { force: true, structural: true });
      return;
    }
    if (!ls.join('').trim()) { // nothing written yet: a plain new line
      ls.splice(i + 1, 0, '');
      settle({ lines: ls, caret: { line: i + 1, off: 0 } }, { force: true });
      return;
    }
    const step = num || RANGE.exec(cur);
    if (step && off <= step[0].length) {
      // Enter in front of a step's text: an empty step goes above it.
      const n = parseNum(step[2]);
      ls.splice(i, 0, stepLabel(n));
      settle({ lines: ls, caret: { line: i, off: stepLabel(n).length } }, { force: true, structural: true });
      return;
    }
    const left = cur.slice(0, off);
    const right = cur.slice(off).replace(/^\s+/, '');
    ls[i] = left;
    const label = stepLabel(nextNumber(ls, i));
    ls.splice(i + 1, 0, label + right);
    settle({ lines: ls, caret: { line: i + 1, off: label.length } }, { force: true, structural: true });
    // Keep the new line in view without jumping the page.
    el.childNodes[i + 1]?.scrollIntoView?.({ block: 'nearest' });
  }

  el.getCaret = caretNow;
  el.setCaret = (c) => { el.focus({ preventScroll: true }); placeCaret(c); };

  // For the crochet keyboard (crochetKeys.js): type, delete and Enter like the real keys.
  // (The keyboard keeps the caret's line in view itself.)
  el.typeText = (text) => {
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    starting(text.length > 1 ? 'step' : 'type');
    document.execCommand('insertText', false, text); // fires input, which tidies the line
  };
  el.pressBackspace = () => {
    if (backspaceNumber()) return;
    starting('delete');
    document.execCommand('delete');
  };
  el.pressEnter = () => enter();
  /** Deletes the one character before the caret, as part of what is typed next. */
  el.deleteChar = () => { starting('step'); document.execCommand('delete'); joinNext = true; };
  /** The text of the caret's line before the caret. */
  el.lineBeforeCaret = () => {
    const c = caretNow();
    return c ? (lines[c.line] || '').slice(0, c.off) : '';
  };
  drawAll();
  return el;
}

/** Pattern text for showing (pattern page, work mode, sharing): one entry per line. */
export function displayLines(body) {
  return (body || '').trimEnd().split('\n').map((l) => l.replace(/[\u200E\u200F\u200B]/g, ''));
}
