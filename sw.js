// Keeps the app's own files on the device so it opens without internet.
// Change VERSION whenever any file changes, so phones pick up the new version.
const VERSION = 'v7';
const CACHE = `crochet-${VERSION}`;
// The screenshot reader is big and rarely changes, so it lives in its own cache that survives
// app updates; it is only filled the first time someone imports screenshots.
const READER_CACHE = 'reader-tesseract-7';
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
  './js/db.js',
  './js/glossary.js',
  './js/model.js',
  './js/ocr.js',
  './js/parser.js',
  './js/search.js',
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
      .then((keys) => Promise.all(keys.filter((k) => (k.startsWith('crochet-') && k !== CACHE) || (k.startsWith('reader-') && k !== READER_CACHE)).map((k) => caches.delete(k))))
      // Arabic reading was removed; drop its language file if an older version saved it.
      .then(() => caches.open(READER_CACHE).then((c) => c.delete('./vendor/tesseract/lang/ara.traineddata.gz')))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  if (new URL(req.url).pathname.includes('/vendor/')) {
    event.respondWith(caches.open(READER_CACHE).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    }));
    return;
  }
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req)),
  );
});
