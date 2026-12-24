// Keeps the app's own files on the device so it opens without internet.
// Change VERSION whenever any file changes, so phones pick up the new version.
const VERSION = 'v27';
const CACHE = `crochet-${VERSION}`;
const FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './icons/favicon.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './js/app.js',
  './js/config.js',
  './js/crochetKeys.js',
  './js/db.js',
  './js/glossary.js',
  './js/merge.js',
  './js/model.js',
  './js/parser.js',
  './js/patternText.js',
  './js/scan.js',
  './js/search.js',
  './js/share.js',
  './js/sync.js',
  './js/ui.js',
  './js/zip.js',
  './js/screens/detail.js',
  './js/screens/editor.js',
  './js/screens/list.js',
  './js/screens/other.js',
  './js/screens/work.js',
];

self.addEventListener('install', (event) => {
  // cache: 'reload' skips the browser's own short-term cache, so an update never mixes in old files.
  event.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => (k.startsWith('crochet-') && k !== CACHE) || k.startsWith('reader-')).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)),
  );
});
