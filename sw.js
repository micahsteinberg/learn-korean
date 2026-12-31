/* Service worker: precaches the app shell, data, and bundled scripts on first visit.
 * Whenever any precached file changes, bump the number in CACHE_NAME here and VERSION in update.js,
 * so devices pick up the new version. `npm test` checks that they match.
 */
var CACHE_NAME = 'korean-phase1-v15';

var PRECACHE_URLS = [
  './',
  './index.html',
  './styles.css',
  './update.js',
  './app.js',
  './practice.js',
  './manifest.json',
  './data/phase1.json',
  './data/breakdowns.json',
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
      // 'reload' skips the phone's HTTP cache and ?v= skips the web host's, so an update never stores old files.
      return Promise.all(PRECACHE_URLS.map(function (url) {
        return fetch(url + '?v=' + CACHE_NAME, { cache: 'reload' }).then(function (r) {
          if (!r.ok) throw new Error(url + ': HTTP ' + r.status);
          return r;
        });
      })).then(function (responses) {
        return Promise.all(PRECACHE_URLS.map(function (url, i) { return cache.put(url, responses[i]); }));
      });
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  var refreshOldPages = false;
  event.waitUntil(
    caches.keys().then(function (keys) {
      // Versions 2 to 6 never refresh an open page themselves, so do it for them, once.
      refreshOldPages = keys.some(function (k) { return /^korean-phase1-v[2-6]$/.test(k); });
      return Promise.all(keys.filter(function (k) { return k.indexOf('korean-phase1-') === 0 && k !== CACHE_NAME; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () {
      return self.clients.claim();
    }).then(function () {
      if (!refreshOldPages) return undefined;
      return self.clients.matchAll({ type: 'window' }).then(function (list) {
        // Not returned: the reload waits for activation, so activation must not wait for it.
        list.forEach(function (c) { c.navigate(c.url).catch(function () { /* updates on the next open */ }); });
      });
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
  if (request.cache === 'no-store') return; // update.js asking for what is really on the web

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
