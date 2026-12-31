/* Keeps installed copies current. Loaded before app.js, so an update can still arrive if app.js breaks.
 *
 * An app on an iPhone home screen is usually resumed, not reloaded, so the browser's own update check
 * may not run for days. This checks on every launch and every return to the app.
 *
 * It never touches localStorage, where study progress lives, or the audio cache.
 */
(function () {
  'use strict';

  // Must match the number in CACHE_NAME in sw.js. `npm test` checks this.
  var VERSION = 'v10';
  var SHELL = 'korean-phase1-';
  var RECHECK_MS = 60 * 1000;  // at most one check a minute
  var WORKER_WAIT_MS = 20 * 1000; // then stop waiting for the service worker and refresh the files directly
  var TRIED_KEY = 'korean-update-tried';

  var hasSW = 'serviceWorker' in navigator && 'caches' in window;
  var ready = null;     // version downloaded and waiting for a reload
  var running = null;   // the check in progress
  var lastCheck = 0;
  var touched = false;  // used since it was opened or brought back

  var api = window.AppUpdate = {
    version: VERSION,
    busy: function () { return false; }, // app.js replaces this: true during a review or practice
    check: check
  };

  function fresh(url, version) {
    return fetch(url + (url.indexOf('?') < 0 ? '?' : '&') + 'v=' + version, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r;
    });
  }

  function latestVersion() {
    return fresh('sw.js', Date.now()).then(function (r) { return r.text(); }).then(function (text) {
      var m = /CACHE_NAME = 'korean-phase1-(v\d+)'/.exec(text);
      if (!m) throw new Error('no version found');
      return m[1];
    });
  }

  function wait(ms) { return new Promise(function (done) { setTimeout(done, ms); }); }

  // True once a worker holding the new files has taken over.
  function workerTookOver(reg, version) {
    var end = Date.now() + WORKER_WAIT_MS;
    function look() {
      return caches.keys().then(function (keys) {
        var shells = keys.filter(function (k) { return k.indexOf(SHELL) === 0; });
        // Activation deletes older shell caches, so only the new one is left when it is done.
        if (shells.length === 1 && shells[0] === SHELL + version && reg.active && reg.active.state === 'activated') {
          // It can still have been given old files, so look at what it saved.
          return caches.match('update.js').then(function (r) { return r ? r.text() : ''; })
            .then(function (text) { return text.indexOf("VERSION = '" + version + "'") >= 0; });
        }
        if (Date.now() > end) return false;
        return wait(500).then(look);
      });
    }
    return look();
  }

  // For a stuck worker: put the new files where the old worker reads them. All files or none.
  function refreshFiles(version) {
    return caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k.indexOf(SHELL) === 0; }).map(function (k) {
        return caches.open(k).then(function (cache) {
          return cache.keys().then(function (requests) {
            var urls = requests.map(function (r) { return r.url; }).filter(function (u) { return u.indexOf('/audio/') < 0; });
            return Promise.all(urls.map(function (u) { return fresh(u, version); })).then(function (responses) {
              // The web host may still be handing out the old files. If so, leave everything alone and retry later.
              var i = urls.findIndex(function (u) { return /\/update\.js$/.test(u); });
              return responses[i].clone().text().then(function (text) {
                if (text.indexOf("VERSION = '" + version + "'") < 0) throw new Error('new files not published yet');
              }).then(function () { return responses; });
            }).then(function (responses) {
              return Promise.all(urls.map(function (u, i) { return cache.put(u, responses[i]); }));
            });
          });
        });
      }));
    });
  }

  function download(version) {
    return navigator.serviceWorker.getRegistration().then(function (reg) {
      if (!reg) return refreshFiles(version);
      return reg.update().catch(function () { /* refreshFiles covers it */ })
        .then(function () { return workerTookOver(reg, version); })
        .then(function (ok) { return ok ? undefined : refreshFiles(version); });
    });
  }

  // Resolves to 'current', 'ready', 'offline' or 'failed'.
  function check(force) {
    if (!hasSW) return Promise.resolve('failed');
    // A check frozen when the phone suspended the app must not block later ones.
    if (running && Date.now() - lastCheck < 2 * RECHECK_MS) return running;
    if (ready) { offer(); return Promise.resolve('ready'); }
    if (!force && Date.now() - lastCheck < RECHECK_MS) return Promise.resolve('current');
    lastCheck = Date.now();
    running = latestVersion().then(function (version) {
      if (version === VERSION) return 'current';
      return download(version).then(function () {
        ready = version;
        offer();
        return 'ready';
      });
    }).catch(function () {
      return navigator.onLine ? 'failed' : 'offline';
    }).then(function (result) { running = null; return result; });
    return running;
  }

  function reload() {
    location.reload();
  }

  // Reload by itself only when nothing would be interrupted, and once per version, so it can never loop.
  function offer() {
    var tried = null;
    try { tried = sessionStorage.getItem(TRIED_KEY); } catch (e) { tried = ready; }
    if (!touched && !api.busy() && tried !== ready) {
      try { sessionStorage.setItem(TRIED_KEY, ready); } catch (e) { /* tried is already set */ }
      reload();
      return;
    }
    document.getElementById('update-bar').hidden = false;
  }

  function start() {
    document.getElementById('update-btn').addEventListener('click', reload);
    ['pointerdown', 'keydown'].forEach(function (type) {
      document.addEventListener(type, function () { touched = true; }, true);
    });
    function opened() {
      if (document.visibilityState !== 'visible') return;
      touched = false;
      check();
    }
    document.addEventListener('visibilitychange', opened);
    window.addEventListener('pageshow', function (e) { if (e.persisted) opened(); });
    window.addEventListener('online', function () { check(); });
    if (!hasSW) return;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function () { check(); }, function () { /* app.js reports it */ });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
