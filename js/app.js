import * as db from './db.js';
import * as sync from './sync.js';
import { closeMenus, snackbar } from './ui.js';
import { listScreen } from './screens/list.js';
import { detailScreen } from './screens/detail.js';
import { editorScreen } from './screens/editor.js';
import { workScreen } from './screens/work.js';
import { trashScreen, settingsScreen, helpScreen, purgeTrash } from './screens/other.js';

const root = document.getElementById('app');
let leaveGuard = null;
let flushHook = null;
let depth = 0; // how many screens deep we are, so Back never leaves the app

/** Runs onLeave when the current screen is left; flush when the app goes to the background. */
export function setLeaveGuard(onLeave, flush = onLeave) { leaveGuard = onLeave; flushHook = flush; }

export function go(hash, replace = false) {
  if (replace) {
    history.replaceState({ depth }, '', hash);
    route();
  } else {
    depth++;
    history.pushState({ depth }, '', hash);
    route();
  }
}

export function back() {
  if (depth > 0) history.back();
  else go('#/', true);
}

async function route() {
  closeMenus();
  // The crochet keyboard belongs to the editor only.
  document.querySelectorAll('.ck-panel, .ck-bar').forEach((el) => el.remove());
  document.body.style.paddingBottom = '';
  document.querySelectorAll('dialog.dialog').forEach((d) => { d.close(); d.remove(); });
  flushHook = null;
  if (leaveGuard) { const g = leaveGuard; leaveGuard = null; try { await g(); } catch (e) { console.error(e); } }
  const parts = (location.hash.replace(/^#\/?/, '') || '').split('/');
  const [screen, arg] = parts;
  window.scrollTo(0, 0);
  root.className = '';
  try {
    switch (screen) {
      case '': await listScreen(root); break;
      case 'p': await detailScreen(root, arg); break;
      case 'edit': await editorScreen(root, arg); break;
      case 'new': await editorScreen(root, null); break;
      case 'work': await workScreen(root, arg); break;
      case 'trash': await trashScreen(root); break;
      case 'settings': await settingsScreen(root); break;
      case 'help': helpScreen(root); break;
      default: go('#/', true);
    }
  } catch (e) {
    console.error(e);
    root.textContent = `Something went wrong: ${e.message}`;
  }
}

window.addEventListener('popstate', (e) => {
  depth = e.state?.depth ?? 0;
  route();
});

// Save edits when the app is sent to the background (iOS may close it without warning).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushHook?.();
});

async function start() {
  await db.init();
  purgeTrash().catch(() => {});
  history.replaceState({ depth: 0 }, '', location.hash || '#/');
  await route();
  sync.start();
  // Patterns changed by another device: show them, unless the user is editing or working.
  window.addEventListener('crochet-synced', ({ detail: { copies } }) => {
    if (copies.length) snackbar(`“${copies[0]}” was changed on two devices, so both versions were kept.`, { label: 'OK', onclick: () => {} });
    if (/^#\/(?:p\/|trash)?$|^#\/p\/|^$/.test(location.hash) && !document.querySelector('dialog.dialog[open], .menu')) {
      const y = window.scrollY;
      route().then(() => window.scrollTo(0, y));
    }
  });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const hadVersion = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
      // A home-screen app on iPhone is often resumed rather than restarted, so look for a new
      // version whenever the app comes back to the front, not only when it starts.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
    }).catch(() => {});
    // A new version has taken over: switch to it now instead of on the next start.
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadVersion || reloading) return; // the very first install needs no reload
      reloading = true;
      if (/^#\/(?:edit|new)\//.test(location.hash)) {
        // Don't reload in the middle of editing; offer it instead.
        snackbar('A new version of the app is ready.', { label: 'Reload', onclick: () => location.reload() });
      } else {
        location.reload();
      }
    });
  }
}

start().catch((e) => {
  root.textContent = `Couldn't open the notebook: ${e.message}`;
});
