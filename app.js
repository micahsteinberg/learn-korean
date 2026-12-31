/* Korean Phase 1 — lessons + FSRS flashcards. Plain browser JavaScript, no build step.
 * Scheduling: ts-fsrs (MIT), bundled locally as vendor/ts-fsrs.umd.js, global window.FSRS.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'korean-phase1-progress-v1';
  var NEW_PER_DAY = 10;
  var RATING_NAMES = { 1: 'Again', 2: 'Hard', 3: 'Good', 4: 'Easy' };
  var NO_VOICE_TEXT =
    'No Korean (ko-KR) voice is installed on this device, so audio is off. ' +
    'Add a Korean voice in your phone or computer text-to-speech / spoken-content settings, then reload.';

  var $ = function (sel) { return document.querySelector(sel); };
  var $$ = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

  var FSRS = window.FSRS;
  var scheduler = null;

  var app = {
    cards: [],        // flattened course cards, in lesson order
    byId: {},         // id -> card
    progress: null,   // { version, cards: { id: { card, reviews, lastRating, lastReview } }, daily: { date, newCount } }
    session: null,    // { queue: [ids], revealed: bool }
    openCardId: null  // lesson detail currently open
  };

  /* ---------- helpers ---------- */

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function todayKey(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function endOfToday(now) {
    var d = new Date(now);
    d.setHours(23, 59, 59, 999);
    return d;
  }

  function formatWait(ms) {
    var mins = Math.round(ms / 60000);
    if (mins < 1) return '<1m';
    if (mins < 60) return mins + 'm';
    var hours = Math.round(mins / 60);
    if (hours < 24) return hours + 'h';
    var days = Math.round(hours / 24);
    if (days < 30) return days + 'd';
    return Math.round(days / 30) + 'mo';
  }

  function formatDateTime(d) {
    return d.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit', month: 'short', day: 'numeric' });
  }

  function setText(sel, text) { $(sel).textContent = text; }

  function showError(msg) {
    var box = $('#app-error');
    box.textContent = msg;
    box.hidden = false;
  }

  /* ---------- storage ---------- */

  function emptyProgress() {
    return { version: 1, cards: {}, daily: { date: '', newCount: 0 } };
  }

  // Turn stored JSON back into a usable progress object. Returns null if the shape is wrong.
  function normalizeProgress(raw) {
    if (!raw || typeof raw !== 'object' || !raw.cards || typeof raw.cards !== 'object') return null;
    var out = emptyProgress();
    Object.keys(raw.cards).forEach(function (id) {
      if (!app.byId[id]) return; // ignore cards that are not in this course
      var entry = raw.cards[id];
      if (!entry || !entry.card) return;
      var c = entry.card;
      var due = new Date(c.due);
      if (isNaN(due.getTime()) || typeof c.state !== 'number') return;
      c.due = due;
      if (c.last_review) c.last_review = new Date(c.last_review);
      out.cards[id] = {
        card: c,
        reviews: Number(entry.reviews) || 0,
        lastRating: entry.lastRating || '',
        lastReview: entry.lastReview || ''
      };
    });
    if (raw.daily && typeof raw.daily === 'object') {
      out.daily = { date: String(raw.daily.date || ''), newCount: Number(raw.daily.newCount) || 0 };
    }
    return out;
  }

  function loadProgress() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return emptyProgress();
      return normalizeProgress(JSON.parse(raw)) || emptyProgress();
    } catch (e) {
      return emptyProgress();
    }
  }

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(app.progress));
      return true;
    } catch (e) {
      setText('#progress-msg', 'Could not save progress on this device (storage is full or blocked).');
      return false;
    }
  }

  function dailyState() {
    var k = todayKey();
    if (app.progress.daily.date !== k) app.progress.daily = { date: k, newCount: 0 };
    return app.progress.daily;
  }

  /* ---------- speech ---------- */

  function pickKoVoice() {
    if (!('speechSynthesis' in window)) return null;
    var voices = window.speechSynthesis.getVoices() || [];
    for (var i = 0; i < voices.length; i++) {
      if (/^ko([-_]|$)/i.test(voices[i].lang)) return voices[i];
    }
    return null;
  }

  function refreshVoiceNote() {
    var box = $('#voice-note');
    if (!('speechSynthesis' in window)) {
      box.textContent = 'This browser has no speech output, so audio is off.';
      box.hidden = false;
      return;
    }
    if (pickKoVoice()) {
      box.hidden = true;
    } else {
      box.textContent = NO_VOICE_TEXT;
      box.hidden = false;
    }
  }

  function speakKorean(text, rate) {
    if (!('speechSynthesis' in window)) { refreshVoiceNote(); return; }
    var voice = pickKoVoice();
    if (!voice) { refreshVoiceNote(); return; } // never fall back to a non-Korean voice
    var u = new SpeechSynthesisUtterance(text);
    u.voice = voice;
    u.lang = 'ko-KR';
    u.rate = rate || 0.9;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  }

  /* ---------- scheduling ---------- */

  function dueReviewIds(now) {
    var limit = endOfToday(now).getTime();
    return Object.keys(app.progress.cards)
      .filter(function (id) { return app.progress.cards[id].card.due.getTime() <= limit; })
      .sort(function (a, b) {
        return app.progress.cards[a].card.due - app.progress.cards[b].card.due;
      });
  }

  function unseenIds() {
    return app.cards.filter(function (c) { return !app.progress.cards[c.id]; }).map(function (c) { return c.id; });
  }

  function newAllowance() {
    return Math.max(0, NEW_PER_DAY - dailyState().newCount);
  }

  // Ratings preview: what each button would schedule, computed from the card's current state.
  function previewFor(id, now) {
    var entry = app.progress.cards[id];
    var base = entry ? entry.card : FSRS.createEmptyCard(now);
    return scheduler.repeat(base, now);
  }

  function startSession() {
    var now = new Date();
    var reviews = dueReviewIds(now);
    var news = unseenIds().slice(0, newAllowance());
    app.session = { queue: reviews.concat(news), revealed: false, total: reviews.length + news.length };
    if (app.session.queue.length === 0) app.session = null;
    renderReview();
  }

  function rate(rating) {
    var sess = app.session;
    if (!sess || sess.queue.length === 0 || !sess.revealed) return;
    var id = sess.queue[0];
    var now = new Date();
    var existing = app.progress.cards[id];
    var isNew = !existing;
    var record = previewFor(id, now);
    var next = record[rating].card;

    app.progress.cards[id] = {
      card: next,
      reviews: (existing ? existing.reviews : 0) + 1,
      lastRating: RATING_NAMES[rating],
      lastReview: now.toISOString()
    };
    if (isNew) dailyState().newCount += 1;

    sess.queue.shift();
    if (rating === 1) sess.queue.push(id); // "Again" comes back later in this session
    sess.revealed = false;
    saveProgress();
    renderReview();
    renderStats();
  }

  /* ---------- rendering: review ---------- */

  function renderReview() {
    var now = new Date();
    var dueCount = dueReviewIds(now).length;
    var newCount = Math.min(unseenIds().length, newAllowance());
    var start = $('#review-start');
    var sessionBox = $('#review-session');
    var doneBox = $('#review-done');

    if (app.session && app.session.queue.length > 0) {
      start.hidden = true;
      doneBox.hidden = true;
      sessionBox.hidden = false;
      renderCard(now);
      return;
    }

    sessionBox.hidden = true;
    app.session = null;
    start.hidden = false;
    setText('#due-summary',
      'Due today: ' + dueCount + ' review' + (dueCount === 1 ? '' : 's') + ', ' +
      newCount + ' new (up to ' + NEW_PER_DAY + ' new a day).');
    $('#start-btn').disabled = dueCount + newCount === 0;
    $('#start-btn').textContent = dueCount + newCount === 0 ? 'Nothing due right now' : 'Start review';

    if (app.progress && Object.keys(app.progress.cards).length > 0 && dueCount + newCount === 0) {
      var nextDue = Object.keys(app.progress.cards)
        .map(function (id) { return app.progress.cards[id].card.due; })
        .sort(function (a, b) { return a - b; })[0];
      doneBox.hidden = false;
      setText('#next-due', 'Next card due: ' + formatDateTime(nextDue) + '.');
    } else {
      doneBox.hidden = true;
    }
  }

  function renderCard(now) {
    var sess = app.session;
    var id = sess.queue[0];
    var card = app.byId[id];
    var seen = app.progress.cards[id];

    setText('#session-left', sess.queue.length + ' left' + (seen ? '' : ' · new'));
    setText('#card-unit', 'Unit ' + card.unitNumber + ' · ' + card.unitTitle);
    setText('#card-korean', card.korean);
    setText('#card-roman', card.roman);
    setText('#card-english', card.english);
    setText('#card-level', card.level);
    var note = $('#card-note');
    note.textContent = card.note || '';
    note.hidden = !card.note;

    $('#card-back').hidden = !sess.revealed;
    $('#reveal-btn').hidden = sess.revealed;
    $('#rate-row').hidden = !sess.revealed;

    if (sess.revealed) {
      var record = previewFor(id, now);
      $$('.rate-btn').forEach(function (btn) {
        var r = Number(btn.getAttribute('data-rating'));
        var wait = record[r].card.due - now;
        btn.querySelector('small').textContent = formatWait(wait);
      });
    }
  }

  /* ---------- rendering: lessons ---------- */

  function statusFor(id, now) {
    var entry = app.progress.cards[id];
    if (!entry) return { label: 'New', cls: 'new' };
    if (entry.card.due.getTime() <= endOfToday(now).getTime()) return { label: 'Due', cls: 'due' };
    return { label: 'Next ' + formatDateTime(entry.card.due), cls: 'scheduled' };
  }

  function renderLessons() {
    var list = $('#unit-list');
    list.innerHTML = '';
    var now = new Date();
    app.units.forEach(function (unit) {
      var details = document.createElement('details');
      details.className = 'unit';
      var summary = document.createElement('summary');
      summary.textContent = 'Unit ' + unit.number + ' · ' + unit.title + ' (' + unit.cards.length + ')';
      details.appendChild(summary);

      unit.cards.forEach(function (card) {
        var wrap = document.createElement('div');
        wrap.className = 'lesson-card' + (app.openCardId === card.id ? ' open' : '');

        var head = document.createElement('button');
        head.type = 'button';
        head.className = 'lesson-head';
        head.setAttribute('data-card', card.id);
        var kr = document.createElement('span');
        kr.className = 'lesson-kr';
        kr.lang = 'ko';
        kr.textContent = card.korean;
        var en = document.createElement('span');
        en.className = 'lesson-en';
        en.textContent = card.english;
        var st = statusFor(card.id, now);
        var badge = document.createElement('span');
        badge.className = 'badge ' + st.cls;
        badge.textContent = st.label;
        head.appendChild(kr);
        head.appendChild(en);
        head.appendChild(badge);
        wrap.appendChild(head);

        if (app.openCardId === card.id) {
          var body = document.createElement('div');
          body.className = 'lesson-body';
          body.appendChild(line('roman', card.roman));
          body.appendChild(line('english', card.english));
          body.appendChild(line('level', card.level));
          if (card.note) body.appendChild(line('note', card.note));
          var row = document.createElement('div');
          row.className = 'row';
          row.appendChild(speakButton(card, 0.6, '▶ Slow'));
          row.appendChild(speakButton(card, 0.9, '▶ Speak'));
          body.appendChild(row);
          wrap.appendChild(body);
        }
        details.appendChild(wrap);
      });
      list.appendChild(details);
      if (unit.number === 1 || app.openUnit === unit.id) details.open = true;
    });
  }

  function line(cls, text) {
    var p = document.createElement('p');
    p.className = cls;
    p.textContent = text;
    return p;
  }

  function speakButton(card, rate, label) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'ghost speak';
    b.textContent = label;
    b.addEventListener('click', function () { speakKorean(card.speak, rate); });
    return b;
  }

  /* ---------- rendering: progress ---------- */

  function renderStats() {
    var now = new Date();
    var seen = Object.keys(app.progress.cards).length;
    var reviewsTotal = Object.keys(app.progress.cards).reduce(function (sum, id) {
      return sum + app.progress.cards[id].reviews;
    }, 0);
    var stats = [
      ['Cards in Phase 1', app.cards.length],
      ['Cards started', seen],
      ['Due today (review)', dueReviewIds(now).length],
      ['New cards left today', newAllowance()],
      ['Total reviews', reviewsTotal]
    ];
    var box = $('#stats');
    box.innerHTML = '';
    stats.forEach(function (s) {
      var d = document.createElement('div');
      d.className = 'stat';
      var n = document.createElement('strong');
      n.textContent = String(s[1]);
      var l = document.createElement('span');
      l.textContent = s[0];
      d.appendChild(n);
      d.appendChild(l);
      box.appendChild(d);
    });
  }

  function exportProgress() {
    var payload = {
      app: 'korean-phase1',
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      progress: app.progress
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'korean-phase1-progress-' + todayKey() + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1000);
    setText('#progress-msg', 'Exported ' + a.download + '.');
  }

  function importProgressFile(file) {
    var reader = new FileReader();
    reader.onerror = function () { setText('#progress-msg', 'Could not read that file.'); };
    reader.onload = function () {
      var data;
      try { data = JSON.parse(reader.result); } catch (e) {
        setText('#progress-msg', 'That file is not valid JSON, so nothing was changed.');
        return;
      }
      if (!data || data.app !== 'korean-phase1' || !data.progress) {
        setText('#progress-msg', 'That file is not a Korean Phase 1 progress export, so nothing was changed.');
        return;
      }
      var normalized = normalizeProgress(data.progress);
      if (!normalized) {
        setText('#progress-msg', 'The progress data in that file is damaged, so nothing was changed.');
        return;
      }
      var ok = window.confirm(
        'Replace the progress on this device with the file "' + file.name + '" (' +
        Object.keys(normalized.cards).length + ' cards)? This cannot be undone.'
      );
      if (!ok) { setText('#progress-msg', 'Import cancelled.'); return; }
      app.progress = normalized;
      saveProgress();
      app.session = null;
      renderAll();
      setText('#progress-msg', 'Imported progress from ' + file.name + '.');
    };
    reader.readAsText(file);
  }

  function renderAll() {
    renderReview();
    renderLessons();
    renderStats();
  }

  /* ---------- navigation and events ---------- */

  function showView(id) {
    $$('.view').forEach(function (v) { v.classList.toggle('active', v.id === id); });
    $$('.tab').forEach(function (t) { t.classList.toggle('active', t.getAttribute('data-view') === id); });
    window.scrollTo(0, 0);
    if (id === 'view-review') renderReview();
    if (id === 'view-lessons') renderLessons();
    if (id === 'view-progress') renderStats();
  }

  function bindEvents() {
    $$('.tab').forEach(function (t) {
      t.addEventListener('click', function () { showView(t.getAttribute('data-view')); });
    });

    $('#start-btn').addEventListener('click', startSession);
    $('#exit-btn').addEventListener('click', function () { app.session = null; renderReview(); });
    $('#reveal-btn').addEventListener('click', function () {
      if (app.session) { app.session.revealed = true; renderCard(new Date()); }
    });
    $$('.rate-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { rate(Number(btn.getAttribute('data-rating'))); });
    });
    $$('#review-session .speak').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!app.session) return;
        var card = app.byId[app.session.queue[0]];
        speakKorean(card.speak, Number(btn.getAttribute('data-rate')));
      });
    });

    $('#unit-list').addEventListener('click', function (e) {
      var head = e.target.closest('.lesson-head');
      if (!head) return;
      var id = head.getAttribute('data-card');
      app.openCardId = app.openCardId === id ? null : id;
      renderLessons();
    });

    $('#export-btn').addEventListener('click', exportProgress);
    $('#import-btn').addEventListener('click', function () { $('#import-file').click(); });
    $('#import-file').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (file) importProgressFile(file);
    });

    function updateOnline() {
      var pill = $('#status-pill');
      pill.textContent = navigator.onLine ? 'Online' : 'Offline';
      pill.className = 'pill ' + (navigator.onLine ? 'on' : 'off');
    }
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    updateOnline();
  }

  function setupSpeech() {
    refreshVoiceNote();
    if ('speechSynthesis' in window) {
      window.speechSynthesis.onvoiceschanged = refreshVoiceNote;
      // Some browsers load voices late without firing the event.
      setTimeout(refreshVoiceNote, 1500);
    }
  }

  function registerServiceWorker() {
    var line = $('#offline-state');
    if (!('serviceWorker' in navigator)) {
      line.textContent = 'Offline status: this browser cannot work offline (no service worker support).';
      return;
    }
    navigator.serviceWorker.register('sw.js').then(function (reg) {
      line.textContent = 'Offline status: service worker registered (scope ' + reg.scope + ').';
      return navigator.serviceWorker.ready;
    }).then(function () {
      var controlled = !!navigator.serviceWorker.controller;
      line.textContent = 'Offline status: ready. ' +
        (controlled ? 'The app is cached and works without a connection.' :
          'Reload once more to finish caching for offline use.');
    }).catch(function (err) {
      line.textContent = 'Offline status: service worker failed to register (' + err.message + ').';
    });
  }

  /* ---------- boot ---------- */

  function boot() {
    if (!FSRS || typeof FSRS.fsrs !== 'function') {
      showError('The scheduling library did not load (vendor/ts-fsrs.umd.js). Reviews are unavailable.');
      setText('#status-pill', 'Error');
      return;
    }
    scheduler = FSRS.fsrs();

    fetch('data/phase1.json', { cache: 'no-cache' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (course) {
        app.units = course.units.map(function (u, i) {
          return { id: u.id, number: i + 1, title: u.title, cards: [] };
        });
        app.units.forEach(function (unit, i) {
          course.units[i].cards.forEach(function (c) {
            var card = Object.assign({}, c, {
              unitId: unit.id, unitNumber: unit.number, unitTitle: unit.title
            });
            card.speak = card.speak || card.korean;
            unit.cards.push(card);
            app.cards.push(card);
            app.byId[card.id] = card;
          });
        });

        app.progress = loadProgress(); // runs after app.byId is filled, so unknown card ids are dropped
        bindEvents();
        setupSpeech();
        renderAll();
        registerServiceWorker();
      })
      .catch(function (err) {
        showError('Could not load the lesson data (' + err.message + '). Open the app once while online.');
        setText('#status-pill', 'Error');
      });
  }

  boot();
})();
