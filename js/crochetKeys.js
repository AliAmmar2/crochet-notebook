// The crochet keyboard: shown at the bottom of the screen while writing in the pattern box,
// in place of the iPhone keyboard. It has the user's crochet words, numbers, a few symbols,
// space, delete and Enter. "ABC" switches to the normal keyboard; the "Crochet keys" button
// that then sits above the normal keyboard switches back. The choice is remembered.
import { h, icon } from './ui.js';

// The words it starts with; the user can change them in Settings. The keyboard shows the first
// MAX_WORDS of the list.
export const STANDARD_WORDS = ['تزايد', 'تناقص', 'حشو', 'دائرة', 'Bloop', 'سلسلة', 'غرزة', 'منزلقة', 'عامود'];
export const MAX_WORDS = 15;
// The other keys sit where the iPhone's own 123 keyboard has them: numbers on top, "-" first
// and the brackets in the second row, "#" where its #+= key is, then the comma, undo and
// redo, and delete at the right of that row, then ABC, space and return along the bottom.
const NUMBERS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
const ROW2 = ['-', '+', 'x', '>', '(', ')'];

/** Adds the crochet keyboard to a pattern box made by patternTextBox(). */
export function attachCrochetKeys(box, words) {
  let mode = localStorage.getItem('keyboard') === 'normal' ? 'normal' : 'crochet';
  let repeatTimer = null;

  const stopRepeat = () => { clearTimeout(repeatTimer); clearInterval(repeatTimer); repeatTimer = null; };
  // A key acts as soon as it is touched and never takes the focus away from the box, so the
  // caret stays where it is. Delete repeats while held.
  const key = (label, cls, act, { repeat = false, aria } = {}) => {
    const b = h(`button.ck-key${cls}`, { type: 'button', tabindex: -1, 'aria-label': aria || null }, label);
    const run = () => { act(); keepCaretVisible(); };
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      run();
      if (repeat) {
        stopRepeat();
        repeatTimer = setTimeout(() => { repeatTimer = setInterval(run, 80); }, 450);
      }
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((t) => b.addEventListener(t, stopRepeat));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    return b;
  };

  // A space before a word, unless it follows a space, "(" or an opening "#".
  const opensTitle = (before) => before.endsWith('#') && (before.match(/#/g) || []).length % 2 === 1;
  const typeWord = (w) => {
    const before = box.lineBeforeCaret();
    const last = before.slice(-1);
    box.typeText(`${last && !/[\s(]/.test(last) && !opensTitle(before) ? ' ' : ''}${w} `);
  };
  // "," ")" and a closing "#" go right after the word: the space a word left is taken back.
  const typeSymbol = (sym) => {
    const before = box.lineBeforeCaret();
    const closing = sym === ',' || sym === ')' || (sym === '#' && (before.match(/#/g) || []).length % 2 === 1);
    if (closing && before.endsWith(' ') && before.trim()) box.deleteChar();
    box.typeText(sym);
  };

  const undoKey = (cls) => key(icon('undo'), `${cls}.ck-undo`, () => box.undo(), { repeat: true, aria: 'Undo' });

  const panel = h('div.ck-panel', { hidden: true, role: 'group', 'aria-label': 'Crochet keyboard' },
    h('div.ck-words', { dir: 'rtl' }, words.slice(0, MAX_WORDS).map((w) => key(w, '.ck-word', () => typeWord(w)))),
    h('div.ck-row.ck-numbers', NUMBERS.map((n) => key(n, '', () => box.typeText(n)))),
    h('div.ck-row.ck-row2', ROW2.map((s) => key(s, '', () => typeSymbol(s)))),
    h('div.ck-row.ck-row3',
      key('#', '.ck-fn', () => typeSymbol('#'), { aria: 'Title mark #' }),
      key(',', '', () => typeSymbol(','), { aria: 'Comma' }),
      undoKey('.ck-fn'),
      key(icon('undo', 'redo'), '.ck-fn.ck-redo', () => box.redo(), { repeat: true, aria: 'Redo' }),
      key('⌫', '.ck-fn', () => box.pressBackspace(), { repeat: true, aria: 'Delete' })),
    h('div.ck-row.ck-bottom',
      key('ABC', '.ck-fn', () => switchTo('normal'), { aria: 'Normal keyboard' }),
      key('space', '.ck-space', () => box.typeText(' '), { aria: 'Space' }),
      key('return', '.ck-enter', () => box.pressEnter(), { aria: 'New line' })));

  const bar = h('div.ck-bar', { hidden: true },
    undoKey('.ck-back'),
    key([icon('edit', 'small'), ' Crochet keys'], '.ck-back', () => switchTo('crochet'), { aria: 'Crochet keyboard' }));

  document.body.append(panel, bar);

  // Undo and Redo look faded when there is nothing to undo or redo.
  const showHistory = () => [panel, bar].forEach((el) => {
    el.querySelectorAll('.ck-undo').forEach((b) => b.classList.toggle('off', !box.canUndo()));
    el.querySelectorAll('.ck-redo').forEach((b) => b.classList.toggle('off', !box.canRedo()));
  });
  box.addEventListener('pt-history', showHistory);
  showHistory();

  const vv = window.visualViewport;
  // The "Crochet keys" button rides just above the iPhone keyboard.
  const placeBar = () => {
    if (bar.hidden) return;
    const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    bar.style.top = `${Math.max(0, bottom - bar.offsetHeight)}px`;
  };

  /** Scrolls the page so the line being written is above whichever keyboard is showing
   *  (and below the top bar). */
  function keepCaretVisible() {
    if (document.activeElement !== box) return;
    const sel = window.getSelection();
    if (!sel?.rangeCount) return;
    let rect = sel.getRangeAt(0).getClientRects()[0];
    if (!rect || (!rect.height && !rect.top)) {
      const n = sel.anchorNode;
      const line = (n?.nodeType === Node.ELEMENT_NODE ? n : n?.parentElement)?.closest('.pt-line, .pt-box');
      rect = line?.getBoundingClientRect();
    }
    if (!rect) return;
    const viewTop = vv ? vv.offsetTop : 0;
    const viewBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    const covered = mode === 'crochet' && !panel.hidden ? panel.offsetHeight : (!bar.hidden ? bar.offsetHeight : 0);
    const bottomLimit = viewBottom - covered - 12;
    const topLimit = viewTop + (document.querySelector('.topbar')?.offsetHeight || 0) + 8;
    if (rect.bottom > bottomLimit) window.scrollBy(0, rect.bottom - bottomLimit);
    else if (rect.top < topLimit) window.scrollBy(0, rect.top - topLimit);
  }
  // Keyboards slide in: check again as they settle.
  const settleView = () => { [0, 120, 350, 700].forEach((ms) => setTimeout(() => { placeBar(); keepCaretVisible(); }, ms)); };
  const onViewport = () => { placeBar(); keepCaretVisible(); };
  vv?.addEventListener('resize', onViewport);
  vv?.addEventListener('scroll', placeBar);

  function apply() {
    // inputmode "none" keeps the caret but doesn't open the iPhone keyboard.
    box.inputMode = mode === 'crochet' ? 'none' : 'text';
  }

  function show() {
    if (!box.isConnected) { remove(); return; }
    panel.hidden = mode !== 'crochet';
    bar.hidden = mode !== 'normal';
    document.body.style.paddingBottom = mode === 'crochet' ? `${panel.offsetHeight + 8}px` : '';
    settleView();
  }

  function hide() {
    panel.hidden = true;
    bar.hidden = true;
    document.body.style.paddingBottom = '';
    stopRepeat();
  }

  function remove() {
    hide();
    panel.remove();
    bar.remove();
    vv?.removeEventListener('resize', onViewport);
    vv?.removeEventListener('scroll', placeBar);
  }

  function switchTo(m) {
    const caret = box.getCaret();
    mode = m;
    localStorage.setItem('keyboard', m);
    apply();
    // The iPhone opens or closes its keyboard only when the box is focused again.
    box.blur();
    box.setCaret(caret);
    show();
  }

  apply();
  box.addEventListener('focus', show);
  box.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== box) hide(); }, 150));
}
