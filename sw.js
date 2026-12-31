/* Service worker: precaches the app shell, data, and bundled scripts on first visit.
 * Bump CACHE_NAME whenever any precached file changes, so devices pick up the new version.
 */
var CACHE_NAME = 'korean-phase1-v5';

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

// Two recordings per card: audio/<card id>.mp3 and audio/<card id>-slow.mp3
function audioUrls() {
  return fetch('./data/phase1.json', { cache: 'reload' }).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }).then(function (course) {
    var urls = [];
    course.units.forEach(function (unit) {
      unit.cards.forEach(function (card) {
        urls.push('./audio/' + card.id + '.mp3', './audio/' + card.id + '-slow.mp3');
      });
    });
    return urls;
  });
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    Promise.all([caches.open(CACHE_NAME), audioUrls()]).then(function (r) {
      // 'reload' skips the HTTP cache, so an update never stores old files.
      return r[0].addAll(PRECACHE_URLS.concat(r[1]).map(function (url) {
        return new Request(url, { cache: 'reload' });
      }));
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
          caches.open(CACHE_NAME).then(function (cache) { cache.put(request, copy); });
        }
        return response;
      }).catch(function () {
        if (request.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      });
    })
  );
});
