// Step numbers for the free-text pattern box: "1- ", "2- ", … at the start of each line,
// in Arabic digits (١- ٢- ٣-) when the line is written in Arabic.
// - Typing the first letter into an empty box puts "1- " (or "١- ") before it.
// - Enter starts the next line with the next number; following numbers move up by one.
// - Enter on a line that has only a number removes it, for a line without a number.
// - The digits follow the keyboard in use when numbering starts (the first letter typed after
//   the first number decides). After that every number keeps those digits, even when the
//   writing switches language.

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LATIN = /[A-Za-z\u00C0-\u024F]/;
const NUM = /^([0-9]+|[\u0660-\u0669]+)- /;
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

const toArabic = (n) => String(n).replace(/\d/g, (d) => AR_DIGITS[d]);
const parseNum = (s) => Number(s.replace(/[\u0660-\u0669]/g, (d) => d.charCodeAt(0) - 0x660));
const isArabicNum = (s) => /[\u0660-\u0669]/.test(s);
export const stepLabel = (n, arabic) => `${arabic ? toArabic(n) : n}- `;

/** 'ar', 'en' or null: the script of the last letter in text. */
function lastScript(text) {
  for (let i = text.length - 1; i >= 0; i--) {
    if (ARABIC.test(text[i])) return 'ar';
    if (LATIN.test(text[i])) return 'en';
  }
  return null;
}

/** 'ar' or 'en' from the digits of the first numbered line, other than the one at skipStart. */
function numberingScript(v, skipStart = -1) {
  let at = 0;
  for (const l of v.split('\n')) {
    const m = at !== skipStart && NUM.exec(l);
    if (m) return isArabicNum(m[1]) ? 'ar' : 'en';
    at += l.length + 1;
  }
  return null;
}

function lineAt(v, pos) {
  const start = v.lastIndexOf('\n', pos - 1) + 1;
  const nl = v.indexOf('\n', pos);
  const end = nl < 0 ? v.length : nl;
  return { start, end, text: v.slice(start, end) };
}

/** Adds automatic step numbers to a textarea. */
export function stepNumbers(ta) {
  let busy = false;
  let prev = ta.value;

  // Inserts text in place of start..end the way typing does, so Undo still works.
  function put(text, start, end, caret) {
    busy = true;
    ta.focus();
    ta.setSelectionRange(start, end);
    let ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch { ok = false; }
    if (!ok || ta.value.slice(start, start + text.length) !== text) {
      ta.setRangeText(text, start, end, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
    busy = false;
    if (caret != null) ta.setSelectionRange(caret, caret);
    prev = ta.value;
  }

  /** Renumbers the numbered lines right after position `from`, starting at n. */
  function renumberAfter(from, n) {
    const v = ta.value;
    if (from >= v.length || v[from] !== '\n') return;
    const lines = v.slice(from + 1).split('\n');
    const out = [];
    let i = 0;
    for (; i < lines.length; i++) {
      const m = NUM.exec(lines[i]);
      if (!m) break;
      out.push(stepLabel(n + i, isArabicNum(m[1])) + lines[i].slice(m[0].length));
    }
    if (!i) return;
    const oldLen = lines.slice(0, i).join('\n').length;
    const text = out.join('\n');
    if (text === lines.slice(0, i).join('\n')) return;
    const caret = ta.selectionStart;
    put(text, from + 1, from + 1 + oldLen, caret);
  }

  ta.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
    const v = ta.value;
    const pos = ta.selectionStart;
    const posEnd = ta.selectionEnd;
    if (!v.trim()) return; // nothing written yet: a plain new line
    const line = lineAt(v, pos);
    const m = NUM.exec(line.text);

    // Only a number on this line: take it away (a line without a number).
    if (m && !line.text.slice(m[0].length).trim() && pos === posEnd) {
      e.preventDefault();
      put('', line.start, line.end, line.start);
      return;
    }

    let n = 1;
    if (m) n = parseNum(m[1]) + 1;
    else {
      const above = v.slice(0, line.start).split('\n').reverse();
      for (const l of above) { const mm = NUM.exec(l); if (mm) { n = parseNum(mm[1]) + 1; break; } }
    }
    const textOfLine = m ? line.text.slice(m[0].length) : line.text;
    const script = numberingScript(v) || lastScript(textOfLine) || lastScript(v.slice(0, pos));
    e.preventDefault();
    const label = stepLabel(n, script === 'ar');
    put(`\n${label}`, pos, posEnd, pos + 1 + label.length);
    const after = lineAt(ta.value, ta.selectionStart).end;
    renumberAfter(after, n + 1);
  });

  ta.addEventListener('input', (e) => {
    if (busy) return;
    const v = ta.value;
    const type = e.inputType || '';
    const typed = type.startsWith('insert') && type !== 'insertFromPaste' && type !== 'insertFromDrop';
    // The first letter in an empty box: number the first line.
    if (typed && !prev.trim() && v.trim() && !NUM.test(v) && !v.startsWith('\n')) {
      const label = stepLabel(1, lastScript(v) === 'ar');
      const caret = ta.selectionStart + label.length;
      put(label, 0, 0, caret);
      return;
    }
    // The first letter after a number: match the number's digits to the keyboard in use.
    if (typed && ta.selectionStart === ta.selectionEnd) {
      const line = lineAt(v, ta.selectionStart);
      const m = NUM.exec(line.text);
      const rest = m ? line.text.slice(m[0].length) : '';
      // Only while this is the first number; after that numbering keeps its digits.
      if (m && rest.length === 1 && ta.selectionStart === line.end && !numberingScript(v, line.start)) {
        const script = lastScript(rest);
        if (script && (script === 'ar') !== isArabicNum(m[1])) {
          const label = stepLabel(parseNum(m[1]), script === 'ar');
          const caret = line.start + label.length + rest.length;
          put(label, line.start, line.start + m[0].length, caret);
          return;
        }
      }
    }
    prev = v;
  });
}
