// The crochet keyboard: shown at the bottom of the screen while writing in the pattern box,
// in place of the iPhone keyboard. It has the user's crochet words, numbers, a few symbols,
// space, delete and Enter. "ABC" switches to the normal keyboard; the "Crochet keys" button
// that then sits above the normal keyboard switches back. The choice is remembered.
import { h, icon } from './ui.js';

// The user's words, in their order. If the list grows, the keyboard shows the first
// MAX_WORDS of them.
const WORDS = ['تزايد', 'تناقص', 'حشو', 'دائرة', 'Bloop', 'سلسلة', 'غرزة', 'منزلقة', 'عامود'];
const MAX_WORDS = 15;
const NUMBERS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
const SYMBOLS = ['(', ')', 'x', ',', '-', '+', '>', '#'];

/** Adds the crochet keyboard to a pattern box made by patternTextBox(). */
export function attachCrochetKeys(box) {
  let mode = localStorage.getItem('keyboard') === 'normal' ? 'normal' : 'crochet';
  let repeatTimer = null;

  const stopRepeat = () => { clearTimeout(repeatTimer); clearInterval(repeatTimer); repeatTimer = null; };
  // A key acts as soon as it is touched and never takes the focus away from the box, so the
  // caret stays where it is. Delete repeats while held.
  const key = (label, cls, act, { repeat = false, aria } = {}) => {
    const b = h(`button.ck-key${cls}`, { type: 'button', tabindex: -1, 'aria-label': aria || null }, label);
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      act();
      if (repeat) {
        stopRepeat();
        repeatTimer = setTimeout(() => { repeatTimer = setInterval(act, 80); }, 450);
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

  const panel = h('div.ck-panel', { hidden: true, role: 'group', 'aria-label': 'Crochet keyboard' },
    h('div.ck-words', { dir: 'rtl' }, WORDS.slice(0, MAX_WORDS).map((w) => key(w, '.ck-word', () => typeWord(w)))),
    h('div.ck-row.ck-numbers', NUMBERS.map((n) => key(n, '', () => box.typeText(n)))),
    h('div.ck-row.ck-symbols', SYMBOLS.map((s) => key(s, '', () => typeSymbol(s)))),
    h('div.ck-row.ck-bottom',
      key('ABC', '.ck-switch', () => switchTo('normal'), { aria: 'Normal keyboard' }),
      key('space', '.ck-space', () => box.typeText(' '), { aria: 'Space' }),
      key('⌫', '.ck-fn', () => box.pressBackspace(), { repeat: true, aria: 'Delete' }),
      key('↵', '.ck-fn.ck-enter', () => box.pressEnter(), { aria: 'New line' })));

  const bar = h('div.ck-bar', { hidden: true },
    key([icon('edit', 'small'), ' Crochet keys'], '.ck-back', () => switchTo('crochet'), { aria: 'Crochet keyboard' }));

  document.body.append(panel, bar);

  const vv = window.visualViewport;
  // The "Crochet keys" button rides just above the iPhone keyboard.
  const placeBar = () => {
    if (bar.hidden) return;
    const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    bar.style.top = `${Math.max(0, bottom - bar.offsetHeight)}px`;
  };
  vv?.addEventListener('resize', placeBar);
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
    placeBar();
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
    vv?.removeEventListener('resize', placeBar);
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
  box.crochetKeys = { remove };
}
