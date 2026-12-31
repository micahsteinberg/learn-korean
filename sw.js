/* Service worker: precaches the app shell, data, and bundled scripts on first visit.
 * Bump CACHE_NAME whenever any precached file changes, so devices pick up the new version.
 */
var CACHE_NAME = 'korean-phase1-v6';

var PRECACHE_URLS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './practice.js',
  './manifest.json',
  './data/phase1.json',
  './vendor/ts-fsrs.umd.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

// Recordings live in their own cache, filled by app.js, so app updates don't download them again.
var AUDIO_CACHE = 'korean-audio-v1';

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      // 'reload' skips the HTTP cache, so an update never stores old files.
      return cache.addAll(PRECACHE_URLS.map(function (url) { return new Request(url, { cache: 'reload' }); }));
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k.indexOf('korean-phase1-') === 0 && k !== CACHE_NAME; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

// Cache-first for same-origin GET requests; anything missing is fetched and stored.
// Offline navigation to an unknown page falls back to the app shell.
self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      return fetch(request).then(function (response) {
        if (response && response.ok) {
          var copy = response.clone();
          caches.open(url.pathname.indexOf('/audio/') >= 0 ? AUDIO_CACHE : CACHE_NAME)
            .then(function (cache) { cache.put(request, copy); });
        }
        return response;
      }).catch(function () {
        if (request.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      });
    })
  );
});
